"use strict"
const { extractDeclaration, extractFunction, sourceIndex } = require("./source_helpers.cjs")
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  vm = require("node:vm")
const { readFileSync } = require("node:fs"),
  path = require("node:path")
const { assetPath } = require("./web_assets.cjs")
const source = readFileSync(assetPath("game.js"), "utf8"),
  infinite = readFileSync(assetPath("infinite.js"), "utf8"),
  html = readFileSync(path.join(__dirname, "../web/index.html"), "utf8")
function declaration(name) {
  return extractFunction(source, name)
}
function boot() {
  const nodes = new Map(),
    rules = {
      mode: "elimination",
      teamMode: "teams",
      mapSize: "compact",
      scoreTarget: 15,
      pickupRate: "superfast",
      weapons: ["laser"],
    }
  const $ = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        textContent: "",
        value: "",
        checked: false,
        parentElement: {},
        replaceChildren(...children) {
          this.textContent = children.map((child) => child.textContent).join("")
        },
      })
    return nodes.get(id)
  }
  const s = {
    mode: "room",
    $,
    rules,
    CELL: 84,
    window: {},
    selection: "",
    currentRules: () => rules,
    infinityPlayMode: () => s.selection,
    isRoomEditable: () => true,
    POWER_EFFECT_DURATION: 10,
    document: {
      createTextNode: (text) => ({ textContent: text }),
      createElement: () => ({ textContent: "" }),
    },
  }
  vm.createContext(s)
  vm.runInContext(
    extractDeclaration(infinite, "POWER_DURATION") +
      "\n" +
      extractDeclaration(infinite, "pickupHelp") +
      "\nglobalThis.infinityPickupHelp=pickupHelp;",
    s,
  )
  vm.runInContext(extractDeclaration(source, "MAZE_SIZES"), s)
  s.window.leqraInfinity = { pickupHelp: s.infinityPickupHelp }
  for (const name of [
    "activeTeamCount",
    "modeLabel",
    "mapDimensions",
    "powerEffectDuration",
    "starmanDuration",
    "pickupLifetime",
    "pickupCap",
    "pickupInterval",
    "pickupHelpText",
    "updateRuleHelp",
  ])
    vm.runInContext(declaration(name), s)
  return { s, $, rules }
}

test("shared power cards avoid weapon-specific immunity and finite-map claims in Infinity", () => {
  const sidebar = html.slice(html.indexOf('<aside class="sidebar"'), html.indexOf("</aside>"))
  assert.doesNotMatch(
    sidebar,
    /Grenades cannot hurt their thrower|shooter-safe|horizontal spread|perimeter range|Edge bounces/,
  )
  assert.match(sidebar, /加农炮<span>可穿墙，炮弹尺寸和速度均为普通炮弹的 4 倍。/)
  assert.match(sidebar, /追踪导弹<span>自动追踪目标，可反弹。/)
  assert.match(sidebar, /霰弹枪<span>快速发射可反弹的散弹。/)
  const note = sidebar.match(/<p class="power-note">([^<]*)<\/p>/)[1]
  assert.doesNotMatch(note, /Most timed|Huge maps|within that time/)
  assert.match(note, /墙壁会挡住爆炸/)
  assert.match(html, /小心反弹回来的炮弹和自己的手雷爆炸。/)
  assert.notEqual(
    sourceIndex(source, "add(generalTips,'self-damage','反弹回来的炮弹和自己的手雷爆炸都能伤到自己。')"),
    -1,
  )
})

test("grenade guidance appears in the sidebar and Quick Tour", () => {
  const sidebar = html.slice(html.indexOf('<aside class="sidebar"'), html.indexOf("</aside>"))
  const tour = html.match(/<dialog id="introTourDialog"[^>]*>[\s\S]*?<\/dialog>/)[0]
  const controls = source.slice(
    sourceIndex(source, '<dialog class="feature-dialog" id="controlsDialog"'),
    sourceIndex(source, "document.body.append(dialogs)"),
  )
  assert.match(
    sidebar,
    /手雷<span\s*>[^<]*再次按下开火键或经过 10\s+秒时引爆。引爆后松开开火键，即可再次射击。/,
  )
  assert.match(tour, /手雷<\/strong>，自动追踪目标。撞上坦克、再次按下开火键或经过 10 秒时引爆。/)
  assert.doesNotMatch(controls, /grenade/i)
})

