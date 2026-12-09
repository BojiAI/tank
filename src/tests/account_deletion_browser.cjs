// Run through ci/with-native-fixture.sh against a fresh, loopback-only Go server.
const assert = require("node:assert/strict")
const { chromium } = require("playwright")
async function main() {
  const origin = process.env.LEQRA_NATIVE_FIXTURE_URL
  assert.match(origin || "", /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    const email = "delete-pilot@example.test"
    const errors = []
    page.on("pageerror", (error) => errors.push(error.message))
    const mailbox = async () => {
      const response = await page.request.post(origin + "/_fixture/mailbox", { data: { email } })
      assert.equal(response.status(), 200)
      return (await response.json()).code
    }
    async function register() {
      await page.goto(origin + "/account/delete")
      await page.evaluate((email) => window.leqraPlatform.requestCode(email), email)
      const code = await mailbox()
      return page.evaluate(
        async ({ email, code }) => {
          await leqraPlatform.verify(0, email, code)
          await leqraPlatform.setCallsign(0, "Delete Pilot")
          return leqraPlatform.account(0).account_id
        },
        { email, code },
      )
    }
    let previous
    for (const signed of [true, false]) {
      const id = await register()
      assert.notEqual(id, previous)
      previous = id
      if (signed) {
        await page.goto(origin)
        await page.evaluate(() => leqraPlatformUI.open(0))
        await page.getByRole("link", { name: "永久删除账号" }).click()
        await page.locator("#pilot").filter({ hasText: "Delete Pilot" }).waitFor()
      } else {
        await page.evaluate(() => leqraPlatform.logout(0))
        await page.goto(origin + "/account/delete")
        await page.locator("#email").fill(email)
      }
      await page.getByRole("button", { name: "发送删除验证码" }).click()
      await page.locator("#remove").waitFor()
      await page.locator("#code").fill(await mailbox())
      await page.getByRole("button", { name: "永久删除账号" }).click()
      assert.equal(await page.locator("#confirm").evaluate((el) => el.validity.valueMissing), true)
      await page.locator("#confirm").check()
      await page.getByRole("button", { name: "永久删除账号" }).click()
      await page.getByRole("status").filter({ hasText: "账号已永久删除" }).waitFor()
      assert.equal(await page.evaluate(() => leqraPlatform.account(0)), null)
    }
    assert.deepEqual(errors, [])
    console.log("Account deletion verified from both the game and a signed-out browser.")
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
