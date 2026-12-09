"use strict"
const { extractFunction } = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict")
const { readFileSync } = require("node:fs"),
  vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")
const identityFixture = require("./identity_fixture.cjs")
const source = readFileSync(process.env.LEQRA_ROSTER_SOURCE || assetPath("game.js"), "utf8")

function declaration(name) {
  return extractFunction(source, name)
}
// Only the DOM operations used by the renderer are modeled. Row construction is
// counted independently; the shipped reconciliation and status functions run in
// a VM, so node identity and lost draft regressions need no browser dependency.
class Element {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase()
    this.children = []
    this.parentElement = null
    this.className = ""
    this.dataset = {}
    this.events = {}
    this.textContent = ""
    this.value = ""
    this.insertions = 0
    this.removals = 0
  }
  append(...nodes) {
    for (const node of nodes) this.insertBefore(node, null)
  }
  insertBefore(node, reference) {
    assert.ok(reference === null || this.children.includes(reference), "reference belongs to container")
    if (node === reference) return node
    if (node.parentElement) node.remove()
    const at = reference === null ? this.children.length : this.children.indexOf(reference)
    this.children.splice(at, 0, node)
    node.parentElement = this
    this.insertions++
    return node
  }
  remove() {
    if (this.parentElement) {
      const parent = this.parentElement
      parent.children.splice(parent.children.indexOf(this), 1)
      parent.removals++
      this.parentElement = null
    }
  }
  addEventListener(type, handler) {
    this.events[type] = handler
  }
  matches(selector) {
    const data = /^\[data-([\w-]+)\]$/.exec(selector)
    return data
      ? data[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()) in this.dataset
      : selector[0] === "."
        ? this.className.split(" ").includes(selector.slice(1))
        : this.tagName === selector.toUpperCase()
  }
  closest(selector) {
    return this.matches(selector) ? this : this.parentElement?.closest(selector)
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child
      const nested = child.querySelector(selector)
      if (nested) return nested
    }
    return null
  }
}

function boot() {
  const room = {
    code: "ROOM",
    host: 0,
    phase: "lobby",
    rules: {
      mode: "elimination",
      teamMode: "teams",
      teamNames: ["A", "B", "C", "D"],
      teamColors: [0, 1, 2, 3],
    },
    players: [
      { id: 0, member: 10, name: "HOST", kind: "human", team: 1, color: "#fff", connected: true },
      { id: 1, member: 11, name: "GUEST", kind: "human", team: 2, color: "#aaa", connected: true },
      {
        id: 2,
        member: 12,
        name: "BOT",
        kind: "bot",
        team: 3,
        color: "#bbb",
        difficulty: "normal",
        connected: true,
      },
    ],
  }
  const creations = [],
    container = new Element()
  const s = {
    mode: "online",
    selfID: 0,
    MAX_TANKS: 8,
    online: { connected: true },
    document: { createElement: (tag) => new Element(tag) },
    localPlayerID: () => s.selfID,
    currentRules: () => room.rules,
    makeRoomPlayerRow(player, r, moderationOnly) {
      const row = new Element(),
        input = new Element("input"),
        status = new Element("small")
      row.className = "seat-row"
      input.value = player.name
      status.className = "seat-kind"
      row.append(input, status)
      creations.push({ id: player.id, member: player.member, row, moderationOnly })
      return row
    },
  }
  vm.createContext(s)
  identityFixture(s, source)
  if (source.includes("function orderedRoster(")) vm.runInContext(declaration("orderedRoster"), s)
  vm.runInContext(
    "const roomRosterCache=new WeakMap();\n" +
      declaration("survivalMode") +
      "\n" +
      declaration("roomCapacity") +
      "\n" +
      declaration("roomPlayerStatus") +
      "\n" +
      declaration("renderRoomPlayerRows"),
    s,
  )
  const render = (r = room, options = {}) =>
    s.renderRoomPlayerRows(
      options.container || container,
      r.players,
      r,
      options.moderationOnly || false,
      options.showOpenSeats !== false,
    )
  return { s, room, container, creations, render }
}
const snapshot = (room) => JSON.parse(JSON.stringify(room))
const seatRows = (container) => container.children.filter((node) => node.className === "seat-row")
const freeRows = (container) => container.children.filter((node) => node.className === "free-seats")

