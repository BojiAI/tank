"use strict"
const {
  extractDeclaration,
  extractFunction,
  extractInitializer,
  extractStatement,
} = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")
const identityFixture = require("./identity_fixture.cjs")
const source = fs.readFileSync(process.env.LEQRA_LAYOUT_SOURCE || assetPath("game.js"), "utf8")
const css = fs.readFileSync(process.env.LEQRA_LAYOUT_CSS || assetPath("style.css"), "utf8")
function declaration(name) {
  return extractFunction(source, name)
}
function node() {
  const classes = new Set()
  return {
    hidden: false,
    textContent: "",
    open: false,
    disabled: false,
    classList: {
      toggle: (k, on) => (on ? classes.add(k) : classes.delete(k)),
      contains: (k) => classes.has(k),
    },
    setAttribute() {},
    replaceChildren() {},
    querySelectorAll: () => [],
  }
}
function boot(width, height, coarse = false) {
  const nodes = new Map(),
    $ = (id) => {
      if (!nodes.has(id)) nodes.set(id, node())
      return nodes.get(id)
    }
  const s = {
    $,
    escapeHTML: (v) => String(v),
    innerWidth: width,
    innerHeight: height,
    window: { visualViewport: { height }, matchMedia: () => ({ matches: coarse }) },
    navigator: { maxTouchPoints: coarse ? 1 : 0 },
    IOS_WEBKIT: false,
    document: { body: node() },
    renderPowerLegend() {},
    clearMatchSelection() {},
    controlPairActive: () => false,
    pilotControlHint: () => "",
    controlKeyMap: () => ({}),
    controlHintHTML: () => "",
    controlSummary: () => "",
    modeInstructions: () => "",
    hasLocalP2: () => false,
    focusLost() {},
    syncArenaHeader() {},
    wrap: { getBoundingClientRect: () => ({ width: width - 20, height: height - 180 }) },
    stick: {},
    renderPixelRatio: () => 1,
    setStyle() {},
    cssW: 0,
    cssH: 0,
    dpr: 1,
    scale: 0,
    offsetX: 0,
    offsetY: 0,
    W: 588,
    H: 588,
    touchUI: false,
    touchLandscape: false,
    watching: false,
    isSpectating: () => s.watching,
  }
  vm.createContext(s)
  identityFixture(s, source)
  vm.runInContext(declaration("resize") + "\n" + declaration("setLayout"), s)
  return s
}

test("arena scores use only existing horizontal maze space", () => {
  const wide = boot(1600, 760)
  wide.resize()
  assert.equal(wide.document.body.classList.contains("arena-side-scores"), true)
  const compactDesktop = boot(796, 900)
  compactDesktop.setLayout()
  assert.equal(compactDesktop.touchUI, false)
  assert.equal(compactDesktop.offsetX, 42)
  assert.equal(compactDesktop.document.body.classList.contains("arena-side-scores"), true)
  const belowMinimum = boot(794, 900)
  belowMinimum.setLayout()
  assert.equal(belowMinimum.offsetX, 41)
  assert.equal(belowMinimum.document.body.classList.contains("arena-side-scores"), false)
  const touchscreen = boot(1600, 760, true)
  touchscreen.setLayout()
  assert.equal(touchscreen.touchUI, true)
  assert.equal(touchscreen.document.body.classList.contains("arena-side-scores"), true)
  const landscape = boot(844, 390, true)
  landscape.setLayout()
  assert.equal(landscape.document.body.classList.contains("arena-side-scores"), false)
  landscape.watching = true
  landscape.resize()
  assert.equal(landscape.document.body.classList.contains("arena-side-scores"), true)
  const narrow = boot(390, 760)
  narrow.resize()
  assert.equal(narrow.document.body.classList.contains("arena-side-scores"), false)
})

test("desktop uses a status footer, tablets combine the header, and phones retain two top rows", () => {
  for (const [width, height, touch, device, footer, combined] of [
    [1440, 900, false, [1440, 900], true, false],
    [500, 800, false, [1440, 900], true, false],
    [768, 1024, true, [768, 1024], false, true],
    [1024, 768, true, [768, 1024], false, true],
    [500, 768, true, [768, 1024], false, true],
    [390, 844, true, [390, 844], false, false],
    [844, 390, true, [390, 844], false, false],
  ]) {
    const s = boot(width, height, touch)
    s.window.screen = { width: device[0], height: device[1] }
    s.setLayout()
    assert.equal(s.document.body.classList.contains("status-footer"), footer, width + "x" + height)
    assert.equal(s.document.body.classList.contains("tablet-header"), combined, width + "x" + height)
  }
})

