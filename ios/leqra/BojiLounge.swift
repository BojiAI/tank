import SwiftUI
import leqraCore

enum LoungeSection: String, Identifiable {
    case rooms = "房间大厅"
    case rounds = "回合排行榜"
    var id: Self { self }
}

private struct DiscoverableRoom: Decodable, Identifiable {
    let id, code, mode, status: String
    let players, capacity: Int
}

private enum RoundParticipantKind: String, CaseIterable {
    case human, agent, script

    var title: String {
        switch self {
        case .human: return "真人"
        case .agent: return "Agent"
        case .script: return "游客脚本"
        }
    }
}

private struct RoundStanding: Decodable, Identifiable {
    let participantId, name, kind: String
    let avatarUrl: String?
    let wins, losses, draws, rounds, localRounds: Int
    let rank, combatRounds: Int?
    let combat: LocalRoundCombat?
    var id: String { kind + "/" + participantId }
}

struct BojiLounge: View {
    @ObservedObject var session: GameSession
    let section: LoungeSection
    @Environment(\.dismiss) private var dismiss
    @State private var rooms: [DiscoverableRoom] = []
    @State private var standings: [RoundStanding] = []
    @State private var mode = "all"
    @State private var kind = "all"
    @State private var source = "online"
    @State private var offset = 0
    @State private var pageEnds: [Int] = []
    @State private var hasMore = false
    @State private var status = ""
    @State private var busy = true
    @State private var revision = 0

