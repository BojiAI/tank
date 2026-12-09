import Foundation

/// Native, deterministic Infinity practice. Online damage and scoring always
/// come from the Go server. Practice bots use bounded local pathfinding.
public final class PracticeArena {
    public let maze: InfiniteMaze
    public var onRoundResults: (([LocalRoundOutcome]) -> Void)?
    var roundCombat = LocalCombatLedger()
    private var roundKills: [LocalRoundOutcome.Kill] = []
    public let localID = 1
    public private(set) var secondaryLocalID: Int?
    public internal(set) var snapshot = ArenaSnapshot()
    var respawnsEnabled = true
    var respawnDelay = 1.0
    var killScoring = true
    var friendlyFire = false
    var respawnLocation: ((ArenaTank) -> (x: Double, y: Double))?
    var botGoal: ((ArenaTank) -> (x: Double, y: Double)?)?
    /// Opt-in deterministic UI diagnostics; ordinary practice bots remain active.
    public var botsStationary = false
    private var pickupRate = "normal"
    private var enabledPickups = PracticeArena.pickupKinds
    private var botDifficulty = "normal"
    private var powerDuration = 15.0
    private var starDuration = 8.0
    private var activeRules: RoomRules?
    private let stationaryTankID: Int?
    private var roamingIDs = Set<Int>()
    private var parkedRoamers: [Int: ArenaTank] = [:]
    private var roamingReadyAt: [Int: Double] = [:]
    private var hasConfiguredRules = false
    private var randomState: UInt32
    private var time = 0.0
    private var nextPickup = 0.0
    private var nextRoamingWave = 0.0
    private var nextRoamingNumber = 1
    private var nextRoamingID = 1
    private var nextID = 1
    private var nextEffect = 0
    private var effectTimes: [Int: Double] = [:]
    private var held: [Int: Bool] = [:]
    private var capturedFireDown: Set<Int> = []
    private var pendingFirePresses: Set<Int> = []
    private var fireReleaseRequired: Set<Int> = []
    private var movementInputs: [Int: GameInput] = [:]
    private var botCourses: [Int: (x: Double, y: Double)] = [:]
    private var botDecisions: [Int: Double] = [:]
    private var dumbBots: [Int: (spawnSerial: Int, brain: DumbBotBrain)] = [:]
    private var nextBoostEffects: [Int: Double] = [:]
    private let motionPresenter = TankMotionPresenter()
    private let secondaryMotionPresenter = TankMotionPresenter()
    private let flightPresenter = CannonFlightPresenter()
    private var impactContext: (id: Int, kind: String, tick: Double)?
    public var hasPendingProjectileFlights: Bool { flightPresenter.hasPending }
    private struct Projectile {
        struct Victim: Hashable {
            let id: Int
            let spawn: Int
        }
        var wire: ArenaBullet
        var age = 0.0
        var seekDelay = 0.0
        var boosted = false
        var rangeLeft: Double?
        var flightPoints: [CannonFlightPoint] = []
        var flightBirth = CannonFlightPoint(x: 0, y: 0, tick: 0)
        var flightTick = 0.0
        var cannonVictims: Set<Victim> = []
        var radius: Double { PracticeArena.spec(wire.kind).radius }
    }
    private var projectiles: [Projectile] = []
    private static let pickupKinds = [
        "rapid", "scatter", "shield", "homing", "grenade", "speed", "laser", "cannon", "ghost", "starman",
    ]

    public init(
        seed: UInt32 = 0x1e9a_2026, name: String, colorIndex: Int,
        botCount: Int = 8, difficulty: String = "normal", world: ArenaWorld? = nil,
        initialTanks: [ArenaTank]? = nil,
        secondaryPlayer: NativeSeatSpec? = nil, respawnsEnabled: Bool = true, stationaryTankID: Int? = nil
    ) {
        maze = world.map { InfiniteMaze(world: $0) } ?? InfiniteMaze(seed: seed)
        botDifficulty = difficulty
        self.respawnsEnabled = respawnsEnabled
        self.stationaryTankID = stationaryTankID
        randomState = seed == 0 ? 1 : seed
        snapshot.tanks = [
            ArenaTank(
                id: localID, name: name, x: 42, y: 42,
                colorIndex: GamePalette.index(colorIndex), spawnProtected: true,
                spawnSerial: 1, invulnerable: 1)
        ]
        let secondary = secondaryPlayer.flatMap { $0.spectating ? nil : $0 }
        if let secondary {
            secondaryLocalID = 2
            let point = spawnPoint(near: snapshot.tanks[0], minCells: 1, maxCells: 2)
            snapshot.tanks.append(
                ArenaTank(
                    id: 2, name: CallsignPolicy.clean(secondary.name), x: point.x, y: point.y,
                    colorIndex: GamePalette.index(secondary.colorIndex ?? colorIndex + 1),
                    team: max(0, min(4, secondary.team)),
                    spawnProtected: true, spawnSerial: 1, invulnerable: 1))
        }
        let lastHumanID = secondaryLocalID ?? localID
        let limit = secondary == nil ? (world == nil ? 24 : 7) : 6
        for number in 0..<max(0, min(limit, botCount)) {
            let number = number + 1
            let id = lastHumanID + number
            let origin = snapshot.tanks[0]
            let point = spawnPoint(near: origin, minCells: 2, maxCells: 5)
            snapshot.tanks.append(
                ArenaTank(
                    id: id, name: String(format: "Rover %02d", number),
                    x: point.x, y: point.y, angle: unitRandom() * 2 * .pi - .pi,
                    colorIndex: GamePalette.index(colorIndex + number), bot: true,
                    spawnProtected: true, spawnSerial: 1, invulnerable: 1, difficulty: difficulty))
            roamingIDs.insert(id)
            if difficulty == "dumb" { dumbBots[id] = (1, DumbBotBrain(spawnedAt: 0)) }
        }
        if let initialTanks {
            snapshot.tanks = initialTanks
            roamingIDs.removeAll()
            dumbBots.removeAll()
            if !initialTanks.contains(where: { $0.id == secondaryLocalID && !$0.bot }) {
                secondaryLocalID = nil
            }
        }
        snapshot.players = snapshot.tanks.filter { !$0.bot }.count
        updateStandings()
    }

    public func configurePilot(
        id: Int, name: String, colorIndex: Int, team: Int = 0, difficulty: String = "normal"
    ) {
        guard !hasConfiguredRules || !roamingIDs.contains(id) else { return }
        guard let index = snapshot.tanks.firstIndex(where: { $0.id == id }) else { return }
        snapshot.tanks[index].name = String(name.prefix(16))
        let team = activeRules?.teamMode == "ffa" ? 0 : max(0, min(4, team))
        let paint =
            team > 0
            ? activeRules?.teamColors.indices.contains(team - 1) == true
                ? activeRules!.teamColors[team - 1] : colorIndex : colorIndex
        snapshot.tanks[index].colorIndex = GamePalette.index(paint)
        snapshot.tanks[index].team = team
        if snapshot.tanks[index].difficulty != difficulty {
            snapshot.tanks[index].difficulty = difficulty
            dumbBots.removeValue(forKey: id)
            if difficulty == "dumb" {
                dumbBots[id] = (snapshot.tanks[index].spawnSerial, DumbBotBrain(spawnedAt: time))
            }
            botDecisions.removeValue(forKey: id)
            botCourses.removeValue(forKey: id)
        }
        updateStandings()
    }

    public func configure(rules: RoomRules) {
        activeRules = rules
        snapshot.rules = rules
        friendlyFire = rules.friendlyFire
        if let world = maze.world {
            pickupRate = rules.pickupRate
            enabledPickups = rules.weapons.filter { Self.pickupKinds.contains($0) }
            powerDuration = world.cols * world.rows >= 168 ? 15 : 10
            let area = world.cols * world.rows
            starDuration = area >= 336 ? 8 : area >= 224 ? 7 : area >= 168 ? 6 : area >= 120 ? 5 : 4
        } else {
            // Infinity has its own fixed pickup population, independent of the
            // finite-room frequency and arsenal saved in these shared rules.
            if hasConfiguredRules {
                parkRoamingBots(roamingIDs)
            }
            hasConfiguredRules = true
            roamingIDs.removeAll()
            for index in snapshot.tanks.indices {
                snapshot.tanks[index].team =
                    rules.teamMode == "teams"
                    ? (snapshot.tanks[index].team > 0 ? snapshot.tanks[index].team : index % 2 + 1) : 0
                if snapshot.tanks[index].team > 0 {
                    let team = snapshot.tanks[index].team - 1
                    if rules.teamColors.indices.contains(team) {
                        snapshot.tanks[index].colorIndex = rules.teamColors[team]
                    }
                }
            }
            for (offset, id) in parkedRoamers.keys.sorted().enumerated() {
                guard var tank = parkedRoamers[id] else { continue }
                tank.team =
                    rules.teamMode == "teams"
                    ? (tank.team > 0 ? tank.team : (snapshot.tanks.count + offset) % 2 + 1) : 0
                if tank.team > 0, rules.teamColors.indices.contains(tank.team - 1) {
                    tank.colorIndex = GamePalette.index(rules.teamColors[tank.team - 1])
                }
                parkedRoamers[id] = tank
            }
            nextRoamingWave = time
            nextRoamingID = max(
                nextRoamingID, max(snapshot.tanks.map(\.id).max() ?? 0, parkedRoamers.keys.max() ?? 0) + 1)
        }
        updateStandings()
    }

