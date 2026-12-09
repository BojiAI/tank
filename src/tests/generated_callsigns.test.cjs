"use strict"
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  vm = require("node:vm")
const { readFileSync } = require("node:fs"),
  { assetPath } = require("./web_assets.cjs")
function boot() {
  const window = {}
  vm.runInNewContext(readFileSync(assetPath("callsigns.js"), "utf8"), { window })
  return { api: window.leqraCallsigns }
}

test("only Bot-word prefixes are reserved, and public bot formats remain unchanged", () => {
  const { api } = boot()
  for (const name of ["Bot RUST", "bOt 7", "Bot 7 - Godlike", "B\u0301ot RUST", "  BOT  0001  ", "Bot"])
    assert.equal(api.reserved(name), true, name)
  for (const name of ["Botanist", "RUST", "Godlike Bot 7", "GODLIKE 7", "godlike-7", "BOT\tPILOT"])
    assert.equal(api.reserved(name), false, name)
  assert.equal(api.botName("RUST", true), "Bot Rust")
  assert.equal(api.botName("RUST", false), "RUST")
  assert.equal(api.botName("Bot 7", true), "Bot 7")
  assert.equal(api.botName("Bot 7 - Godlike", true), "Bot 7 - Godlike")
  assert.equal(api.botName("Godlike Bot 7", true), "Bot Godlike Bot 7")
  assert.equal(api.botName("Godlike Bot 7", false), "Godlike Bot 7")
  assert.equal(api.botName("BOT RUST VAPOR", true), "Bot Rust Vapor")
})
test("bot standings separate difficulty from numbered names while arena labels retain it", () => {
  const { api } = boot()
  for (const [key, level] of [
    ["dumb", "Dumb"],
    ["easy", "Easy"],
    ["normal", "Medium"],
    ["hard", "Hard"],
    ["godlike", "Godlike"],
  ]) {
    const full = "Bot 64 - " + level
    assert.equal(api.botName(full, true), full)
    const row = api.leaderboardBot(full, true, key)
    assert.equal(row.name, "Bot 64")
    assert.equal(row.difficulty, level)
    const legacy = api.leaderboardBot(full, true)
    assert.equal(legacy.name, "Bot 64")
    assert.equal(legacy.difficulty, level)
  }
  for (const name of ["Bot 64 - Normal", "BOT 64 - NORMAL", "Bot 64 - Medium"]) {
    assert.equal(api.botName(name, true), "Bot 64 - Medium")
    const old = api.leaderboardBot(name, true)
    assert.equal(old.name, "Bot 64")
    assert.equal(old.difficulty, "Medium")
  }
  assert.equal(api.botName("Rust - Normal", true), "Bot Rust - Normal")
  const authoritative = api.leaderboardBot("Bot 64 - Godlike", true, " NORMAL ")
  assert.equal(authoritative.name, "Bot 64")
  assert.equal(authoritative.difficulty, "Medium")
  const named = api.leaderboardBot("RUST", true, "hard")
  assert.equal(named.name, "Bot Rust")
  assert.equal(named.difficulty, "Hard")
  const unknown = api.leaderboardBot("Bot 42", true, "unknown")
  assert.equal(unknown.name, "Bot 42")
  assert.equal(unknown.difficulty, "")
  for (const name of [
    "GODLIKE 7",
    "Godlike Bot 7",
    "Bot 7 - Normal",
    "Bot 7 - Medium",
    "Normal",
    "Chill",
    "Fierce",
    "pilot#BDF3XZ - Normal",
  ]) {
    const human = api.leaderboardBot(name, false, "godlike")
    assert.equal(human.name, name)
    assert.equal(human.difficulty, "", "human labels cannot acquire a bot badge from text or metadata")
  }
})
