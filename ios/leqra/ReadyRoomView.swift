import QuartzCore
import SwiftUI
import leqraCore

struct ReadyRoomView: View {
    @ObservedObject var session: GameSession
    var landscape: Bool
    @State private var lounge: LoungeSection?
    @State private var settingsOpen = false
    @State private var playersOpen = false
    @State private var codeDraft = ""
    @State private var inviteCopied = false
    @State private var spectatorInviteCopied = false

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                WebPanel(accent: true, paddingAmount: 16) {
                    Group {
                        if landscape {
                            HStack(alignment: .top, spacing: 24) {
                                intro.frame(maxWidth: .infinity)
                                configuration.frame(maxWidth: .infinity)
                            }
                        } else {
                            VStack(alignment: .leading, spacing: 18) {
                                intro
                                configuration
                            }
                        }
                    }
                }.frame(maxWidth: landscape ? 650 : 420)
                    .accessibilityElement(children: .contain).accessibilityIdentifier("readyRoomCard")
                    .padding(12).frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }.frame(width: geometry.size.width, height: geometry.size.height)
                .accessibilityIdentifier("readyRoomScroll")
                .scrollDismissesKeyboard(.interactively)
        }.sheet(item: $lounge) { section in
            BojiLounge(session: session, section: section)
        }.onReceive(session.guestInviteInstruction) { instruction in
            UIPasteboard.general.string = instruction
            session.status = "直播邀请指令已复制，可分享给观众。"
        }
    }

    private var publicSelected: Bool { session.room?.infinityPublic ?? session.publicInfinitySelected }
    private var intro: some View {
        VStack(alignment: .leading, spacing: 12) {
            if session.room == nil {
                Image("ArenaCover").resizable().scaledToFit().accessibilityHidden(true)
                Text("TANK ARENA").font(.system(size: 34, weight: .black)).italic()
                    .accessibilityLabel("坦克竞技场")
            }
            HStack {
                Button("房间大厅") { lounge = .rooms }
                Button("回合排行榜") { lounge = .rounds }
            }.buttonStyle(WebButtonStyle())
            Text(session.room == nil ? "本地房间" : "联机房间").font(WebStyle.mono()).foregroundStyle(
                WebStyle.soft)
            if session.isHost && BattleMode.extraModesEnabled {
                HStack(spacing: 9) {
                    WebSwitch(isOn: Binding(get: { publicSelected }, set: session.togglePublic)).frame(
                        width: 51, height: 31
                    ).scaleEffect(0.7).frame(width: 35, height: 20).accessibilityIdentifier(
                        "publicInfinityToggle")
                    Text("公开无限战场").font(.system(size: 13, weight: .bold))
                    Spacer()
                }.frame(minHeight: 44)
            }
            Button {
                session.play()
            } label: {
                HStack {
                    Spacer()
                    RoomStartLabel(
                        title: playLabel, deadline: session.isHost ? session.roomStartDeadline : nil)
                    Spacer()
                    Image(systemName: session.isHost ? "arrow.right" : "checkmark")
                }
            }.buttonStyle(WebButtonStyle(kind: .play)).accessibilityIdentifier("playRoom")
                .disabled(
                    !(session.room?.canUseReadyAction(pilotID: session.roomPilotID)
                        ?? (publicSelected || session.localInfinityStartError.isEmpty)))
            ZStack {
                Text("机器人对战，准备好即可开始").hidden().accessibilityHidden(true)
                Text(readyHint)
            }.font(WebStyle.mono()).foregroundStyle(WebStyle.muted).multilineTextAlignment(.center).frame(
                maxWidth: .infinity)
            if GameSession.matchmakingAvailable {
                Button("休闲联机匹配") { session.openQueue() }.buttonStyle(WebButtonStyle())
                Button("真人 1 对 1 排位") { session.joinRanked() }.buttonStyle(WebButtonStyle())
                    .accessibilityIdentifier("joinHumanRanked")
                if let url = session.platformURL("leaderboard") {
                    Link("排位榜", destination: url).buttonStyle(WebButtonStyle())
                }
            }
            if session.room == nil {
                Button("分享联机房间 ↗") { session.shareRoom() }.buttonStyle(
                    WebButtonStyle(kind: .share)
                )
            } else {
                Button {
                    UIPasteboard.general.url = session.inviteURL
                    inviteCopied = true
                    Task { @MainActor in
                        try? await Task.sleep(nanoseconds: 2_000_000_000)
                        inviteCopied = false
                    }
                } label: {
                    Text(inviteCopied ? "邀请链接已复制 ✓" : "复制邀请链接 ↗").frame(
                        maxWidth: .infinity)
                }.buttonStyle(WebButtonStyle())
                if let room = session.room, session.isHost {
                    if !room.rules.infinity && !room.infinityActive && !room.infinityPublic
                        && room.matchmaking == nil && room.queue == nil && room.awayMatch.isEmpty
                    {
                        Button("复制 Agent 直播邀请") { session.send(.guestInvite(true)) }
                            .buttonStyle(WebButtonStyle()).accessibilityIdentifier("copyGuestInvite")
                    }
                    if room.guestInviteEnabled == true {
                        Button("关闭直播邀请") { session.send(.guestInvite(false)) }
                            .buttonStyle(WebButtonStyle(kind: .text))
                    }
                }
                if !publicSelected {
                    Button(spectatorInviteCopied ? "观战链接已复制 ✓" : "复制观战链接 ↗") {
                        UIPasteboard.general.url = session.spectatorInviteURL
                        spectatorInviteCopied = true
                        Task { @MainActor in
                            try? await Task.sleep(nanoseconds: 2_000_000_000)
                            spectatorInviteCopied = false
                        }
                    }.buttonStyle(WebButtonStyle()).accessibilityIdentifier("copySpectatorLink")
                }
            }
            if session.isHost && session.room?.matchmaking == nil {
                if let room = session.room {
                    Toggle(
                        "在大厅展示房间",
                        isOn: Binding(
                            get: { room.listed == true }, set: { session.send(.visibility($0)) }))
                } else {
                    Button("创建公开房间") { session.shareRoom(listed: true) }.buttonStyle(WebButtonStyle())
                }
            }
            Button("加入其他房间 ↗") { session.showJoin = true }.buttonStyle(WebButtonStyle(kind: .text))
                .frame(maxWidth: .infinity)
            if session.room != nil {
                Button("离开房间") { session.leave() }.buttonStyle(WebButtonStyle(kind: .danger))
                if let room = session.room {
                    Text(room.code).font(WebStyle.mono(13, weight: .bold)).textSelection(.enabled)
                        .accessibilityIdentifier("roomCodeValue")
                }
            }
            Text(
                session.room == nil
                    ? "可以立即本地对战，也可以分享房间邀请好友联机。"
                    : session.status.isEmpty
                        ? "房间已连接，可邀请好友或开始对战。" : session.status
            )
            .font(.system(size: 11)).lineSpacing(4).foregroundStyle(WebStyle.soft)
            if !publicSelected {
                Text(session.room?.startError ?? session.localInfinityStartError).font(.system(size: 11))
                    .foregroundStyle(WebStyle.danger)
                    .fixedSize(horizontal: false, vertical: true).frame(
                        maxWidth: .infinity, minHeight: 28, alignment: .topLeading)
            }
        }
    }

    private var configuration: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Text(session.identity).font(WebStyle.mono(11, weight: .bold)).foregroundStyle(
                    WebStyle.paint(session.colorIndex))
                Text("呼号").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
            }
            HStack(spacing: 8) {
                AccountKeyButton(
                    session: session, seat: 0, identity: session.identity, identifier: "openAccount")
            }
            WebDisclosure(isExpanded: $settingsOpen, title: "房间设置") {
                VStack(alignment: .leading, spacing: 12) {
                    Text("房间名称或代码").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                    TextField("房间名称", text: session.room == nil ? $session.roomName : $codeDraft)
                        .modifier(WebField()).autocorrectionDisabled()
                        .onAppear { codeDraft = session.room?.code ?? "" }
                        .onSubmit { if session.room != nil { session.send(.renameRoom(codeDraft)) } }
                        .disabled(!session.isHost)
                    if let room = session.room, let autoStart = room.autoStart,
                        ["lobby", "matchOver"].contains(room.phase)
                    {
                        Toggle(
                            "全员就绪后自动开始",
                            isOn: Binding(get: { autoStart }, set: { session.send(.autoStart($0)) })
                        ).disabled(!session.roomEditable).accessibilityIdentifier("roomAutoStart")
                    }
                    if publicSelected {
                        Text(
                            BattleMode.extraModesEnabled
                                ? "关闭公开无限战场后可选择房间模式和规则。"
                                : "此房间使用公开无限战场规则。"
                        )
                        .font(.system(size: 12)).foregroundStyle(WebStyle.soft)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(
                            "publicInfinityRulesNotice")
                    } else {
                        if BattleMode.extraModesEnabled {
                            Text("选择玩法").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                            modeChoices
                        }
                        ZStack(alignment: .topLeading) {
                            Text(
                                "生存小队最多支持 4 辆坦克，请先移除一辆机器人坦克再更改模式。"
                            ).hidden().accessibilityHidden(true)
                            Text(session.roomSetupError).accessibilityIdentifier("roomSetupError")
                        }.font(.system(size: 11)).foregroundStyle(WebStyle.danger)
                            .fixedSize(horizontal: false, vertical: true).frame(
                                maxWidth: .infinity, alignment: .leading)
                        // Measure every mode's wrapped copy at the current width.
                        // Selecting a mode changes ink, never the settings footprint.
                        ZStack(alignment: .topLeading) {
                            ForEach(BattleMode.allCases) { mode in
                                Text(mode.help).opacity(mode == session.selectedMode ? 1 : 0)
                                    .accessibilityHidden(mode != session.selectedMode)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }.font(.system(size: 10)).foregroundStyle(WebStyle.soft).frame(
                            maxWidth: .infinity, alignment: .leading)
                        HStack(spacing: 6) {
                            Button("规则") { session.showRules = true }
                            Button("组队对战") { session.showRules = true }
                            Button("预设") { session.showPresets = true }
                        }.buttonStyle(WebButtonStyle(compact: true))
                        ZStack(alignment: .topLeading) {
                            Text(
                                "最多 8 辆坦克，目标 999 波\n队友共享胜场，友军伤害已关闭。"
                            )
                            .hidden().accessibilityHidden(true)
                            Text(ruleSummary).accessibilityIdentifier("roomRuleSummary")
                        }.font(WebStyle.mono()).foregroundStyle(WebStyle.soft).lineSpacing(4)
                            .fixedSize(horizontal: false, vertical: true).frame(
                                maxWidth: .infinity, alignment: .leading)
                    }
                }.padding(.top, 12)
            }
            WebDisclosure(
                isExpanded: $playersOpen, title: "玩家与机器人",
                detail:
                    "\(session.room?.players.count ?? session.localBots.count + (session.localP2Enabled ? 2 : 1)) / \(session.room?.maxPlayers ?? (session.selectedMode == .survival ? 4 : 8))"
            ) {
                VStack(spacing: 10) {
                    if !session.hasLocalP2 {
                        Button("＋ 添加本地 P2") { session.setLocalP2Enabled(true) }
                            .buttonStyle(WebButtonStyle(compact: true)).disabled(!session.canAddLocalP2)
                            .accessibilityIdentifier("addLocalP2")
                    }
                    if session.isHost {
                        Button("＋ 添加机器人") { session.addBot() }.buttonStyle(WebButtonStyle(compact: true))
                            .accessibilityIdentifier("Add bot")
                    }
                    if let room = session.room {
                        ForEach(room.players) { member in RoomPilotRow(session: session, member: member) }
                        if !room.spectators.isEmpty {
                            Text("观战者").font(WebStyle.mono()).foregroundStyle(WebStyle.muted).frame(
                                maxWidth: .infinity, alignment: .leading)
                            ForEach(room.spectators) { member in
                                RoomPilotRow(session: session, member: member)
                            }
                        }
                    } else {
                        localHuman
                        if session.localP2Enabled { localSecondary }
                        ForEach($session.localBots) { $bot in
                            LocalBotRow(bot: $bot, teams: session.effectiveRules.teamMode == "teams") {
                                session.localBots.removeAll { $0.id == bot.id }
                            }
                        }
                    }
                }.padding(.top, 12)
            }
            Button("操作设置") { session.showControls = true }.buttonStyle(WebButtonStyle(compact: true))
            if GameSession.matchmakingAvailable, session.room != nil {
                Button("匹配对战") { session.openQueue() }.buttonStyle(WebButtonStyle(compact: true))
            }
        }
    }

    private var modeChoices: some View {
        HStack(spacing: 2) {
            ForEach(BattleMode.allCases) { mode in
                Button {
                    session.selectMode(mode)
                } label: {
                    VStack(spacing: 6) {
                        Image(systemName: mode.symbol).font(.system(size: 20)).frame(height: 24)
                        Text(mode.short).font(.system(size: 10, weight: .semibold)).multilineTextAlignment(
                            .center
                        ).frame(minHeight: 25)
                    }.frame(maxWidth: .infinity).padding(.vertical, 8)
                        .foregroundStyle(session.selectedMode == mode ? WebStyle.accent : WebStyle.muted)
                        .background(
                            session.selectedMode == mode ? WebStyle.accentWash : .clear,
                            in: RoundedRectangle(cornerRadius: 6)
                        )
                        .contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel(mode.title).accessibilityIdentifier(
                    "mode_" + mode.rawValue
                ).disabled(!session.isHost)
            }
        }.padding(3).background(WebStyle.sunken, in: RoundedRectangle(cornerRadius: 9))
            .overlay(
                RoundedRectangle(cornerRadius: 9).stroke(WebStyle.edge, lineWidth: 1).allowsHitTesting(false))
    }

    private var localHuman: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(session.identity).font(.system(size: 12, weight: .bold)).foregroundStyle(
                WebStyle.paint(session.colorIndex)
            ).fixedSize(horizontal: false, vertical: true)
            PaintChoices(selected: session.colorIndex, action: session.setPaint)
            if session.effectiveRules.teamMode == "teams" {
                Picker("Team", selection: $session.localTeam) {
                    ForEach(1...4, id: \.self) { Text("\($0) 队").tag($0) }
                }.font(.system(size: 12))
            }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(10).background(
            WebStyle.sunken, in: RoundedRectangle(cornerRadius: 7))
    }
    private var localSecondary: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .top) {
                Text(session.localCallsign + " (P2)").font(.system(size: 12, weight: .bold))
                    .foregroundStyle(WebStyle.paint(session.localP2ColorIndex)).fixedSize(
                        horizontal: false, vertical: true)
                Spacer(minLength: 4)
                Button("移除 P2") { session.setLocalP2Enabled(false) }.font(WebStyle.mono())
                    .foregroundStyle(WebStyle.danger)
                    .accessibilityIdentifier("removeLocalP2")
            }
            HStack(spacing: 8) {
                AccountKeyButton(
                    session: session, seat: 1, identity: session.localCallsign + " (P2)",
                    identifier: "openLocalAccount")
            }
            PaintChoices(selected: session.localP2ColorIndex, action: session.setLocalP2Paint)
            if session.effectiveRules.teamMode == "teams" {
                Picker("Team", selection: $session.localP2Team) {
                    ForEach(
                        1...(session.selectedMode == .survival ? 1 : session.selectedMode == .ctf ? 2 : 4),
                        id: \.self
                    ) { Text("\($0) 队").tag($0) }
                }.font(.system(size: 12))
            }
            Text(
                NativePlatform.isDesktop
                    ? "键位 1 控制 P1，键位 2 控制 P2。"
                    : "触控用于 P1，键盘和鼠标用于 P2。"
            )
            .font(.system(size: 11)).foregroundStyle(WebStyle.soft).fixedSize(
                horizontal: false, vertical: true)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(10).background(
            WebStyle.sunken, in: RoundedRectangle(cornerRadius: 7))
    }
    private var playLabel: String {
        if session.room?.infinityActive == true {
            return session.ownRoomMember?.spectating == true ? "观战无限模式" : "重新加入无限战场"
        }
        if session.isHost { return "开始" }
        if session.ownRoomMember?.spectating == true { return "等待房主" }
        return session.ownRoomMember?.ready == true ? "已准备 ✓" : "准备"
    }
    private var readyHint: String {
        if publicSelected { return "公开无限战场，不限时" }
        if session.effectiveRules.infinity { return "无限战场，准备好即可开始" }
        return session.room?.fixedRoomHint(pilotID: session.roomPilotID) ?? "机器人对战，准备好即可开始"
    }
    private var ruleSummary: String {
        let rules = session.effectiveRules
        if rules.infinity {
            return rules.infinityTarget == 0
                ? "不限时，最多 8 辆坦克" : "目标 \(rules.infinityTarget)，最多 8 辆坦克"
        }
        return
            "目标 \(rules.scoreTarget) \(rules.mode == "survival" ? "波" : "获胜")，最多 \(rules.mode == "survival" ? 4 : 8) 辆坦克\n队友共享胜场，友军伤害\(rules.friendlyFire ? "on" : "off")。"
    }
}

