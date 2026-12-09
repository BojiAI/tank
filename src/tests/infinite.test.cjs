"use strict"
const { extractDeclaration, extractFunction, functionEnd, sourceIndex } = require("./source_helpers.cjs")

const assert = require("node:assert/strict")
const { readFileSync } = require("node:fs")
const { test } = require("node:test")
const vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")

function standingNode(node, kind) {
  if (node.className === kind) return node
  for (const child of node.children || []) {
    const found = standingNode(child, kind)
    if (found) return found
  }
  return null
}
const standingName = (row) => standingNode(row, "leaderboard-name").textContent,
  standingScore = (row) => standingNode(row, "leaderboard-score").textContent

function harness(
  url = "https://example.test/",
  openField = false,
  storage = new Map(),
  savedName = "Saved pilot",
) {
  class Element {
    listeners = {}
    children = []
    style = {
      removeProperty(name) {
        delete this[name]
      },
      setProperty(name, value) {
        this[name] = value
      },
      getPropertyValue(name) {
        return this[name] || ""
      },
    }
    classes = new Set()
    classList = {
      contains: (name) => this.classes.has(name),
      remove: (name) => this.classes.delete(name),
      add: (name) => this.classes.add(name),
      toggle() {},
    }
    dataset = {}
    attributes = {}
    clientWidth = 390
    clientHeight = 740
    open = false
    parentElement = null
    _textContent = ""
    get innerHTML() {
      return this._html || ""
    }
    set innerHTML(value) {
      this._html = value
      this.textContent = value
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    }
    get textContent() {
      return this.children.length
        ? this._textContent + this.children.map((child) => child.textContent).join("")
        : this._textContent
    }
    set textContent(value) {
      this.replaceChildren()
      this._textContent = value
    }
    closest() {
      return false
    }
    querySelectorAll() {
      return []
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value)
    }
    getContext() {
      let angle = 0,
        radius = null
      return new Proxy(
        {
          beginPath() {
            radius = null
          },
          arc(x, y, r) {
            radius = r
          },
          rotate: (value) => {
            angle = value
          },
          moveTo(x, y) {
            if (x === 41 && y === -6) markers.push({ angle, color: this.strokeStyle })
          },
          fillText(text, x, y) {
            labels.push({ text, x, y, color: this.fillStyle })
          },
          stroke() {
            strokes.push(this.strokeStyle)
            if (radius !== null) rings.push({ r: radius, color: this.strokeStyle })
          },
        },
        { get: (target, key) => target[key] ?? (() => {}) },
      )
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 96, height: 96 }
    }
    addEventListener(type, listener) {
      ;(this.listeners[type] ||= []).push(listener)
    }
    emit(type, event = {}) {
      for (const listener of this.listeners[type] || []) {
        listener({ type, target: this, stopPropagation() {}, preventDefault() {}, ...event })
      }
    }
    showModal() {
      this.open = true
    }
    close() {
      this.open = false
      this.emit("close")
    }
    focus() {}
    get firstChild() {
      return this.children[0] || null
    }
    get nextSibling() {
      return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] || null
    }
    remove() {
      if (this.parentElement) {
        const nodes = this.parentElement.children
        nodes.splice(nodes.indexOf(this), 1)
        this.parentElement = null
      }
    }
    insertBefore(child, next) {
      child.remove()
      const index = next ? this.children.indexOf(next) : this.children.length
      this.children.splice(index, 0, child)
      child.parentElement = this
    }
    append(...children) {
      for (const child of children) this.insertBefore(child, null)
    }
    replaceChildren(...children) {
      this._textContent = ""
      for (const child of [...this.children]) child.remove()
      this.append(...children)
    }
  }
  const sockets = []
  class WebSocket extends Element {
    static OPEN = 1
    readyState = WebSocket.OPEN
    bufferedAmount = 0
    sent = []
    constructor(url) {
      super()
      this.url = String(url)
      sockets.push(this)
    }
    send(data) {
      this.sent.push(JSON.parse(data))
    }
    receive(message) {
      this.emit("message", { data: JSON.stringify(message) })
    }
    close() {
      this.readyState = 3
      this.emit("close")
    }
  }
  const elements = new Map()
  const byID = (id) => {
    if (!elements.has(id)) elements.set(id, new Element())
    return elements.get(id)
  }
  const document = new Element()
  document.body = new Element()
  byID("infiniteStage").append(byID("infiniteLeaderboardPanel"), byID("infiniteTouchControls"))
  byID("infiniteLeaderboardPanel").append(
    byID("infiniteLeaderboardTitle"),
    byID("infiniteTeamScores"),
    byID("infiniteLeaderboard"),
  )
  document.getElementById = byID
  document.createElement = (tag) => Object.assign(new Element(), { tagName: tag.toUpperCase() })
  document.querySelector = (selector) =>
    selector === "dialog[open]" && [...elements.values()].find((element) => element.open)
  const window = new Element()
  window.leqra = { version: "9.1.0", protocol: 1 }
  window.matchMedia = () => ({ matches: false })
  const sounds = [],
    loadouts = [],
    markers = [],
    labels = [],
    strokes = [],
    rings = [],
    frameSamples = [],
    bulletDraws = [],
    combatPrefs = { visual: true, audio: true, fps: false }
  let chatOpen = false
  const sidebarHome = {},
    sidebarMoves = [],
    headerHome = {},
    headerMoves = []
  let sidebarParent = sidebarHome
  let headerParent = headerHome
  const powers = Object.fromEntries(
    ["rapid", "scatter", "shield", "homing", "grenade", "speed", "laser", "cannon", "ghost", "starman"].map(
      (name) => [name, { name, color: "#fff" }],
    ),
  )
  window.leqraInfinityArt = {
    colors: ["#32c5ff", "#ff758f", "#73cee4", "#c5a2ff", "#ffc46b", "#ff83bd", "#75f0cb", "#b7c6ee"],
    theme: {},
    powers,
    renderPixelRatio: () => 1,
    tile() {},
    wall() {},
    pickup() {},
    hull() {},
    turret() {},
    rect: (ctx) => ctx.beginPath(),
    drawBadges() {},
    bullets(items) {
      bulletDraws.push(items.map((b) => ({ ...b })))
      if (bulletDraws.length > 8) bulletDraws.shift()
    },
    ageTank: (tank) => tank,
    sampleFrame: (now, work, latency = null) => {
      frameSamples.push({ now, work, latency })
      context.sampleFrame(now, work, "infiniteFPSIndicator", latency)
    },
    renderLoadout: (tank, num, projectiles, blocked, phase, twoPilots) => {
      loadouts[num] = { tank, projectiles, blocked, phase }
      context.renderDeathNotice(tank, num, twoPilots, context.infinityHUDId)
    },
    primeAudioUnlock() {},
    touchPolicy() {},
    grenadeDragFactor: () => 1,
    missileTurn: 4.8,
    openControls: () => byID("controlsDialog").showModal(),
    chatOpen: () => chatOpen,
    mountSidebar: (container) => {
      sidebarParent = container
      sidebarMoves.push("mount")
    },
    restoreSidebar: (container) => {
      if (sidebarParent === container) {
        sidebarParent = sidebarHome
        sidebarMoves.push("restore")
      }
    },
    mountHeader: (container) => {
      headerParent = container
      headerMoves.push("mount")
    },
    restoreHeader: (container) => {
      if (headerParent === container) {
        headerParent = headerHome
        headerMoves.push("restore")
      }
    },
    isTouchUI: () => false,
    toggleFullscreen: () => sounds.push("fullscreen"),
    toggleSound: () => sounds.push("mute"),
    shot: (kind) => sounds.push("shot:" + kind),
    dryFire: () => sounds.push("dryFire"),
    ricochet: () => sounds.push("ricochet"),
    collect: () => sounds.push("pickup"),
    shield: () => sounds.push("shield"),
    blast: () => sounds.push("blast"),
    grenade: () => sounds.push("grenadeblast"),
    impact: () => sounds.push("impact"),
  }
  let now = 0,
    scheduled,
    randomState = 1,
    nextTimer = 0
  const timers = new Map()
  const math = Object.create(Math)
  math.random = openField
    ? () => 0.5
    : () => ((randomState = (Math.imul(randomState, 1664525) + 1013904223) | 0) >>> 0) / 0x100000000
  const context = vm.createContext({
    window,
    document,
    location: new URL(url),
    URL,
    WebSocket,
    Math: math,
    localStorage: { getItem: () => savedName },
    performance: { now: () => now },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    requestAnimationFrame: (callback) => {
      scheduled = callback
      return 1
    },
    cancelAnimationFrame: () => {
      scheduled = undefined
    },
    setTimeout: (callback, delay) => {
      timers.set(++nextTimer, { callback, at: now + delay })
      return nextTimer
    },
    clearTimeout: (id) => timers.delete(id),
  })
  const botSource = readFileSync(assetPath("callsigns.js"), "utf8")
  vm.runInContext(
    "const botLabels=new Map();" +
      botSource.slice(
        sourceIndex(botSource, "function botName("),
        sourceIndex(botSource, "window.leqraCallsigns ="),
      ),
    context,
  )
  window.leqraInfinityArt.leaderboardBot = context.leaderboardBot
  vm.runInContext(readFileSync(assetPath("infinite-maze.js"), "utf8"), context)
  vm.runInContext(readFileSync(assetPath("netcode.js"), "utf8"), context)
  window.leqraNet = context.leqraNet
  const game = readFileSync(assetPath("game.js"), "utf8")
  const spawnStart = sourceIndex(game, "function infinityBotSpawnRates(")
  vm.runInContext(game.slice(spawnStart, functionEnd(game, spawnStart)), context)
  window.leqraInfinityArt.infinityBotSpawnRates = context.infinityBotSpawnRates
  Object.assign(context, { $: byID, combatPrefs })
  vm.runInContext(
    "const MAX_TANKS=8;" +
      extractDeclaration(game, "COLORS") +
      extractDeclaration(game, "colorIndex") +
      ';this.colorIndex=colorIndex;this.canonicalColor=index=>COLORS[index]||"";',
    context,
  )
  window.leqraInfinityArt.colorIndex = context.colorIndex
  window.leqraInfinityArt.canonicalColor = context.canonicalColor
  vm.runInContext(
    game.slice(
      sourceIndex(game, "function infinityHUDId("),
      sourceIndex(game, "function renderInfinityLoadout("),
    ),
    context,
  )
  vm.runInContext(
    game.slice(sourceIndex(game, "const frameStats="), sourceIndex(game, "function initFrameSettings(")),
    context,
  )
  const keyPolicy = game.slice(
    sourceIndex(game, "function arenaKeyBlocked("),
    sourceIndex(game, "// All input paths"),
  )
  const keyLabel = game.slice(
    sourceIndex(game, "function keyLabel("),
    sourceIndex(game, "function aliasesActive("),
  )
  const composition = extractFunction(game, "composingKey")
  vm.runInContext("let bindingCapture=null;\n" + composition + "\n" + keyLabel + keyPolicy, context)
  const hintFunctions = [
    "controlKeycapsHTML",
    "controlMouseKeyHTML",
    "controlKeyHTML",
    "controlHintHTML",
  ].map((name) => extractFunction(game, name))
  vm.runInContext(extractDeclaration(game, "escapeHTML") + "\n" + hintFunctions.join("\n"), context)
  vm.runInContext(
    extractFunction(game, "pilotIdentity") + "\n" + extractFunction(game, "cleanPilotName"),
    context,
  )
  Object.assign(window.leqraInfinityArt, {
    arenaKeyBlocked: context.arenaKeyBlocked,
    keyLabel: context.keyLabel,
    controlHintHTML: context.controlHintHTML,
    pilotIdentity: context.pilotIdentity,
    cleanPilotName: context.cleanPilotName,
  })
  const projectileState = game.slice(
    sourceIndex(game, "function pilotProjectileState("),
    sourceIndex(game, "function liveFeedbackTank("),
  )
  vm.runInContext(projectileState, context)
  window.leqraInfinityArt.projectileState = context.pilotProjectileState
  Object.assign(context, {
    combatPrefs,
    POWER: powers,
    paintColor: (color) => color,
    tone: (frequency) => sounds.push("tone:" + frequency),
  })
  for (const name of ["missileLocks", "updateHomingAlert", "drawHomingWarnings"]) {
    const start = sourceIndex(game, "function " + name + "(")
    vm.runInContext(game.slice(start, functionEnd(game, start)), context)
    window.leqraInfinityArt[name] = context[name]
  }
  vm.runInContext(
    game.slice(sourceIndex(game, "function choosePickup("), sourceIndex(game, "// Power-up colors")),
    context,
  )
  window.leqraInfinityArt.choosePickup = context.choosePickup
  const recycle = sourceIndex(game, "function recycleStarmanProjectiles(")
  context.MACHINE_CAPACITY = window.leqraNet.MACHINE_CAPACITY
  context.Net = window.leqraNet
  vm.runInContext(game.slice(recycle, functionEnd(game, recycle)), context)
  window.leqraInfinityArt.recycleStarmanProjectiles = context.recycleStarmanProjectiles
  const grant = game.slice(
    sourceIndex(game, "function grantPower("),
    sourceIndex(game, "function pickupMessage("),
  )
  Object.assign(context, {
    POWER: powers,
    MAX_SPEED_STACKS: 5,
    MACHINE_FIRING_ROUNDS: 180,
    shieldCount: (t) => t.shieldCharges || 0,
    speedCount: (t) => t.speedStacks || 0,
  })
  vm.runInContext(grant, context)
  window.leqraInfinityArt.grantPower = context.grantPower
  if (openField) {
    window.leqraInfiniteMaze = {
      cellSize: 84,
      create: () => ({
        wallsNear: () => [],
        blocked: () => false,
        visitWalls(x0, y0, x1, y1, visit) {
          return this.wallsNear(x0, y0, x1, y1).some(
            ({ x, y, w, h }) => x <= x1 && x + w >= x0 && y <= y1 && y + h >= y0 && visit(x, y, w, h),
          )
        },
      }),
    }
  }
  vm.runInContext(
    readFileSync(assetPath("infinite.js"), "utf8").replace(
      "window.leqraInfinity =",
      "window.testAuthenticatedStart = startAuthorized; window.testArena = () => session; window.testDraw = draw; window.testFire = fireShot; window.testAdvanceBullet = advanceBullet; window.testDetonate = detonate; window.testWeaponControl = weaponControl; window.testStep = offlineStep; window.testHurt = hurt; window.testBotInput = botInput; window.testRoamingDifficulty = roamingDifficulty; window.leqraInfinity =",
    ),
    context,
  )
  byID("pauseBtn").addEventListener("click", () => window.leqraInfinity.togglePause())
  const advance = (frames = 1) => {
    for (let i = 0; i < frames; i++) {
      now += 1000 / 60
      const frame = scheduled
      scheduled = undefined
      frame?.(now)
    }
  }
  const elapse = (ms) => {
    const until = now + ms
    for (;;) {
      const next = [...timers].sort(([, a], [, b]) => a.at - b.at)[0]
      if (!next || next[1].at > until) break
      now = Math.max(now, next[1].at)
      timers.delete(next[0])
      next[1].callback()
    }
    now = until
  }
  return {
    infinity: {
      ...window.leqraInfinity,
      get serverVersion() {
        return window.leqraInfinity.serverVersion
      },
      start(mode, options = {}) {
        window.testAuthenticatedStart(
          mode,
          options,
          mode === "online"
            ? {
                game_session: "primary-session",
                ...(options.localName ? { local_game_session: "secondary-session" } : {}),
              }
            : {},
        )
      },
    },
    byID,
    sockets,
    advance,
    elapse,
    window,
    context,
    state: window.testArena,
    botInput: window.testBotInput,
    setRandom(fn) {
      math.random = fn
    },
    sounds,
    loadouts,
    markers,
    labels,
    strokes,
    rings,
    frameSamples,
    bulletDraws,
    combatPrefs,
    sidebarMoves,
    sidebarHome,
    get sidebarParent() {
      return sidebarParent
    },
    headerMoves,
    headerHome,
    get headerParent() {
      return headerParent
    },
    setChatOpen(value) {
      chatOpen = value
      if (value) window.leqraInfinity.resetControls()
    },
  }
}

test("Quick Tour practice uses real tank movement and ricochet physics in a separate arena", () => {
  const h = harness()
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const match = h.state(),
    matchTank = { ...match.tanks[0] }
  const art = h.window.leqraInfinityArt,
    tanks = []
  art.hull = (tank) => tanks.push({ ...tank })
  const practice = h.infinity.createTourArena(h.byID("introTourCanvas"))
  const neutral = h.window.leqraNet.neutral(),
    dt = 1 / 120
  practice.render(false)
  const start = tanks.at(-1)
  for (let tick = 0; tick < 40; tick++)
    assert.equal(practice.step(dt, { ...neutral, left: true }, false, false).moved, false)
  practice.render(false)
  assert.equal(tanks.at(-1).x, start.x)
  assert.equal(tanks.at(-1).y, start.y)
  assert.notEqual(tanks.at(-1).angle, start.angle)
  practice.step(dt, { ...neutral, stickX: 1, aimOnly: true, snapAim: true }, false, false)
  for (let tick = 0; tick < 11; tick++)
    assert.equal(practice.step(dt, { ...neutral, forward: true }, false, false).moved, false)
  assert.equal(practice.step(dt, { ...neutral, forward: true }, false, false).moved, true)
  practice.render(false)
  const physicalX = tanks.at(-1).x
  practice.render(false, dt / 2, { ...neutral, forward: true }, dt)
  assert.ok(tanks.at(-1).x > physicalX && tanks.at(-1).x < physicalX + 128 * dt)
  practice.render(false)
  assert.equal(tanks.at(-1).x, physicalX, "in-between poses do not change the simulation")
  assert.equal(practice.step(dt, neutral, false, true).fired, true, "a released tap leaves a live projectile")
  assert.equal(
    practice.step(dt, neutral, false, true).fired,
    false,
    "cooldown blocks an immediate second shot",
  )
  practice.render(false)
  const first = h.bulletDraws.at(-1)[0]
  assert.ok(first.x > start.x && first.vx > 0)
  for (let tick = 0; tick < 126; tick++) practice.step(dt, neutral, false, false)
  practice.render(false)
  const bounced = h.bulletDraws.at(-1)[0]
  assert.ok(bounced.bounces > 0 && bounced.vx < 0)
  assert.equal(h.labels.length, 0)
  assert.equal(h.state(), match)
  assert.deepEqual({ ...match.tanks[0] }, matchTank)
  assert.equal(match.bullets.length, 0)
  assert.equal(h.sockets.length, 0)
  const replay = h.infinity.createTourArena(h.byID("introTourCanvas"))
  const fresh = replay.step(dt, neutral, false, false)
  assert.ok(!fresh.moved && !fresh.fired)
})

test("Quick Tour score changes only after a real hit on the stationary target", () => {
  const h = harness(),
    neutral = h.window.leqraNet.neutral(),
    dt = 1 / 120
  const practice = h.infinity.createTourArena(h.byID("introTourCanvas"), true)
  let hulls = []
  h.window.leqraInfinityArt.hull = (tank) => hulls.push({ ...tank })
  practice.render(false)
  const target = hulls.find((tank) => tank.id === "target")
  assert.ok(target)
  for (let tick = 0; tick < 30; tick++) practice.step(dt, neutral, false, false)
  hulls = []
  practice.render(false)
  assert.deepEqual(
    hulls.find((tank) => tank.id === "target"),
    target,
  )
  assert.equal(practice.score, 0)
  assert.equal(practice.step(dt, neutral, false, true).fired, true)
  assert.equal(practice.score, 0, "firing does not award a point")
  for (let tick = 0; tick < 85; tick++) practice.step(dt, neutral, false, false)
  assert.equal(practice.score, 1)
  hulls = []
  practice.render(false)
  assert.ok(!hulls.some((tank) => tank.id === "target"))
  for (let tick = 0; tick < 120; tick++) practice.step(dt, neutral, true, false)
  assert.equal(practice.score, 1, "the target stays destroyed")
})

test("Quick Tour respawns the pilot after a self hit so the lesson can continue", () => {
  const h = harness(),
    neutral = h.window.leqraNet.neutral(),
    dt = 1 / 120,
    demo = h.infinity.createTourArena(h.byID("introTourCanvas"), true)
  let hulls = []
  h.window.leqraInfinityArt.hull = (tank) => hulls.push(tank.id)
  const west = { ...neutral, stickX: -1, aimOnly: true, snapAim: true }
  assert.equal(demo.step(dt, west, false, true).fired, true)
  for (let tick = 0; tick < 105; tick++) demo.step(dt, neutral, false, false)
  demo.render(false)
  assert.deepEqual(hulls, ["target"])
  assert.equal(demo.score, 0)
  for (let tick = 0; tick < 120; tick++) demo.step(dt, neutral, false, false)
  hulls = []
  demo.render(false)
  assert.deepEqual(hulls, ["practice", "target"])
  assert.equal(demo.step(dt, neutral, false, true).fired, true)
})

test("Quick Tour requires the demonstrated action on each page and resets on replay", () => {
  const source = readFileSync(assetPath("game.js"), "utf8"),
    start = sourceIndex(source, "function initIntroTour(")
  for (const touch of [false, true]) {
    const h = harness(),
      { $ } = h.context,
      dialog = $("introTourDialog"),
      next = $("introTourNext")
    const pages = Array.from({ length: 4 }, (_, index) => $("tourPage" + index))
    dialog.querySelectorAll = () => pages
    Object.assign(h.context, {
      mode: "room",
      phase: "menu",
      guideEnabled: true,
      clamp: h.window.leqraNet.clamp,
      syncIntroTourControls: () => ({ KeyW: "forward", KeyA: "left", KeyQ: "fire" }),
      syncControlIdentities: () => {
        $("introTourTouchControls").hidden = !touch
      },
      setText: (id, text) => {
        $(id).textContent = String(text)
      },
      setStyle: (el, k, v) => el.style.setProperty(k, v),
      openFeature: () => dialog.showModal(),
      closeFeature: () => dialog.close(),
      syncArenaAudio() {},
      save() {},
      capturePointer() {},
      initAudio() {},
      primeAudioUnlock() {},
      gamepads: { clear() {} },
      gamepadInput: () => null,
      browserGamepads: () => null,
    })
    h.window.leqraGamepads = require(assetPath("gamepads.js"))
    let drawn
    h.window.leqraInfinityArt.hull = (tank) => {
      drawn = { ...tank }
    }
    vm.runInContext(source.slice(start, functionEnd(source, start)) + "\ninitIntroTour();", h.context)
    const key = (code) => dialog.emit("keydown", { code })
    const keyUp = (code) => h.window.emit("keyup", { code })
    const pointer = { button: 0, pointerType: "touch", pointerId: 1, clientX: 48, clientY: 48 }
    assert.equal(next.disabled, true)
    next.onclick()
    assert.equal($("introTourTitle").textContent, "移动与瞄准")
    key("KeyA")
    key("KeyQ")
    h.advance(18)
    keyUp("KeyA")
    keyUp("KeyQ")
    assert.equal(next.disabled, true)
    assert.equal(h.bulletDraws.at(-1).length, 0)
    if (touch) {
      $("introTourStick").emit("pointerdown", pointer)
      h.window.emit("pointermove", { ...pointer, clientX: 84 })
      h.advance(16)
      h.window.emit("pointerup", pointer)
    } else {
      key("KeyW")
      h.advance(12)
      keyUp("KeyW")
    }
    assert.equal($("introTourPracticeStatus").textContent, "已移动坦克。")
    if (!touch) {
      const before = { ...drawn }
      $("introTourCanvas").emit("pointermove", { pointerType: "mouse", clientX: 80, clientY: 10 })
      key("KeyW")
      key("KeyA")
      h.advance(8)
      assert.ok(drawn.independentAim, "the tour mouse aims the turret independently")
      assert.notEqual(h.window.leqraNet.bodyHeading(drawn), h.window.leqraNet.bodyHeading(before))
      assert.ok(Math.hypot(drawn.x - before.x, drawn.y - before.y) > 1)
      assert.ok(Math.abs(drawn.angle - h.window.leqraNet.bodyHeading(drawn)) > 0.1)
      h.context.gamepadInput = () => ({ stickX: 0, stickY: 0, fire: true })
      h.advance(3)
      assert.ok(drawn.independentAim, "gamepad Fire preserves the tour's mouse turret aim")
      h.context.gamepadInput = () => null
      keyUp("KeyW")
      keyUp("KeyA")
      $("introTourCanvas").emit("pointerleave", { pointerType: "mouse" })
    }
    next.onclick()
    assert.equal($("introTourTitle").textContent, "开火")
    next.onclick()
    h.advance(4)
    assert.equal(next.disabled, true)
    if (touch) {
      const before = { ...drawn }
      const fire = { ...pointer, pointerId: 2, clientY: 16 }
      $("introTourFireButton").emit("pointerdown", fire)
      $("introTourStick").emit("pointerdown", pointer)
      h.window.emit("pointermove", { ...pointer, clientX: 84 })
      h.advance(16)
      assert(drawn.x > before.x, "the tour joystick keeps moving during Fire aim")
      assert.equal(drawn.y, before.y)
      assert.equal(drawn.angle, -Math.PI / 2)
      assert.equal(h.window.leqraNet.bodyHeading(drawn), 0)
      assert.equal($("introTourPracticeStatus").textContent, "已开火。", "the off-center press fired")
      h.window.emit("pointerup", pointer)
      h.window.emit("pointerup", fire)
      $("introTourFireButton").emit("pointerdown", pointer)
      h.window.emit("pointerup", pointer)
    } else {
      key("KeyQ")
      keyUp("KeyQ")
    }
    h.advance(4)
    assert.equal($("introTourPracticeStatus").textContent, "已开火。")
    if (!touch) assert.equal(h.bulletDraws.at(-1).length, 1)
    next.onclick()
    assert.equal($("introTourTitle").textContent, "击毁目标")
    assert.equal($("introTourPractice").hidden, false)
    assert.equal($("introTourPracticeStatus").hidden, true)
    assert.equal($("introTourCanvas").attributes["aria-describedby"], "introTourScoreInstructions")
    assert.equal($("introTourScorePanel").hidden, false)
    assert.equal($("introTourScore").textContent, "0")
    next.onclick()
    h.advance(50)
    assert.equal(next.disabled, true, "the fire lesson’s shot cannot score in the next lesson")
    if (touch) {
      $("introTourFireButton").emit("pointerdown", pointer)
      h.window.emit("pointerup", pointer)
    } else {
      key("KeyQ")
      keyUp("KeyQ")
    }
    h.advance(4)
    assert.equal(next.disabled, true)
    assert.equal($("introTourScore").textContent, "0")
    h.advance(42)
    assert.equal($("introTourPracticeStatus").textContent, "")
    assert.equal($("introTourScore").textContent, "1")
    assert.equal(next.disabled, false)
    next.onclick()
    assert.equal($("introTourPractice").hidden, true)
    $("introTourSkip").onclick()
    assert.equal(dialog.open, false)
    $("openIntroTour").onclick()
    h.advance(4)
    assert.equal(dialog.open, true)
    assert.equal(next.disabled, true)
    assert.equal(h.bulletDraws.at(-1).length, 0)
  }
})

test("Showcase retains a defeated tank wreck and callsign without changing normal death rendering", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const world = h.state(),
    hero = world.tanks[0],
    wreck = {
      ...hero,
      id: "wreck",
      name: "Fallen target",
      colorIndex: 1,
      x: hero.x + 64,
      hp: 0,
      alive: false,
      bot: true,
    }
  world.tanks = [hero, wreck]
  world.botPool = []
  world.nextBot = world.nextPickup = Infinity
  h.labels.length = 0
  h.window.testDraw(world, 0, 0)
  assert.ok(
    !h.labels.some((label) => label.text === "Fallen target"),
    "ordinary gameplay still hides defeated tank labels",
  )
  const hulls = [],
    badges = []
  h.window.leqraInfinityArt.hull = (skin) => hulls.push(skin.color)
  h.window.leqraInfinityArt.drawBadges = (tank) => badges.push(tank.id)
  const scene = {
      seed: 1,
      time: 8420,
      localID: hero.id,
      tanks: [{ ...hero }, wreck],
      bullets: [],
      pickups: [],
      effects: [],
    },
    before = JSON.stringify(scene)
  h.labels.length = 0
  const target = h.byID("showcaseCanvas")
  h.infinity.showcaseRenderer(target, scene)()
  assert.ok(
    h.labels.some(
      (label) => label.text === "Fallen target" && label.color === h.window.leqraInfinityArt.colors[1],
    ),
    "the destroyed target keeps its colored callsign",
  )
  assert.equal(hulls.length, 1, "only the living hero is painted as an armed tank")
  assert.ok(!badges.includes(wreck.id), "destroyed target has no live power badges")
  assert.ok(h.strokes.includes("#46545a"), "the destroyed target is painted with the crossed wreck hull")
  assert.ok(target.attributes["aria-label"].includes("Fallen target"))
  assert.equal(JSON.stringify(scene), before, "rendering does not mutate the fixture")
  assert.equal(world.showcase, undefined, "the live world does not enter Showcase mode")
  h.infinity.close()
})

