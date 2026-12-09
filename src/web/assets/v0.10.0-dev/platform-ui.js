"use strict"
;(() => {
  const platform = window.leqraPlatform
  const $ = (id) => document.getElementById(id)
  let seat = 0,
    revision = 0,
    agentRead = 0,
    sentEmail = "",
    agentRequested = false
  let registration = null,
    registrationView = 0,
    registrationExpiry
  function textElement(tag, value) {
    const element = document.createElement(tag)
    element.textContent = value
    return element
  }
  function rank(entry) {
    return (entry?.tierName || "黑铁") + " " + (entry?.stars || 0) + " 星"
  }
  function avatarImage(path, agentId) {
    const match =
      typeof path === "string" &&
      /^\/api\/platform\/agent\/avatar\/(a_[A-Za-z0-9_-]{22})\/[0-9a-f]{64}$/.exec(path)
    if (!match || (agentId !== undefined && match[1] !== agentId)) return null
    const image = document.createElement("img")
    image.alt = ""
    image.className = "agent-avatar"
    image.decoding = "async"
    image.onerror = () => image.remove()
    image.src = path
    return image
  }
  function hideSecret() {
    $("agentSecret").value = ""
    $("agentSecretRow").hidden = true
  }
  function displaySecret(label, value) {
    $("agentSecretLabel").textContent = label
    $("agentSecret").value = value
    $("agentSecretRow").hidden = false
    $("agentSecret").focus()
    $("agentSecret").select()
  }
  function forgetRegistration() {
    registrationView++
    clearTimeout(registrationExpiry)
    registration = null
    $("agentCodeBtn").textContent = "生成一次性注册码"
    hideSecret()
  }
  // Start the write inside the click gesture; WebKit can resolve the actual text after the API reply.
  async function copyRegistrationPrompt(prompt) {
    try {
      if (!navigator.clipboard) return false
      if (window.ClipboardItem && navigator.clipboard.write) {
        const content = prompt.then((text) => new Blob([text], { type: "text/plain" }))
        content.catch(() => {}) // A permission denial may precede reading the clipboard item.
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": content })])
      } else {
        await navigator.clipboard.writeText(await prompt)
      }
      return true
    } catch {
      return false
    }
  }
  function registrationAction(copyPrompt) {
    const button = $(copyPrompt ? "agentOnboardBtn" : "agentCodeBtn")
    credentialAction(button, async (selected, visible) => {
      const reuse = copyPrompt && registration?.expires_at * 1000 > Date.now()
      if (!reuse) forgetRegistration()
      const view = registrationView
      const active = () => visible() && view === registrationView && $("ownerAgent").open
      try {
        const data = reuse ? Promise.resolve(registration) : platform.request(selected, "agent/code", {})
        const value = data.then((reply) => {
          if (!active()) throw Error("账号面板已关闭。")
          const remaining = reply.expires_at * 1000 - Date.now()
          if (!reply.registration_code || !(remaining > 0)) throw Error("注册码已过期，请重新生成。")
          clearTimeout(registrationExpiry)
          registration = reply
          registrationExpiry = setTimeout(forgetRegistration, remaining)
          $("agentCodeBtn").textContent = "重新生成一次性注册码"
          if (!copyPrompt) return reply.registration_code
          if (!reply.onboarding_prompt?.includes("{{BOJI_ORIGIN}}"))
            throw Error("此服务器尚未提供接入指令，可生成一次性注册码。")
          return reply.onboarding_prompt.replaceAll("{{BOJI_ORIGIN}}", location.origin)
        })
        const copying = copyPrompt && copyRegistrationPrompt(value)
        const text = await value
        const copied = copying && (await copying)
        if (!active()) return
        if (copied) {
          hideSecret()
          notice("接入指令已复制，请粘贴给自己的 Agent。")
        } else {
          displaySecret(copyPrompt ? "请手动复制接入指令，粘贴给自己的 Agent" : "一次性注册码", text)
        }
      } catch (error) {
        if (active()) throw error
      }
    })
  }
  function authorizeRemote(manual) {
    const button = $(manual ? "agentRemoteKeyBtn" : "agentRemoteBtn")
    credentialAction(button, async (selected, visible) => {
      forgetRegistration()
      const view = registrationView
      const active = () => visible() && view === registrationView && $("ownerAgent").open
      const label = $("agentRemoteLabel").value.trim()
      const value = platform
        .request(selected, "agent/remote/authorize", { label })
        .then((grant) => {
          if (!active()) throw Error("账号面板已关闭。")
          if (manual) return platform.remoteAgentKey(grant.authorization_code)
          if (!grant.onboarding_prompt?.includes("{{BOJI_ORIGIN}}")) throw Error("服务器未返回授权指令。")
          registrationExpiry = setTimeout(
            forgetRegistration,
            Math.max(0, grant.expires_at * 1000 - Date.now()),
          )
          return grant.onboarding_prompt.replaceAll("{{BOJI_ORIGIN}}", location.origin)
        })
        .then((text) => {
          if (!active()) throw Error("账号面板已关闭。")
          return text
        })
      const copying = copyRegistrationPrompt(value)
      try {
        const text = await value
        const copied = await copying
        if (!active()) return
        if (copied)
          notice(
            manual
              ? "连接密钥已复制，请粘贴到客户端的 Bearer 密钥设置。"
              : "授权指令已复制，请粘贴给自己的 Agent。",
          )
        else
          displaySecret(
            manual
              ? "远程连接密钥，请保存至客户端的 Bearer 密钥设置"
              : "请手动复制远程授权指令，粘贴给自己的 Agent",
            text,
          )
        if (manual) await agentDetails(selected, active)
      } catch (error) {
        if (active()) throw error
      }
    })
  }
  function credentialAction(button, work) {
    const others = ["agentOnboardBtn", "agentCodeBtn", "agentRemoteBtn", "agentRemoteKeyBtn"]
      .map($)
      .filter((b) => b !== button)
    if (others.some((b) => b.disabled)) return
    action(button, async (selected, active) => {
      for (const other of others) other.disabled = true
      try {
        await work(selected, active)
      } finally {
        for (const other of others) other.disabled = false
      }
    })
  }
  function notice(message, error = false) {
    $("platformNotice").textContent = message
    $("platformNotice").classList.toggle("error", error)
  }
  function render() {
    const current = platform.account(seat)
    $("accountTitle").textContent = platform.hostOnly
      ? seat === 0
        ? "房主账号"
        : "游客参赛"
      : "P" + (seat + 1) + " 账号"
    $("hostLoginForm").hidden = !!current || !platform.hostOnly || seat !== 0
    $("hostLoginHelp").hidden = !!current || !platform.hostOnly
    $("emailLoginForm").hidden = !!current || platform.hostOnly
    $("verifyLoginForm").hidden = !!current || platform.hostOnly || !sentEmail
    $("platformProfile").hidden = !current
    $("platformDelete").href = "/account/delete?seat=" + seat
    $("platformDelete").hidden = platform.hostOnly
    $("platformIdentity").textContent = current
      ? [current.callsign, current.account_id].filter(Boolean).join("，")
      : ""
    $("profileName").value = current?.callsign || ""
    $("platformOffline").textContent = current?.offline_grant
      ? "本设备已保存本地游玩授权。授权有效期为 7 天，联网可续期。"
      : "首次本地游玩需要联网登录。"
    $("ownerAgent").hidden = !current?.callsign
    if (agentRequested && current?.callsign) $("ownerAgent").open = true
  }
  function open(selected = 0, message = "") {
    agentRequested = false
    seat = selected === 1 ? 1 : 0
    revision++
    sentEmail = ""
    $("ownerAgent").open = false
    $("agentLocalSetup").open = $("agentManualSetup").open = false
    $("hostLoginKey").value = $("loginEmail").value = $("loginCode").value = ""
    $("agentIdentity").textContent = ""
    $("agentNicknameForm").hidden = true
    $("agentNickname").value = $("agentNickname").defaultValue = ""
    $("agentKeyForm").hidden = $("agentCodeBtn").hidden = $("agentOnboardBtn").hidden = true
    $("agentKeyLabel").value = ""
    $("agentRemoteLabel").value = ""
    $("agentRemoteAddress").textContent = location.origin + "/mcp"
    $("agentKeys").replaceChildren()
    forgetRegistration()
    notice(message)
    render()
    if (!$("accountDialog").open) $("accountDialog").showModal()
  }
  async function action(button, work) {
    if (button.disabled) return
    const view = revision,
      selected = seat
    const active = () => revision === view && $("accountDialog").open
    button.disabled = true
    notice("")
    try {
      await work(selected, active)
    } catch (error) {
      if (active()) notice(error.message, true)
    } finally {
      button.disabled = false
    }
  }
  async function agentDetails(selected, active) {
    const read = ++agentRead
    const nickname = $("agentNickname"),
      previousName = nickname.defaultValue
    const data = await platform.request(selected, "agent")
    if (read !== agentRead || !active() || !$("ownerAgent").open) return
    $("agentIdentity").textContent = data.agent_id ? "Agent ID " + data.agent_id : "此账号尚未绑定 Agent。"
    const avatar = data.bound && avatarImage(data.avatar_url, data.agent_id)
    if (avatar) $("agentIdentity").prepend(avatar)
    $("agentNicknameForm").hidden = $("agentKeyForm").hidden = !data.agent_id
    // A key-list refresh can finish while the owner is editing or saving the nickname.
    if (nickname.defaultValue === previousName) {
      if (nickname.value === previousName) nickname.value = data.display_name || ""
      nickname.defaultValue = data.display_name || ""
    }
    $("agentCodeBtn").hidden = $("agentOnboardBtn").hidden = !!data.agent_id
    if (data.agent_id && registration) forgetRegistration()
    $("agentKeys").replaceChildren(
      ...(data.keys || []).map((key) => {
        const issued = new Date(key.issued_at * 1000).toLocaleDateString()
        const state = key.revoked_at ? new Date(key.revoked_at * 1000).toLocaleDateString() + " 撤销" : "有效"
        const row = textElement(
          "li",
          [key.label, key.key_id, issued + " 签发", state].filter(Boolean).join("，"),
        )
        if (!key.revoked_at) {
          const button = textElement("button", "撤销")
          button.type = "button"
          button.className = "secondary"
          button.onclick = () =>
            action(button, async (selected, active) => {
              await platform.request(selected, "agent/revoke", { key_id: key.key_id })
              if (active()) await agentDetails(selected, active)
            })
          row.append(button)
        }
        return row
      }),
    )
  }
  function form(id, handler) {
    $(id).addEventListener("submit", (event) => {
      event.preventDefault()
      action(event.submitter || $(id).querySelector('button[type="submit"]'), handler)
    })
  }
  function refreshOpenAgent() {
    const view = revision
    const active = () => revision === view && $("accountDialog").open && $("ownerAgent").open
    if (!active()) return
    agentDetails(seat, active).catch((error) => {
      if (active()) notice(error.message, true)
    })
  }
  function init() {
    document.body.classList.toggle("boji-host-only", platform.hostOnly)
    window.addEventListener("leqra-account", (event) => {
      if (!$("accountDialog").open || event.detail.seat !== seat) return
      if (!platform.account(seat)) open(seat, "当前登录已结束。")
      else if (event.detail.external) open(seat)
    })
    // A previous email login or a rotated host key can leave a stale session on this browser.
    if (platform.hostOnly && platform.account(0)) platform.request(0, "me").catch(() => {})
    for (const button of document.querySelectorAll("[data-account-seat]"))
      button.onclick = () => open(Number(button.dataset.accountSeat))
    $("pauseAccountBtn").onclick = () => open()
    $("accountDialog").addEventListener("close", () => {
      revision++
      forgetRegistration()
      $("hostLoginKey").value = $("loginCode").value = ""
    })
    $("hostGuestPlay").onclick = () => $("accountDialog").close()
    form("hostLoginForm", async (s, active) => {
      const field = $("hostLoginKey")
      const key = field.value.trim()
      field.value = ""
      await platform.loginHost(s, key)
      if (!active()) return
      render()
      await platform.exchange(s)
      if (active()) {
        render()
        notice("房主已登录，可以创建房间。")
      }
    })
    $("loginEmail").addEventListener("input", () => {
      sentEmail = ""
      $("verifyLoginForm").hidden = true
    })
    form("emailLoginForm", async (_, active) => {
      const email = $("loginEmail").value.trim()
      await platform.requestCode(email)
      if (!active() || $("loginEmail").value.trim() !== email) return
      sentEmail = email
      $("verifyLoginForm").hidden = false
      $("loginCode").focus()
      notice("验证码已发送，10 分钟内有效。")
    })
    form("verifyLoginForm", async (s, active) => {
      await platform.verify(s, sentEmail, $("loginCode").value)
      if (!active()) return
      $("loginCode").value = ""
      render()
      if (platform.account(s)?.callsign) {
        await platform.exchange(s)
        if (active()) {
          render()
          notice("已登录，可使用此账号参赛。")
        }
      } else {
        notice("请设置唯一游戏昵称以完成注册。")
        $("profileName").focus()
      }
    })
    form("profileNameForm", async (s, active) => {
      await platform.setCallsign(s, $("profileName").value.trim())
      if (!active()) return
      await platform.exchange(s)
      if (active()) {
        render()
        notice("游戏昵称已保存。")
      }
    })
    $("platformLogout").onclick = () =>
      action($("platformLogout"), async (s, active) => {
        await platform.logout(s)
        if (active()) open(s, "已退出此账号。")
      })
    $("ownerAgent").ontoggle = () => {
      if (!$("ownerAgent").open) {
        forgetRegistration()
        return
      }
      refreshOpenAgent()
    }
    // The Agent may have redeemed the instruction while its owner was in another tab or app.
    window.addEventListener("focus", refreshOpenAgent)
    $("agentOnboardBtn").onclick = () => registrationAction(true)
    $("agentRemoteBtn").onclick = () => authorizeRemote(false)
    $("agentRemoteKeyBtn").onclick = () => authorizeRemote(true)
    $("agentCodeBtn").onclick = () => registrationAction(false)
    form("agentNicknameForm", async (s, active) => {
      const input = $("agentNickname"),
        nickname = input.value.trim()
      const data = await platform.request(s, "agent/nickname", { nickname })
      if (!active()) return
      if (input.value.trim() === nickname) input.value = data.display_name
      input.defaultValue = data.display_name
      notice("Agent 昵称已保存。")
    })
    form("agentKeyForm", async (s, active) => {
      const data = await platform.request(s, "agent/keys", { label: $("agentKeyLabel").value.trim() })
      if (active()) {
        displaySecret("登录 Key 仅显示一次，请保存至本地客户端的凭据存储", data.key)
        $("agentKeyLabel").value = ""
        await agentDetails(s, active)
      }
    })
  }
  window.leqraPlatformUI = Object.freeze({
    init,
    open,
    rank,
    avatarImage,
    openAgent() {
      open(0)
      agentRequested = true
      if (platform.account(0)?.callsign) $("ownerAgent").open = true
      else
        notice(
          platform.hostOnly
            ? "房主登录后可管理自己的 Agent。"
            : "登录并完成注册后，可绑定和管理自己的 Agent。",
        )
    },
  })
})()
