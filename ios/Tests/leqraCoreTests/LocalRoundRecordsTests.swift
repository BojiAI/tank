import XCTest

@testable import leqraCore

final class LocalRoundRecordsTests: XCTestCase {
    let second = NativeSeatSpec(kind: "local", name: "Lynx")

    func testFixedRoundsCountBothSeatsOnceIncludingSurvivalRetries() {
        for mode in ["elimination", "survival"] {
            var rules = RoomRules()
            rules.mode = mode
            rules.scoreTarget = 2
            let arena = FixedArena(
                rules: rules, name: "Iris", colorIndex: 0, botCount: 0, seed: 42, secondaryPlayer: second)
            var scores: [LocalRoundOutcome] = []
            arena.onRoundResults = { scores += $0 }
            func advance(_ ticks: Int) { for _ in 0..<ticks { arena.step(input: GameInput(), dt: 1 / 60) } }
            advance(180)
            if mode == "survival" {
                for i in arena.combat.snapshot.tanks.indices
                where arena.combat.snapshot.tanks[i].survivalEnemy {
                    arena.combat.snapshot.tanks[i].hp = 0
                }
                advance(301)
                XCTAssertEqual(scores, [.init(pilot: 1, result: "win"), .init(pilot: 2, result: "win")])
                for i in arena.combat.snapshot.tanks.indices { arena.combat.snapshot.tanks[i].hp = 0 }
                advance(121)
                XCTAssertEqual(
                    scores.suffix(2), [.init(pilot: 1, result: "loss"), .init(pilot: 2, result: "loss")])
                arena.restartWave()
                advance(180)
                XCTAssertEqual(scores.count, 4)
            } else {
                arena.combat.snapshot.tanks[1].hp = 0
                advance(121)
                XCTAssertEqual(scores, [.init(pilot: 1, result: "win"), .init(pilot: 2, result: "loss")])
                advance(180)
                for i in arena.combat.snapshot.tanks.indices { arena.combat.snapshot.tanks[i].hp = 0 }
                advance(1)
                XCTAssertEqual(
                    scores.suffix(2), [.init(pilot: 1, result: "draw"), .init(pilot: 2, result: "draw")])
            }
        }
    }

    func testInfinityRecordsAnEncounterOrTargetResultAtTheSimulationBoundary() {
        for target in [0, 1, 2] {
            let arena = PracticeArena(
                seed: 42, name: "Iris", colorIndex: 0, botCount: 0, secondaryPlayer: second)
            var rules = RoomRules()
            rules.infinity = true
            rules.infinityTarget = target
            rules.infinityRandomBots = false
            arena.configure(rules: rules)
            arena.snapshot.tanks = [
                ArenaTank(id: 1, x: 42, y: 42, starmanTime: 5),
                ArenaTank(id: 2, x: 72, y: 42, starmanTime: target == 0 ? 5 : 0),
            ]
            var scores: [LocalRoundOutcome] = []
            arena.onRoundResults = { scores += $0 }
            for _ in 0..<5 { arena.step(input: GameInput(), dt: 1 / 60) }
            let result = target == 0 ? ["draw", "draw"] : target == 1 ? ["win", "loss"] : ["", ""]
            XCTAssertEqual(scores.map(\.result), result)
            XCTAssertEqual(scores.map(\.pilot), [1, 2])
            if target == 0 {
                XCTAssertEqual(
                    scores.map(\.combat),
                    [.init(eliminations: 1, deaths: 1), .init(eliminations: 1, deaths: 1)])
            } else {
                XCTAssertEqual(scores.map(\.combat), [.init(eliminations: 1), .init(deaths: 1)])
            }
        }
        XCTAssertEqual(
            LocalRoundOutcome.encounters([.init(killer: 1, victim: 1)], primary: 1, secondary: nil),
            [.init(pilot: 1, result: "loss")])
    }

    func testFriendlyFireDoesNotCreateAContinuousInfinityEncounter() {
        let arena = PracticeArena(seed: 42, name: "Iris", colorIndex: 0, botCount: 0, secondaryPlayer: second)
        var rules = RoomRules()
        rules.infinity = true
        rules.infinityTarget = 0
        rules.teamMode = "teams"
        rules.friendlyFire = true
        rules.infinityRandomBots = false
        arena.configure(rules: rules)
        arena.snapshot.tanks = [
            ArenaTank(id: 1, x: 42, y: 42, team: 1, starmanTime: 5),
            ArenaTank(id: 2, x: 72, y: 42, team: 1),
        ]
        var events: [LocalRoundOutcome] = []
        arena.onRoundResults = { events += $0 }
        arena.step(input: GameInput(), dt: 1 / 60)
        XCTAssertEqual(arena.snapshot.tanks[1].hp, 0)
        XCTAssertEqual(
            events,
            [
                .init(pilot: 1, result: "", combat: .init(teamKills: 1)),
                .init(pilot: 2, result: "", combat: .init(deaths: 1)),
            ])
    }

