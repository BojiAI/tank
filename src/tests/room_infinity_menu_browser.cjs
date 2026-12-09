"use strict"
// Optional live browser regression: use an isolated loopback backend and --disposable.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto"),
  { chromium } = require("playwright")
const { assetPath } = require("./web_assets.cjs")
const args = process.argv.slice(2),
  address = args.find((value) => /^https?:/.test(value))
if (!args.includes("--disposable") || !address)
  throw Error("Supply an isolated loopback backend URL and --disposable.")
const url = new URL(address)
if (
  !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
  url.username ||
  url.password ||
  url.search ||
  url.hash ||
  url.pathname !== "/"
)
  throw Error("Only a loopback origin without credentials, path or query is allowed.")
const root = path.resolve(__dirname, "../.."),
  origin = url.origin,
  out = process.env.LEQRA_BROWSER_OUTPUT
    ? path.resolve(process.env.LEQRA_BROWSER_OUTPUT)
    : fs.mkdtempSync(path.join(os.tmpdir(), "leqra-room-infinity-menu-"))
fs.mkdirSync(out, { recursive: true })
const current = fs.readFileSync(assetPath("game.js"), "utf8"),
  assetPrefix =
    "/" +
    path
      .relative(path.join(root, "src/web"), path.dirname(assetPath("game.js")))
      .split(path.sep)
      .join("/") +
    "/"
