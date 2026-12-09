"use strict"
const { extractFunction, extractInitializer } = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict")
const { readFileSync } = require("node:fs"),
  vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")
const N = require(assetPath("netcode.js"))
const source = readFileSync(assetPath("game.js"), "utf8")
const firingRounds = vm.runInNewContext(extractInitializer(source, "MACHINE_FIRING_ROUNDS"))
function declaration(name) {
  return extractFunction(source, name)
}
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
function tank(id = 0) {
  return {
    id,
    x: 100 + id * 200,
    y: 100,
    angle: 0,
    r: 17,
    human: true,
    alive: true,
    cooldown: 0,
    invulnerable: 0,
    shield: 0,
    shieldCharges: 0,
    speedTime: 0,
    speedStacks: 0,
    ghostTime: 0,
    power: null,
    powerTime: 0,
    machineRounds: 0,
    charges: 0,
    recoil: 0,
    track: 0,
  }
}
function boot() {
  const noop = () => {},
    s = {
      Net: N,
      POWER_EFFECT_DURATION: 10,
      MACHINE_FIRING_ROUNDS: firingRounds,
      MACHINE_CAPACITY: N.MACHINE_CAPACITY,
      MAX_SPEED_STACKS: 5,
      POWER: Object.fromEntries(kinds.map((k) => [k, { name: k.toUpperCase() }])),
      cols: 12,
      rows: 10,
      time: 0,
      localTick: 0,
      localTankActors: Array(8),
      mode: "solo",
      phase: "playing",
      fxTime: 0,
      phaseTime: 0,
      toastTime: 0,
      particles: [],
      rings: [],
      shake: 0,
      roundClock: 120,
      spawnClock: Infinity,
      uiClock: Infinity,
      bullets: [],
      pickups: [],
      bulletId: 0,
      tanks: [tank(), tank(1)],
      updateTraces: noop,
      compactLife: noop,
      objectiveMode: () => false,
      survivalMode: () => false,
      survivalBreak: () => false,
      liveLocalStats: () => false,
      advanceGhost: (t, dt) => (t.ghostTime = Math.max(0, t.ghostTime - dt)),
      humanControl: noop,
      botControl: noop,
      updateBullets: noop,
      finishRound: noop,
      updateHUD: noop,
      muzzleBlocked: () => false,
      burst: noop,
      shotSound: noop,
      projectileSpec: (power) => ({ kind: power, cooldown: 0 }),
      muzzleProjectile: (t, a) => ({ owner: t.id, kind: t.power }),
      shieldCount: (t) => (t.shield > 0 ? t.shieldCharges || 1 : 0),
      speedCount: (t) => (t.speedTime > 0 ? t.speedStacks || 1 : 0),
    }
  s.gamepadInput = () => null
  s.rayWalls = () => null
  vm.createContext(s)
  vm.runInContext(declaration("barrelRetraction"), s)
  vm.createContext(s)
  for (const name of [
    "choosePickup",
    "powerEffectDuration",
    "starmanDuration",
    "pickupCap",
    "pickupLifetime",
    "grantPower",
    "pickupMessage",
    "powerCapacity",
    "activeAmmo",
    "recycleStarmanProjectiles",
    "fire",
    "update",
  ])
    vm.runInContext(declaration(name), s)
  return s
}
test("local equipped and ground durations match each of the six map tiers", () => {
  const s = boot()
  for (const [c, r, duration, ground, starman] of [
    [7, 7, 10, 30, 4],
    [9, 8, 10, 30, 4],
    [12, 10, 10, 32, 5],
    [14, 12, 15, 45, 6],
    [16, 14, 15, 61, 7],
    [24, 14, 15, 90, 8],
  ]) {
    s.cols = c
    s.rows = r
    assert.equal(s.pickupLifetime(), ground)
    for (const kind of kinds) {
      const t = tank()
      s.grantPower(t, kind)
      const field =
        { shield: "shield", speed: "speedTime", ghost: "ghostTime", starman: "starmanTime" }[kind] ||
        "powerTime"
      assert.equal(t[field], kind === "starman" ? starman : duration, kind + " " + c + "x" + r)
      if (kind === "starman") {
        assert.equal(t.ghostTime, starman)
        assert.equal(t.invulnerable, starman)
      }
    }
    s.cols = r
    s.rows = c
    const t = tank()
    s.grantPower(t, "starman")
    assert.equal(t.starmanTime, starman, "portrait " + r + "x" + c)
  }
  assert.equal(s.pickupLifetime(0, 0), 0)
})
test("Starman uses a single slot out of 27 and does not appear when disabled", () => {
  const s = boot(),
    counts = {}
  for (let slot = 0; slot < 27; slot++) {
    s.Math = Object.create(Math)
    s.Math.random = () => (slot + 0.5) / 27
    const kind = s.choosePickup(kinds)
    counts[kind] = (counts[kind] || 0) + 1
    assert.notEqual(s.choosePickup(kinds.filter((k) => k !== "starman")), "starman")
  }
  assert.equal(counts.starman, 1)
  for (const kind of kinds.filter((k) => k !== "starman"))
    assert.equal(counts[kind], ["shield", "speed"].includes(kind) ? 6 : 2)
})
test("Starman refreshes a short phase and immunity without replacing longer Ghost or equipped gear", () => {
  const s = boot(),
    t = s.tanks[0]
  for (const kind of ["cannon", "shield", "speed", "ghost", "starman"]) s.grantPower(t, kind)
  assert.equal(t.starmanTime, 5)
  assert.equal(t.invulnerable, 5)
  assert.equal(t.ghostTime, 10)
  s.update(0.5)
  assert.equal(t.starmanTime, 4.5)
  assert.equal(t.invulnerable, 4.5)
  s.grantPower(t, "starman")
  s.update(5)
  assert.equal(t.starmanTime, 0)
  assert.equal(t.invulnerable, 0)
  assert.equal(t.ghostTime, 4.5)
  assert.equal(t.power, "cannon")
  assert.equal(t.charges, 3)
  assert.equal(t.shieldCharges, 1)
  assert.equal(t.speedStacks, 1)
})
test("local larger-map buffs refresh independently and respect stack and charge caps", () => {
  const s = boot()
  s.cols = 14
  s.rows = 12
  const t = tank()
  s.grantPower(t, "cannon")
  for (const kind of ["shield", "speed", "ghost"]) for (let i = 0; i < 7; i++) s.grantPower(t, kind)
  assert.equal(t.power, "cannon")
  assert.equal(t.charges, 3)
  assert.equal(t.powerTime, 15)
  assert.equal(t.shieldCharges, 5)
  assert.equal(t.speedStacks, 5)
  for (const field of ["shield", "speedTime", "ghostTime"]) assert.equal(t[field], 15)
})
test("local defenses expire before attacks in either rotated seat order", () => {
  for (const localTick of [0, 1])
    for (const remaining of [0.001, 0.1]) {
      const s = boot(),
        target = s.tanks[1],
        dt = 1 / 120
      Object.assign(target, {
        shield: remaining,
        shieldCharges: 1,
        invulnerable: remaining,
        starmanTime: remaining,
      })
      s.localTick = localTick
      s.humanControl = (shooter) => {
        if (shooter.id !== 0) return
        for (const field of ["shield", "invulnerable", "starmanTime"])
          assert.equal(target[field], Math.max(0, remaining - dt), field)
        assert.equal(target.shieldCharges, remaining > dt ? 1 : 0)
        target.invulnerable = 0.35 // Protection just granted by a shield hit.
      }
      s.update(dt)
      assert.equal(target.invulnerable, 0.35)
    }
})
test("local machine gun fires exactly 180 rapid projectiles at 60 Hz on a 120 Hz simulation", () => {
  const s = boot(),
    t = tank()
  s.grantPower(t, "rapid")
  let fired = 0
  for (let i = 0; i < 600; i++) {
    s.time = i / 120
    if (t.power === "rapid" && s.fire(t)) {
      fired++
      assert.equal(s.bullets.at(-1).kind, "rapid")
    }
    s.bullets = []
  }
  assert.equal(fired, 180)
  assert.equal(t.machineRounds, 0)
  assert.equal(t.power, null)
  assert.equal(t.powerTime, 0)
  assert.equal(t.charges, 0)
})
test("local cooldown, wall, slot and same-tick blocks never spend firing budget", () => {
  const s = boot(),
    t = tank()
  s.grantPower(t, "rapid")
  t.cooldown = 1
  assert.equal(s.fire(t), false)
  t.cooldown = 0
  t.ghostTime = 5
  s.muzzleBlocked = () => true
  assert.equal(s.fire(t), false)
  s.muzzleBlocked = () => false
  s.bullets = Array.from({ length: N.MACHINE_CAPACITY }, () => ({ owner: 0, kind: "rapid", ammoEpoch: t.ammoEpoch }))
  assert.equal(s.fire(t), false)
  assert.equal(t.machineRounds, 180)
  s.bullets = []
  assert.equal(s.fire(t), true)
  assert.equal(s.fire(t), false)
  assert.equal(t.machineRounds, 179)
})
test("local released fire preserves budget but the regular timer still expires unused guns", () => {
  for (const [cols, rows, duration] of [
    [12, 10, 10],
    [14, 12, 15],
  ]) {
    const s = boot()
    s.cols = cols
    s.rows = rows
    const t = s.tanks[0]
    s.grantPower(t, "rapid")
    for (let i = 0; i < duration * 120 - 1; i++) s.update(1 / 120)
    assert.equal(t.power, "rapid")
    assert.equal(t.machineRounds, 180)
    s.phase = "paused"
    s.update(3)
    assert.equal(t.machineRounds, 180)
    assert.ok(t.powerTime > 0)
    s.phase = "playing"
    s.update(2 / 120)
    assert.equal(t.power, null)
    assert.equal(t.machineRounds, 0)
  }
})
test("machine-gun pickup refreshes its firing budget while passive buffs preserve it", () => {
  const s = boot(),
    t = tank()
  s.grantPower(t, "rapid")
  s.fire(t)
  s.grantPower(t, "shield")
  assert.equal(t.machineRounds, 179)
  s.grantPower(t, "rapid")
  assert.equal(t.machineRounds, 180)
  assert.equal(t.shieldCharges, 1)
  s.grantPower(t, "cannon")
  assert.equal(t.machineRounds, 0)
  assert.equal(t.charges, 3)
})
const previewOptions = { active: true, free: 96, need: 1, cooldown: 0, ttl: 600 }
test("fixed missiles held Fire reloads after360ms with matching prediction and HUD timing", () => {
  const s = boot(),
    t = s.tanks[0]
  Object.assign(s, { MISSILE_SPEED: 235, W: 1008, H: 672 })
  for (const name of ["projectileSpec", "cooldownDuration"]) vm.runInContext(declaration(name), s)
  s.grantPower(t, "homing")
  assert.equal(s.fire(t), true)
  assert.equal(t.cooldown, 0.36)
  assert.equal(t.cooldownTotal, 0.36)
  assert.equal(t.charges, 2)
  assert.equal(s.cooldownDuration("homing"), 0.36)
  assert.equal(s.projectileSpec("homing").speed, 235)
  assert.equal(s.projectileSpec("homing").r, 5)
  s.humanControl = (pilot) => {
    if (pilot === t) s.fire(pilot)
  }
  for (let i = 0; i < 21; i++) s.update(1 / 60)
  assert.equal(t.charges, 2, "held Fire must wait for360ms")
  assert.equal(s.bullets.length, 1)
  s.update(1 / 60)
  assert.equal(t.charges, 1)
  assert.equal(s.bullets.length, 2)
  const shots = new N.ShotPresentation()
  t.cooldown = 0
  t.shotSerial = 0
  t.charges = 3
  shots.sync(t, "playing", 0)
  const options = { ...previewOptions, free: 3, charged: true, cooldown: s.cooldownDuration("homing") }
  assert.ok(shots.tryFire(t, true, 0, options))
  assert.equal(shots.tryFire(t, true, 350, options), null)
  assert.ok(shots.tryFire(t, true, 360, options))
})
const onlineTank = (id) => ({
  ...tank(id),
  spawnSerial: 1,
  shotSerial: 0,
  power: "rapid",
  machineRounds: 180,
})
test("online predicted fire reserves remaining rounds and never shows a 181st machine-gun shot", () => {
  const p = new N.ShotPresentation(),
    t = onlineTank(0)
  p.sync(t, "playing", 0)
  for (let i = 0; i < 180; i++) {
    const now = i * N.STEP_MS + 0.01,
      v = p.tryFire(t, true, now, previewOptions)
    assert.ok(v, "shot " + i)
    v.shells = [{}]
    assert.equal(p.machineRounds(t), 179 - i)
    assert.equal(t.machineRounds, 180 - i, "prediction leaves server state intact")
    t.shotSerial = v.shot
    t.machineRounds--
    p.sync(t, "playing", now + 1)
    p.prune(now + 1, new Set([0]))
    assert.equal(p.machineRounds(t), 179 - i)
  }
  assert.equal(p.tryFire(t, true, 5100, previewOptions), null)
})
test("unacknowledged previews cannot overspend the last firing rounds", () => {
  const p = new N.ShotPresentation(),
    t = onlineTank(0)
  t.machineRounds = 2
  p.sync(t, "playing", 0)
  assert.ok(p.tryFire(t, true, 1, previewOptions))
  assert.ok(p.tryFire(t, true, 21, previewOptions))
  assert.equal(p.machineRounds(t), 0)
  assert.equal(p.tryFire(t, true, 41, previewOptions), null)
  assert.equal(t.machineRounds, 2)
})
test("predicted firing budget is independent for P2 and resets with a new life", () => {
  const p = new N.ShotPresentation(),
    a = onlineTank(0),
    b = onlineTank(7)
  a.machineRounds = 1
  b.machineRounds = 2
  p.sync(a, "playing", 0)
  p.sync(b, "playing", 0)
  p.tryFire(a, true, 1, previewOptions)
  assert.equal(p.machineRounds(a), 0)
  assert.equal(p.machineRounds(b), 2)
  assert.ok(p.tryFire(b, true, 1, previewOptions))
  a.spawnSerial++
  a.machineRounds = 180
  p.sync(a, "playing", 100)
  assert.equal(p.machineRounds(a), 180)
})
test("pickup feedback explains map duration, Starman, machine-gun firing time and grenade fuse", () => {
  const s = boot()
  s.cols = 14
  s.rows = 12
  assert.match(s.pickupMessage("speed"), /15 秒/)
  assert.match(s.pickupMessage("laser"), /远距离弹道指引/)
  assert.match(s.pickupMessage("rapid"), /可开火 3 秒，\s*15\s*秒内可用/)
  assert.match(s.pickupMessage("grenade"), /10 秒引信/)
  assert.match(s.pickupMessage("starman"), /6s$/)
})

