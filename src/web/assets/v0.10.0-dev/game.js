/* leqra — dependency-free Canvas 2D arcade game.
   Simulation uses a fixed 120 Hz timestep, swept projectile collisions,
   a connected, procedural maze, and coordinated player-hunting bots.
   v1.1: player-only targeting, bot-team immunity, predictive aiming,
   wall-aware dodging, weighted squad routes, and team round scoring.
   v2.1: held-input replay, buffered timeline rendering, and 30 Hz snapshots.
   v2.5: guided missiles, fused grenades, and independently timed speed boosts.
   v2.8: shared legend/maze icons and dodgeable, range-budgeted missile ricochets.
   v3.2: host rules, objectives, presets, remapping and combat feedback.
   v3.1: impact grenades, logical keyboard fire aliases, named secondary loadout HUD,
   and stronger finite-rate missile guidance. */
;(() => {
  "use strict"
  const $ = (id) => document.getElementById(id)
  const canvas = $("arena"),
    ctx = canvas.getContext("2d", { alpha: false }),
    wrap = $("arenaWrap")
  if (!ctx) {
    $("lobbyScreen").textContent = "当前浏览器无法创建二维画布，请换一个浏览器打开游戏。"
    return
  }
  const GAME_VERSION = "v0.10.0-dev"
  const GAME_PROTOCOL = 2
  const EXTRA_GAME_MODES_ENABLED = false
  const MATCHMAKING_ENABLED = false
  const TAU = Math.PI * 2,
    CELL = 84,
    WALL = 8,
    RADIUS = 17,
    TARGET = 5,
    ROUND_SECONDS = 75,
    ROUND_END_SECONDS = 2
  const Theme = window.leqraTheme
  let theme = Theme.palette // Cached palette, never read CSS/layout during rendering.
  const MAX_TANKS = 8
  const COLORS = ["#d2f65a", "#ff9679", "#73cee4", "#c5a2ff", "#ffc46b", "#ff83bd", "#75f0cb", "#b7c6ee"]
  const NAMES = ["Player 1", "Rust", "Vapor", "Ember"]
  const DIFFICULTY = {
    dumb: {
      speed: 60,
      turn: 1.8,
      think: 0.9,
      aim: 0.6,
      reaction: 1.8,
      lead: 0,
      dodge: false,
      dodgeLook: 0,
      bank: false,
    },
    easy: {
      speed: 89,
      turn: 2.8,
      think: 0.3,
      aim: 0.1,
      reaction: 0.72,
      lead: 0.4,
      dodge: false,
      dodgeLook: 0,
      bank: false,
    },
    normal: {
      speed: 108,
      turn: 3.4,
      think: 0.19,
      aim: 0.037,
      reaction: 0.42,
      lead: 0.85,
      dodge: true,
      dodgeLook: 0.65,
      bank: true,
    },
    hard: {
      speed: 123,
      turn: 4.3,
      think: 0.13,
      aim: 0.012,
      reaction: 0.26,
      lead: 1,
      dodge: true,
      dodgeLook: 0.88,
      bank: true,
    },
  }
  const POWER_EFFECT_DURATION = 10
  const BOOST_SPEED_PER_STACK = 0.65,
    BOOST_TURN_PER_STACK = 0.25,
    MAX_SPEED_STACKS = 5,
    MISSILE_SPEED = 235,
    MISSILE_TURN = 4.8,
    MISSILE_VIEW_COS = -0.75,
    MISSILE_LOCK_DELAY = 0.06,
    MISSILE_WALL_DELAY = 0.04,
    GRENADE_SPEED = 205,
    GRENADE_FUSE = 10,
    GRENADE_CRUISE_DRAG = 0.025,
    GRENADE_BRAKE_START = 7,
    GRENADE_BRAKE_DRAG = 2,
    BLAST_RADIUS = 220,
    GRENADE_AVOID_PADDING = 10
  const POWER = {
    rapid: { color: "#d2f65a", name: "机枪", short: "机枪" },
    scatter: { color: "#c5a2ff", name: "霰弹枪" },
    shield: { color: "#73cee4", name: "护盾" },
    homing: { color: "#ff83bd", name: "追踪导弹", short: "追踪导弹" },
    grenade: { color: "#ffc46b", name: "手雷" },
    speed: { color: "#75f0cb", name: "高速" },
    laser: { color: "#f57cff", name: "激光" },
    cannon: { color: "#ffad70", name: "加农炮" },
    ghost: { color: "#cce4ff", name: "穿墙" },
    starman: { color: "#f9ed75", name: "无敌星" },
  }
  const LASER_MAX_SEGMENTS = 256,
    LASER_RADIUS = 3,
    LASER_COOLDOWN = 0.85 / 3,
    GHOST_DURATION = POWER_EFFECT_DURATION
  const MACHINE_SPEED = 282 * 3,
    MACHINE_RADIUS = 3.5 / 3,
    MACHINE_FIRING_ROUNDS = 3 * 60
  const CANNON_RADIUS = 3.5 * 4,
    CANNON_SPEED = 282 * 4,
    CANNON_LIFETIME = 5.3,
    CANNON_COOLDOWN = 0.85 / 3
  let phase = "menu",
    pausedFrom = "playing",
    mode = "room",
    difficulty = "normal"
  let settingsResetActive = false,
    settingsResetStorageLocked = false
  let matchTouchLocked = false,
    matchTextComposing = false
  let cols = 12,
    rows = 8,
    W = cols * CELL,
    H = rows * CELL,
    grid = [],
    walls = [],
    tanks = [],
    bullets = [],
    particles = [],
    pickups = [],
    rings = [],
    traces = []
  let scores = Array(MAX_TANKS).fill(0),
    round = 1,
    roundClock = ROUND_SECONDS,
    phaseTime = 0,
    time = 0,
    fxTime = 0,
    spawnClock = 5,
    toastTime = 0,
    shake = 0,
    uiClock = 0,
    roundWinner = -1
  const localTankActors = Array(MAX_TANKS)
  let localTick = 0
  let cssW = 0,
    cssH = 0,
    dpr = 1,
    scale = 1,
    offsetX = 0,
    offsetY = 0,
    mapCanvas = null,
    touchUI = false,
    touchLandscape = false
  let lastFrame = 0,
    accumulator = 0,
    bulletId = 0,
    logLines = [],
    bestWins = 0,
    resizeTimer = 0,
    arenaResizeFrame = 0,
    gameStarted = false
  const onlineWins = new Set(),
    ONLINE_WIN_PREFIX = "leqra.onlineWin."
  let goUntil = 0 // One-shot countdown transition, never a cosmetic event timer.
  const countdownTipHistory = { current: null, next: Object.create(null), last: Object.create(null) }
  let guideEnabled = true,
    muted = false,
    audioVolume = 50,
    audio = null,
    audioMaster = null,
    audioResume = null,
    noiseBuffer = null,
    lastChatNotify = 0
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
  const UA = navigator.userAgent || ""
  const IOS_WEBKIT =
    /iP(?:hone|ad|od)/i.test(UA) || (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1)
  const WEBKIT_ENGINE = /AppleWebKit\//.test(UA) && (!/(?:Chrome|Chromium|Edg|OPR)\//.test(UA) || IOS_WEBKIT)
  const SAFARI_BROWSER = WEBKIT_ENGINE && /Safari\//.test(UA) && !/(?:CriOS|FxiOS|EdgiOS|OPiOS)\//.test(UA)
  document.body.classList.toggle("webkit-engine", WEBKIT_ENGINE)
  document.body.classList.toggle("safari-browser", SAFARI_BROWSER)
  document.body.classList.toggle("ios-webkit", IOS_WEBKIT)
  const keys = new Set(),
    firePointers = new Set(),
    firePresses = new Set()
  const gamepads = new window.leqraGamepads.Gamepads()
  const gamepadInput = (seat) => gamepads.inputs[seat]
  let gamepadEnabled = true
  try {
    gamepadEnabled = localStorage.getItem("leqra.gamepad") !== "0"
  } catch (_) {}
  const stick = { id: null, x: 0, y: 0, mag: 0, cx: 0, cy: 0, max: 36, assisted: false }
  const mouseAim = { active: false, x: 0, y: 0 }
  const Net = window.leqraNet
  const { MACHINE_CAPACITY } = Net
  const online = {
    socket: null,
    guestPlayer: false,
    guestEntry: false,
    code: "",
    id: -1,
    token: "",
    roomData: null,
    startCountdownDeadline: 0,
    connected: false,
    connecting: false,
    menu: false,
    serverVersion: "",
    seq: 0,
    latency: 0,
    pingMeasured: false,
    lastMessage: 0,
    lastPing: 0,
    retryTimer: 0,
    retryAt: 0,
    retries: 0,
    manual: false,
    restoreInfinity: false,
    generation: -1,
    snapshots: [],
    predicted: null,
    predictor: null,
    buffer: null,
    lastControl: null,
    lastControlStep: -10,
    lastEvent: 0,
    eventsInitialized: false,
    lastMatch: -1,
    renamePending: null,
    roomRenamePending: false,
    unsharePending: false,
    unshareSnapshot: null,
    kickPending: null,
    inviteCode: "",
    inviteResumeRetries: 0,
    ownedIDs: new Set(),
    activeIDs: new Set(),
    trailIDs: new Set(),
    get scripted() {
      return !!this.roomData?.players?.some((p) => p.id === this.id && p.script)
    },
  }
  const escapeHTML = (s) =>
    String(s).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    )
  const localRoom = {
    code: "",
    players: [],
    self: 0,
    nextViewer: MAX_TANKS,
    nextMember: 0,
    rules: defaultRoomRules(),
  }
  let infinityOnline = EXTRA_GAME_MODES_ENABLED,
    infinityOffline = false
  if (EXTRA_GAME_MODES_ENABLED) {
    try {
      infinityOnline = localStorage.getItem("leqra.infinityOnline") !== "0"
      infinityOffline = localStorage.getItem("leqra.infinityOffline") === "1"
    } catch (_) {}
  }
  let watchInvite = false,
    watchResume = null,
    rolePending = false,
    swapPending = null,
    lastSpectatorUI = ""
  const STORAGE_PREFIX = "leqra."
  const LEGACY_STORAGE_PREFIX = "ricochet."
  function migrateLegacyStorage(storage, keys) {
    try {
      for (const key of keys) {
        const current = STORAGE_PREFIX + key,
          legacy = LEGACY_STORAGE_PREFIX + key
        if (storage.getItem(current) == null) {
          const value = storage.getItem(legacy)
          if (value != null) storage.setItem(current, value)
        }
      }
    } catch (_) {}
  }
  // Some browser policies reject the storage property itself before getItem runs.
  try {
    migrateLegacyStorage(localStorage, [
      "muted",
      "volume",
      "wins",
      "difficulty",
      "name",
      "local2Name",
      "roomRules.v1",
      "bindings.v1",
      "feedback.v1",
      "presets.v1",
      "sidebarHidden",
    ])
  } catch (_) {}
  try {
    migrateLegacyStorage(sessionStorage, ["session", "kicked"])
  } catch (_) {}

  const pilotFeedback = [
    { text: "", until: 0 },
    { text: "", until: 0 },
  ]
  let bindings = loadBindings(),
    bindingCapture = null,
    combatPrefs = readCombatPrefs(),
    savedPresets = loadPresets(),
    localObjectives = null,
    rulesPending = false,
    presetsPending = false
  let pendingRoomMode = null,
    roomModeObserved = "",
    roomModeError = "",
    roomModeContext = ""
  let localMatchStats = null,
    localMatchReport = null,
    localMatchResult = null
  let pendingMatchPresentation = null
  let localSurvivalCheckpoint = null
  const homingAlerts = [{}, {}]
  const teamName = (team, rules = currentRules()) => {
    const name = rules?.teamNames?.[team - 1]
    return !name || name === "Team " + team ? team + " 队" : name
  }
  const teamKey = (p) => (p.team > 0 ? "team" + p.team : "pilot" + p.id)
  // Cosmetic IDs are stable across browsers; the selected theme chooses the paint.
  const colorIndex = (id, team, selection, rules = currentRules()) =>
    team > 0
      ? (rules.teamColors?.[team - 1] ?? team - 1)
      : Number.isInteger(selection) && selection >= 0 && selection < 8
        ? selection
        : ((id % MAX_TANKS) + MAX_TANKS) % MAX_TANKS
  const teamColor = (id, team, selection, rules = currentRules()) =>
    COLORS[colorIndex(id, team, selection, rules)]
  const paintColor = (c) => Theme.assetColor(c)
  function shieldCount(t) {
    return t?.shield > 0 ? clamp(t.shieldCharges || 1, 1, 5) : 0
  }
  function speedCount(t) {
    return t?.speedTime > 0 ? clamp(t.speedStacks || 1, 1, MAX_SPEED_STACKS) : 0
  }
  function choosePickup(types) {
    const weight = (k) => (k === "shield" || k === "speed" ? 6 : k === "starman" ? 1 : 2),
      total = types.reduce((n, k) => n + weight(k), 0)
    let n = Math.random() * total
    for (const k of types) {
      n -= weight(k)
      if (n < 0) return k
    }
    return types.at(-1)
  }
  // Power-up colors use one palette shared by all icons.
  for (const [kind, def] of Object.entries(POWER)) {
    const raw = def.color
    Object.defineProperty(def, "color", { get: () => Theme.powerColor(kind, raw) })
  }
  // Keep local assignments available while an online publish is still importing.
  const roomData = () =>
    mode === "online" && (!online.publishing || online.roomData)
      ? online.roomData
      : {
          host: localRoom.self,
          code: localRoom.code,
          roomStandings: localRoom.roomStandings,
          players: localRoom.players
            .filter((p) => !p.spectating)
            .map((p) => ({
              ...p,
              color: teamColor(p.id, p.team, p.colorIndex),
              connected: true,
              ready: true,
            })),
          spectators: localRoom.players
            .filter((p) => p.spectating)
            .map((p) => ({
              ...p,
              color:
                (localRoom.rules.teamMode === "ffa" &&
                  !(p.team > 0) &&
                  !(Number.isInteger(p.colorIndex) && p.colorIndex >= 0 && p.colorIndex < 8) &&
                  p.spectatorColor) ||
                teamColor(p.id, p.team, p.colorIndex),
              connected: true,
              ready: false,
            })),
          maxPlayers: roomCapacity(localRoom.rules),
          maxSpectators: 16,
          rules: localRoom.rules,
          phase: phase === "menu" ? "lobby" : phase,
        }
  const roomMembers = (r) =>
    r
      ? [...(r.players || []), ...(r.spectators || []), ...(r.waitingAgents || [])]
      : mode === "online" && (!online.publishing || online.roomData)
        ? [...(online.roomData?.players || []), ...(online.roomData?.spectators || []), ...(online.roomData?.waitingAgents || [])]
        : localRoom.players
  // Hot control and HUD lookups scan the existing rosters without copying them.
  function findRoomMember(match, r) {
    if (!r && (mode !== "online" || (online.publishing && !online.roomData)))
      return localRoom.players.find(match)
    r = r || online.roomData
    return r?.players?.find(match) || r?.spectators?.find(match) || r?.waitingAgents?.find(match)
  }
  const roomMember = (id, r) => findRoomMember((p) => p.id === id, r)
  const localPlayerID = () =>
    mode === "online" && (!online.publishing || online.roomData) ? online.id : localRoom.self
  const secondaryMember = () => {
    const owner = localPlayerID()
    return findRoomMember((p) => p.kind === "local" && p.owner === owner)
  }
  const secondLocal = () => {
    const owner = localPlayerID()
    return findRoomMember((p) => !p.spectating && p.kind === "local" && p.owner === owner)
  }
  const isSpectating = () => !!roomMember(localPlayerID())?.spectating
  const controlledTank = () => tanks.find((t) => t.id === localPlayerID())
  const hasLocalP2 = () => mode === "duel" || !!secondLocal()
  const secondaryID = () => (mode === "duel" ? 1 : secondLocal()?.id)
  const primaryFireHeld = () =>
    heldAction(0, "fire") ||
    firePointers.size > (hardwareUsesP2() ? mouseAim.firePointers?.size || 0 : 0) ||
    !!gamepadInput(0)?.fire
  function hardwareUsesP2(paired = typeof hasLocalP2 === "function" && hasLocalP2()) {
    return !!paired && typeof navigator !== "undefined" && (navigator.maxTouchPoints || 0) > 0
  }
  function secondaryFireHeld() {
    return (
      heldAction(1, "fire") || (hardwareUsesP2() && !!mouseAim.firePointers?.size) || !!gamepadInput(1)?.fire
    )
  }
  function mouseControlledTank() {
    return hardwareUsesP2() ? tanks.find((t) => t.id === secondaryID()) : controlledTank()
  }
  const primaryFireKey = (code) => keyForAction(0, "fire", code)

  try {
    muted = localStorage.getItem("leqra.muted") === "1"
    const storedVolumeRaw = localStorage.getItem("leqra.volume")
    if (storedVolumeRaw !== null) {
      const storedVolume = Number(storedVolumeRaw)
      if (Number.isFinite(storedVolume)) audioVolume = Math.max(0, Math.min(100, Math.round(storedVolume)))
    }
    bestWins = Number(localStorage.getItem("leqra.wins") || 0) || 0
    const saved = localStorage.getItem("leqra.difficulty")
    if (saved === "godlike" || saved === "god") difficulty = "hard"
    else if (Object.prototype.hasOwnProperty.call(DIFFICULTY, saved)) difficulty = saved
  } catch (_) {}
  const rnd = (a, b) => a + Math.random() * (b - a),
    clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  // Grenades keep most of their speed until the final three seconds, then brake
  // progressively harder. The integrated curve keeps local, online and AI projection
  // consistent even when they advance with different step sizes.
  function grenadeDragIntegral(age) {
    age = clamp(age, 0, GRENADE_FUSE)
    let integral = GRENADE_CRUISE_DRAG * age
    if (age > GRENADE_BRAKE_START) {
      const duration = GRENADE_FUSE - GRENADE_BRAKE_START,
        x = age - GRENADE_BRAKE_START
      integral += (GRENADE_BRAKE_DRAG * x * x * x) / (3 * duration * duration)
    }
    return integral
  }
  function grenadeDragFactor(lifeBefore, lifeAfter) {
    const age0 = GRENADE_FUSE - clamp(lifeBefore, 0, GRENADE_FUSE),
      age1 = GRENADE_FUSE - clamp(lifeAfter, 0, GRENADE_FUSE)
    return Math.exp(-(grenadeDragIntegral(age1) - grenadeDragIntegral(age0)))
  }
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
  const angleDelta = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a))
  const cellAt = (x, y) =>
    clamp(Math.floor(y / CELL), 0, rows - 1) * cols + clamp(Math.floor(x / CELL), 0, cols - 1)
  const center = (i) => ({ x: ((i % cols) + 0.5) * CELL, y: (Math.floor(i / cols) + 0.5) * CELL })
  const alive = () => tanks.filter((t) => t.alive)
  const isEnemy = (a, b) => a.id !== b.id && (a.team === 0 || a.team !== b.team)
  // One damage rule is used for collision detection, prediction, and the damage
  // handler itself. Friendly fire can enable damage between different pilots.
  function canDamage(owner, target) {
    if (owner === target.id) return true
    const shooter = tanks.find((t) => t.id === owner)
    return !!shooter && (!!currentRules().friendlyFire || isEnemy(shooter, target))
  }
  function botLevelName(level) {
    return { dumb: "轻松", easy: "简单", normal: "普通", hard: "凶猛", godlike: "神级" }[level] || "普通"
  }
  function pilotIdentity(index, tank, paired = false) {
    const name = tank?.name || (index ? "副驾驶" : "Player 1")
    return {
      name,
      label: name + (!index || paired ? " (P" + (index + 1) + ")" : ""),
      color: tank?.color || COLORS[index] || COLORS[0],
    }
  }
  function pilotIdentityHTML(index, tank, paired = false) {
    const identity = pilotIdentity(index, tank, paired)
    return (
      '<span class="pilot-identity local-pilot" style="color:' +
      paintColor(identity.color) +
      '">' +
      escapeHTML(identity.label) +
      "</span>"
    )
  }
  function localPilotIdentity(index = 0, tank = null, paired) {
    if (tank && paired !== undefined) return pilotIdentity(index, tank, paired)
    const pilots = typeof window === "undefined" ? null : window.leqraInfinity?.localPilots?.(),
      member = index ? secondaryMember() : roomMember(localPlayerID())
    const source =
      tank ||
      pilots?.[index] ||
      member ||
      tanks.find((t) => t.id === (index ? secondaryID() : localPlayerID()))
    const name = source?.name || (index ? savedLocalCallsign() : $("pilotName")?.value || "Player 1"),
      color = source?.color || (member ? roomPlayerIdentity(member).color : COLORS[index])
    return pilotIdentity(
      index,
      { name, color },
      paired ?? (pilots?.length ? pilots.length > 1 : mode === "duel" || !!secondaryMember()),
    )
  }
  function localPilotIdentityHTML(index = 0, tank = null, paired) {
    const identity = localPilotIdentity(index, tank, paired)
    return (
      '<span class="pilot-identity local-pilot" style="color:' +
      paintColor(identity.color) +
      '">' +
      escapeHTML(identity.label) +
      "</span>"
    )
  }
  function lineupMember(p, alive = p.alive, local = false) {
    const bot = p.kind === "bot" || p.bot || p.human === false || p.survivalEnemy
    return {
      id: p.id,
      alive,
      local: !bot && local,
      text:
        p.name + (bot ? "（" + botLevelName(p.difficulty) + (p.survivalBoss ? "首领" : "机器人") + "）" : ""),
    }
  }
  // Combat seats are reusable; member IDs record when tanks joined this room.
  function orderedRoster(players) {
    return [...players].sort((a, b) => (a.member || 0) - (b.member || 0))
  }
  function scoreboardEntries(rules = currentRules()) {
    if (mode === "room" || mode === "online") {
      // Wave enemies have tank bodies but no room seats. Use the newest server
      // bodies online so an interpolated old wave cannot linger in the lineup.
      const data = roomData(),
        bodies = mode === "online" ? (online.snapshots.at(-1)?.tanks ?? tanks) : tanks
      const result = [],
        groups = new Map(),
        tankMap = new Map(bodies.map((t) => [t.id, t]))
      for (const member of orderedRoster(data?.players || [])) {
        if (rules.publicInfinity && member.kind === "bot") continue
        const p = rules.teamMode === "ffa" && member.team > 0 ? { ...member, team: 0 } : member
        const key = teamKey(p)
        let entry = groups.get(key)
        const alive = tankMap.get(p.id)?.alive ?? true
        const identity = roomPlayerIdentity(p, data),
          local =
            p.kind !== "bot" &&
            !p.bot &&
            !p.survivalEnemy &&
            p.human !== false &&
            (p.id === localPlayerID() || (p.kind === "local" && p.owner === localPlayerID()))
        if (!entry) {
          entry = {
            ...p,
            local,
            color: p.team > 0 ? teamColor(p.id, p.team) : identity.color,
            name: p.team > 0 ? teamName(p.team) : identity.label,
            alive: false,
            meta: "",
            members: [],
          }
          groups.set(key, entry)
          result.push(entry)
        }
        entry.alive ||= alive
        if (p.team > 0) entry.members.push(lineupMember({ ...p, name: identity.label }, alive, local))
        else entry.meta = p.kind === "bot" ? botLevelName(p.difficulty).toUpperCase() + " 机器人" : "玩家"
      }
      if (data?.rules?.mode === "survival" && !["menu", "onlineLobby"].includes(phase)) {
        const enemies = bodies.filter((t) => t.survivalEnemy)
        if (enemies.length)
          result.push({
            id: "survivalEnemies",
            name: teamName(2),
            color: teamColor(0, 2),
            alive: enemies.some((t) => t.alive),
            survivalEnemy: true,
            meta: "",
            members: enemies.map((t) => lineupMember(t)),
          })
      }
      return result
    }
    if (mode === "duel")
      return tanks.map((t) => ({
        ...t,
        local: true,
        name: pilotIdentity(t.id, t, true).label,
        meta: t.alive ? "玩家" : "已出局",
      }))
    const player = tanks[0],
      bots = tanks.filter((t) => !t.human)
    if (!player) return []
    return [
      {
        ...player,
        local: true,
        name: pilotIdentity(0, player).label,
        meta: player.alive ? "玩家" : "已出局",
      },
      {
        id: 1,
        name: "机器人小队",
        color: COLORS[1],
        alive: bots.some((t) => t.alive),
        human: false,
        meta: "",
        members: bots.map((t) => lineupMember({ ...t, difficulty: t.difficulty || difficulty })),
      },
    ]
  }
  function winnerName(winner) {
    const report = mode === "online" ? online.snapshots.at(-1)?.matchStats : localMatchReport
    const frozen =
      phase === "matchOver"
        ? report?.players.find((p) => p.winner)
        : mode !== "online" && phase === "roundOver"
          ? localMatchResult?.tanks.find((t) => t.id === winner)
          : null
    const p = frozen || roomData()?.players.find((t) => t.id === winner) || tanks.find((t) => t.id === winner)
    return mode === "solo" && winner > 0
      ? "机器人小队"
      : p?.team > 0
        ? teamName(p.team)
        : resultPilotIdentity(p).label
  }
  function save(key, val) {
    if (typeof settingsResetActive !== "undefined" && settingsResetActive) return
    try {
      localStorage.setItem("leqra." + key, String(val))
    } catch (_) {}
  }
  function renderDeviceWins() {
    const count = bestWins + onlineWins.size
    $("recordLabel").textContent = "本设备胜场 " + count
  }
  function loadOnlineWins() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith(ONLINE_WIN_PREFIX)) onlineWins.add(key.slice(ONLINE_WIN_PREFIX.length))
      }
    } catch (_) {}
  }
  function creditOnlineWin(report, member) {
    const id = report?.id
    if (
      !(member > 0) ||
      !/^[a-f0-9]{32}$/.test(id || "") ||
      onlineWins.has(id) ||
      !report.players?.some((p) => p.winner && (p.member === member || p.controllerMember === member))
    )
      return
    // A separate key per result also makes simultaneous resumes idempotent.
    onlineWins.add(id)
    save("onlineWin." + id, 1)
    renderDeviceWins()
  }
  function roundRect(c, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2))
    c.beginPath()
    c.moveTo(x + r, y)
    c.arcTo(x + w, y, x + w, y + h, r)
    c.arcTo(x + w, y + h, x, y + h, r)
    c.arcTo(x, y + h, x, y, r)
    c.arcTo(x, y, x + w, y, r)
    c.closePath()
  }
  let audioLevel = null,
    audioMix = null,
    audioEpoch = 0,
    audioResumeStarted = -Infinity,
    audioResumeActivated = false,
    pendingAudioEffects = 0
  let arenaAudioActive = false
  const nativeAudioTimers = new Set(),
    audioSources = new Set()
  let starmanWanted = false,
    starmanSource = null,
    starmanGain = null,
    starmanBuffer = null,
    starmanPCM = null,
    starmanStarting = false,
    starmanAttempt = 0
  let lastMachineTone = -Infinity,
    nextMachineTone = -Infinity,
    machineToneClock = -Infinity,
    machineSourceTick = -Infinity,
    machinePlayedTick = -Infinity,
    machineSourceEpoch = null
  const STARMAN_MELODY = [
      74, 78, 81, 86, 83, 81, 78, 81, 76, 79, 83, 88, 86, 83, 79, 83, 74, 81, 86, 90, 88, 86, 81, 78, 73, 76,
      81, 85, 83, 81, 76, 73,
    ],
    STARMAN_BASS = [50, 55, 50, 57, 50, 55, 52, 57]
  const SOUND_EFFECT_GAIN = 32
  const SOUND_LEVELS = Object.freeze({
    ricochet: 0.016,
    impact: 0.025,
    shield: 0.02,
    explosionNoise: 0.1,
    explosionBass: 0.055,
    explosionNativeBass: 0.055,
    explosionNativeTail: 0.028,
  })
  // Rounded voices leave room for explosions and keep repeated fire comfortable.
  // Each layer stores frequency, end, duration, local/remote level, type.
  const SHOT_SOUNDS = Object.freeze({
    regular: [[200, 90, 0.09, 0.048, 0.029, "triangle"]],
    rapid: [[210, 120, 0.06, 0.023, 0.014, "triangle"]],
    scatter: [
      [165, 85, 0.1, 0.045, 0.027, "triangle"],
      [330, 150, 0.055, 0.012, 0.007, "sine"],
    ],
    laser: [
      [720, 270, 0.18, 0.021, 0.013, "sine"],
      [1080, 540, 0.1, 0.006, 0.004, "sine"],
    ],
    homing: [
      [150, 300, 0.21, 0.027, 0.016, "sine"],
      [260, 390, 0.13, 0.009, 0.005, "triangle"],
    ],
    grenade: [[180, 85, 0.14, 0.032, 0.019, "triangle"]],
    dryFire: [[240, 100, 0.045, 0.016, 0.016, "triangle"]],
    cannon: [
      [105, 55, 0.24, 0.055, 0.033, "sine"],
      [240, 110, 0.13, 0.022, 0.013, "triangle"],
    ],
  })
  let lastExplosionSound = -Infinity,
    lastGrenadeSound = -Infinity,
    lastRicochetSound = -Infinity,
    onlineBounceGeneration = null
  const onlineBounceCounts = new Map()
  const nativeVoices = new Map()
  function audioScale() {
    return clamp(audioVolume / 100, 0, 1)
  }
  function canPlayAudio() {
    return (
      !(typeof settingsResetActive !== "undefined" && settingsResetActive) &&
      !muted &&
      audioVolume > 0 &&
      !document.hidden &&
      document.hasFocus()
    )
  }
  // An original four-second arcade phrase shared with both native synthesizers.
  // One cached PCM voice avoids timers and oscillator allocation during gameplay.
  function starmanLoopSamples(rate = 22050) {
    if (!Number.isFinite(rate) || rate < 16000 || rate > 192000) return new Float32Array(0)
    const data = new Float32Array(Math.round(rate * 4)),
      lead = STARMAN_MELODY.map((m) => 440 * Math.pow(2, (m - 69) / 12)),
      bass = STARMAN_BASS.map((m) => 440 * Math.pow(2, (m - 69) / 12))
    for (let i = 0; i < data.length; i++) {
      const now = i / rate,
        step = Math.min(31, Math.floor(now / 0.125)),
        t = now - step * 0.125,
        beat = Math.min(7, Math.floor(now / 0.5)),
        b = now - beat * 0.5
      if (t < 0.105) {
        const p = TAU * lead[step] * t,
          env = Math.min(1, t / 0.006) * Math.min(1, (0.105 - t) / 0.035) * (0.7 + 0.3 * Math.exp(-10 * t))
        data[i] =
          (0.0035 * env * (Math.sin(p) - Math.sin(3 * p) / 9 + Math.sin(5 * p) / 25) * 8) /
          (Math.PI * Math.PI)
      }
      if (b < 0.42) {
        const p = TAU * bass[beat] * b,
          env = Math.min(1, b / 0.008) * Math.min(1, (0.42 - b) / 0.06)
        data[i] += 0.0018 * env * (Math.sin(p) + 0.18 * Math.sin(2 * p))
      }
    }
    return data
  }
  function prepareStarmanBuffer() {
    if (!starmanPCM) starmanPCM = starmanLoopSamples()
    if (!starmanBuffer && audio) {
      starmanBuffer = audio.createBuffer(1, starmanPCM.length, 22050)
      starmanBuffer.getChannelData(0).set(starmanPCM)
    }
    return starmanBuffer
  }
  function stopStarmanAudio() {
    if (!starmanSource && !starmanStarting) return
    starmanAttempt++
    starmanStarting = false
    const source = starmanSource,
      gain = starmanGain
    starmanSource = starmanGain = null
    if (!source) return
    try {
      const t = audio.currentTime,
        param = gain.gain
      if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t)
      else {
        const level = param.value
        param.cancelScheduledValues(t)
        param.setValueAtTime(level, t)
      }
      param.linearRampToValueAtTime(0, t + 0.012)
      source.stop(t + 0.014)
    } catch (_) {
      try {
        source.stop()
      } catch (_) {}
    }
  }
  function syncStarmanAudio(wanted) {
    starmanWanted = !!wanted
    if (!starmanWanted || !arenaAudioActive || !canPlayAudio()) {
      stopStarmanAudio()
      return
    }
    if (starmanSource || starmanStarting) return
    const attempt = ++starmanAttempt,
      epoch = audioEpoch,
      waiting = audio?.state !== "running"
    starmanStarting = true
    audioWhenReady(() => {
      if (attempt !== starmanAttempt) return
      starmanStarting = false
      if (epoch !== audioEpoch || !starmanWanted || !arenaAudioActive || !canPlayAudio()) return
      try {
        const source = audio.createBufferSource(),
          gain = audio.createGain(),
          t = audio.currentTime
        source.buffer = prepareStarmanBuffer()
        source.loop = true
        gain.gain.setValueAtTime(0, t)
        gain.gain.linearRampToValueAtTime(1, t + 0.012)
        source.connect(gain)
        audioConnect(gain)
        starmanSource = source
        starmanGain = gain
        source.onended = () => {
          source.disconnect()
          gain.disconnect()
        }
        source.start(t)
      } catch (_) {
        stopStarmanAudio()
      }
    })
    // A blocked autoplay attempt must not accumulate work or strand the loop.
    if (waiting)
      initAudio().then(() => {
        if (attempt === starmanAttempt) starmanStarting = false
      })
  }
  function syncFiniteStarmanAudio() {
    const playing =
      gameStarted &&
      phase === "playing" &&
      (mode !== "online" ||
        (online.connected &&
          !online.menu &&
          !online.spectating &&
          performance.now() - (online.snapshots.at(-1)?.received ?? -Infinity) < 2000))
    syncStarmanAudio(
      playing &&
        tanks.some(
          (t) => t.alive && t.starmanTime > 0 && (t.id === localPlayerID() || t.id === secondaryID()),
        ),
    )
  }
  function setArenaAudio(active) {
    if (arenaAudioActive === active) return
    arenaAudioActive = active
    if (!active) cancelPendingAudio()
  }
  function syncArenaAudio() {
    setArenaAudio(
      !!$("infiniteArena")?.open ||
        !!$("introTourDialog")?.open ||
        ((mode !== "online" || online.connected) &&
          ["roomScreen", "lobbyScreen", "onlineScreen", "matchScreen"].every((id) => $(id).hidden)),
    )
  }
  function applyAudioLevel() {
    const level = canPlayAudio() ? audioScale() : 0
    if (level === 0 && audioLevel !== 0) cancelPendingAudio()
    if (!audioMaster || !audio) return
    if (audioLevel === level) return
    const previous = audioLevel
    audioLevel = level
    // Repeated touches must not rewrite the gain timeline. Fade actual changes
    // over 12 ms so volume edits and mute do not introduce waveform discontinuities.
    try {
      const gain = audioMaster.gain,
        t = audio.currentTime
      if (previous === null) gain.setValueAtTime(level, t)
      else {
        if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(t)
        else {
          gain.cancelScheduledValues(t)
          gain.setValueAtTime(gain.value, t)
        }
        gain.linearRampToValueAtTime(level, t + 0.012)
      }
    } catch (_) {
      audioMaster.gain.value = level
    }
  }
  let nativeAudioPool = [],
    nativeAudioIndex = 0
  const nativeToneCache = new Map()
  function wavToneURL(freq, end, duration, type = "sine", gain = 1) {
    gain = clamp(Math.round(gain * 100000) / 100000, 0, 1)
    const key = [Math.round(freq), Math.round(end), Math.round(duration * 1000), type, gain].join(":")
    if (nativeToneCache.has(key)) return nativeToneCache.get(key)
    const rate = 22050,
      n = Math.max(96, Math.floor(rate * Math.min(0.35, Math.max(0.025, duration)))),
      buffer = new ArrayBuffer(44 + n * 2),
      v = new DataView(buffer),
      u = new Uint8Array(buffer)
    const wr = (o, t) => {
      for (let i = 0; i < t.length; i++) u[o + i] = t.charCodeAt(i)
    }
    wr(0, "RIFF")
    v.setUint32(4, 36 + n * 2, true)
    wr(8, "WAVEfmt ")
    v.setUint32(16, 16, true)
    v.setUint16(20, 1, true)
    v.setUint16(22, 1, true)
    v.setUint32(24, rate, true)
    v.setUint32(28, rate * 2, true)
    v.setUint16(32, 2, true)
    v.setUint16(34, 16, true)
    wr(36, "data")
    v.setUint32(40, n * 2, true)
    let phase = 0
    for (let i = 0; i < n; i++) {
      const q = i / (n - 1),
        f = freq * Math.pow(Math.max(20, end) / freq, q)
      phase += (TAU * f) / rate
      let sample =
        type === "triangle"
          ? (2 * Math.asin(Math.sin(phase))) / Math.PI
          : type === "sawtooth"
            ? 2 * (phase / TAU - Math.floor(phase / TAU + 0.5))
            : Math.sin(phase)
      const env = Math.min(1, i / (rate * 0.008)) * Math.pow(1 - q, 1.6)
      v.setInt16(44 + i * 2, Math.round(sample * env * gain * 32760), true)
    }
    const url = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }))
    nativeToneCache.set(key, url)
    if (nativeToneCache.size > 48) {
      const first = nativeToneCache.keys().next().value
      URL.revokeObjectURL(nativeToneCache.get(first))
      nativeToneCache.delete(first)
    }
    return url
  }
  function ensureNativeAudioPool() {
    if (nativeAudioPool.length) return nativeAudioPool
    for (let i = 0; i < 8; i++) {
      const a = new Audio()
      a.preload = "auto"
      a.playsInline = true
      a.setAttribute("playsinline", "")
      nativeAudioPool.push(a)
    }
    return nativeAudioPool
  }
  function silenceNativeVoices() {
    for (const voice of nativeVoices.keys()) {
      try {
        voice.pause()
      } catch (_) {}
    }
    nativeVoices.clear()
  }
  function cancelPendingAudio(keepStarman = false) {
    if (!keepStarman) stopStarmanAudio()
    audioEpoch++
    lastExplosionSound = lastGrenadeSound = lastRicochetSound = -Infinity
    for (const source of audioSources) {
      try {
        source.stop()
      } catch (_) {}
    }
    audioSources.clear()
    for (const timer of nativeAudioTimers) clearTimeout(timer)
    nativeAudioTimers.clear()
    for (const a of nativeAudioPool) {
      try {
        a.muted = true
        a.pause()
      } catch (_) {}
    }
    nativeVoices.clear()
  }
  function trackAudioSource(source, cleanup) {
    audioSources.add(source)
    source.onended = () => {
      audioSources.delete(source)
      cleanup()
    }
  }
  function createAudioGraph() {
    if (audio && audio.state !== "closed") return true
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return false
    if (audio) cancelPendingAudio()
    audio = new AC()
    audioResume = null
    audioLevel = null
    noiseBuffer = null
    starmanBuffer = null
    ensureNoiseBuffer()
    prepareStarmanBuffer()
    audioMaster = audio.createGain()
    audioMix = audio.createGain()
    audioMix.gain.value = SOUND_EFFECT_GAIN
    // Protect the combined mix when deaths and shots overlap. Allocate this graph
    // once per context; individual effect shapes and their relative gains stay intact.
    const peak = audio.createDynamicsCompressor(),
      trim = audio.createGain(),
      limit = audio.createWaveShaper(),
      threshold = -3,
      ratio = 4
    peak.threshold.value = threshold
    peak.knee.value = 0
    peak.ratio.value = ratio
    peak.attack.value = 0.003
    peak.release.value = 0.08
    // Cancel Web Audio's specified automatic makeup gain so quiet effects retain
    // their requested level: full-range attenuation is threshold*(1-1/ratio) dB.
    trim.gain.value = Math.pow(10, (threshold * (1 - 1 / ratio) * 0.6) / 20)
    // Catch brief peaks the compressor misses, then apply the slider to the
    // finished mix so increasing the volume does not just trigger more limiting.
    limit.curve = new Float32Array([-0.98, 0, 0.98])
    audioMix.connect(peak)
    peak.connect(trim)
    trim.connect(limit)
    limit.connect(audioMaster)
    audioMaster.connect(audio.destination)
    applyAudioLevel()
    return true
  }
  function primeWebAudio(activated = false) {
    if (!canPlayAudio()) return Promise.resolve(false)
    try {
      if (audio?.state === "running") return Promise.resolve(true)
      if (!createAudioGraph()) return Promise.resolve(false)
      // Coalesce duplicate activation events, but allow a later genuine gesture to
      // retry an earlier resume promise still blocked by WebKit's autoplay policy.
      if (audioResume && (!activated || audioResumeActivated) && performance.now() - audioResumeStarted < 100)
        return audioResume
      // WebKit is most reliable when a source is actually started inside the user
      // activation callback, not when resume() is the only synchronous operation.
      try {
        const b = audio.createBuffer(1, 1, audio.sampleRate || 22050),
          s = audio.createBufferSource()
        s.buffer = b
        audioConnect(s)
        s.onended = () => s.disconnect()
        s.start(0)
      } catch (_) {}
      if (audio.state === "running") {
        applyAudioLevel()
        return Promise.resolve(true)
      }
      const context = audio
      audioResumeStarted = performance.now()
      audioResumeActivated = activated
      let attempt
      attempt = Promise.resolve(context.resume()).then(
        () => {
          if (audioResume === attempt) audioResume = null
          if (audio !== context) return false
          applyAudioLevel()
          return context.state === "running"
        },
        () => {
          if (audioResume === attempt) audioResume = null
          return false
        },
      )
      audioResume = attempt
      return attempt
    } catch (_) {
      audioResume = null
      return Promise.resolve(false)
    }
  }
  function initAudio(force = false) {
    if (!canPlayAudio()) return Promise.resolve(false)
    try {
      if (!createAudioGraph()) return Promise.resolve(false)
      if (audio.state === "running") {
        applyAudioLevel()
        return Promise.resolve(true)
      }
      if (force) return primeWebAudio()
      if (!audioResume) {
        const context = audio
        audioResumeStarted = performance.now()
        audioResumeActivated = false
        let attempt
        attempt = Promise.resolve(context.resume()).then(
          () => {
            if (audioResume === attempt) audioResume = null
            if (audio !== context) return false
            applyAudioLevel()
            return context.state === "running"
          },
          () => {
            if (audioResume === attempt) audioResume = null
            return false
          },
        )
        audioResume = attempt
      }
      return audioResume
    } catch (_) {
      audioResume = null
      return Promise.resolve(false)
    }
  }
  function audioWhenReady(play) {
    if (!canPlayAudio()) return
    if (audio?.state === "running") {
      play()
      return
    }
    if (pendingAudioEffects >= 24) return
    const requested = performance.now(),
      epoch = audioEpoch
    pendingAudioEffects++
    initAudio().then((ok) => {
      pendingAudioEffects--
      if (ok && epoch === audioEpoch && performance.now() - requested <= 250 && canPlayAudio()) play()
    })
  }
  function webTone(freq, end, duration, volume = 0.035, type = "sine", delay = 0) {
    audioWhenReady(() => {
      silenceNativeVoices()
      try {
        const t = audio.currentTime + delay,
          o = audio.createOscillator(),
          g = audio.createGain()
        o.type = type
        o.frequency.setValueAtTime(freq, t)
        o.frequency.exponentialRampToValueAtTime(Math.max(20, end), t + duration)
        g.gain.setValueAtTime(0, t)
        g.gain.linearRampToValueAtTime(volume, t + Math.min(0.012, duration * 0.16))
        g.gain.exponentialRampToValueAtTime(0.0001, t + duration)
        g.gain.linearRampToValueAtTime(0, t + duration + 0.008)
        o.connect(g)
        audioConnect(g)
        trackAudioSource(o, () => {
          o.disconnect()
          g.disconnect()
        })
        o.start(t)
        o.stop(t + duration + 0.012)
      } catch (_) {}
    })
  }
  function nativeTone(freq, end, duration, volume = 0.035, type = "sine", delay = 0, groupVolume = volume) {
    if (!canPlayAudio()) return
    const epoch = audioEpoch,
      requested = performance.now()
    const play = () => {
      if (epoch !== audioEpoch || !canPlayAudio() || performance.now() - requested > delay * 1000 + 250)
        return
      if (audio?.state === "running") {
        webTone(freq, end, duration, volume, type, 0)
        return
      }
      const pool = ensureNativeAudioPool(),
        a = pool[nativeAudioIndex++ % pool.length]
      const fallback = () => {
        if (epoch === audioEpoch && performance.now() - requested <= delay * 1000 + 250)
          webTone(freq, end, duration, volume, type, 0)
      }
      try {
        a.pause()
        a.muted = false
        // iOS may ignore HTMLMediaElement.volume. Bake the requested level into the
        // WAV itself; never play full-scale "almost silent" tones to unlock audio.
        // Reserve headroom across the playing elements; iOS cannot duck them with volume.
        nativeVoices.delete(a)
        let used = 0
        const now = performance.now()
        for (const [voice, state] of nativeVoices) {
          if (voice.paused || voice.ended || (typeof voice.ended !== "boolean" && now >= state.until))
            nativeVoices.delete(voice)
          else used += state.gain
        }
        const gain = Math.max(
          0,
          Math.min(
            nativeToneGain(groupVolume) * (groupVolume > 0 ? volume / groupVolume : 0),
            0.98 * audioScale() - used,
          ),
        )
        if (gain <= 0.00001) return
        a.src = wavToneURL(freq, end, duration, type, gain)
        a.currentTime = 0
        a.dataset.baseVolume = String(volume)
        a.volume = 1
        const voice = { gain, until: now + Math.min(0.35, Math.max(0.025, duration)) * 1000 }
        nativeVoices.set(a, voice)
        a.onended = () => {
          if (nativeVoices.get(a) === voice && a.ended !== false) nativeVoices.delete(a)
        }
        const p = a.play()
        if (p?.then)
          p.then(
            () => {
              if (nativeVoices.get(a) !== voice) return
              if (epoch !== audioEpoch || !canPlayAudio()) {
                a.muted = true
                a.pause()
                nativeVoices.delete(a)
              }
            },
            () => {
              if (nativeVoices.get(a) !== voice) return
              nativeVoices.delete(a)
              fallback()
            },
          )
      } catch (_) {
        nativeVoices.delete(a)
        fallback()
      }
    }
    if (delay > 0) {
      const timer = setTimeout(() => {
        nativeAudioTimers.delete(timer)
        play()
      }, delay * 1000)
      nativeAudioTimers.add(timer)
    } else play()
  }
  function nativeToneGain(volume) {
    // Normalize the full-volume waveform first. Applying the slider afterward
    // gives Safari the same output curve as Web Audio.
    const level = Math.max(0, volume * SOUND_EFFECT_GAIN),
      knee = 0.7,
      headroom = 0.28
    const full = level <= knee ? level : knee + (headroom * (level - knee)) / (headroom + level - knee)
    return full * audioScale()
  }
  function audioConnect(node) {
    node.connect(audioMix || audio.destination)
  }
  function ensureNoiseBuffer() {
    if (noiseBuffer || !audio) return noiseBuffer
    try {
      const n = Math.floor(audio.sampleRate * 0.3)
      noiseBuffer = audio.createBuffer(1, n, audio.sampleRate)
      const data = noiseBuffer.getChannelData(0)
      for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n)
    } catch (_) {
      noiseBuffer = null
    }
    return noiseBuffer
  }
  function playTone(freq, end, duration, volume = 0.035, type = "sine", delay = 0, groupVolume = volume) {
    if (SAFARI_BROWSER && audio?.state !== "running") {
      nativeTone(freq, end, duration, volume, type, delay, groupVolume)
      return
    }
    webTone(freq, end, duration, volume, type, delay)
  }
  function tone(...args) {
    if (arenaAudioActive) playTone(...args)
  }
  function boom(grenade = false) {
    if (!arenaAudioActive || !canPlayAudio()) return
    const now = performance.now()
    if (now - (grenade ? lastGrenadeSound : lastExplosionSound) < 70) return
    lastExplosionSound = now
    if (grenade) lastGrenadeSound = now
    // The stronger blast replaces clustered death thumps without replaying for victims.
    if (SAFARI_BROWSER && audio?.state !== "running") {
      // A real blast takes priority over older fallback sounds, including its victims.
      if (grenade) {
        silenceNativeVoices()
        for (const timer of nativeAudioTimers) clearTimeout(timer)
        nativeAudioTimers.clear()
      }
      // Both native elements play together. Share one gain budget so their summed
      // samples retain headroom, rather than independently approaching full scale.
      const core = grenade ? 0.1 : SOUND_LEVELS.explosionNativeBass,
        tail = grenade ? 0.012 : SOUND_LEVELS.explosionNativeTail,
        body = grenade ? 0.008 : 0,
        group = core + tail + body
      nativeTone(grenade ? 240 : 90, grenade ? 100 : 45, 0.28, core, "sine", 0, group)
      nativeTone(
        grenade ? 480 : 150,
        grenade ? 220 : 70,
        0.18,
        tail,
        grenade ? "triangle" : "sine",
        0.02,
        group,
      )
      if (body) nativeTone(110, 55, 0.15, body, "sine", 0.03, group)
      return
    }
    audioWhenReady(() => {
      silenceNativeVoices()
      if (!ensureNoiseBuffer()) return
      try {
        const t = audio.currentTime,
          s = audio.createBufferSource(),
          f = audio.createBiquadFilter(),
          g = audio.createGain()
        s.buffer = noiseBuffer
        f.type = "lowpass"
        f.frequency.value = grenade ? 750 : 320
        f.Q.value = 0.5
        g.gain.setValueAtTime(0, t)
        g.gain.linearRampToValueAtTime(grenade ? 0.12 : SOUND_LEVELS.explosionNoise, t + 0.02)
        g.gain.linearRampToValueAtTime(0, t + 0.3)
        s.connect(f)
        f.connect(g)
        audioConnect(g)
        trackAudioSource(s, () => {
          s.disconnect()
          f.disconnect()
          g.disconnect()
        })
        s.start(t)
        tone(
          grenade ? 160 : 90,
          grenade ? 75 : 45,
          0.26,
          grenade ? 0.065 : SOUND_LEVELS.explosionBass,
          "sine",
        )
        if (grenade) tone(360, 140, 0.17, 0.04, "triangle", 0.02)
      } catch (_) {}
    })
  }
  function grenadeBoom() {
    boom(true)
  }
  function ricochetSound() {
    if (!canPlayAudio()) return
    const now = performance.now()
    if (now - lastRicochetSound < 70) return
    lastRicochetSound = now
    tone(650, 420, 0.045, SOUND_LEVELS.ricochet)
  }
  function shieldSound() {
    tone(500, 260, 0.16, SOUND_LEVELS.shield, "sine")
  }
  function updateOnlineBounceSounds(items, generation) {
    if (onlineBounceGeneration !== generation) {
      onlineBounceCounts.clear()
      onlineBounceGeneration = generation
    }
    for (const state of onlineBounceCounts.values()) state.present = false
    let bounced = false
    for (const b of items) {
      if (b.preview || b.dead || !Number.isInteger(b.id)) continue
      const count = b.bounces || 0,
        state = onlineBounceCounts.get(b.id)
      if (state) {
        state.present = true
        if (count > state.count) {
          state.count = count
          bounced = true
        }
      } else onlineBounceCounts.set(b.id, { count, present: true }) // Baseline first-seen history on join/reconnect.
    }
    for (const [id, state] of onlineBounceCounts) if (!state.present) onlineBounceCounts.delete(id)
    if (bounced) ricochetSound()
  }
  function pickupSound() {
    tone(480, 520, 0.095, 0.013, "sine", 0, 0.034)
    tone(640, 700, 0.1, 0.011, "sine", 0.07, 0.034)
    tone(880, 980, 0.12, 0.01, "sine", 0.14, 0.034)
  }
  function chatNotificationSound() {
    if (!arenaAudioActive || !canPlayAudio()) return
    const now = performance.now()
    if (now - lastChatNotify < 180) return
    lastChatNotify = now
    tone(660, 720, 0.07, 0.014, "sine", 0, 0.024)
    tone(880, 760, 0.09, 0.01, "sine", 0.065, 0.024)
  }
  function normalizeVolume(value) {
    const n = clamp(Math.round(Number(value) || 0), 0, 100)
    return Math.abs(n - 50) <= 4 ? 50 : n
  }
  function syncVolumeControl() {
    const slider = $("masterVolume"),
      label = $("masterVolumeValue")
    if (slider) slider.value = String(audioVolume)
    if (label) label.textContent = audioVolume + "%"
  }
  function setAudioVolume(value, persist = false, preview = false) {
    const next = normalizeVolume(value)
    if (next !== audioVolume) cancelPendingAudio(next > 0 && audioVolume > 0 && !muted)
    audioVolume = next
    applyAudioLevel()
    syncVolumeControl()
    if (persist) save("volume", audioVolume)
    if (preview && !muted && audioVolume > 0) playTone(620, 760, 0.1, 0.008, "sine")
  }
  function syncSound() {
    for (const id of ["soundBtn", "infiniteSoundBtn"]) {
      const button = $(id)
      if (button) {
        button.classList.toggle("muted", muted)
        button.setAttribute("aria-pressed", String(!muted))
        button.setAttribute("aria-label", muted ? "取消静音" : "静音")
      }
    }
    applyAudioLevel()
    syncVolumeControl()
  }
  function toggleSound() {
    muted = !muted
    save("muted", muted ? 1 : 0)
    syncSound()
    if (!muted) {
      primeWebAudio(true)
      playTone(500, 700, 0.1, 0.008)
    }
  }
  function primeAudioUnlock(event) {
    if (
      event?.isTrusted === false ||
      event?.repeat ||
      (event?.type === "pointerdown" && event.pointerType !== "mouse") ||
      !canPlayAudio() ||
      audio?.state === "running"
    )
      return
    primeWebAudio(true)
  }
  function syncAudioFocus() {
    applyAudioLevel()
    if (audio && audio.state !== "running" && canPlayAudio()) initAudio(true)
  }
  window.addEventListener("focus", syncAudioFocus)
  window.addEventListener("blur", syncAudioFocus)
  document.addEventListener("visibilitychange", syncAudioFocus)
  // A click is a completed activation; touch/pointer starts also fire during menu
  // scrolling. Game touch controls already call initAudio on their own presses.
  window.addEventListener("click", primeAudioUnlock, { capture: true, passive: true })
  window.addEventListener("keydown", primeAudioUnlock, true)
  function setLayout() {
    const coarse =
      window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(any-pointer: coarse)").matches
    touchUI = coarse || innerWidth < 760 || (IOS_WEBKIT && (navigator.maxTouchPoints || 0) > 0)
    // A software keyboard changes the visual viewport, not device orientation.
    const landscape = touchUI && innerWidth > innerHeight && innerHeight < 620
    if (landscape !== touchLandscape) {
      focusLost()
      window.leqraInfinity?.resetControls()
    }
    touchLandscape = landscape
    document.body.classList.toggle("touch-ui", touchUI)
    document.body.classList.toggle("touch-landscape", touchLandscape)
    const touchDevice = coarse || (navigator.maxTouchPoints || 0) > 0,
      deviceWidth = window.screen?.width || innerWidth,
      deviceHeight = window.screen?.height || innerHeight
    document.body.classList.toggle("status-footer", !touchDevice)
    document.body.classList.toggle("tablet-header", touchDevice && Math.min(deviceWidth, deviceHeight) >= 600)
    syncArenaHeader()
    renderPowerLegend()
    clearMatchSelection()
    $("pauseInstructions").innerHTML =
      pilotControlHint(0, "mouse") +
      (controlPairActive() ? pilotControlHint(1) : "") +
      '<span class="control-device">' +
      escapeHTML(modeInstructions()) +
      "</span>"
    resize()
  }
  function scheduleArenaResize() {
    if (arenaResizeFrame) return
    arenaResizeFrame = requestAnimationFrame(() => {
      arenaResizeFrame = 0
      resize()
    })
  }
  function stabilizeArenaLayout() {
    resize()
    scheduleArenaResize()
  }
  function renderPixelRatio(width, height) {
    const native = Math.max(1, window.devicePixelRatio || 1)
    if (combatPrefs.performance) return 1
    let cap = 2,
      maxPixels = Infinity
    if (WEBKIT_ENGINE) {
      cap = touchUI ? 1.5 : 1.75
      maxPixels = touchUI ? 1_250_000 : 2_750_000
    }
    let ratio = Math.min(native, cap)
    if (Number.isFinite(maxPixels))
      ratio = Math.min(ratio, Math.sqrt(maxPixels / Math.max(1, width * height)))
    return Math.max(1, ratio)
  }
  function resize() {
    const b = wrap.getBoundingClientRect()
    if (touchLandscape && wrap.parentElement) {
      const bottom = wrap.parentElement.getBoundingClientRect().bottom
      setStyle(wrap.parentElement, "--touch-controls-bottom", Math.max(0, bottom - b.bottom - 1) + "px")
    }
    cssW = Math.max(1, b.width)
    cssH = Math.max(1, b.height)
    dpr = renderPixelRatio(cssW, cssH)
    stick.cx = stick.cy = 0
    const cover =
        document.body.classList.contains("infinity-preview") && ["menu", "onlineLobby"].includes(phase),
      reserved = touchLandscape ? 252 : 0,
      padding = touchUI ? 12 : 28
    scale = cover
      ? Math.max(cssW / W, cssH / H)
      : Math.min((cssW - reserved - padding) / W, (cssH - padding) / H)
    scale = Math.max(0.05, scale)
    offsetX = (cssW - W * scale) / 2
    offsetY = (cssH - H * scale) / 2
    // A touchscreen can report a coarse pointer on a wide desktop. Only
    // landscape touch controls occupy the side gutters during play. With
    // 42px per side the compact score fits with a 4px inset on each edge.
    const sideScores = !cover && (!touchLandscape || isSpectating()) && offsetX >= 42
    document.body.classList.toggle("arena-side-scores", sideScores)
    if (sideScores) setStyle(wrap, "--arena-gutter", offsetX + "px")
  }
  function syncCanvasSize() {
    let pxW = Math.max(1, Math.round(cssW * dpr)),
      pxH = Math.max(1, Math.round(cssH * dpr))
    // WebKit can report fractional CSS-size jitter while browser chrome animates.
    // Keep a 1px backing-store wobble from reallocating the entire canvas.
    if (WEBKIT_ENGINE && Math.abs(canvas.width - pxW) <= 1) pxW = canvas.width
    if (WEBKIT_ENGINE && Math.abs(canvas.height - pxH) <= 1) pxH = canvas.height
    if (canvas.width !== pxW) canvas.width = pxW
    if (canvas.height !== pxH) canvas.height = pxH
  }

  function makeMaze() {
    ;[cols, rows] = mapDimensions()
    W = cols * CELL
    H = rows * CELL
    grid = Array.from({ length: cols * rows }, () => ({
      n: true,
      e: true,
      s: true,
      w: true,
      seen: false,
      neighbors: [],
    }))
    const stack = [Math.floor(Math.random() * grid.length)]
    grid[stack[0]].seen = true
    const directions = [
        [-cols, "n", "s"],
        [1, "e", "w"],
        [cols, "s", "n"],
        [-1, "w", "e"],
      ],
      candidates = new Uint8Array(4)
    while (stack.length) {
      const at = stack[stack.length - 1],
        x = at % cols,
        y = Math.floor(at / cols)
      let count = 0
      if (y > 0 && !grid[at - cols].seen) candidates[count++] = 0
      if (x < cols - 1 && !grid[at + 1].seen) candidates[count++] = 1
      if (y < rows - 1 && !grid[at + cols].seen) candidates[count++] = 2
      if (x > 0 && !grid[at - 1].seen) candidates[count++] = 3
      if (!count) {
        stack.pop()
        continue
      }
      const [delta, side, other] = directions[candidates[Math.floor(Math.random() * count)]]
      grid[at][side] = false
      grid[at + delta][other] = false
      grid[at + delta].seen = true
      stack.push(at + delta)
    }
    // Extra openings create loops, bank-shot lanes, and more than one escape route.
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x
        if (x < cols - 1 && grid[i].e && Math.random() < 0.25) {
          grid[i].e = false
          grid[i + 1].w = false
        }
        if (y < rows - 1 && grid[i].s && Math.random() < 0.25) {
          grid[i].s = false
          grid[i + cols].n = false
        }
      }
    walls = []
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x,
          c = grid[i]
        if (c.n)
          walls.push({
            x: x * CELL - WALL / 2,
            y: y * CELL - WALL / 2,
            w: CELL + WALL,
            h: WALL,
            axis: "h",
            line: y * CELL,
          })
        if (c.w)
          walls.push({
            x: x * CELL - WALL / 2,
            y: y * CELL - WALL / 2,
            w: WALL,
            h: CELL + WALL,
            axis: "v",
            line: x * CELL,
          })
        if (y === rows - 1)
          walls.push({ x: x * CELL - WALL / 2, y: H - WALL / 2, w: CELL + WALL, h: WALL, axis: "h", line: H })
        if (x === cols - 1)
          walls.push({ x: W - WALL / 2, y: y * CELL - WALL / 2, w: WALL, h: CELL + WALL, axis: "v", line: W })
        if (!c.n) c.neighbors.push(i - cols)
        if (!c.e) c.neighbors.push(i + 1)
        if (!c.s) c.neighbors.push(i + cols)
        if (!c.w) c.neighbors.push(i - 1)
      }
    cacheMap()
    resize()
  }
  function paintArenaTile(c, x, y) {
    const X = x * CELL,
      Y = y * CELL
    c.fillStyle = (x + y) % 2 ? theme.tileA : theme.tileB
    c.fillRect(X, Y, CELL, CELL)
    c.fillStyle = theme.dots
    for (const dx of [19, 65]) for (const dy of [19, 65]) c.fillRect(X + dx, Y + dy, 1.5, 1.5)
    c.fillStyle = theme.cross
    c.fillRect(X + CELL / 2 - 2, Y + CELL / 2 - 0.5, 4, 1)
    c.fillRect(X + CELL / 2 - 0.5, Y + CELL / 2 - 2, 1, 4)
  }
  function paintArenaWall(c, w) {
    c.fillStyle = theme.wallShadow
    c.fillRect(w.x + 1, w.y + 2, w.w, w.h)
    c.fillStyle = theme.wall
    roundRect(c, w.x, w.y, w.w, w.h, 2)
    c.fill()
    c.fillStyle = theme.wallEdge
    if (w.axis === "h") c.fillRect(w.x + 1, w.y + 0.8, w.w - 2, 1.2)
    else c.fillRect(w.x + 0.8, w.y + 1, 1.2, w.h - 2)
  }
  function cacheMap() {
    const maxCachePixels = combatPrefs.performance
        ? 2_000_000
        : WEBKIT_ENGINE
          ? touchUI
            ? 2_000_000
            : 3_000_000
          : 5_000_000,
      factor = Math.min(WEBKIT_ENGINE ? 1.3 : 1.5, Math.sqrt(maxCachePixels / Math.max(1, W * H)))
    mapCanvas = document.createElement("canvas")
    mapCanvas.width = Math.round(W * factor)
    mapCanvas.height = Math.round(H * factor)
    const c = mapCanvas.getContext("2d")
    c.scale(factor, factor)
    c.fillStyle = theme.floor
    c.fillRect(0, 0, W, H)
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) paintArenaTile(c, x, y)
    for (const w of walls) paintArenaWall(c, w)
    c.strokeStyle = theme.rim
    c.lineWidth = 2
    c.strokeRect(1, 1, W - 2, H - 2)
  }
  function pathScratch(a) {
    const n = grid.length
    if (!a || a.pathPrev?.length !== n) {
      if (!a) return null
      a.pathCost = new Float64Array(n)
      a.pathPrev = new Int16Array(n)
      a.pathClosed = new Uint8Array(n)
      a.pathReserved = new Uint8Array(n)
      a.pathDanger = new Uint8Array(n)
      a.pathOpen = []
      a.pathQueue = []
      a.pathScratch = []
    }
    return a
  }
  function tracePath(from, to, prev, a) {
    const path = a?.pathScratch || []
    path.length = 0
    for (let at = to; at !== from; at = prev[at]) {
      if (at < 0 || path.length > grid.length) {
        path.length = 0
        return path
      }
      path.push(at)
    }
    path.reverse()
    return path
  }
  function bfs(from, to, a = null) {
    if (from === to) {
      if (a?.pathScratch) a.pathScratch.length = 0
      return a?.pathScratch || []
    }
    const scratch = pathScratch(a),
      prev = scratch?.pathPrev || new Int16Array(grid.length),
      q = scratch?.pathQueue || []
    prev.fill(-1)
    prev[from] = from
    q.length = 0
    q.push(from)
    for (let p = 0; p < q.length; p++) {
      const i = q[p]
      for (const n of grid[i].neighbors) {
        if (prev[n] !== -1) continue
        prev[n] = i
        if (n === to) return tracePath(from, to, prev, scratch)
        q.push(n)
      }
    }
    if (scratch?.pathScratch) scratch.pathScratch.length = 0
    return scratch?.pathScratch || []
  }
  function newTank(i, cell) {
    const p = center(cell)
    const member = mode === "room" ? localRoom.players.find((p) => p.id === i) : null
    return {
      id: i,
      name: member
        ? member.name ||
          (member.kind === "bot" ? "机器人" : member.kind === "local" ? savedLocalCallsign() : "Player 1")
        : mode === "duel" || (mode === "solo" && i === 0)
          ? localPilotIdentity(i).name
          : NAMES[i],
      color: member ? teamColor(i, member.team, member.colorIndex) : COLORS[i],
      x: p.x,
      y: p.y,
      angle: i === 0 ? -Math.PI / 2 : Math.PI / 2,
      r: RADIUS,
      alive: true,
      human: member ? member.kind !== "bot" : i === 0 || mode === "duel",
      difficulty: member?.difficulty || difficulty,
      localIndex: member?.kind === "local" ? 1 : 0,
      team: member ? member.team : mode === "duel" ? "p" + i : i === 0 ? "player" : "bots",
      cooldown: 0,
      ammoEpoch: 0,
      fireHeld: false,
      shield: 0,
      shieldCharges: 0,
      speedTime: 0,
      speedStacks: 0,
      ghostTime: 0,
      starmanTime: 0,
      invulnerable: 0.75,
      spawnProtected: true,
      power: null,
      powerTime: 0,
      machineRounds: 0,
      charges: 0,
      recoil: 0,
      vx: 0,
      vy: 0,
      track: 0,
      ai: {
        think: rnd(0.15, 0.5),
        path: [],
        pathClock: 0,
        target: -1,
        aim: null,
        shotClock: (member?.difficulty || difficulty) === "dumb" ? 1.8 : rnd(0.6, 1.6),
        bankClock: 0,
        bankAim: null,
        goal: -1,
        dodgeClock: 0,
        dodgeTime: 0,
        dodgeAngle: 0,
        dodgeDrive: 1,
        recoverTime: 0,
        recoverAngle: 0,
        recoverDrive: 0,
        stuck: 0,
        lastX: p.x,
        lastY: p.y,
      },
    }
  }
  function spawnCells() {
    return [
      (rows - 1) * cols,
      cols - 1,
      rows * cols - 1,
      0,
      Math.floor(cols / 2),
      Math.floor(rows / 2) * cols + cols - 1,
      (rows - 1) * cols + Math.floor(cols / 2),
      Math.floor(rows / 2) * cols,
    ]
  }
  function resetTanks() {
    const spawn = spawnCells()
    if (mode === "room") {
      tanks = localRoom.players.filter((p) => !p.spectating).map((p) => newTank(p.id, spawn[p.id]))
      return
    }
    if (mode === "solo" && Math.random() < 0.5) spawn[2] = 0
    tanks = spawn.slice(0, mode === "duel" ? 2 : 3).map((s, i) => newTank(i, s))
  }
  function resetPreview() {
    localSurvivalCheckpoint = null
    localObjectives = null
    makeMaze()
    resetTanks()
    bullets = []
    particles = []
    rings = []
    traces = []
    pickups = []
    if (!gameStarted) scores = Array(MAX_TANKS).fill(0)
    updateHUD(true)
  }
  function syncPauseButton() {
    const infinity = !!$("infiniteArena")?.open,
      button = $("pauseBtn"),
      active = infinity || ["countdown", "playing", "roundOver", "paused"].includes(phase)
    syncMatchTouchPolicy(active)
    button.hidden = !active || (!infinity && mode === "online" && !online.connected)
    const controls = $("roomControlsBtn")
    if (controls) controls.hidden = active
    if (infinity) {
      button.setAttribute("aria-haspopup", "dialog")
      button.setAttribute("aria-controls", "infinitePauseMenu")
      $("sidebarBtn")?.setAttribute("aria-expanded", String(!!$("infinitePauseMenu")?.open))
    } else if (button.getAttribute("aria-controls") === "infinitePauseMenu") {
      button.removeAttribute("aria-haspopup")
      button.removeAttribute("aria-controls")
    }
    const label = infinity
      ? "打开无限模式暂停菜单"
      : mode === "online"
        ? "对战菜单"
        : phase === "paused"
          ? "继续游戏"
          : "暂停游戏"
    if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label)
    const title = label + " (P/Esc)"
    if (button.title !== title) button.title = title
  }
  function setScreen(which) {
    if ($("inviteDialog")?.open) $("inviteDialog").close()
    if (!which && window.bojiHome?.isHome() && mode === "online") window.bojiHome.enterGame()
    if (which) pendingMatchPresentation = null
    syncPauseButton()
    syncRestartWaveActions()
    if ($("leaveMatchBtn")) $("leaveMatchBtn").hidden = mode !== "online"
    if (which === "online") {
      which = "room"
      if (!$("joinDialog").open) $("joinDialog").showModal()
    }
    globalThis.bojiScriptLibrary?.showRoom(which === "room")
    $("roomSettingsBtn").hidden = which !== "room"
    if (which !== "room" && $("roomSettings").open) $("roomSettings").close()
    document.body.classList.toggle("room-setup", which === "room")
    document.body.classList.toggle("overlay-open", !!which)
    $("overlay").hidden = !which || which === "room"
    for (const id of ["lobby", "pause", "match", "online", "room", "onlineMenu"])
      $(id + "Screen").hidden = id !== which
    syncArenaAudio()
    stabilizeArenaLayout()
  }
  function clearInput() {
    keys.clear()
    gamepads.clear()
    firePointers.clear()
    fireDrag.id = null
    fireDrag.active = false
    firePresses.clear()
    mouseAim.firePointers?.clear()
    mouseAim.firePressed = false
    clearMouseAim()
    clearDirectAim()
    for (const t of tanks) {
      t.fireBlocked = false
      t.detonationHeld = false
    }
    stick.id = null
    stick.assisted = false
    stick.x = stick.y = stick.mag = 0
    stick.cx = stick.cy = 0
    $("stickKnob").style.transform = "translate(0,0)"
    $("fireBtn").classList.remove("held")
    $("fireBtn").style.setProperty("--fire-aim-x", "0px")
    $("fireBtn").style.setProperty("--fire-aim-y", "0px")
  }
  function setMode(value) {
    delete $("manualContent").dataset.content
    if (value === "online") {
      openOnline(true)
      return
    }
    mode = value
    document.querySelectorAll("[data-mode]").forEach((b) => {
      const selected = b.dataset.mode === mode
      b.classList.toggle("selected", selected)
      b.setAttribute("aria-pressed", String(selected))
    })
    $("difficultyOptions").style.opacity = mode === "duel" ? ".35" : "1"
    document.querySelectorAll("[data-difficulty]").forEach((b) => (b.disabled = mode === "duel"))
    $("difficultyLabel").textContent = mode === "duel" ? "本地双人，共用键盘" : "机器人难度"
    $("lobbyNote").innerHTML =
      mode === "duel"
        ? pilotControlHint(0, "mouse", false, true) + pilotControlHint(1, "", false, true)
        : "先赢 5 回合获胜，每回合更换迷宫"
    $("manualContent").innerHTML = fieldManualHTML()
    if (phase === "menu") {
      resetPreview()
      setLayout()
    }
  }
  function setDifficulty(value) {
    if (!Object.prototype.hasOwnProperty.call(DIFFICULTY, value)) return
    difficulty = value
    save("difficulty", value)
    document.querySelectorAll("[data-difficulty]").forEach((b) => {
      const selected = b.dataset.difficulty === value
      b.classList.toggle("selected", selected)
      b.setAttribute("aria-pressed", String(selected))
    })
  }
  function startMatch() {
    if (mode === "room" && roomStartError()) {
      toast(roomStartError(), 3)
      return
    }
    initAudio()
    clearInput()
    scores = Array(MAX_TANKS).fill(0)
    round = 1
    gameStarted = true
    beginLocalMatchStats()
    logLines = []
    addLog(
      mode === "room"
        ? modeLabel() + ", " + displayScoreTarget() + "."
        : mode === "solo"
          ? "和机器人小队练习，先赢 5 回合获胜。"
          : "本地双人对战，先赢 5 回合获胜。",
    )
    setArenaAudio(true)
    startRound()
    setScreen(null)
    canvas.focus({ preventScroll: true })
  }
  function startRound() {
    fire.flights?.reset()
    localRoom.countdownSerial = (localRoom.countdownSerial || 0) + 1
    goUntil = 0
    closeVictory()
    clearInput()
    makeMaze()
    resetTanks()
    bullets = []
    particles = []
    rings = []
    traces = []
    pickups = []
    spawnClock = pickupInterval()[0]
    roundClock = currentRules().timeLimit
    phase = "countdown"
    phaseTime = 3
    roundWinner = -1
    for (const t of tanks) bindLocalTankStats(t)
    initObjectives()
    globalThis.bojiRounds?.beginFixed(tanks)
    $("toast").hidden = true
    toastTime = 0
    updateHUD(true)
  }
  function readyRoom() {
    goUntil = 0
    closeVictory()
    if (mode === "online") {
      leaveOnline()
      return
    }
    phase = "menu"
    gameStarted = false
    clearInput()
    scores = Array(MAX_TANKS).fill(0)
    round = 1
    phaseTime = 0
    roundClock = ROUND_SECONDS
    setScreen(mode === "room" ? "room" : "lobby")
    $("announcer").hidden = true
    $("toast").hidden = true
    resetPreview()
    if (mode === "room") renderOnlineRoom()
    setLayout()
  }
  function togglePause() {
    if ($("infiniteArena")?.open) {
      window.leqraInfinity?.togglePause()
      return
    }
    if (mode === "room") {
      toggleRoomMenu()
      return
    }
    if (mode === "online") {
      toggleOnlineMenu()
      return
    }
    if (["menu", "matchOver"].includes(phase)) return
    if (phase === "paused") {
      phase = pausedFrom
      setScreen(null)
      initAudio()
      lastFrame = performance.now()
      accumulator = 0
      clearInput()
      canvas.focus({ preventScroll: true })
    } else {
      pausedFrom = phase
      phase = "paused"
      clearInput()
      setScreen("pause")
      $("announcer").hidden = true
      $("resumeBtn").focus({ preventScroll: true })
    }
    updateHUD()
  }
  function toast(message, duration = 2.5) {
    $("toast").textContent = message
    $("toast").hidden = false
    toastTime = duration
  }
  function addLog(message) {
    logLines.unshift(message)
    logLines = logLines.slice(0, 3)
    $("combatLog").replaceChildren(
      ...logLines.map((s) => {
        const d = document.createElement("div")
        d.textContent = s
        return d
      }),
    )
  }
  function spawnPower() {
    if (
      pickups.length >= pickupCap() ||
      currentRules().pickupRate === "off" ||
      !currentRules().weapons.length
    )
      return
    let pos = null
    for (let tries = 0; tries < 60; tries++) {
      const cell = Math.floor(Math.random() * grid.length),
        p = center(cell)
      if (
        tanks.every((t) => !t.alive || distance(p, t) > CELL * 0.85) &&
        pickups.every((t) => distance(p, t) > CELL * 1.1)
      ) {
        pos = p
        break
      }
    }
    if (!pos) return
    const types = currentRules().weapons
    pickups.push({ ...pos, type: choosePickup(types), age: 0, life: pickupLifetime() })
  }
  function powerCapacity(t) {
    return t.power === "rapid"
      ? MACHINE_CAPACITY
      : t.power === "scatter"
        ? 12
        : ["homing", "grenade", "laser", "cannon"].includes(t.power)
          ? 3
          : 5
  }
  function activeAmmo(t) {
    if (t.power === "laser") return Math.max(0, 3 - t.charges)
    const list = mode === "online" ? online.snapshots.at(-1)?.bullets || [] : bullets
    return list.reduce((n, b) => n + (Net.occupiesAmmo(t, b) ? 1 : 0), 0)
  }
  function recycleStarmanProjectiles(list, owner, boosted, epoch = 0) {
    if (list.length <= MACHINE_CAPACITY) return
    let excess = -MACHINE_CAPACITY
    for (const b of list) if (!b.dead && b.kind && b.owner === owner && Net.ammoEpoch(b) === epoch) excess++
    for (let i = 0; excess > 0 && i < list.length; i++) {
      const b = list[i]
      if (!b.dead && b.kind && b.owner === owner && Net.ammoEpoch(b) === epoch && (boosted || b.boosted)) {
        b.dead = true
        excess--
      }
    }
  }
  // Earliest entry into an expanded wall rectangle, with simultaneous corner normals.
  // Static maze broad phase. Preserve wall order for identical corner handling.
  let wallIndex = null
  function nearbyWalls(x, y, dx, dy, r) {
    if (walls.length < 24) return walls
    let z = wallIndex
    if (!z || z.source !== walls || z.count !== walls.length || z.cols !== cols || z.rows !== rows) {
      z = {
        source: walls,
        count: walls.length,
        cols,
        rows,
        bins: Array.from({ length: cols * rows }, () => []),
        mask: new Uint32Array(Math.ceil(walls.length / 32)),
        result: [],
        queries: Array(64),
        order: new Map(walls.map((w, i) => [w, i])),
      }
      for (let i = 0; i < walls.length; i++) {
        const w = walls[i],
          x0 = clamp(Math.floor(w.x / CELL), 0, cols - 1),
          x1 = clamp(Math.floor((w.x + w.w) / CELL), 0, cols - 1),
          y0 = clamp(Math.floor(w.y / CELL), 0, rows - 1),
          y1 = clamp(Math.floor((w.y + w.h) / CELL), 0, rows - 1)
        for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) z.bins[yy * cols + xx].push(i)
      }
      // Cell bins already contain each wall once in authoritative wall order.
      // Most movement/guidance sweeps stay in one cell: reuse that immutable list.
      z.cellWalls = z.bins.map((bin) => bin.map((i) => walls[i]))
      wallIndex = z
    }
    const x0 = clamp(Math.floor((Math.min(x, x + dx) - r) / CELL), 0, cols - 1),
      x1 = clamp(Math.floor((Math.max(x, x + dx) + r) / CELL), 0, cols - 1),
      y0 = clamp(Math.floor((Math.min(y, y + dy) - r) / CELL), 0, rows - 1),
      y1 = clamp(Math.floor((Math.max(y, y + dy) + r) / CELL), 0, rows - 1)
    if (x0 === x1 && y0 === y1) return z.cellWalls[y0 * cols + x0]
    const cells = (x1 - x0 + 1) * (y1 - y0 + 1)
    if (cells > (cols * rows) / 3) return walls
    let result = z.result
    if (cells > 4) {
      const first = y0 * cols + x0,
        last = y1 * cols + x1,
        slot = ((Math.imul(first, 0x9e3779b1) ^ Math.imul(last, 0x85ebca77)) >>> 16) & 63
      let query = z.queries[slot]
      if (query && query.first === first && query.last === last) return query.walls
      if (!query) query = z.queries[slot] = { walls: [] }
      query.first = first
      query.last = last
      result = query.walls
    }
    result.length = 0
    // A bit per authoritative wall deduplicates overlapping cell bins and emits
    // candidates in their original order without sorting IDs for every sweep.
    z.mask.fill(0)
    for (let yy = y0; yy <= y1; yy++)
      for (let xx = x0; xx <= x1; xx++)
        for (const id of z.bins[yy * cols + xx]) z.mask[id >>> 5] |= 1 << (id & 31)
    for (let word = 0; word < z.mask.length; word++) {
      let bits = z.mask[word]
      while (bits) {
        const bit = 31 - Math.clz32(bits & -bits)
        result.push(walls[(word << 5) + bit])
        bits &= bits - 1
      }
    }
    return result
  }

  function rayWalls(x, y, dx, dy, r = 0) {
    let nearest = null,
      best = 1 + 1e-8
    const lowX = Math.min(x, x + dx),
      highX = Math.max(x, x + dx),
      lowY = Math.min(y, y + dy),
      highY = Math.max(y, y + dy)
    const flatX = Math.abs(dx) < 1e-9,
      flatY = Math.abs(dy) < 1e-9,
      positiveX = dx > 0,
      positiveY = dy > 0
    for (const w of nearbyWalls(x, y, dx, dy, r)) {
      const minX = w.x - r,
        maxX = w.x + w.w + r,
        minY = w.y - r,
        maxY = w.y + w.h + r
      if (highX < minX || lowX > maxX || highY < minY || lowY > maxY) continue
      let tx1 = -Infinity,
        tx2 = Infinity,
        ty1 = -Infinity,
        ty2 = Infinity
      if (flatX) {
        if (x < minX || x > maxX) continue
      } else {
        tx1 = ((positiveX ? minX : maxX) - x) / dx
        tx2 = ((positiveX ? maxX : minX) - x) / dx
      }
      if (flatY) {
        if (y < minY || y > maxY) continue
      } else {
        ty1 = ((positiveY ? minY : maxY) - y) / dy
        ty2 = ((positiveY ? maxY : minY) - y) / dy
      }
      const entry = Math.max(tx1, ty1),
        exit = Math.min(tx2, ty2)
      if (entry > exit || exit < 0 || entry > 1 || entry < -0.0001) continue
      const hit = Math.max(0, entry)
      let nx = 0,
        ny = 0
      if (Math.abs(tx1 - ty1) < 1e-7) {
        nx = dx > 0 ? -1 : 1
        ny = dy > 0 ? -1 : 1
      } else if (tx1 > ty1) nx = dx > 0 ? -1 : 1
      else ny = dy > 0 ? -1 : 1
      if (!nearest || hit < best - 1e-7) {
        best = hit
        nearest = { t: hit, nx, ny, wall: w }
      } else if (nearest && Math.abs(hit - best) < 1e-7) {
        if (nx) nearest.nx = nx
        if (ny) nearest.ny = ny
      }
    }
    return nearest
  }
  function wallBetweenCenters(x, y, dx, dy) {
    // Ghost tanks ignore wall collision, but another tank on the far side of a wall
    // must not transmit the ordinary overlap-separation force through that wall.
    for (const w of nearbyWalls(x, y, dx, dy, 0)) {
      if (
        Math.max(x, x + dx) < w.x ||
        Math.min(x, x + dx) > w.x + w.w ||
        Math.max(y, y + dy) < w.y ||
        Math.min(y, y + dy) > w.y + w.h
      )
        continue
      let enter = -Infinity,
        exit = Infinity
      if (Math.abs(dx) < 1e-9) {
        if (x < w.x || x > w.x + w.w) continue
      } else {
        let a = (w.x - x) / dx,
          b = (w.x + w.w - x) / dx
        if (a > b) [a, b] = [b, a]
        enter = Math.max(enter, a)
        exit = Math.min(exit, b)
      }
      if (Math.abs(dy) < 1e-9) {
        if (y < w.y || y > w.y + w.h) continue
      } else {
        let a = (w.y - y) / dy,
          b = (w.y + w.h - y) / dy
        if (a > b) [a, b] = [b, a]
        enter = Math.max(enter, a)
        exit = Math.min(exit, b)
      }
      if (enter <= exit && exit >= 0 && enter <= 1) return true
    }
    return false
  }
  function circleHit(x, y, dx, dy, tx, ty, r) {
    const a = dx * dx + dy * dy,
      ox = x - tx,
      oy = y - ty,
      c = ox * ox + oy * oy - r * r
    if (c <= 0) return 0
    if (a < 1e-12) return null
    const b = 2 * (ox * dx + oy * dy),
      disc = b * b - 4 * a * c
    if (disc < 0) return null
    const n = (-b - Math.sqrt(disc)) / (2 * a)
    return n >= 0 && n <= 1 ? n : null
  }
  function tankHit(x, y, dx, dy, r, owner, impactOnly = false, ignored = null, muzzle = false) {
    let first = null
    const minX = Math.min(x, x + dx),
      maxX = Math.max(x, x + dx),
      minY = Math.min(y, y + dy),
      maxY = Math.max(y, y + dy)
    for (const t of tanks) {
      if (!t.alive || (muzzle && t.id === owner) || ignored?.get(t.id) === (t.spawnSerial || 0)) continue
      const radius = t.r + r,
        padding = radius + 1e-7
      if (t.x < minX - padding || t.x > maxX + padding || t.y < minY - padding || t.y > maxY + padding)
        continue
      if (!impactOnly && (t.invulnerable > 0 || !canDamage(owner, t))) continue
      const hit = circleHit(x, y, dx, dy, t.x, t.y, radius)
      if (hit !== null && (!first || hit < first.at)) first = { at: hit, tank: t }
    }
    return first
  }
  // Outer-rim sweep shared by live Cannon physics, guidance, threat forecasts and
  // remote visuals. Adjacent wall tile seams cannot create spurious reflections.
  function rayBounds(x, y, dx, dy, r) {
    const min = WALL / 2 + r,
      maxX = W - min,
      maxY = H - min
    let best = null
    const consider = (at, nx, ny) => {
      if (at < -1e-7 || at > 1 + 1e-7) return
      at = clamp(at, 0, 1)
      if (!best || at < best.t - 1e-7) best = { t: at, nx, ny }
      else if (Math.abs(at - best.t) < 1e-7) {
        if (nx) best.nx = nx
        if (ny) best.ny = ny
      }
    }
    if (dx > 1e-9) consider((maxX - x) / dx, -1, 0)
    else if (dx < -1e-9) consider((min - x) / dx, 1, 0)
    if (dy > 1e-9) consider((maxY - y) / dy, 0, -1)
    else if (dy < -1e-9) consider((min - y) / dy, 0, 1)
    return best
  }
  function projectileWall(kind, x, y, dx, dy, r) {
    return kind === "cannon" ? rayBounds(x, y, dx, dy, r) : rayWalls(x, y, dx, dy, r)
  }
  function movementWall(ghost, x, y, dx, dy, r) {
    return ghost ? rayBounds(x, y, dx, dy, r) : rayWalls(x, y, dx, dy, r)
  }
  function clearTankAt(x, y, r) {
    const margin = WALL / 2 + r
    if (x < margin || x > W - margin || y < margin || y > H - margin) return false
    for (const w of nearbyWalls(x, y, 0, 0, r + 0.001))
      if (Math.hypot(x - clamp(x, w.x, w.x + w.w), y - clamp(y, w.y, w.y + w.h)) < r + 0.0001) return false
    return true
  }
  function finishGhost(t) {
    if (clearTankAt(t.x, t.y, t.r)) return
    let x = t.x,
      y = t.y,
      best = Infinity
    const margin = WALL / 2 + t.r + 0.01
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < cols; col++) {
        const xx = clamp(t.x, col * CELL + margin, (col + 1) * CELL - margin),
          yy = clamp(t.y, row * CELL + margin, (row + 1) * CELL - margin),
          d = (xx - t.x) ** 2 + (yy - t.y) ** 2
        if (d < best - 1e-8 && clearTankAt(xx, yy, t.r)) {
          x = xx
          y = yy
          best = d
        }
      }
    if (Number.isFinite(best)) {
      t.x = x
      t.y = y
    } else resolveWalls(t)
    if (t.ai) {
      t.ai.path = []
      t.ai.think = 0
      t.ai.recoverTime = 0
    }
  }
  function advanceGhost(t, dt) {
    const was = t.ghostTime > 0
    t.ghostTime = Math.max(0, (t.ghostTime || 0) - dt)
    if (was && t.ghostTime === 0) finishGhost(t)
  }
  function cannonGuide(t) {
    let x = t.x,
      y = t.y,
      ux = Math.cos(t.angle),
      uy = Math.sin(t.angle),
      left = 112
    const points = [{ x, y }]
    let target = null
    for (let segment = 0; segment < 32 && left > 1e-7; segment++) {
      const dx = ux * left,
        dy = uy * left,
        w = rayBounds(x, y, dx, dy, CANNON_RADIUS)
      let stop = w ? w.t : 1,
        hit = null
      for (const o of tanks) {
        if (!o.alive || o.invulnerable > 0 || !canDamage(t.id, o) || (segment === 0 && o.id === t.id))
          continue
        const at = circleHit(x, y, dx, dy, o.x, o.y, o.r + CANNON_RADIUS)
        if (at !== null && at < stop) {
          stop = at
          hit = o
        }
      }
      const len = left * stop
      x += ux * len
      y += uy * len
      left -= len
      points.push({ x, y })
      if (hit) {
        target = hit
        break
      }
      if (!w || left <= 1e-7) break
      if (w.nx) ux = -ux
      if (w.ny) uy = -uy
      const nudge = Math.min(0.001, left)
      x += ux * nudge
      y += uy * nudge
      left -= nudge
    }
    return { tank: target, points }
  }

  function moveTank(t, dx, dy, ghostExpired = false) {
    if (ghostExpired) finishGhost(t)
    if (t.ghostTime > 0) {
      t.x = clamp(t.x + dx, WALL / 2 + t.r, W - WALL / 2 - t.r)
      t.y = clamp(t.y + dy, WALL / 2 + t.r, H - WALL / 2 - t.r)
      return
    }
    t.x += dx
    resolveWalls(t)
    t.y += dy
    resolveWalls(t)
    t.x = clamp(t.x, WALL / 2 + t.r, W - WALL / 2 - t.r)
    t.y = clamp(t.y, WALL / 2 + t.r, H - WALL / 2 - t.r)
  }
  // Re-query after a push: it may bring a later wall into contact. Never revisit
  // an earlier wall within the same pass; this preserves the exhaustive algorithm.
  function resolveWalls(t) {
    const radius2 = t.r * t.r
    for (let pass = 0; pass < 2; pass++) {
      let pushed = false
      let candidates = nearbyWalls(t.x, t.y, 0, 0, t.r)
      for (let i = 0; i < candidates.length; i++) {
        const w = candidates[i]
        const qx = clamp(t.x, w.x, w.x + w.w),
          qy = clamp(t.y, w.y, w.y + w.h),
          dx = t.x - qx,
          dy = t.y - qy,
          ds = dx * dx + dy * dy
        if (ds >= radius2) continue
        const wi = candidates === walls ? i : wallIndex.order.get(w)
        pushed = true
        if (ds > 0.000001) {
          const d = Math.sqrt(ds),
            push = t.r - d + 0.002
          t.x += (dx / d) * push
          t.y += (dy / d) * push
        } else {
          const choices = [
            { v: t.x - w.x, dx: -1, dy: 0 },
            { v: w.x + w.w - t.x, dx: 1, dy: 0 },
            { v: t.y - w.y, dx: 0, dy: -1 },
            { v: w.y + w.h - t.y, dx: 0, dy: 1 },
          ]
          let choice = choices[0]
          for (let k = 1; k < 4; k++) if (choices[k].v < choice.v) choice = choices[k]
          t.x += choice.dx * (choice.v + t.r + 0.002)
          t.y += choice.dy * (choice.v + t.r + 0.002)
        }
        candidates = nearbyWalls(t.x, t.y, 0, 0, t.r)
        i = 0
        while (i < candidates.length && (candidates === walls ? i : wallIndex.order.get(candidates[i])) <= wi)
          i++
        i--
      }
      if (!pushed) return
    }
  }

  function burst(x, y, color, count = 13, speed = 85) {
    const webkitLite = WEBKIT_ENGINE && !combatPrefs.performance,
      room = (combatPrefs.performance ? 180 : webkitLite ? 300 : 450) - particles.length
    if (combatPrefs.performance) count = Math.ceil(count * 0.6)
    else if (webkitLite) count = Math.ceil(count * 0.8)
    for (let i = 0; i < Math.min(count, room); i++) {
      const a = rnd(0, TAU),
        s = rnd(speed * 0.15, speed),
        life = rnd(0.18, 0.55)
      particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        color,
        life,
        max: life,
        size: rnd(1.4, 3.7),
      })
    }
  }
  function addRing(x, y, color, max = 52) {
    rings.push({ x, y, color, life: 0.45, maxLife: 0.45, max })
    if (rings.length > 30) rings.shift()
  }
  function projectileSpec(power, boosted = false) {
    const base = { speed: 282, r: 3.5, life: 5.3, cooldown: 0.34, kind: "" }
    if (power === "rapid") {
      const speed = MACHINE_SPEED * (boosted ? 2 : 1)
      return {
        ...base,
        speed,
        r: MACHINE_RADIUS,
        life: ((W + H) * (boosted ? 2 : 1)) / (2 * speed),
        cooldown: 0,
        kind: "rapid",
      }
    }
    if (power === "scatter") return { ...base, speed: 282 * 3, life: 3.9, cooldown: 0.27, kind: "scatter" }
    if (power === "homing")
      return {
        speed: MISSILE_SPEED,
        r: 5,
        life: (W + H) / MISSILE_SPEED + 0.5,
        cooldown: 0.36,
        kind: "homing",
      }
    if (power === "grenade")
      return { speed: GRENADE_SPEED, r: 6, life: GRENADE_FUSE, cooldown: 0.8, kind: "grenade" }
    if (power === "cannon")
      return {
        speed: CANNON_SPEED,
        r: CANNON_RADIUS,
        life: CANNON_LIFETIME,
        cooldown: CANNON_COOLDOWN,
        kind: "cannon",
      }
    return base
  }
  function muzzleBlocked(t) {
    // Launch geometry resolves wall contact; pointing into cover never blocks fire.
    return false
  }
  function projectileLaunch(t, angle, r, muzzle) {
    const ux = Math.cos(angle),
      uy = Math.sin(angle),
      { x, y } = t
    if (!(t.ghostTime > 0) || t.power === "cannon")
      return { x, y, ux, uy, distance: 0, muzzle, bounced: false, valid: true }
    const margin = WALL / 2 + r
    return Net.wallLaunch(
      x,
      y,
      ux,
      uy,
      r,
      muzzle,
      nearbyWalls(x, y, 0, 0, r + 32),
      (x, y) => x >= margin && x <= W - margin && y >= margin && y <= H - margin,
    )
  }
  function muzzleProjectile(t, angle) {
    const spec = projectileSpec(t.power, t.starmanTime > 0)
    const muzzle = spec.kind === "cannon" ? Math.max(28, t.r + spec.r + 1) : 28
    const launch = projectileLaunch(t, angle, spec.r, muzzle),
      cs = launch.ux,
      sn = launch.uy,
      travel = launch.muzzle
    const b = {
      ...spec,
      owner: t.id,
      x: launch.x + cs * travel,
      y: launch.y + sn * travel,
      vx: cs * spec.speed,
      vy: sn * spec.speed,
      age: 0,
      color: t.color,
      bounces: launch.bounced ? 1 : 0,
      target: -1,
      trail: [],
      dead: !launch.valid,
    }
    if (!launch.valid) {
      b.x = t.x
      b.y = t.y
      return b
    }
    if (b.kind === "cannon") {
      b.launchX = launch.x
      b.launchY = launch.y
      b.launchTravel = travel
      const hit = projectileWall("cannon", launch.x, launch.y, cs * travel, sn * travel, b.r)
      if (hit) {
        b.x = launch.x + cs * travel * hit.t + hit.nx * 0.12
        b.y = launch.y + sn * travel * hit.t + hit.ny * 0.12
        if (hit.nx) b.vx = -b.vx
        if (hit.ny) b.vy = -b.vy
        b.bounces++
      }
      return b
    }
    const hit = projectileWall(b.kind, launch.x, launch.y, cs * travel, sn * travel, b.r),
      tank = tankHit(
        launch.x,
        launch.y,
        cs * travel,
        sn * travel,
        b.r,
        t.id,
        b.kind === "grenade",
        null,
        true,
      )
    const contact = tank && (!hit || tank.at <= hit.t)
    if (contact) {
      b.x = launch.x + cs * travel * tank.at
      b.y = launch.y + sn * travel * tank.at
      b.launchHit = tank.tank.id
    } else if (hit) {
      b.x = launch.x + cs * travel * hit.t + hit.nx * 0.12
      b.y = launch.y + sn * travel * hit.t + hit.ny * 0.12
      if (hit.nx) b.vx = -b.vx
      if (hit.ny) b.vy = -b.vy
      b.bounces++
    }
    const launchDistance =
      launch.distance +
      (contact ? travel * tank.at : hit ? travel * hit.t + Math.hypot(hit.nx, hit.ny) * 0.12 : travel)
    if (b.kind === "homing") b.rangeLeft = Math.max(0, W + H - launchDistance)
    else if (b.kind === "rapid")
      b.life = Math.max(0, (((W + H) / 2) * (t.starmanTime > 0 ? 2 : 1) - launchDistance) / spec.speed)
    if (b.kind === "homing" || b.kind === "grenade")
      b.seekDelay = launch.bounced || (!contact && hit) ? MISSILE_WALL_DELAY : 0
    return b
  }
  function shotSound(
    kind,
    local = true,
    clock = time,
    boosted = false,
    sourceTick = null,
    sourceEpoch = null,
  ) {
    if (kind === "rapid" || (boosted && kind !== "grenade")) {
      if (!Number.isFinite(clock)) return
      if (clock < machineToneClock) lastMachineTone = nextMachineTone = -Infinity
      machineToneClock = clock
      if (Number.isSafeInteger(sourceTick) && sourceTick >= 0) {
        if (sourceEpoch !== machineSourceEpoch) {
          machineSourceTick = machinePlayedTick = -Infinity
          machineSourceEpoch = sourceEpoch
        }
        if (sourceTick <= machineSourceTick) return
        machineSourceTick = sourceTick
        // Wire batches can turn a steady four-tick stream into 50/50/100ms arrivals.
        // Keep source cadence, coalescing bursts without discarding ordinary jitter.
        if (sourceTick - machinePlayedTick < 4 || clock - lastMachineTone < 0.065 / 2 - 1e-9) return
        machinePlayedTick = sourceTick
      } else if (clock + 1 / 60 + 1e-9 < nextMachineTone) return
      nextMachineTone = Math.max(clock, nextMachineTone) + 0.065
      lastMachineTone = clock
    }
    const recipe = SHOT_SOUNDS[kind] || SHOT_SOUNDS.regular
    let group = 0
    for (const layer of recipe) group += layer[local ? 3 : 4]
    for (const [freq, end, duration, near, far, type] of recipe)
      tone(freq, end, duration, local ? near : far, type, 0, group)
  }
  function dryFireSound() {
    shotSound("dryFire")
  }
  function fire(t) {
    const boosted = t.starmanTime > 0
    if (
      survivalBreak() ||
      !t.alive ||
      (t.spawnProtected && t.invulnerable > 0) ||
      (!boosted && t.cooldown > 1e-9)
    )
      return false
    if (t.power === "laser") return fireLaser(t)
    if (muzzleBlocked(t)) return false
    if (
      !boosted &&
      ((t.power === "cannon" && t.charges <= 0) || (t.power === "rapid" && !(t.machineRounds > 0)))
    )
      return false
    const fast = boosted || t.power === "rapid",
      tick = fast ? Math.floor((time + 1e-7) * 60) : 0
    if (fast && t.rapidTick === tick) return false
    const spread = t.power === "scatter" ? [-0.21, 0, 0.21] : [0]
    if ((!boosted || !t.power) && powerCapacity(t) - activeAmmo(t) < spread.length) return false
    const spec = projectileSpec(t.power, boosted)
    if (fast) t.rapidTick = tick
    t.cooldown = boosted ? 0 : spec.cooldown
    t.cooldownTotal = t.cooldown
    t.recoil = 1
    const flights = (fire.flights ||= new Net.ProjectileFlights())
    for (const offset of spread) {
      const angle = t.angle + offset,
        b = muzzleProjectile(t, angle)
      b.id = ++bulletId
      b.boosted = boosted && !!t.power
      b.spawnSerial = t.spawnSerial || 0
      b.ammoEpoch = Net.ammoEpoch(t)
      const cannonMuzzle =
        b.kind === "cannon" && b.launchTravel
          ? { x: b.x, y: b.y, vx: b.vx, vy: b.vy, bounces: b.bounces }
          : null
      if (cannonMuzzle) {
        b.x = b.launchX
        b.y = b.launchY
        b.vx = Math.cos(angle) * spec.speed
        b.vy = Math.sin(angle) * spec.speed
        b.bounces = 0
      }
      let visibleX = b.x,
        visibleY = b.y
      if (cannonMuzzle) {
        const dx = Math.cos(angle) * b.launchTravel,
          dy = Math.sin(angle) * b.launchTravel,
          hit = tankHit(b.x, b.y, dx, dy, b.r, t.id, false, null, true),
          wall = projectileWall("cannon", b.x, b.y, dx, dy, b.r)
        const visible = Math.min(1, hit?.at ?? 1, wall?.t ?? 1)
        visibleX = b.x + dx * visible
        visibleY = b.y + dy * visible
      }
      flights.begin(b, time / Net.STEP, visibleX, visibleY)
      if (cannonMuzzle) {
        advanceCannon(b, b.launchTravel / spec.speed, true)
        Object.assign(b, cannonMuzzle)
        delete b.launchTravel
        delete b.launchX
        delete b.launchY
      }
      if (b.launchHit !== undefined)
        projectileTankImpact(
          b,
          tanks.find((other) => other.id === b.launchHit),
        )
      else if (b.dead) impactEffect(b.x, b.y, b.color)
      if (!b.dead) bullets.push(b)
      if (!fast || spec.kind === "grenade" || tick % 4 === 0) {
        const tip = Math.min(27, 30 - barrelRetraction(t))
        burst(t.x + Math.cos(angle) * tip, t.y + Math.sin(angle) * tip, t.color, 3, 40)
      }
    }
    if (t.power) recycleStarmanProjectiles(bullets, t.id, boosted, Net.ammoEpoch(t))
    shotSound(spec.kind, t.human, undefined, boosted)
    if (boosted || !t.alive) return true
    if (spec.kind === "rapid" && --t.machineRounds === 0) Net.refillDepletedWeapon(t)
    if (["scatter", "homing", "grenade", "cannon"].includes(t.power)) {
      t.charges--
      if (t.charges <= 0) Net.refillDepletedWeapon(t)
    }
    return true
  }
  // Each tank is hit at most once. A reflected segment can hit the shooter.
  function laserTrace(t, angle = t.angle) {
    const launch = projectileLaunch(t, angle, LASER_RADIUS, 28)
    if (!launch.valid)
      return {
        x: t.x,
        y: t.y,
        endX: t.x,
        endY: t.y,
        points: [
          { x: t.x, y: t.y },
          { x: t.x, y: t.y },
        ],
        target: null,
        targets: [],
        bounces: 1,
      }
    let { x, y, ux, uy } = launch,
      remaining = 4 * (W + H) - launch.distance
    const points = [],
      targets = [],
      hit = new Set()
    let bounces = launch.bounced ? 1 : 0
    for (let segment = 0; segment < LASER_MAX_SEGMENTS && remaining > 1e-7; segment++) {
      const dx = ux * remaining,
        dy = uy * remaining,
        wall = rayWalls(x, y, dx, dy, LASER_RADIUS)
      let stop = wall ? wall.t : 1
      const segmentTargets = []
      for (const other of tanks) {
        if (
          !other.alive ||
          other.invulnerable > 0 ||
          !canDamage(t.id, other) ||
          hit.has(other.id) ||
          (segment === 0 && !launch.bounced && other.id === t.id)
        )
          continue
        const at = circleHit(x, y, dx, dy, other.x, other.y, other.r + LASER_RADIUS)
        if (at !== null && at < stop) segmentTargets.push({ target: other, at })
      }
      segmentTargets.sort((a, b) => a.at - b.at)
      for (const { target } of segmentTargets) {
        targets.push(target)
        hit.add(target.id)
      }
      const length = remaining * stop
      if (segment === 0) {
        const start = launch.bounced
          ? 0
          : Math.min(28, length, segmentTargets.length ? remaining * segmentTargets[0].at : Infinity)
        points.push({ x: x + ux * start, y: y + uy * start })
      }
      x += ux * length
      y += uy * length
      points.push({ x, y })
      remaining -= length
      if (!wall || remaining <= 1e-7) break
      if (wall.nx) ux = -ux
      if (wall.ny) uy = -uy
      bounces++
      const nudge = Math.min(0.001, remaining)
      x += ux * nudge
      y += uy * nudge
      remaining -= nudge
    }
    const start = points[0] || { x: t.x, y: t.y },
      end = points.at(-1) || start
    return {
      x: start.x,
      y: start.y,
      endX: end.x,
      endY: end.y,
      points,
      target: targets[0] || null,
      targets,
      bounces,
    }
  }
  function laserEffect(x, y, endX, endY, color = POWER.laser.color, path = null) {
    if (![x, y, endX, endY].every(Number.isFinite)) return
    const points = Array.isArray(path)
      ? path
          .slice(0, LASER_MAX_SEGMENTS + 1)
          .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
          .map((p) => ({ x: p.x, y: p.y }))
      : [
          { x, y },
          { x: endX, y: endY },
        ]
    if (points.length < 2) return
    traces.push({ x, y, endX, endY, points, color, life: 0.23, maxLife: 0.23 })
    if (traces.length > 32) traces.shift()
    for (let i = 1; i < Math.min(points.length - 1, 20); i++) burst(points[i].x, points[i].y, color, 2, 45)
    burst(endX, endY, color, 10, 95)
  }
  function fireLaser(t) {
    const boosted = t.starmanTime > 0,
      tick = boosted ? Math.floor((time + 1e-7) * 60) : 0
    if (
      !t.alive ||
      (t.spawnProtected && t.invulnerable > 0) ||
      t.power !== "laser" ||
      (boosted ? t.rapidTick === tick : t.cooldown > 1e-9 || t.charges <= 0) ||
      muzzleBlocked(t)
    )
      return false
    fire.flights ||= new Net.ProjectileFlights()
    if (boosted) t.rapidTick = tick
    const beam = laserTrace(t)
    t.cooldown = boosted ? 0 : LASER_COOLDOWN
    t.cooldownTotal = t.cooldown
    t.recoil = 1
    // Keep every hit check; sustained misses share Infinity's cosmetic cadence.
    if (!boosted || beam.target || time + 1e-9 >= (t.nextBoostEffect || 0)) {
      if (boosted) t.nextBoostEffect = time + 4 / 60
      laserEffect(beam.x, beam.y, beam.endX, beam.endY, POWER.laser.color, beam.points)
    }
    shotSound("laser", t.human, undefined, boosted)
    for (const target of beam.targets || [beam.target].filter(Boolean))
      hurt(target, { owner: t.id, kind: "laser" })
    if (!boosted && --t.charges <= 0) Net.refillDepletedWeapon(t)
    return true
  }
  function compactLife(list) {
    let write = 0
    for (let i = 0; i < list.length; i++) {
      const item = list[i]
      if (item.life > 0) list[write++] = item
    }
    list.length = write
    return list
  }
  function compactNotDead(list) {
    let write = 0
    for (let i = 0; i < list.length; i++) {
      const item = list[i]
      if (!item.dead) list[write++] = item
    }
    list.length = write
    return list
  }
  function updateTraces(dt) {
    for (const b of traces) b.life -= dt
    compactLife(traces)
  }
  function aimingGuide(t) {
    if (muzzleBlocked(t)) return { tank: null, points: [] }
    if (t.power === "cannon") return cannonGuide(t)
    if (t.power === "laser") {
      const beam = laserTrace(t)
      return { tank: beam.target, points: beam.points }
    }
    return shotPrediction(t, t.angle, 1, 112)
  }
  function drawAimingGuides() {
    if (!guideEnabled || ["menu", "matchOver", "onlineLobby"].includes(phase)) return
    const primary = controlledTank(),
      secondary = tanks.find((p) => p.id === secondaryID())
    for (const t of [primary, secondary]) {
      if (!t || !t.alive) continue
      const laser = t.power === "laser"
      if (t !== primary && !laser) continue
      const guide = aimingGuide(t)
      if (guide.points.length < 2) continue
      ctx.save()
      ctx.strokeStyle = paintColor(guideInk(t.color))
      ctx.globalAlpha = laser ? 0.48 : theme.guideAlpha
      ctx.setLineDash([3, 7])
      ctx.lineWidth = 1.3
      ctx.beginPath()
      // The laser trace already starts at the barrel or the first hit.
      const first = guide.points[0],
        next = guide.points[1],
        length = distance(first, next),
        skip = laser ? 0 : Math.min(28, length)
      ctx.moveTo(
        first.x + (next.x - first.x) * (length ? skip / length : 0),
        first.y + (next.y - first.y) * (length ? skip / length : 0),
      )
      for (let i = 1; i < guide.points.length; i++) ctx.lineTo(guide.points[i].x, guide.points[i].y)
      ctx.stroke()
      ctx.restore()
    }
  }

  function drawLasers() {
    ctx.save()
    ctx.lineCap = "round"
    ctx.lineJoin = "round"
    for (const b of traces) {
      const fade = clamp(b.life / b.maxLife, 0, 1)
      ctx.strokeStyle = paintColor(b.color)
      ctx.globalAlpha = fade * 0.2
      ctx.lineWidth = 14
      ctx.beginPath()
      ctx.moveTo(b.points[0].x, b.points[0].y)
      for (let i = 1; i < b.points.length; i++) ctx.lineTo(b.points[i].x, b.points[i].y)
      ctx.stroke()
      ctx.globalAlpha = fade
      ctx.lineWidth = 6
      ctx.stroke()
      ctx.strokeStyle = paintColor("#fff4ff")
      ctx.lineWidth = 2
      ctx.stroke()
    }
    ctx.restore()
  }
  function ownedGrenades(t) {
    const list = mode === "online" ? online.snapshots.at(-1)?.bullets || [] : bullets
    return list.filter(
      (b) => !b.dead && b.kind === "grenade" && b.owner === t.id && Net.ammoEpoch(b) === Net.grenadeEpoch(t),
    )
  }
  function detonateOwned(t) {
    if (!t.alive || (t.spawnProtected && t.invulnerable > 0)) return false
    const owned = ownedGrenades(t)
    for (const b of owned) detonate(b)
    if (owned.length) delete t.grenadeEpoch
    return owned.length > 0
  }
  function weaponControl(t, held, pressed) {
    if ((!held || pressed) && t.detonationHeld) t.detonationHeld = false
    if (!t.alive) return
    if (t.spawnProtected && t.invulnerable > 0) return
    t.fireBlocked = false
    t.fireHeld = held
    if (t.detonationHeld) return
    if (pressed) {
      if (detonateOwned(t)) {
        t.fireBlocked = held
        t.detonationHeld = held
        return
      }
    }
    if (
      pressed &&
      t.human &&
      phase === "playing" &&
      !survivalBreak() &&
      t.cooldown <= 1e-9 &&
      Net.ammoUnavailable(t, activeAmmo(t)) &&
      time - (t.dryFireAt ?? -Infinity) + 1e-9 >= Net.firePressInterval(t)
    ) {
      t.dryFireAt = time
      dryFireSound()
    }
    if (held || pressed) {
      const grenade = t.power === "grenade"
      if (fire(t) && grenade) t.fireBlocked = held
    }
  }

  function impactEffect(x, y, color, radius = 25) {
    burst(x, y, color, 10, 95)
    addRing(x, y, color, radius)
    tone(170, 95, 0.095, SOUND_LEVELS.impact, "sine")
  }
  function eventShake(x, y, amount) {
    if (reduceMotion) return
    const own = [controlledTank(), tanks.find((t) => t.id === secondaryID())].filter(Boolean)
    if (own.some((t) => distance(t, { x, y }) < 180)) shake = Math.max(shake, amount)
  }
  function blastEffect(x, y, color, radius = BLAST_RADIUS) {
    burst(x, y, POWER.grenade.color, 48, 240)
    burst(x, y, color, 18, 165)
    // Cache a wall-clipped flash polygon once, rather than recasting every frame.
    const outline = [],
      segments = combatPrefs.performance ? 28 : 48
    for (let i = 0; i < segments; i++) {
      const a = (TAU * i) / segments,
        dx = Math.cos(a) * radius,
        dy = Math.sin(a) * radius,
        w = rayWalls(x, y, dx, dy, 0),
        f = w ? w.t : 1
      outline.push({ x: dx * f, y: dy * f })
    }
    rings.push({ x, y, color: POWER.grenade.color, life: 0.45, maxLife: 0.45, max: radius, outline })
    if (rings.length > 30) rings.shift()
    grenadeBoom()
    eventShake(x, y, 0.08)
  }
  function detonate(b) {
    if (b.dead) return
    if (mode !== "online")
      fire.flights?.terminal(b, time / Net.STEP, Math.max(0, COLORS.indexOf(b.color)), performance.now())
    b.dead = true
    const present = () => blastEffect(b.x, b.y, b.color)
    if (fire.flights?.pending(b.id)) fire.flights.defer(b.id, present)
    else present()
    for (const t of tanks) {
      if (
        t.alive &&
        canDamage(b.owner, t) &&
        distance(b, t) <= BLAST_RADIUS + t.r &&
        !rayWalls(b.x, b.y, t.x - b.x, t.y - b.y, 0)
      )
        hurt(t, b)
    }
  }
  // Match Go's forward seeker, finite turn rate, and lock/rebound cooldowns.
  function steerMissile(b, dt, candidates = tanks) {
    b.seekDelay = Math.max(0, (b.seekDelay || 0) - dt)
    if (b.age < 0.1 || b.seekDelay > 0) return
    const owner = tanks.find((o) => o.id === b.owner) || { id: b.owner, team: 0 }
    const visible = (t) => {
      if (!t || t.id === b.owner || !t.alive || t.invulnerable > 0 || !isEnemy(owner, t)) return false
      const rx = t.x - b.x,
        ry = t.y - b.y,
        d = Math.hypot(rx, ry)
      if (
        d > CELL * 10 ||
        (d > 1e-8 && rx * b.vx + ry * b.vy < MISSILE_VIEW_COS * d * Math.hypot(b.vx, b.vy))
      )
        return false
      return !rayWalls(b.x, b.y, rx, ry, b.r)
    }
    let target = null
    if (b.target >= 0) {
      target = candidates.find((t) => t.id === b.target && visible(t))
      if (!target) {
        b.target = -1
        b.seekDelay = MISSILE_LOCK_DELAY
        return
      }
    }
    if (!target) {
      let best = Infinity
      for (const t of candidates) {
        if (!visible(t)) continue
        const d = distance(b, t)
        if (d < best) {
          best = d
          target = t
        }
      }
    }
    b.target = target ? target.id : -1
    if (!target) return
    const turn = MISSILE_TURN * dt
    let angle = Math.atan2(b.vy, b.vx)
    angle += clamp(angleDelta(angle, Math.atan2(target.y - b.y, target.x - b.x)), -turn, turn)
    const speed = b.kind === "grenade" ? Math.hypot(b.vx, b.vy) : MISSILE_SPEED
    b.vx = Math.cos(angle) * speed
    b.vy = Math.sin(angle) * speed
  }
  function guideGrenade(b, dt, lifeBefore) {
    steerMissile(b, dt)
    const drag = grenadeDragFactor(lifeBefore, b.life)
    b.vx *= drag
    b.vy *= drag
  }
  // Subtract actual path length, including tiny collision-separation movements.
  function spendMissileRange(b, length) {
    if (b.kind === "homing") b.rangeLeft = Math.max(0, (b.rangeLeft ?? W + H) - length)
  }
  function missileWallNudge(b, wall) {
    const normal = Math.hypot(wall.nx, wall.ny),
      nudge = b.kind === "homing" ? Math.min(0.08, Math.max(0, b.rangeLeft) / Math.max(1, normal)) : 0.08
    b.x += wall.nx * nudge
    b.y += wall.ny * nudge
    spendMissileRange(b, nudge * normal)
    if (wall.nx) b.vx = -b.vx
    if (wall.ny) b.vy = -b.vy
    b.bounces = (b.bounces || 0) + 1
    if (b.kind === "homing" || b.kind === "grenade") {
      b.target = -1
      b.seekDelay = MISSILE_WALL_DELAY
    }
  }
  // Approximate grenade flight against the current arena for AI planning.
  function grenadeForecast(source, seconds = source.life) {
    const b = { ...source }
    if (b.dead || b.launchHit !== undefined) {
      b.life = 0
      return b
    }
    let left = Math.max(0, Math.min(seconds, b.life))
    while (left > 1e-6) {
      const dt = Math.min(1 / 60, left),
        lifeBefore = b.life
      b.life = Math.max(0, b.life - dt)
      b.age = (b.age || 0) + dt
      guideGrenade(b, dt, lifeBefore)
      let rest = dt
      for (let i = 0; i < 4 && rest > 1e-5; i++) {
        const dx = b.vx * rest,
          dy = b.vy * rest,
          w = rayWalls(b.x, b.y, dx, dy, b.r)
        if (!w) {
          b.x += dx
          b.y += dy
          break
        }
        b.x += dx * w.t
        b.y += dy * w.t
        missileWallNudge(b, w)
        rest *= 1 - w.t
      }
      left -= dt
    }
    return b
  }
  function grantPower(t, type, duration = powerEffectDuration(), starDuration) {
    if (!POWER[type]) return
    if (type === "shield") {
      t.shieldCharges = Math.min(5, shieldCount(t) + 1)
      t.shield = duration
    } else if (type === "speed") {
      t.speedStacks = Math.min(MAX_SPEED_STACKS, speedCount(t) + 1)
      t.speedTime = duration
    } else if (type === "ghost") t.ghostTime = duration
    else if (type === "starman") {
      starDuration ??= starmanDuration()
      t.starmanTime = starDuration
      t.invulnerable = Math.max(t.invulnerable || 0, starDuration)
      t.ghostTime = Math.max(t.ghostTime || 0, starDuration)
      t.cooldown = 0
      t.cooldownTotal = 0
      t.spawnProtected = false
    } else {
      t.power = type
      t.powerTime = duration
      Net.refillAmmo(t)
    }
  }
  function pickupMessage(type) {
    const duration = powerEffectDuration()
    return type === "starman"
      ? "无敌星，无敌并穿墙， " + starmanDuration() + "s"
      : type === "ghost"
        ? "穿墙，剩余 " + duration + " 秒"
        : type === "cannon"
          ? "加农炮，在外墙反弹，4 倍尺寸和速度"
          : type === "laser"
            ? "激光，可反弹，远距离弹道指引"
            : type === "homing"
              ? "追踪导弹，可反弹，射程为半个迷宫周长"
              : type === "grenade"
                ? "手雷，自动追踪，再按开火键引爆，10 秒引信"
                : type === "speed"
                  ? "高速，增加 1 层， " + duration + " 秒"
                  : type === "rapid"
                    ? "机枪，可开火 3 秒， " + duration + "秒内可用"
                    : POWER[type].name + ", " + duration + " 秒"
  }
  function localPilotIndex(id) {
    if (id === localPlayerID()) return 0
    const second = secondaryID()
    return second !== undefined && id === second ? 1 : -1
  }
  function setPilotFeedback(index, text, duration = 2.5) {
    if (index < 0 || index > 1) return
    pilotFeedback[index].text = text
    pilotFeedback[index].until = performance.now() + duration * 1000
  }
  function showStartingControls() {
    if (!isSpectating() && !touchUI) setPilotFeedback(0, "CONTROLS, " + controlSummary(0, false), 3)
    if (secondaryID() !== undefined) setPilotFeedback(1, "CONTROLS, " + controlSummary(1, false), 3)
    updateHUD(true)
  }
  function hurt(t, b) {
    if (
      !t.alive ||
      (t.invulnerable > 0 && !(b.kind === "starman" && (t.spawnProtected || t.starmanTime > 0))) ||
      !canDamage(b.owner, t)
    )
      return false
    const flights =
      typeof Net !== "undefined" && typeof fire !== "undefined"
        ? (fire.flights ||= new Net.ProjectileFlights())
        : null
    const contact = flights?.recordContact(
        b,
        t,
        time / (1 / 60),
        typeof performance === "undefined" ? 0 : performance.now(),
      ),
      effectX = t.x,
      effectY = t.y,
      effectColor = t.color
    if (t.shield > 0 && b.kind !== "starman") {
      t.shieldCharges = shieldCount(t) - 1
      if (!t.shieldCharges) t.shield = 0
      t.invulnerable = 0.35
      t.spawnProtected = false
      const present = () => {
        burst(effectX, effectY, POWER.shield.color, 20, 125)
        addRing(effectX, effectY, POWER.shield.color, 58)
        shieldSound()
      }
      if (contact !== undefined) flights.deferContact(contact, present)
      else present()
      if (t.id === 0) toast("护盾挡下攻击", 1.7)
      return false
    }
    recordLocalDeath(t, b.owner)
    const owner = tanks.find((p) => p.id === b.owner)
    t.killedBy = owner?.name || "未知坦克"
    t.killedByColor = owner?.color || b.color || ""
    t.alive = false
    delete t.grenadeEpoch
    if (objectiveMode()) {
      t.respawnTime = suddenDeath() ? 0 : currentRules().respawnSeconds
      dropLocalFlags(t.id)
    }
    t.vx = t.vy = 0
    const present = () => {
      burst(effectX, effectY, effectColor, 34, 190)
      burst(effectX, effectY, "#f7ecbb", 16, 130)
      addRing(effectX, effectY, effectColor, 70)
      shake = reduceMotion ? 0 : 0.18
      boom()
    }
    if (contact !== undefined) flights.deferContact(contact, present)
    else present()
    addLog(b.owner === t.id ? t.name + " 被自己的武器击毁。" : t.killedBy + " eliminated " + t.name + ".")
    if (t.id === 0 && mode === "solo" && touchUI && navigator.vibrate) navigator.vibrate(35)
    updateHUD(true)
    return true
  }
  function projectileTankImpact(b, target) {
    if (b.kind === "cannon") {
      ;(b.hitTanks ||= new Map()).set(target.id, target.spawnSerial || 0)
      const impact = { ...b, id: 0 }
      hurt(target, impact)
      impactEffect(b.x, b.y, b.color, 32)
      return
    }
    if (mode !== "online")
      fire.flights?.terminal(b, time / Net.STEP, Math.max(0, COLORS.indexOf(b.color)), performance.now())
    if (b.kind === "grenade") detonate(b)
    else {
      b.dead = true
      if (b.kind === "homing" || b.kind === "cannon") {
        const present = () => impactEffect(b.x, b.y, b.color, b.kind === "cannon" ? 32 : 25)
        if (fire.flights?.pending(b.id)) fire.flights.defer(b.id, present)
        else present()
      }
      hurt(target, b)
    }
  }
  function advanceCannon(b, remaining, muzzle = false) {
    for (let step = 0; step < 4 && remaining > 0.00001; step++) {
      const dx = b.vx * remaining,
        dy = b.vy * remaining,
        wall = projectileWall("cannon", b.x, b.y, dx, dy, b.r),
        limit = wall?.t ?? 1
      const startX = b.x,
        startY = b.y
      for (;;) {
        const hit = tankHit(startX, startY, dx, dy, b.r, b.owner, false, b.hitTanks, muzzle)
        if (!hit || hit.at > limit) break
        b.x = startX + dx * hit.at
        b.y = startY + dy * hit.at
        projectileTankImpact(b, hit.tank)
      }
      b.x = startX + dx * limit
      b.y = startY + dy * limit
      if (!wall) return
      fire.flights?.vertex(b, time / Net.STEP)
      missileWallNudge(b, wall)
      remaining *= 1 - limit
      ricochetSound()
      if (muzzle) return
      if (b.bounces > 22) {
        b.dead = true
        return
      }
    }
  }
  function updateBullets(dt) {
    for (const b of bullets) {
      if (b.dead) continue
      if (b.kind === "homing") b.rangeLeft ??= W + H
      const span = Math.min(
          dt,
          Math.max(0, b.life),
          b.kind === "homing" ? b.rangeLeft / MISSILE_SPEED : Infinity,
        ),
        lifeBefore = b.life
      b.age += span
      b.life -= span
      if (b.kind === "homing") steerMissile(b, span)
      else if (b.kind === "grenade") guideGrenade(b, span, lifeBefore)
      if (b.kind !== "rapid") {
        b.trail.push({ x: b.x, y: b.y })
        if (b.trail.length > 11) b.trail.shift()
      }
      let remaining = span
      if (b.kind === "cannon") {
        advanceCannon(b, remaining)
        remaining = 0
      }
      for (let step = 0; step < 4 && remaining > 0.00001 && !b.dead; step++) {
        if (b.kind === "homing") remaining = Math.min(remaining, Math.max(0, b.rangeLeft) / MISSILE_SPEED)
        const dx = b.vx * remaining,
          dy = b.vy * remaining,
          wall = projectileWall(b.kind, b.x, b.y, dx, dy, b.r),
          tank = tankHit(b.x, b.y, dx, dy, b.r, b.owner, b.kind === "grenade")
        if (tank && (!wall || tank.at <= wall.t)) {
          spendMissileRange(b, Math.hypot(dx, dy) * tank.at)
          b.x += dx * tank.at
          b.y += dy * tank.at
          projectileTankImpact(b, tank.tank)
          break
        }
        if (wall) {
          b.x += dx * wall.t
          b.y += dy * wall.t
          spendMissileRange(b, Math.hypot(dx, dy) * wall.t)
          fire.flights?.vertex(b, time / Net.STEP)
          missileWallNudge(b, wall)
          remaining *= 1 - wall.t
          burst(b.x, b.y, b.color, 2, 36)
          ricochetSound()
          if (
            (b.kind !== "homing" && b.kind !== "rapid" && b.kind !== "grenade" && b.bounces > 22) ||
            b.bounces > 128
          ) {
            if (b.kind === "grenade") detonate(b)
            else b.dead = true
          }
        } else {
          b.x += dx
          b.y += dy
          spendMissileRange(b, Math.hypot(dx, dy))
          remaining = 0
        }
      }
      if (!b.dead && (b.life <= 1e-9 || (b.kind === "homing" && b.rangeLeft <= 1e-7))) {
        if (b.kind === "grenade") detonate(b)
        else {
          b.dead = true
          if (b.kind === "homing") impactEffect(b.x, b.y, b.color, 20)
          else burst(b.x, b.y, b.color, 3, 25)
        }
      }
      if (b.x < -15 || b.x > W + 15 || b.y < -15 || b.y > H + 15) b.dead = true
      if (b.dead)
        fire.flights?.terminal(b, time / Net.STEP, Math.max(0, COLORS.indexOf(b.color)), performance.now())
    }
    compactNotDead(bullets)
  }
  // The short aiming guide uses the equipped projectile's radius and contact rules.
  function shotPrediction(t, angle, maxBounces = 1, maxLength = CELL * 7) {
    const { kind, r } = projectileSpec(t.power, t.starmanTime > 0),
      launch = projectileLaunch(t, angle, r, 0)
    if (!launch.valid) return { tank: null, points: [] }
    let { x, y, ux, uy } = launch,
      remaining = maxLength - launch.distance
    const points = [{ x, y }]
    for (let bounce = launch.bounced ? 1 : 0; bounce <= maxBounces; bounce++) {
      const dx = ux * remaining,
        dy = uy * remaining,
        wall = projectileWall(kind, x, y, dx, dy, r)
      const hit = tankHit(x, y, dx, dy, r, t.id, kind === "grenade", null, bounce === 0)
      if (hit && (!wall || hit.at <= wall.t)) {
        points.push({ x: x + dx * hit.at, y: y + dy * hit.at })
        return { tank: hit.tank, points }
      }
      const fraction = wall?.t ?? 1
      x += dx * fraction
      y += dy * fraction
      points.push({ x, y })
      remaining *= 1 - fraction
      if (!wall || remaining < 1) break
      if (wall.nx) ux = -ux
      if (wall.ny) uy = -uy
      x += wall.nx * 0.12
      y += wall.ny * 0.12
    }
    return { tank: null, points }
  }

  function humanControl(t, dt, moveOnly = false, controls) {
    const p1 = mode === "room" ? t.localIndex !== 1 : t.id === 0,
      mouse = (p1 ? 0 : 1) === (hardwareUsesP2() ? 1 : 0),
      n = Net.movementStacks(t),
      speedScale = 1 + BOOST_SPEED_PER_STACK * n,
      turnScale = 1 + BOOST_TURN_PER_STACK * n
    if (!controls && p1 && directAim.active) controls = localMovementInput(t)
    t.angle = Net.bodyHeading(t)
    const forward = controls ? controls.forward : heldAction(p1 ? 0 : 1, "forward")
    const reverse = controls ? controls.reverse : heldAction(p1 ? 0 : 1, "reverse")
    const left = controls ? controls.left : heldAction(p1 ? 0 : 1, "left")
    const right = controls ? controls.right : heldAction(p1 ? 0 : 1, "right")
    let throttle = (forward ? 1 : 0) - (reverse ? 0.72 : 0)
    const snap = controls ? controls.snapAim && controls.aimOnly : p1 && directAim.active
    const magnitude = controls ? Math.hypot(controls.stickX, controls.stickY) : stick.mag
    const joystick = controls ? magnitude > 0.1 && !controls.aimOnly : p1 && !snap && stick.mag > 0.1
    const desired = controls
      ? magnitude > 0.1
        ? Math.atan2(controls.stickY, controls.stickX)
        : null
      : snap
        ? directAim.angle
        : joystick
          ? Math.atan2(stick.y, stick.x)
          : null
    if (desired !== null) {
      const diff = angleDelta(t.angle, desired)
      t.angle += snap
        ? diff
        : Net.steeringTurn(
            diff,
            magnitude,
            joystick && (controls ? controls.touchAim : stick.assisted),
            turnScale * dt,
          )
      if (snap) throttle = 0
      if (joystick) throttle = magnitude * Math.max(0, Math.cos(diff))
    } else t.angle += ((right ? 1 : 0) - (left ? 1 : 0)) * 3.65 * turnScale * dt
    const speed = 128 * speedScale
    moveTank(t, Math.cos(t.angle) * speed * throttle * dt, Math.sin(t.angle) * speed * throttle * dt)
    if (!controls && mouse && (!p1 || stick.mag <= 0.1)) {
      const aim = mouseAimHeading(t)
      if (aim !== null) controls = Net.fireAimInput(Math.cos(aim), Math.sin(aim))
    }
    Net.applyTurretAim(t, controls || {})
    if (moveOnly) return
    const held = p1 ? primaryFireHeld() : secondaryFireHeld()
    const pressed = firePresses.delete(t.id) || (mouse && mouseAim.firePressed)
    if (mouse) mouseAim.firePressed = false
    weaponControl(t, held, !!pressed)
  }
  // Bots share a team: the sole human is their only target, never another bot.
  // Planning is throttled; steering still runs at the fixed physics rate.
  function targetMotion(enemy, lead = 1) {
    const vx = enemy.vx * lead,
      vy = enemy.vy * lead,
      horizon = 2.5
    const obstruction = rayWalls(enemy.x, enemy.y, vx * horizon, vy * horizon, enemy.r + 0.5)
    const stop = obstruction ? Math.max(0, obstruction.t * horizon - 0.01) : horizon
    return { at: (s) => ({ x: enemy.x + vx * Math.min(s, stop), y: enemy.y + vy * Math.min(s, stop) }), stop }
  }
  function leadPoint(t, enemy, d, travel = null) {
    const speed = projectileSpec(t.power, t.starmanTime > 0).speed,
      motion = targetMotion(enemy, d.lead)
    let seconds = travel === null ? Math.max(0, distance(t, enemy) - 28) / speed : travel
    let point = motion.at(seconds)
    for (let i = 0; i < 3 && travel === null; i++) {
      seconds = Math.max(0, distance(t, point) - 28) / speed
      point = motion.at(seconds)
    }
    return point
  }
  // Verify the real muzzle position and wall faces, not an infinitely thin maze line.
  // The target moves during bullet flight. A shot is accepted only for this human.
  function evaluateBotShot(t, angle, enemy, d, maxBounces = 1) {
    if (!enemy || !enemy.alive || !isEnemy(t, enemy)) return null
    if (t.power === "laser") {
      const beam = laserTrace(t, angle)
      return beam.targets.some((target) => target.id === enemy.id) &&
        beam.targets.every((target) => isEnemy(t, target))
        ? { angle, target: enemy.id, flight: 0, bounces: beam.bounces }
        : null
    }
    if (!botShotIsSafe(t, enemy, angle)) return null
    if (t.power === "homing") {
      const b = muzzleProjectile(t, angle),
        direct = Math.atan2(enemy.y - t.y, enemy.x - t.x)
      return !b.bounces &&
        distance(t, enemy) < CELL * 6 &&
        Math.abs(angleDelta(angle, direct)) < 0.4 &&
        !rayWalls(t.x, t.y, enemy.x - t.x, enemy.y - t.y, b.r)
        ? { angle, target: enemy.id, flight: distance(t, enemy) / MISSILE_SPEED, bounces: 0 }
        : null
    }
    if (t.power === "grenade") {
      // An early detonation is an option; don't aim only at the five-second endpoint.
      for (const flight of [0.4, 0.8, 1.3, 2, 3.5, GRENADE_FUSE]) {
        const b = grenadeForecast(muzzleProjectile(t, angle), flight),
          p = targetMotion(enemy, d.lead).at(flight)
        if (distance(b, p) < BLAST_RADIUS + enemy.r - 5 && !rayWalls(b.x, b.y, p.x - b.x, p.y - b.y, 0))
          return { angle, target: enemy.id, flight, bounces: b.bounces }
      }
      return null
    }
    const spec = projectileSpec(t.power, t.starmanTime > 0),
      speed = spec.speed,
      r = spec.r,
      piercing = t.power === "cannon"
    if (piercing) maxBounces = 22
    const launch = piercing ? Math.max(28, t.r + spec.r + 1) : 28
    let ux = Math.cos(angle),
      uy = Math.sin(angle),
      x = t.x + ux * launch,
      y = t.y + uy * launch
    let remaining = piercing
        ? speed * spec.life
        : t.power === "rapid"
          ? ((W + H) / 2) * (t.starmanTime > 0 ? 2 : 1)
          : CELL * 7,
      elapsed = 0,
      bounces = 0
    const muzzle = projectileWall(t.power, t.x, t.y, ux * launch, uy * launch, r)
    if (muzzle) {
      x = t.x + ux * launch * muzzle.t + muzzle.nx * 0.12
      y = t.y + uy * launch * muzzle.t + muzzle.ny * 0.12
      if (muzzle.nx) ux = -ux
      if (muzzle.ny) uy = -uy
      bounces++
    }
    const motion = targetMotion(enemy, d.lead)
    for (let part = 0; part < (piercing ? 24 : 3) && bounces <= maxBounces && remaining > 1; part++) {
      const w = projectileWall(t.power, x, y, ux * remaining, uy * remaining, r),
        length = remaining * (w ? w.t : 1),
        duration = length / speed
      // Split where predicted motion stops against a wall, so collision timing stays consistent.
      const cuts = [0]
      if (motion.stop > elapsed && motion.stop < elapsed + duration) cuts.push(motion.stop - elapsed)
      cuts.push(duration)
      for (let i = 1; i < cuts.length; i++) {
        const start = cuts[i - 1],
          span = cuts[i] - start,
          p = motion.at(elapsed + start),
          q = motion.at(elapsed + cuts[i])
        const at = circleHit(
          x + ux * speed * start - p.x,
          y + uy * speed * start - p.y,
          ux * speed * span - (q.x - p.x),
          uy * speed * span - (q.y - p.y),
          0,
          0,
          enemy.r + r - 1.2,
        )
        if (at !== null) return { angle, target: enemy.id, flight: elapsed + start + span * at, bounces }
      }
      if (!w) break
      x += ux * length + w.nx * 0.12
      y += uy * length + w.ny * 0.12
      elapsed += duration
      remaining -= length
      if (w.nx) ux = -ux
      if (w.ny) uy = -uy
      bounces++
    }
    return null
  }
  function findBankAim(t, enemy, d = DIFFICULTY[difficulty]) {
    const nearby = walls
      .filter(
        (w) => Math.hypot(clamp(t.x, w.x, w.x + w.w) - t.x, clamp(t.y, w.y, w.y + w.h) - t.y) < CELL * 3,
      )
      .sort((a, b) => Math.hypot(a.x - t.x, a.y - t.y) - Math.hypot(b.x - t.x, b.y - t.y))
      .slice(0, 24)
    let best = null
    for (const w of nearby) {
      // The bullet reflects at an expanded rectangle face (including its own radius).
      const r = t.power === "laser" ? LASER_RADIUS : 3.5,
        face = w.axis === "v" ? (t.x < w.x ? w.x - r : w.x + w.w + r) : t.y < w.y ? w.y - r : w.y + w.h + r
      let p = { x: enemy.x, y: enemy.y },
        a = 0
      for (let i = 0; i < 3; i++) {
        const mirror = w.axis === "v" ? { x: 2 * face - p.x, y: p.y } : { x: p.x, y: 2 * face - p.y }
        a = Math.atan2(mirror.y - t.y, mirror.x - t.x)
        p =
          t.power === "laser"
            ? { x: enemy.x, y: enemy.y }
            : leadPoint(
                t,
                enemy,
                d,
                Math.max(0, distance(t, mirror) - 28) / projectileSpec(t.power, t.starmanTime > 0).speed,
              )
      }
      const result = evaluateBotShot(t, a, enemy, d, 1)
      if (result && result.bounces > 0) {
        const cost = result.flight + Math.abs(angleDelta(t.angle, a)) * 0.18
        if (!best || cost < best.cost) best = { angle: a, cost }
      }
    }
    return best ? best.angle : null
  }
  function chooseBotAim(t, enemy, d) {
    if (t.power === "laser") {
      const direct = Math.atan2(enemy.y - t.y, enemy.x - t.x)
      if (evaluateBotShot(t, direct, enemy, d, 0)) return direct + rnd(-d.aim, d.aim)
      if (d.bank && t.ai.bankClock <= 0) {
        t.ai.bankClock = 0.65
        t.ai.bankAim = findBankAim(t, enemy, d)
      }
      return d.bank && t.ai.bankAim !== null && evaluateBotShot(t, t.ai.bankAim, enemy, d, 1)
        ? t.ai.bankAim
        : null
    }
    const a = t.ai,
      p = leadPoint(t, enemy, d, t.power === "grenade" ? GRENADE_FUSE : null),
      direct = Math.atan2(p.y - t.y, p.x - t.x)
    const options = [direct, Math.atan2(enemy.y - t.y, enemy.x - t.x)]
    if (a.aim !== null) options.push(a.aim)
    if (t.power === "grenade") options.push(direct - 0.25, direct + 0.25)
    if (!["homing", "grenade", "cannon"].includes(t.power) && d.bank && a.bankClock <= 0) {
      a.bankClock = (t.difficulty || difficulty) === "hard" ? 0.42 : 0.65
      a.bankAim = findBankAim(t, enemy, d)
    }
    if (!["homing", "grenade", "cannon"].includes(t.power) && d.bank && a.bankAim !== null)
      options.push(a.bankAim)
    let best = null
    for (const angle of options) {
      const result = evaluateBotShot(t, angle, enemy, d, d.bank ? 1 : 0)
      if (!result) continue
      const cost = result.flight + result.bounces * 0.28 + Math.abs(angleDelta(t.angle, angle)) * 0.2
      if (!best || cost < best.cost) best = { angle, cost }
    }
    if (!best) return null
    return best.angle + rnd(-d.aim, d.aim)
  }
  // Weighted A*: allies reserve their route, encouraging a second approach when
  // the maze offers one. Only the player's position is a goal; no pickup detours.
  function planBotPath(t, enemy) {
    const from = cellAt(t.x, t.y),
      goal = cellAt(enemy.x, enemy.y),
      a = pathScratch(t.ai)
    if (from === goal) {
      a.pathScratch.length = 0
      return a.pathScratch
    }
    const ally = tanks.find((o) => o.alive && o.id !== t.id && !isEnemy(t, o)),
      allyCell = ally ? cellAt(ally.x, ally.y) : -1
    const reserved = a.pathReserved,
      danger = a.pathDanger,
      cost = a.pathCost,
      prev = a.pathPrev,
      closed = a.pathClosed,
      open = a.pathOpen
    reserved.fill(0)
    danger.fill(0)
    cost.fill(Infinity)
    prev.fill(-1)
    closed.fill(0)
    open.length = 0
    if (ally)
      for (const cell of ally.ai?.path || []) if (cell >= 0 && cell < reserved.length) reserved[cell] = 1
    for (const b of bullets) {
      if (!b.dead && canDamage(b.owner, t)) {
        danger[cellAt(b.x, b.y)] = 1
        const hit = projectileWall(b.kind, b.x, b.y, b.vx * 0.42, b.vy * 0.42, b.r),
          f = hit ? hit.t : 1
        danger[cellAt(b.x + b.vx * 0.42 * f, b.y + b.vy * 0.42 * f)] = 1
      }
    }
    cost[from] = 0
    open.push(from)
    const heuristic = (i) =>
      Math.abs((i % cols) - (goal % cols)) + Math.abs(Math.floor(i / cols) - Math.floor(goal / cols))
    while (open.length) {
      let chosen = 0
      for (let k = 1; k < open.length; k++)
        if (cost[open[k]] + heuristic(open[k]) < cost[open[chosen]] + heuristic(open[chosen])) chosen = k
      const at = open[chosen]
      for (let k = chosen + 1; k < open.length; k++) open[k - 1] = open[k]
      open.length--
      if (closed[at]) continue
      if (at === goal) break
      closed[at] = 1
      for (const next of grid[at].neighbors) {
        const teamPenalty = ally && next !== goal && reserved[next] ? (t.id > ally.id ? 1.65 : 0.32) : 0
        const nextCost =
          cost[at] +
          1 +
          teamPenalty +
          (danger[next] ? 1.8 : 0) +
          (ally && allyCell === next ? 0.8 : 0)
        if (nextCost >= cost[next]) continue
        cost[next] = nextCost
        prev[next] = at
        open.push(next)
      }
    }
    if (prev[goal] < 0) return bfs(from, goal, a)
    return tracePath(from, goal, prev, a)
  }
  // Interaction goals need a precise approach; the enemy stand-off distance is
  // deliberately larger than pickup, flag and hill contact radii.
  function routeControl(t, enemy, precise = false) {
    const a = t.ai
    while (a.path.length && distance(t, center(a.path[0])) < 10) a.path.shift()
    if (precise && !rayWalls(t.x, t.y, enemy.x - t.x, enemy.y - t.y, t.r + 1)) a.path.length = 0
    if (!a.path.length && !precise)
      return {
        angle: Math.atan2(enemy.y - t.y, enemy.x - t.x),
        drive: distance(t, enemy) > CELL * 0.9 ? 0.8 : 0,
      }
    let point = a.path.length ? center(a.path[0]) : enemy,
      skip = 0
    // Commit skipped waypoints so the next think cannot steer back to one.
    for (let i = 1; i < Math.min(a.path.length, 4); i++) {
      const next = center(a.path[i])
      if (rayWalls(t.x, t.y, next.x - t.x, next.y - t.y, t.r + 2)) break
      point = next
      skip = i
    }
    if (skip) a.path.splice(0, skip)
    const here = center(cellAt(t.x, t.y))
    if (rayWalls(t.x, t.y, point.x - t.x, point.y - t.y, t.r + 1) && distance(t, here) > 5) point = here
    let angle = Math.atan2(point.y - t.y, point.x - t.x),
      drive = precise && distance(t, enemy) < 10 ? 0 : 1
    const ally = tanks.find((o) => o.alive && o.id !== t.id && !isEnemy(t, o) && distance(t, o) < CELL * 0.95)
    // Let allies converge on an interaction point instead of continually shifting
    // the final approach sideways. Wall and projectile avoidance still apply.
    if (ally && !(precise && distance(t, enemy) < CELL)) {
      const parallel = Math.cos(angleDelta(t.angle, ally.angle)) > 0.25
      const side = parallel ? (t.id < ally.id ? 1 : -1) : 1
      const shifted = { x: point.x - Math.sin(angle) * 18 * side, y: point.y + Math.cos(angle) * 18 * side }
      if (!rayWalls(t.x, t.y, shifted.x - t.x, shifted.y - t.y, t.r + 0.6))
        angle = Math.atan2(shifted.y - t.y, shifted.x - t.x)
      else if (
        distance(t, ally) < t.r * 2 + 8 &&
        Math.cos(Math.atan2(ally.y - t.y, ally.x - t.x) - angle) > 0.7
      )
        drive = 0.15
    }
    return { angle, drive }
  }
  function botHoldingHill(t) {
    const o = localObjectives
    return (
      o?.mode === "koth" &&
      !o.suddenDeath &&
      distance(t, { x: o.hillX, y: o.hillY }) < o.radius - 3 &&
      !rayWalls(o.hillX, o.hillY, t.x - o.hillX, t.y - o.hillY, 0)
    )
  }
  // Short, wall-aware projectile forecasts, including the bot's own returning shots.
  function forecastThreats(t, horizon, sources = bullets) {
    const segments = []
    for (const b of sources) {
      if (
        b.dead ||
        !canDamage(b.owner, t) ||
        (sources === bullets && distance(t, b) > Math.hypot(b.vx, b.vy) * horizon + 140)
      )
        continue
      if (b.kind === "grenade") continue // Body avoidance is separate; do not flee the entire blast radius.

      if (b.kind === "homing") {
        const p = { ...b, rangeLeft: b.rangeLeft ?? W + H }
        const duration = Math.min(horizon, b.life)
        for (let start = 0; start < duration && p.rangeLeft > 1e-7;) {
          const dt = Math.min(1 / 60, duration - start, p.rangeLeft / MISSILE_SPEED)
          p.age += dt
          steerMissile(p, dt)
          let rest = dt,
            elapsed = 0
          for (let i = 0; i < 4 && rest > 1e-5 && p.rangeLeft > 1e-7; i++) {
            rest = Math.min(rest, p.rangeLeft / MISSILE_SPEED)
            const w = rayWalls(p.x, p.y, p.vx * rest, p.vy * rest, p.r),
              span = rest * (w ? w.t : 1)
            segments.push({
              x: p.x,
              y: p.y,
              vx: p.vx,
              vy: p.vy,
              start: start + elapsed,
              end: start + elapsed + span,
              r: p.r,
            })
            p.x += p.vx * span
            p.y += p.vy * span
            spendMissileRange(p, Math.hypot(p.vx, p.vy) * span)
            elapsed += span
            rest -= span
            if (!w) break
            missileWallNudge(p, w)
          }
          start += dt
        }
        continue
      }
      let x = b.x,
        y = b.y,
        vx = b.vx,
        vy = b.vy,
        start = 0,
        left = Math.min(horizon, b.life)
      for (let step = 0; step < 4 && left > 0.001; step++) {
        const w = projectileWall(b.kind, x, y, vx * left, vy * left, b.r),
          span = left * (w ? w.t : 1)
        segments.push({ x, y, vx, vy, start, end: start + span, r: b.r })
        if (!w) break
        x += vx * span + w.nx * 0.12
        y += vy * span + w.ny * 0.12
        if (w.nx) vx = -vx
        if (w.ny) vy = -vy
        left -= span
        start += span
      }
    }
    return segments
  }
  function movementRisk(t, angle, drive, d, segments, horizon, trajectory = null) {
    let x = t.x,
      y = t.y,
      heading = t.angle,
      risk = 0,
      moved = 0
    const step = horizon / 8
    if (trajectory) {
      trajectory.length = 0
      trajectory.push({ x, y })
    }
    for (let k = 0; k < 8; k++) {
      const start = k * step,
        end = start + step,
        diff = angleDelta(heading, angle)
      heading += clamp(diff, -d.turn * step, d.turn * step)
      const speed = d.speed * drive * Math.max(0, Math.cos(diff)),
        dx = Math.cos(heading) * speed * step,
        dy = Math.sin(heading) * speed * step
      const wall = movementWall(t.ghostTime > end, x, y, dx, dy, t.r + 0.5),
        f = wall ? Math.max(0, wall.t - 0.01) : 1,
        nx = x + dx * f,
        ny = y + dy * f
      for (const s of segments) {
        const lo = Math.max(start, s.start),
          hi = Math.min(end, s.end)
        if (hi <= lo || t.invulnerable > hi) continue
        if (s.blast) {
          const f = clamp(((lo + hi) / 2 - start) / step, 0, 1),
            px = x + (nx - x) * f,
            py = y + (ny - y) * f,
            gx = s.x + (s.vx || 0) * ((lo + hi) / 2 - s.start),
            gy = s.y + (s.vy || 0) * ((lo + hi) / 2 - s.start),
            gap = Math.hypot(px - gx, py - gy),
            penetration = s.r + t.r - gap
          if (penetration > 0 && !rayWalls(gx, gy, px - gx, py - gy, 0))
            risk += ((s.remote ? 180 + penetration * 3 : 2000) * (hi - lo)) / step
          continue
        }
        if (s.beam) {
          const px = (x + nx) / 2,
            py = (y + ny) / 2,
            dx = s.x2 - s.x,
            dy = s.y2 - s.y,
            f = clamp(((px - s.x) * dx + (py - s.y) * dy) / (dx * dx + dy * dy || 1), 0, 1),
            gap = Math.hypot(px - s.x - dx * f, py - s.y - dy * f)
          if (gap < t.r + s.r + 12) risk += (t.r + s.r + 12 - gap) * 12
          continue
        }
        const f0 = (lo - start) / step,
          f1 = (hi - start) / step
        const rx = x + (nx - x) * f0 - s.x - s.vx * (lo - s.start),
          ry = y + (ny - y) * f0 - s.y - s.vy * (lo - s.start)
        const rdx = (nx - x) * (f1 - f0) - s.vx * (hi - lo),
          rdy = (ny - y) * (f1 - f0) - s.vy * (hi - lo),
          den = rdx * rdx + rdy * rdy
        const closest = den ? clamp(-(rx * rdx + ry * rdy) / den, 0, 1) : 0,
          clearance = Math.hypot(rx + rdx * closest, ry + rdy * closest) - (t.r + s.r)
        if (clearance < 0) risk += 1400 + (horizon - lo) * 600
        else if (clearance < 11) risk += (11 - clearance) * 9
      }
      moved += Math.hypot(nx - x, ny - y)
      x = nx
      y = ny
      if (trajectory) trajectory.push({ x, y })
    }
    for (const ally of tanks) {
      if (
        ally.id !== t.id &&
        ally.alive &&
        !isEnemy(t, ally) &&
        Math.hypot(x - ally.x, y - ally.y) < t.r + ally.r + 2
      )
        risk += 90
    }
    return { risk, moved }
  }

  function forecastGrenadeBodies(t, d, horizon, sources = bullets) {
    const segments = []
    for (const b of sources) {
      if (b.dead || b.kind !== "grenade" || b.life <= 0) continue
      if (!canDamage(b.owner, t)) continue
      const reach =
        d.speed * horizon + Math.hypot(b.vx, b.vy) * horizon + t.r + b.r + GRENADE_AVOID_PADDING + 24
      if (distance(t, b) > reach) continue
      const p = { ...b }
      let elapsed = 0
      while (elapsed < horizon - 1e-9 && p.life > 1e-9) {
        const dt = Math.min(1 / 30, horizon - elapsed, p.life),
          before = p.life
        p.life = Math.max(0, p.life - dt)
        p.age = (p.age || 0) + dt
        guideGrenade(p, dt, before)
        let rest = dt,
          segmentStart = elapsed
        for (let step = 0; step < 4 && rest > 1e-6; step++) {
          const dx = p.vx * rest,
            dy = p.vy * rest,
            w = rayWalls(p.x, p.y, dx, dy, p.r),
            fraction = w ? w.t : 1,
            span = rest * fraction
          segments.push({
            x: p.x,
            y: p.y,
            vx: p.vx,
            vy: p.vy,
            start: segmentStart,
            end: segmentStart + span,
            r: p.r + GRENADE_AVOID_PADDING,
          })
          p.x += dx * fraction
          p.y += dy * fraction
          segmentStart += span
          rest -= span
          if (!w) break
          missileWallNudge(p, w)
        }
        elapsed += dt
      }
    }
    return segments
  }
  function chooseGrenadeAvoid(t, control, d) {
    const horizon = (t.difficulty || difficulty) === "hard" ? 0.85 : 0.7,
      segments = forecastGrenadeBodies(t, d, horizon)
    if (!segments.length) return null
    const baseline = movementRisk(t, control.angle, control.drive, d, segments, horizon)
    if (baseline.risk < 20) return null
    let nearest = segments[0],
      nearestDist = distance(t, nearest)
    for (let i = 1; i < segments.length; i++) {
      const s = segments[i],
        n = distance(t, s)
      if (n < nearestDist) {
        nearest = s
        nearestDist = n
      }
    }
    const away = Math.atan2(t.y - nearest.y, t.x - nearest.x),
      cross =
        Math.hypot(nearest.vx, nearest.vy) > 5
          ? Math.atan2(nearest.vy, nearest.vx) + Math.PI / 2
          : away + Math.PI / 2
    const options = [
      { ...control },
      { angle: control.angle, drive: 0 },
      { angle: t.angle, drive: -0.7 },
      { angle: away, drive: 1 },
      { angle: cross, drive: 1 },
      { angle: cross + Math.PI, drive: 1 },
      { angle: control.angle + 0.8, drive: 1 },
      { angle: control.angle - 0.8, drive: 1 },
    ]
    let best = options[0],
      cost = baseline.risk
    for (const option of options.slice(1)) {
      const result = movementRisk(t, option.angle, option.drive, d, segments, horizon)
      let score =
        result.risk +
        Math.abs(angleDelta(control.angle, option.angle)) * 3 +
        (option.drive === 0 ? 4 : 0) -
        Math.min(result.moved, 55) * 0.03
      if (score < cost) {
        cost = score
        best = option
      }
    }
    return cost < baseline.risk - 5 ? best : null
  }
  function chooseDodge(t, control, d) {
    const horizon = d.dodgeLook,
      segments = forecastThreats(t, horizon)
    if (!segments.length) return null
    const baseline = movementRisk(t, control.angle, control.drive, d, segments, horizon)
    if (baseline.risk < 35) return null
    const s = segments.reduce((a, b) => (distance(t, a) < distance(t, b) ? a : b)),
      cross = Math.atan2(s.vy, s.vx) + Math.PI / 2
    const options = [
      { ...control },
      { angle: t.angle, drive: -0.8 },
      { angle: t.angle, drive: 1 },
      { angle: control.angle, drive: 0 },
      { angle: cross, drive: 1 },
      { angle: cross + Math.PI, drive: 1 },
      { angle: control.angle + 0.8, drive: 1 },
      { angle: control.angle - 0.8, drive: 1 },
    ]
    let best = options[0],
      cost = Infinity
    for (const option of options) {
      const result = movementRisk(t, option.angle, option.drive, d, segments, horizon)
      const score =
        result.risk +
        Math.abs(angleDelta(control.angle, option.angle)) * 4 +
        (option.drive === 0 ? 8 : 0) -
        Math.min(result.moved, 60) * 0.05
      if (score < cost) {
        cost = score
        best = option
      }
    }
    return cost < baseline.risk - 10 ? best : null
  }
  function botGrenadeBlastIsSafe(t, b) {
    for (const ally of tanks) {
      if (!ally.alive || isEnemy(t, ally) || !canDamage(t.id, ally) || ally.invulnerable > 0) continue
      if (distance(b, ally) <= BLAST_RADIUS + ally.r + 12 && !rayWalls(b.x, b.y, ally.x - b.x, ally.y - b.y, 0))
        return false
    }
    return true
  }
  function detonateBotGrenades(t) {
    const bombs = ownedGrenades(t)
    if (!bombs.length || bombs.some((b) => !botGrenadeBlastIsSafe(t, b))) return false
    if (
      !bombs.some((b) =>
        tanks.some(
          (enemy) =>
            enemy.alive &&
            enemy.invulnerable <= 0 &&
            isEnemy(t, enemy) &&
            distance(b, enemy) <= BLAST_RADIUS + enemy.r - 5 &&
            !rayWalls(b.x, b.y, enemy.x - b.x, enemy.y - b.y, 0),
        ),
      )
    )
      return false
    return detonateOwned(t)
  }
  function botShotIsSafe(t, enemy, angle) {
    if (t.power === "laser") return !laserTrace(t, angle).targets.some((target) => !isEnemy(t, target))
    if (t.power === "grenade") {
      const launch = projectileLaunch(t, angle, 6, 0)
      if (!launch.valid || launch.bounced) return false
      const length = BLAST_RADIUS + t.r + 35,
        dx = launch.ux * length,
        dy = launch.uy * length,
        wall = rayWalls(launch.x, launch.y, dx, dy, 6)
      if (wall && length * wall.t < CELL * 1.5) return false
      const hit = tankHit(launch.x, launch.y, dx, dy, 6, t.id, true, null, true)
      return (
        !hit ||
        (wall && wall.t < hit.at) ||
        (isEnemy(t, hit.tank) &&
          botGrenadeBlastIsSafe(t, { x: launch.x + dx * hit.at, y: launch.y + dy * hit.at }))
      )
    }
    const piercing = t.power === "cannon",
      spec = projectileSpec(t.power, t.starmanTime > 0),
      distanceLimit =
        piercing && currentRules().friendlyFire
          ? CANNON_SPEED * CANNON_LIFETIME
          : piercing || t.power === "homing"
            ? spec.speed * 0.65
            : Math.min(CELL * 7, Math.max(CELL, distance(t, enemy) + CELL))
    for (const offset of t.power === "scatter" ? [-0.21, 0, 0.21] : [0]) {
      const b = muzzleProjectile(t, angle + offset)
      if (b.dead) return false
      if (b.launchHit !== undefined) {
        if (
          !isEnemy(
            t,
            tanks.find((other) => other.id === b.launchHit),
          )
        )
          return false
        continue
      }
      let remaining = Math.min(distanceLimit, b.life * spec.speed)
      for (let part = 0; part < (piercing ? 24 : 6) && remaining > 1; part++) {
        const dx = (b.vx / spec.speed) * remaining,
          dy = (b.vy / spec.speed) * remaining,
          wall = projectileWall(b.kind, b.x, b.y, dx, dy, b.r),
          fraction = wall?.t ?? 1
        if (piercing) {
          for (const other of tanks) {
            if (!other.alive || other.invulnerable > 0 || isEnemy(t, other) || !canDamage(t.id, other))
              continue
            const at = circleHit(b.x, b.y, dx * fraction, dy * fraction, other.x, other.y, other.r + b.r)
            if (
              at !== null &&
              (other.id !== t.id ||
                distanceLimit - remaining + remaining * fraction * at <= CANNON_SPEED * 0.65)
            )
              return false
          }
        } else {
          const hit = tankHit(b.x, b.y, dx * fraction, dy * fraction, b.r, t.id)
          if (hit) {
            if (!isEnemy(t, hit.tank)) return false
            break
          }
        }
        if (!wall) break
        b.x += dx * fraction + wall.nx * 0.12
        b.y += dy * fraction + wall.ny * 0.12
        if (wall.nx) b.vx = -b.vx
        if (wall.ny) b.vy = -b.vy
        remaining *= 1 - fraction
      }
    }
    return true
  }
  function botControl(t, dt) {
    const a = t.ai,
      difficultyKey = t.difficulty || difficulty,
      base = DIFFICULTY[difficultyKey] || DIFFICULTY.hard,
      n = Net.movementStacks(t)
    let d = base
    if (n) {
      const tuneKey = difficultyKey + ":" + n
      if (a.tuneKey !== tuneKey) {
        a.tuneKey = tuneKey
        a.tune = {
          ...base,
          speed: base.speed * (1 + BOOST_SPEED_PER_STACK * n),
          turn: base.turn * (1 + BOOST_TURN_PER_STACK * n),
        }
      }
      d = a.tune
    }
    let enemy = null,
      bestEnemy = Infinity
    for (const o of tanks) {
      if (!o.alive || !isEnemy(t, o)) continue
      const cost = distance(t, o) * (o.id === a.target ? 0.85 : 1)
      if (cost < bestEnemy) {
        bestEnemy = cost
        enemy = o
      }
    }
    const objective = objectiveGoal(t)
    if (!enemy && !objective) {
      a.target = -1
      a.aim = null
      a.path = []
      return
    }
    if (!enemy) enemy = { ...objective, id: -1, alive: false, invulnerable: 1, vx: 0, vy: 0, r: RADIUS }
    a.target = enemy.id
    a.ctfCoverClock = Math.max(0, (a.ctfCoverClock || 0) - dt)
    a.think -= dt
    a.pathClock -= dt
    a.shotClock -= dt
    a.bankClock -= dt
    a.dodgeTime -= dt
    a.dodgeClock -= dt
    a.recoverTime -= dt
    if (a.think <= 0) {
      a.think = d.think * rnd(0.9, 1.1)
      if (detonateBotGrenades(t)) {
        a.shotClock = Math.max(0.25, d.reaction)
      }
      if (!enemy.alive && !objective) {
        a.aim = null
        return
      }
      a.aim =
        enemy.alive && (difficultyKey !== "dumb" || rnd(0, 1) >= 0.35) ? chooseBotAim(t, enemy, d) : null
      const goal = cellAt((objective || enemy).x, (objective || enemy).y)
      if (t.ghostTime <= 0 && (a.pathClock <= 0 || goal !== a.goal)) {
        a.pathClock = 0.55 + (t.id % 2) * 0.06
        a.goal = goal
        a.path = objective ? bfs(cellAt(t.x, t.y), goal, a) : planBotPath(t, enemy)
      }
    }
    let control
    if (
      a.aim !== null &&
      (!objective ||
        botHoldingHill(t) ||
        (distance(t, objective) < 10 && !rayWalls(t.x, t.y, objective.x - t.x, objective.y - t.y, 0)))
    ) {
      const range = distance(t, enemy)
      control = { angle: a.aim, drive: range < CELL * 0.95 ? -0.65 : range > CELL * 2.7 ? 0.42 : 0 }
    } else if (t.ghostTime > 0) {
      const dest = objective || enemy
      control = { angle: Math.atan2(dest.y - t.y, dest.x - t.x), drive: distance(t, dest) > 12 ? 1 : 0 }
    } else control = objective ? objectiveRoute(t, objective) : routeControl(t, enemy)
    if (botHoldingHill(t) || (objective?.yield && distance(t, objective) < 10)) control.drive = 0
    if (d.dodge && a.dodgeClock <= 0) {
      a.dodgeClock = (t.difficulty || difficulty) === "hard" ? 0.1 : 0.16
      const dodge = chooseDodge(t, control, d)
      if (dodge) {
        a.dodgeAngle = dodge.angle
        a.dodgeDrive = dodge.drive
        a.dodgeTime = 0.24
      }
    }
    if (a.dodgeTime > 0) control = { angle: a.dodgeAngle, drive: a.dodgeDrive }
    if (a.recoverTime > 0) control = { angle: a.recoverAngle, drive: a.recoverDrive }
    const grenadeAvoid = difficultyKey === "dumb" ? null : chooseGrenadeAvoid(t, control, d)
    if (grenadeAvoid) control = grenadeAvoid
    const diff = angleDelta(t.angle, control.angle)
    t.angle += clamp(diff, -d.turn * dt, d.turn * dt)
    const throttle = control.drive * Math.max(0, Math.cos(diff))
    moveTank(t, Math.cos(t.angle) * d.speed * throttle * dt, Math.sin(t.angle) * d.speed * throttle * dt)
    // A final prediction at the barrel's actual angle prevents blind firing mid-turn.
    if (
      a.aim !== null &&
      a.shotClock <= 0 &&
      a.recoverTime <= 0 &&
      enemy.invulnerable <= 0.05 &&
      !ownedGrenades(t).length
    ) {
      a.shotClock = 0.09
      if (
        Math.abs(angleDelta(t.angle, a.aim)) < 0.13 &&
        evaluateBotShot(t, t.angle, enemy, d, d.bank ? 1 : 0)
      ) {
        if (fire(t))
          a.shotClock =
            t.power === "rapid" && difficultyKey !== "dumb"
              ? 0
              : d.reaction * (difficultyKey === "dumb" ? 1 : rnd(0.9, 1.15))
      }
    }
    if (Math.abs(throttle) > 0.25 && Math.hypot(t.x - a.lastX, t.y - a.lastY) < 0.12) a.stuck += dt
    else a.stuck = Math.max(0, a.stuck - dt * 1.5)
    if (a.stuck > 0.55) {
      a.pathClock = 0
      a.aim = null
      a.bankAim = null
      a.recoverTime = 0.38
      a.stuck = 0
      const back = rayWalls(t.x, t.y, -Math.cos(t.angle) * 30, -Math.sin(t.angle) * 30, t.r + 1)
      a.recoverAngle = back
        ? Math.atan2(center(cellAt(t.x, t.y)).y - t.y, center(cellAt(t.x, t.y)).x - t.x)
        : t.angle
      a.recoverDrive = back ? 1 : -0.8
    }
    a.lastX = t.x
    a.lastY = t.y
  }

  function recordLocalRound(gameMode, winner, squadResult = "") {
    if (mode === "online") return
    const ids =
      mode === "room"
        ? [isSpectating() ? undefined : localPlayerID(), secondaryID()]
        : [0, mode === "duel" ? 1 : undefined]
    window.bojiRounds.fixed(
      gameMode,
      ids.map((id) => tanks.find((t) => t.id === id)),
      tanks.find((t) => t.id === winner),
      squadResult,
      mode === "room" ? localRoom : undefined,
    )
  }
  function finishRound(winner) {
    if (phase !== "playing") return
    if (typeof window !== "undefined" && window.bojiRounds) recordLocalRound("elimination", winner)
    if (mode === "solo" && winner > 0) winner = 1
    roundWinner = winner
    phase = "roundOver"
    phaseTime = ROUND_END_SECONDS
    clearInput()
    if (winner >= 0) {
      scores[winner]++
      if (mode === "room") {
        const winning = tanks.find((t) => t.id === winner)
        if (winning?.team > 0)
          for (const t of tanks) if (t.team === winning.team) scores[t.id] = scores[winner]
      }
      if (mode === "solo" && winner === 1) scores[2] = scores[1]
      addLog(winnerName(winner) + " 赢得回合 " + round + ".")
    } else addLog("回合 " + round + " 打平，双方均不得分。")
    const cue = () => {
      if (winner >= 0) {
        tone(430, 550, 0.12, 0.012, "sine", 0, 0.023)
        tone(650, 800, 0.19, 0.011, "sine", 0.13, 0.023)
      } else tone(260, 180, 0.2, 0.012, "sine")
    }
    if (typeof fire !== "undefined" && fire.flights) fire.flights.deferScene(cue)
    else cue()
    // The winning point belongs to these participants even if a seat changes
    // during the result delay. Freeze before spectators or swaps can mutate it.
    if (winner >= 0 && scores[winner] >= currentRules().scoreTarget) {
      finishLocalMatchStats(winner)
      localMatchResult = Object.freeze({
        winner,
        tanks: Object.freeze(tanks.map((t) => Object.freeze({ ...t }))),
        scores: Object.freeze([...scores]),
      })
    }
    updateHUD(true)
  }
  function finishMatch(winner) {
    if (phase === "matchOver") return
    const delay = localMatchResult ? 0 : ROUND_END_SECONDS * 1000
    if (localMatchResult) winner = localMatchResult.winner
    finishLocalMatchStats(winner)
    if (mode === "room") {
      const resultTanks = localMatchResult?.tanks || tanks,
        report = localMatchReport,
        winning = resultTanks.find((t) => t.id === winner)
      const owned = [roomMember(localPlayerID()), secondaryMember()]
      const won = report?.players.length
        ? report.players.some(
            (row) =>
              row.winner &&
              owned.some((member) => resultMemberMatches({ id: row.seat, member: row.member }, member)),
          )
        : winning &&
          owned.some((member) => member && !member.spectating && teamKey(winning) === teamKey(member))
      if (won) {
        bestWins++
        save("wins", bestWins)
        renderDeviceWins()
      }
      phase = "matchOver"
      roundWinner = winner
      clearInput()
      $("announcer").hidden = true
      updateHUD(true)
      queueMatchPresentation(() => {
        setScreen("room")
        renderOnlineRoom()
        showVictory(winner, resultTanks, report)
      }, delay)
      return
    }
    phase = "matchOver"
    $("announcer").hidden = true
    const won = winner === 0
    $("matchTitle").innerHTML =
      mode === "duel"
        ? pilotIdentityHTML(
            winner,
            tanks.find((t) => t.id === winner),
            true,
          ) + "<br><em>获胜</em>"
        : won
          ? "对战<br><em>胜利</em>"
          : "对战<br><em>结束</em>"
    $("matchSubtitle").textContent =
      mode === "duel"
        ? "本地对战结束，再来一局？"
        : won
          ? "敌方坦克已全部击毁。"
          : winnerName(winner) + " 赢得对战。再来一局？"
    $("matchResults").replaceChildren(
      ...scoreboardEntries().map((t) => {
        const d = document.createElement("div")
        d.className = "match-result"
        const name = document.createElement("span")
        name.style.color = paintColor(t.color)
        name.textContent = t.name
        const score = document.createElement("strong")
        score.textContent = scores[t.id]
        score.style.color = paintColor(t.color)
        d.append(name, score)
        return d
      }),
    )
    if (won || (mode === "duel" && winner === 1)) {
      bestWins++
      save("wins", bestWins)
      renderDeviceWins()
    }
    clearInput()
    updateHUD()
    queueMatchPresentation(() => {
      setScreen("match")
      $("rematchBtn").focus({ preventScroll: true })
    }, delay)
  }
  function update(dt) {
    if (mode === "online") {
      onlineUpdate(dt)
      return
    }
    // Visual shake must settle even while the local simulation is stopped.
    fxTime += dt
    shake = Math.max(0, shake - dt)
    if (phase === "paused" || phase === "menu") return
    updateTraces(dt)
    if (toastTime > 0) {
      toastTime -= dt
      if (toastTime <= 0) $("toast").hidden = true
    }
    const drag = Math.exp(-3 * dt)
    for (const p of particles) {
      p.life -= dt
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.vx *= drag
      p.vy *= drag
    }
    compactLife(particles)
    for (const r of rings) r.life -= dt
    compactLife(rings)
    // The match is already final: only its impact effects continue during the reveal.
    if (phase === "matchOver") return
    time += dt
    localTick++
    phaseTime -= dt
    if (phase === "countdown") {
      if (phaseTime <= 1e-9) {
        phase = "playing"
        phaseTime = 0.55
        goUntil = performance.now() + 550
        tone(740, 880, 0.15, 0.012)
        if (round === 1) showStartingControls()
      }
      uiClock -= dt
      if (uiClock <= 0) {
        updateHUD()
        uiClock = 0.08
      }
      return
    }
    if (phase === "roundOver") {
      if (phaseTime <= 1e-9) {
        phaseTime = 0
        if (localMatchResult || (roundWinner >= 0 && scores[roundWinner] >= currentRules().scoreTarget))
          finishMatch(localMatchResult?.winner ?? roundWinner)
        else if (mode === "room" && roomStartError()) readyRoom()
        else {
          round++
          startRound()
        }
      }
      uiClock -= dt
      if (uiClock <= 0) {
        updateHUD()
        uiClock = 0.08
      }
      return
    }
    if (survivalMode() && survivalBreak()) {
      stepLocalSurvival(dt)
      uiClock -= dt
      if (uiClock <= 0) {
        updateHUD()
        uiClock = 0.08
      }
      return
    }
    if (survivalMode()) {
      if (roundClock <= 0) {
        endLocalSurvival(false)
        return
      }
      dt = Math.min(dt, roundClock)
    }
    if (objectiveMode() && !suddenDeath()) {
      if (roundClock <= 0) {
        const leader = objectiveLeader()
        if (leader >= 0) endLocalObjective(leader)
        else beginLocalSuddenDeath()
        return
      }
      dt = Math.min(dt, roundClock)
    }
    if (liveLocalStats()) localMatchStats.duration += dt
    roundClock = Math.max(0, roundClock - dt)
    spawnClock -= dt
    if (spawnClock <= 0) {
      spawnPower()
      spawnClock = rnd(...pickupInterval())
    }
    if (objectiveMode()) respawnLocalPlayers(dt)
    // Compact live actors in seat order, then rotate first action like the server.
    localTankActors.fill(null)
    // Every tank's defenses advance before any attacks, regardless of seat order.
    for (const t of tanks)
      if (t.alive) {
        localTankActors[t.id] = t
        t.invulnerable = Math.max(0, t.invulnerable - dt)
        if (t.invulnerable === 0) t.spawnProtected = false
        t.starmanTime = Math.max(0, (t.starmanTime || 0) - dt)
        t.shield = Math.max(0, t.shield - dt)
        if (t.shield <= 0) t.shieldCharges = 0
        advanceGhost(t, dt)
      }
    let actorCount = 0
    for (const t of localTankActors) if (t) localTankActors[actorCount++] = t
    for (let i = 0; i < actorCount; i++) {
      const t = localTankActors[(i + localTick) % actorCount]
      if (!t.alive) continue
      t.cooldown = Math.max(0, t.cooldown - dt)
      if (t.cooldown <= 1e-9) t.cooldown = 0
      t.speedTime = Math.max(0, (t.speedTime || 0) - dt)
      if (t.speedTime <= 0) t.speedStacks = 0
      t.recoil = Math.max(0, t.recoil - dt * 9)
      if (t.power && !(t.starmanTime > 0)) {
        t.powerTime -= dt
        if (t.powerTime <= 0) {
          Net.clearWeapon(t)
          Net.refillAmmo(t)
        }
      }
      const x = t.x,
        y = t.y,
        angle = t.angle
      if (t.human) {
        const seat = (mode === "room" ? t.localIndex === 1 : t.id !== 0) ? 1 : 0
        humanControl(t, dt, false, gamepadInput(seat) ? localMovementInput(t) : undefined)
      } else botControl(t, dt)
      t.vx = (t.x - x) / dt
      t.vy = (t.y - y) / dt
      t.renderTurn = Math.atan2(Math.sin(t.angle - angle), Math.cos(t.angle - angle)) / dt
      t.track += Math.hypot(t.x - x, t.y - y)
    }
    for (let i = 0; i < tanks.length; i++)
      for (let j = i + 1; j < tanks.length; j++) {
        const a = tanks[i],
          b = tanks[j]
        if (!a.alive || !b.alive) continue
        let dx = b.x - a.x,
          dy = b.y - a.y,
          dist = Math.hypot(dx, dy)
        const over = a.r + b.r - dist
        const starA = a.starmanTime > 0,
          starB = b.starmanTime > 0
        if (over < 0 || (over === 0 && !starA && !starB)) continue
        if ((starA || starB || a.ghostTime > 0 || b.ghostTime > 0) && wallBetweenCenters(a.x, a.y, dx, dy))
          continue
        if (starA && starB && canDamage(a.id, b) && canDamage(b.id, a)) {
          hurt(a, { owner: b.id, kind: "starman" })
          hurt(b, { owner: a.id, kind: "starman" })
          continue
        }
        if (starA && !starB && hurt(b, { owner: a.id, kind: "starman" })) continue
        if (starB && !starA && hurt(a, { owner: b.id, kind: "starman" })) continue
        if (over > 0) {
          if (dist < 0.001) {
            dx = 1
            dy = 0
            dist = 1
          }
          moveTank(a, (-dx / dist) * over * 0.5, (-dy / dist) * over * 0.5)
          moveTank(b, (dx / dist) * over * 0.5, (dy / dist) * over * 0.5)
        }
      }
    updateBullets(dt)
    for (const p of pickups) {
      p.age += dt
      p.life -= dt
      if (p.life <= 0) continue
      for (let i = 0; i < actorCount; i++) {
        const t = localTankActors[(i + localTick) % actorCount]
        if (t.alive && distance(t, p) < t.r + 13) {
          p.life = 0
          const def = POWER[p.type]
          grantPower(t, p.type)
          addRing(p.x, p.y, def.color, 44)
          burst(p.x, p.y, def.color, 13, 90)
          pickupSound()
          const localIndex = localPilotIndex(t.id)
          if (localIndex >= 0) setPilotFeedback(localIndex, pickupMessage(p.type), 2.5)
          addLog(t.name + " collected " + def.name.toLowerCase() + ".")
          break
        }
      }
    }
    compactLife(pickups)
    if (mode === "room" && survivalMode()) {
      stepLocalSurvival(dt)
    } else if (mode === "room" && objectiveMode()) {
      stepLocalObjectives(dt)
    } else if (mode === "room") {
      let owner = null,
        winner = -1,
        multiple = false
      for (const t of tanks) {
        if (!t.alive) continue
        const side = teamKey(t)
        if (owner === null) {
          owner = side
          winner = t.id
        } else if (side !== owner) {
          multiple = true
          break
        }
      }
      if (!multiple) finishRound(winner)
      else if (roundClock <= 0) finishRound(-1)
    } else if (mode === "solo") {
      let playerAlive = false,
        botsAlive = false
      for (const t of tanks)
        if (t.alive) {
          if (t.human) playerAlive = true
          else botsAlive = true
        }
      if (!playerAlive || !botsAlive) finishRound(playerAlive ? 0 : botsAlive ? 1 : -1)
      else if (roundClock <= 0) finishRound(-1)
    } else {
      let liveCount = 0,
        winner = -1
      for (const t of tanks)
        if (t.alive) {
          liveCount++
          winner = t.id
          if (liveCount > 1) break
        }
      if (liveCount <= 1) finishRound(winner)
      else if (roundClock <= 0) finishRound(-1)
    }
    uiClock -= dt
    if (uiClock <= 0) {
      updateHUD()
      uiClock = 0.08
    }
  }
  function tankSvg() {
    return '<svg viewBox="0 0 28 28" fill="none" aria-hidden="true"><path d="M6 10v12m16-12v12" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><rect x="10" y="9" width="8" height="14" rx="2" fill="currentColor"/><path d="M14 4v10" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><circle cx="14" cy="16" r="2.7" fill="#182229"/></svg>'
  }
  let lastRoster = ""
  function pilotLoadoutTank(id) {
    if (mode !== "online") return tanks.find((t) => t.id === id)
    const member = roomData()?.players.find((p) => p.id === id)
    if (!member) return null
    if (online.publishing && !online.roomData) return tanks.find((t) => t.id === id) || member
    // Lobby snapshots intentionally contain no tank bodies. Keep assigned HUD
    // slots in the layout, and read live equipment before the next render pass.
    const tank = online.snapshots.at(-1)?.tankMap?.get(id)
    if (tank) return liveFeedbackTank(tank)
    return {
      ...member,
      alive: false,
      color: member.color || COLORS[id],
      power: null,
      powerTime: 0,
      shield: 0,
      shieldCharges: 0,
      speedTime: 0,
      speedStacks: 0,
      ghostTime: 0,
    }
  }
  function renderPilotLoadout(player, num, force = false, options = {}) {
    const id = options.id || ((key) => key),
      suffix = num === 1 ? "" : "2",
      panel = $(id("pilotLoadout" + num)),
      dots = $(id("ammoDots" + suffix))
    if (!player) {
      panel.hidden = true
      return null
    }
    panel.hidden = false
    const projectiles = options.projectiles || pilotProjectileState(player)
    const identity = pilotIdentity(
        num - 1,
        {
          name: options.name ?? (roomData()?.players.find((p) => p.id === player.id)?.name || player.name),
          color: player.color,
        },
        options.twoPilots ?? num === 2,
      ),
      name = identity.label
    panel.style.setProperty("--loadout-color", paintColor(identity.color))
    setText(id("loadoutName" + num), name)
    $(id("loadoutName" + num)).title = name
    $(id("loadoutName" + num)).style.color = paintColor(identity.color)
    const starman = player.starmanTime > 0
    const unlimited = starman && !!player.power
    if (!unlimited && (player.power !== "rapid" || !player.alive)) {
      const capacity = powerCapacity(player),
        available = Math.max(0, capacity - projectiles.ammo),
        key = [player.id, player.power, capacity, available, player.alive].join(":")
      if (force || dots.dataset.state !== key) {
        dots.dataset.state = key
        dots.innerHTML = Array.from(
          { length: Math.min(capacity, 12) },
          (_, i) =>
            `<i class="ammo-dot ${i >= Math.ceil((available / capacity) * Math.min(capacity, 12)) || !player.alive ? "empty" : ""}"></i>`,
        ).join("")
      }
      const quantity = player.power === "laser" ? "激光充能" : "可用弹药"
      dots.setAttribute(
        "aria-label",
        name + "，" + quantity + " " + (player.alive ? available : 0) + " / " + capacity,
      )
    }
    panel.setAttribute("aria-label", name + "的弹药和强化道具")
    const remoteReady = player.alive && projectiles.grenades > 0
    const power = POWER[player.power],
      charges = ["scatter", "homing", "grenade", "laser", "cannon"].includes(player.power)
        ? " ×" + player.charges
        : ""
    const weapon = power?.short || power?.name || "普通炮弹"
    const label = $(id("weaponLabel" + suffix))
    setText(
      id("weaponLabel" + suffix),
      !player.alive
        ? ""
        : remoteReady
          ? "手雷，" + projectiles.grenadeLife.toFixed(1) + " 秒"
          : unlimited
            ? weapon + "，无限弹药"
            : power
              ? weapon +
                charges +
                "，" +
                (player.power === "rapid" ? "剩余 " : "") +
                Math.ceil(player.powerTime) +
                " 秒"
              : weapon,
    )
    label.hidden = !player.alive
    label.title = label.textContent
    label.style.color = paintColor(
      remoteReady ? POWER.grenade.color : power?.color || player.color || COLORS[0],
    )
    setStyle(label, "--weapon-color", label.style.color)
    const buffs = []
    if (player.shield > 0) buffs.push("护盾×" + shieldCount(player) + " " + Math.ceil(player.shield) + " 秒")
    if (player.speedTime > 0)
      buffs.push("高速×" + speedCount(player) + " " + Math.ceil(player.speedTime) + " 秒")
    if (starman) buffs.push("无敌 " + Math.ceil(player.starmanTime) + " 秒")
    else if (player.ghostTime > 0) buffs.push("穿墙 " + Math.ceil(player.ghostTime) + " 秒")
    const buffText =
        buffs.length > 2
          ? buffs
              .map((b) => (b.startsWith("护盾") ? b.split(" ")[0] : b.replace(/ (\d+) 秒$/, "$1")))
              .join(" ")
          : buffs.join("，"),
      feedback = options.id ? null : pilotFeedback[num - 1],
      feedbackText = feedback?.until > performance.now() ? feedback.text : ""
    const detailText = player.alive ? feedbackText || buffText : "",
      detail = $(id("buffLabel" + suffix))
    setText(id("buffLabel" + suffix), detailText)
    detail.hidden = !detailText
    detail.title = feedbackText || buffs.join("，")
    return { power, remoteReady }
  }
  function renderLineup(force = false) {
    const rules = sidebarRules(),
      entries = scoreboardEntries(rules),
      scored = entries.filter((t) => !t.survivalEnemy),
      tiers = mode === "online" ? roomData()?.matchmaking?.tiers : null,
      target = rules.infinity ? rules.infinityTarget : rules.scoreTarget,
      pipCount = rules.infinity ? 0 : Math.min(10, target)
    document.body.classList.toggle("many-sides", scored.length > 4)
    // Include member state and the score target: partial eliminations and settings
    // changes must refresh even while the team itself is still alive.
    const rosterKey = JSON.stringify([
      mode,
      !!rules.infinity,
      tiers,
      target,
      entries.map((t) => [
        t.id,
        t.name,
        t.color,
        t.alive,
        t.local,
        t.meta,
        t.members,
        !!t.survivalEnemy,
        scores[t.id],
      ]),
    ])
    if (!force && rosterKey === lastRoster) return
    lastRoster = rosterKey
    $("roster").innerHTML = entries
      .map((t) => {
        const details = t.members?.length
          ? t.members
              .map(
                (p) =>
                  `<div class="lineup-member ${p.alive ? "" : "out"}${p.local ? " local-pilot" : ""}">${escapeHTML(p.text)}${p.alive ? "" : ' <span aria-label="已出局">×</span>'}</div>`,
              )
              .join("")
          : escapeHTML(t.meta)
        const points =
          t.survivalEnemy || rules.infinity
            ? ""
            : `<div class="score-pips">${Array.from({ length: pipCount }, (_, n) => `<i class="${n < Math.ceil((scores[t.id] / target) * pipCount) ? "on" : ""}"></i>`).join("")}</div>`
        return `<div class="roster-row ${!t.alive ? "out" : ""}${t.survivalEnemy ? " survival-enemies" : ""}" style="--player:${paintColor(t.color)}"><div class="avatar">${tankSvg()}</div><div class="player-info"><div class="player-name${t.members?.length ? " lineup-group-name" : t.local ? " local-pilot" : ""}">${escapeHTML(t.name)}</div><div class="player-meta">${details}</div>${points}</div>${t.survivalEnemy ? "" : `<div class="score">${scores[t.id]}</div>`}</div>`
      })
      .join("")
    const scoreTank = (t) =>
      `<span class="score-tank" aria-hidden="true"><canvas width="114" height="150" data-color="${escapeHTML(t.color)}"></canvas>${t.alive ? "" : '<span class="score-tank-out">×</span>'}</span>`
    const scoreName = (t) => t.name + (tiers?.[t.id] ? " · " + tiers[t.id] : "")
    const sideScores = scored.map(
      (t) =>
        `<div class="arena-score-card${t.alive ? "" : " out"}"><div class="arena-score-line">${scoreTank(t)}<strong class="arena-score-value" title="${escapeHTML(t.name)}${t.alive ? "" : "，已出局"}">${scores[t.id]}</strong></div><span class="arena-score-name">${escapeHTML(scoreName(t))}</span></div>`,
    )
    const split = Math.ceil(sideScores.length / 2)
    const left = $("arenaScoresLeft"), right = $("arenaScoresRight"), mini = $("miniScores")
    left.innerHTML = sideScores.slice(0, split).join("")
    right.innerHTML = sideScores.slice(split).join("")
    mini.innerHTML = scored
      .map(
        (t) =>
          `<span class="mini-score${t.alive ? "" : " out"}" title="${escapeHTML(scoreName(t))}" aria-label="${escapeHTML(scoreName(t))}：${scores[t.id]} 分${t.alive ? "" : "，已出局"}">${scoreTank(t)}${scores[t.id]}</span>`,
      )
      .join("")
    for (const column of [left, right, mini])
      for (const icon of column.querySelectorAll?.(".score-tank canvas") || []) {
        const c = icon.getContext("2d")
        if (!c) continue
        c.setTransform(0, -3, 3, 0, 54, 90)
        const tank = { color: icon.dataset.color, track: 0, barrelRetraction: 0 }
        paintTankHull(c, tank)
        paintTankTurret(c, tank)
      }
  }
  function updateHUD(force = false) {
    syncPauseButton()
    renderLineup(force)
    const player = pilotLoadoutTank(localPlayerID()),
      p2 = pilotLoadoutTank(secondaryID())
    const twoPilots = !!p2 || !!secondaryMember()
    $("localLoadouts").classList.toggle("two-pilots", twoPilots)
    document.body.classList.toggle("two-local-pilots", twoPilots)
    const showDeath = phase !== "menu" && phase !== "onlineLobby"
    renderDeathNotice(showDeath ? player : null, 1, twoPilots)
    renderDeathNotice(showDeath ? p2 : null, 2, twoPilots)
    renderPilotLoadout(player, 1, force, { twoPilots })
    renderPilotLoadout(p2, 2, force, { twoPilots })

    const announce = $("announcer"),
      intermission = phase === "playing" && survivalBreak(),
      bossPreview =
        phase === "countdown" && survivalMode()
          ? survivalBossPreview({ ...survivalState(), status: "break", wave: round - 1 })
          : null,
      resultPreview = phase === "matchOver" && pendingMatchPresentation ? matchResultPreview() : null
    announce.classList.toggle("round-result", phase === "roundOver" || intermission || !!resultPreview)
    announce.classList.toggle("boss-preview", !!bossPreview)
    if (
      (phase === "roundOver" || resultPreview) &&
      (mode === "online"
        ? online.flights?.pendingPresentation
        : typeof fire !== "undefined" && fire.flights?.pendingPresentation)
    )
      announce.hidden = true
    else if (phase === "countdown") {
      const preview = bossPreview
      announce.hidden = false
      setText(
        "announceTop",
        (survivalMode() ? "波次 " : "回合 ") +
          String(round).padStart(2, "0") +
          (preview ? ", " + preview.name : ""),
      )
      const number = Math.ceil(phaseTime)
      if ($("announceMain").textContent !== String(number)) {
        tone(390, 360, 0.07, 0.012, "sine")
      }
      setText("announceMain", number)
      $("announceMain").style.color = paintColor(COLORS[0])
      setText("announceSub", preview ? "装备，" + preview.equipment : getCountdownTip())
    } else if (intermission) {
      const state = survivalState()
      announce.hidden = false
      setText("announceTop", "小队幸存")
      setText("announceMain", "波次 " + state.wave + " 已击退")
      setText("announceSub", "新迷宫倒计时 " + Math.ceil(state.breakTime) + "…")
      $("announceMain").style.color = paintColor(COLORS[0])
    } else if (resultPreview) {
      announce.hidden = false
      setText("announceTop", resultPreview.top)
      setText("announceMain", resultPreview.main)
      setText("announceSub", resultPreview.sub)
      $("announceMain").style.color = paintColor(resultPreview.color)
    } else if (phase === "playing" && performance.now() < goUntil && !suddenDeath()) {
      announce.hidden = false
      setText("announceTop", "武器已启用")
      setText("announceMain", "开战")
      setText("announceSub", "")
    } else if (phase === "roundOver") {
      announce.hidden = false
      setText("announceTop", roundWinner >= 0 ? "得 1 分" : "双方均不得分")
      setText("announceMain", roundWinner < 0 ? "回合平局" : winnerName(roundWinner) + " 获胜")
      $("announceMain").style.color = paintColor(
        roundWinner < 0
          ? "#eff2df"
          : tanks.find((t) => t.id === roundWinner)?.color || COLORS[roundWinner] || COLORS[0],
      )
      setText(
        "announceSub",
        roundWinner >= 0 && scores[roundWinner] >= currentRules().scoreTarget
          ? "对战结束。"
          : "新迷宫倒计时 " + Math.ceil(phaseTime) + "…",
      )
    } else announce.hidden = true
    if (mode === "online") onlineHUD()
    updateObjectiveHUD()
    updateCombatFeedback(force)
    syncSpectatingHUD()
  }
  // Bounded sprite cache: only the static hull / four tread frames are cached.
  // Recoil, turret, buffs, labels and missile warnings remain dynamic. There are
  // normally 32 sprites (8 colors x 4 tread frames); no texture upload per frame.
  const tankHullCache = new Map(),
    labelWidthCache = new Map()
  const renderStats = { hullHits: 0, hullMisses: 0 }
  let useHullCache = true
  function guideInk(color) {
    return paintColor(color)
  }
  function measureLabel(label) {
    const key = ctx.font + "\0" + label
    let width = labelWidthCache.get(key)
    if (width !== undefined) return width
    width = ctx.measureText(label).width
    if (labelWidthCache.size >= 192) labelWidthCache.delete(labelWidthCache.keys().next().value)
    labelWidthCache.set(key, width)
    return width
  }
  function paintTankHull(c, t) {
    const hullColor = paintColor(t.color)
    c.fillStyle = "#02080ba8"
    roundRect(c, -20, -15 + 4, 40, 31, 6)
    c.fill()
    for (const side of [-1, 1]) {
      c.fillStyle = "#0b1116"
      roundRect(c, -19, side < 0 ? -17 : 9, 37, 9, 3)
      c.fill()
      c.strokeStyle = "#849392"
      c.globalAlpha = 0.65
      c.lineWidth = 1
      for (let n = 0; n < 7; n++) {
        const x = -16 + n * 5 + (Math.floor(t.track / 2) % 4)
        c.beginPath()
        c.moveTo(x, side < 0 ? -16 : 10)
        c.lineTo(x, side < 0 ? -10 : 16)
        c.stroke()
      }
      c.globalAlpha = 1
    }
    c.fillStyle = hullColor
    roundRect(c, -17, -12, 34, 24, 3)
    c.fill()
    c.strokeStyle = theme.outline
    c.lineWidth = 1.7
    c.stroke()
    c.fillStyle = "#00000030"
    roundRect(c, -15, -10, 7, 20, 2)
    c.fill()
    c.strokeStyle = "#ffffff58"
    c.lineWidth = 1
    c.beginPath()
    c.moveTo(-12, -10)
    c.lineTo(12, -10)
    c.stroke()
    c.fillStyle = "#0c151866"
    c.fillRect(-12, -6, 3, 12)
  }
  function drawCachedTankHull(t, target = ctx, zoom = scale, pixelRatio = dpr) {
    const hullColor = paintColor(t.color)
    if (!useHullCache) {
      paintTankHull(target, t)
      return
    }
    const q = Math.max(2, Math.min(3, Math.ceil(zoom * pixelRatio))),
      step = ((Math.floor(t.track / 2) % 4) + 4) % 4,
      key = hullColor + ":" + step + ":" + q
    let image = tankHullCache.get(key)
    if (!image) {
      image = document.createElement("canvas")
      image.width = image.height = 48 * q
      const c = image.getContext("2d")
      if (!c) {
        paintTankHull(target, t)
        return
      }
      c.setTransform(q, 0, 0, q, 24 * q, 24 * q)
      paintTankHull(c, { color: hullColor, track: step * 2 })
      if (tankHullCache.size >= 96) tankHullCache.delete(tankHullCache.keys().next().value)
      tankHullCache.set(key, image)
      renderStats.hullMisses++
    } else renderStats.hullHits++
    target.drawImage(image, -24, -24, 48, 48)
  }
  const tankPowerBadgeCache = new Map(),
    tankPowerBadgeScratch = [],
    tankPowerBadgePositionScratch = [],
    tankLabelLayoutScratch = []
  const TANK_LABEL_GAP = 32
  const tankPowerBadgePositionPool = Array.from({ length: 4 }, () => ({ x: 0, y: 0 }))
  const tankPowerBadgeDirections = (() => {
    const a = Math.SQRT1_2,
      b = Math.cos(Math.PI / 8),
      c = Math.sin(Math.PI / 8)
    return [
      [1, 0],
      [b, c],
      [a, a],
      [c, b],
      [0, 1],
      [-c, b],
      [-a, a],
      [-b, c],
      [-1, 0],
      [-b, -c],
      [-a, -a],
      [-c, -b],
      [0, -1],
      [c, -b],
      [a, -a],
      [b, -c],
    ]
  })()
  function activeTankPowerBadges(t, out = []) {
    out.length = 0
    if (t?.power && t.powerTime > 0 && POWER[t.power]) out.push(t.power)
    if (shieldCount(t) > 0) out.push("shield")
    if (speedCount(t) > 0) out.push("speed")
    if (t?.starmanTime > 0) out.push("starman")
    else if (t?.ghostTime > 0) out.push("ghost")
    return out
  }
  function tankPowerBadgeImage(kind) {
    let image = tankPowerBadgeCache.get(kind)
    if (image) return image
    image = document.createElement("canvas")
    image.width = image.height = 64
    const c = image.getContext("2d")
    if (!c) return image
    const def = POWER[kind]
    c.translate(32, 32)
    c.fillStyle = "#0b141be8"
    c.strokeStyle = def.color
    c.lineWidth = 3
    c.beginPath()
    c.arc(0, 0, 27, 0, TAU)
    c.fill()
    c.stroke()
    c.save()
    c.scale(1.38, 1.38)
    powerIcon(kind, c)
    c.restore()
    if (tankPowerBadgeCache.size >= 16) tankPowerBadgeCache.delete(tankPowerBadgeCache.keys().next().value)
    tankPowerBadgeCache.set(kind, image)
    return image
  }
  function tankLabel(t) {
    const member =
      mode === "room"
        ? localRoom.players.find((p) => p.id === t.id)
        : mode === "online"
          ? roomMember(t.id)
          : null
    if (t.survivalEnemy || t.bot || t.human === false || member?.kind === "bot")
      return (typeof window !== "undefined" && window.leqraCallsigns?.botName(t.name, true)) || t.name
    if (t.id !== localPlayerID() && t.id !== secondaryID() && mode !== "duel") return t.name
    const index = member?.kind === "local" || t.localIndex === 1 || (mode === "duel" && t.id === 1) ? 1 : 0
    return pilotIdentity(index, t, index === 1).label
  }
  function wrapTankLabel(label, maxWidth, measure) {
    const lines = []
    let line = ""
    for (const letter of label) {
      const next = line + letter
      if (line && measure(next) > maxWidth) {
        lines.push(line)
        line = letter
      } else line = next
    }
    if (line || !lines.length) lines.push(line)
    return lines
  }
  function tankLabelFontSize(zoom, infinity = false) {
    return clamp((infinity ? 19 : 18) * zoom, 18, 26)
  }
  function syncTankLabelSize(element, zoom, infinity = false) {
    const value = tankLabelFontSize(zoom, infinity) + "px",
      style = element?.style
    if (style?.getPropertyValue && style.getPropertyValue("--tank-label-font-size") !== value)
      style.setProperty("--tank-label-font-size", value)
  }
  function tankStatusLayout(t) {
    const zoom = Math.max(0.05, scale),
      font = tankLabelFontSize(zoom) / zoom,
      margin = 2 * Math.max(1, 0.72 / zoom),
      lineHeight = font * 1.25
    // Anchor to the hull, not the current effects: names stay close and do not
    // jump when a weapon or shield is acquired. Badges may cover outer shield rings.
    const labelFont = "800 " + font + "px system-ui,sans-serif"
    ctx.save()
    ctx.font = labelFont
    const lines = wrapTankLabel(tankLabel(t), Math.max(10, Math.min(190 / zoom, W) - 10), measureLabel),
      labelWidth = Math.max(...lines.map(measureLabel)) + 10
    ctx.restore()
    const labelHeight = Math.max(13, lineHeight * lines.length + 3)
    const x = clamp(
      t.x,
      labelWidth / 2 + margin,
      Math.max(labelWidth / 2 + margin, W - labelWidth / 2 - margin),
    )
    const labelY = t.y - TANK_LABEL_GAP - labelHeight
    return { x, labelY, labelWidth, labelHeight, labelBaseline: font + 0.5, labelFont, lines, lineHeight }
  }
  function placeTankLabels(entries, bounds, zoom) {
    // Find the nearest free position on each axis; avoid rescanning every candidate
    // against the entire scene in dense Infinity views.
    const gap = 3 / zoom,
      occupied = []
    const overlaps = (a0, a1, b0, b1) => a0 < b1 + gap && a1 + gap > b0
    for (const entry of [...entries].sort(
      (a, b) => Number(b.local) - Number(a.local) || String(a.id).localeCompare(String(b.id)),
    )) {
      const layout = entry.layout,
        width = layout.labelWidth,
        height = layout.labelHeight
      const x = clamp(layout.x - width / 2, bounds.left, Math.max(bounds.left, bounds.right - width)),
        y = clamp(layout.labelY, bounds.top, Math.max(bounds.top, bounds.bottom - height))
      let above = y,
        below = y,
        left = x,
        right = x
      const vertical = occupied
        .filter((b) => overlaps(x, x + width, b.x, b.x + b.width))
        .sort((a, b) => a.y - b.y)
      for (let i = vertical.length - 1; i >= 0; i--) {
        const b = vertical[i]
        if (overlaps(above, above + height, b.y, b.y + b.height)) above = b.y - height - gap
      }
      for (const b of vertical)
        if (overlaps(below, below + height, b.y, b.y + b.height)) below = b.y + b.height + gap
      const horizontal = occupied
        .filter((b) => overlaps(y, y + height, b.y, b.y + b.height))
        .sort((a, b) => a.x - b.x)
      for (let i = horizontal.length - 1; i >= 0; i--) {
        const b = horizontal[i]
        if (overlaps(left, left + width, b.x, b.x + b.width)) left = b.x - width - gap
      }
      for (const b of horizontal)
        if (overlaps(right, right + width, b.x, b.x + b.width)) right = b.x + b.width + gap
      let best = { x, y },
        distance = Infinity
      for (const b of [
        { x, y: above },
        { x, y: below },
        { x: left, y },
        { x: right, y },
      ]) {
        if (
          b.x < bounds.left ||
          b.x + width > bounds.right ||
          b.y < bounds.top ||
          b.y + height > bounds.bottom
        )
          continue
        const d = (b.x - x) ** 2 + (b.y - y) ** 2
        if (d < distance) {
          distance = d
          best = b
        }
      }
      layout.x = best.x + width / 2
      layout.labelY = best.y
      occupied.push({ ...best, width, height })
    }
  }
  function tankPowerBadgePositions(t, size, gap, count, out = tankPowerBadgePositionScratch) {
    const half = size / 2,
      inkRadius = (size * 28.5) / 64,
      step = inkRadius * 2 + gap
    // Pack the visible circles rather than their transparent square sprites.
    const radius = Math.max(30 + inkRadius + gap, step / (2 * tankPowerBadgeDirections[1][1])),
      cy = Math.max(t.y, t.y - TANK_LABEL_GAP + gap + inkRadius)
    out.length = 0
    // Keep the same clockwise lower-arc slots relative to the tank everywhere.
    // The maze clip may hide an edge icon; it must never move to another orbit.
    for (let slot = 0; slot < Math.min(count, tankPowerBadgePositionPool.length); slot++) {
      const direction = tankPowerBadgeDirections[slot * 2],
        point = tankPowerBadgePositionPool[slot]
      point.x = t.x + direction[0] * radius - half
      point.y = cy + direction[1] * radius - half
      out.push(point)
    }
    return out
  }
  function powerExpiryAlpha(remaining, warning = 3, clock = fxTime) {
    return remaining < warning ? 0.5 + 0.4 * Math.sin(clock * 12) : 1
  }
  function expiryFadeAlpha(remaining, warning) {
    const fraction = clamp(remaining / warning, 0, 1)
    return fraction * fraction * (3 - 2 * fraction)
  }
  function tankPowerBadgeLife(t, kind) {
    return kind === "shield"
      ? t.shield
      : kind === "speed"
        ? t.speedTime
        : kind === "ghost"
          ? t.ghostTime
          : kind === "starman"
            ? t.starmanTime
            : t.powerTime + (t.starmanTime || 0)
  }
  function tankPowerBadgeCount(t, kind) {
    if (kind === "shield") return shieldCount(t)
    if (kind === "speed") return speedCount(t)
    if (kind === "rapid") return clamp(Math.floor(t.machineRounds || 0), 0, MACHINE_FIRING_ROUNDS)
    return kind === t.power ? clamp(Math.floor(t.charges || 0), 0, kind === "scatter" ? 5 : 3) : null
  }
  function drawTankPowerBadgeCount(count, position, size, c = ctx, zoom = scale) {
    if (count === null) return
    const unit = size / 24,
      text = String(count),
      font = Math.max(10 * unit, 10 / Math.max(0.05, zoom)),
      width = Math.max(11 * unit, text.length * font * 0.61 + 4 * unit),
      height = Math.max(12 * unit, font * 1.2),
      x = position.x + size - width,
      y = position.y + size - height
    // Counts change independently of the cached icon; never allocate a sprite
    // for every machine-gun round or shield stack.
    c.fillStyle = "#08131bf5"
    roundRect(c, x, y, width, height, 3 * unit)
    c.fill()
    c.font = "bold " + font + "px ui-monospace,SFMono-Regular,Consolas,monospace"
    c.textAlign = "right"
    c.textBaseline = "middle"
    c.strokeStyle = "#000"
    c.lineWidth = Math.max(unit, 1 / Math.max(0.05, zoom))
    c.lineJoin = "round"
    c.strokeText(text, x + width - 2 * unit, y + height / 2)
    c.fillStyle = "#f3f8ff"
    c.fillText(text, x + width - 2 * unit, y + height / 2)
  }
  function drawTankPowerBadges(t, c = ctx, zoom = scale, pass = "all") {
    if (!t?.alive) return
    const kinds = activeTankPowerBadges(t, tankPowerBadgeScratch)
    if (!kinds.length) return
    const z = Math.max(1, 0.72 / Math.max(0.05, zoom)),
      size = 24 * z,
      positions = tankPowerBadgePositions(t, size, 1.5 * z, kinds.length)
    c.save()
    if (pass !== "counts")
      for (let i = 0; i < positions.length; i++) {
        const kind = kinds[i],
          position = positions[i]
        c.globalAlpha = expiryFadeAlpha(tankPowerBadgeLife(t, kind), kind === "starman" ? 1 : 3)
        c.drawImage(tankPowerBadgeImage(kind), position.x, position.y, size, size)
      }
    if (pass !== "icons")
      for (let i = 0; i < positions.length; i++) {
        const kind = kinds[i]
        c.globalAlpha = expiryFadeAlpha(tankPowerBadgeLife(t, kind), kind === "starman" ? 1 : 3)
        drawTankPowerBadgeCount(tankPowerBadgeCount(t, kind), positions[i], size, c, zoom)
      }
    c.restore()
  }
  function protectionRingAlpha(t) {
    // Fade only inside the remaining protection window; never imply extra grace.
    return expiryFadeAlpha(t.invulnerable || 0, 0.3)
  }
  function localSpawnGuideAlpha(t) {
    if (!t.alive || !t.human || t.survivalEnemy || !t.spawnProtected || !(t.invulnerable > 0)) return 0
    const stage = phase === "paused" ? pausedFrom : phase
    if (stage !== "countdown" && (stage !== "playing" || survivalBreak())) return 0
    if (!(t.id === localPlayerID() && !isSpectating()) && t.id !== secondaryID()) return 0
    return protectionRingAlpha(t)
  }
  function drawLocalSpawnGuide(t) {
    const alpha = localSpawnGuideAlpha(t)
    if (alpha <= 0) return
    const zoom = Math.max(0.05, scale),
      width = Math.max(2.5, 1.6 / zoom)
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.beginPath()
    ctx.arc(0, 0, 34, 0, TAU)
    ctx.strokeStyle = "#081015"
    ctx.lineWidth = width + 1.5 / zoom
    ctx.stroke()
    ctx.strokeStyle = paintColor(t.color)
    ctx.lineWidth = width
    ctx.stroke()
    ctx.restore()
  }
  function barrelRetraction(t) {
    const radius =
      t.power === "rapid"
        ? 3.5 / 3
        : t.power === "homing"
          ? 5
          : t.power === "grenade"
            ? 6
            : t.power === "laser"
              ? 3
              : 3.5
    let hit = rayWalls(t.x, t.y, Math.cos(t.angle) * 30, Math.sin(t.angle) * 30, radius),
      clearance = radius
    if (!hit && t.ghostTime > 0) {
      hit = rayWalls(t.x, t.y, Math.cos(t.angle) * 30, Math.sin(t.angle) * 30, 0)
      clearance = 0.5
    }
    return Net.barrelRetraction(t.recoil, hit?.t, clearance)
  }
  function paintTankTurret(c, t) {
    const recoil = t.barrelRetraction ?? barrelRetraction(t)
    if (recoil < 21) {
      c.fillStyle = paintColor("#0a121a")
      roundRect(c, 4 - recoil, -4.5, 26, 9, 2)
      c.fill()
      c.fillStyle = paintColor(t.color)
      c.fillRect(5 - recoil, -3, 23, 6)
      c.fillStyle = paintColor("#e4f0d98a")
      c.fillRect(26 - recoil, -3.5, 3, 7)
    }
    c.fillStyle = paintColor("#00000042")
    c.beginPath()
    c.arc(0, 2, 9.5, 0, TAU)
    c.fill()
    c.fillStyle = paintColor(t.color)
    c.beginPath()
    c.arc(0, 0, 9, 0, TAU)
    c.fill()
    c.strokeStyle = theme.outline
    c.lineWidth = 2
    c.stroke()
    c.fillStyle = paintColor("#172124")
    c.beginPath()
    c.arc(-1, 0, 3.2, 0, TAU)
    c.fill()
  }
  function drawTank(t, withLabel = true) {
    if (!t.alive) {
      ctx.save()
      ctx.translate(t.x, t.y)
      ctx.rotate(Net.bodyHeading(t))
      ctx.globalAlpha = 0.6
      ctx.fillStyle = paintColor("#091116")
      roundRect(ctx, -18, -16, 36, 32, 5)
      ctx.fill()
      ctx.strokeStyle = paintColor("#46545a")
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(-8, -8)
      ctx.lineTo(8, 8)
      ctx.moveTo(8, -8)
      ctx.lineTo(-8, 8)
      ctx.stroke()
      ctx.restore()
      return
    }
    const inv = t.invulnerable > 0,
      starman = t.starmanTime > 0
    ctx.save()
    ctx.translate(t.x, t.y)
    if (t.shield > 0) {
      ctx.strokeStyle = paintColor(POWER.shield.color)
      ctx.lineWidth = 1.6
      const count = shieldCount(t),
        pulse = reduceMotion ? 0 : Math.sin(fxTime * 4) * 0.6
      for (let ring = 0; ring < count; ring++) {
        ctx.globalAlpha = 0.78
        ctx.beginPath()
        ctx.arc(0, 0, 26 + ring * 4 + pulse, 0, TAU)
        ctx.stroke()
      }
      ctx.globalAlpha = 0.035
      ctx.fillStyle = paintColor(POWER.shield.color)
      ctx.beginPath()
      ctx.arc(0, 0, 26 + Math.max(0, count - 1) * 4, 0, TAU)
      ctx.fill()
      ctx.globalAlpha = 1
    } else if (inv && !starman) {
      ctx.strokeStyle = paintColor(theme.protection)
      ctx.lineWidth = 1.5
      ctx.globalAlpha = 0.35 * protectionRingAlpha(t)
      ctx.beginPath()
      ctx.arc(0, 0, 27, 0, TAU)
      ctx.stroke()
      ctx.globalAlpha = 1
    }
    if (starman) {
      const colors = ["#ff758f", "#f9ed75", "#79d878", "#62dcff", "#ba91ff"]
      ctx.lineWidth = 2.5
      for (let i = 0; i < colors.length; i++) {
        ctx.strokeStyle = colors[i]
        ctx.beginPath()
        ctx.arc(0, 0, 24, (i * TAU) / colors.length, ((i + 0.85) * TAU) / colors.length)
        ctx.stroke()
      }
    }
    drawLocalSpawnGuide(t)
    // Player halo keeps the controlled tank easy to find on a phone.
    if (t.id === localPlayerID()) {
      ctx.strokeStyle = paintColor(t.color)
      ctx.globalAlpha = 0.15
      ctx.lineWidth = 1
      ctx.setLineDash([3, 6])
      ctx.beginPath()
      ctx.arc(0, 0, 23, 0, TAU)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalAlpha = 1
    }
    ctx.rotate(Net.bodyHeading(t))
    if (t.speedTime > 0) {
      ctx.save()
      ctx.strokeStyle = paintColor(POWER.speed.color)
      ctx.lineWidth = 2
      ctx.globalAlpha = 0.65
      const stacks = speedCount(t)
      for (let n = 0; n < stacks; n++)
        for (const side of [-1, 1]) {
          const y = side * (8 + n * 2.2)
          ctx.beginPath()
          ctx.moveTo(-22, y)
          ctx.lineTo(-34 - n * 3 - (reduceMotion ? 0 : Math.sin(fxTime * 22 + n) * 5), y)
          ctx.stroke()
        }
      ctx.restore()
    }
    if (t.ghostTime > 0) {
      ctx.save()
      ctx.strokeStyle = paintColor(starman ? POWER.starman.color : POWER.ghost.color)
      ctx.lineWidth = 1.5
      ctx.setLineDash([3, 4])
      roundRect(ctx, -23, -21, 46, 42, 9)
      ctx.stroke()
      ctx.restore()
      ctx.globalAlpha = starman ? 0.84 : 0.58
    }
    drawCachedTankHull(t)
    ctx.rotate(t.angle - Net.bodyHeading(t))
    paintTankTurret(ctx, t)
    ctx.restore()
    const status = tankStatusLayout(t)
    drawTankPowerBadges(t, ctx, scale, withLabel ? "all" : "icons")
    if (withLabel) drawTankLabel(t, status)
    return status
  }
  function drawTankLabel(t, status = tankStatusLayout(t)) {
    if (!t.alive) return
    ctx.save()
    ctx.font = status.labelFont
    ctx.textAlign = "center"
    ctx.strokeStyle = "#fffef7"
    ctx.lineJoin = "round"
    ctx.lineWidth = 1.5 / scale
    ctx.fillStyle = "#182229"
    for (const [i, line] of status.lines.entries()) {
      const y = status.labelY + status.labelBaseline + i * status.lineHeight
      ctx.strokeText(line, status.x, y)
      ctx.fillText(line, status.x, y)
    }
    ctx.restore()
  }
  function powerIcon(kind, c = ctx) {
    const def = POWER[kind]
    if (!def) return
    c.fillStyle = def.color
    c.strokeStyle = def.color
    c.lineWidth = 2
    c.lineJoin = "round"
    c.lineCap = "round"
    if (kind === "rapid") {
      for (let i = 0; i < 3; i++) {
        const y = -6 + i * 6
        c.beginPath()
        c.moveTo(-9, y)
        c.lineTo(-3, y)
        c.stroke()
        c.beginPath()
        c.moveTo(0, y - 1.7)
        c.lineTo(6, y - 1.7)
        c.lineTo(9, y)
        c.lineTo(6, y + 1.7)
        c.lineTo(0, y + 1.7)
        c.closePath()
        c.fill()
      }
    } else if (kind === "scatter") {
      // Readable three-way spread: one fast shot fans into three pellets to the right.
      c.lineWidth = 2.4
      c.beginPath()
      c.moveTo(-10, 0)
      c.lineTo(-3, 0)
      c.lineTo(10, -7)
      c.moveTo(-3, 0)
      c.lineTo(10, 0)
      c.moveTo(-3, 0)
      c.lineTo(10, 7)
      c.stroke()
      c.lineWidth = 1.5
      c.globalAlpha = 0.55
      c.beginPath()
      c.moveTo(-12, -4)
      c.lineTo(-7, -4)
      c.moveTo(-12, 4)
      c.lineTo(-7, 4)
      c.stroke()
      c.globalAlpha = 1
      for (const y of [-7, 0, 7]) {
        c.beginPath()
        c.arc(10, y, 1.35, 0, TAU)
        c.fill()
      }
    } else if (kind === "homing") {
      c.beginPath()
      c.moveTo(0, -9)
      c.lineTo(4, -2)
      c.lineTo(3, 5)
      c.lineTo(0, 3)
      c.lineTo(-3, 5)
      c.lineTo(-4, -2)
      c.closePath()
      c.stroke()
      c.beginPath()
      c.moveTo(-3, 2)
      c.lineTo(-7, 7)
      c.moveTo(3, 2)
      c.lineTo(7, 7)
      c.moveTo(0, 6)
      c.lineTo(0, 9)
      c.stroke()
    } else if (kind === "laser") {
      // A compact emitter and one narrow beam; no radial impact burst.
      c.lineWidth = 1.6
      c.strokeRect(-11, -5, 6, 10)
      c.fillRect(-5, -3, 3, 6)
      c.beginPath()
      c.moveTo(-8, -2)
      c.lineTo(-8, 2)
      c.stroke()
      c.globalAlpha = 0.28
      c.lineWidth = 5
      c.beginPath()
      c.moveTo(-1, 0)
      c.lineTo(11, 0)
      c.stroke()
      c.globalAlpha = 1
      c.lineWidth = 1.8
      c.beginPath()
      c.moveTo(-1, 0)
      c.lineTo(11, 0)
      c.stroke()
    } else if (kind === "grenade") {
      c.beginPath()
      c.arc(0, 2, 6, 0, TAU)
      c.stroke()
      c.strokeRect(-2, -7, 4, 3)
      c.beginPath()
      c.moveTo(1, -8)
      c.quadraticCurveTo(6, -11, 8, -5)
      c.stroke()
      c.fillRect(-1, 0, 2, 4)
    } else if (kind === "ghost") {
      c.beginPath()
      c.moveTo(-8, 9)
      c.lineTo(-8, -2)
      c.bezierCurveTo(-8, -12, 8, -12, 8, -2)
      c.lineTo(8, 9)
      c.lineTo(4, 6)
      c.lineTo(0, 9)
      c.lineTo(-4, 6)
      c.closePath()
      c.stroke()
      for (const x of [-3, 3]) {
        c.beginPath()
        c.arc(x, -1, 1.2, 0, TAU)
        c.fill()
      }
    } else if (kind === "starman") {
      c.beginPath()
      for (let i = 0; i < 10; i++) {
        const angle = (i * TAU) / 10 - Math.PI / 2,
          radius = i % 2 ? 4.5 : 10
        const x = radius * Math.cos(angle),
          y = radius * Math.sin(angle)
        if (i) c.lineTo(x, y)
        else c.moveTo(x, y)
      }
      c.closePath()
      c.stroke()
    } else if (kind === "cannon") {
      c.beginPath()
      c.arc(4, 0, 5, 0, TAU)
      c.fill()
      c.beginPath()
      c.moveTo(-10, -4)
      c.lineTo(-5, -4)
      c.moveTo(-12, 0)
      c.lineTo(-4, 0)
      c.moveTo(-10, 4)
      c.lineTo(-5, 4)
      c.stroke()
    } else if (kind === "speed") {
      for (const x of [-5, 2]) {
        c.beginPath()
        c.moveTo(x - 2, -7)
        c.lineTo(x + 4, 0)
        c.lineTo(x - 2, 7)
        c.stroke()
      }
    } else {
      c.beginPath()
      c.moveTo(0, -8)
      c.lineTo(7, -5)
      c.lineTo(6, 3)
      c.quadraticCurveTo(4, 7, 0, 9)
      c.quadraticCurveTo(-4, 7, -6, 3)
      c.lineTo(-7, -5)
      c.closePath()
      c.stroke()
    }
  }
  function renderPowerLegend() {
    // Prepare the same small badge sprites during setup, before a pickup needs
    // them in the active frame. Repeated layout changes reuse these images.
    for (const kind of Object.keys(POWER)) tankPowerBadgeImage(kind)
    for (const icon of document.querySelectorAll("canvas[data-power-icon]")) {
      const kind = icon.dataset.powerIcon,
        def = POWER[kind]
      if (!def) continue
      const pixelRatio = Math.min(window.devicePixelRatio || 1, WEBKIT_ENGINE ? 2 : 3),
        size = Math.round(26 * pixelRatio)
      const stamp = kind + ":" + Theme.resolved
      if (icon.width === size && icon.dataset.drawn === stamp) continue
      icon.width = icon.height = size
      icon.dataset.drawn = stamp
      icon.parentElement.style.color = paintColor(def.color)
      const c = icon.getContext("2d")
      if (!c) continue
      c.setTransform(size / 26, 0, 0, size / 26, size / 2, size / 2)
      powerIcon(kind, c)
    }
  }
  function drawPickup(p, c = ctx, clock = fxTime) {
    const def = POWER[p.type]
    if (!def) return
    const pulse = reduceMotion ? 0.5 : Math.sin(clock * 3 + p.x) * 0.5 + 0.5
    c.save()
    c.translate(p.x, p.y)
    c.globalAlpha = powerExpiryAlpha(p.life, 3, clock)
    c.shadowColor = "#20221e30"
    c.shadowBlur = combatPrefs.performance || WEBKIT_ENGINE ? 0 : 2
    c.fillStyle = paintColor("#152126")
    c.strokeStyle = paintColor(def.color)
    c.lineWidth = 1.5
    roundRect(c, -13, -13, 26, 26, 6)
    c.fill()
    c.stroke()
    c.shadowBlur = 0
    c.globalAlpha *= 0.2
    roundRect(c, -18 - pulse, -18 - pulse, 36 + pulse * 2, 36 + pulse * 2, 9)
    c.stroke()
    c.globalAlpha = p.life < 3 ? 0.7 : 1
    c.fillStyle = paintColor(def.color)
    powerIcon(p.type, c)
    c.restore()
  }
  const cannonTrailCache = new Map()
  let useCannonTrailCache = true
  function drawCannonTrail(b, c) {
    const trail = b.trail,
      count = trail?.length || 0
    if (
      !useCannonTrailCache ||
      count < 6 ||
      count > 11 ||
      typeof c.getTransform !== "function" ||
      c.shadowBlur
    )
      return false
    const first = trail[0],
      last = trail[count - 1],
      dx = last.x - first.x,
      dy = last.y - first.y,
      length = Math.hypot(dx, dy),
      step = length / (count - 1)
    if (!(step > 0.01 && step < 64)) return false
    const ux = dx / length,
      uy = dy / length
    for (let i = 1; i < count; i++) {
      const x = trail[i].x - first.x,
        y = trail[i].y - first.y
      if (Math.abs(x * uy - y * ux) > 0.001 || Math.abs(x * ux + y * uy - step * i) > 0.001) return false
    }
    const transform = c.getTransform(),
      ratio = transform && Math.hypot(transform.a, transform.b)
    if (!(
      ratio >= 0.05 &&
      ratio <= 4 &&
      Math.abs(ratio - Math.hypot(transform.c, transform.d)) <= 1e-6 &&
      Math.abs(transform.a * transform.c + transform.b * transform.d) <= 1e-6 * ratio * ratio
    ))
      return false
    const spacing = Math.round(step * 10000) / 10000,
      pixels = Math.round(ratio * 20000) / 10000,
      color = paintColor(b.color),
      key = color + ":" + count + ":" + spacing + ":" + pixels
    let image = cannonTrailCache.get(key)
    if (!image) {
      const width = Math.ceil(((count - 1) * spacing + 12) * pixels) + 4,
        height = Math.ceil(12 * pixels) + 4
      if (width * height > 65536) return false
      image = document.createElement("canvas")
      image.width = width
      image.height = height
      const g = image.getContext("2d")
      if (!g) return false
      g.setTransform(pixels, 0, 0, pixels, 6 * pixels + 2, 6 * pixels + 2)
      g.strokeStyle = color
      g.lineWidth = 12
      g.lineCap = "round"
      for (let i = 1; i < count; i++) {
        g.globalAlpha = (i / count) * 0.23
        g.beginPath()
        g.moveTo((i - 1) * spacing, 0)
        g.lineTo(i * spacing, 0)
        g.stroke()
      }
      if (cannonTrailCache.size >= 48) cannonTrailCache.delete(cannonTrailCache.keys().next().value)
      cannonTrailCache.set(key, image)
    }
    // Preserve per-bullet layering and the original alpha of overlapping steps.
    c.save()
    c.globalAlpha = 1
    c.translate(first.x, first.y)
    c.rotate(Math.atan2(dy, dx))
    c.drawImage(image, -6 - 2 / pixels, -6 - 2 / pixels, image.width / pixels, image.height / pixels)
    c.restore()
    return true
  }
  function rapidTracerScale(b, wallQuery) {
    const v = Math.hypot(b.vx, b.vy) || 1
    let f = (8 * clamp(v / MACHINE_SPEED, 1, 2)) / v
    wallQuery ||= typeof projectileWall === "function" ? projectileWall : null
    if (v > MACHINE_SPEED + 1e-7 && typeof wallQuery === "function") {
      const hit = wallQuery("rapid", b.x, b.y, -b.vx * f, -b.vy * f, b.r)
      if (hit) f *= clamp(hit.t ?? hit.fraction, 0, 1)
    }
    return f
  }
  function drawBullet(
    b,
    c = ctx,
    clock = fxTime,
    cacheTrail = false,
    wallQuery = null,
    cannonTrailAlpha = 0.23,
  ) {
    if (b.kind === "rapid") {
      c.save()
      c.strokeStyle = paintColor(b.color)
      c.lineWidth = b.r * 2
      c.lineCap = "round"
      const f = rapidTracerScale(b, wallQuery)
      c.globalAlpha = 0.55
      c.beginPath()
      c.moveTo(b.x - b.vx * f, b.y - b.vy * f)
      c.lineTo(b.x, b.y)
      c.stroke()
      c.globalAlpha = 1
      c.fillStyle = paintColor(b.color)
      c.beginPath()
      c.arc(b.x, b.y, b.r, 0, TAU)
      c.fill()
      c.restore()
      return
    }
    c.save()
    c.lineWidth = b.kind === "cannon" ? 12 : b.kind === "homing" ? 4 : 3
    c.lineCap = "round"
    c.strokeStyle = paintColor(b.color)
    const trail = b.trail,
      trailAlpha = b.kind === "cannon" ? cannonTrailAlpha : 0.23
    if (!(cacheTrail && b.kind === "cannon" && cannonTrailAlpha === 0.23 && drawCannonTrail(b, c)))
      for (let i = 1; i < (trail?.length || 0); i++) {
        c.globalAlpha = (i / trail.length) * trailAlpha
        c.beginPath()
        c.moveTo(trail[i - 1].x, trail[i - 1].y)
        c.lineTo(trail[i].x, trail[i].y)
        c.stroke()
      }
    c.globalAlpha = 1
    c.translate(b.x, b.y)
    c.shadowBlur = 0
    const standard = !b.kind || b.kind === "normal"
    c.fillStyle = standard ? "#252822" : paintColor(b.color)
    if (b.kind === "homing") {
      c.rotate(Math.atan2(b.vy, b.vx))
      c.beginPath()
      c.moveTo(10, 0)
      c.lineTo(-4, -5)
      c.lineTo(-8, -8)
      c.lineTo(-6, 0)
      c.lineTo(-8, 8)
      c.lineTo(-4, 5)
      c.closePath()
      c.fill()
      c.shadowBlur = 0
      c.fillStyle = paintColor("#fff6e5")
      c.fillRect(-1, -1.5, 6, 3)
      c.fillStyle = paintColor(POWER.homing.color)
      c.globalAlpha = 0.8
      c.beginPath()
      c.moveTo(-7, -3)
      c.lineTo(-16 - (reduceMotion ? 0 : Math.sin(clock * 30) * 4), 0)
      c.lineTo(-7, 3)
      c.fill()
    } else if (b.kind === "grenade") {
      c.fillStyle = paintColor("#253039")
      c.strokeStyle = paintColor(b.color)
      c.lineWidth = 2
      c.beginPath()
      c.arc(0, 0, 6, 0, TAU)
      c.fill()
      c.stroke()
      c.shadowBlur = 0
      c.strokeStyle = paintColor(POWER.grenade.color)
      c.beginPath()
      c.arc(0, 0, 10, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(b.life / GRENADE_FUSE, 0, 1))
      c.stroke()
      c.fillStyle = paintColor(b.life < 0.5 ? "#fff5da" : POWER.grenade.color)
      c.beginPath()
      c.arc(0, -2, b.life < 0.5 ? 3 : 2, 0, TAU)
      c.fill()
    } else {
      c.beginPath()
      c.arc(0, 0, b.r + (b.kind === "cannon" ? 4 : 1), 0, TAU)
      c.fill()
      c.shadowBlur = 0
      c.fillStyle = standard ? "#474a40" : paintColor("#fbffe8")
      c.beginPath()
      c.arc(0, 0, b.r * 0.6, 0, TAU)
      c.fill()
    }
    c.restore()
  }
  function drawBullets(items, c = ctx, clock, wallQuery = null, cannonTrailAlpha = 0.23) {
    // A sustained machine gun battle can have hundreds of rounds. Stroke and
    // fill one path per color instead of two draw calls for every projectile.
    if (items.length < 32) {
      for (const b of items) drawBullet(b, c, clock, false, wallQuery, cannonTrailAlpha)
      return
    }
    const streams = new Map()
    for (const b of items)
      if (b.kind === "rapid") {
        let stream = streams.get(b.color)
        if (!stream) {
          stream = []
          streams.set(b.color, stream)
        }
        stream.push(b)
      }
    for (const [color, stream] of streams) {
      c.save()
      c.strokeStyle = c.fillStyle = paintColor(color)
      c.lineWidth = stream[0].r * 2
      c.lineCap = "round"
      c.globalAlpha = 0.55
      c.beginPath()
      for (const b of stream) {
        const f = rapidTracerScale(b, wallQuery)
        c.moveTo(b.x - b.vx * f, b.y - b.vy * f)
        c.lineTo(b.x, b.y)
      }
      c.stroke()
      c.globalAlpha = 1
      c.beginPath()
      for (const b of stream) {
        c.moveTo(b.x + b.r, b.y)
        c.arc(b.x, b.y, b.r, 0, TAU)
      }
      c.fill()
      c.restore()
    }
    for (const b of items) if (b.kind !== "rapid") drawBullet(b, c, clock, true, null, cannonTrailAlpha)
  }
  function localMovementInput(t) {
    const primary = mode === "room" ? t.localIndex !== 1 : t.id === 0,
      index = primary ? 0 : 1,
      mouse = index === (hardwareUsesP2() ? 1 : 0)
    const left = heldAction(index, "left"),
      right = heldAction(index, "right")
    const snap = primary && directAim.active,
      independent = snap && directAim.independent,
      aim = snap && !independent ? directAim.angle : null
    const input = {
      forward: heldAction(index, "forward"),
      reverse: heldAction(index, "reverse"),
      left,
      right,
      fire: false,
      stickX: aim !== null ? Math.cos(aim) : primary ? stick.x : 0,
      stickY: aim !== null ? Math.sin(aim) : primary ? stick.y : 0,
      aimOnly: aim !== null,
      snapAim: snap && !independent,
      touchAim: primary && stick.mag > 0.1 && stick.assisted,
    }
    const pad = gamepadInput(index),
      padSteering = pad && (Math.hypot(pad.stickX, pad.stickY) > 0.1 || pad.left || pad.right)
    if (independent)
      Object.assign(input, Net.fireAimInput(Math.cos(directAim.angle), Math.sin(directAim.angle)))
    else if (!snap && mouse && (!primary || stick.mag <= 0.1) && !padSteering) {
      const heading = mouseAimHeading(t)
      if (heading !== null) Object.assign(input, Net.fireAimInput(Math.cos(heading), Math.sin(heading)))
    }
    return pad ? window.leqraGamepads.merge(input, pad, primary && (snap || stick.mag > 0.1)) : input
  }
  function advanceLocalRenderTank(pose, span, input) {
    pose.starmanTime = Math.max(0, (pose.starmanTime || 0) - span)
    pose.speedTime = Math.max(0, (pose.speedTime || 0) - span)
    if (!pose.speedTime) pose.speedStacks = 0
    advanceGhost(pose, span)
    const x = pose.x,
      y = pose.y
    humanControl(pose, span, true, input)
    pose.track = (pose.track || 0) + Math.hypot(pose.x - x, pose.y - y)
  }
  function localTankPose(t, remaining) {
    if (!t.alive) return t
    if (t.human) {
      const presenters = (localTankPose.presenters ||= new Map())
      let presenter = presenters.get(t.id)
      if (!presenter) {
        presenter = new Net.MotionPresenter()
        presenters.set(t.id, presenter)
      }
      return presenter.render(
        t,
        localMovementInput(t),
        remaining,
        localTick,
        moveTank,
        1 / 120,
        advanceLocalRenderTank,
      )
    }
    const pose = { ...t }
    moveTank(pose, (t.vx || 0) * remaining, (t.vy || 0) * remaining)
    pose.angle += (t.renderTurn || 0) * remaining
    pose.track = (t.track || 0) + Math.hypot(pose.x - t.x, pose.y - t.y)
    return pose
  }
  function render(paint = true) {
    const flights = mode !== "online" && typeof fire !== "undefined" && fire.flights
    if (!paint) {
      if (flights) {
        flights.sample(time / Net.STEP, performance.now())
        flights.observe(bullets)
        flights.flush()
      }
      return
    }
    const simulationTanks = tanks,
      simulationBullets = bullets
    const extra = flights ? flights.sample(time / Net.STEP, performance.now()) : null
    if (mode !== "online" && phase === "playing" && !survivalBreak()) {
      tanks = tanks.map((t) => localTankPose(t, accumulator))
      bullets = bullets.map((b) => projectOnlineBullet(b, accumulator, 1 / 120))
    }
    if (flights) {
      tanks = tanks.map((t) =>
        flights.visualTank(
          simulationTanks.find((n) => n.id === t.id),
          t,
          null,
          performance.now(),
          moveTank,
        ),
      )
      flights.observe(bullets)
      if (extra.length) bullets = [...bullets, ...extra.map((b) => ({ ...b, color: COLORS[b.colorIndex] }))]
      flights.flush()
    }
    try {
      renderArena()
    } finally {
      tanks = simulationTanks
      bullets = simulationBullets
    }
  }
  function renderArena() {
    // Resizing clears the bitmap; keep that clear and the redraw in one frame.
    syncCanvasSize()
    if (typeof wrap !== "undefined" && wrap.style) syncTankLabelSize(wrap, scale)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = paintColor(theme.arena)
    ctx.fillRect(0, 0, cssW, cssH)
    // Subtle registration marks in the letterbox area.
    ctx.strokeStyle = paintColor(theme.registration)
    ctx.lineWidth = 1
    const mx = offsetX - 6,
      my = offsetY - 6,
      mw = W * scale + 12,
      mh = H * scale + 12
    for (const [x, y, sx, sy] of [
      [mx, my, 1, 1],
      [mx + mw, my, -1, 1],
      [mx, my + mh, 1, -1],
      [mx + mw, my + mh, -1, -1],
    ]) {
      ctx.beginPath()
      ctx.moveTo(x + sx * 9, y)
      ctx.lineTo(x, y)
      ctx.lineTo(x, y + sy * 9)
      ctx.stroke()
    }
    let sx = 0,
      sy = 0
    if (shake > 0) {
      sx = rnd(-1, 1) * shake * 12
      sy = rnd(-1, 1) * shake * 12
    }
    ctx.translate(offsetX + sx, offsetY + sy)
    ctx.scale(scale, scale)
    if (mapCanvas) ctx.drawImage(mapCanvas, 0, 0, W, H)
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, W, H)
    ctx.clip()
    drawObjectives()
    for (const p of pickups) drawPickup(p)
    drawAimingGuides()
    drawFlags()
    for (const t of tanks) tankLabelLayoutScratch[t.id] = drawTank(t, false)
    drawMissileWarnings()
    drawBullets(bullets)
    drawLasers()
    for (const r of rings) {
      const progress = 1 - r.life / r.maxLife
      ctx.strokeStyle = paintColor(r.color)
      ctx.lineWidth = 2 * (1 - progress) + 0.5
      if (r.outline) {
        ctx.save()
        ctx.translate(r.x, r.y)
        ctx.beginPath()
        r.outline.forEach((p, i) => {
          if (i) ctx.lineTo(p.x, p.y)
          else ctx.moveTo(p.x, p.y)
        })
        ctx.closePath()
        ctx.globalAlpha = (1 - progress) * 0.19
        ctx.fillStyle = paintColor(r.color)
        ctx.fill()
        ctx.globalAlpha = (1 - progress) * 0.75
        ctx.stroke()
        ctx.restore()
      } else {
        ctx.globalAlpha = (1 - progress) * 0.75
        ctx.beginPath()
        ctx.arc(r.x, r.y, 10 + progress * r.max, 0, TAU)
        ctx.stroke()
      }
    }
    for (const p of particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.max)
      ctx.fillStyle = paintColor(p.color)
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size)
    }
    ctx.globalAlpha = 1
    ctx.restore()
    // Labels can use the canvas margin and move apart when nearby tanks converge.
    placeTankLabels(
      tanks
        .filter((t) => t.alive)
        .map((t) => ({
          id: t.id,
          local: t.id === localPlayerID() || t.id === secondaryID(),
          layout: tankLabelLayoutScratch[t.id],
        })),
      {
        left: (2 - offsetX) / scale,
        right: (cssW - 2 - offsetX) / scale,
        top: (2 - offsetY) / scale,
        bottom: (cssH - 2 - offsetY) / scale,
      },
      scale,
    )
    for (const t of tanks) if (t.alive) drawTankLabel(t, tankLabelLayoutScratch[t.id])
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, W, H)
    ctx.clip()
    for (const t of tanks) drawTankPowerBadges(t, ctx, scale, "counts")
    ctx.restore()
  }
  function browserGamepads() {
    if (!gamepadEnabled) return null
    let pads
    try {
      pads = navigator.getGamepads?.()
    } catch (_) {}
    return (pads && Array.prototype.some.call(pads, Boolean)) || gamepads.slots.some(Boolean)
      ? pads || []
      : null
  }
  function sampleGamepads(pads, context, primary, secondary, canPause) {
    const focused = !document.hidden && document.hasFocus?.() !== false
    return gamepads.sample(pads, focused ? context : "", primary, secondary, focused && canPause)
  }
  function gamepadDialogBlocked(...allowed) {
    return [...document.querySelectorAll("dialog[open]")].some((dialog) => !allowed.includes(dialog.id))
  }
  function pollFiniteGamepads() {
    if ($("introTourDialog").open && !$("introTourPractice").hidden) return
    const pads = browserGamepads()
    if (!pads) return
    const permitted = !gamepadDialogBlocked() && !chatHasFocus()
    const playable =
      permitted &&
      phase === "playing" &&
      !online.menu &&
      !survivalBreak() &&
      (mode !== "online" || online.connected)
    const canPause =
      permitted &&
      ["countdown", "playing", "roundOver", "paused"].includes(phase) &&
      (mode !== "online" || online.connected)
    const before = [primaryFireHeld(), secondaryFireHeld()]
    if (sampleGamepads(pads, playable ? "finite" : "", !isSpectating(), hasLocalP2(), canPause)) {
      togglePause()
      return
    }
    const after = [primaryFireHeld(), secondaryFireHeld()]
    if (before[0] === after[0] && before[1] === after[1]) return
    if (mode === "online") {
      sendOnlineInput(true)
      return
    }
    if (!playable) return
    for (const [seat, id] of [localPlayerID(), secondaryID()].entries())
      if (id !== undefined && after[seat] && !before[seat]) {
        initAudio()
        firePresses.add(id)
      }
  }
  function frame(now) {
    if (typeof settingsResetActive !== "undefined" && settingsResetActive) return
    if (!lastFrame) lastFrame = now
    const elapsed = clamp((now - lastFrame) / 1000, 0, 0.1)
    lastFrame = now
    if ((globalThis.window?.bojiHome?.isHome() && mode !== "online") || $("infiniteArena").open) {
      requestAnimationFrame(frame)
      return
    }
    pollFiniteGamepads()
    const workStart = performance.now()
    if (mode === "online") {
      accumulator = 0
      onlineUpdate(elapsed)
      renderOnlineMotion(elapsed, now)
    } else {
      accumulator += elapsed
      let steps = 0
      while (accumulator >= 1 / 120 && steps < 12) {
        update(1 / 120)
        accumulator -= 1 / 120
        steps++
      }
    }
    flushMatchPresentation(now)
    syncFiniteStarmanAudio()
    if ($("introTourDialog").open) render(false)
    else {
      updateCombatFeedback()
      render()
      sampleFrame(now, performance.now() - workStart)
    }
    requestAnimationFrame(frame)
  }
  // Online play: the server owns the world. This client sends controls only.
  // Remote entities interpolate snapshots; the local tank predicts movement and
  // reconciles to authoritative positions. Predictions never award hits or points.
  function setNetStatus(text, error = false) {
    $("netStatus").textContent = text
    $("netStatus").classList.toggle("error", error)
  }
  function netBusy(busy) {
    $("joinRoomBtn").disabled = busy
    $("homeGuestJoinBtn").disabled = busy
    $("homeJoinLoginBtn").disabled = busy
  }
  const MAX_ROOM_RUNES = 128
  function cleanRoomCode(value) {
    const code = String(value ?? "").replace(/^[\s\u0085]+|[\s\u0085]+$/gu, "")
    return /^[A-HJ-NP-Z2-9]{6}$/i.test(code) ? code.toUpperCase() : code
  }
  function validRoomCode(code) {
    return (
      typeof code === "string" &&
      [...code].length > 0 &&
      [...code].length <= MAX_ROOM_RUNES &&
      !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cs}]/u.test(code) &&
      /[^\s\p{Cf}]/u.test(code)
    )
  }
  function onlineInviteURL(watch = false) {
    const url = new URL(location.href)
    url.search = ""
    url.hash = ""
    url.searchParams.set("room", online.code)
    if (watch) url.searchParams.set("spectate", "1")
    return url
  }
  function syncOnlineURL() {
    if (!online.connected || !online.code) return
    // Change the address without navigation, socket reconnect, or a new history entry.
    try {
      const url = onlineInviteURL(!!online.spectating)
      if (online.guestPlayer) url.hash = "guest"
      history.replaceState(history.state, "", url.href)
    } catch (_) {}
  }

  function storeOnlineSession() {
    if (!online.connected || !online.code || !online.token) return
    try {
      sessionStorage.setItem(
        "leqra.session",
        JSON.stringify({
          code: online.code,
          token: online.token,
          name: roomMember(online.id)?.name || $("pilotName").value,
          spectating: !!online.spectating,
          guestPlayer: !!online.guestPlayer,
          paired: online.paired,
          localSetup: online.localSetupToken === online.token,
          at: Date.now(),
        }),
      )
    } catch (_) {}
  }
  function forgetOnlineSession() {
    try {
      sessionStorage.removeItem("leqra.session")
    } catch (_) {}
  }
  function acceptOnlineRoomCode(code, announce = true, rerender = true) {
    code = cleanRoomCode(code)
    if (!validRoomCode(code) || code === online.code) return
    const old = online.code
    online.code = code
    if (online.roomData) online.roomData.code = code
    if (roomChat.code === old) roomChat.code = code
    online.roomRenamePending = false
    if ($("inviteDialog")?.open) syncInviteFallback()
    $("roomCodeDisplay").textContent = code
    $("joinCode").value = code
    if ($("onlineRoomCode") && document.activeElement !== $("onlineRoomCode"))
      $("onlineRoomCode").value = code
    syncOnlineURL()
    storeOnlineSession()
    if (rerender) renderOnlineRoom()
    if (announce) toast("房间已改名， " + code, 2.4)
  }
  function submitRoomRename(e) {
    e?.preventDefault()
    if (mode !== "online" || !online.connected || online.roomRenamePending) return
    const r = roomData(),
      me = r ? roomMember(localPlayerID(), r) : null
    if (!r || r.host !== localPlayerID() || r.queue || r.matchmaking || r.awayMatch) return
    const code = cleanRoomCode($("onlineRoomCode").value)
    if (!validRoomCode(code)) {
      $("roomStatus").textContent = "房间名称须为单行 1–128 个字符。"
      $("onlineRoomCode").focus()
      return
    }
    if (code === online.code) {
      $("onlineRoomCode").value = online.code
      return
    }
    online.roomRenamePending = true
    $("onlineRoomCode").disabled = true
    $("roomStatus").textContent = "正在更改房间名称…"
    if (!sendOnline({ type: "rename_room", code })) {
      online.roomRenamePending = false
      $("onlineRoomCode").disabled = false
      $("roomStatus").textContent = "连接不可用，房间名称未更改。"
    }
  }
  function sendOnline(value) {
    const ws = online.socket
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    const busy = ws.bufferedAmount > 4096
    if (busy && value.type !== "lobby" && value.type !== "leave") return false
    try {
      const data = JSON.stringify(value)
      if (busy && data.length > 128) return false
      ws.send(data)
      return true
    } catch (_) {
      return false
    }
  }
  // Host moderation is only UI here: the Go server independently checks identity,
  // host authority, room scope, and the seat incarnation again on every request.
  function roomKickDisabled(r = roomData()) {
    return (
      !r ||
      r.host !== localPlayerID() ||
      !!r.queue ||
      !!r.matchmaking ||
      !!r.awayMatch ||
      !!online.kickPending ||
      (mode === "online" ? !online.connected : !["lobby", "matchOver"].includes(r.phase))
    )
  }
  function cancelKick() {
    const pending = online.kickPending
    if (pending) clearTimeout(pending.timer)
    online.kickPending = null
    if ($("kickDialog").open) $("kickDialog").close()
    $("confirmKickBtn").disabled = false
    $("confirmKickBtn").textContent = "移除玩家"
    const disabled = roomKickDisabled()
    document.querySelectorAll("[data-kick-target]").forEach((b) => (b.disabled = disabled))
  }
  function requestKick(player) {
    const r = roomData(),
      self = localPlayerID()
    if (roomKickDisabled(r) || player.id === self) return
    const current = roomMembers(r).find((p) => p.id === player.id && p.member === player.member)
    if (!current) return
    clearInput()
    sendOnlineInput(true)
    online.kickPending = { id: current.id, member: current.member, name: current.name, timer: 0, sent: false }
    if (current.kind === "bot") {
      confirmKick()
      return
    }
    $("kickDescription").innerHTML = "移除 " + roomPlayerIdentityHTML(current, r) + " 的房间席位？"
    $("kickNotice").textContent =
      current.kind === "bot" || current.kind === "local"
        ? "此参与者将被移除，房间可以添加其他坦克。"
        : current.spectating
          ? "此观战者将离场，自动重连会停止。之后仍可重新加入。"
          : "移除后，该玩家的坦克会离场，自动重连会停止。玩家之后仍可重新加入。"
    $("confirmKickBtn").disabled = false
    $("confirmKickBtn").textContent = current.kind === "human" ? "移除玩家" : "移除"
    $("kickDialog").showModal()
    $("cancelKickBtn").focus({ preventScroll: true })
  }
  function confirmKick() {
    if (mode === "room") {
      const pending = online.kickPending
      if (!pending) return
      const removed = localRoom.players.find((p) => p.id === pending.id && p.member === pending.member)
      if (removed && !removed.spectating) clearLocalSeat(removed.id)
      localRoom.players = localRoom.players.filter((p) => p !== removed)
      cancelKick()
      refreshLocalRoles()
      return
    }
    const pending = online.kickPending,
      r = online.roomData
    if (!pending || pending.sent) return
    if (
      !online.connected ||
      !r ||
      r.host !== online.id ||
      !roomMembers(r).some((p) => p.id === pending.id && p.member === pending.member)
    ) {
      cancelKick()
      toast("房间已变化，请检查当前阵容。", 3)
      return
    }
    if (!sendOnline({ type: "kick", target: pending.id, member: pending.member })) {
      cancelKick()
      toast("未能发送移除请求，请检查连接。", 3)
      return
    }
    pending.sent = true
    $("confirmKickBtn").disabled = true
    $("confirmKickBtn").textContent = "REMOVING…"
    document.querySelectorAll("[data-kick-target]").forEach((b) => (b.disabled = true))
    pending.timer = setTimeout(() => {
      if (online.kickPending !== pending) return
      cancelKick()
      toast("没有收到确认，请检查阵容后重试。", 3)
    }, 5000)
  }
  function receiveKick(msg) {
    const code = msg.room || online.code
    const guest = online.guestPlayer
    // Mark this tab so a stale invite URL/refresh cannot immediately auto-join again.
    // Explicit Create/Join still works: kicking is removal, not an identity/IP ban.
    try {
      sessionStorage.setItem("leqra.kicked", code)
    } catch (_) {}
    leaveOnline()
    if (guest) openGuestRoom(code)
    else openOnline()
    online.manual = true
    $("joinCode").value = code
    setNetStatus(msg.message || "房主已将你移出房间，自动重连已停止。", true)
  }
  function makeKickButton(player) {
    const button = document.createElement("button")
    button.type = "button"
    button.className = "kick-button"
    button.textContent = player.kind === "bot" || player.kind === "local" ? "移除" : "移除"
    button.dataset.kickTarget = player.id
    button.dataset.kickMember = player.member
    const identity = roomPlayerIdentity(player)
    button.setAttribute("aria-label", "移除 " + identity.label)
    button.title = "移除 " + identity.label + " 的房间席位"
    button.disabled = roomKickDisabled()
    button.addEventListener("click", () => requestKick(player))
    return button
  }
  function makeColorSelect(value, onchange, label, inherit = false, id = null) {
    const box = document.createElement("div")
    box.className = "palette-select"
    box.title = label
    const chip = document.createElement("i")
    chip.className = "palette-chip"
    chip.setAttribute("aria-hidden", "true")
    const select = document.createElement("select")
    select.setAttribute("aria-label", label)
    if (id !== null) select.dataset.tankColor = id
    if (inherit) {
      const o = document.createElement("option")
      o.value = -1
      o.textContent = "默认"
      select.append(o)
    }
    Theme.colorNames.forEach((name, i) => {
      const o = document.createElement("option")
      o.value = i
      o.textContent = name
      select.append(o)
    })
    select.value = String(value)
    const update = () => {
      const i = Number(select.value)
      chip.style.background =
        i < 0
          ? paintColor(roomMember(id)?.color || teamColor(id ?? 0, roomMember(id)?.team || 0))
          : Theme.colors[i]
    }
    update()
    select.onchange = () => {
      update()
      onchange(Number(select.value))
    }
    box.append(chip, select)
    return box
  }
  function canEditTankPaint(player, r) {
    const rules = r.rules || currentRules()
    if (
      player.guestPlayer ||
      rules.teamMode !== "ffa" ||
      r.infinityActive ||
      !["lobby", "matchOver"].includes(r.phase)
    )
      return false
    const me = localPlayerID(),
      host = r.host === me
    if (player.id === me) return true
    if (player.kind === "local" && player.owner === me) return true
    return host && player.kind === "bot"
  }
  function roomPlayerIdentity(player, r = roomData()) {
    if (!player) return pilotIdentity(0, null)
    const color =
      player.color ||
      (player.spectating &&
        r?.rules?.teamMode === "ffa" &&
        !(player.team > 0) &&
        !(Number.isInteger(player.colorIndex) && player.colorIndex >= 0 && player.colorIndex < 8) &&
        player.spectatorColor) ||
      teamColor(player.id, player.team, player.colorIndex, r.rules)
    if (player.kind === "bot" || player.bot || player.survivalEnemy || player.human === false)
      return {
        name: player.name,
        label:
          (typeof window !== "undefined" && window.leqraCallsigns?.botName(player.name, true)) || player.name,
        color,
      }
    if (!isDeviceLocalPilot(player, r)) return { name: player.name, label: player.name, color }
    const paired =
      player.kind === "local" || roomMembers(r).some((p) => p.kind === "local" && p.owner === player.id)
    return pilotIdentity(player.kind === "local" ? 1 : 0, { ...player, color }, paired)
  }
  function isDeviceLocalPilot(player, r = roomData()) {
    if (!player || player.kind === "bot" || player.bot || player.survivalEnemy || player.human === false)
      return false
    if (mode === "duel") return true
    const self = localPlayerID(),
      owned = roomMembers(r).filter((p) => p.id === self || (p.kind === "local" && p.owner === self))
    if (player.member) return owned.some((p) => p.member === player.member)
    return (player.seat ?? player.id) === self || (player.kind === "local" && player.owner === self)
  }
  function roomPlayerIdentityHTML(player, r = roomData()) {
    const identity = roomPlayerIdentity(player, r)
    return (
      '<span class="pilot-identity' +
      (isDeviceLocalPilot(player, r) ? " local-pilot" : "") +
      '" style="color:' +
      paintColor(identity.color) +
      '">' +
      escapeHTML(identity.label) +
      "</span>"
    )
  }
  function roomPlayerStatus(player, r) {
    const self = player.id === localPlayerID(),
      host = player.id === r.host,
      guest = player.guestAgent ? "游客 Agent，" : player.guestPlayer ? "游客，" : "",
      showReadiness =
        mode === "online" &&
        ((!self && !host) || (host && !!player.script)) &&
        !player.spectating &&
        !r.queue &&
        !r.matchmaking &&
        !r.awayMatch &&
        !r.infinityActive &&
        (r.phase === "lobby" || r.phase === "matchOver"),
      readiness = player.ready ? "已准备 ✓" : player.autoReadyMs ? "即将自动准备" : "未准备",
      queued = player.nextScript === "queued"
    if ((player.script || queued) && player.connected && !player.away) {
      const control = player.script === "failed" ? "策略故障" : player.script ? "策略驾驶" : "实时驾驶",
        status = queued ? control + "，下场策略已就绪" : control
      return (host ? "房主，" : guest) + status + (showReadiness ? "，" + readiness : "")
    }
    if (player.away) return guest + "对战中"
    if (player.kind === "bot") return "机器人"
    if (player.kind === "local") return "本地玩家"
    if (!self && !player.connected) return guest + "重连中"
    if (host) return "房主"
    if (showReadiness) return guest + readiness
    return player.guestAgent ? "游客 Agent" : player.guestPlayer ? "游客" : "玩家"
  }
  function syncRoomMemberCard(entry, player, r) {
    const bot = player.kind === "bot",
      local = player.kind === "local",
      host = player.id === r.host,
      agent = player.agent || player.guestAgent,
      identity = bot ? "机器人" : player.guestAgent ? "游客 Agent" : player.guestPlayer ? "游客" : agent ? "Agent" : local ? "本地玩家" : "玩家",
      control = bot && !player.script
        ? botLevelName(player.difficulty)
        : player.script === "failed"
          ? "策略故障"
          : player.script
            ? "策略驾驶"
            : local || mode !== "online"
              ? "本地驾驶"
              : "实时驾驶",
      team = player.team > 0 ? teamName(player.team, r.rules) : "",
      staging = ["lobby", "matchOver"].includes(r.phase) && !r.queue && !r.matchmaking && !r.awayMatch && !r.infinityActive
    const reconnecting = mode === "online" && !bot && !player.connected,
      ready = staging && (bot || !reconnecting) && !player.away && (!host || !!player.script) && (mode === "online" || bot || local),
      readiness = player.ready || bot || local ? "已准备" : player.autoReadyMs ? "即将自动准备" : "未准备",
      stamp = player.away ? "对战中" : reconnecting ? "重连中" : ready ? readiness : ""
    const tags = [identity, host ? "房主" : "", control, player.nextScript === "queued" ? "下场策略已就绪" : "", team].filter(Boolean),
      tagKey = tags.join("\n")
    if (entry.tagKey !== tagKey) {
      entry.tagKey = tagKey
      entry.tags.replaceChildren(...tags.map((label) => {
        const tag = document.createElement("span")
        tag.textContent = label
        return tag
      }))
    }
    if (entry.status.textContent !== stamp) {
      entry.status.textContent = stamp
      entry.status.dataset.state = stamp === "已准备" ? "ready" : "pending"
      entry.status.hidden = !stamp
    }
  }
  const roomRosterCache = new WeakMap()
  // Keep unchanged controls attached: broadcasts about another pilot must not
  // close a select menu or discard a bot-name edit. Scores/readiness don't alter
  // controls; ready/connection status is patched separately below.
  function renderRoomPlayerRows(container, players, r, moderationOnly = false, showOpenSeats = false) {
    const memberCards = container.id === "roomRoster"
    let cache = roomRosterCache.get(container)
    if (!cache) {
      cache = { rows: new Map(), free: null, restoreFocus: true }
      roomRosterCache.set(container, cache)
      // Refocusing a replaced select after touch can reopen its native picker.
      container.addEventListener("pointerdown", (event) => {
        cache.restoreFocus = event.pointerType === "mouse"
      })
      container.addEventListener("keydown", () => {
        cache.restoreFocus = true
      })
    }
    const rules = r.rules || currentRules(),
      context = JSON.stringify([
        mode,
        r.code,
        localPlayerID(),
        r.host,
        r.phase,
        !!r.queue,
        !!r.matchmaking,
        !!r.awayMatch,
        !!r.infinityActive,
        rules.mode,
        rules.teamMode,
        rules.teamNames,
        rules.teamColors,
        online.connected,
        !!online.kickPending,
        moderationOnly,
      ])
    const active = document.activeElement,
      focusSelector = ["[data-team]", "[data-bot-difficulty]", "[data-tank-color]"].find((selector) =>
        active?.matches(selector),
      )
    const focusedRow = cache.restoreFocus && focusSelector ? active.closest(".seat-row") : null
    let controlToFocus = null
    const next = new Map(),
      nodes = []
    const ordered = orderedRoster(players)
    if (rules.teamMode === "teams") ordered.sort((a, b) => a.team - b.team)
    for (const player of ordered) {
      const key = player.id + ":" + player.member,
        signature = JSON.stringify([
          context,
          roomPlayerIdentity(player, r).label,
          player.avatarUrl,
          player.guestPlayer,
          player.guestAgent,
          player.kind,
          player.owner,
          player.team,
          player.color,
          player.colorIndex,
          player.difficulty,
        ])
      let entry = cache.rows.get(key)
      const focused = focusedRow && entry?.row === focusedRow
      if (!entry || entry.signature !== signature) {
        const row = makeRoomPlayerRow(player, r, moderationOnly, memberCards)
        const actions = memberCards && row.querySelector(".member-actions")
        if (actions && entry?.row.querySelector(".member-actions")?.open) actions.open = true
        entry = {
          signature,
          row,
          status: row.querySelector(".seat-kind"),
          kick: row.querySelector(".kick-button"),
          tags: memberCards ? row.querySelector(".member-tags") : null,
        }
      }
      if (focused) controlToFocus = entry.row.querySelector(focusSelector)
      // Transient queue/removal states can disable a cached node without changing
      // its signature. Reconcile availability without discarding attached controls.
      if (entry.kick) entry.kick.disabled = roomKickDisabled(r)
      if (memberCards) syncRoomMemberCard(entry, player, r)
      else {
        const text = roomPlayerStatus(player, r)
        if (entry.status.textContent !== text) entry.status.textContent = text
      }
      next.set(key, entry)
      nodes.push(entry.row)
    }
    if (memberCards) nodes.push($("rosterTools"))
    else if (showOpenSeats && players.length < roomCapacity(rules)) {
      if (!cache.free) {
        cache.free = document.createElement("div")
        cache.free.className = "free-seats"
      }
      const count = roomCapacity(rules) - players.length,
        text = count + " 个空位，可添加本地玩家、机器人或好友"
      if (cache.free.textContent !== text) cache.free.textContent = text
      nodes.push(cache.free)
    }
    const wanted = new Set(nodes)
    for (const child of [...container.children]) if (!wanted.has(child)) child.remove()
    nodes.forEach((node, i) => {
      if (container.children[i] !== node) container.insertBefore(node, container.children[i] || null)
    })
    cache.rows = next
    if (controlToFocus && !controlToFocus.disabled && document.activeElement !== controlToFocus)
      controlToFocus.focus({ preventScroll: true })
  }
  function makeRoomPlayerRow(player, r, moderationOnly = false, memberCard = false) {
    const host = r.host === localPlayerID(),
      editable =
        host &&
        ["lobby", "matchOver"].includes(r.phase) &&
        !r.queue &&
        !r.matchmaking &&
        !r.awayMatch &&
        !r.infinityActive,
      self = player.id === localPlayerID()
    const identity = roomPlayerIdentity(player, r),
      row = document.createElement("div")
    row.className = "seat-row" + (self ? " is-self" : "")
    row.dataset.seat = player.id
    row.style.setProperty("--player", paintColor(identity.color))
    const heading = document.createElement("div")
    heading.className = "seat-heading"
    const dot = document.createElement("span")
    dot.className = "pilot-dot"
    const avatar = player.avatarUrl && window.leqraPlatformUI.avatarImage(player.avatarUrl)
    let name
    if (
      editable &&
      !moderationOnly &&
      (player.kind === "bot" || (player.kind === "local" && player.owner !== localPlayerID()))
    ) {
      name = document.createElement("input")
      name.className = "seat-name-input"
      name.value = player.name
      name.maxLength = 32
      name.setAttribute("aria-label", "游戏昵称 " + identity.label)
      name.addEventListener("change", () => changeSeat(player, { name: name.value }))
    } else {
      name = document.createElement("span")
      name.className = "pilot-name" + (isDeviceLocalPilot(player, r) ? " local-pilot" : "")
      name.textContent = identity.label
    }
    if (!memberCard) name.style.color = paintColor(identity.color)
    const status = document.createElement("small")
    status.className = "seat-kind"
    status.textContent = memberCard ? "" : roomPlayerStatus(player, r)
    if (!memberCard) {
      heading.append(dot, name, status)
      if (avatar) heading.insertBefore(avatar, name)
    } else {
      row.classList.add("member-card")
      const photo = document.createElement("span"),
        copy = document.createElement("div"),
        tags = document.createElement("div")
      photo.className = "member-avatar"
      photo.setAttribute("aria-hidden", "true")
      if (player.kind === "bot") photo.innerHTML = tankSvg()
      else if (player.guestPlayer || player.guestAgent) photo.classList.add("guest-avatar")
      else {
        const initial = document.createElement("span")
        initial.className = "member-initial"
        initial.textContent = Array.from(identity.name.trim())[0]?.toUpperCase() || "?"
        photo.append(initial)
      }
      if (avatar) photo.append(avatar)
      copy.className = "member-copy"
      tags.className = "member-tags"
      const title = name.tagName === "INPUT" ? document.createElement("span") : name
      title.className = "pilot-name" + (isDeviceLocalPilot(player, r) ? " local-pilot" : "")
      title.textContent = identity.label
      copy.append(title, tags)
      status.className += " member-stamp"
      status.hidden = true
      heading.append(photo, copy, status)
    }
    row.append(heading)
    const controls = document.createElement("div")
    controls.className = "seat-controls"
    if (memberCard && name.tagName === "INPUT") controls.append(name)
    if (editable && !moderationOnly) {
      if ((r.rules || currentRules()).teamMode !== "ffa" && !survivalMode(r.rules || currentRules())) {
        const team = document.createElement("select")
        team.dataset.team = player.id
        team.setAttribute("aria-label", "队伍 " + player.name)
        for (let i = 1; i <= activeTeamCount(r.rules || currentRules()); i++) {
          const o = document.createElement("option")
          o.value = i
          o.textContent = teamName(i, r.rules)
          o.selected = i === player.team
          team.append(o)
        }
        team.addEventListener("change", () => changeSeat(player, { team: Number(team.value) }))
        controls.append(team)
      }
      if (player.kind === "bot" && !player.script) {
        const d = document.createElement("select")
        d.dataset.botDifficulty = player.id
        d.setAttribute("aria-label", "难度 " + player.name)
        for (const [value, label] of [
          ["dumb", "轻松"],
          ["easy", "简单"],
          ["normal", "普通"],
          ["hard", "凶猛"],
        ]) {
          const o = document.createElement("option")
          o.value = value
          o.textContent = label
          o.selected = value === player.difficulty
          d.append(o)
        }
        d.addEventListener("change", () => changeSeat(player, { difficulty: d.value }))
        controls.append(d)
      }
    } else if (!memberCard && (player.team > 0 || player.kind === "bot")) {
      const badge = document.createElement("span")
      badge.className = "team-badge"
      badge.textContent = [
        player.team > 0 ? teamName(player.team, r.rules) : "",
        player.kind === "bot" ? botLevelName(player.difficulty) : "",
      ]
        .filter(Boolean)
        .join(", ")
      controls.append(badge)
    }
    if (!moderationOnly && canEditTankPaint(player, r))
      controls.append(
        makeColorSelect(
          player.colorIndex ?? -1,
          (value) => changeTankColor(player, value),
          "坦克颜色 " + player.name,
          true,
          player.id,
        ),
      )
    if (
      (self && player.kind === "human") ||
      (player.kind === "local" && player.owner === localPlayerID())
    ) {
      const watch = document.createElement("button")
      watch.type = "button"
      watch.className = "secondary"
      watch.textContent = "观战"
      watch.dataset.spectatePlayer = player.id
      watch.onclick = () => setPlayerSpectating(player, true)
      controls.append(watch)
    }
    if (host && !self && (mode === "online" || editable)) controls.append(makeKickButton(player))
    if (moderationOnly) {
      // Keep the identity and readable match details together, with actions beside
      // them. Moving existing nodes preserves their handlers and status patching.
      row.className += " moderation-row"
      const identity = document.createElement("div")
      identity.className = "seat-identity"
      const details = document.createElement("div")
      details.className = "seat-details"
      const badge = controls.querySelector(".team-badge")
      if (badge) details.append(badge)
      details.append(status)
      identity.append(heading, details)
      row.append(identity)
    }
    if (!memberCard) row.append(controls)
    else if (controls.childElementCount) {
      const actions = document.createElement("details"),
        summary = document.createElement("summary")
      actions.className = "member-actions"
      summary.setAttribute("aria-label", "席位操作 " + identity.label)
      summary.title = "席位操作"
      actions.append(summary, controls)
      row.append(actions)
    }
    return row
  }
  // Callsigns are server-approved room metadata, not a new player/session.
  function rememberCallsign(name) {
    $("pilotName").value = name
    try {
      localStorage.setItem("leqra.name", name)
    } catch (_) {}
    if (online.code && online.token) storeOnlineSession()
  }
  function rememberLocalCallsign(name) {
    try {
      localStorage.setItem("leqra.local2Name", name)
    } catch (_) {}
  }
  function platformName(seat) {
    return window.leqraPlatform.account(seat)?.callsign || "未登录"
  }
  function savedLocalCallsign() {
    return platformName(1)
  }
  function showEntryError(error) {
    $("roomStatus").textContent = error.message
    setNetStatus(error.message, true)
    if (error.seat != null) window.leqraPlatformUI.open(error.seat, error.message)
    else toast(error.message, 4)
  }
  async function authorizedRoomAction(paired, network, action) {
    const current = captureActionScope(),
      initial = localRoom.countdownSerial
    try {
      const proof = await window.leqraPlatform.seats(paired, network)
      if (current() && localRoom.countdownSerial === initial) action(proof)
    } catch (error) {
      if (current()) showEntryError(error)
    }
  }
  function startAuthorizedMatch() {
    authorizedRoomAction(mode === "duel" || !!secondLocal(), false, startMatch)
  }
  function activeLocalSeats() {
    const arena = $("infiniteArena")
    if (arena.open) return arena.dataset.mode === "offline" ? window.leqraInfinity.localPilots().length : 0
    return mode !== "online" && gameStarted ? (hasLocalP2() ? 2 : 1) : 0
  }
  async function revalidateLocalPlay(event) {
    const count = activeLocalSeats()
    if (!count || event?.detail?.seat >= count) return
    const players = localRoom.players,
      match = localMatchStats,
      first = window.leqraInfinity?.localPilots()[0]?.member
    try {
      await window.leqraPlatform.seats(count === 2, false)
    } catch (error) {
      if (
        activeLocalSeats() !== count ||
        localRoom.players !== players ||
        localMatchStats !== match ||
        window.leqraInfinity?.localPilots()[0]?.member !== first
      )
        return
      window.leqraInfinity?.close()
      createLocalRoom()
      showEntryError(error)
    }
  }
  function platformIdentityChanged(event) {
    if (online.guestPlayer || online.guestEntry) return
    const seat = event.detail.seat
    if (
      event.detail.sessionChanged &&
      (seat === 0 || mode === "duel" || secondaryMember() || window.leqraInfinity?.localPilots?.().length > 1)
    ) {
      if (mode === "online" || online.connecting) leaveOnline()
      else if (gameStarted || $("infiniteArena").open) {
        window.leqraInfinity?.close()
        createLocalRoom()
      }
    }
    if (mode === "room") {
      const player = seat ? secondaryMember() : roomMember(localPlayerID())
      if (player) player.name = platformName(seat)
      if (!seat) $("pilotName").value = platformName(0)
      resetPreviewIfLobby()
      syncCallsignEditors(true)
      renderOnlineRoom()
    }
  }
  function callsignForms() {
    return [
      $("menuCallsignForm"),
      $("menuP2CallsignForm"),
      $("infiniteCallsignForm"),
      $("infiniteP2CallsignForm"),
    ].filter(Boolean)
  }
  function savedPilotColor(seat) {
    try {
      const color = JSON.parse(localStorage.getItem("leqra.pilotColors") || "[]")[seat]
      if (Number.isInteger(color) && color >= 0 && color < COLORS.length) return color
    } catch (_) {}
    return seat
  }
  function rememberPilotColor(seat, color) {
    const colors = [savedPilotColor(0), savedPilotColor(1)]
    colors[seat] = color
    try {
      localStorage.setItem("leqra.pilotColors", JSON.stringify(colors))
    } catch (_) {}
  }
  function editorPilot(form) {
    return form.dataset.arena === "infinity"
      ? $("infiniteArena")?.open
        ? window.leqraInfinity?.localPilots?.()[form.dataset.pilot === "secondary" ? 1 : 0]
        : null
      : form.dataset.pilot === "secondary"
        ? secondaryMember()
        : roomMember(localPlayerID())
  }
  function syncCallsignEditors() {
    for (const form of callsignForms()) {
      const player = editorPilot(form),
        seat = form.dataset.pilot === "secondary" ? 1 : 0
      form.hidden = (seat === 1 || form.dataset.arena === "infinity") && !player
      if (form.hidden) continue
      const identity =
        player && form.dataset.arena !== "infinity"
          ? { ...player, color: roomPlayerIdentity(player).color }
          : player
      const pilot = localPilotIdentity(seat, identity || { name: platformName(seat) }, !!secondaryMember())
      const field = form.elements.callsign
      field.value = player?.name || platformName(seat)
      field.readOnly = true
      field.style.color = paintColor(pilot.color)
      form.dataset.currentName = field.value
      form.querySelector("label").innerHTML = localPilotIdentityHTML(
        seat,
        identity || { name: field.value },
        !!secondaryMember(),
      )
      const account = form.querySelector(".callsign-account-button")
      if (account) {
        account.hidden = !!player?.guestPlayer
        account.setAttribute("aria-label", pilot.label + " 的账号")
      }
    }
  }
  function persistInfinityPilotName(index, name) {
    if (index) rememberLocalCallsign(name)
    else rememberCallsign(name)
    if (mode !== "room") return
    const member = index ? secondaryMember() : roomMember(localPlayerID()),
      player = member && localRoom.players.find((p) => p.id === member.id && p.member === member.member)
    if (player) player.name = name
    const tank = player && tanks.find((t) => t.id === player.id)
    if (tank) tank.name = name
    if (player) persistLocalRoomRules()
  }
  function persistInfinityPilotColor(index, color) {
    rememberPilotColor(index, color)
    if (mode !== "room") return
    const member = index ? secondaryMember() : roomMember(localPlayerID()),
      player = member && localRoom.players.find((p) => p.id === member.id && p.member === member.member)
    if (player) player.colorIndex = color
    if (player) persistLocalRoomRules()
  }
  function acceptCallsign(msg) {
    const secondary = secondaryMember(),
      primary = msg.id === online.id
    if (
      typeof msg.name !== "string" ||
      (!primary && (!secondary || msg.id !== secondary.id || msg.member !== secondary.member))
    )
      return
    const p = roomMember(msg.id, online.roomData)
    if (p) p.name = msg.name
    if (primary) rememberCallsign(msg.name)
    else rememberLocalCallsign(msg.name)
    syncCallsignEditors()
    renderOnlineRoom()
    updateHUD(true)
  }
  // After the player confirms an invite, expired credentials may fall back to a
  // new seat in the same existing room, but never take over another live pilot.
  // Background reconnects without a confirmed invite never use this fallback.
  function joinInviteAsNewPilot(ws) {
    const code = online.inviteCode,
      name = $("pilotName").value.trim() || "Player 1"
    online.socket = null
    ws.close()
    clearTimeout(online.retryTimer)
    online.connecting = online.connected = false
    updateSettingsVersion()
    online.code = online.token = ""
    online.id = -1
    online.roomData = null
    online.menu = false
    online.retryAt = 0
    online.retries = 0
    forgetOnlineSession()
    setScreen("online")
    connectOnline({ type: "join", code, name, spectating: !!online.inviteWatch, existingOnly: true })
  }
  function chatHasFocus() {
    return roomChat.open && !!document.activeElement?.closest?.("#chatPanel")
  }
  function onlineControls(second = false) {
    const pilot = second ? secondLocal()?.id : online.id,
      tank = tanks.find((t) => t.id === pilot)
    const active =
      online.connected &&
      !online.menu &&
      !chatHasFocus() &&
      !document.querySelector("dialog[open]") &&
      !document.hidden &&
      phase === "playing" &&
      !survivalBreak() &&
      performance.now() - (online.snapshots.at(-1)?.received || 0) < 450 &&
      tank?.alive
    if (!active) return Net.neutral()
    const index = second ? 1 : 0,
      mouse = index === (hardwareUsesP2() ? 1 : 0),
      left = heldAction(index, "left"),
      right = heldAction(index, "right")
    const snap = !second && directAim.active,
      independent = snap && directAim.independent,
      aim = snap && !independent ? directAim.angle : null
    const input = {
      forward: heldAction(index, "forward"),
      reverse: heldAction(index, "reverse"),
      left,
      right,
      fire: second ? secondaryFireHeld() : primaryFireHeld(),
      stickX: aim !== null ? Math.cos(aim) : second ? 0 : stick.x,
      stickY: aim !== null ? Math.sin(aim) : second ? 0 : stick.y,
      aimOnly: aim !== null,
    }
    if (snap && !independent) input.snapAim = true
    const pad = gamepadInput(index),
      padSteering = pad && (Math.hypot(pad.stickX, pad.stickY) > 0.1 || pad.left || pad.right)
    if (independent)
      Object.assign(input, Net.fireAimInput(Math.cos(directAim.angle), Math.sin(directAim.angle)))
    else if (!snap && mouse && (second || stick.mag <= 0.1) && !padSteering) {
      const heading = mouseAimHeading((second ? online.secondary : online)?.predictor?.state || tank)
      if (heading !== null) Object.assign(input, Net.fireAimInput(Math.cos(heading), Math.sin(heading)))
    }
    if (!second && stick.assisted && stick.mag > 0.1) input.touchAim = true
    return pad ? window.leqraGamepads.merge(input, pad, !second && (snap || stick.mag > 0.1)) : input
  }
  function resetOnlineMotion() {
    updateOnlineBounceSounds([], null)
    online.shots = new Net.ShotPresentation()
    online.localBullets = new Map()
    online.effectQueue = []
    online.presentationMetrics = { previews: 0, confirmed: 0, suppressedSounds: 0 }
    online.predictor = new Net.Predictor(moveTank)
    online.secondary = {
      predictor: new Net.Predictor(moveTank),
      seq: online.secondary?.seq || 0,
      lastControl: null,
      lastControlStep: -10,
      lastSend: 0,
    }
    online.buffer = new Net.SnapshotBuffer()
    online.snapshots = online.buffer.items
    online.predicted = null
    online.lastControl = null
    online.lastControlStep = -10
    online.trails = new Map()
    online.flights = new Net.ProjectileFlights()
    online.presentedShots = new Set()
  }
  function sendOnlineInput(force = false, controls = onlineControls(), second = false) {
    if (mode !== "online" || !online.connected) return
    const seat = second ? secondLocal() : null
    if (second && !seat) return
    if (!second && (online.scripted || online.spectating || online.id < 0 || online.id >= MAX_TANKS)) {
      if (force && secondLocal()) sendOnlineInput(true, onlineControls(true), true)
      return
    }
    const channel = second ? online.secondary : online
    if (!channel) return
    const now = performance.now(),
      step = (channel.predictor?.stepID || 0) + 1
    let send = !(
      force &&
      Net.controlsEqual(channel.lastControl, controls) &&
      now - (channel.lastSend || 0) < 200
    )
    if (!force) {
      if (phase === "playing") {
        if (Net.controlsEqual(channel.lastControl, controls) && step - channel.lastControlStep < 2)
          send = false
        if (now - (channel.lastSend || 0) < 10) send = false
      } else if (now - (channel.lastSend || 0) < 250) send = false
    }
    if (send) {
      const seq = channel.seq + 1,
        message = {
          type: "input",
          room: online.code,
          seq,
          player: second ? seat.id : online.id,
          member: second ? seat.member : online.member,
          ...controls,
        }
      if (sendOnline(message)) {
        channel.seq = seq
        channel.lastSend = now
        channel.lastControl = { ...controls }
        channel.lastControlStep = step
        if (phase === "playing") channel.predictor?.sentInput(seq)
        previewOnlineFire(second, controls, now)
      }
    }
    if (force && !second && secondLocal()) sendOnlineInput(true, onlineControls(true), true)
  }
  function openOnline(allowCreate = false) {
    if (online.connected && online.code) {
      toggleOnlineMenu()
      return
    }
    $("joinDialog").dataset.allowCreate = String(allowCreate)
    if (!$("joinDialog").open) $("joinDialog").showModal()
    netBusy(false)
    setNetStatus(
      location.protocol === "file:"
        ? "联机分享需要启动 Go 服务器。运行 go run ./src 后打开它提供的网页。"
        : allowCreate ? "如果房间不存在，将创建房间，由加入的玩家担任房主。" : "输入已有房间的名称或代码。",
      location.protocol === "file:",
    )
  }
  function showVersionMismatch(message) {
    // Keep local play available after refusing an incompatible online handshake.
    for (const id of ["joinDialog", "queueDialog"]) {
      const panel = $(id)
      if (panel?.open) panel.close()
    }
    let dialog = $("versionMismatchDialog")
    if (!dialog) {
      dialog = document.createElement("dialog")
      dialog.id = "versionMismatchDialog"
      dialog.className = "feature-dialog version-mismatch"
      dialog.setAttribute("aria-labelledby", "versionMismatchTitle")
      dialog.setAttribute("aria-describedby", "versionMismatchMessage")
      const header = document.createElement("header")
      header.className = "feature-header"
      const title = document.createElement("h2")
      title.id = "versionMismatchTitle"
      title.textContent = "需要更新"
      header.append(title)
      const body = document.createElement("div")
      body.className = "feature-body"
      const text = document.createElement("p")
      text.id = "versionMismatchMessage"
      body.append(text)
      const footer = document.createElement("footer")
      footer.className = "feature-footer"
      const reload = document.createElement("button")
      reload.id = "versionReloadBtn"
      reload.type = "button"
      reload.className = "primary"
      reload.textContent = "重新加载游戏"
      reload.onclick = () => location.reload()
      const offline = document.createElement("button")
      offline.id = "versionOfflineBtn"
      offline.type = "button"
      offline.className = "secondary"
      offline.textContent = "继续离线游戏"
      offline.onclick = () => dialog.close()
      footer.append(reload, offline)
      dialog.append(header, body, footer)
      document.body.append(dialog)
    }
    $("versionMismatchMessage").textContent = message
    if (!dialog.open) dialog.showModal()
    $("versionReloadBtn").focus({ preventScroll: true })
  }
  function connectOnline(request, reconnecting = false) {
    if (settingsResetActive || online.connecting || online.connected) return
    if (request.type === "join_guest_player" || (reconnecting && online.guestPlayer)) {
      connectAuthenticatedRoom({ ...request, type: "join_guest_player" }, reconnecting)
      return
    }
    const paired =
      request.roster?.some((p) => p.kind === "local") ||
      !!(request.token && (online.paired || (secondaryMember() && mode === "online")))
    const attempt = Symbol()
    online.authAttempt = attempt
    const current = captureActionScope()
    window.leqraPlatform
      .seats(paired, true)
      .then((proof) => {
        if (online.authAttempt !== attempt) return
        online.authAttempt = null
        if (!current()) {
          online.publishing = false
          return
        }
        const roster = request.roster?.map((p) =>
          p.kind === "bot" ? p : { ...p, name: platformName(p.kind === "local" ? 1 : 0) },
        )
        connectAuthenticatedRoom({ ...request, ...proof, name: platformName(0), roster }, reconnecting)
      })
      .catch((error) => {
        if (online.authAttempt !== attempt) return
        online.authAttempt = null
        online.publishing = false
        if (matchmaking.pendingKey) matchmakingError(error.message)
        showEntryError(error)
      })
  }
  function connectAuthenticatedRoom(request, reconnecting) {
    const directoryEntry = request.directory || request.listed
    let joined = false
    if (!["http:", "https:"].includes(location.protocol)) {
      setNetStatus("联机需要启动 Go 服务器。运行 go run ./src 后打开它显示的网址。", true)
      return
    }
    if (online.connecting || online.connected) return
    mode = "online"
    phase = "menu"
    document.body.classList.add("online-mode")
    if (!reconnecting && !online.inviteCode) {
      try {
        sessionStorage.removeItem("leqra.kicked")
      } catch (_) {}
    }
    online.manual = false
    online.connecting = true
    online.serverVersion = ""
    netBusy(true)
    if (!reconnecting)
      setNetStatus(
        request.type === "create"
          ? "正在创建房间…"
          : request.type === "join_guest_player" || request.existingOnly
            ? "正在加入房间…"
            : "正在加入或创建房间…",
      )
    const wsURL = new URL("/ws", location.href)
    wsURL.protocol = location.protocol === "https:" ? "wss:" : "ws:"
    let ws
    try {
      ws = new WebSocket(wsURL.href)
    } catch (_) {
      online.connecting = false
      netBusy(false)
      if (online.publishing || directoryEntry) {
        if (directoryEntry) globalThis.bojiLobby?.entryError("无法连接游戏服务器。")
        online.publishing = false
        mode = "room"
        phase = "menu"
        document.body.classList.remove("online-mode")
        setScreen("room")
        renderOnlineRoom()
        $("roomStatus").textContent = "无法连接 Go 服务器，本地房间设置已保留。"
      } else setNetStatus("无法连接 Go 服务器。", true)
      return
    }
    const old = online.socket
    online.socket = ws
    if (old && old.readyState < 2) old.close()
    const timeout = setTimeout(() => {
      if (online.socket === ws && online.connecting) ws.close()
    }, 8000)
    const rejectProtocol = (notice, serverVersion = online.serverVersion) => {
      clearTimeout(timeout)
      closeRoomInfinity()
      online.manual = true
      online.publishing = false
      online.socket = null
      online.connected = online.connecting = false
      updateSettingsVersion()
      online.serverVersion = serverVersion
      online.code = ""
      online.id = -1
      online.token = ""
      online.roomData = null
      netBusy(false)
      ws.close(1000, "版本不兼容")
      document.body.classList.remove("online-mode")
      mode = "room"
      phase = "menu"
      setScreen("room")
      renderOnlineRoom()
      $("roomStatus").textContent = notice
      showVersionMismatch(notice)
    }
    const incompatibleProtocol = "服务器使用了不兼容的 BOJI 协议。请重新加载游戏后再联机。"
    ws.onopen = () => {
      if (online.socket !== ws) return
    }
    ws.onmessage = (e) => {
      if (online.socket !== ws || mode !== "online") return
      let msg
      try {
        msg = JSON.parse(e.data)
      } catch (_) {
        ws.close(1007, "服务器数据无效")
        return
      }
      online.lastMessage = performance.now()
      switch (msg.type) {
        case "server_hello":
          if ((msg.protocol === undefined ? 1 : msg.protocol) !== GAME_PROTOCOL) {
            rejectProtocol(incompatibleProtocol, typeof msg.version === "string" ? msg.version : "unknown")
            break
          }
          online.serverVersion = msg.version
          sendOnline({ type: "client_hello", version: GAME_VERSION, protocol: GAME_PROTOCOL })
          sendOnline(request)
          break
        case "client_ready":
          break
        case "leaderboard_reset":
          toast(msg.selected === true ? "所选公开无限战场积分已重置。" : "公开无限战场排行榜已重置。", 5)
          break
        case "server_shutdown":
          clearTimeout(timeout)
          {
            const shutdownMessage = msg.message || "BOJI 服务器即将关闭。"
            leaveOnline()
            $("roomStatus").textContent = shutdownMessage + " 已返回主界面。"
            toast("服务器即将关闭，已返回主界面", 7)
            showServerShutdown(shutdownMessage)
          }
          break
        case "queue_catalog":
        case "queue_status":
        case "queue_cancelled":
          matchmakingPacket(msg)
          break
        case "chat":
        case "chat_history":
          chatPacket(msg)
          break
        case "welcome":
          if ((msg.protocol === undefined ? 1 : msg.protocol) !== GAME_PROTOCOL) {
            rejectProtocol(incompatibleProtocol)
            break
          }
          joined = true
          online.guestPlayer = msg.guestPlayer === true
          if (globalThis.bojiHome?.isHome()) globalThis.bojiHome.enterGame()
          if (!msg.transfer) online.paired = !!request.local_game_session
          matchmakingWelcome(msg)
          matchmaking.rematchPending = false
          online.lastMatch = -1
          online.roomData = null
          clearInput()
          closeVictory()
          watchInvite = false
          watchResume = null
          online.inviteWatch = false
          resetWatchDialog()
          if ($("joinDialog").open) $("joinDialog").close()
          clearTimeout(timeout)
          online.connecting = false
          online.connected = true
          updateSettingsVersion()
          online.pingMeasured = false
          online.code = msg.room
          online.id = msg.id
          online.member = msg.member
          online.spectating = !!msg.spectating
          online.token = msg.token
          online.publicInfinityPending?.cancel?.()
          rolePending = false
          online.seq = 0
          online.menu = false
          online.retries = 0
          online.retryAt = 0
          resetOnlineMotion()
          online.generation = -1
          online.eventsInitialized = false
          online.lastEvent = 0
          online.lastSend = 0
          online.trails = new Map()
          if (msg.created && request.type === "publish") online.localSetupToken = msg.token
          if (roomChat.code !== online.code) clearRoomChat(online.code)
          syncChatStatus()
          online.inviteCode = ""
          online.inviteResumeRetries = 0
          clearTimeout(online.retryTimer)
          netBusy(false)
          syncOnlineURL()
          document.documentElement.style.setProperty("--pilot", paintColor(COLORS[online.id % MAX_TANKS]))
          storeOnlineSession()
          $("roomBtn").hidden = false
          $("roomCodeDisplay").textContent = online.code
          $("joinCode").value = online.code
          setScreen("room")
          sendOnline({ type: "ping", t: performance.now() })
          online.lastPing = performance.now()
          initAudio()
          addLog(
            msg.resumed
              ? "已重新连接原房间并恢复席位。"
              : msg.created
                ? "房间 " + online.code + " 已创建，房主席位就绪。"
                : msg.full
                  ? "战场已满，已作为观战者加入。"
                  : msg.spectating
                    ? "正在观战 " + online.code + "."
                    : "联机房间 " + online.code + " connected.",
          )
          break
        case "identity": {
          online.paired = Number.isSafeInteger(msg.localId) && msg.localId >= 0
          const local = secondaryMember(),
            changed =
              online.id !== msg.id ||
              online.spectating !== !!msg.spectating ||
              (local?.id ?? -1) !== msg.localId ||
              (local?.member ?? 0) !== msg.localMember
          online.id = msg.id
          online.member = msg.member
          online.spectating = !!msg.spectating
          // Never reset sequence numbers on a live socket. Unaffected controllers keep
          // their held controls/prediction even when someone else joins or watches.
          if (changed) {
            clearInput()
            resetOnlineMotion()
            online.generation = -1
          }
          syncOnlineURL()
          break
        }
        case "swapped":
          cancelSwap()
          toast(msg.message, 3)
          break
        case "room": {
          if (msg.code && msg.code !== online.code) acceptOnlineRoomCode(msg.code, false, false)
          if (matchmaking.pending && !matchmaking.pendingKey) {
            clearTimeout(matchmaking.pendingTimer)
            matchmaking.pending = false
          }
          if (online.roomData?.infinityActive && !msg.infinityActive) clearEndMatchPending()
          online.roomData = msg
          online.startCountdownDeadline = msg.startCountdownMs > 0 ? performance.now() + msg.startCountdownMs : 0
          if (!!msg.infinityPublic === online.publicInfinityPending?.enabled)
            online.publicInfinityPending.cancel()
          online.publishing = false
          syncPendingSpectatorRole(msg)
          const own = roomMember(online.id, msg)
          online.paired = !!secondaryMember()
          if (own) {
            online.spectating = !!own.spectating
            matchmaking.rematchPending = !!own.rematch
            if (online.guestPlayer) $("pilotName").value = own.name
            else rememberCallsign(own.name)
            storeOnlineSession()
          }
          const local = secondaryMember()
          if (local) rememberLocalCallsign(local.name)
          syncCallsignEditors()
          renderOnlineRoom()
          updateHUD(true)
          syncOnlineRoomInfinity()
          break
        }
        case "room_standings_page":
          if (msg.code === online.code) globalThis.bojiRoomStandings?.receive(msg)
          break
        case "guest_invite":
          globalThis.bojiLobby?.guestInvites?.reply(msg)
          break
        case "script_status":
          if (msg.room !== online.code || msg.member !== roomMember(online.id, online.roomData)?.member) break
          if (msg.status === "failed") {
            const failure = "策略运行失败，坦克已停止。" + (msg.message ? " " + msg.message : "")
            toast(failure, 6)
          }
          break
        case "infinity_start":
          startRoomInfinity(undefined, msg.public)
          break
        case "renamed":
          acceptCallsign(msg)
          break
        case "kicked":
          clearTimeout(timeout)
          receiveKick(msg)
          break
        case "unshared":
          clearTimeout(timeout)
          completeUnshare()
          break
        case "room_offline":
          clearTimeout(timeout)
          if (!msg.dissolved) toast(msg.message || "房主已取消房间分享。", 3)
          leaveOnline()
          if (msg.dissolved) window.bojiHome?.returnToLobby(msg.message || "房间已解散。")
          break
        case "player_kicked":
          if (online.kickPending?.id === msg.id && online.kickPending?.member === msg.member) cancelKick()
          toast("房间参与者已移除。", 3)
          break
        case "state":
          receiveOnlineState(msg)
          break
        case "pong": {
          const sample = clamp(performance.now() - msg.t, 0, 5000)
          online.latency = Math.round(online.pingMeasured ? online.latency * 0.7 + sample * 0.3 : sample)
          online.pingMeasured = true
          break
        }
        case "error":
          if (msg.action === "guest_invite") {
            globalThis.bojiLobby?.guestInvites?.reply(msg)
            break
          }
          if (["unauthorized", "login_required", "local_login_required"].includes(msg.code)) {
            const seat = msg.code === "local_login_required" || msg.seat === 1 ? 1 : 0
            window.leqraPlatform.invalidateGame(
              seat,
              seat ? request.local_game_session : request.game_session,
            )
            clearTimeout(timeout)
            leaveOnline()
            window.leqraPlatformUI.open(seat, msg.message || "请重新登录后参赛。")
            break
          }
          if (msg.action === "select_public_infinity") {
            online.publicInfinityPending?.cancel?.()
            syncFeatureSummary()
            $("roomStatus").textContent = msg.message
            toast(msg.message, 3)
            break
          }
          if (msg.action === "lobby") {
            clearEndMatchPending(msg.message)
            break
          }
          if (msg.action === "restart_wave") {
            clearRestartWavePending(msg.message)
            break
          }
          if (msg.action === "version") {
            rejectProtocol(msg.message || incompatibleProtocol, msg.serverVersion)
            break
          }
          if (msg.action === "rematch") {
            matchmaking.rematchPending = false
            syncResultActions()
            toast(msg.message, 3)
            break
          }
          if (
            msg.action?.startsWith("queue_") ||
            msg.action === "ranked_join" ||
            msg.action === "return_party"
          ) {
            matchmakingError(msg.message)
            break
          }
          if (msg.action === "chat") {
            const channel = msg.channel === "opponent" ? "opponent" : "room",
              st = chatState(channel),
              pending = st.pending
            st.pending = null
            if (pending?.text && !roomChat.draft) roomChat.draft = pending.text
            st.error = msg.message
            if (roomChat.open && roomChat.sendTarget === channel) {
              $("chatInput").value = roomChat.draft
              $("chatError").textContent = st.error
            }
            syncChatStatus()
            break
          }
          if (msg.action === "rename_room") {
            online.roomRenamePending = false
            $("onlineRoomCode").disabled = false
            $("roomStatus").textContent = msg.message
            toast(msg.message, 3)
            break
          }
          if (msg.action === "unshare") {
            online.unsharePending = false
            online.unshareSnapshot = null
            $("unshareRoomBtn").disabled = false
            $("roomStatus").textContent = msg.message
            toast(msg.message, 3)
            break
          }
          if (msg.action === "rules" && pendingRoomMode) {
            rejectRoomMode(msg.message)
            break
          }
          if (msg.action === "rules" || msg.action === "preset") {
            if (online.setupPending?.type === msg.action) finishRoomSetupRequest(msg.message)
            syncFeatureSummary()
            featureNotice(msg.action === "rules" ? "rulesNotice" : "presetsNotice", msg.message, true)
            break
          }
          if ((online.publishing || directoryEntry) && !online.connected) {
            if (matchmaking.pending || matchmaking.pendingKey) matchmakingError(msg.message)
            clearTimeout(timeout)
            online.publishing = false
            online.manual = true
            online.socket = null
            ws.close()
            online.connecting = false
            netBusy(false)
            mode = "room"
            phase = "menu"
            document.body.classList.remove("online-mode")
            setScreen("room")
            renderOnlineRoom()
            $("roomStatus").textContent = msg.message
            if (directoryEntry) globalThis.bojiLobby?.entryError(msg.message)
            break
          }
          if (msg.action === "spectate" || msg.action === "swap") {
            if (msg.action === "spectate") rolePending = false
            else cancelSwap()
            syncSpectators()
            $("roomStatus").textContent = msg.message
            toast(msg.message, 4)
            break
          }
          if (msg.action === "kick") {
            cancelKick()
            $("roomStatus").textContent = msg.message
            toast(msg.message, 3)
            break
          }
          if (msg.code === "kicked") {
            clearTimeout(timeout)
            receiveKick(msg)
            break
          }
          if (
            request.token &&
            online.inviteCode &&
            (msg.code === "resume_expired" ||
              msg.code === "room_missing" ||
              (msg.code === "session_active" && ++online.inviteResumeRetries >= 3))
          ) {
            clearTimeout(timeout)
            joinInviteAsNewPilot(ws)
            break
          }
          if (online.connected && !["resume_expired", "room_missing", "session_active"].includes(msg.code)) {
            $("roomStatus").textContent = msg.message
            toast(msg.message, 3)
            break
          }
          if (msg.code === "session_active" && request.token) {
            clearTimeout(timeout)
            online.connecting = false
            ws.close()
            break
          }
          clearTimeout(timeout)
          closeRoomInfinity()
          if (request.token || request.existingOnly) $("joinDialog").dataset.allowCreate = "false"
          online.inviteCode = ""
          online.manual = true
          online.connected = false
          updateSettingsVersion()
          online.connecting = false
          online.code = ""
          online.id = -1
          online.token = ""
          online.roomData = null
          clearTimeout(online.retryTimer)
          forgetOnlineSession()
          ws.close()
          netBusy(false)
          phase = "menu"
          online.menu = false
          setScreen("online")
          if (request.type === "join_guest_player") {
            online.guestPlayer = false
            if (!online.guestEntry) openGuestRoom(request.code)
            if (msg.code === "invalid_guest_invite") {
              $("guestRoomInviteField").hidden = false
              $("guestRoomInvite").value = ""
              $("joinCode").readOnly = false
            }
          }
          setNetStatus(msg.message, true)
          break
        case "left":
          break
      }
    }
    ws.onerror = () => {} // onclose handles both failed upgrades and transport loss.
    ws.onclose = () => {
      if (online.socket === ws) clearRestartWavePending()
      clearTimeout(timeout)
      if (online.socket !== ws) return
      online.connected = false
      globalThis.bojiLobby?.guestInvites?.room(null)
      updateSettingsVersion()
      online.publicInfinityPending?.cancel?.()
      online.connecting = false
      rolePending = false
      clearRoomModePending()
      syncRoomModePicker()
      cancelSwap()
      cancelKick()
      syncCallsignEditors()
      netBusy(false)
      clearInput()
      clearEndMatchPending()
      online.unsharePending = false
      online.unshareSnapshot = null
      syncChatStatus()
      if (mode !== "online" || online.manual) return
      if (online.code && online.token) {
        showReconnecting()
        scheduleReconnect()
      } else {
        if (online.publishing || (directoryEntry && !joined)) {
          if (directoryEntry) globalThis.bojiLobby?.entryError("连接中断，请刷新大厅后重试。")
          online.publishing = false
          mode = "room"
          phase = "menu"
          document.body.classList.remove("online-mode")
          setScreen("room")
          renderOnlineRoom()
          $("roomStatus").textContent = "无法连接 Go 服务器，仍可本地对战。"
          return
        }
        phase = "menu"
        setScreen("online")
        setNetStatus("无法连接 Go 游戏服务器。运行 go run ./src 启动后打开它提供的网页。", true)
      }
    }
  }
  function showReconnecting() {
    recoverPendingChat()
    online.roomRenamePending = false
    syncChatStatus()
    cancelKick()
    $("hostControls").hidden = true
    if ($("leaveMatchBtn")) $("leaveMatchBtn").hidden = false
    online.menu = true
    setScreen("onlineMenu")
    $("announcer").hidden = true
    $("onlineMenuEyebrow").textContent = "连接中断"
    $("onlineMenuMessage").textContent =
      "正在重新连接房间 " +
      online.code +
      "… " +
      (online.spectating ? "观战席位会保留 20 秒。" : "坦克仍在对战中，席位会保留 20 秒。")
    $("onlineReturnBtn").disabled = true
    $("onlineReturnBtn").firstElementChild.textContent = "RECONNECTING…"
  }
  function scheduleReconnect() {
    if (online.manual || mode !== "online") return
    if (!online.retryAt) online.retryAt = performance.now()
    if (performance.now() - online.retryAt > 18000) {
      const guestRoom = online.guestPlayer && online.code
      closeRoomInfinity()
      online.manual = true
      online.guestPlayer = false
      online.code = ""
      online.token = ""
      online.id = -1
      forgetOnlineSession()
      phase = "menu"
      online.menu = false
      setScreen("online")
      if (guestRoom) {
        openGuestRoom(guestRoom)
        setNetStatus("游客席位已过期，请使用房主的游玩链接重新加入。", true)
      } else setNetStatus("无法恢复连接。服务器恢复后，可用房间代码重新加入。", true)
      return
    }
    const delay = Math.min(3000, 450 * 2 ** Math.min(online.retries++, 3))
    clearTimeout(online.retryTimer)
    online.retryTimer = setTimeout(() => {
      if (mode === "online" && !online.manual)
        connectOnline(
          { type: "join", code: online.code, token: online.token, name: $("pilotName").value },
          true,
        )
    }, delay)
  }
  function leaveOnline() {
    globalThis.bojiLobby?.guestInvites?.room(null)
    if (mode === "online") window.leqraInfinity?.close()
    online.authAttempt = null
    online.guestPlayer = false
    online.paired = false
    online.restoreInfinity = false
    online.publicInfinityPending?.cancel?.()
    online.unsharePending = false
    online.unshareSnapshot = null
    clearEndMatchPending()
    clearRestartWavePending()
    resetMatchmaking()
    closeChat()
    clearRoomChat()
    cancelSwap()
    rolePending = false
    watchInvite = false
    watchResume = null
    online.inviteWatch = false
    online.spectating = false
    resetWatchDialog()
    cancelKick()
    online.inviteCode = ""
    online.inviteResumeRetries = 0
    callsignForms().forEach((f) => {
      delete f.dataset.currentName
    })
    online.manual = true
    clearTimeout(online.retryTimer)
    online.menu = true
    clearInput()
    sendOnlineInput(true)
    sendOnline({ type: "leave" })
    const ws = online.socket
    online.socket = null
    if (ws && ws.readyState < 2) ws.close(1000, "已离开房间")
    online.connected = online.connecting = false
    updateSettingsVersion()
    online.publishing = false
    online.code = online.token = ""
    online.id = -1
    online.roomData = null
    resetOnlineMotion()
    online.generation = -1
    online.menu = false
    online.lastMatch = -1
    forgetOnlineSession()
    document.body.classList.remove("online-mode")
    document.documentElement.style.removeProperty("--pilot")
    $("roomBtn").hidden = true
    $("bestInline").textContent = ""
    $("barHint").textContent = "利用墙壁反弹，让炮弹拐弯。"
    try {
      const url = new URL(location.href)
      url.searchParams.delete("room")
      url.searchParams.delete("spectate")
      if (url.hash === "#guest" || url.hash.startsWith("#invite=")) url.hash = ""
      history.replaceState(null, "", url)
    } catch (_) {}
    mode = "room"
    phase = "menu"
    createLocalRoom()
  }
  let pendingGameConfirmation = null
  function captureActionScope() {
    const priorMode = mode,
      code = online.code,
      socket = online.socket,
      member = online.member,
      generation = online.generation,
      connected = online.connected,
      priorPhase = phase,
      players = localRoom.players,
      self = localRoom.self,
      match = localMatchStats
    return () =>
      mode === priorMode &&
      phase === priorPhase &&
      (mode === "online"
        ? online.code === code &&
          online.socket === socket &&
          online.member === member &&
          online.generation === generation &&
          online.connected === connected
        : localRoom.players === players && localRoom.self === self && localMatchStats === match)
  }
  function captureOnlineRoomActionScope() {
    // Leaving or ending this room remains the same intent as rounds/countdowns
    // advance. A different connection, room, or participant still invalidates it.
    const code = online.code,
      socket = online.socket,
      member = online.member
    return () =>
      mode === "online" && online.code === code && online.socket === socket && online.member === member
  }
  function syncEndMatchAction() {
    const button = $("returnRoomBtn")
    if (!button) return
    const text = online.endMatchPending ? "ENDING…" : "结束对战"
    if (button.textContent !== text) button.textContent = text
    button.disabled = mode === "online" && (!online.connected || !!online.endMatchPending)
    $("endInfinityBtn").disabled = button.disabled
    $("endInfinityBtn").textContent = online.endMatchPending ? "Ending…" : "结束无限对战"
  }
  function clearEndMatchPending(message = "") {
    const pending = online.endMatchPending
    if (pending) clearTimeout(pending.timer)
    online.endMatchPending = null
    syncEndMatchAction()
    if (message) {
      if (mode === "online" && online.menu && $("onlineMenuMessage"))
        $("onlineMenuMessage").textContent = message
      toast(message, 3)
    }
  }
  function finishGameConfirmation(accepted) {
    const pending = pendingGameConfirmation
    if (!pending) return
    pendingGameConfirmation = null
    if (accepted) {
      try {
        accepted = !!pending.isCurrent()
      } catch (_) {
        accepted = false
      }
      if (!accepted) toast("此操作已不可用，请重试。", 3)
    }
    const dialog = $("actionConfirmDialog")
    if (dialog?.open) dialog.close()
    clearInput()
    if (mode === "online") sendOnlineInput(true)
    const origin = pending.origin
    if (origin?.isConnected && !origin.disabled && !origin.closest?.("[hidden]"))
      origin.focus({ preventScroll: true })
    pending.resolve(!!accepted)
  }
  function confirmGameAction({ title, message, accept = "继续", isCurrent = () => true }) {
    if (pendingGameConfirmation) return Promise.resolve(false)
    let dialog = $("actionConfirmDialog")
    if (!dialog) {
      dialog = document.createElement("dialog")
      dialog.id = "actionConfirmDialog"
      dialog.className = "feature-dialog"
      dialog.style.width = "min(470px,calc(100vw - 24px))"
      dialog.setAttribute("aria-labelledby", "actionConfirmTitle")
      dialog.setAttribute("aria-describedby", "actionConfirmMessage")
      const header = document.createElement("header")
      header.className = "feature-header"
      const heading = document.createElement("h2")
      heading.id = "actionConfirmTitle"
      header.append(heading)
      const body = document.createElement("div")
      body.className = "feature-body"
      const text = document.createElement("p")
      text.id = "actionConfirmMessage"
      text.style.margin = "0"
      body.append(text)
      const footer = document.createElement("footer")
      footer.className = "feature-footer"
      const actions = document.createElement("div")
      actions.className = "preset-actions"
      actions.style.margin = "0"
      const cancel = document.createElement("button")
      cancel.id = "actionConfirmCancel"
      cancel.type = "button"
      cancel.className = "secondary"
      cancel.textContent = "取消"
      cancel.onclick = () => finishGameConfirmation(false)
      const ok = document.createElement("button")
      ok.id = "actionConfirmAccept"
      ok.type = "button"
      ok.className = "primary"
      ok.onclick = () => finishGameConfirmation(true)
      actions.append(cancel, ok)
      footer.append(actions)
      dialog.append(header, body, footer)
      document.body.append(dialog)
      dialog.addEventListener("cancel", (e) => {
        e.preventDefault()
        finishGameConfirmation(false)
      })
      dialog.addEventListener("close", () => {
        if (!dialog.open) finishGameConfirmation(false)
      })
    }
    const origin = document.activeElement
    $("actionConfirmTitle").textContent = title
    $("actionConfirmMessage").textContent = message
    $("actionConfirmAccept").textContent = accept
    clearInput()
    if (mode === "online") sendOnlineInput(true)
    return new Promise((resolve) => {
      pendingGameConfirmation = { resolve, origin, isCurrent }
      try {
        dialog.showModal()
        $("actionConfirmCancel").focus({ preventScroll: true })
      } catch (_) {
        finishGameConfirmation(false)
      }
    })
  }
  async function leaveOnlineMatch() {
    if (mode !== "online") return
    const isCurrent = captureOnlineRoomActionScope()
    if (
      !(await confirmGameAction({
        title: "离开这场对战？",
        message: online.roomData?.matchmaking?.category
          ? "排位开战后退赛将判负，开战前退出将取消对局。"
          : "返回主界面后，本地坦克将离开这场联机对战。",
        accept: "离开对战",
        isCurrent,
      })) ||
      !isCurrent()
    )
      return
    leaveOnline()
  }
  function toggleOnlineMenu() {
    if (mode !== "online") return
    if ($("restartLocalBtn")) $("restartLocalBtn").hidden = true
    if ($("leaveMatchBtn")) $("leaveMatchBtn").hidden = false
    if (!online.code) return
    if (!online.connected) {
      showReconnecting()
      return
    }
    if (["onlineLobby", "matchOver"].includes(phase)) {
      setScreen("room")
      return
    }
    online.menu = !online.menu
    clearInput()
    sendOnlineInput(true)
    setScreen(online.menu ? "onlineMenu" : null)
    $("onlineMenuEyebrow").textContent = "房间 " + online.code + ", " + online.latency + " 毫秒"
    $("onlineMenuMessage").textContent = roomMember(localPlayerID())?.waitingAgent
      ? "你在下场备战名单中，准备好后会自动入席。"
      : online.spectating
        ? "正在观战，打开菜单期间对战仍在继续。"
        : "打开菜单时对战仍在进行，坦克仍会受到攻击。"
    $("onlineReturnBtn").disabled = false
    $("onlineReturnBtn").firstElementChild.textContent = "返回战场"
    if (online.menu) {
      $("copyInGameBtn").disabled = false
      renderOnlineRoom()
    } else {
      cancelKick()
      canvas.focus({ preventScroll: true })
    }
  }
  function renderRoomStandings(r = roomData()) {
    const key = mode === "online" ? r && online.token : mode === "room" ? localRoom.roomStandings : null
    const members = new Map(roomMembers(r).map((p) => [p.member, p]))
    function identify(row) {
      const member = members.get(row.member)
      if (!member) return { label: row.name }
      const identity = roomPlayerIdentity(member, r)
      return { label: identity.label, color: paintColor(identity.color), local: isDeviceLocalPilot(member, r) }
    }
    const fetchPage = mode === "online" ? (offset) => sendOnline({ type: "room_standings", room: r.code, offset }) : null
    globalThis.bojiRoomStandings?.render(key, r?.roomStandings, r?.roomStandingCount, identify, fetchPage)
  }
  function renderOnlineRoom() {
    if ($("chatBtn")) syncChatStatus()
    const r = roomData()
    if (!r) return
    if (globalThis.bojiRoomStandings) renderRoomStandings(r)
    rememberRenderedRoomSetup(r)
    syncCallsignEditors()
    const isOnline = mode === "online",
      host = r.host === localPlayerID(),
      editable =
        ["lobby", "matchOver"].includes(r.phase) &&
        !r.queue &&
        !r.matchmaking &&
        !r.awayMatch &&
        !r.infinityActive,
      own = roomMember(localPlayerID(), r)
    globalThis.bojiScriptLibrary?.setRoom(isOnline && online.connected && host && editable && !r.rules?.infinity ? r.code : "")
    globalThis.bojiLobby?.showVisibility(isOnline && online.connected && host && !r.matchmaking, !!r.listed)
    globalThis.bojiLobby?.guestInvites?.room(isOnline && online.connected && host ? r : null)
    if (isOnline && phase === "onlineLobby" && r.phase === "lobby") {
      const [mapCols, mapRows] = mapDimensions(r.rules.mapSize, r.rules.portraitMaze)
      if (cols !== mapCols || rows !== mapRows) {
        makeMaze()
        tanks = []
        pickups = []
      }
    }
    const count = r.players.length,
      capacity = roomCapacity(r.rules),
      sides = new Set(r.players.filter((p) => p.connected).map(teamKey)).size
    document.documentElement.style.setProperty("--pilot", paintColor(own?.color || COLORS[0]))
    $("localRoomName").hidden = isOnline
    $("localRoomName").disabled = !host
    if (!isOnline && document.activeElement !== $("localRoomName")) $("localRoomName").value = localRoom.code
    const showAutoStart = isOnline && editable && typeof r.autoStart === "boolean"
    $("roomAutoStartLabel").hidden = !showAutoStart
    $("roomAutoStart").checked = r.autoStart === true
    $("roomAutoStart").disabled = !showAutoStart || !host || !online.connected
    const canRenameRoom = isOnline && host && editable
    $("roomCodeEditor").hidden = !canRenameRoom
    $("roomCodeDisplay").hidden = !isOnline || canRenameRoom
    $("roomCodeDisplay").textContent = isOnline ? online.code : localRoom.code
    $("roomNameLabel").hidden = isOnline && !canRenameRoom
    $("roomNameLabel").htmlFor = canRenameRoom ? "onlineRoomCode" : "localRoomName"
    if (canRenameRoom && document.activeElement !== $("onlineRoomCode"))
      $("onlineRoomCode").value = online.code
    $("onlineRoomCode").disabled = online.roomRenamePending
    const canInviteHuman = !!globalThis.bojiLobby?.guestInvites?.canInviteHuman()
    $("copyInviteBtn").firstElementChild.textContent = isOnline
      ? "邀请好友"
      : infinityOffline
        ? "分享无限战场"
        : "分享联机房间"
    $("copyInviteBtn").hidden = isOnline && (!!own?.guestPlayer || (host && globalThis.leqraPlatform?.hostOnly && !canInviteHuman))
    $("copyInviteBtn").disabled = !!online.connecting
    $("seatCount").textContent = count + " / " + capacity
    $("rosterTools").hidden = !host || !editable || count >= capacity
    if ($("rosterTools").hidden) $("rosterTools").open = false
    $("addLocalBtn").disabled = count >= capacity || roomMembers(r).some((p) => p.kind === "local")
    $("addBotBtn").disabled = count >= capacity
    const p2 = secondaryMember()
    $("localControlsNote").hidden = !p2 || !!p2.spectating
    $("roomRoster").classList.remove("host-roster")
    renderRoomPlayerRows($("roomRoster"), r.players, r, false, true)
    const pending = online.kickPending
    if (pending && !roomMembers(r).some((p) => p.id === pending.id && p.member === pending.member))
      cancelKick()
    $("hostControls").hidden = !isOnline || !host || !online.connected
    renderRoomPlayerRows(
      $("menuKickRoster"),
      r.players.filter((p) => p.id !== localPlayerID()),
      r,
      true,
    )
    $("returnRoomBtn").hidden = !host || (isOnline && !!(r.matchmaking || r.queue || r.awayMatch))
    syncEndMatchAction()
    $("copyInGameBtn").hidden =
      !isOnline || !!own?.guestPlayer || !!(host && globalThis.leqraPlatform?.hostOnly && !canInviteHuman)
    $("copyInGameBtn").disabled = false
    if (isOnline) $("copyInGameBtn").textContent = "邀请好友"

    $("readyBtn").hidden = !isOnline || host || !!own?.spectating
    $("readyBtn").disabled = !online.connected
    $("readyBtn").firstElementChild.textContent = r.infinityActive
      ? r.infinityPublic
        ? "加入公开无限战场"
        : "进入无限战场"
      : "准备"
    if (r.infinityActive) $("readyBtn").removeAttribute("aria-pressed")
    else $("readyBtn").setAttribute("aria-pressed", String(!!own?.ready))
    $("endInfinityBtn").hidden = !r.infinityActive || !host
    const canStart = isOnline ? r.canStart : !roomStartError(r)
    $("startRoomBtn").hidden = !host || (!!own?.spectating && !!r.infinityActive)
    $("startRoomBtn").disabled = !host || !canStart || (isOnline && !online.connected)
    $("startRoomBtn").firstElementChild.textContent = "开始"
    const complete = r.phase === "matchOver"
    $("roomEyebrow").hidden = isOnline
    $("roomEyebrow").textContent = "本地房间"
    $("roomTitle").hidden = true
    $("roomTitle").textContent = ""
    $("roomStatus").textContent = r.rules.infinity
      ? isOnline
        ? "分享邀请链接，邀请好友加入无限战场。"
        : "可与当前成员对战，也可分享房间邀请好友。"
      : complete && survivalResultState()
        ? survivalResultText() + " 调整小队或再来一局。"
        : complete
          ? (roundWinner < 0 ? "双方同分，对战打平。" : "对战结束。") + " 调整房间设置或再来一局。"
          : survivalMode(r.rules)
            ? "小队可有 1–4 辆坦克，也可全部由机器人组成。每五波出现一名首领，接下来的首领会更强。"
            : isOnline
              ? count === capacity
                ? "8 个坦克席位已满，新加入者仍可观战。"
                : "房间已联机，分享邀请链接即可邀请好友。"
              : "本地对战已就绪，分享房间会保留当前阵容和队伍。"
    $("leaveRoomBtn").hidden = !isOnline || host
    $("unshareRoomBtn").hidden = !(isOnline && host && editable)
    $("unshareRoomBtn").disabled = !!online.unsharePending
    $("roomBtn").hidden = false
    $("roomBtn").textContent = isOnline ? online.code : "房间"
    syncFeatureSummary()
    syncSpectators()
    if ($("victoryDialog")?.open) syncResultActions()
    renderMatchmaking()
    if (isOnline && own?.spectating && r.infinityActive && !r.infinityPublic) {
      $("readyBtn").hidden = true
      $("startRoomBtn").hidden = false
      $("startRoomBtn").disabled = !online.connected
      $("startRoomBtn").firstElementChild.textContent = "观战无限模式"
    }
  }
  function inviteCopyDetails() {
    const url = onlineInviteURL(false)
    // A localhost URL is never offered as a working invitation to another device.
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    return {
      loopback,
      text: loopback
        ? "房间 " + online.code + " ，打开服务器的局域网或公网地址，再输入此代码加入。"
        : url.href,
    }
  }
  function syncInviteFallback() {
    const { loopback, text } = inviteCopyDetails(),
      field = $("inviteFallback")
    $("inviteInstructions").textContent = loopback
      ? "复制下方文字。好友需要打开服务器的局域网或公网地址。"
      : "复制链接发给好友，进房后可选择参赛或观战。"
    field.value = text
    if (document.activeElement === field) field.select()
  }
  async function copyOnlineInvite() {
    if (mode === "room") {
      shareLocalRoom()
      return
    }
    if (mode !== "online" || !online.connected) return
    if (globalThis.bojiLobby?.guestInvites?.openHuman()) return
    const isCurrent = captureOnlineRoomActionScope(),
      { loopback, text } = inviteCopyDetails()
    try {
      await navigator.clipboard.writeText(text)
    } catch (_) {
      if (!isCurrent() || !online.connected) return
      syncInviteFallback()
      openFeature("invite")
      $("inviteFallback").focus({ preventScroll: true })
      $("inviteFallback").select()
      return
    }
    if (!isCurrent() || !online.connected) return
    if (loopback) {
      $("roomStatus").textContent = "房间代码已复制。好友需要打开服务器的局域网或公网地址。"
      if (phase !== "onlineLobby" && phase !== "matchOver")
        toast("房间 " + online.code + "，请使用服务器的局域网地址", 3)
      return
    }
    $("roomStatus").textContent = "邀请链接已复制，可发送给好友。"
    toast("邀请链接已复制", 1.8)
  }
  function netTank(t, previous = null, shieldHit = false) {
    const fresh = !previous || previous.spawnSerial !== t.spawnSerial || !previous.alive
    const spawnProtected =
      t.alive &&
      t.invulnerable > 0 &&
      !(t.starmanTime > 0) &&
      !shieldHit &&
      (t.spawnProtected ??
        (fresh || (previous.spawnProtected && t.invulnerable <= previous.invulnerable + 1e-8)))
    return { ...t, human: !t.bot, team: t.team ?? 0, spawnProtected, ai: { target: -1 } }
  }
  function receiveOnlineState(s) {
    // A replaceable fixed-maze snapshot can follow the reliable Infinity launch.
    if (!online.connected || (online.roomData?.infinityActive && s.phase !== "lobby")) return
    const now = performance.now(),
      previousPhase = phase,
      previousSurvival = survivalState(),
      newMap = s.generation !== online.generation
    // Never apply a new generation to an old maze while its reliable map is pending.
    if (newMap && s.generation > 0 && !s.world) return
    if (!newMap && s.tick <= (online.snapshots.at(-1)?.tick ?? -1)) return
    if (s.world) {
      cols = s.world.cols
      rows = s.world.rows
      W = s.world.width
      H = s.world.height
      walls = s.world.walls
      grid = []
      cacheMap()
      resize()
    }
    if (newMap) {
      closeVictory()
      goUntil = 0
      online.generation = s.generation
      resetOnlineMotion()
      particles = []
      rings = []
      traces = []
      bullets = []
      if (s.generation > 0) pickups = []
      shake = 0
      clearInput()
    }
    s.bullets = (s.bullets || []).concat(
      Net.expandMachineBullets(s.machineBullets, COLORS, s.machineAmmoEpochs),
    )
    delete s.machineBullets
    delete s.machineAmmoEpochs
    if (s.boostedBulletIds?.length) {
      const boosted = new Set(s.boostedBulletIds)
      for (const b of s.bullets) if (boosted.has(b.id)) b.boosted = true
    }
    delete s.boostedBulletIds
    const priorTanks = online.snapshots.at(-1)?.tankMap
    s.received = now
    s.tanks = s.tanks.map((t) =>
      netTank(
        t,
        priorTanks?.get(t.id),
        t.invulnerable > 0 &&
          s.events?.some(
            (e) =>
              e.type === "shield" &&
              e.player === t.id &&
              (e.spawnSerial || 0) === (t.spawnSerial || 0) &&
              (e.generation === undefined || e.generation === s.generation),
          ),
      ),
    )
    s.tankMap = new Map(s.tanks.map((t) => [t.id, t]))
    s.bulletMap = new Map(s.bullets.map((b) => [b.id, b]))
    online.buffer.push(s, now)
    phase = s.phase === "lobby" ? "onlineLobby" : s.phase
    round = s.round
    roundClock = s.roundClock
    phaseTime = s.phaseTime
    roundWinner = s.winner
    scores = s.scores
    if (phase === "onlineLobby" && online.endMatchPending && !online.roomData?.infinityActive)
      clearEndMatchPending()
    if (phase === "playing" && previousPhase === "countdown") {
      goUntil = now + 550
      if (round === 1) showStartingControls()
    }
    if (s.objectives?.suddenDeath) goUntil = 0
    if (
      s.objectives?.survival &&
      (s.objectives.survival.status !== previousSurvival?.status ||
        s.objectives.survival.wave !== previousSurvival?.wave)
    ) {
      clearInput()
      sendOnlineInput(true)
      online.localBullets.clear()
      goUntil = 0
    }
    if (previousPhase === "playing" && phase !== "playing") {
      clearInput()
      sendOnlineInput(true)
      online.localBullets.clear()
    }
    const ownedIDs = online.ownedIDs,
      activeIDs = online.activeIDs
    ownedIDs.clear()
    activeIDs.clear()
    if (!online.scripted) ownedIDs.add(online.id)
    const local2 = secondaryID()
    if (local2 !== undefined) ownedIDs.add(local2)
    for (const t of s.tanks)
      if (ownedIDs.has(t.id)) {
        online.shots.sync(t, phase, now)
        if (t.alive) activeIDs.add(t.id)
      }
    online.shots.prune(now, activeIDs)
    if (phase !== "matchOver") closeVictory()
    const predictionPaused = phase !== "playing" || survivalBreak()
    const p2 = secondLocal()
    if (p2) {
      const t2 = s.tankMap.get(p2.id)
      if (t2)
        online.secondary.predictor.reconcile(
          t2,
          newMap || predictionPaused || t2.spawnSerial !== online.secondary.predictor.state?.spawnSerial,
        )
    }
    const me = s.tankMap.get(online.id)
    if (me && !online.scripted) {
      online.predictor.reconcile(
        me,
        newMap || predictionPaused || me.spawnSerial !== online.predictor.state?.spawnSerial,
      )
      online.predicted = online.predictor.state
    }
    // Generation zero has no world or simulated bodies: retain the local lobby
    // preview until a real round supplies its maze and tanks together.
    if (!s.tanks.length && s.generation > 0) tanks = []
    if (phase === "onlineLobby") {
      online.menu = false
      online.effectQueue.length = 0
      if (phase !== previousPhase || newMap) {
        setScreen("room")
        renderOnlineRoom()
      }
    } else if (phase === "matchOver") {
      online.menu = false
    } else if (["onlineLobby", "matchOver", "menu"].includes(previousPhase) || newMap) {
      online.menu = false
      setScreen(null)
    } else if (!online.menu && phase !== previousPhase) setScreen(null)
    const events = s.events || [],
      ignoreEffects = phase === "onlineLobby" || online.roomData?.infinityActive
    const flights = (online.flights ||= new Net.ProjectileFlights())
    flights.rememberTanks(s.tanks, now)
    flights.accept(events, now, !online.eventsInitialized || ignoreEffects, s.tick)
    for (const e of events)
      if (
        e.flight &&
        ownedIDs.has(e.flight.owner) &&
        (flights.seen.has(e.flight.id) ||
          online.presentedShots?.has(
            online.shots.key(e.flight.owner, e.spawnSerial, e.shotSerial) + ":" + (e.pellet || 0),
          ))
      )
        flights.expedite(e.flight.id)
    if (phase === "matchOver") {
      if (s.matchStats) creditOnlineWin(s.matchStats, online.member)
      if (online.lastMatch !== s.generation) {
        online.lastMatch = s.generation
        queueMatchPresentation(
          () => {
            setScreen("room")
            renderOnlineRoom()
            showVictory(s.winner, s.tanks, s.matchStats)
          },
          onlineMatchResultDelay(s, previousPhase, newMap),
        )
      }
    }
    if (!online.eventsInitialized) {
      online.lastEvent = events.at(-1)?.id || 0
      online.eventsInitialized = true
    } else
      for (const e of events) {
        if (e.id <= online.lastEvent) continue
        online.lastEvent = e.id
        if (ignoreEffects) continue
        const own = ownedIDs.has(e.player)
        if (
          e.contact ||
          e.flight ||
          (e.type === "roundEnd" && flights.pendingPresentation) ||
          (!own && ["shot", "laser"].includes(e.type) && phase === "playing" && Number.isFinite(e.tick))
        ) {
          online.effectQueue.push({ e, s })
          if (online.effectQueue.length > flights.capacity * 2) online.effectQueue.shift()
        } else onlineEffect(e, s)
      }
    gameStarted = s.generation > 0
    if (online.restartWavePending && newMap) clearRestartWavePending()
    if (online.menu || phase === "matchOver") syncRestartWaveActions()
    // Normal snapshots don't rebuild the entire scoreboard/ammo DOM every 33 ms.
    if (
      newMap ||
      phase !== previousPhase ||
      s.tanks.some((t) => ownedIDs.has(t.id) && Net.ammoEpoch(t) !== Net.ammoEpoch(priorTanks?.get(t.id)))
    )
      updateHUD(true)
  }
  function onlineEffect(e, s) {
    if (e.generation !== undefined && e.generation !== s.generation) return
    if ((e.type === "hit" || e.type === "shield") && Number.isFinite(e.tick)) {
      // Damage is applied immediately from authority. Its instantaneous beam must
      // reach the screen with it, even while unrelated remote fire stays buffered.
      for (let i = 0; i < online.effectQueue.length;) {
        const queued = online.effectQueue[i],
          shot = queued.e
        if (
          queued.s.generation === s.generation &&
          shot.tick === e.tick &&
          shot.player === e.owner &&
          (shot.type === "laser" || (shot.type === "shot" && shot.text === "laser"))
        ) {
          online.effectQueue.splice(i, 1)
          onlineEffect(shot, queued.s)
        } else i++
      }
    }
    if (e.type === "laser") {
      const key = online.shots.key(e.player, e.spawnSerial, e.shotSerial),
        preview = traces.find((t) => t.previewKey === key)
      if (preview) {
        preview.x = e.x
        preview.y = e.y
        preview.endX = e.endX
        preview.endY = e.endY
        if (e.points) preview.points = e.points.map((p) => ({ ...p }))
        // Correct a live preview without extending it. The audio dedupe outlives
        // the beam, so it must not hide the actual path after a late confirmation.
      } else laserEffect(e.x, e.y, e.endX, e.endY, e.color, e.points)
    } else if (e.type === "blast") blastEffect(e.x, e.y, e.color, e.radius || BLAST_RADIUS)
    if (e.type === "impact") impactEffect(e.x, e.y, e.color, e.radius || 25)
    const t = s.tankMap.get(e.player),
      color = e.color || COLORS[e.player] || COLORS[0]
    if (e.type === "shot") {
      if (online.shots.heard(e.player, e.spawnSerial, e.shotSerial)) {
        online.presentationMetrics.suppressedSounds++
        return
      }
      const angle = e.angle ?? t?.angle ?? 0,
        tip = Math.min(27, 30 - barrelRetraction({ x: e.x, y: e.y, angle, recoil: 1 }))
      burst(e.x + Math.cos(angle) * tip, e.y + Math.sin(angle) * tip, color, 3, 40)
      shotSound(
        e.text,
        e.player === online.id || e.player === secondaryID(),
        time,
        false,
        e.tick,
        online.shots,
      )
    }
    if (e.type === "suddenDeath") {
      goUntil = 0
      clearInput()
      toast(e.text || "突然死亡，不可重生", 3)
      addLog(e.text || "突然死亡")
    }
    if (e.type === "objective") {
      if (e.text) {
        addLog(e.text)
        toast(e.text, 2)
      }
      pickupSound()
    }
    if (e.type === "respawn") {
      addRing(e.x, e.y, color, 38)
    }
    if (e.type === "hit") {
      burst(e.x, e.y, color, 34, 190)
      burst(e.x, e.y, "#f7ecbb", 12, 130)
      addRing(e.x, e.y, color, 70)
      boom()
      if (e.player === online.id || e.player === secondaryID()) eventShake(e.x, e.y, 0.12)
      if (e.text) addLog(e.text)
    }
    if (e.type === "shield") {
      burst(e.x, e.y, POWER.shield.color, 18, 120)
      addRing(e.x, e.y, POWER.shield.color, 58)
      shieldSound()
      if (e.player === online.id) toast("护盾挡下攻击", 1.8)
    }
    if (e.type === "pickup") {
      const def = POWER[e.text]
      if (def) {
        burst(e.x, e.y, def.color, 12, 90)
        addRing(e.x, e.y, def.color, 44)
        const localIndex = localPilotIndex(e.player)
        if (localIndex >= 0) {
          pickupSound()
          setPilotFeedback(localIndex, pickupMessage(e.text), 2.5)
        }
      }
    }
    if (e.type === "roundEnd") {
      addLog(e.owner < 0 ? "回合打平，双方均不得分。" : winnerName(e.owner) + " 赢得此回合。")
      tone(e.owner === online.id ? 600 : 300, 450, 0.16, 0.012, "sine")
    }
  }
  function predictOnlineTank(dt) {
    if (!online.predictor || phase !== "playing" || survivalBreak() || !online.connected) return
    if (!online.spectating && !online.scripted) {
      online.predictor.advance(dt, onlineControls(), (input) => sendOnlineInput(false, input))
      online.predicted = online.predictor.state
    }
    if (secondLocal())
      online.secondary.predictor.advance(dt, onlineControls(true), (input) =>
        sendOnlineInput(false, input, true),
      )
  }
  function onlineUpdate(dt) {
    updateTraces(dt)
    fxTime += dt
    time += dt
    if (toastTime > 0) {
      toastTime -= dt
      if (toastTime <= 0) $("toast").hidden = true
    }
    const drag = Math.exp(-3 * dt)
    for (const p of particles) {
      p.life -= dt
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.vx *= drag
      p.vy *= drag
    }
    compactLife(particles)
    for (const r of rings) r.life -= dt
    compactLife(rings)
    shake = Math.max(0, shake - dt)
    if (
      online.connected &&
      phase !== "onlineLobby" &&
      phase !== "matchOver" &&
      performance.now() - online.lastMessage > 4500
    ) {
      online.socket?.close(4000, "连接停滞")
      return
    }
    predictOnlineTank(dt)
    if (online.connected) {
      previewOnlineFire(false, onlineControls(), performance.now())
      if (secondLocal()) previewOnlineFire(true, onlineControls(true), performance.now())
    }
    uiClock -= dt
    if (uiClock <= 0) {
      updateHUD()
      uiClock = 0.08
    }
  }
  function projectOnlineBullet(b, dt, maxAhead = 0.12) {
    const copy = { ...b }
    if (copy.kind === "homing") copy.rangeLeft ??= W + H
    let left = Math.min(clamp(maxAhead, 0, 0.35), Math.max(0, dt), Math.max(0, b.life))
    // Visual-only, short, wall-aware extrapolation. Do not choose a target locally.
    while (left > 0.00001) {
      const step = Math.min(1 / 60, left, copy.kind === "homing" ? copy.rangeLeft / MISSILE_SPEED : Infinity)
      if (step <= 1e-9) break
      left -= step
      const lifeBefore = copy.life
      copy.life = Math.max(0, copy.life - step)
      copy.age += step
      if (copy.kind === "grenade") {
        const drag = grenadeDragFactor(lifeBefore, copy.life)
        copy.vx *= drag
        copy.vy *= drag
      }
      let rest = step
      for (let i = 0; i < 4 && rest > 0.00001; i++) {
        if (copy.kind === "homing") rest = Math.min(rest, copy.rangeLeft / MISSILE_SPEED)
        const hit = projectileWall(copy.kind, copy.x, copy.y, copy.vx * rest, copy.vy * rest, copy.r),
          span = rest * (hit ? hit.t : 1)
        copy.x += copy.vx * span
        copy.y += copy.vy * span
        spendMissileRange(copy, Math.hypot(copy.vx, copy.vy) * span)
        if (!hit) break
        missileWallNudge(copy, hit)
        rest -= span
      }
    }
    return copy
  }

  function previewOnlineFire(second, controls, now) {
    if (!second && online.scripted) return
    const id = second ? secondaryID() : online.id,
      channel = second ? online.secondary : online
    const auth = online.snapshots.at(-1)?.tankMap.get(id),
      pose = channel?.predictor?.state
    if (!online.shots || !auth || !pose) return
    const active =
      phase === "playing" &&
      online.connected &&
      controls.fire &&
      !online.menu &&
      now - (online.snapshots.at(-1)?.received || 0) < 450
    if (
      !active ||
      !auth.alive ||
      (auth.spawnProtected && auth.invulnerable > (now - online.snapshots.at(-1).received) / 1000)
    ) {
      online.shots.tryFire(auth, !!controls.fire, now, { active: false, sequence: channel.seq })
      return
    }
    const age = (now - online.snapshots.at(-1).received) / 1000,
      turretAim =
        Math.hypot(controls.aimX || 0, controls.aimY || 0) > 0.1
          ? Math.atan2(controls.aimY || 0, controls.aimX || 0)
          : null
    let t = {
      ...auth,
      x: pose.x,
      y: pose.y,
      angle: turretAim ?? pose.angle,
      ghostTime: pose.ghostTime,
      starmanTime: Math.max(0, (auth.starmanTime || 0) - age),
    }
    const grenade = ownedGrenades(t).length > 0 || online.shots.pendingGrenade(id),
      power = t.power || ""
    const v = online.shots.tryFire(t, !!controls.fire, now, {
      active,
      grenade,
      sequence: channel.seq,
      blocked: muzzleBlocked(t),
      // Lasers bypass the projectile-slot cap, matching authoritative fireLaser.
      free: power === "laser" ? Infinity : powerCapacity(t) - activeAmmo(t),
      need: power === "laser" ? 0 : power === "scatter" ? 3 : 1,
      charged: ["laser", "cannon", "homing", "grenade", "scatter"].includes(power),
      cooldown: cooldownDuration(power),
      onDryFire: dryFireSound,
      ttl: Math.max(350, online.latency * 2 + 120),
    })
    if (!v) return
    online.presentationMetrics.previews++
    // Use the corrected visual pose for the muzzle; movement state is never changed.
    const visual = tanks.find((n) => n.id === id)
    if (visual && visual.spawnSerial === auth.spawnSerial) {
      const corrected = { ...t, x: visual.x, y: visual.y, angle: turretAim ?? visual.angle }
      if (!muzzleBlocked(corrected)) t = corrected
    }
    if (power === "laser") {
      const beam = laserTrace(t)
      laserEffect(beam.x, beam.y, beam.endX, beam.endY, POWER.laser.color, beam.points)
      if (traces.length) traces.at(-1).previewKey = v.key
    } else
      v.shells = (power === "scatter" ? [-0.21, 0, 0.21] : [0]).map((offset, pellet) => ({
        ...muzzleProjectile(t, t.angle + offset),
        pellet,
        shotSerial: v.shot,
        spawnSerial: v.life,
        ammoEpoch: v.ammoEpoch,
        preview: true,
      }))
    if (!(v.boosted || power === "rapid") || power === "grenade" || v.shot % 4 === 1) {
      const tip = Math.min(27, 30 - barrelRetraction(t))
      burst(t.x + Math.cos(t.angle) * tip, t.y + Math.sin(t.angle) * tip, t.color, 3, 40)
    }
    shotSound(power, true, undefined, v.boosted)
    if (power !== "rapid") updateCombatFeedback(true)
  }
  function localBulletVisual(n, now, since) {
    const key = online.shots.key(n.owner, n.spawnSerial, n.shotSerial),
      candidate = online.shots.previews.get(key),
      v = candidate && Net.ammoEpoch(candidate) === Net.ammoEpoch(n) ? candidate : null,
      source = v?.shells[n.pellet || 0]
    let state = online.localBullets.get(n.id)
    if (!state) {
      // Keep a locally predicted shot on its forward timeline on confirmation.
      // Never draw it at a future point then rewind into the remote buffer.
      const bornAt = source ? v.at : now - (n.age || 0) * 1000
      state = { bornAt, age: n.age || 0 }
      online.localBullets.set(n.id, state)
      if (v) {
        v.confirmed.add(n.pellet || 0)
        online.presentationMetrics.confirmed++
      }
    }
    // An absolute local birth clock, NOT time since the newest packet: packet
    // jitter must not restart projectile animation on every arrival.
    state.age = Math.max(state.age, (now - state.bornAt) / 1000, n.age || 0)
    const item = projectOnlineBullet(n, clamp(state.age - (n.age || 0), 0, 0.35), 0.35)
    if (v) {
      v.confirmed.add(n.pellet || 0)
    }
    return item
  }
  function projectileOnTimeline(n, sample) {
    if (!sample || sample.time < sample.a.netTime) return null
    const a = sample.a.bulletMap.get(n.id),
      b = sample.b.bulletMap.get(n.id)
    if (sample.alpha === 1) {
      if (!b) return null
      return sample.extrapolate > 0 ? projectOnlineBullet(b, sample.extrapolate) : { ...b }
    }
    // Wait for the first authoritative sample to reach the playback cursor. The
    // previous path drew latest immediately, then jumped BACK to buffered samples.
    if (!a) return null
    if (!b) {
      return projectOnlineBullet(a, Math.max(0, sample.time - sample.a.netTime) / 1000)
    }
    if (a.bounces !== b.bounces) {
      const cache = (projectileOnTimeline.paths ||= new Map()),
        key = sample.a.tick + ":" + sample.b.tick + ":" + n.id
      let saved = cache.get(key)
      if (!saved || saved.a !== a || saved.b !== b) {
        saved = {
          a,
          b,
          path: Net.RicochetPath.between(a, b, (sample.b.netTime - sample.a.netTime) / 1000, projectileWall, {
            nudge: 0.08,
          }),
        }
        if (cache.size >= 256) cache.delete(cache.keys().next().value)
        cache.set(key, saved)
      }
      return saved.path
        ? saved.path.sample(sample.alpha)
        : projectOnlineBullet(a, Math.max(0, sample.time - sample.a.netTime) / 1000)
    }
    const f = sample.alpha,
      item = {
        ...b,
        x: a.x + (b.x - a.x) * f,
        y: a.y + (b.y - a.y) * f,
        vx: a.vx + (b.vx - a.vx) * f,
        vy: a.vy + (b.vy - a.vy) * f,
        life: a.life + (b.life - a.life) * f,
        age: a.age + (b.age - a.age) * f,
        rangeLeft:
          typeof a.rangeLeft === "number" ? a.rangeLeft + (b.rangeLeft - a.rangeLeft) * f : undefined,
      }
    return item
  }
  function applyOnlineTankEffects(t, source, age) {
    // Share equipment expiry between buffered tank drawings and pilot HUDs.
    // Only the caller's visual copy changes; snapshots and predictors stay intact.
    t.spawnProtected = !!source?.spawnProtected
    t.invulnerable = Math.max(0, (source?.invulnerable || 0) - age)
    const weaponAge = Math.max(0, age - (source?.starmanTime || 0))
    t.powerTime = Math.max(0, (source?.powerTime || 0) - weaponAge)
    t.power = t.powerTime > 0 ? source?.power : null
    t.charges = t.power ? source?.charges || 0 : 0
    t.machineRounds = t.power ? source?.machineRounds || 0 : 0
    t.shield = Math.max(0, (source?.shield || 0) - age)
    t.shieldCharges = t.shield > 0 ? source?.shieldCharges || 0 : 0
    t.speedTime = Math.max(0, (source?.speedTime || 0) - age)
    t.speedStacks = t.speedTime > 0 ? source?.speedStacks || 0 : 0
    t.ghostTime = Math.max(0, (source?.ghostTime || 0) - age)
    t.starmanTime = Math.max(0, (source?.starmanTime || 0) - age)
    return t
  }
  // One render pass per animation frame. Own fire is cosmetic-predicted; other
  // weapons share their shooter's buffered timeline. Go still owns every hit.
  function renderOnlineMotion(dt, now) {
    const s = online.snapshots.at(-1)
    if (!s || s.generation <= 0) return
    const playing = phase === "playing" && !survivalBreak(),
      sample = online.buffer.advance(dt),
      local2ID = secondaryID(),
      since = clamp((now - s.received) / 1000, 0, 0.25),
      ownIDs = online.ownedIDs,
      activeIDs = online.activeIDs,
      present = online.trailIDs
    ownIDs.clear()
    activeIDs.clear()
    present.clear()
    if (!online.scripted) ownIDs.add(online.id)
    if (local2ID !== undefined) ownIDs.add(local2ID)
    if (playing && online.connected)
      for (const t of s.tanks) if (t.alive && ownIDs.has(t.id)) activeIDs.add(t.id)
    online.shots.prune(now, activeIDs)
    bullets.length = 0
    const appendBullet = (n, item) => {
      if (!item || online.flights?.controls(n.id, (sample?.time ?? s.tick * Net.STEP_MS) / Net.STEP_MS))
        return
      if (n.kind === "rapid") {
        bullets.push(item)
        return
      }
      const trail = online.trails.get(n.id) || []
      if (playing && (!trail.length || Math.hypot(trail.at(-1).x - item.x, trail.at(-1).y - item.y) > 0.01))
        trail.push({ x: item.x, y: item.y })
      if (trail.length > (WEBKIT_ENGINE ? 7 : 11)) trail.shift()
      online.trails.set(n.id, trail)
      present.add(n.id)
      item.trail = trail
      bullets.push(item)
    }
    for (const n of s.bullets)
      if (!playing || ownIDs.has(n.owner))
        appendBullet(n, playing ? localBulletVisual(n, now, since) : { ...n })
    if (playing && sample) {
      const frame = sample.alpha === 1 ? sample.b : sample.a
      for (const n of frame.bullets)
        if (!ownIDs.has(n.owner)) appendBullet(n, projectileOnTimeline(n, sample))
    }
    if (online.flights) {
      online.flights.observe(bullets)
      for (const item of online.flights.sample((sample?.time ?? s.tick * Net.STEP_MS) / Net.STEP_MS, now, {
        own: ownIDs,
        localTick: s.tick + since / Net.STEP,
      }))
        bullets.push({ ...item, color: COLORS[item.colorIndex] })
    }
    const sceneTanks = online.flights?.contactCount
      ? s.tanks.concat(online.flights.missingTanks(s.tankMap))
      : s.tanks
    tanks = sceneTanks.map((n) =>
      !playing
        ? { ...n }
        : n.id === online.id && !online.scripted && online.predictor.state
          ? online.predictor.visual(dt, true)
          : n.id === local2ID && online.secondary?.predictor.state
            ? online.secondary.predictor.visual(dt, true)
            : online.buffer.tank(n.id, sample, moveTank) || { ...n },
    )
    for (const id of online.trails.keys()) if (!present.has(id)) online.trails.delete(id)
    for (const id of online.localBullets.keys()) if (!s.bulletMap.has(id)) online.localBullets.delete(id)
    for (const v of online.shots.previews.values()) {
      if (v.accepted) continue // A shot destroyed before the first snapshot must not linger.
      for (const shell of v.shells) {
        if (shell.dead || shell.launchHit !== undefined || v.confirmed.has(shell.pellet)) continue
        const age = Math.max(0, (now - v.at) / 1000),
          item = projectOnlineBullet(shell, Math.min(age, 0.35), 0.35)
        // In a prolonged outage, don't let an unconfirmed projectile drift forever.
        if (age > 0.35) continue
        item.trail = []
        item.preview = true
        bullets.push(item)
        ;(online.presentedShots ||= new Set()).add(v.key + ":" + (shell.pellet || 0))
        if (online.presentedShots.size > 1024)
          online.presentedShots.delete(online.presentedShots.values().next().value)
      }
    }
    if (playing) updateOnlineBounceSounds(bullets, s.generation)
    const effectAge = playing ? Math.max(0, (now - s.received) / 1000) : 0
    for (let i = 0; i < tanks.length; i++) {
      const t = tanks[i],
        source = s.tankMap.get(t.id) || t,
        live = playing && t.alive,
        age = live ? effectAge : 0
      // Buffer poses, not equipment. Counts and timers follow the newest authority
      // on visual copies, including refresh/expiry between received snapshots.
      applyOnlineTankEffects(t, source, age)
      t.recoil = live ? Math.max(0, (source?.recoil || 0) - since * 9) : 0
      if (ownIDs.has(t.id)) {
        if (online.shots.heard(t.id, source?.spawnSerial, source?.shotSerial)) t.recoil = 0
        for (const v of online.shots.previews.values())
          if (v.owner === t.id) t.recoil = Math.max(t.recoil, Math.max(0, 1 - ((now - v.at) / 1000) * 9))
      }
      if (online.flights) tanks[i] = online.flights.visualTank(source, t, sample, now, moveTank)
    }
    for (let i = 0; i < online.effectQueue.length;) {
      const { e, s: origin } = online.effectQueue[i],
        status = online.flights?.status(e, s.tankMap) || "ready"
      if (status === "drop") {
        online.effectQueue.splice(i, 1)
        continue
      }
      if (
        status === "wait" ||
        (e.flight && online.flights?.pending(e.flight.id)) ||
        (e.type === "roundEnd" && online.flights?.pendingPresentation) ||
        (phase === "playing" && e.tick * Net.STEP_MS > (sample?.time ?? Infinity))
      ) {
        i++
        continue
      }
      online.effectQueue.splice(i, 1)
      onlineEffect(e, origin)
    }
    // The completed Survival wave stays frozen until its replacement countdown.
    const tickAge = playing ? since : 0
    pickups = s.pickups
      .map((p) => ({ ...p, age: p.age + tickAge, life: p.life - tickAge }))
      .filter((p) => p.life > 0)
    phaseTime = Math.max(0, s.phaseTime - (phase === "countdown" || phase === "roundOver" ? since : 0))
    roundClock = Math.max(0, s.roundClock - tickAge)
  }

  function onlineHUD() {
    setText("roomBtn", online.code || "房间")
    $("roomBtn").title = "房间 " + online.code + ", " + online.latency + " ms"
    $("roomBtn").hidden = !online.code
    const stale = performance.now() - (online.snapshots.at(-1)?.received || 0) > 250
    setText(
      "bestInline",
      online.connected ? (stale ? "连接不稳定， " : "") + (online.latency || "—") + " 毫秒" : "连接",
    )
    $("bestInline").title =
      "网络往返延迟，平滑缓冲 " +
      Math.round(online.buffer?.delay || 0) +
      " 毫秒。连接更近的服务器可降低网络延迟。"
    setText("barHint", "打开菜单时联机对战仍在继续。")
    if (!online.connected || online.menu) $("announcer").hidden = true
  }
  function composingKey(e) {
    return e.isComposing || e.keyCode === 229
  }
  function startInfinity(kind, credentials = {}) {
    if (!window.leqraInfinity) {
      $("roomStatus").textContent = "无法加载无限模式，请重新加载网页后再试。"
      return
    }
    if ($("infiniteArena").open) return
    const localRoster = localRoom.players
    const onJoined =
      kind === "online" && !credentials.code && mode === "room"
        ? () => {
            if (
              mode !== "room" ||
              localRoom.players !== localRoster ||
              !localRoster.some((p) => p.kind === "bot")
            )
              return
            localRoom.players = localRoster.filter((p) => p.kind !== "bot")
            persistLocalRoomRules()
            resetPreviewIfLobby()
            renderOnlineRoom()
          }
        : undefined
    const primaryId = localPlayerID(),
      primary = roomMember(primaryId),
      secondary = secondLocal(),
      room = roomData()
    const roomRules = !credentials.public && (kind === "offline" || credentials.code) ? currentRules() : null
    closeVictory()
    clearInput()
    cancelPendingAudio()
    window.leqraInfinity.start(kind, {
      name: primary?.name,
      onError: (error) => {
        $("roomStatus").textContent = error.message
      },
      onProtocolMismatch: (message) => {
        window.leqraInfinity.close()
        $("roomStatus").textContent = message
        showVersionMismatch(message)
      },
      bindings: () => bindings,
      roomRules,
      onJoined,
      colorIndex: colorIndex(primaryId, primary?.team, primary?.colorIndex),
      localColorIndex: secondary ? colorIndex(secondary.id, secondary.team, secondary.colorIndex) : undefined,
      roster: roomRules ? room?.players || [] : [],
      localStandingsRoom: kind === "offline" && mode === "room" ? localRoom : undefined,
      primaryId,
      localId: secondary?.id,
      localName: secondary?.name,
      launcher: () => $(credentials.code && !isRoomHost() ? "readyBtn" : "startRoomBtn"),
      ...credentials,
    })
  }
  function startRoomInfinity(resumeGeneration, publicArena = !!online.roomData?.infinityPublic) {
    if (!online.connected || !online.roomData?.infinityActive || (online.spectating && publicArena)) return
    closeChat()
    startInfinity("online", {
      code: online.code,
      token: online.token,
      resumeGeneration,
      public: !!publicArena,
      spectating: !!online.spectating,
    })
  }
  function syncOnlineRoomInfinity() {
    const infinity = window.leqraInfinity,
      watching = !!online.spectating && !online.roomData?.infinityPublic,
      active = !!online.roomData?.infinityActive && (!online.spectating || watching)
    if (!infinity || !online.roomData) return
    const entered = online.infinityWatchToken === online.token
    online.infinityWatchToken = active && watching ? online.token : ""
    infinity.syncRoom(online.code, online.token, active, watching)
    if (active && watching && !entered) {
      online.restoreInfinity = false
      startRoomInfinity()
      return
    }
    if (active && entered && !watching && !online.spectating) {
      online.restoreInfinity = false
      startRoomInfinity()
      return
    }
    if (!online.restoreInfinity) return
    online.restoreInfinity = false
    const generation = infinity.savedRoomGeneration(online.token)
    if (active && generation) startRoomInfinity(generation)
  }
  function closeRoomInfinity() {
    online.restoreInfinity = false
    window.leqraInfinity?.closeRoom()
  }
  function initOnlineUI() {
    $("confirmKickBtn").addEventListener("click", confirmKick)
    $("cancelKickBtn").addEventListener("click", cancelKick)
    $("kickDialog").addEventListener("cancel", (e) => {
      e.preventDefault()
      cancelKick()
    })
    $("pilotName").value = platformName(0)
    for (const form of callsignForms()) form.onsubmit = (event) => event.preventDefault()
    window.addEventListener("leqra-account", platformIdentityChanged)
    window.addEventListener("leqra-account", () => syncHomeJoinActions())
    window.addEventListener("boji-room-standings", () => renderRoomStandings())
    window.addEventListener("boji-round-storage-error", () => toast("设备存储不可用，本回合战绩未保存。", 4))
    window.addEventListener("leqra-grant-expired", revalidateLocalPlay)
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) revalidateLocalPlay()
    })
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) revalidateLocalPlay()
    })
    $("joinRoomBtn").addEventListener("click", joinOnlineRoom)
    $("homeGuestJoinBtn").addEventListener("click", () => joinHomeRoom(true))
    $("homeJoinLoginBtn").addEventListener("click", () => window.leqraPlatformUI.open(0))
    for (const id of ["joinCode", "pilotName"])
      $(id).addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !composingKey(e)) {
          e.preventDefault()
          joinOnlineRoom()
        }
      })
    $("onlineBackBtn").addEventListener("click", () => {
      if (online.connecting) return
      online.authAttempt = null
      watchInvite = false
      watchResume = null
      online.inviteCode = ""
      online.inviteWatch = false
      resetWatchDialog()
      if ($("joinDialog").open) $("joinDialog").close()
      if (!online.connected) {
        mode = "room"
        phase = "menu"
        document.body.classList.remove("online-mode")
        setScreen("room")
        renderOnlineRoom()
      }
    })
    $("joinDialog").addEventListener("cancel", (e) => {
      if (online.connecting) {
        e.preventDefault()
        return
      }
      watchInvite = false
      watchResume = null
      online.inviteWatch = false
      online.inviteCode = ""
      resetWatchDialog()
      if (!online.connected) {
        mode = "room"
        phase = "menu"
        document.body.classList.remove("online-mode")
        setScreen("room")
        renderOnlineRoom()
      }
    })
    $("leaveRoomBtn").addEventListener("click", () => {
      leaveOnline()
      window.bojiHome?.returnToLobby()
    })
    $("unshareRoomBtn").addEventListener("click", () => unshareOnlineRoom(true))
    $("bojiJoinCode").addEventListener("click", openJoinDialog)
    $("roomSettingsBtn").addEventListener("click", openRoomSettings)
    $("roomAutoStart").addEventListener("change", (e) => {
      const enabled = e.target.checked
      // Keep the displayed preference authoritative until the room snapshot arrives.
      e.target.checked = online.roomData?.autoStart === true
      if (!e.target.disabled && !sendOnline({ type: "set_auto_start", enabled }))
        toast("连接不可用，请重试。", 3)
    })
    $("addLocalBtn").addEventListener("click", () => addRoomSeat("local"))
    $("addBotBtn").addEventListener("click", () => addRoomSeat("bot"))
    $("localRoomName").addEventListener("input", () => {
      localRoom.code = $("localRoomName").value
    })
    $("roomCodeEditor").addEventListener("submit", submitRoomRename)
    const roomCodeField = $("onlineRoomCode")
    roomCodeField.addEventListener("input", () => {
      $("roomStatus").textContent = "按 Enter 或移开焦点可更新房间名称。"
    })
    roomCodeField.addEventListener("blur", () => {
      if (cleanRoomCode(roomCodeField.value) !== online.code) submitRoomRename()
    })
    roomCodeField.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !composingKey(e)) {
        e.preventDefault()
        if (cleanRoomCode(roomCodeField.value) !== online.code) submitRoomRename()
        roomCodeField.blur()
      }
    })
    $("returnRoomBtn").addEventListener("click", returnToRoom)
    $("restartLocalBtn").addEventListener("click", restartLocalMatch)
    $("restartWaveBtn").addEventListener("click", requestRestartSurvivalWave)
    $("leaveMatchBtn").addEventListener("click", leaveOnlineMatch)
    $("readyBtn").addEventListener("click", () => {
      initAudio()
      if (online.roomData?.infinityActive) {
        startRoomInfinity()
        return
      }
      const p = online.roomData?.players.find((p) => p.id === online.id)
      sendOnline({ type: "ready", ready: !p?.ready })
    })
    $("endInfinityBtn").addEventListener("click", returnToRoom)
    $("startRoomBtn").addEventListener("click", () => {
      initAudio()
      if (mode !== "room") {
        if (online.roomData?.infinityActive) startRoomInfinity()
        else sendOnline({ type: infinityPlayMode() === "online" ? "start_public_infinity" : "start" })
        return
      }
      const infinity = infinityPlayMode()
      if (!infinity) {
        startAuthorizedMatch()
        return
      }
      startInfinity(infinity)
    })
    if (EXTRA_GAME_MODES_ENABLED)
      $("infinityToggle").addEventListener("change", (e) => selectPublicInfinity(e.target.checked))
    window.addEventListener("offline", () => {
      syncFeatureSummary()
      updateHUD(true)
    })
    window.addEventListener("online", () => {
      syncFeatureSummary()
      updateHUD(true)
    })
    $("copyInviteBtn").addEventListener("click", copyOnlineInvite)
    $("copyInGameBtn").addEventListener("click", copyOnlineInvite)
    $("roomBtn").addEventListener("click", toggleRoomMenu)
    $("onlineReturnBtn").addEventListener("click", toggleRoomMenu)
    setInterval(() => {
      if (mode !== "online") return
      if (phase !== "playing") {
        sendOnlineInput()
        if (secondLocal()) sendOnlineInput(false, onlineControls(true), true)
      }
      const now = performance.now()
      if (online.connected && online.roomData?.startCountdownMs) updateStartCountdown(now)
      if (online.connected && now - online.lastPing >= 1000) {
        online.lastPing = now
        sendOnline({ type: "ping", t: now })
        storeOnlineSession()
      }
    }, 250)
    window.addEventListener("pagehide", () => {
      if (mode === "online") {
        clearInput()
        sendOnlineInput(true)
        storeOnlineSession()
      }
    })
    window.addEventListener("online", () => {
      if (mode === "online" && online.code && !online.connected && !online.connecting && !online.manual) {
        clearTimeout(online.retryTimer)
        connectOnline(
          { type: "join", code: online.code, token: online.token, name: $("pilotName").value },
          true,
        )
      }
    })
    const params = new URLSearchParams(location.search),
      invite = cleanRoomCode(params.get("room") || ""),
      guestParams = new URLSearchParams((location.hash || "").slice(1)),
      usesGuestInvite = (fragment) =>
        fragment.has("invite") &&
        (fragment.get("entry") !== "room" ||
          window.leqraPlatform.hostOnly ||
          !window.leqraPlatform.account?.(0)?.callsign),
      guestLink = usesGuestInvite(guestParams) || location.hash === "#guest"
    window.addEventListener("hashchange", () => {
      if (location.hash === "#guest") openGuestRoom()
      else if (location.hash.startsWith("#invite=")) {
        const query = new URLSearchParams(location.search),
          fragment = new URLSearchParams(location.hash.slice(1)),
          code = cleanRoomCode(query.get("room"))
        const spectating = query.get("spectate") === "1"
        if (usesGuestInvite(fragment)) openGuestRoom(code, fragment.get("invite"), spectating)
        else if (spectating) openWatchInvite(code)
        else openPilotInvite(code)
      }
    })
    document.addEventListener("click", (event) => {
      if (location.hash === "#guest" && event.target.closest?.('a[href="#guest"]')) {
        event.preventDefault()
        openGuestRoom()
      }
    })
    let session = null
    try {
      session = JSON.parse(sessionStorage.getItem("leqra.session") || "null")
    } catch (_) {}
    const validInvite = validRoomCode(invite)
    let lastKicked = ""
    try {
      lastKicked = sessionStorage.getItem("leqra.kicked") || ""
    } catch (_) {}
    if (!guestLink && validInvite && lastKicked === invite) {
      openPilotInvite(invite)
      online.manual = true
      setNetStatus("已移出此房间，自动加入已停止。点击加入可再次进入。", true)
      return
    }
    if (!guestLink && params.has("room") && !validInvite) {
      openOnline()
      setNetStatus("邀请需要一个单行 1–128 字符的房间名。请输入名称或获取新链接。", true)
      return
    }
    const canResume =
      typeof session?.code === "string" &&
      typeof session?.token === "string" &&
      session.token &&
      validRoomCode(session.code) &&
      lastKicked !== session.code &&
      Number.isFinite(session.at) &&
      Date.now() - session.at >= 0 &&
      Date.now() - session.at < 20000 &&
      (!validInvite || invite === session.code) &&
      (!guestLink || (session.guestPlayer && validInvite && !guestParams.has("invite")))
    if (guestLink && !canResume) {
      openGuestRoom(invite, guestParams.get("invite") || "", params.get("spectate") === "1")
      return
    }
    if (canResume) {
      window.bojiHome?.enterGame()
      // A saved token restores existing membership before interpreting invite role.
      // Keep this separate from a confirmed invite: rejected recovery must show JOIN,
      // never silently allocate a new seat or replace the server's current callsign.
      watchInvite = false
      watchResume = null
      online.inviteWatch = false
      resetWatchDialog()
      online.inviteCode = ""
      online.inviteResumeRetries = 0
      online.code = session.code
      online.token = session.token
      online.guestPlayer = session.guestPlayer === true
      online.paired = !!session.paired
      online.spectating = !!session.spectating
      online.retryAt = performance.now()
      online.restoreInfinity = true
      if (session.localSetup === true) online.localSetupToken = session.token
      $("joinCode").value = session.code
      $("pilotName").value = platformName(0)
      showReconnecting()
      connectOnline(
        { type: "join", code: session.code, token: session.token, name: $("pilotName").value },
        true,
      )
      return
    }
    if (validInvite && params.get("spectate") === "1") {
      openWatchInvite(invite)
      return
    }
    if (validInvite) openPilotInvite(invite)
  }

  // v3: one room model for local play and server-backed sessions.
  function cleanPilotName(value) {
    return [...String(value).trim()]
      .filter((c) => /[\p{L}\p{Nd} .#_-]/u.test(c))
      .slice(0, 16)
      .join("")
      .replace(/\s+/g, " ")
      .trim()
  }
  function activeTeamCount(rules = currentRules()) {
    return rules.teamMode === "ffa"
      ? 0
      : rules.infinity
        ? 4
        : rules.mode === "survival"
          ? 1
          : rules.mode === "ctf"
            ? 2
            : 4
  }
  function nextRoomTeam(players, rules = currentRules()) {
    const count = activeTeamCount(rules)
    if (!count) return 0
    const counts = Array(count + 1).fill(0)
    for (const p of players) if (!p.spectating && p.team >= 1 && p.team <= count) counts[p.team]++
    let best = 1
    for (let team = 2; team <= count; team++)
      if ((team <= 2 || counts[team] > 0) && counts[team] < counts[best]) best = team
    return best
  }
  function balanceLocalTeams(players = localRoom.players, rules = localRoom.rules) {
    const count = activeTeamCount(rules),
      roster = orderedRoster(players.filter((p) => !p.spectating)),
      half = Math.ceil(roster.length / 2)
    roster.forEach((p, i) => {
      p.team = !count ? 0 : count > 1 && i >= half ? 2 : 1
      delete p.colorIndex
    })
  }
  function normalizeRoomTeams(players, rules) {
    const count = activeTeamCount(rules)
    if (count === 2 && players.some((p) => !p.spectating && (p.team < 1 || p.team > count)))
      balanceLocalTeams(players, rules)
    for (const p of players) {
      if (!count) p.team = 0
      else {
        if (p.team < 1 || p.team > count) p.team = nextRoomTeam(players, rules)
        delete p.colorIndex
      }
    }
  }
  function createLocalRoom() {
    localRoom.self = 0
    localRoom.nextViewer = MAX_TANKS
    localRoom.roomStandings = []
    let name = platformName(0)
    mode = "room"
    phase = "menu"
    online.menu = false
    gameStarted = false
    document.body.classList.remove("online-mode")
    if ($("leaveMatchBtn")) $("leaveMatchBtn").hidden = true
    localRoom.rules = loadLocalRoomRules()
    infinityOffline = !!localRoom.rules.infinity
    localRoom.code = ""
    localRoom.players = [
      {
        id: 0,
        member: ++localRoom.nextMember,
        kind: "human",
        name,
        owner: 0,
        team: localRoom.rules.teamMode === "ffa" ? 0 : 1,
      },
    ]
    if (!restoreSavedLocalRoster() && localRoom.rules.teamMode === "teams") balanceLocalTeams()
    const primary = localRoom.players.find((p) => p.id === localRoom.self)
    if (primary.colorIndex === undefined) primary.colorIndex = savedPilotColor(0)
    ensureDefaultLocalBots()
    name = localRoom.players.find((p) => p.id === localRoom.self).name
    $("pilotName").value = name
    $("localRoomName").value = ""
    document.documentElement.style.removeProperty("--pilot")
    $("roomBtn").hidden = false
    $("roomBtn").textContent = "我的房间"
    callsignForms().forEach((f) => delete f.dataset.currentName)
    readyRoom()
  }
  function resetPreviewIfLobby({ regenerateMaze = false, resetPickups = false } = {}) {
    if (mode === "room" && ["menu", "matchOver"].includes(phase)) {
      localSurvivalCheckpoint = null
      localObjectives = null
      if (regenerateMaze) makeMaze()
      resetTanks()
      bullets = []
      particles = []
      rings = []
      traces = []
      if (regenerateMaze || resetPickups) pickups = []
      if (!gameStarted) scores = Array(MAX_TANKS).fill(0)
      updateHUD(true)
      return
    }
    for (const t of tanks) {
      const p = localRoom.players.find((p) => p.id === t.id)
      if (p) {
        t.name = p.name
        t.team = p.team
        t.color = teamColor(p.id, p.team, p.colorIndex)
        t.difficulty = p.difficulty || t.difficulty
      }
    }
  }
  function changeTankColor(player, value) {
    if (!Number.isInteger(value) || value < -1 || value > 7 || currentRules().teamMode !== "ffa") return
    if (mode === "online") {
      const r = roomData()
      if (r && canEditTankPaint(player, r))
        sendOnline({ type: "paint", target: player.id, member: player.member, colorIndex: value })
      return
    }
    if (!["menu", "matchOver"].includes(phase)) return
    const p = localRoom.players.find((p) => p.id === player.id && p.member === player.member)
    if (!p) return
    const me = localPlayerID(),
      host = isRoomHost()
    if (!(p.id === me || (p.kind === "local" && p.owner === me) || (host && p.kind === "bot"))) return
    p.colorIndex = value
    if (p.id === me) rememberPilotColor(0, value)
    else if (p.kind === "local" && p.owner === me) rememberPilotColor(1, value)
    resetPreviewIfLobby()
    renderOnlineRoom()
  }
  function changeSeat(player, changes) {
    if (changes.colorIndex !== undefined) {
      changeTankColor(player, changes.colorIndex)
      return
    }
    if (survivalMode() && changes.team !== undefined && changes.team !== 1) {
      toast("生存小队的所有坦克均在 1 队。", 2)
      return
    }
    if (
      changes.team !== undefined &&
      currentRules().teamMode === "teams" &&
      (!Number.isInteger(changes.team) || changes.team < 1 || changes.team > activeTeamCount())
    ) {
      toast(currentRules().mode === "ctf" ? "夺旗模式使用 1 队和 2 队。" : "请选择四支队伍之一。", 2)
      return
    }
    if (currentRules().teamMode === "ffa" && changes.team !== undefined && changes.team !== 0) {
      toast("房主已锁定自由混战模式。", 2)
      return
    }
    if (mode === "online") {
      sendOnline({ type: "configure", target: player.id, member: player.member, ...changes })
      return
    }
    if (!isRoomHost() || !["menu", "matchOver"].includes(phase)) return
    const p = localRoom.players.find((p) => p.id === player.id && p.member === player.member)
    if (!p) return
    if (changes.team !== undefined) {
      p.team = changes.team
      if (p.team > 0) delete p.colorIndex
    }
    if (Object.prototype.hasOwnProperty.call(DIFFICULTY, changes.difficulty))
      p.difficulty = changes.difficulty
    if (changes.name) {
      const name = cleanPilotName(changes.name)
      if (name) p.name = name
    }
    resetPreviewIfLobby()
    renderOnlineRoom()
  }
  function addRoomSeat(kind, proof) {
    if (kind === "local" && !proof) {
      authorizedRoomAction(true, mode === "online", (tokens) => addRoomSeat(kind, tokens))
      return
    }
    const data = roomData()
    if (!data || !isRoomEditable() || !["bot", "local"].includes(kind)) return
    if (data.players.length >= roomCapacity(data.rules)) {
      toast(
        survivalMode(data.rules)
          ? "4 个小队席位已满，请先移除一名参与者。"
          : "8 个席位已满，请先移除一名参与者。",
        3,
      )
      return
    }
    if (kind === "local" && roomMembers(data).some((p) => p.kind === "local")) return
    let difficulty = "normal"
    const ordered = orderedRoster(data.players)
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (ordered[i].kind === "bot") {
        difficulty = ordered[i].difficulty || "normal"
        break
      }
    }
    const team = nextRoomTeam(data.players)
    const name =
      kind === "local"
        ? savedLocalCallsign()
        : ["Rust", "Vapor", "Ember", "Nova", "Comet", "Onyx", "Blitz"].find(
            (n) => !data.players.some((p) => p.name === n),
          ) || "机器人"
    // The server inherits from its current roster, including a just-accepted difficulty edit.
    if (mode === "online") {
      sendOnline({ type: "add", kind, name, ...proof })
      return
    }
    let id = 0
    while (localRoom.players.some((p) => p.id === id)) id++
    localRoom.players.push({
      id,
      member: ++localRoom.nextMember,
      kind,
      owner: localRoom.self,
      name,
      ...(kind === "local" ? { colorIndex: savedPilotColor(1) } : {}),
      team,
      difficulty: kind === "bot" ? difficulty : undefined,
    })
    localRoom.players.sort((a, b) => a.id - b.id)
    resetPreviewIfLobby()
    renderOnlineRoom()
  }
  function shareLocalRoom(listed = false) {
    if (mode === "online") {
      copyOnlineInvite()
      return
    }
    if (!["menu", "matchOver"].includes(phase)) {
      toast("请先返回房间再分享。", 3)
      return
    }
    if (!["http:", "https:"].includes(location.protocol)) {
      $("roomStatus").textContent =
        "如需分享联机房间，请运行 Go 服务器并打开它提供的网页。此页面可直接进行本地对战。"
      return
    }
    const code = cleanRoomCode($("localRoomName").value)
    if (code && !validRoomCode(code)) {
      $("roomStatus").textContent = "房间名称须为单行 1–128 个字符。"
      return
    }
    localRoom.code = code
    online.publishing = true
    online.roomData = null
    const ffa = localRoom.rules.teamMode === "ffa"
    const roster = [
      localRoom.players.find((p) => p.id === localRoom.self),
      ...orderedRoster(localRoom.players).filter((p) => p.id !== localRoom.self),
    ].map(({ name, kind, team, difficulty, spectating, colorIndex }) => ({
      name,
      kind,
      team,
      difficulty,
      ...(ffa ? { colorIndex } : {}),
      spectating: !!spectating,
    }))
    $("roomStatus").textContent = "正在将当前阵容分享至 Go 服务器…"
    connectOnline({
      type: "publish",
      code,
      ...(listed === true ? { listed: true } : {}),
      roster,
      rules: infinityOffline ? { ...localRoom.rules, infinity: true } : localRoom.rules,
    })
  }
  function localSnapshotFromOnline() {
    const r = roomData(),
      self = localPlayerID()
    if (!r) return null
    const keep = orderedRoster(roomMembers(r))
      .filter((p) => p.id === self || (p.kind === "bot" && !p.script) || (p.kind === "local" && p.owner === self))
      .map((p) => {
        const spectatorColor =
          p.spectating &&
          r.rules?.teamMode === "ffa" &&
          !(p.team > 0) &&
          !(Number.isInteger(p.colorIndex) && p.colorIndex >= 0 && p.colorIndex < MAX_TANKS)
            ? p.color
            : null
        return {
          id: p.id,
          member: p.member || 0,
          name: p.name,
          kind: p.id === self ? "human" : p.kind,
          owner: p.id === self ? self : p.owner,
          team: p.team || 0,
          difficulty: p.difficulty,
          colorIndex: p.colorIndex,
          spectating: !!p.spectating,
          ...(spectatorColor ? { spectatorColor } : {}),
        }
      })
    if (!keep.some((p) => p.id === self)) return null
    const preview =
      walls.length && cols > 0 && rows > 0
        ? {
            cols,
            rows,
            width: W,
            height: H,
            walls: walls.map((w) => ({ ...w })),
            pickups: pickups.map((p) => ({ ...p })),
          }
        : null
    return {
      code: r.code || online.code,
      self,
      players: keep,
      nextMember: Math.max(0, ...keep.map((p) => p.member || 0)),
      rules: validateRoomRules({ ...defaultRoomRules(), ...(r.rules || {}) }),
      preview,
    }
  }
  function restoreUnsharedPreview(preview) {
    const [mapCols, mapRows] = mapDimensions()
    if (
      !preview ||
      !Array.isArray(preview.walls) ||
      !preview.walls.length ||
      preview.cols !== mapCols ||
      preview.rows !== mapRows
    )
      return false
    cols = preview.cols
    rows = preview.rows
    W = preview.width || cols * CELL
    H = preview.height || rows * CELL
    walls = preview.walls.map((w) => ({ ...w }))
    grid = Array.from({ length: cols * rows }, () => ({ neighbors: [] }))
    cacheMap()
    resize()
    localObjectives = null
    resetTanks()
    bullets = []
    particles = []
    rings = []
    traces = []
    pickups = Array.isArray(preview.pickups) ? preview.pickups.map((p) => ({ ...p })) : []
    if (!gameStarted) scores = Array(MAX_TANKS).fill(0)
    updateHUD(true)
    return true
  }
  function completeUnshare() {
    const snap = online.unshareSnapshot || localSnapshotFromOnline()
    online.unshareSnapshot = null
    online.unsharePending = false
    if (!snap) {
      leaveOnline()
      return
    }
    selectLocalInfinity(!!snap.rules.infinity)
    resetMatchmaking()
    closeChat()
    clearRoomChat()
    cancelSwap()
    rolePending = false
    watchInvite = false
    watchResume = null
    online.inviteWatch = false
    online.spectating = false
    resetWatchDialog()
    cancelKick()
    online.inviteCode = ""
    online.inviteResumeRetries = 0
    online.manual = true
    clearTimeout(online.retryTimer)
    clearInput()
    sendOnlineInput(true)
    const ws = online.socket
    online.socket = null
    if (ws && ws.readyState < 2) ws.close(1000, "房间已转为本地")
    online.connected = online.connecting = false
    updateSettingsVersion()
    online.publishing = false
    online.code = online.token = ""
    online.id = -1
    online.roomData = null
    resetOnlineMotion()
    online.generation = -1
    online.menu = false
    online.lastMatch = -1
    forgetOnlineSession()
    document.body.classList.remove("online-mode")
    document.documentElement.style.removeProperty("--pilot")
    $("roomBtn").hidden = true
    $("bestInline").textContent = ""
    $("barHint").textContent = "利用墙壁反弹，让炮弹拐弯。"
    try {
      const url = new URL(location.href)
      url.searchParams.delete("room")
      url.searchParams.delete("spectate")
      history.replaceState(null, "", url)
    } catch (_) {}
    mode = "room"
    phase = "menu"
    localRoom.code = snap.code
    localRoom.self = snap.self
    localRoom.players = snap.players
    localRoom.nextViewer = Math.max(MAX_TANKS, ...snap.players.map((p) => p.id + 1))
    localRoom.nextMember = snap.nextMember
    localRoom.rules = snap.rules
    $("localRoomName").value = snap.code
    persistLocalRoomRules(localRoom.rules)
    if (!restoreUnsharedPreview(snap.preview)) resetPreview()
    setScreen("room")
    renderOnlineRoom()
    toast("房间已取消分享，联机玩家已断开", 3)
  }
  async function unshareOnlineRoom(dissolve = false) {
    const scope = captureActionScope(),
      isCurrent = () => {
        const r = roomData()
        return (
          scope() &&
          mode === "online" &&
          online.connected &&
          !online.unsharePending &&
          !!r &&
          r.host === localPlayerID() &&
          !r.queue &&
          !r.matchmaking &&
          !r.awayMatch &&
          ["lobby", "matchOver"].includes(r.phase)
        )
      }
    if (
      !isCurrent() ||
      !(await confirmGameAction({
        title: dissolve ? "解散房间？" : "取消分享此房间？",
        message: dissolve ? "所有成员将返回大厅，当前房间和邀请链接将失效。" : "所有远程玩家和观战者将断开连接。本地设置、机器人、规则和本地坦克均会保留。",
        accept: dissolve ? "解散房间" : "取消分享",
        isCurrent,
      })) ||
      !isCurrent()
    )
      return
    online.unshareSnapshot = dissolve ? null : localSnapshotFromOnline()
    if (!dissolve && !online.unshareSnapshot) {
      toast("无法在本地保存此房间。", 3)
      return
    }
    online.unsharePending = true
    $("unshareRoomBtn").disabled = true
    $("roomStatus").textContent = dissolve ? "正在解散房间…" : "正在取消房间分享…"
    if (!sendOnline(dissolve ? { type: "unshare", dissolve: true } : { type: "unshare" })) {
      online.unsharePending = false
      online.unshareSnapshot = null
      $("unshareRoomBtn").disabled = false
      $("roomStatus").textContent = "连接不可用，房间仍处于联机状态。"
    }
  }
  function toggleRoomMenu() {
    if ($("infiniteArena")?.open) {
      window.leqraInfinity?.togglePause()
      return
    }
    if (mode === "online") {
      toggleOnlineMenu()
      return
    }
    if (mode !== "room") return
    if (["menu", "matchOver"].includes(phase)) {
      setScreen("room")
      return
    }
    if (phase === "paused") {
      phase = pausedFrom
      online.menu = false
      clearInput()
      lastFrame = performance.now()
      accumulator = 0
      setScreen(null)
      canvas.focus({ preventScroll: true })
      return
    }
    pausedFrom = phase
    phase = "paused"
    online.menu = true
    clearInput()
    setScreen("onlineMenu")
    $("announcer").hidden = true
    if ($("restartLocalBtn")) {
      $("restartLocalBtn").hidden = !!localMatchResult || survivalMode()
      $("restartLocalBtn").textContent = currentRules().mode === "elimination" ? "重开回合 ↻" : "重开对战 ↻"
    }
    $("onlineMenuEyebrow").textContent = "本地房间，已暂停"
    $("onlineMenuMessage").textContent =
      currentRules().mode === "elimination"
        ? "本地对战已暂停，重开回合会保留当前比分。"
        : "本地对战已暂停。返回房间后可更改队伍、添加参与者或分享联机房间。"
    $("onlineReturnBtn").disabled = false
    $("onlineReturnBtn").firstElementChild.textContent = "返回战场"
    renderOnlineRoom()
  }
  function restartLocalMatch() {
    if (mode !== "room") return
    if (localMatchResult) {
      finishMatch(localMatchResult.winner)
      return
    }
    online.menu = false
    clearInput()
    if (roomStartError()) {
      readyRoom()
      return
    }
    setScreen(null)
    if (currentRules().mode === "elimination") {
      addLog("回合 " + round + " 已重开，比分已保留。")
      startRound()
      canvas.focus({ preventScroll: true })
      return
    }
    startAuthorizedMatch()
  }
  async function returnToRoom() {
    if (mode === "online") {
      if (online.endMatchPending) return
      const infinity = !!online.roomData?.infinityActive,
        scope = captureOnlineRoomActionScope(),
        isCurrent = () =>
          scope() &&
          online.connected &&
          online.roomData?.host === online.id &&
          !online.roomData?.matchmaking &&
          !online.roomData?.queue &&
          !online.roomData?.awayMatch &&
          (!infinity || online.roomData.infinityActive)
      if (
        !isCurrent() ||
        !(await confirmGameAction({
          title: infinity ? "结束无限对战？" : "结束这场对战？",
          message: "所有人将返回房间，比分将重置。",
          accept: infinity ? "结束无限对战" : "结束对战",
          isCurrent,
        })) ||
        !isCurrent()
      )
        return
      const pending = { timer: 0 }
      online.endMatchPending = pending
      syncEndMatchAction()
      if (!sendOnline({ type: "lobby" })) {
        clearEndMatchPending("未能发送结束对战请求，请检查连接后重试。")
        return
      }
      pending.timer = setTimeout(() => {
        if (online.endMatchPending === pending) clearEndMatchPending("未收到结束对战确认，请检查连接后重试。")
      }, 6000)
      return
    }
    if (mode === "room") {
      online.menu = false
      readyRoom()
    }
  }
  async function openJoinDialog() {
    if (mode === "online" && online.connected) {
      const isCurrent = captureActionScope()
      if (
        !(await confirmGameAction({
          title: "加入其他房间？",
          message: "加入其他房间将离开当前联机房间。",
          accept: "离开房间",
          isCurrent,
        })) ||
        !isCurrent()
      )
        return
      leaveOnline()
    }
    watchInvite = false
    watchResume = null
    online.inviteWatch = false
    online.inviteCode = ""
    resetWatchDialog()
    openOnline()
    $("joinDialog").dataset.homeJoin = "true"
    $("joinTitle").textContent = "加入房间"
    $("joinCodeLabel").textContent = "房间号或邀请链接"
    $("joinCode").placeholder = "输入房间号、名称或粘贴邀请链接"
    $("joinRoomBtn").firstElementChild.textContent = "加入房间"
    $("onlineBackLabel").textContent = "取消"
    syncHomeJoinActions()
    setNetStatus("")
    $("joinCode").focus()
  }
  function syncHomeJoinActions() {
    if ($("joinDialog").dataset.homeJoin !== "true") return
    const signedIn = !!window.leqraPlatform?.account(0)?.callsign
    $("joinRoomBtn").hidden = !signedIn
    $("homeGuestJoinBtn").hidden = signedIn
    $("homeJoinLoginBtn").hidden = signedIn
  }
  function joinHomeRoom(asGuest = false) {
    if (online.connecting || online.connected || online.authAttempt) return
    const value = $("joinCode").value.trim()
    let code = cleanRoomCode(value), spectating = false
    if (/^https?:/i.test(value)) {
      let invite, guestLink
      try {
        const link = new URL(value)
        if (link.origin !== location.origin || link.pathname !== "/") throw Error()
        code = cleanRoomCode(link.searchParams.get("room"))
        const fragment = new URLSearchParams(link.hash.slice(1))
        invite = fragment.get("invite")
        guestLink = asGuest || (invite && (fragment.get("entry") !== "room" || window.leqraPlatform?.hostOnly))
        spectating = link.searchParams.get("spectate") === "1"
        if (!validRoomCode(code) || (guestLink && !/^[a-zA-Z0-9_-]{1,128}$/.test(invite || ""))) throw Error()
      } catch {
        setNetStatus("请粘贴本站的有效房间邀请链接。", true)
        return
      }
      if (guestLink) {
        initAudio()
        online.guestEntry = true
        connectOnline({ type: "join_guest_player", code, invite, spectating })
        return
      }
    } else if (asGuest) {
      setNetStatus("游客需要房主发来的邀请链接。", true)
      $("joinCode").focus()
      return
    }
    if (!validRoomCode(code)) {
      setNetStatus("请输入房间号、名称或邀请链接。", true)
      $("joinCode").focus()
      return
    }
    online.guestEntry = false
    initAudio()
    connectOnline({ type: "join", code, spectating, existingOnly: true })
  }

  // v3.2 room rules, local presets, keyboard bindings, combat feedback and objectives.
  // All game state below is local-only unless it is received in a server snapshot.
  function defaultRoomRules() {
    return {
      mode: "elimination",
      teamMode: "ffa",
      teamNames: ["Team 1", "Team 2", "Team 3", "Team 4"],
      teamColors: [0, 1, 2, 3],
      mapSize: "large",
      portraitMaze: false,
      scoreTarget: 5,
      infinityTarget: 0,
      infinityRandomBots: false,
      infinityBotSpawnRate: 2,
      infinityBotDifficulty: "normal",
      infinityRandomDifficulty: false,
      timeLimit: 75,
      respawnSeconds: 3,
      pickupRate: "superfast",
      friendlyFire: false,
      weapons: Object.keys(POWER),
    }
  }
  function defaultModeRules(value = "elimination") {
    const r = defaultRoomRules()
    r.mode = value
    r.teamMode = value === "ctf" || value === "survival" ? "teams" : "ffa"
    r.scoreTarget = value === "survival" ? 15 : value === "koth" ? 30 : value === "ctf" ? 3 : 5
    r.timeLimit = value === "ctf" || value === "koth" ? 180 : 75
    return r
  }
  function defaultLocalRoomRules() {
    const rules = defaultModeRules()
    if (touchUI) rules.mapSize = "compact"
    return rules
  }
  const LOCAL_RULES_KEY = "leqra.roomRules.v1",
    ROOM_SETUP_KEY = "leqra.roomSetup.v2"
  let rememberedRoomSetup = null,
    lastPersistedRoomSetup = ""
  function validateSavedRoster(value, rules) {
    if (!Array.isArray(value) || !value.length || value.length > MAX_TANKS + 2) return null
    let locals = 0,
      active = 0
    const roster = []
    for (let i = 0; i < value.length; i++) {
      const p = value[i]
      if (
        !p ||
        typeof p !== "object" ||
        (i === 0 ? p.kind !== "human" : !["local", "bot"].includes(p.kind)) ||
        typeof p.name !== "string" ||
        !cleanPilotName(p.name) ||
        !Number.isInteger(p.team) ||
        p.team < 0 ||
        p.team > 4
      )
        return null
      if (
        (p.spectating !== undefined && typeof p.spectating !== "boolean") ||
        (p.kind === "bot" &&
          (p.spectating || !["dumb", "easy", "normal", "hard", "godlike", "god"].includes(p.difficulty)))
      )
        return null
      if (p.kind === "local" && ++locals > 1) return null
      if (!p.spectating) active++
      if (
        p.colorIndex !== undefined &&
        (!Number.isInteger(p.colorIndex) || p.colorIndex < -1 || p.colorIndex > 7)
      )
        return null
      const spectatorColor =
        p.spectating &&
        rules.teamMode === "ffa" &&
        !(p.team > 0) &&
        (p.colorIndex === undefined || p.colorIndex === -1) &&
        typeof p.spectatorColor === "string" &&
        COLORS.includes(p.spectatorColor)
          ? p.spectatorColor
          : null
      roster.push({
        kind: p.kind,
        name: cleanPilotName(p.name),
        team: p.team,
        spectating: !!p.spectating,
        ...(p.kind === "bot" ? { difficulty: ["godlike", "god"].includes(p.difficulty) ? "hard" : p.difficulty } : {}),
        ...(p.colorIndex !== undefined ? { colorIndex: p.colorIndex } : {}),
        ...(spectatorColor ? { spectatorColor } : {}),
      })
    }
    if (active > roomCapacity(rules)) return null
    normalizeRoomTeams(roster, rules)
    return roster
  }
  function restoreRoomRules(defaults, raw, legacyPickups) {
    const rules = validateRoomRules({ ...defaults, ...raw })
    // An old room with every pickup enabled keeps that behavior. Preserve explicit subsets.
    if (legacyPickups && rules.weapons.length === 9 && !rules.weapons.includes("starman"))
      rules.weapons.push("starman")
    return rules
  }
  function loadRememberedRoomSetup() {
    if (rememberedRoomSetup) return rememberedRoomSetup
    const setup = {
      version: 2,
      pickupCatalogVersion: 2,
      selectedMode: "elimination",
      modes: {},
      roster: null,
    }
    try {
      const saved = JSON.parse(localStorage.getItem(ROOM_SETUP_KEY) || "null")
      if (saved?.version === 2) {
        const modes = ["elimination", "ctf", "koth", "survival", "infinity"]
        for (const key of modes)
          try {
            const raw = saved.modes?.[key]
            if (raw && typeof raw === "object" && (raw.infinity ? "infinity" : raw.mode) === key)
              setup.modes[key] = restoreRoomRules(
                defaultModeRules(raw.mode),
                raw,
                saved.pickupCatalogVersion === undefined,
              )
          } catch (_) {}
        if (modes.includes(saved.selectedMode) && setup.modes[saved.selectedMode])
          setup.selectedMode = saved.selectedMode
        setup.roster = validateSavedRoster(
          saved.roster,
          setup.modes[setup.selectedMode] || defaultLocalRoomRules(),
        )
      }
    } catch (_) {}
    if (!setup.modes[setup.selectedMode]) {
      try {
        const saved = JSON.parse(localStorage.getItem(LOCAL_RULES_KEY) || "null"),
          raw = saved?.rules || saved
        if (raw && typeof raw === "object") {
          const rules = restoreRoomRules(defaultLocalRoomRules(), raw, true)
          setup.selectedMode = rules.infinity ? "infinity" : rules.mode
          setup.modes[setup.selectedMode] = rules
        }
      } catch (_) {}
    }
    if (!setup.modes[setup.selectedMode]) setup.modes[setup.selectedMode] = defaultLocalRoomRules()
    rememberedRoomSetup = setup
    return setup
  }
  function loadLocalRoomRules() {
    const setup = loadRememberedRoomSetup()
    if (!EXTRA_GAME_MODES_ENABLED)
      return validateRoomRules(setup.modes.elimination || defaultLocalRoomRules())
    const rules = setup.modes[setup.selectedMode]
    if (infinityOffline && !rules.infinity)
      return validateRoomRules(setup.modes.infinity || { ...rules, infinity: true })
    return validateRoomRules(rules)
  }
  function rememberedRulesForMode(value) {
    const rules = loadRememberedRoomSetup().modes[value]
    return rules ? validateRoomRules(rules) : null
  }
  function persistLocalRoomRules(r = localRoom.rules, roster = null) {
    try {
      const rules = validateRoomRules(r),
        setup = loadRememberedRoomSetup(),
        key = rules.infinity ? "infinity" : rules.mode
      const members = roster || [
        localRoom.players.find((p) => p.id === localRoom.self),
        ...orderedRoster(localRoom.players).filter((p) => p.id !== localRoom.self),
      ]
      const saved = validateSavedRoster(
        members.filter(Boolean).map((p) => {
          const watchingAuto =
            p.spectating &&
            rules.teamMode === "ffa" &&
            !(p.team > 0) &&
            (p.colorIndex === undefined || p.colorIndex === -1)
          const spectatorColor = watchingAuto
            ? typeof p.spectatorColor === "string" && COLORS.includes(p.spectatorColor)
              ? p.spectatorColor
              : typeof p.color === "string" && COLORS.includes(p.color)
                ? p.color
                : undefined
            : undefined
          return {
            ...p,
            spectatorColor,
            colorIndex:
              rules.teamMode === "ffa"
                ? (p.colorIndex ?? (spectatorColor ? -1 : ((p.id % MAX_TANKS) + MAX_TANKS) % MAX_TANKS))
                : undefined,
          }
        }),
        rules,
      )
      if (mode === "room" || !rules.infinity || infinityOffline) setup.selectedMode = key
      setup.modes[key] = rules
      if (saved) setup.roster = saved
      const serialized = JSON.stringify(setup)
      if (serialized !== lastPersistedRoomSetup) {
        localStorage.setItem(ROOM_SETUP_KEY, serialized)
        lastPersistedRoomSetup = serialized
      }
      return true
    } catch (_) {
      return false
    }
  }
  function rememberRenderedRoomSetup(r, acceptedEdit = false) {
    // Publishing carries the local setup online. Inheriting host duties does
    // not opt into that room's settings until the host submits an edit.
    if (mode === "room") {
      persistLocalRoomRules()
      return
    }
    if (
      mode !== "online" ||
      !online.connected ||
      r.host !== localPlayerID() ||
      r.queue ||
      r.matchmaking ||
      r.awayMatch
    )
      return
    if (!acceptedEdit && (!online.token || online.localSetupToken !== online.token)) return
    const self = localPlayerID(),
      members = orderedRoster(roomMembers(r)),
      own = members.find((p) => p.id === self)
    if (!own) return
    const roster = [
      { ...own, kind: "human" },
      ...members.filter(
        (p) => p.id !== self && ((p.kind === "bot" && !p.script) || (p.kind === "local" && p.owner === self)),
      ),
    ]
    persistLocalRoomRules(r.rules, roster)
  }
  function restoreSavedLocalRoster() {
    const saved = validateSavedRoster(loadRememberedRoomSetup().roster, localRoom.rules)
    if (!saved) return false
    let next = 0
    localRoom.nextViewer = MAX_TANKS
    localRoom.players = saved.map((p) => ({
      ...p,
      name: p.kind === "bot" ? p.name : platformName(p.kind === "local" ? 1 : 0),
      id: p.spectating ? localRoom.nextViewer++ : next++,
      member: ++localRoom.nextMember,
    }))
    localRoom.self = localRoom.players[0].id
    for (const p of localRoom.players) p.owner = localRoom.self
    return true
  }
  function currentRules() {
    return mode === "online"
      ? online.roomData?.rules ||
          (online.publishing ? localRoom.rules : null) ||
          online.snapshots.at(-1)?.rules ||
          defaultRoomRules()
      : localRoom.rules || defaultRoomRules()
  }
  function objectiveMode() {
    const r = currentRules()
    return !r.infinity && ["ctf", "koth"].includes(r.mode)
  }
  function survivalMode(rules = currentRules()) {
    return !rules.infinity && rules.mode === "survival"
  }
  function roomCapacity(rules = currentRules()) {
    return !rules.infinity && survivalMode(rules) ? 4 : MAX_TANKS
  }
  function survivalSeatLocked(r = roomData()) {
    return (
      survivalMode(r?.rules || currentRules()) &&
      !["menu", "lobby", "onlineLobby", "matchOver"].includes(r?.phase || phase)
    )
  }
  function survivalState() {
    return objectiveState()?.survival
  }
  function survivalBreak() {
    return survivalState()?.status === "break"
  }
  function suddenDeath() {
    return !!objectiveState()?.suddenDeath
  }
  function infinityBotSpawnRates(r = {}) {
    const levels = ["dumb", "easy", "normal", "hard"],
      rates = Object.fromEntries(levels.map((level) => [level, 0]))
    if (r.infinityBotSpawnRates != null) {
      const supplied = r.infinityBotSpawnRates
      if (typeof supplied !== "object" || Array.isArray(supplied))
        throw Error("请为无限模式的各档机器人选择有效的生成频率。")
      for (const [level, rate] of Object.entries(supplied)) {
        if (
          (!levels.includes(level) && level !== "godlike") ||
          typeof rate !== "number" ||
          !Number.isFinite(rate) ||
          rate < 0 ||
          rate > 4
        )
          throw Error("无限模式各档机器人生成倍率须为 0–4，设为 0 表示关闭。")
        if (level !== "godlike") rates[level] = rate
      }
      rates.hard = Math.min(4, rates.hard + (supplied.godlike ?? 0))
      return rates
    }
    const selected = r.infinityBotDifficulty === "godlike" ? "hard" : r.infinityBotDifficulty || "normal",
      rate = r.infinityBotSpawnRate === undefined || r.infinityBotSpawnRate === 0 ? 2 : r.infinityBotSpawnRate
    if (!levels.includes(selected) || ![0.5, 1, 2, 4].includes(rate))
      throw Error("请选择有效的旧版无限模式机器人生成倍率。")
    const eligible = r.infinityRandomDifficulty ? levels.slice(0, levels.indexOf(selected) + 1) : [selected]
    for (const level of eligible) rates[level] = rate / eligible.length
    return rates
  }
  function validateRoomRules(r) {
    if (
      !r ||
      !["elimination", "ctf", "koth", "survival"].includes(r.mode) ||
      !["teams", "ffa"].includes(r.teamMode) ||
      !["compact", "standard", "large", "huge", "giant", "ultrawide"].includes(r.mapSize) ||
      !["superfast", "fast", "normal", "slow", "off"].includes(r.pickupRate)
    )
      throw Error("请选择有效的模式、形式、地图和强化道具设置。")
    if (!r.infinity && (r.mode === "ctf" || r.mode === "survival") && r.teamMode !== "teams")
      throw Error(r.mode === "survival" ? "生存模式需要组队对战。" : "夺旗模式需要两支编号队伍。")
    if (
      !Number.isInteger(r.scoreTarget) ||
      r.scoreTarget < 1 ||
      r.scoreTarget > (r.mode === "koth" ? 300 : 20)
    )
      throw Error("目标比分须为 1–20，占点模式可设为 1–300。")
    const infinityTarget = r.infinityTarget === undefined ? 0 : r.infinityTarget
    if (!Number.isInteger(infinityTarget) || infinityTarget < 0 || infinityTarget > 999)
      throw Error("无限模式目标积分须为 0–999，设为 0 时没有结束条件。")
    const infinityBotDifficulty =
      r.infinityBotDifficulty === undefined || r.infinityBotDifficulty === ""
        ? "normal"
        : r.infinityBotDifficulty === "godlike" ? "hard" : r.infinityBotDifficulty
    if (!["dumb", "easy", "normal", "hard"].includes(infinityBotDifficulty))
      throw Error("请为无限模式的游荡机器人选择有效难度。")
    if (r.infinityRandomBots !== undefined && typeof r.infinityRandomBots !== "boolean")
      throw Error("请选择是否生成无限模式的游荡机器人。")
    const infinityBotSpawnRate =
      r.infinityBotSpawnRate === undefined || r.infinityBotSpawnRate === 0 ? 2 : r.infinityBotSpawnRate
    if (![0.5, 1, 2, 4].includes(infinityBotSpawnRate))
      throw Error("请选择游荡机器人生成倍率，0.5×、1×、2× 或 4×。")
    if (r.infinityRandomDifficulty !== undefined && typeof r.infinityRandomDifficulty !== "boolean")
      throw Error("无限模式游荡机器人难度须选择固定或最高难度。")
    const spawnRates = infinityBotSpawnRates(r)
    if (!Number.isInteger(r.timeLimit) || r.timeLimit < 30 || r.timeLimit > 600)
      throw Error("时间限制须为 30–600 秒。")
    if (!Number.isInteger(r.respawnSeconds) || r.respawnSeconds < 1 || r.respawnSeconds > 10)
      throw Error("重生延迟须为 1–10 秒。")
    if (
      !Array.isArray(r.weapons) ||
      new Set(r.weapons).size !== r.weapons.length ||
      r.weapons.some((w) => w !== "scope" && !Object.prototype.hasOwnProperty.call(POWER, w))
    )
      throw Error("强化道具选择无效。")
    // Saved rooms and presets may still list the retired Scope pickup.
    const weapons = [...new Set(r.weapons.map((w) => (w === "scope" ? "laser" : w)))]
    if (r.friendlyFire !== undefined && typeof r.friendlyFire !== "boolean")
      throw Error("请选择是否启用友军伤害。")
    if (r.portraitMaze !== undefined && typeof r.portraitMaze !== "boolean")
      throw Error("请选择是否使用纵向迷宫。")
    if (r.infinity !== undefined && typeof r.infinity !== "boolean") throw Error("请选择是否启用无限模式。")
    const teamNames = validateTeamNames(r.teamNames)
    const teamColors = r.teamColors ?? [0, 1, 2, 3]
    if (
      !Array.isArray(teamColors) ||
      teamColors.length !== 4 ||
      teamColors.some((i) => !Number.isInteger(i) || i < 0 || i > 7)
    )
      throw Error("请为每支队伍选择一种颜色。")
    return {
      ...JSON.parse(JSON.stringify(r)),
      weapons,
      teamNames,
      teamColors: [...teamColors],
      friendlyFire: r.friendlyFire ?? false,
      portraitMaze: r.portraitMaze ?? false,
      infinityTarget,
      infinityRandomBots: r.infinityRandomBots ?? false,
      infinityBotSpawnRate,
      infinityBotDifficulty,
      infinityRandomDifficulty: r.infinityRandomDifficulty ?? false,
      infinityBotSpawnRates: spawnRates,
    }
  }
  function validateTeamNames(names) {
    if (names === undefined || names === null) return ["Team 1", "Team 2", "Team 3", "Team 4"]
    if (!Array.isArray(names) || names.length !== 4) throw Error("请为四支队伍命名。")
    return names.map((value) => {
      if (typeof value !== "string" || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cs}]/u.test(value))
        throw Error("队名必须为单行且不得包含控制字符。")
      const name = value.trim()
      if (!name || [...name].length > 24 || !/[^\s\p{Cf}]/u.test(name))
        throw Error("队名须包含 1–24 个可见字符。")
      return name
    })
  }
  const MAZE_SIZES = {
    compact: [7, 7],
    standard: [9, 8],
    large: [12, 10],
    huge: [14, 12],
    giant: [16, 14],
    ultrawide: [24, 14],
  }
  function mapDimensions(size = currentRules().mapSize, portrait = currentRules().portraitMaze) {
    const [c, r] = MAZE_SIZES[size] || MAZE_SIZES.standard
    return portrait ? [r, c] : [c, r]
  }
  function mapSetupChanged(previous, next) {
    return (
      previous?.mapSize !== next.mapSize ||
      (next.mapSize !== "compact" && !!previous.portraitMaze !== !!next.portraitMaze)
    )
  }
  function pickupCap(c = cols, r = rows) {
    return c > 0 && r > 0 ? Math.round((c * r) / 9.8) : 0
  }
  // Equipped timers grow at Huge; thrown-projectile lifetimes stay independent.
  function powerEffectDuration(c = cols, r = rows) {
    return c * r >= 14 * 12 ? 15 : POWER_EFFECT_DURATION
  }
  function starmanDuration(c = cols, r = rows) {
    const area = c * r
    if (area >= 24 * 14) return 8
    if (area >= 16 * 14) return 7
    if (area >= 14 * 12) return 6
    if (area >= 12 * 10) return 5
    return 4
  }
  // Ground expiry has a 30s floor through Large; Giant cap 23 still yields 61s.
  function pickupLifetime(c = cols, r = rows) {
    const cap = pickupCap(c, r)
    return cap > 0 ? Math.max(c * r <= 12 * 10 ? 30 : 0, Math.floor((cap * 8) / 3)) : 0
  }
  function pickupHelpText(rules = currentRules(), infinite = !!rules.infinity) {
    if (infinite)
      return "全部 10 种强化道具可在玩家附近出现。多数拾取后持续 15 秒，无敌星持续 8 秒，机枪可累计开火 3 秒。未拾取的道具会在 30 秒后消失。"
    if (rules.pickupRate === "off" || !rules.weapons.length) return "强化道具已关闭。"
    const [c, r] = mapDimensions(rules.mapSize, !!rules.portraitMaze),
      [first, last] = pickupInterval(rules.pickupRate)
    return (
      `开战 ${first} 秒后开始刷新道具，此迷宫最多 ${pickupCap(c, r)} 个。 ` +
      rules.weapons.length +
      ` 种强化道具已启用，共 10 种。新道具可每隔 ${first}–${last} 秒出现。多数拾取后持续 ` +
      powerEffectDuration(c, r) +
      " 秒，无敌星持续 " +
      starmanDuration(c, r) +
      " 秒，机枪可累计开火 3 秒。未拾取的道具会在 " +
      pickupLifetime(c, r) +
      " 秒后消失。"
    )
  }

  function pickupInterval(rate = currentRules().pickupRate) {
    switch (rate) {
      case "off":
        return [Infinity, Infinity]
      case "superfast":
        return [1, 2]
      case "normal":
        return [4, 6]
      case "slow":
        return [7, 10]
      default:
        return [2, 3.5]
    }
  }
  function roomStartError(data = roomData()) {
    if (
      typeof window !== "undefined" &&
      window.leqraCallsigns &&
      data?.players?.some((p) => p.kind !== "bot" && window.leqraCallsigns.reserved(p.name))
    )
      return "Bot 前缀仅供机器人使用，请更改标记的游戏昵称。"
    const players = data?.players.filter((p) => p.connected !== false) || [],
      r = data?.rules || currentRules()
    if (r.infinity) {
      if (!players.some((p) => p.kind === "human"))
        return localPilotIdentity(0).label + " 需要坦克席位才能进入无限战场。"
      if (
        r.infinityTarget > 0 &&
        (!r.infinityRandomBots || !Object.values(infinityBotSpawnRates(r)).some((rate) => rate > 0)) &&
        new Set(players.map(teamKey)).size < 2
      )
        return "请添加敌方坦克或启用游荡机器人，才能按目标积分对战。"
      return ""
    }
    if (survivalMode(r)) {
      if ((data?.players.length || 0) > 4) return "生存模式的小队最多支持 4 辆坦克。"
      if (!players.length) return "生存模式的小队至少需要一辆可出战坦克。"
      return ""
    }
    if (new Set(players.map(teamKey)).size < 2) return "请设置至少两个对立阵营。"
    if (
      r.mode === "ctf" &&
      (players.some((p) => p.team < 1 || p.team > 2) || new Set(players.map((p) => p.team)).size !== 2)
    )
      return "夺旗模式需要 1 队和 2 队各有坦克。"
    return ""
  }
  function setLocalRules(value) {
    if (
      value?.mode === "survival" &&
      !value.infinity &&
      localRoom.players.filter((p) => !p.spectating).length > 4
    )
      throw Error("生存小队最多支持 4 辆坦克。请先移除机器人或将一名玩家转为观战。")
    const previous = localRoom.rules || defaultRoomRules(),
      rules = validateRoomRules(value),
      teamCountChanged = activeTeamCount(previous) !== activeTeamCount(rules),
      mapChanged = mapSetupChanged(previous, rules),
      pickupSetupChanged =
        previous.pickupRate !== rules.pickupRate || previous.weapons.join("|") !== rules.weapons.join("|")
    localRoom.rules = rules
    roundClock = rules.timeLimit
    if (rules.teamMode === "teams" && teamCountChanged) balanceLocalTeams()
    normalizeRoomTeams(localRoom.players, rules)
    persistLocalRoomRules(rules)
    resetPreviewIfLobby({ regenerateMaze: mapChanged, resetPickups: pickupSetupChanged })
    renderOnlineRoom()
  }
  function modeLabel() {
    const r = currentRules()
    return r.infinity
      ? "无限模式"
      : {
          elimination: "淘汰赛",
          ctf: "夺旗",
          koth: "占点",
          survival: "生存",
        }[r.mode]
  }
  function modeInstructions() {
    const rules = currentRules()
    return rules.infinity
      ? "每击毁一辆坦克得 1 分，每被击毁扣 1 分。"
      : survivalMode(rules)
        ? "击退 " +
          rules.scoreTarget +
          " 波敌人，须在每波计时结束前完成。被击毁的队友会在波次之间重生。" +
          (rules.scoreTarget >= 5 ? " 每五波出现一名首领。" : "")
        : rules.mode === "ctf"
          ? "夺取敌方旗帜并带回己方基地。得分时己方旗帜必须在基地。"
          : rules.mode === "koth"
            ? "独自或与队友一起占领据点。双方同时在内时均不得分。"
            : "淘汰所有敌方阵营即可赢得回合。"
  }
  // Read one short tip during each ordinary countdown. Boss equipment keeps the
  // same space on boss waves; selection never advances just because the HUD redraws.
  function countdownTipPool(rules = currentRules()) {
    const modeTips = [],
      powerTips = [],
      generalTips = [],
      add = (list, id, text) => list.push({ id, text })
    const gameMode = mode === "solo" || mode === "duel" ? "elimination" : rules.mode,
      teams = rules.teamMode === "teams"
    if (gameMode === "survival") {
      add(modeTips, "survival-target", "击退 " + rules.scoreTarget + " 波敌人即可完成生存挑战。")
      add(modeTips, "survival-timer", "击退所有敌人，限时 " + rules.timeLimit + " 秒。")
      add(modeTips, "survival-revive", "被击毁的队友会在下一波开始时重生。")
      add(modeTips, "survival-last-ally", "只要一名队友存活，小队就能重返战场。记得留出退路。")
      add(
        modeTips,
        "survival-last-kill",
        "击毁最后一辆敌方坦克时，至少要有一名队友存活。同归于尽会结束挑战。",
      )
      add(modeTips, "survival-reset", "每波都会重建迷宫并重置武器和增益。")
      add(modeTips, "survival-retry", "重开本波会使用同一张迷宫，并保留已完成的波次。")
      add(modeTips, "survival-retreat", "给队友留出通过狭窄走廊的退路。")
      add(modeTips, "survival-flank", "守住另一条通道，避免小队被包围。")
      add(modeTips, "survival-regroup", "每波都会更换迷宫。拐进下一条通道前先和队友会合。")
      add(modeTips, "survival-bots", "小队机器人会和队友并肩作战。观战者也可观看纯机器人小队。")
      if (rules.scoreTarget >= 5) {
        add(modeTips, "survival-boss-shield", "首领波次开始时每位队友都有护盾，即使强化道具已关闭。")
        add(modeTips, "survival-boss-cycle", "每五波出现一名首领。先击退护卫，腾出作战空间。")
        add(
          modeTips,
          "survival-boss-tiers",
          "新首领难度，第 5 波普通" +
            (rules.scoreTarget >= 10 ? "，第 10 波凶猛" : "") +
            ".",
        )
        const bosses = []
        for (let wave = 5; wave <= rules.scoreTarget; wave += 5) bosses.push(survivalWavePlan(wave, 4, rules))
        if (bosses.some((b) => b.weapon === "homing"))
          add(modeTips, "survival-boss-homing", "借助墙壁解除首领导弹锁定，并在导弹反弹回来前移动。")
        if (bosses.some((b) => b.weapon === "cannon"))
          add(modeTips, "survival-boss-cannon", "迷宫内墙挡不住首领的加农炮，请不断移动。")
        if (bosses.some((b) => b.weapon === "laser"))
          add(modeTips, "survival-boss-laser", "首领装备激光时要不断移动，光束会瞬间命中。")
        if (bosses.some((b) => b.shieldCharges > 0))
          add(modeTips, "survival-boss-armor", "首领的护盾会吸收伤害，打破护盾后继续射击。")
        if (bosses.some((b) => b.speedStacks > 0))
          add(modeTips, "survival-boss-speed", "获得高速的首领转向更快，注意留出闪避空间。")
      }
    } else if (gameMode === "ctf") {
      add(modeTips, "ctf-capture", "己方旗帜在基地时，将敌方旗帜带回基地得分。")
      add(modeTips, "ctf-return", "保护结束后，触碰掉落的己方旗帜使其归位。")
      add(modeTips, "ctf-auto-return", "掉落的旗帜会在 12 秒后自动归位。")
      add(modeTips, "ctf-make-space", "给携带旗帜的队友留出进基地的空间。")
      add(modeTips, "ctf-target", "夺旗 " + rules.scoreTarget + " 次即可获胜。")
    } else if (gameMode === "koth") {
      add(modeTips, "koth-score", "独占据点时每秒获得 1 分。")
      add(modeTips, "koth-contest", "敌我双方都在据点内时，所有队伍停止得分。")
      add(modeTips, "koth-protection", "坦克的出生保护结束后才能占点得分。")
      if (teams) add(modeTips, "koth-team-score", "增加据点内队友的数量不会提高队伍得分速度。")
      add(modeTips, "koth-target", "占点获得 " + rules.scoreTarget + " 分即可获胜。")
    } else {
      add(
        modeTips,
        "elimination-survive",
        mode === "solo"
          ? "击毁两辆机器人坦克即可赢得回合。"
          : teams
            ? "坚持到最后的队伍赢得回合。"
            : "坚持到最后的坦克赢得回合。",
      )
      add(modeTips, "elimination-target", "赢得 " + rules.scoreTarget + " 回合即可赢得整场对战。")
      add(modeTips, "elimination-revive", "被淘汰的坦克会在下一回合重返战场。")
      add(modeTips, "elimination-draw", "计时结束时若还有多个阵营存活，则此回合打平。")
    }
    if (gameMode === "ctf" || gameMode === "koth") {
      add(modeTips, "objective-respawn", "被击毁的坦克将在 " + rules.respawnSeconds + " 秒后重生。")
      add(
        modeTips,
        "objective-tie",
        "限时结束时若比分相同，则进入突然死亡。每辆坦克仅剩最后一条命，无法重生。",
      )
    }
    if (teams)
      add(
        generalTips,
        "friendly-fire",
        rules.friendlyFire
          ? "友军伤害已开启，注意为队友留出射击路线。"
          : "友军伤害已关闭，队友发射的炮弹会穿过你的坦克。",
      )
    add(generalTips, "ricochet", "利用墙壁反弹，击中拐角后的坦克。")
    add(generalTips, "self-damage", "反弹回来的炮弹和自己的手雷爆炸都能伤到自己。")
    add(generalTips, "countdown", "倒计时结束后可以移动和开火。")
    if (rules.pickupRate !== "off" && rules.weapons.length) {
      const [c, r] = mapDimensions(rules.mapSize, !!rules.portraitMaze),
        duration = powerEffectDuration(c, r)
      const powerText = {
        rapid:
          "机枪， " + MACHINE_FIRING_ROUNDS / 60 + " 秒开火时间，射程为迷宫周长的四分之一。请留意剩余火力。",
        scatter: "霰弹枪一次发射多颗可反弹的弹丸。",
        shield: "拾取护盾可叠加层数并刷新持续时间。",
        homing: "追踪导弹可反弹，射程为迷宫周长的一半。可用墙壁解除锁定。",
        grenade: "手雷会自动追踪目标。可再次按下开火键提前引爆，引信时间为 " + GRENADE_FUSE + "秒。",
        speed: "高速可以叠加，提高移动和转向速度。",
        laser: "激光使用远距离虚线显示反弹弹道。",
        cannon: "加农炮弹能穿过内墙，并从迷宫外墙反弹。",
        ghost: "穿墙效果可让坦克暂时通过迷宫内墙。",
        starman: "无敌星使坦克无敌、穿墙并可撞毁敌方坦克。",
      }
      for (const kind of rules.weapons)
        if (Object.prototype.hasOwnProperty.call(powerText, kind))
          add(powerTips, "power-" + kind, powerText[kind])
      add(generalTips, "power-duration", "此地图上的强化道具最长持续 " + duration + " 秒。")
      add(generalTips, "pickup-expiry", "未拾取的强化道具会在 " + pickupLifetime(c, r) + " 秒后消失。")
    }
    const tips = []
    for (let i = 0; i < Math.max(modeTips.length, powerTips.length, generalTips.length); i++)
      for (const list of [modeTips, powerTips, generalTips]) if (list[i]) tips.push(list[i])
    return tips
  }
  function getCountdownTip() {
    const rules = currentRules(),
      scope =
        mode === "online"
          ? [mode, online.code, online.token, online.snapshots.at(-1)?.generation ?? online.generation]
          : [mode, localRoom.countdownSerial || 0],
      key = JSON.stringify([...scope, rules.mode, round])
    if (countdownTipHistory.current?.key === key) return countdownTipHistory.current.text
    const group = mode === "solo" || mode === "duel" ? mode : rules.mode,
      tips = countdownTipPool(rules)
    let next = countdownTipHistory.next[group] || 0,
      tip = tips[next % tips.length]
    if (tip.id === countdownTipHistory.last[group] && tips.length > 1) tip = tips[++next % tips.length]
    countdownTipHistory.next[group] = next + 1
    countdownTipHistory.last[group] = tip.id
    countdownTipHistory.current = { key, text: tip.text }
    return tip.text
  }
  function sidebarRules() {
    const r = currentRules(),
      publicInfinity = mode === "room" ? infinityPlayMode() === "online" : !!online.roomData?.infinityPublic
    return ["menu", "onlineLobby", "matchOver"].includes(phase) && publicInfinity
      ? { ...r, infinity: true, publicInfinity: true, infinityTarget: 0, teamMode: "ffa" }
      : r
  }
  function displayScoreTarget(r = currentRules()) {
    return r.infinity
      ? r.infinityTarget
        ? "率先达到 " + r.infinityTarget
        : "不限时"
      : r.mode === "survival"
        ? r.scoreTarget + " 波"
        : r.mode === "koth"
          ? r.scoreTarget + " 占点积分"
          : r.mode === "ctf"
            ? r.scoreTarget + " 夺旗次数"
            : "先赢 " + r.scoreTarget + " 回合"
  }
  function isRoomHost() {
    return roomData()?.host === localPlayerID()
  }
  function isRoomEditable() {
    const r = roomData()
    return (
      isRoomHost() &&
      !r?.queue &&
      !r?.matchmaking &&
      !r?.awayMatch &&
      !r?.infinityActive &&
      ["menu", "onlineLobby", "matchOver"].includes(phase)
    )
  }
  const ROOM_MODES = [
    {
      id: "elimination",
      name: "淘汰赛",
      help: "坚持到最后，淘汰所有敌方坦克或队伍。",
      icon: '<circle cx="12" cy="12" r="6"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/><circle cx="12" cy="12" r="1"/>',
    },
    {
      id: "ctf",
      name: "夺旗",
      help: "夺取敌方旗帜并带回己方基地。",
      icon: '<path d="M5 22V3m0 1c5-5 9 5 14 0v10c-5 5-9-5-14 0"/>',
    },
    {
      id: "koth",
      name: "占点",
      help: "占领据点得分，也可进入据点阻止对手得分。",
      icon: '<path d="m2 21 7-10 4 5 3-4 6 9H2ZM8 7 6 2l6 3 6-3-2 5H8Z"/>',
    },
    {
      id: "survival",
      name: "生存",
      help: "坚持到每波结束。首领难度从普通提升至凶猛。",
      icon: '<path d="m12 2 8 3v7c0 5-8 10-8 10S4 17 4 12V5l8-3Z"/><path d="M12 7v9m-4-5h8"/>',
    },
    {
      id: "infinity",
      name: "无限模式",
      help: "与房间内的玩家和机器人一起探索无边界迷宫。",
      icon: '<path d="M12 12c-2-3-3-5-6-5a5 5 0 0 0 0 10c3 0 4-2 6-5s3-5 6-5a5 5 0 0 1 0 10c-3 0-4-2-6-5Z"/>',
    },
  ]
  function canPlayOnlineInfinity() {
    return ["http:", "https:"].includes(location.protocol) && navigator.onLine !== false
  }
  function infinityPlayMode() {
    if (mode === "online") return online.roomData?.infinityPublic ? "online" : ""
    if (mode !== "room") return ""
    return infinityOnline && canPlayOnlineInfinity() ? "online" : infinityOffline ? "offline" : ""
  }
  function selectLocalInfinity(offline) {
    infinityOffline = offline
    infinityOnline = false
    save("infinityOffline", offline ? 1 : 0)
    save("infinityOnline", 0)
  }
  function ensureDefaultLocalBots(rules = localRoom.rules) {
    if (
      mode !== "room" ||
      !["menu", "matchOver"].includes(phase) ||
      $("infiniteArena")?.open ||
      rules.infinity ||
      infinityPlayMode() ||
      !localRoom.players.some((p) => p.kind === "human") ||
      localRoom.players.some(
        (p) =>
          p.kind === "bot" ||
          p.kind === "local" ||
          (p.kind === "human" && !p.spectating && p.id !== localRoom.self),
      )
    )
      return false
    for (const name of ["Rust", "Vapor", "Ember"]) {
      let id = 0
      while (localRoom.players.some((p) => p.id === id)) id++
      localRoom.players.push({
        id,
        member: ++localRoom.nextMember,
        kind: "bot",
        name,
        owner: localRoom.self,
        team: nextRoomTeam(localRoom.players, rules),
        difficulty: "normal",
      })
    }
    localRoom.players.sort((a, b) => a.id - b.id)
    return true
  }
  function selectPublicInfinity(enabled) {
    if (mode === "online") {
      if (!roomModeEditable() || online.publicInfinityPending !== undefined) {
        syncFeatureSummary()
        return
      }
      if (enabled === !!online.roomData?.infinityPublic) return
      const pending = { enabled, timer: 0 }
      pending.cancel = () => {
        if (online.publicInfinityPending !== pending) return
        clearTimeout(pending.timer)
        delete online.publicInfinityPending
      }
      online.publicInfinityPending = pending
      if (!sendOnline({ type: "select_public_infinity", enabled })) {
        pending.cancel()
        $("roomStatus").textContent = "连接不可用，公开无限战场设置未更改。"
      } else
        pending.timer = setTimeout(() => {
          if (online.publicInfinityPending !== pending) return
          pending.cancel()
          syncFeatureSummary()
          $("roomStatus").textContent = "未收到确认，请检查公开无限战场设置后重试。"
        }, 8000)
      syncFeatureSummary()
      return
    }
    infinityOnline = enabled
    save("infinityOnline", enabled ? 1 : 0)
    if (ensureDefaultLocalBots()) {
      persistLocalRoomRules()
      resetPreviewIfLobby()
      renderOnlineRoom()
    } else {
      syncFeatureSummary()
      updateHUD(true)
    }
  }
  function roomModeEditable() {
    return (
      isRoomEditable() &&
      (mode !== "online" || (online.connected && online.publicInfinityPending === undefined)) &&
      !pendingRoomMode &&
      !rulesPending &&
      !presetsPending
    )
  }
  function rulesForRoomMode(value) {
    if (!ROOM_MODES.some((m) => m.id === value)) throw Error("请选择可用的游戏模式。")
    const r = currentRules()
    if (value === "infinity") {
      if (r.infinity) return validateRoomRules(r)
      const profile = rememberedRulesForMode(value) || {
        ...defaultModeRules(),
        teamMode: r.teamMode,
        teamNames: r.teamNames,
        teamColors: r.teamColors,
        friendlyFire: r.friendlyFire,
      }
      return validateRoomRules({
        ...profile,
        infinity: true,
        mapSize: r.mapSize,
        portraitMaze: !!r.portraitMaze,
      })
    }
    if (value === r.mode && !r.infinity) return validateRoomRules({ ...r, infinity: false })
    const saved = rememberedRulesForMode(value),
      defaults = defaultModeRules(value)
    const base = r.infinity
      ? defaults
      : { ...r, scoreTarget: defaults.scoreTarget, timeLimit: defaults.timeLimit }
    const teamMode =
      value === "ctf" || value === "survival"
        ? "teams"
        : r.infinity
          ? saved?.teamMode || defaults.teamMode
          : r.teamMode
    return validateRoomRules({
      ...base,
      ...(saved || {}),
      infinity: false,
      mode: value,
      mapSize: r.mapSize,
      portraitMaze: !!r.portraitMaze,
      teamMode,
    })
  }
  function clearRoomModePending() {
    if (pendingRoomMode) clearTimeout(pendingRoomMode.timer)
    pendingRoomMode = null
  }
  function paintRoomModeChoice(value) {
    const choice = ROOM_MODES.find((m) => m.id === value)
    if (!choice) return
    for (const b of document.querySelectorAll("[data-room-mode]")) {
      const selected = b.dataset.roomMode === value
      b.setAttribute("aria-checked", String(selected))
      b.tabIndex = selected ? 0 : -1
    }
    $("roomModeDescription").textContent =
      value === "infinity" && mode === "online" ? "和房间当前的玩家和机器人一起探索无边界迷宫。" : choice.help
  }
  function syncRoomModePicker() {
    syncRoomSetupPending()
    if (!$("roomTeamMode")) return
    const context =
        mode === "online" ? "online:" + online.code + ":" + online.member : "local:" + localRoom.code,
      rules = currentRules(),
      value = rules.infinity ? "infinity" : rules.mode,
      observed = JSON.stringify([value, rules.teamMode, !!rules.friendlyFire, rules.mapSize, !!rules.portraitMaze])
    if (context !== roomModeContext) {
      clearRoomModePending()
      roomModeError = ""
      roomModeContext = context
    }
    if (observed !== roomModeObserved) {
      roomModeError = ""
      roomModeObserved = observed
    }
    if (pendingRoomMode) {
      if (pendingRoomMode.socket !== online.socket || !online.connected || !isRoomEditable())
        clearRoomModePending()
      else if (
        (pendingRoomMode.field === "mode" ? value : rules[pendingRoomMode.field]) === pendingRoomMode.value
      ) {
        clearRoomModePending()
        rememberRenderedRoomSetup(online.roomData, true)
      }
    }
    const selected = mode === "room" && infinityOffline ? "infinity" : value,
      editable = roomModeEditable()
    paintRoomModeChoice(selected)
    for (const b of document.querySelectorAll("[data-room-mode]")) {
      b.disabled = !editable && !pendingRoomMode
      b.setAttribute("aria-disabled", String(!editable))
    }
    const infinite = selected === "infinity",
      format = $("roomTeamMode"),
      map = $("roomMapSize"),
      portrait = $("roomPortraitMaze"),
      teamsOnly = !infinite && (value === "ctf" || value === "survival")
    $("roomMapSizeLabel").hidden = $("roomPortraitLabel").hidden = $("roomPortraitHelp").hidden = false
    if (format) {
      format.value = rules.teamMode
      format.disabled = !editable || teamsOnly
    }
    const friendlyFire = $("roomFriendlyFire")
    if (friendlyFire) {
      friendlyFire.parentElement.hidden = rules.teamMode !== "teams"
      friendlyFire.disabled = !editable || rules.teamMode !== "teams"
      friendlyFire.checked = !!rules.friendlyFire
    }
    if (map) {
      map.value = rules.mapSize
      map.disabled = !editable || infinite
      map.hidden = false
      map.title = infinite ? "当前尺寸会保留给下次固定迷宫对战。无限模式的地图没有边界。" : ""
      if (map.dataset.portrait !== String(!!rules.portraitMaze)) {
        map.dataset.portrait = String(!!rules.portraitMaze)
        for (const option of map.options) {
          const [c, r] = mapDimensions(option.value, !!rules.portraitMaze)
          option.label = option.textContent.split(", ")[0] + ", " + c + " × " + r
        }
      }
    }
    if (portrait) {
      portrait.checked = !!rules.portraitMaze
      portrait.disabled = !editable || infinite
    }
    $("roomPortraitHelp").textContent =
      rules.mapSize === "compact"
        ? "小型地图是正方形，纵向布局仅适用于更大的地图。"
        : "交换迷宫的宽度和高度，让迷宫呈纵向。"
    if ($("roomFormatHelp")) {
      $("roomFormatHelp").textContent = teamsOnly
        ? value === "ctf"
          ? "夺旗模式使用两支队伍。"
          : "所有小队坦克属于同一队伍。"
        : ""
      $("roomFormatHelp").hidden = !teamsOnly
    }
    const notice =
      roomModeError ||
      (pendingRoomMode
        ? "正在应用 " + pendingRoomMode.label + "…"
        : rulesPending || presetsPending
          ? "正在应用房间设置…"
          : mode === "online" && !online.connected
            ? "请重新连接后再更改房间设置。"
            : !isRoomHost()
              ? "房间设置由房主配置。"
              : !isRoomEditable()
                ? "对战结束后才能更改房间设置。"
                : "")
    $("roomModeNotice").textContent = notice
    $("roomModeNotice").hidden = !notice
    $("roomModeNotice").classList.toggle("error", !!roomModeError)
    $("roomModeNotice").setAttribute("role", roomModeError ? "alert" : "status")
  }
  function openRoomSettings() {
    const dialog = $("roomSettings")
    if (document.body.classList.contains("room-setup") && !dialog.open) dialog.showModal()
  }
  function rejectRoomMode(message) {
    clearRoomModePending()
    roomModeError = message || "无法更改房间设置。"
    syncRoomModePicker()
    syncFeatureSummary()
    openRoomSettings()
    const notice = $("roomModeNotice")
    notice?.scrollIntoView?.({ block: "nearest" })
    notice?.focus({ preventScroll: true })
  }
  function selectRoomMode(value) {
    return selectRoomSetting("mode", value)
  }
  function selectRoomSetting(field, value) {
    if (!roomModeEditable()) {
      syncRoomModePicker()
      return false
    }
    if (!["mode", "teamMode", "friendlyFire", "mapSize", "portraitMaze"].includes(field)) return false
    const current = currentRules()
    if (field === "friendlyFire" && current.teamMode !== "teams") return false
    if (value === (field === "mode" && current.infinity ? "infinity" : current[field])) {
      roomModeError = ""
      if (mode === "room" && field === "mode") {
        selectLocalInfinity(value === "infinity")
        if (ensureDefaultLocalBots()) setLocalRules(current)
        else renderOnlineRoom()
      } else syncRoomModePicker()
      return true
    }
    roomModeError = ""
    try {
      const rules =
        field === "mode" ? rulesForRoomMode(value) : validateRoomRules({ ...currentRules(), [field]: value })
      if (!rules.infinity && rules.mode === "survival" && roomData().players.length > 4)
        throw Error("生存小队最多支持 4 辆坦克。请先移除机器人或将一名玩家转为观战。")
      if (mode === "online") {
        if (!sendOnline({ type: "rules", rules })) throw Error("连接不可用，房间设置未更改。")
        const label = field === "mode" ? ROOM_MODES.find((m) => m.id === value).name : {
          teamMode: "对战形式", friendlyFire: "队友伤害", mapSize: "地图大小", portraitMaze: "迷宫方向",
        }[field]
        const request = { field, value, label, socket: online.socket, timer: 0 }
        pendingRoomMode = request
        request.timer = setTimeout(() => {
          if (pendingRoomMode === request) rejectRoomMode("未收到确认，请检查房间设置后重试。")
        }, 8000)
        syncFeatureSummary()
      } else {
        if (field === "mode") {
          selectLocalInfinity(value === "infinity")
          ensureDefaultLocalBots(rules)
        }
        setLocalRules(rules)
      }
      syncRoomModePicker()
      return true
    } catch (e) {
      rejectRoomMode(e.message)
      return false
    }
  }
  function roomModeKeydown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const buttons = [...document.querySelectorAll("[data-room-mode]")],
      index = buttons.indexOf(e.currentTarget)
    if (index < 0) return
    let next = index
    if (e.code === "ArrowRight" || e.code === "ArrowDown") next = (index + 1) % buttons.length
    else if (e.code === "ArrowLeft" || e.code === "ArrowUp")
      next = (index + buttons.length - 1) % buttons.length
    else if (e.code === "Home") next = 0
    else if (e.code === "End") next = buttons.length - 1
    else return
    e.preventDefault()
    if (e.repeat || !roomModeEditable()) return
    buttons[next].focus()
    selectRoomMode(buttons[next].dataset.roomMode)
  }
  function initRoomModePicker(toolbar) {
    const picker = document.createElement("section")
    picker.id = "roomModePicker"
    picker.className = "room-mode-picker"
    picker.setAttribute("aria-label", "对战设置")
    const modeChoices = EXTRA_GAME_MODES_ENABLED
      ? '<div class="field-label" id="roomModeLabel">游戏模式</div><div class="room-mode-choices" id="roomModeChoices" role="radiogroup" aria-labelledby="roomModeLabel" aria-describedby="roomModeDescription roomModeNotice">' +
        ROOM_MODES.map(
          (m) =>
            '<button type="button" class="room-mode-choice" role="radio" data-room-mode="' +
            m.id +
            '" tabindex="-1" aria-checked="false"><svg viewBox="0 0 24 24" aria-hidden="true">' +
            m.icon +
            "</svg><span>" +
            m.name +
            "</span></button>",
        ).join("") +
        "</div>"
      : ""
    picker.innerHTML =
      modeChoices +
      '<p class="room-mode-notice" id="roomModeNotice" role="status" tabindex="-1" hidden></p><p class="room-mode-help" id="roomModeDescription"></p><div class="room-setup-fields" id="roomSetupFields"><label for="roomTeamMode">对战形式</label><select id="roomTeamMode" aria-describedby="roomFormatHelp roomModeNotice"><option value="ffa">自由混战</option><option value="teams">组队对战</option></select><p class="room-mode-help" id="roomFormatHelp" hidden></p>' +
      '<label class="check-label" hidden><input id="roomFriendlyFire" type="checkbox" aria-describedby="roomModeNotice">允许队友伤害</label>' +
      '<label id="roomMapSizeLabel" for="roomMapSize">地图大小</label><select id="roomMapSize" aria-describedby="roomModeNotice"><option value="compact">小型，7 × 7</option><option value="standard">标准，9 × 8</option><option value="large">大型，12 × 10</option><option value="huge">特大，14 × 12</option><option value="giant">巨型，16 × 14</option><option value="ultrawide">超宽，24 × 14</option></select>' +
      '<label class="check-label" id="roomPortraitLabel"><input id="roomPortraitMaze" type="checkbox" aria-describedby="roomPortraitHelp roomModeNotice">纵向迷宫</label><p class="room-mode-help" id="roomPortraitHelp"></p></div>'
    toolbar.before(picker)
    $("roomTeamMode").onchange = (e) => selectRoomSetting("teamMode", e.target.value)
    $("roomFriendlyFire").onchange = (e) => selectRoomSetting("friendlyFire", e.target.checked)
    $("roomMapSize").onchange = (e) => selectRoomSetting("mapSize", e.target.value)
    $("roomPortraitMaze").onchange = (e) => selectRoomSetting("portraitMaze", e.target.checked)
    for (const b of document.querySelectorAll("[data-room-mode]")) {
      b.onclick = () => selectRoomMode(b.dataset.roomMode)
      b.onkeydown = roomModeKeydown
    }
    syncRoomModePicker()
  }
  // Room broadcasts also report readiness and presence. Only a matching setup
  // confirms Apply; disconnects and timeouts keep the draft available for retry.
  function roomSetupRulesKey(rules) {
    const r = validateRoomRules(rules)
    return JSON.stringify([
      r.mode,
      !!r.infinity,
      r.infinityTarget,
      r.infinityRandomBots,
      infinityBotSpawnRates(r),
      r.teamMode,
      r.mapSize,
      r.portraitMaze,
      r.scoreTarget,
      r.timeLimit,
      r.respawnSeconds,
      r.pickupRate,
      [...r.weapons].sort(),
      r.friendlyFire,
      r.teamNames,
      r.teamColors,
    ])
  }
  function roomSetupRosterKey(roster, rules) {
    return JSON.stringify(
      roster.map((p, i) => [
        i === 0 ? "human" : p.kind,
        cleanPilotName(p.name),
        p.team,
        p.kind === "bot" ? p.difficulty : "",
        rules.teamMode === "ffa" ? (p.colorIndex ?? -1) : -1,
      ]),
    )
  }
  function finishRoomSetupRequest(message = "", accepted = false) {
    const request = online.setupPending
    if (!request) return
    clearTimeout(request.timer)
    online.setupPending = null
    rulesPending = presetsPending = false
    const kind = request.type === "rules" ? "rules" : "presets"
    if (accepted) closeFeature($(kind + "Dialog"))
    else if (message) featureNotice(kind + "Notice", message, true)
  }
  function syncRoomSetupPending() {
    const request = online.setupPending
    if (!request) return
    const r = online.roomData
    if (
      mode !== "online" ||
      !online.connected ||
      online.socket !== request.socket ||
      online.member !== request.member
    ) {
      finishRoomSetupRequest("收到确认前连接已变化，请检查当前房间设置后再应用。")
      return
    }
    if (!r) return
    if (
      r.host !== online.id ||
      !["lobby", "matchOver"].includes(r.phase) ||
      r.queue ||
      r.matchmaking ||
      r.awayMatch
    ) {
      finishRoomSetupRequest("收到确认前房间已变化，请检查当前设置。")
      return
    }
    try {
      if (r === request.roomData) return
      if (roomSetupRulesKey(r.rules) !== request.rulesKey) return
      if (request.type === "preset") {
        const own = r.players.find((p) => p.id === online.id)
        if (!own || r.spectators?.length) return
        if (
          roomSetupRosterKey(
            [own, ...orderedRoster(r.players).filter((p) => p.id !== online.id)],
            r.rules,
          ) !== request.rosterKey
        )
          return
      }
      rememberRenderedRoomSetup(r, true)
      finishRoomSetupRequest("", true)
    } catch (_) {} // An incomplete packet cannot acknowledge an edit.
  }
  function sendRoomSetupRequest(type, setup) {
    if (
      type === "preset" &&
      online.roomData?.rules?.infinity &&
      !setup.rules.infinity &&
      setup.roster.length === 1
    ) {
      const roster = setup.roster.map((p) => ({ ...p }))
      for (const name of ["Rust", "Vapor", "Ember"])
        roster.push({ kind: "bot", name, team: nextRoomTeam(roster, setup.rules), difficulty: "normal" })
      setup = { ...setup, roster }
    }
    const request = {
      type,
      socket: online.socket,
      member: online.member,
      roomData: online.roomData,
      rulesKey: roomSetupRulesKey(setup.rules),
      rosterKey: type === "preset" ? roomSetupRosterKey(setup.roster, setup.rules) : null,
      timer: 0,
    }
    if (!sendOnline({ type, ...setup })) throw Error("连接不可用，房间设置未发送。")
    online.setupPending = request
    rulesPending = type === "rules"
    presetsPending = type === "preset"
    request.timer = setTimeout(() => {
      if (online.setupPending === request) {
        finishRoomSetupRequest("未收到确认，请检查当前房间设置后再应用。")
        syncFeatureSummary()
      }
    }, 8000)
    syncFeatureSummary()
    if (online.setupPending === request)
      featureNotice(type === "rules" ? "rulesNotice" : "presetsNotice", "正在等待服务器…")
  }
  function featureNotice(id, text, error = false) {
    const n = $(id)
    n.textContent = text
    n.classList.toggle("error", error)
  }
  function openFeature(kind) {
    if ($("infiniteArena")?.open && !$("infinitePauseMenu")?.open) window.leqraInfinity?.togglePause()
    closeChat()
    clearInput()
    if (mode === "online") sendOnlineInput(true)
    const d = $(kind + "Dialog")
    if (kind === "rules") fillRulesForm()
    if (kind === "presets") renderPresets()
    if (kind === "controls") {
      updateSettingsVersion()
      if (!d.open) $("controlsBinds").open = false
      renderBindings()
    }
    if (!d.open) d.showModal()
  }
  function closeFeature(d) {
    bindingCapture = null
    d.close()
    clearInput()
    if (mode === "online") sendOnlineInput(true)
  }
  function startCountdownLabel(now = performance.now()) {
    const seconds = Math.max(0, Math.ceil((online.startCountdownDeadline - now) / 1000))
    return seconds ? seconds + " 秒后开始" : "正在开局…"
  }
  function updateStartCountdown(now) {
    const label = startCountdownLabel(now),
      host = isRoomHost(),
      field = host ? $("startRoomBtn").firstElementChild : $("readyHint")
    if (field.textContent !== label) field.textContent = label
    if ($("victoryDialog")?.open && $("victoryAgainBtn").firstChild.textContent.trim() !== label)
      syncResultActions()
  }
  function syncFeatureSummary() {
    if (!$("rulesSummary")) return
    syncRoomModePicker()
    const r = currentRules(),
      host = isRoomHost(),
      infinity = infinityPlayMode(),
      infinitySelected = mode === "room" ? infinityOffline : !!r.infinity,
      onlineAvailable = canPlayOnlineInfinity(),
      active = mode === "online" && online.roomData?.infinityActive
    $("infinityToggleLabel").hidden = !EXTRA_GAME_MODES_ENABLED || (mode !== "room" && mode !== "online")
    $("infinityToggle").checked =
      mode === "online" ? !!online.roomData?.infinityPublic : infinityOnline && onlineAvailable
    $("infinityToggle").disabled =
      !onlineAvailable ||
      (mode === "online" && (!host || !isRoomEditable() || online.publicInfinityPending !== undefined))
    const publicOnly = infinity === "online"
    $("rulesSummary").hidden = $("roomRulesBtn").hidden = $("roomPresetsBtn").hidden = publicOnly
    if ($("roomModePicker")) $("roomModePicker").hidden = publicOnly
    if ($("roomConfigActions")) $("roomConfigActions").hidden = publicOnly
    if ($("publicRoomSettingsNote")) $("publicRoomSettingsNote").hidden = !publicOnly
    if (publicOnly) {
      for (const id of ["rulesDialog", "presetsDialog"]) if ($(id)?.open) closeFeature($(id))
    }
    const items =
      infinity === "online"
        ? ["公开无限战场", "自由混战", "不限时"]
        : [
            modeLabel(),
            r.teamMode === "ffa" ? "自由混战" : "组队对战",
            displayScoreTarget() + (!infinitySelected && r.mode === "elimination" ? " 获胜" : ""),
          ]
    if (infinity !== "online" && r.teamMode === "teams")
      items.push("友军伤害 " + (r.friendlyFire ? "开启" : "关闭"))
    const summary = items
      .map(
        (item, index) =>
          '<span class="room-rule-item">' +
          escapeHTML(item) +
          (index < items.length - 1 ? "," : "") +
          "</span>",
      )
      .join(" ")
    if ($("rulesSummary").dataset.content !== summary) {
      $("rulesSummary").innerHTML = summary
      $("rulesSummary").dataset.content = summary
    }
    $("rulesSummary").title =
      infinity === "online" ? "无边界的公开迷宫，所有玩家各自为战。" : modeInstructions()
    $("roomRulesBtn").textContent = host ? "规则" : "查看规则"
    $("roomRulesBtn").disabled = !!pendingRoomMode
    $("roomPresetsBtn").disabled = !host || !!pendingRoomMode
    const namespaceError =
      typeof window !== "undefined" &&
      window.leqraCallsigns &&
      roomMembers(roomData()).some((p) => p.kind !== "bot" && window.leqraCallsigns.reserved(p.name))
        ? "Bot 前缀仅供机器人使用。"
        : ""
    const startError =
        namespaceError ||
        (infinity === "online"
          ? mode === "online" && !active
            ? online.roomData?.startPublicInfinityError || ""
            : ""
          : mode === "online"
            ? online.roomData?.startError || ""
            : roomStartError()),
      guest = mode === "online" && !host ? roomMember(localPlayerID()) : null
    if (mode === "online" && online.publicInfinityPending !== undefined)
      $("readyHint").textContent = "正在更新公开无限战场设置…"
    else if (infinity)
      $("readyHint").textContent =
        guest && !active
          ? guest.spectating
            ? "公开无限战场，以玩家身份加入"
            : guest.ready
              ? "已准备，公开无限战场，自由混战"
              : "公开无限战场，准备后即可加入"
          : startError ||
            (infinity === "online"
              ? mode === "online"
                ? "公开无限战场，房间成员共同进入，自由混战"
                : "公开无限战场，不限时"
              : "离线无限模式， " + displayScoreTarget())
    else if (mode === "online" && online.connected && online.roomData?.startCountdownMs) {
      if (host) $("readyHint").textContent = "点击开始按钮，将倒计时重置为 10 秒。"
      updateStartCountdown()
    } else if (guest?.spectating) $("readyHint").textContent = "正在观战"
    else if (active) $("readyHint").textContent = "房间无限对战进行中"
    else if (guest && online.roomData?.autoStart === false)
      $("readyHint").textContent = guest.ready ? "已准备，等待房主开局" : "请准备，全员就绪后由房主开局"
    else if (guest)
      $("readyHint").textContent = guest.ready ? "已准备，等待其他参赛者" : "请准备，全员就绪后将自动开始"
    else
      $("readyHint").textContent =
        startError ||
        (mode === "online" && !online.roomData?.canStart
          ? "正在等待参赛者准备"
          : infinitySelected
            ? "房间无限战场， " + displayScoreTarget()
            : displayScoreTarget() + "，准备好即可开始")
    $("startRoomBtn").disabled = active
      ? !host || !online.connected || online.spectating
      : !isRoomEditable() ||
        !!startError ||
        !!pendingRoomMode ||
        rulesPending ||
        presetsPending ||
        (mode === "online" &&
          (!online.connected ||
            online.publicInfinityPending !== undefined ||
            !(infinity === "online" ? online.roomData?.canStartPublicInfinity : online.roomData?.canStart)))
    $("localControlsNote").innerHTML =
      pilotControlHint(0, "mouse", false, true) + pilotControlHint(1, "", false, true)
    const manual = fieldManualHTML()
    if ($("manualContent").dataset.content !== manual) {
      $("manualContent").innerHTML = manual
      $("manualContent").dataset.content = manual
    }
    if ($("controlsDialog")?.open || $("introTourDialog")?.open) syncControlIdentities()
    if ($("rulesDialog").open) {
      if ($("rulesDialog").dataset.mode !== (r.infinity ? "infinity" : r.mode)) fillRulesForm()
      else {
        if (!host) $("rule-friendlyFire").checked = !!r.friendlyFire
        $("rulesFields").disabled = !roomModeEditable()
        $("applyRulesBtn").disabled = !roomModeEditable()
        $("defaultRulesBtn").disabled = !roomModeEditable()
        updateRuleHelp()
      }
    }
    if ($("presetsDialog").open) {
      $("loadPresetBtn").disabled = !canLoadPreset()
      $("savePresetBtn").disabled = !host
    }
    if (typeof syncSidebarContext === "function") syncSidebarContext()
  }
  function fillRulesForm(r = currentRules()) {
    delete $("rulesDialog").dataset.defaults
    $("rulesDialog").dataset.mode = r.infinity ? "infinity" : r.mode
    for (const k of ["scoreTarget", "timeLimit", "respawnSeconds", "pickupRate"]) $("rule-" + k).value = r[k]
    $("rule-infinityTarget").value = r.infinityTarget ?? 0
    $("rule-infinityRandomBots").checked = !!r.infinityRandomBots
    const rates = infinityBotSpawnRates(r)
    for (const [level, rate] of Object.entries(rates)) {
      const input = $("rule-infinityBotSpawnRate-" + level),
        choices = [0, 0.5, 1, 2, 4]
      if (!choices.includes(rate)) choices.push(rate)
      choices.sort((a, b) => a - b)
      input.innerHTML = choices
        .map(
          (value) =>
            '<option value="' +
            value +
            '">' +
            (value === 0 ? "关闭" : Number(value.toPrecision(3)) + "×") +
            "</option>",
        )
        .join("")
      input.value = rate
    }
    $("rule-friendlyFire").checked = !!r.friendlyFire
    for (let i = 1; i <= 4; i++) {
      $("rule-teamName" + i).value = teamName(i, r)
      const box = $("rule-teamName" + i).parentElement
      if (!box.querySelector("[data-team-palette]")) {
        const picker = makeColorSelect(r.teamColors?.[i - 1] ?? i - 1, () => {}, "队伍颜色 " + i)
        picker.querySelector("select").id = "rule-teamColor" + i
        picker.dataset.teamPalette = i
        box.append(picker)
      }
      const sel = $("rule-teamColor" + i)
      sel.value = r.teamColors?.[i - 1] ?? i - 1
      sel.previousElementSibling.style.background = Theme.colors[+sel.value]
    }
    for (const c of document.querySelectorAll("[data-weapon-toggle]"))
      c.checked = r.weapons.includes(c.dataset.weaponToggle)
    $("rulesFields").disabled = !roomModeEditable()
    $("applyRulesBtn").disabled = !roomModeEditable()
    $("defaultRulesBtn").disabled = !roomModeEditable()
    featureNotice(
      "rulesNotice",
      isRoomEditable()
        ? "更改会取消其他玩家的准备状态。对战期间规则固定。"
        : "只有房主可以在两场对战之间更改规则。",
    )
    updateRuleHelp()
    renderPowerLegend()
  }
  function resetRuleDefaults() {
    if (!roomModeEditable()) return
    const current = currentRules(),
      defaults = defaultModeRules(current.mode)
    if (current.infinity)
      fillRulesForm({
        ...current,
        infinityTarget: defaults.infinityTarget,
        infinityRandomBots: defaults.infinityRandomBots,
        infinityBotSpawnRate: defaults.infinityBotSpawnRate,
        infinityBotDifficulty: defaults.infinityBotDifficulty,
        infinityRandomDifficulty: defaults.infinityRandomDifficulty,
        infinityBotSpawnRates: defaults.infinityBotSpawnRates,
        teamNames: defaults.teamNames,
        teamColors: defaults.teamColors,
        friendlyFire: false,
      })
    else
      fillRulesForm({
        ...defaults,
        mapSize: current.mapSize,
        portraitMaze: !!current.portraitMaze,
        teamMode: current.teamMode,
      })
    $("rulesDialog").dataset.defaults = "true"
    featureNotice("rulesNotice", "默认 " + modeLabel().toLowerCase() + " 规则已加载。选择应用规则保存。")
  }
  function updateRuleHelp() {
    const rules = currentRules(),
      infinite = !!rules.infinity,
      m = rules.mode,
      draftTarget = Number($("rule-scoreTarget").value),
      waveTarget =
        Number.isInteger(draftTarget) && draftTarget >= 1 && draftTarget <= 20
          ? draftTarget
          : rules.scoreTarget
    $("rulesModeName").textContent = modeLabel()
    const count = activeTeamCount(rules),
      editable = isRoomEditable()
    $("teamNamesEditor").hidden = count === 0
    for (let i = 1; i <= 4; i++) {
      const input = $("rule-teamName" + i),
        color = $("rule-teamColor" + i),
        visible = i <= count
      input.parentElement.hidden = !visible
      input.disabled = !visible || !editable
      if (color) color.disabled = !visible || !editable
    }
    $("rule-team-help").textContent =
      !infinite && m === "survival"
        ? "1–4 辆小队坦克均在 1 队。每波敌方坦克属于 2 队，不占用房间席位。"
        : infinite
          ? "队伍积分汇总各辆坦克的得分和扣分。可在阵容中更改分队。"
          : count === 2
            ? "坦克均衡分入 1 队和 2 队。可在阵容中更改分队。"
            : "坦克起初均衡分入 1 队和 2 队。可在阵容中更改分队。"
    $("rule-friendlyFire").parentElement.hidden = count === 0
    $("rule-friendlyFire").disabled = count === 0 || !editable
    const infinityTarget = $("rule-infinityTarget")
    infinityTarget.parentElement.hidden = !infinite
    infinityTarget.disabled = !infinite || !editable
    const randomBots = $("rule-infinityRandomBots"),
      showBotOptions = infinite && randomBots.checked
    $("rule-infinity-bots").hidden = !infinite
    randomBots.disabled = !infinite || !editable
    $("rule-infinity-bot-options").hidden = !showBotOptions
    for (const level of ["dumb", "easy", "normal", "hard"]) {
      const input = $("rule-infinityBotSpawnRate-" + level)
      input.disabled = !showBotOptions || !editable
    }
    for (const key of ["scoreTarget", "timeLimit", "pickupRate"]) {
      const input = $("rule-" + key)
      input.parentElement.hidden = infinite
      input.disabled = infinite || !editable
    }
    $("rule-weapon-options").hidden = infinite
    $("rule-pickup-density").hidden = false
    if (infinite) {
      $("rule-pickup-density").textContent = pickupHelpText(rules, true)
      $("rule-respawnSeconds").parentElement.hidden = $("rule-respawnSeconds").disabled = true
      $("rule-help").textContent = "每击毁一辆坦克得 1 分，每被击毁扣 1 分。将目标积分设为 0 可无限时对战。"
      return
    }
    $("rule-respawnSeconds").parentElement.hidden = m === "elimination" || m === "survival"
    $("rule-scoreTarget").max = m === "koth" ? 300 : 20
    $("rule-respawnSeconds").disabled = m === "elimination" || m === "survival" || !isRoomEditable()
    $("ruleTimeLabel").textContent = m === "survival" ? "每波限时（秒）" : "时间限制（秒）"
    $("ruleScoreLabel").textContent =
      m === "survival"
        ? "通关波数"
        : m === "koth"
          ? "获胜所需占点分"
          : m === "ctf"
            ? "获胜所需夺旗次数"
            : "获胜所需回合数"
    const weapons =
      typeof document.querySelectorAll === "function"
        ? [...document.querySelectorAll("[data-weapon-toggle]:checked")].map((c) => c.dataset.weaponToggle)
        : rules.weapons
    const publicPreview = typeof infinityPlayMode === "function" && infinityPlayMode() === "online"
    $("rule-pickup-density").textContent =
      (publicPreview
        ? "公开无限战场， " + pickupHelpText(rules, true) + " 下方房间设置在公开无限战场关闭时生效。 "
        : "") +
      pickupHelpText({ ...rules, pickupRate: $("rule-pickupRate").value || rules.pickupRate, weapons }, false)
    $("rule-help").textContent =
      m === "survival"
        ? "小队可有 1–4 辆坦克，也可全部由机器人组成。每波须在限时内完成，小队全灭则挑战结束。波次之间休息 2 秒，随后进入新迷宫并倒计时 3 秒。" +
          (waveTarget >= 5
            ? " 第 5 波首次出现普通首领" +
              (waveTarget >= 10 ? "，第 10 波出现凶猛首领" : "") +
              "。之后，这些难度的敌人也会在普通波次出现。"
            : "") +
          " 重开失败的波次会使用同一张迷宫。"
        : m === "ctf"
          ? "两支队伍对战，己方旗帜在基地时可将敌旗带回得分。掉落的旗帜在 12 秒后归位。坦克可重生，限时结束时若同分则进入突然死亡，最后存活的一方获胜。"
          : m === "koth"
            ? "可组队或自由混战。占领标记的据点每秒得 1 分，争夺中不计分。坦克可重生，限时结束时若同分则进入突然死亡，最后存活的一方获胜。"
            : "坚持到最后的一方获胜。被击毁的坦克要等到下一回合才能重生。"
  }
  function readRuleTeamSettings(rules) {
    const count = activeTeamCount(rules),
      saved = $("rulesDialog").dataset.defaults === "true" ? defaultModeRules(rules.mode) : currentRules()
    return {
      teamNames: Array.from({ length: 4 }, (_, i) =>
        i < count ? $("rule-teamName" + (i + 1)).value : teamName(i + 1, saved),
      ),
      teamColors: Array.from({ length: 4 }, (_, i) =>
        i < count ? Number($("rule-teamColor" + (i + 1)).value) : (saved.teamColors?.[i] ?? i),
      ),
    }
  }
  function submitRules(e) {
    e.preventDefault()
    if (!roomModeEditable()) return
    try {
      const current = currentRules(),
        r = { ...current }
      if (current.infinity) {
        r.infinityTarget = Number($("rule-infinityTarget").value)
        r.infinityRandomBots = $("rule-infinityRandomBots").checked
        r.infinityBotSpawnRates = Object.fromEntries(
          ["dumb", "easy", "normal", "hard"].map((level) => [
            level,
            Number($("rule-infinityBotSpawnRate-" + level).value),
          ]),
        )
      } else {
        const defaults =
          $("rulesDialog").dataset.defaults === "true" ? defaultModeRules(current.mode) : current
        r.pickupRate = $("rule-pickupRate").value
        for (const k of ["scoreTarget", "timeLimit", "respawnSeconds"])
          r[k] =
            k === "respawnSeconds" && ["elimination", "survival"].includes(r.mode)
              ? defaults.respawnSeconds
              : Number($("rule-" + k).value)
        r.weapons = [...document.querySelectorAll("[data-weapon-toggle]:checked")].map(
          (c) => c.dataset.weaponToggle,
        )
      }
      Object.assign(r, readRuleTeamSettings(r))
      r.friendlyFire = $("rule-friendlyFire").checked
      validateRoomRules(r)
      if (mode === "online") sendRoomSetupRequest("rules", { rules: r })
      else {
        setLocalRules(r)
        closeFeature($("rulesDialog"))
      }
    } catch (e) {
      featureNotice("rulesNotice", e.message, true)
    }
  }
  // Binding conflicts are rejected across both local players, even with P2 absent.
  function defaultBindings() {
    return [
      { forward: "KeyW", reverse: "KeyS", left: "KeyA", right: "KeyD", fire: "KeyQ", fireAlt: "KeyC" },
      {
        forward: "ArrowUp",
        reverse: "ArrowDown",
        left: "ArrowLeft",
        right: "ArrowRight",
        fire: "Space",
        fireAlt: "Enter",
      },
    ]
  }
  function validBinding(code) {
    return (
      /^(Key[A-Z]|Digit[0-9]|Arrow(Up|Down|Left|Right)|Space|Enter|Shift(Left|Right)|Control(Left|Right)|Numpad[0-9]|Numpad(Enter|Add|Subtract|Multiply|Divide)|Comma|Period|Slash|Semicolon|Quote|Bracket(Left|Right)|Backslash|Minus|Equal)$/.test(
        code,
      ) && !["KeyP", "KeyM", "KeyF", "ControlLeft", "ControlRight"].includes(code)
    )
  }
  function validateBindings(value) {
    const actions = ["forward", "reverse", "left", "right", "fire", "fireAlt"],
      seen = new Set()
    if (!Array.isArray(value) || value.length !== 2) return null
    for (const p of value) {
      for (const a of actions) {
        const c = p?.[a]
        if (!validBinding(c) || seen.has(c)) return null
        seen.add(c)
      }
    }
    return value.map((p) => Object.fromEntries(actions.map((a) => [a, p[a]])))
  }
  function loadBindings() {
    try {
      const data = JSON.parse(localStorage.getItem("leqra.bindings.v1")),
        raw = data?.bindings
      if (!Array.isArray(raw) || raw.length !== 2) return defaultBindings()
      const migrated = raw.map((p) => ({ ...p })),
        defaults = defaultBindings(),
        actions = ["forward", "reverse", "left", "right", "fire", "fireAlt"],
        used = new Set()
      for (const p of migrated) for (const a of actions) if (p[a] && p[a] !== "KeyF") used.add(p[a])
      let changed = false
      for (let i = 0; i < 2; i++)
        for (const a of actions)
          if (migrated[i][a] === "KeyF" || (a === "fireAlt" && migrated[i][a] === undefined)) {
            const preferred = defaults[i][a],
              replacement = !used.has(preferred)
                ? preferred
                : [..."QERTGVBNXCZUIOHJKLY"]
                    .map((k) => "Key" + k)
                    .find((k) => validBinding(k) && !used.has(k))
            migrated[i][a] = replacement
            used.add(replacement)
            changed = true
          }
      const result = validateBindings(migrated)
      if (!result) return defaultBindings()
      if (changed)
        try {
          localStorage.setItem("leqra.bindings.v1", JSON.stringify({ version: 4, bindings: result }))
        } catch (_) {}
      return result
    } catch (_) {
      return defaultBindings()
    }
  }
  function keyLabel(code) {
    return code === "Space"
      ? "SPACE"
      : code === "ArrowUp"
        ? "↑"
        : code === "ArrowDown"
          ? "↓"
          : code === "ArrowLeft"
            ? "←"
            : code === "ArrowRight"
              ? "→"
              : code
                  .replace(/^Key/, "")
                  .replace(/^Digit/, "")
                  .replace(/^Numpad/, "NUM ")
                  .replace(/Left$/, " L")
                  .replace(/Right$/, " R")
                  .toUpperCase()
  }
  function aliasesActive() {
    return !hasLocalP2()
  }
  function keyForAction(index, action, code) {
    if (hardwareUsesP2())
      return (
        index === 1 && bindings.some((b) => b[action] === code || (action === "fire" && b.fireAlt === code))
      )
    const fallback = aliasesActive()
    if (index === 1 && fallback) return false
    const b = bindings[index]
    return (
      b[action] === code ||
      (action === "fire" && b.fireAlt === code) ||
      (index === 0 &&
        fallback &&
        (bindings[1][action] === code || (action === "fire" && bindings[1].fireAlt === code)))
    )
  }
  function heldAction(index, action) {
    if (hardwareUsesP2())
      return (
        index === 1 && bindings.some((b) => keys.has(b[action]) || (action === "fire" && keys.has(b.fireAlt)))
      )
    const fallback = aliasesActive()
    if (index === 1 && fallback) return false
    const b = bindings[index]
    return (
      keys.has(b[action]) ||
      (action === "fire" && keys.has(b.fireAlt)) ||
      (index === 0 &&
        fallback &&
        (keys.has(bindings[1][action]) || (action === "fire" && keys.has(bindings[1].fireAlt))))
    )
  }
  function isWeaponKey(code) {
    return keyForAction(0, "fire", code) || (hasLocalP2() && keyForAction(1, "fire", code))
  }
  function isControlKey(code) {
    return ["forward", "reverse", "left", "right", "fire"].some(
      (a) => keyForAction(0, a, code) || (hasLocalP2() && keyForAction(1, a, code)),
    )
  }
  function fireAliasLabels(index) {
    const codes = [bindings[index].fireAlt]
    if (index === 0 && aliasesActive()) codes.push(bindings[1].fire, bindings[1].fireAlt)
    return codes.map(keyLabel)
  }
  function movementKeySummary(index) {
    const moves = (b) => [b.forward, b.left, b.reverse, b.right].map(keyLabel).join(" ")
    return moves(bindings[index]) + (index === 0 && aliasesActive() ? " (or " + moves(bindings[1]) + ")" : "")
  }
  function controlKeyMap(index, aliases = index === 0 && aliasesActive(), paired = hasLocalP2()) {
    const keys = {}
    for (const b of hardwareUsesP2(paired)
      ? index === 1
        ? bindings
        : []
      : [bindings[index], ...(aliases ? [bindings[1]] : [])])
      for (const action of ["forward", "reverse", "left", "right", "fire", "fireAlt"])
        keys[b[action]] = action === "fireAlt" ? "fire" : action
    return keys
  }
  function controlPairActive() {
    const pilots = typeof window === "undefined" ? null : window.leqraInfinity?.localPilots?.()
    return pilots?.length ? pilots.length > 1 : hasLocalP2()
  }
  function controlSummary(index, prefix = true, aliases = index === 0 && aliasesActive()) {
    const keys = controlKeyMap(index, aliases)
    return (
      (prefix ? localPilotIdentity(index, null, controlPairActive()).label + ": " : "") +
      [
        ["前进", "forward"],
        ["后退", "reverse"],
        ["左转", "left"],
        ["右转", "right"],
        ["开火", "fire"],
      ]
        .map(
          ([label, action]) =>
            label +
            " " +
            Object.keys(keys)
              .filter((code) => keys[code] === action)
              .map(keyLabel)
              .join("/"),
        )
        .join(", ")
    )
  }
  function pilotControlHint(
    index,
    device = "",
    aliases = index === 0 && !controlPairActive(),
    paired = controlPairActive(),
  ) {
    const identity = localPilotIdentity(index, null, paired)
    if (hardwareUsesP2(paired)) device = index === 0 ? "touch" : "mouse"
    return controlHintHTML(controlKeyMap(index, aliases, paired), identity.label, device, identity.color)
  }
  function controlKeycapsHTML(options) {
    return options.length
      ? '<span class="control-keycaps">' +
          options
            .map(
              (option, index) =>
                '<span class="control-key-option">' +
                (index ? '<span class="control-alias">/</span>' : "") +
                option +
                "</span>",
            )
            .join("") +
          "</span>"
      : ""
  }
  function controlKeyHTML(codes) {
    return controlKeycapsHTML(codes.map((code) => "<kbd>" + escapeHTML(keyLabel(code)) + "</kbd>"))
  }
  function controlMouseKeyHTML(left) {
    return (
      '<kbd class="control-mouse-key" aria-label="' +
      (left ? "鼠标左键" : "移动鼠标瞄准") +
      '" title="' +
      (left ? "点击鼠标左键开火" : "移动鼠标瞄准") +
      '"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="7"/>' +
      (left ? '<path class="mouse-button-fill" d="M12 3a6 6 0 0 0-6 6v1h6Z"/>' : "") +
      '<path d="M12 2v9M5 11h14"/></svg></kbd>'
    )
  }
  function controlHintHTML(keys, label = "", device = "", color = "", preferences = combatPrefs) {
    const aim = device === "mouse" && preferences.mouseAim !== false,
      fire = device === "mouse" && preferences.mouseFire !== false
    const groups =
      device === "touch"
        ? ""
        : [
            ["前进", "forward"],
            ["后退", "reverse"],
            ["左转", "left"],
            ["右转", "right"],
            ["开火", "fire"],
            ...(aim ? [["鼠标瞄准", "mouse"]] : []),
            ...(fire ? [["鼠标开火", "mouseFire"]] : []),
          ]
            .map(([title, action]) => {
              const caps =
                action === "mouse" || action === "mouseFire"
                  ? controlKeycapsHTML([controlMouseKeyHTML(action === "mouseFire")])
                  : controlKeyHTML(Object.keys(keys).filter((code) => keys[code] === action))
              return caps
                ? '<span class="control-key-group"><span class="control-action">' +
                    title +
                    "</span> " +
                    caps +
                    "</span>"
                : ""
            })
            .join(" ")
    const help =
      device === "touch"
        ? "拖动摇杆移动和瞄准，触碰坦克附近可原地瞄准。点按开火可射击，按住可连续开火。点按按钮边缘或拖动按钮可边瞄准边开火，同时仍可用摇杆移动。"
        : ""
    return (
      '<span class="control-player">' +
      (label
        ? '<strong class="control-pilot"' +
          (color ? ' style="color:' + escapeHTML(paintColor(color)) + '"' : "") +
          ">" +
          escapeHTML(label) +
          "</strong> "
        : "") +
      (groups ? '<span class="control-groups">' + groups + "</span>" : "") +
      (help ? '<span class="control-device">' + help + "</span>" : "") +
      "</span>"
    )
  }
  function fieldManualHTML() {
    const infinity = typeof window === "undefined" ? null : window.leqraInfinity?.sidebarHelp?.()
    const publicPreview =
      !infinity && ["menu", "onlineLobby", "matchOver"].includes(phase) && infinityPlayMode() === "online"
    const aliases = infinity ? !infinity.twoPilots : aliasesActive(),
      paired = !aliases && !!(infinity?.twoPilots || hasLocalP2())
    const fireTip = '<p class="manual-fire-tip">按住任一开火键可连续射击。</p>'
    let html =
      '<div class="manual-line manual-touch"><span>触控</span><span>Drag the joystick to drive and aim. Touch near the tank to aim in place. Tap Fire to shoot, or hold it to fire continuously. Press off-center or drag Fire to aim while firing, even while driving with the joystick.</span></div>'
    html += "<p>连接游戏手柄即可游玩。</p>"
    html += '<div class="manual-controls">' + pilotControlHint(0, "mouse", aliases, !aliases)
    if (paired) html += pilotControlHint(1, "", false, true)
    else html += fireTip
    html +=
      '</div><div class="manual-shared-controls">' +
      (paired ? fireTip : "") +
      [
        ["菜单", ["P", "ESC"]],
        ["静音", ["M"]],
        ["全屏", ["F"]],
      ]
        .map(
          ([label, keys]) =>
            '<span class="control-key-group"><span class="control-action">' +
            label +
            '</span><span class="control-keycaps">' +
            keys
              .map(
                (key, index) =>
                  '<span class="control-key-option">' +
                  (index ? '<span class="control-alias">/</span>' : "") +
                  "<kbd>" +
                  key +
                  "</kbd></span>",
              )
              .join("") +
            "</span></span>",
        )
        .join(" ") +
      "</div>"
    html +=
      '<div class="warning"><b>' +
      escapeHTML(
        infinity
          ? (infinity.title || "无限模式").toUpperCase()
          : publicPreview
            ? "公开无限战场"
            : modeLabel(),
      ) +
      "</b><br>" +
      escapeHTML(
        infinity
          ? infinity.instructions
          : publicPreview
            ? "每击毁一辆坦克得 1 分，每被击毁扣 1 分，1 秒后重生。对战不限时，可持续累积积分。所有玩家各自为战。"
            : modeInstructions(),
      ) +
      "<br>可在操作设置中改键。</div>"
    return html
  }
  function isMobileWeb() {
    return (
      IOS_WEBKIT ||
      /Android|Mobile/i.test(UA) ||
      navigator.userAgentData?.mobile === true ||
      navigator.userAgentData?.platform === "Android" ||
      window.matchMedia?.("(pointer: coarse)").matches
    )
  }
  function syncControlIdentities() {
    const paired = controlPairActive(),
      hardwareP2 = hardwareUsesP2(paired)
    const pairedAccounts = paired || !!secondaryMember()
    setText("controlsAccountBtn", pairedAccounts ? "P1 账号" : "账号")
    $("controlsP2AccountBtn").hidden = !pairedAccounts
    if ($("pauseInstructions"))
      $("pauseInstructions").innerHTML =
        pilotControlHint(0, "mouse") +
        (paired ? pilotControlHint(1) : "") +
        '<span class="control-device">' +
        escapeHTML(modeInstructions()) +
        "</span>"
    for (const [index, section] of [...$("bindingGrid").querySelectorAll(".binding-player")].entries()) {
      const owner = hardwareP2 ? 1 : index,
        identity = localPilotIdentity(owner, null, paired),
        alternate = index === 1 && (!paired || hardwareP2)
      section.querySelector("h3").innerHTML = alternate
        ? "备用键盘" + (hardwareP2 ? " for " + localPilotIdentityHTML(owner, null, paired) : "")
        : localPilotIdentityHTML(owner, null, paired)
      for (const button of section.querySelectorAll("[data-bind]"))
        button.setAttribute(
          "aria-label",
          "改键 " + (alternate ? "备用键盘" : identity.label) + " " + button.dataset.actionLabel,
        )
    }
    const identity = localPilotIdentity(hardwareP2 ? 1 : 0, null, paired)
    for (const [id, key, label] of [
      ["p1MouseAimEnabled", "mouseAim", "鼠标瞄准"],
      ["p1MouseFireEnabled", "mouseFire", "鼠标开火"],
    ])
      if ($(id)) {
        $(id).checked = combatPrefs[key] !== false
        $(id).setAttribute("aria-label", identity.label + " 的" + label)
      }
    const touchOnly = isMobileWeb(),
      hasMouse = !touchOnly && window.matchMedia?.("(any-pointer: fine)").matches
    for (const id of ["introTourTouch", "introTourTouchFire", "introTourTouchControls"])
      if ($(id)) $(id).hidden = !touchOnly
    for (const id of ["introTourKeyboard", "introTourKeyboardFire"]) if ($(id)) $(id).hidden = touchOnly
    if ($("introTourDesktop")) $("introTourDesktop").hidden = !hasMouse || combatPrefs.mouseAim === false
    if ($("introTourMouseFireHelp"))
      $("introTourMouseFireHelp").hidden = !hasMouse || combatPrefs.mouseFire === false
  }
  const controlsMouseQuery = window.matchMedia?.("(any-pointer: fine)")
  const controlsStandaloneQuery = window.matchMedia?.("(display-mode: standalone)")
  let controlsStandaloneBeforeFullscreen = !!controlsStandaloneQuery?.matches
  function syncControlsHardware() {
    const standalone = !!controlsStandaloneQuery?.matches
    // An installed app can temporarily report fullscreen instead of standalone.
    if (standalone || !document.fullscreenElement) controlsStandaloneBeforeFullscreen = standalone
    const mobile = isMobileWeb(),
      mouse = !!controlsMouseQuery?.matches
    const available =
      !mobile || (mouse && (navigator.standalone === true || controlsStandaloneBeforeFullscreen))
    const binds = $("controlsBinds"),
      grid = $("bindingGrid")
    binds.hidden = !available
    if (!available) binds.open = false
    for (const row of grid.querySelectorAll(".binding-mouse-row")) row.hidden = !mouse
    $("showcaseKeyboardHint").hidden = !available
  }
  function renderBindings() {
    const grid = $("bindingGrid")
    grid.replaceChildren()
    for (let p = 0; p < 2; p++) {
      const section = document.createElement("section")
      section.className = "binding-player"
      section.innerHTML = "<h3></h3>"
      for (const [action, label] of [
        ["forward", "前进"],
        ["reverse", "后退"],
        ["left", "左转"],
        ["right", "右转"],
        ["fire", "开火"],
        ["fireAlt", "开火（备用）"],
      ]) {
        const row = document.createElement("div")
        row.className = "binding-row"
        const span = document.createElement("span")
        span.textContent = label
        const button = document.createElement("button")
        button.type = "button"
        button.className = "secondary binding-key"
        button.dataset.bind = p + ":" + action
        button.dataset.actionLabel = label
        button.textContent = keyLabel(bindings[p][action])
        button.onclick = () => {
          bindingCapture = { p, action }
          for (const b of grid.querySelectorAll("button")) b.classList.remove("capturing")
          button.classList.add("capturing")
          button.textContent = "按下按键"
          featureNotice("controlsNotice", "按下一个按键。按 Esc 取消。P、M、F、Tab 和系统快捷键不可分配。")
        }
        row.append(span, button)
        section.append(row)
      }
      grid.append(section)
      if (p === 0)
        for (const [kind, title, id, left] of [
          ["aim", "鼠标瞄准", "p1MouseAimEnabled", false],
          ["fire", "鼠标开火", "p1MouseFireEnabled", true],
        ]) {
          const row = document.createElement("div")
          row.className = "binding-row binding-mouse-row"
          const label = document.createElement("label")
          label.className = "binding-mouse-label"
          label.htmlFor = id
          label.innerHTML =
            title +
            ' <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="7"/>' +
            (left ? '<path class="mouse-button-fill" d="M12 3a6 6 0 0 0-6 6v1h6Z"/>' : "") +
            '<path d="M12 2v9M5 11h14"/></svg>'
          const checkbox = document.createElement("input")
          checkbox.type = "checkbox"
          checkbox.id = id
          checkbox.className = "binding-mouse-toggle"
          checkbox.checked = combatPrefs[kind === "aim" ? "mouseAim" : "mouseFire"] !== false
          checkbox.onchange = () => setMouseControlEnabled(kind, checkbox.checked)
          const control = document.createElement("span")
          control.className = "binding-mouse-control"
          const state = document.createElement("span")
          state.className = "binding-mouse-state"
          state.setAttribute("aria-hidden", "true")
          control.append(checkbox, state)
          row.append(label, control)
          section.append(row)
        }
    }
    syncControlIdentities()
    syncControlsHardware()
    $("missileVisuals").checked = combatPrefs.visual
    $("missileAudio").checked = combatPrefs.audio
    if ($("showFPS")) $("showFPS").checked = combatPrefs.fps
    if ($("performanceMode")) $("performanceMode").checked = combatPrefs.performance
    featureNotice("controlsNotice", "点击按键可更改，不能重复分配。设置保存在本设备。")
  }
  function captureBinding(e) {
    if (!bindingCapture || !$("controlsDialog").open || !$("controlsBinds").open) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.repeat) return
    if (e.code === "Escape") {
      bindingCapture = null
      renderBindings()
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey || !validBinding(e.code)) {
      featureNotice(
        "controlsNotice",
        "该键已保留或不受支持。请选择字母键、数字键、方向键、Shift、空格键或 Enter。",
        true,
      )
      return
    }
    const next = bindings.map((b) => ({ ...b })),
      { p, action } = bindingCapture
    next[p][action] = e.code
    if (!validateBindings(next)) {
      featureNotice("controlsNotice", "此键已分配，请先更改另一处绑定。", true)
      return
    }
    bindings = next
    bindingCapture = null
    clearInput()
    let saved = true
    try {
      localStorage.setItem("leqra.bindings.v1", JSON.stringify({ version: 4, bindings }))
    } catch (_) {
      saved = false
    }
    renderBindings()
    syncFeatureSummary()
    updateHUD(true)
    featureNotice(
      "controlsNotice",
      saved ? "按键设置已保存。" : "按键已更改，存储不可用，仅在本次游戏中生效。",
      !saved,
    )
  }
  function readCombatPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem("leqra.feedback.v1"))
      return {
        visual: p?.visual !== false,
        audio: p?.audio !== false,
        fps: p?.fps !== false,
        performance: p?.performance === true,
        mouseAim: typeof p?.mouseAim === "boolean" ? p.mouseAim : p?.mouse !== false,
        mouseFire: typeof p?.mouseFire === "boolean" ? p.mouseFire : p?.mouse !== false,
      }
    } catch (_) {
      return { visual: true, audio: true, fps: true, performance: false, mouseAim: true, mouseFire: true }
    }
  }
  function setMouseControlEnabled(kind, enabled) {
    if (kind !== "aim" && kind !== "fire") return
    combatPrefs = {
      ...combatPrefs,
      mouseAim:
        typeof combatPrefs.mouseAim === "boolean" ? combatPrefs.mouseAim : combatPrefs.mouse !== false,
      mouseFire:
        typeof combatPrefs.mouseFire === "boolean" ? combatPrefs.mouseFire : combatPrefs.mouse !== false,
    }
    delete combatPrefs.mouse
    combatPrefs[kind === "aim" ? "mouseAim" : "mouseFire"] = !!enabled
    resetFixedMouseControls(kind)
    window.leqraInfinity?.resetMouseControls?.(kind)
    for (const [id, key] of [
      ["p1MouseAimEnabled", "mouseAim"],
      ["p1MouseFireEnabled", "mouseFire"],
    ])
      if ($(id)) $(id).checked = combatPrefs[key]
    storePerformancePrefs()
    syncFeatureSummary()
    syncSidebarContext()
  }
  function clearAppSettingsStorage(storage) {
    const keys = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (
        key?.startsWith("leqra.platform.") ||
        key === "leqra.publicToken" ||
        key === "leqra.localPublicToken" ||
        key === "leqra.localAccountRegistration" ||
        key?.startsWith("leqra.pendingAccountKey.")
      )
        continue
      if (key?.startsWith(STORAGE_PREFIX) || key?.startsWith(LEGACY_STORAGE_PREFIX)) keys.push(key)
    }
    for (const key of keys) storage.removeItem(key)
    verifyAppSettingsStorage(storage)
  }
  function verifyAppSettingsStorage(storage) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (
        key?.startsWith("leqra.platform.") ||
        key === "leqra.publicToken" ||
        key === "leqra.localPublicToken" ||
        key === "leqra.localAccountRegistration" ||
        key?.startsWith("leqra.pendingAccountKey.")
      )
        continue
      if (key?.startsWith(STORAGE_PREFIX) || key?.startsWith(LEGACY_STORAGE_PREFIX))
        throw Error("浏览器中仍有部分 BOJI 设置。")
    }
  }
  function resetPWASettings() {
    const pwa = window.leqraPWA
    if (typeof pwa?.reset !== "function")
      return navigator.serviceWorker || window.caches
        ? Promise.reject(Error("无法重置应用缓存，请重试或重新加载页面。"))
        : Promise.resolve()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("重置应用缓存超时，请重试或重新加载页面。")), 8000)
      Promise.resolve()
        .then(() => pwa.reset())
        .then(
          () => {
            clearTimeout(timer)
            resolve()
          },
          (error) => {
            clearTimeout(timer)
            reject(error)
          },
        )
    })
  }
  async function resetAllSettings() {
    const dialog = $("settingsResetDialog")
    if (dialog.dataset.busy === "true") return
    dialog.dataset.busy = "true"
    const title = $("settingsResetTitle"),
      status = $("settingsResetStatus"),
      retry = $("settingsResetRetryBtn"),
      reload = $("settingsResetReloadBtn")
    title.textContent = "正在重置设置"
    status.textContent = "正在清除 BOJI 设置和缓存文件，游戏已停止。"
    status.classList.remove("error")
    retry.hidden = true
    retry.disabled = true
    reload.disabled = true
    const errors = []
    let frozen = false
    try {
      freezeForSettingsReset()
      frozen = true
    } catch (error) {
      errors.push(
        "无法安全停止游戏。 " +
          (error?.message || "浏览器无法阻止设置继续写入。") +
          " 请重试重置或重新加载页面。",
      )
    }
    for (const other of document.querySelectorAll("dialog[open]")) if (other !== dialog) other.close()
    document.body.classList.add("settings-reset")
    for (const child of document.body.children)
      if (child !== dialog) {
        child.inert = true
        child.setAttribute("aria-hidden", "true")
      }
    if (!dialog.open) dialog.showModal()
    title.focus({ preventScroll: true })
    if (frozen) {
      for (const [label, get] of [
        ["本地设置", () => localStorage],
        ["会话设置", () => sessionStorage],
      ])
        try {
          clearAppSettingsStorage(get())
        } catch (_) {
          errors.push("无法清除 " + label + "。请检查浏览器存储权限后重试。")
        }
      try {
        await resetPWASettings()
      } catch (error) {
        errors.push(error?.message || "无法清除应用缓存文件，请重试重置。")
      }
      for (const [label, get] of [
        ["本地设置", () => localStorage],
        ["会话设置", () => sessionStorage],
      ])
        try {
          verifyAppSettingsStorage(get())
        } catch (_) {
          const message = "无法清除 " + label + "。请检查浏览器存储权限后重试。"
          if (!errors.includes(message)) errors.push(message)
        }
    }
    const failed = errors.length > 0
    title.textContent = failed ? "重置尚未完成" : "重新加载以完成重置"
    status.textContent = failed ? errors.join(" ") : "BOJI 设置和应用缓存已清除。重新加载即可重新开始。"
    status.classList.toggle("error", failed)
    retry.hidden = !failed
    retry.disabled = false
    reload.disabled = false
    dialog.dataset.busy = "false"
    reload.focus({ preventScroll: true })
  }
  function reloadAfterSettingsReset() {
    const url = new URL(location.href)
    url.searchParams.delete("room")
    url.searchParams.delete("spectate")
    location.replace(url.href)
  }
  function initSettingsReset() {
    const dialog = $("settingsResetDialog")
    $("resetAllSettingsBtn").onclick = resetAllSettings
    $("settingsResetRetryBtn").onclick = resetAllSettings
    $("settingsResetReloadBtn").onclick = reloadAfterSettingsReset
    dialog.addEventListener("cancel", (event) => event.preventDefault())
    dialog.addEventListener("close", () => {
      if (settingsResetActive && !dialog.open) dialog.showModal()
    })
  }
  function initInfinityPreview() {
    const bar = $("infinityPreviewBar"),
      count = $("infinityPreviewOnlineCount"),
      counter = $("infinityPreviewScores"),
      button = $("infinityPreviewScoreboardBtn"),
      panel = $("infinityPreviewScoreboard"),
      list = $("infinityPreviewLeaders"),
      note = $("infinityPreviewScoreboardNote"),
      fps = $("fpsIndicator")
    const fpsHome = fps ? { parent: fps.parentElement, next: fps.nextSibling } : null
    let stopped = false,
      timer = 0,
      request = null,
      snapshot = null,
      failed = false,
      personalKey = "",
      leaderKey = ""
    const selected = () =>
      !settingsResetActive &&
      !$("infiniteArena")?.open &&
      ["menu", "onlineLobby"].includes(phase) &&
      (infinityPlayMode() !== "" || !!currentRules().infinity)
    const isPublic = () => selected() && infinityPlayMode() === "online"
    const canPoll = () =>
      !stopped &&
      !document.hidden &&
      !document.querySelector("dialog[open]") &&
      isPublic() &&
      ["http:", "https:"].includes(location.protocol) &&
      navigator.onLine !== false
    const close = () => {
      panel.hidden = true
      panel.open = false
      button.setAttribute("aria-expanded", "false")
    }
    function cancel() {
      clearTimeout(timer)
      timer = 0
      const old = request
      request = null
      clearTimeout(old?.previewTimeout)
      old?.abort()
    }
    function renderStandings() {
      const publicArena = isPublic(),
        r = roomData(),
        rows = publicArena
          ? snapshot?.leaders || []
          : orderedRoster((r?.players || []).filter((p) => !p.spectating)).map((p) => {
              const identity = roomPlayerIdentity(p, r)
              return {
                name: identity.label,
                score: 0,
                color: identity.color,
                local: isDeviceLocalPilot(p, r),
                bot: p.kind === "bot",
                difficulty: p.difficulty,
              }
            })
      const key = JSON.stringify([publicArena, rows, failed, !!snapshot])
      if (key === leaderKey) return
      leaderKey = key
      const title = "排行榜",
        empty = rows.length === 0
      $("infinityPreviewScoreboardTitle").textContent = title
      $("infinityPreviewScoreboardTitle").hidden = empty
      button.textContent = title
      panel.classList.toggle("is-empty", empty)
      list.hidden = empty
      list.replaceChildren(
        ...rows.slice(0, publicArena ? 10 : rows.length).map((p, index) => {
          const row = document.createElement("li")
          row.value = Number.isSafeInteger(p.rank) && p.rank > 0 ? p.rank : index + 1
          row.style.setProperty("--tank-color", paintColor(p.color || COLORS[p.colorIndex] || COLORS[0]))
          const identity = window.leqraCallsigns?.leaderboardBot?.(p.name, p.bot, p.difficulty) || {
              name: p.name,
              difficulty: "",
            },
            name = document.createElement("span")
          name.className = "leaderboard-name"
          name.textContent = identity.name
          name.style.fontWeight = p.local ? "700" : "400"
          const details = document.createElement("span")
          details.className = "leaderboard-identity"
          details.append(name)
          if (identity.difficulty) {
            const badge = document.createElement("small")
            badge.className = "leaderboard-difficulty"
            badge.textContent = identity.difficulty.toUpperCase()
            details.append(badge)
          }
          const score = document.createElement("strong")
          score.className = "leaderboard-score"
          score.textContent = String(p.score)
          const content = document.createElement("span")
          content.className = "leaderboard-row"
          content.append(details, score)
          row.append(content)
          return row
        }),
      )
      note.textContent =
        publicArena && !snapshot
          ? failed
            ? "公开排行榜不可用，正在重试…"
            : "正在加载公开排行榜…"
          : empty
            ? "战场中暂无坦克。"
            : "每击毁一辆坦克得 1 分，每被击毁扣 1 分"
    }
    function sync() {
      if (stopped) return
      const shown = selected(),
        publicArena = shown && isPublic()
      if (bar.hidden === publicArena) bar.hidden = !publicArena
      const coverChanged = document.body.classList.contains("infinity-preview") !== shown,
        headerChanged = document.body.classList.contains("public-infinity-preview") !== publicArena
      if (coverChanged) document.body.classList.toggle("infinity-preview", shown)
      if (headerChanged) document.body.classList.toggle("public-infinity-preview", publicArena)
      if (coverChanged || headerChanged) {
        syncArenaHeader()
        resize()
      }
      if (fpsHome) {
        if (publicArena && fps.parentElement !== bar) bar.insertBefore(fps, $("infinityPreviewRight"))
        else if (!publicArena && fps.parentElement === bar)
          fpsHome.parent.insertBefore(
            fps,
            fpsHome.next?.parentElement === fpsHome.parent ? fpsHome.next : null,
          )
      }
      if (!publicArena) {
        close()
        cancel()
        snapshot = null
        failed = false
        leaderKey = ""
        return
      }
      $("infinityPreviewTitle").textContent = publicArena ? "公开无限战场" : "无限模式"
      if (document.hidden || navigator.onLine === false) {
        snapshot = null
        failed = navigator.onLine === false
      }
      const pilots = [localPilotIdentity(0), ...(secondLocal() ? [localPilotIdentity(1)] : [])],
        compact = document.body.classList.contains("tablet-header"),
        key = JSON.stringify([pilots, compact])
      if (key !== personalKey) {
        personalKey = key
        counter.replaceChildren(
          ...pilots.map((p) => {
            const total = "得分 0，排名第 0",
              row = document.createElement("span")
            row.className = "infinite-personal-score"
            row.style.color = paintColor(p.color)
            row.setAttribute("aria-label", p.label + ": " + total)
            const name = document.createElement("span")
            name.className = "infinite-score-name"
            name.textContent = p.label
            const separator = document.createElement("span")
            separator.className = "infinite-score-separator"
            separator.textContent = ": "
            const value = document.createElement("span")
            value.className = "infinite-score-value"
            value.textContent = compact ? "得分 0，#0" : total
            row.append(name, separator, value)
            return row
          }),
        )
      }
      count.hidden = !publicArena
      if (publicArena) {
        const text = snapshot ? snapshot.players + " online" : "在线人数未知"
        if (count.textContent !== text) count.textContent = text
        count.title = failed ? "暂时无法获取在线人数，正在重试。" : "公开战场中的玩家坦克"
      }
      renderStandings()
      if (canPoll()) {
        if (!request && !timer) poll()
      } else cancel()
    }
    async function poll() {
      timer = 0
      if (!canPoll() || request) return
      const started = performance.now(),
        controller = new AbortController()
      request = controller
      beginMenuPing()
      const timeout = setTimeout(() => controller.abort(), 4000)
      controller.previewTimeout = timeout
      try {
        const response = await fetch(new URL("/api/infinity", location.href), {
          cache: "no-store",
          signal: controller.signal,
        })
        if (!response.ok) throw Error("不可用")
        const data = await response.json()
        if (!Number.isSafeInteger(data.players) || data.players < 0 || !Array.isArray(data.leaders))
          throw Error("服务器返回的在线数量无效")
        if (request !== controller || !canPoll()) return
        snapshot = {
          players: data.players,
          leaders: data.leaders
            .slice(0, 10)
            .filter((p) => p && typeof p.name === "string" && Number.isFinite(p.score)),
        }
        failed = false
        setMenuPing(performance.now() - started)
      } catch (_) {
        if (request === controller && canPoll()) {
          snapshot = null
          failed = true
          setMenuPing(null)
        }
      } finally {
        clearTimeout(timeout)
        if (request === controller) {
          request = null
          if (canPoll()) timer = setTimeout(poll, Math.max(0, 1000 - (performance.now() - started)))
          sync()
        }
      }
    }
    const observeDialogs = () => {
      for (const dialog of document.querySelectorAll("dialog"))
        observer.observe(dialog, { attributes: true, attributeFilter: ["open"] })
    }
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList" && record.target === document.body))
        observeDialogs()
      sync()
    })
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"], childList: true })
    for (const id of ["rulesSummary", "roster"]) observer.observe($(id), { childList: true, subtree: true })
    observeDialogs()
    const escape = (event) => {
      if (event.key === "Escape" && !panel.hidden) {
        event.preventDefault()
        event.stopPropagation()
        close()
        button.focus({ preventScroll: true })
      }
    }
    const outside = (event) => {
      if (!bar.contains(event.target) && !panel.contains(event.target)) close()
    }
    button.onclick = () => {
      panel.open = !panel.open
      panel.hidden = !panel.open
      button.setAttribute("aria-expanded", String(panel.open))
    }
    panel.ontoggle = () => {
      panel.hidden = !panel.open
      button.setAttribute("aria-expanded", String(panel.open))
      if (!panel.open && document.activeElement === $("infinityPreviewScoreboardTitle"))
        button.focus({ preventScroll: true })
    }
    document.addEventListener("visibilitychange", sync)
    document.addEventListener("change", sync)
    document.addEventListener("keydown", escape, true)
    document.addEventListener("pointerdown", outside, true)
    window.addEventListener("online", sync)
    window.addEventListener("offline", sync)
    window.leqraInfinityPreview = Object.freeze({
      sync,
      stop() {
        stopped = true
        cancel()
        close()
        observer.disconnect()
        document.removeEventListener("visibilitychange", sync)
        document.removeEventListener("change", sync)
        document.removeEventListener("keydown", escape, true)
        document.removeEventListener("pointerdown", outside, true)
        window.removeEventListener("online", sync)
        window.removeEventListener("offline", sync)
      },
    })
    sync()
  }
  function loadPresets() {
    try {
      const p = JSON.parse(localStorage.getItem("leqra.presets.v1"))
      return p?.version === 1 && Array.isArray(p.items)
        ? p.items.slice(0, 12).filter((x) => typeof x?.name === "string" && x.name.length <= 40)
        : []
    } catch (_) {
      return []
    }
  }
  function builtinPresets() {
    const human = { kind: "human", name: roomMember(localPlayerID())?.name || "Player 1", team: 1 },
      bot = (name, team, difficulty = "normal") => ({ kind: "bot", name, team, difficulty }),
      local = { kind: "local", name: savedLocalCallsign(), team: 1 }
    const ffaBots = ["Rust", "Vapor", "Ember", "Nova", "Comet", "Onyx", "Blitz"]
    return [
      {
        name: "单人练习",
        rules: { ...defaultRoomRules(), mapSize: "compact" },
        roster: [human, bot("Rust", 2, "easy")],
      },
      {
        name: "本地双人对战",
        rules: { ...defaultRoomRules(), teamMode: "ffa" },
        roster: [
          { ...human, team: 0 },
          { ...local, team: 0 },
        ],
      },
      {
        name: "4 辆坦克自由混战",
        rules: { ...defaultRoomRules(), teamMode: "ffa", mapSize: "large" },
        roster: [{ ...human, team: 0 }, ...ffaBots.slice(0, 3).map((n) => bot(n, 0))],
      },
      {
        name: "8 辆坦克自由混战",
        rules: { ...defaultRoomRules(), teamMode: "ffa", mapSize: "giant" },
        roster: [{ ...human, team: 0 }, ...ffaBots.map((n) => bot(n, 0))],
      },
      {
        name: "双人对战机器人",
        rules: { ...defaultRoomRules(), teamMode: "teams" },
        roster: [human, local, bot("Rust", 2), bot("Vapor", 2)],
      },
      {
        name: "生存",
        rules: { ...defaultRoomRules(), teamMode: "teams", mode: "survival", scoreTarget: 15, timeLimit: 75 },
        roster: [human, bot("Ember", 1, "hard")],
      },
      {
        name: "夺旗",
        rules: { ...defaultRoomRules(), teamMode: "teams", mode: "ctf", scoreTarget: 3, timeLimit: 180 },
        roster: [human, bot("Ember", 1), bot("Rust", 2), bot("Vapor", 2)],
      },
      {
        name: "占点",
        rules: { ...defaultRoomRules(), mode: "koth", teamMode: "ffa", scoreTarget: 30, timeLimit: 180 },
        roster: [{ ...human, team: 0 }, bot("Rust", 0), bot("Vapor", 0), bot("Ember", 0)],
      },
    ]
  }
  function validatePreset(p) {
    const rules = validateRoomRules(p.rules)
    if (!Array.isArray(p.roster) || p.roster.length < 1 || p.roster.length > roomCapacity(rules))
      throw Error(survivalMode(rules) ? "生存预设支持 1–4 辆小队坦克。" : "预设阵容无效。")
    let local = 0
    const roster = p.roster.map((s, i) => {
      if (
        (i === 0 ? s.kind !== "human" : !["bot", "local"].includes(s.kind)) ||
        !Number.isInteger(s.team) ||
        s.team < 0 ||
        s.team > 4 ||
        !cleanPilotName(s.name) ||
        (s.kind === "bot" && !["godlike", "god"].includes(s.difficulty) && !Object.prototype.hasOwnProperty.call(DIFFICULTY, s.difficulty))
      )
        throw Error("预设参与者无效。")
      if (s.kind === "local") local++
      if (s.colorIndex != null && (!Number.isInteger(s.colorIndex) || s.colorIndex < -1 || s.colorIndex > 7))
        throw Error("坦克颜色无效。")
      return {
        kind: s.kind,
        name: cleanPilotName(s.name),
        colorIndex: rules.teamMode === "ffa" ? (s.colorIndex ?? -1) : undefined,
        team: rules.teamMode === "ffa" ? 0 : s.team,
        ...(s.kind === "bot" ? { difficulty: ["godlike", "god"].includes(s.difficulty) ? "hard" : s.difficulty } : {}),
      }
    })
    if (local > 1) throw Error("仅支持添加一名本地副驾驶。")
    normalizeRoomTeams(roster, rules)
    return { rules, roster }
  }
  function snapshotPreset() {
    const r = roomData(),
      me = roomMember(localPlayerID(), r)
    const ffa = currentRules().teamMode === "ffa"
    return {
      rules: validateRoomRules(currentRules()),
      roster: [
        { name: me.name, kind: "human", team: me.team, ...(ffa ? { colorIndex: me.colorIndex ?? -1 } : {}) },
        ...orderedRoster(r.players)
          .filter((p) => (p.kind === "bot" && !p.script) || (p.kind === "local" && p.owner === me.id))
          .map(({ name, kind, team, difficulty, colorIndex }) => ({
            name,
            kind,
            team,
            difficulty,
            ...(ffa ? { colorIndex: colorIndex ?? -1 } : {}),
          })),
      ],
    }
  }
  function canLoadPreset() {
    return (
      roomModeEditable() &&
      !roomData()?.spectators?.length &&
      (mode !== "online" ||
        !roomData().players.some((p) => p.id !== online.id && p.kind !== "bot" && p.kind !== "local"))
    )
  }
  function roomPresetAvailable(preset) {
    return (
      !!preset &&
      (EXTRA_GAME_MODES_ENABLED || (preset.rules?.mode === "elimination" && !preset.rules.infinity))
    )
  }
  function renderPresets() {
    const select = $("presetSelect")
    const chosen = select.value
    select.replaceChildren()
    const builtins = builtinPresets()
    for (const [group, items, prefix] of [
      ["快速设置", builtins, "builtin"],
      ["已保存在本设备", savedPresets, "saved"],
    ]) {
      const opt = document.createElement("optgroup")
      opt.label = group
      items.forEach((p, i) => {
        if (!roomPresetAvailable(p)) return
        const o = document.createElement("option")
        o.value = prefix + ":" + i
        o.textContent = p.name
        opt.append(o)
      })
      if (opt.children.length) select.append(opt)
    }
    if ([...select.options].some((o) => o.value === chosen)) select.value = chosen
    $("loadPresetBtn").disabled = !canLoadPreset()
    $("savePresetBtn").disabled = !isRoomHost()
    $("deletePresetBtn").disabled = !select.value.startsWith("saved:")
    featureNotice(
      "presetsNotice",
      canLoadPreset()
        ? "预设会保存名称、本地席位、机器人、队伍和规则。联机访客和账号凭据不会保存。"
        : "仅当房间里没有远程玩家、观战者或正在重连的成员时，房主才可加载预设。加载预设不会顶替他人的席位。",
    )
  }
  function applyLocalPreset(p) {
    const valid = validatePreset(p),
      exitingInfinity = !!localRoom.rules?.infinity && !valid.rules.infinity,
      mapChanged = mapSetupChanged(localRoom.rules, valid.rules)
    localRoom.self = 0
    localRoom.nextViewer = MAX_TANKS
    localRoom.rules = valid.rules
    roundClock = valid.rules.timeLimit
    round = 1
    localRoom.players = valid.roster.map((seat, id) => ({
      ...seat,
      id,
      member: ++localRoom.nextMember,
      owner: 0,
    }))
    selectLocalInfinity(!!valid.rules.infinity)
    if (exitingInfinity) ensureDefaultLocalBots()
    persistLocalRoomRules(valid.rules)
    rememberCallsign(localRoom.players[0].name)
    const p2 = localRoom.players.find((p) => p.kind === "local")
    if (p2) rememberLocalCallsign(p2.name)
    phase = "menu"
    gameStarted = false
    online.menu = false
    scores = Array(MAX_TANKS).fill(0)
    clearInput()
    resetPreviewIfLobby({ regenerateMaze: mapChanged, resetPickups: true })
    setScreen("room")
    renderOnlineRoom()
  }
  function selectedPreset() {
    const [type, index] = $("presetSelect").value.split(":")
    const preset = (type === "builtin" ? builtinPresets() : savedPresets)[Number(index)]
    if (!roomPresetAvailable(preset)) throw Error("请选择可用的房间预设。")
    return preset
  }
  function applySelectedPreset() {
    try {
      if (!canLoadPreset()) throw Error("房间有观战者、联机访客或正在对战时，无法加载预设。")
      const p = validatePreset(selectedPreset())
      for (const player of p.roster)
        if (player.kind !== "bot") player.name = platformName(player.kind === "local" ? 1 : 0)
      const apply = (proof) => {
        if (mode === "online") sendRoomSetupRequest("preset", { ...p, ...proof })
        else {
          applyLocalPreset(p)
          closeFeature($("presetsDialog"))
        }
      }
      if (p.roster.some((player) => player.kind === "local"))
        authorizedRoomAction(true, mode === "online", apply)
      else apply({})
    } catch (e) {
      featureNotice("presetsNotice", e.message, true)
    }
  }
  async function saveCurrentPreset() {
    try {
      if (!isRoomHost()) throw Error("只有房主可以保存房间设置。")
      const name = $("presetName").value.trim().slice(0, 40)
      if (!name) throw Error("请为此预设命名。")
      const source = snapshotPreset(),
        preset = { ...validatePreset(source), name },
        original = savedPresets,
        index = original.findIndex((p) => p.name === name)
      if (index >= 0) {
        const scope = captureActionScope(),
          item = original[index],
          sourceKey = JSON.stringify(source),
          stored = localStorage.getItem("leqra.presets.v1")
        const isCurrent = () =>
          scope() &&
          isRoomHost() &&
          savedPresets === original &&
          savedPresets[index] === item &&
          $("presetName").value.trim().slice(0, 40) === name &&
          JSON.stringify(snapshotPreset()) === sourceKey &&
          localStorage.getItem("leqra.presets.v1") === stored
        if (
          !(await confirmGameAction({
            title: "替换已保存的预设？",
            message: "用当前房间设置替换「" + name + "」？",
            accept: "替换预设",
            isCurrent,
          })) ||
          !isCurrent()
        )
          return
      } else if (original.length >= 12) throw Error("最多保存 12 个预设，请先删除一个预设。")
      const next = original.slice()
      if (index >= 0) next[index] = preset
      else next.push(preset)
      localStorage.setItem("leqra.presets.v1", JSON.stringify({ version: 1, items: next }))
      savedPresets = next
      renderPresets()
      $("presetSelect").value = "saved:" + (index >= 0 ? index : next.length - 1)
      $("deletePresetBtn").disabled = false
      featureNotice("presetsNotice", "预设已保存在本设备，联机访客未写入预设。")
    } catch (e) {
      featureNotice("presetsNotice", e.message || "浏览器存储不可用。", true)
    }
  }
  async function deleteSelectedPreset() {
    const selection = $("presetSelect").value,
      [kind, n] = selection.split(":")
    if (kind !== "saved") return
    const original = savedPresets,
      item = original[+n]
    if (!item) return
    try {
      const scope = captureActionScope(),
        stored = localStorage.getItem("leqra.presets.v1")
      const isCurrent = () =>
        scope() &&
        savedPresets === original &&
        savedPresets[+n] === item &&
        $("presetSelect").value === selection &&
        localStorage.getItem("leqra.presets.v1") === stored
      if (
        !(await confirmGameAction({
          title: "删除已保存的预设？",
          message: "从本设备删除「" + item.name + "」？",
          accept: "删除预设",
          isCurrent,
        })) ||
        !isCurrent()
      )
        return
      const next = original.filter((_, i) => i !== +n)
      localStorage.setItem("leqra.presets.v1", JSON.stringify({ version: 1, items: next }))
      savedPresets = next
      renderPresets()
    } catch (_) {
      featureNotice("presetsNotice", "浏览器存储不可用，无法保存删除结果。", true)
    }
  }

  // Survival enemies are temporary tank bodies in unused 0..7 seats, never room
  // members. This keeps spectator IDs, local controls and match reports distinct.
  function survivalBossName(wave) {
    return (wave < 10 ? "普通" : "凶猛") + "首领"
  }
  function survivalWavePlan(wave, slots = 4, rules = currentRules()) {
    const boss = wave % 5 === 0,
      count = Math.min(slots, 4, 2 + Math.floor((wave - 1) / 2))
    // Introduce each stronger tier as a boss before its first regular wave.
    const difficulty = wave <= 5 ? "easy" : wave <= 10 ? "normal" : "hard",
      bossDifficulty = wave < 10 ? "normal" : "hard",
      bossName = survivalBossName(wave)
    const strength = Math.min(3, Math.max(1, Math.floor(wave / 5))),
      choices = ["homing", "cannon", "laser"],
      index = (Math.floor(wave / 5) - 1 + 3) % 3,
      gear = boss && rules.pickupRate !== "off"
    return {
      count,
      boss,
      difficulty,
      bossDifficulty,
      bossName,
      shieldCharges: gear && rules.weapons.includes("shield") ? strength : 0,
      speedStacks: gear && strength >= 2 && rules.weapons.includes("speed") ? 1 : 0,
      weapon:
        rules.pickupRate === "off"
          ? null
          : [0, 1, 2].map((n) => choices[(index + n) % 3]).find((w) => rules.weapons.includes(w)) || null,
    }
  }
  // Derive the preview from the spawn plan and authoritative room rules. No gear
  // is rolled at spawn, so online and offline previews need no extra wire state.
  function survivalBossPreview(state = survivalState(), rules = currentRules()) {
    if (rules.mode !== "survival" || state?.status !== "break" || state.wave + 1 > state.waveTarget)
      return null
    const wave = state.wave + 1,
      plan = survivalWavePlan(wave, 4, rules)
    if (!plan.boss) return null
    const equipment = []
    if (plan.shieldCharges) equipment.push(plan.shieldCharges + " 层护盾")
    if (plan.speedStacks) equipment.push("高速")
    equipment.push({ homing: "追踪导弹", cannon: "加农炮", laser: "激光" }[plan.weapon] || "普通炮弹")
    return { wave, name: plan.bossName, difficulty: plan.bossDifficulty, equipment: equipment.join(", ") }
  }
  function survivalSpawnPoint() {
    let best = -Infinity,
      point = center(0)
    for (let cell = 0; cell < grid.length; cell++) {
      const p = center(cell)
      let clearance = Infinity
      for (const t of tanks) if (t.alive) clearance = Math.min(clearance, distance(p, t) - t.r)
      if (clearance > best) {
        best = clearance
        point = p
      }
    }
    return point
  }
  function initLocalSurvival() {
    localSurvivalCheckpoint = null
    localObjectives = {
      mode: "survival",
      flags: [],
      survival: {
        wave: 0,
        wavesCleared: 0,
        waveTarget: currentRules().scoreTarget,
        enemiesRemaining: 0,
        boss: false,
        breakTime: 0,
        status: "wave",
      },
    }
    startLocalSurvivalWave()
  }
  function grantLocalSurvivalSquadShields() {
    // The starting bonus also applies with pickups disabled; stronger shields stay intact.
    for (const t of tanks)
      if (
        t.alive &&
        !t.survivalEnemy &&
        shieldCount(t) === 0 &&
        localRoom.players.some((p) => p.id === t.id && !p.spectating && p.connected !== false)
      )
        grantPower(t, "shield")
  }
  function startLocalSurvivalWave(restart = false) {
    const state = localObjectives?.survival
    if (!state) return
    const priorSerial = Math.max(0, ...tanks.map((t) => t.spawnSerial || 0)),
      members = localRoom.players.filter((p) => !p.spectating && p.connected !== false)
    if (state.wave > 0) localRoom.countdownSerial = (localRoom.countdownSerial || 0) + 1
    if (state.wave > 0 && !restart) {
      makeMaze()
      particles = []
      rings = []
      shake = 0
      phase = "countdown"
      phaseTime = 3
      roundWinner = -1
    }
    tanks = tanks.filter((t) => !t.survivalEnemy && members.some((p) => p.id === t.id))
    bullets = []
    traces = []
    clearInput()
    goUntil = 0
    if (state.wave > 0) {
      for (const t of tanks) t.alive = false
      for (const t of tanks) respawnLocalTank(t)
      pickups = []
      spawnClock = pickupInterval()[0]
    }
    if (!restart) state.wave++
    round = state.wave
    roundClock = currentRules().timeLimit
    state.status = "wave"
    state.breakTime = 0
    globalThis.bojiRounds?.beginFixed(tanks)
    const spawnSerial = Math.max(state.wave * 100 + 1, priorSerial + 1)
    const free = Array.from({ length: MAX_TANKS }, (_, id) => id).filter(
      (id) => !tanks.some((t) => t.id === id),
    )
    const plan = survivalWavePlan(state.wave, free.length)
    state.enemiesRemaining = plan.count
    state.boss = plan.boss
    if (plan.boss) grantLocalSurvivalSquadShields()
    for (let n = 0; n < plan.count; n++) {
      const boss = plan.boss && n === 0,
        p = survivalSpawnPoint(),
        t = newTank(free[n], cellAt(p.x, p.y))
      Object.assign(t, {
        name: boss ? plan.bossName : "波次 " + state.wave + " 机器人 " + (n + 1),
        human: false,
        team: 2,
        color: teamColor(t.id, 2),
        difficulty: boss ? plan.bossDifficulty : plan.difficulty,
        survivalEnemy: true,
        survivalBoss: boss,
        spawnSerial,
        invulnerable: 1.2,
      })
      tanks.push(t)
      scores[t.id] = 0
      if (boss) {
        for (let i = 0; i < plan.shieldCharges; i++) grantPower(t, "shield")
        for (let i = 0; i < plan.speedStacks; i++) grantPower(t, "speed")
        if (plan.weapon) grantPower(t, plan.weapon)
      }
    }
    addLog("波次 " + state.wave + ", " + plan.count + " enemies" + (plan.boss ? ", " + plan.bossName : ""))
    if (state.wave > 1)
      toast(
        plan.boss
          ? "首领波次 " + state.wave + ", " + plan.bossName + " 来袭"
          : "波次 " + state.wave + "，准备",
        2.5,
      )
    if (!restart) captureLocalSurvivalCheckpoint()
  }
  function captureLocalSurvivalCheckpoint() {
    const stats = localMatchStats
    if (!stats) return
    // Keep participant identities, not disposable seat IDs, with each completed-wave total.
    localSurvivalCheckpoint = {
      objectives: localObjectives,
      wave: localObjectives.survival.wave,
      wavesCleared: localObjectives.survival.wavesCleared,
      duration: stats.duration,
      limited: stats.limited,
      rows: stats.rows.map((row) => ({ ...row })),
    }
  }
  function canRestartSurvivalWave() {
    if (!["room", "online"].includes(mode) || !survivalMode()) return false
    const state = survivalState(),
      stage = phase === "paused" ? pausedFrom : phase,
      r = roomData()
    if (
      !state ||
      state.wave < 1 ||
      !(
        (state.status === "wave" && ["playing", "countdown"].includes(stage)) ||
        (state.status === "lost" && phase === "matchOver")
      )
    )
      return false
    if (!r?.players?.some((p) => !p.spectating && p.connected !== false)) return false
    if (mode === "online")
      return (
        online.connected &&
        r.host === localPlayerID() &&
        r.canRestartWave === true &&
        !r.matchmaking &&
        !r.awayMatch &&
        !r.queue
      )
    return (
      localSurvivalCheckpoint?.objectives === localObjectives && localSurvivalCheckpoint.wave === state.wave
    )
  }
  function syncRestartWaveActions() {
    const available = canRestartSurvivalWave(),
      pending = !!online.restartWavePending
    if (pending && $("victoryAgainBtn")) $("victoryAgainBtn").disabled = true
    for (const [id, result] of [
      ["restartWaveBtn", false],
      ["victoryRestartWaveBtn", true],
    ]) {
      const button = $(id)
      if (!button) continue
      const hidden = !available || (result ? phase !== "matchOver" : phase === "matchOver"),
        text = pending ? "RESTARTING…" : result ? "重开本波" : "重开本波"
      if (button.hidden !== hidden) button.hidden = hidden
      if (button.disabled !== pending) button.disabled = pending
      if (button.textContent !== text) button.textContent = text
    }
  }
  function clearRestartWavePending(message = "") {
    const pending = online.restartWavePending
    if (pending) clearTimeout(pending.timer)
    online.restartWavePending = null
    syncResultActions()
    if (message) toast(message, 3)
  }
  function restartLocalSurvivalWave() {
    if (mode !== "room" || !canRestartSurvivalWave()) return false
    const checkpoint = localSurvivalCheckpoint
    localObjectives.survival.wavesCleared = checkpoint.wavesCleared
    localMatchReport = null
    localMatchResult = null
    localMatchStats = {
      rows: checkpoint.rows.map((row) => ({ ...row })),
      members: new Map(),
      duration: checkpoint.duration,
      limited: checkpoint.limited,
    }
    for (const row of localMatchStats.rows)
      localMatchStats.members.set(row.participant || "legacy:" + row.seat, row)
    // Use the current available squad after departures, preserving earlier
    // participants' counters and never crediting another participant's seat.
    const previous = new Map(tanks.filter((t) => !t.survivalEnemy).map((t) => [t.id, t]))
    tanks = localRoom.players
      .filter((p) => !p.spectating && p.connected !== false)
      .map((p) => {
        const t = previous.get(p.id) || newTank(p.id, spawnCells()[p.id])
        bindLocalTankStats(t)
        return t
      })
    scores.fill(0)
    for (const t of tanks) scores[t.id] = localObjectives.survival.wavesCleared
    particles = []
    rings = []
    traces = []
    bullets = []
    pickups = []
    shake = 0
    toastTime = 0
    goUntil = 0
    roundWinner = -1
    online.menu = false
    clearInput()
    closeVictory()
    phase = "countdown"
    pausedFrom = "countdown"
    phaseTime = 3
    gameStarted = true
    startLocalSurvivalWave(true)
    setScreen(null)
    $("toast").hidden = true
    toastTime = 0
    initAudio()
    lastFrame = performance.now()
    accumulator = 0
    updateHUD(true)
    canvas.focus({ preventScroll: true })
    return true
  }
  async function requestRestartSurvivalWave() {
    if (!canRestartSurvivalWave() || online.restartWavePending) return
    if (mode === "room") {
      restartLocalSurvivalWave()
      return
    }
    const scope = captureActionScope(),
      wave = survivalState().wave,
      status = survivalState().status
    const isCurrent = () =>
      scope() &&
      canRestartSurvivalWave() &&
      !online.restartWavePending &&
      survivalState().wave === wave &&
      survivalState().status === status
    if (
      phase !== "matchOver" &&
      (!(await confirmGameAction({
        title: "重开本波 " + wave + "?",
        message: "为整个小队重开本波？此前已完成的波次会保留，本波的击毁、阵亡和时间记录将重置。",
        accept: "重开本波",
        isCurrent,
      })) ||
        !isCurrent())
    )
      return
    if (!isCurrent()) return
    const pending = { generation: online.generation, wave, timer: 0 }
    online.restartWavePending = pending
    syncRestartWaveActions()
    clearInput()
    sendOnlineInput(true)
    if (!sendOnline({ type: "restart_wave", generation: pending.generation, wave })) {
      clearRestartWavePending("连接不可用，请重连后重试。")
      return
    }
    pending.timer = setTimeout(() => {
      if (online.restartWavePending === pending)
        clearRestartWavePending("未收到重开确认，请检查当前波次后重试。")
    }, 8000)
  }
  function prepareLocalSurvivalBreak() {
    const state = localObjectives.survival
    state.status = "break"
    state.breakTime = ROUND_END_SECONDS
    state.boss = false
    bullets = []
    traces = []
    clearInput()
    goUntil = 0
    // Keep the completed field and defeated lineup intact until the next wave replaces them.
    addLog("波次 " + state.wave + " 已击退，小队将在 " + ROUND_END_SECONDS + " seconds.")
  }
  function endLocalSurvival(won) {
    const state = localObjectives?.survival
    if (!state || phase !== "playing" || ["won", "lost"].includes(state.status)) return
    if (!won && state.status === "wave" && typeof window !== "undefined" && window.bojiRounds)
      recordLocalRound("survival", -1, "loss")
    state.status = won ? "won" : "lost"
    state.breakTime = 0
    bullets = []
    traces = []
    clearInput()
    const winner = won ? (tanks.find((t) => !t.survivalEnemy)?.id ?? -1) : -1
    addLog(survivalResultText(state))
    finishMatch(winner)
  }
  function stepLocalSurvival(dt) {
    const state = localObjectives?.survival
    if (!state || phase !== "playing") return
    const members = localRoom.players.filter((p) => !p.spectating && p.connected !== false),
      squad = tanks.filter((t) => !t.survivalEnemy && members.some((p) => p.id === t.id))
    // Bots can carry a run without human pilots, but empty squads cannot advance.
    if (!members.length) {
      endLocalSurvival(false)
      return
    }
    if (state.status === "break") {
      state.breakTime = Math.max(0, state.breakTime - dt)
      if (state.breakTime <= 1e-9) startLocalSurvivalWave()
      return
    }
    if (!squad.some((t) => t.alive)) {
      endLocalSurvival(false)
      return
    }
    state.enemiesRemaining = tanks.reduce((n, t) => n + (t.survivalEnemy && t.alive ? 1 : 0), 0)
    state.boss = tanks.some((t) => t.survivalBoss && t.alive)
    // Clearing on the final simulation tick is a clear; a wiped squad loses even
    // if its final grenade simultaneously destroys the last enemy.
    if (state.enemiesRemaining === 0) {
      if (typeof window !== "undefined" && window.bojiRounds) recordLocalRound("survival", -1, "win")
      state.wavesCleared++
      for (const t of squad) scores[t.id] = state.wavesCleared
      if (state.wavesCleared >= state.waveTarget) endLocalSurvival(true)
      else prepareLocalSurvivalBreak()
    } else if (roundClock <= 0) endLocalSurvival(false)
  }
  function survivalResultState() {
    return (
      (phase === "matchOver"
        ? mode === "online"
          ? online.snapshots.at(-1)?.matchStats?.survival
          : localMatchReport?.survival
        : null) || survivalState()
    )
  }
  function survivalResultText(state = survivalResultState()) {
    const cleared = state?.wavesCleared || 0,
      target = state?.waveTarget || currentRules().scoreTarget
    return state?.status === "won"
      ? "已击退全部 " + target + " 波敌人，小队生存成功！"
      : cleared + " / " + target + " 波已完成，挑战结束于第 " + (state?.wave || 1) + " 波。"
  }

  // Local objective simulation mirrors the authoritative Go rules. Network clients
  // only render the objective state sent by the server; they never award points.
  function initObjectives() {
    localObjectives = null
    if (!objectiveMode() && !survivalMode()) return
    if (survivalMode()) {
      initLocalSurvival()
      return
    }
    const p = center(Math.floor(rows / 2) * cols + Math.floor(cols / 2))
    localObjectives = {
      mode: currentRules().mode,
      flags: [],
      hillX: p.x,
      hillY: p.y,
      radius: 32,
      owner: 0,
      contested: false,
      hold: 0,
    }
    if (localObjectives.mode === "ctf") {
      const teams = [...new Set(tanks.map((t) => t.team).filter((t) => t > 0))].sort((a, b) => a - b)
      localObjectives.flags = teams.slice(0, 2).map((team, i) => {
        const x = i ? W - CELL * 1.5 : CELL * 1.5,
          y = i ? CELL * 1.5 : H - CELL * 1.5
        return { team, homeX: x, homeY: y, x, y, carrier: -1, home: true, returnIn: 0 }
      })
      for (const t of tanks) if (t.alive) respawnLocalTank(t)
    }
  }
  function objectiveState() {
    return mode === "online" ? online.snapshots.at(-1)?.objectives : localObjectives
  }
  function resetLocalFlag(f) {
    Object.assign(f, { x: f.homeX, y: f.homeY, carrier: -1, home: true, returnIn: 0 })
  }
  function dropLocalFlags(id) {
    if (!localObjectives) return
    for (const f of localObjectives.flags) {
      if (f.carrier !== id) continue
      const t = tanks.find((t) => t.id === id),
        position = { x: t?.x ?? f.x, y: t?.y ?? f.y, r: RADIUS }
      finishGhost(position)
      Object.assign(f, { x: position.x, y: position.y, carrier: -1, home: false, returnIn: 12 })
      addLog("旗帜已掉落，触碰使其归位")
    }
  }
  function flagSafeSpawn(t, cell, p) {
    return (
      !localObjectives ||
      localObjectives.mode !== "ctf" ||
      localObjectives.flags.every(
        (f) => f.team !== t.team || (cell !== cellAt(f.homeX, f.homeY) && distance(p, f) >= t.r + 32),
      )
    )
  }
  function respawnLocalTank(t) {
    const home = localObjectives?.flags.find((f) => f.team === t.team),
      corners = spawnCells(),
      base = home ? cellAt(home.homeX, home.homeY) : corners[t.id % MAX_TANKS]
    const q = [base],
      seen = new Set(q)
    let best = -Infinity,
      point = null
    for (let k = 0; k < q.length; k++) {
      const cell = q[k]
      for (const n of grid[cell]?.neighbors || [])
        if (!seen.has(n)) {
          seen.add(n)
          q.push(n)
        }
      const p = center(cell)
      if (!flagSafeSpawn(t, cell, p)) continue
      let clearance = 500
      for (const o of tanks)
        if (o.id !== t.id && o.alive) clearance = Math.min(clearance, distance(p, o) - o.r - t.r)
      for (const b of bullets) if (!b.dead) clearance = Math.min(clearance, distance(p, b) - 50)
      if (clearance > best) {
        best = clearance
        point = p
      }
      if (clearance > 70) break
    }
    if (!point) {
      for (let cell = 0; cell < cols * rows; cell++) {
        const p = center(cell)
        if (flagSafeSpawn(t, cell, p)) {
          point = p
          break
        }
      }
    }
    if (!point) {
      t.alive = false
      t.respawnTime = 0.1
      return
    }
    const fresh = newTank(t.id, base),
      serial = (t.spawnSerial || 0) + 1,
      ammoEpoch = Net.ammoEpoch(t)
    Object.assign(t, fresh, point, {
      ammoEpoch,
      spawnSerial: serial,
      invulnerable: 1.2,
      respawnTime: 0,
      killedBy: "",
      killedByColor: "",
      cooldownTotal: 0,
      fireBlocked: false,
      detonationHeld: false,
    })
    Net.refillAmmo(t)
    firePresses.delete(t.id)
    if (t.id === (hardwareUsesP2() ? secondaryID() : localPlayerID())) mouseAim.firePressed = false
    addRing(t.x, t.y, t.color, 38)
  }
  function respawnLocalPlayers(dt) {
    if (!localObjectives || suddenDeath()) return
    for (const t of tanks) {
      if (t.alive) continue
      t.respawnTime = Math.max(0, (t.respawnTime || 0) - dt)
      if (t.respawnTime <= 0) respawnLocalTank(t)
    }
  }
  function endLocalObjective(winner) {
    if (phase !== "playing") return
    if (typeof window !== "undefined" && window.bojiRounds) recordLocalRound(currentRules().mode, winner)
    bullets = []
    finishMatch(winner)
  }
  function addObjectivePoint(t) {
    if (suddenDeath() || phase !== "playing" || !tanks.includes(t)) return
    scores[t.id] =
      Math.max(
        scores[t.id] || 0,
        ...tanks.filter((o) => teamKey(o) === teamKey(t)).map((o) => scores[o.id] || 0),
      ) + 1
    if (t.team > 0) for (const o of tanks) if (o.team === t.team) scores[o.id] = scores[t.id]
    if (scores[t.id] >= currentRules().scoreTarget) endLocalObjective(t.id)
  }
  function objectiveLeader() {
    const groups = new Map()
    for (const t of tanks) if (!groups.has(teamKey(t))) groups.set(teamKey(t), t)
    let top = -1,
      winner = -1,
      tie = false
    for (const t of groups.values()) {
      const s = scores[t.id]
      if (s > top) {
        top = s
        winner = t.id
        tie = false
      } else if (s === top) tie = true
    }
    return tie ? -1 : winner
  }
  function stepLocalObjectives(dt) {
    const o = localObjectives
    if (!o || phase !== "playing") return
    if (o.suddenDeath) {
      stepLocalSuddenDeath()
      return
    }
    for (const f of o.flags) {
      if (f.carrier >= 0) {
        const t = tanks.find((t) => t.id === f.carrier)
        if (!t?.alive) dropLocalFlags(f.carrier)
        else {
          f.x = t.x
          f.y = t.y
        }
      }
      if (!f.home && f.carrier < 0) {
        f.returnIn -= dt
        if (f.returnIn <= 0) resetLocalFlag(f)
      }
    }
    const touching = (t, f) => distance(t, f) < t.r + 14 && !rayWalls(t.x, t.y, f.x - t.x, f.y - t.y, 0)
    if (o.mode === "ctf") {
      for (const t of tanks)
        if (t.alive && t.invulnerable <= 0)
          for (const f of o.flags)
            if (f.team === t.team && !f.home && f.carrier < 0 && touching(t, f)) {
              recordLocalObjective(t, "flagReturns")
              resetLocalFlag(f)
              addLog(t.name + " 已让己方旗帜归位。")
            }
      for (const t of tanks) {
        if (!t.alive || t.invulnerable > 0) continue
        const own = o.flags.find((f) => f.team === t.team)
        if (!own) continue
        let carried = o.flags.find((f) => f.carrier === t.id)
        if (!carried) {
          const enemy = o.flags.find((f) => f.team !== t.team && f.carrier < 0 && touching(t, f))
          if (enemy) {
            Object.assign(enemy, { carrier: t.id, home: false, returnIn: 0, x: t.x, y: t.y })
            carried = enemy
            addLog(t.name + " 夺取了敌方旗帜。")
          }
        }
        if (
          carried &&
          own.home &&
          distance(t, { x: own.homeX, y: own.homeY }) < t.r + 17 &&
          !rayWalls(t.x, t.y, own.homeX - t.x, own.homeY - t.y, 0)
        ) {
          recordLocalObjective(t, "captures")
          resetLocalFlag(carried)
          addObjectivePoint(t)
          pickupSound()
          toast(teamName(t.team) + " 夺旗成功，+1", 2)
          if (phase !== "playing") return
        }
      }
    } else if (o.mode === "koth") {
      let side = 0,
        owner = null,
        sideCount = 0
      for (const t of tanks)
        if (
          t.alive &&
          t.invulnerable <= 0 &&
          Math.hypot(t.x - o.hillX, t.y - o.hillY) <= o.radius &&
          !rayWalls(o.hillX, o.hillY, t.x - o.hillX, t.y - o.hillY, 0)
        ) {
          const key = t.team > 0 ? t.team : -t.id - 1
          if (!sideCount) {
            side = key
            owner = t
            sideCount = 1
          } else if (key !== side) {
            sideCount = 2
            break
          }
        }
      o.contested = sideCount > 1
      if (sideCount !== 1) {
        o.owner = 0
        o.hold = 0
      } else {
        for (const pilot of tanks)
          if (
            pilot.alive &&
            pilot.invulnerable <= 0 &&
            (pilot.team > 0 ? pilot.team : -pilot.id - 1) === side &&
            Math.hypot(pilot.x - o.hillX, pilot.y - o.hillY) <= o.radius &&
            !rayWalls(o.hillX, o.hillY, pilot.x - o.hillX, pilot.y - o.hillY, 0)
          )
            recordLocalObjective(pilot, "hillSeconds", dt)
        if (o.owner !== side) o.hold = 0
        o.owner = side
        o.hold += dt
        while (o.hold >= 1 - 1e-9) {
          o.hold = Math.max(0, o.hold - 1)
          addObjectivePoint(owner)
          if (phase !== "playing") return
        }
      }
    }
    if (roundClock <= 0) {
      const leader = objectiveLeader()
      if (leader >= 0) endLocalObjective(leader)
      else beginLocalSuddenDeath()
      return
    }
    const last = tanks.at(-1),
      side = last && teamKey(last)
    if (tanks.every((t) => teamKey(t) === side)) endLocalObjective(last?.id ?? -1)
  }
  // Bounded cover search keeps the base and carrier approach free. Cache the
  // result briefly so defenders commit to leaving instead of changing sides.
  function ctfCoverGoal(t, home, carrier) {
    const a = t.ai,
      carrierCell = cellAt(carrier.x, carrier.y)
    if (a.ctfCoverClock > 0 && a.ctfCarrier === carrier.id && a.ctfCarrierCell === carrierCell)
      return a.ctfCover
    const homePoint = { x: home.homeX, y: home.homeY },
      homeCell = cellAt(home.homeX, home.homeY),
      cells = [homeCell],
      depth = [0]
    for (let i = 0; i < cells.length; i++) {
      if (depth[i] === 2) continue
      for (const next of grid[cells[i]].neighbors)
        if (!cells.includes(next)) {
          cells.push(next)
          depth.push(depth[i] + 1)
        }
    }
    const vx = carrier.x - home.homeX,
      vy = carrier.y - home.homeY,
      length2 = vx * vx + vy * vy
    let best = Infinity,
      point = { x: t.x, y: t.y }
    const consider = (p) => {
      if (
        p.x < WALL / 2 + t.r ||
        p.y < WALL / 2 + t.r ||
        p.x > W - WALL / 2 - t.r ||
        p.y > H - WALL / 2 - t.r
      )
        return
      const c = center(cellAt(p.x, p.y))
      if (rayWalls(c.x, c.y, p.x - c.x, p.y - c.y, t.r + 1)) return
      const f = length2 > 1 ? clamp(((p.x - home.homeX) * vx + (p.y - home.homeY) * vy) / length2, 0, 1) : 0,
        clearance = Math.hypot(p.x - home.homeX - f * vx, p.y - home.homeY - f * vy)
      let cost =
        distance(p, t) * 0.25 +
        distance(p, homePoint) * 0.35 +
        Math.max(0, t.r + carrier.r + 10 - clearance) * 12
      if (distance(p, homePoint) < CELL * 0.6 && (p.x - home.homeX) * vx + (p.y - home.homeY) * vy > 0)
        cost += 300
      for (const ally of tanks) {
        if (!ally.alive || ally.id === t.id || ally.id === carrier.id || ally.team !== t.team) continue
        const place =
          !ally.human && ally.ai?.ctfCoverClock > 0 && ally.ai.ctfCarrier === carrier.id
            ? ally.ai.ctfCover
            : ally
        cost += Math.max(0, t.r + ally.r + 6 - distance(p, place)) * 6
      }
      if (cost < best) {
        best = cost
        point = p
      }
    }
    for (let i = 1; i < cells.length; i++) consider(center(cells[i]))
    const offset = CELL / 2 - WALL / 2 - t.r - 2
    for (const dx of [-offset, offset])
      for (const dy of [-offset, offset]) consider({ x: home.homeX + dx, y: home.homeY + dy })
    a.ctfCoverClock = 0.4
    a.ctfCarrier = carrier.id
    a.ctfCarrierCell = carrierCell
    a.ctfCover = { ...point, urgent: true, yield: true }
    return a.ctfCover
  }
  function objectiveGoal(t) {
    const o = localObjectives
    if (!o || o.suddenDeath) return null
    if (o.mode === "koth") return { x: o.hillX, y: o.hillY }
    const own = o.flags.find((f) => f.team === t.team),
      enemy = o.flags.find((f) => f.team !== t.team),
      carried = o.flags.find((f) => f.carrier === t.id)
    if (!own || !enemy) return null
    if (!own.home && (carried || t.id % 2 === 0)) return own
    if (carried) return { x: own.homeX, y: own.homeY }
    if (enemy.carrier >= 0) {
      const c = tanks.find((t) => t.id === enemy.carrier)
      if (c?.alive && c.team === t.team) return !own.home ? own : ctfCoverGoal(t, own, c)
    }
    return enemy
  }
  function objectiveRoute(t, point) {
    const a = t.ai,
      goal = cellAt(point.x, point.y)
    if (a.goal !== goal || a.pathClock <= 0) {
      a.goal = goal
      a.pathClock = 0.45
      a.path = bfs(cellAt(t.x, t.y), goal, a)
    }
    const v = routeControl(t, { ...point, r: RADIUS }, true)
    if (distance(t, point) < 10) v.drive = 0
    return v
  }
  function shortTeamName(team) {
    const s = Array.from(teamName(team))
    return s.length > 14 ? s.slice(0, 13).join("") + "…" : s.join("")
  }
  function drawObjectives() {
    const o = objectiveState()
    if (
      !o ||
      !objectiveMode() ||
      o.suddenDeath ||
      ["menu", "onlineLobby"].includes(phase) ||
      (phase === "matchOver" && !pendingMatchPresentation)
    )
      return
    ctx.save()
    ctx.font = "bold " + Math.max(10, 10 / scale) + "px ui-monospace,monospace"
    ctx.textAlign = "center"
    if (o.mode === "koth") {
      const owner =
        o.owner > 0
          ? teamColor(0, o.owner)
          : o.owner < 0
            ? tanks.find((t) => t.id === -o.owner - 1)?.color || COLORS[-o.owner - 1]
            : null
      ctx.fillStyle = paintColor(o.contested ? "#ff96792b" : owner ? owner + "2b" : theme.neutralHillFill)
      ctx.strokeStyle = paintColor(o.contested ? "#ff9679" : owner || theme.neutralHill)
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(o.hillX, o.hillY, o.radius, 0, TAU)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = paintColor(ctx.strokeStyle)
      ctx.fillText(o.contested ? "争夺中" : "据点", o.hillX, o.hillY + 4)
      ctx.lineWidth = 4
      ctx.beginPath()
      ctx.arc(o.hillX, o.hillY, o.radius + 4, -Math.PI / 2, -Math.PI / 2 + TAU * (o.hold || 0))
      ctx.stroke()
    } else
      for (const f of o.flags) {
        const color = teamColor(0, f.team)
        ctx.strokeStyle = paintColor(color)
        ctx.fillStyle = paintColor(color + "28")
        ctx.lineWidth = 3
        ctx.beginPath()
        ctx.arc(f.homeX, f.homeY, 32, 0, TAU)
        ctx.fill()
        ctx.setLineDash([5, 4])
        ctx.stroke()
        ctx.setLineDash([])
      }
    ctx.restore()
  }
  // Ground layer: flags and tethers are rendered BEFORE every tank.
  // A tank can never be hidden under its own flag; minimum marker size is retained.
  function drawFlags() {
    const o = objectiveState()
    if (
      !o ||
      o.mode !== "ctf" ||
      o.suddenDeath ||
      ["menu", "onlineLobby"].includes(phase) ||
      (phase === "matchOver" && !pendingMatchPresentation)
    )
      return
    for (const f of o.flags) {
      const t = f.carrier >= 0 ? tanks.find((t) => t.id === f.carrier) : null,
        color = teamColor(0, f.team)
      const anchor = { x: t?.x ?? f.x, y: t?.y ?? f.y },
        z = Math.max(1.35, 1 / scale)
      const x = clamp(anchor.x, 40 * z, W - 40 * z),
        y = clamp(anchor.y - (t ? 44 * z : 12 * z), 26 * z, H - 36 * z)
      ctx.save()
      ctx.strokeStyle = paintColor(color)
      ctx.lineWidth = 2 / scale
      ctx.globalAlpha = 0.8
      ctx.beginPath()
      ctx.arc(anchor.x, anchor.y, 24 + (reduceMotion ? 0 : Math.sin(fxTime * 3) * 2), 0, TAU)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(anchor.x, anchor.y)
      ctx.lineTo(x, y + 12 * z)
      ctx.stroke()
      ctx.globalAlpha = 1
      ctx.translate(x, y)
      ctx.scale(z, z)
      ctx.fillStyle = paintColor("#101a24ee")
      ctx.strokeStyle = paintColor(color)
      ctx.lineWidth = 1.7
      roundRect(ctx, -21, -23, 42, 43, 8)
      ctx.fill()
      ctx.stroke()
      ctx.lineCap = "round"
      ctx.strokeStyle = paintColor("#050b13")
      ctx.lineWidth = 5
      ctx.beginPath()
      ctx.moveTo(-9, 13)
      ctx.lineTo(-9, -17)
      ctx.stroke()
      ctx.strokeStyle = paintColor("#fffef2")
      ctx.lineWidth = 2.5
      ctx.stroke()
      ctx.fillStyle = paintColor(color)
      ctx.strokeStyle = paintColor("#fffef2")
      ctx.lineWidth = 1.4
      ctx.beginPath()
      ctx.moveTo(-7, -17)
      ctx.lineTo(15, -13)
      ctx.lineTo(9, 0)
      ctx.lineTo(-7, -3)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = paintColor("#0d1823")
      ctx.font = "900 " + Math.max(10, 10 / scale) + "px ui-monospace,monospace"
      ctx.textAlign = "center"
      ctx.fillText(String(f.team), 2, -6)
      // Keep the team number on the pennant; no caption or caption backing below it.
      // Home, dropped and carried flags share this same renderer.
      ctx.restore()
    }
  }
  function updateObjectiveHUD() {
    const o = objectiveState(),
      hasObjective = objectiveMode() || survivalMode(),
      on = hasObjective && !["menu", "onlineLobby", "matchOver"].includes(phase),
      secs = Math.ceil(roundClock)
    document.body.classList.toggle("has-objective-bar", hasObjective)
    // Compute the final labels before touching the DOM. Generic and mode-specific
    // HUD passes used to replace each other's text on every refresh.
    let status =
      mode === "online"
        ? phase === "onlineLobby"
          ? "房间大厅"
          : phase === "playing"
            ? "联机战场"
            : phase === "countdown"
              ? "准备"
              : phase === "roundOver"
                ? "回合结束"
                : phase === "matchOver"
                  ? "对战结束"
                  : "联机"
        : phase === "menu"
          ? ""
          : phase === "paused"
            ? "已暂停"
            : phase === "countdown"
              ? "准备"
              : phase === "roundOver"
                ? "回合结束"
                : phase === "matchOver"
                  ? "对战结束"
                  : "对战中"
    let label = "回合 " + String(round).padStart(2, "0"),
      clock = String(Math.floor(secs / 60)).padStart(2, "0") + ":" + String(secs % 60).padStart(2, "0"),
      urgent = secs <= 15
    if ($("objectiveBar").hidden === on) $("objectiveBar").hidden = !on
    if (on && o?.suddenDeath) {
      setText("objectiveModeLabel", "突然死亡")
      setText("objectiveStatus", "最后存活的一方获胜，不可重生")
      clock = "决胜"
      urgent = true
      $("announcer").hidden = true
    } else if (on && o?.survival) {
      const state = o.survival
      setText("objectiveModeLabel", "波次 " + state.wave + " / " + state.waveTarget)
      setText(
        "objectiveStatus",
        state.status === "break"
          ? "小队重生倒计时 " + Math.ceil(state.breakTime) + " 秒"
          : "剩余 " +
              state.enemiesRemaining +
              " 辆敌方坦克" +
              (state.boss ? ", " + survivalBossName(state.wave) : ""),
      )
      label = "波次 " + String(state.wave).padStart(2, "0")
      status =
        phase === "paused"
          ? "已暂停"
          : phase === "countdown"
            ? "准备"
            : state.status === "break"
              ? "波次间歇"
              : "生存"
      if (state.status === "break") {
        clock = Math.ceil(state.breakTime) + "s"
        urgent = false
      }
    } else if (on && o) {
      setText("objectiveModeLabel", o.mode === "ctf" ? "夺旗" : "占点")
      setText(
        "objectiveStatus",
        o.mode === "ctf"
          ? o.flags
              .map(
                (f) =>
                  shortTeamName(f.team) + "，旗帜" + (f.home ? "在基地" : f.carrier >= 0 ? "被夺" : "已掉落"),
              )
              .join(", ")
          : o.contested
            ? "争夺中，暂停得分"
            : o.owner > 0
              ? teamName(o.owner) + "占领据点"
              : o.owner < 0
                ? (tanks.find((t) => t.id === -o.owner - 1)?.name || "某辆坦克") + "占领据点"
                : "进入据点",
      )
    }
    $("objectiveBar").classList.toggle("sudden-death", !!o?.suddenDeath)
    if (mode !== "online") setText("bestInline", "")
    const target = document.querySelector(".sidebar .target"),
      targetText = String(displayScoreTarget(sidebarRules()))
    if (target.textContent !== targetText) target.textContent = targetText
    if (objectiveMode()) label = currentRules().mode === "ctf" ? "旗帜" : "据点"
    setText("arenaStatus", status)
    $("arenaStatusLabel").hidden = !status
    setText("roundLabel", label)
    setText("clock", clock)
    $("clock").classList.toggle("urgent", urgent)
  }
  // Read the same authoritative/local source as the gameplay queries, once per
  // pilot HUD pass. Keep this ephemeral: local bullets mutate between simulation
  // steps, and a new online snapshot can arrive before the rendered tanks do.
  function pilotProjectileState(
    t,
    checkLocks = false,
    list = mode === "online" ? online.snapshots.at(-1)?.bullets || [] : bullets,
    damage = (b, t) => canDamage(b.owner, t),
  ) {
    let ammo = 0,
      grenades = 0,
      grenadeLife = 0,
      locked = false
    for (const b of list) {
      if (b.dead) continue
      if (b.owner === t.id) {
        if (Net.occupiesAmmo(t, b)) ammo++
        if (b.kind === "grenade" && Net.ammoEpoch(b) === Net.grenadeEpoch(t)) {
          grenades++
          grenadeLife = Math.max(grenadeLife, b.life)
        }
      } else if (
        checkLocks &&
        !locked &&
        (b.kind === "homing" || b.kind === "grenade") &&
        b.target === t.id &&
        damage(b, t)
      )
        locked = true
    }
    return { ammo: t.power === "laser" ? Math.max(0, 3 - t.charges) : ammo, grenades, grenadeLife, locked }
  }
  function liveFeedbackTank(t) {
    if (mode !== "online") return t
    const s = online.snapshots.at(-1),
      auth = s?.tankMap.get(t.id)
    if (!auth) return t
    const now = performance.now(),
      live = phase === "playing" && !survivalBreak(),
      age = live ? Math.max(0, (now - s.received) / 1000) : 0
    const view = applyOnlineTankEffects({ ...auth }, auth, auth.alive ? age : 0)
    if (live && auth.alive && view.power === "rapid")
      view.machineRounds = online.shots?.machineRounds(auth) ?? view.machineRounds
    view.cooldown =
      live && auth.alive
        ? (online.shots?.cooldown(auth, now) ?? Math.max(0, auth.cooldown - Math.min(age, 0.25)))
        : auth.cooldown
    view.cooldownTotal = online.shots?.pilots.get(t.id)?.total || auth.cooldownTotal
    view.respawnTime = Math.max(0, (auth.respawnTime || 0) - Math.min(age, 0.25))
    return view
  }
  function missileLocks(
    t,
    source = mode === "online" ? online.snapshots.at(-1)?.bullets || [] : bullets,
    damage = (b, t) => canDamage(b.owner, t),
  ) {
    return source.filter(
      (b) =>
        (b.kind === "homing" || b.kind === "grenade") &&
        !b.dead &&
        b.target === t.id &&
        b.owner !== t.id &&
        damage(b, t),
    )
  }
  let feedbackAt = -Infinity
  function setText(id, value) {
    const el = $(id)
    if (el.textContent !== String(value)) el.textContent = value
  }
  function setStyle(el, key, value) {
    if (el.style.getPropertyValue(key) !== String(value)) el.style.setProperty(key, String(value))
  }
  function setAttr(el, key, value) {
    if (el.getAttribute(key) !== String(value)) el.setAttribute(key, value)
  }
  function updateMachineBudget(t, num, id = (key) => key) {
    const budget = $(id("machineBudget" + num)),
      boosted = t.alive && t.starmanTime > 0,
      shown = !boosted && t.alive && t.power === "rapid"
    budget.hidden = !shown
    $(id("ammoDots" + (num === 1 ? "" : "2"))).hidden = shown || (boosted && !!t.power)
    if (!shown) return
    const rounds = clamp(t.machineRounds || 0, 0, MACHINE_FIRING_ROUNDS),
      total = MACHINE_FIRING_ROUNDS / 60,
      remaining = (Math.ceil(rounds / 6) / 10).toFixed(1)
    // The firing budget is separate from the power-up's 10/15-second hold timer.
    // Use liveFeedbackTank's predicted count so online input is visible immediately.
    setText(id("machineBudgetTime" + num), remaining + " / " + total + " 秒")
    setStyle(budget, "--firing-left", String(rounds / MACHINE_FIRING_ROUNDS))
    setAttr(budget, "aria-valuemax", String(total))
    setAttr(budget, "aria-valuenow", String(Number((rounds / 60).toFixed(3))))
    setAttr(budget, "aria-valuetext", "剩余开火时间 " + remaining + " / " + total + " 秒")
    setAttr(budget, "title", "剩余开火时间 " + remaining + " / " + total + " 秒，仅开火时消耗。")
  }
  function renderPilotReadiness(t, num, projectiles, inWallBlocked, unavailable, id = (key) => key) {
    if (!unavailable && t.spawnProtected && t.invulnerable > 0) unavailable = { text: "出生保护", ready: 0 }
    const locked = !unavailable && projectiles.locked,
      warning = $(id("missileWarning" + num)),
      panel = $(id("pilotLoadout" + num))
    warning.hidden = !combatPrefs.visual || !locked
    setText(id("missileWarning" + num), "⚠ 被导弹锁定")
    panel.classList.toggle("missile-locked", combatPrefs.visual && locked)
    updateMachineBudget(t, num, id)
    const boosted = t.starmanTime > 0,
      detonate = !unavailable && projectiles.grenades > 0,
      cap = powerCapacity(t)
    const cooldown = boosted || !(t.cooldown > 1e-9) ? 0 : t.cooldown,
      free = boosted && t.power ? Infinity : t.power === "laser" ? t.charges : cap - projectiles.ammo,
      need = t.power === "scatter" ? 3 : 1
    const delay = Math.max(0.1, Math.round(cooldown * 10) / 10).toFixed(1) + "s"
    let text = unavailable?.text || "可开火",
      ready = unavailable?.ready ?? 1
    if (detonate) text = "可以引爆"
    else if (!unavailable) {
      // The readiness bar follows ammo and cooldown even while a phased tank is inside a wall.
      if (cooldown > 0) ready = 1 - clamp(cooldown / (t.cooldownTotal || cooldownDuration(t.power)), 0, 1)
      else if (free < need) ready = 0
      if (inWallBlocked) text = "在墙内，移出后可开火"
      else if (cooldown > 0) text = "冷却中 " + delay
      else if (free < need) text = "等待弹药"
    }
    setText(id("cooldownText" + num), text)
    setStyle($(id("cooldownFill" + num)), "transform", "scaleX(" + Number(ready.toFixed(3)) + ")")
    const track = $(id("cooldownTrack" + num))
    setAttr(track, "aria-valuenow", String(Math.round(ready * 100)))
    setAttr(track, "aria-label", text)
    panel.classList.toggle("ammo-blocked", text === "等待弹药")
    const button = num === 1 ? $(id("fireBtn")) : null
    if (button) {
      setStyle(button, "--ready", ready.toFixed(3))
      button.classList.toggle("detonate-ready", detonate)
      const hint = detonate
        ? t.power === "grenade"
          ? "按住投掷，点按引爆"
          : "点按引爆，按住开火"
        : t.power === "grenade"
          ? "按住投掷"
          : "按住开火"
      setAttr(
        button,
        "aria-label",
        detonate
          ? hint.toLowerCase()
          : text === "可开火"
            ? t.power === "grenade"
              ? "按住投掷手雷"
              : "按住开火"
            : text,
      )
    }
  }
  function updateHomingAlert(alert, locked, clock) {
    if (locked && !alert.locked && combatPrefs.audio && clock - (alert.toneAt ?? -Infinity) > 1.5) {
      tone(620, 740, 0.08, 0.015, "sine", 0, 0.028)
      tone(740, 860, 0.09, 0.013, "sine", 0.105, 0.028)
      alert.toneAt = clock
    }
    alert.locked = locked
  }
  function updateCombatFeedback(force = false) {
    const now = performance.now()
    if (!force && now - feedbackAt < 1000 / 30) return
    feedbackAt = now
    for (const [num, source] of [
      [1, controlledTank()],
      [2, tanks.find((t) => t.id === secondaryID())],
    ]) {
      if (!source) continue
      const t = liveFeedbackTank(source),
        intermission = survivalBreak(),
        active = phase === "playing" && t.alive && !intermission,
        projectiles = pilotProjectileState(t, active),
        locked = active && projectiles.locked
      updateHomingAlert(homingAlerts[num - 1], locked, time)
      let unavailable = null
      if (phase !== "playing")
        unavailable = {
          text:
            phase === "roundOver"
              ? "回合结束"
              : phase === "matchOver"
                ? "对战结束"
                : phase === "countdown"
                  ? "准备"
                  : phase === "paused"
                    ? "已暂停"
                    : "准备",
          ready: phase === "countdown" ? 0 : 1,
        }
      else if (intermission)
        unavailable = { text: "下一波 " + Math.ceil(survivalState().breakTime) + "s", ready: 0 }
      else if (!t.alive)
        unavailable = {
          text: survivalMode()
            ? "下一波重返"
            : objectiveMode() && !suddenDeath()
              ? "重生 " + (t.respawnTime || 0).toFixed(1) + "s"
              : "已出局",
          ready: 0,
        }
      renderPilotReadiness(t, num, projectiles, muzzleBlocked(t), unavailable)
    }
  }
  function infinityHUDId(id) {
    if (id === "pilotLoadout2") return "infiniteLocalLoadout"
    if (id === "weaponLabel") return "infiniteWeapon"
    if (id === "weaponLabel2") return "infiniteLocalWeapon"
    if (id === "fireBtn") return "infiniteFire"
    return "infinite" + id[0].toUpperCase() + id.slice(1)
  }
  function renderDeathNotice(t, num, twoPilots, id = (key) => key) {
    const notice = $(id("deathNotice" + num))
    const name = t && !t.alive && t.killedBy ? String(t.killedBy) : "",
      color = name && t.killedByColor ? paintColor(t.killedByColor) : ""
    if (notice.deathName !== name || notice.deathColor !== color) {
      notice.deathName = name
      notice.deathColor = color
      if (!name) notice.textContent = ""
      else {
        const prefix = document.createElement("span"),
          killer = document.createElement("strong")
        prefix.textContent = "击毁者 "
        killer.textContent = name
        if (color) killer.style.color = color
        notice.replaceChildren(prefix, killer)
      }
    }
    if (notice.hidden !== !name) notice.hidden = !name
  }
  function renderShowcaseLoadout(source, prefix) {
    const tank = { ...source, color: COLORS[source.colorIndex] || COLORS[0] },
      id = (key) => prefix + key
    const projectiles = {
      ammo: tank.power === "laser" ? Math.max(0, 3 - tank.charges) : 0,
      grenades: 0,
      grenadeLife: 0,
      locked: false,
    }
    renderPilotLoadout(tank, 1, true, { id, name: tank.name, twoPilots: false, projectiles })
    renderPilotReadiness(tank, 1, projectiles, false, null, id)
  }
  function showcaseControlHint() {
    const keys = {}
    for (const layout of defaultBindings())
      for (const [action, code] of Object.entries(layout)) keys[code] = action === "fireAlt" ? "fire" : action
    return controlHintHTML(keys, "", "mouse", "", { mouseAim: true, mouseFire: true })
  }
  function renderInfinityLoadout(t, num, projectiles, blocked, state, twoPilots) {
    renderDeathNotice(t, num, twoPilots, infinityHUDId)
    renderPilotLoadout(t, num, false, { id: infinityHUDId, projectiles, name: t?.name, twoPilots })
    if (!t) return
    let unavailable = null
    if (state === "complete") unavailable = { text: "对战结束", ready: 1 }
    else if (!t.alive)
      unavailable = {
        text: state === "held" ? "暂停重生" : "重生 " + (t.respawnTime || 0).toFixed(1) + "s",
        ready: 0,
      }
    else if (state === "paused") unavailable = { text: "已暂停", ready: 1 }
    renderPilotReadiness(t, num, projectiles, blocked, unavailable, infinityHUDId)
  }
  function cooldownDuration(power) {
    return power === "cannon"
      ? CANNON_COOLDOWN
      : power === "laser"
        ? LASER_COOLDOWN
        : power === "rapid"
          ? 0
          : power === "scatter"
            ? 0.27
            : power === "homing"
              ? 0.36
              : power === "grenade"
                ? 0.8
                : 0.34
  }
  function drawHomingWarnings(c, t, source, damage) {
    if (!combatPrefs.visual || !t?.alive) return
    for (const b of missileLocks(t, source, damage).slice(0, 3)) {
      const a = Math.atan2(b.y - t.y, b.x - t.x)
      c.save()
      c.translate(t.x, t.y)
      c.rotate(a)
      c.strokeStyle = paintColor(POWER[b.kind].color)
      c.lineWidth = 2.5
      c.beginPath()
      c.moveTo(41, -6)
      c.lineTo(35, 0)
      c.lineTo(41, 6)
      c.stroke()
      c.restore()
    }
  }
  function drawMissileWarnings() {
    if (phase !== "playing") return
    drawHomingWarnings(ctx, controlledTank())
    drawHomingWarnings(
      ctx,
      tanks.find((t) => t.id === secondaryID()),
    )
  }
  function initFeatures() {
    const toolbar = document.createElement("div")
    toolbar.id = "roomConfigActions"
    toolbar.className = "room-config-actions"
    toolbar.innerHTML =
      '<button class="secondary" type="button" id="roomRulesBtn">规则</button><button class="secondary" type="button" id="roomPresetsBtn">预设</button>'
    const summary = document.querySelector(".room-rules")
    summary.id = "rulesSummary"
    summary.before(toolbar)
    initRoomModePicker(toolbar)
    const menuControl = document.createElement("button")
    menuControl.className = "secondary"
    menuControl.textContent = "操作设置"
    menuControl.type = "button"
    menuControl.id = "menuControlsBtn"
    $("returnRoomBtn").before(menuControl)
    const objectiveBar = document.createElement("div")
    objectiveBar.id = "objectiveBar"
    objectiveBar.className = "objective-bar"
    objectiveBar.hidden = true
    objectiveBar.innerHTML = '<strong id="objectiveModeLabel"></strong><span id="objectiveStatus"></span>'
    $("arenaWrap").before(objectiveBar)
    for (let n = 1; n <= 2; n++) {
      const p = $("pilotLoadout" + n),
        warning = document.createElement("span")
      warning.id = "missileWarning" + n
      warning.className = "lock-status"
      warning.hidden = true
      p.querySelector(".loadout-identity").append(warning)
      const line = document.createElement("div")
      line.className = "cooldown-line"
      line.innerHTML =
        '<span id="cooldownText' +
        n +
        '">准备</span><div class="cooldown-track" id="cooldownTrack' +
        n +
        '" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100"><i id="cooldownFill' +
        n +
        '"></i></div>'
      p.append(line)
    }
    for (const panel of $("localLoadouts").querySelectorAll(".pilot-loadout")) {
      const clone = panel.cloneNode(true)
      clone.id = infinityHUDId(clone.id)
      for (const el of clone.querySelectorAll("[id]")) el.id = infinityHUDId(el.id)
      $("infiniteLoadouts").append(clone)
    }
    const dialogs = document.createElement("div")
    dialogs.innerHTML = `
 <dialog class="feature-dialog" id="rulesDialog" aria-labelledby="rulesTitle"><form id="rulesForm"><header class="feature-header"><div><div class="eyebrow" id="rulesModeName">淘汰赛</div><h2 id="rulesTitle">对战规则</h2></div><button type="button" class="dialog-close" data-close-dialog="rulesDialog" aria-label="关闭对战规则">×</button></header><div class="feature-body"><fieldset id="rulesFields"><div class="rules-grid">
 <label hidden>目标积分（0 表示无上限）<input id="rule-infinityTarget" type="number" min="0" max="999" step="1" required disabled></label>
 <label><span id="ruleScoreLabel">获胜所需回合数</span><input id="rule-scoreTarget" type="number" min="1" max="20" step="1" required></label>
 <label><span id="ruleTimeLabel">时间限制（秒）</span><input id="rule-timeLimit" type="number" min="30" max="600" step="1" required></label>
 <div class="team-names-editor" id="teamNamesEditor"><div class="field-label">队名与队伍颜色，每个队名最多 24 个字符</div><div class="team-names-grid">${[1, 2, 3, 4].map((i) => "<label>TEAM " + i + '<input id="rule-teamName' + i + '" type="text" autocomplete="off" required aria-label="Team ' + i + ' name"></label>').join("")}</div><p class="mode-help" id="rule-team-help"></p></div>
 <label>重生延迟（秒）<input id="rule-respawnSeconds" type="number" min="1" max="10" step="1" required></label>
 <label class="pickup-frequency">强化道具频率<select id="rule-pickupRate"><option value="superfast">极快，每 1–2 秒（默认）</option><option value="fast">快速，每 2–3.5 秒</option><option value="normal">普通，每 4–6 秒</option><option value="slow">缓慢，每 7–10 秒</option><option value="off">关闭，不生成道具</option></select></label></div>
 <section id="rule-infinity-bots" hidden><h3>游荡机器人</h3><label class="check-label"><input id="rule-infinityRandomBots" type="checkbox">生成游荡机器人</label><p class="mode-help">每位已连接玩家最多对应 16 个游荡机器人，每个房间最多 128 个。游荡机器人会在存活玩家附近活动，房间阵容中的机器人始终参战。</p>
 <div id="rule-infinity-bot-options" hidden><div class="rules-grid">
 ${Object.keys(DIFFICULTY)
   .map(
     (level) =>
       "<label>" +
       botLevelName(level).toUpperCase() +
       ' SPAWN RATE<select id="rule-infinityBotSpawnRate-' +
       level +
       '">' +
       [0, 0.5, 1, 2, 4]
         .map((rate) => '<option value="' + rate + '">' + (rate === 0 ? "关闭" : rate + "×") + "</option>")
         .join("") +
       "</select></label>",
   )
   .join("")}
 </div><p class="mode-help">各档倍率共同决定生成频率。未达到机器人数量上限时，1× 表示每位存活玩家平均每 1.5 秒生成一名机器人。关闭某档可停用该难度，全部关闭则不生成游荡机器人。阵容中的机器人保留各自难度。</p></div></section>
 <label class="check-label"><input id="rule-friendlyFire" type="checkbox">允许友军伤害</label><p class="mode-help">自己的武器始终可以伤到自己。</p><p class="mode-help" id="rule-help"></p><p class="mode-help" id="rule-pickup-density"></p><div id="rule-weapon-options"><h3>可用强化道具</h3><div class="weapon-checks">${Object.entries(
   POWER,
 )
   .map(
     ([key, p]) =>
       '<label><input type="checkbox" data-weapon-toggle="' +
       key +
       '"><canvas data-power-icon="' +
       key +
       '" width="26" height="26" aria-hidden="true"></canvas><span>' +
       p.name +
       "</span></label>",
   )
   .join(
     "",
   )}</div></div></fieldset><p class="feature-notice" id="rulesNotice" role="status"></p></div><footer class="feature-footer"><button class="secondary" type="button" id="defaultRulesBtn">默认规则</button><button class="primary" type="submit" id="applyRulesBtn">应用规则 <span aria-hidden="true">→</span></button></footer></form></dialog>
 <dialog class="feature-dialog" id="presetsDialog" aria-labelledby="presetsTitle"><header class="feature-header"><div><div class="eyebrow">已保存的设置</div><h2 id="presetsTitle">房间预设</h2></div><button type="button" class="dialog-close" data-close-dialog="presetsDialog" aria-label="关闭预设">×</button></header><div class="feature-body"><label class="feature-label">快速设置或已保存的预设<select id="presetSelect"></select></label><div class="preset-actions"><button class="primary" id="loadPresetBtn" type="button">加载设置 <span aria-hidden="true">→</span></button><button class="secondary" id="deletePresetBtn" type="button">删除已保存的预设</button></div><hr><h3>保存此房间</h3><label class="feature-label">预设名称<input class="net-input" id="presetName" maxlength="40" placeholder="周五晚间小队" autocomplete="off"></label><button class="secondary" id="savePresetBtn" type="button">保存当前设置</button><p class="feature-notice" id="presetsNotice" role="status"></p></div></dialog>
 <dialog class="feature-dialog" id="controlsDialog" aria-labelledby="controlsTitle"><header class="feature-header"><div><div class="eyebrow">仅本设备</div><h2 id="controlsTitle">操作设置</h2></div><button type="button" class="dialog-close" data-close-dialog="controlsDialog" aria-label="关闭操作设置">×</button></header><div class="feature-body"><details class="room-disclosure" id="controlsBinds" hidden><summary>按键绑定</summary><div class="room-disclosure-content"><div id="bindingGrid" class="binding-grid"></div><p class="feature-notice" id="controlsNotice" role="status"></p><div id="controlsKeyboardHelp"><p class="mode-help controls-shortcuts"><span>${controlKeyHTML(["KeyP", "ESC"])} opens the menu.</span><span>${controlKeyHTML(["KeyM"])} toggles sound.</span><span>${controlKeyHTML(["KeyF"])} toggles fullscreen.</span></p><p class="mode-help controls-firing-help">按住任一开火键可连续射击。<br> 本地只有一辆坦克时，两套键位均可控制该坦克。</p></div><button class="secondary" id="resetBindingsBtn" type="button">恢复默认键位</button></div></details><button class="secondary" id="openIntroTour" type="button" hidden>快速入门</button><button class="secondary" id="showcaseBtn" type="button">战场展示</button><p class="mode-help">战场展示会定格一场示例对战，方便截图。 <span id="showcaseKeyboardHint" hidden>按 Esc 退出。 </span>也可切换至其他窗口再返回以退出。</p>
 <button class="secondary" id="controlsAccountBtn" type="button" data-account-seat="0" aria-haspopup="dialog" aria-controls="accountDialog">账号</button><button class="secondary" id="controlsP2AccountBtn" type="button" hidden data-account-seat="1" aria-haspopup="dialog" aria-controls="accountDialog">P2 账号</button><label class="check-label"><input id="gamepadSupport" type="checkbox"> 启用游戏手柄</label><hr><h3>音频</h3><label class="volume-label" for="masterVolume"><span>音量</span><strong id="masterVolumeValue">50%</strong></label><input class="volume-slider" id="masterVolume" type="range" min="0" max="100" step="1" value="50" aria-label="游戏音量"><hr><h3>战斗提示</h3><label class="check-label"><input id="missileVisuals" type="checkbox"> 追踪导弹方向提示</label><label class="check-label"><input id="missileAudio" type="checkbox"> 导弹锁定提示音</label><p class="mode-help">两位本地玩家有各自的警告和冷却条。游戏静音时也会关闭警告音。</p><button class="secondary" id="resetAllSettingsBtn" type="button">重置全部设置</button></div></dialog>`
    document.body.append(dialogs)
    $("roomRulesBtn").onclick = () => openFeature("rules")
    $("roomPresetsBtn").onclick = () => openFeature("presets")
    $("roomControlsBtn").onclick = $("menuControlsBtn").onclick = () => openFeature("controls")
    const binds = $("controlsBinds")
    binds.addEventListener("toggle", () => {
      if (!binds.open && bindingCapture) {
        bindingCapture = null
        renderBindings()
      }
    })
    for (const b of document.querySelectorAll("[data-close-dialog]"))
      b.onclick = () => closeFeature($(b.dataset.closeDialog))
    for (const d of document.querySelectorAll(".feature-dialog"))
      d.addEventListener("close", () => {
        bindingCapture = null
        clearInput()
      })
    $("rulesForm").onsubmit = submitRules
    $("defaultRulesBtn").onclick = resetRuleDefaults
    $("rule-pickupRate").onchange = $("rule-infinityRandomBots").onchange = updateRuleHelp
    for (const input of document.querySelectorAll("[data-weapon-toggle]")) input.onchange = updateRuleHelp
    $("rule-scoreTarget").oninput = updateRuleHelp
    $("loadPresetBtn").onclick = applySelectedPreset
    $("savePresetBtn").onclick = saveCurrentPreset
    $("deletePresetBtn").onclick = deleteSelectedPreset
    $("presetSelect").onchange = () =>
      ($("deletePresetBtn").disabled = !$("presetSelect").value.startsWith("saved:"))
    $("presetName").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !composingKey(e)) {
        e.preventDefault()
        saveCurrentPreset()
      }
    })
    $("showcaseBtn").onclick = () => {
      bindingCapture = null
      clearInput()
      window.leqraShowcase.open()
    }
    const gamepadSupport = $("gamepadSupport")
    gamepadSupport.checked = gamepadEnabled
    gamepadSupport.onchange = () => {
      gamepadEnabled = gamepadSupport.checked
      gamepads.clear()
      save("gamepad", gamepadEnabled ? "1" : "0")
    }
    $("resetBindingsBtn").onclick = () => {
      bindings = defaultBindings()
      bindingCapture = null
      clearInput()
      try {
        localStorage.setItem("leqra.bindings.v1", JSON.stringify({ version: 4, bindings }))
      } catch (_) {}
      renderBindings()
      syncFeatureSummary()
      updateHUD(true)
    }
    initSettingsReset()
    window.leqraPlatformUI.init()
    $("masterVolume").oninput = (e) => setAudioVolume(e.target.value, false, false)
    $("masterVolume").onchange = (e) => setAudioVolume(e.target.value, true, true)
    syncVolumeControl()
    $("masterVolume").onkeydown = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || audioVolume !== 50) return
      const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key]
      if (!direction) return
      e.preventDefault()
      setAudioVolume(50 + direction * 5, true, true)
    }
    for (const id of ["missileVisuals", "missileAudio"])
      $(id).onchange = () => {
        combatPrefs = {
          ...combatPrefs,
          visual: $("missileVisuals").checked,
          audio: $("missileAudio").checked,
        }
        try {
          localStorage.setItem("leqra.feedback.v1", JSON.stringify(combatPrefs))
        } catch (_) {}
        initAudio()
      }
    for (const query of [controlsMouseQuery, controlsStandaloneQuery]) {
      if (query?.addEventListener) query.addEventListener("change", syncControlsHardware)
      else query?.addListener?.(syncControlsHardware)
    }
    document.addEventListener("fullscreenchange", syncControlsHardware)
    window.addEventListener("keydown", captureBinding, true)
  }

  function syncIntroTourControls() {
    const paired = controlPairActive(),
      keys = controlKeyMap(hardwareUsesP2(paired) ? 1 : 0, !paired, paired),
      codes = (action) => Object.keys(keys).filter((code) => keys[code] === action)
    $("introTourMoveKeys").innerHTML = ["forward", "left", "reverse", "right"]
      .map((action) => controlKeyHTML(codes(action)))
      .join(" ")
    $("introTourFireKeys").innerHTML = controlKeyHTML(codes("fire"))
    $("introTourMouseAimKey").innerHTML = controlMouseKeyHTML(false)
    $("introTourMouseFireKey").innerHTML = controlMouseKeyHTML(true)
    return keys
  }
  function initIntroTour() {
    if (!window.leqraInfinity?.createTourArena) return
    const dialog = $("introTourDialog"),
      pages = dialog.querySelectorAll("[data-intro-page]")
    const lessons = $("introTourLessons"),
      practice = $("introTourPractice"),
      arena = $("introTourCanvas"),
      touchControls = $("introTourTouchControls")
    const joystick = $("introTourStick"),
      base = $("introTourStickBase"),
      knob = $("introTourStickKnob"),
      fireButton = $("introTourFireButton")
    const next = $("introTourNext"),
      titles = ["移动与瞄准", "开火", "击毁目标", "进入对战"]
    const hints = ["移动坦克后继续。", "开火一次后继续。"]
    const success = ["已移动坦克。", "已开火。"]
    const keys = new Set()
    const physicsStep = 1 / 120
    let step = 0,
      demo,
      practiceDemo,
      scoreDemo,
      completed = [],
      bindings = {},
      frameID = 0,
      lastFrame = null,
      accumulator = 0
    let stickID = null,
      aimID = null,
      fireID = null,
      stickX = 0,
      stickY = 0,
      touchAim = null,
      fireAim = null,
      practiceFireDrag = null,
      mousePoint = null,
      firePressed = false
    const interactive = () => dialog.open && step < 3 && !!demo
    const canFire = () => step === 1 || step === 2
    const usesTouch = () => !touchControls.hidden
    function held(action) {
      for (const code of keys) if (bindings[code] === action) return true
      return false
    }
    const practiceFireHeld = () => held("fire") || fireID !== null || !!gamepadInput(0)?.fire
    function clearPracticeInput() {
      keys.clear()
      gamepads.clear()
      stickID = aimID = fireID = null
      stickX = stickY = 0
      touchAim = fireAim = mousePoint = null
      practiceFireDrag = null
      fireButton.style.setProperty("--fire-aim-x", "0px")
      fireButton.style.setProperty("--fire-aim-y", "0px")
      firePressed = false
      knob.style.transform = ""
      fireButton.classList.remove("held")
      arena.classList.remove("mouse-aiming")
      lastFrame = null
      accumulator = 0
    }
    function syncProgress() {
      next.disabled = step < 3 && !completed[step]
      setText("introTourPracticeStatus", step < 2 ? (completed[step] ? success[step] : hints[step]) : "")
    }
    function showStep(index) {
      const scrollTop = demo && step < 3 && index < 3 ? dialog.scrollTop : 0
      clearPracticeInput()
      step = index
      demo = step === 2 ? (scoreDemo ??= window.leqraInfinity.createTourArena(arena, true)) : practiceDemo
      for (const [i, page] of pages.entries()) page.hidden = i !== step
      lessons.hidden = practice.hidden = step >= 3
      fireButton.hidden = !canFire()
      $("introTourPracticeStatus").hidden = step >= 2
      arena.setAttribute(
        "aria-describedby",
        step === 2 ? "introTourScoreInstructions" : "introTourPracticeStatus",
      )
      $("introTourScorePanel").hidden = step !== 2
      if (step === 2) setText("introTourScore", demo.score)
      $("introTourStep").textContent = "快速入门， " + (step + 1) + " / " + pages.length
      $("introTourTitle").textContent = titles[step]
      $("introTourBack").disabled = step === 0
      next.textContent = step === pages.length - 1 ? "完成" : "下一步"
      syncProgress()
      $("introTourTitle").focus({ preventScroll: true })
      dialog.scrollTop = scrollTop
      if (interactive()) {
        demo.render(guideEnabled)
        if (!frameID) frameID = requestAnimationFrame(practiceFrame)
      } else if (frameID) {
        cancelAnimationFrame(frameID)
        frameID = 0
      }
    }
    function practiceFrame(now) {
      frameID = 0
      if (!interactive()) return
      if (lastFrame !== null) accumulator += clamp((now - lastFrame) / 1000, 0, 0.1)
      lastFrame = now
      const wasFiring = practiceFireHeld(),
        pads = browserGamepads()
      if (pads) sampleGamepads(pads, "tour:" + step, true, false, false)
      const firing = canFire() && practiceFireHeld()
      if (firing && !wasFiring) {
        initAudio()
        firePressed = true
      }
      const forward = held("forward"),
        reverse = held("reverse"),
        left = held("left"),
        right = held("right")
      const mouse = !!mousePoint && combatPrefs.mouseAim !== false
      const angle = touchAim
      const pad = gamepadInput(0),
        padSteering = pad && (Math.hypot(pad.stickX, pad.stickY) > 0.1 || pad.left || pad.right)
      const controls = window.leqraGamepads.merge(
        {
          forward,
          reverse,
          left,
          right,
          stickX: angle === null ? stickX : Math.cos(angle),
          stickY: angle === null ? stickY : Math.sin(angle),
          aimOnly: angle !== null,
          snapAim: touchAim !== null,
          touchAim: stickID !== null,
        },
        pad,
        stickID !== null || touchAim !== null,
      )
      if (fireAim !== null) Object.assign(controls, Net.fireAimInput(Math.cos(fireAim), Math.sin(fireAim)))
      else if (touchAim === null && stickID === null && mouse && !padSteering) {
        const heading = demo.aimAt(mousePoint.clientX, mousePoint.clientY, false)
        if (heading !== null) Object.assign(controls, Net.fireAimInput(Math.cos(heading), Math.sin(heading)))
      }
      while (accumulator + 1e-9 >= physicsStep) {
        const result = demo.step(physicsStep, controls, firing, canFire() && firePressed)
        firePressed = false
        accumulator = Math.max(0, accumulator - physicsStep)
        if (!completed[step] && (step === 0 ? result.moved : step === 1 ? result.fired : demo.score > 0)) {
          completed[step] = true
          if (step === 2) setText("introTourScore", demo.score)
          syncProgress()
        }
      }
      arena.classList.toggle("mouse-aiming", mouse)
      if (canFire() && usesTouch()) setStyle(fireButton, "--ready", demo.readiness)
      demo.render(guideEnabled, accumulator, controls, physicsStep)
      frameID = requestAnimationFrame(practiceFrame)
    }
    function open() {
      if (dialog.open) return
      practiceDemo = window.leqraInfinity.createTourArena(arena)
      demo = scoreDemo = null
      completed = []
      bindings = syncIntroTourControls()
      syncControlIdentities()
      openFeature("introTour")
      showStep(0)
      syncArenaAudio()
    }
    dialog.addEventListener("keydown", (e) => {
      if (!interactive() || usesTouch() || arenaKeyBlocked(e)) return
      const action = bindings[e.code]
      if (!action) return
      e.preventDefault()
      if (e.repeat || keys.has(e.code)) return
      if (action === "fire" && canFire() && !practiceFireHeld()) {
        firePressed = true
        initAudio()
      }
      keys.add(e.code)
    })
    window.addEventListener("keyup", (e) => keys.delete(e.code))
    function steer(e) {
      touchAim = null
      const box = base.getBoundingClientRect(),
        dx = e.clientX - box.left - box.width / 2,
        dy = e.clientY - box.top - box.height / 2
      const max = Math.max(24, Math.min(box.width, box.height) * 0.375),
        factor = Math.min(1, max / (Math.hypot(dx, dy) || 1))
      stickX = (dx * factor) / max
      stickY = (dy * factor) / max
      knob.style.transform = `translate(${dx * factor}px,${dy * factor}px)`
    }
    joystick.addEventListener("pointerdown", (e) => {
      if (!interactive() || !usesTouch() || e.button !== 0 || stickID !== null) return
      e.preventDefault()
      stickID = e.pointerId
      capturePointer(joystick, stickID)
      steer(e)
    })
    function beginPracticeFire(e, element) {
      if (!canFire() || fireID !== null) return
      e.preventDefault()
      initAudio()
      const was = practiceFireHeld()
      fireID = e.pointerId
      if (element === fireButton && (e.pointerType === "touch" || e.pointerType === "pen")) {
        const rect = element.getBoundingClientRect()
        practiceFireDrag = {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          active: false,
          reach: Math.min(24, Math.max(0, Math.min(rect.width, rect.height) / 2 - 17)),
        }
        updatePracticeFireAim(e)
      }
      if (!was) firePressed = true
      capturePointer(element, fireID)
      if (element === fireButton) fireButton.classList.add("held")
    }
    function updatePracticeFireAim(e) {
      const dx = e.clientX - practiceFireDrag.x,
        dy = e.clientY - practiceFireDrag.y,
        direction = Net.fireAimDirection(dx, dy)
      if (!direction) return
      e.preventDefault()
      practiceFireDrag.active = true
      touchAim = null
      fireAim = Math.atan2(direction.y, direction.x)
      const offset = Net.fireAimOffset(dx, dy, practiceFireDrag.reach)
      fireButton.style.setProperty("--fire-aim-x", offset.x + "px")
      fireButton.style.setProperty("--fire-aim-y", offset.y + "px")
    }
    fireButton.addEventListener("pointerdown", (e) => {
      if (interactive() && usesTouch() && e.button === 0) beginPracticeFire(e, fireButton)
    })
    fireButton.addEventListener("click", (e) => {
      if (interactive() && usesTouch() && canFire() && e.detail === 0 && !practiceFireHeld()) {
        initAudio()
        firePressed = true
      }
    })
    arena.addEventListener("pointerdown", (e) => {
      if (!interactive() || e.button !== 0) return
      if (usesTouch() && e.pointerType !== "mouse" && stickID === null && aimID === null) {
        const angle = demo.aimAt(e.clientX, e.clientY, true)
        if (angle === null) return
        e.preventDefault()
        touchAim = angle
        fireAim = null
        aimID = e.pointerId
        capturePointer(arena, aimID)
      } else if (!usesTouch() && e.pointerType === "mouse") {
        if (combatPrefs.mouseAim !== false) mousePoint = e
        arena.focus({ preventScroll: true })
        if (combatPrefs.mouseFire !== false) beginPracticeFire(e, arena)
      }
    })
    arena.addEventListener("pointermove", (e) => {
      if (interactive() && !usesTouch() && e.pointerType === "mouse" && combatPrefs.mouseAim !== false)
        mousePoint = e
    })
    arena.addEventListener("pointerleave", () => {
      mousePoint = null
    })
    window.addEventListener("pointermove", (e) => {
      if (!interactive()) return
      if (practiceFireDrag && e.pointerId === fireID) {
        updatePracticeFireAim(e)
      }
      if (e.pointerId === stickID) {
        e.preventDefault()
        steer(e)
      } else if (e.pointerId === aimID) {
        e.preventDefault()
        touchAim = demo.aimAt(e.clientX, e.clientY, false) ?? touchAim
      }
    })
    function release(e) {
      if (e.pointerId === stickID) {
        stickID = null
        stickX = stickY = 0
        knob.style.transform = ""
      }
      if (e.pointerId === aimID) {
        aimID = null
        if (e.type === "pointercancel") touchAim = null
      }
      if (e.pointerId === fireID) {
        if (practiceFireDrag?.active && e.type === "pointercancel") fireAim = null
        practiceFireDrag = null
        fireID = null
        fireButton.style.setProperty("--fire-aim-x", "0px")
        fireButton.style.setProperty("--fire-aim-y", "0px")
        fireButton.classList.remove("held")
        if (e.type === "pointerup") primeAudioUnlock(e)
      }
    }
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
      window.addEventListener(event, release, true)
    for (const event of ["blur", "pagehide"]) window.addEventListener(event, clearPracticeInput)
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) clearPracticeInput()
    })
    practice.addEventListener("contextmenu", (e) => e.preventDefault())
    $("openIntroTour").hidden = false
    $("openIntroTour").onclick = open
    $("introTourSkip").onclick = () => closeFeature(dialog)
    $("introTourBack").onclick = () => showStep(step - 1)
    next.onclick = () => {
      if (next.disabled) return
      if (step === pages.length - 1) closeFeature(dialog)
      else showStep(step + 1)
    }
    dialog.addEventListener("close", () => {
      if (dialog.open) return
      if (frameID) cancelAnimationFrame(frameID)
      frameID = 0
      demo = practiceDemo = scoreDemo = null
      clearPracticeInput()
      syncArenaAudio()
      save("introTour.v1", 1)
    })
    try {
      if (localStorage.getItem("leqra.introTour.v1") === "1") return
    } catch (_) {}
    if (!window.bojiHome && mode === "room" && phase === "menu" && !document.querySelector("dialog[open]"))
      open()
  }

  // v3.3 spectator membership. A spectator is never represented by a hidden tank.
  function resetWatchDialog() {
    online.inviteResume = null
    online.inviteName = ""
    if (online.guestEntry) {
      online.guestEntry = false
      $("guestRoomInviteField").hidden = true
      $("guestRoomInvite").value = ""
      $("pilotName").readOnly = true
      $("pilotName").placeholder = "请登录账号"
      $("joinDialog").querySelector("[data-account-seat]").hidden = false
      $("pilotName").value = platformName(0)
    }
    if (!$("joinTitle")) return
    const dialog = $("joinDialog")
    if (dialog.dataset.homeJoin === "true") {
      delete dialog.dataset.homeJoin
      $("joinCodeLabel").textContent = "房间名称或代码"
      $("joinCode").placeholder = "周五坦克局 💥"
      $("onlineBackLabel").textContent = "返回房间"
      $("joinRoomBtn").hidden = false
      $("homeGuestJoinBtn").hidden = true
      $("homeJoinLoginBtn").hidden = true
    }
    dialog.querySelector(".eyebrow").textContent = "加入"
    $("joinTitle").textContent = "查找房间"
    $("joinRoomBtn").firstElementChild.textContent = "加入"
    $("joinCode").readOnly = false
  }
  function openGuestRoom(code = "", invite = "", watch = false) {
    if (online.connected || online.connecting || online.authAttempt) {
      toast("请先离开当前房间再加入游客席。", 3)
      return
    }
    watchInvite = false
    online.inviteCode = ""
    resetWatchDialog()
    openOnline()
    online.guestEntry = true
    online.inviteWatch = watch
    $("joinTitle").textContent = watch ? "以游客身份观战" : "以游客身份加入"
    if (watch) $("joinRoomBtn").firstElementChild.textContent = "开始观战"
    $("joinCode").value = code
    $("joinCode").readOnly = !!(code && invite)
    $("pilotName").value = ""
    $("pilotName").readOnly = false
    $("pilotName").placeholder = "游客昵称（可选）"
    $("joinDialog").querySelector("[data-account-seat]").hidden = true
    $("guestRoomInviteField").hidden = !!(code && invite)
    $("guestRoomInvite").value = invite
    setNetStatus(
      code && invite
        ? watch ? "确认加入后将以游客身份观战。" : "确认加入后，可选择参赛或观战。"
        : "粘贴房主的房间邀请链接，或输入房间名称和邀请口令。",
    )
    $(code && invite ? "pilotName" : "guestRoomInvite").focus()
  }
  function joinInvitedGuest() {
    let code = cleanRoomCode($("joinCode").value)
    let invite = $("guestRoomInvite").value.trim()
    if (/^https?:/i.test(invite)) {
      try {
        const link = new URL(invite)
        if (link.origin !== location.origin || link.pathname !== "/") throw Error()
        code = cleanRoomCode(link.searchParams.get("room"))
        online.inviteWatch = link.searchParams.get("spectate") === "1"
        invite = new URLSearchParams(link.hash.slice(1)).get("invite") || ""
      } catch {
        setNetStatus("请使用本服房主复制的房间邀请链接。", true)
        return
      }
    }
    if (!validRoomCode(code) || !/^[a-zA-Z0-9_-]{1,128}$/.test(invite)) {
      setNetStatus("请核对房间名称和邀请口令。", true)
      return
    }
    initAudio()
    connectOnline({ type: "join_guest_player", code, invite, name: cleanPilotName($("pilotName").value), spectating: !!online.inviteWatch })
  }
  function openPilotInvite(code, session = null) {
    watchInvite = false
    watchResume = null
    online.inviteWatch = false
    resetWatchDialog()
    online.inviteCode = code
    online.inviteResume = session
    online.inviteResumeRetries = 0
    openOnline()
    $("joinCode").value = code
    $("pilotName").value = platformName(0)
    setNetStatus("登录账号后即可加入此房间。")
    $("pilotName").focus({ preventScroll: true })
    $("pilotName").select()
  }
  function joinOnlineRoom() {
    if (online.connecting || online.connected || online.authAttempt) return
    if ($("joinDialog").dataset.homeJoin === "true") return joinHomeRoom($("joinRoomBtn").hidden)
    if (online.guestEntry) return joinInvitedGuest()
    const code = cleanRoomCode($("joinCode").value)
    if (watchInvite) {
      joinWatchInvite(code)
      return
    }
    if (!validRoomCode(code)) {
      setNetStatus("请输入 1–128 字符的房间名称。", true)
      $("joinCode").focus()
      return
    }
    const name = cleanPilotName($("pilotName").value) || "Player 1"
    initAudio()
    rememberCallsign(name)
    const request = { type: "join", code, name }
    if ($("joinDialog").dataset.allowCreate !== "true") request.existingOnly = true
    online.inviteCode = online.inviteCode === code ? code : ""
    online.inviteName = online.inviteCode ? name : ""
    if (online.inviteCode && online.inviteResume?.code === code) {
      request.token = online.inviteResume.token
      online.code = code
      online.token = request.token
      online.retryAt = performance.now()
      online.retries = 0
    } else online.inviteResume = null
    try {
      sessionStorage.removeItem("leqra.kicked")
    } catch (_) {}
    connectOnline(request)
  }
  function openWatchInvite(code, session = null) {
    online.inviteResume = null
    online.inviteName = ""
    watchInvite = true
    watchResume = session
    online.inviteCode = code
    online.inviteWatch = true
    openOnline()
    $("joinDialog").querySelector(".eyebrow").textContent = "观战邀请"
    $("joinTitle").textContent = "观战此房间"
    $("joinRoomBtn").firstElementChild.textContent = "开始观战"
    $("joinCode").value = code
    $("joinCode").readOnly = true
    setNetStatus("使用已登录的账号观战。")
    $("pilotName").focus({ preventScroll: true })
    $("pilotName").select()
  }
  function joinWatchInvite(code) {
    const name = cleanPilotName($("pilotName").value)
    if (!name) {
      setNetStatus("请先登录账号，再以观战者身份进入。", true)
      $("pilotName").focus()
      return
    }
    if (!validRoomCode(code)) {
      setNetStatus("此观战链接没有有效的房间名称。", true)
      return
    }
    rememberCallsign(name)
    online.inviteCode = code
    online.inviteWatch = true
    const request = { type: "join", code, name, spectating: true, existingOnly: true }
    if (watchResume?.code === code) request.token = watchResume.token
    connectOnline(request)
  }
  function syncPendingSpectatorRole(r) {
    if (!rolePending) return
    const player = roomMembers(r).find((p) => p.member === rolePending.member)
    if (!player || !!player.spectating === rolePending.spectating) rolePending = false
  }
  function setPlayerSpectating(player, value) {
    if (!player || rolePending) return
    if (!value && (survivalSeatLocked() || roomData()?.players.length >= roomCapacity())) {
      toast(
        survivalSeatLocked() ? "此轮生存挑战结束后可加入小队。" : "小队已满。可继续观战，或请房主更换席位。",
        3,
      )
      return
    }
    if (mode === "online") {
      const r = roomData()
      if (r?.awayMatch || (r?.matchmaking && !value)) {
        toast(r?.awayMatch ? "请等待队伍返回。" : "新加入此匹配对战的成员只能观战。", 3)
        return
      }
      clearInput()
      sendOnlineInput(true)
      const request = { type: "spectate", target: player.id, member: player.member, spectating: value }
      if (!sendOnline(request)) {
        toast("请重新连接后再更改身份。", 3)
        return
      }
      rolePending = request
      syncSpectators()
      setTimeout(() => {
        if (rolePending === request) {
          rolePending = false
          syncSpectators()
        }
      }, 6000)
      return
    }
    const p = localRoom.players.find((p) => p.id === player.id && p.member === player.member)
    if (!p || p.kind === "bot" || p.spectating === value) return
    const id = value
      ? localRoom.nextViewer++
      : Array.from({ length: MAX_TANKS }, (_, n) => n).find(
          (n) => !localRoom.players.some((p) => !p.spectating && p.id === n),
        )
    if (id === undefined) {
      toast("8 个坦克席位均已占用，可继续观战或交换席位。", 3)
      return
    }
    moveLocalMember(p, id, value, value ? p.team : nextRoomTeam(localRoom.players))
    refreshLocalRoles()
  }
  function clearLocalSeat(id) {
    // Capture the departing participant's score before this disposable seat can
    // be cleared or reused. Completed match reports are already frozen.
    if (!localMatchReport) {
      const row = tanks.find((t) => t.id === id)?.statsRow
      if (row) row.score = scores[id] || 0
    }
    dropLocalFlags(id)
    tanks = tanks.filter((t) => t.id !== id)
    bullets = bullets.filter((b) => b.owner !== id)
    for (const b of bullets) if (b.target === id) b.target = -1
  }
  function moveLocalMember(p, id, watch, team = p.team, score = null) {
    const autoColor = !(Number.isInteger(p.colorIndex) && p.colorIndex >= 0 && p.colorIndex < MAX_TANKS)
    if (watch && !p.spectating && localRoom.rules.teamMode === "ffa" && !(p.team > 0) && autoColor)
      p.spectatorColor = teamColor(p.id, p.team, p.colorIndex)
    if (!watch || !autoColor) delete p.spectatorColor
    const old = p.id
    if (!p.spectating) clearLocalSeat(old)
    p.id = id
    p.spectating = watch
    p.team = team
    if (localRoom.self === old) localRoom.self = id
    if (p.kind === "human")
      for (const other of localRoom.players)
        if (other.kind === "local" && other.owner === old) other.owner = id
    if (!watch) {
      const allies = localRoom.players.filter(
        (other) => !other.spectating && other !== p && p.team > 0 && other.team === p.team,
      )
      scores[id] = score === null ? Math.max(0, ...allies.map((a) => scores[a.id] || 0)) : score
      if (!["menu", "matchOver"].includes(phase)) {
        const t = newTank(id, 0)
        t.alive = false
        t.invulnerable = 0
        t.respawnTime = objectiveMode() && !suddenDeath() ? currentRules().respawnSeconds : 0
        t.spawnSerial = ++localRoom.nextMember * 10000
        bindLocalTankStats(t)
        tanks.push(t)
      }
    }
  }
  function refreshLocalRoles() {
    clearInput()
    if (["menu", "matchOver"].includes(phase)) resetPreviewIfLobby()
    renderOnlineRoom()
    updateHUD(true)
    resize()
  }
  function toggleMyRole() {
    setPlayerSpectating(roomMember(localPlayerID()), !isSpectating())
  }
  function cancelSwap() {
    swapPending = null
    if ($("swapDialog")?.open) $("swapDialog").close()
    if ($("confirmSwapBtn")) $("confirmSwapBtn").disabled = false
  }
  function requestSwap(viewer) {
    const r = roomData()
    if (!isRoomHost() || !viewer?.spectating) return
    if (survivalSeatLocked(r)) {
      toast("此轮生存挑战结束后可交换小队席位。", 3)
      return
    }
    const targets = r.players.filter((p) => p.kind !== "bot")
    if (!targets.length) {
      toast("移除一名机器人，为此观战者腾出席位。", 3)
      return
    }
    clearInput()
    sendOnlineInput(true)
    swapPending = { id: viewer.id, member: viewer.member }
    $("swapViewerName").innerHTML =
      roomPlayerIdentityHTML(viewer, r) + " 将占用所选席位，当前玩家将转为观战。"
    const sel = $("swapTarget")
    sel.replaceChildren(
      ...targets.map((p) => {
        const o = document.createElement("option"),
          identity = roomPlayerIdentity(p, r)
        o.value = p.id + ":" + p.member
        o.textContent =
          identity.label + (p.id === r.host ? "，房主" : "") + ", " + (p.team ? teamName(p.team) : "自由混战")
        o.style.color = paintColor(identity.color)
        return o
      }),
    )
    $("swapNotice").textContent = suddenDeath()
      ? "突然死亡正在进行。换入的玩家须等待下一局，不会获得额外生命。"
      : objectiveMode()
        ? "换入的玩家将在常规延迟后重生，不会接手武器或场上的坦克。"
        : "回合进行时，换入的玩家须等待下一回合，不会接手武器或获得额外生命。"
    $("confirmSwapBtn").disabled = false
    $("swapDialog").showModal()
  }
  function confirmSwap() {
    const r = roomData(),
      pending = swapPending
    if (!pending || !isRoomHost()) return
    if (survivalSeatLocked(r)) {
      cancelSwap()
      toast("此轮生存挑战结束后可交换小队席位。", 3)
      return
    }
    const [id, member] = $("swapTarget").value.split(":").map(Number),
      target = r.players.find((p) => p.id === id && p.member === member),
      viewer = r.spectators?.find((p) => p.id === pending.id && p.member === pending.member)
    if (!target || !viewer) {
      cancelSwap()
      toast("房间已变化，请重新选择玩家。", 3)
      return
    }
    if (mode === "online") {
      if (
        sendOnline({ type: "swap", target: id, member, spectator: viewer.id, spectatorMember: viewer.member })
      ) {
        $("confirmSwapBtn").disabled = true
        setTimeout(() => {
          if (swapPending === pending) {
            cancelSwap()
            toast("请检查最新的房间阵容后重试。", 3)
          }
        }, 6000)
      }
      return
    }
    const active = localRoom.players.find((p) => p.member === member),
      incoming = localRoom.players.find((p) => p.member === viewer.member),
      team = active.team,
      score = scores[id] || 0
    moveLocalMember(active, localRoom.nextViewer++, true)
    moveLocalMember(incoming, id, false, team, score)
    cancelSwap()
    refreshLocalRoles()
  }
  function spectatorRow(p, r) {
    const row = document.createElement("div")
    row.className = "spectator-row"
    row.dataset.spectator = p.id
    const info = document.createElement("div")
    info.className = "spectator-person"
    const name = document.createElement("strong"),
      identity = roomPlayerIdentity(p, r)
    name.textContent = identity.label
    name.style.color = paintColor(identity.color)
    name.style.fontWeight = isDeviceLocalPilot(p, r) ? "700" : "400"
    const note = document.createElement("span")
    note.textContent =
      (p.guestAgent ? "游客 Agent，" : p.id === r.host ? "HOST, " : "") + (p.connected ? "观战中" : "重连中")
    info.append(name, note)
    row.append(info)
    const actions = document.createElement("div")
    actions.className = "spectator-actions"
    if (!p.waitingAgent && (p.id === localPlayerID() || (p.kind === "local" && p.owner === localPlayerID()))) {
      const play = document.createElement("button")
      play.type = "button"
      play.className = "secondary"
      play.textContent = "返回参赛席"
      play.dataset.spectatorPlay = p.id
      play.disabled =
        survivalSeatLocked(r) ||
        !!r.matchmaking ||
        !!r.awayMatch ||
        r.players.length >= roomCapacity(r.rules) ||
        rolePending ||
        (mode === "online" && !online.connected)
      if (r.matchmaking) play.textContent = "仅可观战"
      play.onclick = () => setPlayerSpectating(p, false)
      actions.append(play)
    }
    if (isRoomHost()) {
      const swap = document.createElement("button")
      swap.type = "button"
      swap.className = "secondary"
      swap.textContent = "交换"
      swap.dataset.swapViewer = p.id
      swap.setAttribute("aria-label", "交换 " + p.name + " 与场上玩家的席位")
      swap.disabled =
        survivalSeatLocked(r) ||
        p.waitingAgent ||
        !p.connected ||
        !r.players.some((p) => p.kind !== "bot") ||
        (mode === "online" && !online.connected)
      swap.onclick = () => requestSwap(p)
      actions.append(swap)
      if (p.id !== localPlayerID()) actions.append(makeKickButton(p))
    }
    row.append(actions)
    return row
  }
  function syncSpectatingHUD() {
    if (!$("spectatorBanner")) return
    const spectating = isSpectating(),
      changed = document.body.classList.contains("spectating") !== spectating
    document.body.classList.toggle("spectating", spectating)
    const live = !["menu", "onlineLobby", "matchOver"].includes(phase),
      r = roomData()
    $("spectatorBanner").hidden = !spectating || !live
    const waiting = !!roomMember(localPlayerID(), r)?.waitingAgent
    $("spectatorPlayBtn").hidden = waiting
    $("watchingCaption").innerHTML =
      localPilotIdentityHTML(0) +
      (waiting ? " 下场备战" : " 正在观战") +
      (secondaryMember() && !secondaryMember().spectating
        ? ". " + localPilotIdentityHTML(1) + " 正在对战。"
        : ".")
    $("spectatorPlayBtn").disabled =
      survivalSeatLocked(r) ||
      !!r?.matchmaking ||
      !!r?.awayMatch ||
      (r?.players.length || 0) >= roomCapacity(r?.rules || currentRules()) ||
      rolePending ||
      (mode === "online" && !online.connected)
    $("spectatorPlayBtn").textContent = survivalSeatLocked(r)
      ? "下一局"
      : r?.matchmaking
        ? "仅可观战"
        : r?.awayMatch
          ? "队伍未归"
          : (r?.players.length || 0) >= roomCapacity(r?.rules || currentRules())
            ? "战场已满"
            : "返回参赛席"
    if (changed) resize()
  }
  function roomRoleHelpText(player, r) {
    const spectating = !!player?.spectating,
      infinity = !!r.rules.infinity
    return survivalSeatLocked(r) && spectating
      ? "小队在本轮挑战期间锁定，结束后可重新加入。"
      : r.awayMatch
        ? "此阵容将保留至队伍返回。"
        : r.matchmaking && spectating
          ? "匹配对战期间无法补充坦克。可继续观战或返回队伍。"
          : infinity
            ? spectating
              ? r.players.length >= roomCapacity(r.rules)
                ? "战场已满。请在房间等待，或请房主交换席位。"
                : "返回参赛席后即可进入战场。"
              : r.infinityPublic
                ? "可留在房间大厅，同时保留房间成员身份。"
                : "可在房间内切换至观战并跟随坦克。"
            : spectating
              ? r.players.length >= roomCapacity(r.rules)
                ? "战场已满。可继续观战，或请房主交换席位。"
                : "返回参赛席后可加入对战。"
              : "在房间内切换至观战。"
  }
  function syncRoomRole(player, r, label, help, button) {
    const spectating = !!player?.spectating
    $(label).innerHTML = roomPlayerIdentityHTML(player, r) + (player?.waitingAgent ? " 下场备战" : spectating ? " 正在观战" : " 已获得坦克席位")
    $(help).textContent = player?.waitingAgent ? "准备好后，整场对战结束且有空位时会自动入席。" : roomRoleHelpText(player, r)
    $(button).textContent = rolePending
      ? "正在切换…"
      : spectating && r.matchmaking
        ? "仅可观战"
        : spectating
          ? "返回参赛席"
          : "观战"
    $(button).disabled =
      !player ||
      (survivalSeatLocked(r) && spectating) ||
      !!r.awayMatch ||
      (!!r.matchmaking && spectating) ||
      rolePending ||
      (spectating && r.players.length >= roomCapacity(r.rules)) ||
      (mode === "online" && !online.connected)
  }
  function syncSpectators() {
    if (!$("spectatorsBtn")) return
    const r = roomData()
    $("spectatorsBtn").hidden = mode === "online" ? !online.roomData : !r?.spectators?.length
    syncWaitingAgents(r)
    if (!r) return
    const me = roomMember(localPlayerID(), r),
      local = secondaryMember(),
      spectators = r.spectators || []
    $("roomRoleStrip").hidden = !me?.spectating
    $("toggleSpectateBtn").hidden = !me?.spectating || !!me.waitingAgent
    syncRoomRole(me, r, "roomRoleLabel", "roomRoleHelp", "toggleSpectateBtn")
    $("menuSpectateBtn").hidden = !!me?.waitingAgent
    $("menuSpectateBtn").textContent = $("toggleSpectateBtn").textContent
    $("menuSpectateBtn").disabled = $("toggleSpectateBtn").disabled
    $("menuSpectateBtn").setAttribute("aria-pressed", String(!!me?.spectating))
    $("roomP2RoleStrip").hidden = !local?.spectating
    if (local?.spectating) syncRoomRole(local, r, "roomP2RoleLabel", "roomP2RoleHelp", "toggleP2SpectateBtn")
    const infinity = !!r.rules.infinity
    $("spectatorsBtn").textContent = "观战者 " + spectators.length
    $("spectatorsBtn").setAttribute("aria-label", "显示 " + spectators.length + " spectators")
    const key = JSON.stringify([
      spectators,
      survivalSeatLocked(r),
      roomCapacity(r.rules),
      !!r.matchmaking,
      !!r.awayMatch,
      r.host,
      r.players.map((p) => [p.id, p.member, p.name, p.kind, p.team]),
      localPlayerID(),
      !!rolePending,
      online.connected,
    ])
    if (key !== lastSpectatorUI) {
      lastSpectatorUI = key
      $("spectatorList").replaceChildren(...spectators.map((p) => spectatorRow(p, r)))
      $("noSpectators").hidden = !!spectators.length
    }
    // The dialog caches its rows separately from the active roster. Queue and
    // pending-removal locks still need reconciliation on every room refresh.
    const kickDisabled = roomKickDisabled(r)
    for (const button of $("spectatorList").querySelectorAll("[data-kick-target]"))
      button.disabled = kickDisabled
    if (swapPending && !spectators.some((p) => p.id === swapPending.id && p.member === swapPending.member))
      cancelSwap()
    if ($("spectatorsDialog").open && !isRoomHost()) cancelSwap()
    $("spectatorLimit").textContent =
      "最多 " +
      roomCapacity(r.rules) +
      " 辆坦克和 " +
      (r.maxSpectators || 16) +
      " spectators. " +
      (infinity ? "在完整排行榜中选择要跟随的坦克。" : "观战不占用坦克席位。")
    syncSpectatingHUD()
  }
  let lastWaitingAgentUI = ""
  function syncWaitingAgents(r) {
    const button = $("waitingAgentsBtn"), dialog = $("waitingAgentsDialog")
    if (!button || !dialog) return
    const waiting = r?.waitingAgents || []
    button.hidden = !waiting.length
    button.textContent = "下场备战 " + waiting.length
    if (!waiting.length && dialog.open) dialog.close()
    const kickDisabled = roomKickDisabled(r)
    const key = JSON.stringify([waiting, r?.host, localPlayerID(), kickDisabled])
    if (key === lastWaitingAgentUI) return
    lastWaitingAgentUI = key
    $("waitingAgentsList").replaceChildren(...waiting.map((p) => {
      const row = document.createElement("div"),
        info = document.createElement("div"),
        name = document.createElement("strong"),
        status = document.createElement("span")
      row.className = "spectator-row"
      info.className = "spectator-person"
      name.textContent = p.name
      status.textContent = !p.connected ? "重连中" : p.nextReady ? "已准备" : p.nextScript ? "待准备" : "待上传脚本"
      info.append(name, status)
      row.append(info)
      if (isRoomHost()) row.append(makeKickButton(p))
      return row
    }))
  }
  function initSpectators() {
    const actions = document.createElement("div")
    actions.id = "roomRoleStrip"
    actions.className = "room-role-strip"
    actions.hidden = true
    actions.innerHTML =
      '<div><strong id="roomRoleLabel"></strong><p id="roomRoleHelp"></p></div>'
    $("roomRoster").before(actions)
    const localActions = document.createElement("div")
    localActions.id = "roomP2RoleStrip"
    localActions.className = "room-role-strip"
    localActions.hidden = true
    localActions.innerHTML =
      '<div><strong id="roomP2RoleLabel"></strong><p id="roomP2RoleHelp"></p></div><button id="toggleP2SpectateBtn" type="button" class="secondary">返回参赛席</button>'
    actions.after(localActions)
    const head = document.createElement("button")
    head.id = "spectatorsBtn"
    head.type = "button"
    head.className = "spectators-button"
    head.textContent = "观战者 0"
    head.hidden = mode !== "online" || !online.roomData
    $("soundBtn").before(head)
    $("waitingAgentsBtn").onclick = () => {
      clearInput()
      sendOnlineInput(true)
      syncWaitingAgents(roomData())
      if (!($("waitingAgentsBtn").hidden || $("waitingAgentsDialog").open)) $("waitingAgentsDialog").showModal()
    }
    const menu = document.createElement("button")
    menu.id = "menuSpectateBtn"
    menu.type = "button"
    menu.className = "secondary"
    menu.textContent = "观战"
    $("onlineReturnBtn").after(menu)
    const banner = document.createElement("div")
    banner.id = "spectatorBanner"
    banner.className = "spectator-banner"
    banner.hidden = true
    banner.innerHTML =
      '<span id="watchingCaption">观战中</span><button id="spectatorPlayBtn" class="secondary" type="button">返回参赛席</button>'
    wrap.append(banner)
    const dialogs = document.createElement("div")
    dialogs.innerHTML = `<dialog id="spectatorsDialog" class="spectator-dialog" aria-labelledby="spectatorsTitle"><div class="dialog-heading"><div><div class="eyebrow">房间成员</div><h2 id="spectatorsTitle">观战者</h2></div><button class="secondary" type="button" id="closeSpectatorsBtn">关闭</button></div><p id="spectatorLimit"></p><p id="noSpectators">暂时无人观战。</p><div id="spectatorList" class="spectator-list"></div></dialog><dialog id="swapDialog" class="spectator-dialog swap-dialog" aria-labelledby="swapTitle"><div class="eyebrow">房主管理</div><h2 id="swapTitle">交换玩家席位</h2><p id="swapViewerName"></p><label class="field-label" for="swapTarget">选择要转为观战的场上玩家</label><select id="swapTarget" class="net-input"></select><p id="swapNotice"></p><div class="kick-actions"><button id="cancelSwapBtn" type="button" class="secondary">取消</button><button id="confirmSwapBtn" type="button" class="primary">交换席位</button></div></dialog>`
    document.body.append(dialogs)
    $("toggleSpectateBtn").onclick =
      $("menuSpectateBtn").onclick =
      $("spectatorPlayBtn").onclick =
        toggleMyRole
    $("toggleP2SpectateBtn").onclick = () => setPlayerSpectating(secondaryMember(), false)
    $("spectatorsBtn").onclick = () => {
      clearInput()
      if ($("infiniteArena")?.open) window.leqraInfinity?.resetControls()
      sendOnlineInput(true)
      syncSpectators()
      $("spectatorsDialog").showModal()
    }
    $("closeSpectatorsBtn").onclick = () => $("spectatorsDialog").close()
    $("cancelSwapBtn").onclick = cancelSwap
    $("confirmSwapBtn").onclick = confirmSwap
    $("swapDialog").addEventListener("cancel", (e) => {
      e.preventDefault()
      cancelSwap()
    })
  }

  function arenaKeyBlocked(e) {
    if (typeof settingsResetActive !== "undefined" && settingsResetActive) return true
    if (window.bojiHome?.isHome() && !document.querySelector("dialog[open]")) return true
    const { tagName, type, isContentEditable } = e.target
    return (
      e.defaultPrevented ||
      composingKey(e) ||
      bindingCapture ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      ["SELECT", "TEXTAREA"].includes(tagName) ||
      isContentEditable ||
      (tagName === "INPUT" && !["button", "submit", "reset", "checkbox", "radio", "range"].includes(type)) ||
      (["Enter", "NumpadEnter", "Space"].includes(e.code) &&
        ["A", "BUTTON", "INPUT", "SUMMARY"].includes(tagName))
    )
  }
  // All input paths (keyboard, mouse, multi-touch, focus loss) share the same cleanup.
  const directAim = { active: false, id: null, angle: 0, independent: false }
  const fireDrag = { id: null, x: 0, y: 0, active: false }
  function clearDirectAim() {
    directAim.active = false
    directAim.independent = false
    directAim.id = null
  }
  window.addEventListener("keydown", (e) => {
    if (arenaKeyBlocked(e)) return
    // Fullscreen and sound work throughout menus; text entry and binding capture retain their keys.
    if (e.code === "KeyF") {
      e.preventDefault()
      if (!e.repeat) toggleFullscreen()
      return
    }
    if (e.code === "KeyM") {
      e.preventDefault()
      if (!e.repeat) toggleSound()
      return
    }
    if (e.target.tagName === "INPUT") return
    if (
      $("swapDialog")?.open ||
      $("spectatorsDialog")?.open ||
      $("kickDialog").open ||
      $("joinDialog").open ||
      [...document.querySelectorAll(".feature-dialog")].some((d) => d.open)
    )
      return
    if (["Escape", "KeyP"].includes(e.code)) {
      e.preventDefault()
      if (!e.repeat) togglePause()
      return
    }
    if (["menu", "matchOver", "paused", "onlineLobby"].includes(phase) || (mode === "online" && online.menu))
      return
    if (isControlKey(e.code)) {
      e.preventDefault()
      if (e.repeat && !keys.has(e.code) && isWeaponKey(e.code)) return
      const fresh = !keys.has(e.code),
        wasFire = primaryFireHeld(),
        wasSecond = secondaryFireHeld()
      keys.add(e.code)
      if (
        fresh &&
        !directAim.independent &&
        ["forward", "reverse", "left", "right"].some((action) => keyForAction(0, action, e.code))
      )
        clearDirectAim()
      if (fresh && isWeaponKey(e.code)) {
        if (primaryFireKey(e.code) && !wasFire) firePresses.add(localPlayerID())
        const second = secondaryID()
        if (second !== undefined && keyForAction(1, "fire", e.code) && !wasSecond) firePresses.add(second)
        if (mode === "online") sendOnlineInput(true)
      }
    }
  })
  window.addEventListener("keyup", (e) => {
    if (keys.delete(e.code) && isWeaponKey(e.code) && mode === "online") sendOnlineInput(true)
  })
  function cacheStickGeometry() {
    const r = $("stickBase").getBoundingClientRect()
    stick.cx = r.left + r.width / 2
    stick.cy = r.top + r.height / 2
    stick.max = Math.max(24, Math.min(r.width, r.height) * 0.375)
  }
  function stickMove(e) {
    if (!directAim.independent) clearDirectAim()
    if (!stick.cx && !stick.cy) cacheStickGeometry()
    const dx = e.clientX - stick.cx,
      dy = e.clientY - stick.cy,
      length = Math.hypot(dx, dy),
      max = stick.max || 36,
      factor = length > max ? max / length : 1
    stick.x = (dx * factor) / max
    stick.y = (dy * factor) / max
    stick.mag = Math.min(1, length / max)
    $("stickKnob").style.transform = `translate(${dx * factor}px,${dy * factor}px)`
  }
  function capturePointer(el, id) {
    try {
      el.setPointerCapture?.(id)
      return el.hasPointerCapture?.(id) !== false
    } catch (_) {
      return false
    }
  }
  $("stickZone").addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || stick.id !== null) return
    e.preventDefault()
    initAudio()
    if (!directAim.independent) clearDirectAim()
    stick.id = e.pointerId
    stick.assisted = e.pointerType === "touch" || e.pointerType === "pen"
    cacheStickGeometry()
    capturePointer($("stickZone"), e.pointerId)
    stickMove(e)
  })
  window.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerId === stick.id) {
        e.preventDefault()
        stickMove(e)
      }
    },
    true,
  )
  function endStick(e) {
    if (e.pointerId !== stick.id) return
    stick.id = null
    stick.assisted = false
    stick.x = stick.y = stick.mag = 0
    stick.cx = stick.cy = 0
    $("stickKnob").style.transform = "translate(0,0)"
    if (e.type === "pointerup") primeAudioUnlock(e)
    if (mode === "online") sendOnlineInput(true)
  }
  $("stickZone").addEventListener("pointerup", endStick)
  $("stickZone").addEventListener("pointercancel", endStick)
  $("stickZone").addEventListener("lostpointercapture", endStick)
  function beginPointerFire(e, element) {
    if (e.pointerType === "mouse" && combatPrefs.mouseFire === false) return
    e.preventDefault()
    initAudio()
    const secondary = e.pointerType === "mouse" && hardwareUsesP2(),
      was = secondary ? secondaryFireHeld() : primaryFireHeld()
    if (
      element === $("fireBtn") &&
      (e.pointerType === "touch" || e.pointerType === "pen") &&
      fireDrag.id === null
    ) {
      const rect = element.getBoundingClientRect()
      Object.assign(fireDrag, {
        id: e.pointerId,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        active: false,
        reach: Math.min(24, Math.max(0, Math.min(rect.width, rect.height) / 2 - 17)),
      })
      updatePointerFireAim(e)
    }
    firePointers.add(e.pointerId)
    if (e.pointerType === "mouse") (mouseAim.firePointers ??= new Set()).add(e.pointerId)
    if (!was) {
      if (e.pointerType === "mouse") mouseAim.firePressed = true
      else firePresses.add(localPlayerID())
    }
    capturePointer(element, e.pointerId)
    if (!secondary) $("fireBtn").classList.add("held")
    if (!was && mode === "online") sendOnlineInput(true)
  }
  function updatePointerFireAim(e) {
    const dx = e.clientX - fireDrag.x,
      dy = e.clientY - fireDrag.y,
      direction = Net.fireAimDirection(dx, dy)
    if (!direction) return false
    e.preventDefault()
    fireDrag.active = true
    directAim.active = true
    directAim.independent = true
    directAim.id = null
    directAim.angle = Math.atan2(direction.y, direction.x)
    const offset = Net.fireAimOffset(dx, dy, fireDrag.reach)
    $("fireBtn").style.setProperty("--fire-aim-x", offset.x + "px")
    $("fireBtn").style.setProperty("--fire-aim-y", offset.y + "px")
    return true
  }
  $("fireBtn").addEventListener("pointerdown", (e) => {
    if (e.button === 0) beginPointerFire(e, $("fireBtn"))
  })
  window.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerId !== fireDrag.id || phase !== "playing") return
      if (!updatePointerFireAim(e)) return
      if (mode === "online") sendOnlineInput(true)
    },
    true,
  )
  function endFire(e) {
    const pending = e.pointerId === fireDrag.id
    if (pending) {
      if (fireDrag.active && e.type === "pointercancel") clearDirectAim()
      fireDrag.id = null
      fireDrag.active = false
      $("fireBtn").style.setProperty("--fire-aim-x", "0px")
      $("fireBtn").style.setProperty("--fire-aim-y", "0px")
    }
    mouseAim.firePointers?.delete(e.pointerId)
    const held = firePointers.delete(e.pointerId)
    if (!held && !pending) return
    if (firePointers.size <= (hardwareUsesP2() ? mouseAim.firePointers?.size || 0 : 0))
      $("fireBtn").classList.remove("held")
    if (e.type === "pointerup") primeAudioUnlock(e)
    if (mode === "online") sendOnlineInput(true)
  }
  $("fireBtn").addEventListener("pointerup", endFire)
  $("fireBtn").addEventListener("pointercancel", endFire)
  $("fireBtn").addEventListener("lostpointercapture", endFire)
  function tapFire() {
    if (phase !== "playing" || primaryFireHeld()) return
    initAudio()
    if (mode !== "online") {
      firePresses.add(localPlayerID())
      return
    }
    if (!online.connected || online.menu || online.spectating) return
    const controls = onlineControls()
    sendOnlineInput(true, { ...controls, fire: true })
    sendOnlineInput(true, controls)
  }
  $("fireBtn").addEventListener("click", (e) => {
    // Native keyboard and assistive activation has no pointer press to fire from.
    if (e.detail === 0) tapFire()
  })
  // WebKit occasionally loses element-level pointer capture during a two-finger
  // joystick + fire gesture. Window-level release handlers prevent stuck inputs.
  window.addEventListener(
    "pointerup",
    (e) => {
      endStick(e)
      endFire(e)
    },
    true,
  )
  window.addEventListener(
    "pointercancel",
    (e) => {
      endStick(e)
      endFire(e)
    },
    true,
  )
  $("touchControls").addEventListener("contextmenu", (e) => e.preventDefault())
  canvas.addEventListener("contextmenu", (e) => e.preventDefault())
  function directAimPoint(e, nearOnly = false) {
    if (phase !== "playing" || survivalBreak() || (mode === "online" && (!online.connected || online.menu)))
      return null
    const t = controlledTank()
    if (!t?.alive) return null
    const r = canvas.getBoundingClientRect(),
      x = e.clientX - r.left,
      y = e.clientY - r.top
    const dx = x - offsetX - t.x * scale,
      dy = y - offsetY - t.y * scale,
      length = Math.hypot(dx, dy)
    if (
      !Number.isFinite(length) ||
      x < 0 ||
      y < 0 ||
      x >= cssW ||
      y >= cssH ||
      length < 2 ||
      (nearOnly && length > Math.max(64, 3 * (t.r || 17) * scale))
    )
      return null
    return Math.atan2(dy, dx)
  }
  function updateDirectAim(e, nearOnly = false) {
    if (fireDrag.active) return false
    const angle = directAimPoint(e, nearOnly)
    if (angle === null) return false
    directAim.active = true
    directAim.independent = false
    directAim.angle = angle
    if (!hardwareUsesP2()) clearMouseAim()
    if (mode === "online") sendOnlineInput(nearOnly)
    return true
  }
  canvas.addEventListener("pointerdown", (e) => {
    if (
      !["touch", "pen"].includes(e.pointerType) ||
      e.button !== 0 ||
      directAim.id !== null ||
      !updateDirectAim(e, true)
    )
      return
    e.preventDefault()
    initAudio()
    directAim.id = e.pointerId
    capturePointer(canvas, e.pointerId)
  })
  window.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerId !== directAim.id) return
      e.preventDefault()
      updateDirectAim(e)
    },
    true,
  )
  function endDirectAim(e) {
    if (e.pointerId !== directAim.id) return
    directAim.id = null
    if (e.type === "pointercancel") {
      clearDirectAim()
      if (mode === "online") sendOnlineInput(true)
    } else if (e.type === "pointerup") {
      primeAudioUnlock(e)
      if (mode === "online") sendOnlineInput(true)
    }
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
    window.addEventListener(type, endDirectAim, true)
  function clearMouseAim() {
    if (mouseAim.active) {
      mouseAim.active = false
      canvas.classList.remove("mouse-aiming")
    }
  }
  function resetFixedMouseControls(kind) {
    let changed = false
    if (!kind || kind === "aim") {
      changed = mouseAim.active
      clearMouseAim()
    }
    if (!kind || kind === "fire") {
      changed ||= !!mouseAim.firePointers?.size
      mouseAim.firePressed = false
      for (const id of mouseAim.firePointers || []) firePointers.delete(id)
      mouseAim.firePointers?.clear()
      if (!firePointers.size) $("fireBtn").classList.remove("held")
    }
    if (changed && mode === "online") sendOnlineInput(true)
  }
  function mousePointerActive(e) {
    return (
      phase === "playing" &&
      !survivalBreak() &&
      (mode !== "online" || (online.connected && !online.menu)) &&
      mouseControlledTank()?.alive &&
      e.offsetX >= 0 &&
      e.offsetY >= 0 &&
      e.offsetX < cssW &&
      e.offsetY < cssH
    )
  }
  function updateMouseAim(e) {
    if (combatPrefs.mouseAim === false || !mousePointerActive(e)) {
      clearMouseAim()
      return false
    }
    if (!hardwareUsesP2() && fireDrag.id === null && directAim.id === null) clearDirectAim()
    // The offsets are CSS pixels on the canvas, before its world transform.
    mouseAim.x = e.offsetX
    mouseAim.y = e.offsetY
    if (!mouseAim.active) {
      mouseAim.active = true
      canvas.classList.add("mouse-aiming")
    }
    return true
  }
  function mouseAimHeading(t) {
    if (combatPrefs.mouseAim === false || !mouseAim.active) return null
    const dx = mouseAim.x - offsetX - t.x * scale,
      dy = mouseAim.y - offsetY - t.y * scale
    return dx * dx + dy * dy >= 4 ? Math.atan2(dy, dx) : null
  }
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return
    updateMouseAim(e)
    if (!(e.buttons & 1) && firePointers.has(e.pointerId)) endFire(e)
  })
  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0 || !mousePointerActive(e)) return
    updateMouseAim(e)
    canvas.focus({ preventScroll: true })
    beginPointerFire(e, canvas)
  })
  for (const type of ["pointerleave", "pointercancel"])
    canvas.addEventListener(type, (e) => {
      if (e.pointerType === "mouse") {
        clearMouseAim()
        endFire(e)
      }
    })
  canvas.addEventListener("lostpointercapture", endFire)
  // Dialogs and the sidebar are part of the match too. Keep single-finger
  // scrolling and independent pointer controls, but prevent browser zoom and
  // native selection/callouts on non-editable mobile match surfaces.
  // Register blocking listeners only during a match, including pause/breaks.
  function preventMatchPinch(e) {
    if (matchTouchLocked && e.cancelable && (e.type.startsWith("gesture") || e.touches?.length > 1))
      e.preventDefault()
  }
  function matchTextField(target) {
    return target?.isContentEditable || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA"
  }
  function clearMatchSelection() {
    if (!matchTouchLocked || !touchUI || matchTextComposing || matchTextField(document.activeElement)) return
    const selection = document.getSelection?.()
    if (selection && !selection.isCollapsed) selection.removeAllRanges()
  }
  function preventMatchSelection(e) {
    if (!matchTouchLocked || !touchUI) return
    if (e.type === "compositionstart") {
      matchTextComposing = true
      return
    }
    if (e.type === "compositionend") matchTextComposing = false
    if (matchTextField(e.target)) return
    if (e.cancelable && ["selectstart", "contextmenu", "dblclick"].includes(e.type)) e.preventDefault()
    clearMatchSelection()
  }
  function syncMatchTouchPolicy(active) {
    active = active || !!$("infiniteArena")?.open || (phase === "matchOver" && !!pendingMatchPresentation)
    // A transport retry temporarily uses the menu phase until its first snapshot.
    // Keep an existing match lock until the server reports a lobby/result or the
    // retry is abandoned; a fresh join or lobby resume never acquires this lock.
    if (
      !active &&
      matchTouchLocked &&
      mode === "online" &&
      phase === "menu" &&
      online.code &&
      online.token &&
      !online.manual
    )
      active = true
    if (active === matchTouchLocked) return
    matchTouchLocked = active
    matchTextComposing = false
    document.documentElement.classList.toggle("match-active", active)
    for (const type of ["touchmove", "gesturestart", "gesturechange", "gestureend"]) {
      if (active) document.addEventListener(type, preventMatchPinch, { capture: true, passive: false })
      else document.removeEventListener(type, preventMatchPinch, true)
    }
    for (const type of [
      "selectstart",
      "selectionchange",
      "contextmenu",
      "dblclick",
      "compositionstart",
      "compositionend",
    ]) {
      if (active) document.addEventListener(type, preventMatchSelection, { capture: true, passive: false })
      else document.removeEventListener(type, preventMatchSelection, true)
    }
    if (active) clearMatchSelection()
  }
  $("playBtn").addEventListener("click", startAuthorizedMatch)
  $("rematchBtn").addEventListener("click", startAuthorizedMatch)
  $("menuBtn").addEventListener("click", readyRoom)
  $("quitBtn").addEventListener("click", readyRoom)
  $("resumeBtn").addEventListener("click", togglePause)
  $("pauseBtn").addEventListener("click", togglePause)
  $("soundBtn").addEventListener("click", toggleSound)
  $("infiniteSoundBtn")?.addEventListener("click", toggleSound)
  for (const b of document.querySelectorAll("[data-mode]"))
    b.addEventListener("click", () => setMode(b.dataset.mode))
  for (const b of document.querySelectorAll("[data-difficulty]"))
    b.addEventListener("click", () => setDifficulty(b.dataset.difficulty))
  function restoreFullscreenDialogs() {
    const dialogs = [...document.querySelectorAll("dialog:modal")]
    if (!dialogs.length) return
    const focus = document.activeElement,
      top = focus?.closest("dialog:modal") || dialogs.at(-1)
    const { left, top: y, width, height } = top.getBoundingClientRect()
    if (top.contains(document.elementFromPoint(left + width / 2, y + height / 2))) return
    // WebKit can stack the fullscreen document above previously opened modals.
    // Reopen them synchronously so deferred close events still see them as open.
    const stack = dialogs
      .filter((dialog) => dialog !== top)
      .concat(top)
      .map((dialog) => [dialog, dialog.scrollTop])
    for (let i = stack.length - 1; i >= 0; i--) stack[i][0].close()
    for (const [dialog] of stack) dialog.showModal()
    if (top.contains(focus)) focus.focus({ preventScroll: true })
    for (const [dialog, scroll] of stack) dialog.scrollTop = scroll
  }
  let fullscreenTransition = false, deferredFullscreenButton = null
  async function toggleFullscreen() {
    if (fullscreenTransition) return
    fullscreenTransition = true
    syncFullscreenButtons()
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen()
      else throw Error()
      // Give the browser time to paint the new viewport and settle its top layer.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      if (WEBKIT_ENGINE) restoreFullscreenDialogs()
    } catch (_) {
      deferredFullscreenButton = null
      toast("未能切换全屏。", 3)
    } finally {
      fullscreenTransition = false
      syncFullscreenButtons()
      const button = deferredFullscreenButton
      deferredFullscreenButton = null
      if (button?.isConnected && !button.disabled && button.getClientRects().length) button.click()
    }
  }
  function deferFullscreenHeaderClick(event) {
    if (!fullscreenTransition) return
    const button = event.target.closest("button")
    if (!button?.matches('[aria-haspopup="dialog"], #spectatorsBtn, #chatBtn')) return
    event.preventDefault()
    event.stopImmediatePropagation()
    deferredFullscreenButton = button
  }
  const fullscreenButtons = [$("fullscreenBtn"), $("infiniteFullscreenBtn")].filter(Boolean)
  function syncFullscreenButtons() {
    const label = fullscreenTransition ? "正在切换全屏" : document.fullscreenElement ? "退出全屏" : "进入全屏"
    for (const button of fullscreenButtons) {
      button.hidden = !document.documentElement.requestFullscreen
      button.setAttribute("aria-busy", String(fullscreenTransition))
      button.setAttribute("aria-label", label)
      button.title = label + " (F)"
    }
  }
  $("gameHeader").addEventListener("click", deferFullscreenHeaderClick, true)
  for (const button of fullscreenButtons) button.addEventListener("click", toggleFullscreen)
  syncFullscreenButtons()
  document.addEventListener("fullscreenchange", () => {
    document.body.classList.toggle("game-fullscreen", !!document.fullscreenElement)
    syncFullscreenButtons()
    setLayout()
  })
  function focusLost() {
    clearInput()
    if (mode === "online") sendOnlineInput(true)
  }
  window.addEventListener("blur", focusLost)
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) focusLost()
  })
  window.addEventListener("pagehide", focusLost)
  function scheduleLayout() {
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(setLayout, WEBKIT_ENGINE ? 110 : 70)
  }
  window.addEventListener("resize", scheduleLayout, { passive: true })
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", scheduleLayout, { passive: true })
    window.visualViewport.addEventListener(
      "scroll",
      () => {
        if (IOS_WEBKIT) scheduleArenaResize()
      },
      { passive: true },
    )
  }
  if (WEBKIT_ENGINE) {
    window.addEventListener("orientationchange", scheduleLayout, { passive: true })
    window.addEventListener("pageshow", () => {
      clearInput()
      lastFrame = performance.now()
      accumulator = 0
      scheduleLayout()
    })
  }
  if ("ResizeObserver" in window) {
    new ResizeObserver(scheduleArenaResize).observe(wrap)
    const room = $("roomScreen"),
      bar = room.querySelector(".room-start-bar")
    new ResizeObserver(() => {
      setStyle(room, "--room-action-space", Math.ceil(bar.getBoundingClientRect().height) + "px")
    }).observe(bar)
  }
  // v3.4 presentation and final-life objective tiebreaker.
  // Match-wide counters, separate from team scores and disposable tank bodies.
  // No counters are inferred from cosmetic events; online reports come from Go.
  function beginLocalMatchStats() {
    localSurvivalCheckpoint = null
    localMatchStats = { rows: [], members: new Map(), duration: 0, limited: false }
    localMatchReport = null
    localMatchResult = null
  }
  function bindLocalTankStats(t) {
    if (!localMatchStats || localMatchReport || t.survivalEnemy) return
    const participant = localRoom.players.find((p) => !p.spectating && p.id === t.id)
    const key = participant || "legacy:" + t.id
    let row = localMatchStats.members.get(key)
    if (!row) {
      if (localMatchStats.rows.length >= 256) {
        localMatchStats.limited = true
        return
      }
      row = {
        id: localMatchStats.rows.length + 1,
        member: participant?.member || 0,
        seat: t.id,
        name: t.name,
        team: t.team,
        kind: participant?.kind || (t.human ? "human" : "bot"),
        eliminations: 0,
        deaths: 0,
        selfDestructs: 0,
        teamKills: 0,
        captures: 0,
        flagReturns: 0,
        hillSeconds: 0,
        active: false,
        winner: false,
        mixedTeams: false,
        participant,
      }
      localMatchStats.members.set(key, row)
      localMatchStats.rows.push(row)
    } else if (row.team !== t.team) row.mixedTeams = true
    row.seat = t.id
    row.team = t.team
    row.name = t.name
    row.color = t.color
    t.statsRow = row
  }
  function liveLocalStats() {
    return mode !== "online" && phase === "playing" && localMatchStats && !localMatchReport
  }
  function recordLocalDeath(t, owner) {
    if (!liveLocalStats() || !t.alive) return
    if (t.statsRow) t.statsRow.deaths++
    if (t.id === owner) {
      if (t.statsRow) t.statsRow.selfDestructs++
      return
    }
    const shooter = tanks.find((p) => p.id === owner)
    if (!shooter?.statsRow) return
    if (t.team > 0 && shooter.team === t.team) shooter.statsRow.teamKills++
    else shooter.statsRow.eliminations++
  }
  function recordLocalObjective(t, field, value = 1) {
    if (liveLocalStats() && !suddenDeath() && t?.statsRow) t.statsRow[field] += value
  }
  function finishLocalMatchStats(winner) {
    if (!localMatchStats || localMatchReport) return
    const winning = tanks.find((t) => t.id === winner)
    const players = localMatchStats.rows.map((row) => {
      const { participant, ...copy } = row
      copy.name = participant?.name || row.name
      copy.hillSeconds = Math.round(copy.hillSeconds * 100) / 100
      const tank = tanks.find((t) => t.statsRow === row)
      copy.active = !!tank
      if (tank) {
        copy.seat = tank.id
        copy.team = tank.team
        copy.score = scores[tank.id] || 0
        copy.winner = !!winning && teamKey(tank) === teamKey(winning)
      }
      return Object.freeze(copy)
    })
    localMatchReport = Object.freeze({
      mode: currentRules().mode,
      ...(localObjectives?.survival ? { survival: Object.freeze({ ...localObjectives.survival }) } : {}),
      duration: Math.round(localMatchStats.duration * 100) / 100,
      rounds: round,
      players: Object.freeze(players),
      limited: localMatchStats.limited,
    })
  }
  function matchDuration(value, decimal = false) {
    const seconds = Math.max(0, Number(value) || 0)
    if (decimal && seconds < 60) return seconds.toFixed(1) + "s"
    const whole = Math.floor(seconds)
    return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0")
  }
  function resultPilotIdentity(player) {
    const p = player || {},
      seat = p.seat ?? p.id ?? 0,
      color = p.color || teamColor(seat, p.team, p.colorIndex)
    if (p.kind === "bot" || p.bot || p.survivalEnemy || p.human === false)
      return {
        name: p.name || "Bot",
        label:
          (typeof window !== "undefined" && window.leqraCallsigns?.botName(p.name || "Bot", true)) ||
          p.name ||
          "Bot",
        color,
      }
    if (!isDeviceLocalPilot(p)) return { name: p.name || "Player 1", label: p.name || "Player 1", color }
    const index = p.kind === "local" || (mode === "duel" && seat === 1) ? 1 : 0
    return pilotIdentity(index, { ...p, color }, index === 1)
  }
  function resultPilotIdentityHTML(player) {
    const identity = resultPilotIdentity(player)
    return (
      '<span class="pilot-identity' +
      (isDeviceLocalPilot(player) ? " local-pilot" : "") +
      '" style="color:' +
      paintColor(identity.color) +
      '">' +
      escapeHTML(identity.label) +
      "</span>"
    )
  }
  function renderMatchStats(report) {
    const section = $("victoryStats")
    section.replaceChildren()
    if (!report?.players?.length) {
      section.hidden = true
      $("victorySummary").textContent = ""
      return
    }
    section.hidden = false
    const rows = report.players,
      mode = report.mode || "elimination",
      eliminations = rows.reduce((n, p) => n + p.eliminations, 0)
    const modeName =
      mode === "survival" ? "生存" : mode === "ctf" ? "夺旗" : mode === "koth" ? "占点" : "淘汰赛"
    $("victorySummary").textContent =
      modeName +
      ", " +
      matchDuration(report.duration) +
      " 对战中" +
      (mode === "elimination" ? "，" + report.rounds + " 回合" : "")
    const head = document.createElement("div")
    head.className = "match-stats-heading"
    const title = document.createElement("h3")
    title.id = "matchStatsTitle"
    title.textContent = "玩家战绩"
    const count = document.createElement("span")
    count.textContent = rows.length + " PILOTS, " + eliminations + " 击毁"
    head.append(title, count)
    section.append(head)
    const columns = [
      ["eliminations", "击毁", "击毁的敌方坦克数"],
      ["deaths", "阵亡", "对战中的全部阵亡"],
    ]
    if (rows.some((p) => p.selfDestructs > 0))
      columns.push(["selfDestructs", "自伤阵亡", "自己武器造成的阵亡"])
    if (rows.some((p) => p.teamKills > 0) || currentRules().friendlyFire)
      columns.push(["teamKills", "误伤击毁", "被友军火力击毁的队友数，不计入敌方击毁。"])
    if (mode === "ctf")
      columns.push(
        ["captures", "夺旗", "本人带回己方基地的旗帜数。"],
        ["flagReturns", "归位", "本人归位的己方旗帜数，自动归位不计。"],
      )
    if (mode === "koth")
      columns.push([
        "hillSeconds",
        "占点时间",
        "存活且无出生保护时，在己方独占据点内的时间。队友分别计时，队伍得分不会翻倍。",
      ])
    const table = document.createElement("table")
    table.className = "match-stats-table"
    table.setAttribute("aria-labelledby", "matchStatsTitle")
    table.setAttribute("role", "table")
    const thead = document.createElement("thead"),
      tr = document.createElement("tr"),
      pilotHead = document.createElement("th")
    pilotHead.scope = "col"
    pilotHead.textContent = "玩家"
    tr.append(pilotHead)
    for (const [key, label, help] of columns) {
      const th = document.createElement("th")
      th.scope = "col"
      th.textContent = label
      th.title = help
      tr.append(th)
    }
    thead.append(tr)
    table.append(thead)
    const tbody = document.createElement("tbody")
    // Stable room order rather than a kill-only ranking: objective contributions
    // matter too. Winner markers distinguish both human and bot team members.
    for (const p of rows) {
      const identity = resultPilotIdentity(p)
      const row = document.createElement("tr")
      row.dataset.statId = String(p.id)
      row.dataset.member = String(p.member)
      row.className = p.winner ? "stat-winner" : ""
      const pilot = document.createElement("th")
      pilot.scope = "row"
      pilot.className = "stat-pilot"
      const top = document.createElement("div")
      top.className = "stat-pilot-name"
      const dot = document.createElement("i")
      dot.style.background = paintColor(identity.color)
      dot.setAttribute("aria-hidden", "true")
      top.append(dot)
      const name = document.createElement("span")
      name.textContent = identity.label
      name.style.color = paintColor(identity.color)
      name.style.fontWeight = isDeviceLocalPilot(p) ? "700" : "400"
      top.append(name)
      if (p.winner) {
        const badge = document.createElement("span")
        badge.className = "stat-win-badge"
        badge.textContent = "获胜"
        badge.setAttribute("aria-label", "获胜方")
        top.append(badge)
      }
      const meta = document.createElement("span")
      meta.className = "stat-pilot-meta"
      meta.textContent =
        (p.team > 0 ? teamName(p.team) : "自由混战") +
        ", " +
        (p.kind === "bot" ? "机器人" : "玩家") +
        (!p.active ? "，曾参战" : "") +
        (p.mixedTeams ? "，已换队" : "")
      pilot.append(top, meta)
      row.append(pilot)
      for (const [key, label, help] of columns) {
        const td = document.createElement("td")
        td.dataset.label = label
        td.dataset.metric = key
        td.title = help
        td.textContent = key === "hillSeconds" ? matchDuration(p[key], true) : String(p[key] || 0)
        row.append(td)
      }
      tbody.append(row)
    }
    table.append(tbody)
    section.append(table)
    const note = document.createElement("p")
    note.id = "matchStatsNote"
    note.className = "match-stats-note"
    note.textContent =
      "只统计击毁敌方坦克。 " +
      (mode === "ctf"
        ? "夺旗和归位仅计入实际完成动作的玩家。"
        : mode === "koth"
          ? "争夺中或有出生保护时不计占点时间。队友分别计时，队伍得分不会翻倍。"
          : "统计涵盖整场对战的所有回合。") +
      " 离开坦克或转为观战不会计入阵亡。"
    if (rows.some((p) => p.mixedTeams))
      note.textContent += " 换队玩家的个人战绩会保留，标签显示其最后所在的队伍。"
    if (report.limited) note.textContent += " 参与者达到显示上限，仅列出最早的 256 名参战者。"
    section.append(note)
  }

  function canReplayOnline(r, me) {
    if (!me || !online.connected || online.restartWavePending || r.matchmaking || r.awayMatch) return false
    return r.host === localPlayerID() ? r.canStart : r.phase === "matchOver" && !me.spectating && !me.ready
  }
  function quickReplay() {
    const r = roomData()
    if (mode === "room") {
      startAuthorizedMatch()
      return
    }
    if (mode !== "online" || !r) return
    const me = roomMember(localPlayerID(), r),
      host = r.host === localPlayerID()
    if (!canReplayOnline(r, me)) return
    if (!sendOnline(host ? { type: "start" } : { type: "ready", ready: true })) {
      toast("连接不可用，请重试。", 3)
      return
    }
    if (host && r.startCountdownMs) return
    closeVictory()
    if (!host) setScreen("room")
  }
  function requestQueueRematch() {
    if (!MATCHMAKING_ENABLED) return
    const r = roomData(),
      me = r ? roomMember(localPlayerID(), r) : null
    if (
      mode !== "online" ||
      phase !== "matchOver" ||
      !r?.matchmaking ||
      !me?.hasParty ||
      matchmaking.rematchPending
    )
      return
    matchmaking.rematchPending = true
    syncResultActions()
    if (!sendOnline({ type: "rematch" })) {
      matchmaking.rematchPending = false
      syncResultActions()
      toast("连接不可用，请重连后重试。", 3)
    }
  }
  function showServerShutdown(message) {
    let d = $("shutdownDialog")
    if (!d) {
      d = document.createElement("dialog")
      d.id = "shutdownDialog"
      d.className = "shutdown-dialog"
      d.setAttribute("aria-labelledby", "shutdownTitle")
      d.innerHTML =
        '<div class="shutdown-mark" aria-hidden="true">!</div><div class="eyebrow">服务器通知</div><h2 id="shutdownTitle">服务器即将关闭</h2><p id="shutdownMessage"></p><strong>已返回主界面</strong><button class="shutdown-ack" type="button">确定</button>'
      document.body.append(d)
      d.querySelector(".shutdown-ack").onclick = () => d.close()
      d.addEventListener("cancel", (e) => {
        e.preventDefault()
        d.close()
      })
    }
    d.querySelector("#shutdownMessage").textContent = message || "BOJI 服务器即将关闭。"
    if (!d.open) d.showModal()
    d.querySelector(".shutdown-ack").focus({ preventScroll: true })
  }
  function matchResultPreview() {
    const report = mode === "online" ? online.snapshots.at(-1)?.matchStats : localMatchReport
    const state = report?.survival || survivalState(),
      winner = report?.players?.find((p) => p.winner)
    const color = winner?.color || tanks.find((t) => t.id === roundWinner)?.color || COLORS[0]
    if (survivalMode())
      return {
        top:
          state?.status === "won"
            ? "已击退全部波次"
            : "波次 " + String(state?.wave || round).padStart(2, "0"),
        main: state?.status === "won" ? "生存挑战通关" : "挑战结束",
        sub: survivalResultText(state),
        color: state?.status === "won" ? color : "#ff83bd",
      }
    return {
      top: modeLabel(),
      main: roundWinner < 0 ? "对战平局" : winnerName(roundWinner) + " 获胜",
      sub: "对战结束。",
      color: roundWinner < 0 ? "#eff2df" : color,
    }
  }
  function onlineMatchResultDelay(snapshot, previousPhase, newMap) {
    if (newMap || !["playing", "countdown", "paused", "roundOver"].includes(previousPhase)) return 0
    // Elimination already holds on the server. Reuse its event clock even when
    // replaceable snapshots skipped roundOver, so the client never holds twice.
    const events = snapshot.events || []
    let roundEnd = null,
      matchEnd = null
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.generation !== snapshot.generation || !Number.isFinite(e.tick)) continue
      if (e.type === "roundEnd") {
        roundEnd = e
        break
      }
      if (e.type === "matchEnd" && !matchEnd) matchEnd = e
    }
    const end = roundEnd || matchEnd
    if (end)
      return Math.max(0, ROUND_END_SECONDS * 1000 - Math.max(0, snapshot.tick - end.tick) * Net.STEP_MS)
    return previousPhase === "roundOver" ? 0 : ROUND_END_SECONDS * 1000
  }
  function queueMatchPresentation(present, delay = ROUND_END_SECONDS * 1000) {
    closeVictory()
    // Even an elapsed impact hold must wait for an open confirmation or End acknowledgement.
    const flightPending =
      mode === "online"
        ? online.flights?.pendingPresentation
        : typeof fire !== "undefined" && fire.flights?.pendingPresentation
    if (
      delay <= 0 &&
      !flightPending &&
      !$("actionConfirmDialog")?.open &&
      !(mode === "online" && online.endMatchPending)
    ) {
      present()
      return
    }
    // Results and scores are already authoritative. Delay only the overlay, so
    // the final impact remains visible without allowing more simulation or input.
    for (const dialog of document.querySelectorAll("dialog[open]")) {
      // A final hit must not cancel a still-valid End/Leave confirmation. The
      // results presenter already waits until an open dialog has been resolved.
      if (dialog.id === "actionConfirmDialog" && pendingGameConfirmation?.isCurrent()) continue
      dialog.close()
    }
    clearInput()
    if (mode === "online") sendOnlineInput(true)
    setScreen(null)
    pendingMatchPresentation = {
      present,
      at: performance.now() + delay,
      mode,
      report: localMatchReport,
      objectives: localObjectives,
      code: online.code,
      socket: online.socket,
      generation: online.generation,
      room: online.roomData,
      roomPhase: online.roomData?.phase,
    }
    updateHUD(true)
  }
  function flushMatchPresentation(now = performance.now()) {
    const pending = pendingMatchPresentation
    if (!pending) return
    const current =
      mode === pending.mode &&
      phase === "matchOver" &&
      (mode === "online"
        ? online.connected &&
          online.code === pending.code &&
          online.socket === pending.socket &&
          online.generation === pending.generation
        : localMatchReport === pending.report && localObjectives === pending.objectives)
    if (!current) {
      pendingMatchPresentation = null
      syncPauseButton()
      return
    }
    if (mode === "online" && online.roomData?.phase !== "matchOver") {
      // A final snapshot can beat its room metadata through the two send queues.
      // Wait for that metadata; an observed new lobby/countdown supersedes results.
      const room = online.roomData
      if (
        (room !== pending.room || room?.phase !== pending.roomPhase) &&
        ["lobby", "countdown"].includes(room?.phase)
      ) {
        pendingMatchPresentation = null
        syncPauseButton()
      }
      return
    }
    const flightPending =
      mode === "online"
        ? online.flights?.pendingPresentation
        : typeof fire !== "undefined" && fire.flights?.pendingPresentation
    if (
      now < pending.at ||
      flightPending ||
      document.querySelector?.("dialog[open]") ||
      (mode === "online" && online.endMatchPending)
    )
      return
    pendingMatchPresentation = null
    $("announcer").hidden = true
    pending.present()
  }
  function closeVictory() {
    pendingMatchPresentation = null
    if ($("victoryDialog")?.open) $("victoryDialog").close()
  }
  function resultBackToRoom() {
    const r = roomData(),
      me = r ? roomMember(localPlayerID(), r) : null
    if (mode === "online" && r?.matchmaking && me?.hasParty) {
      returnToMatchParty()
      return
    }
    closeVictory()
  }
  function syncResultActions() {
    syncRestartWaveActions()
    const replay = $("victoryAgainBtn"),
      back = $("victoryCloseBtn")
    if (!replay || !back) return
    const r = roomData(),
      me = r ? roomMember(localPlayerID(), r) : null,
      queued = mode === "online" && phase === "matchOver" && !!r?.matchmaking,
      queuedParticipant = queued && MATCHMAKING_ENABLED && !!me?.hasParty && !r.matchmaking.category
    replay.title = ""
    replay.classList.toggle("queue-rematch", queuedParticipant)
    replay.onclick = queuedParticipant ? requestQueueRematch : quickReplay
    if (queuedParticipant) {
      replay.hidden = false
      replay.disabled = !online.connected || !!me?.rematch || matchmaking.rematchPending
      replay.firstChild.textContent = me?.rematch || matchmaking.rematchPending ? "已请求再战 " : "再战 "
    } else {
      const blocked = mode === "online" && !!(r?.matchmaking || r?.awayMatch),
        guest = mode === "online" && r?.host !== localPlayerID(),
        viewer = guest && !!me?.spectating,
        countdown = mode === "online" && online.connected && r?.startCountdownMs > 0
      replay.hidden = blocked || (viewer && !countdown) || !["room", "online"].includes(mode)
      replay.disabled = mode === "online" && !canReplayOnline(r, me)
      replay.firstChild.textContent = countdown
        ? startCountdownLabel() + " "
        : guest ? (me?.ready ? "已准备 ✓ " : "准备下一局 ") : "再来一局 "
      if (countdown && !guest) replay.title = "点击将倒计时重置为 10 秒"
    }
    back.firstChild.textContent = "返回房间 "
  }
  function resultMemberMatches(row, member) {
    if (!row || !member) return false
    return row.member > 0 ? row.member === member.member : row.id === member.id
  }
  function matchResultEntries(report, matchTanks = tanks) {
    return report?.players?.length
      ? report.players.filter((p) => p.active).map((p) => ({ ...p, id: p.seat }))
      : roomData()?.players || matchTanks
  }
  function showVictory(
    winner,
    matchTanks = tanks,
    report = mode === "online" ? online.snapshots.at(-1)?.matchStats : localMatchReport,
  ) {
    const d = $("victoryDialog")
    if (!d) return
    const r = roomData(),
      me = r ? roomMember(localPlayerID(), r) : null
    syncResultActions()
    const entries = matchResultEntries(report, matchTanks),
      frozen = !!report?.players?.length
    const winning = frozen
        ? entries.find((p) => p.winner)
        : matchTanks.find((t) => t.id === winner) || entries.find((t) => t.id === winner),
      team = winning?.team || 0
    const members = winning ? entries.filter((t) => (team > 0 ? t.team === team : t.id === winner)) : []
    const identity = winning ? resultPilotIdentity(winning) : null,
      name = winning ? (team > 0 ? teamName(team) : identity.label) : "无人幸存"
    const winnerColor = paintColor(team > 0 ? teamColor(0, team) : identity?.color || COLORS[0]),
      winnerHTML =
        '<span class="pilot-identity' +
        (!team && isDeviceLocalPilot(winning) ? " local-pilot" : "") +
        '" style="color:' +
        winnerColor +
        '">' +
        escapeHTML(name) +
        "</span>"
    const owned = [me, secondaryMember()].filter(Boolean),
      localMembers = frozen
        ? entries.filter((p) => owned.some((member) => resultMemberMatches(p, member)))
        : owned.filter((p) => !p.spectating)
    const localWon = frozen
        ? localMembers.some((p) => p.winner)
        : !!winning && localMembers.some((p) => teamKey(p) === teamKey(winning)),
      localLost = winner >= 0 && localMembers.length > 0 && !localWon
    d.classList.toggle("is-defeat", localLost)
    $("victoryEyebrow").textContent = r?.matchmaking?.category ? r.matchmaking.name : "对战结果"
    $("victoryTitle").textContent = localLost ? "失败" : winner >= 0 ? name + " WINS!" : "对战平局"
    $("victoryTitle").style.color = localLost ? "#ff4f5f" : winnerColor
    $("victoryEmblem").textContent = localLost ? "☠" : "★"
    $("victoryMembers").innerHTML = localLost
      ? winnerHTML + " 获胜"
      : members.map(resultPilotIdentityHTML).join(", ")
    if (winner < 0) $("victoryMessage").textContent = "没有任何一方幸存或留在房间。"
    else if (localLost) $("victoryMessage").innerHTML = winnerHTML + " 赢得对战。再来一局？"
    else if (!localWon) $("victoryMessage").innerHTML = winnerHTML + " 赢得对战。"
    else
      $("victoryMessage").textContent = suddenDeath()
        ? "获胜方在突然死亡中幸存。"
        : objectiveMode()
          ? currentRules().mode === "ctf"
            ? "夺旗队伍赢得对战！"
            : "获胜方占领了据点！"
          : "获胜方在迷宫中坚持到最后！"
    const ranked = r?.matchmaking?.result
    if (ranked) {
      $("victoryTitle").textContent =
        ranked.status === "void"
          ? "排位对局无效"
          : ranked.winner < 0
            ? "排位平局"
            : ranked.players[ranked.winner].name + " 获胜"
      $("victoryMessage").textContent = ranked.players
        .map(
          (p) =>
            p.name +
            "，" +
            window.leqraPlatformUI.rank(p.before) +
            " → " +
            window.leqraPlatformUI.rank(p.after),
        )
        .join(" / ")
    }
    const groups = new Map()
    for (const t of entries) {
      const key = teamKey(t)
      if (!groups.has(key)) groups.set(key, t)
    }
    $("victoryScores").replaceChildren(
      ...[...groups.values()].map((t) => {
        const identity = resultPilotIdentity(t),
          color = paintColor(t.team > 0 ? teamColor(t.id, t.team, t.colorIndex) : identity.color),
          row = document.createElement("div")
        row.className = "match-result"
        row.style.setProperty("--result-color", color)
        const label = document.createElement("span")
        label.textContent = t.team > 0 ? teamName(t.team) : identity.label
        label.style.color = color
        if (!(t.team > 0)) label.style.fontWeight = isDeviceLocalPilot(t) ? "700" : "400"
        const points = document.createElement("strong")
        points.textContent = String(Number.isFinite(t.score) ? t.score : scores[t.id] || 0)
        row.append(label, points)
        return row
      }),
    )
    renderMatchStats(report)
    if (report?.mode === "survival" || survivalMode()) {
      const state = report?.survival || survivalState(),
        won = state?.status === "won"
      d.classList.toggle("is-defeat", !won)
      $("victoryEyebrow").textContent = "生存战绩"
      $("victoryTitle").textContent = won ? "生存挑战通关！" : "挑战结束"
      $("victoryTitle").style.color = won ? paintColor(teamColor(0, 1)) : "#ff4f5f"
      $("victoryEmblem").textContent = won ? "★" : "☠"
      $("victoryMembers").innerHTML = entries
        .filter((p) => !p.survivalEnemy)
        .map(resultPilotIdentityHTML)
        .join(", ")
      $("victoryMessage").textContent = survivalResultText(state)
      $("victoryScores").setAttribute("aria-label", "已击退波数")
      for (const label of $("victoryScores").querySelectorAll(".match-result > span"))
        label.textContent = "已击退波数"
    } else $("victoryScores").setAttribute("aria-label", "最终比分")
    clearInput()
    goUntil = 0
    // Completion is modal once per match, including for spectators. It never
    // auto-starts a rematch, changes a role or seizes the host's controls.
    for (const other of document.querySelectorAll("dialog[open]")) if (other !== d) other.close()
    if (!d.open) {
      d.showModal()
      $("victoryTitle").tabIndex = -1
      $("victoryTitle").focus({ preventScroll: true })
      d.scrollTop = 0
    }
  }
  let sidebarHome = null
  const sidebarPowerText = new Map()
  let headerLoan = null
  const arenaHeaderHomes = new Map()
  function syncArenaHeader() {
    const header = $("gameHeader"),
      bars = [$("arenaStatusBar"), $("infinityPreviewBar"), $("infiniteStatusbar")],
      panel = $("infinityPreviewScoreboard")
    for (const bar of [...bars, panel])
      if (!arenaHeaderHomes.has(bar))
        arenaHeaderHomes.set(bar, { parent: bar.parentElement, next: bar.nextSibling })
    const target = document.body.classList.contains("tablet-header")
      ? header.parentElement === $("infiniteHeader")
        ? $("infiniteStatusbar")
        : !$("infinityPreviewBar").hidden
          ? $("infinityPreviewBar")
          : $("arenaStatusBar")
      : null
    for (const bar of bars) {
      if (bar === target) header.insertBefore(bar, header.querySelector(".header-right"))
      else if (bar.parentElement === header) {
        const home = arenaHeaderHomes.get(bar)
        home.parent.insertBefore(bar, home.next?.parentElement === home.parent ? home.next : null)
      }
    }
    if (target === $("infinityPreviewBar")) header.insertBefore(panel, null)
    else if (panel.parentElement === header) {
      const home = arenaHeaderHomes.get(panel)
      home.parent.insertBefore(panel, home.next?.parentElement === home.parent ? home.next : null)
    }
  }
  function mountHeader(container) {
    const header = $("gameHeader"),
      chat = $("chatPanel"),
      sidebar = $("sidebarBtn")
    if (header.parentElement === container) return
    closeChat()
    headerLoan = {
      home: header.parentElement,
      next: header.nextSibling,
      chatHome: chat.parentElement,
      chatNext: chat.nextSibling,
      chatHost: container.closest("dialog"),
      sidebarLabel: sidebar.getAttribute("aria-label"),
      sidebarTitle: sidebar.title,
      sidebarExpanded: sidebar.getAttribute("aria-expanded"),
    }
    container.append(header)
    headerLoan.chatHost.append(chat)
    document.body.classList.add("infinity-header-active")
    sidebar.setAttribute("aria-label", "打开侧栏")
    sidebar.title = "打开侧栏"
    $("sidebarDetailsBtn").setAttribute("aria-controls", "infinitePauseMenu")
    syncArenaHeader()
  }
  function restoreHeader(container) {
    const header = $("gameHeader"),
      loan = headerLoan
    if (!loan || header.parentElement !== container) return
    closeChat()
    loan.home.insertBefore(header, loan.next?.parentElement === loan.home ? loan.next : null)
    const chat = $("chatPanel")
    if (chat.parentElement === loan.chatHost)
      loan.chatHome.insertBefore(chat, loan.chatNext?.parentElement === loan.chatHome ? loan.chatNext : null)
    $("sidebarBtn").setAttribute("aria-label", loan.sidebarLabel)
    $("sidebarBtn").setAttribute("aria-expanded", loan.sidebarExpanded)
    $("sidebarBtn").title = loan.sidebarTitle
    $("sidebarDetailsBtn").setAttribute("aria-controls", "sidebarDialog")
    $("sidebarDetailsBtn").setAttribute("aria-expanded", "false")
    document.body.classList.remove("infinity-header-active")
    headerLoan = null
    syncArenaHeader()
  }
  function syncSidebarContext() {
    const sidebar = $("gameSidebar"),
      help = window.leqraInfinity?.sidebarHelp?.()
    const rules = currentRules(),
      infinite = !!help || !!infinityPlayMode() || !!rules.infinity,
      [c, r] = mapDimensions(rules.mapSize, !!rules.portraitMaze),
      duration = infinite ? 8 : starmanDuration(c, r)
    const manual = fieldManualHTML()
    if ($("manualContent").dataset.content !== manual) {
      $("manualContent").innerHTML = manual
      $("manualContent").dataset.content = manual
    }
    sidebar.setAttribute(
      "aria-label",
      help ? (help.title || "无限模式") + " 排行榜和游戏指南" : "排行榜和游戏指南",
    )
    for (const [element, original] of sidebarPowerText) {
      let text = original
      if (element.classList.contains("power-note"))
        text = pickupHelpText(rules, infinite) + " " + original.slice(original.indexOf("高速拾取后立即生效"))
      else {
        const kind = element.closest?.(".power-row")?.querySelector("[data-power-icon]")?.dataset.powerIcon
        const disabled = !infinite && (rules.pickupRate === "off" || !rules.weapons.includes(kind))
        text = (disabled ? "此房间已关闭。 " : "") + original.replace("4–8 秒", duration + " seconds")
      }
      if (element.textContent !== text) element.textContent = text
    }
  }
  function mountSidebar(container) {
    const sidebar = $("gameSidebar"),
      dialog = $("sidebarDialog")
    if (dialog.open) dialog.close()
    container.append(sidebar)
    $("sidebarDetailsBtn").setAttribute("aria-expanded", String(container.id === "infinitePauseSidebar"))
    syncSidebarContext()
  }
  function restoreSidebar(container) {
    const sidebar = $("gameSidebar")
    if (sidebar.parentElement === container) sidebarHome.append(sidebar)
    if (container.id === "infinitePauseSidebar") $("sidebarDetailsBtn").setAttribute("aria-expanded", "false")
    syncSidebarContext()
  }
  function initPresentation() {
    const headerToggle = $("matchHeaderToggle")
    headerToggle.onclick = () => {
      const collapsed = document.body.classList.toggle("match-header-collapsed")
      const label = collapsed ? "展开对战顶栏" : "收起对战顶栏"
      headerToggle.setAttribute("aria-expanded", String(!collapsed))
      headerToggle.setAttribute("aria-label", label)
      headerToggle.title = label
      if (collapsed) closeChat()
      stabilizeArenaLayout()
    }
    const sidebar = $("gameSidebar")
    sidebarHome = sidebar.parentElement
    for (const element of sidebar.querySelectorAll(".power-info span,.power-note"))
      sidebarPowerText.set(element, element.textContent)
    const button = document.createElement("button")
    button.id = "sidebarBtn"
    button.type = "button"
    button.className = "icon-btn sidebar-toggle"
    button.setAttribute("aria-controls", "gameSidebar")
    button.innerHTML =
      '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16m3-11h.1M18 12h.1M18 15h.1"/></svg>'
    $("fullscreenBtn").before(button)
    const apply = (hidden) => {
      document.body.classList.toggle("sidebar-hidden", hidden)
      button.setAttribute("aria-expanded", String(!hidden))
      button.setAttribute("aria-label", hidden ? "显示侧栏" : "隐藏侧栏")
      button.title = hidden ? "显示侧栏" : "隐藏侧栏"
      resize()
    }
    let hidden = false
    try {
      hidden = localStorage.getItem("leqra.sidebarHidden") === "1"
    } catch (_) {}
    apply(hidden)
    button.onclick = () => {
      if ($("infiniteArena")?.open) {
        window.leqraInfinity?.togglePause()
        return
      }
      const hidden = !document.body.classList.contains("sidebar-hidden")
      apply(hidden)
      save("sidebarHidden", hidden ? "1" : "0")
    }
    const detailsButton = $("sidebarDetailsBtn"),
      guideButton = $("roomGuideBtn"),
      sidebarDialog = $("sidebarDialog")
    const openSidebarDialog = (view, trigger) => {
      sidebarDialog.dataset.view = view
      $("sidebarTitle").textContent =
        view === "guide" ? "游戏指南" : "排行榜"
      $("sidebarDetails").append(sidebar)
      openFeature("sidebar")
      if (view === "scores") renderRoomStandings()
      sidebarDialog.scrollTop = 0
      trigger.setAttribute("aria-expanded", "true")
    }
    detailsButton.onclick = () => {
      if ($("infiniteArena")?.open) {
        window.leqraInfinity?.togglePause()
        return
      }
      openSidebarDialog("scores", detailsButton)
    }
    guideButton.onclick = () => openSidebarDialog("guide", guideButton)
    sidebarDialog.addEventListener("close", () => {
      if (sidebarDialog.open) return
      if (sidebar.parentElement === $("sidebarDetails")) sidebarHome.append(sidebar)
      detailsButton.setAttribute("aria-expanded", "false")
      guideButton.setAttribute("aria-expanded", "false")
    })
    const dialog = document.createElement("dialog")
    dialog.id = "victoryDialog"
    dialog.className = "feature-dialog victory-dialog"
    dialog.setAttribute("aria-labelledby", "victoryTitle")
    dialog.innerHTML =
      '<div class="feature-body"><div class="eyebrow" id="victoryEyebrow">对战结果</div><h2 id="victoryTitle"></h2><div class="victory-emblem" id="victoryEmblem" aria-hidden="true">★</div><p id="victoryMembers"></p><p id="victoryMessage"></p><div id="victorySummary" class="victory-summary"></div><div id="victoryScores" aria-label="最终比分"></div><section id="victoryStats" hidden></section></div><footer class="feature-footer victory-actions"><button class="primary back-action" id="victoryCloseBtn" type="button">返回房间 <span aria-hidden="true">←</span></button><button class="secondary" id="victoryRestartWaveBtn" type="button" hidden>重开本波</button><button class="secondary result-replay" id="victoryAgainBtn" type="button">再来一局 <span>↻</span></button></footer>'
    document.body.append(dialog)
    $("victoryRestartWaveBtn").onclick = requestRestartSurvivalWave
    $("victoryCloseBtn").onclick = resultBackToRoom
    $("victoryAgainBtn").onclick = quickReplay
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault()
      resultBackToRoom()
    })
  }
  function beginLocalSuddenDeath(replay = false) {
    const o = localObjectives
    if (!o || phase !== "playing") return
    o.suddenDeath = true
    o.showdown = (o.showdown || 0) + 1
    o.owner = 0
    o.hold = 0
    o.contested = false
    goUntil = 0
    phaseTime = 0
    roundClock = 0
    bullets = []
    pickups = []
    spawnClock = pickupInterval()[0]
    clearInput()
    for (const f of o.flags) resetLocalFlag(f)
    for (const t of tanks) {
      if (!replay) t.suddenLife = true
      t.alive = false
      t.respawnTime = 0
    }
    for (const t of tanks) if (t.suddenLife) respawnLocalTank(t)
    const message = replay ? "双方同归于尽，重置最后一条命" : "突然死亡，最后一条命，不可重生"
    toast(message, 3)
    addLog(message)
    stepLocalSuddenDeath()
    updateHUD(true)
  }
  function stepLocalSuddenDeath() {
    if (!suddenDeath() || phase !== "playing") return
    let liveSide = "",
      livePilot = null,
      multipleLive = false,
      contenderSide = "",
      contenderPilot = null,
      multipleContenders = false
    for (const t of tanks) {
      if (!t.suddenLife) continue
      const key = teamKey(t)
      contenderPilot ??= t
      if (!contenderSide) contenderSide = key
      else if (key !== contenderSide) multipleContenders = true
      if (!t.alive) continue
      livePilot ??= t
      if (!liveSide) liveSide = key
      else if (key !== liveSide) multipleLive = true
    }
    if (livePilot && !multipleLive) {
      endLocalObjective(livePilot.id)
      return
    }
    if (multipleLive) return
    if (multipleContenders) beginLocalSuddenDeath(true)
    else endLocalObjective(contenderPilot?.id ?? -1)
  }
  // Online chat is a single floating conversation. During matchmaking it displays
  // both party traffic and enemy-side traffic together; the compose target is an
  // explicit in-panel choice so opening chat never changes who receives a message.
  const roomChat = {
    open: false,
    code: "",
    sendTarget: "room",
    channels: {
      room: { messages: [], lastID: 0, pending: null, unconfirmed: null, error: "" },
      opponent: { messages: [], lastID: 0, pending: null, unconfirmed: null, error: "" },
    },
    unread: 0,
    draft: "",
  }
  function chatState(channel = "room") {
    return roomChat.channels[channel === "opponent" ? "opponent" : "room"]
  }
  function restoreUnconfirmedChatDraft() {
    const st = chatState(roomChat.sendTarget)
    if (roomChat.draft || !st.unconfirmed) return
    roomChat.draft = st.unconfirmed
    st.unconfirmed = null
    $("chatInput").value = roomChat.draft
  }
  function recoverPendingChat() {
    for (const st of Object.values(roomChat.channels)) {
      if (st.pending?.text) {
        st.unconfirmed = st.pending.text
        st.error = "消息未获确认，请检查聊天记录后再发送。"
      }
      st.pending = null
    }
    // Preserve the current draft and recipient. The other channel can recover its
    // own text when selected; reconnecting never automatically resends a message.
    restoreUnconfirmedChatDraft()
  }
  function matchPartyChat() {
    const r = roomData(),
      me = r ? roomMember(localPlayerID(), r) : null
    return !!r?.matchmaking && !!me?.hasParty
  }
  function roomChatEnabled() {
    const r = roomData(),
      me = r ? roomMember(localPlayerID(), r) : null
    return mode === "online" && !!online.code && (!r?.matchmaking || !!me?.hasParty)
  }
  function opponentChatEnabled() {
    const r = roomData(),
      me = r ? roomMember(localPlayerID(), r) : null
    return mode === "online" && !!online.code && !!r?.matchmaking && !!me?.hasParty && !me?.spectating
  }
  function syncChatStatus() {
    const enabled = roomChatEnabled() || opponentChatEnabled(),
      party = matchPartyChat(),
      oppEnabled = opponentChatEnabled(),
      roomPending = mode === "online" && !!online.code && !online.roomData
    $("chatBtn").hidden = !enabled
    $("chatBtn").title = party ? "对战聊天" : "房间聊天（Enter 未绑定时打开）"
    $("chatBtn").setAttribute("aria-expanded", String(roomChat.open))
    $("chatBtn").classList.toggle("has-unread", roomChat.unread > 0)
    $("chatBadge").textContent = roomChat.unread ? String(Math.min(99, roomChat.unread)) : ""
    $("chatBtn").setAttribute(
      "aria-label",
      (party ? "对战聊天" : "房间聊天") + (roomChat.unread ? ", " + roomChat.unread + " 条未读消息" : ""),
    )
    if (!enabled && roomChat.open) closeChat()
    if (!oppEnabled && !roomPending && roomChat.sendTarget === "opponent") roomChat.sendTarget = "room"
    const target = roomChat.sendTarget === "opponent" && (oppEnabled || roomPending) ? "opponent" : "room",
      st = chatState(target)
    $("chatSendBtn").disabled = !online.connected || roomPending || !!st.pending
    $("chatInput").disabled = !online.connected || roomPending
    $("chatTitle").textContent = party ? "对战聊天" : "房间聊天"
    $("chatConnection").textContent = !online.connected
      ? "正在重连，消息未发送"
      : roomPending
        ? "正在加载房间，消息未发送"
        : party
          ? "队伍和对手消息"
          : "房间中的所有成员"
    $("chatSendBtn").textContent = target === "opponent" ? "发送给对手" : party ? "发送给队友" : "发送"
    $("chatInput").placeholder =
      target === "opponent" ? "给对手发消息…" : party ? "给队友发消息…" : "输入消息…"
    $("chatInput").setAttribute(
      "aria-label",
      target === "opponent" ? "发送给对手的消息" : "发送给房间或队伍的消息",
    )
    const chooser = $("chatTargetSwitch"),
      opponentToggle = $("chatOpponentToggle")
    chooser.hidden = !oppEnabled
    opponentToggle.checked = target === "opponent"
    opponentToggle.disabled = !online.connected
    $("chatError").textContent = st.error || ""
    document.body.classList.toggle("matchmaking-chat", oppEnabled)
  }
  function clearRoomChat(code = "") {
    roomChat.code = code
    roomChat.open = false
    roomChat.sendTarget = "room"
    roomChat.unread = 0
    roomChat.draft = ""
    for (const st of Object.values(roomChat.channels)) {
      st.messages = []
      st.lastID = 0
      st.pending = null
      st.unconfirmed = null
      st.error = ""
    }
    $("chatPanel").hidden = true
    $("chatMessages").replaceChildren()
    $("chatInput").value = ""
    $("chatError").textContent = ""
    syncChatStatus()
  }
  function renderChatMessage(m, channel = "room", timeFormat = null) {
    const row = document.createElement("div")
    row.className = "chat-message " + (channel === "opponent" ? "chat-opponent" : "chat-room")
    row.dataset.chatId = channel + ":" + m.id
    const head = document.createElement("div")
    head.className = "chat-message-head"
    const name = document.createElement("strong")
    name.textContent = m.name
    const tag = document.createElement("span")
    tag.className = "chat-channel-tag"
    const self = roomMember(localPlayerID())
    tag.textContent =
      channel === "opponent"
        ? m.member === self?.member
          ? "发给对手"
          : "对手"
        : matchPartyChat()
          ? "队伍"
          : "房间"
    const role = document.createElement("span")
    role.textContent = m.spectating ? "观战中" : m.team > 0 ? teamName(m.team) : "玩家"
    const date = new Date(m.at),
      when = document.createElement("time")
    when.dateTime = date.toISOString()
    when.textContent = timeFormat
      ? timeFormat.format(date)
      : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    const text = document.createElement("p")
    text.textContent = m.text
    head.append(name, tag, role, when)
    row.append(head, text)
    if (m.member === self?.member) row.classList.add("chat-self")
    return row
  }
  function combinedChatMessages() {
    const out = []
    for (const [channel, st] of Object.entries(roomChat.channels))
      for (const m of st.messages) out.push({ m, channel })
    out.sort((a, b) => (a.m.at || 0) - (b.m.at || 0) || a.m.id - b.m.id || (a.channel > b.channel ? 1 : -1))
    return out
  }
  function renderActiveChat() {
    const list = $("chatMessages"),
      frag = document.createDocumentFragment(),
      messages = combinedChatMessages()
    // Reuse locale setup within this batch; a fresh formatter on each opening or
    // history refresh still follows device locale/timezone changes after travel.
    const timeFormat = messages.length
      ? new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" })
      : null
    for (const { m, channel } of messages) frag.append(renderChatMessage(m, channel, timeFormat))
    list.replaceChildren(frag)
    list.scrollTop = list.scrollHeight
  }
  function setChatSendTarget(channel) {
    if (channel !== "room" && channel !== "opponent") return false
    if (channel === "opponent" && !opponentChatEnabled()) return false
    roomChat.sendTarget = channel
    restoreUnconfirmedChatDraft()
    syncChatStatus()
    return true
  }
  function switchChatChannel(channel) {
    return setChatSendTarget(channel)
  }
  function openChat() {
    if (mode !== "online" || !online.code || (!roomChatEnabled() && !opponentChatEnabled())) return
    if (roomChat.open) {
      closeChat(true)
      return
    }
    roomChat.open = true
    roomChat.unread = 0
    restoreUnconfirmedChatDraft()
    $("chatPanel").hidden = false
    $("chatInput").value = roomChat.draft
    renderActiveChat()
    clearInput()
    if ($("infiniteArena")?.open) window.leqraInfinity?.resetControls()
    sendOnlineInput(true)
    syncChatStatus()
    positionChatPanel()
    if (online.connected) $("chatInput").focus({ preventScroll: true })
  }
  function closeChat(restoreFocus = false) {
    roomChat.draft = $("chatInput").value
    roomChat.open = false
    $("chatPanel").hidden = true
    clearInput()
    if (mode === "online") sendOnlineInput(true)
    syncChatStatus()
    const focused = !!document.activeElement?.closest("#chatPanel")
    if (focused) document.activeElement.blur()
    if (
      (focused || restoreFocus) &&
      $("infiniteArena")?.open &&
      !$("infinitePauseMenu").open &&
      !$("infiniteResult").open
    )
      $("infiniteCanvas").focus({ preventScroll: true })
  }
  function appendChat(m, history = false, channel = "room", render = true) {
    const st = chatState(channel)
    if (!m || !Number.isSafeInteger(m.id) || m.id <= st.lastID || typeof m.text !== "string") return false
    st.lastID = m.id
    st.messages.push(m)
    const evicted = st.messages.length > 60 ? st.messages.shift() : null,
      self = roomMember(localPlayerID())
    if (render && roomChat.open) {
      const list = $("chatMessages"),
        bottom = list.scrollHeight - list.clientHeight - list.scrollTop < 48
      let scrollTop = list.scrollTop
      if (evicted) {
        const row = list.querySelector('[data-chat-id="' + channel + ":" + evicted.id + '"]')
        if (row) {
          // The chat explicitly disables browser scroll anchoring. Remove only the
          // expired channel row, keeping the reader's position when it was above them.
          if (!bottom) {
            const rect = row.getBoundingClientRect()
            scrollTop -= Math.max(
              0,
              Math.min(rect.height, list.getBoundingClientRect().top + list.clientTop - rect.top),
            )
          }
          row.remove()
        }
      }
      list.append(renderChatMessage(m, channel))
      list.scrollTop = bottom ? list.scrollHeight : Math.max(0, scrollTop)
    }
    if (!history && !roomChat.open && m.member !== self?.member) {
      roomChat.unread++
      chatNotificationSound()
    }
    if (m.member === self?.member && st.pending) {
      st.pending = null
      st.error = ""
    }
    return true
  }
  function chatPacket(m) {
    if (m.room !== online.code) return
    const channel = m.channel === "opponent" ? "opponent" : "room"
    if (roomChat.code !== m.room) clearRoomChat(m.room)
    const st = chatState(channel)
    if (m.type === "chat_history") {
      const pending = st.pending,
        error = st.error
      st.messages = []
      st.lastID = 0
      for (const item of m.messages || []) appendChat(item, true, channel, false)
      st.pending = pending
      st.error = error
      if (roomChat.open) renderActiveChat()
    } else appendChat(m.message, false, channel, true)
    syncChatStatus()
  }
  function submitChat(e) {
    e.preventDefault()
    const channel = roomChat.sendTarget === "opponent" && opponentChatEnabled() ? "opponent" : "room",
      st = chatState(channel)
    if (!online.connected || !online.roomData || st.pending) return
    const text = $("chatInput").value.trim()
    if (!text || [...text].length > 280) {
      st.error = "请输入 1–280 个字符。"
      $("chatError").textContent = st.error
      return
    }
    if (sendOnline({ type: "chat", channel, text })) {
      st.pending = { text }
      st.unconfirmed = null
      st.error = ""
      roomChat.draft = ""
      $("chatInput").value = ""
      $("chatError").textContent =
        channel === "opponent" ? "正在发送给对手…" : matchPartyChat() ? "正在发送给队伍…" : "正在发送…"
      syncChatStatus()
    } else {
      st.error = "连接不可用，消息未发送。"
      $("chatError").textContent = st.error
    }
  }
  function positionChatPanel() {
    if (!roomChat.open) return
    const panel = $("chatPanel"),
      viewport = window.visualViewport
    const keyboard = !!viewport && viewport.height < innerHeight - 40
    panel.classList.toggle("chat-compact", keyboard && viewport.height < 260)
    if (keyboard) {
      const height = Math.max(0, Math.min(435, viewport.height - 20))
      panel.style.bottom = Math.max(10, innerHeight - viewport.height - viewport.offsetTop + 10) + "px"
      panel.style.height = height + "px"
    } else {
      panel.style.removeProperty("bottom")
      panel.style.removeProperty("height")
    }
  }
  function initRoomChat() {
    const button = document.createElement("button")
    button.id = "chatBtn"
    button.type = "button"
    button.className = "icon-btn chat-toggle"
    button.hidden = true
    button.title = "房间聊天（Enter 未绑定时打开）"
    button.setAttribute("aria-label", "房间聊天")
    button.setAttribute("aria-controls", "chatPanel")
    button.setAttribute("aria-expanded", "false")
    button.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v12H9l-5 4V4Z"/><path d="M8 8h8M8 12h5"/></svg><span id="chatBadge"></span>'
    $("soundBtn").before(button)
    document.body.insertAdjacentHTML(
      "beforeend",
      '<section id="chatPanel" class="chat-panel" aria-labelledby="chatTitle" hidden><header><div><h2 id="chatTitle">房间聊天</h2><span id="chatConnection">房间中的所有成员</span></div><button class="icon-btn" type="button" id="chatCloseBtn" aria-label="关闭聊天">×</button></header><div id="chatMessages" class="chat-messages" role="log" aria-live="polite" aria-relevant="additions" tabindex="0" aria-label="聊天消息"></div><div class="chat-compose"><p id="chatError" role="status"></p><label class="chat-target-switch" id="chatTargetSwitch" hidden><input id="chatOpponentToggle" type="checkbox"><span class="chat-target-track" aria-hidden="true"><i></i></span><span>发送给对手</span></label><form id="chatForm"><input id="chatInput" type="text" autocomplete="off" placeholder="输入消息…" aria-label="消息"><button class="primary" id="chatSendBtn" type="submit">发送</button></form><small>来自对手的消息以红色标记。想给对手发送下一条消息时，打开「发送给对手」。<br>Enter 发送，Esc 关闭。输入时自己的坦克停止响应操作，联机对战仍会继续。</small></div></section>',
    )
    if (window.visualViewport) {
      visualViewport.addEventListener("resize", positionChatPanel)
      visualViewport.addEventListener("scroll", positionChatPanel)
    }
    window.addEventListener("resize", positionChatPanel)
    button.onclick = openChat
    $("chatCloseBtn").onclick = () => closeChat(true)
    $("chatForm").onsubmit = submitChat
    $("chatOpponentToggle").onchange = (e) => setChatSendTarget(e.currentTarget.checked ? "opponent" : "room")
    $("chatInput").addEventListener("input", () => {
      roomChat.draft = $("chatInput").value
      chatState(roomChat.sendTarget).error = ""
      $("chatError").textContent = ""
    })
    $("chatInput").addEventListener("keydown", (e) => {
      e.stopPropagation()
      if (e.code === "Escape" && !composingKey(e)) {
        e.preventDefault()
        closeChat(true)
      }
    })
    window.addEventListener(
      "keydown",
      (e) => {
        if (
          bindingCapture ||
          composingKey(e) ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          e.repeat ||
          mode !== "online"
        )
          return
        if (roomChat.open && e.code === "Escape") {
          e.preventDefault()
          e.stopImmediatePropagation()
          closeChat(true)
          return
        }
        if (
          e.code === "Enter" &&
          !isControlKey(e.code) &&
          !["INPUT", "TEXTAREA", "SELECT", "BUTTON", "SUMMARY", "A"].includes(e.target.tagName) &&
          !document.querySelector("dialog[open]:not(#infiniteArena)")
        ) {
          e.preventDefault()
          e.stopImmediatePropagation()
          openChat()
        }
      },
      true,
    )
  }

  // Sampling measures RAF cadence (not server tick rate); no HTML/layout work per frame.
  const frameStats = {
    fps: 0,
    frameMs: 0,
    workMs: 0,
    worstMs: 0,
    count: 0,
    elapsed: 0,
    work: 0,
    worst: 0,
    last: 0,
    at: 0,
    surface: "",
    latency: undefined,
    menuLatency: null,
    menuPending: false,
  }
  function resetFrameSample() {
    frameStats.count = 0
    frameStats.elapsed = 0
    frameStats.work = 0
    frameStats.worst = 0
    frameStats.last = 0
    frameStats.at = 0
  }
  function frameLatency() {
    if (mode === "online" && online.connected && online.pingMeasured) return online.latency
    if (
      (phase === "menu" || phase === "onlineLobby") &&
      (frameStats.menuLatency !== null || frameStats.menuPending)
    )
      return frameStats.menuLatency ?? NaN
    return mode === "online" ? NaN : null
  }
  function beginMenuPing() {
    frameStats.menuPending = true
  }
  function setMenuPing(latency) {
    frameStats.menuLatency = Number.isFinite(latency) && latency >= 0 ? Math.round(latency) : null
    frameStats.menuPending = false
    if (combatPrefs.fps && (phase === "menu" || phase === "onlineLobby") && !$("infiniteArena")?.open)
      renderFrameReadout("fpsIndicator", frameLatency())
  }
  function renderFrameReadout(surface, latency) {
    const ping = Number.isFinite(latency) && latency >= 0 ? Math.round(latency) + " ms" : "—"
    const el = $(surface)
    el.textContent =
      "fps: " +
      (frameStats.fps ? Math.round(frameStats.fps) : "—") +
      (latency === null ? "" : (document.body.classList.contains("tablet-header") ? ", " : "，延迟 ") + ping)
    el.classList.toggle("fps-low", frameStats.fps > 0 && frameStats.fps < 45)
    el.title =
      (frameStats.fps
        ? "浏览器帧间隔 " +
          frameStats.frameMs.toFixed(1) +
          " 毫秒，近期最慢帧 " +
          frameStats.worstMs.toFixed(1) +
          " 毫秒，JavaScript 更新与渲染 " +
          frameStats.workMs.toFixed(1) +
          " 毫秒/帧（不含 GPU）。"
        : "正在测量渲染帧率。") + (latency === null ? "" : " 网络往返延迟 " + ping + ".")
    frameStats.latency = latency
  }
  function sampleFrame(now, work, surface = "fpsIndicator", latency = frameLatency()) {
    if (!combatPrefs.fps) return
    if (frameStats.surface !== surface) {
      resetFrameSample()
      frameStats.surface = surface
      frameStats.latency = undefined
    }
    if (!Object.is(frameStats.latency, latency)) renderFrameReadout(surface, latency)
    if (frameStats.last) {
      const delta = now - frameStats.last
      if (delta > 0 && delta < 1000) {
        frameStats.count++
        frameStats.elapsed += delta
        frameStats.work += work
        frameStats.worst = Math.max(frameStats.worst, delta)
      }
    }
    frameStats.last = now
    if (now - frameStats.at < 750 || frameStats.count < 2) return
    frameStats.fps = (frameStats.count * 1000) / frameStats.elapsed
    frameStats.frameMs = frameStats.elapsed / frameStats.count
    frameStats.workMs = frameStats.work / frameStats.count
    frameStats.worstMs = frameStats.worst
    renderFrameReadout(surface, latency)
    frameStats.count = 0
    frameStats.elapsed = 0
    frameStats.work = 0
    frameStats.worst = 0
    frameStats.at = now
  }
  function settingsVersionText() {
    const server = window.leqraInfinity?.serverVersion || (online.connected ? online.serverVersion : "")
    return "BOJI " + GAME_VERSION + (server ? " (server " + server + ")" : "")
  }
  function updateSettingsVersion() {
    const label = $("settingsVersion")
    if (!label) return
    const value = settingsVersionText()
    if (label.textContent !== value) label.textContent = value
  }
  function initFrameSettings() {
    const indicators = [
      ["fpsIndicator", wrap],
      ["infiniteFPSIndicator", $("infiniteStatusbar")],
    ]
    for (const [id, parent] of indicators)
      parent.insertAdjacentHTML(
        "beforeend",
        '<div id="' + id + '" class="fps-indicator" aria-label="渲染性能" hidden>fps: —</div>',
      )
    $("resetAllSettingsBtn").insertAdjacentHTML(
      "beforebegin",
      '<hr><h3>性能</h3><label class="check-label"><input id="showFPS" type="checkbox"> 帧率与延迟</label><label class="check-label"><input id="performanceMode" type="checkbox"> 性能画质（降低像素密度，减少发光效果）</label><p class="mode-help">帧率反映浏览器的渲染速度。延迟是到游戏服务器的往返时间，从主界面到联机期间每秒更新。画质设置不会影响坦克速度、物理、碰撞范围或游戏规则。</p>',
    )
    $("resetAllSettingsBtn").insertAdjacentHTML(
      "afterend",
      '<p id="settingsVersion" class="mode-help game-version"></p>',
    )
    updateSettingsVersion()
    const refresh = () => {
      for (const [id] of indicators) $(id).hidden = !combatPrefs.fps
      resetFrameSample()
      resize()
    }
    $("showFPS").onchange = () => {
      combatPrefs.fps = $("showFPS").checked
      storePerformancePrefs()
      refresh()
    }
    $("performanceMode").onchange = () => {
      combatPrefs.performance = $("performanceMode").checked
      storePerformancePrefs()
      refresh()
    }
    refresh()
    document.addEventListener("visibilitychange", resetFrameSample)
    initMenuPing()
  }
  function initMenuPing() {
    let stopped = false,
      timer = 0,
      request = null,
      lastStarted = -Infinity,
      owned = false
    const publicPreview = () =>
      document.body.classList.contains("infinity-preview") && infinityPlayMode() === "online"
    const context = () => phase + "|" + mode + "|" + infinityPlayMode()
    const canPoll = () =>
      !stopped &&
      !settingsResetActive &&
      combatPrefs.fps &&
      !document.hidden &&
      navigator.onLine !== false &&
      ["http:", "https:"].includes(location.protocol) &&
      ["menu", "onlineLobby"].includes(phase) &&
      !$("infiniteArena")?.open &&
      !publicPreview() &&
      !(mode === "online" && online.connected)
    function cancel(clear = true) {
      clearTimeout(timer)
      timer = 0
      const old = request
      request = null
      clearTimeout(old?.pingTimeout)
      old?.abort()
      if (clear && owned) {
        setMenuPing(null)
        owned = false
      }
    }
    function sync() {
      if (!canPoll()) {
        cancel(!publicPreview())
        return
      }
      if (request && request.menuContext !== context()) cancel()
      if (request) return
      clearTimeout(timer)
      timer = setTimeout(poll, Math.max(0, lastStarted + 1000 - performance.now()))
    }
    async function poll() {
      timer = 0
      if (!canPoll() || request) return
      const controller = new AbortController(),
        started = performance.now()
      controller.menuContext = context()
      request = controller
      lastStarted = started
      owned = true
      beginMenuPing()
      controller.pingTimeout = setTimeout(() => controller.abort(), 4000)
      try {
        const response = await fetch(new URL("/healthz", location.href), {
          cache: "no-store",
          signal: controller.signal,
        })
        if (!response.ok) throw Error("不可用")
        await response.text()
        if (request === controller && canPoll() && controller.menuContext === context())
          setMenuPing(Math.max(0, performance.now() - started))
      } catch (_) {
        if (request === controller && canPoll() && controller.menuContext === context()) setMenuPing(null)
      } finally {
        clearTimeout(controller.pingTimeout)
        if (request === controller) {
          request = null
          sync()
        }
      }
    }
    const networkOnline = () => {
      lastStarted = -Infinity
      sync()
    }
    const leaving = () => cancel()
    const observer = new MutationObserver(sync)
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    observer.observe($("infiniteArena"), { attributes: true, attributeFilter: ["open"] })
    document.addEventListener("visibilitychange", sync)
    document.addEventListener("change", sync)
    window.addEventListener("online", networkOnline)
    window.addEventListener("offline", sync)
    window.addEventListener("pagehide", leaving)
    window.addEventListener("pageshow", sync)
    window.leqraMenuPing = Object.freeze({
      sync,
      stop() {
        stopped = true
        cancel()
        observer.disconnect()
        document.removeEventListener("visibilitychange", sync)
        document.removeEventListener("change", sync)
        window.removeEventListener("online", networkOnline)
        window.removeEventListener("offline", sync)
        window.removeEventListener("pagehide", leaving)
        window.removeEventListener("pageshow", sync)
      },
    })
    sync()
  }
  function storePerformancePrefs() {
    try {
      localStorage.setItem("leqra.feedback.v1", JSON.stringify(combatPrefs))
      featureNotice("controlsNotice", "设置已保存在本设备。")
    } catch (_) {
      featureNotice("controlsNotice", "设置已更改，浏览器存储不可用，仅在本次游戏中生效。", true)
    }
  }

  // Matchmaking uses the existing WebSocket and room renderer. No queue polling
  // or DOM updates are added to the animation/physics loops.
  const MATCH_QUEUES = [
    {
      key: "ranked-human",
      name: "真人排位",
      detail: "1 对 1 淘汰赛",
      mode: "elimination",
      teamSize: 1,
      players: 2,
      cols: 7,
      rows: 7,
      target: 5,
      seconds: 75,
    },
    {
      key: "elimination-1",
      name: "淘汰赛",
      detail: "1 对 1",
      mode: "elimination",
      teamSize: 1,
      players: 2,
      cols: 7,
      rows: 7,
      target: 5,
      seconds: 75,
    },
    {
      key: "elimination-2",
      name: "淘汰赛",
      detail: "2 对 2",
      mode: "elimination",
      teamSize: 2,
      players: 4,
      cols: 12,
      rows: 10,
      target: 5,
      seconds: 75,
    },
    {
      key: "elimination-3",
      name: "淘汰赛",
      detail: "3 对 3",
      mode: "elimination",
      teamSize: 3,
      players: 6,
      cols: 14,
      rows: 12,
      target: 5,
      seconds: 75,
    },
    {
      key: "ctf-3",
      name: "夺旗",
      detail: "3 对 3",
      mode: "ctf",
      teamSize: 3,
      players: 6,
      cols: 14,
      rows: 12,
      target: 3,
      seconds: 180,
    },
    {
      key: "koth-3",
      name: "占点",
      detail: "3 对 3",
      mode: "koth",
      teamSize: 3,
      players: 6,
      cols: 14,
      rows: 12,
      target: 30,
      seconds: 180,
    },
    {
      key: "ffa-8",
      name: "自由混战",
      detail: "8 人自由混战",
      mode: "elimination",
      teamSize: 0,
      players: 8,
      cols: 16,
      rows: 14,
      target: 5,
      seconds: 120,
    },
  ].filter((queue) => EXTRA_GAME_MODES_ENABLED || queue.mode === "elimination")
  const matchmaking = {
    selected: "elimination-1",
    catalog: [],
    pendingKey: "",
    pending: false,
    pendingTimer: 0,
    seenInvite: 0,
    lastPoll: 0,
    capacityBlocked: false,
    error: "",
    notice: "",
    rematchPending: false,
  }
  function realParty(r = roomData()) {
    return (r?.players || []).filter((p) => p.kind !== "bot" && !p.spectating)
  }
  function queueEligibility(d, r = roomData()) {
    const people = realParty(r)
    if (r?.matchmaking) return "请返回队伍后再匹配。"
    if (r?.awayMatch) return "请等待其他队员返回。"
    if (!isRoomHost()) return "匹配队列由房主选择。"
    if (!["menu", "onlineLobby", "matchOver"].includes(phase)) return "请返回房间后再匹配。"
    if (!people.length) return "请先加入成为玩家，机器人和观战者不计入匹配人数。"
    if (people.some((p) => p.connected === false)) return "请等待所有参战玩家恢复连接。"
    if (people.length > 3) return "一支队伍最多有 3 名玩家，包括本地副驾驶。"
    if (d.key === "ranked-human" && (people.length !== 1 || r.players.some((p) => p.kind === "local")))
      return "真人排位只接受一名单独参赛的真人。"
    if (d.teamSize === 0 && people.length !== 1) return "自由混战只能单人加入，场上没有己方队伍。"
    if (d.teamSize > 0 && people.length > d.teamSize) return "请选择能容纳当前队伍人数的匹配队列。"
    return ""
  }
  function resetMatchmaking() {
    clearTimeout(matchmaking.pendingTimer)
    matchmaking.pending = false
    matchmaking.pendingKey = ""
    matchmaking.error = matchmaking.notice = ""
    matchmaking.seenInvite = 0
    if ($("queueDialog")?.open) $("queueDialog").close()
  }
  function matchmakingNotice(text, error = false) {
    matchmaking.error = error ? text : ""
    if ($("queueNotice")) {
      $("queueNotice").textContent = text
      $("queueNotice").classList.toggle("error", error)
    }
  }
  function matchmakingError(text) {
    clearTimeout(matchmaking.pendingTimer)
    matchmaking.pending = false
    matchmaking.pendingKey = ""
    matchmakingNotice(text, true)
    renderMatchmaking()
  }
  function setMatchmakingPending() {
    matchmaking.pending = true
    matchmaking.error = matchmaking.notice = ""
    clearTimeout(matchmaking.pendingTimer)
    matchmaking.pendingTimer = setTimeout(() => {
      matchmaking.pending = false
      matchmaking.pendingKey = ""
      matchmakingNotice("未收到确认，请检查连接和当前匹配状态。", true)
      renderMatchmaking()
    }, 10000)
  }
  function openMatchmaking() {
    const d = $("queueDialog")
    if (!d) return
    closeChat()
    clearInput()
    if (mode === "online") sendOnlineInput(true)
    if (!roomData()?.queue) {
      const current = MATCH_QUEUES.find((d) => d.key === matchmaking.selected)
      if (queueEligibility(current)) {
        const eligible = MATCH_QUEUES.find((d) => !queueEligibility(d))
        if (eligible) matchmaking.selected = eligible.key
      }
    }
    renderMatchmaking()
    if (!d.open) d.showModal()
    if (online.connected) sendOnline({ type: "queue_info" })
  }
  function enterQueue(key) {
    if (!MATCHMAKING_ENABLED) return false
    return sendOnline(
      key === "ranked-human"
        ? { type: "ranked_join", category: "human" }
        : { type: "queue_join", queue: key },
    )
  }
  function beginMatchmaking() {
    if (!MATCHMAKING_ENABLED) return
    const d = MATCH_QUEUES.find((d) => d.key === matchmaking.selected)
    const error = queueEligibility(d)
    if (error) {
      matchmakingNotice(error, true)
      return
    }
    if (matchmaking.pending) return
    if (!["http:", "https:"].includes(location.protocol)) {
      matchmakingNotice("匹配需要 Go 服务器。请打开服务器的局域网或公网网页，本地 HTML 文件无法匹配。", true)
      return
    }
    initAudio()
    setMatchmakingPending()
    if (mode === "online") {
      if (!enterQueue(d.key)) {
        matchmakingError("连接不可用，队伍尚未进入匹配队列。")
        return
      }
    } else {
      // Publish the real configured home lobby first; its bots remain there, not in
      // the match pool. Queue only after the server acknowledges room membership.
      matchmaking.pendingKey = d.key
      shareLocalRoom()
      if (!online.connecting && !online.connected && !online.authAttempt) {
        matchmakingError($("roomStatus").textContent)
        return
      }
    }
    matchmakingNotice(
      mode === "online" && !online.connecting ? "正在请求匹配…" : "正在将队伍连接至 Go 服务器…",
    )
    renderMatchmaking()
  }
  function queueAction(type) {
    const q = online.roomData?.queue
    if (!q || matchmaking.pending) return
    setMatchmakingPending()
    if (!sendOnline({ type, queueId: q.id, ready: true })) {
      matchmakingError("连接不可用，请重连后查看匹配状态。")
      return
    }
    renderMatchmaking()
  }
  function matchmakingPacket(msg) {
    if (!MATCHMAKING_ENABLED) return
    if (msg.queues) matchmaking.catalog = msg.queues
    if (msg.type === "queue_status" && online.roomData) {
      online.roomData.queue = msg.queue
      matchmaking.capacityBlocked = !!msg.capacityBlocked
      if (msg.queue) matchmaking.notice = ""
    }
    if (msg.type === "queue_cancelled") {
      if (online.roomData) online.roomData.queue = null
      matchmaking.pending = false
      matchmaking.pendingKey = ""
      clearTimeout(matchmaking.pendingTimer)
      matchmaking.notice = msg.message
      matchmakingNotice(msg.message)
      toast(msg.message, 3)
    }
    // Queue packets can arrive without a room packet. Refresh the ordinary room
    // controls too, so cancellation removes queue locks and restores cached rows.
    if (msg.type === "queue_status" || msg.type === "queue_cancelled") renderOnlineRoom()
    else renderMatchmaking()
  }
  function matchmakingWelcome(msg) {
    if (msg.transfer) {
      clearTimeout(matchmaking.pendingTimer)
      matchmaking.pending = false
      matchmaking.pendingKey = ""
      matchmaking.error = matchmaking.notice = ""
      if ($("queueDialog")?.open) $("queueDialog").close()
      for (const d of document.querySelectorAll("dialog[open]")) d.close()
      online.roomData = null
      online.menu = false
    }
  }
  async function returnToMatchParty() {
    const scope = captureActionScope(),
      isCurrent = () => scope() && mode === "online" && online.connected && !!roomMember(online.id)?.hasParty
    if (!isCurrent()) return
    if (
      phase !== "matchOver" &&
      (!(await confirmGameAction({
        title: "返回队伍？",
        message: roomData()?.matchmaking?.category
          ? "排位开战后退赛将判负，开战前退出将取消对局。"
          : "本地坦克将离开当前对战，其他队友可继续游戏。",
        accept: "返回队伍",
        isCurrent,
      })) ||
        !isCurrent())
    )
      return
    clearInput()
    sendOnlineInput(true)
    if (!sendOnline({ type: "return_party" })) {
      toast("连接不可用，请重连后重试。", 3)
      return
    }
    closeVictory()
  }
  function renderMatchmaking() {
    if (!$("queueDialog")) return
    const r = roomData()
    if (!r) return
    const q = r.queue,
      matched = !!r.matchmaking,
      away = !!r.awayMatch,
      people = realParty(r),
      host = isRoomHost(),
      own = roomMember(localPlayerID(), r)
    $("matchmakingBtn").textContent = q
      ? "查看匹配， " + (q.stage === "searching" ? "匹配中" : "确认队伍")
      : matched
        ? "匹配对战"
        : away
          ? "队伍正在对战"
          : "匹配联机对战"
    $("matchmakingBtn").disabled =
      matched || away || !!r.rules.infinity || (mode === "room" && infinityOffline)
    $("partyAwayLink").hidden = !away
    if (away) {
      const u = new URL(location.href)
      u.search = ""
      u.hash = ""
      u.searchParams.set("room", r.awayMatch)
      u.searchParams.set("spectate", "1")
      $("partyAwayLink").href = u.href
    }
    // Override only queue-specific controls after the ordinary room has rendered.
    if (q || matched || away) {
      $("startRoomBtn").hidden = true
      $("readyBtn").hidden = true
      $("rosterTools").hidden = true
      $("hostControls").hidden = true
      $("returnRoomBtn").hidden = true
      document
        .querySelectorAll("#roomRoster select,#menuKickRoster select,#roomRoster [data-kick-target]")
        .forEach((e) => (e.disabled = true))
      $("readyHint").textContent = matched
        ? "匹配规则固定，无玩家房主"
        : away
          ? "私人房间阵容已保留，等待队伍返回"
          : q.stage === "confirming"
            ? "每位远程队友均须确认匹配"
            : "正在寻找对手，队伍成员会分到同一边"
      $("roomStatus").textContent = matched
        ? "返回原队伍后，可更改设置或再次匹配。"
        : away
          ? "队伍正在进行匹配对战，私人房间的大厅、机器人和聊天会保留。"
          : q.stage === "confirming"
            ? "打开匹配窗口，接受或拒绝队伍的匹配请求。"
            : "正在此服务器上匹配其他玩家。取消后仍会保留大厅。"
      if (away) document.querySelectorAll("[data-spectate-player]").forEach((e) => (e.disabled = true))
      if (matched) {
        $("roomEyebrow").hidden = false
        $("roomEyebrow").textContent = "MATCHMAKING, " + r.matchmaking.name
        $("roomTitle").hidden = false
        $("roomTitle").innerHTML = "对战<br><em>就绪</em>"
      }
    }
    $("queuePartyText").innerHTML =
      people.length +
      " 玩家" +
      (people.length === 1 ? "" : "S") +
      ", " +
      people.map((p) => roomPlayerIdentityHTML(p, r)).join(", ")
    $("queuePartyHint").textContent =
      q?.category || matchmaking.selected === "ranked-human"
        ? "排位最多 15 分钟，先赢 5 回合获胜。匹配池可能包含自动对手。实时驾驶掉线后可在 20 秒内恢复原席位。"
        : "最多 3 名玩家，包括本地副驾驶。机器人会留在私人大厅，观战者可通过对战链接观看。"
    for (const d of MATCH_QUEUES) {
      const button = document.querySelector('[data-queue="' + d.key + '"]')
      const selected = (q?.key || matchmaking.selected) === d.key
      button.classList.toggle("selected", selected)
      button.setAttribute("aria-pressed", String(selected))
      button.disabled = !!q || matchmaking.pending
      const row = matchmaking.catalog.find((x) => x.definition.key === d.key)
      button.querySelector(".queue-count").textContent = row
        ? row.waitingPlayers + " waiting, " + d.cols + "×" + d.rows + " maze"
        : d.cols + "×" + d.rows + " maze"
    }
    $("queueActive").hidden = !q
    $("queueChoose").hidden = !!q
    const participation = q?.members?.some((p) => p.controller === own?.member),
      accepted = q?.members?.filter((p) => p.controller === own?.member).every((p) => p.accepted)
    $("queueAcceptBtn").hidden = !q || q.stage !== "confirming" || !participation || accepted
    $("queueCancelBtn").hidden = !q || (!participation && !host)
    $("queueStartBtn").hidden = !!q
    $("queueStartBtn").disabled =
      matchmaking.pending ||
      !!queueEligibility(
        MATCH_QUEUES.find((d) => d.key === matchmaking.selected),
        r,
      )
    $("queueStartBtn").firstElementChild.textContent = matchmaking.pending
      ? "CONNECTING…"
      : people.length === 1
        ? "开始匹配"
        : "匹配房间， " + people.length + " 名玩家"
    $("queueAcceptBtn").disabled = matchmaking.pending
    $("queueCancelBtn").disabled = matchmaking.pending
    if (q) {
      $("queueActiveTitle").textContent = q.stage === "confirming" ? "确认队伍" : "正在匹配下一场对战"
      $("queueActiveMode").textContent = q.name
      $("queuePeople").replaceChildren(
        ...q.members.map((p) => {
          const el = document.createElement("div")
          el.className = "queue-member"
          const name = document.createElement("span"),
            identity = roomPlayerIdentity(
              roomMembers(r).find((member) => member.member === p.member) || {
                ...p,
                id: 0,
                color: COLORS[0],
              },
              r,
            )
          name.textContent = identity.label
          name.style.color = paintColor(identity.color)
          const badge = document.createElement("strong")
          badge.textContent = p.accepted ? "准备" : "确认中"
          badge.className = p.accepted ? "accepted" : ""
          el.append(name, badge)
          return el
        }),
      )
      const row = matchmaking.catalog.find((x) => x.definition.key === q.key)
      $("queueProgress").textContent =
        q.stage === "searching"
          ? (row ? row.waitingPlayers + " 名玩家在此队列， " : "") + q.required + " 名玩家组成符合条件的阵容"
          : "所有参战玩家确认后才会开始匹配。"
      const elapsed = Math.max(0, Math.floor((Date.now() - q.since) / 1000))
      $("queueElapsed").textContent =
        q.stage === "searching"
          ? "匹配中，" + Math.floor(elapsed / 60) + ":" + String(elapsed % 60).padStart(2, "0")
          : "队伍邀请"
      if (matchmaking.capacityBlocked) matchmakingNotice("服务器已达房间上限，队伍正在等待空余对战席位。")
      else if (q.category && !matchmaking.error) matchmakingNotice("正在寻找同类别、匹配分接近的对手。")
      else if (!matchmaking.error)
        matchmakingNotice("匹配会保留队伍，即使总人数足够，也可能因分队人数限制继续等待。")
      if (matchmaking.seenInvite !== q.id) {
        matchmaking.seenInvite = q.id
        if (participation && !$("queueDialog").open) {
          closeChat()
          clearInput()
          $("queueDialog").showModal()
        }
      }
    } else if (!matchmaking.error && !matchmaking.pending) {
      const d = MATCH_QUEUES.find((d) => d.key === matchmaking.selected),
        error = queueEligibility(d, r)
      matchmakingNotice(
        matchmaking.notice ||
          error ||
          "率先达到 " +
            d.target +
            (d.mode === "ctf" ? " captures" : d.mode === "koth" ? " 点占点分" : " 个胜利回合") +
            ", " +
            d.seconds +
            "s " +
            (d.mode === "elimination" ? "每回合" : "match") +
            "，全部强化道具，友军伤害关闭",
      )
    }
    if (matchmaking.pendingKey && online.connected && !q) {
      const key = matchmaking.pendingKey
      matchmaking.pendingKey = ""
      if (!enterQueue(key)) matchmakingError("无法加入匹配队列，联机队伍已保留。")
    }
  }
  function initMatchmaking() {
    if (!MATCHMAKING_ENABLED) return
    const launcher = document.createElement("button")
    launcher.id = "matchmakingBtn"
    launcher.type = "button"
    launcher.className = "secondary queue-launch"
    launcher.textContent = "匹配联机对战"
    $("readyHint").after(launcher)
    launcher.onclick = openMatchmaking
    const watch = document.createElement("a")
    watch.id = "partyAwayLink"
    watch.className = "secondary queue-watch"
    watch.textContent = "观战队伍的对战 ↗"
    watch.target = "_blank"
    watch.rel = "noopener"
    watch.hidden = true
    launcher.after(watch)
    const dialog = document.createElement("dialog")
    dialog.id = "queueDialog"
    dialog.className = "feature-dialog queue-dialog"
    dialog.setAttribute("aria-labelledby", "queueTitle")
    dialog.innerHTML =
      '<header class="feature-header"><div><div class="eyebrow">同一服务器的玩家联机对战</div><h2 id="queueTitle">匹配下一场对战</h2></div><button id="queueCloseBtn" type="button" class="dialog-close" aria-label="关闭匹配窗口">×</button></header><div class="feature-body"><div class="queue-party"><strong id="queuePartyText"></strong><p id="queuePartyHint"></p></div><div id="queueChoose"><div class="queue-grid">' +
      MATCH_QUEUES.map(
        (d) =>
          '<button type="button" class="queue-card" data-queue="' +
          d.key +
          '" aria-pressed="false"><span class="queue-mode">' +
          d.name +
          "</span><strong>" +
          d.detail +
          '</strong><span class="queue-count">' +
          d.cols +
          "×" +
          d.rows +
          " maze</span></button>",
      ).join("") +
      '</div><p class="mode-help">真人排位按整场胜负计星；休闲匹配可与房间队友一起报名。</p></div><section id="queueActive" hidden aria-live="polite"><div class="queue-search-mark" aria-hidden="true">⌕</div><h3 id="queueActiveTitle"></h3><p id="queueActiveMode"></p><div id="queuePeople"></div><p id="queueProgress"></p><strong id="queueElapsed"></strong></section><p id="queueNotice" class="feature-notice" role="status"></p></div><footer class="feature-footer"><button id="queueStartBtn" class="primary" type="button"><span>开始匹配</span><span aria-hidden="true">→</span></button><button id="queueAcceptBtn" class="primary" type="button" hidden>加入本次匹配 <span aria-hidden="true">→</span></button><button id="queueCancelBtn" class="secondary" type="button" hidden>取消队伍匹配</button><p class="queue-footnote">关闭窗口后仍会继续匹配。所有玩家必须连接同一台 Go 服务器。</p></footer>'
    document.body.append(dialog)
    $("queueCloseBtn").onclick = () => dialog.close()
    dialog.addEventListener("close", () => clearInput())
    for (const button of dialog.querySelectorAll("[data-queue]"))
      button.onclick = () => {
        matchmaking.selected = button.dataset.queue
        matchmaking.error = matchmaking.notice = ""
        renderMatchmaking()
      }
    $("queueStartBtn").onclick = beginMatchmaking
    $("queueAcceptBtn").onclick = () => queueAction("queue_accept")
    $("queueCancelBtn").onclick = () => queueAction("queue_cancel")
    setInterval(() => {
      if (!dialog.open) return
      const q = online.roomData?.queue
      if (q && q.stage === "searching") {
        const elapsed = Math.max(0, Math.floor((Date.now() - q.since) / 1000))
        $("queueElapsed").textContent =
          "匹配中，" + Math.floor(elapsed / 60) + ":" + String(elapsed % 60).padStart(2, "0")
      }
      if (online.connected && !q && performance.now() - matchmaking.lastPoll > 2000) {
        matchmaking.lastPoll = performance.now()
        sendOnline({ type: "queue_info" })
      }
    }, 1000)
  }

  function showSafariRecommendation() {
    if (!SAFARI_BROWSER || IOS_WEBKIT || innerWidth < 760) return
    try {
      if (sessionStorage.getItem("leqra.safariNoticeDismissed") === "1") return
    } catch (_) {}
    const n = document.createElement("aside")
    n.id = "browserNotice"
    n.className = "safari-recommendation"
    n.setAttribute("role", "status")
    n.innerHTML =
      '<span><strong>当前使用 Safari。</strong> 可在此浏览器游玩 leqra。使用 Chrome 或 Firefox 可获得更好的性能。</span><button type="button" aria-label="关闭浏览器提示">×</button>'
    n.querySelector("button").onclick = () => {
      try {
        sessionStorage.setItem("leqra.safariNoticeDismissed", "1")
      } catch (_) {}
      n.remove()
    }
    document.body.append(n)
  }
  // Read-only public state is handy for embedding and smoke testing.
  // Infinity keeps its own camera and streamed world, while sharing the finite arena's art and audio.
  window.leqraInfinityArt = Object.freeze({
    browserGamepads,
    sampleGamepads,
    gamepadInput,
    gamepadDialogBlocked,
    mergeGamepad: window.leqraGamepads.merge,
    clearGamepads: () => gamepads.clear(),
    connectionChanged: updateSettingsVersion,
    toggleFullscreen,
    sampleFrame: (now, work, latency = null) => sampleFrame(now, work, "infiniteFPSIndicator", latency),
    authorize: (paired, network) => window.leqraPlatform.seats(paired, network),
    captureActionScope,
    showEntryError,
    infinityBotSpawnRates,
    botName: (name, bot) => window.leqraCallsigns?.botName(name, bot) || name,
    leaderboardBot: (name, bot, difficulty) =>
      window.leqraCallsigns?.leaderboardBot?.(name, bot, difficulty) || { name, difficulty: "" },
    theme,
    colors: Theme.colors,
    canonicalColor: (index) => COLORS[index] || "",
    colorIndex,
    powers: POWER,
    choosePickup,
    grantPower,
    grenadeDragFactor,
    toggleSound,
    primeAudioUnlock,
    renderPixelRatio,
    touchPolicy: () => {
      syncPauseButton()
      syncArenaAudio()
    },
    openControls: () => openFeature("controls"),
    hardwareUsesP2,
    mouseAimEnabled: () => combatPrefs.mouseAim !== false,
    mouseFireEnabled: () => combatPrefs.mouseFire !== false,
    setMouseControlEnabled,
    cleanPilotName,
    persistPilotName: persistInfinityPilotName,
    persistPilotColor: persistInfinityPilotColor,
    syncCallsignEditors,
    syncSidebarContext,
    mountSidebar,
    restoreSidebar,
    mountHeader,
    restoreHeader,
    chatOpen: () => roomChat.open,
    arenaKeyBlocked,
    keyLabel,
    controlHintHTML,
    pilotIdentity,
    pilotIdentityHTML,
    isTouchUI: () => touchUI,
    roomSessionReady: syncOnlineRoomInfinity,
    renderLoadout: renderInfinityLoadout,
    renderShowcaseLoadout,
    showcaseControlHint,
    projectileState: pilotProjectileState,
    drawHomingWarnings,
    updateHomingAlert,
    recycleStarmanProjectiles,
    starmanAudio: syncStarmanAudio,
    missileTurn: MISSILE_TURN,
    rect: roundRect,
    tile: paintArenaTile,
    wall: paintArenaWall,
    hull: drawCachedTankHull,
    turret: paintTankTurret,
    pickup: drawPickup,
    bullets: drawBullets,
    drawBadges: drawTankPowerBadges,
    ageTank: applyOnlineTankEffects,
    placeTankLabels,
    wrapTankLabel,
    tankLabelFontSize,
    syncTankLabelSize,
    shot: shotSound,
    dryFire: dryFireSound,
    ricochet: ricochetSound,
    collect: pickupSound,
    shield: shieldSound,
    blast: boom,
    grenade: grenadeBoom,
    impact: () => tone(170, 95, 0.095, SOUND_LEVELS.impact, "sine"),
  })

  globalThis.bojiLobby?.bindRoomActions({
    async join(entry) {
      if (online.connecting || online.authAttempt) return
      if (online.connected && online.code === entry.code) {
        globalThis.bojiHome?.enterGame()
        return
      }
      if (mode === "online") {
        await leaveOnlineMatch()
        if (mode === "online") return
      }
      initAudio()
      connectOnline({ type: "join", code: entry.code, directory: true, directoryId: entry.id })
    },
    async publish() {
      if (online.connecting || online.authAttempt) return
      if (mode === "online") {
        await leaveOnlineMatch()
        if (mode === "online") return
      }
      shareLocalRoom(true)
    },
    visibility() {
      if (online.connected && isRoomHost())
        sendOnline({ type: "room_visibility", listed: !online.roomData?.listed })
    },
    guestInvite(enabled) {
      return (
        online.connected &&
        isRoomHost() &&
        sendOnline({ type: "guest_invite", room: online.code, member: online.member, enabled })
      )
    },
  })

  window.leqra = Object.freeze({
    version: GAME_VERSION,
    protocol: GAME_PROTOCOL,
    openGuestRoom,
    prepareUpdate,
    canShowInstallHint,
    getState: () => ({
      appearance: { resolved: Theme.resolved },
      matchStats: mode === "online" ? online.snapshots.at(-1)?.matchStats || null : localMatchReport,
      phase,
      mode,
      difficulty,
      round,
      scores: [...scores],
      roundClock,
      rules: currentRules(),
      objectives: objectiveState(),
      room: roomData(),
      teamScores: mode === "solo" ? { player: scores[0], bots: scores[1] } : null,
      world: { width: W, height: H, cols, rows },
      tanks: tanks.map((t) => ({
        id: t.id,
        name: t.name,
        x: t.x,
        y: t.y,
        angle: t.angle,
        alive: t.alive,
        survivalEnemy: !!t.survivalEnemy,
        survivalBoss: !!t.survivalBoss,
        respawnTime: t.respawnTime || 0,
        spawnSerial: t.spawnSerial || 0,
        team: t.team,
        target: t.ai?.target ?? -1,
        power: t.power,
        powerTime: t.powerTime,
        machineRounds: t.machineRounds || 0,
        charges: t.charges,
        shield: t.shield,
        shieldCharges: shieldCount(t),
        speedTime: t.speedTime || 0,
        speedStacks: speedCount(t),
        ghostTime: t.ghostTime || 0,
        starmanTime: t.starmanTime || 0,
      })),
      bulletCount: bullets.length,
      pickupCount: pickups.length,
      touchUI,
      touchLandscape,
      online:
        mode === "online"
          ? {
              connected: online.connected,
              code: online.code,
              id: online.id,
              spectating: !!online.spectating,
              spectators: online.roomData?.spectators || [],
              waitingAgents: online.roomData?.waitingAgents || [],
              latency: online.latency,
              serverTick: online.snapshots.at(-1)?.tick || 0,
              players: online.roomData?.players || [],
              smoothing: {
                bufferMs: Math.round(online.buffer?.delay || 0),
                jitterMs: Math.round(online.buffer?.jitter || 0),
                playbackTick: (online.buffer?.time || 0) / Net.STEP_MS,
                pendingFrames: online.predictor?.metrics.replayed || 0,
                correction: online.predictor?.metrics.lastError || 0,
                underruns: online.buffer?.underruns || 0,
              },
            }
          : null,
    }),
  })
  function canShowInstallHint() {
    return (
      !document.hidden &&
      ["menu", "onlineLobby"].includes(phase) &&
      !$("infiniteArena")?.open &&
      !document.querySelector("dialog[open]")
    )
  }
  function freezeForSettingsReset() {
    if (!settingsResetActive) {
      settingsResetActive = true
      online.manual = true
      clearTimeout(online.retryTimer)
      clearTimeout(resizeTimer)
      cancelAnimationFrame(arenaResizeFrame)
      const socket = online.socket
      online.socket = null
      online.connected = online.connecting = false
      updateSettingsVersion()
      online.restoreInfinity = false
      try {
        if (socket?.readyState === 1) socket.send(JSON.stringify({ type: "leave", room: online.code }))
      } catch (_) {}
      try {
        socket?.close(1000, "设置已重置")
      } catch (_) {}
      try {
        window.leqraInfinity?.close?.()
      } catch (_) {}
      try {
        window.leqraInfinityPreview?.stop?.()
      } catch (_) {}
      clearInput()
      pendingMatchPresentation = null
      bindingCapture = null
      phase = "resetting"
      gameStarted = false
      cancelPendingAudio()
      try {
        audio?.suspend?.()?.catch?.(() => {})
      } catch (_) {}
    }
    if (settingsResetStorageLocked) return
    // Late async callbacks must not recreate settings after they are cleared.
    // Keep unrelated storage usable, and leave removeItem available for cleanup.
    const prototype = globalThis.Storage?.prototype,
      original = prototype?.setItem
    if (typeof original !== "function") throw Error("无法锁定此浏览器的设置存储，请重新加载以完成重置。")
    const guarded = function (key, value) {
      if (/^(leqra|ricochet)\./.test(String(key))) return
      return original.call(this, key, value)
    }
    prototype.setItem = guarded
    if (prototype.setItem !== guarded) throw Error("无法锁定设置存储，请重新加载以完成重置。")
    settingsResetStorageLocked = true
  }
  function prepareUpdate() {
    try {
      if (
        document.hidden ||
        !["menu", "matchOver"].includes(phase) ||
        (phase === "matchOver" && $("roomScreen")?.hidden !== false)
      )
        return false
      // Online commands do not all have acknowledgements. Defer rather than
      // interrupt a room, reconnect, queue, or a match starting on the server.
      if (
        mode === "online" ||
        online.connected ||
        online.connecting ||
        online.socket ||
        online.code ||
        online.token ||
        online.publishing ||
        online.restoreInfinity
      )
        return false
      if (
        !online.manual &&
        (online.retryAt ||
          online.setupPending ||
          online.renamePending ||
          online.roomRenamePending ||
          online.unsharePending ||
          online.kickPending ||
          online.endMatchPending ||
          online.restartWavePending)
      )
        return false
      if (
        pendingRoomMode ||
        rulesPending ||
        presetsPending ||
        rolePending ||
        swapPending ||
        pendingGameConfirmation ||
        pendingMatchPresentation ||
        bindingCapture
      )
        return false
      if (matchmaking.pending || matchmaking.pendingKey || matchmaking.rematchPending) return false
      const room = roomData()
      if (room?.queue || room?.matchmaking || room?.awayMatch || room?.infinityActive) return false
      if (headerLoan || $("infiniteArena")?.open || document.querySelector("dialog[open]")) return false
      if (
        roomChat.open ||
        roomChat.draft ||
        $("chatInput")?.value ||
        Object.values(roomChat.channels).some((channel) => channel.pending || channel.unconfirmed)
      )
        return false
      const focused = document.activeElement
      if (focused?.isContentEditable || focused?.matches?.("input,textarea,select")) return false
      for (const form of callsignForms()) {
        const field = form?.elements?.callsign,
          current = form?.dataset.currentName
        if (field && current !== undefined && field.value !== current) return false
      }
      // Save the current rules, roster, and paint before allowing the replacement
      // page to restore them. Failed storage writes must leave this page intact.
      return persistLocalRoomRules() === true
    } catch (_) {
      return false
    }
  }
  // Deterministic hooks are only present in explicit development/test mode.
  if (new URLSearchParams(location.search).has("test"))
    window.__test = {
      platform: { webkit: WEBKIT_ENGINE, safari: SAFARI_BROWSER, ios: IOS_WEBKIT },
      renderPixelRatio,
      drawBullet,
      snapshotPreset,
      fillRulesForm,
      shieldCount,
      choosePickup,
      paintColor,
      teamColor,
      makeColorSelect,
      changeTankColor,
      canEditTankPaint,
      liveFeedbackTank,
      previewOnlineFire,
      projectileOnTimeline,
      resetOnlineMotion,
      onlineEffect,
      sendOnlineInput,
      get presentationMetrics() {
        return online.presentationMetrics
      },
      rayBounds,
      projectileWall,
      wallBetweenCenters,
      advanceGhost,
      finishGhost,
      clearTankAt,
      cannonGuide,
      aimingGuide,
      drawAimingGuides,
      pickupCap,
      pickupLifetime,
      pickupHelpText,
      mapDimensions,
      setPilotFeedback,
      showStartingControls,
      get matchStats() {
        return localMatchStats
      },
      get matchReport() {
        return localMatchReport
      },
      beginLocalMatchStats,
      bindLocalTankStats,
      finishLocalMatchStats,
      renderMatchStats,
      setHullCache: (on) => (useHullCache = !!on),
      setCannonTrailCache: (on) => (useCannonTrailCache = !!on),
      get renderStats() {
        return { ...renderStats, hullEntries: tankHullCache.size, labelEntries: labelWidthCache.size }
      },
      drawTank,
      paintTankHull,
      addObjectivePoint,
      beginLocalSuddenDeath,
      stepLocalSuddenDeath,
      receiveOnlineState,
      showVictory,
      quickReplay,
      closeVictory,
      restartLocalMatch,
      restartLocalSurvivalWave,
      requestRestartSurvivalWave,
      canRestartSurvivalWave,
      drawFlags,
      resize,
      get view() {
        return { cssW, cssH, scale, offsetX, offsetY, goUntil }
      },
      setPlayerSpectating,
      toggleMyRole,
      requestSwap,
      confirmSwap,
      syncSpectators,
      get online() {
        return online
      },
      setWorld: (world) => {
        W = world.width
        H = world.height
        cols = world.cols || Math.round(W / CELL)
        rows = world.rows || Math.round(H / CELL)
        walls = world.walls.map((w) => ({ ...w }))
        resize()
      },
      currentRules,
      setLocalRules,
      validateRoomRules,
      defaultRoomRules,
      validateBindings,
      get bindings() {
        return bindings
      },
      get localObjectives() {
        return localObjectives
      },
      initLocalSurvival,
      stepLocalSurvival,
      startLocalSurvivalWave,
      endLocalSurvival,
      survivalWavePlan,
      initObjectives,
      stepLocalObjectives,
      respawnLocalPlayers,
      respawnLocalTank,
      objectiveGoal,
      updateCombatFeedback,
      missileLocks,
      applyLocalPreset,
      validatePreset,
      roomStartError,
      createLocalRoom,
      addRoomSeat,
      changeSeat,
      returnToRoom,
      shareLocalRoom,
      get localRoom() {
        return localRoom
      },
      get walls() {
        return walls
      },
      get grid() {
        return grid
      },
      get tanks() {
        return tanks
      },
      get bullets() {
        return bullets
      },
      get pickups() {
        return pickups
      },
      get phase() {
        return phase
      },
      setPhase: (v) => (phase = v),
      update,
      fire,
      clearInput,
      weaponControl,
      detonateOwned,
      ownedGrenades,
      updateHUD,
      laserTrace,
      fireLaser,
      spawnPower,
      validRoomCode,
      cleanRoomCode,
      onlineInviteURL,
      get traces() {
        return traces
      },
      grantPower,
      powerIcon,
      activeTankPowerBadges,
      drawTankPowerBadges,
      renderPowerLegend,
      projectOnlineBullet,
      steerMissile,
      grenadeForecast,
      grenadeDragFactor,
      detonate,
      projectileSpec,
      muzzleProjectile,
      humanControl,
      renderOnlineMotion,
      rayWalls,
      resolveWalls,
      moveTank,
      shotPrediction,
      bfs,
      canDamage,
      isEnemy,
      tankHit,
      updateBullets,
      botControl,
      evaluateBotShot,
      findBankAim,
      leadPoint,
      planBotPath,
      forecastThreats,
      forecastGrenadeBodies,
      chooseGrenadeAvoid,
      chooseDodge,
      setMode,
      setDifficulty,
      finishRound,
      finishMatch,
      startRound,
      hurt,
      resetPreview,
      chatNotificationSound,
      pickupSound,
      initAudio,
      setAudioVolume,
      get audioVolume() {
        return audioVolume
      },
      get audioState() {
        return audio?.state || "none"
      },
      get lastChatNotify() {
        return lastChatNotify
      },
      appendChat,
      chatPacket,
      openChat,
      closeChat,
      switchChatChannel,
      syncChatStatus,
      get roomChat() {
        return roomChat
      },
      acceptOnlineRoomCode,
      localSnapshotFromOnline,
      restoreUnsharedPreview,
      unshareOnlineRoom,
      chatHasFocus,
      onlineControls,
      balanceLocalTeams,
      setChatSendTarget,
      addBullet: (b) => bullets.push(b),
      clearBullets: () => (bullets = []),
      setClock: (v) => (roundClock = v),
      render,
    }
  initFeatures()
  initPresentation()
  initSpectators()
  initRoomChat()
  initFrameSettings()
  initInfinityPreview()
  initMatchmaking()
  syncSound()
  setDifficulty(difficulty)
  setLayout()
  showSafariRecommendation()
  loadOnlineWins()
  renderDeviceWins()
  createLocalRoom()
  initOnlineUI()
  function openPlatformLink() {
    if (location.hash === "#agent") window.leqraPlatformUI.openAgent()
  }
  window.addEventListener("hashchange", openPlatformLink)
  openPlatformLink()
  document.addEventListener("DOMContentLoaded", initIntroTour, { once: true })
  requestAnimationFrame(frame)
})()
