"use strict"
const assert = require("node:assert/strict")
const { spawnSync } = require("node:child_process")
const { createHash, randomBytes } = require("node:crypto")
const { resolve } = require("node:path")
const { chromium } = require("playwright")

// The disposable fixture gets the digest. Only its local test client needs the key.
if (process.argv[2] !== "--fixture") {
  const key = randomBytes(32).toString("base64url")
  const fixture = spawnSync("./ci/with-native-fixture.sh", [process.execPath, __filename, "--fixture"], {
    cwd: resolve(__dirname, "../.."),
    env: {
      ...process.env,
      LEQRA_ACCESS_MODE: "host-only",
      LEQRA_HOST_KEY_SHA256: createHash("sha256").update(key).digest("hex"),
      BOJI_FIXTURE_HOST_KEY: key,
    },
    stdio: "inherit",
  })
  if (fixture.error) throw fixture.error
  process.exitCode = fixture.status ?? 1
} else {
  checkHost().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}

async function checkHost() {
  const origin = process.env.LEQRA_NATIVE_FIXTURE_URL
  const key = process.env.BOJI_FIXTURE_HOST_KEY
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const context = await browser.newContext({
      permissions: ["clipboard-read", "clipboard-write"],
      serviceWorkers: "block",
    })
    const host = await context.newPage()
    await host.goto(origin)
    await host.evaluate(() =>
      localStorage.setItem(
        "leqra.platform.seat.0",
        JSON.stringify({ session: "former-email-login", account_id: "former-account", callsign: "前一账号" }),
      ),
    )
    await host.reload()
    await host.getByRole("link", { name: "游客入房" }).waitFor()
    assert.equal(await host.locator("[data-boji-publish]").isVisible(), false)
    await host.getByRole("button", { name: "房主登录" }).click()
    assert.equal(await host.locator("#emailLoginForm").isVisible(), false)
    const field = host.getByLabel("房主密钥", { exact: true })
    assert.equal(await field.getAttribute("type"), "password")
    const button = host.getByRole("button", { name: "登录房主账号" })
    await field.fill("wrong")
    const rejected = host.waitForResponse((r) => new URL(r.url()).pathname === "/api/platform/host/login")
    await button.click()
    assert.equal((await rejected).status(), 401)
    assert.equal(await field.inputValue(), "")
    await field.fill(key)
    await button.click()
    await host.locator("#platformNotice").filter({ hasText: "房主已登录，可以创建房间。" }).waitFor()
    assert.equal(await field.inputValue(), "")
    assert.equal(await host.locator("#platformDelete").isVisible(), false)
    const storedKey = await host.evaluate(
      (secret) =>
        [localStorage, sessionStorage].some((s) => Object.values(s).some((v) => v.includes(secret))),
      key,
    )
    assert.equal(storedKey, false)
    await host.reload()
    await host.getByRole("button", { name: "BOJI 房主" }).waitFor()
    await host.locator("[data-boji-publish]").click()
    await host.waitForFunction(() => window.leqra.getState().room?.listed && !window.bojiHome.isHome())
    await host.locator("#roomSettingsBtn").click()
    await host.getByRole("button", { name: "邀请好友", exact: true }).click()
    const dialog = host.getByRole("dialog", { name: "房间邀请" })
    await dialog.getByRole("button", { name: "复制邀请链接", exact: true }).click()
    await host.locator("#guestInviteNotice").filter({ hasText: "已复制" }).waitFor()
    const invite = await host.evaluate(() => navigator.clipboard.readText())
    const target = new URL(invite)
    assert.equal(target.origin, origin)
    assert.equal(target.searchParams.get("room"), await host.evaluate(() => window.leqra.getState().room.code))
    const invitation = new URLSearchParams(target.hash.slice(1))
    assert.equal(invitation.get("entry"), "room")
    assert.match(invitation.get("invite"), /^[A-Za-z0-9_-]+$/)
    const viewer = await browser.newPage({ serviceWorkers: "block" })
    await viewer.goto(invite)
    await viewer.locator("#joinDialog").waitFor()
    await viewer.locator("#pilotName").fill("看台游客")
    await viewer.locator("#joinRoomBtn").click()
    await viewer.locator("#readyBtn").click()
    await host.waitForFunction(() =>
      window.leqra.getState().room.players.some((p) => p.name.startsWith("看台游客") && p.ready),
    )
    assert.equal(await viewer.evaluate(() => window.leqraPlatform.account(0)), null)
    console.log("Host-only login, persisted session, room creation and anonymous guest readiness passed.")
  } finally {
    await browser.close()
  }
}
