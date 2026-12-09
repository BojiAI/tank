import Foundation
import XCTest

@testable import leqraAccountStore
@testable import leqraCore

/// Registers through the same email, callsign and game-session flow used by the app.
/// Only delivery is substituted by the disposable Go server's one-use inbox.
@MainActor
struct LivePlatformPilot {
    let base: URL
    let name: String
    let token: String
    let accountID: String
    let platformSession: String
    let email: String

    init() async throws {
        guard let address = ProcessInfo.processInfo.environment["LEQRA_NATIVE_FIXTURE_URL"],
            let server = URL(string: address)
        else { throw XCTSkip("Run with ci/with-native-fixture.sh for live native tests.") }
        base = server
        let label = String(UUID().uuidString.prefix(8))
        email = label + "@example.test"
        name = "Swift " + label
        let accounts = NativePlatformAccounts(keychain: MemoryAccountKeychain())
        try await Self.signIn(email: email, accounts: accounts, server: server, seat: 0)
        try await accounts.setCallsign(name, server: server, seat: 0)
        let record = try XCTUnwrap(accounts.seat(server, 0))
        XCTAssertTrue(record.allowsOffline())
        token = try XCTUnwrap(record.authorization?.gameSession)
        accountID = record.accountID
        platformSession = record.session
    }

    static func signIn(email: String, accounts: NativePlatformAccounts, server: URL, seat: Int)
        async throws
    {
        try await accounts.requestCode(email, on: server)
        let code = try await mailbox(email: email, server: server)
        try await accounts.verify(email, code: code, server: server, seat: seat)
    }

    static func mailbox(email: String, server: URL) async throws -> String {
        var inbox = URLRequest(url: server.appendingPathComponent("_fixture/mailbox"))
        inbox.httpMethod = "POST"
        inbox.setValue("application/json", forHTTPHeaderField: "Content-Type")
        inbox.httpBody = try JSONEncoder().encode(["email": email])
        let (data, response) = try await URLSession.shared.data(for: inbox)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try XCTUnwrap(JSONDecoder().decode([String: String].self, from: data)["code"])
    }

    func client(local: LivePlatformPilot? = nil) -> NetworkClient {
        let client = NetworkClient()
        client.gameCredentials = { origin in
            origin == base ? (token, local?.token) : (nil, nil)
        }
        return client
    }
}
