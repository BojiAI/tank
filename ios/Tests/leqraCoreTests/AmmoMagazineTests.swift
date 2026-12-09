import Foundation
import XCTest

@testable import leqraCore

final class AmmoMagazineTests: XCTestCase {
    private func arena(finite: Bool) -> PracticeArena {
        let arena = PracticeArena(
            seed: 42, name: "REFILL", colorIndex: 0, botCount: 0,
            world: finite ? ArenaWorld(width: 1000, height: 1000) : nil)
        var rules = RoomRules()
        rules.infinity = !finite
        rules.pickupRate = "off"
        rules.infinityRandomBots = false
        arena.configure(rules: rules)
        arena.snapshot.tanks[0] = ArenaTank(id: 1, name: "REFILL", x: 42, y: 42)
        return arena
    }

    func testOnlyWeaponPickupsReplaceTheCurrentMagazine() {
        for kind in [
            "rapid", "scatter", "shield", "homing", "grenade", "speed", "laser", "cannon", "ghost", "starman",
        ] {
            var tank = ArenaTank(
                id: 1, cooldown: 0.5, cooldownTotal: 0.8, powerTime: 15,
                power: "cannon", charges: 1, ammoUsed: 3, grenades: 1, ammoEpoch: 9)
            PracticeArena.applyPower(tank: &tank, kind: kind)
            if ["shield", "speed", "ghost", "starman"].contains(kind) {
                XCTAssertEqual(tank.ammoEpoch, 9, kind)
                XCTAssertEqual(tank.cooldown, kind == "starman" ? 0 : 0.5, kind)
                XCTAssertEqual(tank.cooldownTotal, kind == "starman" ? 0 : 0.8, kind)
                XCTAssertEqual(tank.ammoUsed, 3, kind)
                XCTAssertEqual(tank.grenades, 1, kind)
                XCTAssertEqual(tank.charges, 1, kind)
                continue
            }
            XCTAssertEqual(tank.ammoEpoch, 10, kind)
            XCTAssertEqual(tank.cooldown, 0, kind)
            XCTAssertEqual(tank.cooldownTotal, 0, kind)
            XCTAssertEqual(tank.ammoUsed, 0, kind)
            XCTAssertEqual(tank.grenades, 0, kind)
            XCTAssertEqual(tank.charges, tank.power == "rapid" ? 0 : tank.power == "scatter" ? 5 : 3, kind)
            XCTAssertEqual(tank.machineRounds, kind == "rapid" ? 180 : 0, kind)
        }
        var standard = ArenaTank(cooldown: 0.3, ammoUsed: 5)
        PracticeArena.applyPower(tank: &standard, kind: "speed")
        XCTAssertEqual(
            PilotReadout(tank: standard, snapshot: ArenaSnapshot(tanks: [standard]), infinity: true)
                .available, 0)
    }