test("Infinity cannot open after its pending authorization has become stale", async () => {
  const h = harness()
  let resolve,
    current = true
  h.window.leqraInfinityArt.captureActionScope = () => () => current
  h.window.leqraInfinityArt.authorize = () =>
    new Promise((done) => {
      resolve = done
    })
  h.window.leqraInfinity.start("online")
  current = false
  resolve({ game_session: "expired-intent" })
  await new Promise(setImmediate)
  assert.equal(h.byID("infiniteArena").open, false)
  assert.equal(h.sockets.length, 0)
})

test("offline Infinity separates weapon and passive pickups and expiries for P1/P2 while preserving old projectile physics", () => {
  const kinds = [
    "rapid",
    "scatter",
    "shield",
    "homing",
    "grenade",
    "speed",
    "laser",
    "cannon",
    "ghost",
    "starman",
  ]
  for (const kind of kinds)
    for (const id of [0, 1]) {
      const h = harness(undefined, true)
      h.infinity.start("offline", { localName: "Wingmate", roomRules: { infinityRandomBots: false } })
      const w = h.state(),
        t = w.tanks[id]
      w.nextPickup = w.nextBot = Infinity
      Object.assign(t, {
        x: 100 + id * 100,
        y: 100,
        angle: 0,
        cooldown: 4,
        invulnerable: 0,
        spawnProtected: false,
      })
      const old = {
        id: ++w.lastBullet,
        owner: t.id,
        kind: "",
        spawnSerial: t.spawnSerial,
        ammoEpoch: 0,
        x: 600,
        y: 600,
        vx: 100,
        vy: 0,
        life: 2,
        age: 0,
        r: 3.5,
        bounces: 0,
        trail: [],
      }
      w.bullets.push(old)
      h.window.leqraInfinityArt.grantPower(t, kind, 15, 8)
      const weapon = !["shield", "speed", "ghost", "starman"].includes(kind)
      assert.equal(t.ammoEpoch || 0, weapon ? 1 : 0, kind)
      assert.equal(t.cooldown, weapon || kind === "starman" ? 0 : 4, kind)
      const field =
        { shield: "shield", speed: "speedTime", ghost: "ghostTime", starman: "starmanTime" }[kind] ||
        "powerTime"
      t[field] = 0.001
      t.cooldown = 4
      h.window.testStep(w, 1 / 60)
      assert.equal(t.ammoEpoch || 0, weapon ? 2 : 0, kind)
      assert.equal(t.cooldown, weapon ? 0 : 4 - 1 / 60, kind)
      assert.equal(t.power || "", "", kind)
      assert.ok(w.bullets.includes(old), kind)
      assert.ok(old.x > 600 && old.life < 2, kind + " old shell still advances")
      h.infinity.close()
    }
})
test("offline Infinity starts a fresh grenade cycle and preserves old grenades on natural fuses", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const w = h.state(),
    t = w.tanks[0],
    arena = h.byID("infiniteArena")
  w.nextPickup = w.nextBot = Infinity
  Object.assign(t, { x: 100, y: 100, angle: 0, invulnerable: 0, spawnProtected: false })
  h.window.leqraInfinityArt.grantPower(t, "grenade", 15, 8)
  h.window.testFire(w, t)
  const old = w.bullets[0]
  assert.equal(old.ammoEpoch, 1)
  const oldLife = old.life
  h.window.leqraInfinityArt.grantPower(t, "speed", 15, 8)
  assert.equal(t.charges, 2)
  assert.equal(t.ammoEpoch, old.ammoEpoch)
  h.window.leqraInfinityArt.grantPower(t, "grenade", 15, 8)
  assert.equal(t.charges, 3)
  arena.emit("keydown", { code: "KeyQ" })
  h.advance()
  const fresh = w.bullets.find((b) => b !== old && b.kind === "grenade")
  assert.ok(fresh)
  assert.equal(fresh.ammoEpoch, 2)
  assert.ok(w.bullets.includes(old))
  arena.emit("keyup", { code: "KeyQ" })
  h.advance()
  arena.emit("keydown", { code: "KeyQ" })
  h.advance()
  assert.ok(!w.bullets.includes(fresh))
  assert.ok(w.bullets.includes(old))
  assert.ok(old.life < oldLife && !old.dead)
  arena.emit("keyup", { code: "KeyQ" })
  t.hp = 0
  t.respawn = 100
  old.life = 1 / 120
  h.window.testStep(w, 1 / 60)
  assert.ok(!w.bullets.includes(old), "old cycle ends on its natural fuse")
  h.infinity.close()
})
test("offline Infinity short final-charge taps cannot fire standard ammo", () => {
  for (const kind of ["rapid", "scatter", "homing", "grenade", "laser", "cannon"])
    for (const ticks of [1, 3, 6, 10])
      for (const id of [0, 1]) {
        const h = harness(undefined, true)
        h.infinity.start("offline", { localName: "Wingmate", roomRules: { infinityRandomBots: false } })
        const w = h.state(),
          t = w.tanks[id]
        w.nextPickup = w.nextBot = Infinity
        Object.assign(t, { x: 100 + id * 100, y: 100, angle: 0, invulnerable: 0, spawnProtected: false })
        h.window.leqraInfinityArt.grantPower(t, kind, 15, 8)
        t.charges = t.machineRounds = 1
        for (let tick = 0; tick < ticks; tick++) {
          if (tick) {
            t.cooldown = Math.max(0, t.cooldown - 1 / 60)
            w.time += 1 / 60
          }
          h.window.testWeaponControl(w, t, true, tick === 0)
        }
        h.window.testWeaponControl(w, t, false, false)
        assert.ok(
          w.bullets.filter((b) => b.owner === t.id).every((b) => b.kind),
          kind + " " + ticks + "-tick tap fired standard ammo",
        )
        h.infinity.close()
      }
})
test("offline Infinity returns to ordinary ammo after weapon depletion and preserves a weapon on shield loss", () => {
  for (const kind of ["rapid", "scatter", "homing", "grenade", "laser", "cannon"]) {
    const h = harness(undefined, true)
    h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
    const w = h.state(),
      t = w.tanks[0]
    w.nextPickup = w.nextBot = Infinity
    Object.assign(t, { x: 100, y: 100, angle: 0, invulnerable: 0, spawnProtected: false })
    h.window.leqraInfinityArt.grantPower(t, kind, 15, 8)
    t.charges = t.machineRounds = 1
    h.window.testFire(w, t)
    assert.equal(t.power, "", kind)
    assert.equal(t.ammoEpoch, 2, kind)
    assert.ok(t.cooldown >= 0.34, kind)
    assert.ok(
      w.bullets.every((b) => b.ammoEpoch === 1 && !b.dead),
      kind,
    )
    h.infinity.close()
  }
  const h = harness(undefined, true)
  h.infinity.start("offline")
  const w = h.state(),
    t = w.tanks[0]
  Object.assign(t, {
    invulnerable: 0,
    spawnProtected: false,
    power: "rapid",
    powerTime: 5,
    machineRounds: 1,
    shield: 4,
    shieldCharges: 1,
    cooldown: 4,
  })
  h.window.testHurt(w, t, "enemy", 0, "Enemy")
  assert.equal(t.hp, 1)
  assert.equal(t.shield, 0)
  assert.equal(t.machineRounds, 1)
  assert.equal(t.cooldown, 4)
  assert.equal(t.ammoEpoch || 0, 0)
  h.infinity.close()
})
test("Infinity reports only its currently connected server version", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0]
  assert.equal(h.infinity.serverVersion, "")
  socket.receive({ type: "welcome", id: 1, seed: 0, version: "v9.0.0-dev" })
  assert.equal(h.infinity.serverVersion, "v9.0.0-dev")
  socket.close()
  assert.equal(h.infinity.serverVersion, "")
  h.infinity.close()
})

test("local online Infinity shots bypass remote interpolation for both pilots", () => {
  const h = harness(undefined, true)
  h.infinity.start("online", { localName: "Wingmate" })
  const ws = h.sockets[0]
  ws.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  const tanks = [1, 2, 3].map((id) => ({ id, hp: 1, x: 42, y: 42, angle: 0, spawnSerial: 1 }))
  const packet = (tick, bullets) => ({ type: "state", tick, tanks, bullets, players: 3, leaderboard: [] })
  ws.receive(packet(600, []))
  const w = h.state()
  h.window.testDraw(w, w.arrived, 0)
  ws.receive(
    packet(
      602,
      [1, 2, 3].map((owner) => ({
        id: owner,
        owner,
        kind: "regular",
        x: 62,
        y: 42,
        vx: 100,
        vy: 0,
        life: 1,
        bounces: 0,
      })),
    ),
  )
  h.window.testDraw(w, w.arrived, 0)
  assert.deepEqual(
    Array.from(h.bulletDraws.at(-1), (b) => b.owner),
    [1, 2],
  )
  h.window.testDraw(w, w.arrived + 20, 0.02)
  for (const bullet of h.bulletDraws.at(-1)) assert.equal(bullet.x, 64)
  ws.receive(packet(604, []))
  h.window.testDraw(w, w.arrived, 0)
  assert.ok(h.bulletDraws.at(-1).every((b) => b.owner !== 1 && b.owner !== 2))
  h.infinity.close()
})

test("all online Infinity projectile kinds survive newest removal until playback reaches the terminal frame", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const ws = h.sockets[0]
  ws.receive({ type: "welcome", id: 1, seed: 0 })
  const tank = { id: 1, hp: 1, x: 42, y: 42, angle: 0, spawnSerial: 1 }
  const kinds = ["regular", "rapid", "scatter", "homing", "grenade", "cannon"]
  const packet = (tick, bullets) => ({
    type: "state",
    tick,
    tanks: [tank],
    bullets,
    players: 1,
    leaderboard: [],
  })
  ws.receive(packet(2, []))
  ws.receive(
    packet(
      4,
      kinds.map((kind, i) => ({
        id: i + 1,
        owner: 2,
        kind,
        colorIndex: 1,
        x: 100,
        y: 100 + i * 5,
        vx: 100,
        vy: 0,
        life: 1,
        age: 0.01,
        bounces: 0,
      })),
    ),
  )
  ws.receive(packet(6, []))
  const w = h.state(),
    a = w.motionBuffer.items.find((s) => s.tick === 4),
    b = w.motionBuffer.items.find((s) => s.tick === 6)
  w.motionBuffer.time = (a.netTime + b.netTime) / 2
  h.window.testDraw(w, w.arrived, 0)
  assert.deepEqual(
    Array.from(h.bulletDraws.at(-1), (b) => b.id),
    [1, 2, 3, 4, 5, 6],
  )
  w.motionBuffer.time = b.netTime
  h.window.testDraw(w, w.arrived, 0)
  assert.equal(h.bulletDraws.at(-1).length, 0)
  h.infinity.close()
})

test("offline Infinity ballistic muzzle kills present a shell and only Cannon keeps traveling", () => {
  for (const kind of ["regular", "rapid", "scatter", "homing", "grenade", "cannon"]) {
    const h = harness(undefined, true)
    h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
    const w = h.state(),
      p = w.tanks[0]
    Object.assign(p, {
      x: 100,
      y: 100,
      angle: 0,
      hp: 1,
      spawnProtected: false,
      invulnerable: 0,
      power: kind === "regular" ? "" : kind,
      powerTime: 10,
      charges: 3,
      machineRounds: 180,
    })
    const target = {
      ...p,
      id: "target",
      name: "Target",
      bot: true,
      x: 134,
      y: 100,
      power: "",
      charges: 0,
      team: 0,
      score: 0,
    }
    w.tanks.push(target)
    h.window.testFire(w, p)
    assert.equal(target.hp, 0, kind)
    h.window.testDraw(w, 100, 0)
    assert.ok(
      h.bulletDraws.at(-1).some((b) => (b.kind || "regular") === kind),
      kind + " remains visible",
    )
    h.window.testDraw(w, 151, 0)
    assert.ok(h.bulletDraws.at(-1).some((b) => (kind === "cannon" ? !b.flight : b.flight)))
    h.window.testDraw(w, 159, 0)
    assert.ok(!h.bulletDraws.at(-1).some((b) => b.flight), kind + " terminal visual grace is bounded")
    assert.equal(
      w.bullets.some((b) => !b.dead && b.kind === "cannon"),
      kind === "cannon",
    )
    h.infinity.close()
  }
})

test("offline Infinity Cannon pierces all current-segment victims before resolving the score target", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false, infinityTarget: 1 } })
  const w = h.state(),
    p = w.tanks[0]
  Object.assign(p, {
    x: 100,
    y: 100,
    angle: 0,
    hp: 1,
    team: 0,
    score: 0,
    spawnProtected: false,
    invulnerable: 0,
    power: "cannon",
    powerTime: 10,
    charges: 3,
  })
  const victims = [3, 2, 1].map((id, i) => ({
    ...p,
    id: "victim" + id,
    name: "Victim " + id,
    bot: true,
    x: 125 - i * 5,
    power: "",
    team: 0,
    score: 0,
  }))
  w.tanks.push(...victims)
  h.window.testFire(w, p)
  assert.ok(victims.every((t) => t.hp === 0))
  assert.equal(p.score, 3)
  assert.equal(w.result.score, 3)
  assert.equal(w.bullets.length, 1)
  assert.ok(!w.bullets[0].dead)
  h.infinity.close()
})

test("offline Infinity Cannon shields once per life while passing through protected bodies", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const w = h.state(),
    p = w.tanks[0]
  Object.assign(p, {
    x: 100,
    y: 100,
    angle: 0,
    hp: 1,
    team: 0,
    spawnProtected: false,
    invulnerable: 0,
    power: "cannon",
    powerTime: 10,
    charges: 3,
  })
  const target = { ...p, id: "shield", x: 148, shield: 10, shieldCharges: 2, spawnSerial: 1, power: "" },
    protectedTank = { ...p, id: "protected", x: 135, invulnerable: 1 }
  w.tanks.push(target, protectedTank)
  h.window.testFire(w, p)
  const shell = w.bullets[0]
  h.window.testAdvanceBullet(w, shell, 0.04)
  assert.equal(target.shieldCharges, 1)
  assert.equal(protectedTank.hp, 1)
  target.invulnerable = 0
  shell.x = 180
  shell.vx = -1128
  h.window.testAdvanceBullet(w, shell, 0.06)
  assert.equal(target.shieldCharges, 1)
  target.spawnSerial++
  shell.x = 100
  shell.vx = 1128
  h.window.testAdvanceBullet(w, shell, 0.06)
  assert.equal(target.shieldCharges, 0)
  assert.equal(target.hp, 1)
  assert.ok(!shell.dead)
  h.infinity.close()
})

test("room Infinity shows a between-snapshot terminal cannon even when that shot ends the run", () => {
  const h = harness(undefined, true)
  h.infinity.start("online", { code: "ROOM", token: "proof" })
  const ws = h.sockets[0]
  ws.receive({ type: "welcome", id: 1, seed: 0 })
  const packet = {
    type: "state",
    tick: 10,
    tanks: [{ id: 1, hp: 1, x: 42, y: 42, angle: 0 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  }
  ws.receive(packet)
  ws.receive({
    ...packet,
    tick: 12,
    result: { id: 1, name: "Winner", score: 5 },
    effects: [
      {
        id: 1,
        kind: "impact",
        x: 100,
        y: 42,
        owner: 1,
        flight: {
          id: 7,
          owner: 1,
          colorIndex: 0,
          kind: "cannon",
          radius: 14,
          startTick: 10,
          endTick: 11,
          points: [
            { x: 70, y: 42, tick: 10 },
            { x: 100, y: 42, tick: 11 },
          ],
        },
      },
    ],
  })
  const w = h.state()
  h.window.testDraw(w, 100, 0)
  assert.equal(h.bulletDraws.at(-1)[0]?.id, 7)
  h.window.testDraw(w, 151, 0)
  assert.equal(h.bulletDraws.at(-1)[0]?.x, 100)
  h.window.testDraw(w, 159, 0)
  assert.equal(h.bulletDraws.at(-1).length, 0)
  assert.ok(h.sounds.includes("impact"))
  h.infinity.close()
})

test("Dumb Infinity bots retain stale aim, hesitate and space trigger pulses", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline")
  h.setRandom(() => 0.5)
  const world = h.state(),
    pilot = world.tanks[0]
  pilot.invulnerable = 0
  const bot = {
    id: "bot-test",
    bot: true,
    hp: 1,
    x: pilot.x + 100,
    y: pilot.y,
    angle: Math.PI,
    difficulty: "dumb",
    nextDecision: 0,
    nextDumbShot: null,
  }
  world.tanks.push(bot)
  const input = () => h.botInput(world, bot, [pilot])
  assert.equal(input().fire, false)
  const old = input()
  pilot.y += 60
  world.time = 0.3
  assert.equal(input().stickY, old.stickY, "aim must not track between slow decisions")
  world.time = 1.81
  let controls = input()
  bot.angle = Math.atan2(controls.stickY, controls.stickX)
  assert.equal(input().fire, true)
  world.time = 1.82
  assert.equal(input().fire, false, "a trigger pulse cannot become held rapid fire")
  world.time = 3.62
  assert.equal(input().fire, true)
  h.setRandom(() => 0.1)
  world.time = 5.5
  assert.equal(input().fire, false, "Dumb bots sometimes forget to attack")
  h.setRandom(() => 0.5)
  world.time = 6.5
  pilot.invulnerable = 1
  controls = input()
  bot.angle = Math.atan2(controls.stickY, controls.stickX)
  assert.equal(input().fire, false, "spawn protection remains respected")
  pilot.invulnerable = 0
  assert.equal(input().fire, true)
  h.infinity.close()
})

test("online Godlike bots retain authoritative difficulty without drawing a difficulty label", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  const tanks = [
    { id: 1, name: "Godlike fan", bot: false, difficulty: "godlike", hp: 1, x: 42, y: 42, colorIndex: 0 },
    { id: 2, name: "Bot 2", bot: true, difficulty: "dumb", hp: 1, x: 126, y: 42, colorIndex: 1 },
    { id: 3, name: "Bot 3 - Godlike", bot: true, difficulty: "godlike", hp: 1, x: 210, y: 42, colorIndex: 2 },
  ]
  socket.receive({ type: "state", tick: 1, tanks, bullets: [], players: 1, leaderboard: [] })
  h.labels.length = 0
  h.advance()
  assert.equal(h.state().tanks.find((t) => t.id === 3).difficulty, "godlike")
  const warnings = h.labels.filter((label) => label.text === "神级")
  assert.equal(warnings.length, 0)
  h.infinity.close()
})

test("Infinity Starman loop follows either local pilot and stops on pause, expiry, death, disconnect and closure", () => {
  const h = harness(undefined, true),
    wanted = []
  h.window.leqraInfinityArt.starmanAudio = (active) => wanted.push(active)
  h.infinity.start("offline", { localName: "Wing" })
  const world = h.state(),
    pilot = world.tanks.find((t) => t.id === world.local.id)
  pilot.starmanTime = 4
  h.advance()
  assert.equal(wanted.at(-1), true, "P2 starts the shared loop")
  h.infinity.togglePause()
  h.advance()
  assert.equal(wanted.at(-1), false)
  h.infinity.togglePause()
  h.advance()
  assert.equal(wanted.at(-1), true)
  pilot.hp = 0
  h.advance()
  assert.equal(wanted.at(-1), false)
  pilot.hp = 1
  pilot.starmanTime = 0
  world.tanks.find((t) => t.id === world.id).starmanTime = 3
  h.advance()
  assert.equal(wanted.at(-1), true)
  world.tanks.find((t) => t.id === world.id).starmanTime = 0
  h.advance()
  assert.equal(wanted.at(-1), false)
  h.infinity.close()
  assert.equal(wanted.at(-1), false)
  h.infinity.start("online")
  const socket = h.sockets.at(-1)
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tick: 1,
    tanks: [{ id: 1, name: "Pilot", hp: 1, starmanTime: 5, x: 42, y: 42 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  h.advance()
  assert.equal(wanted.at(-1), true)
  h.advance(125)
  assert.equal(wanted.at(-1), false, "a stale socket cannot sustain the loop")
  h.infinity.close()
})

test("a cached public account key never turns a first private join into a nonexistent body resume", () => {
  for (const [options, resume] of [
    [{ code: "ROOM", token: "proof" }, undefined],
    [{ code: "ROOM", token: "proof", resumeGeneration: 7 }, true],
    [{}, true],
    [{ code: "ROOM", token: "proof", public: true }, true],
    [{ code: "ROOM", token: "proof", spectating: true }, undefined],
  ]) {
    const h = harness(undefined, true)
    h.window.leqraInfinityArt.publicIdentityToken = () => "p_" + "a".repeat(43)
    h.infinity.start("online", options)
    const ws = h.sockets[0]
    ws.emit("open")
    assert.equal(ws.sent[0].resume, resume, JSON.stringify(options))
    h.infinity.close()
  }
})

test("room spectators can follow every ranked tank without owning or controlling a body", async () => {
  const h = harness(undefined, true),
    audio = []
  h.window.leqraInfinityArt.starmanAudio = (value) => audio.push(value)
  h.infinity.start("online", {
    code: "WATCH",
    token: "viewer-proof",
    spectating: true,
    localName: "Unused P2",
  })
  const ws = h.sockets[0]
  ws.emit("open")
  const join = ws.sent[0]
  assert.equal(join.spectating, true)
  assert.equal(join.localName, undefined)
  assert.equal(join.publicToken, undefined)
  ws.receive({ type: "welcome", id: 0, spectating: true, following: 1, seed: 0, generation: 1 })
  const leaders = Array.from({ length: 24 }, (_, i) => ({
    id: i + 1,
    name: "Tank " + (i + 1),
    score: 24 - i,
    bot: i > 1,
    colorIndex: i % 8,
  }))
  const state = {
    type: "state",
    spectating: true,
    following: 1,
    tick: 1,
    tanks: [{ id: 1, name: "Tank 1", hp: 1, starmanTime: 8, x: 42, y: 42, spawnSerial: 1 }],
    bullets: [],
    players: 2,
    leaderboard: leaders,
  }
  ws.receive(state)
  h.advance()
  assert.equal(h.byID("infiniteLeaderboard").children.length, 24)
  assert.equal(h.infinity.localPilots().length, 0)
  assert.equal(h.state().local, null)
  assert.match(h.byID("infiniteKills").textContent, /跟随 Tank 1/)
  assert.equal(audio.at(-1), false)
  const button = h.byID("infiniteLeaderboard").children[22].children[0]
  button.emit("click")
  assert.equal(ws.sent.at(-1).type, "follow")
  assert.equal(ws.sent.at(-1).target, 23)
  ws.receive({ type: "followed", following: 23 })
  ws.receive({
    ...state,
    tick: 2,
    following: 23,
    tanks: [{ id: 23, name: "Tank 23", hp: 0, x: 8400, y: 4200, spawnSerial: 2 }],
  })
  h.advance(3)
  assert.equal(h.state().camera.x, 8400)
  assert.match(h.byID("infiniteKills").textContent, /重生中/)
  h.byID("infiniteArena").emit("keydown", { code: "KeyW", target: { tagName: "CANVAS" } })
  h.infinity.resetControls()
  assert.equal(ws.sent.filter((packet) => packet.type === "input").length, 0)
  assert.equal(h.infinity.renamePilot, undefined)
  ws.receive({ type: "error", action: "follow", code: "follow_invalid", message: "Tank removed" })
  h.advance(3)
  assert.notEqual(h.state().failed, true)
  assert.match(h.byID("infiniteStatus").textContent, /Tank removed/)
  ws.receive({ ...state, tick: 3, following: 0, tanks: [], leaderboard: [] })
  h.advance(3)
  assert.equal(h.state().camera.x, 42)
  assert.match(h.byID("infiniteKills").textContent, /等待坦克加入/)
  h.infinity.close()
})

test("nearby Godlike spawn notices precede encounters, deduplicate by life and never shift gameplay", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  const tanks = [
    { id: 1, name: "Pilot", bot: false, hp: 1, x: 42, y: 42, colorIndex: 0, spawnSerial: 1 },
    {
      id: 3,
      name: "Bot 3 - Godlike",
      bot: true,
      difficulty: "godlike",
      hp: 1,
      x: 462,
      y: 42,
      colorIndex: 2,
      spawnSerial: 2,
    },
  ]
  const packet = {
    type: "state",
    tick: 1,
    tanks,
    bullets: [],
    players: 1,
    leaderboard: [],
    godlikeSpawns: [{ id: 3, spawnSerial: 2, name: "Bot 3 - Godlike" }],
  }
  socket.receive(packet)
  const notice = h.byID("godlikeSpawnNotice")
  assert.equal(notice.hidden, false)
  assert.match(notice.textContent, /Bot 3 - Godlike 在附近出现/)
  h.advance(180)
  socket.receive({ ...packet, tick: 3 })
  h.advance(190)
  assert.equal(notice.hidden, true, "repeated snapshots must not extend the six-second notice")
  tanks[1].spawnSerial = 3
  socket.receive({ ...packet, tick: 5, godlikeSpawns: [{ id: 3, spawnSerial: 3, name: "Bot 3 - Godlike" }] })
  assert.equal(notice.hidden, false)
  h.infinity.close()
  assert.equal(notice.hidden, true)
})

test("public snapshots retain both owned pilot colors without overwriting later manual choices", () => {
  const h = harness(undefined, true),
    saved = []
  h.window.leqraInfinityArt.persistPilotColor = (seat, color) => saved.push([seat, color])
  h.infinity.start("online", { localName: "P2", colorIndex: 0, localColorIndex: 1 })
  const ws = h.sockets[0]
  ws.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  const state = (first, second) => ({
    type: "state",
    tanks: [
      { id: 1, name: "P1", hp: 1, x: 42, y: 42, colorIndex: first },
      { id: 2, name: "P2", hp: 1, x: 126, y: 42, colorIndex: second },
      { id: 3, name: "REMOTE", hp: 1, x: 210, y: 42, colorIndex: 7 },
    ],
    bullets: [],
    leaderboard: [],
    players: 3,
  })
  ws.receive(state(0, 1))
  assert.deepEqual(saved, [], "matching initial choices require no preference writes")
  ws.receive(state(4, 6))
  assert.deepEqual(saved, [
    [0, 4],
    [1, 6],
  ])
  assert.equal(h.state().colorIndex, 4)
  assert.equal(h.state().localColorIndex, 6)
  ws.receive(state(4, 6))
  assert.equal(saved.length, 2, "unchanged snapshots do not write preferences")
  h.state().colorIndex = 3
  h.state().localColorIndex = 5
  ws.receive(state(4, 6))
  assert.equal(h.state().colorIndex, 3, "a later manual P1 choice remains untouched")
  assert.equal(h.state().localColorIndex, 5, "a later manual P2 choice remains untouched")
  ws.receive(state(0, 2))
  assert.deepEqual(
    saved.slice(-2),
    [
      [0, 0],
      [1, 2],
    ],
    "a new server recolor updates both seats",
  )
  ws.receive(state(-1, 8))
  assert.equal(saved.length, 4, "invalid palette values never become saved choices")
  h.infinity.close()
})

test("private Infinity paint never replaces saved public pilot colors", () => {
  const h = harness(undefined, true),
    saved = []
  h.window.leqraInfinityArt.persistPilotColor = (seat, color) => saved.push([seat, color])
  h.infinity.start("online", { code: "ROOM", token: "owner", colorIndex: 0 })
  h.sockets[0].receive({ type: "welcome", id: 1, seed: 0 })
  h.sockets[0].receive({
    type: "state",
    tanks: [{ id: 1, name: "P1", hp: 1, x: 42, y: 42, colorIndex: 4 }],
    bullets: [],
    leaderboard: [],
    players: 1,
  })
  assert.deepEqual(saved, [])
  assert.equal(h.state().colorIndex, 0)
  h.infinity.close()
})

test("public paint updates the persisted local roster used for the next join", () => {
  const players = [
      { id: 0, member: 1, colorIndex: 0 },
      { id: 2, member: 3, colorIndex: 1 },
    ],
    saved = []
  let writes = 0
  const context = vm.createContext({
    mode: "room",
    localRoom: { players },
    rememberPilotColor: (seat, color) => saved.push([seat, color]),
    localPlayerID: () => 0,
    roomMember: () => players[0],
    secondaryMember: () => players[1],
    persistLocalRoomRules: () => writes++,
  })
  vm.runInContext(
    extractFunction(readFileSync(assetPath("game.js"), "utf8"), "persistInfinityPilotColor"),
    context,
  )
  context.persistInfinityPilotColor(0, 4)
  context.persistInfinityPilotColor(1, 6)
  assert.deepEqual(saved, [
    [0, 4],
    [1, 6],
  ])
  assert.deepEqual(
    players.map((p) => p.colorIndex),
    [4, 6],
  )
  assert.equal(writes, 2)
})

test("a reconnecting session announces the next persisted Godlike life without replaying snapshots", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const first = h.sockets[0]
  first.receive({ type: "welcome", id: 1, seed: 0, publicToken: "p_owner" })
  const state = (serial) => ({
    type: "state",
    tick: 1,
    tanks: [
      { id: 1, name: "Human", hp: 1, x: 42, y: 42 },
      {
        id: 3,
        name: "Bot 3 - Godlike",
        bot: true,
        difficulty: "godlike",
        hp: 1,
        x: 462,
        y: 42,
        spawnSerial: serial,
      },
    ],
    bullets: [],
    players: 1,
    leaderboard: [],
    godlikeSpawns: [{ id: 3, name: "Bot 3 - Godlike", spawnSerial: serial }],
  })
  first.receive(state(4))
  const oldUntil = h.state().godlikeWarningUntil
  assert.ok(h.state().godlikeSeen.has("3:4"))
  first.close()
  h.elapse(450)
  const next = h.sockets.at(-1)
  assert.notEqual(next, first)
  next.receive({ type: "welcome", id: 1, seed: 0 })
  next.receive(state(5))
  assert.ok(h.state().godlikeSeen.has("3:4"))
  assert.ok(h.state().godlikeSeen.has("3:5"))
  assert.ok(h.state().godlikeWarningUntil > oldUntil, "restored serial advances so the new life is announced")
  const until = h.state().godlikeWarningUntil
  h.elapse(100)
  next.receive({ ...state(5), tick: 2 })
  assert.equal(h.state().godlikeWarningUntil, until, "repeated snapshot never extends the warning")
  h.infinity.close()
})

