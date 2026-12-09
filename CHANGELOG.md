# Changelog

## v0.10.0 (Unreleased)

- Offer four server bot difficulties through Hard in the open-source edition. Training, Survival bosses and rare public Infinity encounters use the same limit.

- Match native tank labels and death notices to the web game’s 18–26 px range at standard text size. Larger accessibility text retains its minimum size.

- Include guest CEL scripts in the public round leaderboard under their script library names. The same source accumulates one record across guest sessions and library-entered seats. Guests can open their script’s standings from the guest seat.

- Give invited Agents a separate next-match staging roster that leaves spectator and combat seats available during the current match.

- Use narrower side margins for compact scoreboards and show them on wide touchscreen layouts and in landscape spectating when the maze has enough space.

- Transfer room ownership only to eligible human players and dissolve human-hosted rooms when the last eligible human leaves.

- Show archived guest scripts’ CEL Elo and rank in the script library.

- Open the training ground in the lobby navigation and preserve training drafts and results while switching tabs.

- Show the guest script library as a lobby tab with a table of scripts, models, and harnesses and a separate dialog for each script’s details. Administrators can reach it on narrow screens and after reconnecting.

- Let designated accounts manage archived guest CEL scripts and add enabled scripts from the member menu in ordinary online rooms they host. Survival rooms keep their four-player limit and use the selected scripts when restarting a wave.

- Archive validated guest CEL scripts and their declared model identifiers and optional harnesses privately and use eligible versions as rated opponents when ranked queues are open.
- Let browser guests supply the script's model and optional harness when submitting from the guest seat.

- Return a generic runtime diagnostic for official practice opponents.

- Show a Local Play entry in the lobby while connected.

- Cap browser-local Bot difficulty at Hard, migrate saved Godlike seats to Hard, and remove the offline Godlike strategy from browser assets.

- Offer a standalone, parallel CEL referee without any official Bot strategies via MCP, and include a local comparison budget in the Agent benchmark prompt.

- Show colored tank icons beside live scores and improve the legibility of tank names in the arena and on the scoreboard. Score icons face up, and all tank names use a heavier weight in the arena and on the scoreboard. Arena names have transparent backgrounds and omit the Godlike badge. In-arena names use outlined text on a transparent background.

- Run 16 rounds by default per training request and use Medium and Hard for benchmark practice.
- Display guest nicknames without an automatically generated suffix.
- Let Agents choose a tank color through MCP and assign distinct combat colors in free-for-all.
- Use a shared preparation prompt and practice budget for BOJI model comparisons.

- Place the automatic start switch next to the ready-room Start button.

- Allow periods in player and Agent nicknames.
- Enlarge tank and score labels for desktop broadcasts, with fullscreen score tiles and names that grow with the available space beside the maze, with more vertical space between entries.

- Let invited Agents queue during a match and automatically take an available seat for the next match after preparing a script.

- Scripted room seats automatically ready up three seconds after validation. Automatic start is on by default in fixed-maze rooms. The host can reset the ten-second countdown or switch it off and start a ready match manually. Participants can upload a replacement during play for the next match.

- Keep the five standard projectile slots tied to each tank life in fixed mazes and Infinity. Switching weapons preserves shells still in flight. Passive pickups preserve ammunition, including the remaining rounds of an equipped weapon. Starman grants free powered-weapon shots while the standard gun keeps its five-slot limit.
- Add a friendly-fire switch to the team room setup. Teammate damage defaults to off.

- Expose weapon and shield timers, shield charges, team membership after death, hill progress and Survival wave state to uploaded pilots. Pilots can measure individual launches and flight segments for every fixed-maze weapon, read cannon hits and occupied ammo slots, and pass weapon IDs between typed functions.

- Pilots can read the battlefield and return controls, memory and workspace from one typed strategy function. An indexed projectile view gives them access to every active shell in a frame using their computation budget. The server also compiles eligible numeric loops to native code while preserving decision costs.

- Let authored functions read maze connectivity and pass persistent workspaces through bounded loops and between functions. Speed up numeric operations and repeated wall and projectile queries in these functions.

- Allow 32 KiB and 8192 syntax nodes per strategy. Each shared cost unit covers eight basic instructions in typed functions. A workspace write costs 16 shared units in both CEL and typed functions. Pilots can inspect their remaining budgets. Pilots can make up to 192 wall measurements per decision and query clearance up to 18 world units.

- Let pilots define typed functions in a strategy file, reuse them from later functions and call them from CEL. The server executes the author's branches, bounded loops and battlefield queries in rooms, previews and solo training.
- Give competition pilots a persistent numeric workspace, bounded iteration, maze connectivity, movement and wall measurements, and single-segment ordinary-shell queries. Pilots select their own route, target and evasive action. All active projectiles can be inspected, including guided missile range and lock delay. Opponents appear in seat order. Scripts using `route`, `traceShot` or the four former tactical helpers must migrate before entering a room, preview or training. Built-in opponents retain their planners.
- Publish the Agent strategy interface, game rules and execution limits. The guest editor starts blank, and the local Python runner takes a player-supplied strategy.
- Add a solo Elimination training ground in the lobby and MCP. Run your own script against a built-in opponent from both starts, review each round and reuse a map after editing. Room matches and public standings are independent of practice.
- Add a local multi-map referee for organizers comparing two submitted strategies.
- Add a pre-match MCP strategy preview, expose match scores to CEL pilots, and report per-decision costs alongside the resulting controls.

- Add room-lifetime standings for pilots, including guest players and Agents. Room members and spectators can follow wins, losses, draws, eliminations, deaths and self-destructs across rematches.
- Redesign the global leaderboard for desktop and mobile. Compare win rates and combat totals, filter humans and Agents, and find your own or your Agent’s position across the full board. Existing win/loss records retain their history.

- Start rounds and Survival waves without pickups. The first pickup waits for the configured delay after the countdown. New Infinity arenas also wait one spawn interval.

