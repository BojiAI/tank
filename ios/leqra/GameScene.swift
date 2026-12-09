import QuartzCore
import SpriteKit
import UIKit
import leqraCore

private struct ProjectileStyle: Hashable {
    let kind: String
    let colorIndex: Int
    let rapidTracerLength: Int
    init(_ bullet: ArenaBullet) {
        kind = bullet.kind
        colorIndex = max(0, bullet.colorIndex) % 8
        rapidTracerLength = ProjectileAppearance.rapidTracerLength(bullet)
    }
}

/// The playing field and controls are native SpriteKit nodes. The app supplies
/// snapshots on each display tick, independently of the server's 30 Hz stream.
@MainActor
final class GameScene: SKScene {
    struct RenderMetrics {
        var totalSeconds = 0.0
        var mapSeconds = 0.0
        var tankSeconds = 0.0
        var guideSeconds = 0.0
        var objectiveSeconds = 0.0
        var bulletSeconds = 0.0
        var warningSeconds = 0.0
        var pickupSeconds = 0.0
        var effectSeconds = 0.0
        var bullets = 0
        var effects = 0
        var projectileCreations = 0
        var textureCreations = 0
        var effectCreations = 0
        var mapRebuilds = 0
        var mapRasterSeconds = 0.0
        var mapInstallSeconds = 0.0
    }
    var profilesRendering = false
    private(set) var renderMetrics = RenderMetrics()
    private var frameProjectileCreations = 0
    private var frameEffectCreations = 0
    private var frameMapRebuilds = 0
    private var frameMapRasterSeconds = 0.0
    private var frameMapInstallSeconds = 0.0
    enum LayoutMode { case infinity, fixed }
    var onFrame: ((TimeInterval) -> Void)?
    var onEscape: (() -> Void)?
    var showsTankIdentities = true
    var showsFireControl = true {
        didSet {
            fireButton.isHidden = !showsFireControl
            fireReadyRing.isHidden = !showsFireControl
            fireTrackRing.isHidden = !showsFireControl
        }
    }
    private(set) var input = GameInput() {
        didSet { if oldValue.fire != input.fire { onFireChanged?(input.fire) } }
    }
    private var inputSources = LocalInputSources()
    private var showsTouchControls = true
    private var frozenShowcase: ShowcaseScene?
    private var previewFrame: (snapshot: ArenaSnapshot, localID: Int, maze: InfiniteMaze)?
    private var controlBottomInset: CGFloat = 0
    private var tankScreenPositions: [Int: CGPoint] = [:]
    private var mousePointer: CGPoint?
    private weak var mouseTarget: GameScene?
    private var secondaryPilotID: Int?
    var onFireChanged: ((Bool) -> Void)?
    var onControlsReset: (() -> Void)?
    var localFireRecoil: ((ArenaTank) -> Double)?
    private(set) var minimumProbeBarrelX: CGFloat = 0
    private(set) var muzzleDeviceProbeValue = ""
    var deathNoticeProbeValue: String {
        let visible = deathNotices.filter { !$0.isHidden }
        let notice = visible.first
        let identity = tanks.values.first { !$0.identity.isHidden }
        let bounds = notice?.calculateAccumulatedFrame() ?? .zero
        return
            "noticeCount=\(visible.count),noticeFont=\(notice?.fontSize ?? 0),nameFont=\(identity?.identityFontSize ?? 0),noticeWidth=\(bounds.width),noticeHeight=\(bounds.height),viewportWidth=\(worldViewport.width)"
    }
    var directAimProbePoint: CGPoint? { aimTankPosition.map { CGPoint(x: $0.x, y: size.height - $0.y) } }
    var controlLabelProbe: String {
        "viewWidth=\(size.width),viewHeight=\(size.height),controlBottomInset=\(controlBottomInset),touchControls=\(showsTouchControls ? 1 : 0),controlLabels=\(controls.children.filter { $0 is SKLabelNode }.count),stickBottom=\(stickOrigin.y - 51 - stickKnob.lineWidth / 2),fireBottom=\(fireOrigin.y - 53.5 - fireTrackRing.lineWidth / 2),controlCenterY=\(fireOrigin.y),fireX=\(fireOrigin.x),fireY=\(fireOrigin.y),driveX=\(stickOrigin.x),driveY=\(stickOrigin.y),crosshairX=\(fireCrosshair.position.x),crosshairY=\(-fireCrosshair.position.y)"
    }
    var layoutProbeValue: String {
        let rect = mapImage.frame
        let low = convert(CGPoint(x: rect.minX, y: rect.minY), from: wallLayer)
        let high = convert(CGPoint(x: rect.maxX, y: rect.maxY), from: wallLayer)
        let imageBounds = CGRect(x: low.x, y: low.y, width: high.x - low.x, height: high.y - low.y)
        let covered =
            mapImage.texture != nil && cachedRegion?.contains(visibleWorldBounds) == true
            && imageBounds.insetBy(dx: -0.5, dy: -0.5).contains(worldViewport)
        return controlLabelProbe
            + ",viewportBottom=\(worldViewport.minY),viewportHeight=\(worldViewport.height),mapCoversViewport=\(covered ? 1 : 0)"
    }
    private let emptyFireProbe = ProcessInfo.processInfo.arguments.contains("--probe-empty-fire-feedback")
    private(set) var layoutMode: LayoutMode = .infinity
    private var landscape = false
    private var spectating = false

    private let world = SKNode()
    private let wallLayer = SKNode()
    private let objectiveLayer = SKNode()
    private let pickupLayer = SKNode()
    private let tankLayer = SKNode()
    private let bulletLayer = SKNode()
    private let effectLayer = SKNode()
    private let labelLayer = SKNode()
    private let deathNotices = [DeathNoticeNode(), DeathNoticeNode()]
    private let controls = SKNode()
    private let grid = SKShapeNode()
    private let mapImage = SKSpriteNode()
    private let walls = SKShapeNode()
    private let wallShadows = SKShapeNode()
    private let stickBase = SKShapeNode(circleOfRadius: 57)
    private let stickKnob = SKShapeNode(circleOfRadius: 25)
    private let fireButton = SKShapeNode(circleOfRadius: 52)
    private let fireCrosshair = SKShapeNode()
    private let fireReadyRing = SKShapeNode()
    private let fireTrackRing = SKShapeNode(circleOfRadius: 53.5)
    private let aimingGuide = SKShapeNode()
    private let missileWarnings = ["homing": SKShapeNode(), "grenade": SKShapeNode()]

    private var tanks: [Int: TankNode] = [:]
    private var tankPool: [TankNode] = []
    private var bullets: [Int: ProjectileNode] = [:]
    private var projectilePool: [ProjectileStyle: [ProjectileNode]] = [:]
    private var pooledProjectileCount = 0
    private var projectileFrame = 0
    private var projectileRemovalIDs: [Int] = []
    private var projectileTrails: [ProjectileStyle: SKShapeNode] = [:]
    private var pickups: [Int: PickupNode] = [:]
    private var objectiveState: ArenaObjectives?
    private var objectivePaint: [Int: Int] = [:]
    private var objectiveCarriers = ""
    private var seenEffects = Set<Int>()
    private var liveEffects: [TransientEffectNode] = []
    private var effectPool: [TransientEffectNode] = []
    private var effectOrder: [Int] = []
    private var aimTouch: UITouch?
    private var aimTankPosition: CGPoint?
    private var stickTouch: UITouch?
    private var fireTouch: UITouch?
    private var stickOrigin = CGPoint.zero
    private var fireOrigin = CGPoint.zero
    private var previousTime: TimeInterval = 0
    private var frameDelta: Double = 1 / 120
    private var cameraPoint = CGPoint.zero
    private var hasCamera = false
    private var zoom: CGFloat = 1
    private var cachedRegion: CGRect?
    private var mapRequest = 0
    private var mapRasterTask: Task<Void, Never>?
    private var rasterizedMap: RasterizedMap?
    private var preloadingMap: (texture: SKTexture, raster: RasterizedMap)?
    private var preparedMap: (texture: SKTexture, raster: RasterizedMap)?
    private var fixedWallCount = -1
    private var fixedWorld: ArenaWorld?
    private var fixedGeometry: InfiniteMaze?
    private var renderGeometry: InfiniteMaze?
    private var guideKey = ""
    private var renderGeneration: Int?
    private var fireTitle = "开火"
    private var fireProgress = 1.0
    private var lastLocalSpawn = -1
    private var lastLocalHP = 0
    private var currentLocalID = -1
    private var isReady = false
    private var combatTextures: [SKTexture] = []
    private var tankTextures: [SKTexture] = []
    private var combatRendererPrepared = false
    private let impact = UIImpactFeedbackGenerator(style: .light)

    override init(size: CGSize) {
        super.init(size: size)
        scaleMode = .resizeFill
        backgroundColor = Palette.arena
        isUserInteractionEnabled = true
        buildScene()
    }

    required init?(coder aDecoder: NSCoder) {
        super.init(coder: aDecoder)
        buildScene()
    }

    private func buildScene() {
        guard !isReady else { return }
        isReady = true
        addChild(world)
        world.addChild(wallLayer)
        world.addChild(objectiveLayer)
        world.addChild(pickupLayer)
        world.addChild(tankLayer)
        world.addChild(bulletLayer)
        world.addChild(effectLayer)
        world.addChild(aimingGuide)
        aimingGuide.zPosition = 15
        aimingGuide.lineWidth = 1.3
        for (kind, warning) in missileWarnings {
            warning.strokeColor = Palette.power(kind)
            warning.lineWidth = 2.5
            warning.zPosition = 50
            world.addChild(warning)
        }
        addChild(labelLayer)
        for notice in deathNotices {
            notice.zPosition = 150
            addChild(notice)
        }
        addChild(controls)
        controls.zPosition = 200
        labelLayer.zPosition = 100
        pickupLayer.zPosition = 10
        objectiveLayer.zPosition = 5
        tankLayer.zPosition = 20
        bulletLayer.zPosition = 30
        effectLayer.zPosition = 40

        grid.strokeColor = UIColor(white: 0.8, alpha: 0.035)
        grid.lineWidth = 1
        wallLayer.addChild(grid)
        wallLayer.addChild(mapImage)
        wallShadows.fillColor = UIColor(hex: 0x080e13)
        wallShadows.strokeColor = .clear
        wallShadows.position.y = -4
        wallLayer.addChild(wallShadows)
        walls.fillColor = UIColor(hex: 0x35434b)
        walls.strokeColor = UIColor(hex: 0x667773)
        walls.lineWidth = 0.8
        wallLayer.addChild(walls)

        stickBase.fillColor = UIColor(hex: 0x101a23).withAlphaComponent(0.8)
        stickBase.strokeColor = Palette.accent.withAlphaComponent(0.45)
        stickBase.lineWidth = 1.5
        stickKnob.fillColor = Palette.accent.withAlphaComponent(0.22)
        stickKnob.strokeColor = Palette.accent.withAlphaComponent(0.85)
        stickKnob.lineWidth = 1.5
        fireButton.fillColor = UIColor(hex: 0x101a23).withAlphaComponent(0.9)
        fireButton.strokeColor = Palette.accent.withAlphaComponent(0.8)
        fireButton.lineWidth = 2
        for node in [stickBase, stickKnob, fireButton] { controls.addChild(node) }
        fireReadyRing.lineWidth = 3
        fireTrackRing.lineWidth = 3
        fireTrackRing.strokeColor = UIColor(hex: 0x57584e).withAlphaComponent(0.33)
        controls.addChild(fireTrackRing)
        fireReadyRing.position = fireButton.position
        controls.addChild(fireReadyRing)
        let crosshair = fireCrosshair
        let path = CGMutablePath()
        path.addEllipse(in: CGRect(x: -7, y: -7, width: 14, height: 14))
        for axis in [-1.0, 1.0] {
            path.move(to: CGPoint(x: axis * 5.25, y: 0))
            path.addLine(to: CGPoint(x: axis * 11.375, y: 0))
            path.move(to: CGPoint(x: 0, y: axis * 5.25))
            path.addLine(to: CGPoint(x: 0, y: axis * 11.375))
        }
        crosshair.path = path
        crosshair.strokeColor = Palette.accent
        crosshair.lineWidth = 1.575
        let center = SKShapeNode(circleOfRadius: 1.75)
        center.fillColor = Palette.accent
        center.strokeColor = Palette.accent
        crosshair.addChild(center)
        crosshair.position = .zero
        fireButton.addChild(crosshair)
        let arguments = ProcessInfo.processInfo.arguments
        if !(arguments.contains("--native-performance-probe") && arguments.contains("--probe-cold-resources"))
        {
            prepareCombatResources()
        }
        layoutControls()
    }

    /// Rasterize and allocate the bounded first volley before a match starts.
    /// Reused pools survive resetWorld, so returning to the room stays warm.
    private func prepareCombatResources() {
        // Deaths and a new pilot's first movement must not rasterize artwork on
        // the display callback. Keep the full bounded paint/track set warm.
        for color in 0..<8 {
            for phase in 0..<4 { tankTextures.append(NativeArt.hull(color: color, phase: phase)) }
            tankTextures.append(NativeArt.barrel(color: color))
            tankTextures.append(NativeArt.turret(color: color))
        }
        tankTextures.append(NativeArt.wreck())
        combatTextures.append(contentsOf: tankTextures)
        for _ in 0..<8 { tankPool.append(TankNode()) }
        for digit in 0...9 { combatTextures.append(NativeArt.badgeDigit(digit)) }
        for kind in [
            "rapid", "scatter", "shield", "homing", "grenade", "speed", "laser", "cannon", "ghost", "starman",
        ] {
            combatTextures.append(NativeArt.badge(kind: kind))
        }
        for kind in ["", "rapid", "scatter", "homing", "grenade", "cannon"] {
            for color in 0..<8 {
                for speed in kind == "rapid" ? [846.0, 1692] : [0] {
                    let style = ProjectileStyle(ArenaBullet(vx: speed, kind: kind, colorIndex: color))
                    combatTextures.append(
                        NativeArt.projectile(
                            kind: kind, color: color, rapidTracerLength: style.rapidTracerLength))
                    for _ in 0..<(kind == "scatter" ? 3 : 1) {
                        recycleProjectile(ProjectileNode(style: style))
                    }
                    if kind != "rapid" { _ = trailNode(style) }
                }
                if kind == "rapid" {
                    combatTextures.append(
                        NativeArt.projectile(kind: kind, color: color, rapidTracerLength: 0))
                }
            }
        }
        combatTextures.append(NativeArt.missileFlame())
        for held in [false, true] {
            for detonate in [false, true] {
                combatTextures.append(NativeArt.fireButton(held: held, detonate: detonate))
            }
        }
        for _ in 0..<32 { effectPool.append(TransientEffectNode()) }
    }