test("spawn notices cannot turn human callsigns into Godlike bot alerts", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tick: 1,
    tanks: [
      {
        id: 1,
        name: "Godlike Bot 7",
        bot: false,
        difficulty: "godlike",
        spawnSerial: 1,
        hp: 1,
        x: 42,
        y: 42,
      },
    ],
    bullets: [],
    players: 1,
    leaderboard: [],
    godlikeSpawns: [{ id: 1, spawnSerial: 1, name: "Godlike Bot 7" }],
  })
  h.advance()
  assert.equal(h.byID("godlikeSpawnNotice").hidden, true)
  h.infinity.close()
})

test("Infinity primary defaults use Player 1 without replacing saved or explicit callsigns", () => {
  for (const saved of [undefined, "", "   ", "PILOT", "Pilot", "YOU"]) {
    const storage = new Map(),
      h = harness(undefined, true, storage, saved ?? null),
      want = saved?.trim() || "Player 1"
    h.infinity.start("offline")
    assert.equal(h.state().name, want)
    assert.equal(h.state().tanks.find((t) => t.id === h.state().id).name, want)
    assert.equal(h.infinity.localPilots()[0].name, want)
    h.infinity.close()
    h.infinity.start("online")
    h.sockets[0].emit("open")
    assert.equal(h.sockets[0].sent[0].name, want)
    h.infinity.close()
    h.infinity.start("offline", { name: "CUSTOM", localName: "CO-PILOT" })
    assert.deepEqual(
      Array.from(h.infinity.localPilots(), (p) => p.name),
      ["CUSTOM", "CO-PILOT"],
    )
    h.infinity.close()
  }
})

test("public standalone and room-party Infinity use Public Infinity while offline and private keep Infinity", () => {
  for (const [mode, options, label, destination] of [
    ["offline", {}, "无限模式", null],
    ["online", {}, "公开无限战场", "公开无限战场"],
    ["online", { code: "ROOM", token: "own" }, "无限模式", "房间无限战场"],
    ["online", { code: "ROOM", token: "own", public: true }, "公开无限战场", "公开无限战场"],
  ]) {
    const { infinity, byID } = harness(undefined, true)
    infinity.start(mode, { name: "Lead", ...options })
    assert.equal(byID("infiniteArenaTitle").textContent, label)
    assert.equal(byID("infiniteExit").textContent, "退出 " + label)
    assert.ok(byID("infiniteCanvas").attributes["aria-label"].startsWith(label + "迷宫。"))
    if (destination) assert.equal(byID("infiniteStatus").textContent, "正在连接 " + destination + "…")
    infinity.togglePause()
    assert.equal(infinity.sidebarHelp().title, label)
    infinity.close()
  }
})

test("Public Infinity disconnect and retry messages retain the public name for standalone and party entry", () => {
  for (const options of [{}, { code: "ROOM", token: "own", public: true }]) {
    const { infinity, byID, sockets, elapse } = harness()
    infinity.start("online", options)
    sockets[0].receive({ type: "welcome", id: 1, seed: 0 })
    sockets[0].close()
    assert.ok(byID("infiniteStatus").textContent.includes("公开无限战场"))
    assert.ok(!byID("infiniteStatus").textContent.includes("room Infinity"))
    {
      elapse(450)
      assert.equal(byID("infiniteStatus").textContent, "正在重新连接 公开无限战场…")
    }
    infinity.close()
  }
})

test("Infinity reconnect discards unfinished flights and consumes the first effect history silently", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const ws = h.sockets[0],
    packet = {
      type: "state",
      tick: 2,
      tanks: [{ id: 1, hp: 1, x: 42, y: 42 }],
      bullets: [],
      players: 1,
      leaderboard: [],
    }
  ws.receive({ type: "welcome", id: 1, seed: 0 })
  ws.receive(packet)
  const w = h.state()
  const event = {
    id: 1,
    kind: "impact",
    owner: 1,
    x: 80,
    y: 42,
    flight: {
      id: 7,
      owner: 1,
      colorIndex: 0,
      kind: "cannon",
      radius: 14,
      startTick: 2,
      endTick: 3,
      points: [
        { x: 70, y: 42, tick: 2 },
        { x: 80, y: 42, tick: 3 },
      ],
    },
  }
  w.flights.accept([event], 0)
  w.pendingImpacts = [event]
  ws.close()
  h.elapse(450)
  assert.equal(w.flights.items.size, 0)
  assert.equal(w.pendingImpacts.length, 0)
  const retry = h.sockets.at(-1)
  retry.receive({ type: "welcome", id: 1, seed: 0 })
  const sounds = h.sounds.length
  retry.receive({
    ...packet,
    tick: 9,
    effects: [
      {
        id: 2,
        kind: "laser",
        owner: 1,
        x: 42,
        y: 42,
        points: [
          { x: 42, y: 42 },
          { x: 100, y: 42 },
        ],
      },
    ],
  })
  assert.equal(h.sounds.length, sounds)
  assert.equal(w.visualEffects.length, 0)
  h.infinity.close()
})

test("explicit Infinity exits restore launcher focus while forced closure keeps the current focus", () => {
  const { infinity, byID } = harness()
  let focused = 0
  const launcher = { getClientRects: () => [1], focus: () => focused++ }
  const start = () => infinity.start("offline", { launcher: () => launcher })
  start()
  infinity.close()
  assert.equal(focused, 0)
  start()
  byID("joinDialog").showModal()
  byID("infiniteExit").emit("click")
  assert.equal(focused, 0)
  byID("joinDialog").close()
  start()
  launcher.disabled = true
  byID("infiniteExit").emit("click")
  assert.equal(focused, 0)
  start()
  launcher.disabled = false
  byID("infiniteExit").emit("click")
  assert.equal(focused, 1)
  start()
  byID("infiniteResultExit").emit("click")
  assert.equal(focused, 2)
})

test("Infinity borrows the shared header and restores it after every exit path", () => {
  const h = harness()
  for (const exit of [
    () => h.infinity.close(),
    () => h.byID("infiniteExit").emit("click"),
    () => h.byID("infiniteArena").close(),
  ]) {
    h.infinity.start("offline")
    assert.equal(h.headerParent, h.byID("infiniteHeader"))
    h.byID("pauseBtn").emit("click")
    assert.equal(h.byID("infinitePauseMenu").open, true)
    h.infinity.togglePause()
    assert.equal(h.byID("infinitePauseMenu").open, false)
    exit()
    assert.equal(h.headerParent, h.headerHome)
  }
  assert.deepEqual(h.headerMoves, ["mount", "restore", "mount", "restore", "mount", "restore"])
})

test("Infinity chat clears held controls and blocks keyboard and touch firing until closed", () => {
  const { infinity, byID, sockets, advance, setChatOpen } = harness()
  infinity.start("online")
  const [socket] = sockets,
    arena = byID("infiniteArena")
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 1, hp: 1, x: 42, y: 42, angle: 0 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  arena.emit("keydown", { code: "KeyW" })
  assert.equal(socket.sent.at(-1).forward, true)
  setChatOpen(true)
  assert.equal(socket.sent.at(-1).forward, false)
  assert.equal(socket.sent.at(-1).paused, false)
  arena.emit("keydown", { code: "KeyW" })
  arena.emit("keydown", { code: "KeyQ" })
  byID("infiniteFire").emit("pointerdown", { button: 0, pointerId: 3, pointerType: "touch" })
  byID("infiniteStick").emit("pointerdown", { button: 0, pointerId: 4, pointerType: "touch" })
  advance(4)
  assert.equal(socket.sent.at(-1).forward, false)
  assert.equal(socket.sent.at(-1).fire, false)
  setChatOpen(false)
  arena.emit("keydown", { code: "KeyW" })
  assert.equal(socket.sent.at(-1).forward, true)
  assert.equal(socket.sent.at(-1).fire, false)
  infinity.close()
})

test("Infinity runs offline directly from a file and adds nearby bots to the standings", () => {
  const { infinity, byID, sockets, advance } = harness("file:///leqra/index.html")
  infinity.start("offline", { name: "Explorer" })
  assert.equal(byID("infiniteArena").open, true)
  assert.equal(byID("infiniteKills").textContent, "Explorer (P1): 得分 0，排名第1")
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  assert.equal(standingName(byID("infiniteLeaderboard").children[0]), "Explorer (P1)")
  advance(90)
  assert.equal(byID("infiniteStatus").hidden, true)
  assert.equal(byID("infiniteOnlineCount").hidden, true)
  assert.match(standingName(byID("infiniteLeaderboard").children[1]), /^Bot /)
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  assert.equal(sockets.length, 0)
  infinity.close()
  assert.equal(byID("infiniteArena").open, false)
})

test("Infinity shows human count by the title and reserves footer status for connections and errors", () => {
  const h = harness()
  h.infinity.start("online", { name: "Lead", localName: "Wing" })
  const status = h.byID("infiniteStatus"),
    count = h.byID("infiniteOnlineCount"),
    socket = h.sockets[0]
  assert.equal(status.hidden, false)
  assert.match(status.textContent, /正在连接/)
  assert.equal(count.hidden, false)
  assert.equal(count.textContent, "在线人数未知")
  socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  const packet = {
    type: "state",
    players: 7,
    tankCount: 12,
    tanks: [
      { id: 1, name: "Lead", x: 42, y: 42, hp: 1 },
      { id: 2, name: "Wing", x: 126, y: 42, hp: 0 },
    ],
    bullets: [],
    leaderboard: [],
  }
  socket.receive(packet)
  h.advance(4)
  assert.equal(count.textContent, "7 人在线")
  assert.equal(count.hidden, false)
  assert.equal(status.textContent, "")
  assert.equal(status.hidden, true)
  h.infinity.togglePause()
  h.advance(4)
  assert.equal(status.hidden, true, "respawn holds are not repeated beside the controls")
  socket.receive({ ...packet, players: 3 })
  assert.equal(count.textContent, "3 人在线")
  for (const players of [undefined, -1, "3"]) {
    socket.receive({ ...packet, players })
    assert.equal(count.hidden, false)
    assert.equal(
      count.textContent,
      "在线人数未知",
      "missing or invalid counts must not fall back to local controller count",
    )
  }
  socket.receive({ ...packet, players: 0 })
  assert.equal(count.textContent, "0 人在线", "a retrieved zero remains a valid count")
  socket.receive({ type: "error", message: "Arena unavailable." })
  assert.equal(status.hidden, false)
  assert.match(status.textContent, /Arena unavailable/)
  assert.equal(count.hidden, false)
  assert.equal(count.textContent, "在线人数未知")
  h.infinity.close()
  h.infinity.start("offline")
  assert.equal(status.hidden, true)
  assert.equal(status.textContent, "")
  assert.equal(count.hidden, true)
  h.infinity.close()
})

test("Infinity sends its render cadence to the shared optional FPS readout", () => {
  const { infinity, byID, advance, combatPrefs } = harness(undefined, true)
  infinity.start("offline")
  advance(60)
  assert.equal(byID("infiniteFPSIndicator").textContent, "")
  combatPrefs.fps = true
  advance(60)
  assert.equal(byID("infiniteFPSIndicator").textContent, "fps: 60")
  assert.match(byID("infiniteFPSIndicator").title, /JavaScript 更新与渲染/)
  assert.equal(byID("fpsIndicator").textContent, "")
  infinity.close()
})

test("Infinity measures matching WebSocket pongs and clears stale, disconnected, and offline ping values", () => {
  const h = harness(undefined, true)
  h.infinity.start("online", { code: "ROOM", token: "secret" })
  h.combatPrefs.fps = true
  const socket = h.sockets[0],
    packet = {
      type: "state",
      tick: 1,
      tanks: [{ id: 1, hp: 1, x: 42, y: 42, angle: 0 }],
      bullets: [],
      players: 1,
      leaderboard: [],
    }
  socket.receive({ type: "welcome", id: 1, seed: 0, generation: 3 })
  socket.receive(packet)
  const pings = socket.sent.filter((message) => message.type === "ping")
  assert.equal(pings.length, 1, "first server state starts a ping immediately, before the first render frame")
  const ping = pings[0]
  assert.equal(ping.t, 0)
  h.advance(2)
  assert.ok(Number.isNaN(h.frameSamples.at(-1).latency), "online ping remains unknown until a reply")
  h.elapse(47 - (h.frameSamples.at(-1).now - ping.t))
  socket.receive({ type: "pong", t: ping.t + 1 })
  socket.receive({ type: "pong", t: String(ping.t) })
  assert.equal(h.state().latency, null, "unsolicited or malformed echoes cannot update latency")
  socket.receive({ type: "pong", t: ping.t })
  assert.equal(h.state().latency, 47)
  h.advance()
  assert.equal(h.frameSamples.at(-1).latency, 47, "readout receives actual round-trip time")
  h.advance(45)
  assert.match(h.byID("infiniteFPSIndicator").textContent, /^fps: \d+，延迟 47 ms$/)
  socket.receive({ ...packet, tick: 2 })
  h.elapse(20)
  socket.receive({ type: "pong", t: ping.t })
  assert.equal(h.state().latency, 47, "duplicate replies cannot replace the accepted sample")
  h.advance(361)
  assert.equal(h.state().latency, null, "an unanswered connection cannot keep an old ping forever")
  assert.ok(Number.isNaN(h.frameSamples.at(-1).latency))
  socket.close()
  assert.equal(h.state().latency, null)
  assert.equal(h.state().pendingPing, null)
  h.elapse(450)
  const resumed = h.sockets.at(-1)
  assert.notEqual(resumed, socket)
  resumed.receive({ type: "welcome", id: 1, seed: 0, generation: 3, resumed: true })
  resumed.receive(packet)
  socket.receive({ type: "pong", t: ping.t })
  assert.equal(h.state().latency, null, "the old socket cannot supply a new connection’s ping")
  h.infinity.close()
  h.infinity.start("offline", { roomRules: {} })
  h.advance(180)
  assert.equal(h.frameSamples.at(-1).latency, null, "offline play has no network ping")
  h.infinity.close()
})

test("Infinity samples ping immediately and then every second", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tick: 1,
    tanks: [{ id: 1, hp: 1, x: 42, y: 42, angle: 0 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  const pings = () => socket.sent.filter((message) => message.type === "ping")
  assert.equal(pings().length, 1)
  assert.equal(pings()[0].t, 0)
  h.elapse(20)
  socket.receive({ type: "pong", t: 0 })
  h.advance(58)
  assert.equal(pings().length, 1, "no polling before the one-second cadence")
  h.advance()
  assert.equal(pings().length, 2)
  assert.ok(pings()[1].t >= 1000 && pings()[1].t < 1020)
  h.infinity.close()
})

test("Infinity scores retain labels and accessible pilot identities in desktop and touch layouts", () => {
  for (const mobile of [false, true]) {
    const h = harness(undefined, true)
    h.window.leqraInfinityArt.isTouchUI = () => mobile
    h.infinity.start("offline", { name: "Snow Fox", roomRules: {} })
    const scores = h.byID("infiniteKills")
    assert.equal(scores.children[0].children[0].textContent, "Snow Fox (P1)")
    assert.equal(scores.children[0].children[2].textContent, "得分 0，排名第1")
    assert.equal(scores.children[0].attributes["aria-label"], "Snow Fox (P1): 得分 0，排名第1")
    h.infinity.close()
  }
})

test("offline Infinity routes two independent keyboard layouts to separate tanks", () => {
  const { infinity, byID, state, advance } = harness(undefined, true)
  infinity.start("offline", { localName: "Local wingmate" })
  state().tanks.forEach((tank) => {
    tank.invulnerable = 0
    tank.spawnProtected = false
  })
  const world = state(),
    [pilot, local] = world.tanks,
    arena = byID("infiniteArena")
  world.nextBot = world.nextPickup = Infinity
  Object.assign(pilot, { x: 100, y: 100, angle: 0 })
  Object.assign(local, { x: 280, y: 300, angle: 0 })
  for (const code of ["KeyW", "ArrowDown", "KeyQ", "Space"]) arena.emit("keydown", { code })
  advance()
  assert.ok(pilot.x > 100 && local.x < 280)
  assert.deepEqual(Array.from(world.bullets, (b) => b.owner).sort(), [local.id, pilot.id].sort())
  assert.equal(byID("infiniteLocalLoadout").hidden, false)
  assert.equal(arena.dataset.split, "stacked")
  const hint = byID("infiniteControlsHint")
  assert.equal((hint.innerHTML.match(/class="control-player"/g) || []).length, 2)
  assert.match(
    hint.textContent,
    /Saved pilot \(P1\) 前进 W 后退 S 左转 A 右转 D 开火 Q \/ C 鼠标瞄准 鼠标开火/,
  )
  assert.match(hint.textContent, /Local wingmate \(P2\) 前进 ↑ 后退 ↓ 左转 ← 右转 → 开火 SPACE \/ ENTER/)
  infinity.close()
})

test("solo Infinity omits the repeated controls identity while retaining the loadout, score and accessible callsign", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { name: "Solo pilot", roomRules: { infinityRandomBots: false } })
  h.advance(4)
  const hint = h.byID("infiniteControlsHint")
  assert.ok(!hint.innerHTML.includes("control-pilot"))
  assert.ok(!hint.textContent.includes("Solo pilot"))
  assert.match(hint.textContent, /前进 W \/ ↑/)
  assert.equal(h.loadouts[1].tank.name, "Solo pilot")
  assert.match(h.byID("infiniteKills").textContent, /Solo pilot \(P1\)/)
  assert.match(h.byID("infiniteCanvas").attributes["aria-label"], /Solo pilot \(P1\)/)
  h.infinity.close()
  h.infinity.start("offline", {
    name: "Solo pilot",
    localName: "Wingmate",
    roomRules: { infinityRandomBots: false },
  })
  assert.equal((hint.innerHTML.match(/class="control-pilot"/g) || []).length, 2)
  assert.match(hint.textContent, /Solo pilot \(P1\)/)
  assert.match(hint.textContent, /Wingmate \(P2\)/)
  h.infinity.close()
})

test("Infinity control groups preserve aliases through remapping and touch layouts", () => {
  const h = harness(undefined, true)
  const bindings = [
    { forward: "KeyI", reverse: "KeyK", left: "KeyJ", right: "KeyL", fire: "KeyZ", fireAlt: "KeyX" },
    {
      forward: "ArrowUp",
      reverse: "ArrowDown",
      left: "ArrowLeft",
      right: "ArrowRight",
      fire: "Space",
      fireAlt: "Enter",
    },
  ]
  h.infinity.start("offline", { bindings: () => bindings })
  assert.match(
    h.byID("infiniteControlsHint").textContent,
    /前进 I \/ ↑ 后退 K \/ ↓ 左转 J \/ ← 右转 L \/ → 开火 Z \/ X \/ SPACE \/ ENTER 鼠标瞄准 鼠标开火/,
  )
  h.infinity.close()
  h.window.leqraInfinityArt.isTouchUI = () => true
  h.infinity.start("offline", { localName: "Wingmate", bindings: () => bindings })
  const hint = h.byID("infiniteControlsHint")
  assert.equal((hint.innerHTML.match(/class="control-player"/g) || []).length, 2)
  assert.match(
    hint.textContent,
    /Saved pilot \(P1\) 拖动摇杆移动和瞄准，触碰坦克附近可原地瞄准。点按开火可射击，按住可连续开火。/,
  )
  assert.match(hint.textContent, /Wingmate \(P2\) 前进 ↑ 后退 ↓ 左转 ← 右转 → 开火 SPACE \/ ENTER/)
  bindings[1].fireAlt = "KeyV"
  h.byID("infiniteArena").emit("keydown", { code: "Escape" })
  h.byID("infiniteResumeBtn").emit("click")
  assert.match(hint.textContent, /Wingmate \(P2\) 前进 ↑ 后退 ↓ 左转 ← 右转 → 开火 SPACE \/ V/)
  h.infinity.close()
})

test("offline room Infinity spawns only its listed bots and preserves their team", () => {
  const { infinity, state, advance } = harness(undefined, true)
  const roomRules = { teamMode: "teams", teamColors: [3, 5], infinityTarget: 0 }
  infinity.start("offline", { roomRules })
  advance(400)
  assert.equal(state().tanks.length, 1)
  infinity.close()
  infinity.start("offline", {
    roomRules,
    roster: [{ id: 3, kind: "bot", name: "ROOM BOT", team: 2, difficulty: "hard" }],
  })
  const [pilot, bot] = state().tanks
  pilot.x += 5000
  advance(400)
  assert.equal(state().tanks.length, 2)
  assert.equal(state().tanks[1], bot)
  assert.deepEqual([bot.name, bot.team, bot.colorIndex, bot.difficulty], ["ROOM BOT", 2, 5, "hard"])
  infinity.close()
})

test("offline Infinity uses room paint for both local pilots and roster bots", () => {
  const { infinity, state, byID, window } = harness(undefined, true)
  infinity.start("offline", {
    primaryId: 3,
    localId: 5,
    localName: "Wingmate",
    roomRules: { teamMode: "ffa" },
    roster: [
      { id: 3, kind: "human", colorIndex: 4 },
      { id: 5, kind: "local", colorIndex: 7 },
      { id: 2, kind: "bot", name: "DEFAULT BOT", colorIndex: -1 },
    ],
  })
  assert.deepEqual(
    Array.from(state().tanks, (t) => t.colorIndex),
    [4, 7, 2],
  )
  const rows = byID("infiniteLeaderboard").children,
    colors = window.leqraInfinityArt.colors
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  assert.deepEqual(
    rows.map((row) => row.style.getPropertyValue("--tank-color")),
    [colors[4], colors[7], colors[2]],
  )
  assert.equal(rows[0].dataset.local, "p1")
  assert.equal(rows[0].style.getPropertyValue("--local-highlight"), colors[4])
  assert.equal(rows[1].dataset.local, "p2")
  assert.equal(rows[1].style.getPropertyValue("--local-highlight"), colors[7])
  assert.equal(rows[2].dataset.local, undefined)
  assert.deepEqual(
    byID("infiniteKills").children.map((node) => node.style.color),
    [colors[4], colors[7]],
  )
  infinity.close()
})

test("Infinity local tank labels use both callsigns and retain their own halos and selected paint", () => {
  const { infinity, state, advance, labels, rings, window } = harness(undefined, true)
  infinity.start("offline", { name: "Lead", localName: "Wing", colorIndex: 4, localColorIndex: 7 })
  assert.deepEqual(
    Array.from(state().tanks, (t) => [t.name, t.colorIndex]),
    [
      ["Lead", 4],
      ["Wing", 7],
    ],
  )
  Object.assign(state().tanks[0], { x: 42, y: 42 })
  Object.assign(state().tanks[1], { x: 126, y: 42 })
  rings.length = 0
  advance(1)
  const names = labels
    .filter((label) => label.x === 0 && label.text.includes("(P"))
    .map((label) => label.text)
  assert.ok(names.includes("Lead (P1)"))
  assert.ok(names.includes("Wing (P2)"))
  assert.ok(!names.includes("YOU"))
  const colors = window.leqraInfinityArt.colors
  assert.deepEqual(
    rings.filter((ring) => ring.r === 34).map((ring) => ring.color),
    [colors[4], colors[7], colors[4], colors[7]],
    "both local tanks use their own paint in both viewports",
  )
  state().tanks.forEach((tank) => (tank.invulnerable = 0))
  rings.length = 0
  advance(1)
  assert.deepEqual(
    rings.filter((ring) => ring.r === 25).map((ring) => ring.color),
    [colors[4], colors[7], colors[4], colors[7]],
    "persistent local halos retain the selected colors after spawn protection",
  )
  infinity.close()
})

test("Infinity header toggles the actual scoreboard and restores its disclosure state after pause", () => {
  const { infinity, byID, state, advance } = harness(undefined, true)
  infinity.start("offline", { name: "Lead", localName: "Wing", roomRules: { infinityRandomBots: false } })
  const button = byID("infiniteScoreboardBtn"),
    panel = byID("infiniteLeaderboardPanel")
  assert.equal(button.textContent, "排行榜")
  button.emit("click")
  assert.equal(panel.open, true)
  assert.equal(button.attributes["aria-expanded"], "true")
  infinity.togglePause()
  assert.equal(panel.parentElement, byID("gameSidebar"))
  infinity.togglePause()
  assert.equal(panel.parentElement, byID("infiniteStage"))
  assert.equal(panel.open, true)
  button.emit("click")
  assert.equal(panel.open, false)
  assert.equal(button.attributes["aria-expanded"], "false")
  infinity.togglePause()
  assert.equal(panel.open, true)
  assert.equal(button.attributes["aria-expanded"], "true")
  infinity.togglePause()
  assert.equal(panel.open, false)
  assert.equal(button.attributes["aria-expanded"], "false")
  panel.open = true
  panel.emit("toggle")
  assert.equal(button.attributes["aria-expanded"], "true")
  state().tanks.push(
    ...Array.from({ length: 10 }, (_, i) => ({
      id: i + 100,
      name: "Bot " + i,
      bot: true,
      score: 0,
      hp: 0,
      respawn: 10000,
    })),
  )
  advance(4)
  assert.equal(button.textContent, "排行榜")
  const counters = byID("infiniteKills").children
  assert.deepEqual(
    counters.map((node) => node.children.map((child) => child.textContent)),
    [
      ["Lead (P1)", ": ", "得分 0，排名第1"],
      ["Wing (P2)", ": ", "得分 0，排名第2"],
    ],
  )
  assert.equal(counters[0].attributes["aria-label"], "Lead (P1): 得分 0，排名第1")
  infinity.close()
})

test("tablet Infinity scores use one-line labels and retain complete accessible standings", () => {
  const { infinity, byID, advance, context } = harness(undefined, true)
  infinity.start("offline", { name: "Lead", localName: "Wing", roomRules: { infinityRandomBots: false } })
  context.document.body.classList.add("tablet-header")
  advance(4)
  let counters = byID("infiniteKills").children
  assert.equal(counters[0].children[2].textContent, "得分 0, #1")
  assert.equal(counters[1].children[2].textContent, "得分 0, #2")
  assert.equal(counters[0].attributes["aria-label"], "Lead (P1): 得分 0，排名第1")
  context.document.body.classList.remove("tablet-header")
  advance(4)
  counters = byID("infiniteKills").children
  assert.equal(counters[0].children[2].textContent, "得分 0，排名第1")
  infinity.close()
})

test("Infinity uses safe colored callsigns for both controls, scores, status, views and pause help", () => {
  const { infinity, state, byID, advance, labels, window } = harness(undefined, true)
  const name = '<LEAD & "A">' + "X".repeat(20),
    localName = "W".repeat(32),
    colors = window.leqraInfinityArt.colors
  infinity.start("offline", {
    name,
    localName,
    colorIndex: 4,
    localColorIndex: 7,
    roomRules: { infinityRandomBots: false },
  })
  const expected = [name + " (P1)", localName + " (P2)"]
  assert.deepEqual(
    Array.from(infinity.localPilots(), (pilot) => [pilot.name, pilot.color]),
    [
      [name, colors[4]],
      [localName, colors[7]],
    ],
  )
  const counters = byID("infiniteKills").children.filter(
    (node) => node.className === "infinite-personal-score",
  )
  assert.deepEqual(
    counters.map((node) => [node.children[0].textContent, node.style.color]),
    [
      [name + " (P1)", colors[4]],
      [localName + " (P2)", colors[7]],
    ],
  )
  assert.deepEqual(
    counters.map((node) => node.children[2].className),
    ["infinite-score-value", "infinite-score-value"],
  )
  assert.match(byID("infiniteControlsHint").innerHTML, /&lt;LEAD &amp; &quot;A&quot;&gt;/)
  assert.ok(!byID("infiniteControlsHint").innerHTML.includes("<LEAD"))
  for (const color of [colors[4], colors[7]])
    assert.ok(byID("infiniteControlsHint").innerHTML.includes("color:" + color))
  assert.match(byID("infiniteCanvas").attributes["aria-label"], /\(P1\).*\(P2\)/)
  assert.equal(byID("infiniteFire").attributes["aria-label"], "开火键 " + expected[0])
  advance(4)
  assert.equal(byID("infiniteStatus").hidden, true)
  assert.equal(byID("infiniteStatus").textContent, "")
  for (const [index, color] of [
    [0, colors[4]],
    [1, colors[7]],
  ])
    assert.ok(labels.some((label) => label.text === expected[index] && label.color === color))
  infinity.togglePause()
  assert.deepEqual(
    Array.from(infinity.sidebarHelp().pilots, (pilot) => [pilot.name, pilot.color]),
    [
      [name, colors[4]],
      [localName, colors[7]],
    ],
  )
  assert.deepEqual(
    Array.from(state().tanks, (tank) => tank.name),
    [name, localName],
    "presentation suffixes never change simulation callsigns",
  )
  infinity.close()
  assert.deepEqual(Array.from(infinity.localPilots()), [])
})