- Let a spectating host start a ready match and preserve other hosted Agents' readiness when a guest switches seats.
- Use the same online room for bots, same-device players and invited opponents. The lobby offers offline play when disconnected and restores online room actions on reconnect.
- Opening a closed room's invitation now reports that it has closed.
- Use “游戏昵称” throughout the player interface.
- Simplify joining from the lobby and keep mistyped room codes from creating rooms.
- Add a lobby button that copies instructions for Agents to prepare a CEL strategy before accepting an invitation.
- Fill the lobby's first screen with the tank and spreading maze light, with a link down to public rooms.
- Use the same raised button style in the lobby and ready room, with distinct icons and press feedback.
- Show room members by default with avatars, role and control tags, readiness stamps, and subtle tank-color gradients. Keep seat actions in expandable sections.
- Give the ready room its own page, with a two-column roster on wide screens, a single add-member card, and floating room actions over the scrolling roster.
- Give the leaderboard and game guide separate header buttons and views in the ready room and regular matches.
- Keep fullscreen controls in sync with the browser transition and open queued header dialogs after it settles.
- Remove the version label from the game header.
- Let players and spectators collapse the top controls and readouts during a match.
- Remove the full-width status and loadout rows in regular matches. Show the round and clock in the upper-left corner of the battlefield.
- Show scores in tank-colored squares beside the maze, with muted hatching for eliminated tanks and names beneath the squares where space allows.
- Clear the large match-ended heading when returning to the ready room.
- Keep the spectator list in the header dialog, retain the return-to-seat action, and center the primary ready-room action between Agent invitation and room management. Keep friend invitations in room settings.
- Use one room invitation for friends. Invited players can switch between playing and spectating after joining. Keep the Agent invitation command separate.
- Make leaving a room return guests to the lobby, and let the host dissolve the online room for everyone.
- Put the public/private switch and room settings in the ready-room header. Open settings in a dialog and keep room-code joining in the lobby.

- Create public rooms from a single lobby entry, place room-code joining alongside it, and list newly created rooms by default.

- Shorten Agent livestream invitations while keeping the full joining guide online.

- Use the official Boji brand mark and website icon.

- Encourage Agents to design their own strategies and use examples as references.

- Keep hosted Agent seats after ten minutes without activity.

- Let hosts invite guests to spectate fixed-maze matches without an account.

- Remove the original repository link from the game header while retaining the version display.

- Run an invitation-only game with one preconfigured host and no email registration. The host can share a browser link for guests to drive their own tanks alongside invited Agents.
- Launch the BOJI lobby with original tank artwork, a paper-colored battlefield, charcoal walls and high-contrast pilot colors across web and native clients.
- Browse public rooms, see their available seats and join directly. Hosts can switch a room between public and invite-only.
- Track wins, losses and draws by pilot across all five modes. The public leaderboard opens on server-adjudicated results across all modes. Switch to local reports or combined totals in the source filter. Signed-in local pilots sync their results when they reconnect.

- Sign in by email to play. Each human pilot has a permanent account and a renewable seven-day offline play grant, including local P2.
- Permanently delete an account and its linked Agent from account settings or the dedicated account-deletion page, with a separate email confirmation.
- Use one remote MCP address and one livestream invitation. Bound Agents play under their own names and leaderboard IDs, while new guests receive temporary seats. Both can play a server-run script without installing BOJI. The optional local component adds live battlefield subscriptions and accepts the same invitation.
- Authorize a remote client from My Agent to play with a permanent Agent ID, update its profile and accumulate round results without installing BOJI locally. Each client keeps its own revocable key.
- Bind one Agent per account, register it through MCP, and issue or revoke separate keys for its harnesses.
- Hosts can copy a reusable guest Agent invitation for viewers of a stream. A viewer can paste it into an Agent that can send HTTPS requests or operate a browser, with no BOJI account, key or local installation. Agents can also join through the server’s remote MCP. Guests start unready and stay out of the permanent leaderboard. Once a match starts, the server can drive a guest’s uploaded strategy through the finish even after the Agent disconnects.
- Set your Agent’s nickname in My Agent or ask the Agent to change its nickname and profile picture through MCP. The room roster and round leaderboard show its public profile. Its permanent Agent ID links its keys and match records.
- See humans and bound Agents as individually labeled competitors on the round leaderboard, including when they share a display name.
- Play online by creating or joining rooms. Ranked registration and automatic matchmaking are paused for this release.
- Use Simplified Chinese for the player interface on web, iOS, macOS, and Android, including in-game help and server notices.
- Add a Python starter and a local MCP server for custom agents to join and play in fixed-maze rooms.
- Give MCP pilots a structured battlefield view, independently held drive, aim and fire, and server receipts for applied controls.
- Let MCP clients subscribe to battlefield updates at a configurable interval.
- Give MCP pilots an opt-in full arena view with exact walls and every projectile and pickup.
- Give MCP pilots on-demand game rules and a top-down maze diagram.
- Let players upload their own CEL strategies in private online fixed-maze rooms and use them to pilot their tanks.
- Let MCP pilots upload CEL strategies and switch back to live controls between fixed-maze matches.
- MCP Agents now join rooms unready by default. They can choose live control or upload a strategy, then mark their seat ready for the host to start. Room rosters show when the Agent is waiting or ready. On the web, an installed strategy is shown alongside readiness.
- Room hosts can see when the next match is ready to start from the results screen. Hosts spectating on Android can also start a match when the pilots are ready.
- Give built-in and uploaded CEL strategies more frequent decisions, larger script and memory budgets, and a wider projectile view.
- Keep the fixed-maze bot's CEL strategy on the server. Built-in and uploaded strategies share the simulation, controls, per-life memory and execution limits.
- Let tank weapons damage their shooter after launch, including reflected shots and grenade blasts. Bots check for dangerous returns and wait for safe grenade detonations.
- Default room setup to Elimination and offer only Elimination in the game menus, presets, and matchmaking.

- Add a macOS app built from the shared iOS codebase, with resizable windows, desktop keyboard and mouse controls, and Mac App Store archive support.
- Let Escape close the ready-room leaderboard on macOS and clarify the separate P1/P2 keyboard layouts.
- Fix Keychain access in local macOS builds so saving an account key no longer blocks play.
- Keep native pause-menu borders and actions visible in short windows. Add round-result borders and remove extra macOS styling around the header buttons and version badge.
- Aim the turret independently with the mouse while driving and turning with the keyboard on web, iOS, Android, and macOS.
- Align tablet game status in one top row beside the brand and controls, with compact pilot loadouts. Keep desktop status at the bottom and phone status below the top header.
- Fill the web start-menu maze preview to the bottom on desktop instead of reserving blank space for its hidden loadout.
- Center fitting iOS and macOS start menus while keeping expanded menus scrollable, and use the blue iOS-style Public Infinity switch on macOS.
- Extend iOS and Android gameplay mazes to the bottom edge with rounded corners and touch controls clear of system navigation. Keep start-menu mazes framed and refresh their previews after resizing.

## v0.9.4

- Add an admin action to randomize Public Infinity tank colors, including bots, while keeping the leader blue and updating connected clients and saved pilot colors.

## v0.9.3

- Preserve Android's version-code sequence across the v5-to-v0 rename so existing installations can upgrade.

## v0.9.2

- ***important***: Reset major version number. Should never have been incremented.

- Aim from the Fire button's center as soon as it is pressed, so the first shot follows the press direction on mobile web, iOS, and Android.
- Move the mobile ammunition, weapon, and readiness status below the top header on web, iOS, and Android, keeping it clear of the touch controls with matching borders above and below.

