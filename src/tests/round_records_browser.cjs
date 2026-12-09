// ci/with-native-fixture.sh node src/tests/round_records_browser.cjs
// Chromium persists two offline players, loses a successful acknowledgement,
// then reloads and syncs both seats against the real Go API.
const assert = require("node:assert/strict")
const { chromium } = require("playwright")

async function main() {
  const origin = process.env.LEQRA_NATIVE_FIXTURE_URL
  assert(origin, "Run through ci/with-native-fixture.sh")
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  })
  try {
    const ctx = await browser.newContext()
    let page = await ctx.newPage()
    await page.goto(origin + "/?test")
    for (const seat of [0, 1]) {
      await page.evaluate(async (seat) => {
        const email = "round" + seat + "@example.test"
        const platform = window.leqraPlatform
        await platform.requestCode(email)
        const inbox = await fetch("/_fixture/mailbox", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        })
        await platform.verify(seat, email, (await inbox.json()).code)
        await platform.setCallsign(seat, "Round " + seat)
        await platform.exchange(seat)
      }, seat)
    }
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    const createRoom = page.getByRole("button", { name: "创建房间", exact: true })
    const joinRoom = page.getByRole("button", { name: "加入房间", exact: true })
    const offlinePlay = page.getByRole("link", { name: "本地游玩", exact: true })
    const directory = page.getByRole("link", { name: "浏览公开房间", exact: true })
    await ctx.setOffline(true)
    await offlinePlay.waitFor()
    assert.equal(await createRoom.isVisible(), false)
    assert.equal(await joinRoom.isVisible(), false)
    assert.equal(await directory.isVisible(), false)
    assert.equal(await page.locator("#bojiRooms").isVisible(), false)
    await ctx.setOffline(false)
    await createRoom.waitFor()
    await joinRoom.waitFor()
    await directory.waitFor()
    await page.locator("#bojiRooms").waitFor()
    assert.equal(await offlinePlay.isVisible(), true)
    await ctx.setOffline(true)
    await page.reload()
    await offlinePlay.waitFor()
    assert.equal(await createRoom.isVisible(), false)
    await offlinePlay.click()
    await page.locator("#rosterTools > summary").click()
    await page.locator("#addLocalBtn").click()
    await page.locator("#roomRoster").getByText("Round 1 (P2)", { exact: true }).waitFor()
    await page.locator("#startRoomBtn").click()
    await page.waitForFunction(() => ["countdown", "playing"].includes(window.leqra.getState().phase))
    await page.evaluate(() => {
      const game = window.__test
      const [p1, p2] = game.tanks.filter((tank) => tank.human).sort((a, b) => a.localIndex - b.localIndex)
      game.setPhase("playing")
      p1.invulnerable = 0
      game.hurt(p1, { owner: p1.id, kind: "shell" })
      game.finishRound(p2.id)
    })
    await page.locator("#sidebarDetailsBtn").click()
    const roomRows = page.locator("#roomStandingRows tr")
    await roomRows.first().filter({ hasText: "Round 1 (P2)" }).waitFor()
    assert.match(await roomRows.nth(1).innerText(), /其中自毁 1/)
    // Exercise the same ranking window as a long stream with departed pilots.
    await page.evaluate(() => {
      const roomKey = {},
        board = window.bojiRoomStandings
      const everyone = Array.from({ length: 115 }, (_, i) => ({
        rank: i + 1,
        member: i + 1,
        name: "车手 " + (i + 1),
        kind: "guestAgent",
        wins: 115 - i,
        losses: 0,
        draws: 0,
        eliminations: 2,
        deaths: 1,
        selfDestructs: 1,
      }))
      board.render(
        roomKey,
        everyone.slice(0, 100),
        everyone.length,
        (row) => ({ label: row.name }),
        (offset) => {
          queueMicrotask(() =>
            board.receive({ offset, total: everyone.length, entries: everyone.slice(offset) }),
          )
          return true
        },
      )
    })
    for (let pageIndex = 0; pageIndex < 9; pageIndex++) await page.locator("#roomStandingMore").click()
    await roomRows.last().getByText("车手 115", { exact: true }).waitFor()
    assert.equal(await page.locator("#roomStandingMore").isDisabled(), true)
    assert.equal(await roomRows.first().locator("td").first().textContent(), "109")
    await page.locator('[data-close-dialog="sidebarDialog"]').click()
    await page.reload()
    await page.evaluate(() => {
      const pilots = [
        { id: 0, team: 1 },
        { id: 1, team: 2 },
      ]
      for (const [seat, tank] of pilots.entries())
        tank.statsRow = {
          participant: { member: seat + 1, name: "Round " + seat, kind: seat ? "local" : "human" },
          eliminations: 2,
          deaths: 2,
          selfDestructs: 0,
          teamKills: 0,
        }
      const room = { roomStandings: [] }
      window.bojiRounds.beginFixed(pilots)
      pilots[1].statsRow.eliminations++
      pilots[0].statsRow.deaths++
      window.bojiRounds.fixed("elimination", pilots, pilots[1], "", room)
      if (room.roomStandings[0].name !== "Round 1" || room.roomStandings[1].deaths !== 1)
        throw Error("wrong offline room standings")
      window.bojiRounds.beginFixed(pilots)
      window.bojiRounds.fixed("ctf", pilots, null)
      const world = {
        controllers: pilots,
        rules: { teamMode: "teams", friendlyFire: true },
      }
      window.bojiRounds.infinityKill(world, 0, 1, 1, 1)
      window.bojiRounds.infinityKill(world, 0, 1, 1, 2)
      window.bojiRounds.infinityKill(world, 1, 0, 2, 1)
      window.bojiRounds.finishInfinityStep(world)
    })
    async function outboxCount() {
      return page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const request = indexedDB.open("boji-round-records")
            request.onsuccess = () => {
              const db = request.result
              const count = db.transaction("pending").objectStore("pending").count()
              count.onsuccess = () => {
                db.close()
                resolve(count.result)
              }
              count.onerror = () => reject(count.error)
            }
            request.onerror = () => reject(request.error)
          }),
      )
    }
    async function waitFor(check, expected) {
      const deadline = Date.now() + 10000
      while (Date.now() < deadline) {
        if ((await check()) === expected) return
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      assert.equal(await check(), expected)
    }
    await waitFor(outboxCount, 10)
    await page.close()
    await ctx.setOffline(false)
    let lostAck = false
    await ctx.route("**/api/rounds/local", async (route) => {
      if (!lostAck) {
        lostAck = true
        assert.equal((await route.fetch()).status(), 200)
        await route.abort()
        return
      }
      await route.continue()
    })
    page = await ctx.newPage()
    await page.goto(origin)
    await waitFor(outboxCount, 0)
    assert.equal(lostAck, true)
    const rows = await page.evaluate(
      async () => (await (await fetch("/api/rounds/leaderboard?source=local")).json()).entries,
    )
    assert.deepEqual(
      rows.map((row) => [row.name, row.wins, row.losses, row.draws, row.localRounds]),
      [
        ["Round 1", 2, 0, 2, 4],
        ["Round 0", 0, 2, 2, 4],
      ],
    )
    assert.deepEqual(
      rows.map((r) => [
        r.combatRounds,
        r.combat.eliminations,
        r.combat.deaths,
        r.combat.selfDestructs,
        r.combat.teamKills,
      ]),
      [
        [4, 2, 1, 0, 1],
        [4, 1, 4, 1, 0],
      ],
    )
    const online = await page.evaluate(
      async () => (await (await fetch("/api/rounds/leaderboard?source=online")).json()).entries,
    )
    assert.deepEqual(online, [])
    console.log(
      "Two offline accounts survived close/reopen, a lost acknowledgement, and independent local-only settlement.",
    )
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
