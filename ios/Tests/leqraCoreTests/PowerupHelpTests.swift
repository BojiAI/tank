import XCTest

@testable import leqraCore

final class PowerupHelpTests: XCTestCase {
    func testMapDescriptionsMatchRealCollectedPowerAndGroundLifetime() {
        for map in ["compact", "standard", "large", "huge", "giant", "ultrawide"] {
            var rules = RoomRules.localDefaults()
            rules.mapSize = map
            rules.pickupRate = "normal"
            let world = FixedArena(rules: rules, name: "HELP", colorIndex: 0, botCount: 0, seed: 17).world
            let help = PowerupHelp(rules: rules, world: world)
            let arena = PracticeArena(seed: 17, name: "HELP", colorIndex: 0, botCount: 0, world: world)
            arena.configure(rules: rules)
            let tank = arena.snapshot.tanks[0]
            arena.snapshot.pickups = [ArenaPickup(id: 9001, x: tank.x, y: tank.y, type: "ghost")]
            arena.step(input: GameInput(), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.tanks[0].ghostTime, Double(help.powerDuration), map)
            arena.snapshot.pickups = [ArenaPickup(id: 9002, x: tank.x, y: tank.y, type: "starman")]
            arena.step(input: GameInput(), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.tanks[0].starmanTime, Double(help.starDuration), map)
            arena.snapshot.pickups.removeAll()
            for _ in 2..<240 { arena.step(input: GameInput(), dt: 1 / 60) }
            XCTAssertEqual(arena.snapshot.pickups.first?.life, Double(help.groundLifetime), map)
        }
    }
    func testInfinityIgnoresFiniteFrequencyAndAllowedTypes() {
        var rules = RoomRules()
        rules.infinity = true
        rules.pickupRate = "off"
        rules.weapons = []
        rules.mapSize = "compact"
        let help = PowerupHelp(rules: rules)
        XCTAssertTrue(help.spawningEnabled)
        XCTAssertEqual(help.enabledKinds.count, 10)
        XCTAssertEqual(help.powerDuration, 15)
        XCTAssertEqual(help.starDuration, 8)
        XCTAssertEqual(help.groundLifetime, 30)
        XCTAssertFalse(help.description(for: "laser").contains("已关闭"))
        XCTAssertTrue(help.description(for: "rapid").contains("18 个迷宫格"))
    }
    func testGrenadeControlsAreOptIn() {
        let help = PowerupHelp(rules: .localDefaults())
        let description = help.description(for: "grenade")
        let tip = " 再次按下开火键即可提前引爆，松开后才能投掷下一枚。"
        XCTAssertTrue(description.contains("撞击或 10 秒引信结束时爆炸"))
        XCTAssertFalse(description.contains("开火键"))
        XCTAssertEqual(help.description(for: "grenade", includeGrenadeControls: true), description + tip)
    }
    func testDraftRulesDescribeDisabledTypesAndCurrentFrequency() {
        var rules = RoomRules()
        rules.infinity = false
        rules.pickupRate = "slow"
        rules.weapons = ["laser"]
        let help = PowerupHelp(rules: rules)
        XCTAssertTrue(help.summary.contains("已启用 1 种强化道具，共 10 种"))
        XCTAssertTrue(help.summary.contains("7–10"))
        XCTAssertTrue(help.description(for: "grenade").hasPrefix("此房间已关闭。"))
        XCTAssertFalse(help.description(for: "laser").contains("已关闭"))
        rules.pickupRate = "off"
        XCTAssertTrue(PowerupHelp(rules: rules).summary.contains("已关闭强化道具生成"))
    }
}
