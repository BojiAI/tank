import CryptoKit
import Foundation
import XCTest

@testable import leqraAccountStore

final class PlatformGrantTests: XCTestCase {
    private func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "=", with: "")
    }

    @MainActor func testLiveDeletionErasesTheSelectedSeatAndItsOfflineAuthorization() async throws {
        guard let address = ProcessInfo.processInfo.environment["LEQRA_NATIVE_FIXTURE_URL"],
            let server = URL(string: address)
        else { throw XCTSkip("Run with ci/with-native-fixture.sh for live native tests.") }
        let email = "delete-" + UUID().uuidString + "@example.test"
        let io = MemoryAccountKeychain()
        let accounts = NativePlatformAccounts(keychain: io)
        try await LivePlatformPilot.signIn(email: email, accounts: accounts, server: server, seat: 1)
        try await accounts.setCallsign("Delete " + UUID().uuidString.prefix(8), server: server, seat: 1)
        let pilot = try XCTUnwrap(accounts.seat(server, 1))
        XCTAssertTrue(pilot.allowsOffline())
        try await accounts.deletionCode(server: server, owner: pilot)
        let code = try await LivePlatformPilot.mailbox(email: email, server: server)
        try await accounts.deleteAccount(server: server, slot: 1, owner: pilot, code: code)
        XCTAssertNil(NativePlatformAccounts(keychain: io).seat(server, 1))
    }

    @MainActor func testLiveSecondDeviceRestoresFormalAccountAndLogoutOnlyClearsItsSeat() async throws {
        let primary = try await LivePlatformPilot()
        let wing = try await LivePlatformPilot()
        let server = primary.base
        let io = MemoryAccountKeychain()
        let accounts = NativePlatformAccounts(keychain: io)
        try await LivePlatformPilot.signIn(email: primary.email, accounts: accounts, server: server, seat: 0)
        let original = try XCTUnwrap(accounts.seat(server, 0))
        XCTAssertEqual(original.callsign, primary.name)
        XCTAssertTrue(original.allowsOffline())
        do {
            try await LivePlatformPilot.signIn(
                email: primary.email, accounts: accounts, server: server, seat: 1)
            XCTFail("Both seats accepted the same platform account")
        } catch let error as NativePlatformError {
            XCTAssertTrue(error.message.contains("P1"))
        }
        try await LivePlatformPilot.signIn(email: wing.email, accounts: accounts, server: server, seat: 1)
        let second = try XCTUnwrap(accounts.seat(server, 1))
        XCTAssertEqual(second.callsign, wing.name)
        XCTAssertNotEqual(original.accountID, second.accountID)
        XCTAssertTrue(second.allowsOffline())
        let cold = NativePlatformAccounts(keychain: io)
        XCTAssertTrue(try XCTUnwrap(cold.seat(server, 0)).allowsOffline())
        XCTAssertTrue(try XCTUnwrap(cold.seat(server, 1)).allowsOffline())
        try await cold.logout(server, 1)
        XCTAssertNil(cold.seat(server, 1))
        XCTAssertEqual(cold.seat(server, 0)?.session, original.session)
        try await cold.renew(server, 0)
        XCTAssertEqual(cold.seat(server, 0)?.accountID, original.accountID)
    }

    func testOfflineGrantVerifiesIssuerGameSeatNameAndDeadline() throws {
        let signer = P256.Signing.PrivateKey()
        let now = Date(timeIntervalSince1970: 1234)
        let claims = Data(
            #"{"account_id":"u_first","callsign":"甲","game_id":"leqra","expires_at":1235}"#.utf8)
        let payload = encode(claims)
        let signature = try signer.signature(for: Data(payload.utf8))
        let authorization = NativePlatformSeat.Authorization(
            gameSession: "server-session", gameExpiresAt: 1235,
            offlineGrant: payload + "." + encode(signature.rawRepresentation),
            offlinePublicKey: encode(signer.publicKey.derRepresentation), participantID: "u_first",
            displayName: "甲")
        var seat = NativePlatformSeat(
            session: "session", accountID: "u_first", callsign: "甲", authorization: authorization)
        XCTAssertTrue(seat.allowsOffline(now: now))
        XCTAssertFalse(seat.allowsOffline(now: now.addingTimeInterval(1)))
        seat.callsign = "乙"
        XCTAssertFalse(seat.allowsOffline(now: now))
        seat = NativePlatformSeat(
            session: "another", accountID: "u_second", callsign: "甲", authorization: authorization)
        XCTAssertFalse(seat.allowsOffline(now: now))
        let anotherGame = Data(
            #"{"account_id":"u_first","callsign":"甲","game_id":"another","expires_at":1235}"#.utf8)
        let other = encode(anotherGame)
        seat = NativePlatformSeat(
            session: "session", accountID: "u_first", callsign: "甲",
            authorization: .init(
                gameSession: "unused", gameExpiresAt: 1235,
                offlineGrant: other + "."
                    + encode(try signer.signature(for: Data(other.utf8)).rawRepresentation),
                offlinePublicKey: authorization.offlinePublicKey, participantID: "u_first", displayName: "甲"))
        XCTAssertFalse(seat.allowsOffline(now: now))
        seat.authorization = nil
        XCTAssertFalse(seat.allowsOffline(now: now))
    }
}
