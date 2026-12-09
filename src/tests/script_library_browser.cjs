// Run with LEQRA_NATIVE_FIXTURE_SCRIPT_LIBRARY=1 ./ci/with-native-fixture.sh node src/tests/script_library_browser.cjs
const assert = require("node:assert/strict")
const { chromium } = require("playwright")

async function signIn(page, email, callsign) {
  await page.evaluate(async ({ email, callsign }) => {
    const platform = window.leqraPlatform
    await platform.requestCode(email)
    const note = await fetch("/_fixture/mailbox", { method: "POST", body: JSON.stringify({ email }) })
    await platform.verify(0, email, (await note.json()).code)
    await platform.setCallsign(0, callsign)
  }, { email, callsign })
}

async function main() {
  const origin = process.env.LEQRA_NATIVE_FIXTURE_URL
  assert.match(origin || "", /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(process.env.LEQRA_NATIVE_FIXTURE_SCRIPT_LIBRARY, "1")
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    const errors = []
    page.on("pageerror", (err) => errors.push(err.message))
    const entry = page.getByRole("link", { name: "脚本库", exact: true })
    const library = page.locator("#scriptLibraryPage")
    const rows = page.locator("#libraryScripts tr")
    const detail = page.getByRole("dialog", { name: "脚本详情" })
    const add = detail.getByRole("button", { name: "加入当前房间" })
    const save = detail.getByRole("button", { name: "保存", exact: true })
    const disabled = detail.getByLabel("停用脚本")
    const saved = detail.getByText("已保存。", { exact: true })

    await page.goto(origin + "/#scripts")
    await page.waitForURL(origin + "/#lobby")
    assert.equal(await entry.count(), 0)
    await signIn(page, "regular@example.test", "Regular")
    await page.goto(origin + "/#scripts")
    await page.waitForURL(origin + "/#lobby")
    assert.equal(await entry.count(), 0)
    await page.evaluate(() => window.leqraPlatform.logout(0))

    await signIn(page, "library-admin@example.test", "LibraryHost")
    await entry.waitFor()
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
    await page.context().setOffline(true)
    await Promise.all([
      page.waitForEvent("requestfailed", (request) => new URL(request.url()).pathname === "/api/platform/script-library/access"),
      page.reload(),
    ])
    await page.context().setOffline(false)
    await entry.waitFor({ timeout: 5000 })
    await entry.click()
    await rows.first().waitFor()
    for (const width of [320, 390, 760, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "library overflows at " + width)
    }
    assert.equal(await rows.count(), 25)
    assert.match(await rows.first().innerText(), /Fixture Model/)
    assert.match(await rows.first().innerText(), /Fixture Harness/)
    assert.match(await rows.first().innerText(), /1,500/)
    assert.match(await rows.first().innerText(), /黑铁 · 0 星/)
    await page.getByRole("button", { name: "下一页" }).click()
    await page.getByText("第 2 页", { exact: true }).waitFor()
    assert.equal(await rows.count(), 1)
    await page.getByRole("button", { name: "上一页" }).click()
    await page.getByText("第 1 页", { exact: true }).waitFor()
    await rows.first().getByRole("button").click()
    const source = detail.getByLabel("CEL 源码")
    await source.waitFor()
    assert.equal(await source.inputValue(), "// Pilot 26\n{}")
    const scriptID = await rows.first().getByRole("button").getAttribute("data-script")
    const publicRecord = detail.getByRole("link", { name: "查看公开战绩与排名" })
    assert.equal(await publicRecord.getAttribute("href"), "/?script=" + scriptID + "#rounds")
    const opening = page.context().waitForEvent("page")
    await publicRecord.click()
    const record = await opening
    await record.getByText("这份脚本暂无符合条件的战绩").waitFor()
    await record.close()
    assert.equal(await add.isVisible(), false)
    await detail.getByLabel("参赛昵称").fill("Library Pilot")
    await disabled.check()
    await save.click()
    await saved.waitFor()
    await page.keyboard.press("Escape")
    await rows.first().getByText("已停用").waitFor()
    await page.evaluate(() => window.leqraPlatform.logout(0))
    await page.waitForURL(origin + "/#lobby")
    assert.equal(await entry.count(), 0)
    assert.equal(await library.isHidden(), true)
    assert.equal(await page.locator("#librarySource").inputValue(), "")
    assert.equal(await rows.count(), 0)

    await signIn(page, "library-admin@example.test", "LibraryHost")
    await page.getByRole("button", { name: "创建房间", exact: true }).click()
    await page.locator("#rosterTools > summary").click()
    await page.getByRole("button", { name: "从脚本库添加" }).click()
    await rows.first().getByRole("button", { name: "Library Pilot" }).click()
    await add.waitFor()
    assert.ok(await add.isDisabled())
    await disabled.uncheck()
    await save.click()
    await saved.waitFor()
    await add.click()
    await library.waitFor({ state: "hidden" })
    await page.waitForFunction(() => window.leqra.getState().room?.players.some(
      (p) => p.name === "Library Pilot" && p.kind === "bot" && p.script === "active" && p.ready,
    ))
    const pilot = page.locator("#roomRoster .member-card").filter({ hasText: "Library Pilot" })
    assert.equal(await pilot.locator("[data-bot-difficulty]").count(), 0)
    await page.locator("#startRoomBtn").click()
    await page.waitForFunction(() => ["countdown", "playing"].includes(window.leqra.getState().phase))

    const cached = await page.evaluate(async () => {
      await navigator.serviceWorker.ready
      const build = document.querySelector('meta[name="leqra-build"]').content
      const cache = await caches.open("leqra-app-" + build)
      return (await cache.keys()).map((r) => new URL(r.url).pathname)
    })
    for (const asset of ["training.js", "script-library.js"]) assert.ok(cached.some((path) => path.endsWith("/" + asset)))
    assert.ok(!cached.some((path) => path.startsWith("/api/")))
    assert.deepEqual(errors, [])
    console.log("Script library permissions, logout, pagination, editing, room admission, readiness and cache passed.")
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