    func prepareCombatRenderer(in view: SKView) {
        guard !combatRendererPrepared, !combatTextures.isEmpty else { return }
        // Texture preloading alone does not exercise SpriteKit's first sprite
        // draw. Render the real pooled glyphs into a disposable offscreen image
        // while attaching the room view, never while handling a shot.
        let warmup = SKNode()
        var index = 0
        for texture in tankTextures {
            let sprite = SKSpriteNode(texture: texture)
            sprite.position = CGPoint(x: index % 8 * 48 + 24, y: -index / 8 * 48 - 24)
            warmup.addChild(sprite)
            index += 1
        }
        // Exercise both identity fonts and the real reusable tank graph before
        // a remote pilot first enters view. Texture uploads alone miss this.
        for index in 0..<min(2, tankPool.count) {
            let node = tankPool[index]
            node.update(
                ArenaTank(
                    id: index + 1,
                    name: "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789#-_",
                    colorIndex: index),
                localSeat: index == 0 ? 1 : nil, zoom: 1, infinity: false)
            node.position = CGPoint(x: index * 200 + 100, y: 50)
            node.identity.position = CGPoint(x: index * 200 + 100, y: 80)
            warmup.addChild(node)
            warmup.addChild(node.identity)
        }
        for kind in ["", "rapid", "scatter", "homing", "grenade", "cannon"] {
            for color in 0..<8 {
                for speed in kind == "rapid" ? [846.0, 1692] : [420] {
                    let style = ProjectileStyle(ArenaBullet(vx: speed, kind: kind, colorIndex: color))
                    guard let node = projectilePool[style]?.first else { continue }
                    node.update(
                        ArenaBullet(
                            x: Double(index % 8) * 48 + 24, y: -Double(index / 8) * 48 - 24,
                            vx: speed, kind: kind, colorIndex: color, life: 10), time: 0)
                    warmup.addChild(node)
                    index += 1
                }
            }
        }
        for color in 0..<8 {
            let head = SKSpriteNode(
                texture: NativeArt.projectile(kind: "rapid", color: color, rapidTracerLength: 0))
            head.size = CGSize(width: 24, height: 24)
            head.position = CGPoint(x: Double(index % 8) * 48 + 24, y: -Double(index / 8) * 48 - 24)
            warmup.addChild(head)
            index += 1
        }
        let path = CGMutablePath()
        path.move(to: CGPoint(x: 10, y: 10))
        path.addLine(to: CGPoint(x: 300, y: 10))
        let trail = SKShapeNode(path: path)
        trail.strokeColor = Palette.accent
        trail.lineWidth = 12
        trail.lineCap = .round
        warmup.addChild(trail)
        for (index, kind) in [
            "rapid", "scatter", "shield", "homing", "grenade", "speed", "laser", "cannon", "ghost", "starman",
        ].enumerated() {
            let badge = PowerBadgeNode(kind: kind)
            badge.position = CGPoint(x: index % 8 * 48 + 24, y: 280 - index / 8 * 48)
            badge.update(size: 24, zoom: 1, count: 180, remaining: 15, warning: 3)
            warmup.addChild(badge)
        }
        combatRendererPrepared = view.texture(from: warmup) != nil
        warmup.removeAllChildren()
    }

    override func didMove(to view: SKView) {
        view.isMultipleTouchEnabled = true
        // Upload cached pixels before the player fires; this is asynchronous
        // and never delays the fire input or the first visible projectile.
        if !combatTextures.isEmpty { SKTexture.preload(combatTextures) {} }
        layoutControls()
        previousTime = 0
    }

    override func willMove(from view: SKView) {
        resetControls()
        previousTime = 0
    }

    override func didChangeSize(_ oldSize: CGSize) {
        if previewFrame == nil { cachedRegion = nil }
        layoutControls()
        redrawStaticContent()
    }

    func configureLayout(
        infinity: Bool, landscape: Bool, spectating: Bool = false,
        showsTouchControls: Bool = true, controlBottomInset: CGFloat = 0
    ) {
        let mode: LayoutMode = infinity ? .infinity : .fixed
        let reusePreviewMap = previewFrame != nil && layoutMode == mode
        guard
            layoutMode != mode || self.landscape != landscape
                || self.spectating != spectating || self.showsTouchControls != showsTouchControls
                || self.controlBottomInset != controlBottomInset
        else { return }
        layoutMode = mode
        self.landscape = landscape
        self.spectating = spectating
        self.showsTouchControls = showsTouchControls
        self.controlBottomInset = controlBottomInset
        controls.isHidden = spectating || !showsTouchControls
        if spectating { resetControls() }
        if !reusePreviewMap { cachedRegion = nil }
        layoutControls()
        redrawStaticContent()
    }

    func configureReadiness(label: String, progress: Double, locked: Bool) {
        fireTitle = label
        fireProgress = min(1, max(0, progress))
        let detonate = label == "击毁"
        let color = UIColor(hex: detonate ? 0xffc46b : 0x40d5ff)
        fireButton.strokeColor = color.withAlphaComponent(0.63)
        fireReadyRing.strokeColor = color
        let path = CGMutablePath()
        path.addArc(
            center: .zero, radius: 53.5, startAngle: .pi / 2,
            endAngle: .pi / 2 - CGFloat(fireProgress) * .pi * 2, clockwise: true)
        fireReadyRing.path = path
        fireButton.fillTexture = NativeArt.fireButton(held: input.fire, detonate: detonate)
        fireButton.fillColor = .white
    }

    private var worldViewport: CGRect {
        CGRect(x: 0, y: 0, width: max(1, size.width), height: max(1, size.height))
    }

    private func layoutControls() {
        let fixedPortrait = layoutMode == .fixed && !landscape
        // The complete readiness ring and fully deflected thumb fit above an
        // 8pt bottom inset; controls no longer reserve room for captions.
        let bottom: CGFloat = 63 + controlBottomInset
        let left: CGFloat = fixedPortrait ? 27 : 18
        stickOrigin = CGPoint(x: left + 66, y: bottom)
        fireOrigin = CGPoint(x: size.width - left - (fixedPortrait ? 58.5 : 45.5), y: bottom)
        stickBase.path = CGPath(ellipseIn: CGRect(x: -48, y: -48, width: 96, height: 96), transform: nil)
        stickKnob.path = CGPath(ellipseIn: CGRect(x: -22, y: -22, width: 44, height: 44), transform: nil)
        fireButton.path = CGPath(ellipseIn: CGRect(x: -45.5, y: -45.5, width: 91, height: 91), transform: nil)
        stickBase.fillColor = .white
        stickBase.fillTexture = NativeArt.stickBase()
        stickBase.strokeColor = UIColor(hex: 0x506d80)
        stickKnob.fillColor = .white
        stickKnob.fillTexture = NativeArt.stickKnob()
        stickKnob.strokeColor = UIColor(hex: 0x506d80)
        fireButton.fillColor = .white
        fireButton.fillTexture = NativeArt.fireButton(held: input.fire, detonate: fireTitle == "击毁")
        fireButton.strokeColor = UIColor(hex: 0x40d5ff).withAlphaComponent(0.63)
        stickBase.position = stickOrigin
        if stickTouch == nil { stickKnob.position = stickOrigin }
        fireButton.position = fireOrigin
        fireReadyRing.position = fireOrigin
        fireTrackRing.position = fireOrigin
        // A screen-space label layer keeps names readable even when the map is
        // zoomed out on a small phone or in landscape.
        updateWorldScale()
        configureReadiness(label: fireTitle, progress: fireProgress, locked: false)
    }

    private func updateWorldScale() {
        zoom = min(1.2, max(0.7, min(worldViewport.width, worldViewport.height) / 420))
        if frozenShowcase != nil && !landscape {
            // Keep the authored top and bottom rows, their names and badges
            // visible when a short portrait screen leaves less arena space.
            zoom = min(zoom, max(0.05, worldViewport.height / 632))
        }
        world.setScale(zoom)
    }

    func resetControls() {
        clearMouseAim()
        onControlsReset?()
        aimTouch = nil
        stickTouch = nil
        fireTouch = nil
        fireCrosshair.position = .zero
        inputSources.reset()
        publishInput()
        stickKnob.position = stickOrigin
    }

    private func publishInput() {
        input = inputSources.input
        fireButton.fillTexture = NativeArt.fireButton(held: input.fire, detonate: fireTitle == "击毁")
        fireButton.fillColor = .white
    }

    func setKeyboardInput(_ value: GameInput) {
        guard frozenShowcase == nil else { return }
        if value.forward || value.reverse || value.left || value.right { clearDirectAim() }
        inputSources.keyboard = value
        publishInput()
    }

    func setGamepadInput(_ value: GameInput) {
        guard frozenShowcase == nil, inputSources.gamepad != value else { return }
        if aimTouch == nil,
            value.forward || value.reverse || value.left || value.right || value.stickX != 0
                || value.stickY != 0
        {
            clearDirectAim()
        }
        inputSources.gamepad = value
        publishInput()
    }

    func setMouseFire(_ down: Bool) {
        guard frozenShowcase == nil else { return }
        inputSources.mouseFire = down && NativeInputSettings.shared.mouseFire
        publishInput()
    }
    func clearMouseAim() {
        let target = mouseTarget ?? self
        mousePointer = nil
        mouseTarget = nil
        if target.inputSources.mouseAim != nil {
            target.inputSources.mouseAim = nil
            target.publishInput()
        }
    }

    /// Pointer coordinates belong to the view under the pointer. In Infinity,
    /// the second camera accepts P2's pointer; fixed rooms share one camera.
    @discardableResult func updateMouseAim(at point: CGPoint, target: GameScene) -> Bool {
        guard frozenShowcase == nil, target.frozenShowcase == nil, worldViewport.contains(point), !spectating,
            layoutMode == .fixed || target === self
        else { return false }
        let id = target === self ? currentLocalID : secondaryPilotID
        guard let id, tankScreenPositions[id] != nil else { return false }
        if !NativeInputSettings.shared.mouseAim {
            clearMouseAim()
        } else {
            if mouseTarget !== target { clearMouseAim() }
            let resumed = target.inputSources.resumeMouseAim(directTouchActive: target.aimTouch != nil)
            mousePointer = convertPoint(toView: point)
            mouseTarget = target
            refreshMouseAim()
            if resumed { target.publishInput() }
        }
        return true
    }

    private func refreshMouseAim() {
        guard let mousePointer, let target = mouseTarget else { return }
        let point = convertPoint(fromView: mousePointer)
        guard NativeInputSettings.shared.mouseAim, worldViewport.contains(point), !spectating,
            frozenShowcase == nil, target.frozenShowcase == nil
        else {
            clearMouseAim()
            return
        }
        let id = target === self ? currentLocalID : secondaryPilotID
        let aim = id.flatMap { tankScreenPositions[$0] }.flatMap { tank -> BeamPoint? in
            let dx = Double(point.x - tank.x)
            let dy = Double(tank.y - point.y)
            let distance = hypot(dx, dy)
            return distance >= 2 ? BeamPoint(x: dx / distance, y: dy / distance) : nil
        }
        if target.inputSources.mouseAim != aim {
            target.inputSources.mouseAim = aim
            target.publishInput()
        }
    }

    func resetWorld() {
        previewFrame = nil
        resetControls()
        cancelMapPrefetch()
        hasCamera = false
        cachedRegion = nil
        fixedWallCount = -1
        fixedWorld = nil
        fixedGeometry = nil
        renderGeometry = nil
        frozenShowcase = nil
        tankScreenPositions.removeAll()
        renderGeneration = nil
        guideKey = ""
        aimingGuide.path = nil
        lastLocalSpawn = -1
        lastLocalHP = 0
        currentLocalID = -1
        deathNotices.forEach { $0.isHidden = true }
        previousTime = 0
        tanks.values.forEach { recycleTank($0) }
        for node in bullets.values { recycleProjectile(node) }
        for trail in projectileTrails.values {
            trail.path = nil
            trail.isHidden = true
        }
        pickups.values.forEach { $0.removeFromParent() }
        tanks.removeAll()
        bullets.removeAll()
        pickups.removeAll()
        objectiveLayer.removeAllChildren()
        objectiveState = nil
        objectivePaint.removeAll()
        clearEffects()
        seenEffects.removeAll()
        effectOrder.removeAll()
    }

    func resetFrameClock() { previousTime = 0 }

    override func update(_ currentTime: TimeInterval) {
        let elapsed = previousTime > 0 ? max(0, currentTime - previousTime) : 1 / 120
        frameDelta = min(0.05, elapsed)
        previousTime = currentTime
        // The session measures the actual callback rate and separately bounds
        // simulation catch-up. A hitch must not inflate its reported FPS.
        onFrame?(elapsed)
    }

    func displayShowcase(_ fixture: ShowcaseScene) {
        display(snapshot: fixture.snapshot, localID: fixture.localID, maze: fixture.maze, showcase: fixture)
        if let tank = fixture.snapshot.tanks.first(where: { $0.id == fixture.localID }) {
            let readiness = PilotReadout(
                tank: tank, snapshot: fixture.snapshot, infinity: true, online: false)
            configureReadiness(
                label: readiness.fireLabel, progress: readiness.progress, locked: readiness.locked)
        }
    }

    func displayPreview(snapshot: ArenaSnapshot, localID: Int, maze: InfiniteMaze) {
        display(snapshot: snapshot, localID: localID, maze: maze)
        previewFrame = (snapshot, localID, maze)
    }

    private func redrawStaticContent() {
        if let frozenShowcase {
            displayShowcase(frozenShowcase)
        } else if let previewFrame {
            displayPreview(
                snapshot: previewFrame.snapshot, localID: previewFrame.localID, maze: previewFrame.maze)
        }
    }

