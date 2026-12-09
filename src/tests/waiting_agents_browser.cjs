// Run with ci/with-native-fixture.sh node src/tests/waiting_agents_browser.cjs.
const assert = require("node:assert/strict")
const { chromium } = require("playwright")

async function main() {
  const origin = process.env.LEQRA_NATIVE_FIXTURE_URL
  assert.match(origin || "", /^http:\/\/127\.0\.0\.1:\d+$/)
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] })
    const host = await context.newPage()
    await host.goto(origin)
    await host.evaluate(async () => {
      const email = "staging-host@example.test"
      await window.leqraPlatform.requestCode(email)
      const mailbox = await fetch("/_fixture/mailbox", { method: "POST", body: JSON.stringify({ email }) })
      await window.leqraPlatform.verify(0, email, (await mailbox.json()).code)
      await window.leqraPlatform.setCallsign(0, "Staging Host")
    })
    await host.getByRole("button", { name: "创建房间", exact: true }).click()
    await host.getByRole("button", { name: "Agent 邀请", exact: true }).click()
    await host.locator("#copyGuestInviteBtn").click()
    await host.locator("#guestInviteNotice").filter({ hasText: "已复制" }).waitFor()
    const instruction = await host.evaluate(() => navigator.clipboard.readText())
    const invite = JSON.parse(instruction.split("参数：")[1])
    await host.locator('[data-close-dialog="guestInviteDialog"]').click()
    const initial = await context.request.post(origin + "/api/guest/join", { data: { ...invite, nickname: "First" } })
    assert.ok(initial.ok())
    const { seat_token: token } = await initial.json()
    const upload = await context.request.post(origin + "/api/guest/strategy", {
      headers: { Authorization: "Bearer " + token },
      data: { source: "{}", model: "Fixture", ready: true },
    })
    assert.ok(upload.ok())
    const scriptID = (await upload.json()).script_participant_id
    assert.match(scriptID, /^rule-[A-Za-z0-9_-]+$/)
    const recordHref = "/?script=" + scriptID + "#rounds"
    await host.waitForFunction(() => ["countdown", "playing"].includes(window.leqra.getState().phase))
    const guest = await browser.newPage()
    const url = origin + "/agent/play#" + new URLSearchParams({ room: invite.room_code, invite: invite.invite_token })
    await guest.goto(url)
    await guest.getByLabel("昵称（可选）").fill("Late")
    await guest.getByRole("button", { name: "加入房间" }).click()
    await guest.locator("#seatState").getByText("下场备战，待上传策略", { exact: true }).waitFor()
    await host.getByRole("button", { name: "下场备战 1", exact: true }).click()
    const staging = host.getByRole("dialog", { name: "下场备战" })
    await staging.getByText("Late", { exact: true }).waitFor()
    await staging.getByText("待上传脚本", { exact: true }).waitFor()
    assert.equal(await host.evaluate(() => {
      const { room, tanks } = window.leqra.getState()
      return room.spectators.some(p => p.name === "Late") || room.players.some(p => p.name === "Late") ||
        tanks.some(p => p.name === "Late")
    }), false)
    await guest.getByLabel("CEL 策略源码").fill("{}")
    await guest.locator("#model").fill("Fixture")
    await guest.getByRole("button", { name: "提交策略并准备" }).click()
    await guest.locator("#seatState").getByText("下场备战，已准备", { exact: true }).waitFor()
    await guest.locator("#queuedRecord").waitFor()
    assert.equal(await guest.locator("#queuedRecord").getAttribute("href"), recordHref)
    assert.equal(await guest.locator("#activeRecord").isHidden(), true)
    await staging.getByText("已准备", { exact: true }).waitFor()
    await staging.getByRole("button", { name: "关闭" }).click()
    await host.locator("#pauseBtn").click()
    await host.locator("#returnRoomBtn").click()
    await host.getByRole("dialog").getByRole("button", { name: "结束对战", exact: true }).click()
    await host.waitForFunction(() => {
      const { room } = window.leqra.getState()
      return room?.players.some(p => p.name === "Late" && p.ready && p.script === "active") &&
        !room.waitingAgents?.length
    })
    assert.equal(await host.locator("#waitingAgentsBtn").isHidden(), true)
    await guest.locator("#activeRecord").waitFor()
    assert.equal(await guest.locator("#activeRecord").getAttribute("href"), recordHref)
    assert.equal(await guest.locator("#queuedRecord").isHidden(), true)
    console.log("Independent staging, guest preparation and automatic promotion passed.")
  } finally {
    await browser.close()
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
