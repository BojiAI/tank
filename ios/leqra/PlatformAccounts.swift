import CryptoKit
import Foundation
import leqraCore

struct NativePlatformSeat: Codable {
    let session: String
    let accountID: String
    var callsign: String
    var authorization: Authorization?

    struct Authorization: Codable {
        let gameSession: String
        let gameExpiresAt: Int64
        let offlineGrant: String
        let offlinePublicKey: String
        let participantID: String
        let displayName: String

        enum CodingKeys: String, CodingKey {
            case gameSession = "game_session"
            case gameExpiresAt = "game_expires_at"
            case offlineGrant = "offline_grant"
            case offlinePublicKey = "offline_public_key"
            case participantID = "participant_id"
            case displayName = "display_name"
        }
    }
    enum CodingKeys: String, CodingKey {
        case session
        case accountID = "account_id"
        case callsign, authorization
    }

    func allowsOffline(now: Date = Date()) -> Bool {
        struct Claims: Decodable {
            let account_id: String, callsign: String, game_id: String, expires_at: Int64
        }
        guard let authorization else { return false }
        let parts = authorization.offlineGrant.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 2, let payload = Data(platformBase64: String(parts[0])),
            let signature = Data(platformBase64: String(parts[1])),
            let key = Data(platformBase64: authorization.offlinePublicKey),
            let pub = try? P256.Signing.PublicKey(derRepresentation: key),
            let sig = try? P256.Signing.ECDSASignature(rawRepresentation: signature),
            pub.isValidSignature(sig, for: Data(parts[0].utf8)),
            let claims = try? JSONDecoder().decode(Claims.self, from: payload)
        else { return false }
        return claims.account_id == accountID && claims.callsign == callsign && claims.game_id == "leqra"
            && Double(claims.expires_at) > now.timeIntervalSince1970
    }
}

extension Data {
    fileprivate init?(platformBase64 value: String) {
        var base = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        base += String(repeating: "=", count: (4 - base.count % 4) % 4)
        self.init(base64Encoded: base)
    }
}

struct NativePlatformError: LocalizedError {
    let message: String
    let status: Int
    var errorDescription: String? { message }
    init(_ message: String, status: Int = 0) {
        self.message = message
        self.status = status
    }
}

@MainActor
final class NativePlatformAccounts {
    private let keychain: AccountKeychainIO
    private let transport: URLSession
    init(keychain: AccountKeychainIO, transport: URLSession = .shared) {
        self.keychain = keychain
        self.transport = transport
    }

    private func key(_ server: URL, _ slot: Int) throws -> String {
        let origin = try PublicInfinitySession.normalizedOrigin(server)
        return "platform-\(slot)-\(origin)"
    }

    func seat(_ server: URL, _ slot: Int) -> NativePlatformSeat? {
        guard let id = try? key(server, slot), let raw = keychain.read(account: id) else { return nil }
        return try? JSONDecoder().decode(NativePlatformSeat.self, from: raw)
    }

    private func save(_ value: NativePlatformSeat, _ server: URL, _ slot: Int) throws {
        guard value.accountID != seat(server, 1 - slot)?.accountID else {
            throw NativePlatformError("P1 和 P2 必须分别登录自己的账号。")
        }
        guard try keychain.write(JSONEncoder().encode(value), account: key(server, slot)) else {
            throw NativePlatformError("账号未能保存到本机钥匙串。")
        }
    }

    private struct ErrorBody: Decodable { let message: String }
    private struct Acknowledgement: Decodable { let ok: Bool }
    private func post<T: Decodable>(
        _ route: String, server: URL, body: [String: String], session: String? = nil
    ) async throws -> T {
        var r = URLRequest(url: try ServerAddress.endpoint(server, path: "/api/platform/" + route))
        r.httpMethod = "POST"
        r.timeoutInterval = 10
        r.cachePolicy = .reloadIgnoringLocalCacheData
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let session { r.setValue("Bearer " + session, forHTTPHeaderField: "Authorization") }
        r.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await transport.data(for: r, delegate: AccountRequestRedirectGuard())
        guard let http = response as? HTTPURLResponse else { throw GameNetworkError.invalidResponse }
        guard http.statusCode == 200 else {
            throw NativePlatformError(
                (try? JSONDecoder().decode(ErrorBody.self, from: data))?.message ?? "请求失败。",
                status: http.statusCode)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    func requestCode(_ email: String, on server: URL) async throws {
        let _: Acknowledgement = try await post("code/request", server: server, body: ["email": email])
    }
    func verify(_ email: String, code: String, server: URL, seat slot: Int) async throws {
        let before = seat(server, slot)?.session
        let result: NativePlatformSeat = try await post(
            "code/verify", server: server, body: ["email": email, "code": code])
        guard seat(server, slot)?.session == before else { throw NativePlatformError("当前账号已更改，请重试。") }
        try save(result, server, slot)
        if !result.callsign.isEmpty { try await renew(server, slot) }
    }

    func setCallsign(_ name: String, server: URL, seat slot: Int) async throws {
        struct Profile: Decodable { let account_id: String, callsign: String }
        guard var record = seat(server, slot) else { throw NativePlatformError("请先登录。") }
        let result: Profile = try await post(
            "callsign", server: server, body: ["callsign": name], session: record.session)
        guard record.session == seat(server, slot)?.session, result.account_id == record.accountID else {
            throw NativePlatformError("当前账号已更改，请重试。")
        }
        record.callsign = result.callsign
        record.authorization = nil
        try save(record, server, slot)
        try await renew(server, slot)
    }

    func renew(_ server: URL, _ slot: Int) async throws {
        guard var record = seat(server, slot) else { throw NativePlatformError("请先登录。") }
        do {
            let grant: NativePlatformSeat.Authorization = try await post(
                "game-session", server: server, body: ["game_id": "leqra"], session: record.session)
            guard record.session == seat(server, slot)?.session, grant.participantID == record.accountID
            else {
                throw NativePlatformError("当前账号已更改，请重试。")
            }
            record.authorization = grant
            record.callsign = grant.displayName
            guard record.allowsOffline() else { throw NativePlatformError("离线授权校验失败。") }
            try save(record, server, slot)
        } catch let failure as NativePlatformError where failure.status == 401 {
            if record.session == seat(server, slot)?.session { try clear(server, slot) }
            throw failure
        }
    }

    private func clear(_ server: URL, _ slot: Int) throws {
        guard try keychain.delete(account: key(server, slot)) else { throw NativePlatformError("无法清除本机账号。") }
    }
    func deletionCode(server: URL, owner: NativePlatformSeat) async throws {
        let _: Acknowledgement = try await post(
            "account/deletion-code", server: server, body: [:], session: owner.session)
    }

    func deleteAccount(server: URL, slot: Int, owner: NativePlatformSeat, code: String) async throws {
        guard seat(server, slot)?.session == owner.session else { throw NativePlatformError("当前账号已更改，请重试。") }
        struct Receipt: Decodable { let account_id: String }
        let receipt: Receipt = try await post(
            "account/delete", server: server, body: ["code": code, "confirmation": "DELETE"],
            session: owner.session)
        guard receipt.account_id == owner.accountID else { throw GameNetworkError.invalidResponse }
        if seat(server, slot)?.accountID == owner.accountID { try clear(server, slot) }
        try LocalRoundOutbox().discard(server: server, account: owner.accountID)
    }

    func logout(_ server: URL, _ slot: Int) async throws {
        guard let current = seat(server, slot) else { return }
        let _: Acknowledgement = try await post("logout", server: server, body: [:], session: current.session)
        if current.session == seat(server, slot)?.session { try clear(server, slot) }
    }
}
