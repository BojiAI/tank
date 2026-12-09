import Foundation
import XCTest

@testable import leqraCore

final class NativeRankedTests: XCTestCase {
    @MainActor func testQueueRequestsLeaveTheSharedRoomUsable() async throws {
        let pilot = try await LivePlatformPilot()
        let client = pilot.client()
        defer { client.disconnect() }
        let joined = expectation(description: "authenticated room")
        let rankedPaused = expectation(description: "ranked entry paused")
        let matchingPaused = expectation(description: "casual entry paused")
        let listed = expectation(description: "original room listed in the lobby")
        var code: String?
        client.onEvent = { event in
            switch event {
            case .room(let room):
                if code == nil {
                    code = room.code
                    joined.fulfill()
                } else if room.listed == true {
                    XCTAssertEqual(room.code, code)
                    XCTAssertNil(room.queue)
                    listed.fulfill()
                }
            case .roomEvent(.notice(let notice)):
                if notice.code == "ranked_paused" { rankedPaused.fulfill() }
                if notice.code == "matchmaking_paused" { matchingPaused.fulfill() }
            default: break
            }
        }
        client.connectRoom(baseURL: pilot.base, name: pilot.name)
        await fulfillment(of: [joined], timeout: 10)
        client.send(.joinHumanRanked)
        await fulfillment(of: [rankedPaused], timeout: 5)
        client.send(.queueJoin("elimination-2"))
        await fulfillment(of: [matchingPaused], timeout: 5)
        client.send(.visibility(true))
        await fulfillment(of: [listed], timeout: 5)
    }
}