    func clearProjectiles() {
        projectiles.removeAll()
        snapshot.bullets.removeAll()
    }
    func refreshStandings() { updateStandings() }

    /// Real input edges can occur entirely between two simulation ticks.
    public func captureFire(_ down: Bool, player: Int) {
        if down {
            guard snapshot.tanks.contains(where: { $0.id == player && $0.hp > 0 }) else { return }
            if capturedFireDown.insert(player).inserted { pendingFirePresses.insert(player) }
        } else {
            capturedFireDown.remove(player)
            held[player] = false
            fireReleaseRequired.remove(player)
        }
    }

    public func resetFireInput(player: Int) {
        capturedFireDown.remove(player)
        pendingFirePresses.remove(player)
        held.removeValue(forKey: player)
        fireReleaseRequired.remove(player)
    }

    public func step(input: GameInput, secondaryInput: GameInput? = nil, dt: Double) {
        guard dt.isFinite, dt > 0, dt <= 0.1 else { return }
        guard !snapshot.tanks.isEmpty, snapshot.result == nil else { return }
        if time == 0 { nextPickup = maze.world == nil ? randomPickupDelay() : pickupInterval.lowerBound }
        time += dt
        snapshot.tick += 1
        snapshot.effects.removeAll { time - (effectTimes[$0.id] ?? 0) >= 0.15 }
        let liveEffects = Set(snapshot.effects.map(\.id))
        effectTimes = effectTimes.filter { liveEffects.contains($0.key) }
        populatePickups(dt: dt)
        retireDistantRoamingBots()
        var finishedLives = Set<Int>()
        for index in snapshot.tanks.indices {
            if snapshot.tanks[index].hp == 0 {
                guard respawnsEnabled else {
                    snapshot.tanks[index].respawnTime = 0
                    continue
                }
                snapshot.tanks[index].respawnTime = max(0, snapshot.tanks[index].respawnTime - dt)
                if snapshot.tanks[index].respawnTime <= 1e-9 {
                    if hasConfiguredRules && roamingIDs.contains(snapshot.tanks[index].id) {
                        finishedLives.insert(snapshot.tanks[index].id)
                    } else {
                        respawn(index)
                    }
                }
                continue
            }
            advanceEquipment(index, dt: dt)
        }
        parkRoamingBots(finishedLives)
        populateRoamingBots()
        let count = snapshot.tanks.count
        for offset in 0..<count {
            let index = (Int(snapshot.tick % UInt64(count)) + offset) % count
            let tank = snapshot.tanks[index]
            guard tank.hp > 0, tank.id != stationaryTankID else { continue }
            let controls =
                tank.bot
                ? botInput(index, dt: dt)
                : tank.id == localID
                    ? input : tank.id == secondaryLocalID ? secondaryInput ?? GameInput() : GameInput()
            movementInputs[snapshot.tanks[index].id] = controls
            move(tank: &snapshot.tanks[index], input: controls, dt: dt, ageStarman: false, ageGhost: false)
            collectPickups(index)
            weaponControl(index, fire: controls.fire)
        }
        starmanContacts()
        if let world = maze.world {
            for a in snapshot.tanks.indices {
                for b in snapshot.tanks.indices where b > a {
                    let first = snapshot.tanks[a]
                    let second = snapshot.tanks[b]
                    guard first.hp > 0, second.hp > 0 else { continue }
                    var dx = second.x - first.x
                    var dy = second.y - first.y
                    var distance = hypot(dx, dy)
                    let overlap = 34 - distance
                    guard overlap > 0 else { continue }
                    if first.ghostTime > 0 || second.ghostTime > 0 {
                        if maze.segmentBlocked(x: first.x, y: first.y, dx: dx, dy: dy) { continue }
                    }
                    if distance < 0.001 {
                        dx = 1
                        dy = 0
                        distance = 1
                    }
                    let firstShare =
                        first.id == stationaryTankID ? 0 : second.id == stationaryTankID ? 1.0 : 0.5
                    let secondShare = 1 - firstShare
                    if firstShare > 0 {
                        TankMovement.displace(
                            tank: &snapshot.tanks[a], dx: -dx / distance * overlap * firstShare,
                            dy: -dy / distance * overlap * firstShare, world: world)
                    }
                    if secondShare > 0 {
                        TankMovement.displace(
                            tank: &snapshot.tanks[b], dx: dx / distance * overlap * secondShare,
                            dy: dy / distance * overlap * secondShare, world: world)
                    }
                }
            }
        }
        var survivorCount = 0
        // This array is private to the simulation. Compact it in order rather
        // than allocating and growing a second projectile array every tick.
        for index in projectiles.indices {
            var projectile = projectiles[index]
            let span = min(
                dt, projectile.wire.life,
                projectile.rangeLeft.map { $0 / max(1, hypot(projectile.wire.vx, projectile.wire.vy)) }
                    ?? .infinity)
            projectile.wire.life -= span
            projectile.age += span
            if projectile.wire.kind != "cannon", projectile.flightTick - projectile.flightBirth.tick > 3 {
                projectile.flightBirth = CannonFlightPoint(
                    x: projectile.wire.x, y: projectile.wire.y, tick: projectile.flightTick)
                projectile.flightPoints.removeAll(keepingCapacity: false)
            }
            if projectile.wire.kind == "homing" || projectile.wire.kind == "grenade" {
                guide(&projectile, dt: span)
            }
            if projectile.wire.kind == "grenade" {
                let drag = Self.grenadeDragFactor(
                    lifeBefore: projectile.wire.life + span, lifeAfter: projectile.wire.life)
                projectile.wire.vx *= drag
                projectile.wire.vy *= drag
            }
            guard advance(&projectile, dt: span) else { continue }
            if projectile.wire.life > 1e-9 && (projectile.rangeLeft ?? 1) > 1e-7 {
                projectiles[survivorCount] = projectile
                survivorCount += 1
            } else if projectile.wire.kind == "grenade" {
                detonate(projectile.wire, flight: terminalFlight(projectile))
            } else if projectile.wire.kind == "homing" && maze.world != nil {
                effect("impact", x: projectile.wire.x, y: projectile.wire.y, owner: projectile.wire.owner)
            }
        }
        projectiles.removeLast(projectiles.count - survivorCount)
        snapshot.bullets = projectiles.map(\.wire)
        snapshot.pickups.removeAll { $0.life <= 0 }
        updateStandings()
        if let onRoundResults {
            if let result = snapshot.result {
                let outcomes = LocalRoundOutcome.terminal(
                    tanks: snapshot.tanks, winner: result.id, team: result.team)
                onRoundResults(roundCombat.settle(outcomes))
            } else if roundCombat.hasCombat {
                let outcomes = LocalRoundOutcome.encounters(
                    roundKills, primary: localID, secondary: secondaryLocalID)
                onRoundResults(roundCombat.settle(outcomes))
            }
        }
        roundKills.removeAll(keepingCapacity: true)
    }

    /// Smooth presentation between deterministic 60 Hz simulation ticks.
    /// `fraction` is the remaining fraction of one tick, clamped to 0...1.
    /// Prediction changes only this returned copy, never damage or score.
    public func presentationSnapshot(
        fraction: Double, localInput: GameInput? = nil, secondaryInput: GameInput? = nil,
        now: Double = ProcessInfo.processInfo.systemUptime
    ) -> ArenaSnapshot {
        guard fraction.isFinite, fraction >= 0, snapshot.result == nil else {
            motionPresenter.reset()
            secondaryMotionPresenter.reset()
            var result = snapshot
            flightPresenter.accept(result.effects, throughTick: Double(snapshot.tick), tanks: snapshot.tanks)
            flightPresenter.append(
                to: &result.bullets, tick: Double(snapshot.tick), now: now, localID: localID,
                secondaryLocalID: secondaryLocalID)
            flightPresenter.applyContacts(to: &result.tanks)
            result.effects = flightPresenter.effects(result.effects)
            return result
        }
        let fraction = min(fraction, 1)
        let dt = fraction / 60
        var result = snapshot
        for index in result.tanks.indices where result.tanks[index].hp > 0 {
            let id = result.tanks[index].id
            let input =
                id == localID
                ? localInput ?? movementInputs[id] ?? GameInput()
                : id == secondaryLocalID
                    ? secondaryInput ?? movementInputs[id] ?? GameInput() : movementInputs[id] ?? GameInput()
            result.tanks[index] = present(
                result.tanks[index], input: input, fraction: fraction,
                local: id == localID || id == secondaryLocalID)
        }
        if !result.tanks.contains(where: { $0.id == localID && $0.hp > 0 }) { motionPresenter.reset() }
        if !result.tanks.contains(where: { $0.id == secondaryLocalID && $0.hp > 0 }) {
            secondaryMotionPresenter.reset()
        }
        if dt > 0 {
            result.bullets = projectiles.map { original in
                var projectile = original
                let span = min(dt, projectile.wire.life)
                projectile.wire.life -= span
                projectile.age += span
                if projectile.wire.kind == "homing" || projectile.wire.kind == "grenade" {
                    guide(&projectile, dt: span)
                }
                if projectile.wire.kind == "grenade" {
                    let drag = Self.grenadeDragFactor(
                        lifeBefore: projectile.wire.life + span, lifeAfter: projectile.wire.life)
                    projectile.wire.vx *= drag
                    projectile.wire.vy *= drag
                }
                var dx = projectile.wire.vx * span
                var dy = projectile.wire.vy * span
                for _ in 0..<4 {
                    let bullet = projectile.wire
                    let wall = maze.projectileHit(
                        kind: bullet.kind, x: bullet.x, y: bullet.y, dx: dx, dy: dy, radius: projectile.radius
                    )
                    if bullet.kind != "cannon",
                        let target = targetHit(
                            owner: bullet.owner, x: bullet.x, y: bullet.y, dx: dx, dy: dy,
                            radius: projectile.radius, limit: wall?.fraction ?? 1.00000001,
                            contact: bullet.kind == "grenade")
                    {
                        projectile.wire.x += dx * target.fraction
                        projectile.wire.y += dy * target.fraction
                        break
                    }
                    guard let wall else {
                        projectile.wire.x += dx
                        projectile.wire.y += dy
                        break
                    }
                    projectile.wire.x += dx * wall.fraction + wall.nx * 0.12
                    projectile.wire.y += dy * wall.fraction + wall.ny * 0.12
                    projectile.wire.bounces += 1
                    dx *= 1 - wall.fraction
                    dy *= 1 - wall.fraction
                    if wall.nx != 0 {
                        dx = -dx
                        projectile.wire.vx = -projectile.wire.vx
                    }
                    if wall.ny != 0 {
                        dy = -dy
                        projectile.wire.vy = -projectile.wire.vy
                    }
                    if wall.fraction == 1 { break }
                }
                return projectile.wire
            }
        }
        flightPresenter.accept(result.effects, throughTick: Double(snapshot.tick), tanks: snapshot.tanks)
        flightPresenter.append(
            to: &result.bullets, tick: Double(snapshot.tick) + fraction, now: now, localID: localID,
            secondaryLocalID: secondaryLocalID)
        flightPresenter.applyContacts(to: &result.tanks)
        result.effects = flightPresenter.effects(result.effects)
        return result
    }

