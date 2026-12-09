// Run through ci/with-native-fixture.sh against a fresh loopback game server.
const assert = require("node:assert/strict")
const { chromium } = require("playwright")

async function main() {
  const origin = process.env.LEQRA_NATIVE_FIXTURE_URL
  assert.match(origin || "", /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] })
    const page = await context.newPage()
    const errors = []
    page.on("pageerror", (e) => errors.push(e.message))
    const email = "onboard@example.test"
    await page.goto(origin + "/#agent")
    await page.locator("#accountDialog[open]").waitFor()
    await page.locator("#loginEmail").fill(email)
    await page.locator("#emailCodeBtn").click()
    await page.locator("#loginCode").waitFor()
    const mailbox = await page.request.post(origin + "/_fixture/mailbox", { data: { email } })
    assert.equal(mailbox.status(), 200)
    await page.locator("#loginCode").fill((await mailbox.json()).code)
    await page.locator("#verifyLoginForm button").click()
    await page.locator("#profileName").fill("OnboardPilot")
    await page.locator("#profileNameForm button").click()

    const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
    const remote = page.getByRole("button", { name: "授权远程 Agent", exact: true })
    const [authorization] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/platform/agent/remote/authorize"),
      remote.click(),
    ])
    assert.equal(authorization.status(), 200)
    const grant = await authorization.json()
    await page.locator("#platformNotice").filter({ hasText: "授权指令已复制" }).waitFor()
    const instruction = await clipboard()
    assert.equal(instruction, grant.onboarding_prompt.replaceAll("{{BOJI_ORIGIN}}", origin))
    assert.ok(instruction.includes(grant.authorization_code))
    const ownerBearer = authorization.request().headers().authorization
    assert.ok(ownerBearer.startsWith("Bearer ") && !instruction.includes(ownerBearer.slice(7)))

    // Keep the real registration and ownership check; shorten just the first UI expiry.
    const issues = []
    await page.route("**/api/platform/agent/code", async (route) => {
      const response = await route.fetch()
      assert.equal(response.status(), 200)
      const data = await response.json()
      issues.push(data)
      if (issues.length === 1) data.expires_at = Math.floor(Date.now() / 1000) + 4
      await route.fulfill({ response, json: data })
    })
    const localSetup = page.locator("#agentLocalSetup > summary")
    const copy = page.getByRole("button", { name: "复制本地接入指令" })
    assert.ok(await copy.isHidden())
    await localSetup.click()
    assert.equal(
      await page.getByRole("link", { name: "本地组件接入指南" }).getAttribute("href"),
      "/agent/setup",
    )
    const success = page.locator("#platformNotice").filter({ hasText: "接入指令已复制" })
    await copy.click()
    await success.waitFor()
    assert.ok(await page.locator("#agentNicknameForm").isHidden())
    const first = await clipboard()
    assert.equal(first, issues[0].onboarding_prompt.replaceAll("{{BOJI_ORIGIN}}", origin))
    assert.ok(first.includes(origin + "/agent/setup") && first.includes(issues[0].registration_code))
    assert.ok(!first.includes("{{BOJI_ORIGIN}}"))
    assert.match(first, /join_room/)
    assert.match(first, /set_ready/)
    assert.doesNotMatch(first, /join_ranked|排位/)
    await copy.click()
    await success.waitFor()
    assert.equal(issues.length, 1)
    assert.equal(await clipboard(), first)
    await page.getByRole("button", { name: "生成一次性注册码", exact: true }).waitFor()

    // Denied clipboard permission leaves the full fresh instruction selected for manual copy.
    await page.evaluate(() => {
      navigator.clipboard.write = async () => {
        throw new DOMException("Denied", "NotAllowedError")
      }
      navigator.clipboard.writeText = navigator.clipboard.write
    })
    await copy.click()
    await page.locator("#agentSecretRow").waitFor()
    const fallback = await page.locator("#agentSecret").inputValue()
    assert.equal(issues.length, 2)
    assert.notEqual(issues[1].registration_code, issues[0].registration_code)
    assert.equal(fallback, issues[1].onboarding_prompt.replaceAll("{{BOJI_ORIGIN}}", origin))
    assert.equal(await clipboard(), first)
    assert.equal(await success.count(), 0)
    await page.getByRole("button", { name: "重新生成一次性注册码" }).click()
    await page
      .locator("#agentSecretLabel")
      .filter({ hasText: /^一次性注册码$/ })
      .waitFor()
    assert.equal(issues.length, 3)
    assert.equal(await page.locator("#agentSecret").inputValue(), issues[2].registration_code)
    await page.locator('[data-close-dialog="accountDialog"]').click()
    await page.waitForFunction(() => !document.querySelector("#agentSecret").value)
    await page.evaluate(() => {
      window.leqraPlatformUI.openAgent()
    })
    await localSetup.click()
    await copy.waitFor()
    let releaseRequest
    let signalStarted
    const started = new Promise((resolve) => {
      signalStarted = resolve
    })
    const release = new Promise((resolve) => {
      releaseRequest = resolve
    })
    await page.route(
      "**/api/platform/agent/code",
      async (route) => {
        signalStarted()
        await release
        await route.fallback()
      },
      { times: 1 },
    )
    await copy.click()
    await started
    await page.evaluate(() => window.leqraPlatformUI.open(1))
    releaseRequest()
    await page.waitForFunction(() => !document.querySelector("#agentOnboardBtn").disabled)
    assert.equal(await page.locator("#accountTitle").textContent(), "P2 账号")
    assert.ok(!(await page.locator("#agentSecret").inputValue()))
    assert.ok(!(await page.locator("#platformNotice").textContent()))
    assert.equal(await clipboard(), first)
    // Once bound, opening the same panel exposes the separate harness-key controls.
    const bound = await page.request.post(origin + "/api/platform/agent/register", {
      data: { registration_code: issues.at(-1).registration_code, key_digest: "ab".repeat(32) },
    })
    assert.equal(bound.status(), 200)
    const { agent_id, display_name } = await bound.json()
    await page.evaluate(() => window.leqraPlatformUI.openAgent())
    await localSetup.click()
    await page.locator("#agentKeyForm").waitFor()
    assert.ok(await copy.isHidden())
    const nickname = page.getByRole("textbox", { name: "Agent 昵称" })
    const identity = page.locator("#agentIdentity")
    assert.equal(await nickname.inputValue(), display_name)
    assert.ok((await identity.textContent()).includes(agent_id))
    assert.equal(await identity.locator("img").count(), 0)
    await nickname.fill("星图")
    await page.locator("#agentKeyLabel").fill("Second harness")
    await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/platform/agent"),
      page.locator("#agentKeyForm button[type=submit]").click(),
    ])
    await page.locator("#agentSecretLabel").filter({ hasText: "登录 Key" }).waitFor()
    const key = await page.locator("#agentSecret").inputValue()
    const headers = { Authorization: "Bearer " + key }
    const avatar_base64 = await page.evaluate(() => {
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = 12
      const paint = canvas.getContext("2d")
      paint.fillStyle = "#a43c26"
      paint.fillRect(0, 0, 12, 12)
      return canvas.toDataURL("image/png").split(",")[1]
    })
    const profile = await page.request.post(origin + "/api/platform/agent/profile", {
      headers,
      data: { avatar_base64 },
    })
    assert.equal(profile.status(), 200)
    const { avatar_url } = await profile.json()
    assert.equal(await nickname.inputValue(), "星图")
    await page.getByRole("button", { name: "保存昵称" }).click()
    await page.locator("#platformNotice").filter({ hasText: "Agent 昵称已保存" }).waitFor()
    await page.evaluate(() => window.leqraPlatformUI.open(1))
    assert.ok(await nickname.isHidden())
    assert.equal(await identity.textContent(), "")
    await page.evaluate(() => window.leqraPlatformUI.openAgent())
    await nickname.waitFor()
    assert.equal(await nickname.inputValue(), "星图")
    assert.ok((await identity.textContent()).includes(agent_id))
    await page.waitForFunction(() => document.querySelector("#agentIdentity img")?.naturalWidth > 0)
    assert.equal(await identity.locator("img").getAttribute("src"), avatar_url)
    // The owner can authorize an external client for an already bound Agent.
    await page.locator("#agentRemoteLabel").fill("Chat client")
    const [nextAuthorization] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/platform/agent/remote/authorize"),
      remote.click(),
    ])
    const nextGrant = await nextAuthorization.json()
    await page.locator("#agentSecretLabel").filter({ hasText: "手动复制远程授权指令" }).waitFor()
    assert.ok((await page.locator("#agentSecret").inputValue()).includes(nextGrant.authorization_code))
    const paired = await page.request.post(origin + "/api/platform/agent/remote/exchange", {
      data: { code: nextGrant.authorization_code, key_digest: "cd".repeat(32) },
    })
    assert.equal((await paired.json()).agent_id, agent_id)
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await page.locator("#agentKeys li").filter({ hasText: "Chat client" }).waitFor()
    // URL + bearer hosts can connect without running a bootstrap program.
    await page.locator("#agentRemoteLabel").fill("Studio remote")
    await page.getByText("手动配置远程 MCP", { exact: true }).click()
    const remoteAddress = await page.locator("#agentRemoteAddress").textContent()
    assert.equal(remoteAddress, origin + "/mcp")
    const [exchanged] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/platform/agent/remote/exchange"),
      page.getByRole("button", { name: "复制远程连接密钥" }).click(),
    ])
    const access = await exchanged.json()
    assert.equal(access.agent_id, agent_id)
    await page.locator("#agentSecretLabel").filter({ hasText: "远程连接密钥" }).waitFor()
    const remoteKey = await page.locator("#agentSecret").inputValue()
    assert.match(remoteKey, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(exchanged.request().headers().authorization, undefined)
    assert.ok(!exchanged.request().postData().includes(remoteKey))
    const remoteProfile = () =>
      page.request.post(remoteAddress, {
        headers: {
          Authorization: "Bearer " + remoteKey,
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-11-25",
        },
        data: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_agent_profile", arguments: {} },
        },
      })
    const profileResponse = await remoteProfile()
    assert.equal(profileResponse.status(), 200)
    assert.equal((await profileResponse.json()).result.structuredContent.agent_id, agent_id)
    const remoteRow = page.locator("#agentKeys li").filter({ hasText: "Studio remote" })
    await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/platform/agent/revoke"),
      remoteRow.getByRole("button", { name: "撤销" }).click(),
    ])
    assert.equal((await remoteProfile()).status(), 401)
    // The owner sees their Agent's uploaded image in the authoritative room roster.
    await page.locator('[data-close-dialog="accountDialog"]').click()
    await page.evaluate(() => {
      location.hash = "#lobby"
    })
    await page.locator("[data-boji-publish]").click()
    await page.waitForFunction(() => window.leqra.getState().room?.listed)
    const login = await page.request.post(origin + "/api/platform/agent/login", {
      data: { key, game_id: "leqra" },
    })
    assert.equal(login.status(), 200)
    const socket = await page.evaluateHandle(
      (session) => {
        const ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws")
        ws.onmessage = ({ data }) => {
          const m = JSON.parse(data)
          if (m.type === "server_hello")
            ws.send(JSON.stringify({ type: "client_hello", protocol: m.protocol, version: m.version }))
          if (m.type === "client_ready")
            ws.send(
              JSON.stringify({
                type: "join",
                code: window.leqra.getState().room.code,
                game_session: session,
              }),
            )
        }
        return ws
      },
      (await login.json()).game_session,
    )
    await page.waitForFunction(() => document.querySelector("#roomRoster img.agent-avatar")?.naturalWidth > 0)
    if (!(await page.locator("#roomPlayers").evaluate((details) => details.open)))
      await page.locator("#roomPlayers > summary").click()
    const agentRow = page.locator("#roomRoster .seat-row").filter({ hasText: "星图" })
    assert.equal(await agentRow.locator("img").getAttribute("src"), avatar_url)
    const scope = await page.evaluate(() => {
      const room = window.leqra.getState().room
      return { room: room.code, member: room.players.find((p) => p.name === "星图").member }
    })
    const command = (action) =>
      socket.evaluate((ws, data) => ws.send(JSON.stringify(data)), { ...scope, ...action })
    const start = page.locator("#startRoomBtn")
    const checkHostView = async (status, canStart, control = "实时驾驶") => {
      await agentRow.locator(".member-stamp").filter({ hasText: new RegExp("^" + status + "$") }).waitFor()
      await agentRow.locator(".member-tags").getByText(control, { exact: true }).waitFor()
      assert.equal(await agentRow.locator(".member-tags").getByText("Agent", { exact: true }).count(), 1)
      assert.equal(await start.isVisible(), true)
      assert.equal(await start.isEnabled(), canStart)
      if (!canStart) assert.equal(await page.locator("#readyHint").textContent(), "正在等待参赛者准备")
    }
    await checkHostView("未准备", false)
    const cleared = await page.request.post(origin + "/api/platform/agent/profile", {
      headers,
      data: { avatar_base64: "" },
    })
    assert.equal(cleared.status(), 200)
    await command({ type: "ready", ready: true })
    await checkHostView("已准备", true)
    await page.waitForFunction(() => !document.querySelector("#roomRoster img.agent-avatar"))
    await command({ type: "ready", ready: false })
    await checkHostView("未准备", false)
    await command({ type: "script_upload", source: '{"fire":false}' })
    await checkHostView("即将自动准备", false, "策略驾驶")
    await checkHostView("已准备", true, "策略驾驶")
    await command({ type: "script_remove" })
    await checkHostView("未准备", false)
    await page.evaluate(() => window.leqraPlatformUI.open(1))
    await page.evaluate(() => window.leqraPlatformUI.openAgent())
    await nickname.waitFor()
    assert.equal(await identity.locator("img").count(), 0)
    await page.locator('[data-close-dialog="accountDialog"]').click()
    await command({ type: "ready", ready: true })
    await checkHostView("已准备", true)
    await start.click()
    await page.waitForFunction(() => window.leqra.getState().phase === "playing")
    await socket.evaluate((ws) => ws.close())
    assert.equal(await clipboard(), first)
    assert.deepEqual(errors, [])
    console.log("Agent onboarding, profile updates and host readiness controls for live and CEL play passed.")
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