const weapons = ["rapid", "scatter", "homing", "grenade", "laser", "cannon"]
test("one short tap on the final power-up charge never fires standard ammo", () => {
  for (const power of weapons)
    for (const ticks of [1, 3, 6, 10])
      for (const id of [0, 1]) {
        const s = boot(),
          t = s.tanks[id],
          noop = () => {}
        Object.assign(s, {
          detonateOwned: () => false,
          LASER_COOLDOWN: 0.85 / 3,
          laserTrace: () => ({ x: 0, y: 0, endX: 1, endY: 0, targets: [] }),
          laserEffect: noop,
        })
        vm.runInContext(declaration("weaponControl") + "\n" + declaration("fireLaser"), s)
        s.grantPower(t, power)
        t.charges = t.machineRounds = 1
        for (let tick = 0; tick < ticks; tick++) {
          if (tick) {
            t.cooldown = Math.max(0, t.cooldown - 1 / 60)
            s.time += 1 / 60
          }
          s.weaponControl(t, true, tick === 0)
        }
        s.weaponControl(t, false, false)
        assert.ok(
          s.bullets.every((b) => b.kind),
          power + " " + ticks + "-tick tap fired standard ammo",
        )
      }
})
test("five ordinary slots survive pickups, equipment changes, and simultaneous expiries for either pilot", () => {
  for (const id of [0, 1])
    for (const pickup of kinds) {
      const s = boot(), t = s.tanks[id]
      for (let i = 0; i < 5; i++) assert.equal(s.fire(t), true)
      assert.equal(s.fire(t), false)
      const ordinary = s.bullets.slice()
      t.cooldown = t.cooldownTotal = 3
      s.grantPower(t, pickup)
      const weapon = weapons.includes(pickup)
      assert.equal(s.activeAmmo(t), weapon ? 0 : 5, pickup)
      assert.equal(N.ammoEpoch(t), weapon ? 1 : 0, pickup)
      assert.equal(t.cooldown, weapon || pickup === "starman" ? 0 : 3, pickup)
      if (weapon) {
        t.powerTime = 0.001
        s.grantPower(t, "speed", 0.001)
      } else {
        const field = { shield: "shield", speed: "speedTime", ghost: "ghostTime", starman: "starmanTime" }[pickup]
        t[field] = 0.001
      }
      s.update(1 / 120)
      t.cooldown = 0
      assert.equal(s.activeAmmo(t), 5, pickup)
      assert.equal(s.fire(t), false, pickup)
      ordinary[0].dead = true
      assert.equal(s.fire(t), true, pickup)
      assert.equal(s.fire(t), false, pickup)
      t.spawnSerial = (t.spawnSerial || 0) + 1
      assert.equal(s.activeAmmo(t), 0, pickup)
    }
})
test("a buff expiring preserves the equipped weapon's budget, cooldown and duration", () => {
  for (const power of weapons)
    for (const ending of ["shield", "speedTime", "ghostTime", "starmanTime"]) {
      const s = boot(), t = s.tanks[0]
      Object.assign(t, { power, powerTime: 7, machineRounds: 1, charges: 1, [ending]: 0.001, cooldown: 3 })
      s.update(1 / 120)
      assert.equal(t.power, power)
      assert.equal(t.powerTime, 7 - 1 / 120)
      assert.equal(t.cooldown, 3 - 1 / 120)
      assert.equal(t.machineRounds, 1)
      assert.equal(t.charges, 1)
    }
})
test("last charged or machine-gun shot restores ordinary ammo without deleting the final volley", () => {
  for (const power of weapons.filter((p) => p !== "laser")) {
    const s = boot(),
      t = s.tanks[0]
    s.grantPower(t, power)
    t.machineRounds = t.charges = 1
    s.time = 1
    assert.equal(s.fire(t), true, power)
    assert.equal(t.power, null, power)
    assert.ok(t.cooldown >= 0.34, power)
    assert.equal(t.ammoEpoch, 2, power)
    assert.equal(s.bullets.length, power === "scatter" ? 3 : 1, power)
    assert.ok(
      s.bullets.every((b) => !b.dead && b.ammoEpoch === 1),
      power,
    )
    assert.equal(s.activeAmmo(t), 0, power)
    assert.equal(s.fire(t), false, power + " must wait for standard reload")
    s.time += t.cooldown
    t.cooldown = 0
    assert.equal(s.fire(t), true, power + " can fire standard ammo after reload")
    assert.equal(s.bullets.at(-1).ammoEpoch, 2)
  }
})
test("a refill keeps the rapid60Hz guard while held grenade fire retries", () => {
  const s = boot(),
    t = s.tanks[0]
  s.grantPower(t, "rapid")
  s.time = 1
  assert.equal(s.fire(t), true)
  s.grantPower(t, "speed")
  assert.equal(s.fire(t), false)
  assert.equal(t.machineRounds, 179)
  const p = new N.ShotPresentation(),
    a = onlineTank(0)
  a.power = "grenade"
  a.charges = 3
  p.sync(a, "playing", 0)
  const options = { ...previewOptions, free: 3, charged: true }
  assert.ok(p.tryFire(a, true, 1, options))
  N.refillAmmo(a)
  p.sync(a, "playing", 2)
  assert.ok(p.tryFire(a, true, 20, options))
})
test("online ammo reset discards only old predicted costs and preserves already-shown flights and movement", () => {
  const shots = new N.ShotPresentation(),
    a = onlineTank(0),
    b = onlineTank(7)
  a.machineRounds = 1
  for (const t of [a, b]) shots.sync(t, "playing", 0)
  const old = shots.tryFire(a, true, 1, previewOptions)
  old.shells = [{ life: 2 }]
  assert.equal(shots.machineRounds(a), 0)
  N.refillAmmo(a)
  shots.sync(a, "playing", 2)
  assert.equal(shots.machineRounds(a), 180)
  assert.equal(shots.cooldown(a, 2), 0)
  assert.equal(shots.machineRounds(b), 180)
  assert.equal(shots.previews.get(old.key), old)
  assert.equal(shots.tryFire(a, true, 3, previewOptions), null, "same tick rapid limit survives")
  const fresh = shots.tryFire(a, true, 21, previewOptions)
  assert.ok(fresh)
  assert.equal(fresh.ammoEpoch, 1)
  assert.notEqual(fresh.key, old.key)
  assert.equal(shots.machineRounds(a), 179)
  const predictor = new N.Predictor((t, dx, dy) => {
    t.x += dx
    t.y += dy
  })
  predictor.reset({ ...a, ammoEpoch: 0, ack: 0 })
  predictor.sentInput(1)
  predictor.advance(N.STEP * 2, { ...N.neutral(), forward: true })
  const x = predictor.state.x
  assert.ok(x > a.x)
  predictor.reconcile({ ...a, ammoEpoch: 1, ack: 0 })
  assert.equal(predictor.state.x, x)
  assert.equal(predictor.state.ammoEpoch, 1)
  assert.equal(predictor.metrics.hardResets, 0)
  assert.equal(predictor.metrics.replayed, 2)
})
test("machine tuple decoding keeps the12-number format and associates optional epochs by wire index", () => {
  const tuple = [1, 0, 1, 1, 10, 20, 282, 0, 0.1, 1, 0, 0],
    colors = ["#fff"]
  assert.ok(!("ammoEpoch" in N.expandMachineBullets([tuple], colors)[0]))
  assert.equal(tuple.length, 12)
  assert.equal(N.expandMachineBullets([tuple], colors, [42])[0].ammoEpoch, 42)
  assert.equal(N.expandMachineBullets([[], tuple], colors, [12, 43])[0].ammoEpoch, 43)
  for (const invalid of [-1, Infinity, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(N.ammoEpoch(N.expandMachineBullets([tuple], colors, [invalid])[0]), 0)
  const t = { ammoEpoch: Number.MAX_SAFE_INTEGER, power: "rapid", rapidTick: 5 }
  N.refillAmmo(t)
  assert.equal(t.ammoEpoch, 1)
  assert.equal(t.machineRounds, 180)
  assert.equal(t.rapidTick, 5)
})

test("last grenade fires alone, then a held trigger resumes regular fire after reload", () => {
  for (const id of [0, 1]) {
    const s = boot(),
      t = s.tanks[id]
    s.detonateOwned = () => false
    vm.runInContext(declaration("weaponControl"), s)
    s.grantPower(t, "grenade")
    t.charges = 1
    s.weaponControl(t, true, true)
    assert.equal(t.power, null)
    assert.equal(s.bullets.length, 1)
    assert.equal(s.bullets[0].kind, "grenade")
    s.time += 1 / 60
    s.weaponControl(t, true, false)
    assert.equal(s.bullets.length, 1)
    s.time += t.cooldown
    t.cooldown = 0
    s.weaponControl(t, true, false)
    assert.equal(s.bullets.length, 2)
    assert.equal(s.bullets[1].kind, null)
  }
})
test("the final grenade remains remotely controlled while held standard fire resumes", () => {
  for (const id of [0, 1])
    for (const epoch of [0, 42]) {
      const s = boot(),
        t = s.tanks[id]
      Object.assign(t, { power: "grenade", powerTime: 15, charges: 1, ammoEpoch: epoch })
      s.detonate = (b) => {
        b.dead = true
      }
      for (const name of ["ownedGrenades", "detonateOwned", "weaponControl", "pilotProjectileState"])
        vm.runInContext(declaration(name), s)
      s.weaponControl(t, true, true)
      const grenade = s.bullets[0]
      assert.equal(t.grenadeEpoch, epoch)
      assert.equal(N.ammoEpoch(t), epoch + 1)
      s.time += t.cooldown
      t.cooldown = 0
      s.weaponControl(t, true, false)
      assert.equal(s.bullets.length, 2)
      assert.ok(!grenade.dead)
      s.weaponControl(t, false, false)
      s.weaponControl(t, true, true)
      assert.ok(grenade.dead)
      assert.equal(s.bullets.length, 2, "detonation emits no regular shell")
      assert.equal(t.grenadeEpoch, undefined)
      s.time += 1 / 60
      s.weaponControl(t, true, false)
      assert.equal(s.bullets.length, 2, "detonation press stays consumed until release")
      s.weaponControl(t, false, false)
      s.weaponControl(t, true, true)
      assert.equal(s.bullets.length, 3, "a new press fires regular ammunition")
    }
})
test("a genuine refill starts a new grenade-control cycle without deleting the old final grenade", () => {
  for (const kind of kinds) {
    const s = boot(),
      t = s.tanks[0]
    Object.assign(t, { power: "grenade", powerTime: 15, charges: 1, ammoEpoch: 0 })
    s.detonate = (b) => {
      b.dead = true
    }
    for (const name of ["ownedGrenades", "detonateOwned", "weaponControl"])
      vm.runInContext(declaration(name), s)
    s.weaponControl(t, true, true)
    const old = s.bullets[0]
    s.grantPower(t, kind)
    assert.equal(t.grenadeEpoch, weapons.includes(kind) ? undefined : 0, kind)
    assert.equal(s.ownedGrenades(t).length, weapons.includes(kind) ? 0 : 1, kind)
    assert.ok(s.bullets.includes(old) && !old.dead, kind + " old grenade keeps its fuse")
  }
})
test("all Ghost exits resolve before either rotated actor can attack, and surviving timers age once", () => {
  for (const localTick of [0, 1])
    for (const remaining of [0.001, 0.1]) {
      const s = boot(),
        t = s.tanks[1],
        dt = 1 / 120
      Object.assign(t, { x: 253, ghostTime: remaining })
      s.localTick = localTick
      s.advanceGhost = (tank, dt) => {
        const was = tank.ghostTime > 0
        tank.ghostTime = Math.max(0, tank.ghostTime - dt)
        if (was && !tank.ghostTime) tank.x = 273.01
      }
      s.humanControl = (shooter) => {
        if (shooter.id === 0) {
          assert.equal(t.ghostTime, Math.max(0, remaining - dt))
          assert.equal(t.x, remaining <= dt ? 273.01 : 253)
        }
      }
      s.update(dt)
      assert.equal(t.ghostTime, Math.max(0, remaining - dt))
    }
})
test("every depleted or expired weapon retries held Fire across passive pickups", () => {
  for (const power of weapons)
    for (const expiry of [false, true])
      for (const id of [0, 1]) {
        const s = boot(),
          t = s.tanks[id],
          noop = () => {}
        Object.assign(s, {
          detonateOwned: () => false,
          LASER_COOLDOWN: 0.85 / 3,
          laserTrace: () => ({ x: 0, y: 0, endX: 1, endY: 0, target: null }),
          laserEffect: noop,
        })
        vm.runInContext(declaration("weaponControl") + "\n" + declaration("fireLaser"), s)
        s.grantPower(t, power)
        if (expiry) {
          t.fireHeld = true
          t.powerTime = 0.001
          s.update(1 / 120)
        } else {
          t.charges = t.machineRounds = 1
          s.weaponControl(t, true, true)
        }
        const fired = s.bullets.length,
          label = [power, expiry, id].join("/")
        assert.equal(t.power, null, label)
        s.time += t.cooldown
        t.cooldown = 0
        s.time += 1 / 60
        s.weaponControl(t, true, false)
        assert.equal(s.bullets.length, fired + 1, label + " regular fire resumes after reload")
        s.grantPower(t, "shield", 0.001)
        s.update(1 / 120)
        s.time += 1 / 60
        s.weaponControl(t, true, false)
        assert.equal(s.bullets.length, fired + 2, label + " held trigger retries")
      }
})
test("fixed local empty-ammo presses play one dry cue per fresh eligible press for either pilot", () => {
  for (const id of [0, 1])
    for (const power of ["", "rapid", "scatter", "homing", "laser", "cannon"]) {
      const s = boot(),
        t = s.tanks[id],
        sounds = []
      Object.assign(s, { dryFireSound: () => sounds.push("dry"), detonateOwned: () => false })
      vm.runInContext(declaration("weaponControl") + "\n" + declaration("fireLaser"), s)
      s.grantPower(t, power || "shield")
      t.power = power
      t.cooldown = 0
      t.charges = 0
      t.machineRounds = 0
      s.bullets = Array.from({ length: s.powerCapacity(t) }, () => ({ owner: id, kind: power, ammoEpoch: t.ammoEpoch, spawnSerial: t.spawnSerial }))
      const before = s.bullets.length
      s.weaponControl(t, true, true)
      assert.deepEqual(sounds, ["dry"], power)
      assert.equal(s.bullets.length, before, power)
      s.time = 1
      s.weaponControl(t, true, false)
      assert.equal(sounds.length, 1, "held input is silent")
      s.weaponControl(t, false, false)
      s.weaponControl(t, true, true)
      assert.equal(sounds.length, 2)
    }
})

test("fixed-maze Starman pairs mutually die while friendly and wall-separated pairs survive", () => {
  for (const [friendly, wall, dead] of [
    [false, false, true],
    [true, false, false],
    [false, true, false],
  ]) {
    const s = boot(),
      [a, b] = s.tanks
    Object.assign(a, { x: 100, y: 100, starmanTime: 2, invulnerable: 2 })
    Object.assign(b, { x: 134, y: 100, starmanTime: 2, invulnerable: 2 })
    s.wallBetweenCenters = () => wall
    s.canDamage = (id, target) => id !== target.id && !friendly
    s.moveTank = () => {}
    s.hurt = (target, shot) => {
      assert.equal(shot.kind, "starman")
      target.alive = false
      target.killedBy = shot.owner
      return true
    }
    s.update(1 / 120)
    assert.equal(a.alive, !dead)
    assert.equal(b.alive, !dead)
    if (dead) {
      assert.equal(a.killedBy, b.id)
      assert.equal(b.killedBy, a.id)
    }
  }
})