test("tablet header moves each live status row once and restores its original position on layout changes", () => {
  class Element {
    children = []
    parentElement = null
    hidden = false
    constructor(id) {
      this.id = id
    }
    get nextSibling() {
      return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] || null
    }
    insertBefore(node, next) {
      if (node.parentElement) node.parentElement.children.splice(node.parentElement.children.indexOf(node), 1)
      const at = next ? this.children.indexOf(next) : this.children.length
      this.children.splice(at, 0, node)
      node.parentElement = this
    }
    querySelector() {
      return this.children.find((child) => child.id === "actions")
    }
  }
  const ids = [
    "root",
    "gameHeader",
    "actions",
    "shell",
    "infinityPreviewBar",
    "infinityPreviewScoreboard",
    "arenaStatusBar",
    "stage",
    "dialog",
    "infiniteHeader",
    "infiniteStatusbar",
    "infiniteStage",
  ]
  const elements = new Map(ids.map((id) => [id, new Element(id)])),
    $ = (id) => elements.get(id),
    append = (parent, ...children) => children.forEach((id) => $(parent).insertBefore($(id), null)),
    body = node()
  append("root", "gameHeader", "shell")
  append("gameHeader", "actions")
  append("shell", "infinityPreviewBar", "arenaStatusBar", "stage")
  append("infinityPreviewBar", "infinityPreviewScoreboard")
  append("dialog", "infiniteHeader", "infiniteStatusbar", "infiniteStage")
  $("infinityPreviewBar").hidden = true
  const s = { $, document: { body }, arenaHeaderHomes: new Map() }
  vm.createContext(s)
  vm.runInContext(declaration("syncArenaHeader"), s)
  body.classList.toggle("tablet-header", true)
  s.syncArenaHeader()
  assert.equal($("arenaStatusBar").parentElement, $("gameHeader"))
  $("infinityPreviewBar").hidden = false
  s.syncArenaHeader()
  assert.equal($("infinityPreviewBar").parentElement, $("gameHeader"))
  assert.equal($("infinityPreviewScoreboard").parentElement, $("gameHeader"))
  assert.deepEqual(
    $("shell").children.map((child) => child.id),
    ["arenaStatusBar", "stage"],
  )
  append("infiniteHeader", "gameHeader")
  s.syncArenaHeader()
  s.syncArenaHeader()
  assert.equal($("infinityPreviewScoreboard").parentElement, $("infinityPreviewBar"))
  assert.deepEqual(
    $("gameHeader").children.map((child) => child.id),
    ["infiniteStatusbar", "actions"],
  )
  body.classList.toggle("tablet-header", false)
  s.syncArenaHeader()
  assert.deepEqual(
    $("dialog").children.map((child) => child.id),
    ["infiniteHeader", "infiniteStatusbar", "infiniteStage"],
  )
  assert.deepEqual(
    $("shell").children.map((child) => child.id),
    ["infinityPreviewBar", "arenaStatusBar", "stage"],
  )
})

