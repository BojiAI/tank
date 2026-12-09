import SpriteKit
import SwiftUI
import leqraCore

struct WebModal<Content: View>: View {
    let title: String
    var close: () -> Void
    var scrolls = true
    var scrollTrailingInset: CGFloat = 0
    @ViewBuilder var content: () -> Content
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color(hex: "#091218").opacity(0.8).ignoresSafeArea()
                WebPanel {
                    VStack(spacing: 14) {
                        HStack(alignment: .top) {
                            Text(title).font(.system(size: 23, weight: .black)).foregroundStyle(WebStyle.text)
                            Spacer()
                            Button(action: close) { Image(systemName: "xmark").frame(width: 32, height: 32) }
                                .foregroundStyle(WebStyle.soft).accessibilityLabel("关闭 " + title)
                        }
                        WebStyle.border.frame(height: 1)
                        if scrolls {
                            ScrollView {
                                content().frame(maxWidth: .infinity, alignment: .leading).padding(
                                    .trailing, scrollTrailingInset)
                            }.scrollDismissesKeyboard(.interactively)
                                .accessibilityIdentifier("modalScroll")
                        } else {
                            content()
                        }
                    }
                }.frame(width: min(650, max(0, geometry.size.width - 24)))
                    .frame(maxHeight: min(760, max(200, geometry.size.height - 24))).padding(12)
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

struct PauseCard: View {
    @ObservedObject var session: GameSession
    let landscape: Bool
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color(hex: "#091218").opacity(0.75).ignoresSafeArea()
                WebPanel(accent: true) {
                    ViewThatFits(in: .vertical) {
                        menuContent.fixedSize(horizontal: false, vertical: true)
                        ScrollView { menuContent }
                            .accessibilityIdentifier("pauseMenuScroll")
                    }
                }.frame(maxWidth: landscape ? 650 : 400)
                    .frame(maxHeight: max(0, geometry.size.height - 24))
                    .padding(12)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("pauseMenuCard")
            }.frame(width: geometry.size.width, height: geometry.size.height)
        }
    }
    private var menuContent: some View {
        VStack(spacing: 12) {
            if landscape {
                HStack(alignment: .top, spacing: 24) {
                    intro
                    actions
                }
            } else {
                VStack(alignment: .leading, spacing: 18) {
                    intro
                    actions
                }
            }
            if session.isInfinity {
                WebPanel {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("排行榜").font(WebStyle.mono()).foregroundStyle(WebStyle.accent)
                        ForEach(
                            Array(session.standings.prefix(10).enumerated()), id: \.element.id
                        ) { index, entry in
                            let seat = session.localPilotSeat(entry.id)
                            HStack(alignment: .top) {
                                Text(
                                    "\(index + 1). " + entry.displayName
                                        + (seat.map { " (P\($0))" } ?? "")
                                )
                                .fontWeight(seat != nil ? .bold : .regular).fixedSize(
                                    horizontal: false, vertical: true)
                                if let difficulty = entry.difficultyLabel {
                                    Text(difficulty).font(WebStyle.mono()).foregroundStyle(
                                        WebStyle.muted)
                                }
                                Spacer()
                                Text("\(entry.score)").bold()
                            }.font(.system(size: 12)).foregroundStyle(
                                WebStyle.paint(entry.colorIndex))
                        }
                        Text("每击毁一辆坦克得 1 分，每被击毁扣 1 分").font(.system(size: 11)).foregroundStyle(
                            WebStyle.soft)
                    }
                }
                WebPanel { FieldManualContent(session: session) }
            }
        }
    }
    private var intro: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(session.offline ? "已暂停" : "联机对战").font(WebStyle.mono()).foregroundStyle(
                WebStyle.soft)
            (Text(session.offline ? (session.isInfinity ? "暂停\n" : "游戏\n") : "STAY\n")
                .foregroundColor(WebStyle.text)
                + Text(session.offline ? (session.isInfinity ? "开火" : "已暂停") : "对战进行中")
                .foregroundColor(WebStyle.accent))
                .font(.system(size: landscape ? 26 : 34, weight: .black)).accessibilityIdentifier("Paused")
            Text(
                session.spectating
                    ? "查看菜单时，战场仍在运行。"
                    : session.offline
                        ? "对战已暂停，坦克暂时安全。"
                        : "对战仍在继续，坦克仍会受到攻击。"
                            + (session.isInfinity ? " 关闭菜单后可重生。" : "")
            )
            .font(.system(size: 12)).lineSpacing(5).foregroundStyle(WebStyle.soft)
            if !session.canResume {
                Text(session.status).font(.system(size: 12)).foregroundStyle(WebStyle.danger)
            }
            if session.showFPS {
                Text("\(session.measuredFPS) FPS" + (session.latency.map { "，\($0) 毫秒" } ?? ""))
                    .font(WebStyle.mono()).foregroundStyle(WebStyle.muted).accessibilityIdentifier(
                        "frameRateValue"
                    ).accessibilityValue(session.frameRateDetails)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
    private var actions: some View {
        VStack(alignment: .leading, spacing: 9) {
            if !session.spectating {
                Text("呼号").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                HStack(spacing: 8) {
                    Text(session.identity).font(WebStyle.mono(12, weight: .bold)).foregroundStyle(
                        WebStyle.paint(session.colorIndex))
                    AccountKeyButton(
                        session: session, seat: 0, identity: session.identity, identifier: "pauseAccount")
                }
            }
            if session.room?.matchmaking?.category != nil, session.room?.matchmaking?.result == nil,
                !session.spectating
            {
                Button("排位认输") {
                    session.send(.rankedForfeit)
                    session.setPaused(false)
                }.buttonStyle(WebButtonStyle())
            }
            Button("← 返回战场") {
                session.setPaused(false)
            }
            .buttonStyle(WebButtonStyle(kind: .primary)).disabled(!session.canResume).accessibilityIdentifier(
                "Resume")
            if !session.spectating || session.secondaryLocalID != nil {
                Button("操作设置") { session.showControls = true }.buttonStyle(WebButtonStyle())
            }
            if session.room != nil, session.isHost {
                Button("结束对战") { session.returnToRoom() }.buttonStyle(WebButtonStyle())
                    .accessibilityIdentifier("Return to room")
            }
            if session.snapshot.objectives?.survival?.status == "lost", session.isHost {
                Button("重开本波") { session.restartMatch(wave: true) }.buttonStyle(WebButtonStyle())
            }
            Button(session.isInfinity ? "退出无限模式" : "返回房间") {
                if session.isInfinity { session.exitArenaToRoom() } else { session.leave() }
            }
            .buttonStyle(WebButtonStyle()).accessibilityIdentifier("Leave game")
        }.frame(maxWidth: .infinity)
    }
}

