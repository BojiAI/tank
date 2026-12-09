"use strict"
const { extractDeclaration, extractFunction, sourceIndex } = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict")
const { readFileSync } = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")
const source = readFileSync(assetPath("game.js"), "utf8")
function declaration(name) {
  return extractFunction(source, name)
}
class Element {
  constructor() {
    this.value = ""
    this.dataset = {}
    this.attributes = {}
    this.hidden = false
    this.disabled = false
    this.textContent = ""
    this.style = { setProperty: (k, v) => (this[k] = v) }
    this.classList = { toggle() {} }
  }
  setAttribute(k, v) {
    this.attributes[k] = v
  }
  getAttribute(k) {
    return this.attributes[k]
  }
  showModal() {
    this.open = true
  }
  focus() {
    this.focused = true
  }
  scrollIntoView() {
    this.revealed = true
  }
}
function boot({ online = false, count = 4, extraModes = true } = {}) {
  const elements = new Map(),
    $ = (id) => {
      if (!elements.has(id)) {
        const el = new Element()
        el.parentElement = new Element()
        elements.set(id, el)
      }
      return elements.get(id)
    }
  $("roomMapSize").options = [
    { value: "compact", textContent: "Compact, 7 × 7" },
    { value: "large", textContent: "Large, 12 × 10" },
  ]
  const modeIDs = extraModes ? ["elimination", "ctf", "koth", "survival", "infinity"] : []
  const choices = modeIDs.map((id) => {
    const el = new Element()
    el.dataset.roomMode = id
    return el
  })
  const timers = new Map()
  let timer = 0
  const s = {
    pickupHelpText: () => "",
    console,
    pilotControlHint: () => "",
    controlKeyMap: () => ({}),
    controlHintHTML: () => "",
    mode: online ? "online" : "room",
    phase: online ? "onlineLobby" : "menu",
    EXTRA_GAME_MODES_ENABLED: extraModes,
    MAX_TANKS: 8,
    pendingRoomMode: null,
    roomModeObserved: "",
    roomModeError: "",
    roomModeContext: "",
    rulesPending: false,
    presetsPending: false,
    escapeHTML: (v) => String(v),
    POWER: { rapid: {}, shield: {} },
    localRoom: {
      code: "LOCAL",
      self: 0,
      players: Array.from({ length: count }, (_, id) => ({
        id,
        kind: id ? "bot" : "human",
        team: 0,
        connected: true,
      })),
      rules: null,
    },
    online: { id: 0, member: 1, code: "ONLINE", connected: true, socket: {}, roomData: null },
    $,
    document: {
      body: { classList: { contains: (name) => name === "room-setup" } },
      querySelectorAll: (selector) => (selector === "[data-room-mode]" ? choices : []),
      createElement: () => new Element(),
    },
    sent: [],
    sendOnline(message) {
      s.sent.push(message)
      return !s.sendFails
    },
    setTimeout(fn) {
      timers.set(++timer, fn)
      return timer
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    rememberedRulesForMode() {
      return null
    },
    persistLocalRoomRules(r) {
      s.persisted = r
    },
    resetPreviewIfLobby(options) {
      s.preview = options
    },
    renderOnlineRoom() {
      s.syncRoomModePicker()
    },
    syncFeatureSummary() {
      s.syncRoomModePicker()
    },
    localPlayerID: () => (s.mode === "online" ? s.online.id : s.localRoom.self),
    roomMembers: (r) => r?.players || s.localRoom.players,
  }
  Object.assign(s, {
    infinityOffline: false,
    infinityOnline: true,
    location: { protocol: "https:" },
    navigator: { onLine: true },
    save() {},
    rememberRenderedRoomSetup() {},
  })
  s.roomData = () =>
    s.mode === "online"
      ? s.online.roomData
      : { host: 0, players: s.localRoom.players.filter((p) => !p.spectating), rules: s.localRoom.rules }
  vm.createContext(s)
  vm.runInContext(
    source.slice(sourceIndex(source, "const ROOM_MODES="), sourceIndex(source, "function roomModeEditable(")),
    s,
  )
  vm.runInContext(extractDeclaration(source, "MAZE_SIZES"), s)
  vm.runInContext(declaration("orderedRoster"), s)
  for (const name of [
    "cleanPilotName",
    "defaultRoomRules",
    "defaultModeRules",
    "currentRules",
    "validateTeamNames",
    "infinityBotSpawnRates",
    "validateRoomRules",
    "mapDimensions",
    "mapSetupChanged",
    "activeTeamCount",
    "nextRoomTeam",
    "balanceLocalTeams",
    "normalizeRoomTeams",
    "setLocalRules",
    "isRoomHost",
    "isRoomEditable",
    "roomModeEditable",
    "rulesForRoomMode",
    "clearRoomModePending",
    "paintRoomModeChoice",
    "syncRoomModePicker",
    "openRoomSettings",
    "rejectRoomMode",
    "selectRoomMode",
    "selectRoomSetting",
    "roomModeKeydown",
    "initRoomModePicker",
    "modeLabel",
    "updateRuleHelp",
    "readRuleTeamSettings",
    "submitRules",
    "roomSetupRulesKey",
    "roomSetupRosterKey",
    "finishRoomSetupRequest",
    "syncRoomSetupPending",
    "sendRoomSetupRequest",
  ])
    vm.runInContext(declaration(name), s)
  s.localRoom.rules = s.defaultRoomRules()
  s.online.roomData = { host: 0, phase: "lobby", players: s.localRoom.players, rules: s.defaultRoomRules() }
  s.syncRoomModePicker()
  s.choices = choices
  return { s, $, choices, timers }
}
test("home selection applies mode defaults while preserving map, power-ups and team identity", () => {
  const { s, $ } = boot()
  s.localRoom.rules = {
    ...s.localRoom.rules,
    mapSize: "huge",
    pickupRate: "slow",
    friendlyFire: true,
    respawnSeconds: 7,
    teamNames: ["A", "B", "C", "D"],
    weapons: ["shield"],
  }
  for (const [mode, score, time, team] of [
    ["ctf", 3, 180, "teams"],
    ["koth", 30, 180, "teams"],
    ["survival", 15, 75, "teams"],
    ["elimination", 5, 75, "teams"],
  ]) {
    assert.equal(s.selectRoomMode(mode), true)
    const r = s.currentRules()
    assert.equal(r.mode, mode)
    assert.equal(r.scoreTarget, score)
    assert.equal(r.timeLimit, time)
    assert.equal(r.teamMode, team)
    assert.equal(r.mapSize, "huge")
    assert.equal(r.pickupRate, "slow")
    assert.equal(r.respawnSeconds, 7)
    assert.equal(r.friendlyFire, true)
    assert.deepEqual(Array.from(r.weapons), ["shield"])
    assert.deepEqual(Array.from(r.teamNames), ["A", "B", "C", "D"])
    assert.equal(s.preview.regenerateMaze, false)
    assert.equal(s.preview.resetPickups, false)
    assert.equal(s.persisted.mode, mode)
    assert.equal(s.choices.find((b) => b.getAttribute("aria-checked") === "true").dataset.roomMode, r.mode)
  }
})
test("clicking the current mode preserves custom score and time; Hill keeps FFA when available", () => {
  const { s } = boot()
  s.localRoom.rules.scoreTarget = 19
  s.localRoom.rules.timeLimit = 320
  assert.equal(s.selectRoomMode("elimination"), true)
  assert.equal(s.currentRules().scoreTarget, 19)
  assert.equal(s.currentRules().timeLimit, 320)
  assert.equal(s.preview, undefined)
  assert.equal(s.selectRoomMode("koth"), true)
  assert.equal(s.currentRules().teamMode, "ffa")
})
test("team damage can be toggled from room settings and follows the host's confirmed rules", () => {
  const { s, $ } = boot({ online: true })
  s.initRoomModePicker({ before() {} })
  const toggle = $("roomFriendlyFire")
  assert.equal(toggle.parentElement.hidden, true)
  assert.equal(s.selectRoomSetting("friendlyFire", true), false)
  assert.equal(s.sent.length, 0)

  const room = s.online.roomData
  room.rules.teamMode = "teams"
  s.syncRoomModePicker()
  assert.equal(toggle.parentElement.hidden, false)
  assert.equal(toggle.disabled, false)
  assert.equal(toggle.checked, false)
  toggle.onchange({ target: { checked: true } })
  assert.equal(s.sent.length, 1)
  assert.equal(s.sent[0].type, "rules")
  assert.equal(s.sent[0].rules.friendlyFire, true)
  assert.equal(room.rules.friendlyFire, false)
  assert.equal(toggle.disabled, true)

  room.rules = s.sent[0].rules
  room.host = 1
  s.syncRoomModePicker()
  assert.equal(toggle.checked, true)
  assert.equal(toggle.disabled, true)
  toggle.onchange({ target: { checked: false } })
  assert.equal(s.sent.length, 1)
})

test("CTF and survival normalize the entire existing lineup without replacing participants", () => {
  const { s } = boot()
  const players = s.localRoom.players
  s.selectRoomMode("ctf")
  assert.deepEqual(
    players.map((p) => p.team),
    [1, 1, 2, 2],
  )
  s.selectRoomMode("survival")
  assert.deepEqual(
    players.map((p) => p.team),
    [1, 1, 1, 1],
  )
  s.selectRoomMode("elimination")
  assert.deepEqual(
    players.map((p) => p.team),
    [1, 1, 2, 2],
  )
  assert.equal(s.localRoom.players, players)
})
test("oversized survival squads roll back before local mutation or any online message", () => {
  for (const online of [false, true]) {
    const { s, $ } = boot({ online, count: 5 }),
      before = JSON.stringify(s.currentRules())
    assert.equal(s.selectRoomMode("survival"), false)
    assert.equal(JSON.stringify(s.currentRules()), before)
    assert.equal(s.sent.length, 0)
    assert.equal(String(s.choices.findIndex((b) => b.getAttribute("aria-checked") === "true")), "0")
    assert.match($("roomModeNotice").textContent, /4 辆/)
    assert.equal($("roomModeNotice").getAttribute("role"), "alert")
    assert.equal($("roomModeNotice").focused, true)
    assert.equal($("roomModeNotice").revealed, true)
    assert.equal(s.roomData().players.length, 5)
  }
})
test("icon buttons expose one checked mode and one tab stop without a range slider", () => {
  const { s, choices } = boot()
  let markup = ""
  s.initRoomModePicker({
    before(picker) {
      markup = picker.innerHTML
    },
  })
  assert.doesNotMatch(markup, /type="range"|roomModeSlider/)
  assert.match(markup, /role="radiogroup"/)
  assert.equal((markup.match(/role="radio"/g) || []).length, 5)
  for (const choice of choices) {
    choice.onclick()
    assert.equal(s.infinityOffline ? "infinity" : s.currentRules().mode, choice.dataset.roomMode)
    assert.equal(choices.filter((b) => b.getAttribute("aria-checked") === "true").length, 1)
    assert.equal(choices.filter((b) => b.tabIndex === 0).length, 1)
    assert.equal(choice.tabIndex, 0)
  }
})
test("elimination-only room settings retain map and format controls without mode choices", () => {
  const { s, $ } = boot({ extraModes: false })
  s.initRoomModePicker({
    before(picker) {
      assert.doesNotMatch(picker.innerHTML, /role="radio(?:group)?"/)
      assert.match(picker.innerHTML, /id="roomTeamMode"/)
      assert.match(picker.innerHTML, /id="roomMapSize"/)
    },
  })
  $("roomTeamMode").onchange({ target: { value: "teams" } })
  assert.equal(s.currentRules().teamMode, "teams")
})
test("online selection waits for the matching authoritative mode and blocks duplicate requests", () => {
  const { s, $, timers } = boot({ online: true })
  s.selectRoomMode("ctf")
  assert.equal(s.sent[0].type, "rules")
  assert.equal(s.sent[0].rules.teamMode, "teams")
  assert.equal(s.currentRules().mode, "elimination")
  assert.ok(
    s.choices.every((b) => !b.disabled && b.getAttribute("aria-disabled") === "true"),
    "pending radios retain focus",
  )
  assert.match($("roomModeNotice").textContent, /正在应用 夺旗/)
  assert.equal(s.selectRoomMode("koth"), false)
  assert.equal(s.sent.length, 1)
  s.online.roomData = { ...s.online.roomData, players: [...s.online.roomData.players] }
  s.syncRoomModePicker()
  assert.ok(s.pendingRoomMode, "unrelated roster packet must not acknowledge mode")
  s.online.roomData.rules = s.sent[0].rules
  s.syncRoomModePicker()
  assert.equal(s.pendingRoomMode, null)
  assert.equal(
    s.choices.every((b) => b.disabled),
    false,
  )
  assert.equal(String(s.choices.findIndex((b) => b.getAttribute("aria-checked") === "true")), "1")
  assert.equal(timers.size, 0)
})
test("online failure, server rejection and acknowledgement timeout restore the real selection", () => {
  for (const failure of ["send", "server", "timeout"]) {
    const { s, $, timers } = boot({ online: true })
    s.sendFails = failure === "send"
    s.selectRoomMode("koth")
    if (failure === "server") s.rejectRoomMode("The roster changed.")
    if (failure === "timeout") [...timers.values()][0]()
    assert.equal(s.currentRules().mode, "elimination")
    assert.equal(s.pendingRoomMode, null)
    assert.equal(
      s.choices.every((b) => b.disabled),
      false,
    )
    assert.equal(String(s.choices.findIndex((b) => b.getAttribute("aria-checked") === "true")), "0")
    assert.ok($("roomModeNotice").textContent.length > 0)
  }
  assert.notEqual(
    sourceIndex(source, "if(msg.action==='rules'&&pendingRoomMode){rejectRoomMode(msg.message);break;}"),
    -1,
  )
})
test("guests, active matches, matchmaking, disconnection and other pending settings are read-only", () => {
  for (const scenario of [
    "guest",
    "playing",
    "queue",
    "matchmaking",
    "awayMatch",
    "disconnected",
    "rules",
    "preset",
  ]) {
    const { s, $ } = boot({ online: true })
    if (scenario === "guest") s.online.roomData.host = 1
    else if (scenario === "playing") s.phase = "playing"
    else if (scenario === "disconnected") s.online.connected = false
    else if (scenario === "rules") s.rulesPending = true
    else if (scenario === "preset") s.presetsPending = true
    else s.online.roomData[scenario] = {}
    s.syncRoomModePicker()
    assert.equal(
      s.choices.every((b) => b.disabled),
      true,
      scenario,
    )
    assert.equal(s.selectRoomMode("ctf"), false, scenario)
    assert.equal(s.sent.length, 0, scenario)
  }
})
test("preset changes, authoritative updates and reconnects refresh the selector without stale pending state", () => {
  const local = boot()
  local.s.localRoom.rules = local.s.rulesForRoomMode("survival")
  local.s.syncRoomModePicker()
  assert.equal(String(local.choices.findIndex((b) => b.getAttribute("aria-checked") === "true")), "3")
  const { s, $, timers } = boot({ online: true })
  s.selectRoomMode("ctf")
  s.online.socket = {}
  s.online.roomData.rules = s.rulesForRoomMode("koth")
  s.syncRoomModePicker()
  assert.equal(s.pendingRoomMode, null)
  assert.equal(String(s.choices.findIndex((b) => b.getAttribute("aria-checked") === "true")), "2")
  assert.equal(timers.size, 0)
  s.online.roomData.host = 1
  s.syncRoomModePicker()
  assert.equal(
    s.choices.every((b) => b.disabled),
    true,
  )
  assert.match($("roomModeNotice").textContent, /房主/)
})
test("Rules use the selected mode without a second mode dropdown", () => {
  const { s, $ } = boot()
  Object.assign(s, { mapDimensions: () => [12, 10], pickupLimitText: () => "", pickupLifetime: () => 30 })
  s.updateRuleHelp()
  assert.equal($("ruleScoreLabel").textContent, "获胜所需回合数")
  s.selectRoomMode("survival")
  s.updateRuleHelp()
  assert.equal($("roomTeamMode").value, "teams")
  assert.equal($("roomTeamMode").disabled, true)
  assert.equal($("ruleScoreLabel").textContent, "通关波数")
  assert.equal($("rulesModeName").textContent, "生存")
  assert.equal($("rule-respawnSeconds").parentElement.hidden, true)
  assert.doesNotMatch(source, /id="rule-mode"|\$\('rule-mode'\)|RULES & MODE/)
  assert.doesNotMatch(source, /id="rule-(teamMode|mapSize)"|\$\('rule-(teamMode|mapSize)'\)/)
})
test("room Infinity retains fixed-mode field geometry while disabling inapplicable choices", () => {
  const { s, $ } = boot()
  assert.equal(s.selectRoomMode("infinity"), true)
  assert.equal($("roomTeamMode").disabled, false)
  assert.equal($("roomMapSize").hidden, false)
  assert.equal($("roomMapSize").disabled, true)
  assert.equal($("roomPortraitLabel").hidden, false)
  assert.equal($("roomPortraitMaze").disabled, true)
  assert.equal(s.selectRoomSetting("teamMode", "teams"), true)
  s.updateRuleHelp()
  assert.equal($("rulesModeName").textContent, "无限模式")
  assert.equal($("rule-infinityTarget").parentElement.hidden, false)
  assert.equal($("rule-infinityTarget").disabled, false)
  assert.equal($("rule-timeLimit").parentElement.hidden, true)
  assert.equal($("rule-respawnSeconds").parentElement.hidden, true)
  assert.equal($("rule-weapon-options").hidden, true)
  assert.equal($("rule-teamName4").parentElement.hidden, false)
})
test("arrow keys wrap across mode choices; Home and End reach the first and last", () => {
  const { s, choices } = boot()
  let index = 0
  for (const [code, want] of [
    ["ArrowRight", 1],
    ["ArrowDown", 2],
    ["End", 4],
    ["ArrowRight", 0],
    ["ArrowLeft", 4],
    ["Home", 0],
    ["ArrowUp", 4],
  ]) {
    let prevented = false
    s.roomModeKeydown({
      code,
      currentTarget: choices[index],
      preventDefault() {
        prevented = true
      },
    })
    assert.equal(prevented, true)
    assert.equal(s.infinityOffline ? "infinity" : s.currentRules().mode, choices[want].dataset.roomMode)
    assert.equal(choices[want].focused, true)
    assert.equal(choices[want].tabIndex, 0)
    index = want
  }
})
test("mode keys ignore shortcuts, unrelated keys, repeats and unavailable editing", () => {
  for (const extra of [
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { repeat: true },
    { code: "KeyF" },
    { code: "Tab" },
  ]) {
    const { s, choices } = boot()
    s.roomModeKeydown({ code: "ArrowRight", currentTarget: choices[0], preventDefault() {}, ...extra })
    assert.equal(s.currentRules().mode, "elimination")
  }
  const { s, choices } = boot({ online: true })
  s.online.roomData.host = 1
  s.roomModeKeydown({ code: "ArrowRight", currentTarget: choices[0], preventDefault() {} })
  assert.equal(s.sent.length, 0)
  assert.equal(
    choices.some((b) => b.focused),
    false,
  )
})
test("authoritative updates clear rejection messages and preserve the selected mode after lost edit access", () => {
  const { s, $ } = boot({ online: true })
  s.rejectRoomMode("The squad is too large.")
  s.online.roomData.rules = s.rulesForRoomMode("koth")
  s.syncRoomModePicker()
  assert.equal(s.roomModeError, "")
  assert.equal(String(s.choices.findIndex((b) => b.getAttribute("aria-checked") === "true")), "2")
  assert.equal($("roomModeNotice").hidden, true)
  s.online.roomData.host = 1
  s.syncRoomModePicker()
  assert.equal(String(s.choices.findIndex((b) => b.getAttribute("aria-checked") === "true")), "2")
  assert.equal(
    s.choices.every((b) => b.disabled),
    true,
  )
})
test("an open Rules form refreshes when its authoritative mode changes, preserving drafts on unrelated updates", () => {
  const { s, $ } = boot({ online: true })
  Object.assign(s, {
    displayScoreTarget: () => "",
    modeInstructions: () => "",
    roomStartError: () => "",
    controlSummary: () => "",
    fieldManualHTML: () => "",
    Theme: { colors: ["a", "b", "c", "d"] },
    teamName: (i, r) => r.teamNames[i - 1],
    renderPowerLegend() {},
    updateRuleHelp() {
      s.helpUpdates = (s.helpUpdates || 0) + 1
    },
  })
  for (let i = 1; i <= 4; i++) {
    $("rule-teamName" + i).parentElement.querySelector = () => ({})
    $("rule-teamColor" + i).previousElementSibling = { style: {} }
  }
  for (const name of ["featureNotice", "fillRulesForm", "syncFeatureSummary"])
    vm.runInContext(declaration(name), s)
  s.fillRulesForm()
  $("rulesDialog").open = true
  $("rule-scoreTarget").value = "19"
  s.syncFeatureSummary()
  assert.equal($("rule-scoreTarget").value, "19")
  assert.equal($("rulesDialog").dataset.mode, "elimination")
  s.online.roomData.rules = s.rulesForRoomMode("koth")
  s.syncFeatureSummary()
  assert.equal($("rule-scoreTarget").value, 30)
  assert.equal($("rule-timeLimit").value, 180)
  assert.equal($("rulesDialog").dataset.mode, "koth")
  $("rule-timeLimit").value = "222"
  s.online.roomData.players[1].ready = true
  s.syncFeatureSummary()
  assert.equal($("rule-timeLimit").value, "222")
})

// Lobby setting regressions exercise the shipped request and local rule paths.
test("lobby format balances teams while map changes alone regenerate the maze", () => {
  const { s, $ } = boot()
  s.localRoom.rules.scoreTarget = 17
  s.localRoom.rules.timeLimit = 240
  assert.equal(s.selectRoomSetting("teamMode", "teams"), true)
  assert.deepEqual(
    s.localRoom.players.map((p) => p.team),
    [1, 1, 2, 2],
  )
  assert.equal(s.preview.regenerateMaze, false)
  s.localRoom.players[1].team = 2
  assert.equal(s.selectRoomSetting("mapSize", "huge"), true)
  assert.equal(s.preview.regenerateMaze, true)
  assert.equal(s.localRoom.players[1].team, 2)
  assert.equal(s.currentRules().scoreTarget, 17)
  assert.equal(s.currentRules().timeLimit, 240)
  assert.equal($("roomMapSize").value, "huge")
  s.preview = undefined
  assert.equal(s.selectRoomSetting("mapSize", "huge"), true)
  assert.equal(s.preview, undefined)
  assert.equal(s.selectRoomSetting("teamMode", "ffa"), true)
  assert.deepEqual(
    s.localRoom.players.map((p) => p.team),
    [0, 0, 0, 0],
  )
  assert.equal(s.preview.regenerateMaze, false)
})
test("lobby format and map wait for matching authoritative fields and roll back failures", () => {
  for (const [field, value, id] of [
    ["teamMode", "teams", "roomTeamMode"],
    ["mapSize", "huge", "roomMapSize"],
  ]) {
    const { s, $ } = boot({ online: true }),
      before = s.currentRules()[field]
    assert.equal(s.selectRoomSetting(field, value), true)
    assert.equal(s.sent.length, 1)
    assert.equal(s.currentRules()[field], before)
    assert.equal($(id).value, before)
    assert.equal($("roomTeamMode").disabled, true)
    assert.equal($("roomMapSize").disabled, true)
    assert.equal(s.selectRoomMode("ctf"), false)
    s.online.roomData = { ...s.online.roomData, players: [...s.online.roomData.players] }
    s.syncRoomModePicker()
    assert.ok(s.pendingRoomMode, "unchanged mode must not acknowledge a format/map request")
    s.online.roomData.rules = s.sent[0].rules
    s.syncRoomModePicker()
    assert.equal(s.pendingRoomMode, null)
    assert.equal($(id).value, value)
    assert.equal($(id).disabled, false)
    for (const failure of ["send", "server", "timeout", "disconnect", "socket"]) {
      const b = boot({ online: true })
      b.s.sendFails = failure === "send"
      b.$(id).value = value
      b.s.selectRoomSetting(field, value)
      if (failure === "server") b.s.rejectRoomMode("Rejected")
      if (failure === "timeout") [...b.timers.values()][0]()
      if (failure === "disconnect") {
        b.s.online.connected = false
        b.s.syncRoomModePicker()
      }
      if (failure === "socket") {
        b.s.online.socket = {}
        b.s.syncRoomModePicker()
      }
      assert.equal(b.s.pendingRoomMode, null, failure)
      assert.equal(b.$(id).value, b.s.currentRules()[field], failure)
    }
  }
})
test("lobby format and map honor all host permissions and keep objective teams locked", () => {
  for (const scenario of [
    "guest",
    "playing",
    "queue",
    "matchmaking",
    "awayMatch",
    "disconnected",
    "rules",
    "preset",
  ]) {
    const { s, $ } = boot({ online: true })
    if (scenario === "guest") s.online.roomData.host = 1
    else if (scenario === "playing") s.phase = "playing"
    else if (scenario === "disconnected") s.online.connected = false
    else if (scenario === "rules") s.rulesPending = true
    else if (scenario === "preset") s.presetsPending = true
    else s.online.roomData[scenario] = {}
    s.syncRoomModePicker()
    assert.equal($("roomTeamMode").disabled, true, scenario)
    assert.equal($("roomMapSize").disabled, true, scenario)
    assert.equal(s.selectRoomSetting("teamMode", "teams"), false, scenario)
    assert.equal(s.selectRoomSetting("mapSize", "huge"), false, scenario)
    assert.equal(s.sent.length, 0, scenario)
  }
  for (const mode of ["ctf", "survival"]) {
    const { s, $ } = boot()
    s.selectRoomMode(mode)
    assert.equal($("roomTeamMode").disabled, true)
    assert.equal($("roomMapSize").disabled, false)
    assert.equal(s.selectRoomSetting("teamMode", "ffa"), false)
    assert.equal(s.currentRules().teamMode, "teams")
    assert.equal(s.selectRoomSetting("mapSize", "compact"), true)
  }
})
test("lobby selectors follow mode in reading order and replace the Rules fields", () => {
  const { s, $ } = boot()
  let html = ""
  s.initRoomModePicker({
    before(p) {
      html = p.innerHTML
    },
  })
  assert.ok(html.indexOf('id="roomModeChoices"') < html.indexOf('id="roomTeamMode"'))
  assert.ok(html.indexOf('id="roomTeamMode"') < html.indexOf('id="roomMapSize"'))
  assert.equal((html.match(/id="roomMapSize"/g) || []).length, 1)
  $("roomTeamMode").onchange({ target: { value: "teams" } })
  assert.equal(s.currentRules().teamMode, "teams")
  $("roomMapSize").onchange({ target: { value: "giant" } })
  assert.equal(s.currentRules().mapSize, "giant")
  assert.match(html, /id="roomPortraitMaze" type="checkbox"[^>]*>纵向迷宫/)
  assert.ok(html.indexOf('id="roomMapSize"') < html.indexOf('id="roomPortraitMaze"'))
  $("roomPortraitMaze").onchange({ target: { checked: true } })
  assert.equal(s.currentRules().portraitMaze, true)
  assert.doesNotMatch(declaration("initFeatures"), /rule-(teamMode|mapSize)/)
  const index = readFileSync(path.join(__dirname, "../web/index.html"), "utf8")
  assert.match(index, /id="startRoomBtn"[^>]*>\s*<span>开始<\/span>/)
  assert.match(declaration("renderOnlineRoom"), /firstElementChild.textContent\s*=\s*["']开始["']/)
})

test("portrait changes rectangular geometry, keeps square previews, and survives a mode switch", () => {
  const { s, $ } = boot()
  assert.equal(s.selectRoomSetting("portraitMaze", true), true)
  assert.deepEqual(Array.from(s.mapDimensions()), [10, 12])
  assert.equal(s.preview.regenerateMaze, true)
  assert.equal($("roomMapSize").options[1].label, "Large, 10 × 12")
  s.selectRoomMode("survival")
  assert.equal(s.currentRules().portraitMaze, true)
  s.selectRoomSetting("mapSize", "compact")
  s.selectRoomSetting("portraitMaze", false)
  assert.equal(s.preview.regenerateMaze, false)
  assert.deepEqual(Array.from(s.mapDimensions()), [7, 7])
  assert.match($("roomPortraitHelp").textContent, /小型地图是正方形/)
})

test("online portrait checkbox reflects only accepted rules and stays read-only for guests", () => {
  const { s, $ } = boot({ online: true }),
    checkbox = $("roomPortraitMaze")
  assert.equal(s.selectRoomSetting("portraitMaze", true), true)
  assert.equal(s.sent[0].rules.portraitMaze, true)
  assert.equal(checkbox.checked, false)
  assert.equal(checkbox.disabled, true)
  s.online.roomData.rules = s.sent[0].rules
  s.syncRoomModePicker()
  assert.equal(checkbox.checked, true)
  assert.equal(checkbox.disabled, false)
  s.online.roomData.host = 1
  s.syncRoomModePicker()
  assert.equal(checkbox.disabled, true)
  assert.equal(s.selectRoomSetting("portraitMaze", false), false)
  assert.equal(s.sent.length, 1)
  assert.equal(checkbox.checked, true)
})

test("Hill and Survival defaults agree with presets while custom targets survive setup edits", () => {
  const { s } = boot()
  Object.assign(s, { roomMember: () => ({ name: "P1" }), savedLocalCallsign: () => "P2" })
  vm.runInContext(declaration("builtinPresets"), s)
  assert.equal(s.builtinPresets().find((p) => p.rules.mode === "survival").rules.scoreTarget, 15)
  assert.equal(s.builtinPresets().find((p) => p.rules.mode === "koth").rules.scoreTarget, 30)
  assert.equal(s.rulesForRoomMode("koth").scoreTarget, 30)
  s.localRoom.rules = s.validateRoomRules({
    ...s.currentRules(),
    mode: "koth",
    scoreTarget: 88,
    timeLimit: 360,
  })
  s.selectRoomMode("koth")
  s.selectRoomSetting("mapSize", "huge")
  s.selectRoomSetting("teamMode", "teams")
  assert.equal(s.currentRules().scoreTarget, 88)
  assert.equal(s.currentRules().timeLimit, 360)
  assert.match(source, /key:\s*["']koth-3["'][\s\S]*?target:\s*30,\s*seconds:\s*180/)
  assert.doesNotMatch(source, /First to 60 hill points/)
})

test("Rules submission retains current lobby format, map and orientation", () => {
  const { s, $ } = boot({ online: true })
  s.online.roomData.rules = {
    ...s.currentRules(),
    mode: "koth",
    teamMode: "ffa",
    mapSize: "giant",
    portraitMaze: true,
    scoreTarget: 44,
    timeLimit: 222,
  }
  Object.assign(s, { teamName: (i, r) => r.teamNames[i - 1], featureNotice() {} })
  $("rule-scoreTarget").value = "51"
  $("rule-timeLimit").value = "333"
  $("rule-respawnSeconds").value = "4"
  $("rule-pickupRate").value = "slow"
  $("rule-friendlyFire").checked = false
  s.submitRules({ preventDefault() {} })
  assert.equal(s.sent.length, 1)
  const r = s.sent[0].rules
  assert.equal(r.mode, "koth")
  assert.equal(r.teamMode, "ffa")
  assert.equal(r.mapSize, "giant")
  assert.equal(r.portraitMaze, true)
  assert.equal(r.scoreTarget, 51)
  assert.equal(r.timeLimit, 333)
  assert.equal(r.pickupRate, "slow")
  assert.equal(s.rulesPending, true)
})