    private func present(_ tank: ArenaTank, input: GameInput, fraction: Double, local: Bool = false)
        -> ArenaTank
    {
        let movement: (inout ArenaTank, GameInput, Double) -> Void = {
            self.move(tank: &$0, input: $1, dt: $2)
        }
        let clear: (ArenaTank, ArenaTank) -> Bool = { first, second in
            TankMovement.presentationFitsBounds(tank: second, world: self.maze.world)
                && (first.ghostTime > 0
                    || (!self.maze.blocked(x: second.x, y: second.y, radius: 17)
                        && self.maze.rayHit(
                            x: first.x, y: first.y,
                            dx: second.x - first.x, dy: second.y - first.y, radius: 17) == nil))
        }
        if local {
            return (tank.id == secondaryLocalID ? secondaryMotionPresenter : motionPresenter).present(
                tank: tank, input: input, tick: snapshot.tick,
                generation: snapshot.generation, fraction: fraction, move: movement, canInterpolate: clear)
        }
        return TankMovement.presentation(
            tank: tank, input: input, fraction: fraction,
            move: movement, canInterpolate: clear)
    }

    private func move(
        tank: inout ArenaTank, input: GameInput, dt: Double, ageStarman: Bool = true, ageGhost: Bool = true
    ) {
        if botsStationary && tank.bot { return }
        if tank.bot, let world = maze.world {
            TankMovement.stepBot(
                tank: &tank, input: input, dt: dt, world: world, ageStarman: ageStarman, ageGhost: ageGhost)
        } else {
            TankMovement.step(
                tank: &tank, input: input, dt: dt, maze: maze, ageStarman: ageStarman, ageGhost: ageGhost)
        }
    }

    private func retireDistantRoamingBots() {
        guard maze.world == nil, hasConfiguredRules else { return }
        let humans = snapshot.tanks.filter { !$0.bot }
        let disabled =
            activeRules.map { !$0.infinityRandomBots || $0.totalInfinityBotSpawnRate <= 0 } ?? false
        var retired = Set(
            snapshot.tanks.filter { tank in
                roamingIDs.contains(tank.id)
                    && (disabled
                        || !humans.contains { abs(tank.x - $0.x) <= 16 * 84 && abs(tank.y - $0.y) <= 16 * 84 })
            }.map(\.id))
        let budget = min(128, humans.count * 16)
        let retained = roamingIDs.subtracting(retired).sorted()
        if retained.count > budget { retired.formUnion(retained.suffix(retained.count - budget)) }
        parkRoamingBots(retired)
    }

    private func parkRoamingBots(_ ids: Set<Int>) {
        guard !ids.isEmpty else { return }
        for var tank in snapshot.tanks where ids.contains(tank.id) {
            roamingReadyAt[tank.id] = time + (tank.hp == 0 ? max(0, tank.respawnTime) : 0)
            tank.hp = 0
            tank.respawnTime = 0
            parkedRoamers[tank.id] = tank
        }
        snapshot.tanks.removeAll { ids.contains($0.id) }
        // A shot already in flight still belongs to this permanent identity.
        for id in ids {
            roamingIDs.remove(id)
            resetFireInput(player: id)
            movementInputs.removeValue(forKey: id)
            botCourses.removeValue(forKey: id)
            botDecisions.removeValue(forKey: id)
            dumbBots.removeValue(forKey: id)
            nextBoostEffects.removeValue(forKey: id)
        }
    }

    private func populateRoamingBots() {
        guard maze.world == nil, let rules = activeRules, rules.infinityRandomBots,
            time + 1e-9 >= nextRoamingWave
        else { return }
        let humans = snapshot.tanks.filter { !$0.bot && $0.hp > 0 }.sorted { $0.id < $1.id }
        guard !humans.isEmpty else { return }
        let rate = rules.totalInfinityBotSpawnRate
        guard rate > 0 else { return }
        nextRoamingWave = time + (1 + unitRandom()) / rate
        let budget = min(128, snapshot.tanks.filter { !$0.bot }.count * 16)
        var served = Dictionary(uniqueKeysWithValues: humans.map { ($0.id, 0) })
        for bot in snapshot.tanks where roamingIDs.contains(bot.id) {
            if let nearest = humans.min(by: {
                hypot(bot.x - $0.x, bot.y - $0.y) < hypot(bot.x - $1.x, bot.y - $1.y)
            }) {
                served[nearest.id, default: 0] += 1
            }
        }
        for _ in 0..<min(humans.count, max(0, budget - roamingIDs.count)) {
            let anchor = humans.min { (served[$0.id] ?? 0, $0.id) < (served[$1.id] ?? 0, $1.id) }!
            served[anchor.id, default: 0] += 1
            guard let level = rules.infinityRoamingDifficulty(at: unitRandom()) else { continue }
            let previous = parkedRoamers.values.filter {
                $0.difficulty == level && (roamingReadyAt[$0.id] ?? 0) <= time + 1e-9
            }.min { $0.id < $1.id }
            let id: Int
            let name: String
            let color: Int
            let team: Int
            if let previous {
                id = previous.id
                name = previous.name
                color = previous.colorIndex
                team = previous.team
                parkedRoamers.removeValue(forKey: id)
                roamingReadyAt.removeValue(forKey: id)
            } else {
                let tierCount =
                    parkedRoamers.values.filter { $0.difficulty == level }.count
                    + snapshot.tanks.filter { roamingIDs.contains($0.id) && $0.difficulty == level }.count
                guard tierCount < 128 else { continue }
                id = nextRoamingID
                nextRoamingID += 1
                let number = nextRoamingNumber
                nextRoamingNumber += 1
                name = "Bot \(number)"
                team = rules.teamMode == "teams" ? (snapshot.tanks.count % 2 + 1) : 0
                color =
                    team > 0 && rules.teamColors.indices.contains(team - 1)
                    ? rules.teamColors[team - 1] : GamePalette.index(number)
            }
            let point = spawnPoint(near: anchor, minCells: 2, maxCells: 5)
            let serial = (previous?.spawnSerial ?? 0) + 1
            snapshot.tanks.append(
                ArenaTank(
                    id: id, name: name, x: point.x, y: point.y,
                    angle: unitRandom() * 2 * .pi - .pi, colorIndex: color, score: previous?.score ?? 0,
                    team: team, bot: true,
                    spawnProtected: true, spawnSerial: serial, invulnerable: 1, difficulty: level,
                    ammoEpoch: previous.map { ArenaTank.nextAmmoEpoch($0.ammoEpoch) } ?? 0))
            roamingIDs.insert(id)
            if level == "dumb" { dumbBots[id] = (serial, DumbBotBrain(spawnedAt: time)) }
        }
    }

    private func random(_ maximum: Int) -> Int {
        randomState ^= randomState << 13
        randomState ^= randomState >> 17
        randomState ^= randomState << 5
        return Int(randomState % UInt32(maximum))
    }
    private func unitRandom() -> Double { Double(random(1 << 24)) / Double(1 << 24) }