test("Infinity refreshes names and paint while paused without rebuilding unchanged identity rows", () => {
  const { infinity, byID, sockets, advance, window } = harness()
  infinity.start("online", { name: "Lead", localName: "Wing" })
  const socket = sockets[0],
    colors = window.leqraInfinityArt.colors
  socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  const tanks = [
    { id: 1, name: "Lead", colorIndex: 4, score: 1, rank: 1, hp: 1, x: 42, y: 42, angle: 0 },
    { id: 2, name: "Wing", colorIndex: 7, score: 0, rank: 2, hp: 1, x: 210, y: 42, angle: 0 },
  ]
  const snapshot = () => {
    socket.receive({ type: "state", tanks, leaderboard: tanks, bullets: [], players: tanks.length })
    advance(4)
  }
  snapshot()
  infinity.togglePause()
  const oldRow = byID("infiniteLeaderboard").children[0],
    oldCounter = byID("infiniteKills").children[0]
  snapshot()
  assert.equal(byID("infiniteLeaderboard").children[0], oldRow)
  assert.equal(byID("infiniteKills").children[0], oldCounter)
  Object.assign(tanks[0], { name: "New lead", colorIndex: 2 })
  Object.assign(tanks[1], { name: "New wing", colorIndex: 5 })
  snapshot()
  assert.deepEqual(
    byID("infiniteLeaderboard").children.map((row) => [standingName(row), row.style["--tank-color"]]),
    [
      ["New lead (P1)", colors[2]],
      ["New wing (P2)", colors[5]],
    ],
  )
  assert.deepEqual(
    byID("infiniteLeaderboard").children.map((row) => row.style["--local-highlight"]),
    [colors[2], colors[5]],
    "paused local highlights refresh with tank paint even without a score change",
  )
  assert.match(byID("infiniteControlsHint").innerHTML, /New lead \(P1\)/)
  assert.ok(byID("infiniteControlsHint").innerHTML.includes("color:" + colors[5]))
  assert.deepEqual(
    Array.from(infinity.localPilots(), (pilot) => pilot.name),
    ["New lead", "New wing"],
  )
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  tanks.pop()
  snapshot()
  assert.equal(byID("infiniteKills").textContent, "New lead (P1): 得分 1，排名第1")
  assert.equal(standingName(byID("infiniteLeaderboard").children[0]), "New lead (P1)")
  assert.ok(!byID("infiniteControlsHint").textContent.includes("(P2)"))
  assert.equal(infinity.localPilots().length, 1)
  infinity.close()
})

test("public Infinity sends selected paint for both pilots and preserves valid palette zero", () => {
  const { infinity, sockets } = harness()
  infinity.start("online", { name: "Lead", localName: "Wing", colorIndex: 0, localColorIndex: 7 })
  sockets[0].emit("open")
  assert.deepEqual(
    [
      sockets[0].sent[0].name,
      sockets[0].sent[0].localName,
      sockets[0].sent[0].colorIndex,
      sockets[0].sent[0].localColorIndex,
    ],
    ["Lead", "Wing", 0, 7],
  )
  infinity.close()
  infinity.start("online", { colorIndex: -1, localColorIndex: 99 })
  sockets[1].emit("open")
  assert.equal(sockets[1].sent[0].colorIndex, undefined)
  assert.equal(sockets[1].sent[0].localColorIndex, undefined)
  infinity.close()
  infinity.start("online", {
    code: "PRIVATE",
    token: "secret",
    localName: "Wing",
    colorIndex: 4,
    localColorIndex: 7,
  })
  sockets[2].emit("open")
  assert.equal(sockets[2].sent[0].colorIndex, undefined, "authenticated private roster owns P1 paint")
  assert.equal(sockets[2].sent[0].localColorIndex, undefined, "authenticated private roster owns P2 paint")
})

test("online Infinity score and rank colors track both tanks even when scores stay the same", () => {
  const { infinity, byID, sockets, advance, window } = harness()
  infinity.start("online", { localName: "Wingmate" })
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  const tanks = [
    { id: 1, colorIndex: 4, score: 7, rank: 12, hp: 1, x: 42, y: 42, angle: 0 },
    { id: 2, colorIndex: 7, score: 4, rank: 18, hp: 1, x: 126, y: 42, angle: 0 },
  ]
  const snapshot = () => socket.receive({ type: "state", tanks, bullets: [], players: 2, leaderboard: [] })
  snapshot()
  advance(4)
  const read = () =>
    byID("infiniteKills").children.filter((node) => node.className === "infinite-personal-score")
  assert.deepEqual(
    read().map((node) => [node.textContent, node.style.color]),
    [
      ["Saved pilot (P1): 得分 7，排名第12", window.leqraInfinityArt.colors[4]],
      ["Wingmate (P2): 得分 4，排名第18", window.leqraInfinityArt.colors[7]],
    ],
  )
  tanks[0].colorIndex = 2
  tanks[1].colorIndex = 5
  snapshot()
  advance(4)
  assert.deepEqual(
    read().map((node) => node.style.color),
    [window.leqraInfinityArt.colors[2], window.leqraInfinityArt.colors[5]],
  )
  infinity.close()
})

test("the offline Infinity leaderboard caps at ten and updates when tanks leave", () => {
  const { infinity, state, byID, advance } = harness(undefined, true)
  infinity.start("offline", {
    roomRules: { teamMode: "ffa" },
    roster: Array.from({ length: 11 }, (_, id) => ({ id, kind: "bot", name: "Bot " + id })),
  })
  const world = state()
  world.nextPickup = world.nextBot = Infinity
  assert.equal(byID("infiniteLeaderboard").children.length, 10)
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  const tanks = world.tanks
  world.tanks = tanks.slice(0, 10)
  advance(4)
  assert.equal(byID("infiniteLeaderboard").children.length, 10)
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  world.tanks = tanks.slice(0, 11)
  advance(4)
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  world.tanks = world.tanks.slice(0, 8)
  advance(4)
  assert.equal(byID("infiniteLeaderboard").children.length, 8)
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  infinity.close()
})

test("the private Infinity leaderboard keeps its name as the arena count changes", () => {
  const { infinity, byID, sockets, advance } = harness()
  infinity.start("online", { code: "PRIVATE", token: "secret" })
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  const leaders = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    name: "Tank " + i,
    score: 10 - i,
    colorIndex: i % 8,
  }))
  const pilot = { ...leaders[0], hp: 1, x: 42, y: 42, angle: 0 }
  for (const count of [11, 10, 11]) {
    socket.receive({
      type: "state",
      tanks: [pilot],
      bullets: [],
      players: 1,
      tankCount: count,
      leaderboard: leaders,
    })
    advance(4)
    assert.equal(byID("infiniteLeaderboard").children.length, 10)
    assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  }
  infinity.close()
})

test("public Infinity keeps the top ten and appends local standings with their real ranks", () => {
  const { infinity, byID, sockets, advance } = harness()
  infinity.start("online", { localName: "Wingmate" })
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  const local = [1, 2].map((id) => ({
    id,
    name: "Local " + id,
    score: -1,
    rank: 13 - id,
    hp: 1,
    x: 42 * id,
    y: 42,
    angle: 0,
  }))
  const leaders = Array.from({ length: 10 }, (_, i) => ({
    id: i + 100,
    name: "Leader " + i,
    score: 100 - i,
    colorIndex: i % 8,
  }))
  for (const count of [12, 20, 30]) {
    socket.receive({
      type: "state",
      tanks: local,
      bullets: [],
      players: 2,
      tankCount: count,
      leaderboard: [...leaders, ...local],
    })
    advance(4)
    assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
    const rows = byID("infiniteLeaderboard").children
    assert.equal(rows.length, 12)
    assert.ok(rows.slice(0, 10).every((row) => row.dataset.local === undefined))
    assert.deepEqual(
      rows.slice(0, 10).map((row) => standingName(row)),
      leaders.map((tank) => tank.name),
    )
    assert.deepEqual(
      rows.slice(10).map((row) => [row.value, row.dataset.local, standingName(row), standingScore(row)]),
      [
        [11, "p2", "Local 2 (P2)", -1],
        [12, "p1", "Local 1 (P1)", -1],
      ],
    )
    assert.ok(rows.slice(10).every((row) => row.className === "off-board-local"))
  }
  local.forEach((tank, i) => (tank.rank = i + 1))
  socket.receive({ type: "state", tanks: local, bullets: [], players: 2, tankCount: 2, leaderboard: local })
  advance(4)
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  assert.deepEqual(
    byID("infiniteLeaderboard").children.map((row) => row.dataset.local),
    ["p1", "p2"],
  )
  assert.ok(byID("infiniteLeaderboard").children.every((row) => row.className !== "off-board-local"))
  infinity.close()
})

test("online Infinity shows each local score and global rank outside the top ten", () => {
  for (const room of [false, true]) {
    const { infinity, byID, sockets, advance } = harness()
    infinity.start("online", { localName: "Wingmate", ...(room ? { code: "PRIVATE", token: "secret" } : {}) })
    const [socket] = sockets
    socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
    const tanks = [1, 2].map((id, i) => ({
      id,
      name: "Local " + id,
      score: -2 + i,
      rank: 12 - i,
      hp: 1,
      x: 42 * id,
      y: 42,
      angle: 0,
    }))
    const leaders = Array.from({ length: 10 }, (_, i) => ({
      id: i + 100,
      name: "Leader " + i,
      score: 100 - i,
    }))
    socket.receive({ type: "state", tanks, bullets: [], players: 2, tankCount: 12, leaderboard: leaders })
    advance(4)
    assert.equal(
      byID("infiniteKills").textContent,
      "Local 1 (P1): 得分 -2，排名第12Local 2 (P2): 得分 -1，排名第11",
    )
    const board = byID("infiniteLeaderboard")
    assert.deepEqual(
      board.children.slice(10).map((row) => [row.dataset.local, row.value]),
      [
        ["p2", 11],
        ["p1", 12],
      ],
    )
    infinity.togglePause()
    assert.equal(board.parentElement, byID("infiniteLeaderboardPanel"))
    assert.equal(byID("infiniteLeaderboardPanel").parentElement, byID("gameSidebar"))
    tanks[0].score = 200
    tanks[0].rank = 1
    tanks[1].rank = 12
    socket.receive({
      type: "state",
      tanks,
      bullets: [],
      players: 2,
      tankCount: 12,
      leaderboard: [tanks[0], ...leaders.slice(0, 9)],
    })
    advance(4)
    assert.equal(
      byID("infiniteKills").textContent,
      "Local 1 (P1): 得分 200，排名第1Local 2 (P2): 得分 -1，排名第12",
    )
    assert.equal(byID("infiniteLeaderboard").children[0].dataset.local, "p1")
    assert.equal(board.children.length, 11)
    assert.deepEqual(
      board.children.slice(10).map((row) => [row.dataset.local, row.value]),
      [["p2", 12]],
    )
    tanks[1].rank = 17
    socket.receive({
      type: "state",
      tanks,
      bullets: [],
      players: 2,
      tankCount: 20,
      leaderboard: [tanks[0], ...leaders.slice(0, 9)],
    })
    advance(4)
    assert.equal(board.children[10].value, 17, "rank-only changes refresh the appended marker while paused")
    socket.receive({ type: "welcome", id: 1, seed: 0 })
    socket.receive({
      type: "state",
      tanks: [tanks[0]],
      bullets: [],
      players: 1,
      tankCount: 19,
      leaderboard: [tanks[0], ...leaders.slice(0, 9)],
    })
    advance(4)
    assert.equal(board.children.length, 10, "a removed second controller leaves no stale personal row")
    infinity.close()
  }
  const { infinity, byID, sockets, advance } = harness()
  infinity.start("online")
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 1, score: 7, rank: 23, hp: 1, x: 42, y: 42, angle: 0 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  advance(4)
  assert.equal(byID("infiniteKills").textContent, "Saved pilot (P1): 得分 7，排名第23")
  assert.deepEqual(
    byID("infiniteLeaderboard").children.map((row) => [row.value, row.dataset.local]),
    [[23, "p1"]],
  )
  infinity.close()
})

test("offline Infinity local ranks follow the full scoreboard including ties and deaths", () => {
  const { infinity, state, byID, advance } = harness(undefined, true)
  infinity.start("offline", {
    localName: "Wingmate",
    roomRules: { teamMode: "ffa" },
    roster: Array.from({ length: 11 }, (_, id) => ({ id, kind: "bot", name: "Bot " + id })),
  })
  const world = state(),
    [first, second, ...bots] = world.tanks
  world.nextPickup = world.nextBot = Infinity
  first.invulnerable = second.invulnerable = 1000
  first.score = -2
  second.score = -1
  bots.forEach((bot) => {
    bot.score = 10
    bot.hp = 0
    bot.respawn = 1000
  })
  advance(4)
  assert.equal(
    byID("infiniteKills").textContent,
    "Saved pilot (P1): 得分 -2，排名第13Wingmate (P2): 得分 -1，排名第12",
  )
  assert.deepEqual(
    byID("infiniteLeaderboard")
      .children.slice(10)
      .map((row) => [row.value, row.dataset.local]),
    [
      [12, "p2"],
      [13, "p1"],
    ],
  )
  first.score = second.score = 10
  advance(4)
  assert.equal(
    byID("infiniteKills").textContent,
    "Saved pilot (P1): 得分 10，排名第1Wingmate (P2): 得分 10，排名第2",
  )
  assert.equal(
    byID("infiniteLeaderboard").children.length,
    10,
    "local leaders are not duplicated below the top ten",
  )
  first.score = -1
  first.hp = 0
  first.respawn = 1000
  advance(4)
  assert.equal(
    byID("infiniteKills").textContent,
    "Saved pilot (P1): 得分 -1，排名第13Wingmate (P2): 得分 10，排名第1",
  )
  assert.deepEqual(
    byID("infiniteLeaderboard")
      .children.slice(10)
      .map((row) => [row.value, row.dataset.local]),
    [[13, "p1"]],
  )
  infinity.close()
})

test("opening offline Infinity pause refreshes local rows before the next HUD frame", () => {
  const { infinity, state, byID } = harness(undefined, true)
  infinity.start("offline", {
    localName: "Twin",
    name: "Twin",
    roomRules: { teamMode: "ffa" },
    roster: Array.from({ length: 11 }, (_, id) => ({ id, kind: "bot", name: "Bot " + id })),
  })
  const [first, second, ...bots] = state().tanks
  first.score = -2
  second.score = -1
  bots.forEach((bot) => (bot.score = 1))
  infinity.togglePause()
  const rows = byID("infiniteLeaderboard").children
  assert.equal(byID("infiniteLeaderboardPanel").parentElement, byID("gameSidebar"))
  assert.equal(rows.length, 12)
  assert.deepEqual(
    rows.slice(10).map((row) => [row.value, standingName(row)]),
    [
      [12, "Twin (P2)"],
      [13, "Twin (P1)"],
    ],
  )
  infinity.close()
})

test("roaming room bots use the fixed difficulty or roll up to it", () => {
  for (const [randomDifficulty, expected] of [
    [false, "hard"],
    [true, "normal"],
  ]) {
    const { infinity, state, advance } = harness(undefined, true)
    infinity.start("offline", {
      roomRules: {
        teamMode: "ffa",
        infinityRandomBots: true,
        infinityBotDifficulty: "hard",
        infinityRandomDifficulty: randomDifficulty,
      },
    })
    advance(90)
    const bots = state().tanks.filter((tank) => tank.bot)
    assert.ok(bots.length > 0 && bots.every((bot) => bot.ambient && bot.difficulty === expected))
    infinity.close()
  }
})

test("offline Infinity ends distant roaming lives without awarding kills and starts fresh near humans", () => {
  const { infinity, state, advance } = harness(undefined, true)
  infinity.start("offline")
  const world = state(),
    pilot = world.tanks[0]
  world.nextPickup = Infinity
  pilot.invulnerable = 10000
  for (let i = 0; i < 24; i++) {
    world.nextBot = 0
    advance()
  }
  const bots = world.tanks.filter((t) => t.ambient)
  assert.equal(bots.length, 16)
  const recycled = bots.at(-1),
    serial = recycled.spawnSerial
  recycled.score = 7
  pilot.x = pilot.y = 10000
  world.nextBot = Infinity
  const score = pilot.score
  advance()
  assert.equal(world.tanks.filter((t) => t.ambient).length, 0)
  assert.equal(pilot.score, score)
  assert.equal(recycled.score, 7, "retirement itself is not a death penalty")
  world.nextBot = 0
  advance()
  const reborn = world.tanks.find((t) => t.ambient)
  assert.equal(reborn, recycled)
  assert.equal(reborn.spawnSerial, serial + 1)
  assert.equal(reborn.score, 7, "retirement never fabricates a death or score penalty")
  assert.ok(Math.hypot(reborn.x - pilot.x, reborn.y - pilot.y) < 7 * 84)
  const life = reborn.spawnSerial
  Object.assign(pilot, { hp: 0, respawn: 100 })
  world.nextBot = 0
  advance()
  assert.ok(world.tanks.includes(reborn))
  assert.equal(
    reborn.spawnSerial,
    life,
    "a nearby connected human still anchors the existing life while respawning",
  )
  infinity.close()
})

test("offline Infinity pools surplus bots without losing identity, death timers, or late kill credit", () => {
  const { infinity, state, advance } = harness(undefined, true)
  infinity.start("offline", { localName: "Wingmate" })
  const world = state(),
    [pilot, second] = world.tanks,
    secondSeat = world.local
  world.nextPickup = Infinity
  pilot.invulnerable = second.invulnerable = 10000
  for (let i = 0; i < 32; i++) {
    world.nextBot = 0
    advance()
  }
  const bots = world.tanks.filter((tank) => tank.ambient),
    serial = world.lastBot
  assert.ok(bots.length > 24 && bots.length <= 32)
  const pooledDead = bots[16]
  Object.assign(pooledDead, { hp: 0, respawn: 1, score: 3 })
  world.tanks = world.tanks.filter((tank) => tank !== second)
  world.controllers.pop()
  world.local = null
  world.nextBot = Infinity
  advance()
  assert.equal(world.tanks.filter((tank) => tank.ambient).length, 16)
  assert.equal(world.botPool.length, bots.length - 16)
  assert.ok(world.botPool.includes(pooledDead))
  const target = bots[0]
  Object.assign(target, { x: pilot.x + 8 * 84, y: pilot.y, invulnerable: 0 })
  world.bullets.push({
    id: 999,
    kind: "cannon",
    owner: pooledDead.id,
    ownerName: pooledDead.name,
    team: 0,
    x: target.x - 40,
    y: target.y,
    vx: 1128,
    vy: 0,
    r: 14,
    life: 1,
    age: 0.2,
    bounces: 0,
    trail: [],
  })
  advance()
  assert.equal(target.hp, 0)
  assert.equal(pooledDead.score, 4)
  advance(65)
  world.local = secondSeat
  world.controllers.push(secondSeat)
  world.tanks.splice(1, 0, second)
  for (let i = 0; i < 20; i++) {
    world.nextBot = 0
    advance()
  }
  assert.ok(world.tanks.filter((tank) => tank.ambient).length >= bots.length)
  assert.equal(world.botPool.length, 0)
  assert.ok(world.lastBot <= serial + 1)
  assert.ok(world.tanks.includes(pooledDead))
  assert.equal(pooledDead.hp, 1, "pooled death time elapses before reactivation")
  assert.equal(pooledDead.score, 4)
  assert.equal(pooledDead.name, "Bot 17")
  infinity.close()
})

test("offline room Infinity passes allied tanks and freezes on the first team score target", () => {
  const { infinity, byID, state, advance } = harness(undefined, true)
  infinity.start("offline", {
    primaryId: 0,
    localId: 1,
    localName: "Wingmate",
    roster: [
      { id: 0, team: 1 },
      { id: 1, team: 1 },
    ],
    roomRules: { teamMode: "teams", teamNames: ["Blue", "Red"], teamColors: [3, 5], infinityTarget: 1 },
  })
  state().tanks.forEach((tank) => {
    tank.invulnerable = 0
    tank.spawnProtected = false
  })
  const world = state(),
    [pilot, local] = world.tanks,
    arena = byID("infiniteArena")
  world.nextBot = world.nextPickup = Infinity
  Object.assign(pilot, { x: 100, y: 100, angle: 0, power: "laser", charges: 3, powerTime: 4 })
  Object.assign(local, { x: 160, y: 100, invulnerable: 0 })
  world.tanks.push({ ...local, id: "opponent", name: "Opponent", x: 220, team: 2, score: 0 })
  arena.emit("keydown", { code: "KeyQ" })
  advance()
  assert.equal(local.hp, 1, "friendly fire is disabled")
  assert.equal(pilot.colorIndex, 3)
  assert.deepEqual(Array.from(world.teamScores), [1, -1, 0, 0])
  assert.equal(world.result.name, "Blue")
  advance() // The beam/contact frame must precede the result overlay.
  assert.equal(byID("infiniteResultTitle").textContent, "Blue wins")
  assert.equal(byID("infiniteResult").open, true)
  const finish = world.time
  advance(180)
  assert.equal(world.time, finish)
  byID("infiniteResultExit").emit("click")
  assert.equal(arena.open, false)
})

test("Infinity laser pierces the whole lane before resolving a target score win", () => {
  const { infinity, state, window } = harness(undefined, true)
  infinity.start("offline", { roomRules: { infinityTarget: 1 } })
  const world = state(),
    pilot = world.tanks[0]
  world.nextPickup = world.nextBot = Infinity
  Object.assign(pilot, {
    x: 100,
    y: 100,
    angle: 0,
    power: "laser",
    charges: 3,
    powerTime: 4,
    invulnerable: 0,
    spawnProtected: false,
  })
  const targets = [400, 200, 300].map((x, i) => ({
    ...pilot,
    id: 10 + i,
    name: "TARGET " + i,
    x,
    power: "",
    team: 0,
    score: 0,
  }))
  const shield = {
    ...pilot,
    id: 20,
    name: "SHIELD",
    x: 150,
    power: "",
    shield: 10,
    shieldCharges: 3,
    team: 0,
    score: 0,
  }
  const protectedTank = {
    ...pilot,
    id: 21,
    name: "PROTECTED",
    x: 250,
    power: "",
    invulnerable: 1,
    team: 0,
    score: 0,
  }
  world.tanks.push(...targets, shield, protectedTank)
  window.testFire(world, pilot)
  assert.ok(targets.every((t) => t.hp === 0))
  assert.equal(shield.hp, 1)
  assert.equal(shield.shieldCharges, 2)
  assert.equal(protectedTank.hp, 1)
  assert.equal(pilot.score, 3)
  assert.equal(world.result.score, 3)
  assert.equal(pilot.charges, 2)
  infinity.close()
})

test("Infinity grenade resolves every winning blast victim before freezing the result", () => {
  for (const teams of [false, true]) {
    const h = harness(undefined, true)
    h.infinity.start("offline", { roomRules: { teamMode: teams ? "teams" : "ffa", infinityTarget: 1 } })
    const world = h.state(),
      pilot = world.tanks[0]
    world.nextPickup = world.nextBot = Infinity
    Object.assign(pilot, { x: 100, y: 100, team: teams ? 1 : 0, invulnerable: 0, spawnProtected: false })
    const victims = [130, 140, 150].map((x, i) => ({
      ...pilot,
      id: 10 + i,
      name: "Victim " + i,
      x,
      team: teams ? 2 : 0,
      score: 0,
    }))
    world.tanks.push(...victims)
    const bullet = {
      id: 1,
      owner: pilot.id,
      team: pilot.team,
      ownerName: pilot.name,
      x: 120,
      y: 100,
      kind: "grenade",
      color: pilot.color,
      r: 6,
      life: 1,
    }
    h.window.testDetonate(world, bullet)
    assert.ok(victims.every((tank) => tank.hp === 0 && tank.score === -1))
    assert.equal(pilot.hp, 0)
    assert.equal(pilot.score, 2)
    assert.equal(world.result.score, 2)
    assert.equal(bullet.dead, true)
    assert.equal(world.volleyDepth, 0)
    if (teams) assert.deepEqual(Array.from(world.teamScores), [2, -3, 0, 0])
    h.infinity.close()
  }
})

test("Infinity remote grenade trigger resolves its complete bank before winning", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityTarget: 1 } })
  const world = h.state(),
    pilot = world.tanks[0]
  world.nextPickup = world.nextBot = Infinity
  Object.assign(pilot, {
    x: 100,
    y: 100,
    invulnerable: 0,
    spawnProtected: false,
    ammoEpoch: 4,
    grenadeEpoch: 3,
  })
  const victims = [100, 700, 1300].map((x, i) => ({ ...pilot, id: 10 + i, name: "Victim " + i, x, score: 0 }))
  world.tanks.push(...victims)
  world.bullets = victims.map((tank, i) => ({
    id: i + 1,
    owner: pilot.id,
    team: pilot.team,
    ownerName: pilot.name,
    x: tank.x,
    y: 100,
    kind: "grenade",
    color: pilot.color,
    r: 6,
    life: 1,
    ammoEpoch: pilot.grenadeEpoch,
  }))
  h.window.testWeaponControl(world, pilot, true, true)
  assert.ok(victims.every((tank) => tank.hp === 0))
  assert.ok(world.bullets.every((bullet) => bullet.dead))
  assert.equal(pilot.hp, 0)
  assert.equal(pilot.score, 2)
  assert.equal(world.result.score, 2)
  assert.equal(world.volleyDepth, 0)
  const later = { ...world.bullets[0], id: 99, dead: false }
  world.bullets.push(later)
  h.window.testWeaponControl(world, pilot, true, true)
  assert.equal(later.dead, false, "completed result ignores a later trigger")
  h.infinity.close()
})

test("Infinity uses the team score after applying both friendly fire and self damage", () => {
  for (const weapon of ["laser", "grenade"]) {
    const h = harness(undefined, true)
    h.infinity.start("offline", { roomRules: { teamMode: "teams", infinityTarget: 1, friendlyFire: true } })
    const world = h.state(),
      pilot = world.tanks[0]
    world.nextPickup = world.nextBot = Infinity
    world.maze.wallsNear = () => [{ x: 212, y: 80, w: 8, h: 40 }]
    Object.assign(pilot, {
      x: 100,
      y: 100,
      angle: 0,
      team: 1,
      power: weapon,
      charges: 3,
      powerTime: 10,
      invulnerable: 0,
      spawnProtected: false,
    })
    const targets = [2, 1].map((team, i) => ({
      ...pilot,
      id: 10 + i,
      name: "Target " + i,
      x: 150 + i * 20,
      team,
      score: 0,
    }))
    world.tanks.push(...targets)
    if (weapon === "laser") h.window.testFire(world, pilot)
    else
      h.window.testDetonate(world, {
        id: 1,
        owner: pilot.id,
        team: 1,
        ownerName: pilot.name,
        x: 140,
        y: 100,
        kind: "grenade",
        color: pilot.color,
        r: 6,
        life: 1,
      })
    assert.ok(targets.every((tank) => tank.hp === 0))
    assert.equal(pilot.hp, 0)
    assert.equal(pilot.score, 1)
    assert.deepEqual(Array.from(world.teamScores), [0, -1, 0, 0])
    assert.ok(!world.result)
    h.infinity.close()
  }
})

