"use strict"
const { test } = require("node:test"),
  assert = require("node:assert/strict")
const { readFileSync } = require("node:fs"),
  path = require("node:path")
const { assetPath } = require("./web_assets.cjs")
const { boot, tank, bullet, declaration } = require("./godlike426-harness.cjs")
function riskFor(s, t, control, segments, horizon = 1.05) {
  return s.movementRisk(t, control.angle, control.drive, s.tune.hard, segments, horizon).risk
}

test("Room controls and training offer only the four public server levels", () => {
  const s = boot(),
    html = readFileSync(path.join(__dirname, "../web/index.html"), "utf8")
  assert.deepEqual(Object.keys(s.tune), ["dumb", "easy", "normal", "hard"])
  assert.doesNotMatch(readFileSync(assetPath("game.js"), "utf8"), /function godlike[A-Z]/)
  assert.doesNotMatch(html, /(?:data-difficulty|value)="(?:godlike|god)"/)
  assert.doesNotMatch(declaration("makeRoomPlayerRow"), /["'](?:godlike|god)["']/)
  assert.match(declaration("makeRoomPlayerRow"), /\[["']hard["'],\s*["']凶猛["']\]/)
})
test("grenade detonation checks every grenade for self and teammate damage", () => {
  const s = boot(),
    t = tank(0, 100, 100),
    enemy = tank(1, 500, 100),
    ally = tank(2, 750, 100, { team: 1 })
  s.tanks = [t, enemy, ally]
  s.bullets = [bullet(0, 480, 100), bullet(0, 110, 100)]
  assert.equal(s.detonateBotGrenades(t), false)
  assert.ok(s.bullets.every((b) => !b.dead))
  t.y = 500
  assert.equal(s.detonateBotGrenades(t), true)
  assert.ok(s.bullets.every((b) => b.dead))
  s.bullets = [bullet(0, 480, 100), bullet(0, 110, 100)]
  ally.x = 120
  s.friendlyFire = true
  assert.equal(s.detonateBotGrenades(t), false)
  assert.ok(s.bullets.every((b) => !b.dead))
  s.friendlyFire = false
  assert.equal(s.detonateBotGrenades(t), true)
})
test("Local bots check the entire piercing path for friendly tanks beyond its target", () => {
  for (const power of ["laser", "cannon"]) {
    const s = boot(),
      owner = tank(0, 100, 336, { power }),
      enemy = tank(1, 200, 336),
      ally = tank(2, 800, 336, { team: owner.team })
    s.tanks = [owner, enemy, ally]
    s.friendlyFire = true
    assert.equal(
      s.botShotIsSafe(owner, enemy, 0),
      false,
      power + " must not fire through an ally after the enemy",
    )
    s.friendlyFire = false
    assert.equal(s.botShotIsSafe(owner, enemy, 0), true, power + " is safe with friendly fire disabled")
  }
})
test("harmless teammates still trigger grenade contact blasts, so local bots avoid unsafe throws", () => {
  const s = boot(),
    t = tank(0, 100, 336, { power: "grenade", charges: 3 }),
    enemy = tank(1, 480, 336),
    ally = tank(2, 190, 336, { team: 1 })
  s.tanks = [t, enemy, ally]
  assert.equal(s.evaluateBotShot(t, 0, enemy, s.tune.hard), null)
})
test("all moving projectile powers participate in local bot defensive forecasts", () => {
  const s = boot(),
    t = tank(0, 400, 336)
  s.tanks = [t, tank(1, 800, 336)]
  for (const [kind, vx, r] of [
    ["bullet", 282, 3.5],
    ["rapid", 846, 1.2],
    ["scatter", 282, 3.5],
    ["cannon", 1128, 14],
  ]) {
    s.bullets = [bullet(1, 200, 336, kind, { vx, vy: 0, r })]
    const segments = s.forecastThreats(t, 1.05, s.bullets)
    assert.ok(segments.length, kind)
    assert.ok(riskFor(s, t, { angle: 0, drive: 0 }, segments) > 0, kind)
  }
})
test("a boosted local bot can forecast slow rounds reached by its own fast movement", () => {
  const s = boot(),
    t = tank(0, 100, 336, { speedTime: 8, speedStacks: 5 })
  s.tanks = [t, tank(1, 800, 336)]
  const b = bullet(1, 450, 336, "bullet", { vx: 0, vy: 0, r: 3.5 })
  s.bullets = [b]
  const d = { ...s.tune.hard, speed: 123 * 4.25 },
    segments = s.forecastThreats(t, 1.05, [b])
  assert.ok(segments.length, "prefiltered Godlike threats are not discarded by the ordinary-speed cutoff")
  assert.ok(s.movementRisk(t, 0, 1, d, segments, 1.05).risk > 0)
})
test("cached single-cell wall sweeps exactly match exhaustive collision order and normals", () => {
  const walls = []
  for (let row = 0; row < 8; row++)
    for (let col = 0; col < 12; col++)
      if ((row + col) % 3 === 0) walls.push({ x: col * 84 - 4, y: row * 84 - 4, w: 8, h: 92, axis: "v" })
  const indexed = boot({ wallList: walls }),
    full = boot({ wallList: walls })
  full.nearbyWalls = () => walls
  let seed = 424242
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < 600; i++) {
    const args = [rand() * 1008, rand() * 672, (rand() - 0.5) * 160, (rand() - 0.5) * 160, rand() * 18],
      a = indexed.rayWalls(...args),
      b = full.rayWalls(...args)
    assert.equal(a?.t, b?.t)
    assert.equal(a?.nx, b?.nx)
    assert.equal(a?.ny, b?.ny)
    assert.equal(a?.wall, b?.wall)
  }
})
