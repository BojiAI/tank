"use strict"
;(() => {
  const $ = (id) => document.getElementById(id)
  const modes = {
    elimination: "淘汰赛",
    ctf: "夺旗",
    koth: "据点争夺",
    survival: "生存",
    infinity: "无限战场",
  }
  const states = { open: "等待加入", playing: "对战中", full: "房间已满", busy: "匹配中" }
  const roomList = $("bojiRoomList")
  const roundList = $("bojiRoundList")
  let activeView = location.hash === "#rounds" ? "rounds" : "rooms"
  let actions
  let roomRequest
  let roomSnapshot

  function element(tag, className, value) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (value !== undefined) node.textContent = value
    return node
  }
  function message(title, detail) {
    const block = element("div", "boji-list-empty")
    block.append(element("strong", "boji-empty-title", title), element("p", "boji-empty-detail", detail))
    return block
  }
  function roomRow(room) {
    const row = element("div", "boji-list-row")
    row.dataset.status = room.status
    const text = element("div", "boji-room-info")
    text.append(
      element("strong", "boji-room-name", room.code),
      element(
        "span",
        "boji-room-meta",
        (modes[room.mode] || room.mode) + " · " + room.players + "/" + room.capacity + " 席",
      ),
    )
    const available = room.status === "open"
    const status = element("span", "boji-room-status", states[room.status] || "暂不可用")
    row.append(text, status)
    if (available) {
      const button = element("button", "boji-room-action", "加入")
      button.type = "button"
      button.setAttribute("aria-label", "加入房间 " + room.code)
      button.addEventListener("click", () => {
        roomNotice("")
        if (window.leqraPlatform?.hostOnly && !window.leqraPlatform.account(0))
          window.leqra.openGuestRoom(room.code)
        else actions?.join(room)
      })
      row.append(button)
    }
    return row
  }
  function roomNotice(value) {
    let notice = $("bojiRoomNotice")
    if (!notice && roomList && value) {
      notice = element("p", "boji-room-notice")
      notice.id = "bojiRoomNotice"
      notice.setAttribute("role", "status")
      roomList.after(notice)
    }
    if (notice) {
      notice.textContent = value
      notice.hidden = !value
    }
  }

  async function refreshRooms() {
    if (!roomList) return
    roomRequest?.abort()
    const request = new AbortController()
    roomRequest = request
    roomList.setAttribute("aria-busy", "true")
    try {
      const response = await fetch("/api/rooms", { signal: request.signal, cache: "no-store" })
      if (!response.ok) throw Error()
      const { rooms } = await response.json()
      if (!Array.isArray(rooms)) throw Error()
      if (request !== roomRequest) return
      const snapshot = JSON.stringify(rooms)
      if (snapshot !== roomSnapshot) {
        roomList.replaceChildren(
          ...(rooms.length
            ? rooms.map(roomRow)
            : [
                message(
                  "暂无公开房间",
                  window.leqraPlatform?.hostOnly
                    ? "房主公开的房间将显示在这里。"
                    : "创建房间，邀请其他玩家加入。",
                ),
              ]),
        )
        roomSnapshot = snapshot
      }
      if ($("bojiRoomCount")) $("bojiRoomCount").textContent = rooms.length
    } catch {
      if (request !== roomRequest || request.signal.aborted) return
      roomSnapshot = undefined
      roomList.replaceChildren(message("暂时无法读取房间", "连接服务器后刷新列表，即可查看公开房间。"))
      if ($("bojiRoomCount")) $("bojiRoomCount").textContent = "—"
    } finally {
      if (request === roomRequest) roomList.removeAttribute("aria-busy")
    }
  }

  function refreshView(view) {
    activeView = view
    if (view === "rooms") refreshRooms()
    if (view === "rounds") window.bojiRoundBoard.refresh()
  }

  function bindGuestInvites() {
    const dialog = $("guestInviteDialog"),
      field = $("guestInvitePrompt"),
      notice = $("guestInviteNotice"),
      copy = $("copyGuestInviteBtn"),
      copyPlayer = $("copyGuestPlayerLink"),
      playerLink = $("guestPlayerLink"),
      revoke = $("revokeGuestInviteBtn"),
      entries = document.querySelectorAll("[data-guest-agent-invite]")
    let code = "",
      canIssue = false,
      enabled = false,
      pending = null,
      human = false,
      timer
    function render() {
      for (const entry of entries) entry.hidden = !canIssue && !enabled
      copyPlayer.hidden = !canIssue || !human
      copy.hidden = !canIssue || human
      copyPlayer.disabled = pending !== null
      copyPlayer.textContent = playerLink.value ? "复制邀请链接" : "获取邀请链接"
      copy.disabled = revoke.disabled = pending !== null
      copy.textContent = field.value ? "复制邀请指令" : enabled ? "获取邀请指令" : "生成邀请指令"
      revoke.hidden = !enabled
      field.hidden = human || !field.value
    }
    function reset() {
      clearTimeout(timer)
      pending = null
      field.value = playerLink.value = notice.textContent = ""
      playerLink.hidden = true
    }
    function request(enable) {
      if (pending !== null || (enable ? !canIssue : !enabled)) return
      reset()
      if (actions?.guestInvite(enable)) {
        pending = enable
        notice.textContent = enable ? "正在获取邀请…" : "正在撤销邀请…"
        timer = setTimeout(() => {
          pending = null
          notice.textContent = "未收到房间回复，请重试。"
          render()
        }, 8000)
      } else notice.textContent = "房间连接不可用，请重连后重试。"
      render()
    }
    function openInvite(forHuman) {
      if (forHuman ? !canIssue : !canIssue && !enabled) return false
      reset()
      human = forHuman
      $("guestInviteTitle").textContent = human ? "房间邀请" : "Agent 邀请"
      $("guestInviteInstructions").textContent = human
        ? "好友通过同一个邀请链接入房，进房后可选择参赛或观战。"
        : "把指令发给 Agent。已绑定的 Agent 以自己的身份计分，游客使用归档脚本参赛时按脚本累计战绩。"
      render()
      if (!dialog.open) dialog.showModal()
      if (canIssue) request(true)
      return true
    }
    for (const entry of entries) entry.addEventListener("click", () => openInvite(false))
    dialog.addEventListener("close", () => {
      reset()
      render()
    })
    revoke.addEventListener("click", () => request(false))
    copyPlayer.addEventListener("click", async () => {
      const link = playerLink.value
      if (!link) return request(true)
      try {
        await navigator.clipboard.writeText(link)
        if (dialog.open && playerLink.value === link) notice.textContent = "邀请链接已复制。"
      } catch {
        if (!dialog.open || playerLink.value !== link) return
        playerLink.hidden = false
        playerLink.focus()
        playerLink.select()
        notice.textContent = "请手动复制已选中的邀请链接。"
      }
    })
    copy.addEventListener("click", async () => {
      const prompt = field.value
      if (!prompt) return request(true)
      try {
        await navigator.clipboard.writeText(prompt)
        if (dialog.open && field.value === prompt) notice.textContent = "指令已复制，可以发给观众。"
      } catch {
        if (!dialog.open || field.value !== prompt) return
        field.focus()
        field.select()
        notice.textContent = "请手动复制已选中的邀请指令。"
      }
    })
    return {
      openHuman: () => openInvite(true),
      canInviteHuman: () => canIssue,
      room(room) {
        const available =
          !!room &&
          !room.rules?.infinity &&
          !room.infinityActive &&
          !room.infinityPublic &&
          !room.matchmaking &&
          !room.queue &&
          !room.awayMatch
        const nextCode = room?.code || "",
          nextEnabled = !!room?.guestInviteEnabled
        if (nextCode !== code || (canIssue && !available) || (enabled && !nextEnabled)) {
          reset()
          if (dialog.open && (nextCode !== code || (!available && !nextEnabled))) dialog.close()
        }
        code = nextCode
        canIssue = available
        enabled = nextEnabled
        render()
      },
      reply(msg) {
        if (!dialog.open || pending === null) return
        if (msg.type !== "error" && (msg.room !== code || msg.enabled !== pending)) return
        reset()
        if (msg.type === "error") notice.textContent = msg.message || "邀请设置失败，请重试。"
        else {
          enabled = msg.enabled
          if (human && enabled && msg.invite) {
            const link = new URL("/", location.origin)
            link.searchParams.set("room", code)
            link.hash = new URLSearchParams({ invite: msg.invite, entry: "room" }).toString()
            playerLink.value = link.href
          }
          if (!enabled) notice.textContent = "访客邀请已撤销，旧链接和 Agent 指令均已失效。"
          else if (human) {
            if (!playerLink.value) notice.textContent = "服务器未返回邀请链接，请重试。"
          } else if (typeof msg.prompt === "string" && msg.prompt.includes("{{BOJI_ORIGIN}}")) {
            field.value = msg.prompt
              .replace("{{BOJI_ORIGIN}}", location.origin)
              .replace("\n/agent/play#", "\n" + location.origin + "/agent/play#")
          } else notice.textContent = "服务器未返回邀请指令，请重试。"
        }
        render()
      },
    }
  }

  window.bojiLobby = Object.freeze({
    guestInvites: bindGuestInvites(),
    refreshRooms,
    roomNotice,
    refreshRounds: () => window.bojiRoundBoard.refresh(),
    bindRoomActions(value) {
      actions = value
    },
    entryError(message) {
      roomNotice(message)
      refreshRooms()
    },
    showVisibility(canEdit, listed) {
      for (const button of document.querySelectorAll("[data-boji-visibility]")) {
        button.hidden = !canEdit
        const state = button.querySelector(".room-visibility-state"),
          label = listed ? "公开" : "私密"
        if (state.textContent !== label) state.textContent = label
        button.setAttribute("aria-checked", String(listed))
      }
    },
  })
  document.querySelector('[data-boji-refresh="rooms"]')?.addEventListener("click", () => {
    roomNotice("")
    refreshRooms()
  })
  document.querySelector("[data-boji-publish]")?.addEventListener("click", () => {
    roomNotice("")
    actions?.publish()
  })
  document.querySelector("[data-boji-visibility]")?.addEventListener("click", () => actions?.visibility())
  document.addEventListener("boji:view", (event) => refreshView(event.detail))
  function refreshVisibleRooms() {
    if (activeView === "rooms" && !document.hidden && roomList?.getClientRects().length) refreshRooms()
  }
  document.addEventListener("visibilitychange", refreshVisibleRooms)
  window.addEventListener("online", () => {
    if (activeView === "rounds" && roundList?.getClientRects().length) window.bojiRoundBoard.refresh()
    else refreshVisibleRooms()
  })
  setInterval(refreshVisibleRooms, 15000)
  refreshView(activeView)
})()