test("offline Infinity spawns every pickup and equips a collected grenade", () => {
  const { infinity, state, advance, window } = harness("file:///leqra/index.html")
  infinity.start("offline")
  const world = state(),
    tank = world.tanks[0],
    seen = new Set()
  world.nextBot = Infinity
  for (let i = 0; i < 90; i++) {
    world.pickups.length = 0
    world.nextPickup = 0
    advance()
    for (const pickup of world.pickups) {
      seen.add(pickup.type)
      if (pickup.type !== "grenade" || tank.power === "grenade") continue
      const { x, y } = tank
      Object.assign(tank, { x: pickup.x, y: pickup.y })
      advance()
      assert.equal(tank.power, "grenade")
      assert.equal(tank.charges, 3)
      Object.assign(tank, { x, y })
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(window.leqraInfinityArt.powers).sort())
})

test("offline Infinity awards the kill and keeps the death penalty after respawn", () => {
  const { infinity, byID, state, advance } = harness(undefined, true)
  infinity.start("offline")
  while (state().tanks.length === 1) advance()
  state().nextBot = Infinity
  const status = byID("infiniteStatus")
  for (let i = 0; i < 480 && state().tanks[0].hp; i++) advance()
  assert.equal(state().tanks[0].hp, 0)
  assert.equal(status.hidden, true)
  advance(4)
  assert.equal(byID("infiniteKills").textContent, "Saved pilot (P1): 得分 -1，排名第2")
  const rows = byID("infiniteLeaderboard").children
  assert.deepEqual([standingName(rows[0]), standingScore(rows[0])], ["Bot 1", 1])
  assert.deepEqual([standingName(rows[1]), standingScore(rows[1])], ["Saved pilot (P1)", -1])
  const notice = byID("infiniteDeathNotice1")
  assert.equal(notice.textContent, "击毁者 Bot 1")
  assert.equal(notice.hidden, false)
  advance(64)
  assert.equal(status.hidden, true)
  assert.equal(state().tanks[0].hp, 1)
  assert.equal(byID("infiniteKills").textContent, "Saved pilot (P1): 得分 -1，排名第2")
  assert.equal(notice.hidden, true)
})

test("offline Infinity respawns Player 2 in 60 ticks and clears just their death notice", () => {
  const { infinity, byID, state, advance } = harness(undefined, true)
  infinity.start("offline", { name: "PILOT ONE", localName: "PILOT TWO", roomRules: {} })
  state().tanks.forEach((tank) => {
    tank.invulnerable = 0
    tank.spawnProtected = false
  })
  const [first, second] = state().tanks
  Object.assign(first, { x: 100, y: 100, angle: 0, power: "laser", powerTime: 3, charges: 1 })
  Object.assign(second, { x: 166, y: 100, invulnerable: 0 })
  byID("infiniteArena").emit("keydown", { code: "KeyQ" })
  advance()
  byID("infiniteArena").emit("keyup", { code: "KeyQ" })
  assert.equal(second.respawn, 1)
  const notice = byID("infiniteDeathNotice2")
  assert.equal(notice.textContent, "击毁者 PILOT ONE")
  assert.equal(byID("infiniteDeathNotice1").hidden, true)
  advance(59)
  assert.equal(second.hp, 0)
  assert.equal(notice.hidden, false)
  advance()
  assert.equal(second.hp, 1)
  assert.equal(second.killedBy, "")
  assert.equal(second.killedByColor, "")
  advance(2)
  assert.equal(notice.hidden, true)
})

test("offline Infinity keeps an old grenade armed through a held-fire respawn", () => {
  const { infinity, byID, state, advance } = harness(undefined, true)
  infinity.start("offline", { roomRules: {} })
  state().tanks.forEach((tank) => {
    tank.invulnerable = 0
    tank.spawnProtected = false
  })
  const world = state(),
    pilot = world.tanks[0],
    arena = byID("infiniteArena")
  Object.assign(pilot, { power: "grenade", powerTime: 3, charges: 1 })
  arena.emit("keydown", { code: "KeyQ" })
  advance()
  const grenade = world.bullets.find((b) => b.kind === "grenade")
  assert.ok(grenade)
  Object.assign(pilot, { alive: false, hp: 0, respawn: 1 })
  advance(60)
  assert.equal(pilot.hp, 1)
  assert.ok(world.bullets.includes(grenade), "held Fire must not detonate the previous life’s grenade")
  arena.emit("keyup", { code: "KeyQ" })
  advance(60)
  arena.emit("keydown", { code: "KeyQ" })
  advance()
  assert.ok(
    world.bullets.includes(grenade),
    "a fresh press leaves the previous ammo cycle on its natural fuse",
  )
  assert.ok(grenade.life < 8 && grenade.life > 7)
  infinity.close()
})

test("Infinity prediction keeps render corrections on the authoritative side of a wall", () => {
  const { infinity, state } = harness()
  infinity.start("offline", { roomRules: {} })
  const world = state(),
    pilot = world.tanks[0]
  const wall = world.maze.wallsNear(-84, -84, 168, 168).find((w) => w.axis === "v")
  assert.ok(wall)
  const y = wall.y + wall.h / 2
  world.predictor.reset({ ...pilot, x: wall.x + 31, y })
  world.predictor.reconcile({ ...pilot, x: wall.x - 17, y })
  assert.equal(world.predictor.offset.x, 48)
  assert.ok(world.predictor.visual(0).x <= wall.x - 17)
})

test("simultaneous Infinity laser hits rotate priority between live actors", () => {
  for (const winner of [0, 1]) {
    const { infinity, byID, state, advance } = harness(undefined, true)
    infinity.start("offline")
    const world = state()
    world.nextPickup = world.nextBot = Infinity
    world.time = (1 - winner) / 60
    const pilot = world.tanks[0]
    Object.assign(pilot, {
      x: 42,
      y: 42,
      angle: 0,
      power: "laser",
      powerTime: 3,
      charges: 1,
      invulnerable: 0,
    })
    const bot = { ...pilot, id: "bot-1", name: "Bot", bot: true, x: 126, angle: Math.PI }
    world.tanks.push(bot)
    byID("infiniteArena").emit("keydown", { code: "KeyQ" })
    advance()
    assert.equal(world.tanks[winner].score, 1)
    assert.equal(world.tanks[1 - winner].score, -1)
    infinity.close()
  }
})

test("offline Infinity grenades steer at the full missile rate", () => {
  const { infinity, state, advance } = harness(undefined, true)
  infinity.start("offline")
  const world = state(),
    pilot = world.tanks[0]
  world.nextPickup = world.nextBot = Infinity
  const target = { ...pilot, id: "target", x: 175, y: 240, invulnerable: 0 }
  world.tanks.push(target)
  const shots = ["homing", "grenade"].map((kind, id) => ({
    id,
    kind,
    owner: pilot.id,
    x: 100,
    y: 100,
    vx: kind === "grenade" ? 205 : 235,
    vy: 0,
    r: kind === "grenade" ? 6 : 5,
    age: 0.2,
    life: 1,
    bounces: 0,
    seekDelay: 0,
    target: null,
    trail: [],
  }))
  world.bullets.push(...shots)
  advance()
  const [missile, grenade] = shots
  assert.equal(missile.target, target.id)
  assert.equal(grenade.target, target.id)
  const missileTurn = Math.atan2(missile.vy, missile.vx)
  assert.ok(Math.abs(missileTurn - 4.8 / 60) < 1e-12)
  assert.ok(Math.abs(Math.atan2(grenade.vy, grenade.vx) - missileTurn) < 1e-12)
  infinity.close()
})

test("offline Infinity Cannon passes through walls and expires after 5.3 seconds", () => {
  const flightTime = 5.3,
    speed = 1128,
    flightTicks = Math.round(flightTime * 60)
  for (const offset of [-4, 4]) {
    const { infinity, byID, state, advance, loadouts } = harness(undefined, true)
    infinity.start("offline", { localName: "Wingmate" })
    state().tanks.forEach((tank) => {
      tank.invulnerable = 0
      tank.spawnProtected = false
    })
    const world = state(),
      [pilot, target] = world.tanks
    world.nextPickup = world.nextBot = Infinity
    Object.assign(pilot, {
      x: 100,
      y: 100,
      angle: 0,
      power: "cannon",
      powerTime: 3,
      charges: 3,
      ghostTime: 2,
    })
    world.maze.wallsNear = () => [
      { x: 96, y: 78, w: 8, h: 48 },
      { x: 151, y: 78, w: 8, h: 48 },
    ]
    Object.assign(target, { x: 100 + 32 + flightTime * speed + 17 + 14 + offset, y: 100, invulnerable: 0 })
    const arena = byID("infiniteArena")
    arena.emit("keydown", { code: "KeyQ" })
    advance()
    arena.emit("keyup", { code: "KeyQ" })
    advance(flightTicks - 2)
    assert.equal(world.bullets.length, 1)
    assert.equal(world.bullets[0].bounces, 0)
    assert.equal(
      loadouts[1].projectiles.ammo,
      0,
      "expired Ghost and Cannon refill without removing the flying shell",
    )
    assert.equal(target.hp, 1)
    advance()
    assert.equal(world.bullets.length, 0)
    assert.equal(target.hp, offset < 0 ? 0 : 1)
    assert.equal(pilot.hp, 1)
    advance(2)
    assert.equal(loadouts[1].projectiles.ammo, 0)
    infinity.close()
  }
})

test("offline Infinity reflects every phased wall-facing weapon and preserves shot accounting", () => {
  for (const phase of ["ghost", "starman"])
    for (const power of ["", "rapid", "scatter", "homing", "grenade", "laser", "cannon"])
      for (const embedded of [false, true]) {
        const label = [phase, power || "regular", embedded ? "embedded" : "face"].join("/"),
          h = harness(undefined, true)
        h.infinity.start("offline", { localName: "Target" })
        const world = h.state(),
          [pilot, target] = world.tanks
        world.nextPickup = world.nextBot = Infinity
        for (const t of world.tanks) Object.assign(t, { invulnerable: 0, spawnProtected: false })
        Object.assign(pilot, { x: embedded ? 105 : 100, y: 100, angle: 0 })
        Object.assign(target, { x: 141, y: 100 })
        world.maze.wallsNear = () => [{ x: 101, y: 80, w: 8, h: 50 }]
        h.window.leqraInfinityArt.grantPower(pilot, phase, 15, 8)
        if (power) h.window.leqraInfinityArt.grantPower(pilot, power, 15, 8)
        const charges = pilot.charges,
          rounds = pilot.machineRounds
        h.window.testFire(world, pilot)
        if (phase === "starman") {
          assert.equal(pilot.charges, charges, label)
          assert.equal(pilot.machineRounds, rounds, label)
        } else if (power === "rapid") assert.equal(pilot.machineRounds, rounds - 1, label)
        else if (power) assert.equal(pilot.charges, charges - 1, label)
        if (power === "cannon") {
          assert.equal(target.hp, 0, label + " penetrates")
          h.infinity.close()
          continue
        }
        assert.equal(target.hp, 1, label + " does not tunnel forward")
        if (power === "laser") {
          const beam = world.visualEffects.find((e) => e.kind === "laser")
          assert.ok(beam, label + " fires")
          assert.ok(beam.points[1].x < beam.points[0].x, label + " reflects")
        } else {
          assert.equal(world.lastBullet, power === "scatter" ? 3 : 1, label + " fires")
          assert.equal(world.bullets.length, power === "scatter" ? 3 : 1, label)
          for (const bullet of world.bullets) {
            assert.equal(bullet.bounces, 1, label)
            assert.ok(bullet.vx < 0, label)
          }
        }
        h.infinity.close()
      }
})

test("online Infinity previews Cannon shots from inside a wall", () => {
  const { infinity, byID, state, sockets, sounds } = harness(undefined, true)
  infinity.start("online")
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 4, seed: 0 })
  socket.receive({
    type: "state",
    tick: 2,
    tanks: [{ id: 4, x: 100, y: 100, angle: 0, hp: 1, power: "cannon", charges: 3, ghostTime: 2 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  state().maze.wallsNear = () => [{ x: 96, y: 78, w: 8, h: 48 }]
  byID("infiniteArena").emit("keydown", { code: "KeyQ" })
  assert.ok(sounds.includes("shot:cannon"))
  assert.ok(socket.sent.at(-1).fire)
  infinity.close()
})

test("offline Infinity spawn protection blocks all weapons without spending ammunition", () => {
  for (const power of ["", "rapid", "scatter", "homing", "grenade", "laser", "cannon"]) {
    const h = harness(undefined, true)
    h.infinity.start("offline", { roomRules: {} })
    const world = h.state(),
      tank = world.tanks[0],
      arena = h.byID("infiniteArena")
    world.nextPickup = world.nextBot = Infinity
    if (power) h.window.leqraInfinityArt.grantPower(tank, power, 15, 8)
    const before = { charges: tank.charges || 0, rounds: tank.machineRounds || 0 }
    arena.emit("keydown", { code: "KeyQ" })
    h.advance(10)
    assert.equal(world.lastBullet, 0, power)
    assert.equal(tank.cooldown, 0, power)
    assert.equal(tank.recoil, 0, power)
    assert.deepEqual({ charges: tank.charges, rounds: tank.machineRounds }, before, power)
    assert.ok(!h.sounds.some((sound) => sound.startsWith("shot:")), power)
    arena.emit("keyup", { code: "KeyQ" })
    tank.invulnerable = 1 / 60
    h.advance()
    assert.equal(tank.spawnProtected, false, power)
    arena.emit("keydown", { code: "KeyQ" })
    h.advance()
    assert.ok(
      power === "laser" ? h.sounds.includes("shot:laser") : world.lastBullet > 0,
      power + " fires after protection expires",
    )
    h.infinity.close()
  }
})

test("online Infinity waits to preview fire until spawn protection ends, while shield-hit protection permits firing", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0],
    arena = h.byID("infiniteArena")
  socket.receive({ type: "welcome", id: 4, seed: 0 })
  const packet = {
    type: "state",
    tick: 1,
    tanks: [{ id: 4, x: 100, y: 100, angle: 0, hp: 1, invulnerable: 1, spawnProtected: true }],
    bullets: [],
    players: 1,
    leaderboard: [],
  }
  socket.receive(packet)
  arena.emit("keydown", { code: "KeyQ" })
  assert.ok(!h.sounds.includes("shot:"))
  assert.equal(socket.sent.at(-1).fire, true, "authority receives held input")
  arena.emit("keyup", { code: "KeyQ" })
  packet.tick++
  packet.tanks[0].spawnProtected = false
  packet.tanks[0].invulnerable = 0.35
  socket.receive(packet)
  arena.emit("keydown", { code: "KeyQ" })
  assert.ok(h.sounds.includes("shot:"))
  h.infinity.close()
})

test("Starman contact in offline Infinity bypasses shields and spawn protection while respecting walls and hit protection", () => {
  for (const [label, protection, wall, eliminated] of [
    ["shield", 0, null, true],
    ["spawn protection", 1, null, true],
    ["shield-hit protection", 0.35, null, false],
    ["wall between centers", 0, { x: 111, y: 78, w: 8, h: 48 }, false],
    ["attacker inside wall", 0, { x: 98, y: 78, w: 8, h: 48 }, false],
  ]) {
    const { infinity, state, advance, window, sounds } = harness(undefined, true)
    infinity.start("offline")
    const world = state(),
      pilot = world.tanks[0]
    world.nextPickup = world.nextBot = Infinity
    if (wall) world.maze.wallsNear = () => [wall]
    Object.assign(pilot, { x: 100, y: 100 })
    window.leqraInfinityArt.grantPower(pilot, "starman", 15, 4)
    const target = {
      ...pilot,
      id: "target",
      x: 134,
      starmanTime: 0,
      ghostTime: 0,
      invulnerable: protection,
      spawnProtected: label === "spawn protection",
      shield: 10,
      shieldCharges: 3,
    }
    world.tanks.push(target)
    advance()
    assert.equal(target.hp, eliminated ? 0 : 1, label)
    assert.equal(target.score, eliminated ? -1 : 0, label)
    assert.equal(pilot.score, eliminated ? 1 : 0, label)
    if (eliminated) {
      assert.equal(target.respawn, 1)
      assert.ok(!sounds.includes("blast"), "contact frame precedes hit audio")
      advance()
      assert.ok(sounds.includes("blast"))
      assert.ok(!sounds.includes("grenadeblast"))
    }
    infinity.close()
  }
})

test("opposing Starman tanks mutually die without a transient Infinity target winner", () => {
  for (const [sameTeam, friendly, wall, dead] of [
    [false, false, false, true],
    [true, false, false, false],
    [true, true, false, true],
    [false, false, true, false],
  ]) {
    const h = harness(undefined, true)
    h.infinity.start("offline", {
      roomRules: {
        teamMode: sameTeam ? "teams" : "ffa",
        friendlyFire: friendly,
        infinityTarget: 1,
        infinityRandomBots: false,
      },
    })
    const w = h.state(),
      a = w.tanks[0]
    w.nextPickup = w.nextBot = Infinity
    w.maze.wallsNear = () => (wall ? [{ x: 111, y: 78, w: 8, h: 48 }] : [])
    Object.assign(a, { x: 100, y: 100, team: sameTeam ? 1 : 0, score: 0 })
    h.window.leqraInfinityArt.grantPower(a, "starman", 15, 4)
    const b = { ...a, id: "star-target", x: 134, score: 0 }
    w.tanks.push(b)
    h.advance()
    assert.equal(a.hp, dead ? 0 : 1)
    assert.equal(b.hp, dead ? 0 : 1)
    assert.equal(a.score, 0)
    assert.equal(b.score, 0)
    assert.ok(!w.result, "net-zero mutual contact cannot trigger a target-score win")
    if (dead) {
      assert.equal(a.killedBy, b.name)
      assert.equal(b.killedBy, a.name)
      assert.equal(a.respawn, 1)
      assert.equal(b.respawn, 1)
    }
    h.infinity.close()
  }
})

test("the Infinity pause menu freezes the offline simulation until Resume", () => {
  const { infinity, byID, state, advance } = harness()
  infinity.start("offline")
  const world = state(),
    before = world.time
  const arena = byID("infiniteArena"),
    pauseMenu = byID("infinitePauseMenu")
  arena.emit("keydown", { code: "Escape" })
  assert.ok(arena.open && pauseMenu.open)
  arena.emit("keydown", { code: "KeyQ" })
  advance(180)
  assert.equal(world.time, before)
  assert.equal(world.bullets.length, 0)
  byID("infiniteResumeBtn").emit("click")
  advance()
  assert.ok(!pauseMenu.open && world.time > before)
  assert.equal(world.bullets.length, 0)
  infinity.close()
})

test("Infinity pause owns the shared sidebar until resume, direct close, or exit", () => {
  const h = harness(),
    { infinity, byID } = h
  infinity.start("offline", { localName: "Wingmate" })
  const arena = byID("infiniteArena"),
    pause = byID("infinitePauseMenu")
  arena.emit("keydown", { code: "Escape" })
  assert.equal(h.sidebarParent, byID("infinitePauseSidebar"))
  assert.equal(infinity.sidebarHelp().twoPilots, true)
  assert.match(infinity.sidebarHelp().instructions, /重生时间为 1 秒/)
  byID("infiniteControlsBtn").emit("click")
  byID("introTourDialog").showModal()
  byID("infiniteResumeBtn").emit("click")
  assert.equal(h.sidebarParent, h.sidebarHome)
  assert.ok(!pause.open && !byID("controlsDialog").open && !byID("introTourDialog").open)
  assert.equal(infinity.sidebarHelp(), null)
  arena.emit("keydown", { code: "Escape" })
  pause.close()
  assert.equal(h.sidebarParent, h.sidebarHome)
  arena.emit("keydown", { code: "Escape" })
  infinity.close()
  assert.equal(h.sidebarParent, h.sidebarHome)
  assert.deepEqual(h.sidebarMoves, ["mount", "restore", "mount", "restore", "mount", "restore"])
})

test("Infinity pause borrows the actual scoreboard and restores its position and disclosure state", () => {
  const { infinity, byID } = harness()
  const panel = byID("infiniteLeaderboardPanel"),
    home = panel.parentElement,
    next = panel.nextSibling
  infinity.start("offline")
  for (const open of [false, true]) {
    panel.open = open
    byID("pauseBtn").emit("click")
    assert.equal(panel.parentElement, byID("gameSidebar"))
    assert.equal(panel.open, true)
    panel.open = false
    byID("infiniteResumeBtn").emit("click")
    assert.equal(panel.parentElement, home)
    assert.equal(panel.nextSibling, next)
    assert.equal(panel.open, open)
  }
  byID("pauseBtn").emit("click")
  infinity.close()
  assert.equal(panel.parentElement, home)
  assert.equal(panel.nextSibling, next)
})

test("online Infinity refreshes unchanged held controls with new sequences for both local pilots", () => {
  const { infinity, byID, sockets, advance } = harness(undefined, true)
  infinity.start("online", { localName: "Wing" })
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [
      { id: 1, x: 42, y: 42, angle: 0, hp: 1 },
      { id: 2, x: 210, y: 210, angle: 0, hp: 1 },
    ],
    bullets: [],
    players: 2,
    leaderboard: [],
  })
  for (const code of ["KeyW", "ArrowUp"]) byID("infiniteArena").emit("keydown", { code })
  socket.sent.length = 0
  advance(60)
  for (const local of [false, true]) {
    const inputs = socket.sent.filter((message) => message.type === "input" && !!message.local === local)
    assert.ok(inputs.length >= 6, "held movement must keep sending heartbeats")
    assert.ok(
      inputs.every((input) => input.forward),
      "the held control must stay active",
    )
    for (let i = 1; i < inputs.length; i++)
      assert.equal(inputs[i].seq, inputs[i - 1].seq + 1, "heartbeats must survive server replay checks")
  }
  infinity.close()
})

