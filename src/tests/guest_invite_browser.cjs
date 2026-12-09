// Run with ci/with-native-fixture.sh. Guests start without an account.
const assert = require("node:assert/strict")
const { spawn } = require("node:child_process")
const { once } = require("node:events")
const fs = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const { chromium } = require("playwright")

async function main() {
  const origin = process.env.LEQRA_NATIVE_FIXTURE_URL
  assert.match(origin || "", /^http:\/\/127\.0\.0\.1:\d+$/)
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "boji-stream-viewer-"))
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  let viewer
  try {
    const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] })
    const host = await context.newPage()
    const errors = []
    host.on("pageerror", (err) => errors.push(err.message))
    await host.goto(origin)
    await host.evaluate(async () => {
      const platform = window.leqraPlatform
      const email = "streamhost@example.test"
      await platform.requestCode(email)
      const response = await fetch("/_fixture/mailbox", { method: "POST", body: JSON.stringify({ email }) })
      await platform.verify(0, email, (await response.json()).code)
      await platform.setCallsign(0, "StreamHost")
    })
    await host.getByRole("button", { name: "创建房间", exact: true }).click()
    await host.locator("#roomSettingsBtn").click()
    await host.locator("#onlineRoomCode").fill('--直播间 "青鸟"')
    await host.locator("#onlineRoomCode").press("Enter")
    await host.waitForFunction(() => window.leqra.getState().room?.code === '--直播间 "青鸟"')
    await host.locator("#roomRulesBtn").click()
    await host.locator("#rule-timeLimit").fill("30")
    await host.locator("#applyRulesBtn").click()
    await host.waitForFunction(() => window.leqra.getState().room?.rules.timeLimit === 30)
    await host.locator('[data-close-dialog="roomSettings"]').click()
    await host.getByRole("button", { name: "Agent 邀请", exact: true }).click()
    const invitationDialog = host.getByRole("dialog", { name: "Agent 邀请" })
    await invitationDialog.waitFor()
    assert.match(await invitationDialog.innerText(), /已绑定的 Agent 以自己的身份计分，游客使用归档脚本参赛时按脚本累计战绩/)
    await host.locator("#copyGuestInviteBtn").click()
    await host.waitForFunction(() =>
      document.querySelector("#guestInviteNotice")?.textContent.includes("已复制"),
    )
    const instruction = await host.evaluate(() => navigator.clipboard.readText())
    assert.match(instruction, /\/mcp(?![\w/])/)
    assert.match(instruction, /\bjoin_room\b/)
    assert.ok(!instruction.includes("{{BOJI_ORIGIN}}"))
    assert.ok(instruction.includes(origin + "/agent/guest"))
    const { room_code: room, invite_token: invitation } = JSON.parse(
      instruction.slice(instruction.indexOf("参数：") + "参数：".length),
    )
    assert.match(invitation, /^[A-Za-z0-9_-]+$/)
    assert.equal(room, await host.evaluate(() => window.leqra.getState().room.code))
    const browserInvite = new URL(origin + "/agent/play")
    browserInvite.hash = new URLSearchParams({ room, invite: invitation }).toString()
    assert.equal(await invitationDialog.locator("#copyGuestPlayerLink").isHidden(), true)
    await host.locator('[data-close-dialog="guestInviteDialog"]').click()
    await host.locator("#roomSettingsBtn").click()
    await host.getByRole("button", { name: "邀请好友", exact: true }).click()
    const humanInviteDialog = host.getByRole("dialog", { name: "房间邀请" })
    await humanInviteDialog.waitFor()
    assert.equal(await humanInviteDialog.locator("#copyGuestInviteBtn").isHidden(), true)
    await host.locator("#copyGuestPlayerLink").click()
    await host.locator("#guestInviteNotice").filter({ hasText: "邀请链接已复制" }).waitFor()
    const playLink = new URL(await host.evaluate(() => navigator.clipboard.readText()))
    assert.equal(playLink.searchParams.get("room"), room)
    assert.equal(new URLSearchParams(playLink.hash.slice(1)).get("invite"), invitation)
    assert.equal(playLink.searchParams.has("spectate"), false)
    await host.locator('[data-close-dialog="guestInviteDialog"]').click()
    await host.locator('[data-close-dialog="roomSettings"]').click()
    const quickGuest = await browser.newPage()
    await quickGuest.goto(origin)
    await quickGuest.locator("#bojiJoinCode").click()
    assert.equal(await quickGuest.locator("#pilotName").isHidden(), true)
    assert.equal(await quickGuest.locator("#homeJoinLoginBtn").isVisible(), true)
    await quickGuest.locator("#joinCode").fill(room)
    await quickGuest.locator("#homeJoinLoginBtn").click()
    await quickGuest.locator("#accountDialog[open]").waitFor()
    await quickGuest.locator('[data-close-dialog="accountDialog"]').click()
    assert.equal(await quickGuest.locator("#joinCode").inputValue(), room)
    await quickGuest.locator("#homeGuestJoinBtn").click()
    await quickGuest.locator("#netStatus").getByText("游客需要房主发来的邀请链接。").waitFor()
    await quickGuest.locator("#joinCode").fill(playLink.href)
    await quickGuest.locator("#homeGuestJoinBtn").click()
    await quickGuest.locator("#readyBtn").waitFor()
    await quickGuest.locator("#leaveRoomBtn").click()
    await quickGuest.waitForFunction(() => window.bojiHome.isHome())
    await quickGuest.close()
    const signedInContext = await browser.newContext()
    const signedIn = await signedInContext.newPage()
    await signedIn.goto(origin)
    await signedIn.evaluate(async () => {
      const email = "invitefriend@example.test"
      const platform = window.leqraPlatform
      await platform.requestCode(email)
      const note = await fetch("/_fixture/mailbox", { method: "POST", body: JSON.stringify({ email }) })
      await platform.verify(0, email, (await note.json()).code)
      await platform.setCallsign(0, "InviteFriend")
    })
    await signedIn.goto(playLink.href)
    await signedIn.locator("#joinRoomBtn").click()
    await host.waitForFunction(() =>
      window.leqra.getState().room.players.some((p) => p.name === "InviteFriend" && !p.guestPlayer),
    )
    await signedInContext.close()
    const watchLink = new URL(playLink)
    watchLink.searchParams.set("spectate", "1")
    const watchContext = await browser.newContext()
    const watcher = await watchContext.newPage()
    watcher.on("pageerror", (err) => errors.push(err.message))
    await watcher.goto(watchLink.href)
    await watcher.getByRole("dialog", { name: "以游客身份观战" }).waitFor()
    await watcher.locator("#pilotName").fill("观众")
    await watcher.locator("#joinRoomBtn").click()
    await host.waitForFunction(() => window.leqra.getState().room.spectators.some((p) => p.guestPlayer && p.name === "观众"))
    await watcher.reload()
    await watcher.waitForFunction(() => window.leqra?.getState().room?.spectators.some((p) => p.guestPlayer && p.name === "观众"))
    const humanContext = await browser.newContext()
    const human = await humanContext.newPage()
    human.on("pageerror", (err) => errors.push(err.message))
    const invalid = new URL(playLink)
    invalid.hash = "invite=revoked"
    await human.goto(invalid.href)
    await human.locator("#joinRoomBtn").click()
    await human.locator("#netStatus").filter({ hasText: "邀请已失效" }).waitFor()
    assert.equal(await human.locator("#guestRoomInvite").isVisible(), true)
    await human.goto(playLink.href)
    await human.getByRole("dialog", { name: "以游客身份加入" }).waitFor()
    assert.equal(
      await host.evaluate(() => window.leqra.getState().room.players.some((p) => p.guestPlayer)),
      false,
    )
    await human.locator("#pilotName").fill("新车手")
    await human.locator("#joinRoomBtn").click()
    await human.locator("#readyBtn").waitFor()
    await human.locator("#roomRoster .is-self .member-actions > summary").click()
    await human.locator("#roomRoster .is-self [data-spectate-player]").click()
    const play = human.getByRole("button", { name: "返回参赛席", exact: true })
    await play.waitFor()
    assert.equal(new URL(human.url()).searchParams.get("spectate"), "1")
    await play.click()
    await human.locator("#readyBtn").waitFor()
    assert.equal(new URL(human.url()).searchParams.has("spectate"), false)
    await host.waitForFunction(() =>
      window.leqra
        .getState()
        .room.players.some((p) => p.guestPlayer && !p.ready && p.name === "新车手"),
    )
    const member = await human.evaluate(
      () => window.leqra.getState().room.players.find((p) => p.guestPlayer).member,
    )
    const guestCard = host.locator("#roomRoster .member-card").filter({ hasText: "新车手" })
    await guestCard.locator(".guest-avatar").waitFor()
    assert.equal(await guestCard.locator(".member-stamp").textContent(), "未准备")
    assert.equal(new URL(human.url()).hash, "#guest")
    await human.reload()
    await human.waitForFunction(
      (member) => window.leqra?.getState().room?.players.some((p) => p.guestPlayer && p.member === member),
      member,
    )
    await human.locator("#readyBtn").click()
    await host.waitForFunction(() =>
      window.leqra.getState().room.players.some((p) => p.guestPlayer && p.ready),
    )
    assert.equal(await guestCard.locator(".member-stamp").textContent(), "已准备")
    const guestContext = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const guestPage = await guestContext.newPage()
    guestPage.on("pageerror", (err) => errors.push(err.message))
    let joinPosts = 0
    const strategyPosts = []
    guestPage.on("request", (req) => {
      if (req.url() === origin + "/api/guest/strategy" && req.method() === "POST") strategyPosts.push(req.postDataJSON())
      if (req.url() === origin + "/api/guest/join" && req.method() === "POST") joinPosts++
    })
    await guestPage.goto(browserInvite.href)
    assert.equal(await guestPage.locator("#room").inputValue(), room)
    assert.equal(await guestPage.locator("#invite").inputValue(), invitation)
    assert.equal(await guestPage.locator("#admission button").isEnabled(), true)
    assert.equal(joinPosts, 0, "opening a shared link must not consume a seat")
    await guestPage.getByLabel("昵称（可选）").fill("网页青鸟")
    await guestPage.getByRole("button", { name: "加入房间" }).click()
    await guestPage.waitForFunction(() => document.getElementById("seatState").innerText === "未准备")
    assert.equal(guestPage.url(), origin + "/agent/play")
    await host.waitForFunction(() =>
      window.leqra.getState().room.players.some((p) => p.guestAgent && !p.ready),
    )
    const source = guestPage.getByLabel("CEL 策略源码")
    const model = guestPage.locator("#model")
    const harness = guestPage.locator("#harness")
    const submit = guestPage.getByRole("button", { name: "提交策略", exact: true })
    assert.equal(await source.inputValue(), "")
    assert.equal(await submit.isDisabled(), true)
    await model.fill("Test Model 1.0")
    await source.fill("   ")
    await guestPage.locator("#strategyForm").evaluate((form) => form.requestSubmit())
    assert.equal(await submit.isDisabled(), true)
    const authored = '{"right":false}'
    await source.fill(authored)
    await model.fill("   ")
    await guestPage.locator("#strategyForm").evaluate((form) => form.requestSubmit())
    assert.equal(await submit.isDisabled(), true)
    assert.equal(strategyPosts.length, 0, "blank source or model cannot submit or ready the seat")
    await model.fill("Test Model 1.0")
    await harness.fill("Browser Runner")
    await guestPage.reload()
    await guestPage.waitForFunction(() => document.getElementById("seatState").innerText === "未准备")
    assert.equal(await source.inputValue(), authored, "reload restores this seat's unsubmitted draft")
    assert.equal(await model.inputValue(), "Test Model 1.0")
    assert.equal(await harness.inputValue(), "Browser Runner")
    assert.equal(strategyPosts.length, 0, "restoring a draft cannot ready the seat")
    await model.fill("  Test Model 1.0  ")
    await harness.fill("  Browser Runner  ")
    await submit.click()
    await host.waitForFunction(() =>
      window.leqra.getState().room.players.some((p) => p.guestAgent && p.ready && p.script === "active"),
    )
    await guestPage.reload()
    await guestPage.waitForFunction(() => document.getElementById("seatState").innerText.startsWith("已准备"))
    assert.equal(await source.inputValue(), authored)
    assert.deepEqual(strategyPosts, [{ source: authored, model: "Test Model 1.0", harness: "Browser Runner" }])
    assert.equal(joinPosts, 1, "reloading must recover the same seat")
    assert.equal(await guestPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await guestPage.getByRole("button", { name: "取消准备" }).click()
    await host.waitForFunction(() =>
      window.leqra.getState().room.players.some((p) => p.guestAgent && !p.ready),
    )
    await guestPage.goto(origin + "/agent/play#room=another-room&invite=unused")
    await guestPage.locator("#otherInvite").waitFor()
    assert.match(await guestPage.locator("#otherInvite").innerText(), /another-room/)
    assert.equal(await guestPage.locator("#seatRoom").innerText(), room)
    await guestPage.getByRole("button", { name: "离开房间" }).click()
    await host.waitForFunction(() => !window.leqra.getState().room.players.some((p) => p.guestAgent))
    await guestPage.locator("#admission").waitFor()
    assert.equal(await guestPage.locator("#room").inputValue(), "another-room")
    assert.equal(await source.inputValue(), "", "leaving clears the previous seat's private draft")
    assert.equal(await model.inputValue(), "")
    assert.equal(await harness.inputValue(), "")
    assert.equal(joinPosts, 1, "opening another invitation must not consume that seat")
    // Keep a manual seat unready while the separate harness connects.
    await guestPage.goto(browserInvite.href)
    await guestPage.getByLabel("昵称（可选）").fill("下场车手")
    await guestPage.getByRole("button", { name: "加入房间" }).click()
    await source.fill(authored)
    await model.fill("Test Model 2.0")
    assert.equal(await harness.inputValue(), "")

    const manifest = await (await host.request.get(origin + "/agent/setup.json")).json()
    const { guest, wheel } = manifest
    assert.equal(guest.command, "uvx")
    assert.match(wheel.path, /^\/agent\/packages\/[a-f0-9]{64}\/boji_mcp-[\w.+-]+\.whl$/)
    const args = guest.args.map((arg) =>
      arg.replaceAll("{{BOJI_ORIGIN}}", origin).replaceAll("{{BOJI_ROOM}}", room),
    )
    assert.deepEqual(args, [
      "--python",
      "3.12",
      "--from",
      origin + wheel.path + "#sha256=" + wheel.sha256,
      "boji-guest",
      "--server",
      origin,
      "--room=" + room,
    ])
    viewer = spawn("uvx", [...args, "--nickname=青鸟"], {
      cwd: directory,
      env: { ...process.env, LEQRA_AGENT_CREDENTIALS: path.join(directory, "guest.sqlite") },
      stdio: ["pipe", "ignore", "inherit"],
    })
    const exit = once(viewer, "close")
    viewer.stdin.write(invitation + "\n")
    await host.waitForFunction(() => window.leqra.getState().room.players.some((p) => p.guestAgent && p.name.startsWith("青鸟")), null, {
      timeout: 120000,
    })
    await host.getByRole("button", { name: "Agent 邀请", exact: true }).click()
    await host.locator("#revokeGuestInviteBtn").click()
    await host.waitForFunction(() => !window.leqra.getState().room.guestInviteEnabled)
    if (await host.locator("#guestInviteDialog").isVisible())
      await host.locator('[data-close-dialog="guestInviteDialog"]').click()
    if (!(await host.locator("#roomPlayers").evaluate((el) => el.open)))
      await host.locator("#roomPlayers > summary").click()
    const row = host.locator("#roomRoster .seat-row").filter({ hasText: "青鸟" })
    await row.waitFor()
    assert.match(await row.innerText(), /游客 Agent/)
    assert.match(await row.innerText(), /未准备/)
    const start = host.locator("#startRoomBtn")
    assert.equal(await start.isEnabled(), false)
    viewer.stdin.write('{"tool":"set_ready"}\n')
    await submit.click()
    await guestPage.locator("#seatState").filter({ hasText: "即将自动准备" }).waitFor()
    assert.equal(strategyPosts[1].model, "Test Model 2.0")
    assert.equal(strategyPosts[1].harness ?? "", "", "the server accepts a strategy without a harness")
    await start.filter({ hasText: "8 秒后开始" }).waitFor()
    assert.match(await row.innerText(), /已准备/)
    await start.click()
    await start.filter({ hasText: "10 秒后开始" }).waitFor()
    await watcher.locator("#readyHint").filter({ hasText: "秒后开始" }).waitFor()
    await host.waitForFunction(() => window.leqra.getState().phase === "playing")
    await source.fill('{"left":true}')
    await guestPage.getByRole("button", { name: "提交下场策略" }).click()
    await guestPage.locator("#seatState").filter({ hasText: "下场策略已就绪" }).waitFor()
    await host.waitForFunction(() => window.leqra.getState().room.players.some(
      (p) => p.name.startsWith("下场车手") && p.script === "active" && p.nextScript === "queued",
    ))
    await guestContext.close()
    await human.waitForFunction(() => window.leqra.getState().phase === "playing")
    await human.bringToFront()
    await human.locator("#arena").focus()
    const original = await human.evaluate(() => {
      const game = window.leqra.getState()
      return game.tanks.find((t) => t.id === game.online.id)
    })
    await human.keyboard.down("ArrowLeft")
    try {
      await host.waitForFunction(({ id, angle }) => {
        const tank = window.leqra.getState().tanks.find((t) => t.id === id)
        return tank && Math.abs(tank.angle - angle) > 0.1
      }, original)
    } finally {
      await human.keyboard.up("ArrowLeft")
    }
    // Settle through the server simulation. Opening the board in a spectator's
    // separate context exercises the same private broadcast as the host.
    const boards = await Promise.all([host, watcher].map(async (page) => {
      await page.waitForFunction(() => window.leqra.getState().room?.roomStandingCount >= 3, null, { timeout: 50000 })
      if (!(await page.locator("#roomStandingRows").isVisible())) await page.locator("#sidebarDetailsBtn").click()
      const rows = page.locator("#roomStandingRows tr")
      await rows.first().waitFor()
      const standings = await page.evaluate(() => window.leqra.getState().room.roomStandings)
      for (const entry of standings) {
        const row = rows.filter({ hasText: entry.name })
        assert.equal(await row.locator("td").nth(1).innerText(), [entry.wins, entry.losses, entry.draws].join(" / "))
        assert.match(await row.locator("td").nth(2).innerText(), new RegExp(entry.eliminations + " / " + entry.deaths))
      }
      return standings
    }))
    assert.deepEqual(boards[0], boards[1])
    assert.ok(boards[0].some((e) => e.kind === "guestAgent" && e.name.startsWith("青鸟")))
    assert.ok(boards[0].some((e) => e.kind === "guestPlayer" && e.member === member))
    assert.ok(boards[0].some((e) => e.kind === "human" && e.name === "StreamHost"))
    assert.ok(boards[0].every((e) => e.wins + e.losses + e.draws === 1 && e.name !== "观众"))
    await watchContext.close()
    await humanContext.close()
    viewer.stdin.end('{"tool":"leave_room"}\n')
    assert.deepEqual(await exit, [0, null])
    await assert.rejects(fs.access(path.join(directory, "guest.sqlite")), { code: "ENOENT" })
    assert.deepEqual(errors, [])
    console.log(
      "Invited humans and Agents played a round. Host and spectator saw the same room standings.",
    )
  } finally {
    viewer?.stdin.destroy()
    viewer?.kill()
    await browser.close()
    await fs.rm(directory, { recursive: true, force: true })
  }
}
main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
