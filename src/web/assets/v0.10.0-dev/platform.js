"use strict"
;(() => {
  const game = "leqra"
  const seatKey = (seat) => "leqra.platform.seat." + seat
  const gameKey = (seat) => "leqra.platform.game." + seat
  const signingKey = document.querySelector('meta[name="leqra-offline-key"]')?.content || ""
  const exchanges = new Map()
  const expiryTimers = new Map()
  function read(storage, key) {
    try {
      return JSON.parse(storage.getItem(key))
    } catch {
      return null
    }
  }
  function account(seat) {
    try {
      const record = read(localStorage, seatKey(seat))
      return record?.session && record.account_id ? record : null
    } catch {
      return null
    }
  }
  function save(seat, record) {
    const other = account(1 - seat)
    if (other?.account_id === record.account_id) throw Error("P1 和 P2 必须分别登录自己的账号。")
    localStorage.setItem(seatKey(seat), JSON.stringify(record))
  }
  function changed(seat, sessionChanged = true, external = false) {
    window.dispatchEvent(new CustomEvent("leqra-account", { detail: { seat, sessionChanged, external } }))
  }
  function clear(seat, expected) {
    if (account(seat)?.session !== expected) return
    localStorage.removeItem(seatKey(seat))
    sessionStorage.removeItem(gameKey(seat))
    changed(seat)
  }
  async function json(path, body, token) {
    const response = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    }).catch(() => {
      throw Object.assign(Error("无法连接账号服务器，请检查网络。"), { network: true })
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok)
      throw Object.assign(Error(data.message || "服务器暂时无法处理请求。"), { status: response.status })
    return data
  }
  function required(seat) {
    const current = account(seat)
    if (!current) throw Object.assign(Error("请先登录 P" + (seat + 1) + " 的账号。"), { seat })
    return current
  }
  async function request(seat, path, body) {
    const current = required(seat)
    try {
      const data = await json("/api/platform/" + path, body, current.session)
      if (account(seat)?.session !== current.session) throw Error("账号已经变更，请重试。")
      return data
    } catch (error) {
      if (error.status === 401) {
        clear(seat, current.session)
        error.seat = seat
      }
      throw error
    }
  }
  async function login(seat, path, credentials) {
    const before = account(seat)?.session
    const data = await json(path, credentials)
    if (account(seat)?.session !== before) throw Error("账号已经变更，请重试。")
    if (!data.session || !data.account_id) throw Error("登录响应不完整，请重试。")
    save(seat, { session: data.session, account_id: data.account_id, callsign: data.callsign || "" })
    sessionStorage.removeItem(gameKey(seat))
    changed(seat)
  }
  async function setCallsign(seat, callsign) {
    const current = required(seat)
    if (callsign === current.callsign) return
    const data = await request(seat, "callsign", { callsign })
    save(seat, { session: current.session, account_id: current.account_id, callsign: data.callsign })
    changed(seat, false)
  }
  function decoded(text) {
    if (!text || !/^[A-Za-z0-9_-]+$/.test(text)) throw Error("离线授权格式无效。")
    return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))
  }
  function grantClaims(grant) {
    return JSON.parse(new TextDecoder().decode(decoded(grant.split(".")[0])))
  }
  function scheduleExpiry(seat, current) {
    clearTimeout(expiryTimers.get(seat))
    const deadline = grantClaims(current.offline_grant).expires_at * 1000
    if (!Number.isSafeInteger(deadline) || deadline <= Date.now())
      throw Error("本地游玩授权已到期，请联网续期。")
    expiryTimers.set(
      seat,
      setTimeout(
        () => {
          expiryTimers.delete(seat)
          if (account(seat)?.session === current.session)
            window.dispatchEvent(new CustomEvent("leqra-grant-expired", { detail: { seat } }))
        },
        Math.min(deadline - Date.now(), 2147483647),
      ),
    )
  }
  async function verifyGrant(current, publicKey, now = Date.now()) {
    if (!globalThis.crypto?.subtle || !publicKey || !current.offline_grant) return false
    try {
      const parts = current.offline_grant.split(".")
      if (parts.length !== 2) return false
      const key = await crypto.subtle.importKey(
        "spki",
        decoded(publicKey),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      )
      if (
        !(await crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          decoded(parts[1]),
          new TextEncoder().encode(parts[0]),
        ))
      )
        return false
      const claims = grantClaims(current.offline_grant)
      return (
        claims.account_id === current.account_id &&
        claims.callsign === current.callsign &&
        claims.game_id === game &&
        Number.isSafeInteger(claims.expires_at) &&
        now < claims.expires_at * 1000
      )
    } catch {
      return false
    }
  }
  function cachedGame(seat) {
    const current = account(seat),
      entry = read(sessionStorage, gameKey(seat))
    return current &&
      entry?.account_id === current.account_id &&
      entry.session === current.session &&
      entry.game_expires_at * 1000 > Date.now()
      ? entry.game_session
      : ""
  }
  async function exchange(seat) {
    const current = required(seat)
    if (!current.callsign) throw Object.assign(Error("请先设置 P" + (seat + 1) + " 的游戏昵称。"), { seat })
    const prior = exchanges.get(seat)
    if (prior?.session === current.session && prior.name === current.callsign) return prior.promise
    const promise = (async () => {
      const data = await request(seat, "game-session", { game_id: game })
      if (
        data.game_id !== game ||
        data.kind !== "human" ||
        data.account_id !== current.account_id ||
        !data.game_session ||
        !signingKey ||
        data.offline_public_key !== signingKey ||
        !data.offline_grant
      )
        throw Error("服务器未确认参赛身份。")
      if (account(seat)?.callsign !== current.callsign || account(seat)?.session !== current.session)
        throw Error("账号已经变更，请重试。")
      const next = { ...current, callsign: data.display_name, offline_grant: data.offline_grant }
      save(seat, next)
      const driver = cachedGame(seat)
      if (!driver)
        sessionStorage.setItem(
          gameKey(seat),
          JSON.stringify({
            session: current.session,
            account_id: current.account_id,
            game_session: data.game_session,
            game_expires_at: data.game_expires_at,
          }),
        )
      if (data.display_name !== current.callsign) changed(seat, false)
      return driver || data.game_session
    })()
    exchanges.set(seat, { session: current.session, name: current.callsign, promise })
    try {
      return await promise
    } finally {
      if (exchanges.get(seat)?.promise === promise) exchanges.delete(seat)
    }
  }
  async function authorize(seat, online) {
    const current = required(seat)
    if (!current.callsign) throw Object.assign(Error("请先设置 P" + (seat + 1) + " 的游戏昵称。"), { seat })
    if (online) return cachedGame(seat) || exchange(seat)
    const granted = await verifyGrant(current, signingKey)
    if (account(seat)?.session !== current.session) throw Error("本地账号已经变更。")
    if (!navigator.onLine) {
      if (granted) return scheduleExpiry(seat, current)
      throw Error("本地游玩授权无效或已到期，请联网续期。")
    }
    // A reachable platform can revoke the login even while its separately
    // signed offline grant is still valid.
    if (granted) {
      try {
        const actual = await request(seat, "me")
        if (actual.account_id !== current.account_id) throw Error("服务器未确认参赛身份。")
        if (actual.callsign === current.callsign) return scheduleExpiry(seat, current)
      } catch (error) {
        if (error.network || [502, 503, 504].includes(error.status)) return scheduleExpiry(seat, current)
        throw error
      }
    }
    await exchange(seat)
    scheduleExpiry(seat, required(seat))
  }
  async function seats(paired, online) {
    const ids = [required(0), ...(paired ? [required(1)] : [])]
    if (paired && ids[0].account_id === ids[1].account_id) throw Error("P1 和 P2 需要独立账号。")
    const tokens = await Promise.all(ids.map((_, seat) => authorize(seat, online)))
    if (ids.some((entry, seat) => account(seat)?.session !== entry.session)) throw Error("本地账号已经变更。")
    return online ? { game_session: tokens[0], ...(paired ? { local_game_session: tokens[1] } : {}) } : {}
  }
  async function logout(seat) {
    const current = required(seat)
    try {
      await request(seat, "logout", {})
    } catch (error) {
      if (error.status !== 401) throw error
    }
    clear(seat, current.session)
  }
  function invalidateGame(seat, rejected) {
    if (cachedGame(seat) === rejected) sessionStorage.removeItem(gameKey(seat))
  }
  function storageChange(event) {
    if (event.key === null) return "session"
    try {
      const before = JSON.parse(event.oldValue),
        after = JSON.parse(event.newValue)
      if (before?.session !== after?.session) return "session"
      return before?.callsign !== after?.callsign ? "name" : ""
    } catch {
      return "session"
    }
  }
  window.addEventListener("storage", (event) => {
    for (const seat of [0, 1]) {
      if (event.key !== null && event.key !== seatKey(seat)) continue
      const change = storageChange(event)
      if (!change) continue
      if (change === "session") sessionStorage.removeItem(gameKey(seat))
      changed(seat, change === "session", true)
    }
  })
  // Refresh a stale grant when connectivity returns. Keep the current game
  // token for an active driver until that token itself expires.
  window.addEventListener("online", () => {
    for (const seat of [0, 1]) {
      if (account(seat)?.callsign && !cachedGame(seat)) exchange(seat).catch(() => {})
    }
  })
  window.leqraPlatform = Object.freeze({
    hostOnly: document.querySelector('meta[name="leqra-access-mode"]')?.content === "host-only",
    account,
    request,
    async remoteAgentKey(grant) {
      const raw = crypto.getRandomValues(new Uint8Array(32))
      const key = btoa(String.fromCharCode(...raw))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "")
      const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))
      const key_digest = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
      const redeem = () => json("/api/platform/agent/remote/exchange", { code: grant, key_digest })
      try {
        await redeem()
      } catch (error) {
        if (!error.network) throw error
        await redeem()
      }
      return key
    },
    verify: (seat, email, code) => login(seat, "/api/platform/code/verify", { email, code }),
    loginHost: (seat, key) => login(seat, "/api/platform/host/login", { key }),
    setCallsign,
    exchange,
    cachedGame,
    invalidateGame,
    deletion: (confirmed, body, token) =>
      json("/api/platform/account/" + (confirmed ? "delete" : "deletion-code"), body, token),
    forgetDeleted(id) {
      for (const seat of [0, 1]) {
        const current = account(seat)
        if (current && current.account_id === id) clear(seat, current.session)
      }
    },
    seats,
    logout,
    verifyGrant,
    requestCode: (email) => json("/api/platform/code/request", { email }),
    leaderboard: (category, offset = 0) =>
      json("/api/ranked/leaderboard?" + new URLSearchParams({ game_id: game, category, offset })),
    record: (category, participant_id) =>
      json("/api/ranked/record?" + new URLSearchParams({ game_id: game, category, participant_id })),
  })
})()
