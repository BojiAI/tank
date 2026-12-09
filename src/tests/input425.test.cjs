"use strict"
const { extractDeclaration, extractFunction } = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict")
const { readFileSync } = require("node:fs"),
  vm = require("node:vm")
const { assetPath } = require("./web_assets.cjs")
const source = readFileSync(assetPath("game.js"), "utf8")
function declaration(name) {
  return extractFunction(source, name)
}
function boot(p2 = false, stored = null) {
  const storage = new Map(stored ? [["leqra.bindings.v1", JSON.stringify(stored)]] : [])
  const pilots = [
    { name: "Lead", color: "#32c5ff" },
    { name: "Wing", color: "#ff83bd" },
  ]
  const sandbox = {
    phase: "playing",
    mode: "room",
    combatPrefs: { mouseAim: true, mouseFire: true },
    navigator: {},
    UA: "",
    IOS_WEBKIT: false,
    touchUI: false,
    window: {},
    pilots,
    COLORS: pilots.map((p) => p.color),
    tanks: [],
    paintColor: (c) => c,
    roomMember: (id) => pilots[id],
    secondaryMember: () => (p2 ? pilots[1] : null),
    localPlayerID: () => 0,
    secondaryID: () => 1,
    savedLocalCallsign: () => pilots[1].name,
    teamColor: (id) => pilots[id].color,
    infinityPlayMode: () => "",
    keys: new Set(),
    hasLocalP2: () => p2,
    modeLabel: () => "ELIMINATION",
    modeInstructions: () => "Play",
    localStorage: { getItem: (k) => storage.get(k) || null, setItem: (k, v) => storage.set(k, v) },
  }
  vm.createContext(sandbox)
  vm.runInContext(extractDeclaration(source, "escapeHTML"), sandbox)
  for (const name of [
    "hardwareUsesP2",
    "pilotIdentity",
    "pilotIdentityHTML",
    "localPilotIdentity",
    "localPilotIdentityHTML",
    "defaultBindings",
    "validBinding",
    "validateBindings",
    "loadBindings",
    "aliasesActive",
    "keyForAction",
    "heldAction",
    "isWeaponKey",
    "isControlKey",
    "fireAliasLabels",
    "keyLabel",
    "movementKeySummary",
    "controlKeyMap",
    "controlPairActive",
    "controlSummary",
    "pilotControlHint",
    "controlKeycapsHTML",
    "controlMouseKeyHTML",
    "controlKeyHTML",
    "controlHintHTML",
    "fieldManualHTML",
    "isMobileWeb",
    "setText",
    "syncIntroTourControls",
    "syncControlIdentities",
  ])
    vm.runInContext(declaration(name), sandbox)
  sandbox.bindings = sandbox.loadBindings()
  sandbox.storage = storage
  return sandbox
}
function assign(s, player, action, code) {
  s.bindings[player][action] = code
  assert.ok(s.validateBindings(s.bindings), "the controls editor accepts this remap")
}
function owner(s, action, code, expected) {
  s.keys.clear()
  s.keys.add(code)
  for (let player = 0; player < 2; player++) {
    assert.equal(s.keyForAction(player, action, code), player === expected, code + " key owner")
    assert.equal(s.heldAction(player, action), player === expected, code + " held owner")
  }
}
const pointers =
  (...supported) =>
  (query) => ({ matches: supported.includes(query) })
function tour(s) {
  const nodes = new Map()
  s.$ = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        hidden: false,
        previousElementSibling: { hidden: false },
        setAttribute(k, v) {
          this[k] = v
        },
      })
    return nodes.get(id)
  }
  s.$("bindingGrid").querySelectorAll = () => []
  s.window.matchMedia ??= pointers("(any-pointer: fine)")
  s.syncControlIdentities()
  s.syncIntroTourControls()
  return s.$
}
const keycaps = (html) => [...html.matchAll(/<kbd(?:\s[^>]*)?>(.*?)<\/kbd>/g)].map((match) => match[1])

test("paired touchscreen desktop tour uses the active hardware bindings", () => {
  const s = boot(true)
  s.navigator = { maxTouchPoints: 5 }
  s.touchUI = true
  for (const code of ["KeyW", "ArrowUp"]) owner(s, "forward", code, 1)
  for (const code of ["KeyQ", "KeyC", "Space", "Enter"]) owner(s, "fire", code, 1)
  assert.deepEqual(Object.keys(s.controlKeyMap(0)), [])
  assert.match(s.pilotControlHint(0), /Lead \(P1\).*拖动摇杆/)
  assert.match(s.pilotControlHint(1), /Wing \(P2\).*鼠标瞄准/)
  const $ = tour(s)
  assert.deepEqual(keycaps($("introTourMoveKeys").innerHTML), ["W", "↑", "A", "←", "S", "↓", "D", "→"])
  assert.equal($("introTourTouch").hidden, true)
  assert.equal($("p1MouseFireEnabled")["aria-label"], "Wing (P2) 的鼠标开火")
  const solo = boot()
  solo.navigator = { maxTouchPoints: 5 }
  owner(solo, "forward", "KeyW", 0)
  owner(solo, "forward", "ArrowUp", 0)
  assert.match(
    solo.pilotControlHint(1, "", false, true),
    /鼠标瞄准/,
    "Infinity can supply its own paired roster",
  )
})