struct RulesEditor: View {
    @ObservedObject var session: GameSession
    @State private var rules = RoomRules()
    private var powerHelp: PowerupHelp { PowerupHelp(rules: rules) }
    var body: some View {
        WebModal(title: "房间规则", close: { session.showRules = false }) {
            VStack(alignment: .leading, spacing: 16) {
                Text(session.selectedMode.title.uppercased()).font(WebStyle.mono()).foregroundStyle(
                    WebStyle.accent)
                if !rules.infinity && (session.room?.infinityPublic ?? session.publicInfinitySelected) {
                    Text(
                        "公开无限战场生成全部 10 种强化道具。普通效果持续 15 秒，无敌星持续 8 秒，未拾取的道具在 30 秒后消失。关闭公开无限战场后，下方房间设置才会生效。"
                    )
                    .font(.system(size: 12)).foregroundStyle(WebStyle.soft).fixedSize(
                        horizontal: false, vertical: true
                    )
                    .accessibilityIdentifier("publicInfinityRulesNote")
                }
                menu(
                    "对战形式", value: $rules.teamMode, choices: [("ffa", "自由混战"), ("teams", "组队对战")]
                )
                .disabled(!rules.infinity && ["ctf", "survival"].contains(rules.mode))
                menu(
                    "迷宫大小", value: $rules.mapSize,
                    choices: [
                        ("compact", "小型"), ("standard", "Standard"), ("large", "大型"),
                        ("huge", "特大"), ("giant", "巨型"), ("ultrawide", "超宽"),
                    ]
                ).disabled(rules.infinity)
                Toggle("纵向迷宫", isOn: $rules.portraitMaze).font(.system(size: 13)).disabled(
                    rules.infinity)
                if rules.infinity {
                    Stepper(
                        "目标积分 \(rules.infinityTarget == 0 ? "不限时" : String(rules.infinityTarget))",
                        value: $rules.infinityTarget, in: 0...999)
                    Toggle("游荡机器人", isOn: $rules.infinityRandomBots).accessibilityIdentifier(
                        "randomRoamingBots")
                    if rules.infinityRandomBots {
                        ForEach(
                            session.room == nil ? BotDifficulty.allCases : BotDifficulty.serverLevels,
                            id: \.self
                        ) { difficulty in
                            roamingRate(difficulty)
                        }
                        Text(
                            "未达到机器人上限时，1× 表示每位存活玩家平均每 1.5 秒生成一名机器人。"
                        )
                        .font(.system(size: 11)).foregroundStyle(WebStyle.muted).fixedSize(
                            horizontal: false, vertical: true)
                        Text(
                            "每位玩家最多对应 16 个游荡机器人，每个房间最多 128 个。游荡机器人会在玩家附近活动，附近无人时会离场。"
                        )
                        .font(.system(size: 11)).foregroundStyle(WebStyle.muted).fixedSize(
                            horizontal: false, vertical: true)
                    }
                } else {
                    Stepper(
                        "\(rules.mode == "survival" ? "波次" : "得分")目标 \(rules.scoreTarget)",
                        value: $rules.scoreTarget, in: 1...(rules.mode == "koth" ? 300 : 20))
                    Stepper(
                        "时间限制 \(rules.timeLimit) 秒", value: $rules.timeLimit, in: 30...600, step: 15)
                    Stepper("Respawn: \(rules.respawnSeconds)s", value: $rules.respawnSeconds, in: 1...10)
                }
                Toggle("友军伤害", isOn: $rules.friendlyFire)
                if !rules.infinity {
                    menu(
                        "强化道具频率", value: $rules.pickupRate,
                        choices: [
                            ("superfast", "极快"), ("fast", "快速"), ("normal", "普通"),
                            ("slow", "缓慢"), ("off", "关闭"),
                        ])
                }
                Text(rules.infinity ? "无限模式的强化道具" : "可用强化道具").font(WebStyle.mono())
                    .foregroundStyle(WebStyle.muted)
                Text(powerHelp.summary).font(.system(size: 12)).foregroundStyle(WebStyle.soft).fixedSize(
                    horizontal: false, vertical: true
                )
                .accessibilityIdentifier("rulesPowerupSummary")
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(powerEntries, id: \.0) { kind, name in
                        if rules.infinity {
                            powerRow(kind: kind, name: name)
                        } else {
                            Button {
                                if rules.weapons.contains(kind) {
                                    rules.weapons.removeAll { $0 == kind }
                                } else {
                                    rules.weapons.append(kind)
                                }
                            } label: {
                                powerRow(kind: kind, name: name)
                            }
                            .accessibilityIdentifier("rulePowerup_" + kind)
                        }
                    }
                }
                if rules.teamMode == "teams" {
                    Text("组队对战").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                    ForEach(0..<4) { index in
                        if rules.teamNames.indices.contains(index), rules.teamColors.indices.contains(index) {
                            VStack(spacing: 4) {
                                TextField("\(index + 1) 队", text: $rules.teamNames[index]).modifier(
                                    WebField())
                                PaintChoices(selected: rules.teamColors[index]) {
                                    rules.teamColors[index] = $0
                                }
                            }
                        }
                    }
                }
                if !session.roomSetupError.isEmpty {
                    Text(session.roomSetupError).font(.system(size: 11)).foregroundStyle(WebStyle.danger)
                }
                Button("应用规则") { if session.updateRules(rules) { session.showRules = false } }
                    .buttonStyle(WebButtonStyle(kind: .primary)).disabled(!session.isHost)
                Button("恢复默认设置") {
                    rules = session.effectiveRules.restoringModeDefaults()
                }.buttonStyle(WebButtonStyle())
            }.font(.system(size: 13)).foregroundStyle(WebStyle.text).tint(WebStyle.accent)
        }.onAppear { rules = session.effectiveRules }
    }
    private func powerRow(kind: String, name: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                if !rules.infinity {
                    Image(systemName: rules.weapons.contains(kind) ? "checkmark.square.fill" : "square")
                }
                Text(name).fontWeight(.semibold)
                Spacer(minLength: 0)
            }.font(.system(size: 12)).foregroundStyle(
                rules.infinity || rules.weapons.contains(kind) ? WebStyle.accent : WebStyle.muted)
            Text(powerHelp.description(for: kind)).font(.system(size: 12)).foregroundStyle(WebStyle.soft)
                .fixedSize(horizontal: false, vertical: true)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
    private func roamingRate(_ difficulty: BotDifficulty) -> some View {
        let value = Binding<Double>(
            get: { rules.effectiveInfinityBotSpawnRates[difficulty.rawValue] ?? 0 },
            set: { rules.setInfinityBotSpawnRate($0, for: difficulty.rawValue) })
        return VStack(alignment: .leading, spacing: 5) {
            Text("\(difficulty.displayName.uppercased())机器人生成倍率").font(WebStyle.mono())
                .foregroundStyle(WebStyle.muted)
            Picker("\(difficulty.displayName)机器人生成倍率", selection: value) {
                ForEach(rules.infinityBotSpawnRateChoices(for: difficulty.rawValue), id: \.self) { rate in
                    Text(
                        rate == 0 ? "关闭" : "\(rate.formatted(.number.precision(.significantDigits(1...3))))×"
                    ).tag(rate)
                }
            }.pickerStyle(.menu).frame(maxWidth: .infinity, alignment: .leading).modifier(WebField())
                .accessibilityIdentifier("roamingSpawnRate_\(difficulty.rawValue)")
        }
    }
    private func menu(_ label: String, value: Binding<String>, choices: [(String, String)]) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
            Picker(label, selection: value) {
                ForEach(choices, id: \.0) { key, title in Text(title).tag(key) }
            }.pickerStyle(.menu)
                .frame(maxWidth: .infinity, alignment: .leading).modifier(WebField())
        }
    }
}