    private func spawnPoint(near origin: ArenaTank, minCells: Int, maxCells: Int) -> (x: Double, y: Double) {
        let cx = floor(origin.x / 84)
        let cy = floor(origin.y / 84)
        var result = (x: (cx + Double(minCells) + 0.5) * 84, y: (cy + 0.5) * 84)
        var best = -Double.infinity
        for _ in 0..<96 {
            let dx = random(maxCells * 2 + 1) - maxCells
            let dy = random(maxCells * 2 + 1) - maxCells
            guard dx * dx + dy * dy >= minCells * minCells, dx * dx + dy * dy <= maxCells * maxCells else {
                continue
            }
            let point = (x: (cx + Double(dx) + 0.5) * 84, y: (cy + Double(dy) + 0.5) * 84)
            if maze.blocked(x: point.x, y: point.y, radius: 17) { continue }
            let distance =
                snapshot.tanks.filter { $0.hp > 0 }.map { hypot($0.x - point.x, $0.y - point.y) }.min()
                ?? .infinity
            if distance > best {
                result = point
                best = distance
            }
            if distance >= 1.9 * 84 { break }
        }
        if let world = maze.world {
            result.x = min(max(result.x, 42), world.width - 42)
            result.y = min(max(result.y, 42), world.height - 42)
        }
        return result
    }

    private func respawn(_ index: Int) {
        let old = snapshot.tanks[index]
        let difficulty = old.difficulty
        let origin =
            roamingIDs.contains(old.id)
            ? snapshot.tanks.filter { !$0.bot && $0.hp > 0 }.min {
                hypot($0.x - old.x, $0.y - old.y) < hypot($1.x - old.x, $1.y - old.y)
            } ?? old
            : old.bot ? snapshot.tanks[0] : old
        let point = respawnLocation?(old) ?? spawnPoint(near: origin, minCells: 2, maxCells: 5)
        snapshot.tanks[index] = ArenaTank(
            id: old.id, name: old.name, x: point.x, y: point.y,
            angle: unitRandom() * 2 * .pi - .pi, colorIndex: old.colorIndex,
            score: old.score, team: old.team, bot: old.bot, spawnProtected: true,
            spawnSerial: old.spawnSerial + 1, invulnerable: maze.world == nil ? 1 : 1.2,
            survivalEnemy: old.survivalEnemy, survivalBoss: old.survivalBoss, difficulty: difficulty,
            ammoEpoch: ArenaTank.nextAmmoEpoch(old.ammoEpoch))
        resetFireInput(player: old.id)
        botCourses.removeValue(forKey: old.id)
        dumbBots.removeValue(forKey: old.id)
        if difficulty == "dumb" { dumbBots[old.id] = (old.spawnSerial + 1, DumbBotBrain(spawnedAt: time)) }
        nextBoostEffects.removeValue(forKey: old.id)
    }

    private func advanceEquipment(_ index: Int, dt: Double) {
        var tank = snapshot.tanks[index]
        tank.invulnerable = max(0, tank.invulnerable - dt)
        if tank.invulnerable < 1e-9 {
            tank.invulnerable = 0
            tank.spawnProtected = false
        }
        tank.protected = tank.invulnerable > 0
        tank.shield = max(0, tank.shield - dt)
        if tank.shield < 1e-9 {
            tank.shield = 0
            tank.shieldCharges = 0
        }
        tank.starmanTime = max(0, tank.starmanTime - dt)
        TankMovement.advanceGhost(tank: &tank, dt: dt, maze: maze)
        if tank.starmanTime <= 0 {
            tank.powerTime = max(0, tank.powerTime - dt)
            if tank.powerTime < 1e-9 {
                if !tank.power.isEmpty {
                    tank.power = ""
                    tank.refillAmmo()
                }
                tank.powerTime = 0
                tank.charges = 0
                tank.machineRounds = 0
            }
        }
        tank.cooldown = max(0, tank.cooldown - dt)
        tank.recoil = max(0, tank.recoil - 9 * dt)
        snapshot.tanks[index] = tank
    }

    private var pickupInterval: ClosedRange<Double> {
        guard maze.world != nil else { return 1.25...2.5 }
        switch pickupRate {
        case "superfast": return 1...2
        case "fast": return 2...3.5
        case "slow": return 7...10
        default: return 4...6
        }
    }

    private func randomPickupDelay() -> Double {
        let interval = pickupInterval
        return interval.lowerBound + unitRandom() * (interval.upperBound - interval.lowerBound)
    }

    private func populatePickups(dt: Double) {
        for index in snapshot.pickups.indices {
            snapshot.pickups[index].life -= dt
            snapshot.pickups[index].age += dt
        }
        snapshot.pickups.removeAll { $0.life <= 0 }
        guard pickupRate != "off", !enabledPickups.isEmpty, time + 1e-9 >= nextPickup else { return }
        nextPickup = time + randomPickupDelay()
        if maze.world != nil {
            spawnFixedPickup()
            return
        }
        let humans = snapshot.tanks.filter { !$0.bot }
        snapshot.pickups.removeAll { pickup in
            !humans.contains { hypot(pickup.x - $0.x, pickup.y - $0.y) < 11 * 84 }
        }
        let weighted = enabledPickups.flatMap { kind in
            Array(repeating: kind, count: kind == "shield" || kind == "speed" ? 6 : kind == "starman" ? 1 : 2)
        }
        for pilot in humans where pilot.hp > 0 {
            var nearby = snapshot.pickups.filter { hypot($0.x - pilot.x, $0.y - pilot.y) < 5 * 84 }.count
            for _ in 0..<90 {
                guard nearby < 3, snapshot.pickups.count < humans.count * 6 else { break }
                let dx = random(7) - 3
                let dy = random(7) - 3
                guard dx * dx + dy * dy <= 12 else { continue }
                let x = (floor(pilot.x / 84) + Double(dx) + 0.5) * 84
                let y = (floor(pilot.y / 84) + Double(dy) + 0.5) * 84
                guard !snapshot.tanks.contains(where: { $0.hp > 0 && hypot($0.x - x, $0.y - y) < 0.85 * 84 }),
                    !snapshot.pickups.contains(where: { hypot($0.x - x, $0.y - y) < 1.1 * 84 })
                else { continue }
                nextID += 1
                snapshot.pickups.append(
                    ArenaPickup(id: nextID, x: x, y: y, type: weighted[random(weighted.count)]))
                nearby += 1
            }
        }
    }

    private func spawnFixedPickup() {
        guard let world = maze.world else { return }
        let area = world.cols * world.rows
        let cap = Int((Double(area) / 9.8).rounded())
        guard snapshot.pickups.count < cap else { return }
        for _ in 0..<60 {
            let x = (Double(random(world.cols)) + 0.5) * 84
            let y = (Double(random(world.rows)) + 0.5) * 84
            guard !snapshot.tanks.contains(where: { $0.hp > 0 && hypot($0.x - x, $0.y - y) < 0.85 * 84 }),
                !snapshot.pickups.contains(where: { hypot($0.x - x, $0.y - y) < 1.1 * 84 })
            else { continue }
            let weighted = enabledPickups.flatMap {
                Array(repeating: $0, count: $0 == "shield" || $0 == "speed" ? 6 : $0 == "starman" ? 1 : 2)
            }
            nextID += 1
            let life = max(area <= 120 ? 30 : 0, cap * 8 / 3)
            snapshot.pickups.append(
                ArenaPickup(
                    id: nextID, x: x, y: y, type: weighted[random(weighted.count)], life: Double(life)))
            return
        }
    }

    private func collectPickups(_ index: Int) {
        for pickupIndex in snapshot.pickups.indices {
            let pickup = snapshot.pickups[pickupIndex]
            let tank = snapshot.tanks[index]
            guard pickup.life > 0, hypot(pickup.x - tank.x, pickup.y - tank.y) < 30 else { continue }
            snapshot.pickups[pickupIndex].life = 0
            Self.applyPower(
                tank: &snapshot.tanks[index], kind: pickup.type, duration: powerDuration,
                starDuration: starDuration)
            effect("pickup", x: tank.x, y: tank.y, owner: tank.id)
        }
    }

    static func applyPower(
        tank: inout ArenaTank, kind: String, duration: Double = 15, starDuration: Double = 8
    ) {
        switch kind {
        case "shield":
            tank.shieldCharges = min(5, (tank.shield > 0 ? max(1, tank.shieldCharges) : 0) + 1)
            tank.shield = duration
        case "speed":
            tank.speedStacks = min(5, (tank.speedTime > 0 ? max(1, tank.speedStacks) : 0) + 1)
            tank.speedTime = duration
        case "ghost": tank.ghostTime = duration
        case "starman":
            tank.starmanTime = starDuration
            tank.spawnProtected = false
            tank.invulnerable = max(tank.invulnerable, starDuration)
            tank.ghostTime = max(tank.ghostTime, starDuration)
            tank.cooldown = 0
            tank.cooldownTotal = 0
        case "rapid", "scatter", "homing", "grenade", "laser", "cannon":
            tank.power = kind
            tank.powerTime = duration
            tank.refillAmmo()
        default: return
        }
    }

    private func effect(
        _ kind: String, x: Double, y: Double, owner: Int, points: [BeamPoint] = [],
        flight: CannonFlight? = nil, contact: ImpactContact? = nil
    ) {
        nextEffect += 1
        snapshot.effects.append(
            ArenaEffect(
                id: nextEffect, kind: kind, x: x, y: y, owner: owner, points: points,
                tick: Int(snapshot.tick), flight: flight, contact: contact))
        effectTimes[nextEffect] = time
        if snapshot.effects.count > 48 { snapshot.effects.removeFirst() }
    }