    func display(
        snapshot: ArenaSnapshot, localID: Int, secondaryLocalID: Int? = nil, primaryLocalID: Int? = nil,
        maze: InfiniteMaze?, fixedWalls: [MazeWall] = [], showcase: ShowcaseScene? = nil
    ) {
        previewFrame = nil
        let changedScene =
            (frozenShowcase != nil || showcase != nil)
            && (frozenShowcase?.seed != showcase?.seed
                || frozenShowcase?.timeMilliseconds != showcase?.timeMilliseconds
                || frozenShowcase?.snapshot != showcase?.snapshot)
        if changedScene { resetWorld() }
        frozenShowcase = showcase
        if showcase != nil || changedScene { updateWorldScale() }
        secondaryPilotID = secondaryLocalID
        let visualTime = showcase?.time ?? CACurrentMediaTime()
        let profiled = profilesRendering
        let started = profiled ? CACurrentMediaTime() : 0
        let texturesBefore = profiled ? NativeArt.textureCreationCount : 0
        var checkpoint = started
        var metrics = RenderMetrics()
        if profiled {
            frameProjectileCreations = 0
            frameEffectCreations = 0
            frameMapRebuilds = 0
            frameMapRasterSeconds = 0
            frameMapInstallSeconds = 0
        }
        func elapsed() -> Double {
            guard profiled else { return 0 }
            let now = CACurrentMediaTime()
            let duration = now - checkpoint
            checkpoint = now
            return duration
        }
        defer {
            if profiled {
                metrics.totalSeconds = CACurrentMediaTime() - started
                metrics.textureCreations = NativeArt.textureCreationCount - texturesBefore
                metrics.bullets = bullets.count
                metrics.effects = effectLayer.children.count
                metrics.projectileCreations = frameProjectileCreations
                metrics.effectCreations = frameEffectCreations
                metrics.mapRebuilds = frameMapRebuilds
                metrics.mapRasterSeconds = frameMapRasterSeconds
                metrics.mapInstallSeconds = frameMapInstallSeconds
                renderMetrics = metrics
            }
        }
        currentLocalID = localID
        if layoutMode == .fixed, let previous = renderGeneration, previous != snapshot.generation {
            cachedRegion = nil
            guideKey = ""
            objectiveState = nil
            objectiveCarriers = ""
            seenEffects.removeAll()
            effectOrder.removeAll()
            clearEffects()
        }
        renderGeneration = snapshot.generation
        if let world = snapshot.world, world != fixedWorld {
            fixedWorld = world
            fixedGeometry = InfiniteMaze(world: world)
            cachedRegion = nil
        }
        if layoutMode == .fixed, let fixed = fixedWorld {
            let reserve: CGFloat = landscape && !spectating && showsTouchControls ? 252 : 0
            zoom = max(
                0.05,
                min(
                    (worldViewport.width - reserve - 12) / fixed.width,
                    (worldViewport.height - 12) / fixed.height))
            world.setScale(zoom)
            cameraPoint = CGPoint(x: fixed.width / 2, y: fixed.height / 2)
            hasCamera = true
        }
        let focus: ArenaTank?
        if snapshot.spectating {
            focus = snapshot.tanks.first { $0.id == snapshot.following && $0.id > 0 }
        } else {
            focus = snapshot.tanks.first { $0.id == localID } ?? snapshot.tanks.first
        }
        if let focus {
            let target = CGPoint(x: focus.x, y: focus.y)
            if layoutMode == .infinity {
                cameraPoint = target
                hasCamera = true
            }
            if focus.id == localID {
                if focus.hp == 0 && lastLocalHP > 0 { impact.impactOccurred(intensity: 0.7) }
                lastLocalHP = focus.hp
                lastLocalSpawn = focus.spawnSerial
            }
        } else if snapshot.spectating && layoutMode == .infinity && !hasCamera {
            cameraPoint = .zero
            hasCamera = true
        }
        world.position = CGPoint(
            x: worldViewport.midX - cameraPoint.x * zoom,
            y: worldViewport.midY + cameraPoint.y * zoom)
        aimTankPosition = focus.flatMap {
            $0.id == localID && $0.hp > 0
                ? CGPoint(x: world.position.x + $0.x * zoom, y: world.position.y - $0.y * zoom) : nil
        }
        tankScreenPositions = Dictionary(
            uniqueKeysWithValues: snapshot.tanks.filter { $0.hp > 0 }.map {
                ($0.id, CGPoint(x: world.position.x + $0.x * zoom, y: world.position.y - $0.y * zoom))
            })
        refreshMouseAim()
        renderGeometry = maze ?? fixedGeometry
        let visible = visibleWorldBounds
        updateMap(maze: maze, fixedWalls: fixedWalls, visible: visible)
        metrics.mapSeconds = elapsed()
        synchronizeTanks(
            snapshot.tanks, localID: localID, secondaryLocalID: secondaryLocalID,
            primaryLocalID: primaryLocalID, visible: visible)
        metrics.tankSeconds = elapsed()
        updateGuide(
            tank: snapshot.tanks.first { $0.id == localID }, geometry: maze ?? fixedGeometry,
            snapshot: snapshot)
        metrics.guideSeconds = elapsed()
        synchronizeObjectives(snapshot.objectives, tanks: snapshot.tanks)
        metrics.objectiveSeconds = elapsed()
        synchronizeBullets(snapshot.bullets, visible: visible, time: visualTime)
        metrics.bulletSeconds = elapsed()
        updateMissileWarnings(snapshot: snapshot, localID: localID)
        metrics.warningSeconds = elapsed()
        synchronizePickups(snapshot.pickups, time: visualTime)
        metrics.pickupSeconds = elapsed()
        let effectTime = visualTime
        for index in liveEffects.indices.reversed() where !liveEffects[index].animate(at: effectTime) {
            let node = liveEffects.remove(at: index)
            node.removeFromParent()
            if effectPool.count < 32 { effectPool.append(node) }
        }
        for effect in snapshot.effects where !seenEffects.contains(effect.id) {
            seenEffects.insert(effect.id)
            effectOrder.append(effect.id)
            showEffect(effect, time: effectTime, visible: visible)
        }
        if effectOrder.count > 512 {
            for id in effectOrder.prefix(effectOrder.count - 512) { seenEffects.remove(id) }
            effectOrder.removeFirst(effectOrder.count - 512)
        }
        metrics.effectSeconds = elapsed()
        synchronizeDeathNotices(
            snapshot, localID: localID, secondaryLocalID: secondaryLocalID, primaryLocalID: primaryLocalID)
    }

    private func synchronizeDeathNotices(
        _ snapshot: ArenaSnapshot, localID: Int, secondaryLocalID: Int?, primaryLocalID: Int?
    ) {
        let visible =
            showsTankIdentities && frozenShowcase == nil && !spectating
            && (!snapshot.spectating || primaryLocalID != nil)
            && !["menu", "lobby", "waiting"].contains(snapshot.phase)
        let paired = layoutMode == .fixed && secondaryLocalID != nil && secondaryLocalID != localID
        let fontSize = CGFloat(
            ArenaTypography.labelSize(zoom: Double(zoom), infinity: layoutMode == .infinity))
        let maxWidth = min(280, worldViewport.width * (paired ? 0.42 : 0.8))
        for (index, node) in deathNotices.enumerated() {
            let id = index == 0 ? localID : paired ? secondaryLocalID : nil
            let tank = visible ? id.flatMap { id in snapshot.tanks.first { $0.id == id } } : nil
            node.update(DeathNotice(tank: tank), fontSize: fontSize, maximumWidth: maxWidth)
            let fraction: CGFloat = paired ? (index == 0 ? 0.25 : 0.75) : 0.5
            node.position = CGPoint(
                x: worldViewport.minX + worldViewport.width * fraction,
                y: worldViewport.minY + worldViewport.height * (layoutMode == .infinity ? 0.58 : 0.6))
        }
    }

    private func updateGuide(tank: ArenaTank?, geometry: InfiniteMaze?, snapshot: ArenaSnapshot) {
        guard let tank, tank.hp > 0, let geometry,
            layoutMode == .fixed || tank.power == "laser"
        else {
            aimingGuide.path = nil
            guideKey = ""
            return
        }
        let key =
            "\(tank.x):\(tank.y):\(tank.angle):\(tank.power):\(layoutMode)"
            + (layoutMode == .fixed
                ? snapshot.tanks.map { "\($0.id):\($0.x):\($0.y):\($0.hp)" }.joined() : "")
        guard key != guideKey else { return }
        guideKey = key
        var points: [BeamPoint]
        let radius =
            tank.power == "laser"
            ? 3.0
            : tank.power == "cannon"
                ? 14
                : tank.power == "grenade"
                    ? 6 : tank.power == "homing" ? 5 : tank.power == "rapid" ? 3.5 / 3 : 3.5
        if tank.power == "laser" {
            points = geometry.laserGuide(
                x: tank.x, y: tank.y, angle: tank.angle,
                range: layoutMode == .fixed
                    ? 4 * ((fixedWorld?.width ?? 756) + (fixedWorld?.height ?? 588)) : 36 * 84)
        } else {
            points = geometry.projectileGuide(
                x: tank.x, y: tank.y, angle: tank.angle, kind: tank.power,
                range: 112, radius: radius, maxSegments: tank.power == "cannon" ? 32 : 2)
        }
        if layoutMode == .fixed && tank.power != "cannon" && tank.power != "laser" {
            var clipped: [BeamPoint] = []
            if let first = points.first { clipped.append(first) }
            for (first, last) in zip(points, points.dropFirst()) {
                let dx = last.x - first.x
                let dy = last.y - first.y
                let length = dx * dx + dy * dy
                var nearest = 1.0
                if length > 0 {
                    for other in snapshot.tanks
                    where other.id != tank.id && other.hp > 0 && other.invulnerable <= 0
                        && (snapshot.rules?.friendlyFire == true || tank.team == 0 || other.team != tank.team)
                    {
                        let px = first.x - other.x
                        let py = first.y - other.y
                        let dot = px * dx + py * dy
                        let c = px * px + py * py - pow(17 + radius, 2)
                        let discriminant = dot * dot - length * c
                        if c <= 0 {
                            nearest = 0
                        } else if dot < 0 && discriminant >= 0 {
                            let at = (-dot - sqrt(discriminant)) / length
                            if at >= 0 && at < nearest { nearest = at }
                        }
                    }
                }
                clipped.append(BeamPoint(x: first.x + dx * nearest, y: first.y + dy * nearest))
                if nearest < 1 { break }
            }
            points = clipped
        }
        guard let first = points.first, points.count > 1 else {
            aimingGuide.path = nil
            return
        }
        let path = CGMutablePath()
        path.move(to: CGPoint(x: first.x, y: -first.y))
        for point in points.dropFirst() { path.addLine(to: CGPoint(x: point.x, y: -point.y)) }
        aimingGuide.path = path.copy(dashingWithPhase: 0, lengths: [3, 7])
        aimingGuide.strokeColor =
            tank.power == "laser" && layoutMode == .infinity
            ? Palette.power("laser") : Palette.tank(tank.colorIndex)
        aimingGuide.alpha = tank.power == "laser" ? 0.48 : 0.28
    }

    private var visibleWorldBounds: CGRect {
        CGRect(
            x: cameraPoint.x - worldViewport.width / (2 * zoom),
            y: cameraPoint.y - worldViewport.height / (2 * zoom),
            width: worldViewport.width / zoom, height: worldViewport.height / zoom)
    }

    private func redrawWalls(_ items: [MazeWall], in region: CGRect) {
        if profilesRendering { frameMapRebuilds += 1 }
        mapImage.texture = NativeArt.map(walls: items, region: region, fixed: layoutMode == .fixed)
        mapImage.size = region.size
        mapImage.position = CGPoint(x: region.midX, y: -region.midY)
    }

