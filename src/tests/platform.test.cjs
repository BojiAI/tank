"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const { webcrypto } = require("node:crypto")
const { readFileSync } = require("node:fs")
const vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")
const { extractDeclaration, extractFunction } = require("./source_helpers.cjs")
const source = readFileSync(assetPath("platform.js"), "utf8")
function storage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  }
}
function client(
  signingKey = "issuer",
  schedule = (action, delay) => setTimeout(action, delay).unref(),
  accessMode = "email",
) {
  const localStorage = storage(),
    sessionStorage = storage(),
    window = new EventTarget()
  const navigator = { onLine: true },
    requests = []
  let dispatch = () => {
    throw Error("Unexpected request")
  }
  vm.runInNewContext(source, {
    document: {
      querySelector: (selector) => ({
        content: selector.includes("leqra-access-mode") ? accessMode : signingKey,
      }),
    },
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    atob,
    AbortSignal,
    setTimeout: schedule,
    clearTimeout,
    window,
    CustomEvent,
    navigator,
    localStorage,
    sessionStorage,
    URLSearchParams,
    async fetch(path, options) {
      const req = {
        path,
        token: options.headers.Authorization,
        body: options.body && JSON.parse(options.body),
      }
      requests.push(req)
      const { status = 200, ...body } = await dispatch(req)
      return { ok: status === 200, status, json: async () => body }
    },
  })
  return {
    api: window.leqraPlatform,
    localStorage,
    sessionStorage,
    window,
    navigator,
    requests,
    serve(handler) {
      dispatch = handler
    },
    seed(seat, data) {
      localStorage.setItem("leqra.platform.seat." + seat, JSON.stringify(data))
    },
  }
}
async function signer() {
  const keys = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])
  const publicKey = Buffer.from(await webcrypto.subtle.exportKey("spki", keys.publicKey)).toString(
    "base64url",
  )
  async function grant(id, name, extra = {}) {
    const payload = Buffer.from(
      JSON.stringify({
        account_id: id,
        callsign: name,
        game_id: "leqra",
        expires_at: Math.floor(Date.now() / 1000) + 604800,
        ...extra,
      }),
    ).toString("base64url")
    const signature = await webcrypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      keys.privateKey,
      Buffer.from(payload),
    )
    return payload + "." + Buffer.from(signature).toString("base64url")
  }
  return { publicKey, grant }
}
const human = (seat) => ({ session: "login-" + seat, account_id: "id-" + seat, callsign: "Pilot " + seat })
test("host login stores only the normal account session and clears the previous game session", async () => {
  const c = client("issuer", undefined, "host-only")
  const key = "test-only-private-key"
  assert.equal(c.api.hostOnly, true)
  assert.equal(client().api.hostOnly, false)
  c.sessionStorage.setItem("leqra.platform.game.0", "old")
  c.serve(({ path, token, body }) => {
    assert.equal(path, "/api/platform/host/login")
    assert.equal(token, undefined)
    assert.deepEqual(body, { key })
    return { ...human(0), key }
  })
  await c.api.loginHost(0, key)
  assert.deepEqual(JSON.parse(c.localStorage.getItem("leqra.platform.seat.0")), human(0))
  assert.equal(c.sessionStorage.getItem("leqra.platform.game.0"), null)
  c.serve(() => ({ status: 401, message: "房主密钥无效。" }))
  await assert.rejects(c.api.loginHost(0, "wrong"), /密钥/)
  assert.equal(c.api.account(0).session, human(0).session)
})
test("guest gameplay is gated per seat, and a second email login cannot duplicate the primary seat", async () => {
  const c = client()
  await assert.rejects(c.api.seats(false, true), (error) => error.seat === 0)
  c.seed(0, human(0))
  await assert.rejects(c.api.seats(true, false), (error) => error.seat === 1)
  c.serve(() => ({ ...human(0), session: "another-login" }))
  await assert.rejects(c.api.verify(1, "lead@example.test", "123456"), /独立|分别/)
  assert.equal(c.api.account(1), null)
  assert.equal(c.api.account(0).session, human(0).session)
})
test("offline play verifies the pinned issuer, game, account, callsign and signed deadline on both seats", async () => {
  const issuer = await signer(),
    c = client(issuer.publicKey),
    wrong = await signer()
  c.navigator.onLine = false
  const first = human(0),
    second = human(1)
  const proof = { ...first, offline_grant: await issuer.grant(first.account_id, first.callsign) }
  c.seed(0, proof)
  c.seed(1, { ...second, offline_grant: await issuer.grant(second.account_id, second.callsign) })
  await c.api.seats(true, false)
  for (const invalid of [
    proof.offline_grant + ".extra",
    proof.offline_grant.replace(/^./, (c) => (c === "Z" ? "X" : "Z")),
    await issuer.grant(second.account_id, first.callsign),
    await issuer.grant(first.account_id, "Renamed"),
    await issuer.grant(first.account_id, first.callsign, { game_id: "another" }),
    await issuer.grant(first.account_id, first.callsign, { expires_at: Math.floor(Date.now() / 1000) }),
    await wrong.grant(first.account_id, first.callsign),
  ]) {
    c.seed(1, { ...first, account_id: second.account_id, callsign: second.callsign, offline_grant: invalid })
    assert.equal(await c.api.verifyGrant({ ...first, offline_grant: invalid }, issuer.publicKey), false)
    await assert.rejects(c.api.seats(true, false), /授权/)
  }
  assert.deepEqual(c.requests, [])
})
test("offline grant fallback honors reachable revocation and ignores locally substituted issuers", async () => {
  const issuer = await signer(),
    wrong = await signer(),
    c = client(issuer.publicKey),
    pilot = human(0)
  const valid = { ...pilot, offline_grant: await issuer.grant(pilot.account_id, pilot.callsign) }
  c.seed(0, valid)
  c.serve(() => {
    throw Error("Disconnected")
  })
  await c.api.seats(false, false)
  c.serve(() => ({ status: 503 }))
  await c.api.seats(false, false)
  c.serve(() => ({ status: 403, message: "denied" }))
  await assert.rejects(c.api.seats(false, false), /denied/)
  c.serve(() => ({ status: 401, message: "revoked" }))
  await assert.rejects(c.api.seats(false, false), /revoked/)
  assert.equal(c.api.account(0), null)
  c.navigator.onLine = false
  c.localStorage.setItem("leqra.platform.offlinePublicKey", wrong.publicKey)
  c.seed(0, {
    ...pilot,
    offline_public_key: wrong.publicKey,
    offline_grant: await wrong.grant(pilot.account_id, pilot.callsign),
  })
  await assert.rejects(c.api.seats(false, false), /授权/)
})
test("local admission schedules revalidation at each pilot’s signed expiry", async () => {
  const issuer = await signer(),
    callbacks = []
  const c = client(issuer.publicKey, (run, delay) => {
    callbacks.push({ run, delay })
    return 0
  })
  c.navigator.onLine = false
  const deadline = Math.ceil(Date.now() / 1000) + 60
  for (const seat of [0, 1]) {
    const user = human(seat)
    c.seed(seat, {
      ...user,
      offline_grant: await issuer.grant(user.account_id, user.callsign, { expires_at: deadline + 60 * seat }),
    })
  }
  const events = []
  c.window.addEventListener("leqra-grant-expired", (event) => events.push(event.detail.seat))
  await c.api.seats(true, false)
  assert.equal(callbacks.length, 2)
  for (const time of [60000, 120000]) assert.ok(callbacks.some(({ delay }) => Math.abs(time - delay) < 2000))
  c.seed(1, { ...human(1), session: "replacement" })
  for (const { run } of callbacks) run()
  assert.deepEqual(events, [0])
})
test("game exchange coalesces concurrent opens, preserves the ranked driver on resume, and logout revokes only its seat", async () => {
  const issuer = await signer(),
    c = client(issuer.publicKey)
  c.seed(0, human(0))
  c.seed(1, human(1))
  c.serve(async ({ path, token, body }) => {
    if (path.endsWith("/logout")) {
      assert.equal(token, "Bearer login-1")
      return {}
    }
    const i = token === "Bearer login-0" ? 0 : 1,
      pilot = human(i)
    assert.equal(path, "/api/platform/game-session")
    assert.deepEqual(body, { game_id: "leqra" })
    return {
      game_id: "leqra",
      kind: "human",
      account_id: pilot.account_id,
      display_name: pilot.callsign,
      game_session: "game-" + i,
      game_expires_at: Math.floor(Date.now() / 1000) + 1000,
      offline_grant: await issuer.grant(pilot.account_id, pilot.callsign),
      offline_public_key: issuer.publicKey,
    }
  })
  const [solo, paired] = await Promise.all([c.api.seats(false, true), c.api.seats(true, true)])
  assert.deepEqual({ ...solo }, { game_session: "game-0" })
  assert.deepEqual({ ...paired }, { game_session: "game-0", local_game_session: "game-1" })
  assert.deepEqual({ ...(await c.api.seats(true, true)) }, { ...paired })
  assert.equal(c.requests.length, 2)
  await c.api.logout(1)
  assert.equal(c.api.account(1), null)
  assert.equal(c.sessionStorage.getItem("leqra.platform.game.1"), null)
  assert.equal(c.api.cachedGame(0), "game-0")
  assert.ok(c.api.account(0).offline_grant)
})
test("a late exchange or 401 cannot restore or clear a newly selected platform identity", async () => {
  const c = client(),
    first = human(0)
  c.seed(0, first)
  let reply
  c.serve(
    () =>
      new Promise((resolve) => {
        reply = resolve
      }),
  )
  const denied = c.api.request(0, "me")
  const replacement = { ...human(1), session: "new" }
  c.seed(0, replacement)
  reply({ status: 401, message: "expired" })
  await assert.rejects(denied)
  assert.equal(c.api.account(0).session, "new")
  const late = c.api.exchange(0)
  c.seed(0, first)
  reply({ game_session: "late" })
  await assert.rejects(late, /已经变更/)
  assert.equal(c.api.account(0).session, first.session)
  assert.equal(c.api.cachedGame(0), "")
})
test("room-only play ignores queue actions and old invitations without opening a dialog", () => {
  const packets = []
  const context = vm.createContext({
    $: () => null,
    sendOnline: (packet) => packets.push(JSON.parse(JSON.stringify(packet))),
  })
  const game = readFileSync(assetPath("game.js"), "utf8")
  vm.runInContext(extractDeclaration(game, "MATCHMAKING_ENABLED"), context)
  for (const name of [
    "initMatchmaking",
    "openMatchmaking",
    "beginMatchmaking",
    "enterQueue",
    "matchmakingPacket",
    "renderMatchmaking",
    "requestQueueRematch",
  ])
    vm.runInContext(extractFunction(game, name), context)
  context.initMatchmaking()
  context.openMatchmaking()
  context.beginMatchmaking()
  context.enterQueue("ranked-human")
  context.enterQueue("elimination-1")
  context.matchmakingPacket({ type: "queue_status", queue: { stage: "confirming" } })
  context.renderMatchmaking()
  context.requestQueueRematch()
  assert.deepEqual(packets, [])
})

