// The room broadcast is authoritative online. Offline rooms provide the same rows.
;(() => {
  const panel = document.getElementById("roomStandings")
  const list = document.getElementById("roomStandingRows")
  const more = document.getElementById("roomStandingMore")
  if (!panel || !list || !more) return
  const pageSize = 12
  const back = document.getElementById("roomStandingBack")
  const status = document.getElementById("roomStandingPage")
  let offset = 0,
    key = null,
    total = 0,
    pageRows = [],
    identify,
    request,
    pending,
    sent,
    timer
  let broadcast = new Map(),
    signature
  const labels = {
    human: "真人",
    agent: "Agent",
    guestAgent: "游客 Agent",
    guestPlayer: "游客",
    local: "本地玩家",
  }
  function element(tag, value, className) {
    const node = document.createElement(tag)
    if (value !== undefined) node.textContent = value
    if (className) node.className = className
    return node
  }
  function draw() {
    const rows = []
    for (let i = offset + 1; i <= Math.min(total, offset + pageSize); i++) {
      const row = broadcast.get(i) || pageRows.find((entry) => entry.rank === i)
      if (row) rows.push({ ...row, ...identify(row) })
    }
    const nodes = rows.map((row) => {
      const tr = element("tr")
      const identity = element("th")
      identity.scope = "row"
      const pilot = element("span", row.label, "room-standing-pilot")
      if (row.local) pilot.classList.add("local-pilot")
      if (row.color) pilot.style.setProperty("--standing-color", row.color)
      identity.append(pilot, element("small", labels[row.kind] || "玩家"))
      const wld = element("td", [row.wins, row.losses, row.draws].join(" / "))
      const combat = element("td", [row.eliminations, row.deaths].join(" / "))
      combat.append(element("small", "其中自毁 " + row.selfDestructs))
      tr.append(element("td", row.rank), identity, wld, combat)
      return tr
    })
    list.replaceChildren(...nodes)
    back.disabled = offset === 0
    more.disabled = offset + pageSize >= total
    document.getElementById("roomStandingPages").hidden = total <= pageSize
    document.getElementById("roomStandingEmpty").hidden = total > 0
    list.closest("table").hidden = !total
    status.textContent = total ? Math.floor(offset / pageSize) + 1 + " / " + Math.ceil(total / pageSize) : ""
  }
  function loadPage() {
    if (!request || !total || !panel.getClientRects().length) return
    for (let rank = offset + 1; rank <= Math.min(total, offset + pageSize); rank++) {
      if (broadcast.has(rank)) continue
      if (pending === offset) return
      clearTimeout(timer)
      sent = pending = offset
      if (request(offset)) {
        timer = setTimeout(() => {
          if (pending === offset) {
            pending = undefined
            status.textContent = "读取超时，可重新翻页"
          }
        }, 5000)
      } else {
        pending = undefined
        status.textContent = "连接中断"
      }
      return
    }
  }
  function show(offsetToShow) {
    clearTimeout(timer)
    pending = sent = undefined
    pageRows = []
    offset = offsetToShow
    draw()
    loadPage()
  }
  function render(roomKey, rows = [], count, identity, fetchPage) {
    panel.hidden = !roomKey
    if (roomKey !== key) {
      key = roomKey
      offset = 0
      clearTimeout(timer)
      pending = sent = signature = undefined
      pageRows = []
    }
    if (!roomKey) return
    identify = identity
    request = fetchPage
    total = count ?? rows.length
    const next = JSON.stringify([total, rows.map((row) => [row, identity(row)])])
    if (next !== signature) {
      signature = next
      broadcast = new Map(rows.map((row, i) => [row.rank || i + 1, row.rank ? row : { ...row, rank: i + 1 }]))
      offset = Math.min(offset, Math.floor(Math.max(0, total - 1) / pageSize) * pageSize)
      draw()
      loadPage()
    } else if (!pageRows.length && pending === undefined) loadPage()
  }
  function receive(message) {
    if (message.offset !== sent || sent !== offset || !Array.isArray(message.entries)) return
    clearTimeout(timer)
    sent = pending = undefined
    pageRows = message.entries
    total = message.total
    draw()
  }
  back.onclick = () => show(Math.max(0, offset - pageSize))
  more.onclick = () => show(offset + pageSize)
  window.bojiRoomStandings = Object.freeze({ render, receive })
})()