    private func updateMap(maze: InfiniteMaze?, fixedWalls: [MazeWall], visible: CGRect) {
        if cachedRegion == nil || fixedWalls.count != fixedWallCount
            || layoutMode == .infinity && !cachedRegion!.contains(visible)
        {
            // A fresh world, rotation, or teleport needs immediate coverage.
            // Bootstrap only the visible area plus a short safety margin;
            // scrolling replacements are larger and never rasterize on main.
            cancelMapPrefetch()
            let region =
                layoutMode == .fixed && fixedWorld != nil
                ? CGRect(x: 0, y: 0, width: fixedWorld!.width, height: fixedWorld!.height)
                : visible.insetBy(dx: -96, dy: -96)
            let items =
                maze?.walls(x0: region.minX, y0: region.minY, x1: region.maxX, y1: region.maxY) ?? fixedWalls
            redrawWalls(items, in: region)
            cachedRegion = region
            fixedWallCount = fixedWalls.count
        }
        if let ready = preparedMap, ready.raster.request == mapRequest {
            let began = CACurrentMediaTime()
            mapImage.texture = ready.texture
            mapImage.size = ready.raster.region.size
            mapImage.position = CGPoint(x: ready.raster.region.midX, y: -ready.raster.region.midY)
            cachedRegion = ready.raster.region
            preparedMap = nil
            mapRasterTask = nil
            if profilesRendering { frameMapInstallSeconds += CACurrentMediaTime() - began }
        }
        if let raster = rasterizedMap, raster.request == mapRequest {
            rasterizedMap = nil
            let began = CACurrentMediaTime()
            let texture = SKTexture(image: raster.image)
            texture.filteringMode = .linear
            preloadingMap = (texture, raster)
            if profilesRendering {
                frameMapRasterSeconds = raster.seconds
                frameMapInstallSeconds += CACurrentMediaTime() - began
            }
            // Upload/decode before replacing the displayed texture. The old
            // map still covers the camera throughout both asynchronous stages.
            let request = raster.request
            texture.preload { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self, self.mapRequest == request, let ready = self.preloadingMap,
                        ready.raster.request == request
                    else { return }
                    self.preparedMap = ready
                    self.preloadingMap = nil
                }
            }
        }
        guard layoutMode == .infinity, mapRasterTask == nil, let region = cachedRegion,
            !region.insetBy(dx: 192, dy: 192).contains(visible), let maze
        else { return }
        let next = visible.insetBy(dx: -384, dy: -384)
        let items = maze.walls(x0: next.minX, y0: next.minY, x1: next.maxX, y1: next.maxY)
        let request = mapRequest
        if profilesRendering { frameMapRebuilds += 1 }
        let work = Task.detached(priority: .userInitiated) {
            let began = CACurrentMediaTime()
            let image = MapRasterizer.image(walls: items, region: next, fixed: false)
            return RasterizedMap(
                image: image, region: next, request: request, seconds: CACurrentMediaTime() - began)
        }
        mapRasterTask = Task { @MainActor [weak self] in
            let result = await work.value
            guard !Task.isCancelled, let self, self.mapRequest == result.request else { return }
            self.rasterizedMap = result
        }
    }

    private func cancelMapPrefetch() {
        mapRequest &+= 1
        mapRasterTask?.cancel()
        mapRasterTask = nil
        rasterizedMap = nil
        preloadingMap = nil
        preparedMap = nil
    }

    private func synchronizeTanks(
        _ items: [ArenaTank], localID: Int, secondaryLocalID: Int?, primaryLocalID: Int?, visible: CGRect
    ) {
        let liveIDs = Set(items.map(\.id))
        for id in Array(tanks.keys) where !liveIDs.contains(id) {
            if let node = tanks.removeValue(forKey: id) { recycleTank(node) }
        }
        var labels: [ScreenLabelLayout.Label] = []
        for tank in items {
            let node: TankNode
            if let existing = tanks[tank.id] {
                node = existing
            } else {
                node = tankPool.popLast() ?? TankNode()
                tanks[tank.id] = node
                tankLayer.addChild(node)
                labelLayer.addChild(node.identity)
            }
            node.position = CGPoint(x: tank.x, y: -tank.y)
            let recoil = tank.id == localID ? localFireRecoil?(tank) ?? tank.recoil : tank.recoil
            let localSeat = tank.id == (primaryLocalID ?? localID) ? 1 : tank.id == secondaryLocalID ? 2 : nil
            let retraction = MuzzlePresentation.retraction(tank: tank, maze: renderGeometry, recoil: recoil)
            node.update(
                tank, localSeat: localSeat, zoom: zoom, infinity: layoutMode == .infinity,
                retraction: retraction, showWreck: frozenShowcase != nil)
            if tank.id == localID && ProcessInfo.processInfo.arguments.contains("--probe-muzzle-device") {
                muzzleDeviceProbeValue =
                    "x=\(tank.x),y=\(tank.y),angle=\(tank.angle),tip=\(30-retraction),barrelHidden=\(retraction>=21 ? 1 : 0),ghost=\(tank.ghostTime),serial=\(tank.spawnSerial),fireX=\(fireOrigin.x),fireY=\(fireOrigin.y),stickX=\(stickOrigin.x),stickY=\(stickOrigin.y)"
            }
            if tank.id == localID, emptyFireProbe {
                minimumProbeBarrelX = min(minimumProbeBarrelX, node.barrelOffset)
            }
            let screen = CGPoint(
                x: world.position.x + CGFloat(tank.x) * zoom,
                y: world.position.y - CGFloat(tank.y) * zoom)
            node.identity.isHidden =
                !showsTankIdentities || (tank.hp <= 0 && frozenShowcase == nil)
                || !visible.contains(CGPoint(x: tank.x, y: tank.y))
            let halfWidth = node.identityWidth / 2
            node.identity.position = CGPoint(
                x: min(max(screen.x, halfWidth + 5), max(halfWidth + 5, size.width - halfWidth - 5)),
                y: min(worldViewport.maxY - 6 - node.identityHeight, screen.y + 32 * zoom))
            if !node.identity.isHidden {
                labels.append(
                    .init(
                        id: tank.id,
                        frame: CGRect(
                            x: node.identity.position.x - halfWidth,
                            y: node.identity.position.y, width: node.identityWidth,
                            height: node.identityHeight), local: localSeat != nil))
            }
        }
        let viewport = worldViewport.insetBy(dx: 5, dy: 6)
        for (id, frame) in ScreenLabelLayout.place(labels, in: viewport) {
            tanks[id]?.identity.position = CGPoint(x: frame.midX, y: frame.minY)
        }
    }

    private func recycleTank(_ node: TankNode) {
        node.removeFromParent()
        node.identity.removeFromParent()
        if tankPool.count < 32 { tankPool.append(node) }
    }

    private func synchronizeBullets(_ items: [ArenaBullet], visible: CGRect, time: Double) {
        projectileFrame &+= 1
        // Keep enough history outside the viewport for the longest seven-step
        // trail to enter smoothly. Simulation retains every offscreen bullet.
        let padded = visible.insetBy(dx: -160, dy: -160)
        var paths: [ProjectileStyle: CGMutablePath] = [:]
        for bullet in items {
            guard padded.contains(CGPoint(x: bullet.x, y: bullet.y)) else { continue }
            let style = ProjectileStyle(bullet)
            let node: ProjectileNode
            if let existing = bullets[bullet.id], existing.style == style {
                node = existing
            } else {
                if let previous = bullets.removeValue(forKey: bullet.id) { recycleProjectile(previous) }
                if let pooled = projectilePool[style]?.popLast() {
                    pooledProjectileCount -= 1
                    node = pooled
                    node.resetForReuse()
                } else {
                    node = ProjectileNode(style: style)
                    if profilesRendering { frameProjectileCreations += 1 }
                }
                bullets[bullet.id] = node
                bulletLayer.addChild(node)
            }
            node.lastSeenFrame = projectileFrame
            node.update(bullet, time: time, geometry: renderGeometry)
            if style.kind != "rapid" {
                let path: CGMutablePath
                if let existing = paths[style] {
                    path = existing
                } else {
                    path = CGMutablePath()
                    paths[style] = path
                }
                if let frozen = frozenShowcase?.projectiles.first(where: { $0.id == bullet.id }),
                    let first = frozen.trail.first
                {
                    path.move(to: CGPoint(x: first.x, y: -first.y))
                    for point in frozen.trail.dropFirst() {
                        path.addLine(to: CGPoint(x: point.x, y: -point.y))
                    }
                    path.addLine(to: CGPoint(x: bullet.x, y: -bullet.y))
                } else {
                    node.appendTrail(to: path)
                }
            }
        }
        projectileRemovalIDs.removeAll(keepingCapacity: true)
        for (id, node) in bullets where node.lastSeenFrame != projectileFrame {
            projectileRemovalIDs.append(id)
        }
        for id in projectileRemovalIDs {
            if let node = bullets.removeValue(forKey: id) { recycleProjectile(node) }
        }
        for (style, trail) in projectileTrails where paths[style] == nil { trail.isHidden = true }
        for (style, path) in paths {
            let trail = trailNode(style)
            trail.path = path
            trail.isHidden = false
        }
    }

    private func trailNode(_ style: ProjectileStyle) -> SKShapeNode {
        let alpha: CGFloat = frozenShowcase != nil && style.kind == "cannon" ? 0.32 : 0.16
        if let existing = projectileTrails[style] {
            if abs(existing.strokeColor.cgColor.alpha - alpha) > 0.001 {
                existing.strokeColor = Palette.tank(style.colorIndex).withAlphaComponent(alpha)
            }
            return existing
        }
        let trail = SKShapeNode()
        trail.strokeColor = Palette.tank(style.colorIndex).withAlphaComponent(alpha)
        trail.lineWidth = style.kind == "cannon" ? 12 : style.kind == "homing" ? 4 : 3
        trail.lineCap = .round
        trail.zPosition = -1
        trail.isHidden = true
        projectileTrails[style] = trail
        bulletLayer.addChild(trail)
        return trail
    }

    private func recycleProjectile(_ node: ProjectileNode) {
        node.removeFromParent()
        guard pooledProjectileCount < 512 else { return }
        projectilePool[node.style, default: []].append(node)
        pooledProjectileCount += 1
    }

    private func synchronizePickups(_ items: [ArenaPickup], time: Double) {
        let liveIDs = Set(items.map(\.id))
        for id in Array(pickups.keys) where !liveIDs.contains(id) {
            pickups.removeValue(forKey: id)?.removeFromParent()
        }
        for pickup in items {
            let node: PickupNode
            if let existing = pickups[pickup.id], existing.kind == pickup.type {
                node = existing
            } else {
                pickups[pickup.id]?.removeFromParent()
                node = PickupNode(kind: pickup.type)
                pickups[pickup.id] = node
                pickupLayer.addChild(node)
            }
            node.position = CGPoint(x: pickup.x, y: -pickup.y)
            node.update(life: pickup.life, time: time)
        }
    }

    private func updateMissileWarnings(snapshot: ArenaSnapshot, localID: Int) {
        for warning in missileWarnings.values { warning.path = nil }
        guard let tank = snapshot.tanks.first(where: { $0.id == localID }), tank.hp > 0,
            snapshot.phase == "playing", snapshot.result == nil
        else { return }
        var paths: [String: CGMutablePath] = [:]
        let incoming = snapshot.bullets.filter {
            ($0.kind == "homing" || $0.kind == "grenade") && $0.target == localID && $0.owner != localID
        }
        for bullet in incoming.prefix(3) {
            let path = paths[bullet.kind] ?? CGMutablePath()
            paths[bullet.kind] = path
            let angle = atan2(bullet.y - tank.y, bullet.x - tank.x)
            let cs = cos(angle)
            let sn = sin(angle)
            for (index, local) in [CGPoint(x: 41, y: -6), CGPoint(x: 35, y: 0), CGPoint(x: 41, y: 6)]
                .enumerated()
            {
                let x = tank.x + Double(local.x) * cs - Double(local.y) * sn
                let y = tank.y + Double(local.x) * sn + Double(local.y) * cs
                if index == 0 {
                    path.move(to: CGPoint(x: x, y: -y))
                } else {
                    path.addLine(to: CGPoint(x: x, y: -y))
                }
            }
        }
        for (kind, path) in paths { missileWarnings[kind]?.path = path }
    }

    private func synchronizeObjectives(_ objectives: ArenaObjectives?, tanks: [ArenaTank]) {
        var teamPaint: [Int: Int] = [:]
        for tank in tanks where tank.team > 0 { teamPaint[tank.team] = tank.colorIndex }
        let carries =
            objectives?.flags.compactMap { flag in
                tanks.first { $0.id == flag.carrier }.map { "\($0.id):\($0.x):\($0.y)" }
            }.joined() ?? ""
        guard objectives != objectiveState || teamPaint != objectivePaint || carries != objectiveCarriers
        else { return }
        objectiveState = objectives
        objectivePaint = teamPaint
        objectiveCarriers = carries
        objectiveLayer.removeAllChildren()
        guard let objectives, !objectives.suddenDeath else { return }
        func teamColor(_ team: Int) -> UIColor { Palette.tank(teamPaint[team] ?? max(0, team - 1)) }
        if objectives.mode == "koth" {
            let owner = objectives.owner
            let ownerColor =
                owner > 0
                ? teamColor(owner)
                : owner < 0
                    ? Palette.tank(tanks.first { $0.id == -owner - 1 }?.colorIndex ?? 0)
                    : UIColor(hex: 0xe7eadd)
            let color = objectives.contested ? Palette.tank(1) : ownerColor
            let hill = SKShapeNode(circleOfRadius: max(1, objectives.radius))
            hill.position = CGPoint(x: objectives.hillX, y: -objectives.hillY)
            hill.fillColor = color.withAlphaComponent(0.168)
            hill.strokeColor = color
            hill.lineWidth = 2
            objectiveLayer.addChild(hill)
            let label = SKLabelNode(fontNamed: "Menlo-Bold")
            label.text = objectives.contested ? "争夺中" : "据点"
            label.fontSize = max(10, 10 / zoom)
            label.fontColor = color
            label.verticalAlignmentMode = .center
            hill.addChild(label)
            if objectives.hold > 0 {
                let path = CGMutablePath()
                path.addArc(
                    center: .zero, radius: objectives.radius + 4,
                    startAngle: .pi / 2, endAngle: .pi / 2 - 2 * .pi * min(1, objectives.hold),
                    clockwise: true)
                let progress = SKShapeNode(path: path)
                progress.strokeColor = color
                progress.lineWidth = 4
                hill.addChild(progress)
            }
        }
        for flag in objectives.flags {
            let color = teamColor(flag.team)
            let base = SKShapeNode()
            base.path = CGPath(ellipseIn: CGRect(x: -32, y: -32, width: 64, height: 64), transform: nil).copy(
                dashingWithPhase: 0, lengths: [5, 4])
            base.position = CGPoint(x: flag.homeX, y: -flag.homeY)
            base.fillColor = color.withAlphaComponent(0.157)
            base.strokeColor = color
            base.lineWidth = 3
            objectiveLayer.addChild(base)
            let carrier = tanks.first { $0.id == flag.carrier }
            let ax = carrier?.x ?? flag.x
            let ay = carrier?.y ?? flag.y
            let scale = max(1.35, 1 / zoom)
            let width = fixedWorld?.width ?? 2000
            let height = fixedWorld?.height ?? 2000
            let x = min(max(ax, 40 * scale), max(40 * scale, width - 40 * scale))
            let y = min(
                max(ay - (carrier != nil ? 44 : 12) * scale, 26 * scale), max(26 * scale, height - 36 * scale)
            )
            let tether = CGMutablePath()
            tether.addEllipse(in: CGRect(x: ax - 24, y: -ay - 24, width: 48, height: 48))
            tether.move(to: CGPoint(x: ax, y: -ay))
            tether.addLine(to: CGPoint(x: x, y: -y - 12 * scale))
            let line = SKShapeNode(path: tether)
            line.strokeColor = color.withAlphaComponent(0.8)
            line.lineWidth = 2 / zoom
            objectiveLayer.addChild(line)
            let marker = SKSpriteNode(
                texture: NativeArt.flag(team: flag.team, color: teamPaint[flag.team] ?? max(0, flag.team - 1))
            )
            marker.size = CGSize(width: 46 * scale, height: 48 * scale)
            marker.position = CGPoint(x: x, y: -y)
            objectiveLayer.addChild(marker)
        }
    }

    private func clearEffects() {
        for node in liveEffects {
            node.removeFromParent()
            if effectPool.count < 32 { effectPool.append(node) }
        }
        liveEffects.removeAll(keepingCapacity: true)
    }

    private func showEffect(_ effect: ArenaEffect, time: Double, visible: CGRect) {
        guard !effect.kind.hasPrefix("shot"),
            ["laser", "pickup", "shield", "hit", "blast", "impact"].contains(effect.kind)
        else { return }
        let padded = visible.insetBy(dx: -260, dy: -260)
        if effect.kind == "laser" {
            guard effect.points.count > 1 else { return }
            var x0 = effect.points[0].x
            var x1 = x0
            var y0 = effect.points[0].y
            var y1 = y0
            for point in effect.points.dropFirst() {
                x0 = min(x0, point.x)
                x1 = max(x1, point.x)
                y0 = min(y0, point.y)
                y1 = max(y1, point.y)
            }
            let bounds = CGRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0)
            guard padded.intersects(bounds.insetBy(dx: -14, dy: -14)) else { return }
        } else if !padded.contains(CGPoint(x: effect.x, y: effect.y)) {
            return
        }
        let node: TransientEffectNode
        // The browser keeps the newest 32 effects. Reusing its oldest visual
        // preserves that budget while never touching authoritative events.
        if liveEffects.count >= 32 {
            node = liveEffects.removeFirst()
        } else if let pooled = effectPool.popLast() {
            node = pooled
        } else {
            node = TransientEffectNode()
            if profilesRendering { frameEffectCreations += 1 }
        }
        let history = frozenShowcase?.effects.first { $0.id == effect.id }
        node.configure(
            effect, geometry: renderGeometry, infinity: layoutMode == .infinity,
            time: time - (history?.ageMilliseconds ?? 0) / 1000, outline: history?.outline)
        if history != nil { _ = node.animate(at: time) }
        if node.parent == nil { effectLayer.addChild(node) }
        liveEffects.append(node)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard frozenShowcase == nil, !spectating, showsTouchControls else { return }
        for touch in touches where touch.type != .indirectPointer {
            let location = touch.location(in: self)
            let overlaidControl =
                hypot(location.x - stickOrigin.x, location.y - stickOrigin.y) <= 51
                || showsFireControl && hypot(location.x - fireOrigin.x, location.y - fireOrigin.y) <= 56
            if !overlaidControl && aimTouch == nil && updateDirectAim(location, nearOnly: true) {
                aimTouch = touch
            } else if stickTouch == nil && location.x < size.width / 2 && location.y < size.height * 0.75 {
                stickTouch = touch
                updateStick(location)
            } else if showsFireControl && fireTouch == nil && location.x >= size.width / 2
                && location.y < max(210, size.height * 0.38)
            {
                fireTouch = touch
                updateFireAim(location)
                setFireSource(.touch, down: true)
                impact.prepare()
            }
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches {
            if touch === aimTouch {
                _ = updateDirectAim(touch.location(in: self))
            } else if touch === stickTouch {
                updateStick(touch.location(in: self))
            } else if touch === fireTouch {
                updateFireAim(touch.location(in: self))
                publishInput()
            }
        }
    }

    private func updateFireAim(_ point: CGPoint) {
        let dx = Double(point.x - fireOrigin.x)
        let dy = Double(fireOrigin.y - point.y)
        let distance = hypot(dx, dy)
        guard distance.isFinite, distance >= 8 else { return }
        inputSources.fireAim = BeamPoint(x: dx / distance, y: dy / distance)
        let scale = min(1, 24 / distance)
        fireCrosshair.position = CGPoint(x: dx * scale, y: -dy * scale)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { endTouches(touches) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        if touches.contains(where: { $0 === aimTouch }) { clearDirectAim() }
        endTouches(touches, cancelled: true)
    }

    private func endTouches(_ touches: Set<UITouch>, cancelled: Bool = false) {
        for touch in touches {
            if touch === aimTouch { aimTouch = nil }
            if touch === stickTouch {
                stickTouch = nil
                if !inputSources.touch.snapAim {
                    inputSources.touch.stickX = 0
                    inputSources.touch.stickY = 0
                }
                stickKnob.position = stickOrigin
            }
            if touch === fireTouch {
                if cancelled { inputSources.fireAim = nil }
                fireTouch = nil
                fireCrosshair.position = .zero
                setFireSource(.touch, down: false)
            }
        }
        publishInput()
    }

    func clearDirectAim() {
        aimTouch = nil
        if inputSources.touch.snapAim {
            inputSources.touch.stickX = 0
            inputSources.touch.stickY = 0
            inputSources.touch.aimOnly = false
            inputSources.touch.snapAim = false
            publishInput()
        }
    }

    private func updateDirectAim(_ point: CGPoint, nearOnly: Bool = false) -> Bool {
        guard let tank = aimTankPosition, worldViewport.contains(point) else { return false }
        let dx = Double(point.x - tank.x)
        let dy = Double(tank.y - point.y)
        let distance = hypot(dx, dy)
        guard distance >= 2, !nearOnly || distance <= max(64, 51 * Double(zoom)) else { return false }
        inputSources.fireAim = nil
        inputSources.touch.stickX = dx / distance
        inputSources.touch.stickY = dy / distance
        inputSources.touch.aimOnly = true
        inputSources.touch.snapAim = true
        stickKnob.position = stickOrigin
        publishInput()
        return true
    }

    private func updateStick(_ point: CGPoint) {
        aimTouch = nil
        inputSources.touch.snapAim = false
        let dx = point.x - stickOrigin.x
        let dy = point.y - stickOrigin.y
        let reach: CGFloat = 29
        let divisor = max(reach, hypot(dx, dy))
        inputSources.touch.stickX = Double(dx / divisor)
        inputSources.touch.stickY = Double(-dy / divisor)
        inputSources.touch.touchAim = true
        inputSources.touch.aimOnly = false
        stickKnob.position = CGPoint(
            x: stickOrigin.x + dx * reach / divisor, y: stickOrigin.y + dy * reach / divisor)
        publishInput()
    }

    func setKeyboardFire(_ down: Bool) { setFireSource(.keyboard, down: down) }

    private func setFireSource(_ source: FireInputSources.Source, down: Bool) {
        guard frozenShowcase == nil else { return }
        switch source {
        case .touch: inputSources.touch.fire = down
        case .keyboard: inputSources.keyboard.fire = down
        case .mouse: inputSources.mouseFire = down
        case .gamepad: inputSources.gamepad.fire = down
        }
        publishInput()
    }

}

