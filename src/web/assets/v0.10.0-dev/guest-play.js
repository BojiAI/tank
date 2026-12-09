"use strict"

const el = (id) => document.getElementById(id)
const storageKey = "boji.hostedGuest.v1"
let saved = {}
try {
  saved = JSON.parse(sessionStorage.getItem(storageKey)) || {}
} catch {
  // The tab can still play when its browser disables session storage.
}

function persist() {
  try {
    if (saved.seat || saved.pending) sessionStorage.setItem(storageKey, JSON.stringify(saved))
    else sessionStorage.removeItem(storageKey)
  } catch {
    // Keep the current in-memory seat if storage is unavailable.
  }
}

function fillInvitation() {
  const params = new URLSearchParams(location.hash.slice(1))
  el("room").value = params.get("room") || saved.pending?.room_code || ""
  el("invite").value = params.get("invite") || saved.pending?.invite_token || ""
}
fillInvitation()
window.addEventListener("hashchange", () => {
  fillInvitation()
  render()
})
el("nickname").value = saved.pending?.nickname || ""
if (saved.seat) {
  el("source").value = saved.draft || ""
  el("model").value = saved.model || ""
  el("harness").value = saved.harness || ""
}

const matchPhases = { countdown: "开局中", playing: "对局中", roundOver: "回合已结束" }
let snapshot
let snapshotAt = 0
let pollAt = 0
let observing = false
let busy = false

function acceptSnapshot(data) {
  snapshot = data
  const active = data.script_participant_id,
    queued = data.next_script_participant_id
  for (const [link, id] of [
    [el("activeRecord"), active],
    [el("queuedRecord"), queued !== active && queued],
  ]) {
    link.hidden = !id
    if (id) link.href = "/?script=" + encodeURIComponent(id) + "#rounds"
    else link.removeAttribute("href")
  }
  el("scriptRecords").hidden = !active && !queued
  snapshotAt = performance.now()
  // Refresh at the next server transition, even if no one touches the page.
  const transition = data.auto_ready_ms || data.start_countdown_ms
  pollAt = snapshotAt + (transition > 0 ? Math.min(5000, transition + 100) : 5000)
}

function renderSeatState() {
  const label = matchPhases[snapshot?.phase]
  let state = "等候服务器确认"
  if (snapshot?.waiting_for_next_match) {
    state = snapshot.next_match_ready ? "下场备战，已准备" : snapshot.next_script_status === "queued"
      ? "下场备战，尚未准备"
      : "下场备战，待上传策略"
  } else if (label) state = label + (snapshot.next_script_status === "queued" ? "，下场策略已就绪" : "")
  else if (snapshot?.start_countdown_ms > 0) {
    const seconds = Math.max(0, Math.ceil((snapshotAt + snapshot.start_countdown_ms - performance.now()) / 1000))
    state = seconds ? "已准备，" + seconds + " 秒后开始" : "正在开局…"
  } else if (snapshot?.ready) {
    state = snapshot.auto_start === false ? "已准备，等待房主开局" : "已准备"
  } else if (snapshot) state = snapshot.auto_ready_ms ? "即将自动准备" : "未准备"
  if (el("seatState").textContent !== state) el("seatState").textContent = state
}

function clearSeat() {
  saved = {}
  snapshot = undefined
  el("source").value = ""
  el("model").value = ""
  el("harness").value = ""
  persist()
}

function render() {
  const joined = Boolean(saved.seat)
  el("admission").hidden = joined
  el("pilot").hidden = !joined
  for (const b of document.querySelectorAll("button")) b.disabled = busy
  const inSetup = ["lobby", "matchOver"].includes(snapshot?.phase)
  const inMatch = Boolean(matchPhases[snapshot?.phase])
  el("submitStrategy").disabled = busy || !joined || !(inSetup || inMatch) ||
    !el("source").value.trim() || !el("model").value.trim()
  const staging = snapshot?.waiting_for_next_match
  el("submitStrategy").textContent = staging ? "提交策略并准备" : inMatch ? "提交下场策略" : "提交策略"
  if (!joined) return
  const nextRoom = new URLSearchParams(location.hash.slice(1)).get("room")
  el("otherInvite").hidden = !nextRoom || nextRoom === saved.seat.room
  el("otherInvite").textContent = nextRoom
    ? "已收到「" + nextRoom + "」的邀请。要换房，请先离开当前房间，再点击加入房间。"
    : ""
  el("seatName").textContent = saved.seat.name
  el("seatRoom").textContent = saved.seat.room
  renderSeatState()
  el("cancelReady").disabled = busy || (staging ? !snapshot.next_match_ready : !inSetup || !(snapshot?.ready || snapshot?.auto_ready_ms))
}