test("power-up timing lives in the sidebar and Rules, not Controls", () => {
  const controls = source.slice(
    sourceIndex(source, '<dialog class="feature-dialog" id="controlsDialog"'),
    sourceIndex(source, "document.body.append(dialogs)"),
  )
  assert.doesNotMatch(controls, /MAZE POWER-UPS|controlsPickupInfo|Most last/)
  const { s, $ } = boot(),
    fixed = s.pickupHelpText()
  assert.match(fixed, /开战 1 秒后开始刷新道具，此迷宫最多 5 个/)
  assert.match(fixed, /多数拾取后持续 10 秒/)
  assert.doesNotMatch(fixed, /\bpick[ -]?ups?\b/i)
  $("rule-pickupRate").value = "off"
  s.updateRuleHelp()
  assert.equal($("rule-pickup-density").textContent, "强化道具已关闭。")
  assert.match(source, /<option value="off">关闭，不生成道具<\/option>/)
})

test("sidebar and draft Rules timing match every map and Infinity ignores finite pickup settings", () => {
  const { s, $, rules } = boot()
  for (const [mapSize, duration, star, expiry] of [
    ["compact", 10, 4, 30],
    ["standard", 10, 4, 30],
    ["large", 10, 5, 32],
    ["huge", 15, 6, 45],
    ["giant", 15, 7, 61],
    ["ultrawide", 15, 8, 90],
  ]) {
    rules.mapSize = mapSize
    for (const portraitMaze of [false, true]) {
      rules.portraitMaze = portraitMaze
      const help = s.pickupHelpText()
      assert.ok(help.includes("多数拾取后持续 " + duration + " 秒"))
      assert.ok(help.includes("无敌星持续 " + star + " 秒"))
      assert.ok(help.includes("会在 " + expiry + " 秒后消失"))
      $("rule-pickupRate").value = "slow"
      s.updateRuleHelp()
      assert.ok($("rule-pickup-density").textContent.includes("每隔 7–10 秒出现"))
    }
  }
  rules.weapons = []
  assert.equal(s.pickupHelpText(), "强化道具已关闭。")
  s.selection = "online"
  s.updateRuleHelp()
  assert.match($("rule-pickup-density").textContent, /下方房间设置在公开无限战场关闭时生效/)
  s.selection = ""
  rules.infinity = true
  rules.pickupRate = "off"
  const help = s.pickupHelpText()
  assert.match(help, /全部 10 种强化道具/)
  assert.match(help, /多数拾取后持续 15 秒/)
  assert.match(help, /无敌星持续 8 秒/)
  assert.match(help, /会在 30 秒后消失/)
  s.updateRuleHelp()
  assert.equal($("rule-pickup-density").textContent, help)
  assert.equal($("rule-pickup-density").hidden, false)
  assert.equal($("rule-weapon-options").hidden, true)
})

test("rules help describes two initial teams and only reachable Survival bosses from the current draft", () => {
  const { s, $, rules } = boot()
  s.updateRuleHelp()
  assert.match($("rule-team-help").textContent, /均衡分入 1 队和 2 队/)
  assert.doesNotMatch($("rule-team-help").textContent, /all four teams/)
  rules.mode = "survival"
  for (const target of [3, 5, 10, 15]) {
    $("rule-scoreTarget").value = String(target)
    s.updateRuleHelp()
    const text = $("rule-help").textContent
    assert.match(text, /波次之间休息 2 秒，随后进入新迷宫并倒计时 3 秒/)
    assert.doesNotMatch(text, /Each cleared wave/)
    assert.equal(text.includes("第 5 波首次出现普通首领"), target >= 5)
    assert.equal(text.includes("第 10 波出现凶猛首领"), target >= 10)
    assert.doesNotMatch(text, /神级首领/)
    assert.equal(rules.scoreTarget, 15, "editing explanatory copy does not apply draft rules")
  }
  assert.notEqual(sourceIndex(source, "$('rule-scoreTarget').oninput=updateRuleHelp"), -1)
})
