import Foundation

public struct LocalRoundCombat: Codable, Equatable, Sendable {
    public var eliminations = 0
    public var deaths = 0
    public var selfDestructs = 0
    public var teamKills = 0
}

/// Captures only the local seats' confirmed deaths and kills until settlement.
struct LocalCombatLedger {
    private var pilots: [Int: LocalRoundCombat] = [:]
    var hasCombat: Bool { !pilots.isEmpty }

    mutating func record(owner: Int, victim: Int, friendly: Bool, primary: Int, secondary: Int?) {
        if victim == primary || victim == secondary {
            pilots[victim, default: .init()].deaths += 1
            if owner == victim { pilots[victim, default: .init()].selfDestructs += 1 }
        }
        if owner != victim && (owner == primary || owner == secondary) {
            if friendly {
                pilots[owner, default: .init()].teamKills += 1
            } else {
                pilots[owner, default: .init()].eliminations += 1
            }
        }
    }

    mutating func settle(_ results: [LocalRoundOutcome]) -> [LocalRoundOutcome] {
        var events = results.map { outcome in
            LocalRoundOutcome(
                pilot: outcome.pilot, result: outcome.result,
                combat: pilots.removeValue(forKey: outcome.pilot) ?? .init())
        }
        for (pilot, combat) in pilots.sorted(by: { $0.key < $1.key }) {
            events.append(LocalRoundOutcome(pilot: pilot, result: "", combat: combat))
        }
        pilots.removeAll(keepingCapacity: true)
        return events
    }
}

/// Results for human seats at a resolved boundary of an on-device match.
public struct LocalRoundOutcome: Equatable, Sendable {
    public let pilot: Int
    public let result: String
    public var combat = LocalRoundCombat()

    static func terminal(
        tanks: [ArenaTank], winner: Int, team: Int, survivalStatus: String? = nil
    ) -> [Self] {
        tanks.filter { !$0.bot && !$0.survivalEnemy }.map { tank in
            let result: String
            if let survivalStatus {
                result = survivalStatus == "lost" ? "loss" : "win"
            } else if winner < 0 && team == 0 {
                result = "draw"
            } else {
                result = tank.id == winner || (team > 0 && tank.team == team) ? "win" : "loss"
            }
            return Self(pilot: tank.id, result: result)
        }
    }

    struct Kill: Hashable {
        let killer: Int, victim: Int
        var reversed: Self { Self(killer: victim, victim: killer) }
    }

    static func encounters(_ kills: [Kill], primary: Int, secondary: Int?) -> [Self] {
        let pairs = Set(kills)
        var results: [Self] = []
        func record(_ pilot: Int, _ result: String) {
            if pilot == primary || pilot == secondary { results.append(Self(pilot: pilot, result: result)) }
        }
        for kill in kills {
            if kill.killer == kill.victim {
                record(kill.victim, "loss")
            } else if pairs.contains(kill.reversed) {
                if kill.killer < kill.victim {
                    record(kill.killer, "draw")
                    record(kill.victim, "draw")
                }
            } else {
                record(kill.killer, "win")
                record(kill.victim, "loss")
            }
        }
        return results
    }
}