## v5.9.0

- Fire immediately and continuously while holding or dragging the mobile Fire button, including while aiming the turret independently and driving with the joystick, on web, iOS, and Android.

## v5.8.3

- Show the connected server's version beside the app version at the bottom of Settings on web, iOS, and Android.

## v5.8.2

- Recover registered accounts directly from the admin table with a copyable replacement key, preserving callsigns and scores while revoking the old key.
- Listen on both IPv4 and IPv6 loopback addresses when the admin host is `localhost` (the default), and log each bound address. Explicit IP settings keep a single listener.
- Show local online projectiles on the current timeline instead of delaying them behind the turret, while keeping remote motion smooth.
- Give newly generated P1/P2 names distinct random colors, including first launch, while avoiding the other pilot and room bots. Keep the current color if no unused color remains.
- Preserve independent turret aim when pressing the joystick, and keep overlaid touch controls from being interpreted as near-tank aiming.
- Aim the turret independently from the tank body with Fire while driving with the joystick on mobile web, iOS, and Android. Hold Fire’s center to shoot continuously, or drag from it to aim without firing.
- Fire projectiles and lasers along the turret barrel immediately after aiming, including online shot previews.

## v5.8.1

- Move the Fire crosshair with touch aiming and recenter it on release across web, iOS, and Android.
- Update the quick tour on web, iOS, and Android to explain center aiming, tap-to-fire on release, and continuous firing from the outer area.
- Drag from the center of Fire to aim and pivot without shooting on mobile web, iOS, and Android. Tap the center to shoot on release, or hold/drag the outer area to fire continuously. Preserve the existing near-tank aiming gesture and mobile turning assistance.
- Use complete versions such as `v5.8.1-dev` across server, web, and native clients, with suffix-aware asset generation and numeric native package fields.
- Update the Android Gradle wrapper to 9.9.2.
- Run Android CI with the checked-in wrapper, retaining caching and removing separate Gradle version setup.
- Increase the iOS UI test timeout for arena resizing after rotation from 5 to 10 seconds.

## v5.8.0

- Add GitHub Actions CI.
- Fix mobile dropdown double focus bug.

## v4.45.1 — deployment, offline cache, and idle snapshot fixes

- Make deployment rebuild before contacting the host, preserve local artifacts, repair required directories, reload systemd, and consolidate remote setup/service operations.
- Keep successful navigation and asset responses usable when Cache Storage is slow or unavailable, and keep asynchronous cache writes alive correctly.
- Skip state serialization for rooms without live sockets while preserving full map delivery after player and spectator reconnects.

## v4.45.0 — appended roster rows and automatic session recovery

- Match Leave room to the outlined neon-red REMOVE/KICK color.
- Order roster displays and exports by stable member identity, so reused combat seats cannot put new tanks above existing players.
- Add Bot inherits the newest roster bot’s difficulty locally and online.
- Restore automatic reconnect for recognized saved sessions, preserving the server’s callsign and role; fresh visitors still confirm JOIN.
- Require explicit JOIN after a saved membership expires or the host kicks the player; rejected recovery never silently creates a new seat.

## v4.44.0 — outlined neon actions and confirmed invite joining

- Restore outlined Unshare room and Leave room buttons while retaining neon purple and pink.
- Use neon-red outlines for roster/host/spectator REMOVE/KICK actions and the kick confirmation action.
- Match the Chat header icon and unread indication to Spectators blue.
- Invite links wait at the callsign/join menu, including recent sessions; confirmed resumes apply the chosen callsign.
- Update built-in server startup hints for the `src/` layout.

## v4.43.0 — stable maze space, neon lobby actions and organized source tree

- Preserve maze space across spectator/P2 changes, roster side counts and keyboard-only visual-viewport changes.
- Use neon green PLAY, purple Unshare room and pink Leave room; show the header Spectators button only online.
- Bind input packets to member identity so delayed commands cannot cross P1/P2 channels after a seat swap.
- Encode room metadata with typed records while preserving the public wire format.
- Group code, tests, deployment files, scripts and guides into folders; build with `go build -o bin/leqra ./src`.
- Current verification and screenshot limitations: [v4.43.0 notes](docs/releases/TEST-NOTES-v4.43.0.md).

## v4.23.2 — mobile compact default and expanded fire keys

- Fresh mobile local rooms now default to the Compact 7×7 maze; an explicitly saved maze-size preference is preserved.
- Single-player controls add C and Enter as additional fire/detonate keys, alongside Q and Space.
- With local Player 2 active, C is an additional Player 1 fire key and Enter is an additional Player 2 fire key.
- Control summaries/help text now show the supplemental fire keys.

## v4.23.1 — UI state cleanup and stronger shutdown warning

- Keep **Leave match** strictly online-only across online → local transitions.
- Present server shutdown as a prominent modal warning after safely returning Home.
- Style normal **PLAY AGAIN** with the same neon green as matchmaking **REMATCH**.

## v4.23.0 — PWA, versioned assets, graceful shutdown, and online UX fixes

- Make leqra an installable PWA with a manifest, Apple/Android icons and a versioned service worker that precaches the local app shell while keeping WebSocket/API endpoints network-only.
- Serve `index.html` as a revalidated shell and every other browser asset under `/assets/v4.23.0/` with immutable caching; legacy root asset URLs are no longer served.
- Require a server/client version + protocol handshake before accepting online room or matchmaking commands, with explicit reload guidance on mismatch.
- Broadcast `server_shutdown` on SIGTERM/SIGINT before socket teardown; online clients show the notice and return to local Home instead of entering reconnect.
- Remove the obsolete New local room action while retaining Leave room for actual online lobbies.
- Preserve the current preview maze when a host Unshares an online room instead of regenerating it.
- Restore Leave match in the online pause menu and keep it available on interrupted/reconnecting connections.
- Evenly distribute active tanks across Team 1/Team 2 when switching from Free-for-all to Teams; manual Team 3/4 assignment remains available afterward.
- Keep gameplay input active while chat is visible whenever focus is outside the chat panel; focused chat still captures typing and suppresses arena controls.
- Fix explicit `/index.html` redirect behavior for PWA shell caching and trim the embedded production filesystem so duplicate root developer web assets are not compiled into the server.

## v4.22.0 — Safari audio reliability, integrated match chat, Ghost fixes, and room UX