struct RoomStartLabel: View {
    let title: String
    let deadline: TimeInterval?

    var body: some View {
        if let deadline {
            TimelineView(.periodic(from: .now, by: 0.2)) { _ in
                let seconds = max(0, Int(ceil(deadline - CACurrentMediaTime())))
                Text(seconds > 0 ? "自动开始（\(seconds) 秒），点击重置" : "正在开局…")
                    .monospacedDigit()
            }
        } else {
            Text(title)
        }
    }
}

struct PaintChoices: View {
    var selected: Int
    var action: (Int) -> Void
    var body: some View {
        HStack(spacing: 5) {
            ForEach(0..<8) { index in
                Button {
                    action(index)
                } label: {
                    RoundedRectangle(cornerRadius: 4).fill(WebStyle.paint(index)).frame(width: 22, height: 22)
                        .overlay(
                            RoundedRectangle(cornerRadius: 4).stroke(
                                .white, lineWidth: selected == index ? 2 : 0
                            ).padding(-2).allowsHitTesting(false)
                        ).frame(maxWidth: .infinity, minHeight: 36)
                }.buttonStyle(.plain).accessibilityLabel(GamePalette.names[index])
            }
        }
    }
}

struct LocalBotRow: View {
    @Binding var bot: LocalBot
    var teams: Bool
    var remove: () -> Void
    var body: some View {
        VStack(spacing: 8) {
            HStack {
                TankMark().foregroundStyle(WebStyle.paint(bot.colorIndex))
                Text("机器人").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                TextField("呼号", text: $bot.name).font(.system(size: 12)).foregroundStyle(
                    WebStyle.paint(bot.colorIndex))
                Button(action: remove) { Image(systemName: "xmark").frame(width: 32, height: 32) }
                    .foregroundStyle(WebStyle.danger).accessibilityLabel("移除 " + bot.name)
            }
            HStack {
                Picker("难度", selection: $bot.difficulty) {
                    ForEach(BotDifficulty.allCases, id: \.rawValue) { Text($0.displayName).tag($0.rawValue) }
                }.font(.system(size: 11))
                Spacer()
                if teams {
                    Picker("Team", selection: $bot.team) {
                        ForEach(1...4, id: \.self) { Text("\($0) 队").tag($0) }
                    }.font(.system(size: 11))
                }
            }
            PaintChoices(selected: bot.colorIndex) { bot.colorIndex = $0 }
        }.padding(10).background(WebStyle.sunken, in: RoundedRectangle(cornerRadius: 7))
    }
}

