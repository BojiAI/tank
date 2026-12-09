"use strict"
// Chromium smoke test with an in-memory mail and game-session service.
const { chromium } = require("playwright")
const { resolve } = require("node:path")
const { readFileSync } = require("node:fs")
const { assetVersion } = require("./web_assets.cjs")
const { webcrypto } = require("node:crypto")
const assert = require("node:assert/strict")
;(async () => {
  const key = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])
  const publicKey = Buffer.from(await webcrypto.subtle.exportKey("spki", key.publicKey)).toString("base64url")
  let callsign = "",
    revoked = false,
    available = true
  const b = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await b.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" })
    const localPlay = page.getByRole("link", { name: "本地游玩", exact: true })
    async function setOffline(offline) {
      available = !offline
      await page.context().setOffline(offline)
    }
    const errors = [],
      rankedRequests = []
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/ranked/")) rankedRequests.push(request.url())
    })
    page.on("pageerror", (e) => {
      console.error(e)
      errors.push(e.message)
    })
    await page.route("https://leqra.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === "/healthz") return route.fulfill({ json: { version: assetVersion } })
      if (path.startsWith("/api/")) {
        const reply = (body) => route.fulfill({ json: body })
        if (!available) return route.abort("internetdisconnected")
        if (path.endsWith("/code/request")) return reply({})
        if (path.endsWith("/code/verify"))
          return reply({ session: "demo-login", account_id: "account-1", callsign })
        if (path.endsWith("/callsign")) {
          callsign = route.request().postDataJSON().callsign
          return reply({ callsign, account_id: "account-1" })
        }
        if (path.endsWith("/game-session")) {
          const payload = Buffer.from(
            JSON.stringify({
              account_id: "account-1",
              callsign,
              game_id: "leqra",
              expires_at: Math.trunc(Date.now() / 1000) + 604800,
            }),
          ).toString("base64url")
          const signature = await webcrypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            key.privateKey,
            Buffer.from(payload),
          )
          return reply({
            kind: "human",
            game_session: "demo-game",
            game_id: "leqra",
            account_id: "account-1",
            display_name: callsign,
            offline_public_key: Buffer.from(await webcrypto.subtle.exportKey("spki", key.publicKey)).toString(
              "base64url",
            ),
            offline_grant: payload + "." + Buffer.from(signature).toString("base64url"),
            game_expires_at: Math.trunc(Date.now() / 1000) + 2000,
          })
        }
        if (path.endsWith("/me")) return reply({ account_id: "account-1", callsign })
        if (path.endsWith("/logout")) {
          revoked = true
          return reply({ ok: true })
        }
        if (path.endsWith("/agent/code"))
          return reply({ registration_code: "demo-code", expires_at: Math.trunc(Date.now() / 1000) + 600 })
        if (path.endsWith("/agent")) return reply({ agent_id: "", display_name: "", keys: [] })
        if (path.endsWith("/leaderboard")) return reply({ entries: [] })
        if (path.endsWith("/record")) return reply({ standing: { tier: 0, stars: 0 }, matches: [] })
        return reply({})
      }
      const file = resolve(__dirname, "../web", "." + (path === "/" ? "/index.html" : path))
      try {
        if (path === "/")
          return route.fulfill({
            contentType: "text/html",
            body: readFileSync(file, "utf8").replace(
              "</head>",
              '<meta name="leqra-offline-key" content="' + publicKey + '"></head>',
            ),
          })
        return await route.fulfill({ path: file })
      } catch {
        return route.abort()
      }
    })
    await page.addInitScript(() => {
      localStorage.setItem("leqra.introTour.v1", "1")
      localStorage.setItem("leqra.infinityOnline", "0")
    })
    page.setDefaultTimeout(8000)
    await page.goto("https://leqra.test/?test#ranked")
    await page.waitForURL((url) => url.hash === "#lobby")
    await page.locator("#bojiRooms").waitFor()
    await page.evaluate(() => (location.hash = "#leaderboard"))
    await page.locator("#bojiRoundList").getByText("暂无回合记录").waitFor()
    assert.equal(new URL(page.url()).hash, "#rounds")
    await page.locator('a[href="#lobby"][data-boji-nav]').click()
    await page.getByRole("button", { name: "创建房间", exact: true }).waitFor()
    await localPlay.click()
    await page.locator("#roomScreen").waitFor()
    assert.equal(await page.evaluate(() => window.leqra.getState().mode), "room")
    await page.locator("#bojiBack").click()
    await localPlay.waitFor()
    await setOffline(true)
    await localPlay.click()
    await page.waitForSelector("#roomScreen", { state: "visible" })
    assert.equal(await page.locator("#matchmakingBtn, #queueDialog, #rankBoardBtn, #bojiRankPlay").count(), 0)
    await page.locator("#startRoomBtn").click()
    await page.locator("#accountDialog[open]").waitFor()
    await setOffline(false)
    await page.fill("#loginEmail", "test@example.test")
    await page.click("#emailCodeBtn")
    await page.fill("#loginCode", "123456")
    await page.click("#verifyLoginForm button")
    await page.fill("#profileName", "Demo")
    await page.click("#profileNameForm button")
    await page.locator("#platformNotice").filter({ hasText: "已保存" }).waitFor()
    await page.click("#ownerAgent > summary")
    await page.click("#agentLocalSetup > summary")
    await page.click("#agentCodeBtn")
    await page.waitForFunction(() => document.querySelector("#agentSecret").value === "demo-code")
    await page.click('[data-close-dialog="accountDialog"]')
    await page.locator("#roomRoster").getByText("Demo (P1)", { exact: true }).waitFor()
    await page.locator("#rosterTools > summary").click()
    await page.click("#addLocalBtn")
    await page.locator("#accountDialog[open]").waitFor()
    assert.match(await page.locator("#accountTitle").textContent(), /P2/)
    await page.click('[data-close-dialog="accountDialog"]')
    await page.locator("#bojiBack").click()
    await page.getByRole("button", { name: "创建房间", exact: true }).waitFor()
    await setOffline(true)
    await localPlay.click()
    await page.evaluate(() => window.leqraPlatform.seats(false, false))
    await page.locator("#startRoomBtn").click()
    await page.waitForFunction(
      () => document.querySelector("#infiniteArena").open || document.querySelector("#roomScreen").hidden,
    )
    await setOffline(false)
    await page.evaluate(() => window.leqraPlatform.logout(0))
    assert.equal(revoked, true)
    await page.waitForFunction(
      () => !window.leqraPlatform.account(0) && !document.querySelector("#infiniteArena").open,
    )
    assert.deepEqual(errors, [])
    assert.deepEqual(rankedRequests, [])
    console.log("browser account / agent / leaderboard / P2 / offline play / logout passed")
  } finally {
    await b.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