test("100 identical room packets create no new rows or DOM attachments and preserve a name draft", () => {
  const b = boot()
  b.render()
  const original = seatRows(b.container),
    input = original[2].querySelector("input")
  input.value = "UNSAVED BOT NAME"
  const insertions = b.container.insertions,
    removals = b.container.removals
  for (let i = 0; i < 100; i++) b.render(snapshot(b.room))
  assert.equal(b.creations.length, 3, "only the three initial rows were constructed")
  assert.deepEqual(seatRows(b.container), original)
  assert.equal(original[2].querySelector("input"), input)
  assert.equal(input.value, "UNSAVED BOT NAME")
  assert.equal(b.container.insertions, insertions)
  assert.equal(b.container.removals, removals)
})

test("unrelated ready, connection and score packets patch status without rebuilding another pilot draft", () => {
  const b = boot()
  b.render()
  const original = seatRows(b.container),
    input = original[2].querySelector("input")
  input.value = "DRAFT"
  for (let i = 0; i < 100; i++) {
    const r = snapshot(b.room)
    r.players[1].ready = i % 2 === 0
    r.players[1].connected = i % 3 !== 0
    r.players[1].score = i
    r.scores = [0, i, 0]
    b.render(r)
    assert.equal(
      original[1].querySelector(".seat-kind").textContent,
      !r.players[1].connected ? "重连中" : r.players[1].ready ? "已准备 ✓" : "未准备",
    )
    assert.deepEqual(seatRows(b.container), original)
    assert.equal(input.value, "DRAFT")
  }
  assert.equal(b.creations.length, 3, "100 unrelated updates constructed zero replacement rows")
})

test("room status handles host, self, ready, reconnecting, bot, local P2 and away pilots", () => {
  const b = boot()
  for (const [player, host, want] of [
    [{ id: 0, kind: "human", connected: true }, 0, "房主"],
    [{ id: 0, kind: "human", connected: true, script: "active", autoReadyMs: 3000 }, 0, "房主，策略驾驶，即将自动准备"],
    [{ id: 0, kind: "human", connected: true }, 1, "玩家"],
    [{ id: 1, kind: "human", connected: true }, 1, "房主"],
    [{ id: 1, kind: "human", connected: true, ready: true }, 0, "已准备 ✓"],
    [{ id: 1, kind: "human", connected: false, ready: true }, 0, "重连中"],
    [{ id: 1, kind: "human", connected: true }, 0, "未准备"],
    [{ id: 1, kind: "bot" }, 0, "机器人"],
    [{ id: 1, kind: "local" }, 0, "本地玩家"],
    [{ id: 0, kind: "human", away: true }, 0, "对战中"],
  ])
    assert.equal(b.s.roomPlayerStatus(player, { host, phase: "lobby" }), want)
})

test("a guest's CEL status and readiness update independently on the same room row", () => {
  const b = boot(),
    guest = b.room.players[1]
  b.render()
  const row = seatRows(b.container)[1],
    status = row.querySelector(".seat-kind")
  for (const [script, ready, expected] of [
    ["", false, "未准备"],
    ["active", false, "策略驾驶，未准备"],
    ["active", true, "策略驾驶，已准备 ✓"],
    ["active", false, "策略驾驶，未准备"],
    ["", false, "未准备"],
    ["", true, "已准备 ✓"],
  ]) {
    Object.assign(guest, { script, ready })
    b.render()
    assert.equal(seatRows(b.container)[1], row)
    assert.equal(status.textContent, expected)
  }
  for (const [phase, script, expected] of [
    ["countdown", "", "玩家"],
    ["playing", "active", "策略驾驶"],
    ["matchOver", "failed", "策略故障，未准备"],
  ]) {
    Object.assign(guest, { script, ready: false })
    b.room.phase = phase
    b.render()
    assert.equal(seatRows(b.container)[1].querySelector(".seat-kind").textContent, expected)
  }
})

test("a seat reports auto-ready and its queued strategy independently from the current driver", () => {
  const b = boot(), guest = b.room.players[1]
  for (const [phase, script, nextScript, autoReadyMs, expected] of [
    ["lobby", "active", "", 2800, "策略驾驶，即将自动准备"],
    ["playing", "", "queued", 0, "实时驾驶，下场策略已就绪"],
    ["playing", "failed", "queued", 0, "策略故障，下场策略已就绪"],
    ["playing", "active", "queued", 0, "策略驾驶，下场策略已就绪"],
    ["matchOver", "active", "", 0, "策略驾驶，未准备"],
  ]) {
    Object.assign(guest, { script, nextScript, autoReadyMs, ready: false })
    b.room.phase = phase
    b.render()
    assert.equal(seatRows(b.container)[1].querySelector(".seat-kind").textContent, expected)
  }
})

