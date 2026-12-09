"use strict"
const { extractDeclaration, extractFunction, sourceIndex } = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  vm = require("node:vm")
const { readFileSync } = require("node:fs")
const { assetPath } = require("./web_assets.cjs")
const source = readFileSync(assetPath("game.js"), "utf8")
function declaration(name) {
  return extractFunction(source, name)
}
const clone = (value) => JSON.parse(JSON.stringify(value))
function boot(gameMode = "elimination", online = false) {
  const nodes = new Map(),
    noop = () => {},
    $ = (id) => {
      if (!nodes.has(id)) {
        const classes = new Set()
        nodes.set(id, {
          hidden: false,
          textContent: "",
          style: {},
          dataset: {},
          classList: {
            toggle(key, value) {
              value ? classes.add(key) : classes.delete(key)
            },
            contains: (key) => classes.has(key),
          },
          classes,
          focus: noop,
          firstElementChild: { textContent: "" },
        })
      }
      return nodes.get(id)
    }
  const s = {
    fire() {},
    $,
    console,
    mode: online ? "online" : "room",
    phase: "countdown",
    pausedFrom: "countdown",
    round: 1,
    roundClock: 75,
    phaseTime: 3,
    goUntil: 0,
    pendingMatchPresentation: null,
    MAX_TANKS: 8,
    COLORS: ["#fff"],
    localRoom: { players: [], self: 0 },
    online: { code: "ROOM", token: "SESSION", generation: 1, menu: false, snapshots: [{ generation: 1 }] },
    tanks: [],
    bullets: [],
    particles: [],
    rings: [],
    traces: [],
    pickups: [],
    scores: [],
    toastTime: 0,
    roundWinner: -1,
    gameStarted: false,
    performance: { now: () => 1000 },
    setArenaAudio: noop,
    tone: noop,
    paintColor: (value) => value,
    localObjectives: null,
    document: { body: { classList: { toggle: noop } }, querySelector: () => $("target") },
    teamName: (n) => "Team " + n,
    shortTeamName: (n) => "Team " + n,
    suddenDeath: () => false,
    closeVictory: noop,
    clearInput: noop,
    makeMaze() {
      s.mazes = (s.mazes || 0) + 1
    },
    resetTanks() {
      s.tanks = []
    },
    bindLocalTankStats: noop,
    initObjectives() {
      s.localObjectives =
        s.rules.mode === "survival"
          ? {
              mode: "survival",
              flags: [],
              survival: { wave: 1, waveTarget: s.rules.scoreTarget, status: "wave" },
            }
          : { mode: s.rules.mode, flags: [], owner: 0 }
    },
    setScreen: noop,
    canvas: { focus: noop },
    initAudio: noop,
    beginLocalMatchStats: noop,
    roomStartError: () => "",
    addLog: noop,
    logLines: [],
    lastFrame: 0,
    accumulator: 0,
    renderOnlineRoom: noop,
    localMatchResult: null,
  }
  s.sidebarRules = () => s.currentRules()
  vm.createContext(s)
  vm.runInContext(
    source.slice(
      sourceIndex(source, "const POWER_EFFECT_DURATION="),
      sourceIndex(source, "let phase='menu'"),
    ),
    s,
  )
  vm.runInContext(
    extractDeclaration(source, "MAZE_SIZES") + "\n" + extractDeclaration(source, "countdownTipHistory"),
    s,
  )
  for (const name of [
    "defaultRoomRules",
    "defaultModeRules",
    "mapDimensions",
    "pickupInterval",
    "pickupCap",
    "pickupLifetime",
    "powerEffectDuration",
    "countdownTipPool",
    "getCountdownTip",
    "setText",
    "objectiveMode",
    "survivalMode",
    "survivalState",
    "survivalBreak",
    "survivalBossName",
    "survivalWavePlan",
    "survivalBossPreview",
    "modeLabel",
    "displayScoreTarget",
    "modeInstructions",
    "updateObjectiveHUD",
    "startRound",
    "startMatch",
    "toggleRoomMenu",
  ])
    vm.runInContext(declaration(name), s)
  s.rules = s.defaultModeRules(gameMode)
  s.localRoom.rules = s.rules
  s.currentRules = () => s.rules
  s.objectiveState = () => s.localObjectives
  s.initObjectives()
  const hud = declaration("updateHUD"),
    start = sourceIndex(hud, " const announce=$('announcer')"),
    end = sourceIndex(hud, " if(mode==='online')onlineHUD();", start)
  vm.runInContext("function updateHUD(){\n" + hud.slice(start, end) + "\n}", s)
  return { s, $ }
}

