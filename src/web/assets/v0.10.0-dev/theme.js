/* BOJI paper arena palette. No user theme state or media listeners. */
;(() => {
  "use strict"
  const palette = Object.freeze({
    accent: "#e9512c",
    page: "#f6f5ef",
    arena: "#e4e3dc",
    floor: "#f3f2eb",
    tileA: "#f3f2eb",
    tileB: "#efeee7",
    tileLine: "#22241c0c",
    dots: "#1c241f2a",
    cross: "#20271d14",
    wallShadow: "#b9b9af",
    wall: "#30332e",
    wallEdge: "#4c5047",
    rim: "#383c34",
    registration: "#5c635233",
    protection: "#3a504a",
    guideAlpha: 0.28,
    neutralHill: "#575e52",
    neutralHillFill: "#59665722",
    outline: "#23251f",
  })
  const colorNames = Object.freeze(["海蓝", "朱红", "青绿", "紫晶", "琥珀", "玫红", "叶绿", "靛蓝"])
  const colors = Object.freeze([
    "#1475c9",
    "#d64135",
    "#00836a",
    "#8753b8",
    "#ab6410",
    "#c33d82",
    "#578121",
    "#5059b6",
  ])
  const canonical = Object.freeze([
    "#d2f65a",
    "#ff9679",
    "#73cee4",
    "#c5a2ff",
    "#ffc46b",
    "#ff83bd",
    "#75f0cb",
    "#b7c6ee",
  ])
  const powerColors = Object.freeze({
    rapid: "#79d878",
    scatter: "#ba91ff",
    shield: "#32c5ff",
    homing: "#ff7bd5",
    grenade: "#ffcb66",
    speed: "#3ee6c5",
    laser: "#e879ff",
    cannon: "#ff9e66",
    ghost: "#cedaff",
    starman: "#f9ed75",
  })
  const legacyPower = Object.freeze({ "#f57cff": "laser", "#ffad70": "cannon", "#cce4ff": "ghost" })
  const lookup = new Map()
  canonical.forEach((c, i) => lookup.set(c, colors[i]))
  for (const [kind, c] of Object.entries(powerColors)) lookup.set(c, c)
  for (const [c, kind] of Object.entries(legacyPower)) lookup.set(c, powerColors[kind])
  const cache = new Map()
  function assetColor(value) {
    if (typeof value !== "string") return value
    if (cache.has(value)) return cache.get(value)
    const raw = value.toLowerCase()
    let out = raw
    if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(raw)) {
      const base = raw.slice(0, 7),
        alpha = raw.slice(7),
        mapped = lookup.get(base) || base
      out = mapped + alpha
    }
    if (cache.size >= 256) cache.clear()
    cache.set(value, out)
    return out
  }
  function powerColor(kind, fallback) {
    return powerColors[kind] || assetColor(fallback)
  }
  document.documentElement.dataset.theme = "light"
  document.documentElement.style.colorScheme = "light"
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute("content", palette.page)
  window.leqraTheme = Object.freeze({
    assetColor,
    powerColor,
    colorNames,
    colors,
    palette,
    resolved: "light",
  })
})()