test("mobile tour shows touch only even with paired pilots and a fine pointer", () => {
  for (const device of [
    "iPad in desktop mode",
    "Android browser",
    "Android desktop site",
    "coarse primary pointer",
  ]) {
    const s = boot(true)
    s.navigator.maxTouchPoints = 5
    s.window.matchMedia = pointers("(any-pointer: fine)")
    if (device === "iPad in desktop mode") s.IOS_WEBKIT = true
    if (device === "Android browser") s.UA = "Mozilla/5.0 (Linux; Android 15)"
    if (device === "Android desktop site") s.navigator.userAgentData = { mobile: false, platform: "Android" }
    if (device === "coarse primary pointer")
      s.window.matchMedia = pointers("(pointer: coarse)", "(any-pointer: fine)")
    const $ = tour(s)
    assert.equal($("introTourTouch").hidden, false, device)
    assert.equal($("introTourTouchFire").hidden, false, device)
    assert.equal($("introTourTouchControls").hidden, false, device)
    assert.equal($("introTourKeyboard").hidden, true, device)
    assert.equal($("introTourKeyboardFire").hidden, true, device)
    assert.equal($("introTourDesktop").hidden, true, device)
    assert.equal($("introTourMouseFireHelp").hidden, true, device)
  }
})

test("narrow fine-pointer desktop shows only keyboard and mouse tour help", () => {
  const s = boot()
  s.touchUI = true
  const $ = tour(s)
  assert.equal($("introTourTouch").hidden, true)
  assert.equal($("introTourTouchFire").hidden, true)
  assert.equal($("introTourTouchControls").hidden, true)
  assert.equal($("introTourKeyboard").hidden, false)
  assert.equal($("introTourKeyboardFire").hidden, false)
  assert.equal($("introTourDesktop").hidden, false)
  assert.equal($("introTourMouseFireHelp").hidden, false)
})

test("tour keyboard hints use themed keycaps and current aliases without advertising the active co-pilot keys", () => {
  for (const paired of [false, true]) {
    const s = boot(paired),
      $ = tour(s),
      movement = $("introTourMoveKeys").innerHTML,
      fire = $("introTourFireKeys").innerHTML
    assert.deepEqual(
      keycaps(movement),
      paired ? ["W", "A", "S", "D"] : ["W", "↑", "A", "←", "S", "↓", "D", "→"],
    )
    assert.deepEqual(keycaps(fire), paired ? ["Q", "C"] : ["Q", "C", "SPACE", "ENTER"])
    assert.equal(
      (movement.match(/class="control-keycaps"/g) || []).length,
      4,
      "movement aliases stay grouped by direction",
    )
    assert.equal((movement.match(/class="control-alias"/g) || []).length, paired ? 0 : 4)
    assert.equal((fire.match(/class="control-alias"/g) || []).length, paired ? 1 : 3)
  }
  const s = boot()
  for (const [action, code] of Object.entries({
    forward: "KeyI",
    left: "KeyJ",
    reverse: "KeyK",
    right: "KeyL",
    fire: "KeyZ",
    fireAlt: "KeyX",
  }))
    assign(s, 0, action, code)
  for (const [action, code] of Object.entries({
    forward: "KeyU",
    left: "KeyH",
    reverse: "KeyN",
    right: "KeyO",
  }))
    assign(s, 1, action, code)
  const $ = tour(s)
  assert.deepEqual(keycaps($("introTourMoveKeys").innerHTML), ["I", "U", "J", "H", "K", "N", "L", "O"])
  assert.deepEqual(keycaps($("introTourFireKeys").innerHTML), ["Z", "X", "SPACE", "ENTER"])
  for (const key of ["W", "A", "S", "D", "Q", "C", "↑", "←", "↓", "→"])
    assert.equal(
      [...keycaps($("introTourMoveKeys").innerHTML), ...keycaps($("introTourFireKeys").innerHTML)].includes(
        key,
      ),
      false,
      "retired binding " + key + " is absent",
    )
})

test("tour omits player identities and names its sections by input device", () => {
  const html = readFileSync(require("node:path").join(__dirname, "../web/index.html"), "utf8")
  const dialog = html.match(/<dialog id="introTourDialog"[\s\S]*?<\/dialog>/)?.[0]
  assert.ok(dialog)
  assert.doesNotMatch(dialog, /introTourPilot|\bP[12]\b/i)
  const s = boot(true)
  s.navigator.maxTouchPoints = 5
  const $ = tour(s)
  for (const [section, heading, title] of [
    ["Touch", "Touch", "触控"],
    ["Keyboard", "Keyboard", "键盘"],
    ["Desktop", "Mouse", "鼠标"],
    ["TouchFire", "TouchFire", "触控"],
    ["KeyboardFire", "KeyboardFire", "键盘"],
    ["MouseFireHelp", "MouseFire", "鼠标"],
  ]) {
    const id = "introTour" + section
    assert.ok(dialog.includes(`<section id="${id}" aria-labelledby="introTour${heading}Title">`))
    assert.ok(dialog.includes(`<h3 id="introTour${heading}Title">${title}</h3>`))
    assert.equal($(id)["aria-label"], undefined)
  }
})

