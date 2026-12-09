"use strict"
;(() => {
  const $ = (id) => document.getElementById(id)
  const platform = window.leqraPlatform
  const seat = new URLSearchParams(location.search).get("seat")
  const owner = seat === "0" || seat === "1" ? platform.account(Number(seat)) : null
  let requested = false
  if (owner) {
    $("emailLabel").hidden = true
    $("email").required = false
    $("pilot").hidden = false
    $("pilot").textContent = "当前账号 " + (owner.callsign || owner.account_id)
  }
  function reset() {
    requested = false
    $("remove").hidden = true
    $("code").value = ""
    $("confirm").checked = false
  }
  $("email").addEventListener("input", reset)
  for (const form of [$("challenge"), $("remove")]) {
    form.onsubmit = async (event) => {
      event.preventDefault()
      const deleting = form === $("remove")
      if (deleting && (!requested || !$("confirm").checked)) return
      const email = owner ? "" : $("email").value.trim()
      const buttons = document.querySelectorAll("button")
      if (form.querySelector("button").disabled) return
      buttons.forEach((button) => (button.disabled = true))
      $("email").readOnly = true
      try {
        if (owner && platform.account(Number(seat))?.session !== owner.session)
          throw Error("当前账号已更改，请返回大厅重新进入。")
        const body = owner ? {} : { email }
        if (deleting) Object.assign(body, { code: $("code").value, confirmation: "DELETE" })
        const result = await platform.deletion(deleting, body, owner?.session)
        if (deleting) {
          platform.forgetDeleted(result.account_id)
          reset()
          $("challenge").hidden = true
          $("notice").textContent = "账号已永久删除。"
          await window.bojiRounds?.discard(result.account_id).catch(() => {})
        } else {
          requested = true
          $("remove").hidden = false
          $("notice").textContent = "如账号存在，删除验证码将发至该邮箱，10 分钟内有效。"
          $("code").focus()
        }
      } catch (error) {
        $("notice").textContent = error.message
      } finally {
        buttons.forEach((button) => (button.disabled = false))
        $("email").readOnly = false
      }
    }
  }
})()
