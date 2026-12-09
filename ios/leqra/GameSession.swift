import Combine
import QuartzCore
import SpriteKit
import SwiftUI
import leqraCore

@MainActor
final class GameSession: ObservableObject {
    static let matchmakingAvailable = false
    enum Screen { case menu, connecting, lobby, playing }
    @Published var screen: Screen = .menu
    @Published var room: RoomInfo? {
        didSet {
            roomStartDeadline = room?.startCountdownMs.map { CACurrentMediaTime() + Double($0) / 1000 }
        }
    }
    private(set) var roomStartDeadline: TimeInterval?
    @Published var status = ""
    let guestInviteInstruction = PassthroughSubject<String, Never>()
    @Published var error: String?
    @Published var paused = false
    @Published var score = 0
    @Published var equipment = "标准回合"
    @Published var gameplayStatus = ""
    @Published var standings: [LeaderboardEntry] = []
    @Published var latency: Int?
    @Published var measuredFPS = 0
    @Published var frameRateDetails = ""
    @Published var localID = -1
    @Published private(set) var spectating = false
    @Published private(set) var followingID = 0
    @Published private(set) var followError = ""
    @Published var showScores = false
    @Published var showAccount = false { didSet { refreshStarmanActivity() } }
    @Published var accountSeatContext = 0
    @Published var accountStatus = ""
    @Published var accountBusy = false
    let platform = NativePlatformAccounts(keychain: KeychainPublicInfinitySessions.applicationStore())
    private let roundOutbox = LocalRoundOutbox()
    private lazy var roundUploader = LocalRoundUploader(outbox: roundOutbox)
    private var authorizationTask: Task<Void, Never>?
    @Published var showRules = false { didSet { refreshStarmanActivity() } }
    @Published var showControls = false {
        didSet {
            if !showControls && showQuickTour { showQuickTour = false }
            refreshStarmanActivity()
        }
    }
    @Published var showQuickTour = false
    @Published private(set) var showShowcase = false
    @Published private(set) var showcaseFrame: ShowcaseScene?
    @Published var showSidebar = false { didSet { refreshStarmanActivity() } }
    @Published var showJoin = false { didSet { refreshStarmanActivity() } }
    @Published var showQueues = false { didSet { refreshStarmanActivity() } }
    @Published var showPresets = false { didSet { refreshStarmanActivity() } }
    @Published var publicInfinitySelected = BattleMode.extraModesEnabled
    @Published var publicStatus: NativePublicStatus?
    @Published var showFPS = NativePreferences.current.object(forKey: "showFPS") as? Bool ?? true {
        didSet { NativePreferences.current.set(showFPS, forKey: "showFPS") }
    }
    @Published var gamepadSupport = NativePreferences.gamepadSupportEnabled() {
        didSet {
            NativePreferences.current.set(gamepadSupport, forKey: NativePreferences.gamepadSupportKey)
            gamepads.setSupportEnabled(gamepadSupport)
        }
    }
    @Published var fullscreen = false
    @Published var weaponsLive = false
    @Published var localRules = RoomRules.localDefaults()
    @Published var localTeam = 0
    @Published var localP2Enabled = false
    @Published var localP2ColorIndex =
        (NativePreferences.current.object(forKey: "localTankColor") as? Int).map(GamePalette.index) ?? 1
    {
        didSet { NativePreferences.current.set(localP2ColorIndex, forKey: "localTankColor") }
    }
    @Published var localP2Team = 0
    @Published var localBots: [LocalBot] = []
    @Published var roomName = ""
    @Published var roomSetupError = ""
    @Published var localTank: ArenaTank?
    @Published var secondaryLocalTank: ArenaTank?
    let showcaseScene = GameScene(size: CGSize(width: 1280, height: 720))
    private var showcaseBackgrounded = false
    private var showcasePortrait: Bool?
    @Published var snapshot = ArenaSnapshot()
    @Published var queueListings: [NativeQueueListing] = []
    @Published var queueState: NativeQueueState?
    @Published var savedPresets: [LocalPreset] = []
    @Published var godlikeNotice = ""
    @Published var callsign = ""
    @Published var localCallsign = ""
    @Published var colorIndex = GamePalette.index(NativePreferences.current.integer(forKey: "tankColor")) {
        didSet { NativePreferences.current.set(colorIndex, forKey: "tankColor") }
    }
    @Published var serverAddress =
        NativePreferences.current.string(forKey: "serverURL") ?? "https://leqra.com"
    {
        didSet {
            authorizationTask?.cancel()
            authorizationTask = nil
            NativePreferences.current.set(serverAddress, forKey: "serverURL")
            refreshPlatformNames()
        }
    }
    @Published var highFrameRate = NativePreferences.current.object(forKey: "highFrameRate") as? Bool ?? true
    {
        didSet { NativePreferences.current.set(highFrameRate, forKey: "highFrameRate") }
    }
    @Published var soundEnabled = NativePreferences.current.object(forKey: "soundEnabled") as? Bool ?? true {
        didSet { NativePreferences.current.set(soundEnabled, forKey: "soundEnabled") }
    }
    @Published var soundVolume = min(
        100, max(0, NativePreferences.current.object(forKey: "soundVolume") as? Double ?? 50))
    {
        didSet {
            NativePreferences.current.set(soundVolume, forKey: "soundVolume")
            audio.volume = Float(soundVolume / 100)
        }
    }
    let scene = GameScene(size: CGSize(width: 800, height: 600))
    let secondaryScene = GameScene(size: CGSize(width: 800, height: 600))
    let gamepads = NativeGamepads()
    private let audio = GameAudio()
    private let roomClient = NetworkClient()
    private let arenaClient = NetworkClient()

