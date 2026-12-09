import Foundation

extension ArenaTank {
    /// Trust the actual tier in the snapshot, never the editable callsign.
    public var botWarning: String? { bot && difficulty == "godlike" ? "神级" : nil }
}

extension ArenaSnapshot {
    /// Fixed-match winners identify a tank; every member of its positive team
    /// shares that win. Missing pilots and draws have no local result.
    public func isWinningSide(localID: Int) -> Bool? {
        guard winner >= 0,
            let local = tanks.first(where: { $0.id == localID }),
            let winningTank = tanks.first(where: { $0.id == winner })
        else { return nil }
        return winner == localID || local.team > 0 && local.team == winningTank.team
    }
}

/// Text and progress values shared by both native arena layouts. Equipment and
/// readiness are separate so a respawn or cooldown is never printed twice.
public struct PilotReadout: Equatable, Sendable {
    public var weapon = "普通炮弹"
    public var buffs = ""
    public var readiness = "可开火"
    public var fireLabel = "开火"
    public var fireHint = "按住开火"
    public var progress = 1.0
    public var capacity = 5
    public var available = 5
    public var firingSeconds: Double?
    public var locked = false
    public var unlimited = false

    public init(
        tank: ArenaTank, snapshot: ArenaSnapshot, infinity: Bool, paused: Bool = false,
        online: Bool = true
    ) {
        let alive = tank.hp > 0
        unlimited = alive && tank.starmanTime > 0 && !tank.power.isEmpty
        capacity =
            tank.power == "rapid"
            ? 115
            : tank.power == "scatter"
                ? 12 : ["homing", "grenade", "laser", "cannon"].contains(tank.power) ? 3 : 5
        let boosted = Set(snapshot.boostedBulletIds)
        let allOwned = snapshot.bullets.filter { $0.belongsToMagazine(of: tank) }
        let ordinary = allOwned.filter { !boosted.contains($0.id) }
        // Normalized fixed packets retain the authoritative count even while
        // rendering its projectiles on the delayed remote-entity timeline.
        let used =
            tank.power == "laser"
            ? max(0, 3 - tank.charges) : infinity ? tank.ammoUsed : max(tank.ammoUsed, ordinary.count)
        available = alive ? max(0, capacity - used) : 0
        // Boosted grenades still detonate; only ammunition-slot accounting
        // excludes Starman shots.
        let ownedGrenades = snapshot.bullets.filter {
            $0.owner == tank.id && $0.kind == "grenade"
                && $0.ammoEpoch == (tank.grenadeEpoch ?? tank.ammoEpoch)
        }
        let grenadeLife =
            infinity ? tank.grenadeLife : max(tank.grenadeLife, ownedGrenades.map(\.life).max() ?? 0)
        let grenades =
            infinity ? (grenadeLife > 0 ? tank.grenades : 0) : max(tank.grenades, ownedGrenades.count)
        let projectileLocked =
            tank.locked
            || snapshot.bullets.contains { bullet in
                guard bullet.kind == "homing" || bullet.kind == "grenade", bullet.target == tank.id,
                    bullet.owner != tank.id
                else { return false }
                let owner = snapshot.tanks.first { $0.id == bullet.owner }
                return snapshot.rules?.friendlyFire == true || owner == nil || owner?.team == 0
                    || owner?.team != tank.team
            }
        let names = [
            "rapid": "机枪", "scatter": "霰弹枪", "homing": "追踪导弹", "grenade": "手雷",
            "laser": "激光", "cannon": "加农炮",
        ]
        let base = names[tank.power] ?? "普通炮弹"
        if alive {
            if grenades > 0 {
                weapon = "手雷，\(String(format: "%.1f", grenadeLife)) 秒"
            } else if unlimited {
                weapon = base + "，无限弹药"
            } else if tank.power.isEmpty {
                weapon = base
            } else {
                weapon =
                    base
                    + (["scatter", "homing", "grenade", "laser", "cannon"].contains(tank.power)
                        ? " ×\(tank.charges)" : "")
                    + "，\(tank.power == "rapid" ? "剩余 " : "")\(Int(ceil(tank.powerTime))) 秒"
            }
            if tank.power == "rapid" && !unlimited {
                firingSeconds = Double(max(0, min(180, tank.machineRounds))) / 60
            }
            var lines: [String] = []
            if tank.shield > 0 {
                lines.append("护盾×\(min(5, max(1, tank.shieldCharges))) \(Int(ceil(tank.shield))) 秒")
            }
            if tank.speedTime > 0 {
                lines.append("高速×\(min(5, max(1, tank.speedStacks))) \(Int(ceil(tank.speedTime))) 秒")
            }
            if tank.starmanTime > 0 {
                lines.append("无敌 \(Int(ceil(tank.starmanTime))) 秒")
            } else if tank.ghostTime > 0 {
                lines.append("穿墙 \(Int(ceil(tank.ghostTime))) 秒")
            }
            buffs =
                lines.count > 2
                ? lines.map {
                    $0.hasPrefix("护盾")
                        ? String($0.split(separator: " ")[0])
                        : $0.replacingOccurrences(of: " ([0-9]+) 秒$", with: "$1", options: .regularExpression)
                }.joined(separator: " ") : lines.joined(separator: "，")
        } else {
            weapon = ""
        }
        var unavailable: (text: String, label: String, progress: Double, hint: String?)?
        if snapshot.result != nil || snapshot.phase == "matchOver" {
            unavailable = ("对战结束", "完成", 1, nil)
        } else if infinity {
            if !alive {
                unavailable = (
                    paused && online
                        ? "暂停重生" : "\(String(format: "%.1f", tank.respawnTime)) 秒后重生", "已出局", 0,
                    nil
                )
            } else if paused {
                unavailable = ("已暂停", "已暂停", 1, nil)
            }
        } else if snapshot.phase == "roundOver" {
            unavailable = ("回合结束", "完成", 1, nil)
        } else if paused || snapshot.phase == "paused" {
            unavailable = ("已暂停", "已暂停", 1, nil)
        } else if snapshot.phase == "countdown" {
            unavailable = ("准备", "开火", 0, nil)
        } else if snapshot.phase != "playing" {
            unavailable = ("准备", "开火", 1, nil)
        } else if let survival = snapshot.objectives?.survival, survival.status == "break" {
            unavailable = ("下一波 \(Int(ceil(survival.breakTime))) 秒", "等待", 0, "下一波")
        } else if !alive {
            let mode = snapshot.objectives?.mode ?? snapshot.rules?.mode ?? "elimination"
            let text =
                mode == "survival"
                ? "下一波重返"
                : ["ctf", "koth"].contains(mode) && snapshot.objectives?.suddenDeath != true
                    ? "\(String(format: "%.1f", tank.respawnTime)) 秒后重生" : "已出局"
            unavailable = (text, "已出局", 0, nil)
        }
        if unavailable == nil && tank.spawnProtected && tank.invulnerable > 0 {
            unavailable = ("出生保护", "等待", 0, "等待开火")
        }
        locked = unavailable == nil && projectileLocked
        fireHint = tank.power == "grenade" ? "按住投掷" : "按住开火"
        if let unavailable {
            readiness = unavailable.text
            fireLabel = unavailable.label
            progress = unavailable.progress
            fireHint = unavailable.hint ?? fireHint
        } else if grenades > 0 {
            readiness = "可以引爆"
            fireLabel = "击毁"
            fireHint =
                tank.power == "grenade" ? "按住投掷，点按引爆" : "点按引爆，按住开火"
        } else {
            let cooldown = tank.starmanTime > 0 ? 0 : tank.cooldown
            let free = unlimited ? Int.max : tank.power == "laser" ? tank.charges : available
            let need = tank.power == "scatter" ? 3 : 1
            let cooldowns: [String: Double] = [
                "cannon": 0.85 / 3, "laser": 0.85 / 3, "rapid": 0, "scatter": 0.27, "homing": 0.36,
                "grenade": 0.8,
            ]
            let fallback = cooldowns[tank.power] ?? 0.34
            let total = tank.cooldownTotal > 0 ? tank.cooldownTotal : fallback
            progress = cooldown > 0 ? max(0, min(1, 1 - cooldown / max(0.001, total))) : free < need ? 0 : 1
            if cooldown > 0 {
                let time = String(
                    format: "%.1f", max(0.1, (cooldown * 10).rounded(.toNearestOrAwayFromZero) / 10))
                readiness = "冷却 \(time) 秒"
                fireLabel = time + "s"
            } else if free < need {
                readiness = "等待弹药"
                fireLabel = "等待"
            }
            if tank.power == "grenade" { fireHint = "按住投掷" }
        }
    }
}
