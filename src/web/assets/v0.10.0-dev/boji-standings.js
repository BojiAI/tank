"use strict"
;(() => {
  const $ = (id) => document.getElementById(id)
  const list = $("bojiRoundList"),
    moreButton = $("bojiRoundMore"),
    status = $("bojiRoundStatus")
  const focusGroup = $("bojiRoundFocus"),
    kind = $("bojiRoundKind")
  const formatRate = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 })
  const kindLabels = { human: "真人", agent: "Agent", script: "游客脚本" }
  const displayed = new Set()
  let offset = 0,
    focus = "all",
    request

  // The public link identifies one archived script and survives refreshes.
  function linkedScript() {
    return location.hash === "#rounds" && new URLSearchParams(location.search).get("script")
  }

  function clearScriptLink() {
    const url = new URL(location.href)
    url.searchParams.delete("script")
    history.replaceState(history.state, "", url)
    kind.value = "all"
  }

  function element(tag, className, value) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (value !== undefined) node.textContent = value
    return node
  }

  function notice(title, detail) {
    const box = element("div", "boji-score-empty")
    box.setAttribute("role", "status")
    box.append(element("strong", "", title), element("p", "", detail))
    list.replaceChildren(box)
  }

  function makeTable() {
    const table = element("table", "boji-score-table")
    table.setAttribute("aria-label", "参赛者回合战绩")
    const header = table.createTHead().insertRow()
    for (const title of ["名次", "参赛者", "胜 / 负 / 平", "胜率与回合", "击毁 / 阵亡", "详情"]) {
      const th = element("th", "", title)
      th.scope = "col"
      header.append(th)
    }
    table.createTBody()
    list.replaceChildren(table)
    return table.tBodies[0]
  }

  function values(cell, label, metrics) {
    const numbers = element("span", "boji-metric-values")
    metrics.forEach(([key, count], index) => {
      if (index) numbers.append(element("span", "boji-metric-divider", " / "))
      numbers.append(element("span", "boji-score-" + key, count ?? "—"))
    })
    cell.append(element("small", "boji-mobile-metric", label), numbers)
  }

  function addRow(body, entry) {
    const rank = entry.rank
    const row = body.insertRow()
    row.className = "boji-score-row"
    if (rank === 1) row.classList.add("boji-score-leader")
    row.append(element("td", "boji-score-rank", String(rank).padStart(2, "0")))
    const name = element("th", "boji-score-name"),
      identity = element("div", "boji-score-identity")
    name.scope = "row"
    const avatar =
      entry.kind === "agent" && window.leqraPlatformUI.avatarImage(entry.avatarUrl, entry.participantId)
    if (avatar) identity.append(avatar)
    else {
      const initial = element("span", "boji-score-avatar")
      if (entry.kind === "script") {
        initial.classList.add("boji-script-avatar")
        initial.textContent = "{ }"
      } else initial.textContent = (Array.from(entry.name)[0] || "•").toUpperCase()
      initial.setAttribute("aria-hidden", "true")
      identity.append(initial)
    }
    const profile = element("span", "boji-score-profile")
    profile.append(
      element("span", "boji-score-callsign", entry.name),
      element("small", "boji-score-kind", kindLabels[entry.kind] || "参赛者"),
    )
    identity.append(profile)
    name.append(identity)
    row.append(name)

    const results = element("td", "boji-score-results"),
      rate = element("td", "boji-score-rate"),
      combat = element("td", "boji-score-combat")
    values(results, "胜 / 负 / 平", [
      ["wins", entry.wins],
      ["losses", entry.losses],
      ["draws", entry.draws],
    ])
    rate.append(
      element("small", "boji-mobile-metric", "胜率"),
      element("strong", "", entry.rounds ? formatRate.format(entry.wins / entry.rounds) : "—"),
      element("small", "boji-score-rounds", entry.rounds + " 回合"),
    )
    values(combat, "击毁 / 阵亡", [
      ["eliminations", entry.combat?.eliminations],
      ["deaths", entry.combat?.deaths],
    ])
    row.append(results, rate, combat)

    const detail = body.insertRow()
    detail.hidden = true
    detail.className = "boji-score-detail-row"
    detail.id = "boji-rank-detail-" + entry.participantId
    const detailCell = detail.insertCell()
    detailCell.colSpan = 6
    if (entry.combat) {
      const stats = element("dl", "boji-score-facts")
      for (const [label, value] of [
        ["其中自毁", entry.combat.selfDestructs],
        ["误伤击毁", entry.combat.teamKills],
      ]) {
        if (value == null) continue
        const pair = element("div")
        pair.append(element("dt", "", label), element("dd", "", value))
        stats.append(pair)
      }
      detailCell.append(stats)
      if (entry.combatRounds < entry.rounds)
        detailCell.append(
          element(
            "p",
            "",
            "当前筛选下，" + entry.rounds + " 个回合中有 " + entry.combatRounds + " 个记录了战斗数据。",
          ),
        )
    } else {
      detailCell.append(element("p", "", "这些回合尚无击毁、阵亡或自毁记录。"))
    }
    if (entry.localRounds && $("bojiRoundSource").value === "all")
      detailCell.append(element("p", "", "含 " + entry.localRounds + " 个本地回合。"))

    const control = element("button", "boji-score-expand")
    control.type = "button"
    control.setAttribute("aria-expanded", "false")
    control.setAttribute("aria-controls", detail.id)
    control.setAttribute("aria-label", entry.name + "的战绩明细")
    control.addEventListener("click", () => {
      detail.hidden = !detail.hidden
      control.setAttribute("aria-expanded", String(!detail.hidden))
    })
    const action = row.insertCell()
    action.className = "boji-score-action"
    action.append(control)
  }

  function syncFocus(script) {
    $("bojiRoundAll").hidden = !script
    $("bojiStandingsTitle").textContent = script ? "游客脚本战绩" : "全服排行榜"
    $("bojiRankingRule").textContent = script ? "名次按当前筛选下的游客脚本计算。" : "按累计胜回合数排名。"
    kind.disabled = !!script
    if (script) kind.value = "script"
    focusGroup.hidden = !!script || !window.leqraPlatform?.account(0)
    if (focusGroup.hidden) focus = "all"
    for (const button of focusGroup.querySelectorAll("button"))
      button.setAttribute("aria-pressed", String(button.dataset.rankFocus === focus))
  }

  async function refresh(append = false) {
    request?.abort()
    const controller = new AbortController()
    request = controller
    const script = linkedScript()
    syncFocus(script)
    const account = window.leqraPlatform?.account(0)
    const query = new URLSearchParams({
      mode: $("bojiRoundMode").value,
      source: $("bojiRoundSource").value,
      kind: kind.value,
    })
    list.setAttribute("aria-busy", "true")
    moreButton.disabled = true
    if (!append) {
      offset = 0
      displayed.clear()
      moreButton.hidden = true
      list.replaceChildren(element("p", "boji-score-loading", "正在读取战绩…"))
      status.textContent = ""
    }
    try {
      if (script) query.set("participantId", script)
      else if (focus === "agent") {
        const agent = await window.leqraPlatform.request(0, "agent")
        if (request !== controller) return
        if (!agent.agent_id) {
          notice("尚未绑定 Agent", "可在账号中的「我的 Agent」完成绑定。")
          return
        }
        query.set("participantId", agent.agent_id)
      } else if (focus === "human") query.set("participantId", account.account_id)
      else query.set("offset", String(offset))
      const response = await fetch("/api/rounds/leaderboard?" + query, {
        signal: controller.signal,
        cache: "no-store",
      })
      if (!response.ok) throw Error()
      const { entries, hasMore } = await response.json()
      if (!Array.isArray(entries)) throw Error()
      if (request !== controller) return
      if (!append && !entries.length) {
        if (kind.value === "script")
          notice(
            script ? "这份脚本暂无符合条件的战绩" : "当前筛选下暂无游客脚本战绩",
            "游客脚本在联机房间产生战绩后上榜。",
          )
        else notice(focus === "all" ? "暂无回合记录" : "当前筛选下尚未上榜", "可以切换玩法或战绩来源查看。")
        return
      }
      if (entries.length) {
        const body = append ? list.querySelector("tbody") : makeTable()
        for (const entry of entries) {
          if (displayed.has(entry.participantId)) continue
          displayed.add(entry.participantId)
          addRow(body, entry)
        }
      }
      offset += entries.length
      list.querySelector(".boji-score-retry")?.remove()
      moreButton.hidden = !!script || focus !== "all" || !hasMore || !entries.length
      status.textContent =
        !script && focus === "all"
          ? "已显示 " + displayed.size + " 位参赛者"
          : "当前排名第 " + entries[0].rank + " 位"
    } catch {
      if (request !== controller || controller.signal.aborted) return
      if (append) {
        list.querySelector(".boji-score-retry")?.remove()
        list.append(element("p", "boji-score-retry", "未能读取下一页，请重试。"))
        status.textContent = "未能读取下一页"
      } else notice("暂时无法读取战绩", "请检查网络，然后刷新排行榜。")
    } finally {
      if (request === controller) {
        list.removeAttribute("aria-busy")
        moreButton.disabled = false
      }
    }
  }

  $("bojiRoundAll").addEventListener("click", () => {
    clearScriptLink()
    refresh()
  })
  document.addEventListener("boji:view", (event) => {
    if (event.detail !== "rounds" && new URLSearchParams(location.search).has("script")) clearScriptLink()
  })
  for (const select of [$("bojiRoundMode"), $("bojiRoundSource"), kind])
    select.addEventListener("change", () => {
      if (kind.value !== "all" && focus !== kind.value) focus = "all"
      refresh()
    })
  for (const button of focusGroup.querySelectorAll("button"))
    button.addEventListener("click", () => {
      focus = button.dataset.rankFocus
      if (kind.value !== "all" && focus !== "all" && kind.value !== focus) kind.value = "all"
      refresh()
    })
  window.addEventListener("leqra-account", () => {
    if (!$("bojiStandings").hidden && document.body.classList.contains("boji-home")) refresh()
  })
  document.querySelector('[data-boji-refresh="rounds"]').addEventListener("click", () => refresh())
  moreButton.addEventListener("click", () => refresh(true))
  window.bojiRoundBoard = Object.freeze({ refresh })
})()
