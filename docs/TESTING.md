# Testing leqra

Run from the repository root with Go 1.23+, Node.js, and Perl 5.34+.

With `cpanminus` installed, `./ci/lint.sh` and `./ci/web.sh` install their JavaScript and Perl dependencies automatically. Perl modules are kept in the ignored `.build/perl-<version>/` directory and reused on subsequent runs. Each installed Perl version gets its own directory; no shell configuration is needed. The lint script performs static checks without running the project tests or building the app.

For the individual commands below, install the JavaScript and Perl test dependencies first, using `cpanm`:

```sh
npm ci --ignore-scripts
NODE_PATH="$(npm root)" cpanm --installdeps .
```

```sh
go test -race -count=1 ./...
go vet ./...
go build -trimpath -o bin/leqra ./src
node --check src/web/assets/v*/game.js
node --test src/tests/*.test.cjs
prove -Itests/lib -v tests/*.t
```

The Perl suite exercises local startup and deployment with mocked builds, browser launches, SSH, transfers, and remote commands.

Keep generated reports and screenshots local. Older raw results are available in the repository history.

## Native CI checks

`./ci/ios.sh` runs the Swift package tests in Release mode and the iPhone simulator smoke tests. It starts the newest installed standard iOS simulator while the package builds, disables indexing, and reuses compiler outputs. Cached source timestamps are restored only when file contents match, so changed inputs still rebuild.

The iOS cache helper uses Swift's native macOS filesystem APIs to preserve nanosecond timestamps. It runs with the installed Swift toolchain and does not depend on Perl's optional `syscall` support.

`./ci/android.sh` runs the core and app unit tests, Android lint, and debug app/test builds. It reuses installed SDK packages and installs any missing build requirements. With an emulator running, `./ci/android-smoke.sh` runs the same ten instrumented checks used by Actions. The tests continue to execute even when compilation is cached.

## BOJI release checks

The browser job runs each scenario against its own loopback Go server, temporary database and test mailbox. After installing the locked Node dependencies and Playwright Chromium, run each command from the repository root.

```sh
./ci/with-native-fixture.sh node src/tests/boji_lobby_browser.cjs
./ci/with-native-fixture.sh node src/tests/round_records_browser.cjs
./ci/with-native-fixture.sh node src/tests/account_deletion_browser.cjs
./ci/with-native-fixture.sh node src/tests/agent_onboarding_browser.cjs
```

With uv available, exercise the public installer in a new harness. Verify profile updates, credential reuse after a restart and explicit readiness before the host starts live and CEL-driven matches.

```sh
./ci/with-native-fixture.sh uv run --script src/tests/agent_onboarding_mcp.py
```

For fixed-room capacity, run the following on the intended server class.

```sh
go test ./src -run '^$' -bench '^BenchmarkProductionRoomLoad$' -benchtime=600x -count=3
```

Each room has one connected simulated player, two built-in CEL pilots, a generated maze and the normal snapshot encoder. The benchmark reports the 95th and 99th percentile tick durations and the fraction exceeding the 60 Hz budget. Network writes, authentication, the public Infinity simulation and storage workloads need a separate staging exercise. In a live process, `/healthz` reports up to 600 recent steps for each simulation loop in `fixedRoomTicks` and `infinityTicks`. Compare those measurements during mixed traffic before setting `MAX_ROOMS`. The [production release guide](production-release.md) covers deployment, rollback and backup recovery.

For a tournament with uploaded scripts use the full eight-seat fixtures. Run each CPU limit separately on an idle staging host.

```sh
GOMAXPROCS=4 go test ./src -run '^$' -bench '^BenchmarkStrategyFullRoomTicks$' -benchtime=600x -count=3
```

The benchmark takes the duration of a complete Hub tick, including snapshot encoding and queueing. It reports actual decision costs, p99, the slowest frame and the number over 16.67 ms. The arithmetic and write workloads combine near-limit CEL execution with the full geometry budget. Both keep 224 projectiles per room and all seats alive. Compare actual participants, room count and CPU quota when choosing production capacity. The `functions` workload runs an uploaded typed function under the same computation and geometry limits. The `typed-decision` workload drives 32 uploaded seats and 32 ordinary bots across eight rooms. Each uploaded seat runs an authored numeric loop and 192 wall queries, then commits controls, memory and workspace through one typed entry. The `typed-weapons` workload uses the same room and seat counts. Each uploaded seat alternates long laser and cannon segments and spends all 192 query units each decision. The `typed-writes` workload combines 456 integer and float writes with movement probes per decision. The `snapshot` workload repeatedly reads tank and projectile fields in the typed interpreter and uses the full movement-query allowance. The benchmark checks that every scheduled decision completes across round resets. To compare the cost of composing the same four geometry calls in CEL and in a typed function on one CPU, run the precompiled two-wall fixture separately.

```sh
go test ./src -run '^$' -bench '^BenchmarkStrategyFunctionTrace$' -benchmem -benchtime=500ms -count=5 -cpu=1
```