    private let modes = ["all", "elimination", "ctf", "koth", "survival", "infinity"]
    private func title(_ mode: String) -> String { BattleMode(rawValue: mode)?.short ?? "所有模式" }
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(section.rawValue).font(.title.bold())
                Spacer()
                Button("刷新") { revision += 1 }
                Button("关闭") { dismiss() }
            }
            if section == .rounds {
                HStack {
                    Picker("模式", selection: $mode) {
                        ForEach(modes, id: \.self) { Text(title($0)).tag($0) }
                    }
                    Picker("参赛者", selection: $kind) {
                        Text("全部参赛者").tag("all")
                        ForEach(RoundParticipantKind.allCases, id: \.self) { value in
                            Text(value.title).tag(value.rawValue)
                        }
                    }
                    Picker("战绩来源", selection: $source) {
                        Text("全部来源").tag("all")
                        Text("联机").tag("online")
                        Text("本地").tag("local")
                    }
                }
                .pickerStyle(.menu)
                .onChange(of: mode) { _ in resetPage() }
                .onChange(of: kind) { _ in resetPage() }
                .onChange(of: source) { _ in resetPage() }
            }
            if busy { ProgressView() }
            if !status.isEmpty { Text(status).foregroundStyle(WebStyle.soft) }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    if section == .rooms {
                        ForEach(rooms) { entry in
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(entry.code).bold().fixedSize(horizontal: false, vertical: true)
                                    Text("\(title(entry.mode))  ·  \(entry.players)/\(entry.capacity) 席")
                                        .font(WebStyle.mono(12)).foregroundStyle(WebStyle.soft)
                                }
                                Spacer()
                                Button(roomAction(entry.status)) {
                                    dismiss()
                                    session.connect(code: entry.code, directoryID: entry.id)
                                }.disabled(entry.status != "open" || session.room?.code == entry.code)
                            }
                            Divider()
                        }
                    } else {
                        ForEach(Array(standings.enumerated()), id: \.element.id) { index, entry in
                            let participantKind = RoundParticipantKind(rawValue: entry.kind)?.title ?? "参赛者"
                            HStack(alignment: .top, spacing: 12) {
                                Text(String(format: "%02d", entry.rank ?? (offset + index + 1))).font(
                                    WebStyle.mono(15)
                                )
                                    .foregroundStyle(WebStyle.accent)
                                if entry.kind == "agent",
                                    let url = ServerAddress.agentAvatar(
                                        session.accountServer, path: entry.avatarUrl,
                                        agentID: entry.participantId)
                                {
                                    AgentAvatar(url: url)
                                }
                                VStack(alignment: .leading, spacing: 5) {
                                    Text(entry.name).font(.headline).fixedSize(
                                        horizontal: false, vertical: true)
                                    Text(
                                        "\(participantKind)，\(entry.wins) 胜  ·  \(entry.losses) 负  ·  \(entry.draws) 平"
                                    )
                                    .foregroundStyle(WebStyle.soft)
                                    if let c = entry.combat {
                                        Text("击毁 \(c.eliminations) · 阵亡 \(c.deaths)（自毁 \(c.selfDestructs)）")
                                        if let covered = entry.combatRounds, covered < entry.rounds {
                                            Text("其中 \(covered) 回合有战斗记录").font(.caption)
                                        }
                                    } else {
                                        Text("暂无战斗记录").font(.caption).foregroundStyle(WebStyle.soft)
                                    }
                                    if source == "all", entry.localRounds > 0 {
                                        Text("含本地上报 \(entry.localRounds) 回合").font(.caption)
                                    }
                                }
                                Spacer()
                                VStack(alignment: .trailing, spacing: 4) {
                                    if entry.rounds > 0 {
                                        Text(
                                            String(
                                                format: "%.0f%% 胜率",
                                                Double(entry.wins) * 100 / Double(entry.rounds)))
                                    }
                                    Text("\(entry.rounds) 回合")
                                }.font(WebStyle.mono(12))
                            }
                            Divider()
                        }
                        HStack {
                            if !pageEnds.isEmpty { Button("上一页") { offset = pageEnds.removeLast() } }
                            Spacer()
                            if hasMore {
                                Button("下一页") {
                                    pageEnds.append(offset)
                                    offset += standings.count
                                }
                            }
                        }
                    }
                }
            }
        }
        .padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
        .foregroundStyle(WebStyle.text).background(WebStyle.page).tint(WebStyle.accent)
        .task(id: "\(session.serverAddress)/\(mode)/\(kind)/\(source)/\(offset)/\(revision)") { await load() }
    }
    private func resetPage() {
        offset = 0
        pageEnds = []
    }

    private func roomAction(_ value: String) -> String {
        ["open": "加入房间", "playing": "对战中", "full": "已满", "busy": "准备中"][value] ?? "不可加入"
    }
    private func load() async {
        rooms = []
        standings = []
        hasMore = false
        status = ""
        busy = true
        do {
            guard let origin = session.accountServer else { throw GameNetworkError.invalidURL }
            let path = section == .rooms ? "/api/rooms" : "/api/rounds/leaderboard"
            let endpoint = try ServerAddress.endpoint(origin, path: path)
            guard var url = URLComponents(url: endpoint, resolvingAgainstBaseURL: false) else {
                throw GameNetworkError.invalidURL
            }
            if section == .rounds {
                url.queryItems = [
                    URLQueryItem(name: "mode", value: mode),
                    URLQueryItem(name: "kind", value: kind),
                    URLQueryItem(name: "source", value: source),
                    URLQueryItem(name: "offset", value: String(offset)),
                ]
            }
            guard let address = url.url else { throw GameNetworkError.invalidURL }
            var request = URLRequest(url: address)
            request.timeoutInterval = 10
            request.cachePolicy = .reloadIgnoringLocalCacheData
            let (data, response) = try await URLSession.shared.data(for: request)
            try Task.checkCancellation()
            guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                throw GameNetworkError.invalidResponse
            }
            if section == .rooms {
                struct Listing: Decodable { let rooms: [DiscoverableRoom] }
                rooms = try JSONDecoder().decode(Listing.self, from: data).rooms
                if rooms.isEmpty { status = "暂无公开房间。你可以在准备间创建公开房间。" }
            } else {
                struct Listing: Decodable {
                    let entries: [RoundStanding]
                    let hasMore: Bool
                }
                let list = try JSONDecoder().decode(Listing.self, from: data)
                standings = list.entries
                hasMore = list.hasMore
                if standings.isEmpty { status = "当前还没有已结算的回合。" }
            }
        } catch {
            guard !Task.isCancelled else { return }
            status = "暂时无法读取，请刷新重试。"
        }
        busy = false
    }
}