test("online Infinity sends neutral pause heartbeats and clears the respawn hold on resume", () => {
  const { infinity, byID, sockets, state, advance } = harness()
  infinity.start("online")
  const [socket] = sockets,
    arena = byID("infiniteArena"),
    menu = byID("infinitePauseMenu")
  arena.emit("keydown", { code: "Escape" })
  socket.receive({ type: "welcome", id: 4, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 4, x: 42, y: 42, angle: 0, hp: 0 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  const inputs = () => socket.sent.filter((message) => message.type === "input")
  assert.ok(inputs().at(-1).paused)
  const pauseSeq = inputs().at(-1).seq
  byID("infiniteControlsBtn").emit("click")
  advance(40)
  assert.ok(menu.open && byID("controlsDialog").open)
  assert.equal(byID("infiniteStatus").hidden, true)
  assert.ok(inputs().length > 2)
  assert.ok(inputs().every((input) => input.paused && !input.forward && !input.fire))
  byID("controlsDialog").close()
  menu.emit("cancel")
  assert.ok(!menu.open)
  assert.equal(socket.sent.at(-1).paused, false)
  assert.ok(socket.sent.at(-1).seq > pauseSeq)
  assert.ok(state().joined)
  infinity.close()
})

test("Starman keeps an equipped Infinity machine gun firing beyond its usual budget", () => {
  const { infinity, byID, state, advance, window } = harness(undefined, true)
  infinity.start("offline")
  const world = state(),
    tank = world.tanks[0],
    arena = byID("infiniteArena")
  world.nextPickup = world.nextBot = Infinity
  Object.assign(tank, { angle: 0, power: "rapid", powerTime: 0.3, machineRounds: 1, charges: 5, cooldown: 2 })
  window.leqraInfinityArt.grantPower(tank, "starman", 15, 4)
  arena.emit("keydown", { code: "KeyQ" })
  advance(200)
  assert.equal(world.lastBullet, 200)
  assert.equal(tank.power, "rapid")
  assert.equal(tank.powerTime, 0.3)
  assert.equal(tank.machineRounds, 1)
  assert.equal(tank.cooldown, 0)
  assert.ok(world.bullets.length <= window.leqraNet.MACHINE_CAPACITY)
  arena.emit("keyup", { code: "KeyQ" })
  advance(41)
  assert.equal(tank.starmanTime, 0)
  assert.ok(tank.powerTime < 0.3 && tank.powerTime > 0)
  arena.emit("keydown", { code: "KeyQ" })
  advance()
  assert.equal(world.lastBullet, 201)
  assert.equal(tank.power, "")
  assert.equal(tank.machineRounds, 0)
  infinity.close()
})

test("ordinary Infinity shells occupy the same five slots through Starman and weapon expiry", () => {
  const { infinity, state, window } = harness(undefined, true)
  infinity.start("offline")
  const w = state(), t = w.tanks[0]
  w.nextPickup = w.nextBot = Infinity
  Object.assign(t, { x: 100, y: 100, angle: 0, invulnerable: 0, spawnProtected: false })
  window.leqraInfinityArt.grantPower(t, "starman", 15, 4)
  for (let i = 0; i < 8; i++) {
    w.time += 1 / 60
    window.testFire(w, t)
  }
  assert.equal(w.bullets.length, 5)
  assert.ok(w.bullets.every((b) => !b.boosted && b.spawnSerial === t.spawnSerial))
  window.leqraInfinityArt.grantPower(t, "rapid", 15, 4)
  t.starmanTime = t.powerTime = 0.001
  window.testStep(w, 1 / 60)
  window.testFire(w, t)
  assert.equal(w.lastBullet, 5)
  w.bullets.pop()
  window.testFire(w, t)
  assert.equal(w.lastBullet, 6)
  infinity.close()
})

test("offline Infinity auto-throws held grenades on cooldown for both local pilots", () => {
  for (const local of [false, true]) {
    const h = harness(undefined, true)
    h.infinity.start("offline", { localName: "Wingmate", roomRules: { infinityRandomBots: false } })
    const w = h.state(),
      t = w.tanks[local ? 1 : 0],
      seat = local ? w.local : w,
      arena = h.byID("infiniteArena")
    w.nextBot = w.nextPickup = Infinity
    for (const tank of w.tanks) Object.assign(tank, { invulnerable: 1000, spawnProtected: false })
    h.window.leqraInfinityArt.grantPower(t, "grenade", 15, 8)
    const key = Object.keys(seat.keys).find((key) => seat.keys[key] === "fire")
    arena.emit("keydown", { code: key })
    h.advance()
    assert.equal(w.lastBullet, 1)
    h.advance(46)
    assert.equal(w.lastBullet, 1)
    h.advance(3)
    assert.equal(w.lastBullet, 2)
    assert.equal(t.charges, 1)
    h.infinity.close()
  }
})
test("offline Infinity grenade detonation consumes the hold until release", () => {
  for (const local of [false, true])
    for (const epoch of [0, 42]) {
      const h = harness(undefined, true)
      h.infinity.start("offline", { localName: "Wingmate", roomRules: { infinityRandomBots: false } })
      const w = h.state(),
        t = w.tanks[local ? 1 : 0],
        seat = local ? w.local : w,
        arena = h.byID("infiniteArena")
      w.nextBot = w.nextPickup = Infinity
      for (const tank of w.tanks)
        Object.assign(tank, {
          x: 100 + tank.colorIndex * 300,
          y: 100,
          angle: -Math.PI / 2,
          invulnerable: 1000,
          spawnProtected: false,
        })
      h.window.leqraInfinityArt.grantPower(t, "grenade", 15, 8)
      Object.assign(t, { charges: 1, ammoEpoch: epoch })
      const key = Object.keys(seat.keys).find((key) => seat.keys[key] === "fire")
      arena.emit("keydown", { code: key })
      h.advance()
      const grenade = w.bullets[0]
      assert.equal(t.grenadeEpoch, epoch)
      assert.equal(w.lastBullet, 1)
      h.advance()
      assert.equal(w.lastBullet, 1)
      h.advance(47)
      assert.equal(w.lastBullet, 2)
      assert.ok(!grenade.dead)
      arena.emit("keyup", { code: key })
      arena.emit("keydown", { code: key })
      h.advance()
      assert.ok(grenade.dead)
      assert.equal(w.lastBullet, 2, "pop never also fires")
      assert.equal(t.grenadeEpoch, undefined)
      t.cooldown = 0
      h.advance()
      assert.equal(w.lastBullet, 2, "same detonation hold cannot fire")
      arena.emit("keyup", { code: key })
      h.advance()
      arena.emit("keydown", { code: key })
      h.advance()
      assert.equal(w.lastBullet, 3, "a new press fires normally")
      h.infinity.close()
    }
})
test("offline Infinity every weapon ending automatically resumes held standard fire", () => {
  for (const power of ["rapid", "scatter", "homing", "grenade", "laser", "cannon"])
    for (const expiry of [false, true])
      for (const local of [false, true]) {
        const h = harness(undefined, true)
        h.infinity.start("offline", { localName: "Wingmate", roomRules: { infinityRandomBots: false } })
        const w = h.state(),
          t = w.tanks[local ? 1 : 0],
          seat = local ? w.local : w,
          arena = h.byID("infiniteArena")
        w.nextBot = w.nextPickup = Infinity
        for (const tank of w.tanks)
          Object.assign(tank, {
            x: 100 + tank.colorIndex * 200,
            y: 100,
            angle: -Math.PI / 2,
            invulnerable: 1000,
            spawnProtected: false,
          })
        h.window.leqraInfinityArt.grantPower(t, power, 15, 8)
        const key = Object.keys(seat.keys).find((key) => seat.keys[key] === "fire")
        if (expiry) {
          t.fireHeld = true
          t.powerTime = 0.001
          arena.emit("keydown", { code: key })
          seat.fireTap = false
        } else {
          t.charges = t.machineRounds = 1
          arena.emit("keydown", { code: key })
        }
        h.advance()
        const shots = w.lastBullet,
          label = [power, expiry, local].join("/")
        assert.equal(t.power, "", label)
        t.cooldown = 0
        h.advance()
        assert.equal(w.lastBullet, shots + 1, label + " held retry")
        h.window.leqraInfinityArt.grantPower(t, "shield", 0.001, 8)
        h.advance(2)
        assert.equal(w.lastBullet, shots + 1, label + " passive effect preserves reload")
        h.infinity.close()
      }
})
test("offline Infinity empty slots sound only on fresh presses, never while holding or when ammo is available", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const w = h.state(),
    t = w.tanks[0],
    arena = h.byID("infiniteArena")
  w.nextBot = w.nextPickup = Infinity
  Object.assign(t, { invulnerable: 1000, spawnProtected: false })
  w.bullets = Array.from({ length: 5 }, (_, i) => ({
    id: i + 1,
    owner: t.id,
    kind: "",
    spawnSerial: t.spawnSerial,
    ammoEpoch: t.ammoEpoch,
    x: 10000,
    y: 10000,
    vx: 0,
    vy: 0,
    r: 3.5,
    life: 5,
    age: 0,
    bounces: 0,
    trail: [],
  }))
  w.lastBullet = 5
  arena.emit("keydown", { code: "KeyQ" })
  h.advance()
  assert.deepEqual(h.sounds, ["dryFire"])
  h.advance(25)
  assert.equal(h.sounds.length, 1)
  assert.equal(w.lastBullet, 5)
  arena.emit("keyup", { code: "KeyQ" })
  arena.emit("keydown", { code: "KeyQ" })
  h.advance()
  assert.equal(h.sounds.filter((s) => s === "dryFire").length, 2)
  arena.emit("keyup", { code: "KeyQ" })
  w.bullets = []
  arena.emit("keydown", { code: "KeyQ" })
  h.advance()
  assert.equal(w.lastBullet, 6)
  assert.ok(h.sounds.includes("shot:"))
  assert.equal(h.sounds.filter((s) => s === "dryFire").length, 2)
  h.infinity.close()
})
test("online Infinity empty-ammo presses retain the100ms cosmetic recoil used by native clients", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const ws = h.sockets[0],
    arena = h.byID("infiniteArena")
  ws.receive({ type: "welcome", id: 4, seed: 0 })
  h.elapse(1000)
  ws.receive({
    type: "state",
    tick: 1,
    tanks: [{ id: 4, x: 42, y: 42, angle: 0, hp: 1, ammoUsed: 5, cooldown: 0 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  const w = h.state(),
    authority = JSON.stringify(w.tanks),
    painted = []
  h.window.leqraInfinityArt.hull = (skin) => painted.push(skin.recoil)
  arena.emit("keydown", { code: "KeyQ" })
  assert.equal(w.previewRecoilUntil, 1100)
  h.window.testDraw(w, 1000, 0)
  assert.equal(painted.at(-1), 1)
  h.elapse(50)
  h.window.testDraw(w, 1050, 0)
  assert.ok(Math.abs(painted.at(-1) - 0.5) < 1e-9)
  h.elapse(50)
  h.window.testDraw(w, 1100, 0)
  assert.equal(painted.at(-1), 0)
  arena.emit("keydown", { code: "KeyQ", repeat: true })
  assert.equal(w.previewRecoilUntil, 1100, "held/repeat input does not restart dry recoil")
  arena.emit("keyup", { code: "KeyQ" })
  arena.emit("keydown", { code: "KeyQ" })
  assert.equal(w.previewRecoilUntil, 1100, "too-early re-press obeys normal weapon cadence")
  arena.emit("keyup", { code: "KeyQ" })
  h.elapse(240)
  arena.emit("keydown", { code: "KeyQ" })
  assert.equal(w.previewRecoilUntil, 1440)
  assert.equal(h.sounds.filter((s) => s === "dryFire").length, 2)
  assert.ok(!h.sounds.includes("shot:"))
  assert.equal(w.pendingShotAt, -Infinity, "dry cues cannot suppress a later real shot")
  assert.equal(JSON.stringify(w.tanks), authority, "dry feedback never changes authority")
  assert.equal(w.bullets.length, 0)
  h.infinity.close()
})
test("online Infinity ages authoritative Starman only once before choosing an empty-ammo sound", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const ws = h.sockets[0]
  ws.receive({ type: "welcome", id: 4, seed: 0 })
  ws.receive({
    type: "state",
    tick: 1,
    tanks: [{ id: 4, x: 42, y: 42, angle: 0, hp: 1, power: "rapid", ammoUsed: 115, machineRounds: 0, starmanTime: 1 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  h.advance(36)
  assert.ok(h.state().predictor.state.starmanTime < 0.5)
  h.byID("infiniteArena").emit("keydown", { code: "KeyQ" })
  assert.ok(h.sounds.includes("shot:rapid"))
  assert.ok(!h.sounds.includes("dryFire"))
  h.infinity.close()
})

test("offline Infinity equips maze pickups and sounds a weapon before another frame arrives online", () => {
  const { infinity, byID, sockets, advance, state, sounds, loadouts } = harness(undefined, true)
  infinity.start("offline")
  const tank = state().tanks[0]
  state().pickups.push({ x: tank.x, y: tank.y, type: "shield", life: 30 })
  advance()
  assert.equal(tank.shieldCharges, 1)
  assert.equal(loadouts[1].tank.shieldCharges, 1)
  assert.ok(sounds.includes("pickup"))
  infinity.close()
  infinity.start("online")
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 4, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 4, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  byID("infiniteArena").emit("keydown", { code: "KeyW" })
  advance()
  assert.ok(state().predictor.state.x > 42, "local movement must precede any server acknowledgement")
  byID("infiniteArena").emit("keydown", { code: "KeyQ" })
  assert.equal(sounds.at(-1), "shot:", "local fire has immediate sound")
  assert.ok(socket.sent.at(-1).fire)
  socket.receive({
    type: "state",
    tanks: [{ id: 4, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    players: 1,
    leaderboard: [],
    effects: [{ id: 1, kind: "shot:", x: 42, y: 42, owner: 4 }],
  })
  assert.equal(
    sounds.filter((sound) => sound === "shot:").length,
    1,
    "authoritative copy must not echo the preview",
  )
  infinity.close()
})

test("online Infinity reads per-pilot combat status even when their ordnance is off-screen", () => {
  const { infinity, sockets, advance, loadouts, sounds, byID } = harness(undefined, true)
  infinity.start("online", { code: "TEAM", token: "secret", localName: "Wingmate" })
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 4, localId: 9, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [
      {
        id: 4,
        x: 42,
        y: 42,
        angle: 0,
        hp: 1,
        ammoUsed: 5,
        grenades: 1,
        grenadeLife: 7,
        cooldown: 0.4,
        cooldownTotal: 0.8,
        locked: true,
      },
      { id: 9, x: 210, y: 210, angle: 0, hp: 1, power: "laser", charges: 2, powerTime: 7 },
    ],
    bullets: [],
    players: 2,
    leaderboard: [],
  })
  advance()
  assert.equal(loadouts[1].projectiles.ammo, 5)
  assert.equal(loadouts[1].projectiles.grenades, 1)
  assert.equal(loadouts[1].projectiles.locked, true)
  assert.ok(loadouts[1].projectiles.grenadeLife < 7)
  assert.equal(loadouts[1].tank.cooldownTotal, 0.8)
  assert.ok(loadouts[1].tank.cooldown > 0 && loadouts[1].tank.cooldown < 0.4)
  assert.equal(loadouts[2].projectiles.ammo, 1)
  assert.equal(loadouts[2].projectiles.grenades, 0)
  assert.equal(loadouts[2].projectiles.locked, false)
  advance(30)
  byID("infiniteArena").emit("keydown", { code: "KeyQ" })
  assert.ok(!sounds.includes("shot:"), "detonating the off-screen grenade cannot preview a regular shot")
  infinity.close()
})

test("online Infinity follows shared homing visual and audio preferences for both pilots", () => {
  const { infinity, sockets, advance, markers, sounds, combatPrefs } = harness(undefined, true)
  infinity.start("online", { localName: "Wingmate" })
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 4, localId: 9, seed: 0 })
  const first = { id: 4, x: 42, y: 42, angle: 0, hp: 1 },
    second = { id: 9, x: 210, y: 210, angle: 0, hp: 1 }
  const grenade = { id: 1, kind: "grenade", owner: 99, target: 9, x: 210, y: 126, vx: 0, vy: 205, life: 7 }
  const snapshot = (locked1, locked2, bullets = []) =>
    socket.receive({
      type: "state",
      tanks: [
        { ...first, locked: locked1 },
        { ...second, locked: locked2 },
      ],
      bullets,
      players: 2,
      leaderboard: [],
    })
  snapshot(true, true, [grenade])
  advance()
  assert.deepEqual(
    markers.map((marker) => marker.angle),
    [-Math.PI / 2],
  )
  assert.equal(sounds.length, 4, "the visible P2 lock and offscreen P1 lock both chirp")
  assert.deepEqual(sounds.slice(0, 2), sounds.slice(2), "both local pilots use the same lock cue")
  assert.ok(sounds.every((sound) => sound.startsWith("tone:")))
  advance(4)
  assert.equal(sounds.length, 4, "a sustained lock does not retrigger")
  snapshot(false, false)
  advance(100)
  markers.length = 0
  combatPrefs.visual = false
  snapshot(false, true, [grenade])
  advance(3)
  assert.equal(markers.length, 0)
  assert.equal(sounds.length, 6, "disabling visuals does not silence the next lock")
  snapshot(false, false)
  advance(100)
  combatPrefs.visual = true
  combatPrefs.audio = false
  snapshot(false, true, [grenade])
  advance(3)
  assert.ok(markers.length > 0)
  assert.equal(sounds.length, 6, "disabling audio preserves the directional marker")
  infinity.close()
})

test("online Infinity displays only the killed local pilot’s authoritative notice", () => {
  const { infinity, sockets, byID, advance } = harness(undefined, true)
  infinity.start("online", { localName: "Wingmate" })
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 4, localId: 9, seed: 0 })
  const first = { id: 4, x: 42, y: 42, angle: 0, hp: 1, spawnSerial: 1 }
  const second = { id: 9, x: 210, y: 210, angle: 0, hp: 1, spawnSerial: 1 }
  const publish = (tanks) => {
    socket.receive({ type: "state", tanks, bullets: [], players: 2, leaderboard: [] })
    advance(3)
  }
  const p1 = byID("infiniteDeathNotice1"),
    p2 = byID("infiniteDeathNotice2")
  publish([first, { ...second, hp: 0, respawnTime: 1, killedBy: "Pilot <7>", killedByColor: "#ff83bd" }])
  assert.equal(p1.hidden, true)
  assert.equal(p2.hidden, false)
  assert.equal(p2.textContent, "击毁者 Pilot <7>")
  assert.equal(p2.children[1].style.color, "#ff83bd")
  publish([
    { ...first, hp: 0, respawnTime: 1, killedBy: "Pilot 8", killedByColor: "#75f0cb" },
    { ...second, spawnSerial: 2 },
  ])
  assert.equal(p1.textContent, "击毁者 Pilot 8")
  assert.equal(p1.children[1].style.color, "#75f0cb")
  assert.equal(p2.hidden, true)
  infinity.close()
  assert.equal(p1.hidden, true)
})

test("a match-ending Infinity kill leaves time to read the victim’s notice", () => {
  const { infinity, sockets, byID, advance } = harness(undefined, true)
  infinity.start("online")
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 4, seed: 0 })
  socket.receive({
    type: "state",
    players: 2,
    bullets: [],
    leaderboard: [],
    tanks: [{ id: 4, x: 42, y: 42, angle: 0, hp: 0, spawnSerial: 1, killedBy: "Winner" }],
    result: { id: 8, name: "Winner", score: 3 },
  })
  advance()
  const result = byID("infiniteResult")
  assert.equal(result.open, false)
  assert.equal(byID("infiniteDeathNotice1").textContent, "击毁者 Winner")
  advance(91)
  assert.equal(result.open, true)
  assert.equal(byID("infiniteResultTitle").textContent, "Winner wins")
})

test("offline Infinity draws a warning and chirps when a missile locks Player 2", () => {
  const { infinity, advance, state, loadouts, markers, sounds } = harness(undefined, true)
  infinity.start("offline", { localName: "Wingmate" })
  const world = state(),
    [, second] = world.tanks
  world.nextBot = world.nextPickup = Infinity
  second.invulnerable = 0
  world.bullets.push({
    id: 1,
    owner: "enemy",
    kind: "homing",
    x: second.x + 100,
    y: second.y,
    vx: -235,
    vy: 0,
    r: 5,
    age: 0.2,
    life: 4,
    bounces: 0,
    seekDelay: 0,
    target: null,
    trail: [],
  })
  advance(3)
  assert.equal(loadouts[1].projectiles.locked, false)
  assert.equal(loadouts[2].projectiles.locked, true)
  assert.ok(markers.length > 0 && markers.every((marker) => Math.abs(marker.angle) < 1e-6))
  assert.equal(sounds.length, 2)
  assert.ok(sounds.every((sound) => sound.startsWith("tone:")))
  infinity.close()
})

test("Infinity ignores round endings and separates tank destruction from grenade blasts", () => {
  const { infinity, sockets, state, sounds, elapse } = harness()
  infinity.start("online")
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 4, seed: 0 })
  const update = (effects) =>
    socket.receive({
      type: "state",
      tanks: [{ id: 4, x: 42, y: 42, angle: 0, hp: 1 }],
      bullets: [],
      players: 1,
      leaderboard: [],
      effects: effects.map((kind, index) => ({ id: index + 1, kind, x: 42, y: 42, owner: 4 })),
    })
  update(["roundEnd", "matchEnd"])
  assert.deepEqual(sounds, [])
  assert.equal(state().visualEffects.length, 0)
  update(["roundEnd", "matchEnd", "hit", "blast"])
  assert.deepEqual(sounds, ["blast", "grenadeblast"])
  assert.equal(
    state()
      .visualEffects.map((effect) => effect.kind)
      .join(),
    "hit,blast",
  )
  elapse(500)
  update(["roundEnd", "matchEnd", "hit", "blast", "hit"])
  assert.deepEqual(
    sounds,
    ["blast", "grenadeblast", "blast"],
    "late deaths remain the soft tank cue and do not repeat the grenade blast",
  )
  infinity.close()
})

test("Infinity refuses a breaking protocol without retrying or accepting a welcome", () => {
  for (const code of [undefined, "version_mismatch"]) {
    const { infinity, byID, sockets, state, elapse } = harness()
    const notices = []
    infinity.start("online", {
      name: "Explorer",
      code: "forest",
      token: "test-token",
      onProtocolMismatch: (message) => notices.push(message),
    })
    const [socket] = sockets
    socket.emit("open")
    assert.equal(socket.sent[0].protocol, 1)
    socket.receive(
      code
        ? { type: "error", action: "version", code, message: "Reload required", protocol: 2 }
        : { type: "welcome", version: "9.1.0", protocol: 2, id: 7, seed: 0 },
    )
    assert.equal(state().welcomed, undefined)
    assert.equal(state().failed, true)
    assert.equal(socket.readyState, 3)
    assert.equal(byID("infiniteRetry").hidden, true)
    assert.equal(notices.length, 1)
    assert.match(notices[0], code ? /Reload required/ : /重新加载/)
    elapse(20000)
    assert.equal(sockets.length, 1)
  }
})

test("private Infinity sends room credentials, honors keyboard remaps, and uses the authoritative leaderboard", () => {
  const { infinity, byID, sockets, advance } = harness()
  infinity.start("online", {
    name: "Explorer",
    code: "forest",
    token: "test-token",
    bindings: {
      forward: "KeyI",
      reverse: "KeyK",
      left: "KeyJ",
      right: "KeyL",
      fire: "KeyZ",
      fireAlt: "KeyX",
    },
  })
  const [socket] = sockets
  const arena = byID("infiniteArena")
  assert.equal(socket.url, "wss://example.test/ws/infinite")
  socket.emit("open")
  assert.deepEqual(socket.sent[0], {
    type: "join",
    version: "9.1.0",
    protocol: 1,
    name: "Explorer",
    code: "forest",
    token: "test-token",
    game_session: "primary-session",
  })
  socket.receive({ type: "welcome", version: "9.2.0", protocol: 1, id: 7, seed: 0 })
  advance()
  assert.equal(socket.sent.length, 1)
  const pilot = { id: 7, name: "Explorer", score: -1, hp: 0, x: 42, y: 42, angle: 0, colorIndex: 0 }
  socket.receive({
    type: "state",
    tanks: [pilot],
    bullets: [],
    players: 2,
    leaderboard: [{ id: 9, name: "<Distant pilot>", score: 5, colorIndex: 1 }, pilot],
  })
  advance()
  assert.equal(byID("infiniteKills").textContent, "Explorer (P1): 得分 -1，排名第0")
  assert.equal(byID("infiniteStatus").hidden, true)
  assert.equal(standingName(byID("infiniteLeaderboard").children[0]), "<Distant pilot>")
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  const distantRow = byID("infiniteLeaderboard").children[0]
  assert.equal(distantRow.style.getPropertyValue("--tank-color"), "#ff758f")
  assert.equal(distantRow.dataset.local, undefined)
  assert.equal(byID("infiniteLeaderboard").children[1].dataset.local, "p1")
  socket.receive({
    type: "state",
    tanks: [pilot],
    bullets: [],
    players: 1,
    leaderboard: [{ id: 9, name: "<Distant pilot>", score: 5, colorIndex: 4 }, pilot],
  })
  advance(4)
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  assert.equal(byID("infiniteLeaderboard").children[0].style.getPropertyValue("--tank-color"), "#ffc46b")
  arena.emit("keydown", { code: "KeyI" })
  arena.emit("keydown", { code: "KeyZ" })
  assert.equal(socket.sent.at(-1).forward, true)
  assert.equal(socket.sent.at(-1).fire, true)
  arena.emit("keyup", { code: "KeyZ" })
  assert.equal(socket.sent.at(-1).fire, false)
  infinity.close()
  assert.equal(socket.sent.at(-2).forward, false)
  assert.deepEqual(socket.sent.at(-1), { type: "leave" })
  assert.equal(socket.readyState, 3)
})

test("private Infinity automatically resumes both paused seats and ignores old inputs and effects", () => {
  const { infinity, byID, sockets, state, advance, elapse, sounds } = harness(undefined, true)
  infinity.start("online", { code: "forest", token: "secret", localName: "Wingmate" })
  const [first] = sockets,
    arena = byID("infiniteArena")
  const welcome = { type: "welcome", id: 4, localId: 9, seed: 0, generation: 3 }
  const pilots = [
    { id: 4, name: "First", score: 4, x: 42, y: 42, angle: 0, hp: 1 },
    { id: 9, name: "Second", score: -2, x: 210, y: 210, angle: 0, hp: 0 },
  ]
  const snapshot = { type: "state", tanks: pilots, players: 2, leaderboard: pilots, bullets: [] }
  first.emit("open")
  first.receive(welcome)
  first.receive(snapshot)
  advance()
  arena.emit("keydown", { code: "KeyW" })
  arena.emit("keydown", { code: "Escape" })
  first.close()
  assert.equal(arena.open, true)
  assert.equal(byID("infinitePauseMenu").open, true)
  assert.equal(byID("infiniteKills").textContent, "First (P1): 得分 4，排名第0Second (P2): 得分 -2，排名第0")
  assert.match(byID("infiniteStatus").textContent, /正在重新连接 房间无限战场/)
  assert.equal(byID("infiniteRetry").hidden, true)
  elapse(450)
  const [, duplicate] = sockets
  duplicate.emit("open")
  assert.deepEqual(duplicate.sent[0], {
    type: "join",
    version: "9.1.0",
    protocol: 1,
    name: "Saved pilot",
    code: "forest",
    token: "secret",
    game_session: "primary-session",
    local_game_session: "secondary-session",
    resume: true,
    generation: 3,
  })
  duplicate.receive({ type: "error", code: "session_active", message: "Duplicate connection" })
  elapse(900)
  const resumed = sockets.at(-1)
  assert.notEqual(resumed, duplicate)
  resumed.emit("open")
  resumed.receive({ ...welcome, resumed: true })
  resumed.receive({ ...snapshot, effects: [{ id: 1, kind: "hit", owner: 4, x: 210, y: 210 }] })
  assert.deepEqual([state().id, state().local.id], [4, 9])
  assert.deepEqual(
    resumed.sent
      .filter((input) => input.type === "input")
      .map((input) => [!!input.local, input.seq, input.paused, input.forward, input.fire]),
    [
      [false, 1, true, false, false],
      [true, 1, true, false, false],
    ],
  )
  assert.deepEqual(sounds, [])
  byID("infiniteResumeBtn").emit("click")
  assert.deepEqual(
    resumed.sent.slice(-2).map((input) => [!!input.local, input.seq, input.paused]),
    [
      [false, 2, false],
      [true, 2, false],
    ],
  )
  advance(2)
  assert.equal(byID("infiniteKills").textContent, "First (P1): 得分 4，排名第0Second (P2): 得分 -2，排名第0")
})

test("private Infinity recovers a stalled socket but stops when its room ends", () => {
  const { infinity, byID, sockets, elapse } = harness()
  infinity.start("online", { code: "forest", token: "secret" })
  sockets[0].receive({ type: "welcome", id: 4, seed: 0, generation: 3 })
  sockets[0].receive({ type: "state", tanks: [], players: 1, leaderboard: [], bullets: [] })
  elapse(2500)
  assert.equal(sockets[0].readyState, 3)
  assert.match(byID("infiniteStatus").textContent, /正在重新连接 房间无限战场/)
  infinity.syncRoom("forest", "secret", false)
  elapse(6000)
  assert.equal(sockets.length, 1)
  assert.equal(byID("infiniteArena").open, false)
  assert.equal(infinity.savedRoomGeneration("secret"), undefined)
})

test("private Infinity reload can only resume a saved generation and stops on expiry", () => {
  const storage = new Map()
  const first = harness(undefined, true, storage)
  first.infinity.start("online", { code: "forest", token: "secret" })
  first.sockets[0].receive({ type: "welcome", id: 4, seed: 0, generation: 3 })
  const reloaded = harness(undefined, true, storage)
  const resumeGeneration = reloaded.infinity.savedRoomGeneration("secret")
  assert.equal(resumeGeneration, 3)
  assert.equal(reloaded.infinity.savedRoomGeneration("secret"), undefined)
  reloaded.infinity.start("online", { code: "forest", token: "secret", resumeGeneration })
  const [socket] = reloaded.sockets
  socket.emit("open")
  assert.equal(socket.sent[0].generation, 3)
  assert.equal(socket.sent[0].resume, true)
  socket.receive({ type: "error", code: "resume_expired", message: "Infinity seat expired." })
  reloaded.elapse(18000)
  assert.equal(reloaded.sockets.length, 1)
  assert.equal(reloaded.byID("infiniteRetry").hidden, false)
  assert.equal(reloaded.infinity.savedRoomGeneration("secret"), undefined)
})

test("online room Infinity routes Player 2 separately and displays the authoritative team result", () => {
  const h = harness(undefined, true),
    { infinity, byID, sockets, state, advance } = h
  infinity.start("online", { code: "TEAM", token: "secret", localName: "Local wingmate" })
  const [socket] = sockets,
    arena = byID("infiniteArena")
  socket.emit("open")
  assert.equal(
    socket.sent[0].localName,
    undefined,
    "private Player 2 comes from the authenticated room roster",
  )
  socket.receive({ type: "welcome", id: 4, localId: 9, seed: 0 })
  const packet = {
    type: "state",
    tanks: [
      { id: 4, x: 42, y: 42, angle: 0, hp: 1, team: 1 },
      { id: 9, x: 210, y: 210, angle: 0, hp: 1, team: 1 },
    ],
    bullets: [],
    players: 2,
    leaderboard: [],
    rules: { infinityTarget: 3, teamMode: "teams", teamNames: ["Blue", "Red"] },
    teamScores: [0, 0, 0, 0],
  }
  socket.receive(packet)
  arena.emit("keydown", { code: "KeyW" })
  arena.emit("keydown", { code: "ArrowDown" })
  arena.emit("keydown", { code: "Space" })
  assert.ok(socket.sent.some((input) => !input.local && input.forward && !input.reverse && !input.fire))
  assert.ok(socket.sent.some((input) => input.local && input.reverse && input.fire && !input.forward))
  advance()
  assert.ok(state().predictor.state.x > 42 && state().local.predictor.state.x < 210)
  arena.emit("keydown", { code: "Escape" })
  assert.deepEqual(
    socket.sent.slice(-2).map((input) => [!!input.local, input.paused, input.fire]),
    [
      [false, true, false],
      [true, true, false],
    ],
  )
  socket.receive({ ...packet, teamScores: [3, -3, 0, 0], result: { name: "Blue", team: 1, score: 3 } })
  advance()
  assert.equal(byID("infinitePauseMenu").open, false)
  assert.equal(h.sidebarParent, h.sidebarHome)
  assert.equal(byID("infiniteLeaderboardPanel").parentElement, byID("infiniteStage"))
  assert.equal(byID("infiniteResultTitle").textContent, "Blue wins")
  assert.equal(byID("infiniteResult").open, true)
  const sent = socket.sent.length
  advance(120)
  assert.equal(socket.sent.length, sent)
  infinity.close()
})

test("failed public Infinity connection points to offline mode", () => {
  const { infinity, byID, sockets } = harness()
  infinity.start("online")
  sockets[0].receive({ type: "error", message: "Arena is full." })
  assert.match(byID("infiniteStatus").textContent, /Arena is full.*房间设置.*离线/)
  assert.equal(sockets[0].readyState, 3)
})

test("Infinity steers and fires together without capture and clears both controls on page hide", () => {
  const { infinity, byID, sockets, window } = harness(undefined, true)
  infinity.start("online")
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 4, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 4, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  const stick = byID("infiniteStick"),
    base = byID("infiniteStickBase"),
    fire = byID("infiniteFire")
  stick.setPointerCapture = fire.setPointerCapture = () => {
    throw new Error("Pointer capture unavailable")
  }
  let measurements = 0
  base.getBoundingClientRect = () => {
    measurements++
    return { left: 20, top: 30, width: 96, height: 96 }
  }
  stick.emit("pointerdown", { button: 0, pointerId: 1, pointerType: "touch", clientX: 68, clientY: 78 })
  assert.equal(socket.sent.at(-1).stickX, 0)
  assert.equal(socket.sent.at(-1).stickY, 0)
  window.emit("pointermove", { pointerId: 1, clientX: 68, clientY: 150 })
  fire.emit("pointerdown", { button: 0, pointerId: 2 })
  assert.equal(measurements, 1)
  assert.equal(fire.classes.has("held"), true)
  assert.equal(socket.sent.at(-1).stickY, 1)
  assert.equal(socket.sent.at(-1).touchAim, true)
  assert.equal(socket.sent.at(-1).fire, true)
  window.emit("pointercancel", { pointerId: 2 })
  assert.equal(socket.sent.at(-1).stickY, 1)
  assert.equal(socket.sent.at(-1).fire, false)
  window.emit("pagehide")
  assert.equal(socket.sent.at(-1).stickY, 0)
  assert.equal(socket.sent.at(-1).fire, false)
  assert.equal(socket.sent.at(-1).touchAim, undefined)
  stick.emit("pointerdown", { button: 0, pointerId: 3, pointerType: "mouse", clientX: 68, clientY: 150 })
  assert.equal(measurements, 2)
  assert.equal(socket.sent.at(-1).stickY, 1)
  assert.equal(socket.sent.at(-1).touchAim, undefined)
})