test("a guest Agent stays identifiable as its seat and controller status change", () => {
  const b = boot(), pilot = b.room.players[1]
  pilot.guestAgent = true
  for (const [phase, script, ready, connected, expected] of [
    ["lobby", "", false, true, "游客 Agent，未准备"],
    ["lobby", "active", true, true, "游客 Agent，策略驾驶，已准备 ✓"],
    ["playing", "active", false, true, "游客 Agent，策略驾驶"],
    ["playing", "", false, true, "游客 Agent"],
    ["lobby", "", false, false, "游客 Agent，重连中"],
  ]) {
    Object.assign(pilot, { script, ready, connected })
    b.room.phase = phase
    b.render()
    assert.equal(seatRows(b.container)[1].querySelector(".seat-kind").textContent, expected)
  }
})

test("editing a tank rebuilds only that tank row and preserves the other controls", () => {
  for (const change of [
    { name: "NEW BOT" },
    { difficulty: "hard" },
    { team: 4 },
    { color: "#ccc" },
    { colorIndex: 2 },
    { kind: "local", owner: 1 },
  ]) {
    const b = boot()
    b.render()
    const original = seatRows(b.container),
      input = original[1].querySelector("input")
    input.value = "OTHER DRAFT"
    const r = snapshot(b.room)
    Object.assign(r.players[2], change)
    b.render(r)
    const current = seatRows(b.container)
    assert.equal(b.creations.length, 4)
    assert.equal(current[0], original[0])
    assert.equal(current[1], original[1])
    assert.notEqual(current[2], original[2])
    assert.equal(input.value, "OTHER DRAFT")
    assert.equal(original[2].parentElement, null)
  }
})

for (const [input, pointerType, keyboard, restore] of [
  ["touch", "touch", false, false],
  ["pen", "pen", false, false],
  ["mouse", "mouse", false, true],
  ["keyboard after touch", "touch", true, true],
])
  test(`roster select edits preserve ${input} focus behavior`, () => {
    for (const [data, selector, change] of [
      ["botDifficulty", "[data-bot-difficulty]", { difficulty: "hard" }],
      ["team", "[data-team]", { team: 4 }],
      ["tankColor", "[data-tank-color]", { colorIndex: 2 }],
    ]) {
      const b = boot(),
        makeRow = b.s.makeRoomPlayerRow,
        focused = []
      b.s.makeRoomPlayerRow = (...args) => {
        const row = makeRow(...args),
          select = new Element("select")
        select.dataset[data] = args[0].id
        select.focus = () => {
          focused.push(select)
          b.s.document.activeElement = select
        }
        row.append(select)
        return row
      }
      b.render()
      const original = seatRows(b.container)[2].querySelector(selector)
      b.s.document.activeElement = original
      b.container.events.pointerdown?.({ pointerType })
      if (keyboard) b.container.events.keydown?.({ key: "ArrowDown" })
      b.render(snapshot(b.room))
      assert.equal(focused.length, 0, "unchanged controls must not be focused again")

      const changed = snapshot(b.room)
      Object.assign(changed.players[2], change)
      b.render(changed)
      const replacement = seatRows(b.container).at(-1).querySelector(selector)
      assert.notEqual(replacement, original)
      assert.equal(focused.length, restore ? 1 : 0, selector)
      if (restore) assert.equal(focused[0], replacement)
    }
  })

test("a removed or reused seat cannot inherit the previous member row or draft", () => {
  const b = boot()
  b.room.rules.teamMode = "ffa"
  b.render()
  const original = seatRows(b.container)
  original[1].querySelector("input").value = "OLD MEMBER DRAFT"
  let r = snapshot(b.room)
  r.players[1].member = 99
  r.players[1].name = "REPLACEMENT"
  b.render(r)
  const replacement = seatRows(b.container).at(-1)
  assert.notEqual(replacement, original[1])
  assert.equal(replacement.querySelector("input").value, "REPLACEMENT")
  assert.equal(original[1].parentElement, null)
  r.players.splice(1, 1)
  b.render(r)
  assert.equal(replacement.parentElement, null)
  r.players.splice(1, 0, { ...b.room.players[1], member: 99, name: "RETURNED" })
  b.render(r)
  assert.notEqual(seatRows(b.container).at(-1), replacement)
  assert.equal(seatRows(b.container)[0], original[0])
  assert.equal(seatRows(b.container)[1], original[2])
  assert.equal(b.creations.length, 5)
})