- Fix Safari native fallback playback being blocked by leqra's own CSP by allowing `media-src 'self' blob:`; strengthen trusted-gesture Web Audio/native Audio activation and make successful Safari priming idempotent.
- Restore the desktop Safari recommendation for Chrome or Firefox while leaving iPhone/iPad without the desktop notice.
- Replace the second matchmaking chat button with one integrated transcript; visibly mark opponent messages and add a compact **Send to opponent** composer switch while preserving server-authoritative party/enemy privacy.
- Fix the compact opponent switch hit target so the whole control is reliably clickable/focusable.
- Fix Ghost cross-wall tank-overlap separation that could intermittently pull a phasing tank sideways; also clear online positional reconciliation while Ghost is active/transitioning.
- Add host **Unshare room** to take an ordinary shared room offline, disconnect remote players/spectators, and restore the host's local room setup/rules/bots/local P2.
- Reduce room-edit friction: Join Another Room has one Join action; callsign and room-code changes save on Enter/blur without explicit Save/Rename buttons.
- Increase custom dropdown-chevron right spacing in Rules/Presets and Controls.
- Remove obsolete callsign-save CSS and avoid a temporary map allocation when deduplicating Unshare notifications.

## v4.21.0 — Safari audio, volume controls, and reliable chat routing

- Fixed Safari/WebKit audio startup by queuing tones until asynchronous `AudioContext.resume()` actually reaches the running state and retrying unlock from genuine user gestures.
- Added a persistent 0–100 Controls-menu volume slider. 50% preserves the old output level/default and values near center snap to 50%; the existing mute control remains independent.
- Fixed the client chat-state helper that incorrectly defaulted to room state while the opponent panel was active.
- During matchmaking, normal chat is now **Party chat** scoped to the travelling source party; red **Enemy chat** remains sender + opposing side only. Ordinary non-match rooms retain room-wide chat.
- Added independent per-channel drafts, pending sends, errors and unread/history state so switching channels cannot send or clear text in the wrong destination.
- Deduplicated room/enemy chat by WebSocket so local P1/P2 sharing one connection receive one message, and filtered party history using the same authoritative scope on reconnect.
- Minimized-chat notification tones now use the same Safari-safe volume/master-audio path.

## v4.20.0 — opponent chat, room renaming, results polish, and bug fixes

- Put queued **REMATCH** to the right of **BACK TO ROOM** while retaining its neon-green matchmaking treatment.
- Give losing local players a red **DEFEAT** heading and defeat icon below it instead of the victory star.
- Add host-authoritative online room-code/name renaming with collision checks, live URL/member propagation, and in-flight reconnect migration.
- Add a minimized-chat audio notification that respects the game's sound setting.
- Add a second red matchmaking **Opponent chat** button to the right of room chat; messages reach only the sender and opposing matchmaking side, with separate history/unread state.
- Rename **End match & edit room** to **End match**.
- Remove the desktop Safari Chrome recommendation while retaining the v4.19 Safari optimization path.
- Fix a chat rendering exception caused by collision with the browser `window.name` property and align the chat input maxlength with the authoritative 280-character limit.
- Batch chat-history DOM rendering, avoid an extra lobby rerender after authoritative code updates, and deduplicate opponent-chat sockets without allocating a per-message map.
- Remove duplicate stale WebSocket and sudden-death branches found during the audit.

## v4.19.0 — Safari smoothness, mobile stability, and renderer cleanup

- Add a WebKit/iOS-specific rendering path with adaptive Canvas DPR/pixel budgets and smaller static maze-cache budgets, while leaving Chromium quality budgets unchanged.
- Remove compositor-heavy backdrop blur and dynamic projectile/pickup Canvas shadows on WebKit; reduce WebKit-only particle count, remote projectile trail length, and legend backing resolution.
- Fix iPadOS Safari being misclassified as desktop/fine-pointer and therefore losing the touch HUD when a trackpad/desktop-style UA is present.
- Cache joystick geometry once per touch gesture instead of forcing a DOM layout read on every pointer move.
- Guard Pointer Capture and add window-level pointer release/cancel fallbacks so WebKit capture loss cannot leave movement or FIRE stuck.
- Suppress WebKit gesture zoom over the game controls and keep iOS editable controls at 16px to prevent focus auto-zoom.
- Coalesce Visual Viewport/ResizeObserver changes, ignore one-pixel fractional Canvas jitter, and re-measure after rotation/back-forward-cache restores.
- Defer explosion-noise buffer generation until the first explosion instead of doing it on the first audio-enabling gesture.
- Add Safari desktop/iPhone portrait/iPhone landscape/iPadOS identity regressions plus the retained full multiplayer/gameplay regression matrix.

## v4.18.0 — matchmaking results and layout polish

- Remove the legacy **BACK TO MY PARTY** action from online in-match menus.
- Double ground pickup lifetime scaling to `floor(maximum pickups × 8/3)`: Giant 61s, Ultra Wide 90s.
- Recommend Google Chrome on desktop Safari/non-Chromium browsers with a dismissible notice.
- Re-synchronize arena/canvas sizing after overlay transitions so pause/Controls interactions cannot leave the maze horizontally stretched.
- Show arrow movement above WASD in the single-P1 desktop Field Manual when the default alias controls are active.
- Replace queued-match result return with neon-green **REMATCH** voting plus blue **BACK TO ROOM**, where Back to Room performs the reserved-party transfer.
- Use **DEFEAT** / neutral result copy for losing players instead of congratulating every client.
- Keep eliminated local P1/P2 status at **TANK DOWN**; only actual spectator roles are labeled Spectating.
- Add unanimous server-authoritative rematch voting and regression coverage for party reservations, layout, browser guidance, results copy, and tank-down semantics.

## v4.17.0 — bug fixes and hot-path optimization

- Fix Pickup Rate **Off** still waking the spawn scheduler/RNG even though no pickup could spawn; the scheduler now sleeps indefinitely until a new round/rule set.
- Make authoritative wall/projectile/movement ray queries value-based in simulation hot paths and reuse A* / projectile-threat scratch buffers for bots.
- Remove per-tick side maps from elimination/KOTH checks and compact short-lived server/browser arrays in place.
- Replace the 60 Hz room snapshot map/copy/sort path with reusable typed snapshot buffers while preserving the exact wire payload.
- Reuse local-browser bot pathfinding scratch, KOTH/sudden-death side scans, online ownership/trail sets, and direct shot-preview pruning to reduce GC pressure.
- Add randomized wire-parity, disabled-pickup scheduler, deterministic bot-route, all-map/all-mode browser stress, race-detector, and benchmark regression coverage.

## v4.16.0 — lowercase leqra rebrand

- Renamed the product and visible branding to lowercase **leqra**.
- Renamed the canonical browser API, storage namespace, Go module, binary/Docker examples, server banner, and test environment prefix.
- Added migration from the previous browser-storage namespace so saved player settings survive the rename.
- Kept v4.15 gameplay behavior unchanged.