test("each mode has concise relevant tips, with extra Survival rules and configured targets", () => {
  for (const mode of ["elimination", "ctf", "koth", "survival"]) {
    const { s } = boot(mode)
    const tips = clone(s.countdownTipPool())
    assert.ok(tips.length >= 18, mode)
    assert.equal(new Set(tips.map((t) => t.id)).size, tips.length)
    assert.equal(
      tips.every((t) => t.text.length <= 90),
      true,
      "readable in a three-second countdown",
    )
    assert.equal(
      tips.some((t) => t.id.startsWith(mode + "-")),
      true,
    )
    assert.equal(
      tips.some((t) => t.id.startsWith(mode === "survival" ? "ctf-" : "survival-")),
      false,
    )
    s.rules.scoreTarget = 1
    s.rules.respawnSeconds = 7
    const current = clone(s.countdownTipPool())
    if (mode !== "survival")
      assert.match(current.find((t) => t.id === mode + "-target").text, /1 (?:回合|次|分)/)
    if (mode === "ctf" || mode === "koth")
      assert.match(current.find((t) => t.id === "objective-respawn").text, /7 秒后重生/)
  }
  const { s } = boot("survival")
  assert.ok(s.countdownTipPool().filter((t) => t.id.startsWith("survival-")).length >= 8)
})

test("all countdown modes describe collected items as power-ups without changing technical tip keys", () => {
  for (const mode of ["elimination", "ctf", "koth", "survival"]) {
    const { s } = boot(mode),
      tips = s.countdownTipPool()
    assert.equal(
      tips.some((t) => /\bpick[ -]?ups?\b/i.test(t.text)),
      false,
      mode + " visible tips",
    )
    assert.match(tips.find((t) => t.id === "pickup-expiry").text, /未拾取的强化道具会在/)
  }
})

test("power-up advice follows enabled pickups and derives durations from the actual map and constants", () => {
  const { s } = boot("survival")
  const kinds = vm.runInContext("Object.keys(POWER)", s)
  assert.match(s.countdownTipPool().find((t) => t.id === "power-rapid").text, /射程为迷宫周长的四分之一/)
  assert.match(s.countdownTipPool().find((t) => t.id === "power-homing").text, /迷宫周长的一半/)
  assert.match(s.countdownTipPool().find((t) => t.id === "power-cannon").text, /迷宫外墙/)
  for (const kind of kinds) {
    s.rules.weapons = [kind]
    const power = s.countdownTipPool().filter((t) => t.id.startsWith("power-") && t.id !== "power-duration")
    assert.deepEqual(
      Array.from(power, (t) => t.id),
      ["power-" + kind],
    )
  }
  for (const mapSize of ["compact", "standard", "large", "huge", "giant", "ultrawide"]) {
    s.rules.mapSize = mapSize
    s.rules.weapons = ["rapid", "grenade"]
    const tips = s.countdownTipPool(),
      [c, r] = s.mapDimensions(mapSize)
    assert.match(
      tips.find((t) => t.id === "power-duration").text,
      new RegExp(" " + s.powerEffectDuration(c, r) + " 秒"),
    )
    assert.match(
      tips.find((t) => t.id === "pickup-expiry").text,
      new RegExp(" " + s.pickupLifetime(c, r) + " 秒"),
    )
    assert.match(tips.find((t) => t.id === "power-rapid").text, /3 秒开火时间/)
    assert.match(tips.find((t) => t.id === "power-grenade").text, /引信时间为 10/)
  }
  for (const setting of ["off", "empty"]) {
    s.rules.pickupRate = setting === "off" ? "off" : "normal"
    s.rules.weapons = setting === "empty" ? [] : ["shield", "laser"]
    const tips = s.countdownTipPool()
    assert.equal(
      tips.some((t) => t.id.startsWith("power-") || t.id === "pickup-expiry"),
      false,
    )
    assert.equal(
      tips.some((t) => t.id === "survival-boss-shield"),
      true,
      "boss starting bonus is independent of pickup selection",
    )
  }
})