    var settingsVersionText: String {
        let server =
            arenaActive
            ? arenaClient.connectedServerVersion ?? roomClient.connectedServerVersion
            : roomClient.connectedServerVersion ?? arenaClient.connectedServerVersion
        return "BOJI \(NetworkClient.supportedVersion)" + (server.map { " （服务器 \($0)）" } ?? "")
    }
    private let publicSessions: PublicInfinitySessionStoring
    private var spawnNotices = GodlikeSpawnNotices()
    private var spawnNoticeTask: Task<Void, Never>?
    private var spawnNoticeOrigin: String?
    private var practice: PracticeArena?
    private var fixedArena: FixedArena?
    private var maze: InfiniteMaze?
    private var timeline: RenderTimeline?
    private var world: ArenaWorld?
    private var welcome: NetworkWelcome?
    private var arenaActive = false
    private var lastSnapshot = ArenaSnapshot()
    private var fireFeedback = LocalFireFeedback()
    private var secondaryFireFeedback = LocalFireFeedback()
    private var fireAuthority: ArenaTank?
    private var secondaryFireAuthority: ArenaTank?
    private var fireGeneration = 0
    private var firePhaseActive = false
    private var fireArrival = 0.0
    private let emptyFireProbe = ProcessInfo.processInfo.arguments.contains("--probe-empty-fire-feedback")
    private let directAimProbe = ProcessInfo.processInfo.arguments.contains("--probe-direct-aim")
    private var directAimProbeLastShotID = 0
    private let deathNoticeProbe = ProcessInfo.processInfo.arguments.contains("--probe-death-notice")
    private var hudElapsed = 0.0
    private var frameElapsed = 0.0
    private var frameCount = 0
    private var practiceElapsed = 0.0
    private var baseURL: URL?
    private var disconnected = false
    private var pendingRanked = false
    private var pendingShare = false
    private var pendingLocalJoin = false
    private var requestID: UInt64 = 0
    private var arenaGeneration: UInt64?
    private var previousPresentedPhase = ""
    private var weaponsLiveRemaining = 0.0
    private var modeProfiles: [String: RoomRules] = [:]
    private var frameProfiler: FrameProfiler?
    private var publicIdentityActive = false
    private var publicRecoveryPending = false
    private var publicResumePaused = false
    private var publicSuspended = false
    private var lifecycleInactive = false
    private var audioStateFresh = false
    @Published private(set) var presentingFinalShot = false
    private var roomInfinityEntryWanted = false
    private var spectatorRecoveryPending = false
    private var spectatorResumePaused = false
    private var resumeAfterActivation = false
    private var publicScoreResetPending = false
    init(publicSessions: PublicInfinitySessionStoring? = nil) {
        let sessions = publicSessions ?? KeychainPublicInfinitySessions.applicationStore()
        self.publicSessions = sessions
        refreshPlatformNames()
        localRules.infinity = false
        if !publicInfinitySelected { for _ in 0..<3 { addBot() } }
        if let data = NativePreferences.current.data(forKey: "nativePresets"),
            let presets = try? JSONDecoder().decode([LocalPreset].self, from: data)
        {
            savedPresets = presets
        }
        scene.scaleMode = .resizeFill
        secondaryScene.scaleMode = .resizeFill
        gamepads.setSupportEnabled(gamepadSupport)
        gamepads.gameplayInputAllowed = { [weak self] in self?.gamepadTargets.enabled == true }
        gamepads.onMenu = { [weak self] in self?.toggleGamepadPause() }
        scene.onFrame = { [weak self] dt in self?.frame(dt) }
        #if targetEnvironment(macCatalyst)
            scene.onEscape = { [weak self] in self?.handleDesktopEscape() }
            secondaryScene.onEscape = { [weak self] in self?.handleDesktopEscape() }
        #endif
        scene.onFireChanged = { [weak self] down in self?.fireInputChanged(down) }
        scene.onControlsReset = { [weak self] in
            guard let self else { return }
            self.fireFeedback.reset()
            self.practice?.resetFireInput(player: self.localID)
            self.fixedArena?.resetFireInput(player: self.localID)
            self.secondaryScene.resetControls()
        }
        scene.localFireRecoil = { [weak self] tank in self?.localFireRecoil(real: tank.recoil) ?? tank.recoil
        }
        secondaryScene.onFireChanged = { [weak self] down in self?.fireInputChanged(down, secondary: true) }
        secondaryScene.onControlsReset = { [weak self] in
            guard let self else { return }
            self.secondaryFireFeedback.reset()
            if let id = self.secondaryLocalID {
                self.practice?.resetFireInput(player: id)
                self.fixedArena?.resetFireInput(player: id)
            }
        }
        secondaryScene.localFireRecoil = { [weak self] tank in
            guard let self else { return tank.recoil }
            return self.secondaryFireFeedback.recoil(
                real: tank.recoil, tank: self.secondaryFireAuthority,
                generation: self.fireGeneration, now: ProcessInfo.processInfo.systemUptime,
                active: self.fireFeedbackActive(secondary: true))
        }
        for client in [roomClient, arenaClient] {
            client.gameCredentials = { [weak self] server in
                guard let self else { return (nil, nil) }
                return (
                    self.platform.seat(server, 0)?.authorization?.gameSession,
                    !self.pendingRanked
                        && (self.room == nil ? self.localP2Enabled : self.accountLocalMember != nil)
                        ? self.platform.seat(server, 1)?.authorization?.gameSession : nil
                )
            }
        }
        roomClient.onEvent = { [weak self] event in self?.receive(event, arena: false) }
        arenaClient.onEvent = { [weak self] event in self?.receive(event, arena: true) }
        if NativePreferences.current.object(forKey: "tankColor") == nil { randomizePilotColor(seat: 0) }
        if NativePreferences.current.object(forKey: "localTankColor") == nil { randomizePilotColor(seat: 1) }
        if directAimProbe {
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.leave(clearPublicIntent: false)
                var rules = RoomRules()
                rules.infinity = !ProcessInfo.processInfo.arguments.contains("--probe-fixed")
                rules.pickupRate = "off"
                rules.infinityRandomBots = false
                rules.weapons = []
                let world = rules.infinity ? nil : ArenaWorld(width: 840, height: 840, cols: 10, rows: 10)
                let arguments = ProcessInfo.processInfo.arguments
                let weapon =
                    arguments.firstIndex(of: "--probe-weapon").flatMap {
                        arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil
                    } ?? ""
                let game = PracticeArena(
                    seed: 42, name: "AIM TEST", colorIndex: 0, botCount: 0, world: world,
                    initialTanks: [
                        ArenaTank(
                            id: 1, name: "AIM TEST", x: 420, y: 420, invulnerable: 3600,
                            powerTime: weapon.isEmpty ? 0 : 3600,
                            power: weapon, charges: arguments.contains("--probe-final-charge") ? 1 : 3,
                            machineRounds: weapon == "rapid"
                                ? (arguments.contains("--probe-final-charge") ? 1 : 180) : 0)
                    ]
                        + (arguments.contains("--probe-cannon-line")
                            ? (2...4).map {
                                ArenaTank(
                                    id: $0, name: "TARGET \($0)", x: 420 + Double($0 - 1) * 60, y: 420,
                                    bot: true, cooldown: 999)
                            } : []))
                game.configure(rules: rules)
                game.botsStationary = arguments.contains("--probe-cannon-line")
                self.practice = game
                self.world = world
                self.maze = game.maze
                self.callsign = "AIM TEST"
                self.localRules = rules
                self.publicInfinitySelected = false
                self.localID = 1
                self.screen = .playing
                UIApplication.shared.isIdleTimerDisabled = true
            }
        } else if ProcessInfo.processInfo.arguments.contains("--native-performance-probe") {
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.leave(clearPublicIntent: false)
                let profiler = FrameProfiler(arguments: ProcessInfo.processInfo.arguments)
                self.frameProfiler = profiler
                self.practice = PracticeArena(seed: 42, name: "PROBE PILOT", colorIndex: 0, botCount: 0)
                self.maze = profiler.maze
                self.world = profiler.world
                self.localID = 1
                self.localRules.infinity = profiler.world == nil
                self.publicInfinitySelected = false
                self.scene.profilesRendering = true
                self.screen = .playing
                UIApplication.shared.isIdleTimerDisabled = true
                self.applyAudioSetting()
            }
        } else if ProcessInfo.processInfo.arguments.contains("--native-render-probe") {
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.publicInfinitySelected = false
                self.localRules.infinity = true
                self.localRules.infinityRandomBots = true
                self.startLocal()
            }
        } else if !ProcessInfo.processInfo.arguments.contains("--skip-public-session-restore") {
            Task { @MainActor [weak self] in self?.restorePublicSessionIfNeeded() }
        }
    }

    var identity: String { "\(cleanName) (P1)" }
    var cleanName: String {
        let cleaned = callsign.trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty ? "未登录" : String(cleaned.prefix(16))
    }
    var isHost: Bool { room == nil || room?.host == welcome?.id }
    var offline: Bool { practice != nil || fixedArena != nil }
    var isInfinity: Bool {
        if let frameProfiler { return frameProfiler.world == nil }
        if directAimProbe { return world == nil }
        return practice != nil || arenaActive
    }
    var effectiveRules: RoomRules { room?.rules ?? localRules }
    var selectedMode: BattleMode {
        effectiveRules.infinity ? .infinity : BattleMode(rawValue: effectiveRules.mode) ?? .elimination
    }
    var gameTitle: String {
        isInfinity
            ? (arenaActive && (room == nil || room?.infinityPublic == true) ? "公开无限战场" : "无限模式")
            : selectedMode.title
    }
    var canFollowTanks: Bool { arenaActive && spectating && !disconnected && arenaClient.connected }
    var followingName: String? {
        guard followingID > 0 else { return nil }
        if let entry = standings.first(where: { $0.id == followingID }) {
            return CallsignPolicy.displayName(entry.name, bot: entry.bot)
        }
        return lastSnapshot.tanks.first(where: { $0.id == followingID }).map {
            CallsignPolicy.displayName($0.name, bot: $0.bot)
        }
    }
    var spectatorFollowingLabel: String {
        guard let followingName else { return "等待坦克加入" }
        return (lastSnapshot.tanks.contains { $0.id == followingID } ? "跟随 " : "正在等待 ")
            + followingName
    }
    func localPilotSeat(_ id: Int) -> Int? {
        guard id >= 0 else { return nil }
        if id == secondaryAudioPilotID { return 2 }
        if !spectating, id == localID { return 1 }
        return nil
    }
    var winnerIdentity: WinnerIdentity? {
        WinnerIdentity(
            snapshot: snapshot, rules: effectiveRules, primaryID: localID,
            secondaryID: secondaryAudioPilotID, controllerMember: roomMemberID)
    }
    func followTank(_ id: Int) {
        guard canFollowTanks, id > 0, standings.contains(where: { $0.id == id }) else { return }
        followError = ""
        arenaClient.follow(id)
    }
    var readyRoom: Bool { screen == .menu || screen == .lobby }
    var roomPilotID: Int? { welcome?.id }
    var roomMemberID: UInt64? { welcome?.member }
    var ownRoomMember: RoomMember? {
        (room.map { $0.players + $0.spectators } ?? []).first { $0.id == welcome?.id }
    }
    var roomEditable: Bool {
        isHost
            && (room.map {
                !$0.infinityActive && ["lobby", "matchOver"].contains($0.phase) && $0.queue == nil
                    && $0.matchmaking == nil && $0.awayMatch.isEmpty
            } ?? true)
    }
    var canLoadPreset: Bool {
        roomEditable
            && (room.map {
                $0.spectators.isEmpty
                    && !$0.players.contains { $0.id != welcome?.id && $0.kind != "bot" && $0.kind != "local" }
            } ?? true)
    }
    var canConfirmQueue: Bool {
        queueState?.stage == "confirming"
            && queueState?.members.contains { $0.controller == welcome?.member && !$0.accepted } == true
    }
    var canCancelQueue: Bool {
        isHost || queueState?.members.contains { $0.controller == welcome?.member } == true
    }
    var canQueue: Bool {
        isHost
            && (room.map {
                ["lobby", "matchOver"].contains($0.phase) && !$0.infinityActive && $0.matchmaking == nil
                    && $0.awayMatch.isEmpty
            } ?? true)
    }
    var hasModal: Bool {
        showAccount || showRules || showControls || showSidebar || showJoin || showPresets || showQueues
            || showShowcase
    }
    var accountLocalPlayer: RoomMember? {
        room?.players.first { $0.kind == "local" && $0.owner == welcome?.id }
    }
    var accountLocalMember: RoomMember? {
        accountLocalPlayer ?? room?.spectators.first { $0.kind == "local" && $0.owner == welcome?.id }
    }
    var hasAttachedLocalP2: Bool { room == nil ? localP2Enabled : accountLocalMember != nil }
    var accountServer: URL? {
        guard let url = URL(string: serverAddress.trimmingCharacters(in: .whitespacesAndNewlines)),
            (try? PublicInfinitySession.normalizedOrigin(url)) != nil
        else { return nil }
        return url
    }

    private func randomizePilotColor(seat: Int) {
        let other = seat == 0 ? localP2ColorIndex : colorIndex
        let bots =
            room?.players.filter { $0.kind == "bot" }.map {
                $0.colorIndex ?? GamePalette.colors.firstIndex(of: $0.color) ?? GamePalette.index($0.id)
            }
            ?? localBots.map(\.colorIndex)
        let current = seat == 0 ? colorIndex : localP2ColorIndex
        let next = GamePalette.randomPilotColor(current: current, avoiding: bots + [other])
        if seat == 0 { colorIndex = next } else { localP2ColorIndex = next }
    }

    func refreshPlatformNames() {
        callsign = accountServer.flatMap { platform.seat($0, 0)?.callsign } ?? ""
        localCallsign = accountServer.flatMap { platform.seat($0, 1)?.callsign } ?? ""
        syncLocalRounds()
    }

    private func roundObserver(mode: String, primary: Int, secondary: Int?) -> (([LocalRoundOutcome]) -> Void)? {
        guard let server = accountServer else { return nil }
        // Bind each outcome to the identity that started this simulation.
        var owners: [Int: String] = [:]
        owners[primary] = platform.seat(server, 0)?.accountID
        if let secondary { owners[secondary] = platform.seat(server, 1)?.accountID }
        return { [weak self] results in
            guard let self else { return }
            for outcome in results {
                guard let owner = owners[outcome.pilot] else { continue }
                do {
                    try self.roundOutbox.enqueue(
                        server: server, account: owner, mode: mode, result: outcome.result,
                        combat: outcome.combat)
                }
                catch { self.error = "无法将回合战绩保存到本机。" }
            }
            self.syncLocalRounds()
        }
    }

    private func syncLocalRounds() {
        roundUploader.synchronize { [weak self] in
            guard let self, let server = self.accountServer else { return [] }
            return (0...1).compactMap { slot in
                self.platform.seat(server, slot).map { (server, $0.accountID, $0.session) }
            }
        }
    }

    func openAccount(seat: Int = 0) {
        accountSeatContext = seat == 1 ? 1 : 0
        accountStatus = ""
        showAccount = true
    }

    func closeAccount() {
        showAccount = false
    }

    func platformURL(_ section: String) -> URL? {
        guard let server = accountServer, let root = try? ServerAddress.endpoint(server, path: "/"),
            var components = URLComponents(url: root, resolvingAgainstBaseURL: false)
        else { return nil }
        components.fragment = section
        return components.url
    }

    /// Every native play entry validates each occupied seat. A missing or expired
    /// grant can be renewed online, while a valid offline grant needs no request.
    private func authorize(
        local: Bool, online: Bool, minimumValidity: TimeInterval = 0, retry: @escaping @MainActor () -> Void
    ) -> Bool {
        guard let server = accountServer else {
            error = "请输入有效的服务器地址。"
            return false
        }
        for slot in 0...(local ? 1 : 0) {
            guard let seat = platform.seat(server, slot), !seat.callsign.isEmpty,
                slot == 0 || seat.accountID != platform.seat(server, 0)?.accountID
            else {
                openAccount(seat: slot)
                accountStatus = "请登录并设置呼号后参战。"
                return false
            }
            let valid =
                online
                ? Double(seat.authorization?.gameExpiresAt ?? 0) > Date().timeIntervalSince1970
                    + minimumValidity
                : seat.allowsOffline()
            if !valid {
                guard authorizationTask == nil else { return false }
                authorizationTask = Task { @MainActor [weak self] in
                    guard let self else { return }
                    do {
                        try await self.platform.renew(server, slot)
                        guard !Task.isCancelled, self.accountServer == server else { return }
                        self.authorizationTask = nil
                        self.refreshPlatformNames()
                        if online,
                            Double(self.platform.seat(server, slot)?.authorization?.gameExpiresAt ?? 0)
                                <= Date().timeIntervalSince1970 + minimumValidity
                        {
                            self.openAccount(seat: slot)
                            self.accountStatus = "登录即将到期，请重新登录后报名。"
                            return
                        }
                        retry()
                    } catch {
                        guard !Task.isCancelled, self.accountServer == server else { return }
                        self.authorizationTask = nil
                        self.openAccount(seat: slot)
                        self.accountStatus = error.localizedDescription
                    }
                }
                return false
            }
        }
        refreshPlatformNames()
        return true
    }

    var currentReadout: PilotReadout {
        let tank = localTank ?? ArenaTank(hp: 0)
        return PilotReadout(
            tank: tank, snapshot: snapshot, infinity: isInfinity, paused: paused, online: !offline)
    }
    var secondaryReadout: PilotReadout {
        PilotReadout(
            tank: secondaryLocalTank ?? ArenaTank(hp: 0), snapshot: snapshot,
            infinity: isInfinity, paused: paused, online: !offline)
    }
    var hasLocalP2: Bool {
        spectating ? secondaryLocalID != nil : (room == nil ? localP2Enabled : accountLocalPlayer != nil)
    }
    var secondaryLocalID: Int? {
        if spectating {
            guard !isInfinity, room?.rules.infinity == false else { return nil }
            return accountLocalPlayer?.id
        }
        if let practice { return practice.secondaryLocalID }
        if let fixedArena { return fixedArena.secondaryLocalID }
        return arenaActive ? arenaClient.welcome?.localId : accountLocalPlayer?.id
    }
    var secondaryIdentity: String { (secondaryLocalTank?.name ?? localCallsign) + " (P2)" }
    var secondaryPaint: Int { secondaryLocalTank?.colorIndex ?? localP2ColorIndex }
    private var localP2Spec: NativeSeatSpec? {
        localP2Enabled
            ? NativeSeatSpec(
                kind: "local", name: localCallsign, team: localP2Team, colorIndex: localP2ColorIndex) : nil
    }
    var localRoster: [NativeSeatSpec] {
        [NativeSeatSpec(kind: "human", name: cleanName, team: localTeam, colorIndex: colorIndex)]
            + (localP2Spec.map { [$0] } ?? [])
            + localBots.map {
                NativeSeatSpec(
                    kind: "bot", name: $0.name, difficulty: $0.difficulty, team: $0.team,
                    colorIndex: $0.colorIndex)
            }
    }
    var inviteURL: URL {
        let base = URL(string: serverAddress) ?? URL(string: "https://leqra.com")!
        var parts = URLComponents(url: base, resolvingAgainstBaseURL: false)
        if let code = room?.code { parts?.queryItems = [URLQueryItem(name: "room", value: code)] }
        return parts?.url ?? base
    }
    var spectatorInviteURL: URL {
        var parts = URLComponents(url: inviteURL, resolvingAgainstBaseURL: false)
        let items = parts?.queryItems ?? []
        parts?.queryItems = items + [URLQueryItem(name: "spectate", value: "1")]
        return parts?.url ?? inviteURL
    }

    func refreshPublicStatus() async {
        guard readyRoom, !hasModal,
            (room?.infinityPublic ?? publicInfinitySelected) || (showFPS && !roomClient.connected),
            let base = URL(string: serverAddress)
        else { return }
        let address = serverAddress
        if let value = try? await arenaClient.fetchPublicStatus(baseURL: base) {
            guard !Task.isCancelled, readyRoom, !hasModal, serverAddress == address else { return }
            publicStatus = value
            if !roomClient.connected { latency = Int(value.latencyMilliseconds.rounded()) }
        }
    }

    func performanceReadout(preview: Bool = false) -> String {
        let fps = preview ? "—" : String(measuredFPS)
        let ping = latency.map { "\($0) 毫秒" } ?? "—"
        return "fps: \(fps)" + (preview || !offline ? "，延迟 \(ping)" : "")
    }

    func preparePreview() {
        guard readyRoom else { return }
        let previewMaze = InfiniteMaze(seed: 7319)
        let preview = ArenaSnapshot(
            tanks: [ArenaTank(id: 1, name: cleanName, x: 126, y: 126, angle: -0.6, colorIndex: colorIndex)],
            pickups: [
                ArenaPickup(id: 1, x: 210, y: 210, type: "cannon"),
                ArenaPickup(id: 2, x: 42, y: 210, type: "shield"),
            ])
        scene.resetWorld()
        scene.displayPreview(snapshot: preview, localID: 1, maze: previewMaze)
    }
    var canResume: Bool { !disconnected && (spectating || !CallsignPolicy.reservedForBots(cleanName)) }
    private var onlineTitle: String {
        arenaActive
            ? (room == nil || room?.infinityPublic == true ? "公开无限战场" : "房间无限战场")
            : "私人对战"
    }

    func startPractice() {
        guard authorize(local: false, online: false, retry: { [weak self] in self?.startPractice() }) else {
            return
        }
        leave()
        let game = PracticeArena(
            seed: UInt32.random(in: 1...UInt32.max), name: cleanName,
            colorIndex: GamePalette.index(colorIndex), botCount: 0)
        var rules = RoomRules()
        rules.infinity = true
        rules.infinityRandomBots = true
        game.configure(rules: rules)
        game.onRoundResults = roundObserver(mode: "infinity", primary: game.localID, secondary: nil)
        practice = game
        maze = game.maze
        localID = game.localID
        lastSnapshot = game.snapshot
        status = "离线无限模式"
        screen = .playing
        UIApplication.shared.isIdleTimerDisabled = true
        scene.display(snapshot: game.snapshot, localID: localID, maze: maze)
        syncHUD(game.snapshot)
        applyAudioSetting()
    }

    func play() {
        if let room {
            guard room.canUseReadyAction(pilotID: roomPilotID) else { return }
            if room.infinityActive, let baseURL, let welcome, let token = welcome.token {
                if arenaClient.connected {
                    screen = .playing
                    setPaused(false)
                    return
                }
                roomInfinityEntryWanted = true
                connectRoomArena(
                    server: baseURL, code: room.code, token: token, resume: arenaGeneration != nil)
                return
            }
            if isHost {
                roomClient.send(room.infinityPublic ? .startPublicInfinity : .start)
            } else if let own = room.players.first(where: { $0.id == welcome?.id }) {
                roomClient.send(.ready(!own.ready))
            }
            return
        }
        if publicInfinitySelected {
            connect(publicArena: true)
            return
        }
        startLocal()
    }

    func startLocal() {
        guard authorize(local: localP2Enabled, online: false, retry: { [weak self] in self?.startLocal() })
        else { return }
        guard localInfinityStartError.isEmpty else {
            status = localInfinityStartError
            return
        }
        let rules = localRules
        leave()
        let seed = UInt32.random(in: 1...UInt32.max)
        if rules.infinity {
            let game = PracticeArena(
                seed: seed, name: cleanName, colorIndex: colorIndex, botCount: localBots.count,
                secondaryPlayer: localP2Spec)
            game.configure(rules: rules)
            game.configurePilot(
                id: game.localID, name: cleanName, colorIndex: colorIndex, team: localTeam,
                difficulty: "normal")
            game.onRoundResults = roundObserver(mode: "infinity", primary: game.localID, secondary: game.secondaryLocalID)
            practice = game
            maze = game.maze
            localID = game.localID
            for (index, bot) in localBots.enumerated() {
                game.configurePilot(
                    id: index + (game.secondaryLocalID == nil ? 2 : 3), name: bot.name,
                    colorIndex: bot.colorIndex, team: bot.team, difficulty: bot.difficulty)
            }
            lastSnapshot = game.snapshot
        } else {
            let game = FixedArena(
                rules: rules, name: cleanName, colorIndex: colorIndex, botCount: localBots.count,
                difficulty: "normal", seed: seed, botNames: localBots.map(\.name),
                botColors: localBots.map(\.colorIndex), botDifficulties: localBots.map(\.difficulty),
                botTeams: localBots.map(\.team), localTeam: localTeam, secondaryPlayer: localP2Spec)
            game.onRoundResults = roundObserver(mode: rules.mode, primary: game.localID, secondary: game.secondaryLocalID)
            fixedArena = game
            world = game.world
            localID = game.localID
            lastSnapshot = game.snapshot
        }
        snapshot = lastSnapshot
        screen = .playing
        status = rules.infinity ? "离线无限模式" : selectedMode.title
        UIApplication.shared.isIdleTimerDisabled = true
        displayGameSnapshot(lastSnapshot)
        syncHUD(lastSnapshot)
        applyAudioSetting()
    }

    var localInfinityStartError: String {
        localRules.infinityStartError(roster: localRoster)
    }

    var canRequestRematch: Bool {
        if offline || room?.matchmaking != nil { return true }
        if isHost { return room?.canStart == true }
        return ownRoomMember.map { !$0.spectating && !$0.ready } ?? false
    }

    var rematchTitle: String {
        if offline || isHost || room?.matchmaking != nil { return "再来一局 ↻" }
        if ownRoomMember?.spectating == true { return "等待房主" }
        return ownRoomMember?.ready == true ? "已准备 ✓" : "准备再战"
    }

    func restartMatch(wave: Bool = false) {
        guard wave || canRequestRematch else { return }
        if offline {
            guard
                authorize(
                    local: hasLocalP2, online: false, retry: { [weak self] in self?.restartMatch(wave: wave) }
                )
            else { return }
            if let fixedArena {
                if wave { fixedArena.restartWave() } else { fixedArena.restart() }
                snapshot = fixedArena.snapshot
                lastSnapshot = snapshot
                paused = false
                scene.resetWorld()
                applyAudioSetting()
            } else {
                startLocal()
            }
        } else if wave, let survival = snapshot.objectives?.survival {
            roomClient.send(.restartWave(generation: snapshot.generation, wave: survival.wave))
        } else if room?.matchmaking != nil {
            roomClient.send(.rematch)
        } else if isHost {
            roomClient.send(.start)
        } else {
            roomClient.send(.ready(true))
            screen = .lobby
            paused = false
        }
    }

    private func canUseLocalRules(_ rules: RoomRules, bots: [LocalBot], secondaryEnabled: Bool? = nil) -> Bool
    {
        guard
            rules.infinity || rules.mode != "survival"
                || bots.count + ((secondaryEnabled ?? localP2Enabled) ? 2 : 1) <= 4
        else {
            roomSetupError = "生存小队最多支持 4 辆坦克，请先移除一辆机器人坦克再更改模式。"
            return false
        }
        roomSetupError = ""
        return true
    }

    @discardableResult func updateRules(_ rules: RoomRules) -> Bool {
        if room != nil {
            roomSetupError = ""
            roomClient.send(.rules(rules.serverRules))
        } else {
            guard canUseLocalRules(rules, bots: localBots) else { return false }
            localRules = rules
            if rules.mode == "survival" && !rules.infinity {
                localTeam = 1
                localP2Team = 1
                localBots = localBots.map {
                    var bot = $0
                    bot.team = 1
                    return bot
                }
            } else if rules.mode == "ctf" && !rules.infinity {
                localTeam = 1
                for i in localBots.indices { localBots[i].team = i % 2 == 0 ? 2 : 1 }
            }
        }
        return true
    }

    func selectMode(_ mode: BattleMode) {
        let rules = effectiveRules
        let context = room?.code ?? "local"
        let enteringLocal = room == nil && publicInfinitySelected
        let selected = rules.selectingMode(
            mode.rawValue, remembered: modeProfiles[context + ":" + mode.rawValue])
        if room == nil, !canUseLocalRules(selected, bots: localBots) { return }
        modeProfiles[context + ":" + (rules.infinity ? "infinity" : rules.mode)] = rules
        guard updateRules(selected) else { return }
        if room == nil {
            publicInfinitySelected = false
            if enteringLocal && localBots.isEmpty { for _ in 0..<3 { addBot() } }
        }
    }

    func togglePublic(_ value: Bool) {
        if room != nil {
            roomClient.send(.publicInfinity(value))
        } else {
            publicInfinitySelected = value
            if !value && localBots.isEmpty && !localRules.infinity { for _ in 0..<3 { addBot() } }
        }
    }

    func addBot() {
        let used = Set(
            (room?.players.map(\.name) ?? ([cleanName] + localBots.map(\.name))).map { $0.uppercased() })
        let name =
            ["Rust", "Vapor", "Ember", "Nova", "Comet", "Onyx", "Blitz"].first {
                !used.contains($0.uppercased())
            } ?? "Bot"
        if room != nil {
            roomClient.send(.add(kind: "bot", name: name, difficulty: "normal"))
            return
        }
        let capacity =
            (!localRules.infinity && localRules.mode == "survival" ? 4 : 8) - (localP2Enabled ? 2 : 1)
        guard localBots.count < capacity else { return }
        let id = (localBots.map(\.id).max() ?? 1) + 1
        let team: Int
        if !localRules.infinity && localRules.mode == "survival" {
            team = 1
        } else if localRules.teamMode == "teams" {
            let primaryTeam = max(1, localTeam)
            let first = localBots.filter { $0.team == 1 }.count + (primaryTeam == 1 ? 1 : 0)
            let second = localBots.filter { $0.team == 2 }.count + (primaryTeam == 2 ? 1 : 0)
            team = first <= second ? 1 : 2
        } else {
            team = 0
        }
        let usedColors = Set([colorIndex, localP2ColorIndex] + localBots.map(\.colorIndex))
        let color = GamePalette.colors.indices.first { !usedColors.contains($0) } ?? (id - 1) % 8
        localBots.append(LocalBot(id: id, name: name, colorIndex: color, team: team))
    }

    var canAddLocalP2: Bool {
        guard !hasLocalP2 else { return false }
        if let room {
            return ownRoomMember?.spectating != true && roomEditable && room.players.count < room.maxPlayers
        }
        let capacity = !localRules.infinity && localRules.mode == "survival" ? 4 : 8
        return localBots.count + 1 < capacity
    }

    func setLocalP2Enabled(_ enabled: Bool) {
        guard readyRoom else { return }
        if let member = accountLocalPlayer, !enabled {
            roomClient.send(.kick(target: member.id, member: member.member))
            return
        }
        guard !enabled || canAddLocalP2 else {
            roomSetupError = "请先移除一名机器人，再添加 P2。"
            return
        }
        guard room != nil else {
            localP2Enabled = enabled
            if enabled && localRules.teamMode == "teams" {
                localP2Team = localRules.mode == "survival" ? 1 : max(1, localP2Team)
            }
            scene.resetControls()
            secondaryScene.resetControls()
            preparePreview()
            return
        }
        guard enabled else { return }
        send(.add(kind: "local", name: localCallsign, team: localP2Team))
    }

    func shareRoom(listed: Bool = false) {
        guard authorize(local: localP2Enabled, online: true, retry: { [weak self] in self?.shareRoom(listed: listed) })
        else { return }
        guard room == nil else { return }
        guard let url = URL(string: serverAddress.trimmingCharacters(in: .whitespacesAndNewlines)),
            ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil
        else {
            error = "请输入 HTTP 或 HTTPS 服务器地址。"
            return
        }
        let queueOpen = showQueues
        let seats = localRoster
        let code = roomName.trimmingCharacters(in: .whitespacesAndNewlines)
        leave()
        baseURL = url
        screen = .connecting
        pendingShare = true
        showQueues = queueOpen
        roomClient.connectPublishedRoom(
            baseURL: url, code: code.isEmpty ? nil : code, rules: localRules.serverRules,
            roster: seats.map(\.serverSeat), listed: listed)
    }

    func setPaint(_ index: Int) {
        if room != nil { roomClient.send(.paint(colorIndex: index)) } else { colorIndex = index }
    }

    func setLocalP2Paint(_ index: Int) {
        localP2ColorIndex = GamePalette.index(index)
        if let member = accountLocalPlayer {
            send(.paint(target: member.id, member: member.member, colorIndex: localP2ColorIndex))
        }
    }

    func presentShowcase() {
        do {
            let portrait = UIScreen.main.bounds.height > UIScreen.main.bounds.width
            let fixture = try ShowcaseScene.load(portrait: portrait)
            showcaseScene.scaleMode = .resizeFill
            showcaseScene.onEscape = { [weak self] in self?.dismissShowcase() }
            showcaseScene.displayShowcase(fixture)
            showcaseFrame = fixture
            showcasePortrait = portrait
            scene.resetControls()
            secondaryScene.resetControls()
            showcaseBackgrounded = false
            showShowcase = true
            audio.pause()
            #if DEBUG
                if ProcessInfo.processInfo.arguments.contains("--probe-hardware-escape") {
                    Task { @MainActor [weak self] in
                        try? await Task.sleep(nanoseconds: 2_000_000_000)
                        if self?.showShowcase == true {
                            NotificationCenter.default.post(
                                name: NativeHardwarePresence.escapePressed, object: nil)
                        }
                    }
                }
            #endif
        } catch { self.error = "无法加载战场展示。" }
    }

    func dismissShowcase() {
        guard showShowcase else { return }
        showShowcase = false
        showcaseBackgrounded = false
        showcaseScene.resetControls()
        showcaseScene.onFrame = nil
        refreshStarmanActivity()
    }

    func configureShowcase(portrait: Bool) {
        guard showShowcase, showcasePortrait != portrait else { return }
        do {
            let fixture = try ShowcaseScene.load(portrait: portrait)
            showcaseFrame = fixture
            showcasePortrait = portrait
            showcaseScene.displayShowcase(fixture)
        } catch { self.error = "无法加载战场展示。" }
    }

    func resetAllSettings() {
        leave()
        NativePreferences.resetAppSettings()
        serverAddress = "https://leqra.com"
        highFrameRate = true
        showFPS = true
        gamepadSupport = true
        soundEnabled = true
        soundVolume = 50
        fullscreen = false
        NativeInputSettings.shared.resetAll()
        colorIndex = 0
        localP2ColorIndex = 1
        localTeam = 0
        localP2Team = 0
        localP2Enabled = false
        localRules = RoomRules.localDefaults()
        localRules.infinity = false
        localBots = []
        savedPresets = []
        roomName = ""
        publicInfinitySelected = BattleMode.extraModesEnabled
        if !publicInfinitySelected { for _ in 0..<3 { addBot() } }
        accountStatus = ""
        status = ""
        roomSetupError = ""
        refreshPlatformNames()
        preparePreview()
        applyAudioSetting()
    }

    func send(_ action: NativeRoomCommand) {
        var payload = action.payload
        let type = payload["type"] as? String
        let roster = payload["roster"] as? [[String: Any]]
        let addsLocal =
            type == "add" && payload["kind"] as? String == "local"
            || type == "preset" && roster?.contains(where: { $0["kind"] as? String == "local" }) == true
        if addsLocal {
            guard authorize(local: true, online: true, retry: { [weak self] in self?.send(action) }),
                let server = baseURL
            else { return }
            payload["local_game_session"] = platform.seat(server, 1)?.authorization?.gameSession
        }
        roomClient.sendCommand(payload)
    }

    func joinRanked() {
        guard Self.matchmakingAvailable else { return }
        guard room?.matchmaking == nil, queueState == nil else {
            showQueues = true
            return
        }
        guard
            room == nil
                || (isHost && !hasAttachedLocalP2
                    && room?.players.contains(where: {
                        $0.id != welcome?.id && $0.kind != "bot"
                    }) == false)
        else {
            error = "请在单人准备房间报名排位。"
            return
        }
        // Cover the five-minute search, fifteen-minute match and reconnect grace.
        guard
            authorize(
                local: false, online: true, minimumValidity: 21 * 60,
                retry: { [weak self] in self?.joinRanked() }),
            let server = accountServer, let session = platform.seat(server, 0)?.authorization?.gameSession
        else { return }
        if roomClient.connected, roomClient.drivingSession == session {
            showQueues = true
            roomClient.send(.joinHumanRanked)
            return
        }
        leave()
        baseURL = server
        pendingRanked = true
        screen = .connecting
        showQueues = true
        roomClient.connectRoom(baseURL: server, name: cleanName)
    }

    func openQueue() {
        guard Self.matchmakingAvailable else { return }
        if room == nil {
            showQueues = true
            shareRoom()
        } else {
            showQueues = true
            roomClient.send(.queueInfo)
        }
    }

    func savePreset(name: String) {
        let name = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))
        guard !name.isEmpty, isHost else { return }
        let bots =
            room?.players.filter { $0.kind == "bot" }.map {
                LocalBot(
                    id: $0.id, name: $0.name,
                    colorIndex: $0.colorIndex ?? GamePalette.colors.firstIndex(of: $0.color) ?? 0,
                    difficulty: $0.difficulty, team: $0.team)
            } ?? localBots
        let team = ownRoomMember?.team ?? localTeam
        var preset = LocalPreset(id: name, rules: effectiveRules, bots: bots, team: team)
        if room == nil { preset.roster = localRoster }
        if let room {
            preset.roster = room.players.filter {
                $0.id == welcome?.id || $0.kind == "bot" || $0.kind == "local" && $0.owner == welcome?.id
            }.map {
                NativeSeatSpec(
                    kind: $0.id == welcome?.id ? "human" : $0.kind, name: $0.name, difficulty: $0.difficulty,
                    team: $0.team, colorIndex: $0.colorIndex)
            }.sorted { $0.kind == "human" && $1.kind != "human" }
        }
        savedPresets.removeAll { $0.id == name }
        savedPresets.append(preset)
        savedPresets = Array(savedPresets.suffix(12))
        NativePreferences.current.set(try? JSONEncoder().encode(savedPresets), forKey: "nativePresets")
    }

    func loadPreset(_ preset: LocalPreset) {
        guard BattleMode.offersEntry(mode: preset.rules.mode, infinity: preset.rules.infinity) else { return }
        guard canLoadPreset else {
            error = "房间没有联机访客或观战者时，房主才可加载预设。"
            return
        }
        if room != nil {
            var seats =
                preset.roster
                ?? ([
                    NativeSeatSpec(kind: "human", name: cleanName, team: preset.team, colorIndex: colorIndex)
                ]
                    + preset.bots.map {
                        NativeSeatSpec(
                            kind: "bot", name: $0.name, difficulty: $0.difficulty, team: $0.team,
                            colorIndex: $0.colorIndex)
                    })
            for index in seats.indices where seats[index].kind == "local" {
                seats[index].name = localCallsign
            }
            send(.preset(rules: preset.rules.serverRules, roster: seats.map(\.serverSeat)))
        } else {
            let secondary = preset.roster?.first { $0.kind == "local" }
            guard canUseLocalRules(preset.rules, bots: preset.bots, secondaryEnabled: secondary != nil) else {
                return
            }
            localRules = preset.rules
            localBots = preset.bots
            localTeam = preset.team
            publicInfinitySelected = false
            localP2Enabled = secondary != nil
            localP2Team = secondary?.team ?? 0
            localP2ColorIndex = secondary?.colorIndex ?? 1
        }
    }

    func connect(
        code: String? = nil, publicArena: Bool = false, restoringPublicSession: Bool = false,
        spectating: Bool = false, directoryID: String? = nil
    ) {
        let needsLocal = !spectating && (restoringPublicSession ? publicSessions.activeLocal : hasLocalP2)
        guard
            authorize(
                local: needsLocal, online: true,
                retry: { [weak self] in
                    self?.connect(
                        code: code, publicArena: publicArena, restoringPublicSession: restoringPublicSession,
                        spectating: spectating, directoryID: directoryID)
                })
        else { return }
        guard let url = URL(string: serverAddress.trimmingCharacters(in: .whitespacesAndNewlines)),
            ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil
        else {
            error = "请输入 HTTP 或 HTTPS 服务器地址。"
            return
        }
        if spawnNoticeOrigin != (try? PublicInfinitySession.normalizedOrigin(url)) {
            spawnNoticeOrigin = try? PublicInfinitySession.normalizedOrigin(url)
            spawnNotices = GodlikeSpawnNotices()
            godlikeNotice = ""
            spawnNoticeTask?.cancel()
        }
        leave(clearPublicIntent: !publicArena)
        localP2Enabled = needsLocal
        baseURL = url
        pendingLocalJoin = !publicArena && needsLocal
        roomInfinityEntryWanted = spectating && !publicArena
        screen = .connecting
        if publicArena {
            arenaActive = true
            publicIdentityActive = true
            publicRecoveryPending = true
            publicSessions.activate(url, local: needsLocal)
            arenaClient.connectPublic(
                baseURL: url, name: cleanName, colorIndex: GamePalette.index(colorIndex),
                localName: needsLocal ? localCallsign : nil, localColorIndex: localP2ColorIndex)
        } else {
            roomClient.connectRoom(
                baseURL: url, name: cleanName, code: code, spectating: spectating, directoryID: directoryID)
        }
    }

    private func connectRoomArena(server: URL, code: String, token: String, resume: Bool = false) {
        if spawnNoticeOrigin != (try? PublicInfinitySession.normalizedOrigin(server)) {
            spawnNoticeOrigin = try? PublicInfinitySession.normalizedOrigin(server)
            spawnNotices = GodlikeSpawnNotices()
            godlikeNotice = ""
            spawnNoticeTask?.cancel()
        }
        let watching = ownRoomMember?.spectating ?? welcome?.spectating ?? false
        guard !watching || room?.infinityPublic == false else {
            error = "房间无限战场支持观战。"
            return
        }
        let needsLocal = !watching && accountLocalPlayer?.spectating == false
        guard
            authorize(
                local: needsLocal, online: true,
                retry: { [weak self] in
                    self?.connectRoomArena(server: server, code: code, token: token, resume: resume)
                })
        else { return }
        arenaActive = true
        spectating = watching
        followingID = 0
        followError = ""
        localID = watching ? -1 : localID
        audioStateFresh = false
        scene.resetControls()
        arenaClient.connectRoomInfinity(
            baseURL: server, code: code, token: token, resume: resume, generation: arenaGeneration,
            spectating: watching)
    }

    @discardableResult private func restorePublicSessionIfNeeded() -> Bool {
        guard BattleMode.extraModesEnabled, let server = publicSessions.activeServer,
            let configured = URL(string: serverAddress),
            (try? PublicInfinitySession.normalizedOrigin(configured))
                == (try? PublicInfinitySession.normalizedOrigin(server))
        else { return false }
        let remainPaused = publicResumePaused
        connect(publicArena: true, restoringPublicSession: true)
        publicResumePaused = remainPaused
        return true
    }

    /// Suspension and force-quit preserve only the authenticated public route.
    /// A room's short-lived reservation is never used to restore public score.
    func scenePhaseChanged(_ phase: ScenePhase) {
        defer { syncGamepads() }
        if showShowcase {
            if phase == .background { showcaseBackgrounded = true }
            if phase == .active && showcaseBackgrounded { dismissShowcase() }
        }
        switch phase {
        case .inactive, .background:
            audioStateFresh = false
            if !lifecycleInactive {
                lifecycleInactive = true
                resumeAfterActivation =
                    screen == .playing && !paused && !hasModal
                    || screen == .connecting && publicIdentityActive && !publicResumePaused
                if screen == .playing { setPaused(true) }
            }
            if phase == .background, publicIdentityActive {
                publicResumePaused = !resumeAfterActivation
                publicSuspended = true
                disconnected = true
                arenaClient.suspend()
                roomClient.suspend()
            }
        case .active:
            syncLocalRounds()
            lifecycleInactive = false
            if publicSuspended, publicIdentityActive {
                publicSuspended = false
                let configured = URL(string: serverAddress)
                let sameServer =
                    baseURL.flatMap { try? PublicInfinitySession.normalizedOrigin($0) }
                    == configured.flatMap { try? PublicInfinitySession.normalizedOrigin($0) }
                if sameServer {
                    publicRecoveryPending = true
                    dropPublicRoomRoute()
                    paused = false
                    screen = .connecting
                    if !arenaClient.reconnect(), !restorePublicSessionIfNeeded() { leave() }
                } else {
                    leave()
                }
            } else if resumeAfterActivation, screen == .playing, !disconnected {
                setPaused(false)
            }
            resumeAfterActivation = false
        @unknown default: break
        }
    }

    func command(_ command: [String: Any]) { roomClient.sendCommand(command) }

    func changeMode(_ mode: String) {
        guard var rules = room?.rules else { return }
        rules.infinity = mode == "infinity"
        rules.mode = mode == "infinity" ? "elimination" : mode
        rules.teamMode = ["ctf", "survival"].contains(mode) ? "teams" : "ffa"
        command(rules.command())
    }

    func setPaused(_ value: Bool) {
        guard value || !disconnected else { return }
        paused = value
        scene.resetControls()
        timeline?.neutralize()
        frameElapsed = 0
        frameCount = 0
        if !offline, !disconnected {
            if !spectating {
                let packet = timeline?.neutralPacket() ?? GameInput()
                sendPlayerInput(packet, paused: value)
            }
            if secondaryLocalID != nil {
                sendPlayerInput(
                    timeline?.neutralSecondaryPacket() ?? GameInput(), secondary: true, paused: value)
            }
        }
        UIApplication.shared.isIdleTimerDisabled = screen == .playing && !value
        if value { audio.pause(fadeLoop: !lifecycleInactive) } else { applyAudioSetting() }
        syncGamepads()
    }

    struct GamepadTargets: Equatable {
        let primary: Bool
        let secondary: Bool
        let enabled: Bool
    }

    var gamepadTargets: GamepadTargets {
        let playing = screen == .playing
        return GamepadTargets(
            primary: playing && !spectating, secondary: playing && secondaryLocalID != nil,
            enabled: gamepadSupport && playing && !paused && !hasModal && !lifecycleInactive && !disconnected
                && error == nil && snapshot.result == nil && snapshot.phase != "matchOver")
    }

    func syncGamepads() {
        let targets = gamepadTargets
        gamepads.configure(
            primary: targets.primary ? scene : nil, secondary: targets.secondary ? secondaryScene : nil,
            enabled: targets.enabled)
    }

    private func toggleGamepadPause() {
        guard screen == .playing, !hasModal, !lifecycleInactive, !disconnected, error == nil,
            snapshot.result == nil, snapshot.phase != "matchOver", !paused || canResume
        else { return }
        setPaused(!paused)
    }

    #if targetEnvironment(macCatalyst)
        private var desktopTextEntryActive: Bool {
            func editing(_ view: UIView) -> Bool {
                if view.isFirstResponder,
                    view is UITextField || view is UITextView
                        || view is NativeKeyCaptureView.KeyCaptureResponder
                {
                    return true
                }
                return view.subviews.contains(where: editing)
            }
            return UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows).contains(where: editing)
        }

        func toggleDesktopPause() {
            guard !desktopTextEntryActive else { return }
            toggleGamepadPause()
        }

        func toggleDesktopSound() {
            guard !desktopTextEntryActive else { return }
            soundEnabled.toggle()
            applyAudioSetting(preview: .unmute)
        }

        func openDesktopControls() {
            if screen == .playing, !paused { setPaused(true) }
            showControls = true
        }

        func handleDesktopEscape() {
            if showShowcase {
                dismissShowcase()
            } else if showQuickTour {
                showQuickTour = false
            } else if showAccount {
                showAccount = false
            } else if showControls {
                showControls = false
            } else if showRules {
                showRules = false
            } else if showJoin {
                showJoin = false
            } else if showPresets {
                showPresets = false
            } else if showQueues {
                showQueues = false
            } else if showSidebar {
                showSidebar = false
            } else if showScores {
                showScores = false
            } else {
                toggleGamepadPause()
            }
        }
    #endif

    func setSoundVolume(_ value: Double) {
        let level = value.isFinite ? min(100, max(0, value.rounded())) : 0
        soundVolume = abs(level - 50) <= 4 ? 50 : level
    }

    func applyAudioSetting(preview: AudioCue? = nil) {
        let arguments = ProcessInfo.processInfo.arguments
        let probe = arguments.contains("--native-performance-probe")
        audio.enabled =
            probe && arguments.contains("--probe-audio-off")
            ? false : probe && arguments.contains("--probe-audio-on") ? true : soundEnabled
        audio.volume = probe && arguments.contains("--probe-audio-on") ? 0.5 : Float(soundVolume / 100)
        if gameplayAudioActive { audio.resume() }
        refreshStarmanActivity()
        if let preview { audio.preview(preview) }
    }

    private var gameplayAudioActive: Bool {
        screen == .playing && !paused && !hasModal && !lifecycleInactive && !disconnected
            && timeline?.stale != true
            && (offline || audioStateFresh)
    }

    private var secondaryAudioPilotID: Int? {
        secondaryLocalID
    }

    private func refreshStarmanActivity() {
        audio.updateStarman(
            snapshot: lastSnapshot, localID: localID, secondaryLocalID: secondaryAudioPilotID,
            gameplayActive: gameplayAudioActive)
    }

    func leave(clearPublicIntent: Bool = true) {
        authorizationTask?.cancel()
        authorizationTask = nil
        audioStateFresh = false
        presentingFinalShot = false
        if clearPublicIntent { publicSessions.activate(nil) }
        frameProfiler = nil
        scene.profilesRendering = false
        audio.reset()
        scene.resetControls()
        scene.resetWorld()
        secondaryScene.resetWorld()
        roomClient.disconnect()
        arenaClient.disconnect()
        practice = nil
        fixedArena = nil
        maze = nil
        timeline = nil
        world = nil
        welcome = nil
        room = nil
        arenaActive = false
        disconnected = false
        paused = false
        showScores = false
        spectating = false
        followingID = 0
        followError = ""
        roomInfinityEntryWanted = false
        spectatorRecoveryPending = false
        spectatorResumePaused = false
        lastSnapshot = ArenaSnapshot()
        localID = -1
        latency = nil
        score = 0
        snapshot = ArenaSnapshot()
        standings = []
        arenaGeneration = nil
        weaponsLive = false
        weaponsLiveRemaining = 0
        previousPresentedPhase = ""
        measuredFPS = 0
        frameElapsed = 0
        frameCount = 0
        hudElapsed = 0
        practiceElapsed = 0
        status = ""
        error = nil
        screen = .menu
        pendingShare = false
        pendingRanked = false
        localTank = nil
        secondaryLocalTank = nil
        pendingLocalJoin = false
        showQueues = false
        showJoin = false
        showPresets = false
        publicIdentityActive = false
        publicRecoveryPending = false
        publicResumePaused = false
        publicSuspended = false
        publicScoreResetPending = false
        showRules = false
        showControls = false
        showSidebar = false
        showAccount = false
        queueState = nil
        queueListings = []
        UIApplication.shared.isIdleTimerDisabled = false
    }

    func returnToRoom() {
        guard room != nil else {
            leave()
            return
        }
        guard isHost else { return }
        command(["type": "lobby"])
        if publicIdentityActive {
            publicSessions.activate(nil)
            publicIdentityActive = false
            publicRecoveryPending = false
        }
        audio.pause()
        if arenaActive {
            arenaClient.disconnect()
            arenaActive = false
        }
        roomInfinityEntryWanted = false
        followingID = 0
        followError = ""
        spectatorRecoveryPending = false
        timeline = nil
        maze = nil
        world = nil
        paused = false
        scene.resetControls()
        scene.resetWorld()
        restoreRoomIdentity()
        screen = .lobby
        UIApplication.shared.isIdleTimerDisabled = false
    }

    /// Exit only this pilot's Infinity run. The authenticated room remains
    /// available for its roster, settings and a later arena rejoin.
    func exitArenaToRoom(keepEntryIntent: Bool = false) {
        guard room != nil else {
            leave()
            return
        }
        audio.pause()
        if publicIdentityActive {
            publicSessions.activate(nil)
            publicIdentityActive = false
            publicRecoveryPending = false
        }
        arenaClient.disconnect()
        arenaActive = false
        arenaGeneration = nil
        if !keepEntryIntent { roomInfinityEntryWanted = false }
        followingID = 0
        followError = ""
        spectatorRecoveryPending = false
        timeline = nil
        maze = nil
        world = nil
        localTank = nil
        snapshot = ArenaSnapshot()
        lastSnapshot = snapshot
        standings = []
        paused = false
        disconnected = !roomClient.connected
        score = 0
        showScores = false
        scene.resetControls()
        scene.resetWorld()
        restoreRoomIdentity()
        screen = .lobby
        UIApplication.shared.isIdleTimerDisabled = false
    }

    private func reconcileRoomArenaAccess() {
        guard let room, room.infinityActive, !room.infinityPublic, roomClient.connected,
            let welcome, let own = ownRoomMember, let token = welcome.token, let server = baseURL
        else { return }
        if arenaActive, let arenaRole = arenaClient.welcome?.spectating, arenaRole != own.spectating {
            exitArenaToRoom(keepEntryIntent: true)
        }
        guard roomInfinityEntryWanted, !arenaActive else { return }
        connectRoomArena(server: server, code: room.code, token: token)
    }

    private func receive(_ event: NetworkEvent, arena: Bool) {
        switch event {
        case .status(let value): status = value
        case .welcome(let value):
            if arena == arenaActive { audioStateFresh = false }
            disconnected = false
            if arena, value.isPublic, let server = baseURL {
                publicIdentityActive = true
                publicSessions.activate(server, local: value.localId != nil)
            }
            if value.resumed {
                timeline = nil
                scene.resetControls()
            }
            if !arena {
                if let oldCode = welcome?.room, oldCode != value.room {
                    queueState = nil
                    showQueues = false
                }
                welcome = value
                if !arenaActive, value.spectating, screen == .connecting { roomInfinityEntryWanted = true }
            } else {
                arenaGeneration = value.generation
            }
            // The retained room socket can update roster identity while its
            // separate Infinity socket owns a different arena tank ID.
            if !arena && arenaActive {
                if value.spectating {
                    spectating = true
                    localID = -1
                    timeline?.setLocalID(-1)
                    scene.resetControls()
                    refreshStarmanActivity()
                }
                reconcileRoomArenaAccess()
                return
            }
            spectating = value.spectating
            followingID = value.following ?? 0
            localID = value.spectating ? -1 : value.id
            timeline?.setLocalID(localID)
            timeline?.setSecondaryLocalID(
                secondaryLocalID,
                initialSequence: (arenaActive ? arenaClient : roomClient).lastLocalInputSequence)
            if let seed = value.seed {
                maze = InfiniteMaze(seed: seed)
                world = nil
                arenaActive = true
                timeline = makeTimeline()
                scene.resetWorld()
                screen = .playing
                status = room == nil ? "公开无限战场" : "房间无限战场"
                if publicIdentityActive, publicRecoveryPending { paused = publicResumePaused }
                if spectating, spectatorRecoveryPending { paused = spectatorResumePaused }
            }
        case .room(let value):
            let endedArena = room?.infinityActive == true && !value.infinityActive
            room = value
            if !arenaActive, screen == .connecting { screen = .lobby }
            arenaClient.updateResumeRoomCode(value.code)
            queueState = value.queue
            if pendingRanked && isHost {
                pendingRanked = false
                roomClient.send(.joinHumanRanked)
            }
            if pendingShare, isHost {
                pendingShare = false
                roomClient.send(.publicInfinity(publicInfinitySelected))
                if showQueues { roomClient.send(.queueInfo) }
            }
            if endedArena {
                if publicIdentityActive {
                    publicSessions.activate(nil)
                    publicIdentityActive = false
                    publicRecoveryPending = false
                }
                audio.pause()
                arenaClient.disconnect()
                arenaActive = false
                arenaGeneration = nil
                timeline = nil
                maze = nil
                roomInfinityEntryWanted = false
                followingID = 0
                followError = ""
                spectatorRecoveryPending = false
                scene.resetControls()
                scene.resetWorld()
                screen = .lobby
                paused = false
                restoreRoomIdentity()
                UIApplication.shared.isIdleTimerDisabled = false
            } else if value.phase == "lobby", !value.infinityActive {
                audio.pause()
                screen = .lobby
                paused = false
                restoreRoomIdentity()
                UIApplication.shared.isIdleTimerDisabled = false
            }
            if let own = value.players.first(where: { $0.id == welcome?.id }) {
                callsign = own.name

                if !publicIdentityActive,
                    let index = GamePalette.colors.firstIndex(of: own.color.lowercased())
                {
                    colorIndex = index
                }
            }
            if let local = value.players.first(where: { $0.kind == "local" && $0.owner == welcome?.id }) {
                localCallsign = local.name

                if !publicIdentityActive {
                    localP2ColorIndex = GamePalette.colors.firstIndex(of: local.color.lowercased()) ?? 1
                }
                localP2Team = local.team
            }
            if pendingLocalJoin {
                pendingLocalJoin = false
                if accountLocalPlayer == nil { setLocalP2Enabled(true) }
            }
            timeline?.setSecondaryLocalID(
                secondaryLocalID,
                initialSequence: (arenaActive ? arenaClient : roomClient).lastLocalInputSequence)
            reconcileRoomArenaAccess()
        case .infinityStarted:
            guard let url = baseURL, let welcome, let code = welcome.room, let token = welcome.token else {
                return
            }
            roomInfinityEntryWanted = true
            guard !arenaActive else { return }
            connectRoomArena(server: url, code: code, token: token)
        case .followed(let id):
            guard arena, spectating else { return }
            followingID = id
            followError = ""
        case .state(let snapshot):
            guard arena == arenaActive else { return }
            if arena, spectating {
                followingID = snapshot.following ?? 0
                localID = -1
                localTank = nil
                score = 0
                spectatorRecoveryPending = false
            }
            if arena {
                let fresh = spawnNotices.accept(
                    snapshot.godlikeSpawns, now: ProcessInfo.processInfo.systemUptime)
                let notice = spawnNotices.text(at: ProcessInfo.processInfo.systemUptime)
                if godlikeNotice != notice { godlikeNotice = notice }
                if fresh {
                    spawnNoticeTask?.cancel()
                    spawnNoticeTask = Task { @MainActor [weak self] in
                        try? await Task.sleep(nanoseconds: 6_000_000_000)
                        guard !Task.isCancelled, let self else { return }
                        self.godlikeNotice = self.spawnNotices.text(at: ProcessInfo.processInfo.systemUptime)
                    }
                }
            }
            if snapshot.phase == "lobby", !arena { return }
            audioStateFresh = !lifecycleInactive && UIApplication.shared.applicationState == .active
            if snapshot.generation != lastSnapshot.generation, !arena {
                scene.resetWorld()
            }
            if let fixed = snapshot.world { world = fixed }
            if timeline == nil { timeline = makeTimeline() }
            let previous = timeline?.authoritativeSnapshot
            timeline?.accept(snapshot, at: ProcessInfo.processInfo.systemUptime)
            if let timeline, let accepted = timeline.authoritativeSnapshot {
                cacheFireAuthority(
                    accepted, at: timeline.authoritativeSnapshotTime ?? ProcessInfo.processInfo.systemUptime)
                if arena, publicIdentityActive, !spectating {
                    for (seat, id) in [localID, secondaryLocalID ?? -1].enumerated() {
                        let old = previous?.tanks.first(where: { $0.id == id })?.colorIndex
                        let current = accepted.tanks.first(where: { $0.id == id })?.colorIndex
                        guard let color = GamePalette.changedPilotColor(previous: old, current: current)
                        else {
                            continue
                        }
                        if seat == 0 {
                            if colorIndex != color { colorIndex = color }
                        } else if localP2ColorIndex != color {
                            localP2ColorIndex = color
                        }
                    }
                }
            }
            lastSnapshot = snapshot
            if publicIdentityActive, publicRecoveryPending,
                let tank = snapshot.tanks.first(where: { $0.id == localID })
            {
                if callsign != tank.name { callsign = tank.name }

            }
            if publicIdentityActive, publicRecoveryPending || publicScoreResetPending {
                let recoveredPaused = publicRecoveryPending && paused
                publicRecoveryPending = false
                publicScoreResetPending = false
                let visual =
                    timeline?.render(dt: 0, input: GameInput(), now: ProcessInfo.processInfo.systemUptime) {
                        _ in
                    } ?? snapshot
                displayGameSnapshot(visual)
                syncHUD(snapshot)
                if recoveredPaused { setPaused(true) }
            }
            if status == "正在等待服务器…" { status = onlineTitle }
            screen = .playing
            applyAudioSetting()
            UIApplication.shared.isIdleTimerDisabled = !paused
        case .latency(let milliseconds):
            if arena == arenaActive { latency = Int(milliseconds.rounded()) }
        case .error(let message):
            if publicIdentityActive, !arena {
                dropPublicRoomRoute()
                return
            }
            pendingRanked = false
            error = message
            if screen == .connecting { screen = room == nil ? .menu : .lobby }
        case .disconnected(let reason):
            if arena == arenaActive {
                audioStateFresh = false
                disconnected = true
                if publicIdentityActive {
                    publicRecoveryPending = false
                    paused = false
                    screen = .menu
                    scene.resetControls()
                    audio.pause()
                    UIApplication.shared.isIdleTimerDisabled = false
                } else if screen == .playing {
                    setPaused(true)
                } else {
                    paused = false
                }
                status = reason ?? "连接已断开，请离开后重新加入。"
                if screen == .connecting { screen = room == nil ? .menu : .lobby }
            }
        case .roomEvent(let event):
            switch event {
            case .chat: break  // Native apps do not expose room chat.
            case .queue(let packet):
                queueListings = packet.queues.isEmpty ? queueListings : packet.queues
                queueState = packet.queue
            case .pilotRenamed(let rename):
                if rename.type == "rename_error", rename.code == "callsign_taken" {
                    error = rename.message
                } else if rename.type == "renamed", let name = rename.name,
                    (arena && rename.seat == 0) || (!arena && rename.id == welcome?.id)
                {
                    callsign = name
                }
            case .roomRenamed(let rename):
                roomName = rename.room
                welcome?.room = rename.room
            case .guestInvite(let reply):
                guard !arena, isHost, room?.code == reply.room else { return }
                if !reply.enabled {
                    status = "直播邀请已关闭。"
                } else if let baseURL, let origin = try? PublicInfinitySession.normalizedOrigin(baseURL),
                    let instruction = reply.instruction(origin: origin)
                {
                    guestInviteInstruction.send(instruction)
                }
            case .notice(let notice):
                if notice.action == "ranked_join", notice.type == "error" {
                    showQueues = false
                    error = notice.message
                }
                if let message = notice.message { status = message }
                if notice.action == "follow" { followError = notice.message ?? "此坦克不可用。" }
                if !arena,
                    notice.type == "unshared" || notice.type == "kicked" || notice.type == "room_offline"
                        || notice.code == "kicked"
                {
                    let message = notice.message ?? "房间已不可用。"
                    leave()
                    error = message
                    return
                }
                if arena, notice.code == "room_access_changed", !publicIdentityActive {
                    let priorRole = spectating
                    exitArenaToRoom(keepEntryIntent: true)
                    if ownRoomMember?.spectating != priorRole { reconcileRoomArenaAccess() }
                    return
                }
                if notice.type == "leaderboard_reset" {
                    publicScoreResetPending = true
                    status = "公开排行榜已更新。"
                }
                if notice.code == "callsign_taken" {
                    error = notice.message
                }
                if ["login_required", "local_login_required", "session_replaced"].contains(notice.code ?? "")
                {
                    leave()
                    openAccount(seat: notice.code == "local_login_required" ? 1 : 0)
                    accountStatus = notice.message ?? "请重新登录。"
                }
            case .reconnecting(let attempt):
                if arena == arenaActive { audioStateFresh = false }
                if publicIdentityActive, arena {
                    if !publicRecoveryPending {
                        publicResumePaused = lifecycleInactive ? !resumeAfterActivation : paused || hasModal
                    }
                    publicRecoveryPending = true
                    dropPublicRoomRoute()
                    disconnected = true
                    paused = false
                    screen = .connecting
                    scene.resetControls()
                    timeline?.neutralize()
                    audio.pause()
                    showAccount = false
                    showControls = false
                    showScores = false
                    showRules = false
                    showSidebar = false
                    UIApplication.shared.isIdleTimerDisabled = false
                } else if arena, spectating {
                    spectatorResumePaused = lifecycleInactive ? !resumeAfterActivation : paused || hasModal
                    spectatorRecoveryPending = true
                    disconnected = true
                    paused = false
                    screen = .connecting
                    scene.resetControls()
                    timeline?.neutralize()
                    audio.pause()
                } else {
                    disconnected = true
                    setPaused(true)
                }
                status = "正在重连，第 \(attempt) 次尝试…"
            }
        }
    }

    private func dropPublicRoomRoute() {
        roomClient.suspend()
        room = nil
        welcome = nil
        queueState = nil
        showQueues = false
    }

    private func restoreRoomIdentity() {
        spectating = ownRoomMember?.spectating ?? welcome?.spectating ?? false
        localID = spectating ? -1 : welcome?.id ?? -1
        timeline?.setLocalID(localID)
        timeline?.setSecondaryLocalID(
            secondaryLocalID, initialSequence: (arenaActive ? arenaClient : roomClient).lastLocalInputSequence
        )
    }

    private func makeTimeline() -> RenderTimeline {
        RenderTimeline(
            localID: localID, initialSequence: (arenaActive ? arenaClient : roomClient).lastInputSequence,
            secondaryLocalID: secondaryLocalID,
            initialSecondarySequence: (arenaActive ? arenaClient : roomClient).lastLocalInputSequence,
            maze: maze
        ) { [weak self] tank, input, dt in
            guard let self else { return }
            if let maze = self.maze {
                TankMovement.step(tank: &tank, input: input, dt: dt, maze: maze)
            } else if let world = self.world {
                TankMovement.step(
                    tank: &tank, input: input, dt: dt, walls: world.walls, width: world.width,
                    height: world.height)
            }
        }
    }

    private func displayGameSnapshot(_ snapshot: ArenaSnapshot) {
        scene.display(
            snapshot: snapshot, localID: localID, secondaryLocalID: secondaryLocalID, maze: maze,
            fixedWalls: world?.walls ?? [])
        if let secondaryLocalID {
            secondaryScene.display(
                snapshot: snapshot, localID: secondaryLocalID, secondaryLocalID: secondaryLocalID,
                primaryLocalID: localID, maze: maze, fixedWalls: world?.walls ?? [])
        }
    }

    private func frame(_ dt: TimeInterval) {
        let notice = spawnNotices.text(at: ProcessInfo.processInfo.systemUptime)
        if godlikeNotice != notice { godlikeNotice = notice }
        guard screen == .playing, !paused, !showShowcase else { return }
        // A reliable room identity can revoke the actor before its roster and
        // replacement observer stream arrive. Never emit one last tank input.
        if arenaActive, spectating, arenaClient.welcome?.spectating != true { return }
        let profiling = frameProfiler != nil
        let cpuStart = profiling ? CACurrentMediaTime() : 0
        var simulationSeconds = 0.0
        var audioSeconds = 0.0
        var hudSeconds = 0.0
        defer {
            frameProfiler?.record(
                dt: dt, cpu: CACurrentMediaTime() - cpuStart, simulation: simulationSeconds,
                audio: audioSeconds, hud: hudSeconds, rendering: scene.renderMetrics)
        }
        frameElapsed += dt
        frameCount += 1
        if frameElapsed >= 1 {
            measuredFPS = Int((Double(frameCount) / frameElapsed).rounded())
            let requested = scene.view?.preferredFramesPerSecond ?? 0
            let maximum =
                scene.view?.window?.screen.maximumFramesPerSecond ?? UIScreen.main.maximumFramesPerSecond
            let power = ProcessInfo.processInfo.isLowPowerModeEnabled ? "，低电量模式" : ""
            frameRateDetails =
                "请求帧率 \(requested) FPS，屏幕 \(maximum) Hz\(power)，温度状态 \(ProcessInfo.processInfo.thermalState.rawValue)"
            if ProcessInfo.processInfo.arguments.contains("--native-render-probe") {
                let line =
                    "leqra render probe: \(measuredFPS) FPS, \(frameRateDetails), scene \(scene.size), view \(scene.view?.bounds ?? .zero)\n"
                FileHandle.standardOutput.write(Data(line.utf8))
            }
            frameElapsed = 0
            frameCount = 0
        }
        let input = scene.input
        let secondaryInput = secondaryLocalID == nil ? nil : secondaryScene.input
        let simulationStart = profiling ? CACurrentMediaTime() : 0
        var snapshot: ArenaSnapshot?
        if let frameProfiler {
            snapshot = frameProfiler.snapshot(dt: dt)
        } else if let practice {
            practiceElapsed += min(dt, 0.1)
            while practiceElapsed + 1e-9 >= 1 / 60 {
                practice.step(input: input, secondaryInput: secondaryInput, dt: 1 / 60)
                practiceElapsed = max(0, practiceElapsed - 1 / 60)
            }
            snapshot = practice.presentationSnapshot(
                fraction: practiceElapsed * 60, localInput: input, secondaryInput: secondaryInput)
        } else if let fixedArena {
            practiceElapsed += min(dt, 0.1)
            while practiceElapsed + 1e-9 >= 1 / 60 {
                fixedArena.step(input: input, secondaryInput: secondaryInput, dt: 1 / 60)
                practiceElapsed = max(0, practiceElapsed - 1 / 60)
            }
            world = fixedArena.world
            snapshot = fixedArena.presentationSnapshot(
                fraction: practiceElapsed * 60, localInput: input, secondaryInput: secondaryInput)
        } else if let timeline, !disconnected {
            snapshot = timeline.render(
                dt: dt, input: input, secondaryInput: secondaryInput,
                now: ProcessInfo.processInfo.systemUptime,
                sendSecondary: { [weak self] packet in self?.sendPlayerInput(packet, secondary: true) },
                send: { [weak self] packet in self?.sendPlayerInput(packet) })
            if timeline.stale { status = "正在等待服务器…" }
        }
        if directAimProbe { snapshot?.world = world }
        if deathNoticeProbe, var fixture = snapshot {
            if let index = fixture.tanks.firstIndex(where: { $0.id == localID }) {
                fixture.tanks[index].hp = 0
                fixture.tanks[index].killedBy = "A very long killer callsign with 雪 and <literal> text"
                fixture.tanks[index].killedByColor = GamePalette.colors[5]
                fixture.tanks.append(
                    ArenaTank(
                        id: 99, name: "Witness", x: fixture.tanks[index].x + 60, y: fixture.tanks[index].y,
                        colorIndex: 5))
            }
            snapshot = fixture
        }
        guard let snapshot else { return }
        if offline {
            cacheFireAuthority(
                frameProfiler != nil ? snapshot : practice?.snapshot ?? fixedArena?.snapshot ?? snapshot)
        }
        let finalShot =
            (snapshot.result != nil || snapshot.phase == "matchOver" || snapshot.phase == "roundOver")
            && (timeline?.hasPendingProjectileFlights == true || practice?.hasPendingProjectileFlights == true
                || fixedArena?.hasPendingProjectileFlights == true)
        if presentingFinalShot != finalShot { presentingFinalShot = finalShot }
        if profiling { simulationSeconds = CACurrentMediaTime() - simulationStart }
        if !isInfinity, previousPresentedPhase == "countdown", snapshot.phase == "playing" {
            weaponsLive = true
            weaponsLiveRemaining = 0.8
        }
        if snapshot.phase != "playing" {
            weaponsLive = false
            weaponsLiveRemaining = 0
        }
        previousPresentedPhase = snapshot.phase
        if weaponsLiveRemaining > 0 {
            weaponsLiveRemaining = max(0, weaponsLiveRemaining - dt)
            if weaponsLiveRemaining == 0 { weaponsLive = false }
        }
        lastSnapshot = snapshot
        let audioStart = profiling ? CACurrentMediaTime() : 0
        var audioSnapshot = snapshot
        if finalShot, snapshot.phase == "roundOver" { audioSnapshot.phase = "playing" }
        audio.consume(
            snapshot: audioSnapshot, localID: localID, infinity: isInfinity, online: !offline,
            secondaryLocalID: secondaryAudioPilotID, gameplayActive: gameplayAudioActive)
        if profiling { audioSeconds = CACurrentMediaTime() - audioStart }
        displayGameSnapshot(snapshot)
        if emptyFireProbe {
            scene.view?.superview?.accessibilityValue =
                "minBarrelX=\(scene.minimumProbeBarrelX), bullets=\(snapshot.bullets.count), ammoUsed=\(fireAuthority?.ammoUsed ?? -1), infinity=\(isInfinity)"
        }
        if ProcessInfo.processInfo.arguments.contains("--probe-muzzle-device") {
            scene.view?.superview?.accessibilityValue =
                scene.muzzleDeviceProbeValue
                + ",online=\(offline ? 0 : 1),connected=\(roomClient.connected || arenaClient.connected ? 1 : 0),arenaConnected=\(arenaClient.connected ? 1 : 0),wireSeq=\((arenaActive ? arenaClient : roomClient).lastInputSequence),spectating=\(spectating ? 1 : 0),tick=\(snapshot.tick),"
                + scene.controlLabelProbe
        }
        if directAimProbe, let tank = snapshot.tanks.first(where: { $0.id == localID }),
            let point = scene.directAimProbePoint
        {
            let alive = snapshot.tanks.filter { $0.id != localID && $0.hp > 0 }.count
            let standard = snapshot.bullets.filter { $0.owner == tank.id && $0.kind.isEmpty }.count
            let shot = snapshot.bullets.filter { $0.owner == tank.id }.max { $0.id < $1.id }
            directAimProbeLastShotID = max(directAimProbeLastShotID, shot?.id ?? 0)
            scene.view?.superview?.accessibilityValue =
                "x=\(tank.x),y=\(tank.y),angle=\(tank.angle),bodyAngle=\(tank.movementAngle),screenX=\(point.x),screenY=\(point.y),grenades=\(tank.grenades),charges=\(tank.charges),bullets=\(snapshot.bullets.count),standardBullets=\(standard),shotID=\(directAimProbeLastShotID),shotX=\(shot?.x ?? 0),shotY=\(shot?.y ?? 0),shotVX=\(shot?.vx ?? 0),shotVY=\(shot?.vy ?? 0),ammoEpoch=\(tank.ammoEpoch),targets=\(alive),score=\(tank.score),\(scene.controlLabelProbe)"
        }
        if ProcessInfo.processInfo.arguments.contains("--probe-local-p2-input") {
            let primary = snapshot.tanks.first { $0.id == localID }
            let secondary = snapshot.tanks.first { $0.id == secondaryLocalID }
            scene.view?.superview?.accessibilityValue =
                "p1x=\(primary?.x ?? 0),p1y=\(primary?.y ?? 0),p1a=\(primary?.angle ?? 0),p1life=\(primary?.spawnSerial ?? 0),p1hp=\(primary?.hp ?? 0),p1ammo=\(primary?.ammoUsed ?? 0),p2x=\(secondary?.x ?? 0),p2y=\(secondary?.y ?? 0),p2a=\(secondary?.angle ?? 0),p2life=\(secondary?.spawnSerial ?? 0),p2hp=\(secondary?.hp ?? 0),p2ammo=\(secondary?.ammoUsed ?? 0)"
        }
        if deathNoticeProbe {
            scene.view?.superview?.accessibilityValue = scene.deathNoticeProbeValue
        }
        hudElapsed += dt
        if hudElapsed >= 0.1 {
            let hudStart = profiling ? CACurrentMediaTime() : 0
            let authority =
                frameProfiler != nil
                ? snapshot
                : practice?.snapshot ?? fixedArena?.snapshot ?? timeline?.authoritativeSnapshot ?? snapshot
            hudElapsed = 0
            syncHUD(authority)
            if profiling { hudSeconds = CACurrentMediaTime() - hudStart }
        }
    }

    private func syncHUD(_ snapshot: ArenaSnapshot) {
        self.snapshot = snapshot
        standings = snapshot.leaderboard
        secondaryLocalTank = snapshot.tanks.first { $0.id == secondaryLocalID }
        let secondary = secondaryReadout
        secondaryScene.configureReadiness(
            label: secondary.fireLabel, progress: secondary.progress, locked: secondary.locked)
        guard let tank = snapshot.tanks.first(where: { $0.id == localID }) else {
            localTank = nil
            gameplayStatus = "观战中"
            scene.configureReadiness(label: "观战", progress: 0, locked: false)
            return
        }
        localTank = tank
        let readout = currentReadout
        scene.configureReadiness(label: readout.fireLabel, progress: readout.progress, locked: readout.locked)
        score = tank.score
        if frameProfiler == nil, !publicIdentityActive, colorIndex != GamePalette.index(tank.colorIndex) {
            colorIndex = GamePalette.index(tank.colorIndex)
        }
        let weapons = [
            "rapid": "机枪", "scatter": "霰弹枪", "homing": "追踪导弹", "cannon": "加农炮",
            "laser": "激光", "grenade": "手雷",
        ]
        equipment = weapons[tank.power] ?? "标准回合"
        if tank.power == "rapid" {
            equipment += "，\(tank.machineRounds) 发"
        } else if !tank.power.isEmpty {
            equipment += "，\(tank.charges) 次"
        }
        if tank.starmanTime > 0 { equipment += "，无敌星 \(Int(ceil(tank.starmanTime))) 秒" }
        if tank.shieldCharges > 0 { equipment += "，护盾 ×\(tank.shieldCharges)" }
        if tank.speedTime > 0 { equipment += "，高速 ×\(max(1, tank.speedStacks))" }
        if tank.ghostTime > 0 { equipment += "，穿墙 \(Int(ceil(tank.ghostTime))) 秒" }
        if let result = snapshot.result {
            gameplayStatus = "\(result.name) 胜，\(result.score)"
        } else if snapshot.phase == "countdown" {
            gameplayStatus = "\(Int(ceil(snapshot.phaseTime))) 秒后开始"
        } else if snapshot.phase == "matchOver" {
            gameplayStatus = "对战结束"
        } else if snapshot.phase == "roundOver" {
            gameplayStatus = "回合结束"
        } else if tank.hp <= 0 {
            gameplayStatus =
                tank.respawnTime > 0
                ? "\(String(format: "%.1f", tank.respawnTime)) 秒后重生" : "等待下一回合"
        } else if tank.spawnProtected {
            gameplayStatus = "出生保护"
        } else if tank.cooldown > 0 {
            gameplayStatus = "换弹中"
        } else {
            gameplayStatus = ""
        }
        if let survival = snapshot.objectives?.survival {
            if survival.status == "lost" {
                gameplayStatus = "生存挑战结束于第 \(survival.wave) 波"
            } else if survival.status == "won" {
                gameplayStatus = "生存挑战通关，已击退 \(survival.wavesCleared) 波"
            } else if snapshot.phase == "playing", tank.hp > 0 {
                gameplayStatus =
                    survival.status == "break"
                    ? "\(Int(ceil(survival.breakTime))) 秒后开始下一波"
                    : "第 \(survival.wave) 波，剩余 \(survival.enemiesRemaining) 辆敌方坦克"
            }
        }
    }

    private func cacheFireAuthority(
        _ state: ArenaSnapshot, at arrival: Double = ProcessInfo.processInfo.systemUptime
    ) {
        fireAuthority = state.tanks.first { $0.id == localID }
        secondaryFireAuthority = state.tanks.first { $0.id == secondaryLocalID }
        fireGeneration = state.generation
        firePhaseActive =
            state.phase == "playing" && state.result == nil && state.objectives?.survival?.status != "break"
        fireArrival = arrival
    }

    private var fireFeedbackActive: Bool { fireFeedbackActive(secondary: false) }
    private func fireFeedbackActive(secondary: Bool) -> Bool {
        screen == .playing && !paused && !hasModal && !lifecycleInactive && !disconnected
            && (!spectating || secondary && secondaryLocalID != nil)
            && firePhaseActive
            && (offline
                || (arenaActive ? arenaClient.connected : roomClient.connected) && timeline?.stale != true)
    }

    private func fireInputChanged(_ down: Bool, secondary: Bool = false) {
        let now = ProcessInfo.processInfo.systemUptime
        guard let id = secondary ? secondaryLocalID : localID, id >= 0 else { return }
        let active = fireFeedbackActive(secondary: secondary)
        if !down || active {
            practice?.captureFire(down, player: id)
            fixedArena?.captureFire(down, player: id)
        }
        let packet =
            secondary
            ? timeline?.secondaryInputEdgePacket(secondaryScene.input, now: now)
            : timeline?.inputEdgePacket(scene.input, now: now)
        if !offline, active, let packet {
            sendPlayerInput(packet, secondary: secondary)
        }
        let age = offline ? 0 : max(0, now - fireArrival)
        let authority = secondary ? secondaryFireAuthority : fireAuthority
        let accepted =
            secondary
            ? secondaryFireFeedback.setFire(
                down, tank: authority, generation: fireGeneration, now: now, stateAge: age, active: active)
            : fireFeedback.setFire(
                down, tank: authority, generation: fireGeneration, now: now, stateAge: age, active: active)
        if accepted, let tank = authority, LocalFireFeedback.ammoUnavailable(for: tank, stateAge: age) {
            audio.dryFire()
        }
    }

    private func sendPlayerInput(_ packet: GameInput, secondary: Bool = false, paused: Bool = false) {
        let client = arenaActive ? arenaClient : roomClient
        client.sendInput(
            packet, paused: paused, local: secondary,
            player: secondary && !arenaActive ? secondaryLocalID : nil,
            member: secondary && !arenaActive ? accountLocalPlayer?.member : nil)
    }

    private func localFireRecoil(real: Double) -> Double {
        fireFeedback.recoil(
            real: real, tank: fireAuthority, generation: fireGeneration,
            now: ProcessInfo.processInfo.systemUptime, active: fireFeedbackActive)
    }
}