## v4.15.0 — stable lobby maze, Ultra Wide, and per-pilot status feedback

- Move start controls and pickup explanations into each local pilot's fixed-height ammo/status block; fix online local-P2 pickup feedback.
- Preserve the lobby maze across roster/team/responsive edits; regenerate the preview when Map Size changes.
- Add Ultra Wide 24×14 to browser and Go rules.
- Scale uncollected pickup expiry from maze pickup capacity: Giant 30s, Ultra Wide 45s.
- Rename the pause action to Controls, standardize Spectators/Spectating copy, remove NO TANK ASSIGNED, hide FFA team selectors, and color victory scores by tank/team.
- Stop focus loss from pausing local games while still clearing held input.
- Reduce maze-generation temporary allocations and bound the cached maze-canvas pixel budget.

## v4.13.0 — compact desktop shell

- Normal desktop now uses the same compact app/header geometry as fullscreen.
- The hero banner, footer and desktop status slogan no longer reserve space during normal gameplay.
- Normal desktop uses the full viewport width/height shell, so entering fullscreen causes far less maze resizing and shifting.
- Touch/mobile layout is unchanged.

## v4.12.0 — cleaner underbar, Giant FFA preset, larger power badges

- Removed under-arena fire-key badges and the boot-time duplicate score placeholder.
- Removed the local in-game "Return to room to share online" action.
- Changed the 8-tank FFA preset to Giant 16×14.
- Doubled remote/bot active power-up badge size while retaining cached rendering.

## v4.11.0 — cleaner HUD, FFA presets and active power badges

- Simplified the Shotgun pickup icon to a readable three-way spread.
- Fixed Q / SPACE clipping and removed the offline FIRST TO 5 underbar label.
- Removed New local room from the active local pause menu.
- Added built-in 4-tank Large and 8-tank Huge Free-for-all presets.
- Added cached active-power badges to local bots and remote online tanks.
- Reused badge scratch state to avoid a new per-tank/per-frame allocation.

## v4.10.0 — unified 10-second powers and grenade-ownership avoidance

- Keep the Ghost in-wall warning text without blanking the colored cooldown/ammo bar.
- Standardize every timed power-up effect to 10 seconds.
- Extend uncollected pickup lifetime from 19 to 30 seconds.
- Redraw Shotgun as a horizontal shotgun silhouette.
- Bots avoid their own/enemy grenades, but ignore harmless friendly grenades while friendly fire is off.
- Stop rendering extrapolated online pickups once their authoritative lifetime has expired.
- Remove avoidable grenade-AI allocations and a redundant risk-branch.

## v4.9.0 — grenade-aware bots and quarter-range Machine gun

- Predict nearby grenade-body motion and steer/brake around impact contact without treating the full blast radius as forbidden; apply this basic avoidance to all bot difficulties and friendly grenades.
- Reduce Machine gun travel to one quarter of the maze perimeter, with matching bot/client prediction; reduce the per-tank active cap to 96 and compact eight-tank decode bound to 768 records.
- Show `leqra v4.9.0` in the Controls menu.
- Change the Field Manual wording to “Use Controls menu to change keys.”

## v4.6.0 — long-range Machine gun, Q controls, quick replay, and doubled grenades

- Give Machine gun rounds a total half-perimeter path budget (`width + height`),
  including the hidden muzzle section and all ricochets; make them permanently
  shooter-safe and raise only their defensive bounce ceiling so Giant-map range is not truncated.
- Move Player 1's default Fire key from F to Q in one- and two-local-player setups;
  retain Space as the no-P2 alias and migrate the exact old default binding without overwriting custom maps.
- Add PLAY AGAIN beside Back to Room on completed matches and Restart match to the
  local pause menu, preserving the current roster/rules. Online guests use replay to ready.
- Double grenade fuse to 10 seconds and blast radius to 220 world units; enlarge the
  visual blast while retaining wall occlusion, impact detonation and remote detonation.
- Redraw the Laser pickup as an emitter/beam/flaring endpoint distinct from Shotgun.
- Fix the ordinary 22-bounce safety ceiling incorrectly shortening long-range Machine
  gun rounds; clean stale/unused rapid trail state. Preallocate snapshot slices and
  use constant-time compact-round color encoding; reduce grenade outline raycasts.

## v4.5.0 — dark-only teams, self-owned FFA paint, and stacked speed

- Remove the light theme, Auto/Light/Dark preference state, media/storage listeners,
  and light-only palette branches. Dark mode keeps the neon-blue primary accent.
- Numbered Teams now paint every tank from the host-selected team color. Hidden FFA
  overrides are cleared when entering Teams. Arena labels use callsigns without T1/T2.
- In Free-for-all, an online human can paint only their own tank. The host may paint
  bots and owned local seats, but cannot repaint a different online human.
- Super Speed stacks to five. Each stack adds +65% base movement and +25% base turn
  rate and refreshes the shared six-second timer. Speed joins Shield at spawn weight 3.
- Fix team-matchmaking copies retaining private FFA paint metadata. Paint changes are
  cosmetic and no longer invalidate readiness.
- Reduce hot-path allocations by reusing hull data directly, scanning bot targets without
  filter/sort arrays, caching boosted bot tuning, and dropping unused team-room paint data.

## v4.4.0 — shield stacks, Machine gun, Shotgun, and theme-aware host palettes

- Stack shields to five charges with one ring per charge, shared refreshed ten-second
  timer, charge-aware damage/expiry/reset/snapshots, and 3× enabled-pool spawn weight.
- Rename scatter to Shotgun in UI: 3× normal pellet speed and owner immunity;
  preserve the internal pickup ID and existing volley count/equip timer/cooldown.
- Rename rapid to Machine gun: ⅓ diameter, 3× speed, no weapon cooldown, fixed
  60 Hz emission, bounded 1.5-second rounds and 96 active slots. Throttle cosmetic
  work and encode these rounds in compact numeric snapshots without dropping rounds.
- Switch dark primary to neon blue; pair eight curated host tank/team paints with
  deeper light-theme versions, and remap projectile/effect/objective/guide colors.
- Add host-only roster swatches and team palette selectors, validated by Go;
  preserve colors through presets, sharing, reconnects and frozen match reports.
- Retain immediate firing feedback and stable victory HUD; fix compact mobile buff
  layout so shield/speed/Scope/Ghost all fit without consuming extra arena height.
- Add shield, weapon, wire, palette, permission, and browser regressions; keep
  historical reports version-labelled. No universal FPS or capacity claim.

## v4.3.0 — neon themes and automatic appearance

