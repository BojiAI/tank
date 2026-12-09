// Run with ci/with-native-fixture.sh. The training client needs no room or account.
const assert = require("node:assert/strict")
const { chromium } = require("playwright")

async function main() {
  const origin = process.env.LEQRA_NATIVE_FIXTURE_URL
  assert.match(origin || "", /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const context = await browser.newContext({ permissions: ["clipboard-write", "clipboard-read"] })
    const page = await context.newPage()
    const errors = []
    page.on("pageerror", (error) => errors.push(error.message))
    await page.goto(origin + "/training")
    await page.waitForURL(origin + "/#training")
    const lobby = page.getByRole("link", { name: "游戏大厅", exact: true })
    const entry = page.getByRole("link", { name: "训练场", exact: true })
    await lobby.click()
    await page.locator("#bojiLanding").waitFor()
    assert.equal(await page.locator("#eliminationTrial").count(), 0)
    await entry.click()
    await page.waitForURL(origin + "/#training")
    await page.locator("#bojiTrainingPage").waitFor()
    assert.equal(await entry.getAttribute("aria-current"), "page")
    const run = page.getByRole("button", { name: "开始训练" })
    const source = page.getByLabel("CEL 策略源码")
    const difficulty = page.getByLabel("陪练难度")
    const seed = page.getByLabel("地图编号")
    assert.equal(await run.isDisabled(), true)
    assert.equal(await source.inputValue(), "")
    assert.equal(await difficulty.inputValue(), "normal")
    assert.equal(await seed.inputValue(), "")
    assert.equal(await page.getByRole("link", { name: "接口手册" }).getAttribute("href"), "/agent/strategy-guide")
    await page.getByRole("button", { name: "复制 Agent 训练指令" }).click()
    const prompt = await page.evaluate(() => navigator.clipboard.readText())
    assert.ok(prompt.includes(origin + "/mcp") && prompt.includes("train_elimination_strategy"))
    assert.ok(prompt.includes('{"opponent":"normal"}') && prompt.includes("省略 seed"))
    assert.ok(!prompt.includes("join_room"))

    const before = await page.request.get(origin + "/api/rounds/leaderboard?source=online")
    const originalBoard = await before.json()
    const sourceLimit = Number(await source.getAttribute("data-max-bytes"))
    assert.equal(sourceLimit, 32 * 1024)
    const padding = sourceLimit - 5 // Comment prefix, newline and empty CEL object.
    const fullSource = "//" + "界".repeat(Math.floor(padding / 3)) + " ".repeat(padding % 3) + "\n{}"
    await source.fill(fullSource + " ")
    await run.click()
    assert.equal(await source.evaluate((field) => field.validity.customError), true)
    await source.fill(fullSource)
    await page.reload()
    assert.equal(await source.inputValue(), fullSource)
    const [response] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/training/elimination"),
      run.click(),
    ])
    assert.deepEqual(response.request().postDataJSON(), { source: fullSource, opponent: "normal" })
    assert.equal(response.status(), 200)
    const data = await response.json()
    assert.equal(data.status, "complete")
    assert.deepEqual(data.rounds.map((r) => r.start), Array.from({ length: 16 }, (_, i) => i % 2 + 1))
    const report = page.getByRole("region", { name: "训练结果" })
    await report.waitFor()
    assert.ok((await report.innerText()).includes("起始地图 " + data.seed))
    assert.ok((await report.innerText()).includes(data.totals.wins + " 胜 " + data.totals.losses + " 负 " + data.totals.draws + " 平"))
    const rows = report.locator("tbody tr")
    assert.equal(await rows.count(), 16)
    for (const [i, round] of data.rounds.entries()) {
      assert.equal(await rows.nth(i).locator("th").textContent(), String(round.seed))
      const stats = await rows.nth(i).locator("td").allTextContents()
      assert.deepEqual(stats.slice(3), [round.stats.eliminations, round.stats.deaths, round.stats.selfDestructs].map(String))
    }
    for (const width of [320, 390, 621, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "training report overflows at " + width)
    }
    const after = await page.request.get(origin + "/api/rounds/leaderboard?source=online")
    assert.deepEqual(await after.json(), originalBoard)
    await report.getByRole("button", { name: "复用这组地图" }).click()
    assert.equal(await seed.inputValue(), String(data.seed))
    await difficulty.selectOption("hard")

    const privateDraft = '{"fire":false}'
    await source.fill(privateDraft)
    await page.getByRole("button", { name: "复制 Agent 训练指令" }).click()
    const configured = await page.evaluate(() => navigator.clipboard.readText())
    assert.ok(configured.includes(JSON.stringify({ opponent: "hard", seed: data.seed })))
    assert.ok(!configured.includes(privateDraft))
    const completedRows = await rows.allTextContents()

    // Exercise retry feedback even if this machine is too slow to encounter the real cooldown.
    await page.route("**/api/training/elimination", async (route) => {
      const request = route.request().postDataJSON()
      if (request.source === privateDraft) {
        assert.deepEqual(request, { source: privateDraft, opponent: "hard", seed: data.seed })
        await route.fulfill({ status: 429, contentType: "application/json", headers: { "Retry-After": "2" },
          body: JSON.stringify({ message: "训练场正忙。" }) })
      } else {
        assert.equal(request.source, "{")
        await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ message: "CEL 语法错误" }) })
      }
    })
    await run.click()
    await page.locator("#notice").filter({ hasText: "2 秒后重试" }).waitFor()
    assert.ok(await run.isEnabled())
    const previous = page.getByRole("region", { name: "上次训练报告" })
    assert.deepEqual(await previous.locator("tbody tr").allTextContents(), completedRows)
    await source.fill("{")
    await seed.fill("")
    await run.click()
    await page.locator("#notice").filter({ hasText: "本次训练未完成。CEL 语法错误" }).waitFor()
    assert.deepEqual(await previous.locator("tbody tr").allTextContents(), completedRows)
    await previous.getByRole("button", { name: "复用这组地图" }).click()
    assert.equal(await seed.inputValue(), String(data.seed))
    await source.fill(privateDraft)

    await page.setViewportSize({ width: 360, height: 760 })
    await lobby.click()
    await page.waitForURL(origin + "/#lobby")
    for (const width of [320, 390, 621, 660, 760]) {
      await page.setViewportSize({ width, height: 760 })
      assert.ok(await entry.isVisible())
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "lobby overflows at " + width)
    }
    await page.setViewportSize({ width: 360, height: 760 })
    await entry.click()
    await previous.waitFor()
    assert.equal(await source.inputValue(), privateDraft)
    assert.deepEqual(await previous.locator("tbody tr").allTextContents(), completedRows)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.deepEqual(errors, [])
    console.log("Guest trained 16 rounds across 8 maps, reused the map series, and returned through the mobile lobby.")
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