@MainActor
private final class TankNode: SKNode {
    let identity = SKNode()
    private let identityBackground = SKShapeNode()
    private let nameLabel = SKLabelNode(fontNamed: "Menlo-Regular")
    private let warningLabel = SKLabelNode(fontNamed: "Menlo-Bold")
    private let hull = SKNode()
    private let body = SKSpriteNode()
    private let barrel = SKSpriteNode()
    private let turret = SKSpriteNode()
    private let protectionRing = SKShapeNode()
    private let localRing = SKShapeNode()
    private let ghostRing = SKShapeNode()
    private let speedLines = SKShapeNode()
    private var shieldRings: [SKShapeNode] = []
    private var starRings: [SKShapeNode] = []
    private var badges: [String: PowerBadgeNode] = [:]
    private var currentText = ""
    private var currentWarning: String?
    private var textureKey = ""
    private var previousSpeed = -1
    private var protectionRadius: CGFloat = -1
    private var fontSize: CGFloat = 0
    var identityFontSize: CGFloat { fontSize }
    private(set) var paint = Palette.accent
    private(set) var identityWidth: CGFloat = 120
    private(set) var identityHeight: CGFloat = 20
    var barrelOffset: CGFloat { -hypot(barrel.position.x, barrel.position.y) }

    override init() {
        super.init()
        addChild(hull)
        hull.addChild(speedLines)
        hull.addChild(body)
        hull.addChild(barrel)
        hull.addChild(turret)
        body.size = CGSize(width: 48, height: 48)
        body.zPosition = 1
        barrel.size = CGSize(width: 32, height: 12)
        barrel.zPosition = 2
        barrel.anchorPoint = CGPoint(x: 0, y: 0.5)
        turret.size = CGSize(width: 24, height: 24)
        turret.zPosition = 3
        speedLines.strokeColor = Palette.power("speed")
        speedLines.lineWidth = 2
        for ring in [protectionRing, localRing, ghostRing] {
            ring.fillColor = .clear
            ring.lineWidth = 1.6
            addChild(ring)
        }
        let halo = CGPath(ellipseIn: CGRect(x: -23, y: -23, width: 46, height: 46), transform: nil)
        localRing.path = halo.copy(dashingWithPhase: 0, lengths: [3, 6])
        localRing.lineWidth = 1
        ghostRing.path = CGPath(
            roundedRect: CGRect(x: -23, y: -21, width: 46, height: 42), cornerWidth: 9, cornerHeight: 9,
            transform: nil
        ).copy(dashingWithPhase: 0, lengths: [3, 4])
        ghostRing.strokeColor = Palette.power("ghost")
        for index in 0..<5 {
            let shield = SKShapeNode(circleOfRadius: 26 + CGFloat(index) * 4)
            shield.strokeColor = Palette.power("shield")
            shield.lineWidth = 1.6
            shield.alpha = 0.78
            addChild(shield)
            shieldRings.append(shield)
            let path = CGMutablePath()
            let start = -CGFloat(index) * .pi * 2 / 5
            path.addArc(
                center: .zero, radius: 24, startAngle: start, endAngle: start - .pi * 2 * 0.85 / 5,
                clockwise: true)
            let star = SKShapeNode(path: path)
            star.strokeColor = UIColor(hex: [0xff758f, 0xf9ed75, 0x79d878, 0x62dcff, 0xba91ff][index])
            star.lineWidth = 2.5
            addChild(star)
            starRings.append(star)
        }
        identity.addChild(identityBackground)
        identity.addChild(nameLabel)
        identity.addChild(warningLabel)
        identityBackground.zPosition = -1
        identityBackground.fillColor = UIColor(hex: 0xfcfbf7).withAlphaComponent(0.96)
        identityBackground.strokeColor = .clear
        nameLabel.numberOfLines = 0
        nameLabel.preferredMaxLayoutWidth = 180
        nameLabel.verticalAlignmentMode = .bottom
        nameLabel.horizontalAlignmentMode = .center
        nameLabel.position.y = 3
        warningLabel.fontColor = UIColor(hex: 0x854c12)
        warningLabel.fontSize = 10
        warningLabel.numberOfLines = 0
        warningLabel.preferredMaxLayoutWidth = 180
        warningLabel.verticalAlignmentMode = .bottom
        warningLabel.horizontalAlignmentMode = .center
        warningLabel.isHidden = true
    }

    required init?(coder aDecoder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func update(
        _ tank: ArenaTank, localSeat: Int?, zoom: CGFloat, infinity: Bool, retraction: Double = 0,
        showWreck: Bool = false
    ) {
        let local = localSeat != nil
        isHidden = infinity && tank.hp <= 0 && !showWreck
        paint = Palette.tank(tank.colorIndex)
        hull.zRotation = -tank.movementAngle
        let turretRotation = -(tank.angle - tank.movementAngle)
        barrel.zRotation = turretRotation
        turret.zRotation = turretRotation
        hull.alpha = tank.hp <= 0 ? 0.6 : tank.ghostTime > 0 ? (tank.starmanTime > 0 ? 0.84 : 0.58) : 1
        let phase = ((Int(floor(tank.track / 2)) % 4) + 4) % 4
        let nextKey = "\(tank.colorIndex):\(phase):\(tank.hp > 0)"
        if textureKey != nextKey {
            textureKey = nextKey
            body.texture =
                tank.hp > 0 ? NativeArt.hull(color: tank.colorIndex, phase: phase) : NativeArt.wreck()
            barrel.texture = NativeArt.barrel(color: tank.colorIndex)
            turret.texture = NativeArt.turret(color: tank.colorIndex)
        }
        barrel.isHidden = tank.hp <= 0 || retraction >= 21
        turret.isHidden = tank.hp <= 0
        barrel.position = CGPoint(x: -retraction * cos(turretRotation), y: -retraction * sin(turretRotation))
        let shields = tank.hp > 0 && tank.shield > 0 ? max(1, min(5, tank.shieldCharges)) : 0
        for (index, ring) in shieldRings.enumerated() { ring.isHidden = index >= shields }
        protectionRing.isHidden = tank.hp <= 0 || shields > 0 || tank.invulnerable <= 0
        let nextProtectionRadius: CGFloat = local && tank.invulnerable > 0 ? 34 : 25
        if protectionRadius != nextProtectionRadius {
            protectionRadius = nextProtectionRadius
            protectionRing.path = CGPath(
                ellipseIn: CGRect(
                    x: -protectionRadius, y: -protectionRadius, width: protectionRadius * 2,
                    height: protectionRadius * 2), transform: nil)
        }
        protectionRing.strokeColor = local ? paint : UIColor(hex: 0xd8e9c5)
        protectionRing.alpha = 0.55
        localRing.isHidden = !local || tank.hp <= 0 || tank.invulnerable > 0 || shields > 0
        localRing.strokeColor = paint.withAlphaComponent(0.2)
        ghostRing.isHidden = infinity || tank.ghostTime <= 0 || tank.hp <= 0
        ghostRing.zRotation = hull.zRotation
        for ring in starRings { ring.isHidden = tank.starmanTime <= 0 || tank.hp <= 0 }
        let speed = tank.hp > 0 && tank.speedTime > 0 ? max(1, min(5, tank.speedStacks)) : 0
        speedLines.isHidden = speed == 0
        if previousSpeed != speed {
            previousSpeed = speed
            let path = CGMutablePath()
            for index in 0..<speed {
                for side in [-1.0, 1] {
                    let y = side * (8 + Double(index) * 2.2)
                    path.move(to: CGPoint(x: -22, y: y))
                    path.addLine(to: CGPoint(x: -34 - Double(index) * 3, y: y))
                }
            }
            speedLines.path = path
        }
        let displayName = CallsignPolicy.displayName(tank.name, bot: tank.bot)
        let text = displayName + (localSeat.map { " (P\($0))" } ?? "")
        let warning = tank.botWarning
        nameLabel.fontColor = paint
        let size = CGFloat(ArenaTypography.labelSize(zoom: Double(zoom), infinity: infinity))
        if currentText != text || currentWarning != warning || abs(fontSize - size) > 0.01 {
            currentText = text
            currentWarning = warning
            fontSize = size
            nameLabel.fontName = local ? "Menlo-Bold" : "Menlo-Regular"
            nameLabel.fontSize = size
            nameLabel.fontColor = paint
            nameLabel.text = text
            warningLabel.text = warning
            warningLabel.isHidden = warning == nil
            warningLabel.position.y = nameLabel.frame.maxY + 3
            identityWidth = max(
                36, min(190, max(nameLabel.frame.width, warning == nil ? 0 : warningLabel.frame.width) + 10))
            identityHeight = (warning == nil ? nameLabel.frame.maxY : warningLabel.frame.maxY) + 4
            identityBackground.path = CGPath(
                roundedRect: CGRect(
                    x: -identityWidth / 2, y: 0, width: identityWidth, height: identityHeight),
                cornerWidth: 3, cornerHeight: 3, transform: nil)
        }
        var kinds: [String] = []
        if !tank.power.isEmpty && tank.powerTime > 0 { kinds.append(tank.power) }
        if shields > 0 { kinds.append("shield") }
        if speed > 0 { kinds.append("speed") }
        if tank.starmanTime > 0 {
            kinds.append("starman")
        } else if tank.ghostTime > 0 {
            kinds.append("ghost")
        }
        for (kind, badge) in badges { badge.isHidden = !kinds.contains(kind) || tank.hp <= 0 }
        let scale = max(1, 0.72 / max(0.05, zoom))
        let badgeSize = 24 * scale
        let inkRadius = badgeSize * 28.5 / 64
        let radius = max(30 + inkRadius + 1.5 * scale, (inkRadius * 2 + 1.5 * scale) / (2 * sin(.pi / 8)))
        for (index, kind) in kinds.prefix(4).enumerated() {
            let badge: PowerBadgeNode
            if let existing = badges[kind] {
                badge = existing
            } else {
                badge = PowerBadgeNode(kind: kind)
                badge.zPosition = 5
                badges[kind] = badge
                addChild(badge)
            }
            let angle = CGFloat(index) * .pi / 4
            badge.position = CGPoint(x: cos(angle) * radius, y: -sin(angle) * radius)
            let life =
                kind == "shield"
                ? tank.shield
                : kind == "speed"
                    ? tank.speedTime
                    : kind == "ghost"
                        ? tank.ghostTime
                        : kind == "starman" ? tank.starmanTime : tank.powerTime + tank.starmanTime
            let count: Int? =
                kind == "shield"
                ? shields
                : kind == "speed"
                    ? speed : kind == "rapid" ? tank.machineRounds : kind == tank.power ? tank.charges : nil
            badge.update(
                size: badgeSize, zoom: zoom, count: count, remaining: life, warning: kind == "starman" ? 1 : 3
            )
            badge.isHidden = tank.hp <= 0
        }
    }
}

@MainActor
private final class DeathNoticeNode: SKNode {
    private let background = SKShapeNode()
    private let label = SKLabelNode()
    private var previousNotice: DeathNotice?
    private var previousSize: CGFloat = 0
    private var previousWidth: CGFloat = 0
    var fontSize: CGFloat { previousSize }