let powerEntries = [
    ("cannon", "加农炮"), ("ghost", "穿墙"), ("laser", "激光"), ("homing", "追踪导弹"),
    ("grenade", "手雷"), ("speed", "高速"), ("rapid", "机枪"), ("scatter", "霰弹枪"),
    ("shield", "护盾"), ("starman", "无敌星"),
]

struct NativePreferencesPanel: View {
    @ObservedObject var session: GameSession
    @State private var confirmReset = false
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            NativeSettingToggle(
                "启用 120 FPS 高帧率", isOn: $session.highFrameRate, identifier: "settingHighFrameRate")
            NativeSettingToggle("显示帧率与延迟", isOn: $session.showFPS, identifier: "settingShowFPS")
            NativeSettingToggle(
                "启用游戏手柄", isOn: $session.gamepadSupport, identifier: "settingGamepadSupport")
            NativeSettingToggle("声音与触觉反馈", isOn: $session.soundEnabled, identifier: "settingSound")
                .onChange(of: session.soundEnabled) { _ in session.applyAudioSetting(preview: .unmute) }
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("音量")
                    Spacer()
                    Text("\(Int(session.soundVolume))%").font(WebStyle.mono(13)).accessibilityIdentifier(
                        "soundVolumeValue")
                }
                Slider(
                    value: Binding(get: { session.soundVolume }, set: session.setSoundVolume), in: 0...100,
                    step: 1
                ) { editing in
                    if !editing { session.applyAudioSetting(preview: .volumePreview) }
                }.accessibilityLabel("音量")
            }
            if !session.frameRateDetails.isEmpty {
                Text(session.frameRateDetails).font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
            }
            Text("联机服务器").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
            TextField("https://leqra.com", text: $session.serverAddress).modifier(WebField()).keyboardType(
                .URL
            ).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("重置全部设置") { confirmReset = true }.buttonStyle(WebButtonStyle(kind: .danger))
                .accessibilityIdentifier("resetAllSettings")
        }.font(.system(size: 13)).tint(WebStyle.accent)
            .confirmationDialog(
                "恢复默认设置并返回房间？房间、服务器、显示、音频和操作设置将重置。已保存的平台账号和呼号会保留。",
                isPresented: $confirmReset, titleVisibility: .visible
            ) {
                Button("重置全部设置", role: .destructive) { session.resetAllSettings() }
                Button("取消", role: .cancel) {}
            }
    }
}

struct NativeSettingToggle: View {
    let title: String
    @Binding var isOn: Bool
    let identifier: String
    init(_ title: String, isOn: Binding<Bool>, identifier: String) {
        self.title = title
        _isOn = isOn
        self.identifier = identifier
    }
    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            Text(title).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading).layoutPriority(1)
            Toggle(title, isOn: $isOn).labelsHidden().frame(width: 70, height: 44)
                .accessibilityLabel(title).accessibilityIdentifier(identifier)
        }.frame(maxWidth: .infinity, minHeight: 44)
    }
}

struct AccountPanel: View {
    @ObservedObject var session: GameSession
    @State private var email = ""
    @State private var code = ""
    @State private var name = ""
    @State private var deletionOpen = false
    @State private var deletionCode = ""
    @State private var confirmDeletion = false

    private var slot: Int { session.accountSeatContext }

    private func act(_ action: @escaping @MainActor (URL, Int) async throws -> String) {
        guard !session.accountBusy, let server = session.accountServer else { return }
        let seat = slot
        session.accountBusy = true
        Task { @MainActor in
            defer { session.accountBusy = false }
            do {
                let status = try await action(server, seat)
                session.refreshPlatformNames()
                if session.accountServer == server, slot == seat { session.accountStatus = status }
            } catch {
                session.refreshPlatformNames()
                if session.accountServer == server, slot == seat {
                    session.accountStatus = error.localizedDescription
                }
            }
        }
    }