## Browser checks for the current release

The maintained Playwright harnesses cover the quick tour, room regressions, touch and keyboard controls, and local and online play. The mobile checks use Pixel and iPhone browser profiles in Chromium and WebKit.
Node-based browser harnesses also require the `playwright` package.

```sh
npx playwright install chromium webkit
perl src/tests/intro_tour_browser.pl
```

Use a dedicated local database for online checks so test accounts and scores do
not enter your development data. Start the server in a separate terminal:

```sh
LEQRA_TEST_DIR="$(mktemp -d)"
LEQRA_DATA="$LEQRA_TEST_DIR/data.sqlite" LEQRA_ADMIN_ADDR=off go run ./src
```

Then run the online checks.

```sh
perl src/tests/infinity_browser.pl http://localhost:8080
perl src/tests/audit_browser.pl http://localhost:8080
perl src/tests/mobile_browser.pl http://localhost:8080
perl src/tests/mobile_browser.pl http://localhost:8080 --engine webkit
perl src/tests/mobile_layout_browser.pl http://localhost:8080
perl src/tests/mobile_layout_browser.pl http://localhost:8080 --engine webkit
perl src/tests/pwa_update_browser.pl --browser chromium --browser webkit
perl src/tests/typography_browser.pl http://localhost:8080 --browser chromium --browser webkit
node src/tests/web_room_chat_browser.cjs http://localhost:8080 --disposable /tmp/leqra-room-chat
node src/tests/grenade_hints_browser.cjs /tmp/leqra-touch-controls
LEQRA_BROWSER=webkit node src/tests/grenade_hints_browser.cjs /tmp/leqra-touch-controls-webkit
node src/tests/local_p2_layout_browser.cjs http://localhost:8080
node src/tests/local_p2_input_browser.cjs http://localhost:8080 --disposable
node src/tests/showcase_browser.cjs http://localhost:8080
node src/tests/power_help_browser.cjs http://localhost:8080
node src/tests/fire_aim_browser.cjs /tmp/leqra-fire-aim
```

The PWA harness starts disposable local servers and checks background installation of compatible builds, deferral of breaking updates during matches, saved room setup, coherent offline reloads, and legacy worker migration in both engines. Testing an installed iOS Home Screen app requires a physical device.

The Fire aiming harness starts its own disposable local server. It checks the first projectile's direction from an off-center press, immediate and continuous firing, independent turret aim while driving, crosshair movement, and release in portrait and landscape. It covers fixed mazes, wall firing, offline Infinity, and real online Infinity connections in Chromium and WebKit.

The typography harness checks the 10px minimum, full callsigns, and overflow in rooms, settings, fixed games, Infinity and pause menus, with one and two local pilots at desktop, phone and landscape sizes.

The chat harness sends messages in both directions from lobbies, fixed matches,
and Room Infinity in desktop, mobile, and simulated standalone PWA layouts.
Native iOS and Android apps intentionally omit chat. The touch-control harness
checks that the mobile loadout panel sits below the header and above the playfield,
a fully deflected joystick and firing ring stay clear of it, the target is centered,
control captions are absent, and instructions
remain in the sidebar/help.

The local P2 harnesses check phone/tablet layouts and touch plus external
keyboard/mouse routing in Chromium and WebKit. P1 keeps touch input while P2
receives both keyboard layouts and mouse input; fixed mazes share the arena and
Infinity has separate camera views. Physical accessories need a device check.

The showcase harness opens **Controls → Showcase** in Chromium and WebKit,
checks the frozen frame and full-screen sizing, and verifies Escape and
background/return exits without changing saved settings. The unit suite also
checks that the web, iOS, and Android scene data match, and that P1's laser leaves
the barrel forward, shows visible reflections, hits one destroyed tank and
clears every survivor. The destroyed tank keeps its callsign; Cannon trails
retain their frozen history. Desktop checks cover the
header, status bar, loadout and expanded leaderboard; the generator captures
this same in-game view.
Mobile checks include the gameplay header, controls and loadout, the denser
portrait scene with four loose pickups, all ten power-ups equipped on living
tanks, and rotation between portrait and landscape.
The power-help harness checks active-map timers and draft room-rule changes,
including Infinity's fixed power-up rules.

For live checks, run `go run ./src` and open the served page in separate browser contexts. Check a shared match and verify that the service worker can reload the app offline after installation.

## Historical harnesses

The other Perl browser and protocol scripts in `src/tests/`, including `browser_smoke.pl` and `protocol_smoke.pl`, are release-specific. Run them against their matching revision. Their assertions can cover retired behavior such as grenade self-damage. For historical scripts that request the opt-in Go fixture, start it from that revision.

```sh
LEQRA_BROWSER_FIXTURE=1 LEQRA_BROWSER_ADDR=127.0.0.1:18790 \
  go test -run '^TestBrowserFixture$' -timeout 30m ./src
```

[Historical verification reports](releases/)