test("tour keycaps escape their labels and use the shared control keycap renderer", () => {
  const s = boot()
  const key = s.controlKeyHTML(["Key<script>", "Key&"])
  assert.deepEqual(keycaps(key), ["&lt;SCRIPT&gt;", "&amp;"])
  assert.equal(key.includes("<SCRIPT>"), false)
  assert.ok(key.includes('class="control-alias">/</span>'))
  assert.equal(s.controlKeyHTML(["KeyQ", "KeyC"]), s.controlKeycapsHTML(["<kbd>Q</kbd>", "<kbd>C</kbd>"]))
})

test("tour mouse hints share distinct aim and fire SVG keycaps and honor independent preferences", () => {
  const s = boot(),
    $ = tour(s),
    aim = $("introTourMouseAimKey").innerHTML,
    fire = $("introTourMouseFireKey").innerHTML
  assert.ok(aim.includes(s.controlMouseKeyHTML(false)))
  assert.ok(fire.includes(s.controlMouseKeyHTML(true)))
  assert.equal(aim.includes("mouse-button-fill"), false)
  assert.ok(fire.includes("mouse-button-fill"))
  const html = readFileSync(require("node:path").join(__dirname, "../web/index.html"), "utf8")
  assert.match(html, /<dd id="introTourMouseAim">[\s\S]*?独立瞄准炮塔，同时用键盘移动和转向。[\s\S]*?<\/dd>/)
  assert.match(html, /<dd id="introTourMouseFire">[\s\S]*?点击鼠标左键开火[\s\S]*?<\/dd>/)
  for (const [mouseAim, mouseFire] of [
    [true, false],
    [false, true],
    [false, false],
    [true, true],
  ]) {
    Object.assign(s.combatPrefs, { mouseAim, mouseFire })
    s.syncControlIdentities()
    s.syncIntroTourControls()
    assert.equal($("introTourDesktop").hidden, !mouseAim)
    assert.equal($("introTourMouseFireHelp").hidden, !mouseFire)
    assert.equal(($("introTourMouseAimKey").innerHTML.match(/class="control-mouse-key"/g) || []).length, 1)
    assert.equal(
      ($("introTourMouseFireKey").innerHTML.match(/class="control-mouse-key"/g) || []).length,
      1,
      "reopening or refreshing the tour never duplicates a mouse icon",
    )
  }
})