    func testSelfDestructionCountsAsOneDeathAndRetriesStartFresh() {
        var ledger = LocalCombatLedger()
        ledger.record(owner: 1, victim: 1, friendly: false, primary: 1, secondary: 2)
        XCTAssertEqual(
            ledger.settle([.init(pilot: 1, result: "loss")]),
            [.init(pilot: 1, result: "loss", combat: .init(deaths: 1, selfDestructs: 1))])
        XCTAssertEqual(ledger.settle([.init(pilot: 1, result: "win")]).first?.combat, LocalRoundCombat())
    }

    @MainActor
    func testLiveOutboxPublishesUnderTheLoggedInPilot() async throws {
        let pilot = try await LivePlatformPilot()
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = LocalRoundOutbox(directory: directory)
        try outbox.enqueue(
            server: pilot.base, account: pilot.accountID, mode: "ctf", result: "win",
            combat: .init(eliminations: 2, deaths: 1, selfDestructs: 1))
        try outbox.enqueue(server: pilot.base, account: pilot.accountID, mode: "survival", result: "loss")
        try outbox.enqueue(server: pilot.base, account: pilot.accountID, mode: "infinity", result: "draw")
        let first = try await outbox.sendBatch(
            server: pilot.base, account: pilot.accountID, bearer: pilot.platformSession)
        let second = try await outbox.sendBatch(
            server: pilot.base, account: pilot.accountID, bearer: pilot.platformSession)
        XCTAssertEqual(first, .sent)
        XCTAssertEqual(second, .empty)
        struct Row: Decodable {
            let name: String
            let wins, losses, draws, rounds, combatRounds: Int
            let combat: LocalRoundCombat?
        }
        struct Board: Decodable { let entries: [Row] }
        let url = pilot.base.appendingPathComponent("api/rounds/leaderboard").appending(queryItems: [
            URLQueryItem(name: "source", value: "local")
        ])
        let (data, response) = try await URLSession.shared.data(from: url)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let row = try XCTUnwrap(
            JSONDecoder().decode(Board.self, from: data).entries.first { $0.name == pilot.name })
        XCTAssertEqual([row.wins, row.losses, row.draws, row.rounds, row.combatRounds], [1, 1, 1, 3, 1])
        XCTAssertEqual(row.combat, .init(eliminations: 2, deaths: 1, selfDestructs: 1))
    }

    func testRetryAfterRestartKeepsOriginalIDsAndSeparatesOwnersAndOrigins() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let server = URL(string: "https://Example.test:443/path?extra=1")!
        let canonical = URL(string: "https://example.test")!
        let writer = LocalRoundOutbox(directory: directory)
        try writer.enqueue(server: server, account: "one", mode: "ctf", result: "loss")
        try writer.enqueue(server: server, account: "two", mode: "koth", result: "win")
        let outbox = LocalRoundOutbox(directory: directory)
        let unused: (URLRequest) async throws -> (Data, Int) = { _ in
            XCTFail("Unexpected upload")
            return (Data(), 200)
        }
        let absent = try await outbox.sendBatch(
            server: URL(string: "https://other.test")!, account: "one", bearer: "one", send: unused)
        XCTAssertEqual(absent, .empty)
        var original = Data()
        let expired = try await outbox.sendBatch(server: canonical, account: "one", bearer: "expired") {
            request in
            original = try XCTUnwrap(request.httpBody)
            return (Data(), 401)
        }
        XCTAssertEqual(expired, .needsLogin)
        struct Batch: Decodable { let events: [LocalRoundOutbox.Event] }
        func event(_ data: Data) throws -> LocalRoundOutbox.Event {
            try XCTUnwrap(JSONDecoder().decode(Batch.self, from: data).events.first)
        }
        let sent = try await outbox.sendBatch(server: canonical, account: "one", bearer: "renewed") {
            request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer renewed")
            XCTAssertEqual(request.url?.absoluteString, "https://example.test/api/rounds/local")
            let retry = try event(XCTUnwrap(request.httpBody))
            XCTAssertEqual(retry.id, try event(original).id)
            XCTAssertEqual(retry.result, "loss")
            XCTAssertEqual(retry.mode, "ctf")
            return (Data(#"{"accepted":1}"#.utf8), 200)
        }
        XCTAssertEqual(sent, .sent)
        let empty = try await outbox.sendBatch(
            server: canonical, account: "one", bearer: "renewed", send: unused)
        XCTAssertEqual(empty, .empty)
        let other = try await outbox.sendBatch(server: canonical, account: "two", bearer: "key-two") {
            request in
            let result = try event(XCTUnwrap(request.httpBody))
            XCTAssertEqual(result.mode, "koth")
            XCTAssertEqual(result.result, "win")
            return (Data(#"{"accepted":1}"#.utf8), 200)
        }
        XCTAssertEqual(other, .sent)
    }
}