test("a tap completed while Infinity connects does not fire after joining", () => {
  const { infinity, byID, sockets, window, advance } = harness()
  infinity.start("online")
  byID("infiniteFire").emit("pointerdown", { button: 0, pointerId: 2 })
  window.emit("pointerup", { pointerId: 2 })
  const [socket] = sockets
  socket.receive({ type: "welcome", id: 4, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 4, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  advance()
  assert.equal(socket.sent.at(-1).type, "input")
  assert.equal(socket.sent.at(-1).fire, false)
})

test("the shared M sound shortcut works inside the Infinity dialog", () => {
  const { infinity, byID, sounds } = harness()
  infinity.start("offline")
  const arena = byID("infiniteArena")
  arena.emit("keydown", { code: "KeyM" })
  arena.emit("keydown", { code: "KeyM", repeat: true })
  arena.emit("keydown", { code: "KeyM", metaKey: true })
  assert.deepEqual(sounds, ["mute"])
})

test("Infinity shares fullscreen and protects native keyboard activation and text entry", () => {
  const { infinity, byID, sounds, state, advance } = harness(undefined, true)
  const bindings = { fire: "NumpadEnter" }
  infinity.start("offline", { bindings, roomRules: {} })
  state().tanks.forEach((tank) => {
    tank.invulnerable = 0
    tank.spawnProtected = false
  })
  const arena = byID("infiniteArena"),
    pauseMenu = byID("infinitePauseMenu")
  arena.emit("keydown", { code: "KeyF" })
  arena.emit("keydown", { code: "KeyF", repeat: true })
  arena.emit("keydown", { code: "KeyF", target: { tagName: "INPUT", type: "text" } })
  arena.emit("keydown", { code: "KeyM", isComposing: true })
  arena.emit("keydown", { code: "Escape", defaultPrevented: true })
  arena.emit("keydown", { code: "NumpadEnter", target: { tagName: "SUMMARY" } })
  advance()
  assert.deepEqual(sounds, ["fullscreen"])
  assert.equal(pauseMenu.open, false)
  assert.equal(state().bullets.length, 0)
  assert.match(byID("infiniteControlsHint").textContent, /开火 NUM ENTER/)
  arena.emit("keydown", { code: "NumpadEnter", target: { tagName: "CANVAS" } })
  advance()
  assert.equal(state().bullets.length, 1)
})

test("split-screen offline Infinity budgets pickups per local pilot", () => {
  const h = harness()
  h.infinity.start("offline", {
    name: "P1",
    localName: "P2",
    roomRules: { teamMode: "ffa", infinityRandomBots: false },
  })
  const world = h.state(),
    [first, second] = world.tanks
  Object.assign(first, { x: 42, y: 42 })
  Object.assign(second, { x: 1722, y: 42 })
  // Old pickups remain within the retention radius but are not near either pilot.
  world.pickups = Array.from({ length: 6 }, (_, i) => ({
    x: 546 + (i % 3) * 168,
    y: -126 + Math.floor(i / 3) * 336,
    life: 30,
    type: "shield",
  }))
  world.pickupPilot = 1
  world.nextPickup = 0
  h.advance(2)
  assert.equal(
    world.pickups.filter((p) => Math.hypot(p.x - first.x, p.y - first.y) < 5 * 84).length,
    3,
    "every living pilot is seeded in the same interval",
  )
  assert.equal(world.pickups.filter((p) => Math.hypot(p.x - second.x, p.y - second.y) < 5 * 84).length, 3)
  assert.equal(world.pickups.length, 12)
})
test("offline Infinity waits a full pickup interval before the first refill", () => {
  const h = harness()
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const world = h.state()
  const first = world.nextPickup
  assert.ok(first >= 1.25 && first <= 2.5)
  assert.equal(world.pickups.length, 0)
  for (let frame = 0; world.time < first && frame < 180; frame++) {
    h.advance(1)
    if (world.time < first) assert.equal(world.pickups.length, 0)
  }
  assert.ok(world.pickups.length > 0)
  assert.ok(world.nextPickup >= world.time + 1.25 && world.nextPickup <= world.time + 2.5)
  h.infinity.close()
})

test("a dead P1 cannot delay Infinity pickups around a separated living P2", () => {
  const h = harness()
  h.infinity.start("offline", { localName: "P2", roomRules: { infinityRandomBots: false } })
  const world = h.state(),
    [first, second] = world.tanks
  Object.assign(first, { x: 42, y: 42, hp: 0, alive: false, respawn: 1e6 })
  Object.assign(second, { x: 1722, y: 42 })
  world.pickups = []
  world.pickupPilot = 0
  world.nextPickup = 0
  h.advance(2)
  assert.equal(world.pickups.filter((p) => Math.hypot(p.x - second.x, p.y - second.y) < 5 * 84).length, 3)
  assert.equal(world.pickups.filter((p) => Math.hypot(p.x - first.x, p.y - first.y) < 5 * 84).length, 0)
  assert.ok(world.pickups.length <= 12, "both enrolled human seats retain the shared budget")
  h.infinity.close()
})

test("public Infinity parties track all room pilots beyond the top ten without duplicate or team rows", () => {
  const { infinity, sockets, state, byID, advance } = harness()
  infinity.start("online", {
    code: "ROOM",
    token: "secret",
    public: true,
    localName: "Wing",
    roomRules: { teamMode: "teams", infinityTarget: 9 },
  })
  assert.equal(state().rules, null, "source-room team and target rules never carry into public Infinity")
  const socket = sockets[0]
  socket.emit("open")
  assert.equal(socket.sent[0].code, "ROOM")
  assert.equal(socket.sent[0].token, "secret")
  assert.equal(socket.sent[0].localName, undefined, "the authenticated room roster controls local seats")
  const party = [
    { id: 1, name: "Lead", score: 30, rank: 12, colorIndex: 4 },
    { id: 2, name: "Wing", score: 20, rank: 20, colorIndex: 7 },
    { id: 3, name: "Distant", score: 10, rank: 30, colorIndex: 6 },
    { id: 4, name: "Already top", score: 96, rank: 5, colorIndex: 2 },
    { id: 5, name: "Farther", score: 2, rank: 40, colorIndex: 3 },
  ]
  socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0, party })
  const leaders = Array.from({ length: 10 }, (_, i) => ({
    id: i === 4 ? 4 : 100 + i,
    name: i === 4 ? "Already top" : "Leader " + i,
    score: 100 - i,
    colorIndex: i === 4 ? 2 : i % 8,
  }))
  const packet = {
    type: "state",
    tanks: party.slice(0, 2).map((t) => ({ ...t, hp: 1, x: t.id * 84, y: 42, angle: 0 })),
    bullets: [],
    leaderboard: leaders,
    party,
    tankCount: 40,
    rules: { teamMode: "teams", infinityTarget: 9 },
    teamScores: [5, 4],
  }
  socket.receive(packet)
  advance(2)
  const rows = byID("infiniteLeaderboard").children
  assert.equal(byID("infiniteLeaderboardTitle").textContent, "排行榜")
  assert.equal(byID("infiniteTeamScores").hidden, true)
  assert.deepEqual(
    rows.map((row) => row.value),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 20, 30, 40],
  )
  assert.equal(rows.filter((row) => row.textContent.includes("Already top")).length, 1)
  assert.equal(rows[4].dataset.party, "true")
  assert.equal(rows[10].dataset.local, "p1")
  assert.equal(rows[11].dataset.local, "p2")
  assert.equal(rows[12].textContent, "Distant (room)10")
  assert.equal(rows[12].style.getPropertyValue("--tank-color"), "#75f0cb")
  assert.equal(state().rules, null)
  const changed = party.map((t) => (t.id === 3 ? { ...t, score: 22, rank: 18, colorIndex: 5 } : t))
  socket.receive({ ...packet, party: changed })
  advance(3)
  const distant = byID("infiniteLeaderboard").children.find((row) => row.textContent.includes("Distant"))
  assert.equal(distant.value, 18)
  assert.equal(distant.style.getPropertyValue("--tank-color"), "#ff83bd")
  assert.ok(distant.textContent.endsWith("22"))
  socket.receive({ ...packet, party: [] })
  advance(3)
  assert.equal(
    byID("infiniteLeaderboard").children.length,
    12,
    "departed remote party rows disappear while both local counters stay",
  )
})

test("public entry runs source-room cleanup once only after a valid first state", () => {
  const h = harness()
  let joined = 0
  h.infinity.start("online", {
    name: "P1",
    onJoined() {
      joined++
    },
  })
  const socket = h.sockets[0]
  socket.emit("open")
  assert.equal(joined, 0)
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  assert.equal(joined, 0)
  const packet = {
    type: "state",
    tanks: [{ id: 1, hp: 1, x: 42, y: 42, angle: 0 }],
    bullets: [],
    leaderboard: [],
  }
  socket.receive(packet)
  assert.equal(joined, 1)
  socket.receive(packet)
  assert.equal(joined, 1)
})

test("stored mouse OFF blocks Infinity canvas aiming and firing while both keyboard pilots still work", () => {
  const h = harness(undefined, true)
  Object.assign(h.window.leqraInfinityArt, { mouseAimEnabled: () => false, mouseFireEnabled: () => false })
  h.infinity.start("offline", { localName: "Wing", roomRules: { infinityRandomBots: false } })
  h.state().tanks.forEach((tank) => {
    tank.invulnerable = 0
    tank.spawnProtected = false
  })
  const world = h.state(),
    [first, second] = world.tanks,
    canvas = h.byID("infiniteCanvas"),
    arena = h.byID("infiniteArena")
  world.nextBot = world.nextPickup = Infinity
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
  Object.assign(first, { x: 100, y: 100, angle: 0 })
  Object.assign(second, { x: 500, y: 500, angle: 0 })
  canvas.emit("pointermove", { pointerType: "mouse", pointerId: 1, clientX: 300, clientY: 60, buttons: 0 })
  canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 300, clientY: 60 })
  h.advance(20)
  assert.equal(first.angle, 0)
  assert.equal(world.bullets.length, 0)
  assert.equal(canvas.style.cursor, "auto")
  assert.ok(!h.byID("infiniteControlsHint").innerHTML.includes("control-mouse-key"))
  for (const code of ["KeyW", "KeyQ", "ArrowDown", "Space"]) arena.emit("keydown", { code })
  h.advance()
  assert.ok(first.x > 100)
  assert.ok(second.x < 500)
  assert.deepEqual(Array.from(world.bullets, (bullet) => bullet.owner).sort(), [first.id, second.id].sort())
  h.infinity.close()
})

test("paired touch Infinity gives keyboard/mouse to P2 and independent touch fire to P1 in either split", () => {
  for (const [width, height, x, y] of [
    [390, 740, 295, 555],
    [801, 400, 701, 200],
  ]) {
    const h = harness(undefined, true)
    h.window.leqraInfinityArt.hardwareUsesP2 = () => true
    h.infinity.start("online", { localName: "Wing" })
    const socket = h.sockets[0]
    socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
    socket.receive({
      type: "state",
      tanks: [
        { id: 1, x: 42, y: 42, angle: 0, hp: 1 },
        { id: 2, x: 210, y: 210, angle: 0, hp: 1 },
      ],
      bullets: [],
      leaderboard: [],
      players: 2,
    })
    const w = h.state(),
      canvas = h.byID("infiniteCanvas"),
      arena = h.byID("infiniteArena")
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width, height })
    for (const code of ["KeyW", "ArrowUp"]) {
      arena.emit("keydown", { code })
      h.advance(3)
      assert.equal(w.lastSent.forward, false)
      assert.equal(w.local.lastSent.forward, true)
      arena.emit("keyup", { code })
      h.advance(3)
    }
    canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 7, clientX: x, clientY: y })
    assert.equal(socket.sent.at(-1).local, true)
    assert.equal(w.local.lastSent.fire, true)
    assert.equal(w.local.lastSent.aimOnly, false)
    assert.ok(Math.abs(w.local.lastSent.aimX - 1) < 1e-9)
    assert.ok(Math.abs(w.local.lastSent.aimY) < 1e-9)
    h.byID("infiniteFire").emit("pointerdown", { pointerType: "touch", button: 0, pointerId: 8 })
    assert.equal(w.lastSent.fire, true)
    assert.equal(w.lastSent.aimOnly, false)
    assert.equal(w.local.lastSent.fire, true)
    h.window.emit("pointerup", { pointerId: 7 })
    assert.equal(w.local.lastSent.fire, false)
    assert.equal(w.lastSent.fire, true)
    h.window.emit("pointerup", { pointerId: 8 })
    assert.equal(w.lastSent.fire, false)
    h.infinity.close()
  }
})

test("a quick P2 mouse tap survives the P1 simulation tick on touch Infinity", () => {
  const h = harness(undefined, true)
  h.window.leqraInfinityArt.hardwareUsesP2 = () => true
  h.infinity.start("offline", { localName: "Wing", roomRules: { infinityRandomBots: false } })
  const w = h.state()
  w.nextBot = w.nextPickup = Infinity
  for (const tank of w.tanks) Object.assign(tank, { invulnerable: 0, spawnProtected: false })
  const canvas = h.byID("infiniteCanvas")
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
  canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 7, clientX: 295, clientY: 555 })
  h.window.emit("pointerup", { pointerId: 7 })
  h.advance()
  assert.deepEqual(
    Array.from(w.bullets, (bullet) => bullet.owner),
    [w.local.id],
  )
  h.infinity.close()
})

test("disabling Infinity mouse controls cancels only mouse taps and reenable needs a fresh click", () => {
  const h = harness(undefined, true)
  let enabled = true
  Object.assign(h.window.leqraInfinityArt, {
    mouseAimEnabled: () => enabled,
    mouseFireEnabled: () => enabled,
  })
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  h.state().tanks.forEach((tank) => {
    tank.invulnerable = 0
    tank.spawnProtected = false
  })
  const world = h.state(),
    canvas = h.byID("infiniteCanvas")
  world.nextBot = world.nextPickup = Infinity
  Object.assign(world.tanks[0], { x: 100, y: 100, angle: 0 })
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
  const click = (pointerId) =>
    canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId, clientX: 300, clientY: 100 })
  click(1)
  enabled = false
  h.infinity.resetMouseControls()
  h.advance()
  assert.equal(world.bullets.length, 0)
  assert.equal(world.tanks[0].angle, 0)
  assert.ok(!h.byID("infiniteControlsHint").innerHTML.includes("control-mouse-key"))
  enabled = true
  h.infinity.resetMouseControls()
  canvas.emit("pointermove", { pointerType: "mouse", pointerId: 1, clientX: 300, clientY: 100, buttons: 1 })
  h.advance(30)
  assert.equal(world.bullets.length, 0, "a held old mouse button cannot start firing after reenable")
  assert.equal(canvas.style.cursor, "")
  assert.ok(h.byID("infiniteControlsHint").innerHTML.includes("control-mouse-key"))
  click(2)
  h.advance()
  assert.equal(world.bullets.length, 1)
  h.infinity.close()
  for (const source of ["keyboard", "touch"]) {
    const b = harness(undefined, true)
    let mouse = true
    Object.assign(b.window.leqraInfinityArt, { mouseAimEnabled: () => mouse, mouseFireEnabled: () => mouse })
    b.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
    b.state().tanks.forEach((tank) => {
      tank.invulnerable = 0
      tank.spawnProtected = false
    })
    b.state().nextBot = b.state().nextPickup = Infinity
    b.byID("infiniteCanvas").emit("pointerdown", {
      pointerType: "mouse",
      button: 0,
      pointerId: 5,
      clientX: 70,
      clientY: 30,
    })
    if (source === "keyboard") {
      b.byID("infiniteArena").emit("keydown", { code: "KeyQ" })
      b.byID("infiniteArena").emit("keyup", { code: "KeyQ" })
    } else {
      b.byID("infiniteFire").emit("pointerdown", { button: 0, pointerType: "touch", pointerId: 6 })
      b.window.emit("pointerup", { pointerId: 6 })
    }
    mouse = false
    b.infinity.resetMouseControls()
    b.advance()
    assert.equal(b.state().bullets.length, 1, source + " fire tap survives mouse-only cleanup")
    b.infinity.close()
  }
})

test("Infinity mouse toggle immediately releases only P1 mouse input online and preserves P2 and keyboard motion", () => {
  const h = harness(undefined, true)
  let enabled = true
  Object.assign(h.window.leqraInfinityArt, {
    mouseAimEnabled: () => enabled,
    mouseFireEnabled: () => enabled,
  })
  h.infinity.start("online", { localName: "Wing" })
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [
      { id: 1, x: 42, y: 42, angle: 0, hp: 1 },
      { id: 2, x: 210, y: 210, angle: 0, hp: 1 },
    ],
    bullets: [],
    leaderboard: [],
    players: 2,
  })
  const canvas = h.byID("infiniteCanvas"),
    arena = h.byID("infiniteArena")
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
  for (const code of ["KeyW", "ArrowDown", "Space"]) arena.emit("keydown", { code })
  canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 300, clientY: 100 })
  assert.equal(socket.sent.at(-1).fire, true)
  assert.ok(Math.hypot(socket.sent.at(-1).aimX, socket.sent.at(-1).aimY) > 0.1)
  const before = socket.sent.length
  enabled = false
  h.infinity.resetMouseControls()
  assert.equal(socket.sent.length, before + 1)
  assert.equal(socket.sent.at(-1).local, undefined)
  assert.equal(socket.sent.at(-1).fire, false)
  assert.equal(socket.sent.at(-1).forward, true)
  assert.equal(socket.sent.at(-1).aimOnly, false)
  assert.equal(socket.sent.at(-1).stickX, 0)
  assert.equal(h.state().local.lastSent.fire, true)
  assert.equal(h.state().local.lastSent.reverse, true)
  enabled = true
  h.infinity.resetMouseControls()
  assert.equal(socket.sent.at(-1).fire, false)
  canvas.emit("pointermove", { pointerType: "mouse", pointerId: 1, clientX: 300, clientY: 100, buttons: 1 })
  h.advance(4)
  assert.equal(h.state().lastSent.fire, false)
  canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 2, clientX: 300, clientY: 100 })
  assert.equal(socket.sent.at(-1).fire, true)
  arena.emit("keydown", { code: "Escape" })
  enabled = false
  h.infinity.resetMouseControls()
  assert.equal(socket.sent.at(-1).paused, true)
  assert.equal(socket.sent.at(-1).fire, false)
  h.infinity.close()
})

test("Infinity mouse cleanup preserves held touch steering and fire, with missing preference hooks enabled by default", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 1, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    leaderboard: [],
    players: 1,
  })
  h.byID("infiniteCanvas").emit("pointerdown", {
    pointerType: "mouse",
    button: 0,
    pointerId: 3,
    clientX: 70,
    clientY: 30,
  })
  assert.equal(
    socket.sent.at(-1).fire,
    true,
    "legacy fixtures and saved defaults keep mouse controls enabled",
  )
  h.byID("infiniteStick").emit("pointerdown", {
    pointerType: "touch",
    button: 0,
    pointerId: 1,
    clientX: 48,
    clientY: 96,
  })
  h.byID("infiniteFire").emit("pointerdown", { pointerType: "touch", button: 0, pointerId: 2 })
  Object.assign(h.window.leqraInfinityArt, { mouseAimEnabled: () => false, mouseFireEnabled: () => false })
  h.infinity.resetMouseControls()
  assert.equal(socket.sent.at(-1).fire, true)
  assert.equal(socket.sent.at(-1).stickY, 1)
  assert.equal(socket.sent.at(-1).touchAim, true)
  h.window.emit("pointerup", { pointerId: 2 })
  assert.equal(socket.sent.at(-1).fire, false)
  assert.equal(socket.sent.at(-1).stickY, 1)
  h.infinity.close()
})

test("Infinity mouse aim and mouse fire operate independently in all four preference combinations", () => {
  for (const aim of [false, true])
    for (const fire of [false, true]) {
      const h = harness(undefined, true)
      Object.assign(h.combatPrefs, { mouseAim: aim, mouseFire: fire })
      Object.assign(h.window.leqraInfinityArt, { mouseAimEnabled: () => aim, mouseFireEnabled: () => fire })
      h.infinity.start("offline", { localName: "Wing", roomRules: { infinityRandomBots: false } })
      h.state().tanks.forEach((tank) => {
        tank.invulnerable = 0
        tank.spawnProtected = false
      })
      const world = h.state(),
        canvas = h.byID("infiniteCanvas"),
        [first, second] = world.tanks
      world.nextPickup = world.nextBot = Infinity
      Object.assign(first, { x: 100, y: 100, angle: 0 })
      Object.assign(second, { x: 900, y: 900, angle: 0 })
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
      canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 300, clientY: 70 })
      h.advance(20)
      assert.equal(first.angle !== 0, aim, "aim " + aim + ", fire " + fire)
      assert.equal(world.bullets.length > 0, fire, "aim " + aim + ", fire " + fire)
      assert.equal(canvas.style.cursor, aim || fire ? "" : "auto")
      const hint = h.byID("infiniteControlsHint").textContent
      assert.equal(hint.includes("鼠标瞄准"), aim)
      assert.equal(hint.includes("鼠标开火"), fire)
      h.infinity.close()
    }
})

test("Infinity mouse turret aim stays independent of keyboard driving and turning", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const world = h.state(),
    tank = world.tanks[0],
    canvas = h.byID("infiniteCanvas"),
    arena = h.byID("infiniteArena")
  world.nextPickup = world.nextBot = Infinity
  world.maze = { wallsNear: () => [], visitWalls: () => false, blocked: () => false }
  Object.assign(tank, { x: 100, y: 100, angle: 0, invulnerable: 0, spawnProtected: false })
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
  canvas.emit("pointermove", { pointerType: "mouse", pointerId: 1, clientX: 195, clientY: 470 })
  for (const code of ["ArrowUp", "ArrowRight"]) arena.emit("keydown", { code })
  h.advance(8)
  assert.ok(tank.x > 100 && tank.y > 100, "arrows drive and turn the hull")
  assert.ok(tank.independentAim)
  assert.ok(tank.bodyAngle > 0 && tank.bodyAngle < Math.PI / 2)
  assert.ok(Math.abs(tank.angle - Math.PI / 2) < 1e-9, "stationary mouse keeps its aim while turning")
  canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 195, clientY: 470 })
  h.advance()
  assert.ok(world.bullets.length > 0)
  assert.ok(world.bullets.every((shot) => Math.abs(shot.vx) < 1e-8 && shot.vy > 0))
  h.infinity.close()
})

test("Infinity mouse takes over released Fire aim without interrupting an active Fire touch", () => {
  const h = harness(undefined, true)
  h.infinity.start("online", {})
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 1, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    leaderboard: [],
    players: 1,
  })
  const canvas = h.byID("infiniteCanvas")
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
  h.byID("infiniteFire").emit("pointerdown", {
    pointerType: "touch",
    button: 0,
    pointerId: 1,
    clientX: 48,
    clientY: 16,
  })
  canvas.emit("pointermove", { pointerType: "mouse", pointerId: 2, clientX: 300, clientY: 370 })
  h.advance(3)
  assert.equal(h.state().lastSent.aimY, -1, "active Fire touch retains aiming priority")
  h.window.emit("pointerup", { pointerType: "touch", pointerId: 1 })
  canvas.emit("pointermove", { pointerType: "mouse", pointerId: 2, clientX: 300, clientY: 370 })
  h.advance(3)
  assert.equal(h.state().lastSent.aimX, 1, "new pointer movement takes over the released Fire aim")
  assert.equal(h.state().lastSent.aimY, 0)
  h.infinity.close()
})

test("Infinity gamepad Fire and throttle preserve mouse aim but gamepad steering takes priority", () => {
  const h = harness(undefined, true)
  let pad
  Object.assign(h.window.leqraInfinityArt, {
    gamepadInput: () => pad,
    mergeGamepad: require(assetPath("gamepads.js")).merge,
  })
  h.infinity.start("online", {})
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 1, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    leaderboard: [],
    players: 1,
  })
  const canvas = h.byID("infiniteCanvas")
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
  canvas.emit("pointermove", { pointerType: "mouse", pointerId: 2, clientX: 300, clientY: 370 })
  for (const [action, keepAim] of [
    ["fire", true],
    ["forward", true],
    ["reverse", true],
    ["left", false],
    ["right", false],
    ["stickY", false],
  ]) {
    pad = { ...h.window.leqraNet.neutral(), [action]: action === "stickY" ? 1 : true }
    h.advance(3)
    assert.equal(h.state().lastSent.aimX || 0, keepAim ? 1 : 0, action)
    if (action === "fire") assert.equal(h.state().lastSent.fire, true)
  }
  h.infinity.close()
})

test("changing Infinity aim does not release mouse fire and changing fire does not erase mouse aim", () => {
  const h = harness(undefined, true)
  let aim = true,
    fire = true
  Object.assign(h.window.leqraInfinityArt, { mouseAimEnabled: () => aim, mouseFireEnabled: () => fire })
  h.infinity.start("online", { localName: "Wing" })
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [
      { id: 1, x: 42, y: 42, angle: 0, hp: 1 },
      { id: 2, x: 210, y: 210, angle: 0, hp: 1 },
    ],
    bullets: [],
    leaderboard: [],
    players: 2,
  })
  const canvas = h.byID("infiniteCanvas")
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
  canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 300, clientY: 70 })
  assert.equal(socket.sent.at(-1).fire, true)
  assert.ok(Math.hypot(socket.sent.at(-1).aimX, socket.sent.at(-1).aimY) > 0.1)
  aim = false
  h.infinity.resetMouseControls("aim")
  assert.equal(socket.sent.at(-1).fire, true)
  assert.equal(socket.sent.at(-1).aimOnly, false)
  aim = true
  h.infinity.resetMouseControls("aim")
  assert.equal(socket.sent.at(-1).fire, true)
  assert.equal(socket.sent.at(-1).aimOnly, false)
  canvas.emit("pointermove", { pointerType: "mouse", pointerId: 1, clientX: 300, clientY: 70, buttons: 1 })
  h.advance(3)
  assert.ok(Math.hypot(h.state().lastSent.aimX, h.state().lastSent.aimY) > 0.1)
  fire = false
  h.infinity.resetMouseControls("fire")
  assert.equal(socket.sent.at(-1).fire, false)
  assert.ok(Math.hypot(socket.sent.at(-1).aimX, socket.sent.at(-1).aimY) > 0.1)
  fire = true
  h.infinity.resetMouseControls("fire")
  assert.equal(socket.sent.at(-1).fire, false)
  assert.ok(Math.hypot(socket.sent.at(-1).aimX, socket.sent.at(-1).aimY) > 0.1)
  canvas.emit("pointermove", { pointerType: "mouse", pointerId: 1, clientX: 300, clientY: 70, buttons: 1 })
  h.advance(3)
  assert.equal(h.state().lastSent.fire, false)
  canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 2, clientX: 300, clientY: 70 })
  assert.equal(socket.sent.at(-1).fire, true)
  fire = false
  h.infinity.resetMouseControls("fire")
  aim = false
  h.infinity.resetMouseControls("aim")
  assert.equal(canvas.style.cursor, "auto")
  h.infinity.close()
})

test("mouse-fire-only Infinity clicks use the keyboard heading and cannot control the co-pilot viewport", () => {
  const h = harness(undefined, true)
  Object.assign(h.window.leqraInfinityArt, { mouseAimEnabled: () => false, mouseFireEnabled: () => true })
  h.infinity.start("online", { localName: "Wing" })
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, localId: 2, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [
      { id: 1, x: 42, y: 42, angle: 0, hp: 1 },
      { id: 2, x: 210, y: 210, angle: 0, hp: 1 },
    ],
    bullets: [],
    leaderboard: [],
    players: 2,
  })
  const canvas = h.byID("infiniteCanvas")
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 740 })
  const count = socket.sent.length
  canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 1, clientX: 300, clientY: 600 })
  assert.equal(socket.sent.length, count, "the second viewport never fires the primary tank")
  canvas.emit("pointerdown", { pointerType: "mouse", button: 0, pointerId: 2, clientX: 300, clientY: 70 })
  assert.equal(socket.sent.at(-1).fire, true)
  assert.equal(socket.sent.at(-1).aimOnly, false)
  assert.equal(socket.sent.at(-1).stickX, 0)
  assert.equal(socket.sent.at(-1).stickY, 0)
  assert.equal(socket.sent.at(-1).local, undefined)
  h.infinity.close()
})

test("leaderboard reset notices keep public Infinity connected and survive the next score snapshot", () => {
  for (const selected of [false, true]) {
    const h = harness(undefined, true)
    h.infinity.start("online")
    const socket = h.sockets[0]
    socket.receive({ type: "welcome", id: 4, seed: 0 })
    const packet = {
      type: "state",
      tick: 1,
      tanks: [{ id: 4, x: 100, y: 100, angle: 0, hp: 1, score: 7 }],
      bullets: [],
      players: 1,
      leaderboard: [],
    }
    socket.receive(packet)
    const world = h.state()
    socket.receive({ type: "leaderboard_reset", selected })
    const notice = selected ? "所选公开无限战场积分已重置。" : "公开无限战场排行榜已重置。"
    assert.equal(h.byID("infiniteStatus").textContent, notice)
    assert.equal(world.failed, false)
    assert.equal(world.joined, true)
    assert.equal(h.sockets.length, 1)
    assert.equal(world.tanks[0].score, 7, "the authoritative snapshot chooses affected scores")
    packet.tick++
    packet.tanks[0].score = 0
    socket.receive(packet)
    assert.equal(world.tanks[0].score, 0)
    assert.equal(h.byID("infiniteStatus").textContent, notice)
    assert.equal(h.byID("infiniteStatus").hidden, false)
    h.elapse(5100)
    packet.tick++
    socket.receive(packet)
    assert.equal(h.byID("infiniteStatus").hidden, true)
    assert.equal(world.joined, true)
    assert.equal(h.sockets.length, 1)
    h.infinity.close()
  }
})

