import Foundation

/// Describes the rules currently being edited or played, including fixed-map
/// duration thresholds and Infinity's independent pickup population.
public struct PowerupHelp: Sendable {
    public static let kinds = [
        "cannon", "ghost", "laser", "homing", "grenade", "speed", "rapid", "scatter", "shield", "starman",
    ]
    public let infinity: Bool
    public let powerDuration: Int
    public let starDuration: Int
    public let groundLifetime: Int
    public let enabledKinds: Set<String>
    public let spawningEnabled: Bool
    private let frequency: String

    public init(rules: RoomRules, world: ArenaWorld? = nil, infinity override: Bool? = nil) {
        infinity = override ?? rules.infinity
        let sizes = [
            "compact": 49, "standard": 72, "large": 120, "huge": 168, "giant": 224, "ultrawide": 336,
        ]
        let area = world.map { $0.cols * $0.rows } ?? sizes[rules.mapSize] ?? 72
        powerDuration = infinity || area >= 168 ? 15 : 10
        starDuration =
            infinity ? 8 : area >= 336 ? 8 : area >= 224 ? 7 : area >= 168 ? 6 : area >= 120 ? 5 : 4
        let cap = Int((Double(area) / 9.8).rounded())
        groundLifetime = infinity ? 30 : max(area <= 120 ? 30 : 0, cap * 8 / 3)
        enabledKinds = infinity ? Set(Self.kinds) : Set(rules.weapons).intersection(Self.kinds)
        spawningEnabled = infinity || rules.pickupRate != "off" && !enabledKinds.isEmpty
        frequency = rules.pickupRate
    }

    public var summary: String {
        let timing =
            "多数强化道具拾取后持续 \(powerDuration) 秒，无敌星持续 \(starDuration) 秒。未拾取的道具将在 \(groundLifetime) 秒后消失。"
        if infinity {
            return "10 种强化道具都可在活跃玩家附近生成。 " + timing
                + " 无限模式使用独立的生成频率，并启用全部强化道具。"
        }
        guard spawningEnabled else { return "此房间已关闭强化道具生成。 " + timing }
        let interval =
            frequency == "superfast"
            ? "1–2" : frequency == "fast" ? "2–3.5" : frequency == "slow" ? "7–10" : "4–6"
        return
            "已启用 \(enabledKinds.count) 种强化道具，共 10 种。未达数量上限时，每隔 \(interval) 秒生成新道具。 "
            + timing
    }

    public func description(for kind: String, includeGrenadeControls: Bool = false) -> String {
        let timer = "\(powerDuration) 秒"
        var effect: String
        switch kind {
        case "cannon":
            effect =
                "最多 3 发，持续 \(timer)。可穿过敌方坦克和内墙，从外墙反弹，每发飞行 5.3 秒。"
        case "ghost":
            effect =
                "\(timer)内可以穿过迷宫内墙，外墙仍无法穿过。可与武器和其他增益叠加。"
        case "laser":
            effect =
                "最多 3 发，持续 \(timer)。光束瞬发并可反弹，击中沿途所有敌方坦克。射程为\(infinity ? "36 个迷宫格" : "迷宫周长的两倍")。"
        case "homing":
            effect =
                "最多 3 发导弹，持续 \(timer)。可追踪视野内的敌方坦克并从墙壁反弹。射程为\(infinity ? "18 个迷宫格" : "迷宫周长的一半")。"
        case "grenade":
            effect =
                "最多投掷 3 次，持续 \(timer)。手雷自动追踪敌方坦克，撞击或 10 秒引信结束时爆炸。墙壁会挡住爆炸。"
            if includeGrenadeControls {
                effect += " 再次按下开火键即可提前引爆，松开后才能投掷下一枚。"
            }
        case "speed":
            effect =
                "最多叠加 5 层，每层增加 65% 移速和 25% 转向速度。再次拾取会将持续时间刷新为 \(timer)。"
        case "rapid":
            effect =
                "\(timer)内累计可开火 3 秒，发射高速、可反弹的小口径弹丸。射程为\(infinity ? "18 个迷宫格" : "迷宫周长的四分之一")。"
        case "scatter": effect = "最多 5 轮，持续 \(timer)。每轮发射 3 颗高速、可反弹的散弹。"
        case "shield":
            effect =
                "最多 5 层，每层抵挡一次伤害。再次拾取会将持续时间刷新为 \(timer)。"
        case "starman":
            effect =
                "\(starDuration) 秒内无敌、可穿墙和撞毁敌方坦克，开火无需冷却。普通炮弹最多 5 发在场；强化武器弹药无限，装备计时暂停。"
        default: effect = ""
        }
        if !infinity && (!spawningEnabled || !enabledKinds.contains(kind)) {
            return "此房间已关闭。 " + effect
        }
        return effect
    }
}