    private func botInput(_ index: Int, dt: Double) -> GameInput {
        if botsStationary { return GameInput() }
        let bot = snapshot.tanks[index]
        let targets = maze.world == nil && bot.team == 0 ? snapshot.tanks.filter { !$0.bot } : snapshot.tanks
        guard
            let pilot = targets.filter({ $0.hp > 0 && opposes(owner: bot.id, target: $0) })
                .min(by: { hypot($0.x - bot.x, $0.y - bot.y) < hypot($1.x - bot.x, $1.y - bot.y) })
        else { return GameInput() }
        let level = bot.difficulty.isEmpty ? botDifficulty : bot.difficulty
        if level == "dumb" { return dumbBotInput(bot, pilot: pilot, dt: dt) }
        let tuning: (range: Double, roam: Double, aim: Double) =
            level == "easy"
            ? (0.7, 0.75, 1.65)
            : level == "hard" ? (1.15, 1.15, 0.7) : level == "godlike" ? (1.3, 1.3, 0.45) : (1, 1, 1)
        let dx = pilot.x - bot.x
        let dy = pilot.y - bot.y
        let distance = hypot(dx, dy)
        let seesPilot =
            distance < 6 * 84 * tuning.range
            && maze.rayHit(x: bot.x, y: bot.y, dx: dx, dy: dy, radius: 3.5) == nil
        let goal = botGoal?(bot)
        let routingObjective = goal != nil && (!seesPilot || distance > 168)
        if (!seesPilot || routingObjective) && time >= (botDecisions[bot.id] ?? 0) {
            var target = pilot
            if let goal, routingObjective {
                target.x = goal.x
                target.y = goal.y
            }
            botCourses[bot.id] = botCourse(bot: bot, target: target)
            botDecisions[bot.id] =
                time
                + (maze.world == nil
                    ? (0.25 + unitRandom() * 0.25) / tuning.roam
                    : (BotDifficulty(rawValue: level) ?? .normal).think)
        }
        let tx = seesPilot && !routingObjective ? dx : (botCourses[bot.id]?.x ?? goal?.x ?? bot.x) - bot.x
        let ty = seesPilot && !routingObjective ? dy : (botCourses[bot.id]?.y ?? goal?.y ?? bot.y) - bot.y
        let aim = atan2(ty, tx)
        let shotAim = atan2(dy, dx)
        let tilt = maze.world == nil ? tuning.roam : 1
        return GameInput(
            fire: !fireReleaseRequired.contains(bot.id) && seesPilot && pilot.invulnerable == 0
                && abs(atan2(sin(shotAim - bot.angle), cos(shotAim - bot.angle))) < 0.16 * tuning.aim,
            stickX: cos(aim) * tilt, stickY: sin(aim) * tilt, touchAim: false,
            aimOnly: hypot(tx, ty) < 5 || seesPilot && distance < 115)
    }

    private func dumbBotInput(_ bot: ArenaTank, pilot: ArenaTank, dt: Double) -> GameInput {
        let dx = pilot.x - bot.x
        let dy = pilot.y - bot.y
        let distance = hypot(dx, dy)
        let infinity = maze.world == nil
        let seesPilot =
            distance < (infinity ? 8 * 84 * 0.35 : 6 * 84)
            && maze.rayHit(x: bot.x, y: bot.y, dx: dx, dy: dy, radius: 3.5) == nil
        let goal = botGoal?(bot)
        let routingObjective = goal != nil && (!seesPilot || distance > 168)
        var state = dumbBots[bot.id]
        if state?.spawnSerial != bot.spawnSerial {
            state = (bot.spawnSerial, DumbBotBrain(spawnedAt: max(0, time - dt)))
        }
        var brain = state!.brain
        let canAttack = seesPilot && !routingObjective
        let reconsidered = brain.decide(
            now: time, visibleAim: canAttack ? atan2(dy, dx) : nil,
            targetID: canAttack ? pilot.id : nil, random: unitRandom)
        let attacks = canAttack && brain.attacks && brain.targetID == pilot.id
        if reconsidered && !attacks {
            var target = pilot
            if let goal, routingObjective {
                target.x = goal.x
                target.y = goal.y
            }
            botCourses[bot.id] = botCourse(bot: bot, target: target)
        }
        let fire =
            brain.fire(
                now: time, facing: bot.angle, targetID: canAttack ? pilot.id : nil,
                protected: pilot.invulnerable > 0 || pilot.starmanTime > 0)
            && !fireReleaseRequired.contains(bot.id)
        dumbBots[bot.id] = (bot.spawnSerial, brain)
        if attacks {
            return GameInput(
                fire: fire, stickX: cos(brain.aim), stickY: sin(brain.aim), touchAim: false, aimOnly: true)
        }
        let tx = (botCourses[bot.id]?.x ?? goal?.x ?? bot.x) - bot.x
        let ty = (botCourses[bot.id]?.y ?? goal?.y ?? bot.y) - bot.y
        let aim = atan2(ty, tx)
        let tilt = infinity ? 0.72 * 0.4 : 1
        return GameInput(
            stickX: cos(aim) * tilt, stickY: sin(aim) * tilt, touchAim: false, aimOnly: hypot(tx, ty) < 5)
    }

