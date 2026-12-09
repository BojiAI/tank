import Foundation

public enum ArenaTypography {
    /// Screen-space size shared by tank identities and their death notices.
    public static func labelSize(zoom: Double, infinity: Bool, fontScale: Double = 1) -> Double {
        let zoomedSize = min(26, (infinity ? 19 : 18) * zoom)
        return max(18 * max(1, fontScale), zoomedSize)
    }
}

public struct DeathNotice: Equatable, Sendable {
    public let killer: String
    public let color: String
    public var text: String { "Killed by " + killer }

    public init?(tank: ArenaTank?) {
        guard let tank, tank.hp <= 0, !tank.killedBy.isEmpty else { return nil }
        killer = tank.killedBy
        color = tank.killedByColor
    }
}