test("team edits move rows into team order while preserving unaffected player nodes", () => {
  const b = boot()
  b.render()
  const original = seatRows(b.container)
  const r = snapshot(b.room)
  r.players[2].team = 1
  b.render(r)
  const rows = seatRows(b.container)
  assert.deepEqual(
    rows.map((row) => row.querySelector("input").value),
    ["HOST", "BOT", "GUEST"],
  )
  assert.equal(rows[0], original[0])
  assert.equal(rows[2], original[1])
})

test("packet seat order cannot reorder members or discard input nodes and drafts", () => {
  const b = boot()
  b.render()
  const original = seatRows(b.container)
  original[2].querySelector("input").value = "DRAFT"
  const r = snapshot(b.room)
  r.players.reverse()
  b.render(r)
  assert.deepEqual(seatRows(b.container), original)
  assert.equal(b.creations.length, 3)
  assert.equal(original[2].querySelector("input").value, "DRAFT")
  assert.equal(freeRows(b.container).length, 1)
})

test("permission, host and game-format transitions rebuild controls before displaying the new state", () => {
  const transitions = [
    [
      "match starts",
      (b) => {
        b.room.phase = "playing"
      },
    ],
    [
      "host changes",
      (b) => {
        b.room.host = 1
      },
    ],
    [
      "queued room locks",
      (b) => {
        b.room.queue = {}
      },
    ],
    [
      "matchmaking locks",
      (b) => {
        b.room.matchmaking = true
      },
    ],
    [
      "away match locks",
      (b) => {
        b.room.awayMatch = true
      },
    ],
    [
      "disconnect disables actions",
      (b) => {
        b.s.online.connected = false
      },
    ],
    [
      "online to local room",
      (b) => {
        b.s.mode = "room"
      },
    ],
    [
      "CTF has two team choices",
      (b) => {
        b.room.rules.mode = "ctf"
      },
    ],
    [
      "FFA removes team choices",
      (b) => {
        b.room.rules.teamMode = "ffa"
      },
    ],
    [
      "viewer role changes",
      (b) => {
        b.s.selfID = 1
      },
    ],
  ]
  for (const [label, change] of transitions) {
    const b = boot()
    b.render()
    const original = seatRows(b.container)
    change(b)
    b.render()
    assert.equal(b.creations.length, 6, label)
    seatRows(b.container).forEach((row, i) => assert.notEqual(row, original[i], label))
    b.render()
    assert.equal(b.creations.length, 6, label + " stabilizes after rebuilding")
  }
})

test("moderation roster caches are independent and switching moderation mode rebuilds controls", () => {
  const b = boot(),
    moderation = new Element()
  b.render()
  const original = seatRows(b.container)
  b.render(b.room, { container: moderation, moderationOnly: true, showOpenSeats: false })
  assert.equal(b.creations.length, 6)
  seatRows(moderation).forEach((row, i) => assert.notEqual(row, original[i]))
  assert.equal(freeRows(moderation).length, 0)
  b.render(b.room, { container: moderation, moderationOnly: true, showOpenSeats: false })
  assert.equal(b.creations.length, 6)
  b.render(b.room, { moderationOnly: true })
  assert.equal(b.creations.length, 9)
})

test("the open-seat notice stays unique, follows capacity, and disappears when full or disabled", () => {
  const b = boot()
  b.render()
  const free = freeRows(b.container)[0]
  for (let i = 0; i < 100; i++) {
    b.render(snapshot(b.room))
    assert.deepEqual(freeRows(b.container), [free])
  }
  assert.equal(free.textContent, "5 个空位，可添加本地玩家、机器人或好友")
  const r = snapshot(b.room)
  for (let id = 3; id < 8; id++)
    r.players.push({ id, member: id + 10, name: "BOT " + id, kind: "bot", team: 1 })
  b.render(r)
  assert.equal(freeRows(b.container).length, 0)
  assert.equal(free.parentElement, null)
  r.players.pop()
  b.render(r)
  assert.deepEqual(freeRows(b.container), [free])
  assert.equal(free.textContent, "1 个空位，可添加本地玩家、机器人或好友")
  b.render(r, { showOpenSeats: false })
  assert.equal(freeRows(b.container).length, 0)
  b.render(r)
  assert.deepEqual(freeRows(b.container), [free])
})

