// Local games submit only the signed-in pilot's results. The outbox keeps the
// account ID with each event, never a credential. Concurrent tab retries use
// the same receipt on the server and remove only acknowledged events.
;(() => {
  let database,
    syncing,
    requested = false,
    retry = 0,
    delay = 2000
  function open() {
    if (!database) {
      database = new Promise((resolve, reject) => {
        const r = indexedDB.open("boji-round-records", 1)
        r.onupgradeneeded = () =>
          r.result.createObjectStore("pending", { keyPath: "id" }).createIndex("owner", "owner")
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
      }).catch((error) => {
        database = null
        throw error
      })
    }
    return database
  }
  async function transaction(mode, operation) {
    const db = await open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction("pending", mode)
      const request = operation(tx.objectStore("pending"))
      tx.oncomplete = () => resolve(request?.result)
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
  }
  async function flush() {
    for (const seat of [0, 1]) {
      const account = window.leqraPlatform?.account(seat)
      if (!account?.session || !account.callsign) continue
      while (window.leqraPlatform.account(seat)?.session === account.session) {
        const rows = await transaction("readonly", (s) => s.index("owner").getAll(account.account_id, 100))
        if (!rows.length) break
        const response = await fetch("/api/rounds/local", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + account.session,
          },
          body: JSON.stringify({
            events: rows.map(({ id, mode, result, combat }) => ({ id, mode, result, combat })),
          }),
          signal: AbortSignal.timeout(10000),
        })
        if (response.status === 401 || response.status === 403) break
        if (!response.ok || (await response.json()).accepted !== rows.length) throw Error("战绩尚待同步")
        await transaction("readwrite", (s) => {
          for (const row of rows) s.delete(row.id)
        })
      }
    }
  }
  function sync() {
    if (!navigator.onLine || !globalThis.indexedDB) return
    if (syncing) {
      requested = true
      return
    }
    clearTimeout(retry)
    requested = false
    syncing = flush()
      .then(() => {
        delay = 2000
      })
      .catch(() => {
        retry = setTimeout(sync, delay)
        delay = Math.min(delay * 2, 60000)
      })
      .finally(() => {
        syncing = null
        if (requested) sync()
      })
  }
  function record(owner, mode, result, combat) {
    if (!owner) return
    if (!globalThis.indexedDB) {
      window.dispatchEvent(new CustomEvent("boji-round-storage-error"))
      return
    }
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
    transaction("readwrite", (s) => s.put({ id, owner, mode, result, combat }))
      .then(sync)
      .catch(() => {
        window.dispatchEvent(new CustomEvent("boji-round-storage-error"))
      })
  }
  const combatFields = ["eliminations", "deaths", "selfDestructs", "teamKills"]
  const perRoundStart = new Map()
  function combatTotals(stats) {
    return Object.fromEntries(combatFields.map((key) => [key, stats?.[key] || 0]))
  }
  // Match reports span several rounds. Snapshot their counters at the start of
  // each scoring unit, including a retried Survival wave on its restored ledger.
  function beginFixed(tanks) {
    perRoundStart.clear()
    for (const tank of tanks) {
      const player = tank.statsRow?.participant
      if (!player || player.kind === "bot") continue
      const seat = player.kind === "local" ? 1 : 0
      perRoundStart.set(tank.statsRow, {
        counters: combatTotals(tank.statsRow),
        owner: window.leqraPlatform?.account(seat)?.account_id,
      })
    }
  }
  function fixedCombat(row) {
    if (!row) return
    const before = perRoundStart.get(row)?.counters
    return Object.fromEntries(combatFields.map((key) => [key, (row[key] || 0) - (before?.[key] || 0)]))
  }
  function addToRoom(room, player, result, combat) {
    if (!room || !player || player.kind === "bot") return
    const rows = (room.roomStandings ||= [])
    let row = rows.find((entry) => entry.member === player.member)
    if (!row) {
      row = { member: player.member, kind: player.kind, wins: 0, losses: 0, draws: 0, ...combatTotals() }
      rows.push(row)
    }
    row.name = player.name
    if (result === "win") row.wins++
    if (result === "loss") row.losses++
    if (result === "draw") row.draws++
    if (combat) for (const key of combatFields) row[key] += combat[key] || 0
  }
  function publishRoom(room) {
    if (!room?.roomStandings) return
    room.roomStandings.sort(
      (a, b) =>
        b.wins - a.wins ||
        b.draws - a.draws ||
        a.losses - b.losses ||
        b.eliminations - a.eliminations ||
        a.member - b.member,
    )
    window.dispatchEvent(new Event("boji-room-standings"))
  }
  function fixed(mode, ownedTanks, winner, squadResult = "", room) {
    const outcome = (tank) => {
      const won = winner && (tank.id === winner.id || (winner.team > 0 && tank.team === winner.team))
      return squadResult || (!winner ? "draw" : won ? "win" : "loss")
    }
    const active = new Set()
    ownedTanks.forEach((tank, seat) => {
      if (!tank) return
      const result = outcome(tank),
        combat = fixedCombat(tank.statsRow),
        initial = perRoundStart.get(tank.statsRow)
      active.add(tank.statsRow)
      record(initial ? initial.owner : window.leqraPlatform?.account(seat)?.account_id, mode, result, combat)
      addToRoom(room, tank.statsRow?.participant, result, combat)
    })
    // A pilot who vacated their seat keeps earned combat, without a round result.
    for (const [row, start] of perRoundStart) {
      if (active.has(row)) continue
      const combat = fixedCombat(row)
      if (!combatFields.some((key) => combat[key] > 0)) continue
      record(start.owner, mode, undefined, combat)
      addToRoom(room, row.participant, undefined, combat)
    }
    perRoundStart.clear()
    publishRoom(room)
  }
  function infinityKill(world, victim, killer, victimTeam, killerTeam) {
    if (world.online || !world.controllers?.some((p) => p.id === victim || p.id === killer)) return
    const friendly =
      world.rules?.teamMode === "teams" && victim !== killer && victimTeam > 0 && victimTeam === killerTeam
    ;(world.roundEncounters ||= []).push({ victim, killer, friendly })
  }
  function finishInfinityStep(world) {
    if (world.online) return
    const kills = world.roundEncounters
    if (!kills?.length && (!world.result || world.roundResultRecorded)) return
    const targeted = world.rules?.infinityTarget > 0
    const add = (seat, result, combat) => {
      record(window.leqraPlatform?.account(seat)?.account_id, "infinity", result, combat)
      addToRoom(world.localStandingsRoom, world.localStandingsPilots?.[seat], result, combat)
    }
    while (kills?.length) {
      const { victim, killer, friendly } = kills.pop()
      const reciprocal =
        !friendly && victim !== killer
          ? kills.findIndex((k) => !k.friendly && k.killer === victim && k.victim === killer)
          : -1
      if (reciprocal >= 0) kills.splice(reciprocal, 1)
      world.controllers.forEach((p, seat) => {
        if (p.id !== victim && p.id !== killer) return
        const combat = combatTotals()
        if (p.id === victim || reciprocal >= 0) combat.deaths++
        if (victim === killer) combat.selfDestructs++
        else if (p.id === killer || reciprocal >= 0) combat[friendly ? "teamKills" : "eliminations"]++
        const result =
          targeted || friendly ? undefined : reciprocal >= 0 ? "draw" : p.id === victim ? "loss" : "win"
        add(seat, result, combat)
      })
    }
    if (world.result && !world.roundResultRecorded) {
      world.roundResultRecorded = true
      world.controllers.forEach((p, seat) => {
        const tank = world.tanks.find((t) => t.id === p.id)
        const won = world.result.team ? tank?.team === world.result.team : world.result.id === p.id
        add(seat, won ? "win" : "loss", combatTotals())
      })
    }
    publishRoom(world.localStandingsRoom)
  }
  window.bojiRounds = Object.freeze({
    beginFixed,
    fixed,
    infinityKill,
    finishInfinityStep,
    sync,
    async discard(owner) {
      if (!owner || !globalThis.indexedDB) return
      await transaction("readwrite", (store) => {
        const request = store.index("owner").openCursor(owner)
        request.onsuccess = () => {
          const cursor = request.result
          if (cursor) {
            cursor.delete()
            cursor.continue()
          }
        }
      })
    },
  })
  window.addEventListener("online", sync)
  window.addEventListener("leqra-account", sync)
  window.addEventListener("pageshow", sync)
})()
