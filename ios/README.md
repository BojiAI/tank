# BOJI for iOS

A native Swift port for iPhone and iPad. SpriteKit draws the arena, UIKit handles touch and hardware-keyboard input, SwiftUI builds the mobile interface, and URLSession WebSockets connect to the existing Go server. No browser engine or JavaScript is embedded.

The interface follows the current mobile web game: the illustrated BOJI lobby, public room directory, round leaderboard, compact brand and arena bars, room settings and roster disclosures, high-contrast Play button, bottom ammunition and readiness panels, in-arena standings, portrait/landscape controls, and contextual pause menus. The tank, maze, pickup, guide, shield, Starman, and objective artwork is drawn with native vector paths and cached textures using the web renderer's geometry and palette.

## Run

1. Open `leqra.xcodeproj` in Xcode.
2. Select the **leqra** scheme and an iPhone or iPad simulator, then Run.
3. For an iPhone, select your signing team under **Signing & Capabilities**, enable Developer Mode on the phone, and Run. A free Personal Team works for development. Trust the developer profile on the phone if iOS requests it.

Requires an iOS SDK, iOS 16 or newer, and no third-party dependencies. The visible app name is **BOJI**. The bundle ID is `com.leqra`.

The app starts directly in the room. Public Infinity uses `https://leqra.com`; turn off **Public Infinity** to play locally. Expand **Room settings** to choose Infinity, Elimination, Capture the Flag, King of the Hill, or Survival. All five modes run locally in Swift. Expand **Players and bots** to add or remove local P2, set each local paint, or configure bot names, paint, difficulty, and teams. **Share room online** publishes the current local configuration through the existing Go server.

For local online development, run `PORT=18081 go run ./src` from the repository root. Select `http://localhost:18081` as the server in the simulator, or use the Mac's LAN address on an iPhone. The app permits local networking while keeping ordinary remote connections under App Transport Security.

## Rendering and controls

The standard SpriteKit view requests up to 120 FPS, bounded by the attached display. `CADisableMinimumFrameDurationOnPhone` enables higher refresh rates on supported iPhones. Controls provides a 60 FPS option and FPS/ping display. The pause menu's measured callback rate and requested/display-rate diagnostic help verify the actual device behavior. iOS can lower the rate for power, temperature, and accessibility settings; simulator timing cannot establish physical ProMotion performance.

Simulation stays at 60 Hz. Fractional native presentation smooths local play at the display rate. Online movement uses acknowledged-input replay and a bounded remote interpolation buffer; the server owns damage, pickups, respawns, and scores. Pausing clears controls. Online arenas continue, and Infinity holds a paused pilot's respawn. Backgrounding pauses the native client and releases held controls.

Drag the left stick to drive and aim; touch near the tank to aim in place without firing. Touching any part of Fire shoots immediately, and holding or dragging it keeps firing. Press off-center to aim the first shot in that direction; dragging around Fire's center keeps aiming the turret independently while driving. The crosshair follows the aim, and center presses keep the current heading. Release or cancel the touch to stop firing. A fresh press detonates the current grenade bank, and holding continues firing when ready. Hardware keyboards support WASD/arrow keys and Q/C/Space/Enter for Fire; mouse movement aims and clicking fires. With local P2 enabled, touch controls P1 and keyboard/mouse controls P2. The first connected gamepad controls P1 and the second controls P2. Connecting a peripheral does not add a player. Infinity shows independent cameras side by side in landscape and stacked in portrait; fixed modes share the whole maze. Each local pilot has a separate callsign, paint, ammunition, readiness, and buff display.

Native sound uses the browser's sine/triangle voices, exponential pitch and volume envelopes, layered pickup notes, and filtered explosion noise. Cached PCM feeds a bounded voice pool and shared browser-matched compressor/limiter; volume defaults to 50% and can be adjusted in Controls. Native sound honors the silent switch, mixes with other audio, and adds local haptic cues.

## Online rooms

Choose **创建公开房间** to host a game in the room directory or **分享联机房间** to invite players by link. Players can join a game from **房间大厅** or by room code. **回合排行榜** displays the wins, losses and draws of each human or Agent. **我的 Agent（网页版）** opens Agent management on the selected game server.

Open **Account** to request an email code. First-time players choose a callsign after verification. Each local seat signs in separately. The native client keeps sessions and signed local play grants in the device-only Keychain, scoped to the server's origin. A valid grant enables seven days of offline play. Sign out from Account to revoke the session, leave the game and remove the grant. The same email restores the account on another device.

The displayed version and `NetworkClient.supportedVersion` use the complete version from `src/main.go`, including its `v` prefix and any suffix (for example, `v5.8.1-dev`). The app bundle's release version uses only the numeric portion (`5.8.1`). Both are generated through `scripts/version.sh` on each relevant build. Xcode and `swift test` regenerate the core constant when that source changes. Xcode also generates the bundle's `Info.plist` in its build directory. `CURRENT_PROJECT_VERSION` is the separate iOS build counter.