    private func botCourse(bot: ArenaTank, target: ArenaTank) -> (x: Double, y: Double)? {
        struct Cell: Hashable {
            var x: Int
            var y: Int
        }
        struct Visit {
            var cell: Cell
            var step: Cell?
        }
        let start = Cell(x: Int(floor(bot.x / 84)), y: Int(floor(bot.y / 84)))
        let goal = Cell(x: Int(floor(target.x / 84)), y: Int(floor(target.y / 84)))
        var visited: Set<Cell> = [start]
        var queue = [Visit(cell: start, step: nil)]
        var best = Int.max
        var nearest: Cell?
        var head = 0
        while head < queue.count {
            let visit = queue[head]
            head += 1
            if visit.step != nil {
                let distance =
                    (visit.cell.x - goal.x) * (visit.cell.x - goal.x) + (visit.cell.y - goal.y)
                    * (visit.cell.y - goal.y)
                if distance < best {
                    best = distance
                    nearest = visit.step
                }
                if distance == 0 { break }
            }
            for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                let cell = Cell(x: visit.cell.x + dx, y: visit.cell.y + dy)
                let reach = maze.world.map { max($0.cols, $0.rows) } ?? 4
                guard abs(cell.x - start.x) <= reach, abs(cell.y - start.y) <= reach, !visited.contains(cell),
                    !maze.blocked(
                        x: (Double(visit.cell.x) + 0.5 + Double(dx) / 2) * 84,
                        y: (Double(visit.cell.y) + 0.5 + Double(dy) / 2) * 84, radius: 17)
                else { continue }
                visited.insert(cell)
                queue.append(Visit(cell: cell, step: visit.step ?? cell))
            }
        }
        return nearest.map { ((Double($0.x) + 0.5) * 84, (Double($0.y) + 0.5) * 84) }
    }

    private static func spec(_ kind: String) -> (
        speed: Double, radius: Double, life: Double, cooldown: Double, capacity: Int
    ) {
        switch kind {
        case "rapid": return (846, 3.5 / 3, 18 * 84 / 846, 0, 115)
        case "scatter": return (846, 3.5, 3.9, 0.27, 12)
        case "homing": return (235, 5, 18 * 84 / 235, 0.36, 3)
        case "grenade": return (205, 6, 10, 0.8, 3)
        case "cannon": return (1128, 14, 5.3, 0.85 / 3, 3)
        case "laser": return (0, 3, 0, 0.85 / 3, 3)
        default: return (282, 3.5, 5.3, 0.34, 5)
        }
    }

    static func grenadeDragFactor(lifeBefore: Double, lifeAfter: Double) -> Double {
        func integral(_ life: Double) -> Double {
            let age = 10 - min(max(life, 0), 10)
            let brakingAge = max(0, age - 7)
            return 0.025 * age + 2 * brakingAge * brakingAge * brakingAge / 27
        }
        return exp(-(integral(lifeAfter) - integral(lifeBefore)))
    }

    private func weaponControl(_ index: Int, fire: Bool) {
        let tank = snapshot.tanks[index]
        let captured = pendingFirePresses.remove(tank.id) != nil
        let pressed = captured || fire && held[tank.id] != true
        held[tank.id] = fire
        if !fire || pressed { fireReleaseRequired.remove(tank.id) }
        guard tank.hp > 0, !(tank.spawnProtected && tank.invulnerable > 1e-9) else { return }
        guard !fireReleaseRequired.contains(tank.id) else { return }
        if pressed {
            let grenadeEpoch = tank.grenadeEpoch ?? tank.ammoEpoch
            let grenades = projectiles.filter {
                $0.wire.owner == tank.id && $0.wire.ammoEpoch == grenadeEpoch && $0.wire.kind == "grenade"
            }
            if !grenades.isEmpty {
                snapshot.tanks[index].grenadeEpoch = nil
                for grenade in grenades { detonate(grenade.wire, flight: terminalFlight(grenade)) }
                projectiles.removeAll {
                    $0.wire.owner == tank.id && $0.wire.ammoEpoch == grenadeEpoch && $0.wire.kind == "grenade"
                }
                if fire { fireReleaseRequired.insert(tank.id) }
                return
            }
        }
        // A held trigger retries readiness, including after equipment changes.
        // Detonation consumes its activation until a real release and new press.
        if fire || pressed { fireShot(index) }
    }

    private func fireShot(_ index: Int) {
        let tank = snapshot.tanks[index]
        let boosted = tank.starmanTime > 0
        var spec = Self.spec(tank.power)
        if let world = maze.world {
            if tank.power == "rapid" {
                spec.life = max(0, (world.width + world.height) / 2 - 28) / spec.speed
            }
            if tank.power == "homing" { spec.life = (world.width + world.height) / spec.speed + 0.5 }
        }
        let bonusAmmo = boosted && !tank.power.isEmpty
        let rapidCombo = boosted && tank.power == "rapid"
        let ordinaryRapidDistance = spec.life * spec.speed
        if rapidCombo { spec.speed *= 2 }
        guard tank.hp > 0, !(tank.spawnProtected && tank.invulnerable > 1e-9),
            boosted || tank.cooldown <= 1e-9 && (tank.power != "rapid" || tank.machineRounds > 0)
        else { return }
        let offsets: [Double] = tank.power == "scatter" ? [-0.21, 0, 0.21] : [0]
        var ordinary = 0
        for index in projectiles.indices
        where projectiles[index].wire.belongsToMagazine(of: tank)
            && !projectiles[index].boosted
        { ordinary += 1 }
        guard bonusAmmo || tank.power == "laser" || ordinary + offsets.count <= spec.capacity else { return }
        let cooldown = boosted ? 0 : spec.cooldown
        snapshot.tanks[index].cooldown = cooldown
        snapshot.tanks[index].cooldownTotal = cooldown
        snapshot.tanks[index].recoil = 1
        if tank.power == "laser" {
            fireLaser(tank)
        } else {
            for offset in offsets {
                let angle = tank.angle + offset
                guard
                    let launch = maze.launchRay(
                        x: tank.x, y: tank.y, angle: angle, kind: tank.power, radius: spec.radius)
                else {
                    effect("impact", x: tank.x, y: tank.y, owner: tank.id)
                    continue
                }
                nextID += 1
                let muzzle = launch.bounced ? 0 : max(0, (tank.power == "cannon" ? 32 : 28) - launch.distance)
                let hiddenPath = launch.distance + muzzle
                let life: Double
                if rapidCombo {
                    if let world = maze.world {
                        life = max(0, world.width + world.height - hiddenPath) / spec.speed
                    } else {
                        life = (2 * ordinaryRapidDistance + hiddenPath) / spec.speed
                    }
                } else {
                    life = spec.life
                }
                var projectile = Projectile(
                    wire: ArenaBullet(
                        id: nextID, x: launch.x, y: launch.y,
                        vx: launch.ux * spec.speed, vy: launch.uy * spec.speed,
                        owner: tank.id, kind: tank.power, colorIndex: tank.colorIndex, life: life,
                        ammoEpoch: tank.ammoEpoch, spawnSerial: tank.spawnSerial), boosted: bonusAmmo)
                projectile.flightTick = Double(snapshot.tick) - 1
                let dx = launch.ux * muzzle
                let dy = launch.uy * muzzle
                let wall = maze.projectileHit(
                    kind: tank.power, x: launch.x, y: launch.y, dx: dx, dy: dy, radius: spec.radius)
                let target = targetHit(
                    owner: tank.id, x: launch.x, y: launch.y, dx: dx, dy: dy,
                    radius: spec.radius, limit: wall?.fraction ?? 1.00000001, contact: tank.power == "grenade"
                )
                let visible = min(1, wall?.fraction ?? 1, target?.fraction ?? 1)
                projectile.flightBirth = CannonFlightPoint(
                    x: launch.x + dx * visible, y: launch.y + dy * visible, tick: projectile.flightTick)
                if let world = maze.world, tank.power == "homing" {
                    projectile.rangeLeft = world.width + world.height
                }
                if launch.bounced {
                    projectile.wire.bounces = 1
                    projectile.seekDelay = 0.04
                    if projectile.rangeLeft != nil { projectile.rangeLeft! -= launch.distance }
                }
                if advance(&projectile, dt: muzzle / spec.speed, muzzle: true) {
                    projectiles.append(projectile)
                }
            }
            if !boosted || tank.power == "rapid" || tank.power == "grenade"
                || time + 1e-9 >= (nextBoostEffects[tank.id] ?? 0)
            {
                nextBoostEffects[tank.id] = time + 4 / 60
                effect("shot:" + tank.power, x: tank.x, y: tank.y, owner: tank.id)
            }
            var remaining = max(0, 115 - (bonusAmmo ? 0 : ordinary + offsets.count))
            for i in projectiles.indices.reversed()
            where projectiles[i].wire.belongsToMagazine(of: tank) && (bonusAmmo || projectiles[i].boosted) {
                if remaining > 0 { remaining -= 1 } else { projectiles[i].wire.life = 0 }
            }
            projectiles.removeAll { $0.wire.life <= 0 }
        }
        guard !boosted, !tank.power.isEmpty else { return }
        if tank.power == "rapid" {
            snapshot.tanks[index].machineRounds -= 1
        } else {
            snapshot.tanks[index].charges -= 1
        }
        if tank.power == "rapid"
            ? snapshot.tanks[index].machineRounds <= 0 : snapshot.tanks[index].charges <= 0
        {
            snapshot.tanks[index].power = ""
            snapshot.tanks[index].powerTime = 0
            snapshot.tanks[index].charges = 0
            snapshot.tanks[index].refillAmmo()
            let reload = max(cooldown, Self.spec("").cooldown)
            snapshot.tanks[index].cooldown = reload
            snapshot.tanks[index].cooldownTotal = reload
            if tank.power == "grenade" { snapshot.tanks[index].grenadeEpoch = tank.ammoEpoch }
        }
    }

    private func targetHit(
        owner: Int, x: Double, y: Double, dx: Double, dy: Double,
        radius: Double, limit: Double, contact: Bool = false
    ) -> (index: Int, fraction: Double)? {
        var best = limit
        var target: Int?
        let ownerTeam = team(of: owner)
        for i in snapshot.tanks.indices {
            guard snapshot.tanks[i].hp > 0, snapshot.tanks[i].id != owner,
                contact
                    || (friendlyFire || ownerTeam == 0 || ownerTeam != snapshot.tanks[i].team)
                        && snapshot.tanks[i].invulnerable <= 0
            else { continue }
            if let fraction = Self.circleHit(
                x: x, y: y, dx: dx, dy: dy,
                tx: snapshot.tanks[i].x, ty: snapshot.tanks[i].y, radius: 17 + radius), fraction < best
            {
                best = fraction
                target = i
            }
        }
        return target.map { ($0, best) }
    }

    private static func circleHit(
        x: Double, y: Double, dx: Double, dy: Double, tx: Double, ty: Double, radius: Double
    ) -> Double? {
        let ox = x - tx
        let oy = y - ty
        let c = ox * ox + oy * oy - radius * radius
        if c <= 0 { return 0 }
        let a = dx * dx + dy * dy
        guard a >= 1e-12 else { return nil }
        let b = 2 * (ox * dx + oy * dy)
        let discriminant = b * b - 4 * a * c
        guard discriminant >= 0 else { return nil }
        let fraction = (-b - sqrt(discriminant)) / (2 * a)
        return fraction >= 0 && fraction <= 1 ? fraction : nil
    }

    private func advance(_ projectile: inout Projectile, dt: Double, muzzle: Bool = false) -> Bool {
        var dx = projectile.wire.vx * dt
        var dy = projectile.wire.vy * dt
        let startTick = projectile.flightTick
        let endTick = max(startTick, Double(snapshot.tick))
        if projectile.wire.kind == "cannon" {
            var traversed = 0.0
            var remaining = 1.0
            for _ in 0..<4 {
                let bullet = projectile.wire
                let ownerTeam = team(of: bullet.owner)
                let wall = maze.projectileHit(
                    kind: "cannon", x: bullet.x, y: bullet.y, dx: dx, dy: dy, radius: projectile.radius)
                let limit = wall?.fraction ?? 1
                let hits = snapshot.tanks.indices.compactMap { index -> (Int, Double)? in
                    let tank = snapshot.tanks[index]
                    guard tank.hp > 0, tank.id != bullet.owner, tank.invulnerable <= 0,
                        friendlyFire || ownerTeam == 0 || ownerTeam != tank.team,
                        !projectile.cannonVictims.contains(.init(id: tank.id, spawn: tank.spawnSerial)),
                        let fraction = Self.circleHit(
                            x: bullet.x, y: bullet.y, dx: dx, dy: dy,
                            tx: tank.x, ty: tank.y, radius: 17 + projectile.radius), fraction <= limit
                    else { return nil }
                    return (index, fraction)
                }.sorted { $0.1 == $1.1 ? snapshot.tanks[$0.0].id < snapshot.tanks[$1.0].id : $0.1 < $1.1 }
                for (index, fraction) in hits {
                    let tank = snapshot.tanks[index]
                    projectile.cannonVictims.insert(.init(id: tank.id, spawn: tank.spawnSerial))
                    projectile.wire.x = bullet.x + dx * fraction
                    projectile.wire.y = bullet.y + dy * fraction
                    projectile.flightTick =
                        startTick + (endTick - startTick) * (traversed + remaining * fraction)
                    let previousContext = impactContext
                    // A piercing contact is not a terminal flight. Its hit effect
                    // is immediate while the same shell continues through.
                    impactContext = (0, "cannon", projectile.flightTick)
                    effect("impact", x: projectile.wire.x, y: projectile.wire.y, owner: bullet.owner)
                    hurt(index, owner: bullet.owner)
                    impactContext = previousContext
                }
                projectile.wire.x = bullet.x + dx * limit
                projectile.wire.y = bullet.y + dy * limit
                projectile.flightTick = startTick + (endTick - startTick) * (traversed + remaining * limit)
                guard let wall else { return true }
                projectile.wire.bounces += 1
                guard projectile.wire.bounces <= 22 else { return false }
                projectile.wire.x += wall.nx * 0.12
                projectile.wire.y += wall.ny * 0.12
                traversed += remaining * limit
                remaining *= 1 - limit
                dx *= 1 - limit
                dy *= 1 - limit
                if wall.nx != 0 {
                    dx = -dx
                    projectile.wire.vx = -projectile.wire.vx
                }
                if wall.ny != 0 {
                    dy = -dy
                    projectile.wire.vy = -projectile.wire.vy
                }
                if muzzle || limit == 1 { return true }
            }
            projectile.flightTick = endTick
            return true
        }
        var traversed = 0.0
        var remaining = 1.0
        for _ in 0..<4 {
            let bullet = projectile.wire
            let wall = maze.projectileHit(
                kind: bullet.kind, x: bullet.x, y: bullet.y, dx: dx, dy: dy, radius: projectile.radius)
            if let target = targetHit(
                owner: bullet.owner, x: bullet.x, y: bullet.y, dx: dx, dy: dy,
                radius: projectile.radius, limit: wall?.fraction ?? 1.00000001,
                contact: bullet.kind == "grenade")
            {
                projectile.wire.x += dx * target.fraction
                projectile.wire.y += dy * target.fraction
                projectile.flightTick =
                    startTick + (endTick - startTick) * (traversed + remaining * target.fraction)
                if projectile.rangeLeft != nil { projectile.rangeLeft! -= hypot(dx, dy) * target.fraction }
                let flight = terminalFlight(projectile)
                let previousContext = impactContext
                impactContext = (
                    bullet.id, bullet.kind.isEmpty ? "regular" : bullet.kind, projectile.flightTick
                )
                defer { impactContext = previousContext }
                if bullet.kind == "grenade" {
                    detonate(projectile.wire, flight: flight)
                } else {
                    if bullet.kind == "homing" || bullet.kind == "cannon" {
                        effect(
                            "impact", x: projectile.wire.x, y: projectile.wire.y, owner: bullet.owner,
                            flight: flight)
                    } else if let flight {
                        effect(
                            "projectileFlight", x: projectile.wire.x, y: projectile.wire.y,
                            owner: bullet.owner, flight: flight)
                    }
                    hurt(target.index, owner: bullet.owner)
                }
                return false
            }
            guard let wall else {
                projectile.wire.x += dx
                projectile.wire.y += dy
                projectile.flightTick = endTick
                if projectile.rangeLeft != nil { projectile.rangeLeft! -= hypot(dx, dy) }
                return true
            }
            projectile.wire.bounces += 1
            let limit = ["homing", "rapid", "grenade"].contains(bullet.kind) ? 128 : 22
            if projectile.wire.bounces > limit {
                if bullet.kind == "grenade" { detonate(projectile.wire, flight: terminalFlight(projectile)) }
                return false
            }
            projectile.wire.x += dx * wall.fraction + wall.nx * 0.12
            projectile.wire.y += dy * wall.fraction + wall.ny * 0.12
            traversed += remaining * wall.fraction
            remaining *= 1 - wall.fraction
            projectile.flightTick = startTick + (endTick - startTick) * traversed
            if projectile.flightPoints.count < 30 {
                projectile.flightPoints.append(
                    CannonFlightPoint(x: projectile.wire.x, y: projectile.wire.y, tick: projectile.flightTick)
                )
            }
            if projectile.rangeLeft != nil { projectile.rangeLeft! -= hypot(dx, dy) * wall.fraction }
            dx *= 1 - wall.fraction
            dy *= 1 - wall.fraction
            if wall.nx != 0 {
                dx = -dx
                projectile.wire.vx = -projectile.wire.vx
            }
            if wall.ny != 0 {
                dy = -dy
                projectile.wire.vy = -projectile.wire.vy
            }
            projectile.wire.target = 0
            projectile.seekDelay = 0.04
            if muzzle || wall.fraction == 1 { return true }
        }
        projectile.flightTick = endTick
        return true
    }

    private func terminalFlight(_ projectile: Projectile) -> CannonFlight? {
        var points = [projectile.flightBirth] + projectile.flightPoints
        points.append(
            CannonFlightPoint(x: projectile.wire.x, y: projectile.wire.y, tick: projectile.flightTick))
        return CannonFlight(
            id: projectile.wire.id, owner: projectile.wire.owner, colorIndex: projectile.wire.colorIndex,
            startTick: points[0].tick, endTick: projectile.flightTick, points: points,
            kind: projectile.wire.kind.isEmpty ? "regular" : projectile.wire.kind, radius: projectile.radius)
    }

    private func guide(_ projectile: inout Projectile, dt: Double) {
        projectile.seekDelay = max(0, projectile.seekDelay - dt)
        guard projectile.age >= 0.1, projectile.seekDelay == 0 else { return }
        let bullet = projectile.wire
        let speed = hypot(bullet.vx, bullet.vy)
        var closest = 10.0 * 84
        var target: Int?
        let ownerTeam = team(of: bullet.owner)
        for index in snapshot.tanks.indices {
            guard snapshot.tanks[index].id != bullet.owner,
                ownerTeam == 0 || ownerTeam != snapshot.tanks[index].team,
                snapshot.tanks[index].hp > 0, snapshot.tanks[index].invulnerable == 0,
                bullet.target == 0 || bullet.target == snapshot.tanks[index].id
            else { continue }
            let dx = snapshot.tanks[index].x - bullet.x
            let dy = snapshot.tanks[index].y - bullet.y
            let distance = hypot(dx, dy)
            guard distance < closest, dx * bullet.vx + dy * bullet.vy >= -0.75 * distance * speed,
                maze.rayHit(x: bullet.x, y: bullet.y, dx: dx, dy: dy, radius: projectile.radius) == nil
            else { continue }
            target = index
            closest = distance
        }
        guard let target else {
            if projectile.wire.target != 0 { projectile.seekDelay = 0.06 }
            projectile.wire.target = 0
            return
        }
        projectile.wire.target = snapshot.tanks[target].id
        let angle = atan2(bullet.vy, bullet.vx)
        let desired = atan2(snapshot.tanks[target].y - bullet.y, snapshot.tanks[target].x - bullet.x)
        let turn = min(max(atan2(sin(desired - angle), cos(desired - angle)), -4.8 * dt), 4.8 * dt)
        projectile.wire.vx = cos(angle + turn) * speed
        projectile.wire.vy = sin(angle + turn) * speed
    }

    private func fireLaser(_ tank: ArenaTank) {
        guard let launch = maze.launchRay(x: tank.x, y: tank.y, angle: tank.angle, kind: "laser", radius: 3)
        else {
            effect("impact", x: tank.x, y: tank.y, owner: tank.id)
            return
        }
        var x = launch.x
        var y = launch.y
        var ux = launch.ux
        var uy = launch.uy
        var remaining = max(0, (maze.world.map { 4 * ($0.width + $0.height) } ?? 36 * 84) - launch.distance)
        var points: [BeamPoint] = []
        var targets: [Int] = []
        var hitIDs: Set<Int> = []
        for index in 0..<256 {
            let dx = ux * remaining
            let dy = uy * remaining
            let wall = maze.rayHit(x: x, y: y, dx: dx, dy: dy, radius: 3)
            let limit = wall?.fraction ?? 1
            let hits = snapshot.tanks.indices.compactMap { targetIndex -> (Int, Double)? in
                let target = snapshot.tanks[targetIndex]
                guard target.hp > 0, target.invulnerable <= 0, canDamage(owner: tank.id, target: target),
                    !hitIDs.contains(target.id),
                    let at = Self.circleHit(
                        x: x, y: y, dx: dx, dy: dy, tx: target.x, ty: target.y, radius: 20), at < limit
                else { return nil }
                return (targetIndex, at)
            }.sorted { $0.1 < $1.1 }
            for (targetIndex, _) in hits {
                targets.append(targetIndex)
                hitIDs.insert(snapshot.tanks[targetIndex].id)
            }
            let length = remaining * limit
            if index == 0 {
                let crop = launch.bounced ? 0 : min(28.0, hits.first.map { remaining * $0.1 } ?? .infinity)
                points.append(BeamPoint(x: x + ux * min(crop, length), y: y + uy * min(crop, length)))
            }
            x += ux * length
            y += uy * length
            remaining -= length
            points.append(BeamPoint(x: x, y: y))
            guard let wall, remaining > 1e-7 else { break }
            if wall.nx != 0 { ux = -ux }
            if wall.ny != 0 { uy = -uy }
            let nudge = min(0.001, remaining)
            x += ux * nudge
            y += uy * nudge
            remaining -= nudge
        }
        // Damage remains at the physics rate. Sustained misses share the web
        // and server's cosmetic cadence; finite hits still show their beam
        // immediately, before the resulting shield or death effect.
        if tank.starmanTime <= 0 || time + 1e-9 >= (nextBoostEffects[tank.id] ?? 0) || !targets.isEmpty {
            nextBoostEffects[tank.id] = time + 4 / 60
            effect("laser", x: tank.x, y: tank.y, owner: tank.id, points: points)
        }
        for targetIndex in targets { hurt(targetIndex, owner: tank.id) }
    }

    private func detonate(_ bullet: ArenaBullet, flight: CannonFlight? = nil) {
        let previousContext = impactContext
        impactContext = (bullet.id, "grenade", flight?.endTick ?? Double(snapshot.tick))
        defer { impactContext = previousContext }
        effect("blast", x: bullet.x, y: bullet.y, owner: bullet.owner, flight: flight)
        for index in snapshot.tanks.indices {
            let tank = snapshot.tanks[index]
            guard tank.id != bullet.owner, tank.hp > 0, tank.invulnerable == 0,
                hypot(tank.x - bullet.x, tank.y - bullet.y) <= 237,
                maze.rayHit(x: bullet.x, y: bullet.y, dx: tank.x - bullet.x, dy: tank.y - bullet.y, radius: 0)
                    == nil
            else { continue }
            hurt(index, owner: bullet.owner)
        }
    }

    private func hurt(_ index: Int, owner: Int, starman: Bool = false) {
        let tank = snapshot.tanks[index]
        guard canDamage(owner: owner, target: tank), tank.hp > 0, starman || tank.invulnerable == 0 else {
            return
        }
        let contact = ImpactContact(
            projectileId: impactContext?.id ?? 0,
            kind: impactContext?.kind ?? (starman ? "starman" : "laser"),
            tick: impactContext?.tick ?? Double(snapshot.tick),
            target: tank.id, spawnSerial: tank.spawnSerial, before: ImpactContactPose(tank))
        if !starman && tank.shield > 0 {
            snapshot.tanks[index].shieldCharges = max(1, tank.shieldCharges) - 1
            if snapshot.tanks[index].shieldCharges == 0 {
                snapshot.tanks[index].shield = 0
            }
            snapshot.tanks[index].invulnerable = 0.35
            snapshot.tanks[index].spawnProtected = false
            effect("shield", x: tank.x, y: tank.y, owner: owner, contact: contact)
            return
        }
        roundCombat.record(
            owner: owner, victim: tank.id, friendly: !opposes(owner: owner, target: tank),
            primary: localID, secondary: secondaryLocalID)
        if onRoundResults != nil, (activeRules?.infinityTarget ?? 0) == 0,
            owner == localID || owner == secondaryLocalID || tank.id == localID
                || tank.id == secondaryLocalID,
            owner == tank.id || opposes(owner: owner, target: tank)
        {
            roundKills.append(.init(killer: owner, victim: tank.id))
        }
        snapshot.tanks[index].hp = 0
        snapshot.tanks[index].grenadeEpoch = nil
        resetFireInput(player: tank.id)
        if killScoring { snapshot.tanks[index].score -= 1 }
        snapshot.tanks[index].respawnTime = respawnsEnabled ? respawnDelay : 0
        if let shooter = snapshot.tanks.firstIndex(where: { $0.id == owner }) {
            if killScoring { snapshot.tanks[shooter].score += 1 }
            snapshot.tanks[index].killedBy = snapshot.tanks[shooter].name
            snapshot.tanks[index].killedByColor = GamePalette.colors[snapshot.tanks[shooter].colorIndex]
        } else if var shooter = parkedRoamers[owner] {
            if killScoring {
                shooter.score += 1
                parkedRoamers[owner] = shooter
            }
            snapshot.tanks[index].killedBy = shooter.name
            snapshot.tanks[index].killedByColor = GamePalette.colors[shooter.colorIndex]
        }
        effect("hit", x: tank.x, y: tank.y, owner: owner, contact: contact)
    }

    private func opposes(owner: Int, target: ArenaTank) -> Bool {
        guard owner != target.id else { return false }
        let team = team(of: owner)
        return team == 0 || team != target.team
    }

    private func team(of id: Int) -> Int {
        for index in snapshot.tanks.indices where snapshot.tanks[index].id == id {
            return snapshot.tanks[index].team
        }
        return parkedRoamers[id]?.team ?? 0
    }

    private func canDamage(owner: Int, target: ArenaTank) -> Bool {
        owner != target.id && (friendlyFire || opposes(owner: owner, target: target))
    }

    private func starmanContacts() {
        for firstIndex in snapshot.tanks.indices
        where snapshot.tanks[firstIndex].hp > 0 && snapshot.tanks[firstIndex].starmanTime > 0 {
            for secondIndex in snapshot.tanks.indices where secondIndex != firstIndex {
                // Re-read both lives for each pair: a tank which just died in a
                // mutual contact cannot continue killing a third neighbour.
                let first = snapshot.tanks[firstIndex]
                let second = snapshot.tanks[secondIndex]
                guard first.hp > 0, second.hp > 0,
                    second.starmanTime == 0 || secondIndex > firstIndex,
                    canDamage(owner: first.id, target: second),
                    hypot(second.x - first.x, second.y - first.y) <= 34,
                    !maze.segmentBlocked(
                        x: first.x, y: first.y, dx: second.x - first.x, dy: second.y - first.y)
                else { continue }
                if first.starmanTime > 0 && second.starmanTime > 0 {
                    // Commit both ordinary kill/death ledgers before standings
                    // and score-target evaluation, with no transient winner.
                    hurt(secondIndex, owner: first.id, starman: true)
                    hurt(firstIndex, owner: second.id, starman: true)
                } else if second.invulnerable == 0 || second.spawnProtected {
                    hurt(secondIndex, owner: first.id, starman: true)
                }
            }
        }
    }

    private func updateStandings() {
        struct OwnedProjectiles {
            var ammo = 0
            var grenades = 0
            var grenadeLife = 0.0
            var locked = false
        }
        var owned = [OwnedProjectiles](repeating: OwnedProjectiles(), count: snapshot.tanks.count)
        var tankIndices: [Int: Int] = [:]
        for index in snapshot.tanks.indices { tankIndices[snapshot.tanks[index].id] = index }
        var boosted: [Int] = []
        boosted.reserveCapacity(projectiles.count)
        // Ammo, fuses, and locks all describe this same projectile population.
        // Preserve projectile order while calculating them in one pass.
        for index in projectiles.indices {
            let owner = projectiles[index].wire.owner
            if projectiles[index].boosted { boosted.append(projectiles[index].wire.id) }
            if let ownerIndex = tankIndices[owner] {
                let tank = snapshot.tanks[ownerIndex]
                if !projectiles[index].boosted && projectiles[index].wire.belongsToMagazine(of: tank) {
                    owned[ownerIndex].ammo += 1
                }
                if projectiles[index].wire.kind == "grenade"
                    && projectiles[index].wire.ammoEpoch == (tank.grenadeEpoch ?? tank.ammoEpoch)
                {
                    owned[ownerIndex].grenades += 1
                    owned[ownerIndex].grenadeLife = max(
                        owned[ownerIndex].grenadeLife, projectiles[index].wire.life)
                }
            }
            if let target = tankIndices[projectiles[index].wire.target], owner != snapshot.tanks[target].id {
                let ownerTeam =
                    tankIndices[owner].map { snapshot.tanks[$0].team } ?? parkedRoamers[owner]?.team ?? 0
                if friendlyFire || ownerTeam == 0 || ownerTeam != snapshot.tanks[target].team {
                    owned[target].locked = true
                }
            }
        }
        snapshot.boostedBulletIds = boosted
        let roster = snapshot.tanks + Array(parkedRoamers.values)
        let sorted = roster.sorted { $0.score == $1.score ? $0.id < $1.id : $0.score > $1.score }
        let ranks = Dictionary(
            uniqueKeysWithValues: sorted.enumerated().map { ($0.element.id, $0.offset + 1) })
        snapshot.leaderboard = sorted.prefix(hasConfiguredRules && maze.world == nil ? sorted.count : 10).map
        {
            LeaderboardEntry(
                id: $0.id, name: $0.name, score: $0.score, colorIndex: $0.colorIndex, bot: $0.bot,
                team: $0.team, difficulty: $0.bot ? $0.difficulty : nil)
        }
        snapshot.tankCount = roster.count
        snapshot.teamScores = (1...4).map { team in
            roster.filter { $0.team == team }.map(\.score).reduce(0, +)
        }
        for index in snapshot.tanks.indices {
            snapshot.tanks[index].rank = ranks[snapshot.tanks[index].id] ?? 1
            snapshot.tanks[index].ammoUsed = owned[index].ammo
            snapshot.tanks[index].grenades = owned[index].grenades
            snapshot.tanks[index].grenadeLife = owned[index].grenadeLife
            snapshot.tanks[index].locked = owned[index].locked
        }
        if maze.world == nil, let rules = activeRules, rules.infinityTarget > 0, snapshot.result == nil {
            if rules.teamMode == "teams",
                let winner = snapshot.teamScores.firstIndex(where: { $0 >= rules.infinityTarget })
            {
                snapshot.result = ArenaResult(
                    name: rules.teamNames.indices.contains(winner)
                        ? rules.teamNames[winner] : "Team \(winner + 1)", team: winner + 1,
                    score: snapshot.teamScores[winner])
            } else if rules.teamMode != "teams",
                let winner = sorted.first(where: { $0.score >= rules.infinityTarget })
            {
                snapshot.result = ArenaResult(id: winner.id, name: winner.name, score: winner.score)
            }
        }
    }
}