test("avatar images accept only public same-origin paths belonging to the displayed Agent", () => {
  const context = vm.createContext({ document: { createElement: () => ({}) } })
  const ui = readFileSync(assetPath("platform-ui.js"), "utf8")
  vm.runInContext(extractFunction(ui, "avatarImage"), context)
  const id = "a_" + "x".repeat(22)
  const path = "/api/platform/agent/avatar/" + id + "/" + "a".repeat(64)
  assert.equal(context.avatarImage(path, id).src, path)
  assert.equal(context.avatarImage(path, "another-id"), null)
  for (const value of [undefined, "", "https://other.test" + path, path + "?v=1", path + "/.."]) {
    assert.equal(context.avatarImage(value), null)
  }
})

test("refreshing an offline grant after a callsign change keeps the ranked driver session for reconnect", async () => {
  const c = client(),
    user = human(0)
  c.seed(0, user)
  c.sessionStorage.setItem(
    "leqra.platform.game.0",
    JSON.stringify({
      ...user,
      game_session: "locked-driver",
      game_expires_at: Math.floor(Date.now() / 1000) + 86400,
    }),
  )
  c.serve(({ path }) =>
    path.endsWith("callsign")
      ? { callsign: "Renamed", account_id: user.account_id }
      : {
          kind: "human",
          game_id: "leqra",
          account_id: user.account_id,
          display_name: "Renamed",
          offline_grant: "renewed",
          offline_public_key: "issuer",
          game_session: "new-driver",
          game_expires_at: Math.floor(Date.now() / 1000) + 86400,
        },
  )
  await c.api.setCallsign(0, "Renamed")
  assert.equal(await c.api.exchange(0), "locked-driver")
  assert.equal(c.api.cachedGame(0), "locked-driver")
  assert.equal(c.api.account(0).callsign, "Renamed")
})
