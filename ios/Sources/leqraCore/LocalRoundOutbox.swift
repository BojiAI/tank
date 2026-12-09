import CryptoKit
import Foundation

/// Acknowledged events have independent files so concurrent scenes and retries
/// can remove a receipt without overwriting a newly completed round.
public struct LocalRoundOutbox {
    struct Event: Codable {
        let id: String, mode: String, result: String
        let combat: LocalRoundCombat?
    }
    private struct Batch: Encodable { let events: [Event] }
    private struct Receipt: Decodable { let accepted: Int }
    public enum Delivery { case empty, sent, needsLogin }

    private let root: URL
    public init(directory: URL? = nil) {
        root =
            directory
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("BOJIRoundOutbox", isDirectory: true)
    }

    private func directory(server: URL, account: String) throws -> URL {
        let origin = try PublicInfinitySession.normalizedOrigin(server)
        let hash = SHA256.hash(data: Data((origin + "\0" + account).utf8))
        return root.appendingPathComponent(
            hash.map { String(format: "%02x", $0) }.joined(), isDirectory: true)
    }

    public func discard(server: URL, account: String) throws {
        let url = try directory(server: server, account: account)
        do { try FileManager.default.removeItem(at: url) }
        catch let error as CocoaError where error.code == .fileNoSuchFile {}
    }

    public func enqueue(
        server: URL, account: String, mode: String, result: String, combat: LocalRoundCombat? = nil
    ) throws {
        let directory = try directory(server: server, account: account)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let event = Event(id: UUID().uuidString, mode: mode, result: result, combat: combat)
        try JSONEncoder().encode(event).write(
            to: directory.appendingPathComponent(event.id + ".json"), options: .atomic)
    }

    public func sendBatch(server: URL, account: String, bearer: String) async throws -> Delivery {
        try await sendBatch(server: server, account: account, bearer: bearer) { request in
            let (data, response) = try await URLSession.shared.data(
                for: request, delegate: AccountRequestRedirectGuard())
            guard let http = response as? HTTPURLResponse else { throw GameNetworkError.invalidResponse }
            return (data, http.statusCode)
        }
    }

    func sendBatch(
        server: URL, account: String, bearer: String, send: (URLRequest) async throws -> (Data, Int)
    ) async throws -> Delivery {
        let directory = try directory(server: server, account: account)
        let fm = FileManager.default
        guard fm.fileExists(atPath: directory.path) else { return .empty }
        var files: [URL] = []
        var events: [Event] = []
        let paths = try fm.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
        for url in paths where url.pathExtension == "json" {
            do { events.append(try JSONDecoder().decode(Event.self, from: Data(contentsOf: url))) } catch let
                error as CocoaError where error.code == .fileReadNoSuchFile
            { continue }
            files.append(url)
            if events.count == 100 { break }
        }
        guard !events.isEmpty else { return .empty }
        var request = URLRequest(url: try ServerAddress.endpoint(server, path: "/api/rounds/local"))
        request.httpMethod = "POST"
        request.timeoutInterval = 12
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(Batch(events: events))
        let (data, status) = try await send(request)
        if status == 401 || status == 403 { return .needsLogin }
        guard status == 200, try JSONDecoder().decode(Receipt.self, from: data).accepted == events.count
        else {
            throw GameNetworkError.invalidResponse
        }
        for url in files {
            do { try fm.removeItem(at: url) } catch let error as CocoaError
                where error.code == .fileNoSuchFile
            { continue }
        }
        return .sent
    }
}

/// Coalesce new results while a batch is in flight. Resolve the active
/// credentials again between batches and on retry so each owner uses their
/// current session even across logout, re-login or a server switch.
@MainActor
public final class LocalRoundUploader {
    public typealias Seat = (server: URL, account: String, bearer: String)
    private let outbox: LocalRoundOutbox
    private var upload: Task<Void, Never>?
    private var retry: Task<Void, Never>?
    private var requested = false

    public init(outbox: LocalRoundOutbox) { self.outbox = outbox }

    public func synchronize(seats: @escaping @MainActor () -> [Seat]) {
        requested = true
        guard upload == nil else { return }
        retry?.cancel()
        retry = nil
        upload = Task { [weak self] in
            guard let self else { return }
            var failed = false
            while self.requested {
                self.requested = false
                for seat in seats() {
                    do {
                        let delivery = try await self.outbox.sendBatch(
                            server: seat.server, account: seat.account, bearer: seat.bearer)
                        if delivery == .sent { self.requested = true }
                    } catch { failed = true }
                }
            }
            self.upload = nil
            if failed {
                self.retry = Task { [weak self] in
                    do { try await Task.sleep(nanoseconds: 60_000_000_000) } catch { return }
                    self?.synchronize(seats: seats)
                }
            }
        }
    }
}