    override init() {
        super.init()
        isHidden = true
        background.fillColor = UIColor(hex: 0xfcfbf7).withAlphaComponent(0.98)
        background.strokeColor = UIColor(hex: 0xb9b5a9)
        background.lineWidth = 1
        addChild(background)
        label.numberOfLines = 0
        label.horizontalAlignmentMode = .center
        label.verticalAlignmentMode = .center
        addChild(label)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func update(_ notice: DeathNotice?, fontSize: CGFloat, maximumWidth: CGFloat) {
        isHidden = notice == nil
        guard let notice else { return }
        let width = max(10, maximumWidth - 24)
        guard previousNotice != notice || previousSize != fontSize || previousWidth != width else { return }
        previousNotice = notice
        previousSize = fontSize
        previousWidth = width
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        paragraph.lineBreakMode = .byCharWrapping
        paragraph.lineHeightMultiple = 1.25
        let regular =
            UIFont(name: "Menlo-Regular", size: fontSize)
            ?? .monospacedSystemFont(ofSize: fontSize, weight: .regular)
        let bold =
            UIFont(name: "Menlo-Bold", size: fontSize)
            ?? .monospacedSystemFont(ofSize: fontSize, weight: .bold)
        let text = NSMutableAttributedString(
            string: notice.text,
            attributes: [
                .font: regular, .foregroundColor: UIColor(hex: 0x20211e), .paragraphStyle: paragraph,
            ])
        let nameRange = NSRange(
            location: ("被击毁， " as NSString).length, length: (notice.killer as NSString).length)
        text.addAttribute(.font, value: bold, range: nameRange)
        if let index = GamePalette.colors.firstIndex(where: {
            $0.caseInsensitiveCompare(notice.color) == .orderedSame
        }) {
            text.addAttribute(.foregroundColor, value: Palette.tank(index), range: nameRange)
        } else if notice.color.hasPrefix("#"), notice.color.count == 7,
            let rgb = UInt32(notice.color.dropFirst(), radix: 16)
        {
            text.addAttribute(.foregroundColor, value: UIColor(hex: rgb), range: nameRange)
        }
        label.preferredMaxLayoutWidth = width
        label.position = .zero
        label.attributedText = text
        label.position.y = -label.frame.midY
        let bounds = label.frame.insetBy(dx: -12, dy: -8)
        background.path = CGPath(roundedRect: bounds, cornerWidth: 5, cornerHeight: 5, transform: nil)
    }
}

@MainActor
private final class PowerBadgeNode: SKNode {
    private let art = SKSpriteNode()
    private let countBackground = SKShapeNode()
    private var digits: [SKSpriteNode] = []
    private var previousSize: CGFloat = -1
    private var previousFontSize: CGFloat = -1
    private var previousCount: Int?
    init(kind: String) {
        super.init()
        art.texture = NativeArt.badge(kind: kind)
        art.zPosition = 0
        addChild(art)
        countBackground.fillColor = UIColor(hex: 0x08131b).withAlphaComponent(0.96)
        countBackground.strokeColor = .clear
        // All count ink sits above every badge icon, hull, and projectile, even
        // with SKView.ignoresSiblingOrder enabled for projectile batching.
        countBackground.zPosition = 39
        addChild(countBackground)
        digits.reserveCapacity(3)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    func update(size: CGFloat, zoom: CGFloat, count: Int?, remaining: Double, warning: Double) {
        let nextFontSize = max(10 * size / 24, 10 / max(0.05, zoom))
        let changed = previousSize != size || previousFontSize != nextFontSize || previousCount != count
        if previousSize != size { art.size = CGSize(width: size, height: size) }
        let fade = min(1, max(0, remaining / warning))
        alpha = CGFloat(fade * fade * (3 - 2 * fade))
        if count == nil { for digit in digits { digit.isHidden = true } }
        countBackground.isHidden = count == nil
        if let count, changed {
            let text = Array(String(max(0, count)).utf8)
            while digits.count < text.count {
                let digit = SKSpriteNode()
                digit.anchorPoint = .zero
                digit.zPosition = 40
                addChild(digit)
                digits.append(digit)
            }
            let scale = nextFontSize / 20
            let advance = NativeArt.badgeDigitAdvance * scale
            let right = size / 2 - 2
            let bottom = -size / 2 + 1
            for (index, digit) in digits.enumerated() {
                digit.isHidden = index >= text.count
                guard index < text.count else { continue }
                digit.texture = NativeArt.badgeDigit(Int(text[index] - 48))
                digit.size = CGSize(width: 16 * scale, height: 26 * scale)
                digit.position = CGPoint(
                    x: right - advance * CGFloat(text.count - index) - scale * 2, y: bottom - scale * 2)
            }
            let width = advance * CGFloat(text.count) + 4
            let height = 22 * scale + 2
            countBackground.path = CGPath(
                roundedRect: CGRect(x: size / 2 - width, y: -size / 2, width: width, height: height),
                cornerWidth: 2, cornerHeight: 2, transform: nil)
        }
        previousSize = size
        previousFontSize = nextFontSize
        previousCount = count
    }
}

@MainActor
private final class ProjectileNode: SKNode {
    let style: ProjectileStyle
    var lastSeenFrame = 0
    private let glyph = SKNode()
    private let art = SKSpriteNode()
    private let fullTexture: SKTexture
    private let headTexture: SKTexture?
    private var rapidWallPoint: (x: Double, y: Double)?
    private var rapidHeadOnly = false
    private let fuse = SKShapeNode()
    private let flame = SKSpriteNode()
    private var history: [CGPoint] = []
    private var previousBounce = -1
    private var lastTrailTime = -Double.infinity
    private var fuseStep = -1
    private var previousVX = Double.nan
    private var previousVY = Double.nan

    init(style: ProjectileStyle) {
        self.style = style
        fullTexture = NativeArt.projectile(
            kind: style.kind, color: style.colorIndex, rapidTracerLength: style.rapidTracerLength)
        headTexture =
            style.rapidTracerLength == 16
            ? NativeArt.projectile(kind: "rapid", color: style.colorIndex, rapidTracerLength: 0) : nil
        super.init()
        addChild(glyph)
        art.texture = fullTexture
        art.size = CGSize(
            width: style.kind == "cannon" || style.rapidTracerLength == 16 ? 40 : 24,
            height: style.kind == "cannon" ? 40 : 24)
        glyph.addChild(art)
        if style.kind == "grenade" {
            fuse.strokeColor = Palette.power("grenade")
            fuse.lineWidth = 2
            glyph.addChild(fuse)
        } else if style.kind == "homing" {
            flame.texture = NativeArt.missileFlame()
            flame.anchorPoint = CGPoint(x: 1, y: 0.5)
            flame.position.x = -7
            flame.size.height = 6
            glyph.addChild(flame)
        }
        history.reserveCapacity(7)
    }

    required init?(coder aDecoder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func resetForReuse() {
        history.removeAll(keepingCapacity: true)
        previousBounce = -1
        lastTrailTime = -.infinity
        fuseStep = -1
        previousVX = .nan
        previousVY = .nan
        rapidWallPoint = nil
        setRapidHeadOnly(false)
    }

    private func setRapidHeadOnly(_ value: Bool) {
        guard headTexture != nil, value != rapidHeadOnly else { return }
        rapidHeadOnly = value
        art.texture = value ? headTexture : fullTexture
        art.size.width = value ? 24 : 40
    }

    func update(_ bullet: ArenaBullet, time: Double, geometry: InfiniteMaze? = nil) {
        position = CGPoint(x: bullet.x, y: -bullet.y)
        let directionChanged = previousVX != bullet.vx || previousVY != bullet.vy
        if directionChanged {
            previousVX = bullet.vx
            previousVY = bullet.vy
            glyph.zRotation = -atan2(bullet.vy, bullet.vx)
        }
        if style.rapidTracerLength == 16 {
            if directionChanged || previousBounce != bullet.bounces {
                rapidWallPoint = geometry.flatMap {
                    ProjectileAppearance.rapidTailWallPoint(bullet, maze: $0)
                }
            }
            previousBounce = bullet.bounces
            if let wall = rapidWallPoint {
                let speed = hypot(bullet.vx, bullet.vy)
                let distance = ((bullet.x - wall.x) * bullet.vx + (bullet.y - wall.y) * bullet.vy) / speed
                if distance >= 16 { rapidWallPoint = nil }
            }
            setRapidHeadOnly(rapidWallPoint != nil)
        }
        if style.kind == "grenade" {
            // One angular step is less than a physical pixel at the fuse's
            // radius. Reuse static paths instead of retessellating every tick.
            let step = Int((min(1, max(0, bullet.life / 10)) * 256).rounded())
            if step != fuseStep {
                fuseStep = step
                fuse.path = NativeArt.grenadeFuse(step: step)
            }
        } else if style.kind == "homing" {
            flame.size.width = CGFloat(9 + sin(time * 30) * 4)
        }
        if style.kind != "rapid" {
            if bullet.bounces != previousBounce {
                history.removeAll(keepingCapacity: true)
                previousBounce = bullet.bounces
            }
            if time - lastTrailTime >= 1 / 60 - 0.000001 {
                history.append(position)
                if history.count > 7 { history.removeFirst(history.count - 7) }
                lastTrailTime = time
            }
        }
    }

    func appendTrail(to path: CGMutablePath) {
        guard let first = history.first else { return }
        path.move(to: first)
        for point in history.dropFirst() { path.addLine(to: point) }
        path.addLine(to: position)
    }
}

@MainActor
private final class TransientEffectNode: SKNode {
    private let glow = SKShapeNode()
    private let color = SKShapeNode()
    private let core = SKShapeNode()
    private let ring = SKShapeNode()
    private static let ringPath = CGPath(
        ellipseIn: CGRect(x: -14, y: -14, width: 28, height: 28), transform: nil)
    private var began = 0.0
    private var duration = 0.43
    private var laser = false
    private var blast = false
    private var endScale = 1.0