test("startup shows the roster with room settings and visibility in the header", () => {
  const html = fs.readFileSync(require("node:path").join(__dirname, "../web/index.html"), "utf8"),
    stack = [],
    elements = [],
    voidTags = new Set([
      "area",
      "base",
      "br",
      "col",
      "embed",
      "hr",
      "img",
      "input",
      "link",
      "meta",
      "param",
      "source",
      "track",
      "wbr",
    ])
  for (const match of html.matchAll(/<\/?([a-z][a-z0-9]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const tag = match[1].toLowerCase(),
      raw = match[0]
    if (raw.startsWith("</")) {
      const index = stack.findLastIndex((node) => node.tag === tag)
      if (index >= 0) stack.length = index
      continue
    }
    const element = {
      tag,
      raw,
      id: raw.match(/\bid="([^"]+)"/)?.[1],
      parent: stack.at(-1),
      position: match.index,
    }
    elements.push(element)
    if (!voidTags.has(tag) && !raw.endsWith("/>")) stack.push(element)
  }
  const find = (id) => {
    const found = elements.filter((element) => element.id === id)
    assert.equal(found.length, 1, id + " remains a single existing element")
    return found[0]
  }
  const settings = find("roomSettings"),
    players = find("roomPlayers"),
    controls = find("roomControlsBtn")
  const settingsButton = find("roomSettingsBtn"),
    visibility = elements.find((element) => element.raw.includes("data-boji-visibility"))
  assert.match(settings.raw, /^<dialog\b/)
  assert.match(settingsButton.raw, /aria-controls="roomSettings"/)
  assert.equal(settingsButton.parent, visibility.parent)
  assert.match(settingsButton.parent.raw, /class="header-right"/)
  assert.equal(elements.some((element) => element.id === "joinOtherBtn"), false)
  assert.match(players.parent.raw, /class="net-content"/)
  assert.doesNotMatch(settings.raw, /\bopen\b/)
  assert.match(players.raw, /\bopen\b/)
  assert.equal(
    elements.some((element) => ["roomAccounts", "roomScripts"].includes(element.id)),
    false,
  )
  const roster = find("roomRoster")
  assert.equal(roster.parent.parent, players, "role controls and roster remain inside Players and bots")
  assert.match(
    declaration("initSpectators"),
    /\$\(["']roomRoster["']\)\.before\(actions\)/,
    "one primary role strip precedes the roster inside Players and bots",
  )
  assert.match(
    declaration("initSpectators"),
    /actions\.after\(localActions\)/,
    "the conditional P2 spectator card follows the primary card inside Players and bots",
  )
  assert.match(html.slice(find("addLocalBtn").position).split("</button>")[0], /添加本地 P2/)
  assert.doesNotMatch(declaration("initSpectators"), /\$\('roomCallsignForm'\)\.after\(actions\)/)
  assert.equal(controls.parent.parent, find("gameHeader"))
  assert.match(controls.raw, /class="icon-btn"/)
  assert.match(controls.raw, /aria-label="操作设置"/)
  assert.match(controls.raw, /aria-controls="controlsDialog"/)
  assert.match(html.slice(controls.position).split("</button>")[0], /<svg\b/)
  const toolbar = extractStatement(declaration("initFeatures"), "toolbar.innerHTML")
  assert.match(toolbar, /roomRulesBtn/)
  assert.match(toolbar, /roomPresetsBtn/)
  assert.doesNotMatch(
    toolbar,
    /roomControlsBtn/,
    "Room settings no longer creates a duplicate Controls launcher",
  )
  const nodes = { roomControlsBtn: {}, menuControlsBtn: {} },
    opened = []
  const binding = extractStatement(source, "$('roomControlsBtn').onclick")
  vm.runInNewContext(binding, { $: (id) => nodes[id], openFeature: (name) => opened.push(name) })
  nodes.roomControlsBtn.onclick()
  assert.deepEqual(opened, ["controls"])
  for (const id of ["infiniteCallsignForm", "infiniteP2CallsignForm"]) {
    const form = find(id)
    assert.match(form.raw, /data-arena="infinity"/)
    assert.match(form.parent.raw, /class="online-menu-actions"/)
    let ancestor = form.parent
    while (ancestor && ancestor.id !== "infinitePauseMenu") ancestor = ancestor.parent
    assert.ok(ancestor, "Infinity pause contains both callsign editors")
  }
})

test("every maze size retains its transform when switching between pilot and spectator", () => {
  const sizes = vm.runInNewContext("(" + extractInitializer(source, "MAZE_SIZES") + ")")
  for (const [width, height, coarse] of [
    [1440, 900, false],
    [390, 844, true],
    [844, 390, true],
    [844, 590, true],
  ]) {
    const s = boot(width, height, coarse)
    s.setLayout()
    for (const [name, [cols, rows]] of Object.entries(sizes)) {
      s.W = cols * 84
      s.H = rows * 84
      s.watching = false
      s.resize()
      const expected = [s.cssW, s.cssH, s.scale, s.offsetX, s.offsetY]
      for (const watching of [true, false]) {
        s.watching = watching
        s.resize()
        assert.deepEqual(
          [s.cssW, s.cssH, s.scale, s.offsetX, s.offsetY],
          expected,
          `${width}x${height} ${name} ${watching ? "spectator" : "pilot"}`,
        )
      }
    }
  }
})

test("Infinity startup covers every viewport without changing fixed match fit or stretching the maze", () => {
  for (const [width, height, coarse] of [
    [1440, 900, false],
    [390, 844, true],
    [320, 568, true],
    [844, 390, true],
  ]) {
    const s = boot(width, height, coarse)
    s.phase = "menu"
    s.setLayout()
    s.W = 2016
    s.H = 1176
    s.resize()
    const fit = [s.scale, s.offsetX, s.offsetY]
    s.document.body.classList.toggle("infinity-preview", true)
    s.resize()
    assert.ok(
      s.W * s.scale >= s.cssW - 1e-8 && s.H * s.scale >= s.cssH - 1e-8,
      width + "x" + height + " has no letterbox",
    )
    assert.equal(
      s.scale,
      Math.max(s.cssW / s.W, s.cssH / s.H),
      "one uniform cover scale preserves the maze aspect ratio",
    )
    assert.ok(s.offsetX <= 0 && s.offsetY <= 0)
    s.phase = "playing"
    s.resize()
    assert.deepEqual(
      [s.scale, s.offsetX, s.offsetY],
      fit,
      "a started fixed match never inherits the preview cover scale",
    )
    s.phase = "menu"
    s.document.body.classList.toggle("infinity-preview", false)
    s.resize()
    assert.deepEqual([s.scale, s.offsetX, s.offsetY], fit, "switching Infinity off restores the original fit")
  }
})

test("a phone keyboard cannot change the layout orientation or maze transform", () => {
  for (const [width, height] of [
    [390, 844],
    [844, 390],
  ]) {
    const s = boot(width, height, true)
    s.W = 2016
    s.H = 1176
    s.setLayout()
    const before = [s.touchLandscape, s.scale, s.offsetX, s.offsetY]
    for (const visualHeight of [height, 330, 220, height]) {
      s.window.visualViewport.height = visualHeight
      s.setLayout()
      assert.deepEqual([s.touchLandscape, s.scale, s.offsetX, s.offsetY], before)
    }
  }
})

test("rotation releases both arenas’ controls and invalidates the old joystick center", () => {
  const s = boot(390, 844, true),
    cleared = []
  s.focusLost = () => cleared.push("fixed")
  s.window.leqraInfinity = { resetControls: () => cleared.push("Infinity") }
  s.setLayout()
  assert.deepEqual(cleared, [])
  s.stick.cx = 48
  s.stick.cy = 750
  s.innerWidth = 844
  s.innerHeight = 390
  s.setLayout()
  assert.deepEqual(cleared, ["fixed", "Infinity"])
  assert.deepEqual(s.stick, { cx: 0, cy: 0 })
  s.setLayout()
  assert.equal(cleared.length, 2)
})

test("role CSS retains touch controls and cockpit slots, with the banner outside normal flow", () => {
  assert.doesNotMatch(
    css,
    /body\.spectating[^{}]*(?:\.touch-controls|#pilotLoadout1|#localLoadouts)\s*\{\s*[^{}]*display\s*\s*:\s*\s*none/,
    "spectating cannot collapse reserved control or cockpit space",
  )
  assert.match(css, /body\.spectating \.touch-controls\s*\{\s*[^}]*visibility\s*:\s*hidden/)
  assert.match(
    css,
    /#pilotLoadout1\[hidden\][^{}]*#pilotLoadout2\[hidden\]\s*\{\s*[^}]*display\s*:\s*grid\s*!important;\s*visibility\s*:\s*hidden/,
  )
  assert.match(declaration("initSpectators"), /wrap\.append\(banner\)/)
  // Existing fixed row geometry: one pilot is 14+30+12+2*4=64px;
  // stacked pilots are (30+10+3)*2 + 5px padding + 1px border + 5px gap = 97px.
  assert.match(css, /\.local-loadouts\s*\{\s*[^}]*min-height\s*:\s*64px;\s*align-content\s*:\s*start/)
  assert.match(
    css,
    /@media\s*\(max-width\s*:\s*560px\)\s*\{\s*\.local-loadouts\s*\{\s*min-height\s*:\s*97px;?\s*\};?\s*\}/,
    "adding/removing P2 cannot alter narrow-screen cockpit height",
  )
  assert.doesNotMatch(css, /body\.spectating\.two-local-pilots \.underbar\s*\{\s*[^}]*flex-wrap\s*:\s*wrap/)
})

test("changing the number of teams or players cannot enlarge the arena header", () => {
  assert.doesNotMatch(css, /[^{}]*many-sides[^{}]*\.arena-bar\s*\{\s*[^}]*(?:height|padding)/)
  assert.match(
    css,
    /body\.many-sides \.mobile-scores\s*\{\s*\s*display\s*:\s*flex;\s*/,
    "eight-side scores remain a single row",
  )
  assert.match(
    css,
    /\.objective-bar\[hidden\]\s*\{\s*display\s*:\s*flex\s*!important;\s*visibility\s*:\s*hidden;?\s*\}/,
    "Elimination keeps the objective modes’ reserved status row",
  )
})

test("the ready room clears its large title even after a match", () => {
  const render = declaration("renderOnlineRoom")
  assert.deepEqual(
    render.match(/\$\("roomTitle"\)\.(?:hidden|textContent|innerHTML) = [^\n]+/g),
    ['$("roomTitle").hidden = true', '$("roomTitle").textContent = ""'],
  )
})

test("the header Spectators action shows for online rooms and for local spectators", () => {
  const s = boot(390, 844, true),
    me = { id: 0, member: 1, kind: "human", spectating: true },
    r = { players: [], spectators: [me], host: 0, rules: { mode: "elimination" } }
  Object.assign(s, {
    mode: "room",
    phase: "playing",
    online: { roomData: null, connected: false },
    roomData: () => r,
    roomMember: () => me,
    localPlayerID: () => 0,
    secondaryMember: () => null,
    isSpectating: () => me.spectating,
    rolePending: false,
    swapPending: null,
    lastSpectatorUI: "",
    roomCapacity: () => 8,
    survivalSeatLocked: () => false,
    roomKickDisabled: () => false,
    spectatorRow: () => node(),
    isRoomHost: () => true,
    cancelSwap() {},
    currentRules: () => r.rules,
  })
  vm.runInContext(
    "function syncWaitingAgents() {}\n" + ["roomRoleHelpText", "syncRoomRole", "syncSpectatingHUD", "syncSpectators"].map(declaration).join("\n"),
    s,
  )
  for (const [mode, room, connected, hidden] of [
    ["room", null, false, false],
    ["online", null, false, true],
    ["online", r, true, false],
    ["online", r, false, false],
  ]) {
    s.mode = mode
    s.online.roomData = room
    s.online.connected = connected
    s.syncSpectators()
    assert.equal(s.$("spectatorsBtn").hidden, hidden, mode + " " + connected)
    assert.equal(s.$("toggleSpectateBtn").textContent, "返回参赛席")
    assert.equal(s.$("menuSpectateBtn").textContent, "返回参赛席")
    assert.equal(s.$("spectatorBanner").hidden, false)
    assert.equal(s.$("spectatorPlayBtn").disabled, mode === "online" && !connected)
  }
  s.mode = "room"
  r.spectators = []
  s.syncSpectators()
  assert.equal(s.$("spectatorsBtn").hidden, true)
})

test("P2 gets a matching colored spectator card only while watching, with independent Play and current role locks", () => {
  const s = boot(320, 568, true),
    primary = { id: 0, member: 1, kind: "human", name: "<LEAD & A>", color: "#32c5ff" },
    local = { id: 1, member: 2, kind: "local", owner: 0, name: "W".repeat(32), color: "#ffcb66" }
  const r = {
    players: [primary, local],
    spectators: [],
    host: 0,
    rules: { mode: "elimination", teamMode: "ffa" },
  }
  Object.assign(s, {
    mode: "room",
    phase: "menu",
    online: { connected: true },
    roomData: () => r,
    roomMember: (id) => [...r.players, ...r.spectators].find((p) => p.id === id),
    localPlayerID: () => 0,
    rolePending: false,
    swapPending: null,
    lastSpectatorUI: "",
    roomCapacity: () => 8,
    survivalSeatLocked: () => false,
    roomKickDisabled: () => false,
    spectatorRow: () => node(),
    isRoomHost: () => true,
    cancelSwap() {},
    syncSpectatingHUD() {},
    syncWaitingAgents() {},
  })
  vm.runInContext(extractDeclaration(source, "escapeHTML") + ";this.escapeHTML=escapeHTML;", s)
  vm.runInContext(["roomRoleHelpText", "syncRoomRole", "syncSpectators"].map(declaration).join("\n"), s)
  for (const mode of ["room", "online"]) {
    s.mode = mode
    r.players = [primary, local]
    r.spectators = []
    primary.spectating = local.spectating = false
    s.syncSpectators()
    assert.equal(
      s.$("roomRoleStrip").hidden,
      true,
      "active P1 uses its roster SPECTATE action instead of a separate role card",
    )
    assert.equal(s.$("roomP2RoleStrip").hidden, true, "the active P2 row keeps its single SPECTATE action")
    assert.equal(s.$("toggleSpectateBtn").textContent, "观战")
    r.players = []
    r.spectators = [primary, local]
    primary.spectating = local.spectating = true
    s.syncSpectators()
    assert.equal(s.$("roomRoleStrip").hidden, false)
    assert.equal(s.$("roomP2RoleStrip").hidden, false)
    assert.match(s.$("roomRoleLabel").innerHTML, /color:#32c5ff/)
    assert.match(s.$("roomRoleLabel").innerHTML, /&lt;LEAD &amp; A&gt; \(P1\).* 正在观战/)
    assert.ok(s.$("roomP2RoleLabel").innerHTML.includes("color:#ffcb66"))
    assert.ok(s.$("roomP2RoleLabel").innerHTML.includes(local.name + " (P2)"))
    assert.equal(s.$("roomRoleHelp").textContent, s.$("roomP2RoleHelp").textContent)
    for (const id of ["toggleSpectateBtn", "toggleP2SpectateBtn", "menuSpectateBtn"]) {
      assert.equal(s.$(id).textContent, "返回参赛席")
      assert.equal(s.$(id).disabled, false)
    }
    for (const lock of ["pending", "full", "away", "matchmaking", "survival", "disconnected"]) {
      s.rolePending = lock === "pending"
      r.awayMatch = lock === "away"
      r.matchmaking = lock === "matchmaking"
      s.survivalSeatLocked = () => lock === "survival"
      s.online.connected = lock !== "disconnected"
      r.players = lock === "full" ? Array(8).fill({ kind: "bot" }) : []
      s.syncSpectators()
      for (const id of ["toggleSpectateBtn", "toggleP2SpectateBtn"])
        assert.equal(
          !!s.$(id).disabled,
          lock !== "disconnected" || mode === "online",
          mode + " " + lock + " " + id,
        )
    }
    s.rolePending = false
    r.awayMatch = r.matchmaking = false
    s.survivalSeatLocked = () => false
    s.online.connected = true
    r.players = []
  }
  let changed
  s.setPlayerSpectating = (player, value) => (changed = { player, value })
  const binding = extractStatement(declaration("initSpectators"), "$('toggleP2SpectateBtn').onclick")
  vm.runInContext(binding, s)
  s.$("toggleP2SpectateBtn").onclick()
  assert.equal(changed.player, local)
  assert.equal(changed.value, false, "P2 Play never changes P1’s role")
  r.spectators = [primary]
  s.syncSpectators()
  assert.equal(s.$("roomP2RoleStrip").hidden, true, "removing P2 removes the extra role card")
})

test("local spectators keep selected and automatic tank paint across viewer seat moves", () => {
  const primary = { id: 3, member: 1, kind: "human", name: "LEAD", team: 0 },
    local = { id: 5, member: 2, kind: "local", owner: 3, name: "WING", team: 0, colorIndex: 7 }
  const rules = { teamMode: "ffa" },
    s = {
      mode: "room",
      phase: "menu",
      MAX_TANKS: 8,
      scores: Array(8).fill(0),
      localRoom: { self: 3, code: "LOCAL", rules, players: [primary, local] },
      currentRules: () => rules,
      roomCapacity: () => 8,
      clearLocalSeat() {},
    }
  vm.createContext(s)
  vm.runInContext(
    ["COLORS", "colorIndex", "teamColor", "roomData"]
      .map((name) => extractDeclaration(source, name))
      .join("\n") + "\nthis.roomData=roomData;this.teamColor=teamColor;",
    s,
  )
  identityFixture(s, source)
  vm.runInContext(declaration("moveLocalMember"), s)
  const colors = [s.teamColor(3, 0), s.teamColor(5, 0, 7)]
  s.moveLocalMember(local, 8, true)
  s.moveLocalMember(primary, 9, true)
  assert.equal(local.owner, 9, "P2 ownership follows the primary spectator seat")
  assert.deepEqual(
    Array.from(s.roomData().spectators, (p) => p.color),
    colors,
  )
  assert.equal(s.localPilotIdentity(0).color, colors[0])
  assert.equal(s.localPilotIdentity(1).color, colors[1])
  assert.equal(primary.spectatorColor, colors[0])
  assert.equal(local.spectatorColor, undefined, "explicit selections do not need an automatic-color cache")
  rules.teamMode = "teams"
  primary.team = 2
  rules.teamColors = [0, 4]
  assert.equal(
    s.roomData().spectators[0].color,
    s.teamColor(9, 2),
    "team paint still follows current team rules",
  )
  rules.teamMode = "ffa"
  s.moveLocalMember(primary, 2, false)
  assert.equal(primary.spectatorColor, undefined, "returning to play clears temporary viewer paint")
})