struct RoomPilotRow: View {
    @ObservedObject var session: GameSession
    let member: RoomMember
    @State private var name = ""
    private var primary: Bool { member.id == session.roomPilotID }
    private var ownedLocal: Bool { member.kind == "local" && member.owner == session.roomPilotID }
    private var owned: Bool { primary || ownedLocal }
    private var canRename: Bool {
        session.roomEditable && (session.isHost && member.kind == "bot" || ownedLocal)
    }
    private var canPaint: Bool {
        session.roomEditable && session.effectiveRules.teamMode == "ffa" && !member.spectating
            && (owned || session.isHost && member.kind == "bot")
    }
    private var label: String {
        primary ? session.identity : ownedLocal ? member.name + " (P2)" : member.name
    }
    private var teams: ClosedRange<Int> {
        session.effectiveRules.mode == "survival" && !session.effectiveRules.infinity
            ? 1...1 : session.effectiveRules.mode == "ctf" && !session.effectiveRules.infinity ? 1...2 : 1...4
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top) {
                Circle().fill(WebStyle.mapped(member.color)).frame(width: 10, height: 10).padding(.top, 3)
                if let url = ServerAddress.agentAvatar(session.accountServer, path: member.avatarUrl) {
                    AgentAvatar(url: url)
                }
                Text(CallsignPolicy.displayName(label, bot: member.kind == "bot"))
                    .font(.system(size: 12, weight: owned ? .bold : .regular)).foregroundStyle(
                        WebStyle.mapped(member.color)
                    )
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(
                        primary ? "localRoomIdentity" : "roomPilot_\(member.id)")
                Spacer(minLength: 4)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(member.guestAgent == true ? "游客 Agent" : member.kind == "bot" ? "机器人" : "玩家")
                    if let status = session.room?.rosterStatus(for: member, pilotID: session.roomPilotID) {
                        Text(status)
                    }
                }.font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                if owned || session.isHost {
                    Menu {
                        if session.roomEditable && session.isHost {
                            if member.kind == "bot" {
                                ForEach(BotDifficulty.serverLevels, id: \.rawValue) { difficulty in
                                    Button(difficulty.displayName) {
                                        session.send(
                                            .configure(
                                                target: member.id, member: member.member,
                                                difficulty: difficulty.rawValue))
                                    }
                                }
                            }
                            if session.effectiveRules.teamMode == "teams" && !member.spectating {
                                ForEach(teams, id: \.self) { team in
                                    Button("\(team) 队") {
                                        session.send(
                                            .configure(target: member.id, member: member.member, team: team))
                                    }
                                }
                            }
                        }
                        if owned {
                            Button(member.spectating ? "返回战场" : "观战") {
                                session.send(
                                    .spectate(!member.spectating, target: member.id, member: member.member))
                            }
                        }
                        if session.isHost && !primary && session.room?.matchmaking == nil {
                            Button("移除", role: .destructive) {
                                session.send(.kick(target: member.id, member: member.member))
                            }
                        }
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 32, height: 32)
                    }
                    .accessibilityIdentifier("pilotMenu_\(member.id)")
                }
            }
            if canRename && !ownedLocal {
                TextField("机器人呼号", text: $name).modifier(WebField()).autocorrectionDisabled()
                    .onSubmit {
                        let value = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(16))
                        if !value.isEmpty {
                            session.send(.configure(target: member.id, member: member.member, name: value))
                        }
                    }.onAppear { name = member.name }.onChange(of: member.name) { name = $0 }
            }
            if ownedLocal {
                AccountKeyButton(session: session, seat: 1, identity: label, identifier: "openLocalAccount")
            }
            if canPaint {
                PaintChoices(
                    selected: member.colorIndex ?? GamePalette.colors.firstIndex(of: member.color) ?? 0
                ) { session.send(.paint(target: member.id, member: member.member, colorIndex: $0)) }
            }
        }.padding(10).background(WebStyle.sunken, in: RoundedRectangle(cornerRadius: 7))
    }
}

struct AccountKeyButton: View {
    @ObservedObject var session: GameSession
    let seat: Int
    let identity: String
    let identifier: String

    var body: some View {
        Button("账号") { session.openAccount(seat: seat) }
            .buttonStyle(WebButtonStyle(compact: true)).frame(width: 76)
            .accessibilityLabel("账号密钥 " + identity).accessibilityIdentifier(identifier)
    }
}

/// A fixed three-line slot keeps checking and conflict feedback from moving the
/// callsign editor or the controls below it.
