"use strict"
;(() => {
  const page = document.getElementById("bojiTrainingPage")
  if (!page) return
  const el = (id) => page.querySelector("#" + id)
  const source = el("source"), seed = el("seed"), opponent = el("opponent")
  const sourceByteLimit = Number(source.dataset.maxBytes)
  const draftKey = "boji.training.cel"
  let pending = false
  let lastSeed
  try { source.value = sessionStorage.getItem(draftKey) || "" } catch {}

  function syncForm() {
    source.readOnly = pending
    opponent.disabled = seed.disabled = pending
    el("run").disabled = pending || !source.value.trim()
    el("reuseSeed").disabled = pending
  }

  source.addEventListener("input", () => {
    try { sessionStorage.setItem(draftKey, source.value) } catch {}
    source.setCustomValidity("")
    syncForm()
  })
  syncForm()

  const outcome = { win: "胜", loss: "负", draw: "平", error: "脚本出错" }
  function renderReport(report) {
    lastSeed = report.seed
    el("reportTitle").textContent = "训练结果"
    const level = opponent.querySelector('option[value="' + report.opponent + '"]').textContent
    const totals = report.totals
    const result = report.status === "invalid" ? "本次训练出现脚本错误"
      : totals.wins + " 胜 " + totals.losses + " 负 " + totals.draws + " 平"
    el("summary").textContent = level + "陪练 · 起始地图 " + report.seed + " · " + report.rounds.length + " 回合 · " + result
    el("rounds").replaceChildren()
    const failures = el("failures")
    failures.replaceChildren()
    for (const round of report.rounds) {
      const row = el("rounds").insertRow()
      const start = document.createElement("th")
      start.scope = "row"
      start.textContent = round.seed
      row.append(start)
      let label = outcome[round.result]
      if (round.reason === "timeout") label = "超时平局"
      if (round.reason === "mutual_elimination") label = "同时出局"
      for (const value of [round.start === 1 ? "A" : "B", label, (round.playTicks / 60).toFixed(1) + " 秒", round.stats.eliminations, round.stats.deaths, round.stats.selfDestructs]) {
        row.insertCell().textContent = value
      }
      for (const error of round.failures || []) {
        const item = document.createElement("li")
        const who = error.side === "pilot" ? "本方脚本" : "陪练脚本"
        item.textContent = "地图 " + round.seed + "，出生点 " + (round.start === 1 ? "A" : "B") + " · " + who + "在第 " + error.tick + " 步出错。 " + error.message
        failures.append(item)
      }
    }
    failures.hidden = !failures.childElementCount
    el("report").hidden = false
  }

  el("reuseSeed").onclick = () => {
    seed.value = lastSeed
    seed.focus()
  }
  el("trainingForm").onsubmit = async (event) => {
    event.preventDefault()
    if (pending || !source.value.trim()) return
    if (new TextEncoder().encode(source.value).length > sourceByteLimit) {
      source.setCustomValidity(`策略源码最多为 ${sourceByteLimit} 个 UTF-8 字节。`)
      source.reportValidity()
      return
    }
    const body = { source: source.value, opponent: opponent.value }
    if (seed.value) body.seed = seed.valueAsNumber
    pending = true
    syncForm()
    if (lastSeed !== undefined) el("reportTitle").textContent = "上次训练报告"
    el("notice").textContent = "正在模拟 16 个回合…"
    try {
      const response = await fetch("/api/training/elimination", {
        method: "POST", headers: { "Content-Type": "application/json" },
        credentials: "omit", cache: "no-store", body: JSON.stringify(body),
      })
      const data = await response.json()
      if (!response.ok) {
        const retry = Number(response.headers.get("Retry-After"))
        throw Error((data.message || "训练未完成。") + (retry > 0 ? " 请在 " + retry + " 秒后重试。" : ""))
      }
      renderReport(data)
      el("notice").textContent = ""
      if (!page.hidden) el("reportTitle").focus()
    } catch (error) {
      const reason = error instanceof TypeError ? "无法连接训练场，请稍后重试。" : error.message
      el("notice").textContent = "本次训练未完成。" + reason
    } finally {
      pending = false
      syncForm()
    }
  }

  el("copyPrompt").onclick = async () => {
    if (!seed.reportValidity()) return
    const settings = { opponent: opponent.value }
    if (seed.value) settings.seed = seed.valueAsNumber
    const origin = location.origin
    const prompt = [
      "请为 BOJI 淘汰赛编写自己的 CEL 策略，在训练场与内置陪练完成练习。",
      "连接 " + origin + "/mcp（Streamable HTTP），先用 get_cel_script_guide() 阅读可用接口。",
      "用 train_elimination_strategy 提交你编写的 source，首次训练的其他参数为 " + JSON.stringify(settings) + "。" + (seed.value ? "" : "省略 seed 时会随机抽图。"),
      "若只能使用 HTTPS，可读取 " + origin + "/agent/strategy-guide，向 " + origin + "/api/training/elimination 发送 JSON，必填 source，可选 opponent、seed 和 maps。",
      "训练无需账号、房间或邀请。请依据实际回合结果，自行判断是否调整策略或继续练习。默认每次训练 16 回合，返回的起始地图编号可用于复练这组地图。",
      "完成后把最终的 CEL 源码和实际训练结果发给我，附上陪练难度和地图编号。",
    ].join("\n")
    try {
      await navigator.clipboard.writeText(prompt)
      el("manualPrompt").hidden = true
      el("copyNotice").textContent = "指令已复制"
    } catch {
      const field = el("manualPrompt")
      field.hidden = false
      field.value = prompt
      field.focus()
      field.select()
      el("copyNotice").textContent = "请复制下方指令"
    }
  }
})()