test("public ownership handover preserves score and stops superseded browsers from retrying", () => {
  const h = harness(undefined, true),
    remembered = []
  h.window.leqraInfinityArt.publicIdentityToken = () => "p_original"
  h.window.leqraInfinityArt.rememberPublicIdentity = (token) => remembered.push(token)
  h.infinity.start("online", { name: "Chosen" })
  const [socket] = h.sockets
  socket.emit("open")
  assert.equal(socket.sent[0].game_session, "primary-session")
  assert.equal(socket.sent[0].updateNames, undefined)
  socket.receive({ type: "welcome", id: 14, seed: 0, publicToken: "p_replacement", resumed: true })
  socket.receive({
    type: "state",
    tick: 1,
    tanks: [{ id: 14, name: "Chosen", x: 100, y: 100, angle: 0, hp: 1, score: 27 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  const world = h.state()
  assert.equal(world.proof.game_session, "primary-session")
  assert.deepEqual(remembered, [])
  assert.equal(world.tanks[0].score, 27)
  socket.receive({
    type: "error",
    code: "session_replaced",
    message: "This online identity continued in another window.",
  })
  h.elapse(60000)
  assert.equal(world.failed, true)
  assert.equal(world.joined, false)
  assert.equal(h.sockets.length, 1)
  assert.equal(socket.readyState, 3)
  assert.equal(world.proof.game_session, "primary-session", "a superseded transport cannot discard ownership")
  assert.match(h.byID("infiniteStatus").textContent, /其他设备接管/)
  h.infinity.close()
})

test("a stored or revoked unselected P2 key never joins or returns during a solo reconnect", () => {
  const h = harness(undefined, true),
    keys = ["p_primary", "p_old_p2"]
  h.window.leqraInfinityArt.publicIdentityToken = (seat) => keys[seat || 0]
  h.window.leqraInfinityArt.prepareLocalAccount = () => ({ localPublicToken: keys[1] })
  h.infinity.start("online", { name: "Solo" })
  let socket = h.sockets[0]
  socket.emit("open")
  assert.equal(socket.sent[0].local_game_session, undefined, "unused stored P2 proof is omitted")
  socket.receive({ type: "welcome", id: 14, seed: 0, publicToken: keys[0], resumed: true })
  socket.receive({
    type: "state",
    tick: 1,
    tanks: [{ id: 14, name: "Solo", x: 100, y: 100, angle: 0, hp: 1, score: 27 }],
    bullets: [],
    players: 1,
    leaderboard: [],
  })
  assert.equal(h.state().proof.local_game_session, undefined)
  keys[1] = ""
  socket.close()
  h.elapse(500)
  socket = h.sockets.at(-1)
  socket.emit("open")
  assert.equal(socket.sent[0].local_game_session, undefined)
  assert.equal(socket.sent[0].localName, undefined)
  assert.equal(socket.sent[0].game_session, "primary-session")
  h.infinity.close()
})

test("manual public entry updates chosen names but reconnects omit stale drafts and recover after 20 seconds", () => {
  const h = harness(undefined, true)
  h.window.leqraInfinityArt.publicIdentityToken = () => "p_owner"
  h.infinity.start("online", { name: "Chosen", localName: "Wing" })
  const [first] = h.sockets
  first.emit("open")
  assert.equal(first.sent[0].name, "Chosen")
  assert.equal(first.sent[0].localName, "Wing")
  assert.equal(first.sent[0].updateNames, undefined)
  assert.equal(first.sent[0].resume, true)
  const packet = {
    type: "state",
    tick: 1,
    tanks: [
      { id: 4, name: "Saved Lead", x: 100, y: 100, angle: 0, hp: 1, score: 13 },
      { id: 9, name: "Saved Wing", x: 220, y: 100, angle: 0, hp: 1, score: -3 },
    ],
    bullets: [],
    players: 2,
    leaderboard: [],
  }
  first.receive({ type: "welcome", id: 4, localId: 9, seed: 0, publicToken: "p_owner", resumed: true })
  first.receive(packet)
  first.close()
  h.elapse(26000)
  const resumed = h.sockets.at(-1)
  assert.equal(resumed.readyState, 1, "public attempts retain a full handshake window after a long outage")
  resumed.emit("open")
  assert.equal(resumed.sent[0].game_session, "primary-session")
  assert.equal(resumed.sent[0].resume, true)
  assert.equal(
    resumed.sent[0].updateNames,
    undefined,
    "transport retries must not rename persisted pilots from stale drafts",
  )
  resumed.receive({ type: "welcome", id: 4, localId: 9, seed: 0, publicToken: "p_owner", resumed: true })
  resumed.receive({ ...packet, tick: 2 })
  assert.equal(h.state().failed, false)
  assert.equal(h.state().joined, true)
  assert.deepEqual(
    Array.from(h.state().tanks, (t) => t.score),
    [13, -3],
  )
  h.infinity.close()
})

test("public room reconnect drops stale membership while private rooms retain their 20-second window", () => {
  for (const isPublic of [false, true]) {
    const h = harness(undefined, true),
      storage = h.window.leqraInfinityArt
    storage.publicIdentityToken = () => "p_owner"
    h.infinity.start("online", {
      code: "old room",
      token: "room-secret",
      public: isPublic,
      resumeGeneration: 3,
    })
    const [first] = h.sockets
    first.emit("open")
    first.receive({
      type: "welcome",
      id: 4,
      seed: 0,
      generation: 3,
      publicToken: isPublic ? "p_owner" : undefined,
    })
    first.receive({ type: "state", tick: 1, tanks: [], bullets: [], players: 1, leaderboard: [] })
    first.close()
    h.elapse(450)
    const next = h.sockets.at(-1)
    next.emit("open")
    const join = next.sent[0]
    assert.equal(join.game_session, "primary-session")
    assert.equal(join.updateNames, undefined)
    if (isPublic) {
      assert.equal(join.code, undefined)
      assert.equal(join.token, undefined)
      assert.equal(h.state().room, null)
      h.elapse(26000)
      assert.equal(h.state().failed, false)
    } else {
      assert.equal(join.code, "old room")
      assert.equal(join.token, "room-secret")
      assert.equal(join.generation, 3)
      h.elapse(21000)
      assert.equal(h.state().failed, true)
      const attempts = h.sockets.length
      h.elapse(20000)
      assert.equal(h.sockets.length, attempts)
    }
    h.infinity.close()
  }
})

test("active and spectated standings show bot base names with real difficulty and preserve follow identity", () => {
  for (const spectating of [false, true]) {
    const h = harness(undefined, true)
    h.infinity.start("online", spectating ? { code: "ROOM", spectating: true } : {})
    const socket = h.sockets[0]
    socket.receive({ type: "welcome", id: spectating ? 0 : 1, seed: 0, spectating, following: 64 })
    const leaders = [
      { id: 64, name: "Bot 64 - Godlike", score: 10, bot: true, difficulty: "godlike" },
      { id: 8, name: "Bot 8 - Medium", score: 9, bot: true, difficulty: "normal" },
      { id: 2, name: "Bot 2 - Dumb", score: 8, bot: true, difficulty: "dumb" },
      { id: 5, name: "RUST", score: 7, bot: true, difficulty: "hard" },
      { id: 1, name: "Godlike fan", score: 6, bot: false, difficulty: "godlike" },
    ]
    socket.receive({
      type: "state",
      tick: 1,
      following: 64,
      tanks: [{ id: 1, name: "Godlike fan", hp: 1, x: 42, y: 42 }],
      bullets: [],
      players: 1,
      leaderboard: leaders,
    })
    h.advance(4)
    const rows = h.byID("infiniteLeaderboard").children
    assert.deepEqual(rows.map(standingName), [
      "Bot 64",
      "Bot 8",
      "Bot 2",
      "Bot Rust",
      spectating ? "Godlike fan" : "Godlike fan (P1)",
    ])
    assert.deepEqual(
      rows.map((row) => standingNode(row, "leaderboard-difficulty")?.textContent || ""),
      ["GODLIKE", "MEDIUM", "DUMB", "HARD", ""],
    )
    if (spectating) {
      const button = rows[1].children[0]
      assert.match(button.attributes["aria-label"], /跟随 Bot 8, Medium，排名 2，积分 9/)
      button.emit("click")
      assert.deepEqual(socket.sent.at(-1), { type: "follow", target: 8 })
    }
    h.infinity.close()
  }
})

test("per-tier room rates choose weighted difficulties while Off never appears", () => {
  const h = harness(undefined, true),
    rules = { infinityRandomBots: true, infinityBotSpawnRates: { normal: 1, godlike: 3 } },
    counts = { normal: 0, hard: 0 }
  for (let n = 0; n < 1000; n++) {
    h.setRandom(() => (n + 0.5) / 1000)
    counts[h.window.testRoamingDifficulty(rules)]++
  }
  assert.deepEqual(counts, { normal: 250, hard: 750 })
  assert.equal(h.window.testRoamingDifficulty({ infinityBotSpawnRates: {} }), null)
  for (const rates of [{ dumb: 0.5, normal: 1.5 }, { godlike: 0.5 }, { normal: 4 }]) {
    h.setRandom(() => 0.5)
    h.infinity.start("offline", { roomRules: { infinityRandomBots: true, infinityBotSpawnRates: rates } })
    const w = h.state()
    w.nextBot = 0
    w.nextPickup = Infinity
    h.advance()
    assert.ok(
      Math.abs(w.nextBot - w.time - 1.5 / Object.values(rates).reduce((sum, r) => sum + r, 0)) < 1e-9,
      "aggregate intensity controls the shared wave timer",
    )
    h.infinity.close()
  }
})

test("room all-Off/master-Off trims roaming bots while preserving authored roster bots and rates", () => {
  for (const master of [false, true]) {
    const h = harness(undefined, true)
    h.infinity.start("offline", {
      roomRules: { infinityRandomBots: true, infinityBotSpawnRates: { normal: 2 } },
      roster: [{ kind: "bot", id: 2, name: "RUST", difficulty: "hard" }],
    })
    const w = h.state()
    w.nextBot = 0
    w.nextPickup = Infinity
    h.advance()
    const authored = w.tanks.find((t) => t.name === "RUST")
    assert.ok(authored)
    assert.ok(w.tanks.some((t) => t.ambient))
    w.rules = { ...w.rules, infinityRandomBots: master, infinityBotSpawnRates: master ? {} : { normal: 2 } }
    h.advance()
    assert.equal(w.tanks.filter((t) => t.ambient).length, 0)
    assert.ok(w.tanks.includes(authored))
    assert.equal(authored.difficulty, "hard")
    h.infinity.close()
  }
})

test("ambient room identities keep their tier and score until the next matching spawn opportunity", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", {
    roomRules: { infinityRandomBots: true, infinityBotSpawnRates: { godlike: 2 } },
    roster: [{ kind: "bot", id: 2, name: "RUST", difficulty: "godlike" }],
  })
  h.setRandom(() => 0.5)
  const w = h.state()
  w.nextBot = 0
  w.nextPickup = Infinity
  h.advance()
  const ambient = w.tanks.find((t) => t.ambient),
    authored = w.tanks.find((t) => t.name === "RUST")
  assert.equal(ambient.difficulty, "hard")
  w.rules = { ...w.rules, infinityBotSpawnRates: { dumb: 2 } }
  w.nextBot = Infinity
  Object.assign(ambient, { hp: 0, alive: false, respawn: 0, score: 7 })
  h.advance(4)
  assert.ok(w.botPool.includes(ambient))
  assert.ok(!w.tanks.includes(ambient))
  assert.equal(ambient.difficulty, "hard")
  assert.equal(ambient.score, 7)
  const row = h.byID("infiniteLeaderboard").children.find((row) => standingName(row) === ambient.name)
  assert.ok(row, "parked identity remains ranked")
  assert.equal(standingScore(row), 7)
  assert.equal(standingNode(row, "leaderboard-difficulty").textContent, "HARD")
  w.nextBot = 0
  h.advance()
  const dumb = w.tanks.find((t) => t.ambient)
  assert.equal(dumb.difficulty, "dumb")
  assert.notEqual(dumb.botNumber, ambient.botNumber)
  assert.ok(w.botPool.includes(ambient))
  const serial = ambient.spawnSerial
  w.rules = { ...w.rules, infinityBotSpawnRates: { godlike: 2 } }
  w.nextBot = 0
  h.advance()
  assert.ok(w.tanks.includes(ambient))
  assert.equal(ambient.spawnSerial, serial + 1)
  assert.equal(ambient.hp, 1)
  assert.equal(ambient.score, 7)
  assert.equal(ambient.difficulty, "hard")
  assert.equal(authored.difficulty, "hard")
  h.infinity.close()
})

test("ambient bot death keeps its contact window and never bypasses the spawn timer", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", {
    roomRules: { infinityRandomBots: true, infinityBotSpawnRates: { normal: 2 } },
  })
  const w = h.state()
  w.nextBot = 0
  w.nextPickup = Infinity
  h.advance()
  const bot = w.tanks.find((t) => t.ambient),
    serial = bot.spawnSerial
  Object.assign(bot, { hp: 0, alive: false, respawn: 1, score: 4 })
  w.nextBot = Infinity
  h.advance(30)
  assert.ok(w.tanks.includes(bot))
  assert.ok(!w.botPool.includes(bot))
  assert.equal(bot.hp, 0, "corpse stays available for projectile contact playback")
  h.advance(40)
  assert.ok(w.botPool.includes(bot))
  assert.equal(bot.hp, 0)
  assert.equal(bot.spawnSerial, serial, "death delay alone never creates another spawn")
  w.nextBot = 0
  h.advance()
  assert.ok(w.tanks.includes(bot))
  assert.equal(bot.hp, 1)
  assert.equal(bot.spawnSerial, serial + 1)
  assert.equal(bot.score, 4)
  assert.equal(bot.difficulty, "normal")
  h.infinity.close()
})

test("all four offline room bot tiers use distinct permanent numbers and reuse their own pools", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: true, infinityBotSpawnRates: { dumb: 2 } } })
  const w = h.state(),
    identities = new Map()
  w.nextPickup = Infinity
  for (const difficulty of ["dumb", "easy", "normal", "hard"]) {
    w.rules = { ...w.rules, infinityRandomBots: true, infinityBotSpawnRates: { [difficulty]: 2 } }
    w.nextBot = 0
    h.advance()
    const bot = w.tanks.find((t) => t.ambient)
    assert.equal(bot.difficulty, difficulty)
    bot.score = 10 + identities.size
    identities.set(difficulty, bot)
    w.rules = { ...w.rules, infinityRandomBots: false }
    h.advance()
    assert.ok(w.botPool.includes(bot))
  }
  assert.equal(new Set([...identities.values()].map((bot) => bot.botNumber)).size, 4)
  const allocated = w.lastBot
  for (const [difficulty, bot] of identities) {
    w.rules = { ...w.rules, infinityRandomBots: true, infinityBotSpawnRates: { [difficulty]: 2 } }
    w.nextBot = 0
    h.advance()
    assert.equal(
      w.tanks.find((t) => t.ambient),
      bot,
    )
    assert.equal(bot.difficulty, difficulty)
    assert.ok(bot.score >= 10)
    w.rules = { ...w.rules, infinityRandomBots: false }
    h.advance()
  }
  assert.equal(w.lastBot, allocated)
  h.infinity.close()
})

test("retiring a dead bot preserves its remaining contact delay while its identity waits", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", {
    roomRules: { infinityRandomBots: true, infinityBotSpawnRates: { normal: 2 } },
  })
  const w = h.state()
  w.nextBot = 0
  w.nextPickup = Infinity
  h.advance()
  const bot = w.tanks.find((t) => t.ambient),
    serial = bot.spawnSerial
  Object.assign(bot, { hp: 0, alive: false, respawn: 1, score: 4 })
  w.rules = { ...w.rules, infinityRandomBots: false }
  h.advance()
  assert.ok(w.botPool.includes(bot))
  w.rules = { ...w.rules, infinityRandomBots: true }
  w.nextBot = 0
  h.advance()
  const replacement = w.tanks.find((t) => t.ambient)
  assert.ok(replacement)
  assert.notEqual(replacement.id, bot.id)
  assert.notEqual(replacement.botNumber, bot.botNumber)
  assert.equal(bot.spawnSerial, serial)
  assert.equal(bot.hp, 0)
  w.nextBot = Infinity
  h.advance(65)
  w.nextBot = 0
  h.advance()
  assert.ok(w.tanks.includes(bot))
  assert.equal(bot.spawnSerial, serial + 1)
  assert.equal(bot.score, 4)
  h.infinity.close()
})

test("a tier with a full waiting identity pool skips allocation until an existing bot is ready", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", {
    roomRules: { infinityRandomBots: true, infinityBotSpawnRates: { normal: 2 } },
  })
  const w = h.state()
  w.nextBot = 0
  w.nextPickup = Infinity
  h.advance()
  const bot = w.tanks.find((t) => t.ambient)
  w.tanks = w.tanks.filter((t) => !t.ambient)
  w.botPool = Array.from({ length: 128 }, (_, i) => ({
    ...bot,
    id: "bot-" + (i + 1),
    botNumber: i + 1,
    name: "Bot " + (i + 1),
    hp: 0,
    respawn: 10,
    pooledAt: w.time,
    score: i,
  }))
  w.lastBot = 128
  w.nextBot = 0
  h.advance()
  assert.equal(w.tanks.filter((t) => t.ambient).length, 0)
  assert.equal(w.lastBot, 128)
  assert.equal(w.botPool.length, 128)
  const ready = w.botPool[0]
  ready.respawn = 0
  w.nextBot = 0
  h.advance()
  assert.ok(w.tanks.includes(ready))
  assert.equal(w.lastBot, 128)
  assert.equal(ready.difficulty, "normal")
  assert.equal(ready.score, 0)
  h.infinity.close()
})

test("spectators retain a parked bot identity and wait for the same tank to return", () => {
  const h = harness(undefined, true)
  h.infinity.start("online", { code: "ROOM", token: "spectator", spectating: true })
  const ws = h.sockets[0]
  ws.receive({ type: "welcome", id: 0, spectating: true, following: 64, seed: 0, generation: 1 })
  const state = {
    type: "state",
    tick: 1,
    spectating: true,
    following: 64,
    tanks: [],
    bullets: [],
    players: 1,
    leaderboard: [{ id: 64, name: "Bot 64 - Godlike", bot: true, difficulty: "godlike", score: 18 }],
  }
  ws.receive(state)
  h.advance(4)
  assert.equal(h.state().following, 64)
  assert.match(h.byID("infiniteKills").textContent, /跟随 Bot 64 - Godlike ，重生中/)
  assert.equal(h.state().failed, false)
  ws.receive({
    ...state,
    tick: 2,
    tanks: [
      {
        id: 64,
        name: "Bot 64 - Godlike",
        bot: true,
        difficulty: "godlike",
        score: 18,
        hp: 1,
        x: 420,
        y: 420,
        spawnSerial: 2,
      },
    ],
  })
  h.advance(4)
  assert.equal(h.state().following, 64)
  assert.equal(h.byID("infiniteKills").textContent, "跟随 Bot 64 - Godlike")
  h.infinity.close()
})

test("offline Infinity missiles reload on the first tick after360ms while Fire stays held", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const w = h.state(),
    p = w.tanks[0]
  w.nextBot = w.nextPickup = Infinity
  Object.assign(p, {
    x: 100,
    y: 100,
    angle: 0,
    invulnerable: 1000,
    spawnProtected: false,
    power: "homing",
    powerTime: 15,
    charges: 3,
  })
  h.window.testFire(w, p)
  assert.equal(p.cooldown, 0.36)
  assert.equal(p.cooldownTotal, 0.36)
  assert.equal(p.charges, 2)
  assert.equal(w.lastBullet, 1)
  h.byID("infiniteArena").emit("keydown", { code: "KeyQ" })
  h.advance(21)
  assert.equal(p.charges, 2, "360ms has not elapsed")
  h.advance()
  assert.equal(p.charges, 1)
  assert.equal(w.lastBullet, 2)
  h.infinity.close()
})

test("offline Infinity shotgun reloads on the first tick after270ms", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const w = h.state(),
    p = w.tanks[0]
  w.nextBot = w.nextPickup = Infinity
  Object.assign(p, {
    x: 100,
    y: 100,
    angle: 0,
    invulnerable: 1000,
    spawnProtected: false,
    power: "scatter",
    powerTime: 15,
    charges: 5,
  })
  h.window.testFire(w, p)
  assert.equal(p.cooldown, 0.27)
  assert.equal(p.cooldownTotal, 0.27)
  assert.equal(p.charges, 4)
  assert.equal(w.lastBullet, 3)
  h.byID("infiniteArena").emit("keydown", { code: "KeyQ" })
  h.advance(16)
  assert.equal(p.charges, 4, "270ms has not elapsed")
  h.advance()
  assert.equal(p.charges, 3)
  assert.equal(w.lastBullet, 6)
  h.infinity.close()
})

test("Infinity Starman machine-gun velocity and full range double while existing projectiles stay intact", () => {
  const h = harness(undefined, true)
  h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
  const w = h.state(),
    p = w.tanks[0]
  w.nextBot = w.nextPickup = Infinity
  Object.assign(p, {
    x: 100,
    y: 100,
    angle: 0,
    spawnProtected: false,
    invulnerable: 1000,
    power: "rapid",
    powerTime: 100,
    machineRounds: 180,
  })
  h.window.testFire(w, p)
  const normal = w.bullets.at(-1)
  assert.equal(normal.vx, 846)
  assert.equal(p.machineRounds, 179)
  p.starmanTime = 100
  h.window.testFire(w, p)
  const boosted = w.bullets.at(-1)
  assert.equal(boosted.vx, 1692)
  assert.equal(boosted.vy, 0)
  assert.equal(boosted.r, normal.r)
  assert.equal(p.machineRounds, 179)
  assert.ok(
    Math.abs(boosted.life * 1692 + 28 - 2 * (normal.life * 846 + 28)) < 1e-7,
    "doubled full path budget includes the muzzle",
  )
  assert.equal(boosted.x, normal.x, "same muzzle geometry")
  assert.equal(normal.vx, 846, "pickup does not retune old bullets")
  p.starmanTime = 1 / 60
  h.advance()
  assert.equal(p.starmanTime, 0)
  h.window.testFire(w, p)
  assert.equal(w.bullets.at(-1).vx, 846)
  assert.equal(boosted.vx, 1692, "expiry does not slow an in-flight round")
  h.infinity.close()
})

test("Infinity machine-gun feedback stays dense through Starman with the doubled range safely bounded", () => {
  const results = []
  for (const star of [false, true]) {
    const h = harness(undefined, true)
    h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
    const w = h.state(),
      p = w.tanks[0]
    w.nextBot = w.nextPickup = Infinity
    Object.assign(p, {
      x: 100,
      y: 100,
      angle: 0,
      spawnProtected: false,
      invulnerable: 1000,
      power: "rapid",
      powerTime: 100,
      machineRounds: 180,
      starmanTime: star ? 100 : 0,
    })
    h.byID("infiniteArena").emit("keydown", { code: "KeyQ" })
    h.advance(90)
    results.push({
      shots: w.lastBullet,
      cues: h.sounds.filter((s) => s === "shot:rapid").length,
      live: w.bullets.filter((b) => !b.dead).length,
      rounds: p.machineRounds,
    })
    h.infinity.close()
  }
  assert.equal(results[0].shots, 90)
  assert.equal(results[1].shots, 90)
  assert.equal(results[0].cues, 90)
  assert.equal(results[1].cues, 90)
  assert.equal(results[0].rounds, 90)
  assert.equal(results[1].rounds, 180)
  assert.ok(results[1].live <= 115)
  assert.ok(results[1].live >= results[0].live, "the safety cap does not shorten boosted range")
})

test("Infinity doubled rapid range includes each phased muzzle path, including embedded wall launches", () => {
  for (const [x, y, angle] of [
    [100, 100, 0],
    [105, 100, 0],
    [100, 79.9, Math.PI / 4],
  ]) {
    const ranges = []
    for (const star of [false, true]) {
      const h = harness(undefined, true)
      h.infinity.start("offline", { roomRules: { infinityRandomBots: false } })
      const w = h.state(),
        p = w.tanks[0],
        walls = [{ x: 101, y: 80, w: 8, h: 50 }]
      w.nextBot = w.nextPickup = Infinity
      w.maze.wallsNear = () => walls
      Object.assign(p, {
        x,
        y,
        angle,
        spawnProtected: false,
        invulnerable: 1000,
        power: "rapid",
        powerTime: 100,
        machineRounds: 180,
        ghostTime: 100,
        starmanTime: star ? 100 : 0,
      })
      const launch = h.window.leqraNet.wallLaunch(x, y, Math.cos(angle), Math.sin(angle), 3.5 / 3, 28, walls)
      assert.equal(launch.valid, true)
      h.window.testFire(w, p)
      const b = w.bullets[0]
      assert.ok(b)
      ranges.push(b.life * Math.hypot(b.vx, b.vy) + launch.distance + launch.muzzle)
      h.infinity.close()
    }
    assert.ok(Math.abs(ranges[1] - 2 * ranges[0]) < 1e-7, `${x}/${y}: ${ranges}`)
  }
})

test("Infinity direct touch snaps in place, supports fire independently, and resets on joystick input", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 1, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    leaderboard: [],
    players: 1,
  })
  const canvas = h.byID("infiniteCanvas")
  canvas.getBoundingClientRect = () => ({ left: 10, top: 20, width: 390, height: 740 })
  canvas.emit("pointerdown", { pointerType: "touch", button: 0, pointerId: 30, clientX: 245, clientY: 360 })
  let packet = socket.sent.at(-1)
  assert.equal(packet.aimOnly, true)
  assert.equal(packet.snapAim, true)
  assert.equal(packet.stickX, 0.8)
  assert.equal(packet.stickY, -0.6)
  assert.equal(packet.fire, false)
  h.elapse(35)
  h.window.emit("pointermove", { pointerId: 30, clientX: 205, clientY: 430 })
  packet = socket.sent.at(-1)
  assert.equal(packet.stickX, 0)
  assert.equal(packet.stickY, 1)
  h.byID("infiniteFire").emit("pointerdown", { button: 0, pointerType: "touch", pointerId: 31 })
  packet = socket.sent.at(-1)
  assert.equal(packet.fire, true)
  assert.equal(packet.snapAim, true)
  h.window.emit("pointerup", { pointerId: 30 })
  assert.equal(socket.sent.at(-1).snapAim, true, "the exact chosen heading survives a quick tap")
  h.byID("infiniteStick").emit("pointerdown", {
    button: 0,
    pointerType: "touch",
    pointerId: 32,
    clientX: 48,
    clientY: 84,
  })
  packet = socket.sent.at(-1)
  assert.equal(packet.snapAim, undefined)
  assert.equal(packet.aimOnly, false)
  assert.equal(packet.stickY, 1)
  h.infinity.close()
})

test("Infinity Fire drag sends in-place aim without extra fire edges and resets after cancellation", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 1, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    leaderboard: [],
    players: 1,
  })
  const start = { pointerType: "touch", button: 0, pointerId: 31, clientX: 48, clientY: 48 }
  h.byID("infiniteFire").emit("pointerdown", start)
  h.window.emit("pointermove", { ...start, clientX: 55 })
  assert.equal(socket.sent.at(-1).snapAim, undefined)
  h.window.emit("pointermove", { ...start, clientX: 8 })
  let packet = socket.sent.at(-1)
  assert.equal(packet.fire, true)
  assert.equal(packet.aimX, -1)
  assert.equal(packet.aimOnly, false)
  assert.equal(packet.stickX, 0)
  assert.equal(packet.stickY, 0)
  h.window.emit("pointerup", start)
  packet = socket.sent.at(-1)
  assert.equal(packet.fire, false)
  assert.equal(packet.aimX, -1)
  h.byID("infiniteFire").emit("pointerdown", start)
  h.window.emit("pointermove", { ...start, clientY: 18 })
  h.window.emit("pointercancel", start)
  assert.equal(socket.sent.at(-1).snapAim, undefined)
  assert.equal(socket.sent.at(-1).fire, false)
  h.infinity.close()
})

test("Infinity includes the press direction in the first firing packet", () => {
  for (const [dx, dy] of [
    [32, 0],
    [-32, 0],
    [0, -32],
    [0, 32],
    [24, -24],
  ]) {
    const h = harness(undefined, true)
    h.infinity.start("online")
    const socket = h.sockets[0]
    socket.receive({ type: "welcome", id: 1, seed: 0 })
    socket.receive({
      type: "state",
      tanks: [{ id: 1, x: 42, y: 42, angle: 0.71, hp: 1 }],
      bullets: [],
      leaderboard: [],
      players: 1,
    })
    const from = socket.sent.length
    h.byID("infiniteFire").emit("pointerdown", {
      pointerType: "touch",
      button: 0,
      pointerId: 31,
      clientX: 48 + dx,
      clientY: 48 + dy,
    })
    const packets = socket.sent.slice(from).filter((packet) => packet.type === "input")
    assert.equal(packets.length, 1)
    assert.equal(packets[0].fire, true)
    assert.equal(packets[0].aimX, dx / Math.hypot(dx, dy))
    assert.equal(packets[0].aimY, dy / Math.hypot(dx, dy))
    assert.equal(packets[0].stickX, 0)
    assert.equal(packets[0].stickY, 0)
    h.infinity.close()
  }
})

test("Infinity center Fire shoots immediately and keeps firing while dragging or driving", () => {
  const h = harness(undefined, true)
  h.infinity.start("online")
  const socket = h.sockets[0]
  socket.receive({ type: "welcome", id: 1, seed: 0 })
  socket.receive({
    type: "state",
    tanks: [{ id: 1, x: 42, y: 42, angle: 0, hp: 1 }],
    bullets: [],
    leaderboard: [],
    players: 1,
  })
  const button = h.byID("infiniteFire"),
    rect = button.getBoundingClientRect()
  const start = {
    pointerType: "touch",
    button: 0,
    pointerId: 35,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  }
  const from = socket.sent.length
  button.emit("pointerdown", start)
  assert.equal(socket.sent.at(-1).fire, true, "Fire starts immediately at the center")
  h.window.emit("pointermove", { ...start, clientY: start.clientY - 40 })
  assert.equal(socket.sent.at(-1).aimY, -1)
  assert.equal(socket.sent.at(-1).fire, true, "aiming keeps continuous Fire held")
  h.window.emit("pointerup", start)
  assert.equal(socket.sent.at(-1).fire, false)
  button.emit("pointerdown", start)
  assert.equal(socket.sent.at(-1).fire, true)
  h.window.emit("pointerup", start)
  assert.equal(socket.sent.at(-1).fire, false)
  assert(socket.sent.slice(from).some((packet) => packet.type === "input" && packet.fire))
  button.emit("pointerdown", start)
  h.elapse(180)
  assert.equal(socket.sent.at(-1).fire, true, "holding the center sends held Fire")
  h.window.emit("pointerup", start)
  assert.equal(socket.sent.at(-1).fire, false)
  const stick = h.byID("infiniteStickBase").getBoundingClientRect()
  h.byID("infiniteStick").emit("pointerdown", {
    pointerId: 36,
    pointerType: "touch",
    button: 0,
    clientX: stick.left + stick.width / 2 + 24,
    clientY: stick.top + stick.height / 2,
  })
  button.emit("pointerdown", start)
  h.window.emit("pointermove", { ...start, clientY: start.clientY - 40 })
  const driving = socket.sent.at(-1)
  assert.equal(driving.aimOnly, false)
  assert.equal(driving.snapAim, undefined)
  assert(driving.stickX > 0.1, "eastward joystick movement reaches the server")
  assert.equal(driving.stickY, 0)
  assert.equal(driving.aimY, -1, "the turret still aims north")
  assert.equal(driving.fire, true, "driving and aiming keep firing")
  h.window.emit("pointerup", start)
  h.window.emit("pointerup", { pointerId: 36 })
  h.infinity.close()
})