test("team and boss advice reflects the current format, friendly fire and configured Survival length", () => {
  const { s } = boot("koth")
  assert.equal(
    s.countdownTipPool().some((t) => t.id === "friendly-fire" || t.id === "koth-team-score"),
    false,
  )
  s.rules.teamMode = "teams"
  s.rules.friendlyFire = true
  assert.match(s.countdownTipPool().find((t) => t.id === "friendly-fire").text, /已开启/)
  assert.ok(s.countdownTipPool().find((t) => t.id === "koth-team-score"))
  s.rules.friendlyFire = false
  assert.match(s.countdownTipPool().find((t) => t.id === "friendly-fire").text, /已关闭/)
  s.rules = s.defaultModeRules("survival")
  for (const target of [4, 5, 9, 10, 14, 15]) {
    s.rules.scoreTarget = target
    const tips = s.countdownTipPool(),
      tiers = tips.find((t) => t.id === "survival-boss-tiers")
    assert.equal(!!tiers, target >= 5)
    assert.equal(!!tiers?.text.includes("凶猛"), target >= 10)
    assert.equal(!!tiers?.text.includes("神级"), false)
  }
})

test("Survival guidance uses the configured wave goal and timer without promising unreachable bosses", () => {
  const { s } = boot("survival")
  for (const target of [1, 4, 5, 10, 15, 20]) {
    s.rules.scoreTarget = target
    s.rules.timeLimit = 120
    const tips = s.countdownTipPool(),
      instructions = s.modeInstructions()
    assert.match(tips.find((t) => t.id === "survival-target").text, new RegExp("击退 " + target + " 波敌人"))
    assert.match(tips.find((t) => t.id === "survival-timer").text, /120 秒/)
    assert.match(instructions, new RegExp("击退 " + target + " 波敌人"))
    assert.equal(instructions.includes("首领"), target >= 5)
    assert.equal(
      tips.every((t) => t.text.length <= 90),
      true,
      "Survival advice stays readable during the countdown",
    )
  }
})

test("Survival boss counterplay follows reachable equipment, disabled pickups and weapon fallback", () => {
  const { s } = boot("survival"),
    advice = () =>
      Array.from(
        s.countdownTipPool().filter((t) => /^survival-boss-(homing|cannon|laser|armor|speed)$/.test(t.id)),
        (t) => t.id.replace("survival-boss-", ""),
      ).sort()
  s.rules.scoreTarget = 4
  assert.deepEqual(advice(), [])
  s.rules.scoreTarget = 5
  assert.deepEqual(advice(), ["armor", "homing"])
  s.rules.scoreTarget = 10
  assert.deepEqual(advice(), ["armor", "cannon", "homing", "speed"])
  s.rules.scoreTarget = 15
  assert.deepEqual(advice(), ["armor", "cannon", "homing", "laser", "speed"])
  s.rules.scoreTarget = 5
  s.rules.weapons = ["laser"]
  assert.deepEqual(advice(), ["laser"], "the first boss uses the available fallback weapon")
  for (const weapons of [[], ["homing", "cannon", "laser", "shield", "speed"]]) {
    s.rules.weapons = weapons
    s.rules.pickupRate = "off"
    assert.deepEqual(advice(), [])
    assert.ok(
      s.countdownTipPool().some((t) => t.id === "survival-boss-shield"),
      "the squad still receives its boss-wave shield bonus",
    )
  }
})

test("new rounds discard floor pickups and wait the configured live-play delay", () => {
  for (const mode of ["elimination", "ctf", "koth", "survival"]) {
    const { s } = boot(mode)
    for (const [rate, delay] of [
      ["superfast", 1],
      ["fast", 2],
      ["normal", 4],
      ["slow", 7],
      ["off", Infinity],
    ]) {
      s.rules.pickupRate = rate
      s.pickups.push({ type: "shield" })
      s.startRound()
      assert.equal(s.phase, "countdown", mode)
      assert.equal(s.pickups.length, 0, mode)
      assert.equal(s.spawnClock, delay, rate)
    }
  }
})