    override init() {
        super.init()
        for node in [glow, color, core] {
            node.lineCap = .round
            addChild(node)
        }
        core.strokeColor = UIColor(hex: 0xfff2ff)
        core.lineWidth = 2
        core.zPosition = 1
        addChild(ring)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func configure(
        _ effect: ArenaEffect, geometry: InfiniteMaze?, infinity: Bool, time: Double,
        outline: [BeamPoint]? = nil
    ) {
        began = time
        laser = effect.kind == "laser"
        blast = effect.kind == "blast"
        duration = laser ? (infinity ? 0.18 : 0.23) : 0.43
        alpha = laser ? 1 : 0.8
        setScale(1)
        position = laser ? .zero : CGPoint(x: effect.x, y: -effect.y)
        glow.isHidden = !laser
        color.isHidden = !laser || infinity
        core.isHidden = !laser
        ring.isHidden = laser
        if laser {
            let path = CGMutablePath()
            path.move(to: CGPoint(x: effect.points[0].x, y: -effect.points[0].y))
            for point in effect.points.dropFirst() { path.addLine(to: CGPoint(x: point.x, y: -point.y)) }
            glow.path = path
            color.path = path
            core.path = path
            glow.strokeColor = Palette.power("laser").withAlphaComponent(infinity ? 0.45 : 0.2)
            glow.lineWidth = infinity ? 7 : 14
            color.strokeColor = Palette.power("laser")
            color.lineWidth = 6
        } else {
            let paint =
                effect.kind == "hit" ? UIColor(hex: 0xf7ecbb) : Palette.power(blast ? "grenade" : effect.kind)
            ring.strokeColor = paint
            ring.lineWidth = blast ? 3 : 2
            ring.fillColor = .clear
            if blast, let outline, let first = outline.first {
                let path = CGMutablePath()
                path.move(to: CGPoint(x: first.x, y: -first.y))
                for point in outline.dropFirst() { path.addLine(to: CGPoint(x: point.x, y: -point.y)) }
                path.closeSubpath()
                ring.path = path
                ring.fillColor = paint.withAlphaComponent(0.11)
                endScale = 1
                setScale(0.65)
            } else if blast, let geometry {
                let path = CGMutablePath()
                for index in 0..<24 {
                    let angle = Double(index) * .pi * 2 / 24
                    let end =
                        geometry.projectileGuide(
                            x: effect.x, y: effect.y, angle: angle, kind: "", range: 220, radius: 0,
                            maxSegments: 1
                        ).last ?? BeamPoint(x: effect.x, y: effect.y)
                    let point = CGPoint(x: end.x - effect.x, y: effect.y - end.y)
                    if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
                }
                path.closeSubpath()
                ring.path = path
                ring.fillColor = paint.withAlphaComponent(0.11)
                endScale = 1
                setScale(0.65)
            } else {
                ring.path = Self.ringPath
                endScale = (14 + (effect.kind == "hit" ? 56 : 35)) / 14
            }
        }
    }

    func animate(at time: Double) -> Bool {
        let age = max(0, (time - began) / duration)
        guard age < 1 else { return false }
        alpha = CGFloat((laser ? 1.0 : 0.8) * (1 - age))
        if !laser { setScale(CGFloat(blast && endScale == 1 ? 0.65 + 0.35 * age : 1 + (endScale - 1) * age)) }
        return true
    }
}

@MainActor
private final class PickupNode: SKNode {
    let kind: String
    private let halo = SKShapeNode(rectOf: CGSize(width: 36, height: 36), cornerRadius: 9)
    private let art = SKSpriteNode()
    init(kind: String) {
        self.kind = kind
        super.init()
        halo.strokeColor = Palette.power(kind).withAlphaComponent(0.2)
        halo.lineWidth = 1.5
        addChild(halo)
        art.texture = NativeArt.pickup(kind: kind)
        art.size = CGSize(width: 42, height: 42)
        art.zPosition = 1
        addChild(art)
    }
    required init?(coder aDecoder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    func update(life: Double, time: Double) {
        let pulse = sin(time * 3 + Double(position.x)) * 0.5 + 0.5
        halo.setScale(1 + CGFloat(pulse) / 18)
        alpha = life < 3 ? CGFloat(0.5 + 0.4 * sin(time * 12)) : 1
    }
}

/// These native drawing commands mirror paintTankHull, paintTankTurret,
/// paintArenaTile and paintArenaWall in the browser client. Small repeating
/// artwork is cached as textures so it does not add dozens of shape draws per
/// tank to every ProMotion frame.
@MainActor
private enum NativeArt {
    private(set) static var textureCreationCount = 0
    private static var cache: [String: SKTexture] = [:]
    private static var fusePaths: [Int: CGPath] = [:]

    static func projectile(kind: String, color: Int, rapidTracerLength: Int = 8) -> SKTexture {
        let fastRapid = kind == "rapid" && rapidTracerLength == 16
        let rapidHeadOnly = kind == "rapid" && rapidTracerLength == 0
        let width: CGFloat = kind == "cannon" || fastRapid ? 40 : 24
        let height: CGFloat = kind == "cannon" ? 40 : 24
        return cached(
            "projectile:\(kind):\(color)" + (fastRapid ? ":fast" : rapidHeadOnly ? ":head" : ""),
            size: CGSize(width: width, height: height)
        ) { context in
            context.translateBy(x: width / 2, y: height / 2)
            context.scaleBy(x: 1, y: -1)
            let paint = Palette.tank(color)
            context.setFillColor((kind == "grenade" ? UIColor(hex: 0x253039) : paint).cgColor)
            let radius: CGFloat =
                kind == "cannon" ? 18 : kind == "grenade" ? 6 : kind == "rapid" ? 3.5 / 3 : 4.5
            if kind == "homing" {
                context.move(to: CGPoint(x: 10, y: 0))
                for point in [
                    CGPoint(x: -4, y: 5), CGPoint(x: -8, y: 8), CGPoint(x: -6, y: 0), CGPoint(x: -8, y: -8),
                    CGPoint(x: -4, y: -5),
                ] { context.addLine(to: point) }
                context.closePath()
                context.fillPath()
                context.setFillColor(UIColor(hex: 0xfff6e5).cgColor)
                context.fill(CGRect(x: -1, y: -1.5, width: 6, height: 3))
            } else {
                context.fillEllipse(in: CGRect(x: -radius, y: -radius, width: radius * 2, height: radius * 2))
                if kind == "rapid" {
                    if !rapidHeadOnly {
                        context.setFillColor(paint.withAlphaComponent(0.55).cgColor)
                        let length: CGFloat = fastRapid ? 16 : 8
                        context.fill(CGRect(x: -length, y: -3.5 / 3, width: length, height: 3.5 * 2 / 3))
                    }
                } else if kind == "grenade" {
                    context.setStrokeColor(paint.cgColor)
                    context.setLineWidth(2)
                    context.strokeEllipse(in: CGRect(x: -6, y: -6, width: 12, height: 12))
                    context.setFillColor(Palette.power("grenade").cgColor)
                    context.fillEllipse(in: CGRect(x: -2, y: 0, width: 4, height: 4))
                } else {
                    let core: CGFloat = kind == "cannon" ? 8.4 : 2.1
                    context.setFillColor(UIColor(hex: 0xfbffe8).cgColor)
                    context.fillEllipse(in: CGRect(x: -core, y: -core, width: core * 2, height: core * 2))
                }
            }
        }
    }

    static func missileFlame() -> SKTexture {
        cached("missileFlame", size: CGSize(width: 13, height: 6)) { context in
            context.setFillColor(Palette.power("homing").withAlphaComponent(0.8).cgColor)
            context.move(to: CGPoint(x: 13, y: 0))
            context.addLine(to: CGPoint(x: 0, y: 3))
            context.addLine(to: CGPoint(x: 13, y: 6))
            context.closePath()
            context.fillPath()
        }
    }

    static func grenadeFuse(step: Int) -> CGPath {
        if let path = fusePaths[step] { return path }
        let path = CGMutablePath()
        path.addArc(
            center: .zero, radius: 10, startAngle: .pi / 2, endAngle: .pi / 2 - .pi * 2 * CGFloat(step) / 256,
            clockwise: true)
        fusePaths[step] = path
        return path
    }

    private static func image(size: CGSize, scale: CGFloat = 3, draw: (CGContext) -> Void) -> SKTexture {
        textureCreationCount += 1
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = false
        let result = UIGraphicsImageRenderer(size: size, format: format).image { draw($0.cgContext) }
        let texture = SKTexture(image: result)
        texture.filteringMode = .linear
        return texture
    }

    private static func cached(_ key: String, size: CGSize, draw: (CGContext) -> Void) -> SKTexture {
        if let texture = cache[key] { return texture }
        let texture = image(size: size, draw: draw)
        cache[key] = texture
        return texture
    }

    static let badgeDigitAdvance = ("0" as NSString).size(withAttributes: [
        .font: UIFont(name: "Menlo-Bold", size: 20) ?? UIFont.monospacedSystemFont(ofSize: 20, weight: .bold)
    ]).width

    /// Ten immutable outlined glyphs serve every ammo/quantity change. Counts
    /// can change at 60 Hz without rasterizing a new string or growing a cache.
    static func badgeDigit(_ digit: Int) -> SKTexture {
        cached("badgeDigit:\(digit)", size: CGSize(width: 16, height: 26)) { _ in
            (String(digit) as NSString).draw(
                at: CGPoint(x: 2, y: 0),
                withAttributes: [
                    .font: UIFont(name: "Menlo-Bold", size: 20)
                        ?? UIFont.monospacedSystemFont(ofSize: 20, weight: .bold),
                    .foregroundColor: UIColor(hex: 0xf3f8ff), .strokeColor: UIColor.black, .strokeWidth: -7,
                ])
        }
    }

    private static func rounded(_ context: CGContext, _ rect: CGRect, _ radius: CGFloat, _ color: UIColor) {
        context.setFillColor(color.cgColor)
        context.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
        context.fillPath()
    }

    static func hull(color: Int, phase: Int) -> SKTexture {
        cached("hull:\(color):\(phase)", size: CGSize(width: 48, height: 48)) { context in
            context.translateBy(x: 24, y: 24)
            rounded(
                context, CGRect(x: -20, y: -11, width: 40, height: 31), 6,
                UIColor(hex: 0x02080b).withAlphaComponent(0.66))
            for side in [-1, 1] {
                rounded(
                    context, CGRect(x: -19, y: side < 0 ? -17 : 9, width: 37, height: 9), 3,
                    UIColor(hex: 0x0b1116))
                context.setStrokeColor(UIColor(hex: 0x849392).withAlphaComponent(0.65).cgColor)
                context.setLineWidth(1)
                for index in 0..<7 {
                    let x = -16 + index * 5 + phase
                    context.move(to: CGPoint(x: x, y: side < 0 ? -16 : 10))
                    context.addLine(to: CGPoint(x: x, y: side < 0 ? -10 : 16))
                }
                context.strokePath()
            }
            rounded(context, CGRect(x: -17, y: -12, width: 34, height: 24), 5, Palette.tank(color))
            rounded(
                context, CGRect(x: -15, y: -10, width: 7, height: 20), 2,
                UIColor.black.withAlphaComponent(0.19))
            context.setStrokeColor(UIColor.white.withAlphaComponent(0.345).cgColor)
            context.setLineWidth(1)
            context.move(to: CGPoint(x: -12, y: -10))
            context.addLine(to: CGPoint(x: 12, y: -10))
            context.strokePath()
            context.setFillColor(UIColor(hex: 0x0c1518).withAlphaComponent(0.4).cgColor)
            context.fill(CGRect(x: -12, y: -6, width: 3, height: 12))
        }
    }

    static func barrel(color: Int) -> SKTexture {
        cached("barrel:\(color)", size: CGSize(width: 32, height: 12)) { context in
            context.translateBy(x: 0, y: 6)
            rounded(context, CGRect(x: 4, y: -4.5, width: 26, height: 9), 2, UIColor(hex: 0x0a121a))
            context.setFillColor(Palette.tank(color).cgColor)
            context.fill(CGRect(x: 5, y: -3, width: 23, height: 6))
            context.setFillColor(UIColor(hex: 0xe4f0d9).withAlphaComponent(0.54).cgColor)
            context.fill(CGRect(x: 26, y: -3.5, width: 3, height: 7))
        }
    }

    static func turret(color: Int) -> SKTexture {
        cached("turret:\(color)", size: CGSize(width: 24, height: 24)) { context in
            context.translateBy(x: 12, y: 12)
            context.setFillColor(UIColor.black.withAlphaComponent(0.26).cgColor)
            context.fillEllipse(in: CGRect(x: -9.5, y: -7.5, width: 19, height: 19))
            context.setFillColor(Palette.tank(color).cgColor)
            context.setStrokeColor(UIColor(hex: 0x091219).withAlphaComponent(0.44).cgColor)
            context.setLineWidth(2)
            context.addEllipse(in: CGRect(x: -9, y: -9, width: 18, height: 18))
            context.drawPath(using: .fillStroke)
            context.setFillColor(UIColor(hex: 0x172124).cgColor)
            context.fillEllipse(in: CGRect(x: -4.2, y: -3.2, width: 6.4, height: 6.4))
        }
    }

    static func wreck() -> SKTexture {
        cached("wreck", size: CGSize(width: 48, height: 48)) { context in
            context.translateBy(x: 24, y: 24)
            rounded(context, CGRect(x: -18, y: -16, width: 36, height: 32), 5, UIColor(hex: 0x091116))
            context.setStrokeColor(UIColor(hex: 0x46545a).cgColor)
            context.setLineWidth(2)
            context.move(to: CGPoint(x: -8, y: -8))
            context.addLine(to: CGPoint(x: 8, y: 8))
            context.move(to: CGPoint(x: 8, y: -8))
            context.addLine(to: CGPoint(x: -8, y: 8))
            context.strokePath()
        }
    }

    static func badge(kind: String) -> SKTexture {
        cached("badge:\(kind)", size: CGSize(width: 64, height: 64)) { context in
            context.translateBy(x: 32, y: 32)
            context.setFillColor(UIColor(hex: 0x0b141b).withAlphaComponent(0.91).cgColor)
            context.setStrokeColor(Palette.power(kind).cgColor)
            context.setLineWidth(3)
            context.addEllipse(in: CGRect(x: -27, y: -27, width: 54, height: 54))
            context.drawPath(using: .fillStroke)
            context.scaleBy(x: 1.38, y: 1.38)
            drawPower(kind, context)
        }
    }

    static func stickBase() -> SKTexture {
        cached("stick-base", size: CGSize(width: 96, height: 96)) { context in
            let center = CGPoint(x: 48, y: 48)
            let colors = [
                UIColor(hex: 0x57584e).cgColor, UIColor(hex: 0x3f4039).cgColor,
                UIColor(hex: 0x2f302b).cgColor,
            ]
            let gradient = CGGradient(
                colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray,
                locations: [0, 0.64, 0.65])!
            context.drawRadialGradient(
                gradient, startCenter: center, startRadius: 0, endCenter: center, endRadius: 48,
                options: .drawsAfterEndLocation)
            context.setStrokeColor(UIColor(hex: 0x111a1f).cgColor)
            context.setLineWidth(8)
            context.strokeEllipse(in: CGRect(x: 4.5, y: 4.5, width: 87, height: 87))
            context.setStrokeColor(UIColor(hex: 0x57584e).withAlphaComponent(0.165).cgColor)
            context.setLineWidth(1)
            context.move(to: CGPoint(x: 12, y: 47))
            context.addLine(to: CGPoint(x: 82, y: 47))
            context.move(to: CGPoint(x: 47, y: 12))
            context.addLine(to: CGPoint(x: 47, y: 82))
            context.strokePath()
        }
    }

    static func stickKnob() -> SKTexture {
        cached("stick-knob", size: CGSize(width: 44, height: 44)) { context in
            let gradient = CGGradient(
                colorsSpace: CGColorSpaceCreateDeviceRGB(),
                colors: [UIColor(hex: 0x57584e).cgColor, UIColor(hex: 0x3f4039).cgColor] as CFArray,
                locations: [0, 1])!
            context.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: 44, y: 44), options: [])
            context.setFillColor(UIColor(hex: 0xed572e).withAlphaComponent(0.082).cgColor)
            context.setStrokeColor(UIColor(hex: 0xed572e).withAlphaComponent(0.502).cgColor)
            context.setLineWidth(1)
            context.addEllipse(in: CGRect(x: 14, y: 14, width: 16, height: 16))
            context.drawPath(using: .fillStroke)
        }
    }

