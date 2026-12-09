"use strict"
const assert = require("node:assert/strict")
const { readFileSync } = require("node:fs")
const { test } = require("node:test")
const vm = require("node:vm")
const { extractFunction } = require("./source_helpers.cjs")
const { assetPath } = require("./web_assets.cjs")

const bind = extractFunction(readFileSync(assetPath("boji-lobby.js"), "utf8"), "bindGuestInvites")
function control() {
  const handlers = {}
  return {
    value: "",
    addEventListener(name, fn) {
      handlers[name] = fn
    },
    click() {
      return handlers.click()
    },
    showModal() {
      this.open = true
    },
    close() {
      this.open = false
      handlers.close()
    },
    focus() {},
    select() {
      this.selected = true
    },
  }
}
function boot() {
  const nodes = new Map(),
    entry = control(),
    sent = [],
    copied = []
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, control())
    return nodes.get(id)
  }
  const clipboard = { writeText: async (text) => copied.push(text) }
  const invites = vm.runInNewContext(bind + "\nbindGuestInvites()", {
    $,
    document: { querySelectorAll: () => [entry] },
    navigator: { clipboard },
    URL,
    URLSearchParams,
    location: { origin: "https://arena.test" },
    actions: { guestInvite: (enabled) => sent.push(enabled) },
    setTimeout: () => 1,
    clearTimeout() {},
  })
  return { invites, $, entry, clipboard, sent, copied }
}
const room = { code: "Stream", rules: {} }
const receipt = {
  type: "guest_invite",
  enabled: true,
  invite: "demo-invite",
  room: room.code,
  prompt: "访问 {{BOJI_ORIGIN}}/agent/guest。邀请 abc。",
}

test("host invitation shows and copies the server's instruction and revokes the published invite", async () => {
  const { invites, $, entry, clipboard, sent, copied } = boot()
  const copy = $("copyGuestInviteBtn"),
    revoke = $("revokeGuestInviteBtn"),
    field = $("guestInvitePrompt")
  invites.room(null)
  assert.equal(entry.hidden, true)
  invites.room(room)
  entry.click()
  assert.deepEqual(sent, [true])
  assert.equal(copy.disabled, true)
  invites.reply(receipt)
  invites.room({ ...room, guestInviteEnabled: true })
  const expected = "访问 https://arena.test/agent/guest。邀请 abc。"
  assert.equal(field.value, expected)
  await copy.click()
  assert.deepEqual(copied, [expected])
  assert.equal($("copyGuestPlayerLink").hidden, true)
  clipboard.writeText = async () => {
    throw Error("denied")
  }
  await copy.click()
  assert.ok(field.selected)
  assert.match($("guestInviteNotice").textContent, /手动复制/)
  revoke.click()
  assert.deepEqual(sent, [true, false])
  assert.equal(field.value, "")
  invites.reply({ type: "guest_invite", room: room.code, enabled: false })
  assert.equal(revoke.hidden, true)
  assert.match($("guestInviteNotice").textContent, /已撤销/)
})

test("a changed room or lost host role discards a pending private invitation", () => {
  const { invites, $, entry } = boot()
  const dialog = $("guestInviteDialog"),
    field = $("guestInvitePrompt")
  invites.room(room)
  entry.click()
  invites.room({ ...room, code: "Different" })
  invites.reply(receipt)
  assert.equal(dialog.open, false)
  assert.equal(field.value, "")
  invites.room(room)
  entry.click()
  invites.reply({ type: "error", action: "guest_invite", message: "房主已变更" })
  assert.equal($("guestInviteNotice").textContent, "房主已变更")
  invites.room(null)
  assert.equal(entry.hidden, true)
  invites.reply(receipt)
  assert.equal(field.value, "")
})

test("an existing invitation can be revoked after switching to Infinity", () => {
  const { invites, $, entry, sent } = boot()
  const infinity = { ...room, rules: { infinity: true } }
  invites.room(infinity)
  assert.equal(entry.hidden, true)
  invites.room({ ...infinity, guestInviteEnabled: true })
  assert.equal(entry.hidden, false)
  entry.click()
  assert.equal($("copyGuestInviteBtn").hidden, true)
  $("revokeGuestInviteBtn").click()
  assert.deepEqual(sent, [false])
})


test("the human invitation copies one role-neutral link and keeps the Agent command separate", async () => {
  const { invites, $, copied } = boot()
  invites.room(room)
  assert.equal(invites.openHuman(), true)
  assert.equal($("copyGuestInviteBtn").hidden, true)
  assert.equal($("copyGuestPlayerLink").hidden, false)
  invites.reply(receipt)
  await $("copyGuestPlayerLink").click()
  const link = new URL(copied[0])
  assert.equal(link.searchParams.get("room"), room.code)
  assert.equal(link.searchParams.has("spectate"), false)
  const fragment = new URLSearchParams(link.hash.slice(1))
  assert.equal(fragment.get("invite"), receipt.invite)
  assert.equal(fragment.get("entry"), "room")
})