test("actual local round starts and full rematches rotate tips while redraws and pause/resume keep one stable tip", () => {
  for (const mode of ["elimination", "ctf", "koth"]) {
    const { s, $ } = boot(mode)
    s.startMatch()
    const seen = new Set()
    for (let n = 0; n < 8; n++) {
      const text = $("announceSub").textContent
      assert.ok(text)
      assert.equal(seen.has(text), false, "successive countdowns vary")
      seen.add(text)
      for (const phaseTime of [3, 2.9, 2, 1.1, 0.1]) {
        s.phaseTime = phaseTime
        s.updateHUD()
        s.updateObjectiveHUD()
        assert.equal($("announceSub").textContent, text, "objective HUD must not overwrite tips")
      }
      s.toggleRoomMenu()
      assert.equal(s.phase, "paused")
      s.updateHUD()
      assert.equal($("announcer").hidden, true)
      s.toggleRoomMenu()
      s.updateHUD()
      assert.equal(s.phase, "countdown")
      assert.equal($("announceSub").textContent, text)
      if (n % 2) {
        s.round++
        s.startRound()
      } else s.startMatch()
    }
    assert.ok(s.localRoom.countdownSerial >= 9)
    assert.ok(s.mazes >= 9)
  }
})

test("online snapshots keep a countdown tip stable and new authoritative generations rotate it", () => {
  for (const gameMode of ["elimination", "ctf", "koth", "survival"]) {
    const { s, $ } = boot(gameMode, true)
    s.updateHUD()
    const first = $("announceSub").textContent
    for (let tick = 1; tick <= 60; tick++) {
      s.online.snapshots = [{ generation: 1, tick }]
      s.phaseTime = 3 - tick / 30
      s.updateHUD()
      assert.equal($("announceSub").textContent, first)
    }
    s.phase = "paused"
    s.updateHUD()
    s.phase = "countdown"
    s.updateHUD()
    assert.equal($("announceSub").textContent, first)
    // A same-wave retry and a round-one rematch both receive a new generation.
    s.online.snapshots = [{ generation: 2 }]
    s.updateHUD()
    const second = $("announceSub").textContent
    assert.notEqual(second, first)
    s.online.snapshots = [{ generation: 3 }]
    s.round = 1
    s.updateHUD()
    assert.notEqual($("announceSub").textContent, second)
  }
})

test("boss countdown prioritizes its existing gear preview and never leaks it into a cleared-wave hold", () => {
  const { s, $ } = boot("survival")
  s.rules.scoreTarget = 15
  s.rules.weapons = ["shield", "homing"]
  s.round = 5
  Object.assign(s.localObjectives.survival, { wave: 5, waveTarget: 15, boss: true })
  s.updateHUD()
  const gear = $("announceSub").textContent
  assert.equal(gear, "装备，1 层护盾, 追踪导弹")
  assert.equal($("announcer").classes.has("boss-preview"), true)
  assert.equal(
    vm.runInContext("countdownTipHistory.current", s),
    null,
    "boss equipment does not consume or overwrite a general tip",
  )
  s.phase = "paused"
  s.updateHUD()
  assert.equal($("announcer").hidden, true)
  s.phase = "countdown"
  s.phaseTime = 1
  s.updateHUD()
  assert.equal($("announceSub").textContent, gear)
  s.phase = "playing"
  Object.assign(s.localObjectives.survival, { status: "break", breakTime: 2 })
  s.updateHUD()
  assert.equal($("announceSub").textContent, "新迷宫倒计时 2…")
  assert.equal($("announcer").classes.has("boss-preview"), false)
})

test("creating a fresh local room preserves the countdown sequence for the next run", () => {
  const { s, $ } = boot()
  s.startMatch()
  const first = s.getCountdownTip(),
    serial = s.localRoom.countdownSerial
  Object.assign(s, {
    loadLocalRoomRules: () => s.rules,
    restoreSavedLocalRoster: () => false,
    ensureDefaultLocalBots: () => false,
    callsignForms: () => [],
    readyRoom() {},
  })
  s.document.body.classList.remove = () => {}
  s.document.documentElement = { style: { removeProperty() {} } }
  s.localRoom.nextMember = 0
  vm.runInContext(declaration("savedPilotColor") + declaration("createLocalRoom"), s)
  s.platformName = () => "Countdown"
  s.createLocalRoom()
  assert.equal(s.localRoom.countdownSerial, serial)
  s.startMatch()
  assert.equal(s.localRoom.countdownSerial, serial + 1)
  assert.notEqual(s.getCountdownTip(), first)
})