    func testCollectingAShieldPreservesTheExistingShotAndCooldown() throws {
        for finite in [false, true] {
            let arena = arena(finite: finite)
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            let old = try XCTUnwrap(arena.snapshot.bullets.first)
            let tank = arena.snapshot.tanks[0]
            arena.snapshot.pickups = [ArenaPickup(id: 9999, x: tank.x, y: tank.y, type: "shield")]
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.tanks[0].ammoEpoch, 0)
            XCTAssertEqual(arena.snapshot.bullets.map(\.id), [old.id])
            XCTAssertEqual(arena.snapshot.tanks[0].ammoUsed, 1)
        }
    }

    func testSimultaneousExpiryChangesTheMagazineOnlyIfTheWeaponExpires() {
        for finite in [false, true] {
            for weaponExpires in [false, true] {
                let arena = arena(finite: finite)
                arena.snapshot.tanks[0] = ArenaTank(
                    id: 1, x: 42, y: 42, cooldown: 0.8, cooldownTotal: 0.8,
                    powerTime: weaponExpires ? 0.001 : 15, shield: 0.001, speedTime: 0.001,
                    ghostTime: 0.001, starmanTime: 0.001, power: "cannon", charges: 1,
                    shieldCharges: 1, speedStacks: 5, ammoUsed: 3, ammoEpoch: 7)
                arena.step(input: GameInput(), dt: 1 / 60)
                let tank = arena.snapshot.tanks[0]
                XCTAssertEqual(tank.ammoEpoch, weaponExpires ? 8 : 7)
                XCTAssertEqual(tank.cooldown, weaponExpires ? 0 : 0.8 - 1 / 60, accuracy: 1e-9)
                XCTAssertEqual(tank.power, weaponExpires ? "" : "cannon")
                XCTAssertEqual(tank.charges, weaponExpires ? 0 : 1)
                XCTAssertEqual(tank.shield, 0)
                XCTAssertEqual(tank.speedTime, 0)
                XCTAssertEqual(tank.ghostTime, 0)
                XCTAssertEqual(tank.starmanTime, 0)
                XCTAssertEqual(tank.ammoUsed, 0)
            }
        }
    }

    func testPassiveTimersLeaveTheCurrentWeaponIntact() {
        for finite in [false, true] {
            for timer in ["weapon", "shield", "speed", "ghost", "starman"] {
                let arena = arena(finite: finite)
                var tank = ArenaTank(
                    id: 1, x: 42, y: 42, cooldown: 0.8, powerTime: 15, power: "cannon", charges: 1,
                    ammoEpoch: 7)
                switch timer {
                case "weapon": tank.powerTime = 0.001
                case "shield":
                    tank.shield = 0.001
                    tank.shieldCharges = 1
                case "speed":
                    tank.speedTime = 0.001
                    tank.speedStacks = 5
                case "ghost": tank.ghostTime = 0.001
                default: tank.starmanTime = 0.001
                }
                arena.snapshot.tanks[0] = tank
                arena.step(input: GameInput(), dt: 1 / 60)
                XCTAssertEqual(arena.snapshot.tanks[0].ammoEpoch, timer == "weapon" ? 8 : 7, timer)
                XCTAssertEqual(
                    arena.snapshot.tanks[0].cooldown, timer == "weapon" ? 0 : 0.8 - 1 / 60, accuracy: 1e-9,
                    timer)
                XCTAssertEqual(arena.snapshot.tanks[0].charges, timer == "weapon" ? 0 : 1, timer)
            }
        }
    }

    func testEveryWeaponDepletionImmediatelyRestoresTheStandardMagazine() {
        for finite in [false, true] {
            for weapon in ["rapid", "scatter", "homing", "grenade", "laser", "cannon"] {
                let arena = arena(finite: finite)
                arena.snapshot.tanks[0] = ArenaTank(
                    id: 1, x: 42, y: 42, powerTime: 15,
                    power: weapon, charges: 1, machineRounds: weapon == "rapid" ? 1 : 0, ammoEpoch: 4)
                arena.step(input: GameInput(fire: true), dt: 1 / 60)
                let tank = arena.snapshot.tanks[0]
                XCTAssertEqual(tank.power, "", weapon)
                XCTAssertEqual(tank.ammoEpoch, 5, weapon)
                let reload = weapon == "grenade" ? 0.8 : weapon == "homing" ? 0.36 : 0.34
                XCTAssertEqual(tank.cooldown, reload, weapon)
                XCTAssertEqual(tank.cooldownTotal, reload, weapon)
                XCTAssertEqual(tank.ammoUsed, 0, weapon)
                XCTAssertEqual(tank.grenades, weapon == "grenade" ? 1 : 0, weapon)
                XCTAssertEqual(
                    PilotReadout(tank: tank, snapshot: arena.snapshot, infinity: !finite).available, 5, weapon
                )
                XCTAssertFalse(
                    arena.snapshot.bullets.contains { $0.kind.isEmpty && $0.ammoEpoch == 5 },
                    "No same-tick standard shot after the final charge: \(weapon)")
                for _ in 0..<Int(ceil(reload * 60)) { arena.step(input: GameInput(fire: true), dt: 1 / 60) }
                XCTAssertTrue(
                    arena.snapshot.bullets.contains { $0.kind.isEmpty && $0.ammoEpoch == 5 }, weapon)
            }
        }
    }

    func testHeldFireReturnsToStandardAmmoAcrossWeaponDepletionAndPassiveExpiry() {
        for finite in [false, true] {
            for weapon in ["rapid", "scatter", "homing", "grenade", "laser", "cannon"] {
                for expires in [false, true] {
                    let arena = arena(finite: finite)
                    arena.snapshot.tanks[0] = ArenaTank(
                        id: 1, x: 42, y: 42,
                        cooldown: expires ? 999 : 0, powerTime: expires ? 0.025 : 15,
                        power: weapon, charges: expires ? 3 : 1,
                        machineRounds: weapon == "rapid" ? (expires ? 100 : 1) : 0, ammoEpoch: 4)
                    var feedback = LocalFireFeedback()
                    _ = feedback.setFire(true, tank: arena.snapshot.tanks[0], generation: 1, now: 1)
                    arena.step(input: GameInput(fire: true), dt: 1 / 60)
                    arena.step(input: GameInput(fire: true), dt: 1 / 60)
                    if !expires {
                        let remaining = Int(ceil(arena.snapshot.tanks[0].cooldown * 60))
                        for _ in 0..<remaining { arena.step(input: GameInput(fire: true), dt: 1 / 60) }
                    }
                    let restored = arena.snapshot.tanks[0]
                    let label = "\(weapon), finite=\(finite), expires=\(expires)"
                    XCTAssertEqual(restored.power, "", label)
                    XCTAssertEqual(restored.ammoEpoch, 5, label)
                    XCTAssertGreaterThan(restored.cooldown, 0, label)
                    XCTAssertEqual(restored.ammoUsed, 1, label)
                    XCTAssertFalse(LocalFireFeedback.ammoUnavailable(for: restored), label)
                    XCTAssertFalse(feedback.setFire(true, tank: restored, generation: 1, now: 2), label)
                    let tank = arena.snapshot.tanks[0]
                    arena.snapshot.pickups = [ArenaPickup(id: 9999, x: tank.x, y: tank.y, type: "shield")]
                    arena.step(input: GameInput(fire: true), dt: 1 / 60)
                    arena.snapshot.tanks[0].shield = 0.001
                    for _ in 0..<5 { arena.step(input: GameInput(fire: true), dt: 1 / 60) }
                    XCTAssertEqual(arena.snapshot.tanks[0].ammoEpoch, 5, label)
                    XCTAssertTrue(
                        arena.snapshot.bullets.contains { $0.kind.isEmpty && $0.ammoEpoch == 5 }, label)
                    XCTAssertEqual(arena.snapshot.tanks[0].ammoUsed, 1, label)
                }
            }
        }
    }

    func testPassiveBuffExpiryKeepsTheCurrentWeaponFiringWhileHeld() {
        for finite in [false, true] {
            for weapon in ["rapid", "scatter", "homing", "grenade", "laser", "cannon"] {
                for buff in ["shield", "speed", "ghost", "starman"] {
                    let arena = arena(finite: finite)
                    arena.snapshot.tanks[0] = ArenaTank(
                        id: 1, x: 42, y: 42, powerTime: 15,
                        power: weapon, charges: 3, machineRounds: weapon == "rapid" ? 100 : 0, ammoEpoch: 4)
                    arena.step(input: GameInput(fire: true), dt: 1 / 60)
                    let firstShots = arena.snapshot.bullets.map(\.id)
                    let firstCharges = arena.snapshot.tanks[0].charges
                    switch buff {
                    case "shield":
                        arena.snapshot.tanks[0].shield = 0.001
                        arena.snapshot.tanks[0].shieldCharges = 1
                    case "speed":
                        arena.snapshot.tanks[0].speedTime = 0.001
                        arena.snapshot.tanks[0].speedStacks = 1
                    case "ghost": arena.snapshot.tanks[0].ghostTime = 0.001
                    default: arena.snapshot.tanks[0].starmanTime = 0.001
                    }
                    arena.step(input: GameInput(fire: true), dt: 1 / 60)
                    XCTAssertEqual(arena.snapshot.tanks[0].power, weapon)
                    XCTAssertEqual(arena.snapshot.tanks[0].ammoEpoch, 4)
                    XCTAssertEqual(arena.snapshot.tanks[0].charges, firstCharges)
                    if weapon == "rapid" {
                        XCTAssertEqual(arena.snapshot.bullets.dropLast().map(\.id), firstShots)
                        XCTAssertEqual(arena.snapshot.tanks[0].machineRounds, 98)
                    } else {
                        XCTAssertEqual(arena.snapshot.bullets.map(\.id), firstShots)
                    }
                    XCTAssertEqual(arena.snapshot.tanks[0].ammoUsed, arena.snapshot.bullets.count, weapon)
                    if weapon == "grenade" { XCTAssertEqual(arena.snapshot.tanks[0].grenades, 1) }
                }
            }
        }
    }

    func testFreshPressOnTheWeaponExpiryTickStillFiresStandardAmmo() {
        for finite in [false, true] {
            for weapon in ["rapid", "scatter", "homing", "grenade", "laser", "cannon"] {
                let arena = arena(finite: finite)
                arena.snapshot.tanks[0] = ArenaTank(
                    id: 1, x: 42, y: 42,
                    powerTime: 0.001, power: weapon, charges: 3, ammoEpoch: 4)
                arena.step(input: GameInput(fire: true), dt: 1 / 60)
                XCTAssertEqual(arena.snapshot.tanks[0].power, "")
                XCTAssertEqual(arena.snapshot.tanks[0].ammoEpoch, 5)
                XCTAssertTrue(
                    arena.snapshot.bullets.contains { $0.kind.isEmpty && $0.ammoEpoch == 5 }, weapon)
            }
        }
    }

    func testCapturedReleaseAndRepressBetweenTicksUnlocksEveryDepletedWeapon() {
        for finite in [false, true] {
            for weapon in ["rapid", "scatter", "homing", "grenade", "laser", "cannon"] {
                for endsReleased in [false, true] {
                    let arena = arena(finite: finite)
                    arena.snapshot.tanks[0] = ArenaTank(
                        id: 1, x: 42, y: 42, powerTime: 15,
                        power: weapon, charges: 1, machineRounds: weapon == "rapid" ? 1 : 0, ammoEpoch: 4)
                    arena.captureFire(true, player: 1)
                    arena.step(input: GameInput(fire: true), dt: 1 / 60)
                    XCTAssertEqual(arena.snapshot.tanks[0].power, "")
                    arena.captureFire(false, player: 1)
                    for _ in 0..<48 { arena.step(input: GameInput(), dt: 1 / 60) }
                    arena.captureFire(true, player: 1)
                    if endsReleased { arena.captureFire(false, player: 1) }
                    arena.step(input: GameInput(fire: !endsReleased), dt: 1 / 60)
                    if weapon == "grenade" {
                        XCTAssertFalse(
                            arena.snapshot.bullets.contains { $0.kind.isEmpty },
                            "A quick press pops the final grenade instead")
                        arena.captureFire(false, player: 1)
                        arena.captureFire(true, player: 1)
                        if endsReleased { arena.captureFire(false, player: 1) }
                        arena.step(input: GameInput(fire: !endsReleased), dt: 1 / 60)
                    }
                    XCTAssertEqual(
                        arena.snapshot.bullets.filter { $0.kind.isEmpty && $0.ammoEpoch == 5 }.count, 1,
                        weapon)
                    for _ in 0..<5 { arena.step(input: GameInput(fire: !endsReleased), dt: 1 / 60) }
                    XCTAssertEqual(
                        arena.snapshot.bullets.filter { $0.kind.isEmpty && $0.ammoEpoch == 5 }.count, 1,
                        weapon)
                }
            }
        }
    }

    func testCapturedQuickTapIsConsumedOnceAndResetDoesNotDeferIt() {
        for finite in [false, true] {
            let arena = arena(finite: finite)
            arena.snapshot.tanks[0].power = "grenade"
            arena.snapshot.tanks[0].powerTime = 15
            arena.snapshot.tanks[0].charges = 3
            arena.captureFire(true, player: 1)
            arena.captureFire(false, player: 1)
            arena.step(input: GameInput(), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.bullets.filter { $0.kind == "grenade" }.count, 1)
            arena.step(input: GameInput(), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.bullets.filter { $0.kind == "grenade" }.count, 1)
            arena.captureFire(true, player: 1)
            arena.resetFireInput(player: 1)
            arena.step(input: GameInput(), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.bullets.filter { $0.kind == "grenade" }.count, 1)
            arena.snapshot.tanks[0].hp = 0
            arena.captureFire(true, player: 1)
            arena.snapshot.tanks[0].hp = 1
            arena.step(input: GameInput(), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.bullets.filter { $0.kind == "grenade" }.count, 1)
        }
    }

    func testFixedArenaForwardsRealPressEdgesOnlyDuringGameplay() {
        var rules = RoomRules()
        rules.pickupRate = "off"
        let fixed = FixedArena(rules: rules, name: "EDGE", colorIndex: 0, botCount: 1, seed: 42)
        fixed.captureFire(true, player: 1)
        fixed.captureFire(false, player: 1)
        for _ in 0..<180 { fixed.step(input: GameInput(), dt: 1 / 60) }
        XCTAssertTrue(fixed.snapshot.bullets.isEmpty)
        fixed.combat.snapshot.tanks[0] = ArenaTank(
            id: 1, x: 42, y: 42, powerTime: 15, power: "grenade", charges: 3)
        fixed.combat.snapshot.tanks[1].cooldown = 999
        fixed.captureFire(true, player: 1)
        fixed.captureFire(false, player: 1)
        fixed.step(input: GameInput(), dt: 1 / 60)
        XCTAssertEqual(fixed.snapshot.bullets.filter { $0.kind == "grenade" }.count, 1)
        fixed.captureFire(true, player: 1)
        fixed.resetFireInput(player: 1)
        fixed.step(input: GameInput(), dt: 1 / 60)
        XCTAssertEqual(fixed.snapshot.bullets.filter { $0.kind == "grenade" }.count, 1)
    }

    func testLastGrenadeKeepsRemoteControlAcrossShieldPickupAndExpiry() throws {
        for finite in [false, true] {
            let arena = arena(finite: finite)
            arena.snapshot.tanks[0] = ArenaTank(
                id: 1, x: 42, y: 42,
                powerTime: 15, power: "grenade", charges: 1, ammoEpoch: 4)
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            let grenade = try XCTUnwrap(arena.snapshot.bullets.first { $0.kind == "grenade" })
            XCTAssertEqual(grenade.ammoEpoch, 4)
            XCTAssertEqual(arena.snapshot.tanks[0].power, "")
            XCTAssertEqual(arena.snapshot.tanks[0].ammoEpoch, 5)
            for _ in 0..<48 { arena.step(input: GameInput(fire: true), dt: 1 / 60) }
            XCTAssertTrue(arena.snapshot.bullets.contains { $0.kind.isEmpty && $0.ammoEpoch == 5 })
            let tank = arena.snapshot.tanks[0]
            arena.snapshot.pickups = [ArenaPickup(id: 9999, x: tank.x, y: tank.y, type: "shield")]
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.tanks[0].ammoEpoch, 5)
            arena.snapshot.tanks[0].shield = 0.001
            for _ in 0..<5 { arena.step(input: GameInput(fire: true), dt: 1 / 60) }
            XCTAssertEqual(arena.snapshot.tanks[0].ammoEpoch, 5)
            XCTAssertTrue(arena.snapshot.bullets.contains { $0.kind.isEmpty && $0.ammoEpoch == 5 })
            XCTAssertTrue(arena.snapshot.bullets.contains { $0.id == grenade.id && $0.life > 0 })
            arena.step(input: GameInput(), dt: 1 / 60)
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            XCTAssertTrue(arena.snapshot.bullets.contains { $0.kind.isEmpty && $0.ammoEpoch == 5 })
            XCTAssertFalse(arena.snapshot.bullets.contains { $0.id == grenade.id })
            XCTAssertEqual(arena.snapshot.tanks[0].ammoUsed, 1)
        }
    }

    func testOldProjectileStillHitsAfterPickupAndRespawnAdvancesTheEpoch() throws {
        let arena = arena(finite: true)
        arena.snapshot.tanks.append(ArenaTank(id: 2, name: "TARGET", x: 210, y: 42, cooldown: 999))
        arena.step(input: GameInput(fire: true), dt: 1 / 60)
        XCTAssertEqual(arena.snapshot.bullets.first?.ammoEpoch, 0)
        PracticeArena.applyPower(tank: &arena.snapshot.tanks[0], kind: "shield")
        for _ in 0..<40 { arena.step(input: GameInput(), dt: 1 / 60) }
        XCTAssertEqual(arena.snapshot.tanks[1].hp, 0)
        XCTAssertEqual(arena.snapshot.tanks[0].score, 1)
        arena.snapshot.tanks[0].hp = 0
        arena.snapshot.tanks[0].respawnTime = 0
        arena.snapshot.tanks[0].ammoEpoch = ArenaTank.maximumAmmoEpoch
        arena.step(input: GameInput(), dt: 1 / 60)
        XCTAssertEqual(arena.snapshot.tanks[0].ammoEpoch, 1)
        XCTAssertEqual(arena.snapshot.tanks[0].ammoUsed, 0)
    }

    func testBreakingTheLastShieldChargePreservesTheMagazineAndHitGeometry() {
        let arena = arena(finite: true)
        arena.snapshot.tanks.append(
            ArenaTank(
                id: 2, name: "TARGET", x: 210, y: 42,
                cooldown: 999, powerTime: 15, shield: 15, power: "cannon", charges: 1, shieldCharges: 1,
                ammoEpoch: 5))
        arena.step(input: GameInput(fire: true), dt: 1 / 60)
        for _ in 0..<40 { arena.step(input: GameInput(), dt: 1 / 60) }
        let target = arena.snapshot.tanks[1]
        XCTAssertEqual(target.hp, 1)
        XCTAssertEqual(target.shieldCharges, 0)
        XCTAssertEqual(target.ammoEpoch, 5)
        XCTAssertEqual(target.charges, 1)
        XCTAssertEqual(target.cooldown, 999 - 41 / 60, accuracy: 1e-9)
        XCTAssertEqual(target.x, 210)
        XCTAssertEqual(target.y, 42)
    }

    func testStarmanRecyclingOnlyTrimsTheCurrentMagazineAndLeavesOldShotsAlive() {
        let arena = arena(finite: true)
        PracticeArena.applyPower(tank: &arena.snapshot.tanks[0], kind: "cannon")
        PracticeArena.applyPower(tank: &arena.snapshot.tanks[0], kind: "starman")
        for _ in 0..<116 { arena.step(input: GameInput(fire: true), dt: 1 / 60) }
        let previous = Set(arena.snapshot.bullets.map(\.id))
        let epoch = arena.snapshot.tanks[0].ammoEpoch
        XCTAssertEqual(previous.count, 115)
        PracticeArena.applyPower(tank: &arena.snapshot.tanks[0], kind: "cannon")
        for _ in 0..<130 { arena.step(input: GameInput(fire: true), dt: 1 / 60) }
        XCTAssertTrue(previous.isSubset(of: Set(arena.snapshot.bullets.map(\.id))))
        XCTAssertEqual(arena.snapshot.bullets.filter { $0.ammoEpoch != epoch }.count, 115)
        XCTAssertEqual(arena.snapshot.tanks[0].ammoUsed, 0)
    }

    func testRefillStartsAFreshGrenadeCycleAndLeavesOldGrenadesOnTheirFuse() throws {
        for finite in [false, true] {
            let arena = arena(finite: finite)
            PracticeArena.applyPower(tank: &arena.snapshot.tanks[0], kind: "grenade")
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            let old = try XCTUnwrap(arena.snapshot.bullets.first { $0.kind == "grenade" })
            // A refill starts a fresh bank and held Fire may immediately throw
            // into it; the old bank is not accidentally detonated.
            PracticeArena.applyPower(tank: &arena.snapshot.tanks[0], kind: "grenade")
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.bullets.count, 2)
            XCTAssertEqual(arena.snapshot.tanks[0].grenades, 1)
            arena.step(input: GameInput(), dt: 1 / 60)
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.bullets.filter { $0.kind == "grenade" }.map(\.id), [old.id])
            XCTAssertEqual(arena.snapshot.tanks[0].grenades, 0)
            arena.step(input: GameInput(), dt: 1 / 60)
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.bullets.filter { $0.kind == "grenade" }.map(\.id), [old.id])
            XCTAssertEqual(arena.snapshot.tanks[0].grenades, 0)
            let previousEffect = arena.snapshot.effects.map(\.id).max() ?? 0
            var naturalBlast = false
            for _ in 0..<105 {
                arena.step(input: GameInput(), dt: 0.1)
                naturalBlast =
                    naturalBlast
                    || arena.snapshot.effects.contains { $0.id > previousEffect && $0.kind == "blast" }
            }
            XCTAssertFalse(arena.snapshot.bullets.contains { $0.id == old.id })
            XCTAssertTrue(naturalBlast)
        }
    }

    func testStandardSlotsSurviveWeaponSwapsAndStarmanUntilRespawn() {
        for finite in [false, true] {
            let arena = arena(finite: finite)
            PracticeArena.applyPower(tank: &arena.snapshot.tanks[0], kind: "starman")
            for _ in 0..<8 { arena.step(input: GameInput(fire: true), dt: 1 / 60) }
            let ids = arena.snapshot.bullets.map(\.id)
            XCTAssertEqual(ids.count, 5)
            XCTAssertEqual(arena.snapshot.tanks[0].ammoUsed, 5)
            XCTAssertTrue(arena.snapshot.boostedBulletIds.isEmpty)
            PracticeArena.applyPower(tank: &arena.snapshot.tanks[0], kind: "laser")
            arena.snapshot.tanks[0].starmanTime = 0
            arena.snapshot.tanks[0].powerTime = 0.001
            arena.step(input: GameInput(fire: true), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.tanks[0].power, "")
            XCTAssertEqual(arena.snapshot.tanks[0].ammoUsed, 5)
            XCTAssertEqual(arena.snapshot.bullets.map(\.id), ids)
            arena.snapshot.tanks[0].hp = 0
            arena.snapshot.tanks[0].respawnTime = 0
            arena.step(input: GameInput(), dt: 1 / 60)
            XCTAssertEqual(arena.snapshot.tanks[0].ammoUsed, 0)
            XCTAssertEqual(arena.snapshot.bullets.map(\.id), ids)
        }
    }

    func testReadoutCountsOnlyCurrentMagazineBulletsAndGrenades() {
        let tank = ArenaTank(id: 1, powerTime: 15, power: "grenade", charges: 3, ammoEpoch: 3)
        let old = ArenaBullet(id: 1, owner: 1, kind: "grenade", life: 8, ammoEpoch: 2)
        let current = ArenaBullet(id: 2, owner: 1, kind: "grenade", life: 4, ammoEpoch: 3)
        for infinity in [false, true] {
            let stale = PilotReadout(
                tank: tank, snapshot: ArenaSnapshot(tanks: [tank], bullets: [old]), infinity: infinity)
            XCTAssertEqual(stale.available, 3)
            XCTAssertEqual(stale.fireHint, "按住投掷")
            if !infinity {
                let active = PilotReadout(
                    tank: tank, snapshot: ArenaSnapshot(tanks: [tank], bullets: [old, current]),
                    infinity: false)
                XCTAssertEqual(active.available, 2)
                XCTAssertEqual(active.fireHint, "按住投掷，点按引爆")
            }
        }
    }
}