const profiles = [
  { name: "desktop", width: 1440, height: 1000, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
  { name: "mobile-landscape", width: 844, height: 390, mobile: true },
]
const checks = [],
  measurements = [],
  errors = []
const run = crypto.randomBytes(4).toString("hex")
let serial = 0
const assert = (ok, label) => {
  if (!ok) throw Error(label)
  checks.push(label)
}
;(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ["--disable-features=LocalNetworkAccessChecks"],
  })
  const contexts = []
  async function make(profile, name, query = "") {
    const context = await browser.newContext({
      viewport: { width: profile.width, height: profile.height },
      isMobile: profile.mobile,
      hasTouch: profile.mobile,
      deviceScaleFactor: profile.mobile ? 2 : 1,
      serviceWorkers: "block",
    })
    contexts.push(context)
    await context.addInitScript((name) => {
      localStorage.setItem("leqra.introTour.v1", "1")
      localStorage.setItem("leqra.name", name)
      localStorage.setItem("leqra.local2Name", name + "W")
      localStorage.setItem("leqra.infinityOnline", "0")
      localStorage.setItem("leqra.infinityOffline", "0")
      window.__copied = ""
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text) => {
            window.__copied = text
          },
        },
      })
    }, name)
    const page = await context.newPage()
    page.on("pageerror", (e) => errors.push(e.message))
    await page.route("**/*", async (route) => {
      const request = route.request(),
        u = new URL(request.url())
      if (request.method() !== "GET") return route.continue()
      const file =
        u.pathname === "/"
          ? root + "/src/web/index.html"
          : u.pathname.startsWith(assetPrefix)
            ? path.join(root, "src/web", u.pathname)
            : ""
      if (!file || !fs.existsSync(file)) return route.continue()
      let body = fs.readFileSync(file)
      if (file.endsWith("/game.js")) body = Buffer.from(current)
      const contentType =
        { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(file)] ||
        "application/octet-stream"
      return route.fulfill({ status: 200, contentType, body })
    })
    await page.goto(origin + "/?test=1" + query)
    await page.waitForFunction(() => window.__test && window.leqraIdentity)
    return page
  }
  async function capture(page, label) {
    await page.evaluate(() => {
      for (const node of document.querySelectorAll(
        "#roomScreen,#roomScreen>.net-intro,#roomScreen>.net-content",
      ))
        node.scrollTop = 0
      document.scrollingElement.scrollTop = 0
    })
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    const data = await page.evaluate(() => {
      const ids = [
        "arenaWrap",
        "roomScreen",
        "roomTitle",
        "startRoomBtn",
        "readyBtn",
        "copyInviteBtn",
        "roomSettings",
        "roomModeChoices",
        "roomTeamMode",
        "roomMapSizeLabel",
        "roomMapSize",
        "roomPortraitLabel",
        "roomPortraitHelp",
        "roomRulesBtn",
        "roomPresetsBtn",
        "roomPlayers",
        "roomControlsBtn",
      ]
      const geometry = {}
      for (const id of ids) {
        const n = document.getElementById(id)
        if (n && !n.hidden) {
          const r = n.getBoundingClientRect()
          geometry[id] = { x: r.x, y: r.y, width: r.width, height: r.height }
        }
      }
      return {
        geometry,
        roomSize: [
          document.getElementById("roomScreen").clientWidth,
          document.getElementById("roomScreen").clientHeight,
        ],
        inviteHidden: document.getElementById("copyInviteBtn").hidden,
        publicHeader: !document.getElementById("infinityPreviewBar").hidden,
        p2: __test.online.roomData?.players.some((p) => p.kind === "local"),
      }
    })
    await page.screenshot({ path: path.join(out, label + ".png"), fullPage: true })
    fs.writeFileSync(path.join(out, label + ".json"), JSON.stringify(data, null, 2))
    return data
  }
  function compare(a, b, label, strict) {
    let max = 0
    const missing = []
    for (const [id, rect] of Object.entries(a.geometry)) {
      if (!b.geometry[id]) {
        missing.push(id)
        continue
      }
      for (const k of ["x", "y", "width", "height"])
        max = Math.max(max, Math.abs(rect[k] - b.geometry[id][k]))
    }
    const item = { label, maxDifference: max, missing, beforeSize: a.roomSize, afterSize: b.roomSize }
    measurements.push(item)
    if (strict)
      assert(max < 0.2 && missing.length === 0, label + " retains every measured menu/control rectangle")
  }
  try {
    for (const profile of profiles) {
      const tag = profile.name,
        host = await make(profile, "H" + run + ++serial)
      await host.evaluate(() => __test.addRoomSeat("local"))
      await host.evaluate(() => (document.getElementById("roomSettings").open = true))
      const localFixed = await capture(host, tag + "-local-fixed")
      await host.locator('[data-room-mode="infinity"]').click()
      await host.waitForFunction(() => __test.currentRules().infinity)
      const localInfinity = await capture(host, tag + "-local-infinity")
      compare(localFixed, localInfinity, tag + " localP1P2", true)
      await host.locator('[data-room-mode="elimination"]').click()
      await host.waitForFunction(() => !__test.currentRules().infinity)
      await host.locator("#copyInviteBtn").click()
      await host.waitForFunction(() => __test.online.connected && __test.phase === "onlineLobby")
      const code = await host.evaluate(() => __test.online.code)
      const guest = await make(profile, "G" + run + ++serial, "&room=" + encodeURIComponent(code))
      await guest.locator("#joinRoomBtn").click()
      await guest.waitForFunction(() => __test.online.connected && __test.phase === "onlineLobby")
      for (const p of [host, guest])
        await p.evaluate(() => (document.getElementById("roomSettings").open = true))
      const fixedHost = await capture(host, tag + "-host-fixed"),
        fixedGuest = await capture(guest, tag + "-guest-fixed")
      await host.locator('[data-room-mode="infinity"]').click()
      await Promise.all([
        host.waitForFunction(() => __test.currentRules().infinity),
        guest.waitForFunction(() => __test.currentRules().infinity),
      ])
      const infinityHost = await capture(host, tag + "-host-infinity"),
        infinityGuest = await capture(guest, tag + "-guest-infinity")
      compare(fixedHost, infinityHost, tag + " host", true)
      compare(fixedGuest, infinityGuest, tag + " guest with hostP2", true)
      assert(
        !infinityHost.publicHeader && !infinityGuest.publicHeader,
        tag + " ROOM Infinity keeps the fixed lobby header",
      )
      assert(
        !infinityHost.inviteHidden && !infinityGuest.inviteHidden,
        tag + " ROOM Infinity keeps the shared room invitation",
      )
      assert(infinityHost.p2 && infinityGuest.p2, tag + " both lobby views retain the real P2 roster")
      await host.locator('[data-room-mode="elimination"]').click()
      await Promise.all([
        host.waitForFunction(() => !__test.currentRules().infinity),
        guest.waitForFunction(() => !__test.currentRules().infinity),
      ])
      compare(fixedHost, await capture(host, tag + "-host-restored"), tag + " restored host", true)
      compare(fixedGuest, await capture(guest, tag + "-guest-restored"), tag + " restored guest", true)
      await host.locator('[data-room-mode="infinity"]').click()
      await Promise.all([
        host.waitForFunction(() => __test.currentRules().infinity),
        guest.waitForFunction(() => __test.currentRules().infinity),
      ])
      await host.locator("#copyInviteBtn").click()
      const copied = await host.evaluate(() => __copied)
      const invite = new URL(copied)
      assert(
        invite.searchParams.get("room") === code && !invite.searchParams.has("spectate"),
        tag + " copy invitation link opens the same room without choosing a role",
      )
      const viewer = await make(
        profile,
        "V" + run + ++serial,
        "&room=" + encodeURIComponent(code) + "&spectate=1",
      )
      await viewer.locator("#joinRoomBtn").click()
      await viewer.waitForFunction(() => __test.online.connected && __test.online.spectating)
      assert(
        await viewer.evaluate(
          () =>
            __test.online.roomData.spectators.some((p) => p.id === __test.online.id) &&
            !__test.online.roomData.players.some((p) => p.id === __test.online.id),
        ),
        tag + " spectator invite joins only the gallery",
      )
      await guest.locator("#readyBtn").click()
      await host.waitForFunction(() => !document.getElementById("startRoomBtn").disabled)
      await host.locator("#startRoomBtn").click()
      await host.waitForFunction(() => document.getElementById("infiniteArena").open)
      await viewer.waitForFunction(
        () =>
          __test.online.roomData.infinityActive &&
          document.getElementById("infiniteArena").open &&
          document.getElementById("infiniteArena").dataset.spectating === "true",
      )
      assert(
        await viewer.evaluate(() => __test.online.spectating && leqraInfinity.localPilots().length === 0),
        tag + " active Infinity spectator opens a genuine read-only arena view",
      )
    }
    assert(errors.length === 0, "No browser runtime errors")
  } catch (e) {
    errors.push(e.message)
    process.exitCode = 1
  } finally {
    for (const context of contexts) await context.close()
    await browser.close()
    fs.writeFileSync(out + "/report.json", JSON.stringify({ checks, measurements, errors }, null, 2))
    console.log(JSON.stringify({ checks: checks.length, measurements, errors, out }))
  }
})()