    var body: some View {
        WebModal(title: "平台账号", close: session.closeAccount) {
            VStack(alignment: .leading, spacing: 12) {
                if let server = session.accountServer {
                    let record = session.platform.seat(server, slot)
                    Text(
                        (record.flatMap { $0.callsign.isEmpty ? nil : $0.callsign } ?? "未登录") + " (P"
                            + String(slot + 1) + ")"
                    )
                    .font(WebStyle.mono(14, weight: .bold))
                    .foregroundStyle(
                        WebStyle.paint(slot == 0 ? session.colorIndex : session.localP2ColorIndex))
                    Text(server.host ?? "").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                    if record == nil {
                        TextField("邮箱", text: $email).modifier(WebField()).keyboardType(.emailAddress)
                            .autocorrectionDisabled().textInputAutocapitalization(.never).textContentType(
                                .emailAddress)
                        Button("发送验证码") {
                            act { server, _ in
                                try await session.platform.requestCode(email, on: server)
                                return "验证码已发送，十分钟内有效。"
                            }
                        }.buttonStyle(WebButtonStyle()).disabled(email.isEmpty)
                        TextField("六位验证码", text: $code).modifier(WebField()).keyboardType(.numberPad)
                            .textContentType(.oneTimeCode)
                        Button("登录") {
                            act { server, seat in
                                try await session.platform.verify(
                                    email, code: code, server: server, seat: seat)
                                code = ""
                                return session.platform.seat(server, seat)?.callsign.isEmpty == true
                                    ? "请设置呼号完成注册。" : "已登录。"
                            }
                        }.buttonStyle(WebButtonStyle(kind: .primary)).disabled(code.count != 6)
                    } else {
                        TextField("呼号", text: $name).modifier(WebField()).autocorrectionDisabled()
                        Button("保存呼号") {
                            act { server, seat in
                                try await session.platform.setCallsign(name, server: server, seat: seat)
                                return "呼号已保存。"
                            }
                        }.buttonStyle(WebButtonStyle()).disabled(name.isEmpty)
                        if let url = session.platformURL("agent") { Link("我的 Agent（网页版）", destination: url) }
                        if let owner = record {
                            DisclosureGroup("删除账号", isExpanded: $deletionOpen) {
                                VStack(alignment: .leading, spacing: 10) {
                                    Text("邮箱、呼号、成绩、Agent 和登录密钥将被移除。排位赛开赛前作废，开赛后若胜负未定则判弃权。对手历史保留匿名结果。")
                                    Button("发送删除验证码") {
                                        act { server, _ in
                                            try await session.platform.deletionCode(
                                                server: server, owner: owner)
                                            return "专用验证码已发至注册邮箱，10 分钟内有效。"
                                        }
                                    }.buttonStyle(WebButtonStyle())
                                    TextField("6 位删除验证码", text: $deletionCode).modifier(WebField())
                                        .keyboardType(.numberPad).textContentType(.oneTimeCode)
                                    Button("永久删除账号") { confirmDeletion = true }
                                        .buttonStyle(WebButtonStyle(kind: .danger)).disabled(
                                            deletionCode.count != 6
                                        )
                                        .alert("永久删除此账号？", isPresented: $confirmDeletion) {
                                            Button("取消", role: .cancel) {}
                                            Button("确认永久删除", role: .destructive) {
                                                act { server, slot in
                                                    try await session.platform.deleteAccount(
                                                        server: server, slot: slot, owner: owner,
                                                        code: deletionCode)
                                                    deletionCode = ""
                                                    deletionOpen = false
                                                    session.leave()
                                                    return "账号已永久删除。"
                                                }
                                            }
                                        } message: {
                                            Text(
                                                (owner.callsign.isEmpty ? owner.accountID : owner.callsign)
                                                    + " 的账号与战绩将无法恢复。")
                                        }
                                }
                            }
                        }
                        Button("退出登录") {
                            act { server, seat in
                                try await session.platform.logout(server, seat)
                                session.leave()
                                return "已退出。"
                            }
                        }.buttonStyle(WebButtonStyle())
                    }
                    if !session.accountStatus.isEmpty { Text(session.accountStatus).font(WebStyle.mono()) }
                } else {
                    Text("请在设置中输入有效的服务器地址。")
                }
            }.disabled(session.accountBusy).onAppear {
                name = session.accountServer.flatMap { session.platform.seat($0, slot)?.callsign } ?? ""
            }
        }
    }
}

struct ControlsPanel: View {
    @ObservedObject var session: GameSession
    @ObservedObject private var hardware = NativeHardwarePresence.shared
    @State private var capture: BindingCapture?
    @State private var bindingError = ""
    private var keyboardConnected: Bool { hardwareProbe ?? hardware.keyboardConnected }
    private var mouseConnected: Bool { hardwareProbe ?? hardware.mouseConnected }
    private var hardwareProbe: Bool? {
        #if DEBUG
            let arguments = ProcessInfo.processInfo.arguments
            if arguments.contains("--probe-touch-only-controls") { return false }
            if arguments.contains("--probe-hardware-controls") { return true }
        #endif
        return nil
    }
    private struct BindingCapture: Identifiable {
        let layout: Int
        let action: NativeControlAction
        var id: String { "\(layout)-\(action.rawValue)" }
    }
    var body: some View {
        let controlsCovered = capture != nil || session.showQuickTour || session.showAccount
        ZStack {
            WebModal(title: "操作设置", close: { session.showControls = false }, scrollTrailingInset: 10) {
                VStack(alignment: .leading, spacing: 16) {
                    Text(session.identity).font(.system(size: 13, weight: .bold)).foregroundStyle(
                        WebStyle.paint(session.colorIndex))
                    if !NativePlatform.isDesktop {
                        if session.hasLocalP2 {
                            Text("触控用于控制 P1。").font(.system(size: 12)).foregroundStyle(WebStyle.soft)
                        }
                        Text(
                            "拖动左侧摇杆移动和瞄准，触碰坦克附近可原地瞄准。点按开火可射击，按住可连续开火。点按按钮边缘或拖动按钮可边瞄准边开火，同时仍可用摇杆移动。拾取的道具会自动装备。"
                        ).font(.system(size: 13)).lineSpacing(5)
                    } else {
                        Text(
                            "用键盘移动和开火。移动鼠标可瞄准，点击或按住鼠标左键可开火。拾取的道具会自动装备。"
                        ).font(.system(size: 13)).lineSpacing(5)
                    }
                    HardwareControlsPanel(
                        session: session, keyboardConnected: keyboardConnected, mouseConnected: mouseConnected
                    ) { layout, action in
                        bindingError = ""
                        capture = BindingCapture(layout: layout, action: action)
                    }
                    Button("快速入门") { session.showQuickTour = true }.buttonStyle(WebButtonStyle())
                        .accessibilityIdentifier("quickTour")
                    Button("战场展示") { session.presentShowcase() }.buttonStyle(WebButtonStyle())
                        .accessibilityIdentifier("openShowcase")
                    Text(
                        keyboardConnected
                            ? "按 Esc 退出战场展示，也可切换到其他应用后再返回。"
                            : "切换到其他应用后再返回，即可退出战场展示。"
                    )
                    .font(.system(size: 11)).foregroundStyle(WebStyle.soft)
                    Button(session.hasAttachedLocalP2 ? "P1 平台账号" : "平台账号") {
                        session.openAccount()
                    }
                    .buttonStyle(WebButtonStyle()).accessibilityIdentifier("settingsAccount")
                    if session.hasAttachedLocalP2 {
                        Button("P2 平台账号") { session.openAccount(seat: 1) }
                            .buttonStyle(WebButtonStyle()).accessibilityIdentifier("settingsLocalAccount")
                    }
                    Divider().overlay(WebStyle.border)
                    NativePreferencesPanel(session: session)
                    Button("返回") { session.showControls = false }.buttonStyle(
                        WebButtonStyle(kind: .primary))
                    Text(session.settingsVersionText).font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                        .accessibilityIdentifier("settingsVersion")
                }
            }
            .opacity(session.showAccount ? 0 : 1)
            .allowsHitTesting(!controlsCovered)
            .accessibilityHidden(controlsCovered)
            if let capture {
                WebModal(title: "按下一个按键", close: { closeCapture() }) {
                    VStack(alignment: .leading, spacing: 16) {
                        Text("键位 \(capture.layout + 1)，\(capture.action.label)").font(
                            .system(size: 14, weight: .bold))
                        Text("按下一个键盘按键，按 Esc 取消。").font(.system(size: 13))
                        if !bindingError.isEmpty {
                            Text(bindingError).font(.system(size: 12)).foregroundStyle(WebStyle.danger)
                                .accessibilityIdentifier("bindingError")
                        }
                        NativeKeyCaptureView(
                            onKey: { code in
                                do {
                                    try NativeInputSettings.shared.assign(
                                        keyCode: code, layout: capture.layout, action: capture.action)
                                    self.capture = nil
                                } catch { bindingError = error.localizedDescription }
                            }, onCancel: { closeCapture() }, onError: { bindingError = $0 }
                        )
                        .frame(height: 1).accessibilityIdentifier("keyCapture")
                        Button("取消") { closeCapture() }.buttonStyle(WebButtonStyle())
                    }
                }
            }
            if session.showQuickTour {
                QuickTourPanel(
                    highFrameRate: session.highFrameRate, gamepads: session.gamepads,
                    playSound: { session.applyAudioSetting(preview: $0) },
                    close: { session.showQuickTour = false })
            }
        }
        .onChange(of: keyboardConnected) { connected in
            if !connected { closeCapture() }
        }
    }
    private func closeCapture() {
        capture = nil
    }
}

