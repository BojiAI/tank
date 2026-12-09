"use strict"
const { extractFunction, sourceIndex } = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict")
const { readFileSync } = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")
const source = readFileSync(assetPath("game.js"), "utf8")
const fixtures = JSON.parse(readFileSync(path.join(__dirname, "survival-boss-fixtures.json"), "utf8"))
function declaration(name) {
  return extractFunction(source, name)
}
function boot() {
  const elements = new Map(),
    $ = (id) => {
      if (!elements.has(id)) {
        const classes = new Set()
        elements.set(id, {
          hidden: false,
          _text: "",
          get textContent() {
            return this._text
          },
          set textContent(value) {
            this._text = String(value)
          },
          style: {},
          classes,
          classList: {
            toggle(name, on) {
              if (on) classes.add(name)
              else classes.delete(name)
            },
          },
        })
      }
      return elements.get(id)
    }
  const rules = {
    mode: "survival",
    pickupRate: "normal",
    weapons: ["shield", "speed", "homing", "cannon", "laser"],
  }
  const s = {
    pendingMatchPresentation: null,
    $,
    mode: "room",
    phase: "playing",
    round: 5,
    phaseTime: 3,
    goUntil: 0,
    COLORS: ["#fff"],
    localRoom: { rules },
    online: { roomData: { rules }, snapshots: [] },
    localObjectives: {
      mode: "survival",
      survival: { wave: 4, waveTarget: 10, status: "break", breakTime: 2 },
    },
    performance: { now: () => 100 },
    paintColor: (c) => c,
    suddenDeath: () => false,
    modeInstructions: () => "",
    tone() {},
  }
  vm.createContext(s)
  for (const name of [
    "botLevelName",
    "setText",
    "currentRules",
    "objectiveState",
    "survivalState",
    "survivalBreak",
    "survivalMode",
    "survivalBossName",
    "survivalWavePlan",
    "survivalBossPreview",
  ])
    vm.runInContext(declaration(name), s)
  // Execute the production announcer section, independently of unrelated roster
  // and control widgets. This includes its phase gates and stale-preview reset.
  const hud = declaration("updateHUD"),
    start = sourceIndex(hud, " const announce=$('announcer')"),
    end = sourceIndex(hud, " if(mode==='online')onlineHUD();", start)
  assert.ok(start >= 0 && end > start)
  vm.runInContext("function updateAnnouncer(){\n" + hud.slice(start, end) + "\n}", s)
  return s
}
test("next-boss gear matches fixtures also checked against authoritative Go grants", () => {
  assert.ok(fixtures.length > 0)
  for (const f of fixtures) {
    const s = boot()
    Object.assign(s.currentRules(), { pickupRate: f.pickupRate, weapons: f.weapons })
    Object.assign(s.survivalState(), { wave: f.wave - 1, waveTarget: 20 })
    const plan = s.survivalWavePlan(f.wave),
      preview = s.survivalBossPreview()
    const difficulty = f.difficulty === "godlike" ? "hard" : f.difficulty,
      name = f.difficulty === "godlike" ? "凶猛首领" : f.bossName
    assert.equal(plan.bossDifficulty, difficulty, f.name)
    assert.equal(plan.bossName, name, f.name)
    assert.equal(preview.difficulty, difficulty, f.name)
    assert.equal(preview.name, name, f.name)
    assert.equal(plan.shieldCharges, f.shieldCharges, f.name)
    assert.equal(plan.speedStacks, f.speedStacks, f.name)
    assert.equal(plan.weapon || "", f.weapon, f.name)
    const gear = []
    if (f.shieldCharges) gear.push(f.shieldCharges + " 层护盾")
    if (f.speedStacks) gear.push("高速")
    gear.push({ homing: "追踪导弹", cannon: "加农炮", laser: "激光" }[f.weapon] || "普通炮弹")
    assert.equal(preview.wave, f.wave, f.name)
    assert.equal(preview.equipment, gear.join(", "), f.name)
  }
})
test("pre-boss compact results show only the completed wave throughout the two-second hold", () => {
  const s = boot(),
    state = s.survivalState(),
    before = JSON.stringify(state)
  s.updateAnnouncer()
  assert.equal(s.$("announcer").hidden, false)
  assert.equal(s.$("announcer").classes.has("boss-preview"), false)
  assert.equal(s.$("announceTop").textContent, "小队幸存")
  assert.equal(s.$("announceMain").textContent, "波次 4 已击退")
  assert.equal(s.$("announceSub").textContent, "新迷宫倒计时 2…")
  assert.equal(JSON.stringify(state), before)
  state.breakTime = 1.2
  s.updateAnnouncer()
  assert.equal(s.$("announceMain").textContent, "波次 4 已击退")
  assert.equal(state.breakTime, 1.2)
})
test("ordinary breaks retain their clear message and never show a boss equipment preview", () => {
  const s = boot()
  s.updateAnnouncer()
  s.survivalState().wave = 5
  s.updateAnnouncer()
  assert.equal(s.survivalBossPreview(), null)
  assert.equal(s.$("announcer").classes.has("boss-preview"), false)
  assert.equal(s.$("announceTop").textContent, "小队幸存")
  assert.equal(s.$("announceMain").textContent, "波次 5 已击退")
  assert.equal(s.$("announceSub").textContent, "新迷宫倒计时 2…")
})
test("wave results hide during pause, resume without boss details, and disappear at wave start", () => {
  const s = boot()
  s.updateAnnouncer()
  s.phase = "paused"
  s.updateAnnouncer()
  assert.equal(s.$("announcer").hidden, true)
  assert.equal(s.$("announcer").classes.has("boss-preview"), false)
  assert.equal(s.survivalState().breakTime, 2)
  s.phase = "playing"
  s.updateAnnouncer()
  assert.equal(s.$("announcer").hidden, false)
  assert.equal(s.$("announceMain").textContent, "波次 4 已击退")
  Object.assign(s.survivalState(), { wave: 5, status: "wave", breakTime: 0 })
  s.updateAnnouncer()
  assert.equal(s.survivalBossPreview(), null)
  assert.equal(s.$("announcer").hidden, true)
  assert.equal(s.$("announcer").classes.has("boss-preview"), false)
})
test("finished targets, ended runs, and other modes cannot announce another survival boss", () => {
  const s = boot()
  s.survivalState().waveTarget = 4
  assert.equal(s.survivalBossPreview(), null)
  s.survivalState().waveTarget = 10
  for (const status of ["wave", "won", "lost"]) {
    s.survivalState().status = status
    assert.equal(s.survivalBossPreview(), null)
  }
  s.survivalState().status = "break"
  for (const mode of ["elimination", "ctf", "koth"]) {
    s.currentRules().mode = mode
    assert.equal(s.survivalBossPreview(), null)
  }
  s.currentRules().mode = "survival"
  for (const phase of ["menu", "matchOver"]) {
    s.phase = phase
    s.updateAnnouncer()
    assert.equal(s.$("announcer").hidden, true)
    assert.equal(s.$("announcer").classes.has("boss-preview"), false)
  }
})
test("online boss details wait for the countdown and use authoritative equipment rules", () => {
  const s = boot()
  s.mode = "online"
  s.round = 9
  s.online.snapshots = [
    {
      objectives: { mode: "survival", survival: { wave: 9, waveTarget: 20, status: "break", breakTime: 2 } },
    },
  ]
  s.online.roomData.rules = {
    mode: "survival",
    pickupRate: "off",
    weapons: ["shield", "speed", "homing", "cannon", "laser"],
  }
  s.updateAnnouncer()
  assert.equal(s.$("announceTop").textContent, "小队幸存")
  assert.equal(s.$("announceMain").textContent, "波次 9 已击退")
  assert.equal(s.$("announceSub").textContent, "新迷宫倒计时 2…")
  s.online.roomData.rules.pickupRate = "normal"
  s.online.roomData.rules.weapons = ["shield", "laser"]
  s.updateAnnouncer()
  assert.equal(s.$("announceSub").textContent, "新迷宫倒计时 2…")
  s.phase = "countdown"
  s.round = 10
  s.phaseTime = 3
  Object.assign(s.survivalState(), { wave: 10, status: "wave", breakTime: 0 })
  s.updateAnnouncer()
  assert.equal(s.$("announceTop").textContent, "波次 10, 凶猛首领")
  assert.equal(s.$("announceSub").textContent, "装备，2 层护盾, 激光")
  assert.equal(s.$("announcer").classes.has("boss-preview"), true)
  s.online.roomData.rules.pickupRate = "off"
  s.updateAnnouncer()
  assert.equal(s.$("announceSub").textContent, "装备，普通炮弹")
  s.phase = "paused"
  s.updateAnnouncer()
  assert.equal(s.$("announcer").hidden, true)
  s.phase = "countdown"
  s.updateAnnouncer()
  assert.equal(s.$("announcer").hidden, false)
  s.phase = "playing"
  s.updateAnnouncer()
  assert.equal(s.$("announcer").classes.has("boss-preview"), false)
  assert.equal(s.$("announcer").hidden, true)
})

test("boss equipment appears only after the new maze arrives for the three-second countdown", () => {
  const s = boot()
  s.phase = "countdown"
  s.round = 5
  s.phaseTime = 3
  Object.assign(s.survivalState(), { wave: 5, status: "wave", breakTime: 0, boss: true })
  s.updateAnnouncer()
  assert.equal(s.$("announceTop").textContent, "波次 05, 普通首领")
  assert.equal(s.$("announceMain").textContent, "3")
  assert.equal(s.$("announceSub").textContent, "装备，1 层护盾, 追踪导弹")
  s.phaseTime = 1.1
  s.updateAnnouncer()
  assert.equal(s.$("announceMain").textContent, "2")
  assert.match(s.$("announceSub").textContent, /追踪导弹/)
})
