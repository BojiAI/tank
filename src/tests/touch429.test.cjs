"use strict"
const { extractFunction, sourceIndex } = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict")
const { readFileSync } = require("node:fs"),
  vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")
const source = readFileSync(assetPath("game.js"), "utf8")
function declaration(name) {
  if (name === "connectOnline")
    return extractFunction(source, "connectAuthenticatedRoom").replace(
      "connectAuthenticatedRoom",
      "connectOnline",
    )
  return extractFunction(source, name)
}
function eventTarget() {
  const handlers = new Map(),
    changes = []
  return {
    handlers,
    changes,
    addEventListener(type, fn, options) {
      const list = handlers.get(type) || []
      list.push({ fn, options })
      handlers.set(type, list)
      changes.push(["add", type])
    },
    removeEventListener(type, fn) {
      handlers.set(
        type,
        (handlers.get(type) || []).filter((h) => h.fn !== fn),
      )
      changes.push(["remove", type])
    },
    emit(type, values = {}) {
      const e = {
        type,
        button: 0,
        cancelable: true,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true
        },
        stopPropagation() {
          throw Error("Game input must still propagate")
        },
        ...values,
      }
      for (const { fn } of handlers.get(type) || []) fn(e)
      return e
    },
  }
}
function element() {
  const classes = new Set(),
    attrs = new Map()
  return {
    ...eventTarget(),
    style: {
      setProperty(key, value) {
        this[key] = String(value)
      },
      getPropertyValue(key) {
        return this[key] || ""
      },
    },
    hidden: false,
    title: "",
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle(c, on) {
        if (on) classes.add(c)
        else classes.delete(c)
      },
    },
    getAttribute: (k) => attrs.get(k),
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 96, height: 96 }),
    setPointerCapture() {},
    hasPointerCapture: () => true,
  }
}
function boot() {
  let now = 0,
    nextTimer = 0
  const timers = new Map()
  const elements = new Map(),
    $ = (id) => {
      if (!elements.has(id)) elements.set(id, element())
      return elements.get(id)
    }
  const selection = {
      isCollapsed: true,
      cleared: 0,
      removeAllRanges() {
        this.isCollapsed = true
        this.cleared++
      },
    },
    document = {
      ...eventTarget(),
      documentElement: element(),
      body: element(),
      getSelection: () => selection,
    },
    window = eventTarget()
  const s = {
    Net: require(assetPath("netcode.js")),
    setTimeout(callback, delay) {
      timers.set(++nextTimer, { callback, at: now + delay })
      return nextTimer
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    fireDrag: { id: null, x: 0, y: 0, active: false },
    directAim: { active: false, id: null, angle: 0 },
    document,
    window,
    $,
    mode: "room",
    phase: "menu",
    matchTouchLocked: false,
    matchTextComposing: false,
    touchUI: true,
    pendingMatchPresentation: null,
    online: { connected: true, menu: false },
    stick: { id: null, x: 0, y: 0, mag: 0, cx: 0, cy: 0, max: 36 },
    mouseAim: { active: false, pointer: null, firePressed: false },
    firePointers: new Set(),
    firePresses: new Set(),
    clearDirectAim() {
      s.directAim.active = false
      s.directAim.id = null
    },
    initAudio() {},
    primeAudioUnlock() {},
    localPlayerID: () => 0,
    sendOnlineInput() {},
    hardwareUsesP2: () => false,
    secondaryFireHeld: () => false,
    primaryFireHeld: () => s.firePointers.size > 0,
  }
  vm.createContext(s)
  for (const name of [
    "syncPauseButton",
    "preventMatchPinch",
    "matchTextField",
    "clearMatchSelection",
    "preventMatchSelection",
    "syncMatchTouchPolicy",
  ])
    vm.runInContext(declaration(name), s)
  // The actual joystick/Fire handlers are exercised alongside document guards.
  vm.runInContext(
    source.slice(
      sourceIndex(source, "function cacheStickGeometry("),
      sourceIndex(source, "$('touchControls').addEventListener('contextmenu'"),
    ),
    s,
  )
  return {
    s,
    $,
    document,
    window,
    selection,
    advance(ms) {
      now += ms
      for (const [id, timer] of timers)
        if (timer.at <= now) {
          timers.delete(id)
          timer.callback()
        }
    },
    setPhase(phase) {
      s.phase = phase
      s.syncPauseButton()
    },
    pinch(type = "gesturechange", values = {}) {
      return document.emit(type, values)
    },
  }
}

test("pinch is blocked throughout local and online active phases, including menus and disconnection", () => {
  for (const mode of ["room", "solo", "duel", "online"]) {
    const b = boot()
    b.s.mode = mode
    for (const phase of ["countdown", "playing", "roundOver", "paused"])
      for (const connected of [true, false]) {
        b.s.online.connected = connected
        b.s.online.menu = true
        b.setPhase(phase)
        assert.equal(b.document.documentElement.classList.contains("match-active"), true, mode + " " + phase)
        for (const type of ["gesturestart", "gesturechange", "gestureend"])
          assert.equal(b.pinch(type).defaultPrevented, true, type)
        assert.equal(b.pinch("touchmove", { touches: [{}, {}] }).defaultPrevented, true)
      }
  }
})
test("home, lobby and completed matches release zoom and every nonpassive gesture listener", () => {
  const b = boot()
  for (const phase of ["menu", "onlineLobby", "lobby", "matchOver"]) {
    b.setPhase("playing")
    b.setPhase(phase)
    assert.equal(b.document.documentElement.classList.contains("match-active"), false, phase)
    for (const type of [
      "touchmove",
      "gesturestart",
      "gesturechange",
      "gestureend",
      "selectstart",
      "selectionchange",
      "contextmenu",
      "dblclick",
      "compositionstart",
      "compositionend",
    ]) {
      assert.equal(b.document.handlers.get(type).length, 0, type)
      assert.equal(b.pinch(type, { touches: [{}, {}] }).defaultPrevented, false, phase)
    }
  }
})
test("single-finger scrolling and taps remain native while only cancelable pinch gestures are canceled", () => {
  const b = boot()
  b.setPhase("playing")
  for (const count of [0, 1])
    assert.equal(b.pinch("touchmove", { touches: Array(count).fill({}) }).defaultPrevented, false)
  assert.equal(b.pinch("touchstart", { touches: [{}] }).defaultPrevented, false)
  assert.equal(
    b.pinch("touchstart", { touches: [{}, {}] }).defaultPrevented,
    false,
    "do not cancel the second gameplay pointer starting",
  )
  assert.equal(b.pinch("touchmove", { touches: [{}, {}], cancelable: false }).defaultPrevented, false)
  assert.equal(b.pinch("gesturechange", { cancelable: false }).defaultPrevented, false)
  assert.equal(b.pinch("gesturechange", { scale: 1.2 }).defaultPrevented, true)
})
test("repeated HUD refreshes register one capture guard per event and leave no inactive scrolling overhead", () => {
  const b = boot()
  for (let i = 0; i < 40; i++) b.setPhase("playing")
  assert.equal(b.document.changes.length, 10)
  for (const list of b.document.handlers.values()) {
    assert.equal(list.length, 1)
    assert.equal(list[0].options.capture, true)
    assert.equal(list[0].options.passive, false)
  }
  for (const phase of ["paused", "playing", "roundOver", "countdown"]) b.setPhase(phase)
  assert.equal(b.document.changes.length, 10)
  b.setPhase("matchOver")
  for (let i = 0; i < 40; i++) b.setPhase("menu")
  assert.equal(b.document.changes.length, 20)
  b.setPhase("playing")
  assert.equal(b.document.changes.length, 30)
  for (const list of b.document.handlers.values()) assert.equal(list.length, 1)
})
test("joystick plus Fire keep independent pointers through a prevented pinch and release without stuck input", () => {
  const b = boot()
  b.setPhase("playing")
  b.$("stickZone").emit("pointerdown", { pointerId: 1, pointerType: "touch", clientX: 48, clientY: 48 })
  assert.equal(b.s.stick.assisted, true)
  b.$("fireBtn").emit("pointerdown", { pointerId: 2 })
  assert.equal(b.pinch("touchmove", { touches: [{}, {}] }).defaultPrevented, true)
  b.window.emit("pointermove", { pointerId: 1, clientX: 84, clientY: 48 })
  assert.equal(b.s.stick.mag, 1)
  assert.equal(b.s.stick.x, 1)
  assert.equal(b.s.firePointers.has(2), true)
  assert.equal(b.s.firePresses.has(0), true)
  b.window.emit("pointerup", { pointerId: 2 })
  assert.equal(b.s.firePointers.size, 0)
  assert.equal(b.s.stick.id, 1)
  b.window.emit("pointercancel", { pointerId: 1 })
  assert.equal(b.s.stick.id, null)
  assert.equal(b.s.stick.assisted, false)
  assert.equal(b.s.stick.mag, 0)
  assert.equal(b.$("fireBtn").classList.contains("held"), false)
})

test("Fire drag retains turret aim when released while the joystick stays independent", () => {
  const b = boot()
  b.setPhase("playing")
  const start = { pointerId: 11, pointerType: "touch", clientX: 48, clientY: 48 }
  b.$("fireBtn").emit("pointerdown", start)
  b.window.emit("pointermove", { ...start, clientX: 55 })
  assert.equal(b.s.directAim.active, false)
  b.window.emit("pointermove", { ...start, clientY: 8 })
  assert.equal(b.s.directAim.angle, -Math.PI / 2)
  assert.equal(b.$("fireBtn").style["--fire-aim-y"], "-24px")
  assert.equal(b.s.firePointers.has(11), true)
  assert.equal(b.s.firePresses.size, 1, "dragging never invents another fire/detonation press")
  b.window.emit("pointermove", start)
  assert.equal(b.s.directAim.angle, -Math.PI / 2, "returning to the dead zone retains the chosen angle")
  b.window.emit("pointerup", start)
  assert.equal(b.s.directAim.active, true)
  assert.equal(b.s.firePointers.size, 0)
  assert.equal(b.$("fireBtn").style["--fire-aim-y"], "0px")
  b.$("stickZone").emit("pointerdown", { pointerId: 12, pointerType: "touch", clientX: 80, clientY: 48 })
  assert.equal(b.s.directAim.active, true, "pressing the joystick must retain independent turret aim")
  assert.equal(b.s.directAim.angle, -Math.PI / 2)
  b.$("fireBtn").emit("pointerdown", start)
  assert.equal(b.s.directAim.angle, -Math.PI / 2, "pressing Fire must retain independent turret aim")
  b.window.emit("pointermove", { ...start, clientY: 8 })
  b.window.emit("pointermove", { pointerId: 12, clientX: 60, clientY: 48 })
  assert.equal(b.s.directAim.active, true)
  assert.equal(b.s.stick.assisted, true)
  b.window.emit("pointerup", start)
  assert.equal(b.s.directAim.active, true)
  b.window.emit("pointercancel", { pointerId: 12 })
})

test("center Fire presses shoot immediately and keep firing while aiming until released or cancelled", () => {
  const b = boot()
  b.setPhase("playing")
  const start = { pointerId: 14, pointerType: "touch", clientX: 48, clientY: 48 }
  b.$("fireBtn").emit("pointerdown", start)
  assert.equal(b.s.primaryFireHeld(), true)
  assert.equal(b.s.firePresses.size, 1)
  b.window.emit("pointermove", { ...start, clientY: 10 })
  assert.equal(b.s.directAim.active, true)
  assert.equal(b.s.primaryFireHeld(), true)
  b.window.emit("pointerup", start)
  assert.equal(b.s.primaryFireHeld(), false)
  assert.equal(b.s.firePresses.size, 1, "releasing adds no extra fire edge")
  b.s.firePresses.clear()
  b.$("fireBtn").emit("pointerdown", start)
  assert.equal(b.s.firePresses.size, 1, "a tap fires on touch-down")
  b.s.firePresses.clear()
  b.window.emit("pointerup", start)
  assert.equal(b.s.firePresses.size, 0)
  b.$("fireBtn").emit("pointerdown", start)
  b.s.firePresses.clear()
  b.window.emit("pointercancel", start)
  assert.equal(b.s.primaryFireHeld(), false)
  assert.equal(b.s.firePresses.size, 0)
})

test("Fire applies the press position before its first local or online fire edge", () => {
  for (const mode of ["room", "online"])
    for (const [dx, dy] of [
      [32, 0],
      [-32, 0],
      [0, -32],
      [0, 32],
      [24, -24],
    ]) {
      const b = boot()
      b.s.mode = mode
      b.setPhase("playing")
      b.s.directAim.angle = 0.71
      const sent = []
      b.s.sendOnlineInput = () => sent.push({ fire: b.s.primaryFireHeld(), angle: b.s.directAim.angle })
      b.$("fireBtn").emit("pointerdown", {
        pointerId: 12,
        pointerType: "touch",
        clientX: 48 + dx,
        clientY: 48 + dy,
      })
      const angle = Math.atan2(dy, dx)
      assert.equal(b.s.directAim.angle, angle)
      assert.equal(b.s.directAim.independent, true)
      assert.equal(b.s.primaryFireHeld(), true)
      assert.equal(b.s.firePresses.size, 1)
      if (mode === "online") assert.deepEqual(sent, [{ fire: true, angle }])
      b.window.emit("pointermove", { pointerId: 12, clientX: 48, clientY: 16 })
      assert.equal(b.s.directAim.angle, -Math.PI / 2, "dragging stays relative to the button center")
      assert.equal(b.s.firePresses.size, 1, "aiming must not create another fire edge")
    }
})

test("Infinity keeps the active touch policy until the arena closes", () => {
  const b = boot()
  b.$("infiniteArena").open = true
  b.setPhase("menu")
  assert.equal(b.$("pauseBtn").hidden, false)
  assert.equal(b.$("pauseBtn").getAttribute("aria-controls"), "infinitePauseMenu")
  assert.equal(b.document.documentElement.classList.contains("match-active"), true)
  assert.equal(b.pinch("gesturechange").defaultPrevented, true)
  assert.equal(b.pinch("touchmove", { touches: [{}, {}] }).defaultPrevented, true)
  assert.equal(b.pinch("touchmove", { touches: [{}] }).defaultPrevented, false)
  b.$("infiniteArena").open = false
  b.setPhase("menu")
  assert.equal(b.$("pauseBtn").hidden, true)
  assert.equal(b.$("pauseBtn").getAttribute("aria-controls"), undefined)
  assert.equal(b.document.documentElement.classList.contains("match-active"), false)
  assert.equal(b.pinch("gesturechange").defaultPrevented, false)
})

test("fixed steering tracks the finger without pointer capture and sends its release immediately", () => {
  const b = boot(),
    sent = [],
    gestures = []
  b.setPhase("playing")
  b.s.mode = "online"
  b.$("stickZone").setPointerCapture = () => {
    throw new Error("Pointer capture unavailable")
  }
  b.s.sendOnlineInput = (force) => sent.push([force, b.s.stick.x, b.s.stick.y])
  b.s.primeAudioUnlock = (e) => gestures.push(e.type)
  b.$("stickZone").emit("pointerdown", { pointerId: 1, clientX: 48, clientY: 48 })
  assert.equal(
    b.window.emit("pointermove", { pointerId: 1, clientX: 125, clientY: 48 }).defaultPrevented,
    true,
  )
  assert.equal(b.s.stick.x, 1)
  b.window.emit("pointerup", { pointerId: 1 })
  assert.deepEqual(sent, [[true, 0, 0]])
  assert.deepEqual(gestures, ["pointerup"])
})

test("native Fire activation pulses the online controls and never duplicates pointer fire", () => {
  const b = boot(),
    button = b.$("fireBtn")
  button.emit("click", { detail: 0 })
  assert.equal(b.s.firePresses.size, 0, "the room menu cannot fire")
  b.setPhase("playing")
  button.emit("click", { detail: 1 })
  assert.equal(b.s.firePresses.size, 0, "pointer clicks are already handled on pointerdown")
  button.emit("click", { detail: 0 })
  assert.equal(b.s.firePresses.delete(0), true)
  assert.equal(b.s.firePointers.size, 0, "native activation is a press without a held pointer")
  const controls = { forward: true, fire: false },
    sent = []
  Object.assign(b.s, {
    mode: "online",
    onlineControls: () => controls,
    sendOnlineInput: (force, input) => sent.push({ force, ...input }),
  })
  button.emit("click", { detail: 0 })
  assert.deepEqual(sent, [
    { force: true, forward: true, fire: true },
    { force: true, forward: true, fire: false },
  ])
  b.s.online.menu = true
  button.emit("click", { detail: 0 })
  assert.equal(sent.length, 2)
})

function resumeConnection(b) {
  Object.assign(b.s, {
    location: { protocol: "https:", href: "https://leqra.test/" },
    URL,
    WebSocket: class {},
    setTimeout() {
      return 1
    },
    clearTimeout() {},
    netBusy() {},
    setNetStatus() {},
  })
  Object.assign(b.s.online, {
    connected: false,
    connecting: false,
    code: "ROOM",
    token: "resume-token",
    manual: false,
  })
  vm.runInContext(declaration("connectOnline"), b.s)
  b.s.connectOnline({ type: "join", code: "ROOM", token: "resume-token" }, true)
  b.s.syncPauseButton()
}
test("actual background reconnect keeps active-match pinch protection through its temporary menu phase", () => {
  for (const phase of ["countdown", "playing", "roundOver"]) {
    const b = boot()
    b.s.mode = "online"
    b.setPhase(phase)
    resumeConnection(b)
    assert.equal(b.s.phase, "menu", "preserve the welcome/snapshot overlay transition")
    assert.equal(b.s.online.connecting, true)
    for (let i = 0; i < 20; i++) b.s.syncPauseButton()
    assert.equal(b.document.documentElement.classList.contains("match-active"), true)
    assert.equal(b.pinch("gesturechange").defaultPrevented, true)
    assert.equal(b.pinch("touchmove", { touches: [{}, {}] }).defaultPrevented, true)
    assert.equal(
      b.document.changes.length,
      10,
      "the retry never removes and reattaches the gesture listeners",
    )
  }
})
test("cold-session and lobby reconnects do not acquire an active-match zoom lock", () => {
  for (const phase of ["menu", "onlineLobby", "matchOver"]) {
    const b = boot()
    b.s.mode = "online"
    b.setPhase(phase)
    resumeConnection(b)
    assert.equal(b.s.phase, "menu")
    assert.equal(b.s.matchTouchLocked, false)
    assert.equal(b.pinch("gesturechange").defaultPrevented, false)
    assert.equal(b.document.changes.length, 0)
  }
})
test("authoritative lobby/results, abandoned retries and leaving release a retained reconnect lock", () => {
  for (const outcome of ["onlineLobby", "matchOver", "timeout", "missingRoom", "leave"]) {
    const b = boot()
    b.s.mode = "online"
    b.setPhase("playing")
    resumeConnection(b)
    if (outcome === "timeout") b.s.online.manual = true
    else if (outcome === "missingRoom") {
      b.s.online.code = ""
      b.s.online.token = ""
    } else if (outcome === "leave") b.s.mode = "room"
    else b.s.phase = outcome
    b.s.syncPauseButton()
    assert.equal(b.s.matchTouchLocked, false, outcome)
    assert.equal(b.pinch("gesturechange").defaultPrevented, false, outcome)
    for (const list of b.document.handlers.values()) assert.equal(list.length, 0, outcome)
  }
})

test("mobile HUD, ammo status, sidebar and dialogs reject native selection, callouts and double clicks only during a match", () => {
  const b = boot()
  b.selection.isCollapsed = false
  b.setPhase("playing")
  assert.equal(b.selection.cleared, 1, "starting clears a selection carried from the lobby")
  for (const id of [
    "ammoDots",
    "weaponLabel",
    "pilotFeedback",
    "secondAmmoDots",
    "roster",
    "onlineMenuScreen",
    "controlsDialog",
  ])
    for (const type of ["selectstart", "contextmenu", "dblclick"]) {
      assert.equal(b.document.emit(type, { target: b.$(id) }).defaultPrevented, true, id + " " + type)
    }
  assert.equal(
    b.document.emit("click", { target: b.$("resumeBtn") }).defaultPrevented,
    false,
    "ordinary button clicks remain native",
  )
  for (const phase of ["paused", "roundOver", "countdown"]) {
    b.setPhase(phase)
    assert.equal(b.document.emit("selectstart").defaultPrevented, true)
  }
  b.setPhase("matchOver")
  assert.equal(b.document.emit("selectstart").defaultPrevented, false)
  assert.equal(b.document.emit("dblclick").defaultPrevented, false)
  b.s.touchUI = false
  b.setPhase("playing")
  assert.equal(b.document.emit("selectstart").defaultPrevented, false, "desktop text stays selectable")
})

test("mobile text fields retain selection while other surfaces suppress it", () => {
  const b = boot()
  b.setPhase("playing")
  const field = {
    tagName: "INPUT",
    value: "PILOT",
    selectionStart: 0,
    selectionEnd: 5,
    setSelectionRange() {
      assert.fail("native text selection should be left intact")
    },
  }
  b.document.activeElement = field
  b.selection.isCollapsed = false
  b.document.emit("selectionchange", { cancelable: false })
  assert.equal(field.selectionStart, 0)
  assert.equal(field.selectionEnd, 5)
  assert.equal(b.selection.cleared, 0)
  for (const target of [field, { tagName: "TEXTAREA", readOnly: true }, { isContentEditable: true }])
    for (const type of ["selectstart", "contextmenu", "dblclick"])
      assert.equal(b.document.emit(type, { target }).defaultPrevented, false)
  assert.equal(b.document.emit("compositionstart", { target: field }).defaultPrevented, false)
  assert.equal(b.document.emit("compositionend", { target: field }).defaultPrevented, false)
  assert.equal(b.selection.cleared, 0, "finishing composition leaves the text selection alone")
  b.document.activeElement = b.$("weaponLabel")
  b.document.emit("selectionchange", { cancelable: false })
  assert.equal(b.selection.cleared, 1)
  for (let i = 0; i < 20; i++) b.document.emit("selectionchange", { cancelable: false })
  assert.equal(b.selection.cleared, 1, "collapsed selection does not cause recursive changes")
  b.document.emit("compositionstart")
  b.setPhase("menu")
  b.setPhase("playing")
  assert.equal(b.s.matchTextComposing, false, "a later match cannot inherit stale composition state")
})

function queueResult(b) {
  const s = b.s
  Object.assign(s, {
    ROUND_END_SECONDS: 2,
    localMatchReport: {},
    localObjectives: {},
    performance: { now: () => 1000 },
    pendingGameConfirmation: null,
    clearInput() {},
    setScreen() {
      s.syncPauseButton()
    },
    updateHUD() {
      s.syncPauseButton()
    },
  })
  b.document.querySelectorAll = () => []
  b.document.querySelector = () => null
  for (const name of ["queueMatchPresentation", "flushMatchPresentation", "closeVictory"])
    vm.runInContext(declaration(name), s)
  s.phase = "matchOver"
  s.queueMatchPresentation(() => {
    s.presented = true
    s.syncPauseButton()
  })
}
test("the actual compact results preview retains the complete touch lock until its final overlay appears", () => {
  for (const mode of ["room", "online"]) {
    const b = boot()
    b.s.mode = mode
    b.setPhase("playing")
    if (mode === "online")
      Object.assign(b.s.online, { code: "ROOM", socket: {}, generation: 1, roomData: { phase: "matchOver" } })
    queueResult(b)
    assert.equal(b.s.matchTouchLocked, true)
    assert.equal(b.$("pauseBtn").hidden, true, "the ended simulation stays unpausable")
    b.s.flushMatchPresentation(2999)
    assert.equal(b.s.presented, undefined)
    assert.equal(b.document.emit("selectstart").defaultPrevented, true)
    assert.equal(b.pinch().defaultPrevented, true)
    b.s.flushMatchPresentation(3000)
    assert.equal(b.s.presented, true)
    assert.equal(b.s.matchTouchLocked, false)
    for (const list of b.document.handlers.values()) assert.equal(list.length, 0)
  }
})

test("superseded compact results release their touch lock without waiting for another HUD refresh", () => {
  const b = boot()
  b.setPhase("playing")
  queueResult(b)
  b.s.localMatchReport = {}
  b.s.flushMatchPresentation(1500)
  assert.equal(b.s.pendingMatchPresentation, null)
  assert.equal(b.s.matchTouchLocked, false)
  assert.equal(b.s.presented, undefined)
})

test("Fire crosshair travel follows the drag and stays inside small and large buttons", () => {
  const Net = require(assetPath("netcode.js"))
  assert.deepEqual(Net.fireAimOffset(8, 0), { x: 8, y: 0 })
  assert.deepEqual(Net.fireAimOffset(0, 100), { x: 0, y: 24 })
  assert.ok(Math.abs(Net.fireAimOffset(-100, 0, 14).x + 14) < 1e-10)
  assert.deepEqual(Net.fireAimOffset(0, 0), { x: 0, y: 0 })
  const diagonal = Net.fireAimOffset(30, 40)
  assert.ok(Math.abs(Math.hypot(diagonal.x, diagonal.y) - 24) < 1e-10)
  assert.ok(Math.abs(diagonal.x / diagonal.y - 0.75) < 1e-10)
})

test("holding the Fire center starts continuous fire and release adds no second tap", () => {
  const b = boot()
  b.setPhase("playing")
  const start = { pointerId: 14, pointerType: "touch", clientX: 48, clientY: 48 }
  b.$("fireBtn").emit("pointerdown", start)
  b.advance(179)
  assert.equal(b.s.primaryFireHeld(), true)
  b.advance(1)
  assert.equal(b.s.primaryFireHeld(), true)
  assert.equal(b.s.firePresses.size, 1)
  b.s.firePresses.clear()
  b.window.emit("pointermove", { ...start, clientY: 10 })
  assert.equal(b.s.primaryFireHeld(), true, "aiming after a hold keeps firing")
  b.window.emit("pointerup", start)
  assert.equal(b.s.primaryFireHeld(), false)
  assert.equal(b.s.firePresses.size, 0, "release must not add another tap")
  b.$("fireBtn").emit("pointerdown", start)
  b.window.emit("pointermove", { ...start, clientY: 10 })
  b.advance(1000)
  assert.equal(b.s.primaryFireHeld(), true, "dragging keeps firing immediately")
  b.window.emit("pointercancel", start)
})

test("Fire aim keeps the hull driving east while the gun points north", () => {
  const net = require(assetPath("netcode.js"))
  const tank = { x: 200, y: 200, angle: 0, alive: true, track: 0 }
  const input = { stickX: 1, stickY: 0, ...net.fireAimInput(0, -1) }
  for (let i = 0; i < 30; i++)
    net.move(tank, input, 1 / 60, (t, x, y) => {
      t.x += x
      t.y += y
    })
  assert(Math.abs(tank.x - 264) < 1e-7)
  assert.equal(tank.y, 200)
  assert.equal(net.bodyHeading(tank), 0)
  assert.equal(tank.angle, -Math.PI / 2)
  assert.equal(net.controlsEqual(input, { ...input, aimX: 1, aimY: 0 }), false)
})