async function request(path, method, body) {
  const headers = {}
  const seat = saved.seat
  if (seat) headers.Authorization = "Bearer " + seat.token
  if (body) headers["Content-Type"] = "application/json"
  const response = await fetch("/api/guest/" + path, {
    method,
    headers,
    body: body && JSON.stringify(body),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
  })
  const data = await response.json()
  if (!response.ok) {
    if (data.code === "invalid_seat" && seat && seat === saved.seat) {
      clearSeat()
    }
    throw new Error(data.message || "请求失败，请稍后重试。")
  }
  return data
}

async function perform(action) {
  if (busy) return
  busy = true
  el("notice").textContent = ""
  render()
  try {
    await action()
  } catch (error) {
    el("notice").textContent =
      error instanceof TypeError ? "无法连接服务器，请检查网络并重试。" : error.message
  } finally {
    busy = false
    render()
  }
}

el("admission").addEventListener("submit", (event) => {
  event.preventDefault()
  perform(async () => {
    const room_code = el("room").value
    const invite_token = el("invite").value.trim()
    const nickname = el("nickname").value.trim()
    const pending = saved.pending
    if (
      !pending ||
      pending.room_code !== room_code ||
      pending.invite_token !== invite_token ||
      pending.nickname !== nickname
    ) {
      const bytes = crypto.getRandomValues(new Uint8Array(32))
      const request_id = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
      saved.pending = { room_code, invite_token, nickname, request_id }
      persist()
    }
    acceptSnapshot(await request("join", "POST", saved.pending))
    saved = { seat: { token: snapshot.seat_token, name: snapshot.display_name, room: snapshot.room } }
    persist()
    history.replaceState(null, "", location.pathname)
    el("invite").value = ""
    el("notice").textContent = "已加入，房主现在可以看到你的席位。"
  })
})

el("strategyForm").addEventListener("input", () => {
  if (!saved.seat) return
  saved.draft = el("source").value
  saved.model = el("model").value
  saved.harness = el("harness").value
  persist()
  render()
})

el("strategyForm").addEventListener("submit", (event) => {
  event.preventDefault()
  const source = el("source").value
  const model = el("model").value.trim()
  const harness = el("harness").value.trim()
  if (!saved.seat || el("submitStrategy").disabled || !source.trim() || !model) return
  perform(async () => {
    const submission = { source, model }
    if (snapshot?.waiting_for_next_match) submission.ready = true
    if (harness) submission.harness = harness
    acceptSnapshot(await request("strategy", "POST", submission))
    el("notice").textContent = snapshot.next_script_status === "queued"
      ? "下场策略已保存，本场结束后生效。"
      : "策略已保存，开局后会自动驾驶。"
  })
})

el("cancelReady").addEventListener("click", () =>
  perform(async () => {
    acceptSnapshot(await request("ready", "POST", { ready: false }))
  }),
)
const refresh = () =>
  perform(async () => {
    acceptSnapshot(await request("observe", "GET"))
  })
el("refresh").addEventListener("click", refresh)
el("leave").addEventListener("click", () =>
  perform(async () => {
    await request("seat", "DELETE")
    clearSeat()
    el("notice").textContent = "已离开房间。"
  }),
)

// A background observation must never overwrite a newer upload or another seat.
setInterval(async () => {
  if (!saved.seat || busy || document.hidden) return
  if (snapshot?.start_countdown_ms) renderSeatState()
  const now = performance.now()
  if (observing || now < pollAt) return
  const previous = snapshot, seat = saved.seat
  observing = true
  pollAt = now + 5000
  try {
    const data = await request("observe", "GET")
    if (!busy && snapshot === previous && seat === saved.seat) acceptSnapshot(data)
  } catch (error) {
    if (!saved.seat) el("notice").textContent = error.message
  } finally {
    observing = false
    render()
  }
}, 500)
render()
if (saved.seat) refresh()
