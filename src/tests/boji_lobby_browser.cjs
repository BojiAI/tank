"use strict"
// Run with ./ci/with-native-fixture.sh node src/tests/boji_lobby_browser.cjs
const assert = require("node:assert/strict")
const { chromium } = require("playwright")
const url = process.env.LEQRA_NATIVE_FIXTURE_URL
if (!url || new URL(url).hostname !== "127.0.0.1") throw Error("Use the isolated loopback test fixture")

;(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  })
  try {
    const errors = []
    const player = async (name) => {
      const page = await browser.newPage({ serviceWorkers: "block" })
      page.on("pageerror", (e) => errors.push(e.stack))
      await page.goto(url)
      await page.evaluate(async (callsign) => {
        const platform = window.leqraPlatform
        const email = callsign.toLowerCase() + "@example.test"
        await platform.requestCode(email)
        const mailbox = await fetch("/_fixture/mailbox", {
          method: "POST",
          body: JSON.stringify({ email }),
        })
        await platform.verify(0, email, (await mailbox.json()).code)
        await platform.setCallsign(0, callsign)
      }, name)
      return page
    }
    const host = await player("Owner")
    await host.locator("#bojiAccount").click()
    assert.equal(await host.getByRole("textbox", { name: "游戏昵称" }).inputValue(), "Owner")
    await host.getByRole("button", { name: "保存游戏昵称" }).waitFor()
    await host.locator('[data-close-dialog="accountDialog"]').click()

    await host.context().grantPermissions(["clipboard-read", "clipboard-write"])
    await host.locator(".boji-nav").getByRole("button", { name: "Agent 准备" }).click()
    await host.getByRole("button", { name: "已复制指令" }).waitFor()
    const prep = await host.evaluate(() => navigator.clipboard.readText())
    assert.ok(prep.includes(new URL("/mcp", url).href))
    assert.match(prep, /调用 get_cel_script_guide\(\).*等待我的房间邀请.*收到邀请后.*upload_cel_script\(source, ready=true\)/s)
    assert.match(prep, /get_local_referee\(\).*256 个本地模拟回合/)
    assert.match(prep, /最多使用 4 次 preview_elimination_strategy 和 8 次 train_elimination_strategy/)
    assert.match(prep, /seed 1729、8191.*normal、hard.*maps=8.*16 回合/)
    assert.match(prep, /保存并冻结.*禁止更换脚本或使用实时操控/s)
    assert.equal(await host.evaluate(() => window.bojiHome.isHome()), true)

    assert.equal(await host.getByRole("button", { name: "加入房间", exact: true }).count(), 1)
    assert.equal(await host.getByRole("link", { name: "浏览房间" }).count(), 0)
    assert.equal(await host.locator(".boji-hero-actions #bojiJoinCode").count(), 1)
    const guest = await player("Guest")
    assert.equal(await host.getByRole("button", { name: "创建房间" }).count(), 1)
    assert.equal(await host.getByRole("button", { name: "创建公开房间" }).count(), 0)
    await host.getByRole("button", { name: "创建房间" }).click()
    await host.waitForFunction(() => window.leqra.getState().room?.listed && !window.bojiHome.isHome())
    await host.locator(".main-grid > #roomScreen").waitFor()
    assert.equal(await host.locator("#gameHeader #headerVersion").count(), 0)
    assert.equal(await host.locator("#overlay").isHidden(), true)
    assert.equal(await host.locator("#arenaWrap").isHidden(), true)
    for (const id of ["endInfinityBtn", "unshareRoomBtn", "leaveRoomBtn"])
      assert.equal(await host.locator(".room-footer-management > #" + id).count(), 1)
    assert.equal(await host.locator("#roomMoreActions").count(), 0)
    assert.equal(await host.locator("#endInfinityBtn").isHidden(), true)
    assert.equal(await host.locator("#joinOtherBtn").count(), 0)
    assert.equal(await host.locator("#unshareRoomBtn").isVisible(), true)
    assert.equal(await host.locator("#bojiBack").isHidden(), true)
    assert.equal(await host.locator("#leaveRoomBtn").isHidden(), true)
    assert.equal(await host.locator("#unshareRoomBtn").innerText(), "解散房间")
    assert.equal(await host.locator(".room-footer-tools > [data-guest-agent-invite]").isVisible(), true)
    assert.equal(await host.locator(".room-footer-tools #copyInviteBtn").count(), 0)
    assert.equal(await host.locator("#roomSettings #copyInviteBtn").count(), 1)
    assert.equal(await host.locator("#matchHeaderToggle").isHidden(), true)
    const sidebarButton = host.locator("#gameHeader #sidebarDetailsBtn")
    const sidebarDialog = host.locator("#sidebarDialog")
    assert.equal(await host.locator("#gameHeader #sidebarBtn").isHidden(), true)
    const desktopViewport = host.viewportSize()
    const fullscreenButton = host.locator("#fullscreenBtn")
    await fullscreenButton.click()
    await host.waitForFunction(() => document.fullscreenElement === document.documentElement)
    await host.locator("#spectatorsBtn").click()
    await host.locator("#spectatorsDialog[open]").waitFor()
    await host.locator("#closeSpectatorsBtn").click()
    await fullscreenButton.click()
    await host.waitForFunction(() => !document.fullscreenElement &&
      document.getElementById("fullscreenBtn").getAttribute("aria-busy") === "false")

    for (const width of [390, desktopViewport.width]) {
      await host.setViewportSize({ ...desktopViewport, width })
      for (const [trigger, title, guide] of [
        [sidebarButton, "排行榜", false],
        [host.locator("#gameHeader #roomGuideBtn"), "游戏指南", true],
      ]) {
        await trigger.click()
        assert.equal(await sidebarDialog.evaluate((dialog) => dialog.matches(":modal")), true)
        assert.equal(await sidebarDialog.locator("#sidebarTitle").innerText(), title)
        assert.equal(await sidebarDialog.locator("#roster").isVisible(), !guide)
        assert.equal(await sidebarDialog.locator("#manualContent").isVisible(), guide)
        assert.equal(await sidebarDialog.locator(".power-list").isVisible(), guide)
        assert.equal(await sidebarDialog.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1), true)
        await sidebarDialog.locator("#sidebarCloseBtn").click()
        await sidebarDialog.waitFor({ state: "hidden" })
        await host.locator(".main-grid > #gameSidebar").waitFor({ state: "attached" })
        assert.equal(await trigger.getAttribute("aria-expanded"), "false")
      }
    }
    for (const width of [390, desktopViewport.width]) {
      await host.setViewportSize({ ...desktopViewport, width })
      const metrics = await host.locator(".room-footer-tools").evaluate(async (row) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const start = row.querySelector("#startRoomBtn")
        const bounds = start.getBoundingClientRect()
        const label = start.firstElementChild.getBoundingClientRect()
        const buttons = [...row.querySelectorAll("button:not([hidden])")].map((button) => button.getBoundingClientRect()).filter((bounds) => bounds.width)
        const rowBounds = row.getBoundingClientRect()
        return { centerOffset: bounds.x + bounds.width / 2 - rowBounds.x - rowBounds.width / 2, rowWidth: row.clientWidth, buttons: buttons.map(({ x, y, width, height }) => ({ x, y, width, height })), offset: label.x + label.width / 2 - bounds.x - bounds.width / 2,
          sameRow: buttons.every((button) => Math.abs(button.y + button.height / 2 - bounds.y - bounds.height / 2) < 1) }
      })
      assert.ok(Math.abs(metrics.centerOffset) < 1, width + " centers the main action in the footer")
      assert.ok(Math.abs(metrics.offset) < 1, width + " centers the Start label")
      assert.equal(metrics.sameRow, true, width + " fits the room actions in one row " + JSON.stringify(metrics))
    }
    await host.locator("#roomRoster .is-self .member-actions > summary").click()
    await host.locator("#roomRoster .is-self [data-spectate-player]").click()
    const returnToSeat = host.locator(".room-start-bar #toggleSpectateBtn")
    await returnToSeat.waitFor()
    assert.equal(await host.locator("#roomSpectators").count(), 0)
    await host.locator("#gameHeader #spectatorsBtn").click()
    await host.locator("#spectatorsDialog #spectatorList").getByText(/Owner/).waitFor()
    await host.locator("#closeSpectatorsBtn").click()
    assert.equal(await returnToSeat.textContent(), "返回参赛席")
    for (const width of [320, desktopViewport.width]) {
      await host.setViewportSize({ ...desktopViewport, width })
      const start = await host.locator("#startRoomBtn").boundingBox()
      const back = await returnToSeat.boundingBox()
      assert.ok(start && back && start.y + start.height <= back.y, "both spectator-host actions are reachable")
    }
    assert.equal(new URL(host.url()).searchParams.get("spectate"), "1")
    await returnToSeat.click()
    await host.locator("#roomRoster .is-self").waitFor()
    assert.equal(await returnToSeat.isHidden(), true)
    assert.equal(await host.locator("#startRoomBtn").isVisible(), true)
    assert.equal(new URL(host.url()).searchParams.has("spectate"), false)
    const addMember = host.locator("#roomRoster > #rosterTools")
    assert.equal(await addMember.locator("summary").textContent(), "+")
    const botCount = await host.locator("#roomRoster > .member-card").count()
    assert.equal(await addMember.getByRole("button", { name: "添加机器人" }).isVisible(), false)
    await addMember.locator("summary").click()
    await addMember.getByRole("button", { name: "添加机器人" }).click()
    await host.waitForFunction((count) =>
      document.querySelectorAll("#roomRoster > .member-card").length === count + 1 &&
      document.querySelector("#roomRoster").lastElementChild.id === "rosterTools", botCount)
    const code = await host.evaluate(() => window.leqra.getState().room.code)
    await guest.locator('[data-boji-refresh="rooms"]').click()
    await guest.getByRole("button", { name: "加入房间 " + code, exact: true }).click()
    await guest.waitForFunction(
      (code) => !window.bojiHome.isHome() && window.leqra.getState().room?.code === code,
      code,
    )
    assert.equal(await guest.locator("#rosterTools").isHidden(), true)
    await host.waitForFunction(() =>
      window.leqra.getState().room?.players.some((seat) => seat.name === "Guest"),
    )
    const autoStart = host.locator(".room-start-bar").getByRole("switch", { name: "自动开局" })
    assert.equal(await autoStart.isChecked(), true)
    for (const enabled of [false, true]) {
      await autoStart.click()
      for (const page of [host, guest])
        await page.waitForFunction((expected) => window.leqra.getState().room?.autoStart === expected, enabled)
      assert.equal(await autoStart.isChecked(), enabled)
    }
    const inviteHost = await player("InviteHost")
    const stale = inviteHost.getByRole("button", { name: "加入房间 " + code, exact: true })
    await stale.waitFor()
    const visibility = host.getByRole("switch", { name: "公开房间" })
    assert.equal(await guest.locator("[data-boji-visibility]").isHidden(), true)
    assert.equal(await host.locator("#gameHeader").getByRole("switch").isVisible(), true)
    assert.equal(await visibility.getAttribute("aria-checked"), "true")
    assert.equal(await visibility.locator(".room-visibility-state").innerText(), "公开")
    await visibility.click()
    await host.waitForFunction(() => !window.leqra.getState().room?.listed)
    assert.equal(await visibility.getAttribute("aria-checked"), "false")
    assert.equal(await visibility.locator(".room-visibility-state").innerText(), "私密")
    await stale.click()
    await inviteHost.locator("#bojiRoomNotice").getByText("房间已关闭或取消公开，请刷新大厅。").waitFor()
    assert.equal(await inviteHost.evaluate(() => window.bojiHome.isHome()), true)
    await visibility.press("Space")
    await host.waitForFunction(() => window.leqra.getState().room?.listed)
    assert.equal(await visibility.getAttribute("aria-checked"), "true")
    const settingsButton = host.locator("#gameHeader #roomSettingsBtn")
    const settings = host.getByRole("dialog", { name: "房间设置", exact: true })
    await settingsButton.click()
    assert.equal(await settings.evaluate((dialog) => dialog.matches(":modal")), true)
    assert.equal(await settings.locator("[data-boji-visibility]").count(), 0)
    const format = settings.locator("#roomTeamMode")
    const friendlyFire = settings.getByRole("checkbox", { name: "允许队友伤害" })
    assert.equal(await friendlyFire.isVisible(), false)
    await format.selectOption("teams")
    for (const enabled of [true, false]) {
      await friendlyFire.click()
      for (const page of [host, guest])
        await page.waitForFunction((expected) => window.leqra.getState().room?.rules.friendlyFire === expected, enabled)
      assert.equal(await friendlyFire.isChecked(), enabled)
    }
    await format.selectOption("ffa")
    await friendlyFire.waitFor({ state: "hidden" })
    assert.equal(await settings.locator("#roomAutoStart").count(), 0)
    // The server allows eight room actions per second. Start the rename and rule edits in a fresh window.
    await new Promise((resolve) => setTimeout(resolve, 1050))
    const rename = settings.locator("#onlineRoomCode")
    for (const name of [code + " 改名", code]) {
      await rename.fill(name)
      await rename.press("Enter")
      for (const page of [host, guest]) {
        await page.waitForFunction((name) => window.leqra.getState().room?.code === name, name)
      }
    }
    const scoreTarget = await host.evaluate(() => window.leqra.getState().rules.scoreTarget)
    for (const target of [scoreTarget === 6 ? 7 : 6, scoreTarget]) {
      await settings.locator("#roomRulesBtn").click()
      const rules = host.locator("#rulesDialog")
      assert.equal(await rules.evaluate((dialog) => dialog.matches(":modal")), true)
      await rules.locator("#rule-scoreTarget").fill(String(target))
      await rules.locator("#applyRulesBtn").click()
      await rules.waitFor({ state: "hidden" })
      for (const page of [host, guest]) {
        await page.waitForFunction((target) => window.leqra.getState().rules.scoreTarget === target, target)
      }
    }
    await host.keyboard.press("Escape")
    await settings.waitFor({ state: "hidden" })
    assert.equal(await settingsButton.evaluate((button) => button === document.activeElement), true)
    await inviteHost.locator("#bojiJoinCode").click()
    await inviteHost.locator("#joinCode").fill("BOJI 不存在的房间")
    assert.equal(await inviteHost.locator("#pilotName").isHidden(), true)
    assert.equal(await inviteHost.locator("#homeGuestJoinBtn").isHidden(), true)
    await inviteHost.locator("#joinCode").press("Enter")
    await inviteHost.locator("#netStatus").getByText("找不到这个房间，请核对房间号或邀请链接。").waitFor()
    assert.equal(await inviteHost.locator("#joinCode").inputValue(), "BOJI 不存在的房间")
    await inviteHost.locator("#onlineBackBtn").click()
    await inviteHost.getByRole("button", { name: "创建房间", exact: true }).click()
    await inviteHost.waitForFunction(() => !window.bojiHome.isHome() && window.leqra.getState().room?.code)
    const inviteCode = await inviteHost.evaluate(() => window.leqra.getState().room.code)
    const inviteGuest = await player("InviteGuest")
    await inviteGuest.locator("#bojiJoinCode").click()
    await inviteGuest.locator("#joinCode").fill(inviteCode)
    await inviteGuest.locator("#joinRoomBtn").click()
    await inviteGuest.waitForFunction(
      (code) => !window.bojiHome.isHome() && window.leqra.getState().room?.code === code,
      inviteCode,
    )
    await inviteHost.waitForFunction(() =>
      window.leqra.getState().room?.players.some((seat) => seat.name === "InviteGuest"),
    )
    assert.equal(await guest.locator("#bojiBack").isHidden(), true)
    assert.equal(await guest.locator("#unshareRoomBtn").isHidden(), true)
    await guest.getByRole("button", { name: "离开房间", exact: true }).click()
    await guest.waitForFunction(() => window.bojiHome.isHome() && !window.leqra.getState().online?.connected)
    assert.equal(await host.locator("#unshareRoomBtn").isVisible(), true)
    await guest.locator("#bojiJoinCode").click()
    await guest.locator("#joinCode").fill(code)
    await guest.locator("#joinRoomBtn").click()
    await guest.waitForFunction((code) => window.leqra.getState().online?.connected &&
      window.leqra.getState().room?.code === code, code)
    await settingsButton.click()
    await settings.locator("#copyInviteBtn").click()
    await host.getByRole("button", { name: "复制邀请链接" }).click()
    await host.locator("#guestInviteNotice").filter({ hasText: "已复制" }).waitFor()
    const friendInvite = await host.evaluate(() => navigator.clipboard.readText())
    await host.keyboard.press("Escape")
    await host.keyboard.press("Escape")
    await host.getByRole("button", { name: "解散房间", exact: true }).click()
    await host.locator("#actionConfirmCancel").click()
    assert.equal(await host.locator("#unshareRoomBtn").isVisible(), true)
    await host.getByRole("button", { name: "解散房间", exact: true }).click()
    await host.getByRole("dialog", { name: "解散房间？" }).getByRole("button", { name: "解散房间", exact: true }).click()
    await Promise.all([host, guest].map((page) => page.waitForFunction(() =>
      window.bojiHome.isHome() && !window.leqra.getState().online?.connected && !new URL(location.href).searchParams.has("room"),
    )))
    const missingRoom = guest.locator("#netStatus").getByText("找不到这个房间，请核对房间号或邀请链接。")
    await guest.locator("#bojiJoinCode").click()
    await guest.locator("#joinCode").fill(friendInvite)
    await guest.locator("#joinRoomBtn").click()
    await missingRoom.waitFor()
    await guest.goto(friendInvite)
    for (let attempt = 0; attempt < 2; attempt++) {
      await guest.locator("#joinRoomBtn").click()
      await missingRoom.waitFor()
      assert.equal(await guest.evaluate(() => !!window.leqra.getState().online?.connected), false)
    }
    const watchInvite = new URL(friendInvite)
    watchInvite.searchParams.set("spectate", "1")
    const fragment = watchInvite.hash
    watchInvite.hash = ""
    await guest.goto(watchInvite.href)
    await guest.evaluate((hash) => { location.hash = hash }, fragment)
    await guest.getByRole("button", { name: "开始观战" }).click()
    await missingRoom.waitFor()
    const reporter = await player("RoundPilot")
    const stored = await reporter.evaluate(async () => {
      const response = await fetch("/api/rounds/local", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + window.leqraPlatform.account(0).session,
        },
        body: JSON.stringify({
          events: [
            { id: crypto.randomUUID(), mode: "ctf", result: "win" },
            { id: crypto.randomUUID(), mode: "survival", result: "loss" },
            { id: crypto.randomUUID(), mode: "infinity", result: "draw" },
          ],
        }),
      })
      return response.status
    })
    assert.equal(stored, 200)
    await reporter.locator('a[href="#rounds"]').first().click()
    assert.equal(await reporter.locator("#bojiRoundSource").inputValue(), "online")
    await reporter.getByText("暂无回合记录", { exact: true }).waitFor()
    await reporter.locator("#bojiRoundSource").selectOption("all")
    const row = reporter.locator(".boji-score-row").filter({ hasText: "RoundPilot" })
    await row.waitFor()
    assert.deepEqual(await row.locator(".boji-score-results .boji-metric-values > span:not(.boji-metric-divider)").allTextContents(), ["1", "1", "1"])
    assert.equal(await row.locator(".boji-score-rate strong").textContent(), "33.3%")
    assert.equal(await row.locator(".boji-score-eliminations").textContent(), "—")
    await row.getByRole("button").click()
    await reporter.getByText("这些回合尚无击毁、阵亡或自毁记录。").waitFor()
    await reporter.locator("#bojiRoundMode").selectOption("survival")
    await reporter.waitForFunction(() => document.querySelector(".boji-score-rounds")?.textContent === "1 回合")
    assert.equal(await row.locator(".boji-score-rate strong").textContent(), "0%")
    await reporter.locator("#bojiRoundSource").selectOption("online")
    await reporter.getByText("暂无回合记录", { exact: true }).waitFor()
    // Scripts, humans and bound Agents keep separate rankings even with the same name.
    const tied = { name: "星河", wins: 1, losses: 1, draws: 0, rounds: 2, localRounds: 0 }
    const agentID = "a_" + "p".repeat(22)
    const avatarUrl = "/api/platform/agent/avatar/" + agentID + "/" + "a".repeat(64)
    const png = await reporter.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1])
    await reporter.route("**" + avatarUrl, (route) =>
      route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") }),
    )
    const agent = { ...tied, rank: 1, participantId: agentID, kind: "agent", avatarUrl, combatRounds: 1,
      combat: { eliminations: 0, deaths: 2, selfDestructs: 1, teamKills: 0 } }
    const selfId = await reporter.evaluate(() => window.leqraPlatform.account(0).account_id)
    const human = { ...tied, rank: 2, participantId: selfId, kind: "human" }
    const script = { ...tied, rank: 3, participantId: "rule-" + "s".repeat(24), kind: "script" }
    await reporter.route("**/api/platform/agent", (route) => route.fulfill({ json: { agent_id: agentID, bound: true } }))
    await reporter.route("**/api/rounds/leaderboard?**", (route) => {
      const query = new URL(route.request().url()).searchParams
      const id = query.get("participantId")
      const target = id === agentID ? agent : human
      const first = query.get("offset") === "0"
      return route.fulfill({
        json: {
          entries: id
            ? [{ ...target, rank: 87 }]
            : query.get("kind") === "script"
              ? [script]
              : first
                ? [agent]
                : [human, script],
          hasMore: !id && query.get("kind") === "all" && first,
        },
      })
    })
    await reporter.locator('[data-boji-refresh="rounds"]').click()
    await reporter.locator("#bojiRoundMore").click()
    const rows = reporter.getByRole("table", { name: "参赛者回合战绩" }).locator("tr.boji-score-row")
    await rows.nth(2).waitFor()
    assert.deepEqual(await rows.locator(".boji-score-rank").allTextContents(), ["01", "02", "03"])
    await reporter.waitForFunction(() => document.querySelector(".boji-score-name img")?.naturalWidth > 0)
    assert.deepEqual(await rows.locator(".boji-score-callsign").allTextContents(), ["星河", "星河", "星河"])
    assert.deepEqual(await rows.locator(".boji-score-kind").allTextContents(), ["Agent", "真人", "游客脚本"])
    assert.equal(await rows.nth(2).locator("img").count(), 0)
    assert.equal(await rows.first().locator(".boji-score-eliminations").textContent(), "0")
    await rows.first().getByRole("button").click()
    await reporter.locator(".boji-score-facts").getByText("其中自毁").waitFor()
    await reporter.getByText("当前筛选下，2 个回合中有 1 个记录了战斗数据。").waitFor()
    await reporter.locator("#bojiRoundKind").selectOption("script")
    await rows.first().locator(".boji-score-kind").getByText("游客脚本", { exact: true }).waitFor()
    assert.equal(await rows.count(), 1)
    await reporter.locator("#bojiRoundKind").selectOption("agent")
    await reporter.waitForFunction(() => document.querySelectorAll(".boji-score-row").length === 1)
    await reporter.getByRole("button", { name: "我的名次", exact: true }).click()
    await rows.first().getByText("87").waitFor()
    assert.equal(await rows.locator(".boji-score-kind").textContent(), "真人")
    assert.equal(await reporter.locator("#bojiRoundMore").isHidden(), true)
    await reporter.getByRole("button", { name: "我的 Agent", exact: true }).click()
    await rows.first().locator(".boji-score-kind").filter({ hasText: "Agent" }).waitFor()
    assert.equal(await rows.locator(".boji-score-rank").textContent(), "87")
    for (const width of [320, 390, 900]) {
      await reporter.setViewportSize({ width, height: 820 })
      assert.equal(await reporter.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      assert.equal(await rows.first().locator(".boji-score-combat").isVisible(), true)
    }
    const publicBoard = await browser.newPage({ serviceWorkers: "block" })
    await publicBoard.route("**/api/rounds/leaderboard?**", (route) => {
      const q = new URL(route.request().url()).searchParams
      const match = q.get("kind") === "script" && q.get("participantId") === script.participantId
      return route.fulfill({
        json: {
          entries: q.get("source") === "local" ? [] : match ? [{ ...script, rank: 17 }] : [human, agent],
          hasMore: false,
        },
      })
    })
    await publicBoard.goto(url + "/?script=" + script.participantId + "#rounds")
    const sharedRows = publicBoard.locator(".boji-score-row")
    await sharedRows.getByText("17", { exact: true }).waitFor()
    assert.equal(await sharedRows.count(), 1)
    assert.equal(await publicBoard.locator("#bojiRoundFocus").isHidden(), true)
    await publicBoard.reload()
    await sharedRows.getByText("17", { exact: true }).waitFor()
    await publicBoard.locator("#bojiRoundSource").selectOption("local")
    await publicBoard.getByText("这份脚本暂无符合条件的战绩").waitFor()
    await publicBoard.locator("#bojiRoundSource").selectOption("online")
    await publicBoard.getByRole("button", { name: "查看完整排行榜" }).click()
    await sharedRows.nth(1).waitFor()
    assert.equal(new URL(publicBoard.url()).searchParams.has("script"), false)
    assert.equal(await publicBoard.locator("#bojiRoundKind").inputValue(), "all")
    await publicBoard.close()
    await inviteHost.locator("#roomRoster .is-self .member-actions > summary").click()
    await inviteHost.locator("#roomRoster .is-self [data-spectate-player]").click()
    await inviteHost.locator("#toggleSpectateBtn").waitFor()
    assert.equal(await inviteHost.locator("#startRoomBtn").isDisabled(), true)
    assert.equal(await inviteGuest.locator("#startRoomBtn").isHidden(), true)
    await inviteGuest.locator("#readyBtn").click()
    await inviteHost.locator("#startRoomBtn").click()
    for (const pilot of [inviteHost, inviteGuest]) {
      await pilot.waitForFunction((code) => {
        const { room, phase } = window.leqra.getState()
        return room?.code === code && !room.matchmaking && phase === "playing"
      }, inviteCode)
    }
    assert.equal(await inviteHost.evaluate(() => window.leqra.getState().online.spectating), true)
    await inviteHost.setViewportSize({ width: 1600, height: 740 })
    const matchSidebar = inviteHost.locator("#sidebarDialog")
    for (const [id, title, guide] of [
      ["sidebarDetailsBtn", "排行榜", false],
      ["roomGuideBtn", "游戏指南", true],
    ]) {
      await inviteHost.locator("#" + id).click()
      assert.equal(await matchSidebar.locator("#sidebarTitle").innerText(), title)
      assert.equal(await matchSidebar.locator("#roster").isVisible(), !guide)
      assert.equal(await matchSidebar.locator("#manualContent").isVisible(), guide)
      await matchSidebar.locator("#sidebarCloseBtn").click()
      await inviteHost.locator(".main-grid > #gameSidebar").waitFor({ state: "attached" })
    }

    await inviteHost.locator("#arenaScoresLeft .arena-score-card").first().waitFor()
    await inviteHost.locator("#arenaScoresRight .arena-score-card").first().waitFor()
    assert.equal(await inviteHost.locator(".main-grid > #gameSidebar").isHidden(), true)
    assert.equal(await inviteHost.locator("#miniScores").isHidden(), true)
    assert.equal(await inviteHost.locator(".app > .footer").isHidden(), true)
    assert.equal(await inviteHost.locator("#arenaStatusBar").isHidden(), true)
    assert.equal(await inviteHost.locator("#pilotLoadout1").isHidden(), true)
    const maze = await inviteHost.locator("#arenaWrap").boundingBox()
    const stage = await inviteHost.locator(".arena-stage").boundingBox()
    const readout = await inviteHost.locator(".arena-round-readout").boundingBox()
    assert.ok(Math.abs(maze.y - stage.y) < 1)
    assert.ok(Math.abs(maze.y + maze.height - stage.y - stage.height) < 1)
    assert.ok(Math.abs(readout.x - maze.x - 9) < 1 && Math.abs(readout.y - maze.y - 9) < 1)
    assert.equal(await inviteHost.locator("#fpsIndicator").evaluate((fps) => {
      const right = getComputedStyle(fps)
      const left = getComputedStyle(fps.parentElement.querySelector(".arena-round-readout"))
      return right.top === left.top && right.right === left.left && right.font === left.font
    }), true)
    const scoresOutsideMaze = await inviteHost.locator("#arenaWrap").evaluate((arena) => {
      const arenaBounds = arena.getBoundingClientRect()
      const gutter = Number.parseFloat(arena.style.getPropertyValue("--arena-gutter"))
      const left = arena.querySelector("#arenaScoresLeft").getBoundingClientRect()
      const right = arena.querySelector("#arenaScoresRight").getBoundingClientRect()
      return left.right <= arenaBounds.left + gutter && right.left >= arenaBounds.right - gutter
    })
    assert.equal(scoresOutsideMaze, true)
    const headerToggle = inviteHost.locator("#matchHeaderToggle")
    await headerToggle.click()
    assert.equal(await headerToggle.getAttribute("aria-expanded"), "false")
    assert.equal(await inviteHost.locator("#arenaStatusBar").isHidden(), true)
    assert.equal(await inviteHost.locator("#pilotLoadout1").isHidden(), true)
    assert.ok((await inviteHost.locator("#arenaWrap").boundingBox()).height > maze.height)
    await headerToggle.click()
    assert.equal(await headerToggle.getAttribute("aria-expanded"), "true")
    assert.equal(await inviteHost.locator(".arena-round-readout").isVisible(), true)
    const card = inviteHost.locator("#arenaScoresLeft .arena-score-card").first()
    const icon = card.locator(".score-tank canvas")
    const score = card.locator(".arena-score-value")
    const tankName = card.locator(".arena-score-name")
    assert.match(await score.innerText(), /^\d+$/)
    assert.ok(await icon.evaluate((canvas) => {
      const ctx = canvas.getContext("2d")
      return ctx.getImageData(54, 12, 1, 1).data[3] > 0 && ctx.getImageData(12, 12, 1, 1).data[3] === 0
    }))
    assert.equal(await tankName.evaluate((name) => getComputedStyle(name).fontSize), "20px")
    assert.equal(await tankName.evaluate((name) => getComputedStyle(name).fontWeight), "800")
    const iconBox = await icon.boundingBox()
    const scoreBox = await score.boundingBox()
    assert.ok(scoreBox.x >= iconBox.x + iconBox.width)
    assert.ok(Math.abs(scoreBox.y + scoreBox.height / 2 - iconBox.y - iconBox.height / 2) < 1)
    const nameBox = await tankName.boundingBox()
    assert.ok(nameBox.y >= iconBox.y + iconBox.height)
    assert.equal(await tankName.evaluate((name) => getComputedStyle(name).clipPath), "none")
    const matchFullscreen = inviteHost.locator("#fullscreenBtn")
    await matchFullscreen.click()
    await inviteHost.waitForFunction(() => document.fullscreenElement &&
      document.getElementById("fullscreenBtn").getAttribute("aria-busy") === "false")
    const fullscreenIcon = await icon.boundingBox()
    assert.ok(fullscreenIcon.width > 76)
    assert.ok(await tankName.evaluate((name) => parseFloat(getComputedStyle(name).fontSize) > 28))
    await matchFullscreen.click()
    await inviteHost.waitForFunction(() => !document.fullscreenElement &&
      document.getElementById("fullscreenBtn").getAttribute("aria-busy") === "false")

    await inviteHost.locator("#arenaWrap").evaluate((arena) => {
      arena.style.setProperty("--arena-gutter", "90px")
    })
    await inviteHost.waitForFunction(() =>
      getComputedStyle(document.querySelector("#arenaScoresLeft .arena-score-name")).clipPath !== "none",
    )
    assert.match(await score.innerText(), /^\d+$/)
    await inviteHost.setViewportSize({ width: 390, height: 740 })
    await inviteHost.locator("#miniScores").waitFor()
    assert.match(await inviteHost.locator("#miniScores .mini-score").first().getAttribute("aria-label"), /：\d+ 分/)
    assert.equal(await inviteHost.locator("#arenaScoresLeft").isHidden(), true)
    const infinityPilot = await player("InfinityPilot")
    await infinityPilot.evaluate(() =>
      window.leqraInfinity.start("offline", {
        name: "InfinityPilot",
        roomRules: { infinity: true, infinityRandomBots: false },
      }),
    )
    const infinity = infinityPilot.locator("#infiniteArena[open]")
    await infinity.waitFor()
    const infinityStage = await infinity.locator(".infinite-stage").boundingBox()
    const infinityStatus = await infinity.locator("#infiniteStatusbar").boundingBox()
    const infinityLoadout = await infinity.locator(".infinite-underbar").boundingBox()
    const infinityDialog = await infinity.boundingBox()
    assert.ok(infinityStatus.y + infinityStatus.height <= infinityStage.y)
    assert.ok(infinityLoadout.y + infinityLoadout.height <= infinityStage.y)
    assert.ok(Math.abs(infinityStage.y + infinityStage.height - infinityDialog.y - infinityDialog.height) < 1)
    const infinityToggle = infinity.locator("#matchHeaderToggle")
    await infinityToggle.click()
    assert.equal(await infinity.locator("#infiniteStatusbar").isHidden(), true)
    assert.ok((await infinity.locator(".infinite-stage").boundingBox()).height > infinityStage.height)
    await infinityToggle.click()
    assert.equal(await infinity.locator("#infiniteStatusbar").isVisible(), true)
    assert.deepEqual(errors, [])
    console.log("Public directory, invited room play, and filtered round leaderboard passed.")
  } finally {
    await browser.close()
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