private struct QuickTourPanel: View {
    let highFrameRate: Bool
    let gamepads: NativeGamepads
    let close: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject private var inputSettings = NativeInputSettings.shared
    @StateObject private var practice: QuickTourPractice
    @State private var page = 0
    private var lessons: [(title: String, instruction: String)] {
        if NativePlatform.isDesktop {
            let layouts = inputSettings.bindings.layouts
            let drive = layouts.map { layout in
                [layout.forward, layout.reverse, layout.left, layout.right]
                    .map(NativeControlBindings.keyLabel).joined(separator: "/")
            }.joined(separator: " or ")
            let fire = layouts.flatMap { [$0.fire, $0.fireAlt] }
                .map(NativeControlBindings.keyLabel).joined(separator: "/")
            return [
                ("移动与瞄准", "用 \(drive) 移动。移动鼠标可原地瞄准。"),
                ("开火", "按 \(fire) 开火，也可点击或按住鼠标左键。"),
                ("击毁目标", "击毁静止坦克得 1 分。"),
            ]
        }
        return [
            ("移动与瞄准", "拖动左侧摇杆移动，触碰坦克附近可原地瞄准。"),
            (
                "开火",
                "轻点开火可射击，按住可连续开火。点按按钮边缘或拖动按钮可边瞄准边开火，同时仍可用摇杆移动。"
            ),
            ("击毁目标", "击毁静止坦克得 1 分。"),
        ]
    }

    init(
        highFrameRate: Bool, gamepads: NativeGamepads, playSound: @escaping (AudioCue) -> Void,
        close: @escaping () -> Void
    ) {
        self.highFrameRate = highFrameRate
        self.gamepads = gamepads
        self.close = close
        _practice = StateObject(wrappedValue: QuickTourPractice(playSound: playSound))
    }

    private var canAdvance: Bool {
        page == 0 ? practice.moved : page == 1 ? practice.fired : practice.score > 0
    }