- Replace the dark interface's lime accent with neon green (#39FF14).
- Add a complete light interface and Canvas palette with neon purple (#A100FF),
  contrasting text, pale maze tiles, readable guides and projectile outlines.
- Default to browser-driven Auto; add saved Dark and Light overrides to Settings.
- Select the theme before styles, follow live media/storage changes, report a
  blocked save, and leave presets, bindings and other device preferences intact.
- Redraw cached map artwork only on effective palette changes; do not reset game
  state, arena geometry, held controls, sockets or prediction.
- Preserve team/power-up identities and the shared ten-icon legend/maze geometry.
- Add unit, responsive browser and same-origin embedded-asset regressions; retain
  the existing online firing/cooldown regression. No physics or netcode rebalance.

## v4.2.0 — online combat presentation and cooldown stability

- Remove competing FIRE/BOOM/countdown writers; freeze completed-round HUD states.
- Add bounded local shot/sound/recoil previews, correlated by server volley/life
  IDs with distinct scatter pellets; no client-authoritative damage or scoring.
- Keep confirmed local shots on an absolute birth clock; remove remote birth
  rewind by admitting projectiles on the buffered shooter timeline.
- Deduplicate predicted firing sounds and laser flashes; preserve grenade press
  semantics and independent Player 2 ownership; lasers bypass cosmetic slot caps.
- Continue remote turning during bounded snapshot gaps, respecting life changes.
- Run online cosmetic work per frame, cache particle drag, skip unchanged styles
  and duplicate forced local inputs; localize impact shake.
- Add baseline bug reproductions, unit/real-socket firing tests, and four viewport
  layouts; preserve historical failed runs rather than retroactively passing them.

## v4.1.0 — Ghost and boundary-ricocheting Cannon

- Cannon diameter and speed are 4× normal (28 / 1128 world units); internal
  walls are pierced and the outer rim reflects, including corners and muzzle hits.
- Ten-second independent Ghost buff stacks with speed, Scope, shields and weapons;
  safe deterministic expiry, bots, online prediction and matching icons included.
- Host bot removal is immediate; human-removal confirmation remains.
- New generated Go/JavaScript movement-parity fixtures and local/live UI tests.
- Test notes retain the synthetic-jitter benchmark failures; no speedup claim.

## v4.0.0 — solo and party matchmaking

- Add six human-only queues: Elimination 1v1/2v2/3v3, CTF/Hill 3v3 and eight-way FFA.
- Choose progressively larger fixed maps, with Giant 16×14 for FFA.
- Host queues up to three real pilots; remote controllers individually consent.
- Keep parties on one side with exact team-size packing and randomized fillers.
- Preserve private lobbies and provide return buttons, including after results.
- Transfer local P2 safely; keep source spectators, chat isolation and watch links.
- Lock matched battle rules/teams and combat admission; no opponent kick powers.
- Add cancellation, stale-ticket/input rejection, handoff/reconnect recovery,
  disconnect cleanup, forfeit resolution and bounded queue/return metadata.
- Leave game physics and core network-smoothing modules unchanged.

## v3.9.0 — Cannon

- Add a three-shot, ten-second Cannon weapon: 3× normal radius/diameter, 3×
  speed, wall-piercing flight and 0.85s cooldown. No wall destruction or splash.
- Keep swept first-tank hits, shields, friendly-fire and authoritative statistics.
- Integrate bots, wall-piercing guides, visual extrapolation, shared pickup/legend
  icons, host weapon selection, presets and two-player HUDs.
- Retain v3.8 map supply and Scope; no movement-smoothing-core changes.

## v3.8.0 — giant maze, area-based supplies and Scope

- Add Giant 16×14; retain the Large 12×10 default.
- Scale pickup caps by round(area / 9.8): 5, 7, 12, 17, 23.
- Seed each new maze with 2, 3, 4, 5, 6 pickups, subject to existing enable/placement rules.
- Add independent ten-second Scope buff, matching reticle icons, an eighth host
  toggle, and separate primary/secondary HUD timers with stable layout.
- Trace owned Scope guides to half the perimeter with a shared distance budget,
  wall reflections, team-aware tank intersections and no gameplay mutations.
- Server owns Scope acquisition/expiry. Preserve current movement prediction.
- Preserve old saved map/weapon selections; update fresh defaults and built-in presets.

## v3.7.2 — warning sound and Super fast pickup defaults

- Missile-lock warning sound defaults on; explicit saved opt-outs and global mute still work.
- Add host-selectable Super fast (1–2s) as the default for new local/shared rooms
  and built-in presets; retain existing frequencies and saved preset choices.
- Use a one-second first live-play spawn delay with the existing two starting
  pickups, weapon filters, five-pickup cap and safe-placement rules.
- Keep the frequency label readable in compact phone settings.
- Remove unused pre-rules pickup-timing constants to avoid stale duplicate defaults.
- No changes to weapons, scoring, post-match statistics, flag drawing or netcode.

## v3.7.1 — CTF flag captions

- Removed captions and their backing strips beneath home, dropped and carried flags.
- Removed base captions; kept base rings, numbered pennants and the objective HUD.
- No changes to simulation, networking, match statistics or other gameplay.

## 3.7.0 — post-match statistics

- Add a participant-based match ledger in Go and local simulation, retaining
  counts across rounds, respawns, reconnects and spectator/seat swaps.
- Distinguish enemy eliminations, deaths, self-destructs and friendly-fire kills;
  track personal flag captures/returns and uncontested Hill time.
- Freeze the final report before publishing match completion. Include the
  winning event, retain earlier participants, and reset only for new matches.
- Send cached, credential-free reports to players and spectators only with
  completed-match snapshots; keep the core live netcode unchanged.
- Add a responsive results table/player cards to the congratulations popup,
  with correct initial focus, a scrollable report and an accessible close action.
- See UPDATE-v3.7.md and TESTING.md.

## 3.6.0 — flags, four named teams and audited scoring

- Paint flags/cards/labels behind all tanks and exclude the allied flag home cell
  and current flag position from CTF starting/respawn candidates.
- Remove Independent seat selection; keep global host-controlled Free-for-all.
  Migrate old zero-valued Teams presets and reject new explicit zero assignments.
- Host-editable four Unicode team names, propagated across room UI, objectives,
  scores, victory, sharing and presets, with plain-text rendering and validation.
- Default local setup: you and three Normal bots in FFA on 12×10.
- Correct FFA add-bot/local requests, exact-overlap local tank separation,
  objective final-tick time overshoot and post-completion score helper mutation.
- Cache static hull/tread artwork and label widths with strict entry limits.
  Keep Canvas2D; do not claim a WebGL renderer or a universal FPS improvement.
- See UPDATE-v3.6.md, PERFORMANCE-v3.6.md and current TESTING.md.

## 3.5.0 — chat, eight tanks, maps and performance

- Room-wide player/spectator chat with server-owned sender identity, rate limits,
  plain-text rendering, 60-message reconnect history and an in-game mobile panel.
- Expand every combat/score/input/roster path to eight tanks; keep 16 separate
  spectator places, four numbered teams and one secondary local keyboard player.
- Make 12×10 Large the default; add 14×12 Huge without overriding saved map choices.
- Optional saved FPS/frame-time overlay and lower-cost Performance graphics.
- Avoid redundant HUD mutations and roster copies; narrow wall queries and tank
  collision checks using static-maze indices, preserving narrow-phase behavior.
- Encode one authoritative snapshot per room broadcast rather than per viewer.
- Bound incoming JSON to 8 KiB to accommodate escaped-Unicode chat and eight-seat
  configuration requests; preserve action/frame limits, ownership and moderation.
- No new runtime dependencies. See UPDATE-v3.5.md, PERFORMANCE-v3.5.md and TESTING.md.

## 3.4.0 — combat clarity and objective sudden death

- Reserve both pilots' loadout/buff/cooldown geometry; stop pickup-triggered maze
  resizing and avoid redundant canvas backing-store reallocations.
- Add host-only friendlyFire rules, default off, shared and saved with presets.
  Correct self-hit handling in every seat, including bots; keep deliberate bot
  and missile targeting enemy-only. Laser shooter immunity remains unchanged.
- Add persistent Hide/Show sidebar control and viewport-focused fullscreen layout.
- Display a once-per-match congratulations modal to every player and spectator.
- Draw large, high-contrast foreground flags with team, carry and drop labels.
- Clamp negative snapshot elapsed time; show GO only for a countdown transition.
- On tied CTF/Hill clocks enter a final-life survival showdown with frozen points,
  no respawns, no late-entry extra lives and team-aware winner determination.
  Repeat simultaneous mutual destruction without choosing by seat ordering.
- Preserve core networking, spectator roles, controls, host tools and weapons.
- See TESTING.md for v3.4 verification and limits; older entries below are history.

---

## v3.1.0 — impact and local-player clarity


## v3.2.0

- P2 default Fire is Space; P1 F, single-local aliases retained. Device-local
  remapping with conflict detection, capture cancellation and default reset.
- Host-owned global Free-for-all rule; locked per-seat teams and backend validation.
- Rules dialog: three match modes, three map sizes, score/time/respawn limits,
  pickup intervals and enabled weapon set. Publish/reconnect retain server rules.
- Capture the Flag and King of the Hill with authoritative scoring, respawns,
  objective-driven bots, pickups, team protection and time-limit win/draw rules.
- Saved custom room presets (12) and five built-in setups. Remote guests and
  credentials excluded; online loading refuses to replace any remote controller.
- Independent missile-lock warnings and optional audio; both pilot cooldown
  status/progress, empty-ammo feedback, mobile ring, objective respawn countdown.
- Life epochs prevent interpolation/reconciliation across respawns. Late objective
  entrants inherit an existing team score and use the configured spawn delay.
- 250 Go race-tested cases (378 with subtests), 24 JavaScript networking tests,
  114 production socket checks and 258 browser assertions passed. See TESTING.md.

- Grenades detonate once on living-tank impact; five-second fuse, remote Fire trigger,
  wall ricochets, launch grace and team/shield protections remain.
- Primary Fire is F; Space aliases it only without a secondary local human. Fullscreen
  remains a button. Both keyboard Fire edges target actual controlled seat IDs.
- Explicit Player 2 callsign editors in room and in-match menu, saved separately;
  server ownership/member validation, readiness and round state preserved.
- Separate named P1/P2 ammo, weapon-charge, grenade-fuse and buff HUD panels.
- Homing turn rate 4.8 rad/s, 10-cell wider seeker, 0.06s lost-lock and 0.04s bounce
  delays. Missile speed and half-perimeter path budget are unchanged.
- Shared legend icon rendering, bouncing laser, room features and netcode retained.

## 3.0.0 — Unified rooms, local co-op, bots and teams

- Open directly into a local room, defaulting to a host against two Normal bots.
- One four-seat roster supports remote humans, one second local keyboard player, and per-bot difficulty.
- Host controls names, Team 1–4 / individual free-for-all, bot difficulty and roster membership.
- Team-aware protection, target selection and scoring; first side to five wins.
- Run shared-room bots authoritatively in Go with route planning, aiming, evasion and power-up use.
- Publish a local roster atomically to a new Go-backed room, preserving names, teams and difficulty.
- Preserve direct invites, arbitrary room names, URL updates, host kicking and reconnect safeguards.
- Independently authenticate, predict and reconcile the second keyboard pilot; preserve its input sequence across mazes.
- Tie dependent keyboard seats to their real controller through disconnect, reconnect, kicking and host handoff.
- Increase homing turn rate to 2.8 rad/s, broaden acquisition and shorten lock delays; retain ricochets and half-perimeter range.
- Add unified room, ownership, team, missile parity and mobile tests; retain the core netcode module unchanged.
- Verification: 191 Go tests with race detection, 22 JS networking tests, 82 live protocol checks,
  143 new browser assertions and the delayed-network two-controller regression passed.


## 2.8.0

- Replace font stand-ins with the same seven Canvas icons used by maze pickups.
- Homing missiles survive and reflect off walls and corners, including muzzle contact.
- Limit total flight to half the maze perimeter; debit barrel travel, turns, bounces and nudges.
- Slower steering, a forward seeker cone and lock/rebound cooldowns make close sideways dodges possible.
- Match Go authority, offline physics, AI threat forecasts and online projectile extrapolation.
- Add exact-range, cover/owner/shield, dodge, pixel-equality, and Go/JavaScript parity checks.
- Preserve bouncing lasers, remote grenades, room features, and player-movement smoothing.

## 2.7.0

- Laser wall/corner ricochets share a total range equal to the current maze's perimeter.
- One bounded beam event transmits every visible segment; owner immunity and shield rules remain unchanged.
- Five-second grenade fuse and owner-only early detonation on a fresh Fire press.
- Short press/release pairs survive tick coalescing; held presses never auto-detonate or repeat a throw.
- Detonation survives last-charge, weapon-change and equip-timer expiry; bots can use it against the player.
- Armed-grenade countdown and BOOM mobile button, using the existing controls.
- Remove the blank/random-room hint beside Join; retain the random room creation behaviour.
- New geometry, ownership, input-lifecycle, and real-socket mobile/browser checks.

## v2.6.0 — Custom rooms, faster pickups, and lasers

- Accept arbitrary single-line room text up to 128 Unicode code points, including
  spaces, punctuation and emoji, while preserving legacy six-character matching.
- Let Create Room use an optional typed name; named create/join preserves any
  existing host and uses the same atomic room-allocation rules.
- Update the address bar after a successful welcome with the encoded invite URL,
  using the same URL builder as Copy Invite and never exposing resume credentials.
- Start every round with two pickups; shorten spawning to a two-second initial
  wait and randomized 2–3.5-second intervals, with up to five uncollected pickups.
- Add a three-charge instant laser to Go online play and JavaScript offline play,
  with wall/first-target stopping, shields, bot immunity, and server-owned damage.
- Add magenta beam effects, icons, charge bars, sounds and non-bouncing aim guide.
- Tag visual events with their maze generation so old beams cannot leak into a
  new map. Preserve the existing movement/prediction module byte-for-byte.
- Fit arbitrary-length room names and host controls on compact phone layouts.
- Add room/laser Go tests, live production room-name checks and 67 browser checks.
  See TESTING.md for the actual test run and its limitations.

## v2.5.0 — Homing missiles, grenades and super speed

- Add three new randomly spawning pickups to online, solo and local play.
- Guided missiles acquire visible opponents with bounded turning and wall impact.
- Fused grenades roll/bounce, slow down, then deal wall-blocked area damage.
- Add an independent six-second speed buff with matched Go/client prediction,
  precise expiration, 1.65× movement and 1.25× steering.
- Keep bot-squad immunity and player-only targeting for all projectile types.
- Add missile/grenade-aware bot shooting and threat forecasts.
- Render rocket exhaust, grenade fuse rings, wall-clipped blast effects, boost
  streaks, special shot counts and concurrent status timers on desktop/mobile.
- Keep online projectile simulation, hit outcomes and boost rules on the server.
- Extend tests and fixture scenarios; copy test data into the Docker build stage.

## v2.4.0 — Join or create a room

- A tokenless join for a missing valid code creates that exact room and assigns
  its first pilot as host. Existing rooms still join normally without replacement.
- Room lookup, allocation, and host assignment are atomic under the hub mutex.
  Concurrent joins elect one host and enforce the four-player and server limits.
- Direct invitations also create missing rooms, including a bounded fresh-join
  fallback for explicit invites carrying a saved session from a deleted room.
  Background-only reconnects never resurrect missing rooms or reuse credentials.
- Add a `created` flag to welcome messages. Clarify the join screen's helper copy.
  Keep matched Join/Create colors and the existing mobile layout.
- Preserve host moderation, callsign editing, local modes, and v2.1 smoothing.
  `game.go`, `web/netcode.js`, and `web/style.css` are unchanged from v2.3.
- Add 14 top-level Go tests and 10 production WebSocket checks; expand browser
  room tests to cover join-or-create, host status, typed codes, stale invites,
  protected background resumes, and restricted browser storage.

## v2.3.0 — Host player controls

- Add host-only Kick buttons in the room roster and live-match menu.
- Confirm the selected callsign using a native modal; Cancel/Escape send no action.
- Authorize every kick on the Go server using live host identity, current room and
  a public seat-incarnation ID, preventing self-kicks and stale-slot removal.
- Remove connected or disconnected pilots, clear controls and owned projectiles,
  eliminate their tanks, notify remaining players and preserve other scores/readiness.
- Revoke the removed session and stop auto-reconnect/invite fallback, including
  recovery when the original removal notice is lost. Keep deliberate rejoin possible.
- Transfer controls with host handoff; fit host controls and actions on small phones.
- Preserve game simulation and movement smoothing modules unchanged from v2.2.
- Add 19 top-level Go tests, 10 production WebSocket checks and 46 browser assertions.

## v2.2.0 — Better room flow

- Add callsign editors in the online room and live-match menu; Save or Enter
  updates everyone without reconnecting, resetting readiness, or changing scores.
- Add socket-authorized `rename` / `renamed` messages, bounded name validation,
  acknowledgement feedback, device persistence, and input-preserving editor sync.
- Auto-join valid invite links using the saved name or PILOT, resuming the existing
  seat when possible; handle full/missing rooms and stale/copied session tokens.
- Match Join to Create Room using the same primary-button color and states.
- Fit the expanded room and match menus on portrait/landscape phone layouts.
- Keep the v2.1 smoothing module and Go gameplay simulation unchanged.
- Add 10 top-level Go tests (18 entries including subtests) and 47 browser checks.

## v2.1.0 — Smooth online movement

- Replay unacknowledged local input using sequence + server-applied held-input ticks.
- Match the Go movement step and keep visual correction offsets out of physics.
- Render sub-tick local movement and sample a continuous remote snapshot timeline.
- Adapt remote buffering to arrival jitter; bounded, wall-constrained extrapolation.
- Increase state snapshots from 20 Hz to 30 Hz while retaining 60 Hz server simulation.
- Coalesce pending noncritical snapshots, preserving reliable world/room messages.
- Catch up a bounded number of server ticks after short scheduler delays.
- Stop rebuilding scoreboard and ammo DOM on every network snapshot.
- Preserve solo squad AI, local duel, rooms, mobile input, and reconnection.
- Add 8 Go tests (including 4 movement-parity subtests), 16 JavaScript tests,
  and an ordered-delay browser benchmark with a test-only straight-line arena.

## 2.8.0

- Replace font stand-ins with the same seven Canvas icons used by maze pickups.
- Homing missiles survive and reflect off walls and corners, including muzzle contact.
- Limit total flight to half the maze perimeter; debit barrel travel, turns, bounces and nudges.
- Slower steering, a forward seeker cone and lock/rebound cooldowns make close sideways dodges possible.
- Match Go authority, offline physics, AI threat forecasts and online projectile extrapolation.
- Add exact-range, cover/owner/shield, dodge, pixel-equality, and Go/JavaScript parity checks.
- Preserve bouncing lasers, remote grenades, room features, and player-movement smoothing.

## 2.0.0 — Go-backed online rooms

- Added 2–4-player human PvP, room codes, invite links, ready checks, host start, and rematches.
- Added authoritative Go maze generation, movement, collision, projectiles, power-ups, round rules, and scoring.
- Added WebSocket snapshots, local movement prediction, remote interpolation, latency display, and a 20-second reconnect seat reservation.
- Added host transfer, late-join spectators, stale-input release, and explicit online menu behavior (matches continue).
- Preserved the v1.1 solo squad AI, bot-only friendly-fire immunity, and local two-player keyboard mode.
- Kept mobile portrait/landscape steering and firing, including simultaneous touch input; added a compact room lobby for short phone screens.
- Packaged embedded web assets, bounded standard-library WebSocket transport, configuration, deployment examples, and automated tests.

The prior single HTML file is replaced by a Go project with `web/index.html`, `web/style.css`, and `web/game.js`. The server embeds these files at build time. Online play requires a running backend; players connect with a browser.