test("mouse binding controls keep native checkbox behavior inside the same sized column as key buttons", () => {
  const s = boot(),
    nodes = new Map(),
    changes = []
  const element = (tag) => ({
    tag,
    children: [],
    dataset: {},
    append(...children) {
      this.children.push(...children)
    },
    replaceChildren(...children) {
      this.children = children
    },
    setAttribute(key, value) {
      this[key] = value
    },
  })
  s.document = { createElement: element }
  s.$ = (id) => {
    if (!nodes.has(id)) nodes.set(id, element("div"))
    return nodes.get(id)
  }
  s.syncControlIdentities = s.syncControlsHardware = s.featureNotice = () => {}
  s.setMouseControlEnabled = (kind, enabled) => changes.push([kind, enabled])
  vm.runInContext(declaration("renderBindings"), s)
  s.renderBindings()
  const sections = s.$("bindingGrid").children
  assert.equal(sections.length, 2)
  assert.equal(sections[0].children.length, 8)
  assert.equal(sections[1].children.length, 6, "mouse controls belong only to the primary tank")
  for (const [index, kind] of ["aim", "fire"].entries()) {
    const row = sections[0].children[index + 6],
      [label, control] = row.children,
      [checkbox, state] = control.children
    assert.equal(row.className, "binding-row binding-mouse-row")
    assert.equal(control.className, "binding-mouse-control")
    assert.equal(checkbox.type, "checkbox")
    assert.equal(checkbox.className, "binding-mouse-toggle")
    assert.equal(label.htmlFor, checkbox.id)
    assert.equal(checkbox.id, kind === "aim" ? "p1MouseAimEnabled" : "p1MouseFireEnabled")
    assert.equal(checkbox.checked, true)
    assert.equal(state["aria-hidden"], "true", "decorative ON/OFF text does not rename the checkbox")
    checkbox.checked = false
    checkbox.onchange()
    assert.deepEqual(changes.at(-1), [kind, false])
    checkbox.checked = true
    checkbox.onchange()
    assert.deepEqual(changes.at(-1), [kind, true])
  }
  const css = readFileSync(assetPath("style.css"), "utf8")
  assert.match(
    css,
    /\.binding-key\.secondary,\s*\.binding-mouse-control\s*\{\s*[^}]*width\s*:\s*var\(--binding-control-width\);\s*[^}]*max-width\s*:\s*var\(--binding-control-width\)/,
  )
  assert.match(css, /\.binding-key\.secondary\s*\{\s*[^}]*min-height\s*:\s*var\(--binding-control-height\)/)
  assert.match(
    css,
    /\.binding-mouse-toggle\s*\{\s*[^}]*appearance\s*:\s*none;\s*[^}]*width\s*:\s*100%;\s*[^}]*min-height\s*:\s*var\(--binding-control-height\)/,
  )
  assert.match(css, /\.binding-mouse-toggle\s*:\s*focus-visible\s*\{\s*[^}]*outline\s*:\s*/)
  assert.match(css, /\.binding-mouse-state\s*\{\s*[^}]*pointer-events\s*:\s*none/)
  assert.match(css, /\.binding-mouse-state\s*:\s*after\s*\{\s*content\s*:\s*["']关闭["'];?\s*\}/)
  assert.match(
    css,
    /\.binding-mouse-toggle\s*:\s*checked\s*\+\s*\.binding-mouse-state\s*:\s*after\s*\{\s*content\s*:\s*["']开启["'];?\s*\}/,
  )
})

test("hold-fire help follows the solo pilot or both pilots according to the active arena", () => {
  const tip = "按住任一开火键可连续射击。"
  const html = readFileSync(require("node:path").join(__dirname, "../web/index.html"), "utf8")
  assert.ok(html.includes('<p class="intro-fire-tip">' + tip + "</p>"))
  assert.ok(html.indexOf('class="intro-fire-tip"') > html.indexOf('id="introTourFireKeys"'))
  assert.ok(html.indexOf('class="intro-fire-tip"') < html.indexOf('id="introTourMouseFireHelp"'))
  assert.equal(source.includes("Both fire keys can also detonate your grenade."), false)
  for (const [roomP2, infinityP2, paired] of [
    [false, null, false],
    [true, null, true],
    [true, false, false],
    [false, true, true],
  ]) {
    const s = boot(roomP2)
    if (infinityP2 !== null)
      s.window.leqraInfinity = {
        sidebarHelp: () => ({ twoPilots: infinityP2, instructions: "Keep playing." }),
      }
    const manual = s.fieldManualHTML(),
      shared = manual.indexOf('<div class="manual-shared-controls">'),
      tipAt = manual.indexOf(tip)
    assert.equal(manual.split(tip).length - 1, 1)
    assert.equal(tipAt > shared, paired, "only a rendered pair shares the tip below the divider")
    assert.ok(manual.indexOf("Lead (P1)") < tipAt)
    if (paired) assert.ok(manual.indexOf("Wing (P2)") < tipAt)
    else assert.equal(manual.includes("Wing (P2)"), false)
    if (!paired)
      assert.ok(
        manual.includes(
          '<p class="manual-fire-tip">' + tip + '</p></div><div class="manual-shared-controls">',
        ),
        "solo tip ends the primary control section",
      )
    assert.ok(tipAt < manual.indexOf('<span class="control-action">菜单</span>'))
    assert.ok(
      tipAt < manual.indexOf('<div class="warning">'),
      "the mode description remains after shared help",
    )
  }
  const s = boot()
  let fired = 0,
    detonated = 0,
    activeGrenade = false
  s.fire = () => {
    fired++
  }
  s.detonateOwned = () => {
    if (!activeGrenade) return false
    activeGrenade = false
    detonated++
    return true
  }
  vm.runInContext(declaration("weaponControl"), s)
  const ordinary = { alive: true, power: "homing" }
  s.weaponControl(ordinary, true, true)
  s.weaponControl(ordinary, true, false)
  s.weaponControl(ordinary, true, false)
  assert.equal(fired, 3, "held fire keeps requesting shots at the weapon cadence")
  const grenade = { alive: true, power: "grenade" }
  s.weaponControl(grenade, true, true)
  s.weaponControl(grenade, true, false)
  assert.equal(fired, 5, "holding keeps requesting grenade throws at their cooldown")
  activeGrenade = true
  s.weaponControl(grenade, false, false)
  s.weaponControl(grenade, true, true)
  assert.equal(detonated, 1)
  assert.equal(fired, 5, "a separate press detonates without also throwing")
  s.weaponControl(grenade, true, false)
  assert.equal(fired, 5, "holding the detonation cannot throw again")
  s.weaponControl(grenade, true, true)
  assert.equal(fired, 6, "a fresh press also handles a release coalesced between simulation ticks")
})

test("Controls shortcuts share themed keycaps and separate firing help from the shortcut line", () => {
  const s = boot(),
    template = source.match(/<div id="controlsKeyboardHelp">[\s\S]*?<\/div>/)?.[0]
  assert.ok(template)
  const html = vm.runInContext("`" + template + "`", s),
    shortcuts = html.match(/<p class="mode-help controls-shortcuts">([\s\S]*?)<\/p>/)?.[1]
  assert.ok(shortcuts)
  assert.deepEqual(keycaps(shortcuts), ["P", "ESC", "M", "F"])
  assert.ok(shortcuts.includes(s.controlKeyHTML(["KeyP", "ESC"])))
  assert.ok(shortcuts.includes(s.controlKeyHTML(["KeyM"])))
  assert.ok(shortcuts.includes(s.controlKeyHTML(["KeyF"])))
  const help = "按住任一开火键可连续射击。<br> 本地只有一辆坦克时，两套键位均可控制该坦克。"
  assert.ok(
    html.includes('</p><p class="mode-help controls-firing-help">' + help + "</p>"),
    "firing guidance has its own block after all shortcut keys",
  )
  assert.equal(shortcuts.includes("rapid fire"), false)
  assert.equal(html.split(help).length - 1, 1)
})

test("both default fire keys and solo fallback belong to exactly one pilot", () => {
  for (const p2 of [false, true]) {
    const s = boot(p2)
    for (const code of ["KeyQ", "KeyC"]) owner(s, "fire", code, 0)
    for (const code of ["Space", "Enter"]) owner(s, "fire", code, p2 ? 1 : 0)
  }
})
test("all configured P2 movement and fire bindings fall back after either player remaps", () => {
  for (const p2 of [false, true]) {
    const s = boot(p2)
    assign(s, 0, "forward", "KeyI")
    assign(s, 0, "fire", "KeyO")
    assign(s, 0, "fireAlt", "KeyU")
    const mappings = {
      forward: "KeyT",
      reverse: "KeyG",
      left: "KeyR",
      right: "KeyY",
      fire: "KeyH",
      fireAlt: "KeyJ",
    }
    for (const [action, code] of Object.entries(mappings)) assign(s, 1, action, code)
    for (const [action, code] of Object.entries(mappings))
      owner(s, action === "fireAlt" ? "fire" : action, code, p2 ? 1 : 0)
    for (const code of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "Enter", "KeyQ", "KeyC"])
      assert.equal(s.isControlKey(code), false, "old mappings are released")
    owner(s, "forward", "KeyI", 0)
    owner(s, "fire", "KeyO", 0)
    owner(s, "fire", "KeyU", 0)
  }
})
test("P1 remapping alone never disables configured P2 fallbacks", () => {
  const s = boot()
  assign(s, 0, "forward", "KeyI")
  assign(s, 0, "fireAlt", "KeyJ")
  owner(s, "forward", "ArrowUp", 0)
  owner(s, "fire", "Space", 0)
  owner(s, "fire", "Enter", 0)
})
test("C and Enter can be reassigned to movement after freeing their fire binding", () => {
  for (const p2 of [false, true])
    for (const [code, from] of [
      ["KeyC", 0],
      ["Enter", 1],
    ])
      for (const target of [0, 1]) {
        const s = boot(p2)
        assign(s, from, "fireAlt", "KeyJ")
        assign(s, target, "forward", code)
        owner(s, "forward", code, target === 1 && !p2 ? 0 : target)
        assert.equal(s.isWeaponKey(code), false)
        assert.equal(s.heldAction(0, "fire"), false)
        assert.equal(s.heldAction(1, "fire"), false)
      }
})
test("secondary fire keys are included in cross-player conflict validation", () => {
  for (const player of [0, 1])
    for (const action of ["forward", "reverse", "left", "right", "fire", "fireAlt"]) {
      const s = boot()
      s.bindings[player][action] = s.bindings[1 - player].fireAlt
      assert.equal(s.validateBindings(s.bindings), null)
    }
  const s = boot()
  s.bindings[0].fireAlt = s.bindings[0].fire
  assert.equal(s.validateBindings(s.bindings), null)
})
test("remapped alternate fire is supported independently for both active players", () => {
  const s = boot(true)
  assign(s, 0, "fireAlt", "KeyJ")
  assign(s, 1, "fireAlt", "KeyL")
  owner(s, "fire", "KeyJ", 0)
  owner(s, "fire", "KeyL", 1)
  assert.equal(s.isWeaponKey("KeyC"), false)
  assert.equal(s.isWeaponKey("Enter"), false)
})
test("simultaneously held fire keys keep firing until the last key is released", () => {
  const s = boot()
  s.keys.add("KeyQ")
  s.keys.add("Enter")
  assert.equal(s.heldAction(0, "fire"), true)
  s.keys.delete("KeyQ")
  assert.equal(s.heldAction(0, "fire"), true)
  s.keys.delete("Enter")
  assert.equal(s.heldAction(0, "fire"), false)
})
test("solo field manual displays current movement and both fire bindings for both layouts", () => {
  const s = boot()
  assign(s, 0, "forward", "KeyI")
  assign(s, 0, "fireAlt", "KeyJ")
  assign(s, 1, "forward", "KeyT")
  assign(s, 1, "fireAlt", "KeyL")
  const html = s.fieldManualHTML()
  for (const key of ["I", "T", "Q", "J", "SPACE", "L"])
    assert.ok(html.includes("<kbd>" + key + "</kbd>"), key)
  for (const key of ["W", "↑", "C", "ENTER"])
    assert.equal(html.includes("<kbd>" + key + "</kbd>"), false, key)
  assert.ok(html.includes('class="control-action">开火</span>'))
  assert.equal(html.includes("Fire / detonate"), false)
  assert.ok(s.movementKeySummary(0).includes("(or T"))
})
test("two-player field manual labels each player without advertising solo fallbacks", () => {
  const s = boot(true)
  assert.ok(s.fieldManualHTML().includes("Wing (P2)"))
  assert.equal(s.controlSummary(0).includes("SPACE"), false)
  assert.equal(s.controlSummary(1).includes("Q"), false)
})
test("control groups label directions and reserve slashes for current aliases", () => {
  const solo = boot()
  assert.equal(
    solo.controlSummary(0),
    "Lead (P1): 前进 W/↑, 后退 S/↓, 左转 A/←, 右转 D/→, 开火 Q/C/SPACE/ENTER",
  )
  assert.equal(solo.movementKeySummary(0), "W A S D (or ↑ ← ↓ →)")
  const pair = boot(true)
  assert.equal(pair.controlSummary(0), "Lead (P1): 前进 W, 后退 S, 左转 A, 右转 D, 开火 Q/C")
  assert.equal(pair.controlSummary(1), "Wing (P2): 前进 ↑, 后退 ↓, 左转 ←, 右转 →, 开火 SPACE/ENTER")
  assign(pair, 0, "forward", "KeyI")
  assign(pair, 0, "fireAlt", "KeyJ")
  assign(pair, 1, "fireAlt", "KeyL")
  assert.equal(pair.controlSummary(0, false), "前进 I, 后退 S, 左转 A, 右转 D, 开火 Q/J")
  assert.equal(pair.controlSummary(1, false), "前进 ↑, 后退 ↓, 左转 ←, 右转 →, 开火 SPACE/L")
  const html = pair.fieldManualHTML()
  assert.equal((html.match(/class="control-player"/g) || []).length, 2)
  for (const label of ["前进", "后退", "左转", "右转", "开火"])
    assert.ok(html.includes('class="control-action">' + label + "</span>"))
  assert.ok(
    html.includes('<span class="control-key-option"><span class="control-alias">/</span><kbd>J</kbd></span>'),
  )
  assert.ok(
    html.includes('<span class="control-key-option"><span class="control-alias">/</span><kbd>L</kbd></span>'),
  )
  assert.equal(html.includes("Move I, S"), false)
})
test("menu, mute and fullscreen are shared below both pilots and separated from the mode description", () => {
  for (const infinity of [false, true]) {
    const s = boot(true)
    if (infinity)
      s.window = {
        leqraInfinity: { sidebarHelp: () => ({ twoPilots: true, instructions: "Keep playing." }) },
      }
    const html = s.fieldManualHTML(),
      shared = html.indexOf('<div class="manual-shared-controls">')
    assert.ok(shared > html.indexOf("Wing (P2)"))
    assert.equal(html.slice(0, shared).includes("Fullscreen"), false)
    const controls = html.slice(shared, html.indexOf('<div class="warning">'))
    for (const label of ["菜单", "静音", "全屏"])
      assert.ok(controls.includes('<span class="control-action">' + label + "</span>"))
    for (const key of ["P", "ESC", "M", "F"]) assert.ok(controls.includes("<kbd>" + key + "</kbd>"))
    assert.ok(
      controls.includes(
        '<span class="control-key-option"><span class="control-alias">/</span><kbd>ESC</kbd></span>',
      ),
    )
    assert.equal(controls.includes("Pause"), false)
    assert.ok(html.indexOf('<div class="warning">') > shared)
  }
})
test("control identities escape current callsigns and follow tank paint without changing aliases", () => {
  const s = boot(true)
  s.pilots[0].name = "<Lead & co>"
  s.pilots[0].color = "#ffc46b"
  s.pilots[1].name = "Wing renamed"
  const html = s.fieldManualHTML()
  assert.ok(html.includes('style="color:#ffc46b">&lt;Lead &amp; co&gt; (P1)</strong>'))
  assert.ok(html.includes('style="color:#ff83bd">Wing renamed (P2)</strong>'))
  assert.equal(html.includes("Player 1"), false)
  assert.equal(html.includes("Player 2"), false)
  assert.ok(html.includes("<kbd>Q</kbd>"))
  assert.ok(html.includes("<kbd>ENTER</kbd>"))
})
test("ready and manual control labels use the same theme paint mapping as callsign editors", () => {
  const s = boot(true),
    mapped = { "#d2f65a": "#32c5ff", "#ff9679": "#ff758f" }
  s.pilots[0].color = "#d2f65a"
  s.pilots[1].color = "#ff9679"
  s.paintColor = (color) => mapped[color] || color
  const ready = s.pilotControlHint(0, "mouse", false, true) + s.pilotControlHint(1, "", false, true),
    manual = s.fieldManualHTML()
  for (const html of [ready, manual]) {
    assert.ok(html.includes('style="color:#32c5ff">Lead (P1)</strong>'))
    assert.ok(html.includes('style="color:#ff758f">Wing (P2)</strong>'))
    assert.equal(html.includes('style="color:#d2f65a"'), false)
  }
})
test("mouse hints come after keyboard Fire and disappear without changing keyboard bindings when disabled", () => {
  const s = boot(true),
    keys = s.controlKeyMap(0, false)
  const html = s.controlHintHTML(keys, "Lead (P1)", "mouse", "#32c5ff")
  assert.deepEqual(
    [...html.matchAll(/class="control-action">([^<]+)/g)].map((match) => match[1]),
    ["前进", "后退", "左转", "右转", "开火", "鼠标瞄准", "鼠标开火"],
  )
  const fire = html.slice(
    html.indexOf('class="control-action">开火'),
    html.indexOf('class="control-action">鼠标瞄准'),
  )
  assert.ok(fire.includes("<kbd>Q</kbd>"))
  assert.ok(fire.includes("<kbd>C</kbd>"))
  assert.equal(fire.includes("control-mouse-key"), false)
  s.combatPrefs.mouseAim = false
  s.combatPrefs.mouseFire = false
  const disabled = s.controlHintHTML(keys, "Lead (P1)", "mouse", "#32c5ff")
  assert.equal(disabled.includes("control-mouse-key"), false)
  assert.equal(disabled.includes("Mouse Aim"), false)
  assert.ok(disabled.includes("<kbd>Q</kbd>"))
  assert.ok(disabled.includes("<kbd>C</kbd>"))
  assert.equal(s.fieldManualHTML().includes("control-mouse-key"), false)
  assert.ok(s.controlHintHTML(keys, "Lead (P1)", "touch").includes("拖动摇杆"))
  for (const [aim, fire] of [
    [true, false],
    [false, true],
  ]) {
    Object.assign(s.combatPrefs, { mouseAim: aim, mouseFire: fire })
    const hint = s.controlHintHTML(keys, "Lead (P1)", "mouse")
    assert.equal(hint.includes("鼠标瞄准"), aim)
    assert.equal(hint.includes("鼠标开火"), fire)
    assert.ok(hint.includes("<kbd>Q</kbd>"))
    assert.ok(hint.includes("<kbd>C</kbd>"))
  }
})
test("open controls refresh identities without replacing an active binding capture", () => {
  const s = boot(),
    nodes = new Map(),
    headings = [{}, {}],
    buttons = [0, 1].map(() => ({
      dataset: { actionLabel: "Forward" },
      textContent: "PRESS KEY",
      setAttribute(k, v) {
        this[k] = v
      },
    }))
  const sections = headings.map((heading, index) => ({
    querySelector: () => heading,
    querySelectorAll: () => [buttons[index]],
  }))
  s.$ = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        setAttribute(k, v) {
          this[k] = v
        },
      })
    return nodes.get(id)
  }
  s.$("bindingGrid").querySelectorAll = () => sections
  s.syncControlIdentities()
  assert.ok(headings[0].innerHTML.includes("Lead (P1)"))
  assert.equal(headings[1].innerHTML, "备用键盘")
  assert.equal(buttons[0]["aria-label"], "改键 Lead (P1) Forward")
  assert.equal(buttons[1]["aria-label"], "改键 备用键盘 Forward")
  s.pilots[0].name = "Renamed"
  s.pilots[0].color = "#ffc46b"
  s.window.leqraInfinity = { localPilots: () => s.pilots }
  s.syncControlIdentities()
  assert.ok(headings[0].innerHTML.includes("color:#ffc46b"))
  assert.ok(headings[0].innerHTML.includes("Renamed (P1)"))
  assert.ok(headings[1].innerHTML.includes("Wing (P2)"))
  assert.equal(buttons[1]["aria-label"], "改键 Wing (P2) Forward")
  assert.equal(buttons[0].textContent, "PRESS KEY")
  s.window.matchMedia = pointers("(any-pointer: fine)")
  s.syncControlIdentities()
  assert.equal(s.$("p1MouseAimEnabled").checked, true)
  assert.equal(s.$("p1MouseFireEnabled").checked, true)
  assert.equal(s.$("introTourDesktop").hidden, false)
  assert.equal(s.$("p1MouseAimEnabled")["aria-label"], "Renamed (P1) 的鼠标瞄准")
  s.combatPrefs.mouseAim = false
  s.combatPrefs.mouseFire = false
  s.syncControlIdentities()
  assert.equal(s.$("p1MouseAimEnabled").checked, false)
  assert.equal(s.$("p1MouseFireEnabled").checked, false)
  assert.equal(s.$("introTourDesktop").hidden, true)
  assert.equal(s.$("pauseInstructions").innerHTML.includes("control-mouse-key"), false)
  s.combatPrefs.mouseFire = true
  s.syncControlIdentities()
  assert.equal(s.$("introTourDesktop").hidden, true)
  assert.equal(s.$("introTourMouseFireHelp").hidden, false)
})
test("Binds is available on desktop and needs an installed app with a fine pointer on mobile", () => {
  const s = boot(),
    nodes = new Map(),
    mouseRow = {}
  s.$ = (id) => {
    if (!nodes.has(id)) nodes.set(id, {})
    return nodes.get(id)
  }
  const binds = s.$("controlsBinds")
  binds.open = false
  s.$("bindingGrid").querySelectorAll = (selector) => (selector === ".binding-mouse-row" ? [mouseRow] : [])
  s.controlsMouseQuery = { matches: false }
  s.controlsStandaloneQuery = { matches: false }
  s.controlsStandaloneBeforeFullscreen = false
  s.document = {}
  vm.runInContext(declaration("syncControlsHardware"), s)
  s.syncControlsHardware()
  assert.equal(binds.hidden, false, "desktop Binds is available before any keypress")
  assert.equal(binds.open, false)
  assert.equal(mouseRow.hidden, true)
  s.controlsMouseQuery.matches = true
  s.syncControlsHardware()
  assert.equal(mouseRow.hidden, false)
  assert.equal(binds.open, false)
  for (const mobile of ["Android", "iPad", "touch screen"]) {
    s.UA = mobile === "Android" ? "Mozilla/5.0 (Linux; Android 17)" : ""
    s.IOS_WEBKIT = mobile === "iPad"
    s.window.matchMedia = mobile === "touch screen" ? pointers("(pointer: coarse)") : pointers()
    s.controlsMouseQuery.matches = true
    s.syncControlsHardware()
    assert.equal(binds.hidden, true, mobile + " browser tab hides Binds with a fine pointer")
    assert.equal(s.$("showcaseKeyboardHint").hidden, true)
    s.document.fullscreenElement = {}
    s.syncControlsHardware()
    assert.equal(binds.hidden, true, mobile + " browser fullscreen still hides Binds")
    s.document.fullscreenElement = null
    s.controlsStandaloneQuery.matches = true
    s.controlsMouseQuery.matches = false
    s.syncControlsHardware()
    assert.equal(binds.hidden, true, mobile + " installed app still needs a fine pointer")
    s.controlsMouseQuery.matches = true
    s.syncControlsHardware()
    assert.equal(binds.hidden, false)
    assert.equal(binds.open, false)
    assert.equal(mouseRow.hidden, false)
    s.document.fullscreenElement = {}
    s.controlsStandaloneQuery.matches = false
    s.syncControlsHardware()
    assert.equal(binds.hidden, false, mobile + " installed app keeps Binds in fullscreen")
    s.document.fullscreenElement = null
    s.syncControlsHardware()
    assert.equal(binds.hidden, true, mobile + " browser display hides Binds again")
    s.navigator.standalone = true
    s.syncControlsHardware()
    assert.equal(binds.hidden, false)
    binds.open = true
    s.controlsMouseQuery.matches = false
    s.syncControlsHardware()
    assert.equal(binds.hidden, true)
    assert.equal(binds.open, false)
    s.navigator.standalone = false
  }
  assert.match(source, /<details[^>]*id="controlsBinds" hidden><summary>按键绑定<\/summary>/)
  assert.doesNotMatch(source, /noteControlsKeyboard|controlsKeyboardSeen/)
})
test("Controls labels accounts by attached local seat", () => {
  const s = boot(),
    $ = tour(s),
    primary = $("controlsAccountBtn"),
    secondary = $("controlsP2AccountBtn")
  assert.equal(primary.textContent, "账号")
  assert.equal(secondary.hidden, true)
  s.secondaryMember = () => ({ ...s.pilots[1], spectating: true })
  s.syncControlIdentities()
  assert.equal(primary.textContent, "P1 账号")
  assert.equal(secondary.hidden, false)
  s.secondaryMember = () => null
  s.window.leqraInfinity = { localPilots: () => s.pilots }
  s.syncControlIdentities()
  assert.equal(primary.textContent, "P1 账号")
  assert.equal(secondary.hidden, false)
  s.window.leqraInfinity = null
  s.syncControlIdentities()
  assert.equal(primary.textContent, "账号")
  assert.equal(secondary.hidden, true)
})
test("old saved bindings migrate both extra fire keys without losing remaps", () => {
  const raw = boot().defaultBindings()
  delete raw[0].fireAlt
  delete raw[1].fireAlt
  raw[0].forward = "KeyI"
  raw[1].fire = "KeyL"
  const s = boot(false, { version: 1, bindings: raw })
  assert.equal(s.bindings[0].forward, "KeyI")
  assert.equal(s.bindings[1].fire, "KeyL")
  assert.equal(s.bindings[0].fireAlt, "KeyC")
  assert.equal(s.bindings[1].fireAlt, "Enter")
  assert.equal(JSON.parse(s.storage.get("leqra.bindings.v1")).version, 4)
})
test("legacy C and Enter remaps are preserved while missing fire keys get unused keys", () => {
  const raw = boot().defaultBindings()
  delete raw[0].fireAlt
  delete raw[1].fireAlt
  raw[0].forward = "KeyC"
  raw[1].right = "Enter"
  const s = boot(false, { version: 1, bindings: raw })
  assert.equal(s.bindings[0].forward, "KeyC")
  assert.equal(s.bindings[1].right, "Enter")
  assert.ok(s.validateBindings(s.bindings))
  assert.notEqual(s.bindings[0].fireAlt, "KeyC")
  assert.notEqual(s.bindings[1].fireAlt, "Enter")
})
test("legacy fullscreen key migration still avoids existing and secondary-fire bindings", () => {
  const raw = boot().defaultBindings()
  delete raw[0].fireAlt
  delete raw[1].fireAlt
  raw[0].fire = "KeyF"
  raw[1].forward = "KeyQ"
  const s = boot(false, { version: 1, bindings: raw })
  assert.ok(s.validateBindings(s.bindings))
  assert.equal(s.bindings[1].forward, "KeyQ")
  assert.notEqual(s.bindings[0].fire, "KeyF")
  assert.notEqual(s.bindings[0].fire, "KeyQ")
})
test("new alternate-fire remaps survive reload without another migration", () => {
  const s = boot()
  assign(s, 0, "fireAlt", "KeyJ")
  assign(s, 1, "fireAlt", "KeyL")
  const r = boot(false, { version: 4, bindings: s.bindings })
  assert.equal(r.bindings[0].fireAlt, "KeyJ")
  assert.equal(r.bindings[1].fireAlt, "KeyL")
})
test("invalid storage or unavailable storage restores valid safe defaults", () => {
  for (const raw of [null, [null], [null, null], [{}, {}]])
    assert.ok(boot(false, { bindings: raw }).validateBindings(boot(false, { bindings: raw }).bindings))
  const s = boot()
  s.localStorage.getItem = () => {
    throw Error("unavailable")
  }
  assert.ok(s.validateBindings(s.loadBindings()))
})
test("a spectating secondary seat does not suppress the solo fallback", () => {
  const line = extractDeclaration(source, "hasLocalP2")
  const s = { mode: "room", secondLocal: () => undefined, secondaryMember: () => ({ spectating: true }) }
  vm.createContext(s)
  vm.runInContext(line + ";globalThis.active=hasLocalP2;", s)
  assert.equal(s.active(), false)
  s.secondLocal = () => ({ spectating: false })
  assert.equal(s.active(), true)
  s.secondLocal = () => undefined
  s.mode = "duel"
  assert.equal(s.active(), true)
})

test("public Infinity preview explains FFA scoring instead of fixed round rules", () => {
  const s = boot()
  s.phase = "menu"
  s.infinityPlayMode = () => "online"
  const html = s.fieldManualHTML()
  assert.ok(html.includes("公开无限战场"))
  assert.ok(html.includes("所有玩家各自为战。"))
  assert.equal(html.includes("ELIMINATION"), false)
})