test("a bot moves after detonating its grenade when a shielded target survives", () => {
  const bot = {
      id: 0,
      alive: true,
      x: 90,
      y: 210,
      angle: 0,
      r: 17,
      ghostTime: 0,
      ai: {
        target: 1,
        think: 0,
        pathClock: 1,
        shotClock: 0,
        bankClock: 1,
        dodgeTime: 0,
        dodgeClock: 1,
        recoverTime: 0,
        aim: null,
        path: [1],
        goal: 0,
        lastX: 90,
        lastY: 210,
        stuck: 0,
      },
    },
    enemy = { id: 1, alive: true, x: 400, y: 210, r: 17, invulnerable: 0, shield: 1 }
  const grenade = { kind: "grenade", owner: 0, x: 360, y: 210 },
    hits = []
  const s = {
    Net: require(assetPath("netcode.js")),
    mode: "room",
    difficulty: "normal",
    DIFFICULTY: { normal: { think: 0.2, speed: 108, turn: 3.4, reaction: 0.4, dodge: false } },
    tanks: [bot, enemy],
    bullets: [grenade],
    BLAST_RADIUS: 220,
    CELL: 84,
    RADIUS: 17,
    speedCount: () => 0,
    isEnemy: (a, b) => a.id !== b.id,
    distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
    objectiveGoal: () => null,
    rnd: () => 1,
    currentRules: () => ({ friendlyFire: false }),
    rayWalls: () => null,
    targetMotion: (tank) => ({ at: () => tank }),
    blastEffect() {},
    hurt(t) {
      hits.push(t.id)
      if (t.shield) t.shield = 0
      else t.alive = false
    },
    botHoldingHill: () => false,
    chooseBotAim: () => null,
    cellAt: () => 0,
    routeControl: () => ({ angle: 0, drive: 1 }),
    chooseGrenadeAvoid: () => null,
    angleDelta: (a, b) => b - a,
    clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
    fire() {},
    moveTank(t, dx, dy) {
      t.x += dx
      t.y += dy
    },
  }
  vm.createContext(s)
  for (const name of ["canDamage", "ownedGrenades", "detonate", "detonateOwned", "botGrenadeBlastIsSafe", "detonateBotGrenades", "botControl"])
    vm.runInContext(declaration(name), s)
  s.botControl(bot, 1 / 60)
  assert.equal(grenade.dead, true)
  assert.deepEqual(hits, [1])
  assert.equal(enemy.shield, 0)
  assert.ok(bot.x > 90)
  assert.equal(bot.y, 210)
})

test("new bots and local P2 append below existing teammates when a lower combat seat is reused", () => {
  for (const mode of ["room", "online"])
    for (const kind of ["bot", "local"])
      for (const moderationOnly of [false, true]) {
        const b = boot()
        b.s.mode = mode
        b.s.selfID = 4
        b.room.host = 4
        b.room.players = [
          { ...b.room.players[0], id: 4, member: 10 },
          { ...b.room.players[2], id: 5, member: 20, team: 1 },
        ]
        b.render(b.room, { moderationOnly })
        const original = seatRows(b.container)
        original[1].querySelector("input").value = "UNSAVED EDIT"
        const added = { id: 0, member: 30, name: "NEW " + kind, kind, owner: 4, team: 1, difficulty: "easy" }
        b.room.players.unshift(added)
        const before = snapshot(b.room)
        b.render(b.room, { moderationOnly })
        const rows = seatRows(b.container)
        assert.equal(rows.at(-1).querySelector("input").value, added.name, mode + " " + kind)
        assert.equal(rows[0], original[0])
        assert.equal(rows[1], original[1])
        assert.equal(rows[1].querySelector("input").value, "UNSAVED EDIT")
        assert.deepEqual(b.room, before, "rendering must not reorder the authoritative seat array")
        assert.equal(freeRows(b.container).length, 1, "the open-seat notice remains below all tanks")
      }
})