    var body: some View {
        WebModal(title: "快速入门", close: close, scrolls: false) {
            GeometryReader { geometry in
                if geometry.size.width >= 440 && geometry.size.height < 330 {
                    HStack(spacing: 16) {
                        stage.frame(width: geometry.size.width * 0.57, height: geometry.size.height)
                        VStack(alignment: .leading, spacing: 10) {
                            ScrollView { instructions }
                            navigation
                        }
                    }
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        instructions
                        stage.frame(minHeight: 170, maxHeight: 320)
                        navigation
                    }
                }
            }
        }
        .onAppear {
            practice.scene.onEscape = close
            if scenePhase == .active { gamepads.setPractice(practice.scene) }
        }
        .onChange(of: scenePhase) { phase in
            if phase != .active { practice.scene.resetControls() }
            gamepads.setPractice(phase == .active ? practice.scene : nil)
            practice.scene.resetFrameClock()
        }
        .onDisappear {
            gamepads.setPractice(nil)
            practice.scene.resetControls()
            practice.scene.onEscape = nil
        }
    }

    private var instructions: some View {
        // Reserve the tallest lesson at the current width.
        ZStack(alignment: .topLeading) {
            ForEach(lessons.indices, id: \.self) { index in
                if index == page {
                    lesson(index, accessible: true)
                } else {
                    lesson(index, accessible: false).hidden().accessibilityHidden(true)
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func lesson(_ index: Int, accessible: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(lessons[index].title).font(.system(size: 20, weight: .bold))
            Text(lessons[index].instruction).font(.system(size: 14)).fixedSize(
                horizontal: false, vertical: true
            )
            .accessibilityIdentifier(accessible ? "tourInstructions" : "")
        }
    }

    private var stage: some View {
        VStack(spacing: 0) {
            // Leave room for the score without resizing the practice renderer.
            Color.clear.frame(height: 30).overlay {
                if page == 2 {
                    Text("得分 \(practice.score)").font(WebStyle.mono()).foregroundStyle(WebStyle.paint(0))
                        .accessibilityIdentifier("tourScore")
                        .frame(maxWidth: .infinity, maxHeight: .infinity).background(WebStyle.surface)
                }
            }
            if NativePlatform.isDesktop {
                NativeGameView(
                    scene: practice.scene, highFrameRate: highFrameRate, paused: scenePhase != .active,
                    infinity: false, landscape: true, showsTouchControls: false,
                    renderingSuspended: scenePhase != .active
                )
                .accessibilityLabel("练习战场").accessibilityIdentifier("tourPracticeArena")
            } else {
                SpriteView(
                    scene: practice.scene, isPaused: scenePhase != .active,
                    preferredFramesPerSecond: min(
                        highFrameRate ? 120 : 60, UIScreen.main.maximumFramesPerSecond),
                    options: [.ignoresSiblingOrder, .shouldCullNonVisibleNodes]
                )
                .accessibilityElement(children: .ignore).accessibilityLabel("练习战场")
                .accessibilityIdentifier("tourPracticeArena")
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay(
            RoundedRectangle(cornerRadius: 8).stroke(WebStyle.edge, lineWidth: 1).allowsHitTesting(false))
    }

    private var navigation: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("\(page + 1) / 3").font(WebStyle.mono()).foregroundStyle(WebStyle.soft)
            Button(page == 2 ? "完成" : "下一步") {
                if page == 2 {
                    close()
                } else {
                    if page == 0 { practice.enableFiring() } else { practice.startScoring() }
                    gamepads.rearmPractice()
                    page += 1
                }
            }.buttonStyle(WebButtonStyle(kind: .primary)).disabled(!canAdvance)
                .opacity(canAdvance ? 1 : 0.45)
                .accessibilityIdentifier("tourNext")
        }
    }

}

@MainActor private final class QuickTourPractice: ObservableObject {
    @Published private(set) var moved = false
    @Published private(set) var fired = false
    @Published private(set) var score = 0
    let scene = GameScene(size: CGSize(width: 320, height: 240))
    private let start = CGPoint(x: 126, y: 84)
    private var arena: PracticeArena
    private let world: ArenaWorld
    private let playSound: (AudioCue) -> Void
    // Demo events never enter the match's audio history.
    private var audioRouter = AudioEventRouter()
    private var elapsed = 0.0
    private var lastFireProgress: Double?

    init(playSound: @escaping (AudioCue) -> Void) {
        self.playSound = playSound
        world = ArenaWorld(
            width: 336, height: 168, cols: 4, rows: 2,
            walls: [
                MazeWall(x: 0, y: 0, w: 336, h: 8, axis: "h"),
                MazeWall(x: 0, y: 160, w: 336, h: 8, axis: "h"),
                MazeWall(x: 0, y: 8, w: 8, h: 152), MazeWall(x: 328, y: 8, w: 8, h: 152),
                MazeWall(x: 80, y: 8, w: 8, h: 38), MazeWall(x: 248, y: 122, w: 8, h: 38),
            ])
        arena = Self.makeArena(world: world, start: start)
        scene.scaleMode = .resizeFill
        scene.showsTankIdentities = false
        scene.showsFireControl = false
        scene.configureLayout(infinity: false, landscape: false)
        scene.onFrame = { [weak self] dt in self?.advance(dt) }
        scene.onFireChanged = { [weak self] down in
            guard let self, self.scene.showsFireControl else { return }
            self.arena.captureFire(down, player: self.arena.localID)
        }
        scene.onControlsReset = { [weak self] in
            guard let self else { return }
            self.arena.resetFireInput(player: self.arena.localID)
        }
        display(arena.snapshot, now: ProcessInfo.processInfo.systemUptime)
    }

    private static func makeArena(world: ArenaWorld, start: CGPoint, scoring: Bool = false) -> PracticeArena {
        var tanks = [ArenaTank(id: 1, x: start.x, y: start.y, colorIndex: 0)]
        if scoring { tanks.append(ArenaTank(id: 2, x: 266, y: start.y, angle: .pi, colorIndex: 1)) }
        let arena = PracticeArena(
            name: "", colorIndex: 0, botCount: 0, world: world, initialTanks: tanks,
            respawnsEnabled: false, stationaryTankID: scoring ? 2 : nil)
        var rules = RoomRules()
        rules.pickupRate = "off"
        arena.configure(rules: rules)
        return arena
    }

    func enableFiring() {
        scene.resetControls()
        scene.showsFireControl = true
    }

    func startScoring() {
        scene.resetWorld()
        arena = Self.makeArena(world: world, start: start, scoring: true)
        audioRouter = AudioEventRouter()
        elapsed = 0
        lastFireProgress = nil
        display(arena.snapshot, now: ProcessInfo.processInfo.systemUptime)
    }

    private func advance(_ dt: Double) {
        var input = scene.input
        input.fire = scene.showsFireControl && input.fire
        let step = 1.0 / 60
        elapsed += min(dt, 0.08)
        while elapsed + 1e-9 >= step {
            arena.step(input: input, dt: step)
            elapsed = max(0, elapsed - step)
            if let tank = arena.snapshot.tanks.first {
                if !moved && hypot(tank.x - start.x, tank.y - start.y) >= 12 { moved = true }
                if score != tank.score { score = tank.score }
            }
            if scene.showsFireControl, !fired,
                arena.snapshot.bullets.contains(where: { $0.owner == arena.localID })
            {
                fired = true
            }
        }
        let now = ProcessInfo.processInfo.systemUptime
        display(arena.presentationSnapshot(fraction: elapsed / step, localInput: input, now: now), now: now)
    }

    private func display(_ snapshot: ArenaSnapshot, now: Double) {
        var snapshot = snapshot
        snapshot.world = world
        scene.display(snapshot: snapshot, localID: arena.localID, maze: arena.maze, fixedWalls: world.walls)
        let sounds = audioRouter.consume(
            snapshot: snapshot, localID: arena.localID, infinity: false, online: false,
            now: now)
        for sound in sounds where [.regular, .ricochet, .impact, .explosion].contains(sound.cue) {
            playSound(sound.cue)
        }
        if scene.showsFireControl, let tank = snapshot.tanks.first {
            let readout = PilotReadout(tank: tank, snapshot: snapshot, infinity: false, online: false)
            if lastFireProgress != readout.progress {
                lastFireProgress = readout.progress
                scene.configureReadiness(
                    label: readout.fireLabel, progress: readout.progress, locked: readout.locked)
            }
        }
    }
}

struct HardwareControlsPanel: View {
    @ObservedObject var session: GameSession
    @ObservedObject private var settings = NativeInputSettings.shared
    @State private var bindsOpen = NativePlatform.isDesktop
    let keyboardConnected: Bool
    let mouseConnected: Bool
    var capture: (Int, NativeControlAction) -> Void
    var body: some View {
        if keyboardConnected || mouseConnected {
            WebDisclosure(isExpanded: $bindsOpen, title: "按键绑定") {
                VStack(alignment: .leading, spacing: 12) {
                    let devices =
                        keyboardConnected ? (mouseConnected ? "KEYBOARD/MOUSE" : "键盘") : "鼠标"
                    if NativePlatform.isDesktop {
                        Text(devices).font(WebStyle.mono(11, weight: .bold)).foregroundStyle(WebStyle.soft)
                        Text(session.identity).font(WebStyle.mono(11, weight: .bold)).foregroundStyle(
                            WebStyle.paint(session.colorIndex))
                        if session.hasLocalP2 {
                            Text(session.secondaryIdentity).font(WebStyle.mono(11, weight: .bold))
                                .foregroundStyle(WebStyle.paint(session.secondaryPaint))
                            Text(
                                "键位 1 控制 \(session.identity)，键位 2 控制 \(session.secondaryIdentity)。鼠标瞄准和开火作用于指针所在的战场视图。"
                            )
                            .font(.system(size: 12)).foregroundStyle(WebStyle.soft)
                        }
                    } else {
                        Text(
                            devices + ", "
                                + (session.hasLocalP2 ? session.secondaryIdentity : session.identity)
                        )
                        .font(WebStyle.mono(11, weight: .bold)).fixedSize(horizontal: false, vertical: true)
                        .foregroundStyle(
                            WebStyle.paint(session.hasLocalP2 ? session.secondaryPaint : session.colorIndex))
                    }
                    if !NativePlatform.isDesktop && !session.hasLocalP2 {
                        Text("在玩家与机器人中添加本地 P2，即可将这些操作分配给副驾驶。")
                            .font(.system(size: 12)).foregroundStyle(WebStyle.soft)
                    }
                    if keyboardConnected {
                        Text("默认用 WASD/方向键移动，Q/C/空格键/Enter 开火。")
                            .font(.system(size: 12)).foregroundStyle(WebStyle.soft)
                        ForEach(0..<2, id: \.self) { index in
                            Text("键位 \(index + 1)").font(WebStyle.mono()).foregroundStyle(
                                WebStyle.soft)
                            ForEach(NativeControlAction.allCases, id: \.self) { action in
                                HStack(spacing: 12) {
                                    Text(action.label).font(.system(size: 13)).fixedSize(
                                        horizontal: false, vertical: true
                                    )
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    Button(
                                        NativeControlBindings.keyLabel(
                                            settings.bindings.layouts[index][action])
                                    ) { capture(index, action) }
                                    .buttonStyle(WebButtonStyle(compact: true)).frame(width: 115)
                                    .accessibilityIdentifier("bind\(index)_\(action.rawValue)")
                                }
                            }
                        }
                        Button("恢复默认键位") { settings.resetBindings() }.buttonStyle(
                            WebButtonStyle()
                        )
                        .accessibilityIdentifier("resetBindings")
                    }
                    if mouseConnected {
                        NativeSettingToggle(
                            "鼠标瞄准", isOn: $settings.mouseAim, identifier: "settingMouseAim")
                        NativeSettingToggle(
                            "鼠标开火", isOn: $settings.mouseFire, identifier: "settingMouseFire")
                    }
                }
            }
        }
    }
}

struct SidebarPanel: View {
    @ObservedObject var session: GameSession
    var body: some View {
        WebModal(title: "侧栏", close: { session.showSidebar = false }) {
            VStack(alignment: .leading, spacing: 18) {
                if let report = session.snapshot.matchStats {
                    Text("对战报告").font(WebStyle.mono()).foregroundStyle(WebStyle.accent)
                    Text("\(report.rounds) 回合，\(Int(report.duration)) 秒").font(WebStyle.mono())
                        .foregroundStyle(WebStyle.muted)
                    ForEach(report.players) { player in
                        let seat = player.localSeat(controllerMember: session.roomMemberID)
                        VStack(alignment: .leading, spacing: 5) {
                            HStack {
                                Text(
                                    CallsignPolicy.displayName(player.name, bot: player.kind == "bot")
                                        + (seat.map { " (P\($0))" } ?? "")
                                ).fontWeight(seat != nil ? .bold : .regular)
                                Text(player.kind == "bot" ? "机器人" : "玩家").font(WebStyle.mono())
                                    .foregroundStyle(WebStyle.muted)
                                Spacer()
                                Text("\(player.score)").bold()
                            }.foregroundStyle(WebStyle.mapped(player.color))
                            Text(
                                "击毁 \(player.eliminations)，阵亡 \(player.deaths)，自毁 \(player.selfDestructs)"
                            ).foregroundStyle(WebStyle.soft)
                            if report.mode == "ctf" {
                                Text("夺旗 \(player.captures)，归位 \(player.flagReturns)")
                                    .foregroundStyle(WebStyle.muted)
                            }
                            if report.mode == "koth" {
                                Text("占点 \(Int(player.hillSeconds)) 秒").foregroundStyle(WebStyle.muted)
                            }
                        }.font(.system(size: 11)).padding(.vertical, 5)
                    }
                    WebStyle.border.frame(height: 1)
                }
                Text("排行榜").font(WebStyle.mono()).foregroundStyle(WebStyle.accent)
                ForEach(session.standings) { entry in
                    let seat = session.localPilotSeat(entry.id)
                    HStack(alignment: .top) {
                        Text(
                            CallsignPolicy.displayName(entry.name, bot: entry.bot)
                                + (seat.map { " (P\($0))" } ?? "")
                        )
                        .fontWeight(seat != nil ? .bold : .regular).fixedSize(
                            horizontal: false, vertical: true)
                        if entry.bot || !session.isInfinity {
                            Text(entry.bot ? "机器人" : "玩家").font(WebStyle.mono()).foregroundStyle(
                                WebStyle.muted)
                        }
                        Spacer()
                        Text("\(entry.score)").font(WebStyle.mono(22))
                    }.font(.system(size: 12)).foregroundStyle(WebStyle.paint(entry.colorIndex))
                }
                WebStyle.border.frame(height: 1)
                FieldManualContent(session: session, includeSidebarControls: true)
                Button("操作设置") {
                    session.showSidebar = false
                    session.showControls = true
                }.buttonStyle(WebButtonStyle())
            }
        }
    }
}

struct FieldManualContent: View {
    @ObservedObject var session: GameSession
    var includeSidebarControls = false
    private var infinity: Bool {
        session.isInfinity || session.effectiveRules.infinity
            || session.readyRoom && (session.room?.infinityPublic ?? session.publicInfinitySelected)
    }
    private var powerHelp: PowerupHelp {
        PowerupHelp(
            rules: session.effectiveRules, world: session.readyRoom ? nil : session.snapshot.world,
            infinity: infinity)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("战地手册").font(WebStyle.mono()).foregroundStyle(WebStyle.accent)
            if NativePlatform.isDesktop {
                Text("键盘与鼠标").font(.system(size: 13, weight: .semibold))
                Text(
                    "使用操作设置中列出的按键移动和开火。移动鼠标瞄准，点击或按住鼠标左键开火。双人游戏中，键位 1 控制 \(session.identity)，键位 2 控制 \(session.secondaryIdentity)。"
                ).font(.system(size: 12)).foregroundStyle(WebStyle.soft)
            } else {
                Text("触控").font(.system(size: 13, weight: .semibold))
                Text(
                    "拖动摇杆移动和瞄准，触碰坦克附近可原地瞄准。点按开火可射击，按住可连续开火。点按按钮边缘或拖动按钮可边瞄准边开火，同时仍可用摇杆移动。"
                ).font(.system(size: 12)).foregroundStyle(WebStyle.soft)
            }
            if includeSidebarControls {
                Text(
                    NativePlatform.isDesktop
                        ? "支持使用游戏手柄。" : "连接游戏手柄即可游玩。"
                )
                .font(.system(size: 12)).foregroundStyle(WebStyle.soft).accessibilityIdentifier(
                    "manualGamepadHint")
            }
            Text(infinity ? "无限模式" : session.selectedMode.title.uppercased()).font(WebStyle.mono())
                .foregroundStyle(WebStyle.accent)
            Text(
                infinity
                    ? "每击毁一辆坦克得 1 分，每被击毁扣 1 分，1 秒后重生。对战不限时，可持续累积积分。"
                    : session.selectedMode.help
            )
            .font(.system(size: 12)).foregroundStyle(WebStyle.soft)
            Button("操作设置") {
                session.showSidebar = false
                session.showControls = true
            }.buttonStyle(WebButtonStyle())
            Text("强化道具").font(WebStyle.mono()).foregroundStyle(WebStyle.accent)
            Text(powerHelp.summary).font(.system(size: 12)).foregroundStyle(WebStyle.soft).fixedSize(
                horizontal: false, vertical: true
            ).accessibilityIdentifier("manualPowerupSummary")
            ForEach(powerEntries, id: \.0) { kind, name in
                VStack(alignment: .leading, spacing: 3) {
                    Text(name).font(.system(size: 12, weight: .bold)).foregroundStyle(WebStyle.text)
                    Text(powerHelp.description(for: kind, includeGrenadeControls: includeSidebarControls))
                        .font(.system(size: 12)).foregroundStyle(WebStyle.soft)
                }
            }
        }
    }
}

struct JoinRoomPanel: View {
    @ObservedObject var session: GameSession
    @State private var code = ""
    @State private var spectating = false
    @FocusState private var codeFocused: Bool
    var body: some View {
        WebModal(title: "查找房间", close: { session.showJoin = false }) {
            VStack(alignment: .leading, spacing: 12) {
                Text("呼号").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                HStack(spacing: 8) {
                    Text(session.identity).font(WebStyle.mono(12, weight: .bold)).foregroundStyle(
                        WebStyle.paint(session.colorIndex))
                    AccountKeyButton(
                        session: session, seat: 0, identity: session.identity, identifier: "joinAccount")
                }
                Text("房间名称或代码").font(WebStyle.mono()).foregroundStyle(WebStyle.muted)
                TextField("周五坦克局 💥", text: $code).modifier(WebField()).autocorrectionDisabled()
                    .focused($codeFocused)
                    .submitLabel(.done).onSubmit { codeFocused = false }.accessibilityIdentifier(
                        "joinRoomCode")
                Toggle("观战", isOn: $spectating).font(.system(size: 12, weight: .bold))
                    .accessibilityIdentifier("joinSpectatingToggle")
                Button(spectating ? "观战 →" : "加入 →") {
                    session.showJoin = false
                    session.connect(code: code, spectating: spectating)
                }.buttonStyle(WebButtonStyle(kind: .primary)).disabled(
                    code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ).accessibilityIdentifier("joinRoomButton")
                Text(
                    spectating
                        ? "以观战者身份加入，不占坦克席位。"
                        : "如果房间不存在，将创建房间，由加入的玩家担任房主。"
                ).font(.system(size: 11)).foregroundStyle(WebStyle.soft)
            }
        }
    }
}

struct PresetsPanel: View {
    @ObservedObject var session: GameSession
    @State private var name = ""
    var body: some View {
        WebModal(title: "房间预设", close: { session.showPresets = false }) {
            VStack(alignment: .leading, spacing: 14) {
                Text("保存房间规则和机器人阵容，方便下次对战。").font(.system(size: 12))
                    .foregroundStyle(WebStyle.soft)
                TextField("预设名称", text: $name).modifier(WebField())
                Button("保存房间") {
                    session.savePreset(name: name)
                    name = ""
                }.buttonStyle(WebButtonStyle(kind: .primary)).disabled(
                    !session.isHost || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                let presets = session.savedPresets.filter {
                    BattleMode.offersEntry(mode: $0.rules.mode, infinity: $0.rules.infinity)
                }
                ForEach(presets) { preset in
                    HStack {
                        Text(preset.id).font(.system(size: 13))
                        Spacer()
                        Button("加载") {
                            session.loadPreset(preset)
                            session.showPresets = false
                        }.buttonStyle(WebButtonStyle(compact: true)).frame(width: 70).disabled(
                            !session.canLoadPreset)
                    }
                }
            }
        }
    }
}

struct QueuePanel: View {
    @ObservedObject var session: GameSession
    var body: some View {
        WebModal(title: "匹配对战", close: { session.showQueues = false }) {
            VStack(alignment: .leading, spacing: 14) {
                if let queue = session.queueState {
                    Text(queue.name).font(.system(size: 18, weight: .bold)).foregroundStyle(WebStyle.accent)
                    Text("玩家 \(queue.players) / \(queue.required)，\(queue.stage)").font(
                        .system(size: 12)
                    ).foregroundStyle(WebStyle.soft)
                    ForEach(queue.members) { member in
                        HStack {
                            Text(CallsignPolicy.displayName(member.name, bot: member.kind == "bot"))
                            Spacer()
                            Text(member.accepted ? "准备" : "等待中")
                        }.font(.system(size: 12))
                    }
                    if session.canConfirmQueue {
                        Button("准备") { session.send(.queueAccept(queue.id)) }.buttonStyle(
                            WebButtonStyle(kind: .play))
                    }
                    if session.canCancelQueue {
                        Button("取消匹配") { session.send(.queueCancel(queue.id)) }.buttonStyle(
                            WebButtonStyle())
                    }
                } else {
                    let listings = session.queueListings.filter {
                        BattleMode.offersEntry(mode: $0.definition.mode)
                    }
                    ForEach(listings) { listing in
                        Button {
                            session.send(.queueJoin(listing.definition.key))
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(listing.definition.name).font(.system(size: 17, weight: .bold))
                                Text(
                                    "\(listing.waitingPlayers) 人等待，\(listing.definition.cols) × \(listing.definition.rows) 迷宫"
                                ).font(WebStyle.mono())
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(14).background(
                                WebStyle.sunken, in: RoundedRectangle(cornerRadius: 7))
                        }.foregroundStyle(WebStyle.text).disabled(!session.canQueue)
                    }
                    if listings.isEmpty {
                        ProgressView().tint(WebStyle.accent).frame(maxWidth: .infinity)
                    }
                }
            }
        }
    }
}
