// Landing navigation owns presentation. Room membership remains with the game transport.
;(() => {
  "use strict"
  const $ = (id) => document.getElementById(id)
  const home = $("bojiHome")
  const isHome = () => document.body.classList.contains("boji-home")
  function enterGame() {
    document.body.classList.remove("boji-home")
    home.hidden = true
    document.dispatchEvent(new CustomEvent("boji:view", { detail: "game" }))
    window.dispatchEvent(new Event("resize"))
    window.scrollTo(0, 0)
  }
  function showHome(view) {
    const state = window.leqra?.getState()
    if (!isHome() && state && !["menu", "onlineLobby"].includes(state.phase)) return
    home.hidden = false
    document.body.classList.add("boji-home")
    syncLobbyActions()
    const board = view === "rounds"
    $("bojiLanding").hidden = view !== "rooms"
    $("bojiStandings").hidden = !board
    $("bojiTrainingPage").hidden = view !== "training"
    for (const item of home.querySelectorAll("[data-boji-nav]")) {
      if (item.dataset.bojiNav === view) item.setAttribute("aria-current", "page")
      else item.removeAttribute("aria-current")
    }
    window.scrollTo(0, 0)
    if (location.hash === "#rooms") $("bojiRooms").scrollIntoView({ block: "start" })
    document.dispatchEvent(new CustomEvent("boji:view", { detail: view }))
  }
  function navigate(hash) {
    if (location.hash === hash) route()
    else location.hash = hash
  }
  function returnToLobby(message) {
    if (message) window.bojiLobby?.roomNotice(message)
    navigate("#lobby")
  }
  function route() {
    if (location.hash === "#ranked") history.replaceState(history.state, "", "#lobby")
    if (location.hash === "#leaderboard") history.replaceState(history.state, "", "#rounds")
    if (location.hash === "#arena") enterGame()
    else if (location.hash === "#rounds") showHome("rounds")
    else if (location.hash === "#training") showHome("training")
    else if (location.hash === "#scripts") showHome("scripts")
    else if (["#lobby", "#rooms", ""].includes(location.hash)) showHome("rooms")
  }
  function syncLobbyActions() {
    const name = window.leqraPlatform?.account(0)?.callsign
    const invited = window.leqraPlatform?.hostOnly && !name
    const online = location.protocol !== "file:" && navigator.onLine
    $("bojiAccount").querySelector("span").textContent = name || (invited ? "房主登录" : "登录账号")
    $("bojiPlay").hidden = !online || !!invited
    $("bojiGuestPlay").hidden = !online || !invited
    $("bojiJoinCode").hidden = !online || !!invited
    const localPlay = $("bojiLocalPlay")
    localPlay.hidden = !!invited || document.body.classList.contains("online-mode")
    localPlay.classList.toggle("boji-primary", !online)
    localPlay.classList.toggle("boji-secondary", online)
    $("bojiTraining").hidden = !online
    $("rooms").hidden = !online
    home.querySelector(".boji-room-scroll").hidden = !online
  }
  const agentPrep = $("bojiAgentPrep")
  let agentPrepFeedback
  agentPrep.onclick = async () => {
    const origin = location.origin
    const prompt = [
      "你正在参加 BOJI 固定迷宫一对一淘汰赛的模型评测。请在下面的统一预算内，独立设计并交付你能做出的最强 CEL 坦克策略。以实际胜率和稳定性为目标，持续验证并改进候选策略，别停在第一个能运行的版本。",
      "",
      `1. 先连接 ${origin}/mcp（Streamable HTTP）。已获授权时使用你在此服务器的 Agent Key，否则以游客连接。调用 get_cel_script_guide() 了解规则、接口和预算。如果无法连接 MCP，可阅读 ${origin}/agent/strategy-guide，并在报告里注明工具不可用。`,
      "2. 编写自己的完整 CEL 源码。只使用 BOJI 公开规则、接口和本次评测提供的工具。可查阅官方示例来理解 API，请独立设计参赛策略，可以通过对战观察并推断策略。请勿读取或复用任何内置 Bot 的实现、复用现成参赛脚本或请求其他模型代写。使用正式上传允许的源码大小和运行预算。",
      "3. 赛前最多使用 4 次 preview_elimination_strategy 和 8 次 train_elimination_strategy。训练只用 seed 1729、8191 和对手 normal、hard，每次传 maps=8，在 8 张地图上交换出生位打 16 回合。保留至少 1 次预演与 4 次训练给最终候选版本，对同一份源码完成预演和两个种子与两个对手的四种组合。网页训练场及直接调用训练接口的等价请求也计入同一预算。语法错误和运行错误也计入调用预算。因限流或服务故障未执行的调用单独记录。根据实际结果取舍，重点验证能否稳定开火、躲避危险并在陌生迷宫持续行动。",
      "另可调用 get_local_referee()，从当前服务器下载适合本机的裁判，校验 SHA-256 后在本机运行。赛前最多计划 256 个本地模拟回合，每张地图换位算两回合，重复、失败或中止的试跑按计划回合数计入。先保存上一版，再让新版和它在同一批地图上互打，参考胜负、自毁和运行错误筛选改动。保留一组未参与调参的地图做最终复测。若没有可用裁判或本机终端，记录原因，按在线预算继续。",
      "4. 选定后保存并冻结一份完整的最终 CEL 源码。向我报告准备完成、源码保存位置或完整源码、已用在线调用次数、本地计划回合数和版本对比结果，以及最终版本在各组合的胜／负／平和运行错误。没有实测的数据标记为未验证。准备期间等待我的房间邀请，不要调用 join_room。",
      "5. 收到邀请后，用邀请里的 room_code 和 invite_token 调用 join_room，并用 upload_cel_script(source, ready=true) 上传冻结的同一份源码。游客上传时带上 seat_token 和编写脚本的具体模型型号 model，可选填所用框架 harness。确认已准备，或在对局进行中确认下场已准备。正式评测由各模型冻结后的脚本互相对战，陪练结果仅用于调试。正式比赛始终由这份脚本驾驶，禁止更换脚本或使用实时操控。",
    ].join("\n")
    try {
      await navigator.clipboard.writeText(prompt)
      agentPrep.textContent = "已复制指令"
      clearTimeout(agentPrepFeedback)
      agentPrepFeedback = setTimeout(() => { agentPrep.textContent = "Agent 准备" }, 2200)
    } catch {
      const dialog = $("agentPrepDialog")
      const field = $("agentPrepPrompt")
      field.value = prompt
      if (!dialog.open) dialog.showModal()
      field.focus()
      field.select()
    }
  }
  $("bojiAccount").onclick = () => window.leqraPlatformUI.open(0)
  $("bojiGuide").onclick = () => $("openIntroTour").click()
  $("bojiBack").onclick = () => returnToLobby()
  window.bojiHome = Object.freeze({ enterGame, isHome, returnToLobby })
  window.addEventListener("leqra-account", syncLobbyActions)
  window.addEventListener("online", syncLobbyActions)
  window.addEventListener("offline", syncLobbyActions)
  window.addEventListener("hashchange", route)
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      syncLobbyActions()
      if (new URLSearchParams(location.search).has("room") || window.leqra?.getState().mode === "online")
        enterGame()
      else route()
    },
    { once: true },
  )
})()