The client checks `NetworkClient.protocolVersion` against `/api/build` and the room or Infinity handshake. Clients and servers with the same protocol can run different releases. If an older server omits its protocol, the client assumes epoch 1. Servers that enforced release equality still require matching releases. Increment the protocol version for breaking wire changes.

## Validate

Run from the repository root with Xcode selected (or set `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`).

```sh
# Swift unit tests and live protocol-2 gameplay against a fresh local database.
./ci/with-native-fixture.sh swift test --package-path ios

# Full iOS CI smoke, including the app and UI runner on an installed iPhone simulator.
./ci/ios.sh

# Compile the app and UI tests on a Mac without an installed simulator runtime.
xcodebuild -project ios/leqra.xcodeproj -scheme leqra \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath /tmp/leqra-ios-build CODE_SIGNING_ALLOWED=NO build-for-testing
```

The fixture requires Go and starts the production HTTP and WebSocket handlers on a random loopback port. A one-use test inbox supplies verification codes for disposable email addresses. The native live checks register real accounts, acquire signed offline grants, drive independent local seats, spectate, exercise room controls, and join private and public arenas. They also verify that paused queue requests leave the original room available for play. Append `--filter NativeRankedTests` to the Swift command to run that case alone. Running `swift test --package-path ios` without the fixture runs the offline unit suite.

The simulator smoke checks guest sign-in for local play and public room creation, verifies a fresh email account through the app, cold-launches the app with its saved grant and pauses and resumes fixed and Infinity battles. Two additional rendering fixtures check death labels and touch aiming in portrait and landscape. Screenshots remain in the XCTest result bundle. The shared Xcode scheme removes the UI test runner after testing and retains the game and its saved data.

Two opt-in HTTP tests for the retired callsign-generation and account-key endpoints use `LEQRA_TEST_LEGACY_CLAIMS_SERVER`. They require an isolated historical protocol-1 server. Socket fixtures that depended on importing callsign keys or releasing a P2 key have been superseded by the authenticated native regressions.

For renderer profiling, add `--native-performance-probe --probe-weapon cannon --probe-bullets 115 --probe-pan` under **Product → Scheme → Edit Scheme → Run → Arguments**. The opt-in synthetic scene prints frame-time percentiles, CPU stages, map raster/install timings, and allocation counters after a three-second warmup. Use `--probe-weapon laser`, `--probe-buffs shield,speed,ghost`, or `--probe-bounces` to exercise other rendering paths. Add `--probe-motion keyboard` or `--probe-motion touch` for Speed ×5 turns through the shared 60 Hz movement and presentation code, with velocity, acceleration, and jerk measurements. This motion fixture uses Ghost to isolate free movement from wall collisions. These scenes do not join online games or change ordinary gameplay. Remove the arguments to return to normal play; keep captured output outside the repository.

For the opt-in gameplay endurance UI test, set `TEST_RUNNER_LEQRA_ENDURANCE_MINUTES` to a duration and run `GameUITests/testGameplayEnduranceAcrossEveryMode`. It cycles all five modes, driving, shooting, portrait/landscape, pause, and app background recovery. For repeated public Infinity recovery, use `TEST_RUNNER_LEQRA_PUBLIC_ENDURANCE_MINUTES` with `GameUITests/testPublicInfinityRecoveryEndurance`. Run these simulator cases through `ci/with-native-fixture.sh` so they can verify fresh accounts via the test inbox. Screenshots remain XCTest attachments outside the repository.

The native bot tiers use compact pathfinding and difficulty tuning rather than the complete browser/Go Godlike forecasting strategy. The native UI uses iOS text entry, menus, sharing, and accessibility rather than browser-specific dialogs or fullscreen APIs.

Open **Controls → Showcase** to display the same frozen battle used by `gen-showcase.sh`, rendered by SpriteKit with the normal gameplay header, status bar, touch controls, and ammunition/readiness panel. Portrait uses its own denser composition around the player; rotation selects the matching authored scene. The displayed controls leave the frozen battle unchanged. Press Escape to leave, or switch away from the app and return. Touch gestures do not close it. Closing Showcase restores the previous menu and does not start or alter a game.

Controls combines the display, audio, account, and input settings. With a keyboard or mouse connected, expand **Binds** to find its settings. A connected keyboard exposes two editable key layouts, both assigned to P1 alone or P2 when paired. Bindings reject duplicate and reserved keys. Connected mouse controls have separate aim and fire switches. Reset Default Keys restores both keyboard layouts. Quick Tour lets you practice movement, firing, and scoring. Reset All Settings requires confirmation, exits the current game, and restores local room, server, display, audio, and control defaults while retaining platform accounts.

`testHardwareEscapeExitsShowcase` is opt-in with `TEST_RUNNER_LEQRA_HARDWARE_ESCAPE_UI=1`: this simulator runtime intercepts both named and literal Escape before UIKit. Ordinary UI tests verify key remapping, key-capture cancellation, and Showcase app-switch restoration. A DEBUG-only `--probe-hardware-escape` launch validates the physical Escape notification route without claiming a real keyboard event was delivered.
