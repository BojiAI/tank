(() => {
  "use strict"
  const $ = (id) => document.getElementById(id),
    library = $("scriptLibraryPage"),
    heading = $("scriptLibraryHeading"),
    home = $("bojiHome"),
    dialog = $("scriptLibrary"),
    list = $("libraryScripts"),
    listStatus = $("libraryListStatus"),
    form = $("libraryDetail"),
    status = $("libraryStatus"),
    name = $("libraryName"),
    disabled = $("libraryDisabled"),
    prev = $("libraryPrev"),
    next = $("libraryNext"),
    add = $("libraryAdd"),
    save = $("librarySave")
  const api = (path, body) => window.leqraPlatform.request(0, "script-library" + path, body),
    date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }),
    score = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }),
    pageSize = 25
  let allowed = false,
    accessChecked = false,
    room = "",
    roomScreen = false,
    opener = null,
    offset = 0,
    more = false,
    current = null,
    busy = false,
    revision = 0,
    detailRevision = 0

  function sync() {
    $("lobbyScriptLibrary").hidden = !allowed
    $("roomScriptLibrary").hidden = !allowed || !room || !roomScreen
    add.hidden = opener?.id !== "roomScriptLibrary" || !room || !roomScreen
    add.disabled = busy || !current || current.disabled || disabled.checked
    save.disabled = busy
    prev.disabled = busy || offset === 0
    next.disabled = busy || !more
  }

  function closePage(restoreFocus = false) {
    if (library.hidden) return
    revision++
    busy = false
    if (dialog.open) dialog.close()
    clearDetail()
    list.replaceChildren()
    library.hidden = true
    if (library.parentElement !== home) home.append(library)
    document.body.classList.remove("script-library-open")
    if (restoreFocus && opener && !opener.hidden) opener.focus()
    opener = null
  }

  async function refreshAccess() {
    allowed = false
    accessChecked = false
    closePage()
    const requestID = ++revision
    sync()
    if (!window.leqraPlatform.account(0)) {
      syncRoute()
      return
    }
    try {
      const result = await api("/access")
      if (requestID === revision) {
        accessChecked = true
        allowed = result.allowed === true
        sync()
        syncRoute()
      }
    } catch {
      if (requestID === revision) {
        accessChecked = true
        syncRoute()
      }
    }
  }

  function clearDetail() {
    current = null
    form.hidden = true
    name.value = ""
    disabled.checked = false
    $("libraryStanding").removeAttribute("href")
    $("libraryModels").replaceChildren()
    $("librarySource").value = ""
  }

  async function run(notice, action) {
    if (busy || !allowed || library.hidden) return
    const requestID = revision,
      selection = detailRevision,
      pageActive = () => requestID === revision && !library.hidden,
      active = () => pageActive() && (notice !== status || (selection === detailRevision && dialog.open))
    busy = true
    notice.textContent = "处理中…"
    sync()
    try {
      const message = await action(active, pageActive)
      if (active()) notice.textContent = message || ""
    } catch (error) {
      if (active()) notice.textContent = error.message
    } finally {
      if (requestID === revision) {
        busy = false
        sync()
      }
    }
  }

  function renderDetail(entry) {
    clearDetail()
    current = entry
    $("libraryStanding").href = "/?" + new URLSearchParams({ script: entry.id }) + "#rounds"
    name.value = entry.name
    disabled.checked = entry.disabled
    for (const model of entry.models) {
      const line = document.createElement("div")
      line.textContent = model.name + (model.harnesses.length ? " · " + model.harnesses.join(" / ") : "")
      $("libraryModels").append(line)
    }
    $("librarySource").value = entry.source
    form.hidden = false
  }

  function openDetail(id) {
    if (busy || dialog.open) return
    detailRevision++
    clearDetail()
    dialog.showModal()
    run(status, async (active) => {
      const entry = await api("/detail?id=" + encodeURIComponent(id))
      if (active()) renderDetail(entry)
    })
  }

  function renderRow(entry) {
    const row = document.createElement("tr"),
      button = document.createElement("button")
    button.type = "button"
    button.textContent = entry.name
    button.dataset.script = entry.id
    button.setAttribute("aria-haspopup", "dialog")
    row.insertCell().append(button)
    const badge = row.insertCell().appendChild(document.createElement("span"))
    badge.textContent = entry.disabled ? "已停用" : "已启用"
    badge.dataset.disabled = entry.disabled
    row.insertCell().textContent = date.format(entry.created)
    renderMetadata(row, entry.models)
    row.insertCell().textContent = score.format(entry.rating)
    row.insertCell().textContent = entry.tierName + " · " + entry.stars + " 星"
    row.addEventListener("click", () => openDetail(entry.id))
    return row
  }

  function renderMetadata(row, models) {
    const modelCell = row.cells[3] || row.insertCell(),
      harnessCell = row.cells[4] || row.insertCell()
    modelCell.replaceChildren()
    harnessCell.replaceChildren()
    if (!models.length) {
      modelCell.textContent = harnessCell.textContent = "—"
      return
    }
    for (const model of models) {
      const modelLine = document.createElement("div"),
        harnessLine = document.createElement("div")
      modelLine.textContent = model.name
      harnessLine.textContent = model.harnesses.join(" / ") || "—"
      modelCell.append(modelLine)
      harnessCell.append(harnessLine)
    }
  }

  async function page(start, active) {
    const data = await api("?offset=" + start)
    if (!active()) return
    offset = start
    more = data.more
    list.replaceChildren(...data.scripts.map(renderRow))
    $("libraryPageNumber").textContent = "第 " + (offset / pageSize + 1) + " 页"
    return data.scripts.length ? "" : "暂无游客脚本。"
  }

  function open(fromRoom) {
    if (!allowed || !library.hidden) return
    opener = $(fromRoom ? "roomScriptLibrary" : "lobbyScriptLibrary")
    $("libraryBack").hidden = !fromRoom
    $("libraryBack").textContent = "返回房间"
    offset = 0
    more = false
    $("libraryPageNumber").textContent = ""
    if (fromRoom) {
      document.body.append(library)
      document.body.classList.add("script-library-open")
    }
    library.hidden = false
    heading.focus({ preventScroll: true })
    run(listStatus, (active) => page(0, active))
  }

  function syncRoute() {
    if (location.hash !== "#scripts" || !window.bojiHome?.isHome()) return
    if (allowed) open(false)
    else if (!window.leqraPlatform.account(0) || accessChecked) location.replace("#lobby")
  }

  $("roomScriptLibrary").addEventListener("click", () => open(true))
  $("libraryBack").addEventListener("click", () => closePage(true))
  dialog.addEventListener("close", () => {
    if (!dialog.open) clearDetail()
  })
  prev.addEventListener("click", () => run(listStatus, (active) => page(Math.max(0, offset - pageSize), active)))
  next.addEventListener("click", () => run(listStatus, (active) => page(offset + pageSize, active)))
  disabled.addEventListener("change", sync)
  form.addEventListener("submit", (event) => {
    event.preventDefault()
    if (!current) return
    run(status, async (active, pageActive) => {
      const id = current.id
      await api("/update", { id, name: name.value, disabled: disabled.checked })
      if (!pageActive()) return
      const updated = await api("/detail?id=" + encodeURIComponent(id))
      if (!pageActive()) return
      const row = Array.from(list.rows).find((item) => item.querySelector("button").dataset.script === id)
      if (row) {
        // Keep the initiating button attached so the dialog restores focus to it.
        row.cells[0].firstElementChild.textContent = updated.name
        row.cells[1].firstElementChild.textContent = updated.disabled ? "已停用" : "已启用"
        row.cells[1].firstElementChild.dataset.disabled = updated.disabled
        renderMetadata(row, updated.models)
      }
      if (active()) renderDetail(updated)
      return "已保存。"
    })
  })
  add.addEventListener("click", () => {
    if (add.hidden || !current || current.disabled) return
    run(status, async (active) => {
      await api("/add", { id: current.id, room })
      if (!active()) return
      closePage()
      const tools = $("rosterTools")
      tools.open = false
      if (!tools.hidden) tools.querySelector("summary").focus()
    })
  })
  window.bojiScriptLibrary = {
    showRoom(visible) {
      if (!visible && roomScreen && opener?.id === "roomScriptLibrary") closePage()
      roomScreen = visible
      sync()
    },
    setRoom(code) {
      if (code !== room && opener?.id === "roomScriptLibrary") closePage()
      room = code
      sync()
    },
  }
  document.addEventListener("boji:view", (event) => {
    if (event.detail === "scripts") syncRoute()
    else closePage()
  })
  window.addEventListener("leqra-account", (event) => {
    if (event.detail.seat === 0 && event.detail.sessionChanged) refreshAccess()
  })
  window.addEventListener("online", () => {
    if (!allowed && window.leqraPlatform.account(0)) refreshAccess()
  })
  refreshAccess()
})()
