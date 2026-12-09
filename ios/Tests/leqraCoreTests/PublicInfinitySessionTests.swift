import Foundation
import XCTest

@testable import leqraCore

final class PublicInfinitySessionTests: XCTestCase {
    private let firstToken = String(repeating: "a", count: 64)
    private let secondToken = String(repeating: "b", count: 64)

    func testCredentialIsBoundToCanonicalServerOriginAndContainsNoScore() throws {
        let session = try PublicInfinitySession(
            baseURL: URL(string: "https://EXAMPLE.com:443/play?score=999#room")!, publicToken: firstToken)
        XCTAssertEqual(session.origin, "https://example.com")
        XCTAssertTrue(session.matches(URL(string: "https://example.com/other")!))
        XCTAssertFalse(session.matches(URL(string: "http://example.com")!))
        XCTAssertFalse(session.matches(URL(string: "https://example.com:8443")!))
        XCTAssertFalse(session.matches(URL(string: "https://other.example")!))
        let data = try JSONEncoder().encode(session)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["origin", "publicToken"])
        XCTAssertEqual(try JSONDecoder().decode(PublicInfinitySession.self, from: data), session)
    }

    func testDifferentBearersAreDifferentIdentitiesRegardlessOfCallsign() throws {
        let base = URL(string: "http://localhost:8080")!
        let first = try PublicInfinitySession(baseURL: base, publicToken: firstToken)
        let second = try PublicInfinitySession(baseURL: base, publicToken: secondToken)
        XCTAssertNotEqual(first, second)
        XCTAssertEqual(first.origin, second.origin)
        XCTAssertEqual(first.publicToken, firstToken)
        // Names and score cannot participate in credential decoding or lookup.
        let augmented = Data(
            ("{\"origin\":\"http://localhost:8080\",\"publicToken\":\"" + firstToken
                + "\",\"name\":\"SAME NAME\",\"score\":999}").utf8)
        XCTAssertEqual(try JSONDecoder().decode(PublicInfinitySession.self, from: augmented), first)
    }

    func testMalformedStoredCredentialsAreRejected() throws {
        for token in ["", "with space", "line\nbreak", "🔑", String(repeating: "a", count: 257)] {
            XCTAssertThrowsError(
                try PublicInfinitySession(baseURL: URL(string: "https://example.com")!, publicToken: token))
        }
        for origin in ["file:///tmp/game", "https://user:password@example.com", "example.com"] {
            let value = ["origin": origin, "publicToken": firstToken]
            XCTAssertThrowsError(
                try JSONDecoder().decode(
                    PublicInfinitySession.self, from: JSONSerialization.data(withJSONObject: value)))
        }
    }

    func testPublicWelcomeKeepsPublicAndRoomCredentialsSeparate() throws {
        let data = try JSONSerialization.data(withJSONObject: [
            "type": "welcome", "id": 9, "seed": 42,
            "public": true, "publicToken": firstToken, "resumed": true,
        ])
        let welcome = try JSONDecoder().decode(NetworkWelcome.self, from: data)
        XCTAssertEqual(welcome.publicToken, firstToken)
        XCTAssertNil(welcome.token)
        XCTAssertNil(welcome.room)
        XCTAssertTrue(welcome.resumed)
        XCTAssertTrue(welcome.isPublic)
    }

    @MainActor func testPublicTransportSuspendsWithoutLosingAuthenticatedResume() throws {
        let client = NetworkClient()
        defer { client.disconnect() }
        var errors: [String] = []
        var attempts = 0
        client.onEvent = { event in
            if case .error(let value) = event { errors.append(value) }
            if case .roomEvent(.reconnecting) = event { attempts += 1 }
        }
        client.connectPublic(baseURL: URL(string: "http://127.0.0.1:9")!, name: "SAME NAME", colorIndex: 2)
        try client.receive(
            packet(["type": "welcome", "id": 7, "seed": 42, "public": true, "publicToken": firstToken]))
        XCTAssertTrue(client.connected)
        client.suspend()
        XCTAssertFalse(client.connected)
        XCTAssertTrue(client.reconnect())
        XCTAssertEqual(attempts, 1)
        XCTAssertTrue(errors.isEmpty)
        client.disconnect()
        XCTAssertFalse(client.reconnect(), "Explicit transport exit must stop automatic retries.")
    }

    @MainActor func testUnknownPublicBearerGetsOnlyOneFreshJoinFallback() throws {
        let client = NetworkClient()
        defer { client.disconnect() }
        var errors: [String] = []
        client.onEvent = { if case .error(let value) = $0 { errors.append(value) } }
        client.connectPublic(
            baseURL: URL(string: "http://127.0.0.1:9")!, name: "SAME NAME", colorIndex: 2,
            publicToken: firstToken)
        let invalid = try packet([
            "type": "error", "code": "public_resume_invalid", "message": "Unknown recovery key.",
        ])
        try client.receive(invalid)
        XCTAssertTrue(
            errors.isEmpty, "An expired key should gracefully attempt a fresh identity, never a name lookup.")
        try client.receive(invalid)
        XCTAssertEqual(errors, ["Unknown recovery key."])
        XCTAssertFalse(client.reconnect(), "A server rejecting a fresh join must not loop indefinitely.")
    }

    @MainActor func testPublicShutdownRetriesButVersionFailureStops() throws {
        let client = NetworkClient()
        defer { client.disconnect() }
        var errors: [String] = []
        var attempts = 0
        client.onEvent = { event in
            if case .error(let value) = event { errors.append(value) }
            if case .roomEvent(.reconnecting) = event { attempts += 1 }
        }
        client.connectPublic(baseURL: URL(string: "http://127.0.0.1:9")!, name: "PILOT", colorIndex: 0)
        try client.receive(
            packet(["type": "welcome", "id": 1, "seed": 42, "public": true, "publicToken": firstToken]))
        try client.receive(packet(["type": "server_shutdown", "message": "Server restarting."]))
        XCTAssertEqual(attempts, 1)
        XCTAssertTrue(errors.isEmpty)
        try client.receive(packet(["type": "error", "action": "version", "message": "Update required."]))
        XCTAssertEqual(errors, ["Update required."])
        XCTAssertFalse(client.reconnect())
    }

    @MainActor func testLeaderboardResetIsInformationalAndRetainsPublicIdentity() throws {
        let client = NetworkClient()
        defer { client.disconnect() }
        var resets = 0
        var errors = 0
        client.onEvent = { event in
            if case .roomEvent(.notice(let value)) = event, value.type == "leaderboard_reset" { resets += 1 }
            if case .error = event { errors += 1 }
        }
        client.connectPublic(baseURL: URL(string: "http://127.0.0.1:9")!, name: "PILOT", colorIndex: 0)
        try client.receive(
            packet(["type": "welcome", "id": 1, "seed": 42, "public": true, "publicToken": firstToken]))
        try client.receive(
            packet(["type": "leaderboard_reset", "scope": "selected", "message": "Leaderboard updated."]))
        XCTAssertEqual(resets, 1)
        XCTAssertEqual(errors, 0)
        XCTAssertTrue(client.connected)
        XCTAssertEqual(client.welcome?.publicToken, firstToken)
        client.suspend()
        XCTAssertTrue(client.reconnect())
    }

    @MainActor func testCallsignConflictIdentifiesLocalSeatsAndStopsRetries() throws {
        let client = NetworkClient()
        defer { client.disconnect() }
        var conflicts: [CallsignConflict] = []
        var errors: [String] = []
        client.onEvent = { event in
            if case .roomEvent(.notice(let notice)) = event, notice.code == "callsign_taken" {
                conflicts = notice.conflicts ?? []
            }
            if case .error(let message) = event { errors.append(message) }
        }
        client.connectPublic(baseURL: URL(string: "http://127.0.0.1:9")!, name: "TAKEN FOX", colorIndex: 0)
        try client.receive(
            packet([
                "type": "error", "code": "callsign_taken",
                "message": "Rename TAKEN FOX (P1) and TAKEN CAT (P2).",
                "conflicts": [["seat": 0, "name": "TAKEN FOX"], ["seat": 1, "name": "TAKEN CAT"]],
            ]))
        XCTAssertEqual(conflicts.map(\.seat), [0, 1])
        XCTAssertEqual(conflicts.map(\.name), ["TAKEN FOX", "TAKEN CAT"])
        XCTAssertEqual(errors.count, 1)
        XCTAssertFalse(client.reconnect(), "Rejected names require an edit, not repeated joins.")
        XCTAssertNil(client.welcome?.publicToken)
    }

    @MainActor func testPrivateOwnerCredentialDoesNotEnablePublicAutomaticResume() throws {
        let client = NetworkClient()
        defer { client.disconnect() }
        var errors = 0
        var retries = 0
        client.onEvent = { event in
            if case .error = event { errors += 1 }
            if case .roomEvent(.reconnecting) = event { retries += 1 }
        }
        client.connectRoom(
            baseURL: URL(string: "http://127.0.0.1:9")!, name: "PILOT", publicToken: firstToken)
        try client.receive(
            packet([
                "type": "welcome", "id": 1, "room": "ABC", "token": "private-room-key",
                "publicToken": firstToken,
            ]))
        XCTAssertEqual(client.welcome?.token, "private-room-key")
        XCTAssertEqual(client.welcome?.publicToken, firstToken)
        try client.receive(packet(["type": "server_shutdown"]))
        XCTAssertEqual(errors, 1)
        XCTAssertEqual(retries, 0, "A name-ownership key must not change private reservation semantics.")
        XCTAssertFalse(client.reconnect())
    }

    @MainActor func testSupersededPublicTransportStopsAutomaticRejoin() throws {
        let client = NetworkClient()
        defer { client.disconnect() }
        var replacements = 0
        var errors = 0
        var attempts = 0
        client.onEvent = { event in
            if case .roomEvent(.notice(let notice)) = event, notice.code == "session_replaced" {
                replacements += 1
            }
            if case .error = event { errors += 1 }
            if case .roomEvent(.reconnecting) = event { attempts += 1 }
        }
        client.connectPublic(baseURL: URL(string: "http://127.0.0.1:9")!, name: "PILOT", colorIndex: 0)
        try client.receive(
            packet(["type": "welcome", "id": 1, "seed": 42, "public": true, "publicToken": firstToken]))
        try client.receive(
            packet([
                "type": "error", "code": "session_replaced",
                "message": "This pilot was opened on another connection.",
            ]))
        XCTAssertEqual(replacements, 1)
        XCTAssertEqual(errors, 1)
        XCTAssertEqual(attempts, 0)
        XCTAssertFalse(client.connected)
        XCTAssertFalse(
            client.reconnect(), "Two valid clients must not repeatedly take the same pilot from one another.")
    }

    @MainActor func testReleasedAccountStopsActiveTransportWithoutRetryingEitherSeat() throws {
        for slot in [0, 1] {
            let client = NetworkClient()
            defer { client.disconnect() }
            var notices: [ServerNotice] = []
            var attempts = 0
            client.onEvent = { event in
                if case .roomEvent(.notice(let notice)) = event { notices.append(notice) }
                if case .roomEvent(.reconnecting) = event { attempts += 1 }
            }
            client.connectPublic(baseURL: URL(string: "http://127.0.0.1:9")!, name: "PILOT", colorIndex: 0)
            try client.receive(
                packet(["type": "welcome", "id": 1, "seed": 42, "public": true, "publicToken": firstToken]))
            try client.receive(
                packet([
                    "type": "error", "code": "account_key_invalid", "seat": slot,
                    "message": "Account expired.",
                ]))
            XCTAssertEqual(notices.last?.seat, slot)
            XCTAssertEqual(attempts, 0)
            XCTAssertFalse(client.connected)
            XCTAssertFalse(client.reconnect(), "Released credentials cannot start an automatic rejoin loop")
        }
    }

    @MainActor func testPrivateInfinityOwnerCredentialDoesNotBecomeStandalonePublicResume() throws {
        let client = NetworkClient()
        defer { client.disconnect() }
        var errors = 0
        var attempts = 0
        client.onEvent = { event in
            if case .error = event { errors += 1 }
            if case .roomEvent(.reconnecting) = event { attempts += 1 }
        }
        client.connectRoomInfinity(
            baseURL: URL(string: "http://127.0.0.1:9")!, code: "PRIVATE", token: "private-room-key")
        try client.receive(
            packet(["type": "welcome", "id": 7, "seed": 42, "generation": 3, "publicToken": firstToken]))
        XCTAssertFalse(try XCTUnwrap(client.welcome).isPublic)
        try client.receive(packet(["type": "server_shutdown"]))
        XCTAssertEqual(errors, 1)
        XCTAssertEqual(
            attempts, 0, "A private Infinity welcome carrying name ownership must retain the private route.")
        XCTAssertFalse(client.reconnect())
    }

    @MainActor private func packet(_ object: [String: Any]) throws -> Data {
        var message = object
        if message["type"] as? String == "welcome" { message["protocol"] = NetworkClient.protocolVersion }
        return try JSONSerialization.data(withJSONObject: message)
    }

}
