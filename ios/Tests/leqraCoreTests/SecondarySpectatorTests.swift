import Foundation
import XCTest

@testable import leqraCore

final class SecondarySpectatorTests: XCTestCase {
    @MainActor func testFixedSpectatorCanOnlySendItsSecondaryTankInput() throws {
        let welcome = try JSONDecoder().decode(
            NetworkWelcome.self, from: Data(#"{"id":8,"spectating":true,"localId":1}"#.utf8))
        XCTAssertTrue(NetworkClient.permitsInput(welcome: welcome, infinity: false, local: true, player: 1))
        XCTAssertFalse(
            NetworkClient.permitsInput(welcome: welcome, infinity: false, local: false, player: nil))
        XCTAssertFalse(NetworkClient.permitsInput(welcome: welcome, infinity: false, local: true, player: 2))
        XCTAssertFalse(NetworkClient.permitsInput(welcome: welcome, infinity: true, local: true, player: 1))
        let noSecondary = try JSONDecoder().decode(
            NetworkWelcome.self, from: Data(#"{"id":8,"spectating":true}"#.utf8))
        XCTAssertFalse(
            NetworkClient.permitsInput(welcome: noSecondary, infinity: false, local: true, player: nil))
    }

    @MainActor func testLiveFixedSecondaryMovesWhilePrimarySpectates() async throws {
        let pilot = try await LivePlatformPilot()
        let base = pilot.base
        let secondary = try await LivePlatformPilot()
        let client = pilot.client(local: secondary)
        defer { client.disconnect() }
        let primaryName = pilot.name
        let secondaryName = secondary.name
        var room: RoomInfo?
        var state: ArenaSnapshot?
        var failures: [String] = []
        client.onEvent = { event in
            switch event {
            case .room(let value): room = value
            case .state(let value): state = value
            case .error(let value): failures.append(value)
            default: break
            }
        }
        func wait(_ condition: () -> Bool) async throws {
            let deadline = Date().addingTimeInterval(12)
            while !condition(), failures.isEmpty, Date() < deadline {
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            XCTAssertTrue(failures.isEmpty, failures.joined(separator: ", "))
            guard condition() else { throw GameNetworkError.timeout }
        }
        var rules = RoomRules.localDefaults()
        rules.pickupRate = "off"
        client.connectPublishedRoom(
            baseURL: base, rules: rules,
            roster: [
                NativeSeatSpec(kind: "human", name: primaryName),
                NativeSeatSpec(kind: "local", name: secondaryName),
                NativeSeatSpec(kind: "bot", name: "Rust", difficulty: "dumb"),
                NativeSeatSpec(kind: "bot", name: "Vapor", difficulty: "dumb"),
            ])
        try await wait { room?.players.count == 4 }
        client.send(.autoStart(false))
        try await wait { room?.autoStart == false }
        client.sendCommand(["type": "spectate", "spectating": true])
        try await wait {
            client.welcome?.spectating == true
                && room?.spectators.contains(where: { $0.name == primaryName }) == true
        }
        let localTank = try XCTUnwrap(room?.players.first { $0.kind == "local" })
        XCTAssertEqual(client.welcome?.localId, localTank.id)
        client.sendCommand(["type": "start"])
        try await wait { state?.phase == "playing" }
        let angle = try XCTUnwrap(state?.tanks.first { $0.id == localTank.id }?.angle)
        let primarySequence = client.lastInputSequence
        client.sendInput(GameInput(seq: primarySequence + 1, fire: true))
        XCTAssertEqual(client.lastInputSequence, primarySequence, "Spectating P1 cannot submit combat input")
        client.sendInput(
            GameInput(seq: 1, left: true), local: true, player: localTank.id, member: localTank.member)
        try await wait {
            state?.tanks.contains(where: { $0.id == localTank.id && $0.ack == 1 && $0.angle != angle })
                == true
        }
        client.sendInput(GameInput(seq: 2), local: true, player: localTank.id, member: localTank.member)
        try await wait { state?.tanks.contains(where: { $0.id == localTank.id && $0.ack == 2 }) == true }
    }

}
