;(() => {
  "use strict"

  const byID = (id) => document.getElementById(id)
  const arena = byID("infiniteArena")
  const pauseMenu = byID("infinitePauseMenu")
  const pauseSidebar = byID("infinitePauseSidebar")
  const header = byID("infiniteHeader")
  const controlsDialog = byID("controlsDialog")
  let canvas = byID("infiniteCanvas")
  const stick = byID("infiniteStick")
  const stickBase = byID("infiniteStickBase")
  const knob = byID("infiniteKnob")
  const fire = byID("infiniteFire")
  const status = byID("infiniteStatus")
  const personalScore = byID("infiniteKills")
  const leaderboard = byID("infiniteLeaderboard")
  const leaderboardPanel = byID("infiniteLeaderboardPanel")
  const leaderboardTitle = byID("infiniteLeaderboardTitle")
  const scoreboardButton = byID("infiniteScoreboardBtn")
  const teamLeaderboard = byID("infiniteTeamScores")
  const resultDialog = byID("infiniteResult")
  const retry = byID("infiniteRetry")
  const geometry = window.leqraInfiniteMaze
  const art = window.leqraInfinityArt
  const net = window.leqraNet
  let ctx = canvas?.getContext("2d", { alpha: false })
  if (!arena || !geometry || !ctx || !art || !net) return

  const STEP = 1 / 60
  const CELL = geometry.cellSize
  const RADIUS = 17
  const BULLET_RADIUS = 3.5
  const COLORS = art.colors,
    powers = art.powers,
    powerTypes = Object.keys(powers),
    noTrail = []
  const POWER_DURATION = 15,
    STAR_DURATION = 8,
    PICKUP_LIFETIME = 30,
    SHOT_RANGE = 18 * CELL,
    BLAST_RADIUS = 220
  const RESPAWN_DELAY = 1
  const RESULT_NOTICE_MS = 1500
  const PROJECTILES = Object.freeze({
    regular: { speed: 282, r: BULLET_RADIUS, life: 5.3, cooldown: 0.34, ammo: 5 },
    rapid: { speed: 846, r: BULLET_RADIUS / 3, life: SHOT_RANGE / 846, cooldown: 0, ammo: 115 },
    scatter: { speed: 846, r: BULLET_RADIUS, life: 3.9, cooldown: 0.27, ammo: 12 },
    homing: { speed: 235, r: 5, life: SHOT_RANGE / 235, cooldown: 0.36, ammo: 3 },
    grenade: { speed: 205, r: 6, life: 10, cooldown: 0.8, ammo: 3 },
    cannon: { speed: 1128, r: 14, life: 5.3, cooldown: 0.85 / 3, ammo: 3 },
    laser: { r: 3, cooldown: 0.85 / 3 },
  })
  function projectileSpec(tank) {
    const spec = PROJECTILES[tank.power || "regular"]
    return tank.power === "rapid" && tank.starmanTime > 0 ? { ...spec, speed: spec.speed * 2 } : spec
  }
  const TAU = Math.PI * 2
  const MAX_BOTS = 128,
    BOTS_PER_PLAYER = 16
  const RECONNECT_WINDOW = 18000,
    SNAPSHOT_TIMEOUT = 2500
  const PING_INTERVAL = 1000,
    PING_TIMEOUT = 6000
  const ROOM_RESUME_KEY = "leqra.infinityResume.v1"
  const BOT_LEVELS = ["dumb", "easy", "normal", "hard"]
  const BOT_TUNING = {
    dumb: { range: 0.35, roam: 0.4, aim: 3 },
    easy: { range: 0.7, roam: 0.75, aim: 1.65 },
    normal: { range: 1, roam: 1, aim: 1 },
    hard: { range: 1.15, roam: 1.15, aim: 0.7 },
  }
  const PRIMARY_KEYS = {
    KeyW: "forward",
    KeyS: "reverse",
    KeyA: "left",
    KeyD: "right",
    KeyQ: "fire",
    KeyC: "fire",
  }
  const LOCAL_KEYS = {
    ArrowUp: "forward",
    ArrowDown: "reverse",
    ArrowLeft: "left",
    ArrowRight: "right",
    Space: "fire",
    Enter: "fire",
  }
  const pressed = new Set()
  const directAim = { active: false, id: null, x: 0, y: 0 }
  let fireDrag = null
  const touchAim = { x: 0, y: 0, cx: 0, cy: 0, reach: 0, assisted: false }
  let session = null,
    frame = 0,
    socket = null,
    mouseAim = null,
    sessionSerial = 0
  let stickPointer = null,
    firePointer = null,
    mousePointer = null,
    mouseTap = false
  let lastTime = 0,
    accumulator = 0,
    connectTimer = 0
  let pausedLeaderboard = null

  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n))
  const angleOf = (n) => Math.atan2(Math.sin(n), Math.cos(n))
  const between = (a, b) => a + Math.random() * (b - a)
  const cellCenter = (n) => (Math.floor(n / CELL) + 0.5) * CELL

  function pilotName() {
    try {
      return localStorage.getItem("leqra.name")?.trim() || "Player 1"
    } catch {
      return "Player 1"
    }
  }

  function setStatus(text) {
    if (!text && session?.followErrorUntil > performance.now()) text = session.followError
    if (!text && session?.leaderboardNoticeUntil > performance.now()) text = session.leaderboardNotice
    status.hidden = !text
    if (status.textContent !== text) status.textContent = text
    renderOnlineCount(session)
  }
  function arenaName(world = session) {
    return world?.online && (!world.room || world.public) ? "公开无限战场" : "无限模式"
  }
  function acceptGodlikeSpawns(world, message, now) {
    if (!world.online || (world.room && !world.public) || !Array.isArray(message.godlikeSpawns)) return
    world.godlikeSeen ||= new Map()
    const names = []
    for (const notice of message.godlikeSpawns.slice(0, 24)) {
      if (
        !Number.isSafeInteger(notice.id) ||
        !Number.isSafeInteger(notice.spawnSerial) ||
        typeof notice.name !== "string"
      )
        continue
      const tank = world.tanks.find(
        (t) =>
          t.id === notice.id &&
          t.spawnSerial === notice.spawnSerial &&
          t.bot &&
          (t.difficulty === "hard" || t.difficulty === "godlike") &&
          t.hp > 0,
      )
      if (!tank) continue
      const key = notice.id + ":" + notice.spawnSerial
      if (world.godlikeSeen.has(key)) continue
      world.godlikeSeen.set(key, true)
      if (world.godlikeSeen.size > 128) world.godlikeSeen.delete(world.godlikeSeen.keys().next().value)
      names.push(tank.name)
    }
    if (names.length) {
      const node = byID("godlikeSpawnNotice")
      node.textContent = names.slice(0, 3).join(", ") + " 在附近出现，小心！"
      node.hidden = false
      world.godlikeWarningUntil = now + 6000
    }
  }

  function localPilots(world = session) {
    if (!world || world.spectating) return []
    return world.controllers.map((seat, index) => {
      const tank = world.tanks.find((tank) => tank.id === seat.id)
      return {
        id: seat.id,
        member: "infinity-" + world.serial + "-" + index,
        name: tank?.name || (index ? world.localName : world.name) || (index ? "副驾驶" : "Player 1"),
        color:
          COLORS[tank?.colorIndex ?? (index ? world.localColorIndex : world.colorIndex)] || COLORS[index],
      }
    })
  }

  function pilotIdentity(world, index, tank) {
    return art.pilotIdentity(
      index,
      tank
        ? {
            id: tank.id,
            name: tank.name || (index ? world.localName : world.name),
            color: COLORS[tank.colorIndex] || COLORS[index],
          }
        : localPilots(world)[index],
      !!world.local,
    )
  }

  function resultIdentity(world) {
    const result = world.result,
      tank = world.tanks.find((tank) => tank.id === result.id)
    if (!result.team && result.id === world.id) return pilotIdentity(world, 0, tank)
    if (!result.team && result.id === world.local?.id) return pilotIdentity(world, 1, tank)
    return {
      label: result.name,
      color: result.team
        ? COLORS[world.rules?.teamColors?.[result.team - 1]] || COLORS[result.team - 1]
        : COLORS[tank?.colorIndex] || COLORS[0],
    }
  }

  function renderOnlineCount(world) {
    const count = byID("infiniteOnlineCount")
    count.hidden = !world?.online
    if (count.hidden) return
    const known = world.joined && !world.failed && Number.isSafeInteger(world.players) && world.players >= 0,
      text = known ? world.players + " 人在线" : "在线人数未知"
    if (count.textContent !== text) count.textContent = text
    count.title = known ? "此战场中的玩家坦克" : "无法获取在线玩家数量。"
  }

  function makeTank(id, x, y, bot = false) {
    return {
      id,
      x,
      y,
      bot,
      angle: between(-Math.PI, Math.PI),
      hp: 1,
      alive: true,
      score: 0,
      colorIndex: bot ? 1 + Math.floor(Math.random() * (COLORS.length - 1)) : 0,
      name: bot ? "Bot " + id.slice(4) : pilotName(),
      cooldown: 0,
      invulnerable: 1,
      spawnProtected: true,
      respawn: 0,
      track: 0,
      recoil: 0,
      speedStacks: 0,
      spawnSerial: 1,
      ammoEpoch: 0,
      machineRounds: 0,
      charges: 0,
      course: null,
      nextDecision: 0,
      nextDumbShot: null,
      dumbTarget: null,
      dumbAim: null,
      dumbAttack: false,
    }
  }

  function teamName(world, team) {
    const name = world.rules?.teamNames?.[team - 1]
    return !name || name === "Team " + team ? team + " 队" : name
  }

  function nextBotTeam(world) {
    const counts = [0, 0, 0, 0]
    for (const tank of world.tanks) if (tank.team) counts[tank.team - 1]++
    let team = 0
    for (let i = 1; i < counts.length; i++) if ((i === 1 || counts[i]) && counts[i] < counts[team]) team = i
    return team + 1
  }

  function applyTankAppearance(world, tank, member) {
    if (world.rules?.teamMode === "teams") tank.team = member?.team || nextBotTeam(world)
    if (member || tank.team)
      tank.colorIndex = art.colorIndex(member?.id ?? 0, tank.team, member?.colorIndex, world.rules)
  }

  function offlineBotRates(rules) {
    const { godlike = 0, ...rates } = art.infinityBotSpawnRates(rules || {})
    rates.hard = Math.min(4, rates.hard + godlike)
    return rates
  }

  function roamingDifficulty(rules) {
    const rates = offlineBotRates(rules),
      total = Object.values(rates).reduce((sum, rate) => sum + rate, 0)
    if (!(total > 0)) return null
    let choice = Math.random() * total,
      last = null
    for (const level of BOT_LEVELS) {
      const rate = rates[level]
      if (rate > 0) {
        last = level
        if (choice < rate) return level
        choice -= rate
      }
    }
    return last
  }

  function mouseAimEnabled() {
    return art.mouseAimEnabled?.() !== false
  }
  function mouseFireEnabled() {
    return art.mouseFireEnabled?.() !== false
  }
  function mouseEnabled() {
    return mouseAimEnabled() || mouseFireEnabled()
  }
  function mouseSeat(world = session) {
    return world?.local && art.hardwareUsesP2?.(true) ? world.local : world
  }
  function padFireHeld(seat) {
    return !!art.gamepadInput?.(seat === session.local ? 1 : 0)?.fire
  }

  function inputState(seat) {
    const input = {
      type: "input",
      paused: pauseMenu.open,
      forward: false,
      reverse: false,
      left: false,
      right: false,
      stickX: 0,
      stickY: 0,
      aimOnly: false,
      fire: false,
    }
    if (input.paused || art.chatOpen()) return input
    input.fire = seat.fireTap
    for (const code of pressed) if (seat.keys[code]) input[seat.keys[code]] = true
    if (seat === session) {
      input.stickX = touchAim.x
      input.stickY = touchAim.y
      if (touchAim.assisted) input.touchAim = true
      input.fire ||= firePointer !== null
      if (directAim.active) {
        if (directAim.independent) Object.assign(input, net.fireAimInput(directAim.x, directAim.y))
        else {
          input.stickX = directAim.x
          input.stickY = directAim.y
          input.aimOnly = true
          input.snapAim = true
        }
      }
    }
    const pad = art.gamepadInput?.(seat === session.local ? 1 : 0),
      padSteering = pad && (Math.hypot(pad.stickX, pad.stickY) > 0.1 || pad.left || pad.right)
    if (seat === mouseSeat()) {
      input.fire ||= mouseFireEnabled() && (mousePointer !== null || mouseTap)
      if (
        mouseAimEnabled() &&
        mouseAim &&
        !padSteering &&
        (seat !== session || (stickPointer === null && !directAim.active))
      ) {
        Object.assign(input, net.fireAimInput(mouseAim.x, mouseAim.y))
      }
    }
    return pad
      ? art.mergeGamepad(input, pad, seat === session && (stickPointer !== null || directAim.active))
      : input
  }

  function phaseExit(tank, maze) {
    if (!maze.blocked(tank.x, tank.y, RADIUS)) return
    const cx = Math.floor(tank.x / CELL),
      cy = Math.floor(tank.y / CELL),
      margin = 4 + RADIUS + 0.01
    let nearest = Infinity,
      x = tank.x,
      y = tank.y
    for (let row = cy - 1; row <= cy + 1; row++)
      for (let col = cx - 1; col <= cx + 1; col++) {
        const xx = clamp(tank.x, col * CELL + margin, (col + 1) * CELL - margin)
        const yy = clamp(tank.y, row * CELL + margin, (row + 1) * CELL - margin)
        const distance = Math.hypot(xx - tank.x, yy - tank.y)
        if (distance < nearest - 1e-8) {
          nearest = distance
          x = xx
          y = yy
        }
      }
    Object.assign(tank, { x, y })
  }

  function mazeMove(maze, tank, dx, dy, phaseEnded) {
    if (phaseEnded) {
      phaseExit(tank, maze)
      return
    }
    if (dx && (tank.ghostTime > 0 || !maze.blocked(tank.x + dx, tank.y, RADIUS))) tank.x += dx
    if (dy && (tank.ghostTime > 0 || !maze.blocked(tank.x, tank.y + dy, RADIUS))) tank.y += dy
  }

  function wallHit(maze, x, y, dx, dy, radius, includeOrigin = false) {
    let hit = null
    const flatX = Math.abs(dx) < 1e-9,
      flatY = Math.abs(dy) < 1e-9,
      sx = Math.sign(dx),
      sy = Math.sign(dy)
    maze.visitWalls(
      Math.min(x, x + dx) - radius,
      Math.min(y, y + dy) - radius,
      Math.max(x, x + dx) + radius,
      Math.max(y, y + dy) + radius,
      (wx, wy, w, h) => {
        const minX = wx - radius,
          maxX = wx + w + radius,
          minY = wy - radius,
          maxY = wy + h + radius
        let x0 = -Infinity,
          x1 = Infinity,
          y0 = -Infinity,
          y1 = Infinity
        if (flatX) {
          if (x < minX || x > maxX) return false
        } else {
          x0 = ((sx > 0 ? minX : maxX) - x) / dx
          x1 = ((sx > 0 ? maxX : minX) - x) / dx
        }
        if (flatY) {
          if (y < minY || y > maxY) return false
        } else {
          y0 = ((sy > 0 ? minY : maxY) - y) / dy
          y1 = ((sy > 0 ? maxY : minY) - y) / dy
        }
        const entry = Math.max(x0, y0),
          exit = Math.min(x1, y1)
        if (entry > 1 || entry > exit || (includeOrigin ? exit < 0 : entry < -0.0001)) return false
        const fraction = Math.max(0, entry)
        const nx = x0 >= y0 - 1e-7 ? -sx : 0
        const ny = y0 >= x0 - 1e-7 ? -sy : 0
        if (!hit || fraction < hit.fraction - 1e-7) hit = { fraction, nx, ny }
        else if (Math.abs(fraction - hit.fraction) < 1e-7) {
          if (nx) hit.nx = nx
          if (ny) hit.ny = ny
        }
        return false
      },
    )
    return hit
  }

  function laserWallHit(maze, x, y, dx, dy, radius) {
    // Search nearby spans first; most beam bounces meet a wall within a cell.
    const length = Math.hypot(dx, dy)
    if (length <= 2 * CELL + 1e-7) return wallHit(maze, x, y, dx, dy, radius)
    const ux = dx / length,
      uy = dy / length
    for (let searched = 0; searched < length;) {
      const span = Math.min(2 * CELL, length - searched),
        hit = wallHit(maze, x + ux * searched, y + uy * searched, ux * span, uy * span, radius)
      if (hit) return { ...hit, fraction: (searched + span * hit.fraction) / length }
      searched += span
    }
    return null
  }

  function canDamage(world, owner, team, target) {
    return target.id === owner || !team || team !== target.team || world.rules?.friendlyFire
  }

  function tankHit(world, bullet, dx, dy, limit, muzzle = false) {
    let tank = null
    const speed2 = dx * dx + dy * dy
    const radius = RADIUS + bullet.r
    for (const target of world.tanks) {
      if (
        !target.hp ||
        (muzzle && target.id === bullet.owner) ||
        bullet.hitTanks?.get(target.id) === (target.spawnSerial || 0) ||
        (bullet.kind !== "grenade" &&
          (target.invulnerable > 0 || !canDamage(world, bullet.owner, bullet.team, target)))
      )
        continue
      const px = bullet.x - target.x,
        py = bullet.y - target.y
      const dot = px * dx + py * dy,
        c = px * px + py * py - radius * radius
      const discriminant = dot * dot - speed2 * c
      if (c > 0 && (dot >= 0 || discriminant < 0)) continue
      const fraction = c <= 0 ? 0 : (-dot - Math.sqrt(discriminant)) / speed2
      if (fraction >= 0 && fraction < limit) {
        limit = fraction
        tank = target
      }
    }
    return { tank, fraction: limit }
  }

  function effect(world, kind, x, y, owner, points) {
    const present = () => presentEffect(world, { kind, x, y, owner, points }, performance.now())
    if (world.impactContact !== undefined) world.flights.deferContact(world.impactContact, present)
    else if (world.impactFlight !== undefined && world.flights?.pending(world.impactFlight))
      world.flights.defer(world.impactFlight, present)
    else present()
  }

  function hurt(
    world,
    target,
    ownerID,
    ownerTeam,
    ownerName,
    starmanContact = false,
    ownerColor = "",
    projectile = null,
    mutualStarman = false,
  ) {
    if (
      world.result ||
      !target.hp ||
      (target.invulnerable > 0 && !(starmanContact && (target.spawnProtected || target.starmanTime > 0))) ||
      !canDamage(world, ownerID, ownerTeam, target)
    )
      return
    const contact = (world.flights ||= new net.ProjectileFlights()).recordContact(
      projectile || { id: world.impactFlight, owner: ownerID, kind: starmanContact ? "starman" : "laser" },
      target,
      world.time / STEP,
      performance.now(),
    )
    if (target.shield > 0 && !starmanContact) {
      target.shieldCharges = Math.max(0, (target.shieldCharges || 1) - 1)
      if (!target.shieldCharges) {
        target.shield = 0
        world.nextHUD = 0
      }
      target.invulnerable = 0.35
      target.spawnProtected = false
      world.impactContact = contact
      effect(world, "shield", target.x, target.y, ownerID)
      delete world.impactContact
      return
    }
    target.hp = 0
    target.alive = false
    delete target.grenadeEpoch
    target.respawn = RESPAWN_DELAY
    target.score--
    if (typeof window !== "undefined")
      window.bojiRounds?.infinityKill(world, target.id, ownerID, target.team, ownerTeam)
    const owner =
      world.tanks.find((tank) => tank.id === ownerID) || world.botPool?.find((tank) => tank.id === ownerID)
    target.killedBy = owner?.name || ownerName || "未知坦克"
    target.killedByColor = owner
      ? art.canonicalColor?.(owner.colorIndex) || COLORS[owner.colorIndex] || ""
      : ownerColor
    if (owner && target.id !== ownerID) owner.score++
    if (target.team) world.teamScores[target.team - 1]--
    if (ownerTeam && target.id !== ownerID) world.teamScores[ownerTeam - 1]++
    world.impactContact = contact
    effect(world, "hit", target.x, target.y, ownerID)
    delete world.impactContact
    // Mutual Starman contact commits both deaths together. Each participant gets
    // one kill and one death, so neither transient +1 may end a target-score game.
    if (!mutualStarman) checkTargetResult(world, ownerID, ownerTeam)
  }

  function checkTargetResult(world, ownerID, ownerTeam) {
    const targetScore = world.rules?.infinityTarget
    if (world.volleyDepth || world.result || !(targetScore > 0)) return
    const owner =
      world.tanks.find((tank) => tank.id === ownerID) || world.botPool?.find((tank) => tank.id === ownerID)
    const team = world.rules?.teamMode === "teams" ? ownerTeam : 0,
      score = team ? world.teamScores[team - 1] : owner?.score
    if (score >= targetScore)
      world.result = { id: ownerID, team, name: team ? teamName(world, team) : owner.name, score }
  }

  function detonate(world, bullet) {
    world.flights?.terminal(
      bullet,
      world.time / STEP,
      Math.max(0, COLORS.indexOf(bullet.color)),
      performance.now(),
    )
    const previousFlight = world.impactFlight
    world.impactFlight = bullet.id
    bullet.dead = true
    effect(world, "blast", bullet.x, bullet.y, bullet.owner)
    if (world.result) {
      world.impactFlight = previousFlight
      return
    }
    world.volleyDepth = (world.volleyDepth || 0) + 1
    for (const tank of world.tanks) {
      const dx = tank.x - bullet.x,
        dy = tank.y - bullet.y
      if (
        tank.hp &&
        canDamage(world, bullet.owner, bullet.team, tank) &&
        Math.hypot(dx, dy) <= BLAST_RADIUS + RADIUS &&
        !wallHit(world.maze, bullet.x, bullet.y, dx, dy, 0)
      )
        hurt(world, tank, bullet.owner, bullet.team, bullet.ownerName, false, bullet.color || "", bullet)
    }
    world.volleyDepth--
    checkTargetResult(world, bullet.owner, bullet.team)
    world.impactFlight = previousFlight
  }

  function weaponControl(world, tank, held, pressed) {
    if (!held || pressed) tank.detonationHeld = false
    if (!tank.hp || world.result) return
    tank.fireHeld = held
    tank.fireBlocked = false
    if (tank.detonationHeld) return
    if (tank.spawnProtected && tank.invulnerable > 1e-9) return
    if (pressed) {
      let detonated = false
      const epoch = net.grenadeEpoch(tank)
      world.volleyDepth = (world.volleyDepth || 0) + 1
      for (const bullet of world.bullets) {
        if (
          !bullet.dead &&
          bullet.kind === "grenade" &&
          bullet.owner === tank.id &&
          net.ammoEpoch(bullet) === epoch
        ) {
          detonate(world, bullet)
          detonated = true
        }
      }
      world.volleyDepth--
      if (detonated) {
        checkTargetResult(world, tank.id, tank.team)
        tank.fireBlocked = held
        tank.detonationHeld = held
        delete tank.grenadeEpoch
        return
      }
    }
    if (
      pressed &&
      !tank.bot &&
      !(tank.cooldown > 1e-9) &&
      net.ammoUnavailable(tank, art.projectileState(tank, false, world.bullets).ammo) &&
      world.time - (tank.dryFireAt ?? -Infinity) + 1e-9 >= net.firePressInterval(tank)
    ) {
      tank.dryFireAt = world.time
      art.dryFire()
    }
    if (held || pressed) {
      tank.fireBlocked = tank.power === "grenade" && held
      fireShot(world, tank)
    }
  }

  function spendWeapon(tank) {
    if (!tank.power || tank.starmanTime > 0) return
    if (tank.power === "rapid" ? --tank.machineRounds > 0 : --tank.charges > 0) return
    net.refillDepletedWeapon(tank, "")
  }

  function traceLaser(world, tank, preview = false) {
    const launch = projectileLaunch(world, tank, tank.angle, 3, 28)
    if (!launch.valid)
      return {
        points: [
          { x: tank.x, y: tank.y },
          { x: tank.x, y: tank.y },
        ],
        target: null,
        targets: [],
      }
    let { x, y, ux, uy } = launch,
      length = 2 * SHOT_RANGE - launch.distance
    const points = [],
      targets = [],
      seen = new Set()
    for (let i = 0; i < 256 && length > 1e-7; i++) {
      const dx = ux * length,
        dy = uy * length
      const wall = laserWallHit(world.maze, x, y, dx, dy, 3)
      const limit = wall?.fraction ?? 1
      const hits = []
      if (!preview) {
        for (const target of world.tanks) {
          if (
            !target.hp ||
            target.invulnerable > 0 ||
            (i === 0 && !launch.bounced && target.id === tank.id) ||
            !canDamage(world, tank.id, tank.team, target) ||
            seen.has(target.id)
          )
            continue
          const px = x - target.x,
            py = y - target.y,
            dot = px * dx + py * dy,
            c = px * px + py * py - (RADIUS + 3) ** 2,
            speed2 = dx * dx + dy * dy,
            discriminant = dot * dot - speed2 * c
          if (c > 0 && (dot >= 0 || discriminant < 0)) continue
          const at = c <= 0 ? 0 : (-dot - Math.sqrt(discriminant)) / speed2
          if (at >= 0 && at < limit) hits.push({ target, at })
        }
        hits.sort((a, b) => a.at - b.at)
        for (const { target } of hits) {
          targets.push(target)
          seen.add(target.id)
        }
      }
      const distance = length * limit
      if (!i) {
        const crop = launch.bounced ? 0 : Math.min(distance, 28, hits.length ? length * hits[0].at : Infinity)
        points.push({ x: x + ux * crop, y: y + uy * crop })
      }
      x += ux * distance
      y += uy * distance
      points.push({ x, y })
      length -= distance
      if (!wall || length <= 1e-7) return { points, target: targets[0], targets }
      if (wall.nx) ux = -ux
      if (wall.ny) uy = -uy
      const nudge = Math.min(0.001, length)
      x += ux * nudge
      y += uy * nudge
      length -= nudge
    }
    return { points, target: targets[0], targets }
  }

  function muzzleBlocked(maze, tank, radius) {
    return false // Wall contacts ricochet at launch instead of blocking readiness.
  }

  function projectileLaunch(world, tank, angle, radius, muzzle) {
    const ux = Math.cos(angle),
      uy = Math.sin(angle),
      { x, y } = tank
    if (tank.power === "cannon" || !(tank.ghostTime > 0))
      return { x, y, ux, uy, distance: 0, muzzle, bounced: false, valid: true }
    return net.wallLaunch(
      x,
      y,
      ux,
      uy,
      radius,
      muzzle,
      world.maze.wallsNear(x - radius - 32, y - radius - 32, x + radius + 32, y + radius + 32),
    )
  }

  function fireShot(world, tank) {
    const boosted = tank.starmanTime > 0
    if (world.result || !tank.hp || (tank.spawnProtected && tank.invulnerable > 1e-9)) return
    if (!boosted && (tank.cooldown > 1e-9 || (tank.power === "rapid" && !tank.machineRounds))) return
    const kind = tank.power || "",
      spec = projectileSpec(tank)
    if (muzzleBlocked(world.maze, tank, spec.r)) return
    const cooldown = boosted ? 0 : spec.cooldown
    const showShot =
      kind === "rapid" || !boosted || kind === "grenade" || world.time + 1e-9 >= (tank.nextBoostEffect || 0)
    if (kind === "laser") {
      const { points, targets } = traceLaser(world, tank)
      Object.assign(tank, { cooldown, cooldownTotal: cooldown, recoil: 1 })
      if (showShot || targets.length) {
        tank.nextBoostEffect = world.time + 4 * STEP
        effect(world, "laser", tank.x, tank.y, tank.id, points)
      }
      world.volleyDepth = (world.volleyDepth || 0) + 1
      for (const target of targets) hurt(world, target, tank.id, tank.team, tank.name)
      world.volleyDepth--
      checkTargetResult(world, tank.id, tank.team)
      spendWeapon(tank)
      return
    }
    const offsets = kind === "scatter" ? [-0.21, 0, 0.21] : [0]
    if (!boosted || !kind) {
      let ammo = 0
      for (const bullet of world.bullets) if (net.occupiesAmmo(tank, bullet)) ammo++
      if (ammo + offsets.length > spec.ammo) return
    }
    Object.assign(tank, { cooldown, cooldownTotal: cooldown, recoil: 1 })
    for (const offset of offsets) {
      const angle = tank.angle + offset,
        launch = projectileLaunch(world, tank, angle, spec.r, kind === "cannon" ? RADIUS + spec.r + 1 : 28),
        ux = launch.ux,
        uy = launch.uy
      if (!launch.valid) {
        effect(world, "impact", tank.x, tank.y, tank.id)
        continue
      }
      const bullet = {
        ...spec,
        id: ++world.lastBullet,
        owner: tank.id,
        ownerName: tank.name,
        team: tank.team,
        kind,
        boosted: boosted && !!kind,
        spawnSerial: tank.spawnSerial || 0,
        ammoEpoch: net.ammoEpoch(tank),
        x: launch.x,
        y: launch.y,
        color: COLORS[tank.colorIndex] || COLORS[0],
        vx: ux * spec.speed,
        vy: uy * spec.speed,
        age: 0,
        bounces: launch.bounced ? 1 : 0,
        seekDelay: launch.bounced ? 0.04 : 0,
        target: null,
        trail: [],
      }
      if (kind === "rapid" && boosted)
        bullet.life = (2 * SHOT_RANGE + launch.distance + launch.muzzle) / spec.speed
      const dx = ux * launch.muzzle,
        dy = uy * launch.muzzle,
        wall = kind === "cannon" ? null : wallHit(world.maze, bullet.x, bullet.y, dx, dy, spec.r)
      const hit = tankHit(world, bullet, dx, dy, wall?.fraction ?? 1.00000001, true),
        visible = Math.min(1, wall?.fraction ?? 1, hit.tank ? hit.fraction : 1)
      ;(world.flights ||= new net.ProjectileFlights()).begin(
        bullet,
        world.time / STEP,
        bullet.x + dx * visible,
        bullet.y + dy * visible,
      )
      if (advanceBullet(world, bullet, launch.muzzle / spec.speed, true)) world.bullets.push(bullet)
    }
    if (kind) art.recycleStarmanProjectiles(world.bullets, tank.id, boosted, net.ammoEpoch(tank))
    if (showShot) {
      tank.nextBoostEffect = world.time + 4 * STEP
      effect(world, "shot:" + kind, tank.x, tank.y, tank.id)
    }
    if (tank.hp) spendWeapon(tank)
  }

  function advanceBullet(world, bullet, remaining, muzzle = false) {
    if (bullet.kind === "cannon") {
      const dx = bullet.vx * remaining,
        dy = bullet.vy * remaining,
        startX = bullet.x,
        startY = bullet.y
      bullet.hitTanks ||= new Map()
      world.volleyDepth = (world.volleyDepth || 0) + 1
      for (;;) {
        bullet.x = startX
        bullet.y = startY
        const hit = tankHit(world, bullet, dx, dy, 1.00000001, muzzle)
        if (!hit.tank) break
        bullet.hitTanks.set(hit.tank.id, hit.tank.spawnSerial || 0)
        bullet.x = startX + dx * hit.fraction
        bullet.y = startY + dy * hit.fraction
        effect(world, "impact", bullet.x, bullet.y, bullet.owner)
        hurt(world, hit.tank, bullet.owner, bullet.team, bullet.ownerName, false, bullet.color || "", {
          ...bullet,
          id: 0,
        })
      }
      bullet.x = startX + dx
      bullet.y = startY + dy
      world.volleyDepth--
      checkTargetResult(world, bullet.owner, bullet.team)
      return true
    }
    for (let i = 0; i < 4 && remaining > 0.000001; i++) {
      const dx = bullet.vx * remaining,
        dy = bullet.vy * remaining
      const wall = bullet.kind === "cannon" ? null : wallHit(world.maze, bullet.x, bullet.y, dx, dy, bullet.r)
      const hit = tankHit(world, bullet, dx, dy, wall?.fraction ?? 1.00000001, muzzle)
      if (hit.tank) {
        bullet.x += dx * hit.fraction
        bullet.y += dy * hit.fraction
        world.flights?.terminal(
          bullet,
          world.time / STEP,
          Math.max(0, COLORS.indexOf(bullet.color)),
          performance.now(),
        )
        const previousFlight = world.impactFlight
        world.impactFlight = bullet.id
        if (bullet.kind === "grenade") detonate(world, bullet)
        else {
          if (bullet.kind === "cannon" || bullet.kind === "homing")
            effect(world, "impact", bullet.x, bullet.y, bullet.owner)
          hurt(
            world,
            hit.tank,
            bullet.owner,
            bullet.team,
            bullet.ownerName,
            false,
            bullet.color || "",
            bullet,
          )
        }
        world.impactFlight = previousFlight
        return false
      }
      if (!wall) {
        bullet.x += dx
        bullet.y += dy
        return true
      }
      const bounceLimit = ["homing", "rapid", "grenade"].includes(bullet.kind) ? 128 : 22
      if (++bullet.bounces > bounceLimit) {
        if (bullet.kind === "grenade") detonate(world, bullet)
        return false
      }
      bullet.x += dx * wall.fraction
      bullet.y += dy * wall.fraction
      world.flights?.vertex(bullet, world.time / STEP)
      bullet.x += wall.nx * 0.12
      bullet.y += wall.ny * 0.12
      if (wall.nx) bullet.vx *= -1
      if (wall.ny) bullet.vy *= -1
      bullet.target = null
      bullet.seekDelay = 0.04
      if (nearCamera(world, bullet.x, bullet.y, CELL * 7)) art.ricochet()
      if (muzzle) return true // The first reflected frame stays at the visible barrel tip.
      remaining *= 1 - wall.fraction
    }
    return true
  }

  function guide(world, bullet, dt) {
    bullet.seekDelay = Math.max(0, bullet.seekDelay - dt)
    if (bullet.age < 0.1 || bullet.seekDelay > 0) return
    let target,
      best = 10 * CELL
    const speed = Math.hypot(bullet.vx, bullet.vy)
    for (const tank of world.tanks) {
      if (
        tank.id === bullet.owner ||
        (bullet.team && tank.team === bullet.team) ||
        !tank.hp ||
        tank.invulnerable > 0 ||
        (bullet.target !== null && tank.id !== bullet.target)
      )
        continue
      const dx = tank.x - bullet.x,
        dy = tank.y - bullet.y,
        distance = Math.hypot(dx, dy)
      if (distance >= best || dx * bullet.vx + dy * bullet.vy < -0.75 * distance * speed) continue
      if (!wallHit(world.maze, bullet.x, bullet.y, dx, dy, bullet.r)) {
        best = distance
        target = tank
      }
    }
    if (!target) {
      if (bullet.target !== null) bullet.seekDelay = 0.06
      bullet.target = null
      return
    }
    bullet.target = target.id
    const angle = Math.atan2(bullet.vy, bullet.vx)
    const maxTurn = art.missileTurn * dt
    const turn = clamp(
      angleOf(Math.atan2(target.y - bullet.y, target.x - bullet.x) - angle),
      -maxTurn,
      maxTurn,
    )
    bullet.vx = Math.cos(angle + turn) * speed
    bullet.vy = Math.sin(angle + turn) * speed
  }

  function clearCell(world, origin, min, max, clearance) {
    const clear = (x, y) =>
      world.tanks.every((tank) => !tank.hp || Math.hypot(tank.x - x, tank.y - y) >= clearance)
    for (let i = 0; i < 30; i++) {
      const direction = between(0, TAU),
        distance = between(min, max)
      const x = cellCenter(origin.x + Math.cos(direction) * distance)
      const y = cellCenter(origin.y + Math.sin(direction) * distance)
      if (clear(x, y)) return { x, y }
    }
    const cx = cellCenter(origin.x),
      cy = cellCenter(origin.y),
      limit = Math.ceil(max / CELL)
    for (let row = -limit; row <= limit; row++)
      for (let col = -limit; col <= limit; col++) {
        const x = cx + col * CELL,
          y = cy + row * CELL,
          distance = Math.hypot(x - origin.x, y - origin.y)
        if (distance >= min && distance <= max && clear(x, y)) return { x, y }
      }
    return null
  }

  const NEIGHBORS = [
    [CELL, 0],
    [-CELL, 0],
    [0, CELL],
    [0, -CELL],
  ]

  function botCourse(maze, bot, player) {
    const origin = { x: cellCenter(bot.x), y: cellCenter(bot.y) }
    const goalX = cellCenter(player.x),
      goalY = cellCenter(player.y)
    const visits = new Set([origin.x + "," + origin.y])
    const queue = [{ ...origin, step: null }]
    let nearest = null,
      nearestDistance = Infinity
    for (let i = 0; i < queue.length; i++) {
      const { x, y, step } = queue[i]
      if (step) {
        const distance = Math.hypot(goalX - x, goalY - y)
        if (distance < nearestDistance) {
          nearestDistance = distance
          nearest = step
        }
        if (distance === 0) break
      }
      for (const [dx, dy] of NEIGHBORS) {
        const nx = x + dx,
          ny = y + dy,
          key = nx + "," + ny
        if (
          Math.abs(nx - origin.x) > 4 * CELL ||
          Math.abs(ny - origin.y) > 4 * CELL ||
          visits.has(key) ||
          maze.blocked(x + dx / 2, y + dy / 2, RADIUS)
        )
          continue
        visits.add(key)
        queue.push({ x: nx, y: ny, step: step || { x: nx, y: ny } })
      }
    }
    return nearest
  }

  function botFireSafe(world, tank) {
    const tanks = world.tanks,
      ally = (target) => target.id === tank.id || (tank.team && tank.team === target.team),
      blastReaches = (x, y, target) =>
        Math.hypot(target.x - x, target.y - y) <= BLAST_RADIUS + RADIUS &&
        !wallHit(world.maze, x, y, target.x - x, target.y - y, 0)
    let armed = false,
      useful = false
    for (const b of world.bullets) {
      if (
        b.dead ||
        b.kind !== "grenade" ||
        b.owner !== tank.id ||
        net.ammoEpoch(b) !== net.grenadeEpoch(tank)
      )
        continue
      armed = true
      if (blastReaches(b.x, b.y, tank)) return false
      for (const target of tanks) {
        if (
          !target.hp ||
          target.invulnerable > 0 ||
          !canDamage(world, tank.id, tank.team, target) ||
          !blastReaches(b.x, b.y, target)
        )
          continue
        if (ally(target)) return false
        useful ||= b.age > 0.22
      }
    }
    if (armed) return useful
    const kind = tank.power || ""
    if (kind === "laser") return !traceLaser(world, tank).targets.some(ally)
    if (kind === "cannon") return true
    const spec = projectileSpec(tank)
    for (const offset of kind === "scatter" ? [-0.21, 0, 0.21] : [0]) {
      const launch = projectileLaunch(world, tank, tank.angle + offset, spec.r, 0)
      if (!launch.valid) return false
      const b = { x: launch.x, y: launch.y, owner: tank.id, team: tank.team, kind, r: spec.r }
      let { ux, uy } = launch,
        left = kind === "grenade" ? BLAST_RADIUS + 2 * RADIUS + spec.r : spec.speed * 0.65
      for (let segment = 0; segment < 4 && left > 1; segment++) {
        const dx = ux * left,
          dy = uy * left,
          wall = wallHit(world.maze, b.x, b.y, dx, dy, spec.r),
          limit = wall?.fraction ?? 1.00000001,
          hit = tankHit(world, b, dx, dy, limit, segment === 0 && !launch.bounced)
        if (hit.tank) {
          if (ally(hit.tank)) return false
          if (kind === "grenade" && blastReaches(b.x + dx * hit.fraction, b.y + dy * hit.fraction, tank))
            return false
          break
        }
        if (!wall) break
        b.x += dx * limit + wall.nx * 0.12
        b.y += dy * limit + wall.ny * 0.12
        left *= 1 - limit
        if (wall.nx) ux = -ux
        if (wall.ny) uy = -uy
      }
    }
    return true
  }

  function botInput(world, tank, locals) {
    let pilot,
      best = Infinity
    const targets = tank.team ? world.tanks : locals
    for (const target of targets) {
      if (!target.hp || target === tank || (tank.team && target.team === tank.team)) continue
      const distance = Math.hypot(target.x - tank.x, target.y - tank.y)
      if (distance < best) {
        pilot = target
        best = distance
      }
    }
    if (tank.difficulty === "dumb" && world.time < tank.nextDecision && tank.dumbTarget != null) {
      pilot = targets.find(
        (target) =>
          target.id === tank.dumbTarget &&
          target.hp &&
          target !== tank &&
          !(tank.team && target.team === tank.team),
      )
    }
    if (!pilot) return net.neutral()
    const tune = BOT_TUNING[tank.difficulty] || BOT_TUNING.normal
    const dx = pilot.x - tank.x,
      dy = pilot.y - tank.y,
      distance = Math.hypot(dx, dy)
    const seesPilot =
      distance < CELL * (tank.difficulty === "dumb" ? 8 : 6) * tune.range &&
      !wallHit(world.maze, tank.x, tank.y, dx, dy, BULLET_RADIUS)
    if (tank.difficulty === "dumb") {
      if (!Number.isFinite(tank.nextDumbShot)) tank.nextDumbShot = world.time + 1.8
      if (world.time >= tank.nextDecision) {
        tank.nextDecision = world.time + 0.9
        tank.dumbTarget = pilot.id
        tank.dumbAim = Math.atan2(dy, dx) + between(-0.6, 0.6)
        tank.dumbAttack = Math.random() >= 0.35
        if (!seesPilot) tank.course = botCourse(world.maze, tank, pilot)
      }
      const tx = seesPilot ? Math.cos(tank.dumbAim) : (tank.course?.x ?? tank.x) - tank.x
      const ty = seesPilot ? Math.sin(tank.dumbAim) : (tank.course?.y ?? tank.y) - tank.y
      const aim = Math.atan2(ty, tx)
      const fire =
        seesPilot &&
        tank.dumbAttack &&
        !(pilot.invulnerable > 0) &&
        world.time >= tank.nextDumbShot &&
        Math.abs(angleOf(aim - tank.angle)) < 0.36 &&
        botFireSafe(world, tank)
      if (fire) tank.nextDumbShot = world.time + 1.8
      return {
        stickX: Math.cos(aim) * 0.72 * tune.roam,
        stickY: Math.sin(aim) * 0.72 * tune.roam,
        aimOnly: seesPilot || Math.hypot(tx, ty) < 5,
        fire,
      }
    }
    if (!seesPilot && world.time >= tank.nextDecision) {
      tank.course = botCourse(world.maze, tank, pilot)
      tank.nextDecision = world.time + between(0.25, 0.5) / tune.roam
    }
    const tx = seesPilot ? dx : (tank.course?.x ?? tank.x) - tank.x
    const ty = seesPilot ? dy : (tank.course?.y ?? tank.y) - tank.y
    const aim = Math.atan2(ty, tx)
    return {
      stickX: Math.cos(aim) * tune.roam,
      stickY: Math.sin(aim) * tune.roam,
      aimOnly: Math.hypot(tx, ty) < 5 || (seesPilot && distance < 115),
      fire:
        seesPilot &&
        !(pilot.invulnerable > 0) &&
        Math.abs(angleOf(aim - tank.angle)) < 0.16 * tune.aim &&
        botFireSafe(world, tank),
    }
  }

  const pickupRefillDelay = () => between(1.25, 2.5)

  function populatePickups(world, locals, dt) {
    for (const pickup of world.pickups) pickup.life -= dt
    world.pickups = world.pickups.filter((pickup) => pickup.life > 0)
    if (world.time < world.nextPickup) return
    world.nextPickup = world.time + pickupRefillDelay()
    world.pickups = world.pickups.filter((pickup) =>
      locals.some((tank) => Math.hypot(pickup.x - tank.x, pickup.y - tank.y) < CELL * 11),
    )
    if (!locals.length) return
    const first = world.pickupPilot++ % locals.length
    for (let seat = 0; seat < locals.length; seat++) {
      const pilot = locals[(first + seat) % locals.length]
      if (!pilot.hp) continue
      let nearby = world.pickups.filter(
        (pickup) => Math.hypot(pickup.x - pilot.x, pickup.y - pilot.y) < CELL * 5,
      ).length
      if (nearby >= 3 || world.pickups.length >= locals.length * 6) continue
      const cx = cellCenter(pilot.x),
        cy = cellCenter(pilot.y)
      for (let i = 0; i < 90 && nearby < 3 && world.pickups.length < locals.length * 6; i++) {
        const dx = Math.floor(between(-3, 4)),
          dy = Math.floor(between(-3, 4))
        if (dx * dx + dy * dy > 12) continue
        const x = cx + dx * CELL,
          y = cy + dy * CELL
        if (
          world.tanks.some((tank) => tank.hp && Math.hypot(tank.x - x, tank.y - y) < 0.85 * CELL) ||
          world.pickups.some((pickup) => Math.hypot(pickup.x - x, pickup.y - y) < 1.1 * CELL)
        )
          continue
        world.pickups.push({ x, y, life: PICKUP_LIFETIME, type: art.choosePickup(powerTypes) })
        nearby++
      }
    }
  }

  function respawnOfflineTank(world, tank, point) {
    const fresh = makeTank(tank.id, point.x, point.y, tank.bot)
    const fireHeld = !tank.bot && inputState(tank.id === world.local?.id ? world.local : world).fire
    Object.assign(tank, fresh, {
      name: tank.name,
      colorIndex: tank.colorIndex,
      score: tank.score,
      ammoEpoch: net.ammoEpoch(tank),
      spawnSerial: tank.spawnSerial + 1,
      killedBy: "",
      killedByColor: "",
      power: "",
      powerTime: 0,
      charges: 0,
      shield: 0,
      shieldCharges: 0,
      ghostTime: 0,
      speedTime: 0,
      starmanTime: 0,
      fireHeld,
      fireBlocked: false,
      detonationHeld: false,
    })
    net.refillAmmo(tank)
  }

  function parkBot(world, bot) {
    bot.pooledAt = world.time
    world.botPool.push(bot)
  }

  function populateBots(world, locals) {
    const rate = Object.values(offlineBotRates(world.rules)).reduce(
      (sum, value) => sum + value,
      0,
    )
    const limit =
      (!world.rules || world.rules.infinityRandomBots) && rate > 0
        ? Math.min(MAX_BOTS, locals.length * BOTS_PER_PLAYER)
        : 0
    let count = 0
    world.tanks = world.tanks.filter((tank) => {
      if (!tank.ambient) return true
      if ((!tank.hp && tank.respawn <= 1e-9) || ++count > limit) {
        parkBot(world, tank)
        return false
      }
      return true
    })
    world.botBudget = limit
    const living = locals.filter((tank) => tank.hp)
    for (let i = world.tanks.length - 1; i >= 0; i--) {
      const bot = world.tanks[i]
      if (
        !bot.ambient ||
        locals.some(
          (pilot) => Math.abs(pilot.x - bot.x) <= CELL * 16 && Math.abs(pilot.y - bot.y) <= CELL * 16,
        )
      )
        continue
      parkBot(world, bot)
      world.tanks.splice(i, 1)
    }
    if (!limit || world.time < world.nextBot) return
    world.nextBot = world.time + between(1, 2) / rate
    if (!living.length) return
    const roaming = world.tanks.filter((tank) => tank.ambient)
    const counts = living.map(() => 0)
    for (const bot of roaming) {
      let nearest = 0,
        best = Infinity
      for (let i = 0; i < living.length; i++) {
        const d = Math.hypot(bot.x - living[i].x, bot.y - living[i].y)
        if (d < best) {
          best = d
          nearest = i
        }
      }
      counts[nearest]++
    }
    for (let spawn = 0; spawn < living.length && roaming.length < limit; spawn++) {
      let index = 0
      for (let i = 1; i < counts.length; i++) if (counts[i] < counts[index]) index = i
      if (counts[index] >= BOTS_PER_PLAYER) break
      const point = clearCell(world, living[index], 3 * CELL, 6 * CELL, 1.9 * CELL)
      if (!point) {
        counts[index] = BOTS_PER_PLAYER
        continue
      }
      const difficulty = roamingDifficulty(world.rules)
      const pooled = world.botPool.findIndex(
        (bot) => bot.difficulty === difficulty && (bot.hp || bot.respawn <= world.time - bot.pooledAt + 1e-9),
      )
      let bot = pooled >= 0 ? world.botPool.splice(pooled, 1)[0] : null
      if (bot) {
        respawnOfflineTank(world, bot, point)
        delete bot.pooledAt
      } else {
        if ([...roaming, ...world.botPool].filter((bot) => bot.difficulty === difficulty).length >= MAX_BOTS)
          continue
        const used = new Set([...roaming, ...world.botPool].map((bot) => bot.botNumber))
        let number = 1
        while (used.has(number)) number++
        if (number > MAX_BOTS * BOT_LEVELS.length) continue
        bot = makeTank("bot-" + ++world.lastBot, point.x, point.y, true)
        Object.assign(bot, { ambient: true, botNumber: number, name: "Bot " + number, difficulty })
        applyTankAppearance(world, bot)
      }
      counts[index]++
      world.tanks.push(bot)
      roaming.push(bot)
    }
  }

  function offlineStep(world, dt) {
    world.time += dt
    const locals = world.tanks.slice(0, world.controllers.length)
    populateBots(world, locals)
    populatePickups(world, locals, dt)
    for (const tank of world.tanks) {
      if (!tank.hp) {
        tank.respawn -= dt
        if (tank.ambient) continue
        if (tank.respawn <= 1e-9) {
          const point = clearCell(world, tank, 2 * CELL, 5 * CELL, 1.9 * CELL)
          if (point) {
            respawnOfflineTank(world, tank, point)
          }
        }
        continue
      }
      for (const key of ["invulnerable", "shield", "starmanTime", "cooldown"]) {
        const value = (tank[key] || 0) - dt
        tank[key] = value > 1e-9 ? value : 0
      }
      if (!tank.invulnerable) tank.spawnProtected = false
      if (tank.shield === 0) tank.shieldCharges = 0
      const wasGhost = tank.ghostTime > 0
      tank.ghostTime = Math.max(0, (tank.ghostTime || 0) - dt)
      if (wasGhost && tank.ghostTime <= 1e-9) {
        tank.ghostTime = 0
        world.moveTank(tank, 0, 0, true)
      }
      if (!(tank.starmanTime > 0)) {
        tank.powerTime = Math.max(0, (tank.powerTime || 0) - dt)
        if (tank.power && tank.powerTime <= 1e-9) {
          net.clearWeapon(tank, "")
          net.refillAmmo(tank)
          world.nextHUD = 0
        }
      }
      tank.recoil = Math.max(0, tank.recoil - 9 * dt)
    }
    const actors = world.tanks.filter((tank) => tank.hp)
    const tick = Math.round(world.time / STEP)
    for (let i = 0; i < actors.length; i++) {
      const tank = actors[(tick + i) % actors.length]
      if (!tank.hp) continue
      const controls = tank.bot
        ? botInput(world, tank, locals)
        : inputState(tank.id === world.local?.id ? world.local : world)
      if (tank.bot && tank.fireBlocked) controls.fire = false
      ;(world.movementInputs ||= new Map()).set(tank.id, controls)
      net.move(tank, controls, dt, world.moveTank, false, false)
      for (const pickup of world.pickups) {
        if (pickup.life <= 0 || Math.hypot(pickup.x - tank.x, pickup.y - tank.y) >= RADIUS + 13) continue
        pickup.life = 0
        art.grantPower(tank, pickup.type, POWER_DURATION, STAR_DURATION)
        world.nextHUD = 0
        if (tank.bot && pickup.type === "grenade") tank.fireHeld = false
        effect(world, "pickup", tank.x, tank.y, tank.id)
      }
      const seat = tank.id === world.local?.id ? world.local : world,
        pressed =
          (controls.fire && !tank.fireHeld) ||
          (!tank.bot && (seat.fireTap || (seat === mouseSeat(world) && mouseTap)))
      weaponControl(world, tank, controls.fire, pressed)
      if (!tank.bot) {
        seat.fireTap = false
        if (seat === mouseSeat(world)) mouseTap = false
      }
      if (world.result) return
    }
    for (let i = 0; i < actors.length; i++) {
      const attacker = actors[(tick + i) % actors.length]
      if (!attacker.hp || !(attacker.starmanTime > 0)) continue
      for (const target of actors) {
        const mutual = target.starmanTime > 0
        if (
          target === attacker ||
          !target.hp ||
          (target.invulnerable > 0 && !target.spawnProtected && !mutual) ||
          !canDamage(world, attacker.id, attacker.team, target)
        )
          continue
        if (mutual && !canDamage(world, target.id, target.team, attacker)) continue
        const dx = target.x - attacker.x,
          dy = target.y - attacker.y
        if (
          dx * dx + dy * dy <= 4 * RADIUS * RADIUS &&
          !wallHit(world.maze, attacker.x, attacker.y, dx, dy, 0, true)
        ) {
          hurt(world, target, attacker.id, attacker.team, attacker.name, true, "", null, mutual)
          if (mutual) {
            hurt(world, attacker, target.id, target.team, target.name, true, "", null, true)
            break
          }
          if (world.result) return
        }
      }
    }
    stepOfflineBullets(world, dt)
  }

  function stepOfflineBullets(world, dt) {
    world.bullets = world.bullets.filter((bullet) => {
      if (bullet.dead) return false
      if (world.result) return true
      const span = Math.min(dt, bullet.life)
      bullet.life -= span
      bullet.age += span
      if (bullet.kind === "homing" || bullet.kind === "grenade") guide(world, bullet, span)
      if (bullet.kind === "grenade") {
        const drag = art.grenadeDragFactor(bullet.life + span, bullet.life)
        bullet.vx *= drag
        bullet.vy *= drag
      }
      if (bullet.kind !== "rapid") {
        bullet.trail.push({ x: bullet.x, y: bullet.y })
        if (bullet.trail.length > 6) bullet.trail.shift()
      }
      if (!advanceBullet(world, bullet, span)) return false
      if (bullet.life > 1e-9) return true
      if (bullet.kind === "grenade") detonate(world, bullet)
      return false
    })
  }

  function setupBindings(bindings, fallback) {
    const layout = Array.isArray(bindings) ? bindings : [bindings]
    const keys = {}
    for (const entry of layout) {
      for (const action of ["forward", "reverse", "left", "right", "fire", "fireAlt"]) {
        if (entry?.[action]) keys[entry[action]] = action === "fireAlt" ? "fire" : action
      }
    }
    return Object.keys(keys).length ? keys : fallback
  }

  function alignControlHints(hint) {
    const rows = [...hint.querySelectorAll(".control-groups")].map((row) => [...row.children].slice(0, 5))
    if (rows.length !== 2 || rows.some((row) => row.length !== 5)) return
    const saved = rows
      .flat()
      .map((group) => ({ group, width: group.style.width, maxWidth: group.style.maxWidth }))
    for (const { group } of saved) {
      group.style.width = "max-content"
      group.style.maxWidth = "none"
    }
    const widths = rows[0].map((_, index) =>
      Math.ceil(Math.max(...rows.map((row) => row[index].getBoundingClientRect().width))),
    )
    for (const { group, width, maxWidth } of saved) {
      group.style.width = width
      group.style.maxWidth = maxWidth
    }
    for (const row of rows)
      row.forEach((group, index) => {
        group.style.width = widths[index] + "px"
      })
  }

  function refreshBindings(world) {
    arena.dataset.spectating = String(!!world.spectating)
    if (world.spectating) {
      world.keys = {}
      const hint = byID("infiniteControlsHint")
      if (hint) hint.textContent = "在排行榜选择一辆坦克进行跟随，滚动可查看所有坦克。"
      canvas.setAttribute("aria-label", "正在观战房间的无限对战。可在排行榜选择一辆坦克跟随。")
      world.controlPilots = "[]"
      art.syncCallsignEditors?.()
      return
    }
    const bindings = world.readBindings()
    const layout = Array.isArray(bindings) ? bindings : [bindings]
    const hardwareP2 = !!world.local && art.hardwareUsesP2?.(true)
    world.keys = hardwareP2
      ? {}
      : world.local
        ? setupBindings(layout[0], PRIMARY_KEYS)
        : setupBindings(layout, { ...PRIMARY_KEYS, ...LOCAL_KEYS })
    if (world.local)
      world.local.keys = hardwareP2
        ? setupBindings(layout, { ...PRIMARY_KEYS, ...LOCAL_KEYS })
        : setupBindings(layout[1], LOCAL_KEYS)
    const hint = byID("infiniteControlsHint")
    if (!hint) return
    const pilot = pilotIdentity(world, 0),
      second = world.local && pilotIdentity(world, 1)
    const content =
      art.controlHintHTML(
        world.keys,
        second ? pilot.label : "",
        art.isTouchUI() ? "touch" : mouseEnabled() ? "mouse" : "",
        pilot.color,
      ) +
      (second
        ? art.controlHintHTML(
            world.local.keys,
            second.label,
            hardwareP2 && mouseEnabled() ? "mouse" : "",
            second.color,
          )
        : "")
    if (hint.innerHTML !== content) {
      hint.innerHTML = content
      const revision = (world.controlHintRevision = (world.controlHintRevision || 0) + 1)
      const align = () => {
        if (session === world && arena.open && world.controlHintRevision === revision && !art.isTouchUI())
          alignControlHints(hint)
      }
      Promise.resolve().then(align)
      document.fonts?.ready.then(align)
    }
    canvas.setAttribute(
      "aria-label",
      arenaName(world) +
        "迷宫。" +
        pilot.label +
        (second ? "和" + second.label : "") +
        "。操作提示见战场下方。",
    )
    fire.setAttribute("aria-label", "开火键 " + pilot.label)
    stick.setAttribute("aria-label", "移动与瞄准 " + pilot.label)
    world.controlPilots = JSON.stringify(localPilots(world))
    art.syncCallsignEditors?.()
  }

  function interpolate(previous, current, alpha) {
    if (
      !previous ||
      previous.hp === 0 ||
      current.hp === 0 ||
      previous.spawnSerial !== current.spawnSerial ||
      previous.ghostTime > 0 !== current.ghostTime > 0 ||
      Math.hypot(previous.x - current.x, previous.y - current.y) > CELL
    )
      return current
    return net.blendBody(
      {
        ...current,
        track: (previous.track || 0) + ((current.track || 0) - (previous.track || 0)) * alpha,
        x: previous.x + (current.x - previous.x) * alpha,
        y: previous.y + (current.y - previous.y) * alpha,
        angle: previous.angle + angleOf(current.angle - previous.angle) * alpha,
      },
      previous,
      current,
      alpha,
    )
  }

  function offlineTankPose(world, tank, remaining) {
    const seat = world.controllers.find((seat) => seat.id === tank.id)
    const input = seat ? inputState(seat) : world.movementInputs?.get(tank.id) || net.neutral()
    if (seat) {
      seat.motion ||= new net.MotionPresenter()
      return seat.motion.render(tank, input, remaining, Math.round(world.time / STEP), world.moveTank)
    }
    return net.visualMove(tank, input, remaining, world.moveTank)
  }

  function offlineBulletPose(world, bullet, remaining) {
    if (!(remaining > 0)) return bullet
    const value = { ...bullet },
      span = Math.min(remaining, bullet.life)
    value.life -= span
    value.age = (value.age || 0) + span
    if (!world.online && (value.kind === "homing" || value.kind === "grenade")) guide(world, value, span)
    if (value.kind === "grenade") {
      const drag = art.grenadeDragFactor(bullet.life, value.life)
      value.vx *= drag
      value.vy *= drag
    }
    let rest = span
    for (let i = 0; i < 4 && rest > 1e-8; i++) {
      const dx = value.vx * rest,
        dy = value.vy * rest
      const wall = value.kind === "cannon" ? null : wallHit(world.maze, value.x, value.y, dx, dy, value.r)
      const hit = world.online ? null : tankHit(world, value, dx, dy, wall?.fraction ?? 1.00000001)
      if (hit?.tank) {
        value.x += dx * hit.fraction
        value.y += dy * hit.fraction
        break
      }
      if (!wall) {
        value.x += dx
        value.y += dy
        break
      }
      value.x += dx * wall.fraction + wall.nx * 0.12
      value.y += dy * wall.fraction + wall.ny * 0.12
      value.bounces++
      if (wall.nx) value.vx = -value.vx
      if (wall.ny) value.vy = -value.vy
      rest *= 1 - wall.fraction
    }
    return value
  }

  function onlineBulletPose(world, bullet, frame) {
    if (!frame?.a.bulletMap || !frame.b.bulletMap) return undefined
    if (frame.time < frame.a.netTime) return null
    const a = frame.a.bulletMap.get(bullet.id),
      b = frame.b.bulletMap.get(bullet.id)
    if (frame.alpha === 1) return b ? offlineBulletPose(world, b, Math.min(0.075, frame.extrapolate)) : null
    if (!a) return null
    const span = (frame.b.netTime - frame.a.netTime) / 1000,
      elapsed = Math.max(0, frame.time - frame.a.netTime) / 1000
    if (!b) return offlineBulletPose(world, a, Math.min(0.075, elapsed))
    if (a.bounces !== b.bounces) {
      const cache = (world.ricochetPaths ||= new Map()),
        key = frame.a.tick + ":" + frame.b.tick + ":" + bullet.id
      let saved = cache.get(key)
      if (!saved || saved.a !== a || saved.b !== b) {
        saved = {
          a,
          b,
          path: net.RicochetPath.between(a, b, span, (kind, x, y, dx, dy, r) =>
            kind === "cannon" ? null : wallHit(world.maze, x, y, dx, dy, r),
          ),
        }
        if (cache.size >= 256) cache.delete(cache.keys().next().value)
        cache.set(key, saved)
      }
      return saved.path
        ? saved.path.sample(frame.alpha)
        : offlineBulletPose(world, a, Math.min(0.075, elapsed))
    }
    const f = frame.alpha
    return {
      ...b,
      x: a.x + (b.x - a.x) * f,
      y: a.y + (b.y - a.y) * f,
      vx: a.vx + (b.vx - a.vx) * f,
      vy: a.vy + (b.vy - a.vy) * f,
      life: a.life + (b.life - a.life) * f,
      trail: b.kind === "rapid" ? null : b.trail || [a, b],
    }
  }

  function labelFontSize(zoom) {
    return (art.tankLabelFontSize?.(zoom, true) ?? Math.min(26, Math.max(18, 19 * zoom))) / zoom
  }
  function drawTank(
    tank,
    highlight,
    zoom,
    ratio,
    label = tank.name || "坦克",
    deferCounts = false,
    labelLayout = null,
    wreck = false,
    maze = null,
  ) {
    const color = COLORS[tank.colorIndex] || COLORS[0]
    ctx.save()
    ctx.translate(tank.x, tank.y)
    if (wreck) {
      ctx.save()
      ctx.rotate(net.bodyHeading(tank))
      ctx.globalAlpha = 0.6
      ctx.fillStyle = "#091116"
      art.rect(ctx, -18, -16, 36, 32, 5)
      ctx.fill()
      ctx.strokeStyle = "#46545a"
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(-8, -8)
      ctx.lineTo(8, 8)
      ctx.moveTo(8, -8)
      ctx.lineTo(-8, 8)
      ctx.stroke()
      ctx.restore()
    } else {
      const shields = tank.shield > 0 ? tank.shieldCharges || 1 : 0
      if (shields || tank.invulnerable > 0 || highlight) {
        ctx.strokeStyle = shields ? powers.shield.color : highlight ? color : art.theme.protection
        ctx.lineWidth = 1.6
        ctx.globalAlpha = shields ? 0.78 : tank.invulnerable > 0 ? 0.55 : 0.2
        if (!shields && !(tank.invulnerable > 0)) ctx.setLineDash([3, 6])
        for (let i = 0; i < Math.max(1, shields); i++) {
          ctx.beginPath()
          ctx.arc(0, 0, shields ? 26 + i * 4 : highlight && tank.invulnerable > 0 ? 34 : 25, 0, TAU)
          ctx.stroke()
        }
        ctx.setLineDash([])
        ctx.globalAlpha = 1
      }
      if (tank.starmanTime > 0) {
        const colors = ["#ff758f", "#f9ed75", "#79d878", "#62dcff", "#ba91ff"]
        ctx.lineWidth = 2.5
        colors.forEach((color, i) => {
          ctx.strokeStyle = color
          ctx.beginPath()
          ctx.arc(0, 0, 24, (i * TAU) / colors.length, ((i + 0.85) * TAU) / colors.length)
          ctx.stroke()
        })
      }
      ctx.save()
      ctx.rotate(net.bodyHeading(tank))
      if (tank.ghostTime > 0) ctx.globalAlpha = tank.starmanTime > 0 ? 0.84 : 0.58
      if (tank.speedTime > 0) {
        ctx.strokeStyle = powers.speed.color
        ctx.lineWidth = 2
        for (let i = 0; i < (tank.speedStacks || 1); i++)
          for (const y of [8 + i * 2.2, -8 - i * 2.2]) {
            ctx.beginPath()
            ctx.moveTo(-22, y)
            ctx.lineTo(-34 - i * 3, y)
            ctx.stroke()
          }
      }
      const radius =
        tank.power === "cannon" ? BULLET_RADIUS : PROJECTILES[tank.power || "regular"]?.r || BULLET_RADIUS
      let wall =
          maze && wallHit(maze, tank.x, tank.y, Math.cos(tank.angle) * 30, Math.sin(tank.angle) * 30, radius),
        clearance = radius
      if (!wall && maze && tank.ghostTime > 0) {
        wall = wallHit(maze, tank.x, tank.y, Math.cos(tank.angle) * 30, Math.sin(tank.angle) * 30, 0)
        clearance = 0.5
      }
      const skin = {
        color,
        track: tank.track || 0,
        recoil: tank.recoil || 0,
        barrelRetraction: net.barrelRetraction(tank.recoil, wall?.fraction, clearance),
      }
      art.hull(skin, ctx, zoom, ratio)
      ctx.rotate(tank.angle - net.bodyHeading(tank))
      art.turret(ctx, skin)
      ctx.restore()
    }
    const labelFont = labelFontSize(zoom)
    ctx.font = "800 " + labelFont + "px system-ui,sans-serif"
    ctx.textAlign = "center"
    const lines = labelLayout?.lines || [label],
      lineHeight = labelFont * 1.25
    const height = labelLayout?.labelHeight || Math.max(16, lineHeight + 3),
      labelX = labelLayout ? labelLayout.x - tank.x : 0,
      labelY = labelLayout ? labelLayout.labelY - tank.y : -32 - height
    ctx.strokeStyle = "#fffef7"
    ctx.lineJoin = "round"
    ctx.lineWidth = 1.5 / zoom
    ctx.fillStyle = wreck ? color : "#182229"
    for (const [i, line] of lines.entries()) {
      const y = labelY + labelFont + i * lineHeight
      ctx.strokeText(line, labelX, y)
      ctx.fillText(line, labelX, y)
    }
    ctx.restore()
    if (!wreck) art.drawBadges(tank, ctx, zoom, deferCounts ? "icons" : "all")
  }

  function drawMaze(world, x0, y0, x1, y1) {
    const chunkSize = CELL * 8
    for (let cy = Math.floor(y0 / chunkSize); cy <= Math.floor(y1 / chunkSize); cy++) {
      for (let cx = Math.floor(x0 / chunkSize); cx <= Math.floor(x1 / chunkSize); cx++) {
        const key = cx + "," + cy,
          x = cx * chunkSize,
          y = cy * chunkSize
        let image = world.mapCache.get(key)
        if (!image) {
          image = document.createElement("canvas")
          image.width = image.height = chunkSize
          const tileCtx = image.getContext("2d", { alpha: false })
          tileCtx.fillStyle = art.theme.floor
          tileCtx.fillRect(0, 0, chunkSize, chunkSize)
          tileCtx.translate(-x, -y)
          for (let row = cy * 8; row < cy * 8 + 8; row++) {
            for (let col = cx * 8; col < cx * 8 + 8; col++) art.tile(tileCtx, col, row)
          }
          // Include the neighbouring wall and shadow where they cross the tile seam.
          for (const wall of world.maze.wallsNear(x - 8, y - 8, x + chunkSize + 8, y + chunkSize + 8))
            art.wall(tileCtx, wall)
        }
        world.mapCache.delete(key)
        world.mapCache.set(key, image)
        if (world.mapCache.size > 12) world.mapCache.delete(world.mapCache.keys().next().value)
        ctx.drawImage(image, x, y)
      }
    }
  }

  function drawTrace(points, color, width, alpha, dashed = false, context = ctx) {
    if (points.length < 2) return
    const ctx = context
    ctx.save()
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.globalAlpha = alpha
    if (dashed) ctx.setLineDash([3, 7])
    ctx.beginPath()
    ctx.moveTo(points[0].x, points[0].y)
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
    ctx.stroke()
    ctx.restore()
  }

  function nearCamera(world, x, y, distance) {
    return world.controllers.some(({ camera }) => Math.hypot(x - camera.x, y - camera.y) <= distance)
  }

  function presentEffect(world, effect, now) {
    const { kind, owner } = effect,
      seat = world.controllers.find((controller) => controller.id === owner)
    if (!seat && !nearCamera(world, effect.x, effect.y, CELL * 6)) return
    if (kind.startsWith("shot:") || kind === "laser") {
      const weaponKind = kind === "laser" ? kind : kind.slice(5)
      // Suppress the authoritative copy of a predicted local press sound.
      if (!seat || !world.online || now - seat.pendingShotAt > 300)
        art.shot(weaponKind, !!seat, now / 1000, false, effect.tick, world.shotAudioEpoch || world)
      else seat.pendingShotAt = -Infinity
      if (kind !== "laser") return
    } else if (kind === "pickup") art.collect()
    else if (kind === "shield") art.shield()
    else if (kind === "hit") art.blast()
    else if (kind === "blast") art.grenade()
    else if (kind === "impact") art.impact()
    else return
    if (world.visualEffects.length >= 32) world.visualEffects.shift()
    let outline
    if (kind === "blast") {
      outline = Array.from({ length: 24 }, (_, index) => {
        const angle = (index * TAU) / 24,
          dx = Math.cos(angle) * BLAST_RADIUS,
          dy = Math.sin(angle) * BLAST_RADIUS
        const wall = wallHit(world.maze, effect.x, effect.y, dx, dy, 0),
          fraction = wall?.fraction ?? 1
        return { x: dx * fraction, y: dy * fraction }
      })
    }
    world.visualEffects.push({ ...effect, outline, end: now + (kind === "laser" ? 180 : 430) })
  }

  function drawEffects(world, now, context = ctx) {
    const ctx = context
    for (const effect of world.visualEffects) {
      if (effect.flight && world.flights?.pending(effect.flight.id)) {
        effect.waitingFlight = true
        continue
      }
      if (effect.waitingFlight) {
        effect.end = now + 430
        delete effect.waitingFlight
      }
      if (effect.kind === "laser") {
        if (effect.points) {
          const alpha = clamp((effect.end - now) / 180, 0, 1)
          drawTrace(effect.points, powers.laser.color, 7, alpha * 0.45, false, ctx)
          drawTrace(effect.points, "#fff2ff", 2, alpha, false, ctx)
        }
        continue
      }
      const alpha = clamp((effect.end - now) / 430, 0, 1)
      const blast = effect.kind === "blast"
      ctx.save()
      ctx.translate(effect.x, effect.y)
      ctx.globalAlpha = alpha * 0.8
      ctx.strokeStyle =
        effect.kind === "hit"
          ? "#f7ecbb"
          : (blast ? powers.grenade : powers[effect.kind] || powers.speed).color
      ctx.lineWidth = blast ? 3 : 2
      ctx.beginPath()
      if (effect.outline) {
        effect.outline.forEach(({ x, y }, i) => {
          const f = 1 - alpha * 0.35
          if (i) ctx.lineTo(x * f, y * f)
          else ctx.moveTo(x * f, y * f)
        })
        ctx.closePath()
        ctx.fillStyle = ctx.strokeStyle
        ctx.globalAlpha = alpha * 0.09
        ctx.fill()
        ctx.globalAlpha = alpha * 0.8
      } else ctx.arc(0, 0, 14 + (1 - alpha) * (effect.kind === "hit" ? 56 : 35), 0, TAU)
      ctx.stroke()
      ctx.restore()
    }
  }

  function renderScores(world, pilot, second) {
    const standings = world.online
      ? world.leaderboard
      : [...world.tanks, ...world.botPool].sort((a, b) => b.score - a.score || Number(a.bot) - Number(b.bot))
    const score = (tank) => String(tank?.score ?? 0)
    if (personalScore) {
      if (world.spectating) {
        const followed = world.leaderboard.find((tank) => tank.id === world.following),
          name = followed && (art.botName?.(followed.name, followed.bot) || followed.name)
        const target = world.tanks.find((tank) => tank.id === world.following)
        const text = name
          ? "跟随 " + name + (!target || target.hp === 0 ? " ，重生中" : "")
          : "观战中，等待坦克加入"
        if (world.personalScoreRows !== text) {
          world.personalScoreRows = text
          personalScore.textContent = text
          personalScore.setAttribute("aria-label", text)
        }
      } else {
        const rows = [pilot, ...(world.local ? [second] : [])].map((tank, index) => {
          const identity = pilotIdentity(world, index, tank),
            rank = world.online ? tank?.rank : standings.findIndex((entry) => entry.id === tank?.id) + 1
          return [identity.label, score(tank), rank, identity.color]
        })
        const compact = document.body.classList.contains("tablet-header"),
          signature = JSON.stringify([rows, compact])
        if (signature !== world.personalScoreRows) {
          world.personalScoreRows = signature
          const children = []
          for (const [label, score, rank, color] of rows) {
            const counter = document.createElement("span")
            counter.className = "infinite-personal-score"
            counter.style.color = color
            const total = "得分 " + score + "，排名第" + (rank > 0 ? rank : 0)
            counter.setAttribute("aria-label", label + ": " + total)
            const name = document.createElement("span")
            name.className = "infinite-score-name"
            name.textContent = label
            const separator = document.createElement("span")
            separator.className = "infinite-score-separator"
            separator.textContent = ": "
            const value = document.createElement("span")
            value.className = "infinite-score-value"
            value.textContent = compact ? "得分 " + score + ", #" + (rank > 0 ? rank : 0) : total
            counter.append(name, separator, value)
            children.push(counter)
          }
          personalScore.replaceChildren(...children)
        }
      }
    }
    if (!leaderboard) return
    const entries = world.spectating ? standings : standings.slice(0, 10)
    const publicArena = world.online && (!world.room || world.public)
    const party = world.public ? world.party || [] : []
    const partyIDs = new Set(party.map((tank) => tank.id))
    const title = "排行榜"
    const standingRow = (tank, rank, extra = false) => {
      const local = tank.id === world.id ? 1 : tank.id === world.local?.id ? 2 : 0
      const identity = art.leaderboardBot?.(tank.name || "坦克", tank.bot, tank.difficulty) || {
        name: art.botName?.(tank.name || "坦克", tank.bot) || tank.name || "坦克",
        difficulty: "",
      }
      const name = local ? pilotIdentity(world, local - 1, tank).label : identity.name
      return [
        name,
        tank.score,
        local,
        COLORS[tank.colorIndex] || COLORS[0],
        rank,
        extra,
        partyIDs.has(tank.id),
        tank.id,
        identity.difficulty,
      ]
    }
    const rows = entries.map((tank, i) => standingRow(tank, i + 1))
    const seen = new Set(entries.map((tank) => tank.id)),
      extraRows = []
    for (const id of new Set([world.id, world.local?.id, ...partyIDs])) {
      if (id == null || seen.has(id)) continue
      const tank = party.find((tank) => tank.id === id) || world.tanks.find((tank) => tank.id === id)
      const rank = world.online ? tank?.rank : standings.indexOf(tank) + 1
      if (!tank || !Number.isSafeInteger(rank) || rank <= 10) continue
      extraRows.push(standingRow(tank, rank, true))
      seen.add(id)
    }
    extraRows.sort((a, b) => a[4] - b[4])
    rows.push(...extraRows)
    const teams =
      !publicArena && world.rules?.teamMode === "teams"
        ? world.teamScores.flatMap((score, i) =>
            i < 2 || score || entries.some((tank) => tank.team === i + 1)
              ? [[teamName(world, i + 1), score, 0, COLORS[world.rules.teamColors?.[i]] || COLORS[i]]]
              : [],
          )
        : []
    const signature = JSON.stringify([title, rows, teams, world.spectating, world.following])
    if (signature === world.scoreRows) return
    world.scoreRows = signature
    leaderboardTitle.textContent = title
    scoreboardButton.textContent = title
    const makeRow = ([name, score, local, color, rank, extra, partyMember, id, difficulty]) => {
      const row = document.createElement("li")
      if (rank) row.value = rank
      if (extra) row.className = "off-board-local"
      if (partyMember) row.dataset.party = "true"
      row.style.setProperty("--tank-color", color)
      if (local) {
        row.dataset.local = "p" + local
        row.style.setProperty("--local-highlight", color)
      }
      const callsign = document.createElement("span")
      callsign.className = "leaderboard-name"
      const total = document.createElement("strong")
      total.className = "leaderboard-score"
      callsign.textContent = name + (!local && partyMember ? " (room)" : "")
      const identity = document.createElement("span")
      identity.className = "leaderboard-identity"
      identity.append(callsign)
      if (difficulty) {
        const badge = document.createElement("small")
        badge.className = "leaderboard-difficulty"
        badge.textContent = difficulty.toUpperCase()
        identity.append(badge)
      }
      total.textContent = score
      if (world.spectating && Number.isSafeInteger(id) && id > 0) {
        row.dataset.following = String(world.following === id)
        const button = document.createElement("button")
        button.type = "button"
        button.className = "infinite-follow-target"
        button.dataset.followId = String(id)
        button.setAttribute("aria-pressed", String(world.following === id))
        button.setAttribute(
          "aria-label",
          (world.following === id ? "跟随 " : "跟随 ") +
            name +
            (difficulty ? ", " + difficulty : "") +
            "，排名 " +
            rank +
            "，积分 " +
            score,
        )
        button.append(identity, total)
        button.addEventListener("click", () => followTank(id))
        row.append(button)
      } else {
        const content = document.createElement("span")
        content.className = "leaderboard-row"
        content.append(identity, total)
        row.append(content)
      }
      return row
    }
    const scroll = leaderboardPanel.scrollTop,
      focused = document.activeElement?.dataset?.followId
    leaderboard.replaceChildren(...rows.map(makeRow))
    teamLeaderboard.hidden = !teams.length
    teamLeaderboard.replaceChildren(...teams.map(makeRow))
    if (world.spectating) {
      if (focused)
        leaderboard.querySelector?.('[data-follow-id="' + focused + '"]')?.focus({ preventScroll: true })
      leaderboardPanel.scrollTop = scroll
    }
  }

  function followTank(target) {
    const world = session
    if (
      !world?.spectating ||
      !world.joined ||
      socket?.readyState !== WebSocket.OPEN ||
      !Number.isSafeInteger(target) ||
      target <= 0 ||
      !world.leaderboard.some((tank) => tank.id === target)
    )
      return
    world.followErrorUntil = 0
    socket.send(JSON.stringify({ type: "follow", target }))
    if (art.isTouchUI() && canvas.clientHeight > canvas.clientWidth) {
      if (pauseMenu.open) resume()
      leaderboardPanel.open = false
      syncScoreboardButton()
    }
  }

  function updatePilotLoadout(world, pilot, seat, num, now) {
    if (!pilot) {
      art.renderLoadout(null, num)
      return
    }
    const age = world.online && !world.result ? clamp((now - world.arrived) / 1000, 0, 0.25) : 0
    const tank = {
      ...pilot,
      color: COLORS[pilot.colorIndex] || COLORS[0],
      cooldown: Math.max(0, (pilot.cooldown || 0) - age),
      respawnTime: Math.max(0, (pilot.respawnTime || pilot.respawn || 0) - age),
    }
    const grenadeLife = Math.max(0, (pilot.grenadeLife || 0) - age)
    const projectiles = world.online
      ? {
          ammo: tank.power === "laser" ? Math.max(0, 3 - tank.charges) : pilot.ammoUsed || 0,
          grenades: grenadeLife > 0 ? pilot.grenades || 0 : 0,
          grenadeLife,
          locked: !!pilot.locked,
        }
      : art.projectileState(tank, true, world.bullets, (b, target) =>
          canDamage(world, b.owner, b.team, target),
        )
    const spec = PROJECTILES[tank.power || "regular"]
    const state = world.result
      ? "complete"
      : pauseMenu.open
        ? world.online && !tank.alive
          ? "held"
          : "paused"
        : "playing"
    art.updateHomingAlert(
      seat.homingAlert,
      state === "playing" && tank.alive && projectiles.locked,
      now / 1000,
    )
    art.renderLoadout(tank, num, projectiles, muzzleBlocked(world.maze, tank, spec.r), state, !!world.local)
  }

  function updateHUD(world, pilot, second, now) {
    if (!(world.godlikeWarningUntil > now)) byID("godlikeSpawnNotice").hidden = true
    if (world.spectating) {
      if (world.failed || !world.joined || now < world.nextHUD) return
      world.nextHUD = now + 1000 / 30
      renderScores(world, pilot)
      renderOnlineCount(world)
      setStatus("")
      art.renderLoadout(null, 1)
      art.renderLoadout(null, 2)
      return
    }
    if (!pilot || world.failed || (world.online && !world.joined) || now < world.nextHUD) return
    world.nextHUD = now + 1000 / 30
    if (world.controlPilots !== JSON.stringify(localPilots(world))) refreshBindings(world)
    renderScores(world, pilot, second)
    setStatus("")
    renderOnlineCount(world)
    updatePilotLoadout(world, pilot, world, 1, now)
    updatePilotLoadout(world, second, world.local, 2, now)
  }

  function syncLocalLoadout(local) {
    byID("infiniteLocalLoadout").hidden = !local
    byID("infiniteLoadouts").classList.toggle("two-pilots", !!local)
  }

  function primaryView(width, height, split) {
    if (!split) return [width, height]
    return width >= height ? [Math.ceil(width / 2), height] : [width, Math.ceil(height / 2)]
  }

  function draw(world, now, dt, hud = true, paint = true) {
    const width = paint ? canvas.clientWidth : 0,
      height = paint ? canvas.clientHeight : 0
    if (paint && (!width || !height)) return
    const ratio = paint ? art.renderPixelRatio(width, height) : 1
    if (paint) {
      const pixelsX = Math.round(width * ratio),
        pixelsY = Math.round(height * ratio)
      if (canvas.width !== pixelsX || canvas.height !== pixelsY) {
        canvas.width = pixelsX
        canvas.height = pixelsY
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.fillStyle = art.theme.arena
      ctx.fillRect(0, 0, width, height)
    }
    if (!world.maze) return
    const alpha = clamp((now - world.arrived) / world.interval, 0, 1)
    const age = world.online && !world.result ? Math.max(0, (now - world.arrived) / 1000) : 0
    world.remoteFrame = world.online && !world.result ? world.motionBuffer?.advance(dt) : null
    const remaining = !world.online && !world.result && !pauseMenu.open ? accumulator : 0
    world.flightTick = world.remoteFrame
      ? world.remoteFrame.time / net.STEP_MS
      : world.online
        ? (world.motionBuffer?.items.at(-1)?.tick ?? 0)
        : world.time / STEP
    if (!world.online) world.flights?.rememberTanks(world.tanks, now)
    const own = (world.presentationOwners ||= new Set())
    own.clear()
    if (!world.spectating) for (const seat of world.controllers) own.add(seat.id)
    world.localFlightTick = world.online
      ? (world.motionBuffer?.items.at(-1)?.tick ?? 0) + Math.min(0.075, age) / net.STEP
      : world.flightTick
    world.flightBullets =
      world.flights?.sample(world.flightTick, now, {
        own,
        localTick: world.localFlightTick,
      }) || []
    world.flights?.flush()
    for (let i = 0; i < (world.pendingImpacts?.length || 0);) {
      const event = world.pendingImpacts[i],
        status = world.flights?.status(event, world.authorityTanks) || "ready"
      if (status === "drop") {
        world.pendingImpacts.splice(i, 1)
        continue
      }
      if (
        status === "wait" ||
        (event.flight && world.flights?.pending(event.flight.id)) ||
        (Number.isFinite(event.tick) && event.tick > world.flightTick)
      ) {
        i++
        continue
      }
      world.pendingImpacts.splice(i, 1)
      presentEffect(world, event, now)
    }
    if (!paint) {
      world.flights?.observe(world.bullets, world.flightTick)
      return
    }
    world.displayTanks ||= new Map()
    world.displayTanks.clear()
    world.sceneTanks =
      world.online && world.flights?.contactCount
        ? world.tanks.concat(
            world.flights.missingTanks(world.authorityTanks || new Map(world.tanks.map((t) => [t.id, t]))),
          )
        : world.tanks
    if (!world.online)
      for (const tank of world.tanks) {
        const pose = !world.result && !pauseMenu.open ? offlineTankPose(world, tank, remaining) : tank
        world.displayTanks.set(
          tank.id,
          world.flights?.visualTank(tank, pose, null, now, world.moveTank) || pose,
        )
      }
    if (world.spectating) {
      const target = world.sceneTanks.find((tank) => tank.id === world.following)
      const remote =
        target && world.remoteFrame && world.motionBuffer.tank(target.id, world.remoteFrame, world.moveTank)
      const pose = target && (remote || interpolate(world.previousTanks.get(target.id), target, alpha))
      const aged = pose && art.ageTank({ ...pose }, target, age)
      world.display =
        aged && (world.flights?.visualTank(target, aged, world.remoteFrame, now, world.moveTank) || aged)
      if (world.display) Object.assign(world.camera, { x: world.display.x, y: world.display.y })
      else if (!world.following) Object.assign(world.camera, { x: CELL / 2, y: CELL / 2 })
    } else
      for (const seat of world.controllers) {
        const authority = world.tanks.find((tank) => tank.id === seat.id)
        const pilot =
          world.online && !world.result
            ? seat.predictor.visual(dt) || authority
            : world.displayTanks.get(seat.id) || authority
        seat.display = pilot && (world.online ? art.ageTank({ ...pilot }, authority, age) : pilot)
        if (world.online && seat.display)
          seat.display =
            world.flights?.visualTank(authority, seat.display, world.remoteFrame, now, world.moveTank) ||
            seat.display
        if (pilot) Object.assign(seat.camera, { x: pilot.x, y: pilot.y })
      }
    world.visualEffects = world.visualEffects.filter((effect) => effect.end > now)
    const [firstWidth, firstHeight] = primaryView(width, height, !!world.local)
    const split = !world.local ? "" : firstWidth < width ? "side" : "stacked"
    if (hud && arena.dataset.split !== split) arena.dataset.split = split
    drawView(world, world, 0, 0, firstWidth, firstHeight, ratio, alpha, now, age)
    if (world.local) {
      const left = firstWidth < width ? firstWidth : 0,
        top = firstHeight < height ? firstHeight : 0
      drawView(world, world.local, left, top, width - left, height - top, ratio, alpha, now, age)
      ctx.fillStyle = art.theme.arena
      if (left) ctx.fillRect(left - 5, 0, 10, height)
      else ctx.fillRect(0, top - 5, width, 10)
      ctx.fillStyle = art.theme.accent
      if (left) ctx.fillRect(left - 1, 0, 2, height)
      else ctx.fillRect(0, top - 1, width, 2)
    }
    if (hud)
      updateHUD(
        world,
        world.spectating ? world.display : world.tanks.find((tank) => tank.id === world.id),
        world.local && world.tanks.find((tank) => tank.id === world.local.id),
        now,
      )
  }

  function showcaseRenderer(target, scene, { portrait = false } = {}) {
    const primary = scene.tanks.find((tank) => tank.id === scene.localID)
    const world = {
      ...scene,
      showcase: true,
      showcasePortrait: portrait,
      id: scene.localID,
      name: primary.name,
      online: false,
      result: true,
      local: null,
      time: scene.time / 1000,
      tanks: scene.tanks.map((tank) => ({ ...tank })),
      bullets: scene.bullets.map((bullet) => ({ ...bullet })),
      visualEffects: scene.effects.map((effect) => ({ ...effect })),
      maze: geometry.create(scene.seed),
      mapCache: new Map(),
      visibleBullets: [],
      previousTanks: new Map(),
      previousBullets: new Map(),
      controllers: [],
      arrived: scene.time,
      interval: 1000 / 60,
      camera: { x: primary.x, y: primary.y },
    }
    world.controllers = [world]
    const destroyed = scene.tanks
      .filter((tank) => !tank.hp)
      .map((tank) => art.botName?.(tank.name, tank.bot) || tank.name)
    target.setAttribute(
      "aria-label",
      "无限战场展示" + (destroyed.length ? "。已击毁坦克 " + destroyed.join(", ") : "") + ".",
    )
    return () => {
      const oldCanvas = canvas,
        oldContext = ctx
      try {
        canvas = target
        ctx = target.getContext("2d", { alpha: false })
        draw(world, scene.time, 0, false)
      } finally {
        canvas = oldCanvas
        ctx = oldContext
      }
    }
  }

  function createTourArena(target, scoring = false) {
    const courseCols = 5,
      courseRows = 3,
      width = courseCols * CELL,
      height = courseRows * CELL,
      halfWall = 4
    const horizontal = (from, to, row) => ({
      x: from * CELL - halfWall,
      y: row * CELL - halfWall,
      w: (to - from) * CELL + 8,
      h: 8,
      axis: "h",
    })
    const vertical = (from, to, col) => ({
      x: col * CELL - halfWall,
      y: from * CELL - halfWall,
      w: 8,
      h: (to - from) * CELL + 8,
      axis: "v",
    })
    const walls = [
      horizontal(0, 5, 0),
      horizontal(0, 5, 3),
      vertical(0, 3, 0),
      vertical(0, 3, 5),
      horizontal(0, 1, 1),
      horizontal(3, 5, 1),
      horizontal(1, 3, 2),
      vertical(0, 1, 2),
      vertical(2, 3, 4),
    ]
    const maze = {
      visitWalls(x0, y0, x1, y1, visit) {
        return walls.some(
          ({ x, y, w, h }) => x <= x1 && x + w >= x0 && y <= y1 && y + h >= y0 && visit(x, y, w, h),
        )
      },
      blocked(x, y, radius) {
        return this.visitWalls(x - radius, y - radius, x + radius, y + radius, (wx, wy, w, h) => {
          const dx = x - clamp(x, wx, wx + w),
            dy = y - clamp(y, wy, wy + h)
          return dx * dx + dy * dy < radius * radius
        })
      },
    }
    const startX = CELL * 1.5,
      startY = CELL * 1.5
    const start = {
        id: "practice",
        x: startX,
        y: startY,
        angle: 0,
        hp: 1,
        alive: true,
        colorIndex: 0,
        color: COLORS[0],
        cooldown: 0,
        track: 0,
        recoil: 0,
        score: 0,
        killedBy: "",
        killedByColor: "",
      },
      tank = { ...start }
    const enemy = { ...tank, id: "target", x: CELL * 3.5, angle: Math.PI, colorIndex: 1, color: COLORS[1] }
    const world = {
      maze,
      tanks: scoring ? [tank, enemy] : [tank],
      controllers: [{ id: tank.id, camera: tank }],
      time: 0,
      bullets: [],
      lastBullet: 0,
      visualEffects: [],
    }
    const context = target.getContext("2d", { alpha: false })
    const map = document.createElement("canvas")
    map.width = width
    map.height = height
    const background = map.getContext("2d")
    background.fillStyle = art.theme.floor
    background.fillRect(0, 0, width, height)
    for (let row = 0; row < courseRows; row++)
      for (let col = 0; col < courseCols; col++) art.tile(background, col, row)
    for (const wall of walls) art.wall(background, wall)
    const move = (body, dx, dy, phaseEnded) => mazeMove(maze, body, dx, dy, phaseEnded)
    function view(w, h) {
      const zoom = Math.max(0.01, Math.min((w - 12) / width, (h - 12) / height))
      return { w, h, zoom, x: (w - width * zoom) / 2, y: (h - height * zoom) / 2 }
    }
    function aimAt(clientX, clientY, nearOnly) {
      const bounds = target.getBoundingClientRect(),
        { w, h, zoom, x, y } = view(bounds.width, bounds.height),
        px = clientX - bounds.left,
        py = clientY - bounds.top
      const dx = px - x - tank.x * zoom,
        dy = py - y - tank.y * zoom,
        distance = Math.hypot(dx, dy)
      if (
        px < 0 ||
        py < 0 ||
        px >= w ||
        py >= h ||
        distance < 2 ||
        (nearOnly && distance > Math.max(64, 3 * RADIUS * zoom))
      )
        return null
      return Math.atan2(dy, dx)
    }
    function step(dt, controls, fireHeld, firePressed) {
      world.time += dt
      const previousBullet = world.lastBullet
      if (tank.hp) {
        tank.cooldown = Math.max(0, tank.cooldown - dt)
        tank.recoil = Math.max(0, tank.recoil - dt * 9)
        net.move(tank, controls, dt, move)
        weaponControl(world, tank, fireHeld, firePressed)
      } else if ((tank.respawn -= dt) <= 1e-9) {
        Object.assign(tank, start, { spawnSerial: (tank.spawnSerial || 0) + 1 })
        net.refillAmmo(tank)
      }
      stepOfflineBullets(world, dt)
      return {
        moved: Math.hypot(tank.x - startX, tank.y - startY) >= 12,
        fired: world.lastBullet > previousBullet,
      }
    }
    function render(guide, remaining = 0, controls = null, physicsStep = 1 / 120) {
      const { w, h, zoom, x, y } = view(target.clientWidth, target.clientHeight)
      if (!w || !h) return
      const moving =
        controls &&
        (controls.forward ||
          controls.reverse ||
          controls.left ||
          controls.right ||
          controls.stickX ||
          controls.stickY)
      const pose =
        moving && remaining > 0 ? net.visualMove(tank, controls, remaining, move, physicsStep) : tank
      const ratio = art.renderPixelRatio(w, h),
        pxW = Math.round(w * ratio),
        pxH = Math.round(h * ratio)
      if (target.width !== pxW) target.width = pxW
      if (target.height !== pxH) target.height = pxH
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.fillStyle = art.theme.arena
      context.fillRect(0, 0, w, h)
      context.translate(x, y)
      context.scale(zoom, zoom)
      context.drawImage(map, 0, 0)
      context.save()
      context.beginPath()
      context.rect(0, 0, width, height)
      context.clip()
      if (guide) {
        const dx = Math.cos(pose.angle),
          dy = Math.sin(pose.angle),
          span = 112,
          hit = wallHit(maze, pose.x, pose.y, dx * span, dy * span, BULLET_RADIUS)
        const distance = span * (hit?.fraction ?? 1),
          start = Math.min(28, distance)
        context.save()
        context.strokeStyle = art.colors[0]
        context.globalAlpha = art.theme.guideAlpha
        context.setLineDash([3, 7])
        context.lineWidth = 1.3
        context.beginPath()
        context.moveTo(pose.x + dx * start, pose.y + dy * start)
        context.lineTo(pose.x + dx * distance, pose.y + dy * distance)
        if (hit && distance < span) {
          const ux = hit.nx ? -dx : dx,
            uy = hit.ny ? -dy : dy,
            x = pose.x + dx * distance + hit.nx * 0.12,
            y = pose.y + dy * distance + hit.ny * 0.12
          const rest = span - distance,
            bounce = wallHit(maze, x, y, ux * rest, uy * rest, BULLET_RADIUS),
            length = rest * (bounce?.fraction ?? 1)
          context.lineTo(x + ux * length, y + uy * length)
        }
        context.stroke()
        context.restore()
      }
      for (const body of scoring ? [pose, enemy] : [pose]) {
        if (!body.alive) continue
        context.save()
        context.translate(body.x, body.y)
        context.rotate(net.bodyHeading(body))
        art.hull(body, context, zoom, ratio)
        context.rotate(body.angle - net.bodyHeading(body))
        art.turret(context, body)
        context.restore()
      }
      const rounds =
        remaining > 0
          ? world.bullets.map((bullet) => offlineBulletPose(world, bullet, remaining))
          : world.bullets
      if (scoring && world.flights) {
        const tick = world.time / STEP,
          now = performance.now()
        world.flights.observe(rounds, tick)
        const impacts = world.flights.sample(tick, now)
        world.flights.flush()
        world.visualEffects = world.visualEffects.filter((effect) => effect.end > now)
        art.bullets(
          [...rounds, ...impacts.map((bullet) => ({ ...bullet, color: COLORS[bullet.colorIndex] }))],
          context,
          world.time + remaining,
        )
        drawEffects(world, now, context)
      } else art.bullets(rounds, context, world.time + remaining)
      context.restore()
    }
    return {
      step,
      render,
      aimAt,
      get score() {
        return enemy.hp ? 0 : 1
      },
      get readiness() {
        return tank.cooldownTotal > 0 ? clamp(1 - tank.cooldown / tank.cooldownTotal, 0, 1) : 1
      },
    }
  }

  function drawView(world, seat, left, top, width, height, ratio, alpha, now, age) {
    const { x, y } = seat.camera,
      pilot = seat.display
    const normalZoom = clamp(Math.min(width, height) / (CELL * 5), 0.7, 1.2)
    // Short portrait previews include the outer tanks and their labels without
    // changing gameplay cameras or the composition on taller phones.
    const zoom = world.showcasePortrait ? Math.min(normalZoom, height / (2 * (3 * CELL + 64))) : normalZoom
    art.syncTankLabelSize?.(arena, zoom, true)
    const x0 = x - width / (2 * zoom),
      y0 = y - height / (2 * zoom)
    const x1 = x + width / (2 * zoom),
      y1 = y + height / (2 * zoom)
    ctx.save()
    ctx.beginPath()
    ctx.rect(left, top, width, height)
    ctx.clip()
    ctx.translate(left + width / 2, top + height / 2)
    ctx.scale(zoom, zoom)
    ctx.translate(-x, -y)
    drawMaze(world, x0, y0, x1, y1)
    const visible = (item, margin = CELL) =>
      item.x >= x0 - margin && item.x <= x1 + margin && item.y >= y0 - margin && item.y <= y1 + margin
    for (const pickup of world.pickups)
      if (pickup.life > 0 && visible(pickup)) art.pickup(pickup, ctx, now / 1000)
    if (pilot?.hp && pilot.power === "laser" && !muzzleBlocked(world.maze, pilot, 3)) {
      const aim = seat.aim
      if (!aim || aim.x !== pilot.x || aim.y !== pilot.y || aim.angle !== pilot.angle) {
        seat.aim = {
          x: pilot.x,
          y: pilot.y,
          angle: pilot.angle,
          points: traceLaser(world, pilot, true).points,
        }
      }
      drawTrace(seat.aim.points, powers.laser.color, 2, 0.5, true)
    }
    const badgeTanks = (world.badgeTanks ||= [])
    badgeTanks.length = 0
    const rendered = []
    for (const tank of world.sceneTanks) {
      const owner = world.controllers.find((controller) => controller.id === tank.id)
      if (!owner && !visible(tank) && !world.flights?.holdsTank(tank)) continue
      const remote =
        !owner && world.online && world.remoteFrame
          ? world.motionBuffer.tank(tank.id, world.remoteFrame, world.moveTank)
          : null
      let displayed =
        owner?.display ||
        (world.online
          ? art.ageTank(
              { ...(remote || interpolate(world.previousTanks.get(tank.id), tank, alpha)) },
              tank,
              age,
            )
          : world.displayTanks.get(tank.id) || tank)
      if (world.online && !owner)
        displayed =
          world.flights?.visualTank(tank, displayed, world.remoteFrame, now, world.moveTank) || displayed
      if (!displayed.hp && !world.showcase) continue
      if (!visible(displayed)) continue
      if (owner && now < owner.previewRecoilUntil)
        displayed.recoil = Math.max(displayed.recoil || 0, (owner.previewRecoilUntil - now) / 100)
      const label = owner
        ? pilotIdentity(world, owner === world ? 0 : 1, tank).label
        : art.botName?.(tank.name || "坦克", tank.bot) || tank.name || "坦克"
      const font = labelFontSize(zoom)
      ctx.font = "800 " + font + "px system-ui,sans-serif"
      const maxWidth = Math.max(10, Math.min(190 / zoom, x1 - x0) - 14 / zoom),
        measure = (text) => ctx.measureText(text)?.width || 30
      const lines = art.wrapTankLabel?.(label, maxWidth, measure) || [label],
        labelHeight = Math.max(16, font * 1.25 * lines.length + 3),
        labelWidth = Math.max(...lines.map(measure)) + 10
      rendered.push({
        id: tank.id,
        local: !!owner,
        tank: displayed,
        label,
        layout: { x: displayed.x, labelY: displayed.y - 32 - labelHeight, labelWidth, labelHeight, lines },
      })
      if (displayed.hp) badgeTanks.push(displayed)
    }
    art.placeTankLabels?.(
      rendered,
      { left: x0 + 2 / zoom, right: x1 - 2 / zoom, top: y0 + 2 / zoom, bottom: y1 - 2 / zoom },
      zoom,
    )
    for (const entry of rendered)
      drawTank(
        entry.tank,
        entry.local,
        zoom,
        ratio,
        entry.label,
        true,
        entry.layout,
        world.showcase && !entry.tank.hp,
        world.maze,
      )
    const bullets = world.visibleBullets
    bullets.length = 0
    const frame = world.online && world.remoteFrame
    const presentedBullets = frame ? (frame.alpha === 1 ? frame.b : frame.a).bullets : world.bullets
    for (const bullet of presentedBullets) {
      if (world.online && world.presentationOwners.has(bullet.owner)) continue
      if (world.online && world.flights?.controls(bullet.id, world.flightTick)) continue
      if (!visible(bullet)) continue
      if (world.online) {
        const displayed = onlineBulletPose(world, bullet, world.remoteFrame)
        if (displayed !== undefined) {
          if (displayed)
            bullets.push({
              ...displayed,
              trail: displayed.kind === "rapid" ? noTrail : displayed.trail || null,
            })
          continue
        }
      }
      const previous = world.online && world.previousBullets.get(bullet.id)
      if (previous && previous.bounces === bullet.bounces) {
        const { kind, color, r, life, vx, vy } = bullet
        bullets.push({
          kind,
          color,
          r,
          life,
          vx,
          vy,
          x: previous.x + (bullet.x - previous.x) * alpha,
          y: previous.y + (bullet.y - previous.y) * alpha,
          trail: kind === "rapid" ? noTrail : bullet.trail || [previous, bullet],
        })
      } else
        bullets.push(
          !world.online && !world.result && !pauseMenu.open
            ? offlineBulletPose(world, bullet, accumulator)
            : bullet,
        )
    }
    if (world.online)
      for (const bullet of world.bullets) {
        if (!world.presentationOwners.has(bullet.owner)) continue
        if (world.flights?.controls(bullet.id, world.localFlightTick)) continue
        const displayed = offlineBulletPose(world, bullet, Math.min(0.075, age))
        if (visible(displayed))
          bullets.push({
            ...displayed,
            trail: displayed.kind === "rapid" ? noTrail : displayed.trail || null,
          })
      }
    world.flights?.observe(bullets, world.flightTick)
    for (const item of world.flightBullets)
      if (visible(item)) bullets.push({ ...item, color: COLORS[item.colorIndex] })
    world.rapidTracerWall ||= (_kind, x, y, dx, dy, r) => wallHit(world.maze, x, y, dx, dy, r)
    art.bullets(bullets, ctx, now / 1000, world.rapidTracerWall, world.showcase ? 0.4 : 0.23)
    if (!world.spectating && !world.result && !world.failed && !pauseMenu.open) {
      art.drawHomingWarnings(ctx, pilot, world.bullets, (b, target) =>
        canDamage(world, b.owner, b.team, target),
      )
    }
    drawEffects(world, now)
    for (const tank of badgeTanks) art.drawBadges(tank, ctx, zoom, "counts")
    ctx.restore()
    if (world.local) {
      ctx.save()
      const identity = pilotIdentity(world, seat === world ? 0 : 1, pilot)
      ctx.font = "bold 12px ui-monospace,monospace"
      const badgeWidth = Math.max(
        36,
        Math.min(width - 18, (ctx.measureText(identity.label)?.width || identity.label.length * 7) + 18),
      )
      ctx.fillStyle = art.theme.arena
      art.rect(ctx, left + 9, top + 9, badgeWidth, 24, 5)
      ctx.fill()
      ctx.strokeStyle = identity.color
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.fillStyle = identity.color
      ctx.textAlign = "left"
      ctx.textBaseline = "middle"
      ctx.fillText(identity.label, left + 18, top + 21, badgeWidth - 18)
      ctx.restore()
    }
  }

  function sendInput(seat = session, now = performance.now(), immediate = false, input) {
    const world = session
    if (
      !world?.online ||
      world.spectating ||
      !world.joined ||
      world.result ||
      seat.id == null ||
      socket?.readyState !== WebSocket.OPEN ||
      socket.bufferedAmount > 4096
    )
      return
    input ||= inputState(seat)
    const changed = input.paused !== seat.lastSent?.paused || !net.controlsEqual(input, seat.lastSent)
    if ((!immediate && now + 0.5 < seat.nextSend) || (!changed && !immediate && now < seat.keepAlive)) return
    // The server only refreshes held controls for a new input sequence.
    seat.seq++
    seat.predictor.sentInput(seat.seq)
    socket.send(JSON.stringify({ ...input, seq: seat.seq, local: seat === world.local || undefined }))
    seat.lastSent = input
    seat.nextSend = now + 1000 / 30
    seat.keepAlive = now + 140
    seat.fireTap = false
    if (seat === mouseSeat(world)) mouseTap = false
  }

  function measureLatency(world, now) {
    if (
      !world.online ||
      !world.joined ||
      world.result ||
      world.failed ||
      socket?.readyState !== WebSocket.OPEN
    )
      return
    if (world.latency !== null && now - world.latencyAt > PING_TIMEOUT) world.latency = null
    if (world.pendingPing !== null && now - world.pendingPing > PING_TIMEOUT) world.pendingPing = null
    if (now < world.nextPing || world.pendingPing !== null || socket.bufferedAmount > 4096) return
    world.pendingPing = now
    world.nextPing = now + PING_INTERVAL
    socket.send(JSON.stringify({ type: "ping", t: now }))
  }

  function showResult(world, now) {
    if (!world.result || resultDialog.open) return
    if (world.resultAt === undefined) {
      resetControls()
      dismissPause()
      const localDeath = world.controllers.some((seat) =>
        world.tanks.some((tank) => tank.id === seat.id && !tank.hp && tank.killedBy),
      )
      world.resultAt = now + (localDeath ? RESULT_NOTICE_MS : 0)
      world.nextHUD = 0
    }
    if (now < world.resultAt || world.flights?.pendingPresentation) return
    const winner = resultIdentity(world)
    byID("infiniteResultTitle").textContent = winner.label + " wins"
    byID("infiniteResultTitle").style.color = winner.color
    byID("infiniteResultScore").textContent = "最终积分 " + world.result.score
    resultDialog.showModal()
  }

  function pollInfinityGamepads(now) {
    if (byID("introTourDialog")?.open && !byID("introTourPractice").hidden) return
    const pads = art.browserGamepads?.()
    if (!pads) return
    const permitted =
      !session.result && !art.chatOpen() && !art.gamepadDialogBlocked("infiniteArena", "infinitePauseMenu")
    const playable =
      permitted && !pauseMenu.open && !session.spectating && (!session.online || session.joined)
    const seats = session.controllers
    const before = seats.map((seat) => inputState(seat).fire)
    if (
      art.sampleGamepads(pads, playable ? "infinity" : "", !session.spectating, !!session.local, permitted)
    ) {
      togglePause()
      return
    }
    for (const [i, seat] of seats.entries()) {
      const input = inputState(seat)
      if (playable && input.fire && !before[i]) pressFire(null, seat)
      else if (!input.fire && before[i]) sendInput(seat, now, true, input)
    }
  }

  function loop(now) {
    if (!arena.open || !session) return
    const workStart = performance.now()
    pollInfinityGamepads(now)
    const dt = clamp((now - lastTime) / 1000, 0, 0.1)
    measureLatency(session, now)
    if (session.online && !session.spectating && session.joined && !session.result) {
      for (const seat of session.controllers) {
        const input = inputState(seat)
        sendInput(seat, now, false, input)
        seat.predictor.advance(dt, input)
      }
    } else if (!session.online && !pauseMenu.open && !session.result) {
      accumulator += dt
      while (!session.result && accumulator + 1e-9 >= STEP) {
        offlineStep(session, STEP)
        if (typeof window !== "undefined") window.bojiRounds?.finishInfinityStep(session)
        for (const seat of session.controllers) seat.fireTap = false
        mouseTap = false
        accumulator = Math.max(0, accumulator - STEP)
      }
    }
    lastTime = now
    const audioAge = session.online ? Math.max(0, (now - session.arrived) / 1000) : 0
    art.starmanAudio?.(
      !session.spectating &&
        !pauseMenu.open &&
        !session.result &&
        (!session.online || (session.joined && audioAge < 2)) &&
        session.controllers.some((seat) => {
          const tank = session.tanks.find((tank) => tank.id === seat.id)
          return tank?.hp > 0 && tank.starmanTime > audioAge
        }),
    )
    if (session.online ? session.joined || session.retryAt === undefined : !pauseMenu.open)
      draw(session, now, dt, true, !byID("introTourDialog")?.open)
    showResult(session, now)
    art.sampleFrame(now, performance.now() - workStart, session.online ? (session.latency ?? NaN) : null)
    frame = requestAnimationFrame(loop)
  }

  function connectionFailed(message) {
    if (!session?.online) return
    clearTimeout(connectTimer)
    if (session.room) clearRoomResume()
    session.failed = true
    session.joined = false
    session.serverVersion = ""
    art.connectionChanged?.()
    session.latency = session.pendingPing = null
    resetControls()
    art.renderLoadout(null, 1)
    art.renderLoadout(null, 2)
    setStatus(
      message +
        (session.room
          ? " 点击退出 " + arenaName(session) + " （暂停菜单内）可返回房间。"
          : " 在房间设置中选择无限模式可离线进行对战。"),
    )
    if (retry) retry.hidden = false
    socket?.close()
  }

  function rejectProtocol(message) {
    connectionFailed(message)
    if (retry) retry.hidden = true
    session.onProtocolMismatch?.(message)
  }

  function retryConnection(message) {
    if (!session.room && !session.proof?.game_session) {
      connectionFailed(message)
      return
    }
    const world = session,
      now = performance.now(),
      durable = (!session.room || session.public) && !!session.proof?.game_session
    if (durable && world.public) {
      world.room = null
      world.party = []
      clearRoomResume()
    }
    world.retryAt ??= now
    const remaining = durable ? Infinity : world.retryAt + RECONNECT_WINDOW - now
    if (remaining <= 0) {
      connectionFailed(message)
      return
    }
    clearTimeout(connectTimer)
    const old = socket
    socket = null
    world.joined = false
    world.serverVersion = ""
    art.connectionChanged?.()
    world.latency = world.pendingPing = null
    resetControls()
    old?.close()
    setStatus(
      "连接中断，正在重新连接 " + (world.room && !world.public ? "房间无限战场" : arenaName(world)) + "…",
    )
    const delay = Math.min(remaining, 3000, 450 * 2 ** Math.min(world.retries++, 3))
    connectTimer = setTimeout(() => {
      if (session === world) {
        if (!durable && performance.now() >= world.retryAt + RECONNECT_WINDOW) connectionFailed(message)
        else connect()
      }
    }, delay)
  }

  function watchSnapshots(ws) {
    const delay = document.hidden
      ? SNAPSHOT_TIMEOUT
      : Math.max(1, SNAPSHOT_TIMEOUT + session.arrived - performance.now())
    connectTimer = setTimeout(() => {
      if (ws !== socket || !session?.joined || session.result) return
      if (!document.hidden && performance.now() - session.arrived >= SNAPSHOT_TIMEOUT)
        retryConnection("已断开连接， " + arenaName(session) + ".")
      else watchSnapshots(ws)
    }, delay)
  }

  function saveRoomResume(token, generation) {
    try {
      sessionStorage.setItem(ROOM_RESUME_KEY, JSON.stringify({ token, generation }))
    } catch {}
  }

  function clearRoomResume() {
    try {
      sessionStorage.removeItem(ROOM_RESUME_KEY)
    } catch {}
  }

  function savedRoomGeneration(token) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(ROOM_RESUME_KEY))
      clearRoomResume()
      if (saved?.token === token && Number.isSafeInteger(saved.generation) && saved.generation > 0)
        return saved.generation
    } catch {}
  }

  function receive(ws, event) {
    if (ws !== socket || !session?.online || session.failed) return
    let message
    try {
      message = JSON.parse(event.data)
      if (!message || typeof message.type !== "string") throw new Error("无限战场数据无效")
    } catch {
      connectionFailed("收到异常响应， " + arenaName(session) + " server.")
      return
    }

    if (message.type === "followed" && session.spectating) {
      if (Number.isSafeInteger(message.following) && message.following >= 0) {
        session.following = message.following
        session.preferredFollowing = message.following
        session.scoreRows = null
        session.followErrorUntil = 0
      }
      return
    }
    if (message.type === "leaderboard_reset") {
      session.leaderboardNotice =
        message.selected === true ? "所选公开无限战场积分已重置。" : "公开无限战场排行榜已重置。"
      session.leaderboardNoticeUntil = performance.now() + 5000
      setStatus(session.leaderboardNotice)
      return
    }
    if (message.type === "pong") {
      const now = performance.now(),
        elapsed = now - message.t
      if (
        session.joined &&
        session.pendingPing !== null &&
        Number.isFinite(message.t) &&
        message.t === session.pendingPing &&
        elapsed >= 0 &&
        elapsed <= PING_TIMEOUT
      ) {
        session.pendingPing = null
        session.latency = Math.round(elapsed)
        session.latencyAt = now
      }
      return
    }
    if (message.type === "error") {
      if (message.action === "version" || message.code === "version_mismatch") {
        rejectProtocol(message.message || "服务器使用了不兼容的 BOJI 协议。请重新加载游戏后再联机。")
        return
      }
      if (message.action === "follow" && session.spectating) {
        session.followError = message.message || "此坦克已不可用，请选择其他坦克。"
        session.followErrorUntil = performance.now() + 4000
        setStatus(session.followError)
        return
      }
      if (message.code === "session_replaced") {
        art.exposeAccountError?.()
        connectionFailed((message.seat === 1 ? "P2 的坦克" : "你的坦克") + " 已由使用此账号的其他设备接管。")
        return
      }
      if (message.code === "login_required" || message.code === "local_login_required") {
        const seat = message.code === "local_login_required" ? 1 : 0
        const proof = session.proof
        window.leqraPlatform.invalidateGame(seat, seat ? proof.local_game_session : proof.game_session)

        const error = Object.assign(Error(message.message || "游戏会话已失效，请重新登录。"), { seat })
        connectionFailed(error.message)
        art.showEntryError(error)
        return
      }
      if (message.code === "server_shutdown" || message.code === "public_store_busy") {
        retryConnection(message.message || "Reconnecting…")
        return
      }
      const error = message.message || "无法加入 " + arenaName(session) + "."
      if (message.code === "session_active" && session.resumeGeneration) retryConnection(error)
      else connectionFailed(error)
      return
    }
    if (message.type === "welcome") {
      if ((message.protocol === undefined ? 1 : message.protocol) !== window.leqra.protocol) {
        rejectProtocol("服务器使用了不兼容的 BOJI 协议。请重新加载游戏后再联机。")
        return
      }
      if (session.spectating && message.spectating !== true) {
        connectionFailed("服务器未确认观战权限，请更新服务器。")
        return
      }
      session.spectating = message.spectating === true
      if (session.spectating) {
        session.following = Number.isSafeInteger(message.following) ? message.following : 0
        session.preferredFollowing = session.following
        session.local = null
        session.controllers = [session]
        refreshBindings(session)
        leaderboardPanel.open = true
        syncScoreboardButton()
      }
      session.welcomed = true
      session.serverVersion = typeof message.version === "string" ? message.version : ""
      art.connectionChanged?.()
      session.shotAudioEpoch = {}
      session.resumed = !!message.resumed
      if (Array.isArray(message.party)) session.party = message.party
      session.id = message.id
      if (message.localId != null) {
        if (!session.local) {
          session.local = addController(session, {})
          refreshBindings(session)
        }
        session.local.id = message.localId
      } else if (session.local) {
        session.controllers.pop()
        session.local = null
        refreshBindings(session)
      }
      syncLocalLoadout(session.local)
      if (!session.maze || session.seed !== message.seed) {
        session.maze = geometry.create(message.seed)
        session.seed = message.seed
        session.mapCache.clear()
        session.motionBuffer?.reset()
      }
      if (session.room && Number.isSafeInteger(message.generation) && message.generation > 0) {
        session.resumeGeneration = message.generation
        saveRoomResume(session.room.token, message.generation)
      }
      return
    }
    if (message.type !== "state" || !session.maze) return
    if (
      !Array.isArray(message.tanks) ||
      !Array.isArray(message.bullets) ||
      !Array.isArray(message.leaderboard)
    ) {
      connectionFailed("收到异常状态， " + arenaName(session) + " server.")
      return
    }
    const now = performance.now(),
      joined = session.joined,
      resumed = !joined && session.resumed
    const followChanged =
      session.spectating &&
      Number.isSafeInteger(message.following) &&
      session.viewFollowing !== message.following
    session.previousTanks = new Map(session.tanks.map((tank) => [tank.id, tank]))
    session.previousBullets = new Map(session.bullets.map((bullet) => [bullet.id, bullet]))
    session.interval = session.arrived ? clamp(now - session.arrived, 20, 90) : 1000 / 30
    session.arrived = now
    session.tanks = message.tanks.map((tank) => ({ ...tank, alive: tank.hp > 0 }))
    session.authorityTanks = new Map(session.tanks.map((tank) => [tank.id, tank]))
    if (!session.spectating && (!session.room || session.public)) {
      for (const [index, seat] of session.controllers.entries()) {
        const tank = session.authorityTanks.get(seat.id)
        if (
          !tank ||
          !Number.isInteger(tank.colorIndex) ||
          tank.colorIndex < 0 ||
          tank.colorIndex >= COLORS.length ||
          session.previousTanks.get(seat.id)?.colorIndex === tank.colorIndex
        )
          continue
        const key = index ? "localColorIndex" : "colorIndex"
        if (session[key] !== tank.colorIndex) {
          session[key] = tank.colorIndex
          art.persistPilotColor?.(index, tank.colorIndex)
        }
      }
    }
    acceptGodlikeSpawns(session, message, now)
    session.bullets = message.bullets.map((bullet) => ({
      ...bullet,
      trail: bullet.trail || null,
      color: COLORS[bullet.colorIndex] || COLORS[0],
      r: (PROJECTILES[bullet.kind || "regular"] || PROJECTILES.regular).r,
    }))
    if (followChanged) {
      session.viewFollowing = message.following
      session.previousTanks.clear()
      session.previousBullets.clear()
      session.motionBuffer?.reset()
      session.visualEffects = []
      session.pendingImpacts = []
      session.bulletPaths?.clear()
      session.flights?.reset()
    }
    ;(session.flights ||= new net.ProjectileFlights()).rememberTanks(session.tanks, now)
    session.flights.accept(message.effects, now, !joined || resumed || followChanged, message.tick)
    if (Number.isSafeInteger(message.tick)) {
      session.motionBuffer ||= new net.SnapshotBuffer({
        delay: 1000 / 30,
        minimumDelay: 1000 / 30,
        maximumDelay: 90,
        intervals: 1,
      })
      if (!joined) session.motionBuffer.reset()
      session.motionBuffer.push(
        {
          tick: message.tick,
          tanks: session.tanks,
          tankMap: session.authorityTanks,
          bullets: session.bullets,
          bulletMap: new Map(session.bullets.map((bullet) => [bullet.id, bullet])),
        },
        now,
      )
    }
    session.pickups = Array.isArray(message.pickups) ? message.pickups : []
    session.players = message.players
    session.tankCount = message.tankCount ?? message.leaderboard.length
    session.leaderboard = message.leaderboard
    if (session.spectating && Number.isSafeInteger(message.following) && message.following >= 0) {
      session.following = message.following
      session.preferredFollowing = message.following
    }
    if (Array.isArray(message.party)) session.party = message.party
    if (message.rules && !session.public) session.rules = message.rules
    if (message.teamScores) session.teamScores = message.teamScores
    for (const seat of session.controllers) {
      const pilot = session.tanks.find((tank) => tank.id === seat.id)
      if (!pilot) continue
      const old = session.previousTanks.get(pilot.id)
      if (net.ammoEpoch(old) !== net.ammoEpoch(pilot)) session.nextHUD = 0
      const snap = !joined || !old || old.spawnSerial !== pilot.spawnSerial
      seat.predictor.reconcile(pilot, snap)
      if (snap) seat.lastSent = null
    }
    let bounced = false
    for (const bullet of session.bullets) {
      const old = session.previousBullets.get(bullet.id)
      if (
        old &&
        (bullet.bounces || 0) > (old.bounces || 0) &&
        nearCamera(session, bullet.x, bullet.y, CELL * 7)
      )
        bounced = true
    }
    if (!resumed && bounced) art.ricochet()
    for (const event of Array.isArray(message.effects) ? message.effects : []) {
      if (
        !event ||
        typeof event.kind !== "string" ||
        !Number.isInteger(event.id) ||
        event.id <= session.lastEffect
      )
        continue
      session.lastEffect = event.id
      if (joined && !resumed && !followChanged) {
        if (event.contact || (event.flight && session.flights?.pending(event.flight.id))) {
          ;(session.pendingImpacts ||= []).push(event)
          if (session.pendingImpacts.length > session.flights.capacity * 2) session.pendingImpacts.shift()
        } else presentEffect(session, event, now)
      }
    }
    if (resumed) resetControls()
    session.joined = true
    setStatus("")
    renderOnlineCount(session)
    if (message.result) session.result = message.result
    if (!joined) {
      const onJoined = session.onJoined
      session.onJoined = null
      onJoined?.()
      session.retryAt = undefined
      session.retries = 0
      session.nextHUD = 0
      if (resumed || pauseMenu.open) for (const seat of session.controllers) sendInput(seat, now, true)
      clearTimeout(connectTimer)
      if (session.room && !session.result) watchSnapshots(ws)
      measureLatency(session, now)
    }
  }

  function connect() {
    if (!session?.online) return
    const world = session
    clearTimeout(connectTimer)
    const oldSocket = socket
    socket = null
    oldSocket?.close()
    world.failed = false
    world.joined = false
    world.latency = world.pendingPing = null
    world.nextPing = performance.now()
    world.visualEffects = []
    world.flights?.reset()
    world.pendingImpacts = []
    if (!world.resumeGeneration) {
      world.maze = null
      world.tanks = []
      world.bullets = []
      world.pickups = []
      world.leaderboard = []
      world.tankCount = 0
      world.lastEffect = 0
      art.renderLoadout(null, 1)
      art.renderLoadout(null, 2)
      world.mapCache.clear()
      renderScores(world, null)
    }
    for (const seat of world.controllers) {
      seat.previewShotAt = seat.pendingShotAt = -Infinity
      seat.homingAlert = {}
      seat.lastSent = null
      seat.seq = 0
      seat.nextSend = seat.keepAlive = 0
      seat.predictor.reset(null)
    }
    if (retry) retry.hidden = true
    if (location.protocol !== "http:" && location.protocol !== "https:") {
      connectionFailed(arenaName(world) + " 需要 BOJI 服务器。")
      if (retry) retry.hidden = true
      return
    }
    const destination = world.room && !world.public ? "房间无限战场" : arenaName(world)
    setStatus(
      (world.resumeGeneration || world.retryAt !== undefined ? "正在重新连接 " : "正在连接 ") +
        destination +
        "…",
    )
    const url = new URL("/ws/infinite", location.href)
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:"
    let ws
    try {
      ws = socket = new WebSocket(url)
    } catch {
      retryConnection("无法连接 " + arenaName(world) + ".")
      return
    }
    ws.addEventListener("open", () => {
      if (ws === socket && session === world) {
        ws.send(
          JSON.stringify({
            type: "join",
            version: window.leqra.version,
            protocol: window.leqra.protocol,
            name: world.name,
            spectating: world.spectating || undefined,
            target: world.spectating && world.preferredFollowing > 0 ? world.preferredFollowing : undefined,
            localName: world.room ? undefined : world.localName,
            colorIndex: world.room ? undefined : world.colorIndex,
            localColorIndex: world.room || !world.localName ? undefined : world.localColorIndex,
            ...world.room,
            ...world.proof,
            resume:
              world.resumeGeneration ||
              ((!world.room || world.public) && !world.spectating && world.proof.game_session)
                ? true
                : undefined,
            generation: world.resumeGeneration,
          }),
        )
      }
    })
    ws.addEventListener("message", (event) => receive(ws, event))
    ws.addEventListener("close", () => {
      if (ws === socket) art.connectionChanged?.()
      if (ws === socket && session === world && !world.failed && !world.result) {
        retryConnection((world.joined ? "已断开连接， " : "无法加入 ") + arenaName(world) + ".")
      }
    })
    connectTimer = setTimeout(
      () => {
        if (ws === socket && session === world && !world.joined)
          retryConnection("无法连接 " + arenaName(world) + ".")
      },
      (!world.room || world.public) && world.proof?.game_session
        ? 6500
        : Math.min(6500, (world.retryAt ?? performance.now()) + RECONNECT_WINDOW - performance.now()),
    )
  }

  function resetControls() {
    fireDrag = null
    fire.style.setProperty("--fire-aim-x", "0px")
    fire.style.setProperty("--fire-aim-y", "0px")
    art.clearGamepads?.()
    directAim.active = false
    directAim.id = null
    pressed.clear()
    mouseAim = null
    mouseTap = false
    canvas.style.cursor = mouseEnabled() ? "" : "auto"
    stickPointer = firePointer = mousePointer = null
    fire.classList.remove("held")
    touchAim.x = touchAim.y = 0
    touchAim.assisted = false
    knob.style.removeProperty("--stick-x")
    knob.style.removeProperty("--stick-y")
    if (session)
      for (const seat of session.controllers) {
        seat.fireTap = false
        seat.predictor.neutralize()
        sendInput(seat, performance.now(), true)
      }
  }

  function resetMouseControls(kind) {
    if (kind !== "fire") mouseAim = null
    if (kind !== "aim") {
      mousePointer = null
      mouseTap = false
    }
    canvas.style.cursor = mouseEnabled() ? "" : "auto"
    if (session) {
      refreshBindings(session)
      sendInput(mouseSeat(), performance.now(), true)
    }
  }

  function syncScoreboardButton() {
    scoreboardButton.setAttribute("aria-expanded", String(leaderboardPanel.open))
    if (!leaderboardPanel.open && document.activeElement === leaderboardTitle)
      scoreboardButton.focus({ preventScroll: true })
  }

  function restorePauseSidebar() {
    if (pausedLeaderboard && leaderboardPanel.parentElement === byID("gameSidebar")) {
      const { parent, next, open } = pausedLeaderboard
      parent.insertBefore(leaderboardPanel, next?.parentElement === parent ? next : null)
      leaderboardPanel.open = open
    }
    pausedLeaderboard = null
    syncScoreboardButton()
    art.restoreSidebar(pauseSidebar)
  }

  function dismissPause() {
    if (pauseMenu.open) {
      if (controlsDialog?.open) {
        const tour = byID("introTourDialog")
        if (tour.open) tour.close()
        controlsDialog.close()
      }
      pauseMenu.close()
    }
    restorePauseSidebar()
  }

  function stop() {
    art.starmanAudio?.(false)
    byID("godlikeSpawnNotice").hidden = true
    if (!session) return
    resetControls()
    cancelAnimationFrame(frame)
    clearTimeout(connectTimer)
    const ws = socket
    if (session.room) {
      clearRoomResume()
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "leave" }))
    }
    socket = null
    session = null
    art.connectionChanged?.()
    art.renderLoadout(null, 1)
    art.renderLoadout(null, 2)
    dismissPause()
    if (resultDialog.open) resultDialog.close()
    if (arena.open) arena.close()
    art.restoreHeader(header)
    ws?.close()
    art.touchPolicy()
  }

  function exitArena() {
    const launcher = session?.launcher?.()
    stop()
    if (launcher?.getClientRects().length && !launcher.disabled && !document.querySelector("dialog[open]")) {
      launcher.focus({ preventScroll: true })
    }
  }

  function syncRoom(code, token, active, spectating = session?.spectating) {
    if (!session?.room || session.room.token !== token) return
    if (active && session.spectating === !!spectating) session.room.code = code
    else stop()
  }

  function closeRoom() {
    if (session?.room) stop()
  }

  function addController(world, seat) {
    Object.assign(seat, {
      camera: { x: CELL / 2, y: CELL / 2 },
      fireTap: false,
      nextSend: 0,
      keepAlive: 0,
      seq: 0,
      homingAlert: {},
      previewShotAt: -Infinity,
      pendingShotAt: -Infinity,
      predictor: new net.Predictor(world.moveTank),
    })
    world.controllers.push(seat)
    return seat
  }

  function start(mode, options = {}) {
    const current = art.captureActionScope()
    art
      .authorize(!!options.localName, mode === "online")
      .then((proof) => {
        if (current()) startAuthorized(mode, options, proof)
      })
      .catch((error) => {
        if (!current()) return
        setStatus(error.message)
        art.showEntryError(error)
        options.onError?.(error)
      })
  }
  function startAuthorized(mode, options, proof) {
    if ((mode !== "offline" && mode !== "online") || arena.open) return
    stop()
    const online = mode === "online",
      name = options.name?.trim() || pilotName()
    const readBindings = typeof options.bindings === "function" ? options.bindings : () => options.bindings
    const selectedColor = (value) =>
      Number.isInteger(value) && value >= 0 && value < COLORS.length ? value : undefined
    const spawnRate = Object.values(art.infinityBotSpawnRates(options.roomRules || {})).reduce(
      (sum, rate) => sum + rate,
      0,
    )
    session = {
      online,
      name,
      spectating: online && !!options.code && options.spectating === true,
      following: 0,
      preferredFollowing: options.following || 0,
      localName: options.spectating ? undefined : options.localName,
      serial: ++sessionSerial,
      readBindings,
      launcher: options.launcher,
      onJoined: options.onJoined,
      id: "pilot",
      tanks: [],
      bullets: [],
      pickups: [],
      leaderboard: [],
      controllers: [],
      localStandingsRoom: options.localStandingsRoom,
      localStandingsPilots: [options.primaryId, options.localId].map((id) =>
        options.roster?.find((p) => p.id === id),
      ),
      public: !!options.public,
      party: [],
      proof,
      onProtocolMismatch: options.onProtocolMismatch,
      colorIndex: selectedColor(options.colorIndex),
      localColorIndex: selectedColor(options.localColorIndex),
      room: online && options.code && options.token ? { code: options.code, token: options.token } : null,
      resumeGeneration: options.resumeGeneration,
      retries: 0,
      latency: null,
      pendingPing: null,
      nextPing: 0,
      latencyAt: 0,
      rules: options.public ? null : options.roomRules,
      teamScores: [0, 0, 0, 0],
      previousTanks: new Map(),
      previousBullets: new Map(),
      time: 0,
      nextBot: spawnRate > 0 ? between(1, 2) / spawnRate : 0,
      nextPickup: online ? 0 : pickupRefillDelay(),
      pickupPilot: 0,
      lastBot: 0,
      lastBullet: 0,
      nextHUD: 0,
      lastEffect: 0,
      botPool: [],
      botBudget: 0,
      mapCache: new Map(),
      visibleBullets: [],
      visualEffects: [],
      interval: 1000 / 30,
      arrived: 0,
    }
    const world = session
    byID("infiniteArenaTitle").textContent = arenaName(world)
    byID("infiniteExit").textContent = "退出 " + arenaName(world)
    canvas.style.cursor = mouseEnabled() ? "" : "auto"
    setStatus("")
    renderOnlineCount(world)
    world.moveTank = (tank, dx, dy, phaseEnded) => mazeMove(world.maze, tank, dx, dy, phaseEnded)
    addController(world, world)
    if (world.localName) world.local = addController(world, { id: online ? null : "local" })
    if (retry) retry.hidden = true
    arena.dataset.mode = mode
    syncLocalLoadout(world.local)
    refreshBindings(world)
    art.mountHeader(header)
    arena.showModal()
    art.touchPolicy()
    canvas.focus({ preventScroll: true })
    if (online) {
      if (world.room && world.resumeGeneration) saveRoomResume(world.room.token, world.resumeGeneration)
      connect()
    } else {
      session.maze = geometry.create(Math.floor(Math.random() * 0x100000000))
      const player = makeTank(session.id, session.camera.x, session.camera.y)
      player.name = name
      player.colorIndex = world.colorIndex ?? player.colorIndex
      const roster = options.roster || []
      applyTankAppearance(
        world,
        player,
        roster.find((member) => member.id === options.primaryId),
      )
      session.tanks.push(player)
      if (world.local) {
        const point = clearCell(world, player, 2 * CELL, 4 * CELL, 2 * CELL) || {
          x: player.x + 2 * CELL,
          y: player.y,
        }
        const second = makeTank(world.local.id, point.x, point.y)
        second.name = world.localName
        second.colorIndex = world.localColorIndex ?? 1
        applyTankAppearance(
          world,
          second,
          roster.find((member) => member.id === options.localId),
        )
        world.tanks.push(second)
      }
      if (world.rules)
        for (const member of roster) {
          if (member.kind !== "bot" || member.spectating) continue
          const point = clearCell(world, player, 2.4 * CELL, 5.7 * CELL, 1.9 * CELL) || {
            x: player.x + world.tanks.length * 8 * CELL,
            y: player.y,
          }
          const bot = makeTank("bot-" + ++world.lastBot, point.x, point.y, true)
          bot.name = member.name || bot.name
          bot.difficulty = member.difficulty === "godlike" ? "hard" : member.difficulty || "normal"
          applyTankAppearance(world, bot, member)
          world.tanks.push(bot)
        }
      refreshBindings(world)
      renderScores(session, player, world.local ? world.tanks[1] : null)
    }
    lastTime = performance.now()
    accumulator = 0
    frame = requestAnimationFrame(loop)
  }

  function mousePosition(event, seat = session) {
    if (!session || session.spectating || art.chatOpen()) return null
    const rect = canvas.getBoundingClientRect()
    const [firstWidth, firstHeight] = primaryView(rect.width, rect.height, !!session?.local)
    const second = seat === session.local,
      left = second && firstWidth < rect.width ? firstWidth : 0,
      top = second && firstHeight < rect.height ? firstHeight : 0
    const width = second ? rect.width - left : firstWidth,
      height = second ? rect.height - top : firstHeight,
      px = event.clientX - rect.left - left,
      py = event.clientY - rect.top - top
    if (px < 0 || py < 0 || px >= width || py >= height) return null
    return { x: px - width / 2, y: py - height / 2 }
  }

  function updateMouse(event, position) {
    if (!mouseAimEnabled()) {
      mouseAim = null
      return false
    }
    position ||= mousePosition(event, mouseSeat())
    if (!position) {
      mouseAim = null
      return false
    }
    const { x, y } = position
    const distance = Math.hypot(x, y)
    if (mouseSeat() === session && firePointer === null && directAim.id === null) directAim.active = false
    if (distance > 3) mouseAim = { x: x / distance, y: y / distance }
    return true
  }

  function pressFire(event, seat = session, mouse = false) {
    if (
      !session ||
      session.spectating ||
      session.result ||
      pauseMenu.open ||
      art.chatOpen() ||
      (session.online && !session.joined) ||
      (mouse && !mouseFireEnabled())
    )
      return
    art.primeAudioUnlock(event)
    if (mouse) mouseTap = true
    else seat.fireTap = true
    const now = performance.now(),
      world = session
    const pilot = world.authorityTanks?.get(seat.id) || seat.predictor.state
    const age = now - world.arrived,
      boosted = pilot?.starmanTime > age / 1000
    const canDetonate = pilot?.grenades > 0
    if (
      world.online &&
      age < 2500 &&
      pilot?.alive &&
      !(pilot.spawnProtected && pilot.invulnerable > age / 1000) &&
      now - seat.previewShotAt >=
        (pilot.power === "rapid"
          ? STEP
          : boosted
            ? 0.065
            : PROJECTILES[pilot.power || "regular"]?.cooldown || 0.15) *
          1000 &&
      (boosted || age >= (pilot.cooldown || 0) * 1000) &&
      pilot.power !== "grenade" &&
      !canDetonate &&
      !muzzleBlocked(world.maze, pilot, PROJECTILES[pilot.power || "regular"].r)
    ) {
      seat.previewShotAt = now
      seat.previewRecoilUntil = now + 100
      if (net.ammoUnavailable({ ...pilot, starmanTime: boosted ? 1 : 0 })) art.dryFire()
      else {
        seat.pendingShotAt = now
        art.shot(pilot.power || "", true, now / 1000)
      }
    }
    sendInput(seat, now, true)
  }

  function updateStick(event) {
    if (!directAim.independent) {
      directAim.active = false
      directAim.id = null
    }
    const { cx, cy, reach } = touchAim
    if (!reach) return
    const x = event.clientX - cx,
      y = event.clientY - cy
    const magnitude = Math.max(reach, Math.hypot(x, y))
    touchAim.x = x / magnitude
    touchAim.y = y / magnitude
    knob.style.setProperty("--stick-x", touchAim.x * reach + "px")
    knob.style.setProperty("--stick-y", touchAim.y * reach + "px")
  }

  function capturePointer(element, event) {
    event.preventDefault()
    try {
      element.setPointerCapture?.(event.pointerId)
    } catch (_) {}
  }

  function endPointer(event) {
    let seat = session
    if (event.pointerId === directAim.id) {
      directAim.id = null
      if (event.type === "pointercancel") directAim.active = false
    } else if (event.pointerId === stickPointer) {
      stickPointer = null
      touchAim.x = touchAim.y = 0
      touchAim.assisted = false
      knob.style.removeProperty("--stick-x")
      knob.style.removeProperty("--stick-y")
    } else if (event.pointerId === firePointer) {
      if (fireDrag?.active && event.type === "pointercancel") directAim.active = false
      fireDrag = null
      firePointer = null
      fire.style.setProperty("--fire-aim-x", "0px")
      fire.style.setProperty("--fire-aim-y", "0px")
      fire.classList.remove("held")
    } else if (event.pointerId === mousePointer) {
      mousePointer = null
      seat = mouseSeat()
    } else {
      return
    }
    if (event.type === "pointerup") art.primeAudioUnlock(event)
    sendInput(seat, performance.now(), true)
  }

  arena.addEventListener("keydown", (event) => {
    if (!session) return
    event.stopPropagation()
    if (art.arenaKeyBlocked(event)) return
    if (event.code === "KeyF") {
      event.preventDefault()
      if (!event.repeat) art.toggleFullscreen()
      return
    }
    if (event.code === "KeyM") {
      event.preventDefault()
      if (!event.repeat) art.toggleSound()
      return
    }
    if (session.result) return
    if (event.target.tagName === "INPUT") return
    if (event.code === "Escape" || event.code === "KeyP") {
      event.preventDefault()
      if (!event.repeat) {
        if (pauseMenu.open) resume()
        else openPause()
      }
      return
    }
    if (session.spectating || pauseMenu.open || art.chatOpen() || (session.online && !session.joined)) return
    const seat = session.controllers.find((controller) => controller.keys[event.code])
    const action = seat?.keys[event.code]
    if (!action) return
    event.preventDefault()
    if (event.repeat || pressed.has(event.code)) return
    pressed.add(event.code)
    if (
      seat === session &&
      !directAim.independent &&
      ["forward", "reverse", "left", "right"].includes(action)
    ) {
      directAim.active = false
      directAim.id = null
    }
    if (action === "fire" && !padFireHeld(seat)) pressFire(event, seat)
    else sendInput(seat, performance.now(), true)
  })
  arena.addEventListener("keyup", (event) => {
    if (!pressed.delete(event.code)) return
    event.preventDefault()
    const seat = session?.controllers.find((controller) => controller.keys[event.code])
    if (seat) sendInput(seat, performance.now(), true)
  })
  function updateDirectAim(event, nearOnly = false) {
    if (fireDrag?.active) return false
    if (!session || session.result || pauseMenu.open || (session.online && !session.joined)) return false
    const position = mousePosition(event),
      pilot = session.predictor?.state || session.tanks.find((t) => t.id === session.id)
    if (!position || !pilot?.alive) return false
    const distance = Math.hypot(position.x, position.y)
    if (!Number.isFinite(distance) || distance < 2 || (nearOnly && distance > 64)) return false
    directAim.x = position.x / distance
    directAim.y = position.y / distance
    directAim.active = true
    directAim.independent = false
    if (mouseSeat() === session) mouseAim = null
    sendInput(session, performance.now(), nearOnly)
    return true
  }
  canvas.addEventListener("pointerdown", (event) => {
    if (
      !["touch", "pen"].includes(event.pointerType) ||
      event.button !== 0 ||
      directAim.id !== null ||
      !updateDirectAim(event, true)
    )
      return
    directAim.id = event.pointerId
    capturePointer(canvas, event)
    art.primeAudioUnlock(event)
  })
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerId !== directAim.id) return
      event.preventDefault()
      updateDirectAim(event)
    },
    true,
  )
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse") return
    updateMouse(event)
    if (!(event.buttons & 1)) endPointer(event)
  })
  canvas.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse" && mousePointer === null) mouseAim = null
  })
  canvas.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || mousePointer !== null || !mouseEnabled())
      return
    const seat = mouseSeat(),
      position = mousePosition(event, seat)
    if (!position) return
    updateMouse(event, position)
    canvas.focus({ preventScroll: true })
    if (!mouseFireEnabled()) return
    capturePointer(canvas, event)
    mousePointer = event.pointerId
    if (!padFireHeld(seat)) pressFire(event, seat, true)
  })
  stick.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || stickPointer !== null || art.chatOpen()) return
    capturePointer(stick, event)
    art.primeAudioUnlock(event)
    if (mouseSeat() === session) mouseAim = null
    stickPointer = event.pointerId
    touchAim.assisted = event.pointerType === "touch" || event.pointerType === "pen"
    const rect = stickBase.getBoundingClientRect(),
      size = Math.min(rect.width, rect.height)
    touchAim.cx = rect.left + rect.width / 2
    touchAim.cy = rect.top + rect.height / 2
    touchAim.reach = size > 0 ? Math.max(24, size * 0.375) : 0
    updateStick(event)
    sendInput(session, performance.now(), true)
  })
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerId !== stickPointer) return
      event.preventDefault()
      updateStick(event)
    },
    true,
  )
  fire.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || firePointer !== null || art.chatOpen()) return
    capturePointer(fire, event)
    firePointer = event.pointerId
    if (event.pointerType === "touch" || event.pointerType === "pen") {
      const rect = fire.getBoundingClientRect()
      fireDrag = {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        active: false,
        reach: Math.min(24, Math.max(0, Math.min(rect.width, rect.height) / 2 - 17)),
      }
      updateFireAim(event)
    }
    fire.classList.add("held")
    if (session && !padFireHeld(session)) pressFire(event)
  })
  function updateFireAim(event) {
    if (!session || pauseMenu.open) return false
    const dx = event.clientX - fireDrag.x,
      dy = event.clientY - fireDrag.y,
      direction = net.fireAimDirection(dx, dy)
    if (!direction) return false
    event.preventDefault()
    fireDrag.active = true
    Object.assign(directAim, direction, { active: true, id: null, independent: true })
    const offset = net.fireAimOffset(dx, dy, fireDrag.reach)
    fire.style.setProperty("--fire-aim-x", offset.x + "px")
    fire.style.setProperty("--fire-aim-y", offset.y + "px")
    return true
  }
  window.addEventListener(
    "pointermove",
    (event) => {
      if (!fireDrag || event.pointerId !== firePointer || !session || pauseMenu.open) return
      if (!updateFireAim(event)) return
      sendInput(session, performance.now(), true)
    },
    true,
  )
  fire.addEventListener("click", (event) => {
    // Keyboard and assistive activation has no pointer press to queue the shot.
    if (event.detail === 0 && session && !padFireHeld(session)) pressFire(event)
  })
  // A second touch can make Safari lose element-level capture.
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
    window.addEventListener(event, endPointer, true)
  }
  arena.addEventListener("contextmenu", (event) => event.preventDefault())
  function openPause() {
    if (!session || session.result || pauseMenu.open) return
    renderScores(
      session,
      session.tanks.find((tank) => tank.id === session.id),
      session.tanks.find((tank) => tank.id === session.local?.id),
    )
    pauseMenu.showModal()
    art.mountSidebar(pauseSidebar)
    pausedLeaderboard = {
      parent: leaderboardPanel.parentElement,
      next: leaderboardPanel.nextSibling,
      open: leaderboardPanel.open,
    }
    const sidebar = byID("gameSidebar")
    sidebar.insertBefore(leaderboardPanel, sidebar.firstChild)
    leaderboardPanel.open = true
    syncScoreboardButton()
    pauseMenu.scrollTop = 0
    art.syncCallsignEditors?.()
    resetControls()
  }
  function resume() {
    if (!session || !pauseMenu.open) return
    dismissPause()
    lastTime = performance.now()
    refreshBindings(session)
    resetControls()
    canvas.focus({ preventScroll: true })
  }
  function togglePause() {
    if (pauseMenu.open) resume()
    else openPause()
  }
  scoreboardButton.addEventListener("click", () => {
    leaderboardPanel.open = !leaderboardPanel.open
    syncScoreboardButton()
  })
  leaderboardPanel.addEventListener("toggle", syncScoreboardButton)
  byID("infiniteResumeBtn").addEventListener("click", resume)
  byID("infiniteControlsBtn").addEventListener("click", () => {
    byID("infiniteControlsBtn").focus({ preventScroll: true })
    art.openControls()
  })
  byID("infiniteExit").addEventListener("click", exitArena)
  byID("infiniteResultExit").addEventListener("click", exitArena)
  resultDialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    exitArena()
  })
  retry?.addEventListener("click", () => {
    if (!session?.failed) return
    session.resumeGeneration = session.retryAt = undefined
    session.retries = 0
    canvas.focus({ preventScroll: true })
    connect()
  })
  arena.addEventListener("cancel", (event) => {
    if (event.target !== arena) return
    event.preventDefault()
    openPause()
  })
  pauseMenu.addEventListener("cancel", (event) => {
    event.preventDefault()
    resume()
  })
  pauseMenu.addEventListener("close", () => {
    if (!pauseMenu.open) restorePauseSidebar()
  })
  arena.addEventListener("close", (event) => {
    if (event.target === arena && !arena.open) stop()
  })
  window.addEventListener("blur", resetControls)
  window.addEventListener("pagehide", resetControls)
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) resetControls()
  })

  const pickupHelp = `强化道具在活跃玩家附近生成。多数拾取后持续 ${POWER_DURATION} 秒，无敌星持续 ${STAR_DURATION} 秒，机枪可累计开火 3 秒。未拾取的道具在 ${PICKUP_LIFETIME} 秒后消失。`
  function sidebarHelp() {
    if (!session || !pauseMenu.open) return null
    if (session.spectating)
      return {
        title: "观战无限模式",
        twoPilots: false,
        pilots: [],
        pickupHelp,
        starDuration: STAR_DURATION,
        weaponRange: SHOT_RANGE / CELL,
        instructions: "在完整排行榜中选择坦克可跟随视角，滚动可查看所有坦克。打开菜单时对战仍在继续。",
      }
    const target = session.rules?.infinityTarget
    return {
      title: arenaName(session),
      twoPilots: !!session.local,
      pilots: localPilots(),
      pickupHelp,
      starDuration: STAR_DURATION,
      weaponRange: SHOT_RANGE / CELL,
      instructions:
        "每击毁一辆坦克得 1 分，每被击毁扣 1 分。重生时间为 " +
        RESPAWN_DELAY +
        " 秒。" +
        (target ? "达到 " + target + " 分即可获胜。" : "对战不限时，可持续累积积分。") +
        (session.public && session.room ? " 所有玩家各自为战，房间内的玩家也不组队。" : ""),
    }
  }
  window.leqraInfinity = Object.freeze({
    get serverVersion() {
      return session?.online && session.welcomed && socket?.readyState === WebSocket.OPEN
        ? session.serverVersion || ""
        : ""
    },
    start,
    close: stop,
    resetControls,
    resetMouseControls,
    syncRoom,
    closeRoom,
    savedRoomGeneration,
    pickupHelp,
    sidebarHelp,
    localPilots,
    togglePause,
    followTank,
    showcaseRenderer,
    createTourArena,
  })
  art.roomSessionReady?.()
})()
