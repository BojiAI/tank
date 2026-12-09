"use strict"
const { extractFunction, sourceIndex } = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  vm = require("node:vm")
const { readFileSync } = require("node:fs")
const { assetPath } = require("./web_assets.cjs")
const source = readFileSync(process.env.LEQRA_GRACE_SOURCE || assetPath("game.js"), "utf8")
function declaration(name) {
  return extractFunction(source, name)
}
const specs = [
  ["", 282, 3.5],
  ["homing", 235, 5],
  ["grenade", 205, 6],
  ["cannon", 1128, 14],
  ["rapid", 846, 3.5 / 3],
  ["scatter", 846, 3.5],
]
function tank(id, x = 200, y = 200) {
  return { id, x, y, r: 17, alive: true, team: id + 1, invulnerable: 0 }
}
function boot(kind = "", speed = 282, radius = 3.5, extra = {}, walls = []) {
  const owner = tank(0),
    shell = {
      owner: 0,
      x: 199.7,
      y: 200 + owner.r + radius - 0.001,
      vx: speed,
      vy: 0,
      r: radius,
      kind,
      age: 0.195,
      life: 1,
      bounces: 0,
      trail: [],
      seekDelay: 1,
      rangeLeft: 1000,
      ...extra,
    }
  const noop = () => {},
    s = {
      mode: "room",
      fire() {},
      Math,
      distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
      blastEffect: noop,
      cols: 12,
      rows: 10,
      CELL: 84,
      WALL: 8,
      W: 1008,
      H: 840,
      wallIndex: null,
      walls,
      tanks: [owner],
      bullets: [shell],
      hits: [],
      clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
      angleDelta: (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a)),
      isEnemy: (a, b) => a.id !== b.id && a.team !== b.team,
      currentRules: () => ({ friendlyFire: false }),
      burst: noop,
      ricochetSound: noop,
      impactEffect: noop,
      hurt(target, b) {
        s.hits.push(target.id)
        target.alive = false
      },
    }
  vm.createContext(s)
  const constants = source.slice(
    sourceIndex(source, "const DIFFICULTY="),
    sourceIndex(source, "let phase='menu'"),
  )
  vm.runInContext(constants, s)
  for (const name of [
    "canDamage",
    "nearbyWalls",
    "rayWalls",
    "rayBounds",
    "projectileWall",
    "circleHit",
    "tankHit",
    "grenadeDragIntegral",
    "grenadeDragFactor",
    "steerMissile",
    "guideGrenade",
    "spendMissileRange",
    "missileWallNudge",
    "grenadeForecast",
    "advanceCannon",
    "updateBullets",
    "compactNotDead",
    "detonate",
    "projectileTankImpact",
  ])
    vm.runInContext(declaration(name), s)
  return { s, owner, shell }
}

test("live projectiles can hit their shooter at any age", () => {
  for (const [kind, speed, radius] of specs)
    for (const age of [0, 1]) {
      const { s, owner, shell } = boot(kind, speed, radius, { x: 173, y: 200, age, life: 10 - age })
      s.tanks.push(tank(1, 247, 200))
      for (let i = 0; i < 60 && !shell.dead; i++) s.updateBullets(1 / 120)
      assert.equal(owner.alive, false, kind + " at age " + age)
      assert.deepEqual(s.hits, kind === "grenade" || kind === "cannon" ? [0, 1] : [0])
      assert.equal(!!shell.dead, kind !== "cannon")
    }
})

test("a ricochet hits the shooter before an enemy", () => {
  const { s, owner, shell } = boot("", 282, 3.5, { x: 222, y: 200, age: 1 }, [
    { x: 230, y: 180, w: 8, h: 80 },
  ])
  s.tanks.push(tank(1, 140, 200))
  for (let i = 0; i < 60 && !shell.dead; i++) s.updateBullets(1 / 120)
  assert.equal(owner.alive, false)
  assert.deepEqual(s.hits, [0])
  assert.equal(shell.bounces, 1)
  assert.equal(shell.dead, true)
})

test("grenade fuse and remote blasts hit the shooter with either friendly-fire setting", () => {
  for (const cause of ["fuse", "remote"])
    for (const friendlyFire of [true, false]) {
      const { s, owner, shell } = boot("grenade", 205, 6, { x: 235, y: 200, vx: 0, age: 9.99, life: 0.01 })
      s.tanks.push(tank(1, 285, 200))
      s.tanks[1].team = owner.team
      s.currentRules = () => ({ friendlyFire })
      if (cause === "fuse") s.updateBullets(1 / 60)
      else s.detonate(shell)
      assert.equal(owner.alive, false, cause)
      assert.deepEqual(s.hits, friendlyFire ? [0, 1] : [0])
      assert.equal(shell.dead, true)
    }
})

test("grenades turn at the full missile rate in flight and forecasts while braking", () => {
  const { s, owner, shell } = boot("grenade", 80, 6, {
    x: 100,
    y: 210,
    age: 8.9,
    life: 1.1,
    target: -1,
    seekDelay: 0,
  })
  owner.x = 60
  owner.y = 210
  const ally = tank(1, 150, 185),
    protectedTank = tank(2, 147, 255),
    enemy = tank(3, 320, 300)
  ally.team = owner.team
  protectedTank.invulnerable = 1
  s.tanks.push(ally, protectedTank, enemy)
  s.currentRules = () => ({ friendlyFire: true })
  const dt = 1 / 60,
    forecast = s.grenadeForecast(shell, dt),
    missile = { ...shell, kind: "homing", vx: 235 }
  s.steerMissile(missile, dt)
  s.updateBullets(dt)
  assert.equal(shell.target, 3)
  const missileTurn = Math.atan2(missile.vy, missile.vx),
    grenadeTurn = Math.atan2(shell.vy, shell.vx)
  assert.ok(Math.abs(missileTurn - 4.8 * dt) < 1e-12)
  assert.ok(Math.abs(grenadeTurn - missileTurn) < 1e-12)
  assert.ok(Math.abs(Math.hypot(shell.vx, shell.vy) - 80 * s.grenadeDragFactor(1.1, 1.1 - dt)) < 1e-12)
  for (const key of ["x", "y", "vx", "vy", "age", "life", "target"])
    assert.equal(shell[key], forecast[key], key)
  enemy.invulnerable = 1
  s.updateBullets(dt)
  assert.equal(shell.target, -1)
  assert.equal(shell.seekDelay, 0.06)
})

test("guided grenades follow ricochets and clear their lock during online extrapolation", () => {
  const { s, shell } = boot("grenade", 205, 6, { x: 240, y: 210, age: 1, life: 9, target: 1, seekDelay: 0 }, [
    { x: 248, y: 0, w: 8, h: 420 },
  ])
  vm.runInContext(declaration("projectOnlineBullet"), s)
  const visual = s.projectOnlineBullet(shell, 1 / 60)
  assert.equal(visual.bounces, 1)
  assert.ok(visual.vx < 0)
  assert.equal(visual.target, -1)
  assert.equal(visual.seekDelay, 0.04)
  assert.equal(shell.target, 1)
  assert.equal(shell.bounces, 0)
})
