"use strict"
const { extractFunction, sourceIndex } = require("./source_helpers.cjs")
const assert = require("node:assert/strict")
const { readFileSync } = require("node:fs"),
  vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")
const source = readFileSync(assetPath("game.js"), "utf8")
function declaration(name) {
  return extractFunction(source, name)
}
function tank(id, x, y, extra = {}) {
  return {
    id,
    x,
    y,
    r: 17,
    angle: 0,
    team: id + 1,
    alive: true,
    human: false,
    difficulty: "hard",
    vx: 0,
    vy: 0,
    invulnerable: 0,
    cooldown: 0,
    power: null,
    powerTime: 0,
    charges: 0,
    shield: 0,
    shieldCharges: 0,
    speedTime: 0,
    speedStacks: 0,
    ghostTime: 0,
    ai: {
      think: 0,
      path: [],
      pathClock: 0,
      target: -1,
      aim: null,
      shotClock: 0,
      bankClock: 0,
      bankAim: null,
      goal: -1,
      dodgeClock: 0,
      dodgeTime: 0,
      recoverTime: 0,
      stuck: 0,
      lastX: x,
      lastY: y,
    },
    ...extra,
  }
}
function bullet(owner, x, y, kind = "grenade", extra = {}) {
  return {
    owner,
    x,
    y,
    vx: 0,
    vy: 0,
    r: kind === "grenade" ? 6 : 5,
    kind,
    age: 0.5,
    life: kind === "grenade" ? 5 : 3,
    bounces: 0,
    target: -1,
    seekDelay: 0,
    rangeLeft: 1000,
    dead: false,
    ...extra,
  }
}
function boot({ cols = 12, rows = 8, wallList = [], lexical = false } = {}) {
  const s = {
    console,
    Math,
    performance: { now: () => 0 },
    COLORS: ["#d2f65a", "#ff9679", "#73cee4", "#c5a2ff", "#ffc46b", "#ff83bd", "#75f0cb", "#b7c6ee"],
    Net: require(assetPath("netcode.js")),
    localTick: 0,
    localTankActors: Array(8),
    MACHINE_CAPACITY: require(assetPath("netcode.js")).MACHINE_CAPACITY,
    mode: "room",
    phase: "playing",
    difficulty: "normal",
    wallIndex: null,
    CELL: 84,
    WALL: 8,
    RADIUS: 17,
    TAU: Math.PI * 2,
    cols,
    rows,
    W: cols * 84,
    H: rows * 84,
    tanks: [],
    bullets: [],
    pickups: [],
    walls: wallList,
    localObjectives: null,
    currentRules: () => ({ friendlyFire: s.friendlyFire || false }),
    clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
    rnd: (a, b) => (a + b) / 2,
    angleDelta: (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a)),
    distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
    cellAt: (x, y) =>
      s.clamp(Math.floor(y / 84), 0, s.rows - 1) * s.cols + s.clamp(Math.floor(x / 84), 0, s.cols - 1),
    center: (i) => ({ x: ((i % s.cols) + 0.5) * 84, y: (Math.floor(i / s.cols) + 0.5) * 84 }),
    teamKey: (p) => (p.team > 0 ? "team" + p.team : "pilot" + p.id),
    isEnemy: (a, b) => a.id !== b.id && (a.team === 0 || a.team !== b.team),
    detonateOwned(t) {
      let n = 0
      for (const b of s.bullets)
        if (b.owner === t.id && !b.dead && b.kind === "grenade") {
          b.dead = true
          n++
        }
      return n > 0
    },
    fire(t) {
      s.fired = (s.fired || 0) + 1
      return true
    },
  }
  s.grid = Array.from({ length: cols * rows }, (_, i) => ({
    neighbors: [
      i - cols,
      i + cols,
      ...(i % cols ? [i - 1] : []),
      ...(i % cols < cols - 1 ? [i + 1] : []),
    ].filter((n) => n >= 0 && n < cols * rows),
  }))
  const constants = source.slice(
    sourceIndex(source, "const DIFFICULTY="),
    sourceIndex(source, "let phase='menu'"),
  )
  const names = [
    "shieldCount",
    "speedCount",
    "canDamage",
    "recycleStarmanProjectiles",
    "nearbyWalls",
    "rayWalls",
    "circleHit",
    "tankHit",
    "rayBounds",
    "projectileWall",
    "movementWall",
    "resolveWalls",
    "moveTank",
    "pathScratch",
    "tracePath",
    "bfs",
    "targetMotion",
    "leadPoint",
    "projectileSpec",
    "muzzleBlocked",
    "projectileLaunch",
    "muzzleProjectile",
    "grenadeDragIntegral",
    "grenadeDragFactor",
    "grenadeForecast",
    "barrelRetraction",
    "ownedGrenades",
    "steerMissile",
    "guideGrenade",
    "spendMissileRange",
    "missileWallNudge",
    "laserTrace",
    "evaluateBotShot",
    "findBankAim",
    "chooseBotAim",
    "planBotPath",
    "routeControl",
    "botHoldingHill",
    "ctfCoverGoal",
    "objectiveGoal",
    "objectiveRoute",
    "chooseDodge",
    "chooseGrenadeAvoid",
    "forecastThreats",
    "movementRisk",
    "forecastGrenadeBodies",
    "botGrenadeBlastIsSafe",
    "detonateBotGrenades",
    "botShotIsSafe",
    "botControl",
  ]
  if (lexical) {
    const make = new Function(
      "environment",
      "let {" +
        Object.keys(s).join(",") +
        "}=environment;\n" +
        constants +
        "\n" +
        names.map(declaration).join("\n") +
        "\nreturn Object.assign(environment,{" +
        names.join(",") +
        ",tune:DIFFICULTY});",
    )
    return make(s)
  }
  vm.createContext(s)
  vm.runInContext(constants + "\nglobalThis.tune=DIFFICULTY;", s)
  for (const name of names) vm.runInContext(declaration(name), s)
  return s
}
module.exports = { boot, tank, bullet, declaration }
