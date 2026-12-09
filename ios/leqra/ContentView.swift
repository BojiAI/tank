import SwiftUI
import leqraCore

struct ContentView: View {
    @ObservedObject var session: GameSession
    @Environment(\.scenePhase) private var scenePhase
    private var statusAtBottom: Bool {
        NativePlatform.isDesktop
    }
    private var statusInHeader: Bool {
        !NativePlatform.isDesktop && UIDevice.current.userInterfaceIdiom == .pad
    }
    private var nativeLayoutProbeWidth: CGFloat? {
        #if DEBUG
            let arguments = ProcessInfo.processInfo.arguments
            guard arguments.contains("--probe-native-layout"),
                let index = arguments.firstIndex(of: "--probe-content-width"),
                arguments.indices.contains(index + 1), let width = Double(arguments[index + 1]), width > 0
            else { return nil }
            return CGFloat(width)
        #else
            return nil
        #endif
    }
    var body: some View {
        GeometryReader { geometry in
            let landscape = geometry.size.width > geometry.size.height
            let immersive = !statusAtBottom && session.screen == .playing
            let bottomInset = immersive ? geometry.safeAreaInsets.bottom : 0
            ZStack {
                WebStyle.page.ignoresSafeArea()
                Group {
                    VStack(spacing: 0) {
                        GameHeader(
                            session: session, landscape: landscape, availableWidth: geometry.size.width,
                            embeddedStatus: statusInHeader, statusPreview: session.readyRoom)
                        if session.readyRoom {
                            readyRoom(landscape: landscape, bottomInset: bottomInset)
                        } else if session.screen == .connecting {
                            connecting
                        } else {
                            game(landscape: landscape, bottomInset: bottomInset, width: geometry.size.width)
                        }
                    }.padding(.horizontal, session.screen == .playing && session.isInfinity ? 0 : 9)
                        .padding(.top, landscape ? 5 : 9).padding(
                            .bottom,
                            immersive || session.screen == .playing && session.isInfinity ? 0 : 8
                        )
                        .ignoresSafeArea(.container, edges: immersive ? .bottom : [])
                        .allowsHitTesting(
                            !session.paused && !session.showRules && !session.showControls
                                && !session.showAccount && !session.showJoin && !session.showPresets
                                && !session.showQueues && !session.showSidebar)
                    if session.paused && session.screen == .playing {
                        PauseCard(session: session, landscape: landscape)
                    }
                    if session.showSidebar { SidebarPanel(session: session) }
                    if session.showPresets { PresetsPanel(session: session) }
                    if session.showQueues { QueuePanel(session: session) }
                    if session.showJoin { JoinRoomPanel(session: session) }
                    if session.showRules { RulesEditor(session: session) }
                    if session.showControls { ControlsPanel(session: session) }
                    if session.showAccount { AccountPanel(session: session) }
                }.accessibilityHidden(session.showShowcase).allowsHitTesting(!session.showShowcase)
                if session.showShowcase {
                    showcase(landscape: landscape, width: geometry.size.width)
                }
            }.foregroundStyle(WebStyle.text).tint(WebStyle.accent)
        }
        .frame(maxWidth: nativeLayoutProbeWidth)
        .alert(
            "BOJI",
            isPresented: Binding(get: { session.error != nil }, set: { if !$0 { session.error = nil } })
        ) {
            Button("确定") { session.error = nil }
        } message: {
            Text(session.error ?? "")
        }
        .onAppear { session.syncGamepads() }
        .onChange(of: session.gamepadTargets) { _ in session.syncGamepads() }
        .onChange(of: scenePhase) { phase in session.scenePhaseChanged(phase) }
        .statusBarHidden(session.fullscreen)
        .persistentSystemOverlays(session.fullscreen ? .hidden : .automatic)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                let started = ProcessInfo.processInfo.systemUptime
                await session.refreshPublicStatus()
                try? await Task.sleep(
                    nanoseconds: NetworkRefreshCadence.remainingNanoseconds(
                        startedAt: started, now: ProcessInfo.processInfo.systemUptime))
            }
        }
    }

    private func showcase(landscape: Bool, width: CGFloat) -> some View {
        VStack(spacing: 0) {
            GameHeader(
                session: session, landscape: landscape, availableWidth: width, showcase: true,
                embeddedStatus: statusInHeader
            )
            .allowsHitTesting(false)
            if let frame = session.showcaseFrame {
                VStack(spacing: 0) {
                    if !statusAtBottom && !statusInHeader {
                        ArenaStatusBar(session: session, showcase: frame).allowsHitTesting(false)
                    }
                    NativeGameView(
                        scene: session.showcaseScene, highFrameRate: session.highFrameRate,
                        paused: false, infinity: true, landscape: landscape,
                        showsTouchControls: !NativePlatform.isDesktop
                    )
                    .accessibilityIdentifier("showcaseStage")
                    PilotLoadoutView(
                        session: session, compact: landscape || statusInHeader, showcase: frame,
                        inline: statusInHeader && width >= 600, availableWidth: width
                    )
                    .allowsHitTesting(false)
                    if statusAtBottom {
                        ArenaStatusBar(session: session, showcase: frame, atBottom: true)
                            .allowsHitTesting(false)
                    }
                }.background(WebStyle.sunken)
            }
        }.padding(.top, landscape ? 5 : 9)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(WebStyle.page.ignoresSafeArea())
            .onAppear { session.configureShowcase(portrait: !landscape) }
            .onChange(of: landscape) { session.configureShowcase(portrait: !$0) }
    }

    private func readyRoom(landscape: Bool, bottomInset: CGFloat) -> some View {
        VStack(spacing: 0) {
            if !statusAtBottom && !statusInHeader { ArenaStatusBar(session: session, preview: true) }
            ZStack(alignment: .topTrailing) {
                NativeGameView(
                    scene: session.scene, highFrameRate: false, paused: true, infinity: true,
                    landscape: landscape,
                    renderingSuspended: session.showQuickTour, controlBottomInset: bottomInset
                )
                .accessibilityIdentifier("readyRoomStage")
                .blur(radius: 2).overlay(WebStyle.sunken.opacity(0.58)).allowsHitTesting(false)
                ReadyRoomView(session: session, landscape: landscape)
                    .padding(.bottom, bottomInset)
                if session.showScores { ArenaStandings(session: session, preview: true).padding(10) }
            }.onAppear { session.preparePreview() }
            if statusAtBottom { ArenaStatusBar(session: session, preview: true, atBottom: true) }
        }.background(WebStyle.sunken).clipShape(RoundedRectangle(cornerRadius: 9))
            .overlay(
                RoundedRectangle(cornerRadius: 9).stroke(WebStyle.edge, lineWidth: 1).allowsHitTesting(false))
    }

    private var connecting: some View {
        WebPanel(accent: true) {
            VStack(spacing: 20) {
                Text("正在连接").font(.system(size: 28, weight: .black)).foregroundStyle(WebStyle.accent)
                ProgressView().tint(WebStyle.accent)
                Text(session.status).font(.system(size: 12)).foregroundStyle(WebStyle.soft)
                Button("← 返回房间") { session.leave() }.buttonStyle(WebButtonStyle())
            }.frame(maxWidth: .infinity)
        }.frame(maxWidth: 400).padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func game(landscape: Bool, bottomInset: CGFloat, width: CGFloat) -> some View {
        let split = session.isInfinity && session.secondaryLocalID != nil
        let canControl = !session.spectating || session.secondaryLocalID != nil
        let desktopPair = NativePlatform.isDesktop && !session.spectating && session.secondaryLocalID != nil
        let overlayHeight: CGFloat =
            !NativePlatform.isDesktop && !session.isInfinity && !landscape && !session.spectating ? 119 : 0
        return VStack(spacing: 0) {
            if !statusAtBottom && !statusInHeader { ArenaStatusBar(session: session) }
            if let objective = session.snapshot.objectives,
                ["ctf", "koth", "survival"].contains(objective.mode)
            {
                objectiveBar(objective)
            }
            if canControl {
                LocalPilotLoadouts(
                    session: session, landscape: landscape, tablet: statusInHeader, availableWidth: width
                )
                .overlay(alignment: .bottom) {
                    WebStyle.border.frame(height: 1).allowsHitTesting(false)
                }
            }
            ZStack(alignment: .topTrailing) {
                if split {
                    if landscape {
                        HStack(spacing: 1) {
                            splitArena(seat: 0, landscape: landscape, bottomInset: bottomInset)
                            splitArena(seat: 1, landscape: landscape, bottomInset: bottomInset)
                        }
                    } else {
                        VStack(spacing: 1) {
                            splitArena(seat: 0, landscape: landscape, bottomInset: 0)
                            splitArena(seat: 1, landscape: landscape, bottomInset: bottomInset)
                        }
                    }
                } else {
                    NativeGameView(
                        scene: session.scene, highFrameRate: session.highFrameRate,
                        paused: session.paused || session.hasModal,
                        infinity: session.isInfinity, landscape: landscape,
                        spectating: !canControl,
                        hardwareInputScene: desktopPair || session.secondaryLocalID == nil
                            ? session.scene : session.secondaryScene,
                        secondaryHardwareInputScene: desktopPair ? session.secondaryScene : nil,
                        showsTouchControls: !NativePlatform.isDesktop && !session.spectating,
                        mouseTargetScene: NativePlatform.isDesktop && !session.spectating
                            ? session.scene : nil,
                        renderingSuspended: session.showQuickTour, controlBottomInset: bottomInset
                    )
                    .accessibilityIdentifier("arenaStage")
                }
                if session.showScores { ArenaStandings(session: session).padding(10) }
                announcements.padding(.bottom, overlayHeight)
                if !session.godlikeNotice.isEmpty {
                    VStack {
                        Text(session.godlikeNotice).font(.system(size: 12, weight: .bold)).foregroundStyle(
                            Color(hex: "#854c12")
                        )
                        .fixedSize(horizontal: false, vertical: true).padding(10)
                        .background(WebStyle.sunken.opacity(0.94), in: RoundedRectangle(cornerRadius: 6))
                        .accessibilityIdentifier("godlikeSpawnNotice")
                        Spacer()
                    }.frame(maxWidth: .infinity).padding(.horizontal, 12).padding(.top, 30).allowsHitTesting(
                        false)
                }
                if canControl && !session.presentingFinalShot
                    && (session.snapshot.phase == "matchOver" || session.snapshot.result != nil)
                {
                    results.padding(.bottom, overlayHeight)
                }
            }
            if statusAtBottom { ArenaStatusBar(session: session, atBottom: true) }
        }.background(WebStyle.sunken).clipShape(RoundedRectangle(cornerRadius: 9))
            .overlay(
                RoundedRectangle(cornerRadius: 9).stroke(
                    session.isInfinity ? .clear : WebStyle.edge, lineWidth: 1
                ).allowsHitTesting(false))
    }

    private func splitArena(seat: Int, landscape: Bool, bottomInset: CGFloat) -> some View {
        let desktopPair = NativePlatform.isDesktop && !session.spectating
        return VStack(spacing: 0) {
            NativeGameView(
                scene: seat == 0 ? session.scene : session.secondaryScene,
                highFrameRate: session.highFrameRate, paused: session.paused || session.hasModal,
                infinity: true, landscape: landscape,
                hardwareInputScene: desktopPair ? session.scene : session.secondaryScene,
                secondaryHardwareInputScene: desktopPair ? session.secondaryScene : nil,
                acceptsHardware: seat == 0, showsTouchControls: !NativePlatform.isDesktop && seat == 0,
                mouseTargetScene: NativePlatform.isDesktop && seat == 0
                    ? session.scene : session.secondaryScene,
                renderingSuspended: session.showQuickTour, controlBottomInset: bottomInset
            )
            .accessibilityIdentifier(seat == 0 ? "arenaStage" : "secondaryArenaStage")
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func objectiveBar(_ objective: ArenaObjectives) -> some View {
        HStack(spacing: 8) {
            if let survival = objective.survival {
                Text("第 \(survival.wave) 波")
                Spacer()
                Text("剩余 \(survival.enemiesRemaining) 辆敌方坦克")
            } else if objective.mode == "ctf" {
                ForEach(Array(objective.flags.enumerated()), id: \.offset) { _, flag in
                    let colors = session.effectiveRules.teamColors
                    let paint = colors.indices.contains(flag.team - 1) ? colors[flag.team - 1] : flag.team - 1
                    Text(
                        "\(flag.team) 队，\(flag.home ? "旗帜在基地" : flag.carrier >= 0 ? "旗帜被夺" : "旗帜掉落")"
                    ).foregroundStyle(WebStyle.paint(paint))
                }
            } else {
                Text(
                    objective.contested
                        ? "据点争夺中" : objective.owner == 0 ? "据点无人占领" : "据点已占领")
                Spacer()
                if objective.suddenDeath { Text("突然死亡").foregroundStyle(WebStyle.danger) }
            }
        }.font(WebStyle.mono()).foregroundStyle(WebStyle.soft).padding(.horizontal, 12).padding(.vertical, 5)
            .background(WebStyle.surface)
    }

    @ViewBuilder private var announcements: some View {
        if session.snapshot.phase == "countdown" {
            VStack(spacing: 8) {
                Text(
                    "\(session.selectedMode == .survival ? "波次" : "回合") \(String(format: "%02d", session.snapshot.round))"
                ).font(WebStyle.mono()).padding(8).background(
                    WebStyle.sunken.opacity(0.9), in: RoundedRectangle(cornerRadius: 4))
                Text("\(Int(ceil(session.snapshot.phaseTime)))").font(.system(size: 96, weight: .black))
                    .foregroundStyle(WebStyle.accent)
                Text("反弹、闪避，坚持到最后").font(.system(size: 11)).foregroundStyle(WebStyle.soft)
            }.frame(maxWidth: .infinity, maxHeight: .infinity).allowsHitTesting(false)
        } else if session.weaponsLive {
            VStack(spacing: 8) {
                Text("武器已启用").font(WebStyle.mono()).foregroundStyle(WebStyle.soft)
                Text("开战").font(.system(size: 96, weight: .black)).foregroundStyle(WebStyle.accent)
            }.frame(maxWidth: .infinity, maxHeight: .infinity).allowsHitTesting(false)
        } else if session.snapshot.phase == "roundOver", !session.presentingFinalShot {
            VStack(spacing: 8) {
                Text(
                    session.snapshot.winner < 0
                        ? "回合平局" : (session.winnerIdentity?.label ?? "坦克") + " 获胜"
                )
                .font(.system(size: 28, weight: .black)).foregroundStyle(winnerColor)
                Text("\(Int(ceil(session.snapshot.phaseTime))) 秒后进入新迷宫").font(WebStyle.mono())
                    .foregroundStyle(WebStyle.soft)
            }.padding(18).background(WebStyle.surface, in: RoundedRectangle(cornerRadius: 6))
                .overlay(
                    RoundedRectangle(cornerRadius: 6).stroke(WebStyle.edge, lineWidth: 1)
                        .allowsHitTesting(false)
                )
                .accessibilityIdentifier("roundResultCard")
                .frame(maxWidth: .infinity, maxHeight: .infinity).allowsHitTesting(false)
        }
    }

    private var results: some View {
        ScrollView {
            WebPanel(accent: true) {
                VStack(alignment: .leading, spacing: 14) {
                    Text(session.room?.matchmaking?.category == nil ? "对战结束" : "真人排位结果").font(WebStyle.mono())
                        .foregroundStyle(WebStyle.soft)
                    Text(resultTitle).font(.system(size: 32, weight: .black)).foregroundStyle(
                        resultTitle == "失败" ? WebStyle.danger : winnerColor)
                    if !resultSubtitle.isEmpty {
                        Text(resultSubtitle).font(.system(size: 12)).foregroundStyle(winnerColor)
                    }
                    ForEach(session.standings.prefix(8)) { entry in
                        let seat = session.localPilotSeat(entry.id)
                        HStack {
                            Text(
                                CallsignPolicy.displayName(entry.name, bot: entry.bot)
                                    + (seat.map { " (P\($0))" } ?? "")
                            ).fontWeight(seat != nil ? .bold : .regular)
                            Spacer()
                            Text("\(entry.score)").font(WebStyle.mono(20))
                        }.font(.system(size: 12)).foregroundStyle(WebStyle.paint(entry.colorIndex))
                    }
                    if let ranked = session.room?.matchmaking, ranked.category != nil {
                        if let result = ranked.result, let server = session.accountServer,
                            let id = session.platform.seat(server, 0)?.accountID,
                            let own = result.players.first(where: { $0.participantId == id })
                        {
                            Text("\(own.after.tierName) \(own.after.stars) 星").font(
                                WebStyle.mono(14, weight: .bold))
                        }
                    } else if session.isInfinity {
                        Button("返回房间") { session.exitArenaToRoom() }.buttonStyle(
                            WebButtonStyle(kind: .primary))
                    } else {
                        Button { session.restartMatch() } label: {
                            RoomStartLabel(
                                title: session.rematchTitle, deadline: session.isHost ? session.roomStartDeadline : nil)
                        }.buttonStyle(WebButtonStyle(kind: .play)).disabled(!session.canRequestRematch)
                    }
                    if session.offline || session.isHost {
                        Button("更改模式或难度") {
                            if session.offline { session.leave() } else { session.returnToRoom() }
                        }.buttonStyle(WebButtonStyle())
                    } else if session.ownRoomMember?.hasParty == true {
                        Button("返回队伍") { session.send(.returnParty) }.buttonStyle(WebButtonStyle())
                    } else {
                        Button("离开房间") { session.leave() }.buttonStyle(WebButtonStyle())
                    }
                    if session.room != nil {
                        Button("对战报告") { session.showSidebar = true }.buttonStyle(WebButtonStyle())
                    }
                }
            }.frame(maxWidth: 400).padding(16)
        }.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(hex: "#091218").opacity(0.7))
    }
    private var resultTitle: String {
        if let result = session.room?.matchmaking?.result {
            if result.status == "void" { return "对局无效" }
            if result.winner < 0 { return "对战平局" }
            return result.winner == session.localID ? "胜利" : "失败"
        }
        if session.snapshot.result != nil { return (session.winnerIdentity?.label ?? "坦克") + " 获胜" }
        if let survival = session.snapshot.objectives?.survival {
            return survival.status == "won" ? "生存挑战通关" : "小队全灭"
        }
        if session.snapshot.winner < 0
            && session.snapshot.matchStats?.players.contains(where: \.winner) != true
        {
            return "对战平局"
        }
        let locals =
            session.snapshot.matchStats?.players.filter {
                $0.member == session.roomMemberID || $0.controllerMember == session.roomMemberID
            } ?? []
        if !locals.isEmpty && !locals.contains(where: \.winner) { return "失败" }
        if session.offline && session.snapshot.isWinningSide(localID: session.localID) == false {
            return "失败"
        }
        return winningSide + " 获胜"
    }
    private var resultSubtitle: String {
        if let survival = session.snapshot.objectives?.survival {
            return "第 \(survival.wave) 波，已击退 \(survival.wavesCleared) 波"
        }
        return resultTitle == "失败" ? winningSide + " 获胜" : ""
    }
    private var winningSide: String {
        session.winnerIdentity?.label ?? "坦克"
    }
    private var winnerColor: Color {
        session.winnerIdentity.map { WebStyle.mapped($0.color) } ?? WebStyle.accent
    }
}