    static func fireButton(held: Bool, detonate: Bool) -> SKTexture {
        cached("fire:\(held):\(detonate)", size: CGSize(width: 91, height: 91)) { context in
            let first = UIColor(hex: detonate ? 0x635036 : 0x663928)
            let last = UIColor(hex: detonate ? 0x39291d : 0x492b21)
            if held {
                context.setFillColor(UIColor(hex: detonate ? 0x635036 : 0xaa4329).cgColor)
                context.fill(CGRect(x: 0, y: 0, width: 91, height: 91))
            } else {
                let gradient = CGGradient(
                    colorsSpace: CGColorSpaceCreateDeviceRGB(),
                    colors: [first.cgColor, last.cgColor] as CFArray, locations: [0, 1])!
                context.drawRadialGradient(
                    gradient, startCenter: CGPoint(x: 34.6, y: 27.3), startRadius: 0,
                    endCenter: CGPoint(x: 45.5, y: 45.5), endRadius: 52, options: .drawsAfterEndLocation)
            }
            context.setStrokeColor(last.cgColor)
            context.setLineWidth(4)
            context.strokeEllipse(in: CGRect(x: 4, y: 4, width: 83, height: 83))
        }
    }

    static func pickup(kind: String) -> SKTexture {
        cached("pickup:\(kind)", size: CGSize(width: 42, height: 42)) { context in
            context.translateBy(x: 21, y: 21)
            let color = Palette.power(kind)
            context.setShadow(offset: .zero, blur: 8, color: color.withAlphaComponent(0.6).cgColor)
            rounded(context, CGRect(x: -13, y: -13, width: 26, height: 26), 6, UIColor(hex: 0x152126))
            context.setStrokeColor(color.cgColor)
            context.setLineWidth(1.5)
            context.addPath(
                CGPath(
                    roundedRect: CGRect(x: -13, y: -13, width: 26, height: 26), cornerWidth: 6,
                    cornerHeight: 6, transform: nil))
            context.strokePath()
            context.setShadow(offset: .zero, blur: 0, color: nil)
            drawPower(kind, context)
        }
    }

    static func flag(team: Int, color: Int) -> SKTexture {
        cached("flag:\(team):\(color)", size: CGSize(width: 46, height: 48)) { context in
            context.translateBy(x: 23, y: 24)
            rounded(
                context, CGRect(x: -21, y: -23, width: 42, height: 43), 8,
                UIColor(hex: 0x101a24).withAlphaComponent(0.93))
            context.setStrokeColor(Palette.tank(color).cgColor)
            context.setLineWidth(1.7)
            context.addPath(
                CGPath(
                    roundedRect: CGRect(x: -21, y: -23, width: 42, height: 43), cornerWidth: 8,
                    cornerHeight: 8, transform: nil))
            context.strokePath()
            context.setLineCap(.round)
            context.setStrokeColor(UIColor(hex: 0x050b13).cgColor)
            context.setLineWidth(5)
            context.move(to: CGPoint(x: -9, y: 13))
            context.addLine(to: CGPoint(x: -9, y: -17))
            context.strokePath()
            context.setStrokeColor(UIColor(hex: 0xfffef2).cgColor)
            context.setLineWidth(2.5)
            context.move(to: CGPoint(x: -9, y: 13))
            context.addLine(to: CGPoint(x: -9, y: -17))
            context.strokePath()
            context.setFillColor(Palette.tank(color).cgColor)
            context.setLineWidth(1.4)
            context.move(to: CGPoint(x: -7, y: -17))
            context.addLine(to: CGPoint(x: 15, y: -13))
            context.addLine(to: CGPoint(x: 9, y: 0))
            context.addLine(to: CGPoint(x: -7, y: -3))
            context.closePath()
            context.drawPath(using: .fillStroke)
            let text = String(team) as NSString
            let attributes: [NSAttributedString.Key: Any] = [
                .font: UIFont.monospacedSystemFont(ofSize: 10, weight: .black),
                .foregroundColor: UIColor(hex: 0x0d1823),
            ]
            let size = text.size(withAttributes: attributes)
            text.draw(at: CGPoint(x: 2 - size.width / 2, y: -15), withAttributes: attributes)
        }
    }

    private static func drawPower(_ kind: String, _ context: CGContext) {
        context.setFillColor(Palette.power(kind).cgColor)
        context.setStrokeColor(Palette.power(kind).cgColor)
        context.setLineWidth(2)
        context.setLineJoin(.round)
        context.setLineCap(.round)
        func line(_ points: [CGPoint], close: Bool = false, fill: Bool = false) {
            guard let first = points.first else { return }
            context.move(to: first)
            for point in points.dropFirst() { context.addLine(to: point) }
            if close { context.closePath() }
            if fill { context.fillPath() } else { context.strokePath() }
        }
        switch kind {
        case "rapid":
            for index in 0..<3 {
                let y = -6 + Double(index) * 6
                line([CGPoint(x: -9, y: y), CGPoint(x: -3, y: y)])
                line(
                    [
                        CGPoint(x: 0, y: y - 1.7), CGPoint(x: 6, y: y - 1.7), CGPoint(x: 9, y: y),
                        CGPoint(x: 6, y: y + 1.7), CGPoint(x: 0, y: y + 1.7),
                    ], close: true, fill: true)
            }
        case "scatter":
            context.setLineWidth(2.4)
            for y in [-7.0, 0, 7] {
                line([CGPoint(x: -10, y: 0), CGPoint(x: -3, y: 0), CGPoint(x: 10, y: y)])
            }
            context.setLineWidth(1.5)
            context.setAlpha(0.55)
            for y in [-4.0, 4] { line([CGPoint(x: -12, y: y), CGPoint(x: -7, y: y)]) }
            context.setAlpha(1)
            for y in [-7.0, 0, 7] {
                context.fillEllipse(in: CGRect(x: 8.65, y: y - 1.35, width: 2.7, height: 2.7))
            }
        case "homing":
            line(
                [
                    CGPoint(x: 0, y: -9), CGPoint(x: 4, y: -2), CGPoint(x: 3, y: 5), CGPoint(x: 0, y: 3),
                    CGPoint(x: -3, y: 5), CGPoint(x: -4, y: -2),
                ], close: true)
            line([CGPoint(x: -3, y: 2), CGPoint(x: -7, y: 7)])
            line([CGPoint(x: 3, y: 2), CGPoint(x: 7, y: 7)])
            line([CGPoint(x: 0, y: 6), CGPoint(x: 0, y: 9)])
        case "laser":
            context.setLineWidth(1.6)
            context.stroke(CGRect(x: -11, y: -5, width: 6, height: 10))
            context.fill(CGRect(x: -5, y: -3, width: 3, height: 6))
            line([CGPoint(x: -8, y: -2), CGPoint(x: -8, y: 2)])
            context.setAlpha(0.28)
            context.setLineWidth(5)
            line([CGPoint(x: -1, y: 0), CGPoint(x: 11, y: 0)])
            context.setAlpha(1)
            context.setLineWidth(1.8)
            line([CGPoint(x: -1, y: 0), CGPoint(x: 11, y: 0)])
        case "grenade":
            context.strokeEllipse(in: CGRect(x: -6, y: -4, width: 12, height: 12))
            context.stroke(CGRect(x: -2, y: -7, width: 4, height: 3))
            context.move(to: CGPoint(x: 1, y: -8))
            context.addQuadCurve(to: CGPoint(x: 8, y: -5), control: CGPoint(x: 6, y: -11))
            context.strokePath()
            context.fill(CGRect(x: -1, y: 0, width: 2, height: 4))
        case "ghost":
            context.move(to: CGPoint(x: -8, y: 9))
            context.addLine(to: CGPoint(x: -8, y: -2))
            context.addCurve(
                to: CGPoint(x: 8, y: -2), control1: CGPoint(x: -8, y: -12), control2: CGPoint(x: 8, y: -12))
            for point in [
                CGPoint(x: 8, y: 9), CGPoint(x: 4, y: 6), CGPoint(x: 0, y: 9), CGPoint(x: -4, y: 6),
            ] { context.addLine(to: point) }
            context.closePath()
            context.strokePath()
            for x in [-3.0, 3] {
                context.fillEllipse(in: CGRect(x: x - 1.2, y: -2.2, width: 2.4, height: 2.4))
            }
        case "starman":
            var points: [CGPoint] = []
            for index in 0..<10 {
                let angle = Double(index) * .pi / 5 - .pi / 2
                let radius = index.isMultiple(of: 2) ? 10.0 : 4.5
                points.append(CGPoint(x: cos(angle) * radius, y: sin(angle) * radius))
            }
            line(points, close: true)
        case "cannon":
            context.fillEllipse(in: CGRect(x: -1, y: -5, width: 10, height: 10))
            for y in [-4.0, 0, 4] {
                line([CGPoint(x: y == 0 ? -12 : -10, y: y), CGPoint(x: y == 0 ? -4 : -5, y: y)])
            }
        case "speed":
            for x in [-5.0, 2] {
                line([CGPoint(x: x - 2, y: -7), CGPoint(x: x + 4, y: 0), CGPoint(x: x - 2, y: 7)])
            }
        default:
            context.move(to: CGPoint(x: 0, y: -8))
            context.addLine(to: CGPoint(x: 7, y: -5))
            context.addLine(to: CGPoint(x: 6, y: 3))
            context.addQuadCurve(to: CGPoint(x: 0, y: 9), control: CGPoint(x: 4, y: 7))
            context.addQuadCurve(to: CGPoint(x: -6, y: 3), control: CGPoint(x: -4, y: 7))
            context.addLine(to: CGPoint(x: -7, y: -5))
            context.closePath()
            context.strokePath()
        }
    }

    static func map(walls: [MazeWall], region: CGRect, fixed: Bool) -> SKTexture {
        let texture = SKTexture(image: MapRasterizer.image(walls: walls, region: region, fixed: fixed))
        texture.filteringMode = .linear
        return texture
    }
}

/// The immutable UIImage is drawn entirely on the worker, then handed once to
/// the main actor. SpriteKit textures and scene graph mutations stay on main.
private struct RasterizedMap: @unchecked Sendable {
    let image: UIImage
    let region: CGRect
    let request: Int
    let seconds: Double
}

private enum MapRasterizer {
    static func image(walls: [MazeWall], region: CGRect, fixed: Bool) -> UIImage {
        let ratio: CGFloat = fixed ? min(1.5, sqrt(5_000_000 / max(1, region.width * region.height))) : 1
        let format = UIGraphicsImageRendererFormat()
        format.scale = ratio
        format.opaque = false
        return UIGraphicsImageRenderer(size: region.size, format: format).image { result in
            let context = result.cgContext
            context.translateBy(x: -region.minX, y: -region.minY)
            context.setFillColor(UIColor(hex: 0xf4f2eb).cgColor)
            context.fill(region)
            context.setFillColor(UIColor(hex: 0xc6c4b9).cgColor)
            for row in Int(floor(region.minY / 84))..<Int(ceil(region.maxY / 84)) {
                for col in Int(floor(region.minX / 84))..<Int(ceil(region.maxX / 84)) {
                    context.fillEllipse(in: CGRect(x: col * 84 + 41, y: row * 84 + 41, width: 2, height: 2))
                }
            }
            for wall in walls {
                context.setFillColor(UIColor(hex: 0xd5d2c7).cgColor)
                context.fill(CGRect(x: wall.x + 1, y: wall.y + 4, width: wall.w, height: wall.h + 2))
                context.addPath(
                    CGPath(
                        roundedRect: CGRect(x: wall.x, y: wall.y, width: wall.w, height: wall.h),
                        cornerWidth: 2, cornerHeight: 2, transform: nil))
                context.setFillColor(UIColor(hex: 0x272923).cgColor)
                context.fillPath()
                context.setFillColor(UIColor(hex: 0x484a43).cgColor)
                context.fill(
                    wall.axis == "h"
                        ? CGRect(x: wall.x + 1, y: wall.y + 0.8, width: wall.w - 2, height: 1.2)
                        : CGRect(x: wall.x + 0.8, y: wall.y + 1, width: 1.2, height: wall.h - 2))
            }
            if fixed {
                context.setStrokeColor(UIColor(hex: 0xd4c4ad).withAlphaComponent(0.65).cgColor)
                context.setLineWidth(2)
                for index in stride(from: 0, to: walls.count, by: 17) {
                    let wall = walls[index]
                    if wall.axis == "h" && wall.line > 0 && wall.line < region.maxY {
                        for mark in 0..<3 {
                            context.move(to: CGPoint(x: wall.x + 31 + Double(mark) * 6, y: wall.y + 1))
                            context.addLine(to: CGPoint(x: wall.x + 35 + Double(mark) * 6, y: wall.y + 6))
                        }
                        context.strokePath()
                    }
                }
                context.setStrokeColor(UIColor(hex: 0x829285).cgColor)
                context.stroke(region.insetBy(dx: 1, dy: 1))
            }
        }
    }
}

private enum Palette {
    static let arena = UIColor(hex: 0xf4f2eb)
    static let accent = UIColor(hex: 0xed572e)
    static let colors = GamePalette.displayColors.map { UInt32($0.dropFirst(), radix: 16)! }
    static let names = GamePalette.names
    private static let paints = colors.map { UIColor(hex: $0) }
    private static let powers: [String: UIColor] = [
        "rapid": 0x79d878, "scatter": 0xba91ff, "shield": 0x32c5ff, "homing": 0xff7bd5, "grenade": 0xffcb66,
        "speed": 0x3ee6c5, "laser": 0xe879ff, "cannon": 0xff9e66, "ghost": 0xcedaff, "starman": 0xf9ed75,
    ].mapValues { UIColor(hex: $0) }
    static func tank(_ index: Int) -> UIColor { paints[max(0, index) % paints.count] }
    static func colorName(_ index: Int) -> String { names[max(0, index) % names.count] }
    static func power(_ kind: String) -> UIColor {
        powers[kind] ?? accent
    }
}

extension UIColor {
    fileprivate convenience init(hex: UInt32) {
        self.init(
            red: CGFloat((hex >> 16) & 255) / 255,
            green: CGFloat((hex >> 8) & 255) / 255,
            blue: CGFloat(hex & 255) / 255, alpha: 1)
    }
}

// Avoid shadowing the Foundation floor function with the grid path variable.
private func floorValue(_ value: CGFloat) -> CGFloat { value.rounded(.down) }
