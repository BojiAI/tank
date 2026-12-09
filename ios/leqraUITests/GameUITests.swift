import XCTest

/// CI runs account and combat smoke tests through ci/with-native-fixture.sh.
/// Physical-device online tests can supply LEQRA_TEST_SERVER with a LAN URL.
/// Screenshots are XCTest attachments, never repository artifacts.
final class GameUITests: XCTestCase {
    private let publicSessionTestNamespace = "ui-" + UUID().uuidString

    @MainActor
    func testOnlineMuzzleGhostWallsAndTouchTurning() async throws {
        try requireOnlineTestServer()
        guard ProcessInfo.processInfo.environment["LEQRA_MUZZLE_DEVICE_UI"] == "1" else {
            throw XCTSkip("Requires the isolated native muzzle device fixture.")
        }
        let hostCoordinated = ProcessInfo.processInfo.environment["LEQRA_MUZZLE_HOST_COORDINATED"] == "1"
        if !hostCoordinated { try await prepareRunnerLocalNetworkAccess(activate: false) }
        let base = try XCTUnwrap(URL(string: ProcessInfo.processInfo.environment["LEQRA_TEST_SERVER"]!))
        var currentStage: XCUIElement?
        var serial = 100_000
        func fixture(_ body: [String: Any]) async throws -> [String: Any] {
            if hostCoordinated {
                var command = body
                if body["read"] as? Bool != true {
                    serial += 1
                    command["serial"] = serial
                }
                print(
                    "MUZZLE_HOST " + String(
                        data: try JSONSerialization.data(withJSONObject: command, options: .sortedKeys),
                        encoding: .utf8)!)
                if body["read"] as? Bool == true { return [:] }
                let stage = try XCTUnwrap(currentStage)
                let marker = serial
                let applied = XCTNSPredicateExpectation(
                    predicate: NSPredicate { _, _ in
                        self.p2InputState(stage)["serial"] == Double(marker)
                    }, object: stage)
                XCTAssertEqual(XCTWaiter.wait(for: [applied], timeout: 15), .completed)
                let values = p2InputState(stage)
                print("MUZZLE VIEW SETUP \(values)")
                return ["x": values["x"] ?? 0, "wallX": (values["x"] ?? 0) + (body["gap"] as? Double ?? 0)]
            }
            var request = URLRequest(url: base.appendingPathComponent("_fixture/muzzle"))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            let (data, response) = try await URLSession.shared.data(for: request)
            XCTAssertEqual(
                (response as? HTTPURLResponse)?.statusCode, 200, String(data: data, encoding: .utf8) ?? "")
            return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        for infinity in [true, false] {
            let name = "MuzzleI" + UUID().uuidString.prefix(6)
            let app = launch(callsign: name, arguments: ["--probe-muzzle-device"])
            selectPublic(false, in: app)
            selectMode(infinity ? "infinity" : "elimination", in: app)
            let share = app.buttons["分享联机房间 ↗"]
            reveal(share, in: app)
            share.tap()
            XCTAssertTrue(app.staticTexts["roomCodeValue"].waitForExistence(timeout: 20))
            let code = app.staticTexts["roomCodeValue"].label
            play(in: app)
            let stage = arena(in: app)
            currentStage = stage
            for landscape in [false, true] {
                XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
                waitForOrientation(app, landscape: landscape)
                let cases =
                    [("", false, 22.0), ("", true, 1.0), ("", true, 22.0)]
                    + ["", "rapid", "scatter", "homing", "grenade", "laser", "cannon"].map { ($0, true, 8.0) }
                for (weapon, ghost, gap) in cases {
                    let setup = try await fixture([
                        "name": name, "code": code, "infinity": infinity, "weapon": weapon, "ghost": ghost,
                        "gap": gap,
                    ])
                    let x = try XCTUnwrap(setup["x"] as? Double)
                    let wall = try XCTUnwrap(setup["wallX"] as? Double)
                    let positioned = XCTNSPredicateExpectation(
                        predicate: NSPredicate { _, _ in
                            let values = self.p2InputState(stage)
                            return abs((values["x"] ?? -999) - x) < 1 && values["connected"] == 1
                                && values["online"] == 1 && ((values["ghost"] ?? 0) > 0) == ghost
                        }, object: stage)
                    let positionedResult = await XCTWaiter.fulfillment(of: [positioned], timeout: 10)
                    XCTAssertEqual(
                        positionedResult, .completed,
                        "Expected x=\(x), ghost=\(ghost); got \(p2InputState(stage))")
                    let view = p2InputState(stage)
                    XCTAssertLessThanOrEqual(
                        view["tip"] ?? 99, gap + 0.1, "Ghost barrel protrudes through wall")
                    let point = app.coordinate(withNormalizedOffset: .zero).withOffset(
                        CGVector(
                            dx: stage.frame.minX + (view["fireX"] ?? 0),
                            dy: stage.frame.maxY - (view["fireY"] ?? 0)))
                    point.press(forDuration: 0.12)
                    if hostCoordinated {
                        _ = try await fixture([
                            "name": name, "code": code, "infinity": infinity, "read": true, "check": "fire",
                            "weapon": weapon,
                        ])
                    } else {
                        var result: [String: Any] = [:]
                        for _ in 0..<20 {
                            result = try await fixture([
                                "name": name, "code": code, "infinity": infinity, "read": true,
                            ])
                            if (result["shots"] as? Int ?? 0) > 0 { break }
                            try await Task.sleep(nanoseconds: 50_000_000)
                        }
                        XCTAssertGreaterThan(
                            result["shots"] as? Int ?? 0, 0, "Real online Fire did not reach the server")
                        if weapon != "cannon" {
                            for bullet in result["bullets"] as? [[String: Any]] ?? [] {
                                XCTAssertLessThanOrEqual(
                                    bullet["x"] as? Double ?? 99999, wall + 0.1, "Shot crossed a wall")
                                XCTAssertGreaterThan(bullet["bounces"] as? Int ?? 0, 0)
                            }
                        }
                    }
                    print(
                        "MUZZLE DEVICE PASS infinity=\(infinity) landscape=\(landscape) weapon=\(weapon) ghost=\(ghost) gap=\(gap)"
                    )
                    if weapon.isEmpty && gap == 1 || weapon == "cannon" {
                        capture(
                            app,
                            name:
                                "Online muzzle \(infinity ? "Infinity" : "fixed") \(landscape ? "landscape" : "portrait") \(weapon.isEmpty ? "Ghost" : weapon)"
                        )
                    }
                }
                _ = try await fixture([
                    "name": name, "code": code, "infinity": infinity, "weapon": "", "ghost": false, "gap": 22,
                ])
                try await Task.sleep(nanoseconds: 200_000_000)
                let view = p2InputState(stage)
                let origin = app.coordinate(withNormalizedOffset: .zero)
                let stick = origin.withOffset(
                    CGVector(
                        dx: stage.frame.minX + (view["stickX"] ?? 0),
                        dy: stage.frame.maxY - (view["stickY"] ?? 0)))
                stick.press(
                    forDuration: 0.05, thenDragTo: stick.withOffset(CGVector(dx: 0, dy: -45)),
                    withVelocity: .slow, thenHoldForDuration: 0.35)
                let turned = try await fixture([
                    "name": name, "code": code, "infinity": infinity, "read": true, "check": "turn",
                ])
                if !hostCoordinated {
                    XCTAssertGreaterThan(
                        abs(turned["angle"] as? Double ?? 0), 0.5,
                        "Real online touch turn did not reach the server")
                    XCTAssertEqual((turned["input"] as? [String: Any])?["touchAim"] as? Bool, true)
                }
            }
            app.terminate()
        }
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        addUIInterruptionMonitor(withDescription: "Local development server permission") { alert in
            guard
                alert.label.localizedCaseInsensitiveContains("local network")
                    || alert.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'local network'"))
                        .count > 0,
                alert.buttons["Allow"].exists
            else { return false }
            alert.buttons["Allow"].tap()
            return true
        }
    }

    @MainActor
    func testDeathNoticeMatchesTankLabelsInPortraitAndLandscape() {
        for fixed in [false, true] {
            XCUIDevice.shared.orientation = .portrait
            let app = XCUIApplication()
            app.launchArguments = [
                "--probe-direct-aim", "--probe-death-notice", "--public-session-test-namespace",
                "death-notice-" + UUID().uuidString,
            ]
            if fixed { app.launchArguments.append("--probe-fixed") }
            app.launch()
            XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 15))
            for landscape in [false, true] {
                XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
                waitForOrientation(app, landscape: landscape)
                let stage = arena(in: app)
                let rendered = XCTNSPredicateExpectation(
                    predicate: NSPredicate { _, _ in
                        let values = self.p2InputState(stage)
                        return values["noticeCount"] == 1 && (values["nameFont"] ?? 0) >= 10
                            && abs((values["noticeFont"] ?? 0) - (values["nameFont"] ?? -1)) < 0.01
                    }, object: stage)
                XCTAssertEqual(XCTWaiter.wait(for: [rendered], timeout: 10), .completed)
                let values = p2InputState(stage)
                XCTAssertLessThanOrEqual(values["noticeWidth"] ?? .infinity, values["viewportWidth"] ?? 0)
                XCTAssertGreaterThan(
                    values["noticeHeight"] ?? 0, (values["noticeFont"] ?? 0) * 2,
                    "Long killer names wrap instead of shrinking")
                capture(
                    app,
                    name: "Death notice " + (fixed ? "fixed " : "Infinity ")
                        + (landscape ? "landscape" : "portrait"))
            }
            app.terminate()
        }
    }

    @MainActor
    func testPublicInfinityHidesUnusedRoomRules() {
        let app = launch()
        selectPublic(true, in: app)
        let settings = app.buttons["房间设置"]
        reveal(settings, in: app)
        settings.tap()
        XCTAssertTrue(app.staticTexts["publicInfinityRulesNotice"].exists)
        XCTAssertFalse(app.buttons["mode_elimination"].exists)
        XCTAssertFalse(app.buttons["规则"].exists)
        XCTAssertFalse(app.buttons["预设"].exists)
        selectPublic(false, in: app)
        XCTAssertFalse(app.staticTexts["publicInfinityRulesNotice"].exists)
        XCTAssertTrue(app.buttons["mode_elimination"].exists)
        XCTAssertTrue(app.buttons["规则"].exists)
        app.terminate()
    }

    @MainActor
    func testControlsSwitchesFitPortraitAndLandscape() {
        let app = launch(arguments: ["--probe-touch-only-controls"])
        let sidebar = app.buttons["打开侧栏"]
        let controls = app.buttons.matching(NSPredicate(format: "label == 'Controls'")).firstMatch
        XCTAssertTrue(sidebar.waitForExistence(timeout: 5))
        XCTAssertEqual(sidebar.frame.midY, controls.frame.midY, accuracy: 1)
        XCTAssertLessThan(sidebar.frame.maxX, controls.frame.maxX)
        sidebar.tap()
        XCTAssertEqual(app.staticTexts["manualGamepadHint"].label, "Connect a game controller to play.")
        app.buttons["关闭 侧栏"].tap()
        controls.tap()
        XCTAssertFalse(app.staticTexts["manualGamepadHint"].exists)
        let gameController = app.switches["settingGamepadSupport"]
        XCTAssertEqual(gameController.label, "Game controller support")
        XCTAssertEqual(gameController.value as? String, "1")
        for landscape in [false, true] {
            XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
            waitForOrientation(app, landscape: landscape)
            XCTAssertFalse(app.buttons["按键绑定"].exists)
            XCTAssertFalse(app.buttons["bind0_forward"].exists)
            XCTAssertFalse(app.buttons["resetBindings"].exists)
            XCTAssertFalse(app.switches["settingMouseAim"].exists)
            XCTAssertFalse(app.switches["settingMouseFire"].exists)
            XCTAssertFalse(
                app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Keyboard defaults'"))
                    .firstMatch.exists)
            XCTAssertTrue(app.buttons["quickTour"].exists)
            XCTAssertTrue(app.buttons["openShowcase"].exists)
            XCTAssertEqual(app.buttons["settingsAccount"].label, "ACCOUNT KEY")
            XCTAssertFalse(app.buttons["settingsLocalAccount"].exists)
            for identifier in [
                "settingHighFrameRate", "settingShowFPS", "settingGamepadSupport", "settingSound",
            ] {
                let toggle = app.switches[identifier]
                reveal(toggle, in: app)
                let panel = app.scrollViews["modalScroll"].frame
                XCTAssertGreaterThanOrEqual(toggle.frame.minX, panel.minX)
                XCTAssertLessThanOrEqual(toggle.frame.maxX, panel.maxX - 8)
                XCTAssertGreaterThanOrEqual(toggle.frame.width, 50)
                let previous = toggle.value as? String
                toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                XCTAssertNotEqual(toggle.value as? String, previous)
            }
            let version = app.staticTexts["settingsVersion"]
            reveal(version, in: app)
            XCTAssertTrue(app.scrollViews["modalScroll"].frame.contains(version.frame))
            XCTAssertTrue(version.label.hasPrefix("BOJI v"))
            XCTAssertFalse(version.label.contains("(server"))
            XCTAssertGreaterThan(version.frame.minY, app.buttons["返回"].frame.minY)
            capture(app, name: "Controls switches \(landscape ? "landscape" : "portrait")")
        }
        app.terminate()
    }

    @MainActor
    func testSettingsShowConnectedServerVersion() async throws {
        try requireOnlineTestServer()
        let address = ProcessInfo.processInfo.environment["LEQRA_TEST_SERVER"] ?? "http://127.0.0.1:18081"
        let base = try XCTUnwrap(URL(string: address))
        let (data, _) = try await URLSession.shared.data(from: base.appendingPathComponent("api/build"))
        let build = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        let serverVersion = try XCTUnwrap(build?["version"] as? String)
        let app = launch(callsign: "VersionI" + UUID().uuidString.prefix(8))
        selectPublic(false, in: app)
        let share = app.buttons["分享联机房间 ↗"]
        reveal(share, in: app)
        share.tap()
        XCTAssertTrue(app.staticTexts["roomCodeValue"].waitForExistence(timeout: 20))
        app.buttons.matching(NSPredicate(format: "label == 'Controls'")).firstMatch.tap()
        let version = app.staticTexts["settingsVersion"]
        reveal(version, in: app)
        XCTAssertTrue(version.label.hasPrefix("BOJI v"))
        XCTAssertTrue(version.label.hasSuffix(" (server \(serverVersion))"))
        XCTAssertTrue(app.scrollViews["modalScroll"].frame.contains(version.frame))
        capture(app, name: "Settings connected server version")
        app.terminate()
    }

    @MainActor
    func testShowcaseBackgroundReturnRestoresControls() async throws {
        let app = launch()
        let name = app.textFields["callsignField"].value as? String
        app.buttons.matching(NSPredicate(format: "label == 'Controls'")).firstMatch.tap()
        let open = app.buttons["openShowcase"]
        for _ in 0..<12 where !app.scrollViews["modalScroll"].frame.contains(open.frame) {
            app.scrollViews["modalScroll"].swipeUp()
        }
        open.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let stage = app.descendants(matching: .any)["showcaseStage"].firstMatch
        XCTAssertTrue(stage.waitForExistence(timeout: 10))
        capture(app, name: "Showcase before app switch")
        XCUIDevice.shared.press(.home)
        try await Task.sleep(nanoseconds: 700_000_000)
        app.activate()
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: stage)
        XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 10), .completed)
        XCTAssertTrue(app.buttons["关闭 操作设置"].exists)
        app.buttons["关闭 操作设置"].tap()
        XCTAssertEqual(app.textFields["callsignField"].value as? String, name)
        app.terminate()
    }

    @MainActor
    func testHardwareEscapeNotificationClosesBothOverlays() {
        let app = launch(arguments: ["--probe-hardware-controls", "--probe-hardware-escape"])
        app.buttons.matching(NSPredicate(format: "label == 'Controls'")).firstMatch.tap()
        let binds = app.buttons["按键绑定"]
        reveal(binds, in: app)
        binds.tap()
        let bind = app.buttons["bind0_forward"]
        reveal(bind, in: app)
        bind.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.staticTexts["按下一个按键"].waitForExistence(timeout: 5))
        let captureGone = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"), object: app.staticTexts["按下一个按键"])
        XCTAssertEqual(XCTWaiter.wait(for: [captureGone], timeout: 5), .completed)
        let open = app.buttons["openShowcase"]
        reveal(open, in: app)
        open.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let stage = app.descendants(matching: .any)["showcaseStage"].firstMatch
        XCTAssertTrue(stage.waitForExistence(timeout: 5))
        let showcaseGone = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"), object: stage)
        XCTAssertEqual(XCTWaiter.wait(for: [showcaseGone], timeout: 5), .completed)
        XCTAssertTrue(app.buttons["关闭 操作设置"].exists)
        app.terminate()
    }

    @MainActor
    func testHardwareEscapeExitsShowcase() throws {
        guard ProcessInfo.processInfo.environment["LEQRA_HARDWARE_ESCAPE_UI"] == "1" else {
            throw XCTSkip(
                "Requires a hardware route that delivers Escape; this simulator intercepts named and literal Escape before UIKit."
            )
        }
        let app = launch()
        app.buttons.matching(NSPredicate(format: "label == 'Controls'")).firstMatch.tap()
        let open = app.buttons["openShowcase"]
        reveal(open, in: app)
        open.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let stage = app.descendants(matching: .any)["showcaseStage"].firstMatch
        XCTAssertTrue(stage.waitForExistence(timeout: 5))
        hardwareKey(XCUIKeyboardKey.escape.rawValue, in: app)
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: stage)
        XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 5), .completed)
        app.terminate()
    }

    @MainActor
    func testStatusPlacementPreservesPhoneRowsAndUsesTabletHeader() {
        func assertPlacement(_ app: XCUIApplication, content: String) {
            let body = app.descendants(matching: .any)[content].firstMatch
            let status = app.descendants(matching: .any)["arenaStatusBar"].firstMatch
            let header = app.descendants(matching: .any)["gameHeader"].firstMatch
            XCTAssertTrue(body.waitForExistence(timeout: 5))
            XCTAssertTrue(status.waitForExistence(timeout: 5))
            XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "arenaStatusBar").count, 1)
            if UIDevice.current.userInterfaceIdiom == .pad {
                XCTAssertLessThanOrEqual(header.frame.maxY, body.frame.minY + 1)
                XCTAssertTrue(header.frame.contains(status.frame))
            } else {
                XCTAssertLessThanOrEqual(header.frame.maxY, status.frame.minY + 1)
                XCTAssertLessThanOrEqual(status.frame.maxY, body.frame.minY + 1)
            }
        }
        let ready = launch()
        for landscape in [false, true] {
            XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
            waitForOrientation(ready, landscape: landscape)
            assertPlacement(ready, content: "readyRoomScroll")
        }
        ready.terminate()
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments =
                [
                    "-serverURL", "http://127.0.0.1:1", "--public-session-test-namespace",
                    "footer-" + UUID().uuidString, "--reset-public-session-test-store",
                    "--skip-public-session-restore", "--probe-direct-aim",
                ] + (fixed ? ["--probe-fixed"] : [])
            app.launch()
            XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 10))
            for landscape in [false, true] {
                XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
                waitForOrientation(app, landscape: landscape)
                assertPlacement(app, content: "arenaStage")
            }
            app.terminate()
        }
    }

    @MainActor
    func testShowcaseRendersAndRestoresOnAppReturn() async throws {
        let app = launch(callsign: "SCENE " + UUID().uuidString.prefix(8), arguments: [])
        let originalName = app.textFields["callsignField"].value as? String
        app.buttons.matching(NSPredicate(format: "label == 'Controls'")).firstMatch.tap()
        let open = app.buttons["openShowcase"]
        for _ in 0..<12 where !app.scrollViews["modalScroll"].frame.contains(open.frame) {
            app.scrollViews["modalScroll"].swipeUp()
        }
        print("Showcase before tap: " + open.debugDescription)
        open.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let stage = app.descendants(matching: .any)["showcaseStage"].firstMatch
        XCTAssertTrue(stage.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["关闭 操作设置"].isHittable)
        let header = app.staticTexts["showcaseBrand"]
        let status = app.staticTexts["showcaseTitle"]
        let loadout = app.staticTexts["pilotIdentity"]
        XCTAssertTrue(header.exists)
        XCTAssertTrue(status.exists)
        XCTAssertTrue(loadout.exists)
        XCTAssertLessThanOrEqual(header.frame.maxY, stage.frame.minY)
        XCTAssertGreaterThanOrEqual(loadout.frame.minY, stage.frame.maxY)
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCTAssertLessThanOrEqual(status.frame.maxY, stage.frame.minY)
            XCTAssertEqual(status.frame.midY, header.frame.midY, accuracy: 2)
        } else {
            XCTAssertLessThanOrEqual(status.frame.maxY, stage.frame.minY)
        }
        XCTAssertEqual(app.staticTexts["pilotIdentity"].label, "aqsnow (P1)")
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'LASER'")).firstMatch.exists)
        try await Task.sleep(nanoseconds: 300_000_000)
        let pixelsBefore = stage.screenshot().image.cgImage?.dataProvider?.data
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let stick = origin.withOffset(CGVector(dx: stage.frame.minX + 84, dy: stage.frame.maxY - 63))
        stick.press(
            forDuration: 0.05, thenDragTo: stick.withOffset(CGVector(dx: 25, dy: -25)), withVelocity: .slow,
            thenHoldForDuration: 0.2)
        origin.withOffset(CGVector(dx: stage.frame.maxX - 63.5, dy: stage.frame.maxY - 63)).press(
            forDuration: 0.2)
        XCTAssertEqual(
            pixelsBefore as Data?, stage.screenshot().image.cgImage?.dataProvider?.data as Data?,
            "The displayed gameplay controls must leave the frozen scene unchanged.")
        capture(app, name: "Showcase portrait with gameplay chrome")
        XCTAssertTrue(stage.exists, "Touch gestures must not dismiss Showcase.")
        XCUIDevice.shared.orientation = .landscapeLeft
        waitForOrientation(app, landscape: true)
        XCTAssertTrue(header.exists)
        XCTAssertTrue(loadout.exists)
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCTAssertLessThanOrEqual(status.frame.maxY, stage.frame.minY)
            XCTAssertEqual(status.frame.midY, header.frame.midY, accuracy: 2)
        } else {
            XCTAssertLessThanOrEqual(status.frame.maxY, stage.frame.minY)
        }
        capture(app, name: "Showcase landscape with gameplay chrome")
        XCUIDevice.shared.press(.home)
        try await Task.sleep(nanoseconds: 700_000_000)
        app.activate()
        XCTAssertTrue(app.buttons["关闭 操作设置"].waitForExistence(timeout: 10))
        let returned = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"), object: stage)
        XCTAssertEqual(XCTWaiter.wait(for: [returned], timeout: 5), .completed)
        app.buttons["关闭 操作设置"].tap()
        XCTAssertEqual(app.textFields["callsignField"].value as? String, originalName)
        XCTAssertEqual(app.alerts.count, 0)
        app.terminate()
    }

    @MainActor
    func testLocalP2ManualSetupEveryModeAndSplitLayouts() async throws {
        let app = try await launchPilot(
            callsign: "FIRST " + UUID().uuidString.prefix(8),
            arguments: ["--probe-local-p2-input", "-localCallsign", "MWMWMWMWMWMWMWMW"])
        selectPublic(false, in: app)
        openPlayers(in: app)
        let add = app.buttons["addLocalP2"]
        reveal(add, in: app)
        add.tap()
        let name = "WING " + UUID().uuidString.prefix(6)
        try await signIn(name: name, seat: 1, in: app)
        let removal = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '"))
        while removal.count > 0 {
            let button = removal.firstMatch
            reveal(button, in: app)
            button.tap()
        }
        for mode in ["infinity", "elimination", "ctf", "koth", "survival"] {
            selectMode(mode, in: app)
            play(in: app)
            let p2 = app.staticTexts["pilotIdentityP2"]
            XCTAssertTrue(p2.waitForExistence(timeout: 10))
            XCTAssertEqual(p2.label, name + " (P2)")
            XCTAssertTrue(app.descendants(matching: .any)["pilotAmmoP2"].firstMatch.exists)
            if mode == "infinity" {
                let stage = arena(in: app)
                let before = p2InputState(stage)
                for _ in 0..<8 { hardwareKey("a", in: app) }
                try await Task.sleep(nanoseconds: 200_000_000)
                let after = p2InputState(stage)
                XCTAssertNotEqual(before["p2a"], after["p2a"], "Hardware keyboard must rotate P2.")
                XCTAssertEqual(
                    before["p1a"]!, after["p1a"]!, accuracy: 0.001,
                    "Hardware keyboard must not rotate touch P1.")
                exerciseControls(in: app)
                let touched = p2InputState(stage)
                XCTAssertEqual(after["p2a"]!, touched["p2a"]!, accuracy: 0.001, "Touch must not steer P2.")
            } else {
                exerciseControls(in: app, fixedPortrait: true)
            }
            for landscape in [false, true] {
                XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
                waitForOrientation(app, landscape: landscape)
                XCTAssertTrue(p2.exists)
                assertStatusAboveArena(in: app)
                XCTAssertTrue(app.staticTexts["pilotIdentity"].exists)
                XCTAssertTrue(app.frame.contains(p2.frame))
                if mode == "infinity" {
                    let first = app.descendants(matching: .any)["arenaStage"].firstMatch
                    let second = app.descendants(matching: .any)["secondaryArenaStage"].firstMatch
                    XCTAssertTrue(second.exists)
                    if landscape {
                        XCTAssertLessThan(first.frame.midX, second.frame.midX)
                    } else {
                        XCTAssertLessThan(first.frame.midY, second.frame.midY)
                    }
                }
                capture(app, name: "P2 \(mode) \(landscape ? "landscape" : "portrait")")
            }
            leaveGame(in: app)
        }
        openPlayers(in: app)
        let remove = app.buttons["removeLocalP2"]
        reveal(remove, in: app)
        remove.tap()
        XCTAssertTrue(app.buttons["addLocalP2"].exists)
        XCTAssertFalse(app.textFields["localCallsignField"].exists)
        app.terminate()
    }

    @MainActor
    func testOnlineP2PublicAndPrivateInputsRemainIndependent() async throws {
        try requireOnlineTestServer()
        let app = try await launchPilot(
            callsign: "DUO " + UUID().uuidString.prefix(8), arguments: ["--probe-local-p2-input"])
        openPlayers(in: app)
        let add = app.buttons["addLocalP2"]
        reveal(add, in: app)
        add.tap()
        let name = "WING " + UUID().uuidString.prefix(6)
        try await signIn(name: name, seat: 1, in: app)
        selectPublic(true, in: app)
        play(in: app)
        XCTAssertTrue(app.staticTexts["pilotIdentityP2"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["pilotIdentityP2"].label, name + " (P2)")
        let before = p2InputState(arena(in: app))
        for _ in 0..<8 { hardwareKey("a", in: app) }
        try await Task.sleep(nanoseconds: 600_000_000)
        let after = p2InputState(arena(in: app))
        XCTAssertNotEqual(before["p2a"], after["p2a"])
        if before["p1life"] == after["p1life"] {
            XCTAssertEqual(before["p1a"]!, after["p1a"]!, accuracy: 0.01)
        }
        capture(app, name: "Public Infinity P2 hardware input")
        leaveGame(in: app)
        selectPublic(false, in: app)
        selectMode("elimination", in: app)
        openPlayers(in: app)
        let removal = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '"))
        while removal.count > 0 {
            let button = removal.firstMatch
            reveal(button, in: app)
            button.tap()
        }
        let share = app.buttons["分享联机房间 ↗"]
        reveal(share, in: app)
        share.tap()
        XCTAssertTrue(app.staticTexts["roomCodeValue"].waitForExistence(timeout: 15))
        play(in: app)
        XCTAssertTrue(app.staticTexts["pilotIdentityP2"].waitForExistence(timeout: 10))
        capture(app, name: "Private match P2 independent account")
        try await Task.sleep(nanoseconds: 3_200_000_000)
        let fixedBefore = p2InputState(arena(in: app))
        for _ in 0..<5 { hardwareKey("a", in: app) }
        hardwareKey("q", in: app)
        try await Task.sleep(nanoseconds: 300_000_000)
        let fixedAfter = p2InputState(arena(in: app))
        XCTAssertNotEqual(fixedBefore["p2a"], fixedAfter["p2a"])
        if fixedBefore["p1life"] == fixedAfter["p1life"] {
            XCTAssertEqual(fixedBefore["p1a"]!, fixedAfter["p1a"]!, accuracy: 0.01)
        }
        exerciseControls(in: app, fixedPortrait: true)
        pause(in: app)
        let room = app.buttons["Return to room"]
        reveal(room, in: app)
        room.tap()
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 10))
        openPlayers(in: app)
        let addBot = app.buttons["Add bot"]
        reveal(addBot, in: app)
        addBot.tap()
        let menu = app.buttons["pilotMenu_0"]
        reveal(menu, in: app)
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        app.buttons["观战"].tap()
        try await Task.sleep(nanoseconds: 500_000_000)
        let startWatched = app.buttons["playRoom"]
        reveal(startWatched, in: app)
        startWatched.tap()
        XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["pilotIdentityP2"].waitForExistence(timeout: 10))
        try await Task.sleep(nanoseconds: 3_200_000_000)
        let watcherStage = arena(in: app)
        let roundLabel = app.staticTexts.matching(NSPredicate(format: "label MATCHES 'ROUND [0-9]+'"))
            .firstMatch
        XCTAssertTrue(roundLabel.waitForExistence(timeout: 5))
        var watcherBefore = p2InputState(watcherStage)
        var watcherAfter = watcherBefore
        var turned = false
        // A bot can kill P2 between a batch of keys and the final snapshot,
        // resetting the new round's angle to the same value as the old one.
        // Require an observed turn from one key while P2 stays alive in one round.
        for attempt in 0..<12 {
            let roundBefore = roundLabel.label
            watcherBefore = p2InputState(watcherStage)
            hardwareKey("a", in: app)
            watcherAfter = p2InputState(watcherStage)
            let roundAfter = roundLabel.label
            print(
                "Private P1 spectator input attempt \(attempt): \(roundBefore) -> \(roundAfter), before=\(watcherBefore), after=\(watcherAfter)"
            )
            if let beforeAngle = watcherBefore["p2a"], let afterAngle = watcherAfter["p2a"],
                watcherBefore["p2hp", default: 0] > 0, watcherAfter["p2hp", default: 0] > 0,
                watcherBefore["p2life"] == watcherAfter["p2life"], roundBefore == roundAfter,
                beforeAngle != afterAngle
            {
                turned = true
                break
            }
        }
        capture(app, name: "Private P1 spectator and active P2")
        XCTAssertTrue(
            turned,
            "P2 must turn while alive when P1 watches a fixed match. before=\(watcherBefore), after=\(watcherAfter)"
        )
        XCTAssertEqual(app.alerts.count, 0)
        leaveGame(in: app)
        app.terminate()
    }

    @MainActor
    func testHardwareBindingsMouseTogglesAndQuickTour() {
        let app = launch(arguments: ["--probe-hardware-controls"])
        app.buttons.matching(NSPredicate(format: "label == 'Controls'")).firstMatch.tap()
        let binds = app.buttons["按键绑定"]
        reveal(binds, in: app)
        XCTAssertEqual(binds.value as? String, "Collapsed")
        let binding = app.buttons["bind0_forward"]
        XCTAssertFalse(binding.exists)
        XCTAssertFalse(app.switches["settingMouseAim"].exists)
        binds.tap()
        XCTAssertEqual(binds.value as? String, "Expanded")
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Keyboard defaults'")).firstMatch
                .exists)
        reveal(binding, in: app)
        binding.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.staticTexts["按下一个按键"].waitForExistence(timeout: 5))
        hardwareKey("a", in: app)
        XCTAssertTrue(app.staticTexts["bindingError"].waitForExistence(timeout: 5))
        hardwareKey("i", in: app)
        XCTAssertTrue(binding.waitForExistence(timeout: 5))
        XCTAssertEqual(binding.label, "I")
        let other = app.buttons["bind1_forward"]
        reveal(other, in: app)
        other.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        hardwareKey("i", in: app)
        XCTAssertTrue(app.staticTexts["bindingError"].waitForExistence(timeout: 5))
        if ProcessInfo.processInfo.environment["LEQRA_HARDWARE_ESCAPE_UI"] == "1" {
            hardwareKey(XCUIKeyboardKey.escape.rawValue, in: app)
        } else {
            app.buttons["取消"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        let captureGone = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"), object: app.staticTexts["按下一个按键"])
        XCTAssertEqual(XCTWaiter.wait(for: [captureGone], timeout: 5), .completed)
        XCTAssertTrue(other.waitForExistence(timeout: 5))
        for name in ["settingMouseAim", "settingMouseFire"] {
            let toggle = app.switches[name]
            reveal(toggle, in: app)
            let before = toggle.value as? String
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            XCTAssertNotEqual(toggle.value as? String, before)
            XCTAssertLessThanOrEqual(toggle.frame.maxX, app.scrollViews["modalScroll"].frame.maxX)
        }
        let reset = app.buttons["resetBindings"]
        reveal(reset, in: app)
        reset.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertEqual(binding.label, "W")
        reveal(binds, in: app)
        binds.tap()
        XCTAssertEqual(binds.value as? String, "Collapsed")
        XCTAssertFalse(binding.exists)
        XCTAssertFalse(app.switches["settingMouseAim"].exists)
        let tour = app.buttons["quickTour"]
        reveal(tour, in: app)
        let actions = app.scrollViews["modalScroll"].buttons.allElementsBoundByIndex.map(\.identifier)
        XCTAssertEqual(
            Array(actions.drop(while: { $0 != "Binds" }).prefix(4)),
            ["Binds", "quickTour", "openShowcase", "settingsAccount"])
        tour.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.staticTexts["快速入门"].waitForExistence(timeout: 5))
        let excludedTourTerms = ["keyboard", "mouse", "gamepad", "game controller", "P1", "P2"]
        let next = app.buttons["tourNext"]
        let stage = app.descendants(matching: .any)["tourPracticeArena"].firstMatch
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let score = app.staticTexts["tourScore"]
        var firstStageFrame: CGRect?
        for (page, heading) in ["Drive and aim", "Fire", "Score a point"].enumerated() {
            XCTAssertTrue(app.staticTexts[heading].waitForExistence(timeout: 5))
            let instructions = app.staticTexts["tourInstructions"]
            XCTAssertTrue(instructions.exists)
            XCTAssertFalse(
                excludedTourTerms.contains { instructions.label.localizedCaseInsensitiveContains($0) })
            XCTAssertTrue(stage.waitForExistence(timeout: 5))
            XCTAssertFalse(next.isEnabled)
            if page == 1 {
                XCTAssertEqual(
                    instructions.label,
                    "Tap Fire to shoot, or hold it to fire continuously. Press off-center or drag Fire to aim while firing, even while driving with the joystick."
                )
            }
            if page == 2 {
                XCTAssertEqual(instructions.label, "Destroy the stationary tank to score a point.")
                XCTAssertEqual(score.label, "score: 0")
            } else {
                XCTAssertFalse(score.exists)
            }
            let frame = stage.frame
            if let firstStageFrame {
                XCTAssertEqual(frame.minX, firstStageFrame.minX, accuracy: 1)
                XCTAssertEqual(frame.minY, firstStageFrame.minY, accuracy: 1)
                XCTAssertEqual(frame.width, firstStageFrame.width, accuracy: 1)
                XCTAssertEqual(frame.height, firstStageFrame.height, accuracy: 1)
            } else {
                firstStageFrame = frame
            }
            let fire = origin.withOffset(CGVector(dx: frame.maxX - 85.5, dy: frame.maxY - 63))
            fire.press(forDuration: 0.06)
            if page == 0 {
                XCTAssertFalse(next.isEnabled, "Fire cannot complete the movement exercise.")
                let stick = origin.withOffset(CGVector(dx: frame.minX + 93, dy: frame.maxY - 63))
                stick.press(
                    forDuration: 0.05, thenDragTo: stick.withOffset(CGVector(dx: 31, dy: 0)),
                    withVelocity: .slow, thenHoldForDuration: 0.3)
            }
            let enabled = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "enabled == true"), object: next)
            XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 5), .completed)
            if page == 2 { XCTAssertEqual(score.label, "score: 1") }
            next.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        XCTAssertTrue(app.buttons["关闭 操作设置"].waitForExistence(timeout: 5))
        let all = app.buttons["resetAllSettings"]
        reveal(all, in: app)
        all.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["重置全部设置"].waitForExistence(timeout: 5))
        if app.buttons["取消"].exists {
            app.buttons["取消"].tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.03)).tap()
        }
        XCTAssertTrue(app.buttons["关闭 操作设置"].exists)
        capture(app, name: "Hardware bindings and mouse settings")
        app.terminate()
    }

    @MainActor
    func testFixedP2KeepsHardwareWhenP1Spectates() async throws {
        try requireOnlineTestServer()
        let app = try await launchPilot(arguments: ["--probe-local-p2-input"])
        selectPublic(false, in: app)
        selectMode("elimination", in: app)
        openPlayers(in: app)
        let removal = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '"))
        while removal.count > 0 {
            let button = removal.firstMatch
            reveal(button, in: app)
            button.tap()
        }
        let add = app.buttons["addLocalP2"]
        reveal(add, in: app)
        add.tap()
        let name = "WING " + UUID().uuidString.prefix(6)
        try await signIn(name: name, seat: 1, in: app)
        let bot = app.buttons["Add bot"]
        reveal(bot, in: app)
        bot.tap()
        let share = app.buttons["分享联机房间 ↗"]
        reveal(share, in: app)
        share.tap()
        XCTAssertTrue(app.staticTexts["roomCodeValue"].waitForExistence(timeout: 15))
        openPlayers(in: app)
        let menu = app.buttons["pilotMenu_0"]
        reveal(menu, in: app)
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["观战"].waitForExistence(timeout: 5))
        app.buttons["观战"].tap()
        let play = app.buttons["playRoom"]
        reveal(play, in: app)
        play.tap()
        XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["pilotIdentityP2"].waitForExistence(timeout: 10))
        try await Task.sleep(nanoseconds: 3_200_000_000)
        let before = p2InputState(arena(in: app))
        for _ in 0..<3 { hardwareKey("a", in: app) }
        let after = p2InputState(arena(in: app))
        XCTAssertNotEqual(before["p2a"], after["p2a"], "before=\(before), after=\(after)")
        capture(app, name: "P1 watching, P2 hardware control")
        app.terminate()
    }

    @MainActor
    func testGameplayEnduranceAcrossEveryMode() async throws {
        guard
            let minutes = ProcessInfo.processInfo.environment["LEQRA_ENDURANCE_MINUTES"].flatMap(Double.init),
            minutes > 0
        else {
            throw XCTSkip("Opt in to a sustained native gameplay audit.")
        }
        let app = try await launchPilot(callsign: "SOAK " + UUID().uuidString.prefix(8))
        selectPublic(false, in: app)
        let modes = ["elimination", "ctf", "koth", "survival", "infinity"]
        let deadline = Date().addingTimeInterval(min(100, minutes) * 60)
        var round = 0
        while Date() < deadline {
            XCUIDevice.shared.orientation = .portrait
            selectMode(modes[round % modes.count], in: app)
            play(in: app)
            for pass in 0..<12 {
                if Date() >= deadline { break }
                exerciseControls(in: app, fixedPortrait: modes[round % modes.count] != "infinity")
                if pass % 4 == 0 {
                    XCUIDevice.shared.orientation = .landscapeLeft
                    waitForOrientation(app, landscape: true)
                    exerciseControls(in: app)
                    XCUIDevice.shared.orientation = .portrait
                    waitForOrientation(app, landscape: false)
                }
                if pass % 3 == 0 {
                    pause(in: app)
                    if pass % 2 == 0 {
                        XCUIDevice.shared.press(.home)
                        try await Task.sleep(nanoseconds: 500_000_000)
                        app.activate()
                        XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 10))
                    }
                    app.buttons["Resume"].tap()
                    XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 10))
                }
                XCTAssertEqual(app.alerts.count, 0)
                try await Task.sleep(nanoseconds: 500_000_000)
            }
            capture(app, name: "Endurance round \(round) " + modes[round % modes.count])
            leaveGame(in: app)
            round += 1
            print(
                "Native endurance completed round \(round), remaining seconds \(Int(deadline.timeIntervalSinceNow))"
            )
        }
        app.terminate()
    }

    @MainActor
    func testPublicInfinityRecoveryEndurance() async throws {
        guard
            let minutes = ProcessInfo.processInfo.environment["LEQRA_PUBLIC_ENDURANCE_MINUTES"].flatMap(
                Double.init), minutes > 0
        else {
            throw XCTSkip("Opt in to repeated public Infinity foreground/background recovery.")
        }
        try requireOnlineTestServer()
        let name = "NET " + UUID().uuidString.prefix(8)
        let app = try await launchPilot(callsign: name)
        selectPublic(true, in: app)
        play(in: app)
        let deadline = Date().addingTimeInterval(min(60, minutes) * 60)
        var round = 0
        while Date() < deadline {
            for _ in 0..<4 { exerciseControls(in: app) }
            let manuallyPaused = round % 2 == 0
            if manuallyPaused { pause(in: app) }
            XCUIDevice.shared.press(.home)
            try await Task.sleep(nanoseconds: 1_200_000_000)
            app.activate()
            if manuallyPaused {
                XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 15))
                app.buttons["Resume"].tap()
            }
            XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 15))
            XCTAssertTrue(app.staticTexts["pilotIdentity"].label.contains(name))
            XCTAssertFalse(app.buttons["Chat"].exists)
            XCTAssertEqual(app.alerts.count, 0)
            XCUIDevice.shared.orientation = round % 2 == 0 ? .landscapeLeft : .portrait
            waitForOrientation(app, landscape: round % 2 == 0)
            capture(app, name: "Public recovery endurance \(round)")
            round += 1
        }
        leaveGame(in: app)
        app.terminate()
        print("Native public recovery completed \(round) background cycles")
    }

    @MainActor
    func testPublicBackgroundRecoveryPreservesActiveAndManualPauseIntent() async throws {
        try requireOnlineTestServer()
        let name = "WARM " + UUID().uuidString.prefix(8)
        let app = try await launchPilot(callsign: name)
        selectPublic(true, in: app)
        play(in: app)
        for wasPaused in [false, true] {
            if wasPaused { pause(in: app) }
            XCUIDevice.shared.press(.home)
            try await Task.sleep(nanoseconds: 600_000_000)
            app.activate()
            if wasPaused {
                XCTAssertTrue(
                    app.buttons["Resume"].waitForExistence(timeout: 20),
                    "An authenticated paused session must remain paused after recovery")
                app.buttons["Resume"].tap()
            } else {
                XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 20))
                XCTAssertFalse(app.buttons["Resume"].exists, "An active session resumes automatically")
            }
            XCTAssertTrue(app.staticTexts["pilotIdentity"].label.contains(name))
            XCTAssertEqual(app.alerts.count, 0)
        }
        leaveGame(in: app)
        app.terminate()
    }

    @MainActor
    func testSelectingLocalModeKeepsAnIntentionallyEmptyRoster() {
        let app = launch()
        selectPublic(false, in: app)
        openPlayers(in: app)
        let removal = NSPredicate(format: "label BEGINSWITH 'Remove '")
        for _ in 0..<3 {
            let button = app.buttons.matching(removal).firstMatch
            reveal(button, in: app)
            button.tap()
        }
        XCTAssertEqual(app.buttons.matching(removal).count, 0)
        selectMode("survival", in: app)
        XCTAssertEqual(
            app.buttons.matching(removal).count, 0,
            "An explicit local mode change must preserve an empty custom roster")
        app.terminate()
    }

    @MainActor
    func testFinalPowerUpTapNeverAlsoFiresStandardAmmo() async throws {
        for fixed in [false, true] {
            for weapon in ["rapid", "scatter", "homing", "grenade", "laser", "cannon"] {
                let app = XCUIApplication()
                app.launchArguments = [
                    "--probe-direct-aim", "--probe-final-charge", "--probe-weapon", weapon,
                    "--public-session-test-namespace", "last-ammo-" + UUID().uuidString,
                ]
                if fixed { app.launchArguments.append("--probe-fixed") }
                XCUIDevice.shared.orientation = .portrait
                app.launch()
                let stage = arena(in: app)
                let ready = XCTNSPredicateExpectation(
                    predicate: NSPredicate { _, _ in
                        self.p2InputState(stage)["ammoEpoch"] == 0
                    }, object: stage)
                XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
                let frame = stage.frame
                let fire = app.coordinate(withNormalizedOffset: .zero).withOffset(
                    CGVector(dx: frame.maxX - (fixed ? 86 : 64), dy: frame.maxY - (fixed ? 60 : 68)))
                fire.press(forDuration: 0.1)
                try await Task.sleep(nanoseconds: 450_000_000)
                let tapped = p2InputState(stage)
                XCTAssertEqual(tapped["ammoEpoch"], 1, "The final \(weapon) charge must be consumed")
                XCTAssertEqual(
                    tapped["standardBullets"], 0, "A short final \(weapon) tap also fired standard ammo")
                if weapon == "grenade" { fire.press(forDuration: 0.05) }
                fire.withOffset(CGVector(dx: 30, dy: 0)).press(forDuration: 1.1)
                XCTAssertGreaterThan(
                    p2InputState(stage)["standardBullets"] ?? 0, 0,
                    "Genuinely held fire must continue with standard ammo after reload")
                capture(
                    app, name: "Final \(weapon) charge and held continuation \(fixed ? "fixed" : "Infinity")")
                app.terminate()
            }
        }
    }

    @MainActor
    func testCannonTouchShotPiercesTheWholeTargetLine() {
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--probe-direct-aim", "--probe-weapon", "cannon", "--probe-cannon-line",
                "--public-session-test-namespace", "cannon-" + UUID().uuidString,
            ]
            if fixed { app.launchArguments.append("--probe-fixed") }
            XCUIDevice.shared.orientation = .portrait
            app.launch()
            let stage = arena(in: app)
            let ready = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in (stage.value as? String)?.contains("targets=3") == true },
                object: stage)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
            let frame = stage.frame
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let fire = origin.withOffset(
                CGVector(dx: frame.maxX - (fixed ? 86 : 64), dy: frame.maxY - (fixed ? 60 : 68)))
            fire.press(forDuration: 0.05)
            let pierced = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in
                    let data = (stage.value as? String) ?? ""
                    return data.contains("score=3") && data.contains("charges=2")
                }, object: stage)
            XCTAssertEqual(
                XCTWaiter.wait(for: [pierced], timeout: 1.5), .completed,
                stage.value as? String ?? "No arena telemetry")
            capture(app, name: "One Cannon shot pierces three tanks " + (fixed ? "fixed" : "Infinity"))
            app.terminate()
        }
    }

    @MainActor
    func testOnlineRoomsDoNotExposeChat() async throws {
        try requireOnlineTestServer()
        let app = try await launchPilot(callsign: "ROOM " + UUID().uuidString.prefix(8))
        selectPublic(false, in: app)
        let share = app.buttons["分享联机房间 ↗"]
        reveal(share, in: app)
        share.tap()
        XCTAssertTrue(app.staticTexts["roomCodeValue"].waitForExistence(timeout: 15))
        func noChat() {
            XCTAssertFalse(app.buttons["Chat"].exists)
            XCTAssertFalse(app.textFields["Message"].exists)
        }
        noChat()
        for mode in ["elimination", "ctf", "koth", "survival", "infinity"] {
            selectMode(mode, in: app)
            play(in: app)
            noChat()
            capture(app, name: "Online " + mode + " without native chat")
            pause(in: app)
            app.buttons["Return to room"].tap()
            XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 10))
            noChat()
        }
        app.terminate()
    }

    @MainActor
    func testLongPresetNameOverwritesItsNormalizedRow() {
        let app = launch()
        selectPublic(false, in: app)
        let settings = app.buttons["房间设置"]
        reveal(settings, in: app)
        settings.tap()
        let presets = app.buttons["预设"]
        reveal(presets, in: app)
        presets.tap()
        let name = "AUDIT " + UUID().uuidString + " EXTRA LONG"
        let field = app.textFields["预设名称"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        for _ in 0..<2 {
            field.tap()
            field.typeText(name + "\n")
            let save = app.buttons["保存房间"]
            if !save.isHittable { app.scrollViews["modalScroll"].swipeUp() }
            save.tap()
        }
        let normalized = String(name.prefix(40))
        XCTAssertEqual(
            app.staticTexts.matching(NSPredicate(format: "label == %@", normalized)).count, 1,
            "Saving the same long name must replace its row instead of creating duplicate IDs")
        capture(app, name: "Long room preset name saves once")
        app.terminate()
    }

    @MainActor
    func testHeldDetonationCannotThrowAgainUntilRelease() throws {
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--probe-direct-aim", "--probe-weapon", "grenade",
                "--public-session-test-namespace", "detonate-" + UUID().uuidString,
            ]
            if fixed { app.launchArguments.append("--probe-fixed") }
            XCUIDevice.shared.orientation = .portrait
            app.launch()
            let stage = arena(in: app)
            func value(_ key: String) -> Int? {
                ((stage.value as? String) ?? "").split(separator: ",").first { $0.hasPrefix(key + "=") }
                    .flatMap { Int($0.split(separator: "=").last ?? "") }
            }
            let ready = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in value("charges") == 3 }, object: stage)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
            let frame = stage.frame
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let fire = origin.withOffset(
                CGVector(dx: frame.maxX - (fixed ? 86 : 64), dy: frame.maxY - (fixed ? 60 : 68)))
            fire.press(forDuration: 0.05)
            let thrown = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in value("grenades") == 1 && value("charges") == 2 },
                object: stage)
            XCTAssertEqual(XCTWaiter.wait(for: [thrown], timeout: 5), .completed)
            fire.withOffset(CGVector(dx: 30, dy: 0)).press(forDuration: 1.1)
            XCTAssertEqual(value("grenades"), 0, "Detonating then holding must not throw another grenade")
            XCTAssertEqual(value("charges"), 2, "Detonation cannot consume the next grenade charge")
            fire.press(forDuration: 0.05)
            let next = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in value("grenades") == 1 && value("charges") == 1 },
                object: stage)
            XCTAssertEqual(XCTWaiter.wait(for: [next], timeout: 5), .completed)
            capture(
                app, name: "Grenade requires a fresh press after detonation " + (fixed ? "fixed" : "Infinity")
            )
            app.terminate()
        }
    }

    @MainActor
    func testPhoneArenaFillsBottomAndPreviewRedrawsAfterRotation() throws {
        guard UIDevice.current.userInterfaceIdiom == .phone else {
            throw XCTSkip("Phone scenes retain separate top header and status rows.")
        }
        let preview = launch(arguments: ["--probe-native-layout"])
        for landscape in [false, true] {
            XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
            waitForOrientation(preview, landscape: landscape)
            let stage = preview.descendants(matching: .any)["readyRoomStage"].firstMatch
            XCTAssertTrue(stage.waitForExistence(timeout: 5))
            let covered = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in
                    self.p2InputState(stage)["mapCoversViewport"] == 1
                }, object: stage)
            XCTAssertEqual(XCTWaiter.wait(for: [covered], timeout: 5), .completed)
            XCTAssertLessThanOrEqual(stage.frame.maxY, preview.frame.maxY - 8)
            XCTAssertEqual(
                stage.frame.maxY, preview.scrollViews["readyRoomScroll"].frame.maxY, accuracy: 1)
            XCTAssertGreaterThanOrEqual(stage.frame.minX, 8)
            XCTAssertEqual(p2InputState(stage)["viewHeight"] ?? 0, stage.frame.height, accuracy: 1)
            capture(preview, name: "Framed ready preview " + (landscape ? "landscape" : "portrait"))
        }
        preview.terminate()
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments =
                [
                    "-serverURL", "http://127.0.0.1:1", "--public-session-test-namespace",
                    "immersive-" + UUID().uuidString, "--reset-public-session-test-store",
                    "--skip-public-session-restore", "--probe-direct-aim",
                    "--probe-audio-off",
                ] + (fixed ? ["--probe-fixed"] : [])
            app.launch()
            defer { app.terminate() }
            XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 10))
            for landscape in [false, true] {
                let context = "\(fixed ? "Fixed" : "Infinity") \(landscape ? "landscape" : "portrait")"
                XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
                waitForOrientation(app, landscape: landscape)
                let stage = arena(in: app)
                let values = p2InputState(stage)
                let bottomInset = try XCTUnwrap(values["controlBottomInset"])
                XCTAssertEqual(stage.frame.maxY, app.frame.maxY, accuracy: 1, context)
                XCTAssertEqual(values["viewHeight"] ?? 0, stage.frame.height, accuracy: 1, context)
                XCTAssertGreaterThan(bottomInset, 0, context)
                XCTAssertEqual((values["controlCenterY"] ?? 0) - bottomInset, 63, accuracy: 1, context)
                XCTAssertGreaterThanOrEqual((values["fireBottom"] ?? 0) - bottomInset, 8, context)
                capture(app, name: "Immersive " + context)
                pause(in: app)
                let card = app.descendants(matching: .any)["pauseMenuCard"].firstMatch
                XCTAssertTrue(card.waitForExistence(timeout: 5))
                let leave = app.buttons["Leave game"]
                reveal(leave, in: app)
                XCTAssertLessThanOrEqual(leave.frame.maxY, app.frame.maxY - bottomInset - 8, context)
                reveal(app.buttons["Resume"], in: app)
                XCTAssertTrue(app.buttons["Resume"].isHittable, context)
                app.buttons["Resume"].tap()
            }
        }
    }

    @MainActor
    func testTabletCombinesStatusInHeaderAndFillsArena() throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else {
            throw XCTSkip("Tablet layout combines status with its top header.")
        }
        for mode in ["ready", "Infinity", "fixed"] {
            let app: XCUIApplication
            if mode == "ready" {
                app = launch(arguments: ["--probe-native-layout"])
            } else {
                app = XCUIApplication()
                app.launchArguments =
                    [
                        "-serverURL", "http://127.0.0.1:1", "--public-session-test-namespace",
                        "tablet-layout-" + UUID().uuidString, "--reset-public-session-test-store",
                        "--skip-public-session-restore", "--probe-direct-aim", "--probe-native-layout",
                        "--probe-audio-off",
                    ] + (mode == "fixed" ? ["--probe-fixed"] : [])
                app.launch()
                XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 10))
            }
            defer { app.terminate() }
            for landscape in [false, true] {
                let context = "Tablet \(mode) \(landscape ? "landscape" : "portrait")"
                XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
                waitForOrientation(app, landscape: landscape)
                let stage = app.descendants(matching: .any)[
                    mode == "ready" ? "readyRoomStage" : "arenaStage"
                ].firstMatch
                let status = app.descendants(matching: .any)["arenaStatusBar"].firstMatch
                let header = app.descendants(matching: .any)["gameHeader"].firstMatch
                XCTAssertTrue(stage.waitForExistence(timeout: 5), context)
                XCTAssertTrue(status.waitForExistence(timeout: 5), context)
                XCTAssertEqual(
                    app.descendants(matching: .any).matching(identifier: "arenaStatusBar").count, 1, context)
                XCTAssertTrue(header.frame.contains(status.frame), context)
                XCTAssertLessThanOrEqual(header.frame.maxY, stage.frame.minY + 1, context)
                XCTAssertTrue(app.frame.contains(header.frame), context)
                let values = p2InputState(stage)
                XCTAssertEqual(values["viewWidth"] ?? 0, stage.frame.width, accuracy: 1, context)
                XCTAssertEqual(values["viewHeight"] ?? 0, stage.frame.height, accuracy: 1, context)
                XCTAssertEqual(values["viewportBottom"], 0, context)
                XCTAssertEqual(values["viewportHeight"], values["viewHeight"], context)
                if mode == "ready" {
                    XCTAssertLessThanOrEqual(stage.frame.maxY, app.frame.maxY - 8, context)
                    let covered = XCTNSPredicateExpectation(
                        predicate: NSPredicate { _, _ in
                            self.p2InputState(stage)["mapCoversViewport"] == 1
                        }, object: stage)
                    XCTAssertEqual(XCTWaiter.wait(for: [covered], timeout: 5), .completed, context)
                    XCTAssertEqual(
                        app.scrollViews["readyRoomScroll"].frame.maxY, stage.frame.maxY, accuracy: 1, context)
                } else {
                    XCTAssertEqual(stage.frame.maxY, app.frame.maxY, accuracy: 1, context)
                    let inset = try XCTUnwrap(values["controlBottomInset"])
                    XCTAssertGreaterThan(inset, 0, context)
                    XCTAssertGreaterThanOrEqual((values["fireBottom"] ?? 0) - inset, 8, context)
                    XCTAssertGreaterThanOrEqual((values["stickBottom"] ?? 0) - inset, 8, context)
                }
                if mode != "fixed" {
                    let leaderboard = app.buttons["toggleStandings"]
                    XCTAssertTrue(leaderboard.isHittable, context)
                    XCTAssertTrue(header.frame.contains(leaderboard.frame), context)
                }
                assertTabletRows(in: app, stage: stage, ready: mode == "ready", context: context)
                capture(app, name: context)
            }
        }
    }

    @MainActor
    func testTabletCombinedHeaderFitsNarrowWindows() throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else {
            throw XCTSkip("This regression test exercises iPad split-window widths.")
        }
        XCUIDevice.shared.orientation = .portrait
        for width in [320, 500] {
            for fixed in [false, true] {
                let app = XCUIApplication()
                app.launchArguments =
                    [
                        "-serverURL", "http://127.0.0.1:1", "-showFPS", "YES",
                        "--public-session-test-namespace", "tablet-narrow-" + UUID().uuidString,
                        "--reset-public-session-test-store", "--skip-public-session-restore",
                        "--probe-direct-aim", "--probe-native-layout", "--probe-content-width", String(width),
                        "--probe-audio-off",
                    ] + (fixed ? ["--probe-fixed"] : [])
                app.launch()
                defer { app.terminate() }
                XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 10))
                let header = app.descendants(matching: .any)["gameHeader"].firstMatch
                let status = app.descendants(matching: .any)["arenaStatusBar"].firstMatch
                let stage = arena(in: app)
                XCTAssertFalse(header.staticTexts["TANK ARENA"].exists)
                XCTAssertLessThanOrEqual(header.frame.width, CGFloat(width) + 1)
                XCTAssertTrue(status.exists)
                XCTAssertLessThanOrEqual(header.frame.maxY, stage.frame.minY + 1)
                let brand = app.staticTexts["brand"]
                XCTAssertTrue(header.frame.contains(brand.frame))
                let lane = app.scrollViews["tabletStatusScroll"]
                XCTAssertTrue(lane.exists)
                XCTAssertTrue(header.frame.contains(lane.frame))
                capture(app, name: "Tablet \(width)-point \(fixed ? "fixed" : "Infinity") header start")
                let fps = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'fps:'")).firstMatch
                var items = [
                    app.descendants(matching: .any)["arenaTitle"].firstMatch, fps,
                    app.descendants(matching: .any)["gameScore"].firstMatch,
                ]
                if fixed {
                    items.append(
                        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'ROUND'")).firstMatch)
                    items.append(app.staticTexts["00:00"])
                } else {
                    items.append(app.buttons["toggleStandings"])
                }
                for item in items {
                    XCTAssertTrue(item.exists)
                    revealTabletHeaderItem(item, in: lane)
                    XCTAssertEqual(item.frame.midY, brand.frame.midY, accuracy: 2)
                }
                XCTAssertTrue(app.buttons["pauseGame"].isHittable)
                let more = app.buttons["更多游戏操作"]
                XCTAssertTrue(more.isHittable)
                capture(app, name: "Tablet \(width)-point \(fixed ? "fixed" : "Infinity") header")
                if width == 320 && !fixed {
                    more.tap()
                    XCTAssertTrue(app.buttons["静音"].waitForExistence(timeout: 5))
                }
            }
        }
    }

    @MainActor
    func testTabletPilotRowWrapsLongCallsigns() async throws {
        let name = String(repeating: "界", count: 16)
        let app = try await launchPilot(
            callsign: name,
            arguments: ["--probe-native-layout", "--probe-content-width", "320"])
        defer { app.terminate() }
        selectPublic(false, in: app)
        selectMode("infinity", in: app)
        play(in: app)
        let stage = arena(in: app)
        let header = app.descendants(matching: .any)["gameHeader"].firstMatch
        let identity = app.staticTexts["pilotIdentity"]
        XCTAssertEqual(identity.label, name + " (P1)")
        XCTAssertGreaterThan(identity.frame.height, 18, "Long callsigns wrap instead of shrinking")
        for identifier in ["pilotIdentity", "pilotAmmo", "pilotWeapon", "pilotReadiness"] {
            let item = app.descendants(matching: .any)[identifier].firstMatch
            XCTAssertTrue(item.exists, identifier)
            XCTAssertGreaterThanOrEqual(item.frame.minX, header.frame.minX, identifier)
            XCTAssertLessThanOrEqual(item.frame.maxX, header.frame.maxX, identifier)
            XCTAssertGreaterThanOrEqual(item.frame.minY, header.frame.maxY - 1, identifier)
            XCTAssertLessThanOrEqual(item.frame.maxY, stage.frame.minY + 1, identifier)
        }
        capture(app, name: "Tablet narrow pilot row wraps the complete callsign")
    }

    @MainActor
    func testUnlabelledControlsFitInPortraitAndLandscape() {
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--probe-direct-aim", "--public-session-test-namespace", "controls-" + UUID().uuidString,
            ]
            if fixed { app.launchArguments.append("--probe-fixed") }
            XCUIDevice.shared.orientation = .portrait
            app.launch()
            XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 15))
            for landscape in [false, true] {
                XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
                waitForOrientation(app, landscape: landscape)
                let stage = arena(in: app)
                assertStatusAboveArena(in: app)
                let values = Dictionary(
                    uniqueKeysWithValues: ((stage.value as? String) ?? "").split(separator: ",").compactMap {
                        item -> (String, Double)? in
                        let pair = item.split(separator: "=")
                        guard pair.count == 2, let number = Double(pair[1]) else { return nil }
                        return (String(pair[0]), number)
                    })
                XCTAssertEqual(values["controlLabels"], 0, "Neither touch control displays a caption")
                XCTAssertGreaterThanOrEqual(
                    values["stickBottom"] ?? -1, 8,
                    "The lowest fully deflected thumb remains inside the stage")
                XCTAssertGreaterThanOrEqual(
                    values["fireBottom"] ?? -1, 8,
                    "The complete readiness ring remains inside the stage")
                XCTAssertLessThanOrEqual(
                    (values["controlCenterY"] ?? 999) - (values["controlBottomInset"] ?? 0), 65,
                    "The controls reclaim the former caption space")
                capture(
                    app,
                    name: "Unlabelled controls " + (fixed ? "fixed " : "Infinity ")
                        + (landscape ? "landscape" : "portrait"))
                exerciseControls(in: app, fixedPortrait: fixed && !landscape)
            }
            XCTAssertEqual(app.alerts.count, 0)
            app.terminate()
        }
    }

    @MainActor
    func testDirectAimTouchSnapsWithoutMovingInBothLayouts() throws {
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--probe-direct-aim", "--public-session-test-namespace", "aim-" + UUID().uuidString,
            ]
            if fixed { app.launchArguments.append("--probe-fixed") }
            XCUIDevice.shared.orientation = .portrait
            app.launch()
            let stage = arena(in: app)
            func telemetry() -> [String: Double] {
                Dictionary(
                    uniqueKeysWithValues: ((stage.value as? String) ?? "").split(separator: ",").compactMap {
                        item in
                        let parts = item.split(separator: "=")
                        guard parts.count == 2, let number = Double(parts[1]) else { return nil }
                        return (String(parts[0]), number)
                    })
            }
            let ready = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in telemetry()["screenX"] != nil }, object: stage)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
            for direction in [0.0, .pi / 2, .pi, -.pi / 2, -.pi / 4] {
                let before = telemetry()
                let frame = stage.frame
                let origin = app.coordinate(withNormalizedOffset: .zero)
                let target = origin.withOffset(
                    CGVector(
                        dx: frame.minX + (before["screenX"] ?? 0) + cos(direction) * 40,
                        dy: frame.minY + (before["screenY"] ?? 0) + sin(direction) * 40))
                target.press(forDuration: 0.05)
                let aimed = XCTNSPredicateExpectation(
                    predicate: NSPredicate { _, _ in
                        guard let angle = telemetry()["angle"] else { return false }
                        return abs(sin(angle - direction)) < 0.025 && cos(angle - direction) > 0.99
                    }, object: stage)
                XCTAssertEqual(XCTWaiter.wait(for: [aimed], timeout: 5), .completed)
                let after = telemetry()
                XCTAssertEqual(try XCTUnwrap(after["x"]), try XCTUnwrap(before["x"]), accuracy: 0.0001)
                XCTAssertEqual(try XCTUnwrap(after["y"]), try XCTUnwrap(before["y"]), accuracy: 0.0001)
            }
            capture(app, name: "Direct aim touches " + (fixed ? "fixed" : "Infinity"))
            app.terminate()
        }
    }

    @MainActor
    func testFirePressAimsBeforeTheFirstProjectileInBothLayouts() throws {
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--probe-direct-aim", "--public-session-test-namespace", "fire-press-" + UUID().uuidString,
            ]
            if fixed { app.launchArguments.append("--probe-fixed") }
            XCUIDevice.shared.orientation = .portrait
            app.launch()
            XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 15))
            for landscape in [false, true] {
                XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
                waitForOrientation(app, landscape: landscape)
                let stage = arena(in: app)
                let before = p2InputState(stage)
                let direction = landscape ? Double.pi : -Double.pi / 2
                let point = app.coordinate(withNormalizedOffset: .zero).withOffset(
                    CGVector(
                        dx: stage.frame.minX + (before["fireX"] ?? 0) + cos(direction) * 32,
                        dy: stage.frame.maxY - (before["fireY"] ?? 0) + sin(direction) * 32))
                point.press(forDuration: 0.06)
                let fired = XCTNSPredicateExpectation(
                    predicate: NSPredicate { _, _ in
                        (self.p2InputState(stage)["shotID"] ?? 0) > (before["shotID"] ?? 0)
                    }, object: stage)
                XCTAssertEqual(XCTWaiter.wait(for: [fired], timeout: 5), .completed)
                let after = p2InputState(stage)
                let angle = try XCTUnwrap(after["angle"])
                XCTAssertGreaterThan(cos(angle - direction), 0.999)
                XCTAssertEqual(abs(try XCTUnwrap(after["shotVX"])), abs(cos(angle) * 282), accuracy: 0.01)
                XCTAssertEqual(abs(try XCTUnwrap(after["shotVY"])), abs(sin(angle) * 282), accuracy: 0.01)
                XCTAssertEqual(try XCTUnwrap(after["x"]), try XCTUnwrap(before["x"]), accuracy: 0.0001)
                XCTAssertEqual(try XCTUnwrap(after["y"]), try XCTUnwrap(before["y"]), accuracy: 0.0001)
                capture(
                    app,
                    name: "First Fire press " + (fixed ? "fixed " : "Infinity ")
                        + (landscape ? "landscape" : "portrait"))
            }
            app.terminate()
        }
    }

    @MainActor
    func testFireDragAimsInPlaceInBothLayouts() throws {
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--probe-direct-aim", "--public-session-test-namespace", "fire-aim-" + UUID().uuidString,
            ]
            if fixed { app.launchArguments.append("--probe-fixed") }
            XCUIDevice.shared.orientation = .portrait
            app.launch()
            let stage = arena(in: app)
            func telemetry() -> [String: Double] {
                Dictionary(
                    uniqueKeysWithValues: ((stage.value as? String) ?? "").split(separator: ",").compactMap {
                        let parts = $0.split(separator: "=", maxSplits: 1).map(String.init)
                        guard parts.count == 2, let value = Double(parts[1]) else { return nil }
                        return (parts[0], value)
                    })
            }
            let ready = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in telemetry()["fireX"] != nil }, object: stage)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
            for direction in [-Double.pi / 2, Double.pi, Double.pi / 4] {
                let before = telemetry()
                let origin = app.coordinate(withNormalizedOffset: .zero)
                let fire = origin.withOffset(
                    CGVector(
                        dx: stage.frame.minX + (before["fireX"] ?? 0),
                        dy: stage.frame.maxY - (before["fireY"] ?? 0)))
                fire.press(
                    forDuration: 0.05,
                    thenDragTo: fire.withOffset(CGVector(dx: cos(direction) * 32, dy: sin(direction) * 32)),
                    withVelocity: .slow, thenHoldForDuration: 0.2)
                let aimed = XCTNSPredicateExpectation(
                    predicate: NSPredicate { _, _ in
                        guard let angle = telemetry()["angle"] else { return false }
                        return abs(sin(angle - direction)) < 0.06 && cos(angle - direction) > 0.99
                    }, object: stage)
                XCTAssertEqual(XCTWaiter.wait(for: [aimed], timeout: 5), .completed)
                let after = telemetry()
                XCTAssertEqual(
                    try XCTUnwrap(after["bodyAngle"]), try XCTUnwrap(before["bodyAngle"]), accuracy: 0.0001)
                XCTAssertEqual(after["crosshairX"], 0)
                XCTAssertEqual(after["crosshairY"], 0)
                XCTAssertEqual(try XCTUnwrap(after["x"]), try XCTUnwrap(before["x"]), accuracy: 0.0001)
                XCTAssertEqual(try XCTUnwrap(after["y"]), try XCTUnwrap(before["y"]), accuracy: 0.0001)
                XCTAssertGreaterThan(after["bullets"] ?? 0, 0, "Center drags fire while aiming")
                XCTAssertGreaterThan(after["shotID"] ?? 0, before["shotID"] ?? 0)
            }
            let point = telemetry()
            let fire = app.coordinate(withNormalizedOffset: .zero).withOffset(
                CGVector(
                    dx: stage.frame.minX + (point["fireX"] ?? 0),
                    dy: stage.frame.maxY - (point["fireY"] ?? 0)))
            fire.press(forDuration: 0.06)
            let tapped = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in (telemetry()["bullets"] ?? 0) > 0 }, object: stage)
            XCTAssertEqual(XCTWaiter.wait(for: [tapped], timeout: 5), .completed)
            if fixed {
                let fired = telemetry()
                let angle = try XCTUnwrap(fired["angle"])
                let dx = try XCTUnwrap(fired["shotX"]) - XCTUnwrap(fired["x"])
                let dy = try XCTUnwrap(fired["shotY"]) - XCTUnwrap(fired["y"])
                let vx = try XCTUnwrap(fired["shotVX"])
                let vy = try XCTUnwrap(fired["shotVY"])
                XCTAssertGreaterThan(dx * cos(angle) + dy * sin(angle), 25)
                XCTAssertEqual(dx * sin(angle) - dy * cos(angle), 0, accuracy: 0.01)
                XCTAssertEqual(atan2(vy, vx), angle, accuracy: 0.01)
                let stick = app.coordinate(withNormalizedOffset: .zero).withOffset(
                    CGVector(
                        dx: stage.frame.minX + (fired["driveX"] ?? 0),
                        dy: stage.frame.maxY - (fired["driveY"] ?? 0)))
                stick.press(
                    forDuration: 0.05, thenDragTo: stick.withOffset(CGVector(dx: 32, dy: 0)),
                    withVelocity: .slow, thenHoldForDuration: 0.35)
                let driven = telemetry()
                XCTAssertGreaterThan(try XCTUnwrap(driven["x"]), try XCTUnwrap(fired["x"]) + 5)
                XCTAssertEqual(try XCTUnwrap(driven["y"]), try XCTUnwrap(fired["y"]), accuracy: 0.01)
                XCTAssertEqual(try XCTUnwrap(driven["angle"]), angle, accuracy: 0.01)
                XCTAssertEqual(try XCTUnwrap(driven["bodyAngle"]), 0, accuracy: 0.01)
            }
            let beforeHold = telemetry()["shotID"] ?? 0
            fire.press(forDuration: 0.8)
            XCTAssertGreaterThan(
                telemetry()["shotID"] ?? 0, beforeHold + 1, "Holding the center fires continuously")
            fire.withOffset(CGVector(dx: 30, dy: 0)).press(forDuration: 0.6)
            XCTAssertGreaterThan(telemetry()["bullets"] ?? 0, 1, "The outer area retains continuous firing")
            capture(app, name: "Fire drag aim " + (fixed ? "fixed" : "Infinity"))
            app.terminate()
        }
    }

    @MainActor
    func testVerifiedPilotResumesLocalBattleAfterColdLaunch() async throws {
        let name = "UI " + UUID().uuidString.prefix(8)
        let app = try await launchPilot(callsign: name)
        defer { app.terminate() }

        // A fresh process must load the signed grant from this test's Keychain namespace.
        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 10))
        selectPublic(false, in: app)
        for mode in ["elimination", "infinity"] {
            selectMode(mode, in: app)
            play(in: app)
            XCTAssertTrue(app.staticTexts["pilotIdentity"].label.contains(name))
            pause(in: app)
            let resume = app.buttons["Resume"]
            reveal(resume, in: app)
            resume.tap()
            XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 5))
            leaveGame(in: app)
        }
    }

    @MainActor
    func testBackgroundAndRotationPreserveActiveAndPausedStackedPowerGames() async throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--native-performance-probe", "--probe-weapon", "starman", "--probe-bullets", "115",
            "--probe-buffs", "shield,speed,ghost", "--probe-pan", "--probe-seconds", "60",
        ]
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 15))
        XCUIDevice.shared.press(.home)
        try await Task.sleep(nanoseconds: 600_000_000)
        app.activate()
        XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Resume"].exists, "A previously active game resumes after activation")
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(app.frame.contains(arena(in: app).frame))
        pause(in: app)
        XCUIDevice.shared.press(.home)
        try await Task.sleep(nanoseconds: 600_000_000)
        app.activate()
        XCTAssertTrue(
            app.buttons["Resume"].waitForExistence(timeout: 10), "A manually paused game must stay paused")
        app.buttons["Resume"].tap()
        XCTAssertTrue(app.buttons["pauseGame"].isHittable)
        XCTAssertEqual(app.alerts.count, 0)
        capture(app, name: "Stacked Starman lifecycle and rotation")
        app.terminate()
    }

    @MainActor
    func testIncompatibleSurvivalSelectionKeepsEveryBotAndTheCurrentMode() {
        let app = launch()
        selectPublic(false, in: app)
        selectMode("elimination", in: app)
        openPlayers(in: app)
        for _ in 0..<3 {
            let add = app.buttons["Add bot"]
            reveal(add, in: app)
            add.tap()
        }
        let before = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '"))
            .allElementsBoundByIndex.map(\.label).sorted()
        XCTAssertEqual(before.count, 6)
        selectMode("survival", in: app)
        let notice = app.staticTexts["roomSetupError"]
        XCTAssertTrue(notice.label.contains("four squad tanks"))
        XCTAssertTrue(
            app.staticTexts["roomRuleSummary"].label.contains("WINS"),
            "A rejected mode cannot change its active rules")
        let after = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '"))
            .allElementsBoundByIndex.map(\.label).sorted()
        XCTAssertEqual(after, before, "Changing modes cannot discard configured bots")
        capture(app, name: "Survival preserves six-bot roster and reports incompatibility")
        app.terminate()
    }

    @MainActor
    func testDisablingPublicInfinityThenSelectingModeStartsChosenLocalMode() async throws {
        let app = try await launchPilot()
        selectPublic(true, in: app)
        selectPublic(false, in: app)
        selectMode("ctf", in: app)
        XCTAssertEqual(app.switches["publicInfinityToggle"].value as? String, "0")
        play(in: app)
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'TEAM 1: FLAG'")).firstMatch
                .waitForExistence(timeout: 5))
        capture(app, name: "Explicit CTF selection starts native local CTF")
        app.terminate()
    }

    @MainActor
    func testPauseCardKeepsItsBorderAndActionsVisibleInBothOrientations() throws {
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments =
                [
                    "-serverURL", "http://127.0.0.1:1", "--public-session-test-namespace",
                    "pause-layout-" + UUID().uuidString, "--reset-public-session-test-store",
                    "--skip-public-session-restore", "--probe-direct-aim", "--probe-audio-off",
                ] + (fixed ? ["--probe-fixed"] : [])
            XCUIDevice.shared.orientation = .portrait
            app.launch()
            defer { app.terminate() }
            XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 10))
            for landscape in [false, true] {
                let context = "\(fixed ? "Fixed" : "Infinity") \(landscape ? "landscape" : "portrait")"
                XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
                waitForOrientation(app, landscape: landscape)
                pause(in: app)
                let card = app.descendants(matching: .any)["pauseMenuCard"].firstMatch
                XCTAssertTrue(card.waitForExistence(timeout: 5), context)
                XCTAssertTrue(
                    app.frame.contains(card.frame),
                    "The entire bordered pause card stays inside the display: " + context)
                let leave = app.buttons["Leave game"]
                reveal(leave, in: app)
                XCTAssertTrue(leave.isHittable, context)
                XCTAssertGreaterThanOrEqual(card.frame.maxY - leave.frame.maxY, 20, context)
                capture(app, name: context + " pause border and actions")
                let scroll = app.scrollViews.containing(.button, identifier: "Leave game").firstMatch
                if !fixed {
                    XCTAssertTrue(scroll.exists, "The long Infinity menu scrolls: " + context)
                    // SwiftUI exposes the scroll viewport for this identifier;
                    // WebPanel's 22-point border padding surrounds that viewport.
                    XCTAssertTrue(app.frame.insetBy(dx: 30, dy: 30).contains(scroll.frame), context)
                    let lastText = try XCTUnwrap(scroll.staticTexts.allElementsBoundByIndex.last)
                    reveal(lastText, in: app)
                    XCTAssertTrue(lastText.isHittable, context)
                    XCTAssertTrue(scroll.frame.insetBy(dx: -1, dy: -1).contains(lastText.frame), context)
                    XCTAssertTrue(app.frame.contains(card.frame), context)
                    capture(app, name: context + " pause scrolled to bottom")
                }
                reveal(app.buttons["Resume"], in: app)
                app.buttons["Resume"].tap()
            }
        }
    }

    @MainActor
    func testInfinityPauseUsesDifficultyLabelsAndLocalIdentity() async throws {
        let name = String(repeating: "界", count: 16)
        let app = try await launchPilot(callsign: name)
        selectPublic(false, in: app)
        selectMode("infinity", in: app)
        play(in: app)
        pause(in: app)
        let scroll = app.scrollViews.containing(.button, identifier: "Leave game").firstMatch
        for _ in 0..<5 where !app.staticTexts["排行榜"].isHittable { scroll.swipeUp() }
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", name + " (P1)")).firstMatch
                .exists)
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == 'BOT'")).count, 0)
        XCTAssertTrue(
            app.staticTexts.matching(
                NSPredicate(format: "label IN {'DUMB', 'EASY', 'MEDIUM', 'HARD', 'GODLIKE'}")
            ).firstMatch.exists)
        capture(app, name: "Pause leaderboard uses difficulty and full CJK local name")
        app.terminate()
    }

    @MainActor
    func testEmptyAmmoPressReachesTheActualBarrelWithoutCreatingAShot() {
        for fixed in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--native-performance-probe", "--probe-empty-fire-feedback", "--probe-audio-off",
            ]
            if fixed { app.launchArguments.append("--probe-fixed") }
            XCUIDevice.shared.orientation = .portrait
            app.launch()
            let stage = arena(in: app)
            XCTAssertTrue(stage.waitForExistence(timeout: 15))
            let ready = NSPredicate { _, _ in (stage.value as? String)?.contains("ammoUsed=5") == true }
            expectation(for: ready, evaluatedWith: nil)
            waitForExpectations(timeout: 5)
            let frame = stage.frame
            let origin = app.coordinate(withNormalizedOffset: .zero)
            origin.withOffset(CGVector(dx: frame.maxX - 65, dy: frame.maxY - 65)).press(forDuration: 0.03)
            let kicked = NSPredicate { _, _ in
                guard let value = stage.value as? String,
                    let raw = value.split(separator: ",").first?.split(separator: "=").last,
                    let position = Double(raw)
                else { return false }
                return position < -0.25
            }
            expectation(for: kicked, evaluatedWith: nil)
            waitForExpectations(timeout: 5)
            let value = stage.value as? String ?? ""
            XCTAssertTrue(value.contains("bullets=0"))
            XCTAssertTrue(value.contains("ammoUsed=5"))
            XCTAssertTrue(value.contains("infinity=\(!fixed)"))
            app.terminate()
        }
    }

    @MainActor
    func testRoamingSpawnRateIsConditionalAndPersistsInNativeRoomRules() async throws {
        let app = try await launchPilot(callsign: "RATE " + UUID().uuidString.prefix(8))
        selectPublic(false, in: app)
        selectMode("infinity", in: app)
        let rules = app.buttons["规则"]
        reveal(rules, in: app)
        rules.tap()
        let toggle = app.switches["randomRoamingBots"]
        let scroll = app.scrollViews["modalScroll"]
        func expose(_ element: XCUIElement) {
            for _ in 0..<12 {
                let viewport = scroll.frame.intersection(app.frame).insetBy(dx: 4, dy: 8)
                let frame = element.frame
                if frame.minY >= viewport.minY && frame.maxY <= viewport.maxY { return }
                let upward = frame.midY > viewport.midY
                let distance = min(160, max(65, abs(frame.midY - viewport.midY)))
                let origin = app.coordinate(withNormalizedOffset: .zero)
                let x = viewport.minX + 10
                origin.withOffset(
                    CGVector(dx: x, dy: viewport.midY + (upward ? distance / 2 : -distance / 2))
                )
                .press(
                    forDuration: 0.08,
                    thenDragTo: origin.withOffset(
                        CGVector(dx: x, dy: viewport.midY - (upward ? distance / 2 : -distance / 2))),
                    withVelocity: .slow, thenHoldForDuration: 0.15)
            }
            XCTFail("Could not reveal modal control \(element.identifier)")
        }
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        let nativeToggle = toggle.switches.firstMatch.exists ? toggle.switches.firstMatch : toggle
        expose(nativeToggle)
        if toggle.value as? String == "1" { setSwitch(toggle, to: "0") }
        for tier in ["dumb", "easy", "normal", "hard", "godlike"] {
            XCTAssertFalse(app.buttons["roamingSpawnRate_\(tier)"].exists)
        }
        setSwitch(toggle, to: "1")
        let rate = app.buttons["roamingSpawnRate_normal"]
        XCTAssertTrue(rate.waitForExistence(timeout: 5))
        expose(rate)
        rate.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.5)).tap()
        app.buttons["4×"].tap()
        let apply = app.buttons["应用规则"]
        expose(apply)
        apply.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        reveal(rules, in: app)
        rules.tap()
        XCTAssertTrue(app.buttons["roamingSpawnRate_normal"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["roamingSpawnRate_normal"].label.contains("4×"))
        for tier in ["dumb", "easy", "hard", "godlike"] {
            XCTAssertTrue(app.buttons["roamingSpawnRate_\(tier)"].label.contains("Off"))
        }
        expose(app.buttons["roamingSpawnRate_normal"])
        capture(app, name: "Native per-tier bot spawn rates portrait")
        XCUIDevice.shared.orientation = .landscapeLeft
        try await Task.sleep(nanoseconds: 700_000_000)
        for tier in ["dumb", "normal", "godlike"] {
            expose(app.buttons["roamingSpawnRate_\(tier)"])
            capture(app, name: "Native per-tier bot spawn rates landscape \(tier)")
        }
        XCTAssertEqual(app.alerts.count, 0)
        app.terminate()
    }

    /// A disposable real Go host publishes an Infinity room with roaming bots.
    /// The viewer joins before start, follows rows beyond the first ten in both
    /// orientations, exits without ending the room, then watches a late join.
    @MainActor
    func testRoomInfinitySpectatorCanScrollFollowAndRejoinInBothOrientations() async throws {
        guard let code = ProcessInfo.processInfo.environment["LEQRA_SPECTATOR_UI_ROOM"] else {
            throw XCTSkip("Requires a disposable live Room Infinity host.")
        }
        try requireOnlineTestServer()
        let app = try await launchPilot(callsign: "WATCH " + UUID().uuidString.prefix(7))
        func joinWatching() {
            let join = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Join another room'"))
                .firstMatch
            reveal(join, in: app)
            join.tap()
            let field = app.textFields["joinRoomCode"]
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.5)).tap()
            field.typeText(code + "\n")
            let toggle = app.switches["joinSpectatingToggle"]
            if toggle.value as? String != "1" {
                toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
            }
            let watching = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "value == '1'"), object: toggle)
            XCTAssertEqual(XCTWaiter.wait(for: [watching], timeout: 3), .completed)
            app.buttons["joinRoomButton"].tap()
            XCTAssertTrue(
                app.staticTexts["spectatorFollowing"].waitForExistence(timeout: 20),
                "Authorized viewers enter on room start or an active late join")
        }
        joinWatching()
        XCTAssertFalse(app.staticTexts["gameScore"].exists)
        XCTAssertFalse(app.staticTexts["pilotIdentity"].exists)
        for landscape in [false, true] {
            XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
            try await Task.sleep(nanoseconds: 700_000_000)
            let arenaBounds = app.otherElements["arenaStage"].frame
            if !app.buttons["closeStandings"].exists { app.buttons["toggleStandings"].tap() }
            let scroll = app.scrollViews["standingsScroll"]
            var selectedID: String?
            // Scores keep changing while the real host plays. Choose a
            // currently visible row beyond ten, then follow its stable ID.
            for _ in 0..<15 {
                let rows = app.buttons.matching(
                    NSPredicate(
                        format: "identifier BEGINSWITH 'followTank_' AND label MATCHES %@",
                        "^(1[1-9]|[2-9][0-9]+)\\..*")
                ).allElementsBoundByIndex
                if let row = rows.first(where: \.isHittable) {
                    selectedID = row.identifier
                    break
                }
                scroll.swipeUp()
            }
            let target = try XCTUnwrap(selectedID, "The complete room leaderboard must scroll beyond row ten")
            let selectedRow = app.buttons[target]
            selectedRow.tap()
            let selected = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "value == 'Following'"), object: selectedRow)
            await fulfillment(of: [selected], timeout: 8)
            XCTAssertTrue(app.staticTexts["spectatorFollowing"].label.hasPrefix("FOLLOWING "))
            XCTAssertEqual(
                app.otherElements["arenaStage"].frame, arenaBounds,
                "Changing followed callsigns must not resize the arena")
            XCTAssertEqual(app.alerts.count, 0)
            capture(
                app,
                name: "Native Infinity spectator full leaderboard \(landscape ? "landscape" : "portrait")")
            app.buttons["closeStandings"].tap()
            capture(
                app, name: "Native Infinity spectator followed arena \(landscape ? "landscape" : "portrait")")
        }
        app.buttons["pauseGame"].tap()
        XCTAssertFalse(app.textFields["呼号"].exists, "A spectator cannot rename an arena tank")
        app.buttons["Leave game"].tap()
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 5))
        try await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertFalse(app.buttons["pauseGame"].exists, "Roster updates cannot undo an explicit exit")
        let leave = app.buttons["离开房间"]
        reveal(leave, in: app)
        leave.tap()
        joinWatching()
        XCTAssertTrue(app.staticTexts["spectatorFollowing"].exists)
        capture(app, name: "Native Infinity spectator automatic late join")
        app.terminate()
    }

    @MainActor
    func testRoomModeSwitchKeepsReadyCardAndPlayGeometryInBothOrientations() async throws {
        try requireOnlineTestServer()
        let app = try await launchPilot(callsign: "MENU " + UUID().uuidString.prefix(8))
        selectPublic(false, in: app)
        selectMode("elimination", in: app)
        let share = app.buttons["分享联机房间 ↗"]
        reveal(share, in: app)
        share.tap()
        XCTAssertTrue(app.staticTexts["roomCodeValue"].waitForExistence(timeout: 15))
        let card = app.otherElements["readyRoomCard"]
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        func top() async throws {
            let scroll = app.scrollViews["readyRoomScroll"]
            for _ in 0..<5 {
                if card.frame.minY >= scroll.frame.minY + 8 { break }
                scroll.swipeDown()
            }
            try await Task.sleep(nanoseconds: 700_000_000)
        }
        for landscape in [false, true] {
            XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
            try await Task.sleep(nanoseconds: 700_000_000)
            var baseline: (viewport: CGRect, card: CGRect, play: CGRect)?
            for mode in ["elimination", "infinity", "elimination"] {
                selectMode(mode, in: app)
                let summary = app.staticTexts["roomRuleSummary"]
                let rule = XCTNSPredicateExpectation(
                    predicate: NSPredicate(
                        format: "label BEGINSWITH %@", mode == "infinity" ? "ENDLESS" : "FIRST TO"),
                    object: summary)
                await fulfillment(of: [rule], timeout: 10)
                try await top()
                let current = (
                    viewport: app.scrollViews["readyRoomScroll"].frame, card: card.frame,
                    play: app.buttons["playRoom"].frame
                )
                print(
                    "Native ready geometry \(landscape ? "landscape" : "portrait") \(mode): viewport=\(current.viewport), card=\(current.card), play=\(current.play)"
                )
                if let baseline {
                    for pair in [
                        (current.viewport, baseline.viewport), (current.card, baseline.card),
                        (current.play, baseline.play),
                    ] {
                        XCTAssertEqual(pair.0.minX, pair.1.minX, accuracy: 0.5)
                        XCTAssertEqual(pair.0.minY, pair.1.minY, accuracy: 0.5)
                        XCTAssertEqual(pair.0.width, pair.1.width, accuracy: 0.5)
                        XCTAssertEqual(pair.0.height, pair.1.height, accuracy: 0.5)
                    }
                } else {
                    baseline = current
                }
                capture(app, name: "Native stable ready \(landscape ? "landscape" : "portrait") \(mode)")
            }
        }
        app.terminate()
    }

    /// Run on a disposable simulator with fresh app preferences. Existing
    /// installations deliberately preserve their saved callsigns and accounts.

    /// A temporary localhost protocol fixture emits the real additive packet;
    /// no product debug flag or gameplay event is needed to preview a notice.
    @MainActor
    func testPassiveGodlikeBirthNoticeDoesNotShiftOrRepeat() async throws {
        guard let server = ProcessInfo.processInfo.environment["LEQRA_NOTICE_TEST_SERVER"] else {
            throw XCTSkip("Requires the temporary local notice fixture.")
        }
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = [
            "-serverURL", server, "-callsign", "NOTICE PILOT", "-localCallsign", "NOTICE P2",
            "--public-session-test-namespace", publicSessionTestNamespace, "--skip-public-session-restore",
            "--test-extra-game-modes",
        ]
        app.launch()
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 10))
        selectPublic(true, in: app)
        play(in: app)
        let notice = app.staticTexts["godlikeSpawnNotice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 5))
        XCTAssertEqual(notice.label, "Bot 1 - Godlike spawned nearby. Watch out!")
        XCTAssertEqual(app.alerts.count, 0)
        let original = arena(in: app).frame
        capture(app, name: "Native passive Godlike birth portrait")
        XCUIDevice.shared.orientation = .landscapeLeft
        try await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertTrue(notice.exists)
        capture(app, name: "Native passive Godlike birth landscape")
        XCUIDevice.shared.orientation = .portrait
        try await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertEqual(arena(in: app).frame, original)
        let expired = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"), object: notice)
        await fulfillment(of: [expired], timeout: 10)
        XCTAssertEqual(arena(in: app).frame, original, "A passive overlay must never resize the arena")
        XCTAssertEqual(app.alerts.count, 0)
        app.terminate()
    }

    /// Opt in with TEST_RUNNER_LEQRA_RENDER_STRESS_UI=1 when running xcodebuild.
    /// The deterministic workload stays offline and never changes room rules.
    @MainActor
    func testAllPowerUpsWithStackedBuffsKeepNativeControlsResponsive() throws {
        guard ProcessInfo.processInfo.environment["LEQRA_RENDER_STRESS_UI"] == "1" else {
            throw XCTSkip("Opt in to the ten-power-up native renderer stress matrix.")
        }
        XCUIDevice.shared.orientation = .portrait
        for power in [
            "rapid", "scatter", "shield", "homing", "grenade", "speed", "laser", "cannon", "ghost", "starman",
            "regular",
        ] {
            let app = XCUIApplication()
            app.launchArguments = [
                "--native-performance-probe", "--probe-weapon", power,
                "--probe-bullets", "115", "--probe-buffs", "shield,speed,ghost", "--probe-pan",
            ]
            if power == "regular" { app.launchArguments.append("--probe-bounces") }
            app.launch()
            XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 15), power)
            XCTAssertTrue(app.staticTexts["pilotIdentity"].waitForExistence(timeout: 5), power)
            XCTAssertTrue(app.staticTexts["pilotIdentity"].label.contains("(P1)"), power)
            let stage = arena(in: app)
            XCTAssertTrue(app.frame.contains(stage.frame), power)
            let prefetched = expectation(description: power + " map prefetch")
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { prefetched.fulfill() }
            wait(for: [prefetched], timeout: 2)
            capture(
                app, name: "Native stacked-buff stress " + power + (power == "regular" ? " ricochets" : ""))
            pause(in: app)
            XCTAssertTrue(app.buttons["Resume"].isHittable, power)
            app.buttons["Resume"].tap()
            XCTAssertFalse(app.staticTexts["Paused"].exists, power)
            XCTAssertTrue(app.buttons["pauseGame"].isHittable, power)
            app.terminate()
        }
    }

    @MainActor
    func testAmmoDigitTransitionsKeepOutlinedCountsAboveEveryPowerIcon() async throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "--native-performance-probe", "--probe-weapon", "rapid", "--probe-bullets", "115",
            "--probe-buffs", "shield,speed", "--probe-badge-counts", "--probe-seconds", "8",
        ]
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 15))
        for frame in 0..<6 {
            try await Task.sleep(nanoseconds: 500_000_000)
            capture(app, name: "Outlined ammo transitions portrait \(frame)")
            XCTAssertTrue(app.buttons["pauseGame"].isHittable)
        }
        XCUIDevice.shared.orientation = .landscapeLeft
        for frame in 0..<6 {
            try await Task.sleep(nanoseconds: 500_000_000)
            capture(app, name: "Outlined ammo transitions landscape \(frame)")
            XCTAssertTrue(app.buttons["pauseGame"].isHittable)
        }
        XCTAssertEqual(app.alerts.count, 0)
        app.terminate()
    }

    @MainActor
    private func hardwareKey(_ key: String, in app: XCUIApplication) {
        let physicalKey = key == XCUIKeyboardKey.escape.rawValue ? "\u{1B}" : key
        app.typeKey(physicalKey, modifierFlags: [])
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let notNow = springboard.alerts.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 0.4), notNow.isHittable {
            let frame = notNow.frame
            springboard.coordinate(withNormalizedOffset: .zero).withOffset(
                CGVector(dx: frame.midX, dy: frame.midY)
            ).tap()
            app.typeKey(physicalKey, modifierFlags: [])
        }
    }

    @MainActor
    private func p2InputState(_ stage: XCUIElement) -> [String: Double] {
        let value = stage.value as? String ?? ""
        return Dictionary(
            uniqueKeysWithValues: value.split(separator: ",").compactMap { item in
                let pair = item.split(separator: "=", maxSplits: 1)
                guard pair.count == 2, let number = Double(pair[1]) else { return nil }
                return (String(pair[0]), number)
            })
    }

    @MainActor
    func testReadyRoomOffersOnlyEliminationByDefault() async throws {
        let app = try await launchPilot(extraModes: false)
        defer { app.terminate() }
        XCTAssertFalse(app.switches["publicInfinityToggle"].exists)
        XCTAssertEqual(app.staticTexts["brand"].label, "BOJI")
        XCTAssertTrue(app.buttons["房间大厅"].exists)
        XCTAssertTrue(app.buttons["回合排行榜"].exists)
        let settings = app.buttons["房间设置"]
        reveal(settings, in: app)
        settings.tap()
        XCTAssertTrue(app.buttons["规则"].exists)
        XCTAssertFalse(app.staticTexts["选择玩法"].exists)
        XCTAssertFalse(app.buttons["mode_ctf"].exists)
        play(in: app)
        XCTAssertTrue(app.buttons["pauseGame"].exists)
    }

    @MainActor
    private func launchPilot(callsign: String? = nil, arguments: [String] = [], extraModes: Bool = true)
        async throws -> XCUIApplication
    {
        let name = callsign ?? "SWIFT FOX " + publicSessionTestNamespace.suffix(4).uppercased()
        let app = launch(callsign: name, arguments: arguments, extraModes: extraModes)
        try await signIn(name: name, seat: 0, in: app)
        return app
    }

    @MainActor
    private func signIn(name: String, seat: Int, in app: XCUIApplication) async throws {
        guard let endpoint = ProcessInfo.processInfo.environment["LEQRA_NATIVE_FIXTURE_URL"],
            let server = URL(string: endpoint)
        else { throw XCTSkip("Run ci/ios.sh to launch the native platform fixture.") }
        let id = String(UUID().uuidString.prefix(8))
        let email = id + "@example.test"
        let open = app.buttons[seat == 0 ? "openAccount" : "openLocalAccount"]
        reveal(open, in: app)
        open.tap()
        let emailField = app.textFields["邮箱"]
        XCTAssertTrue(emailField.waitForExistence(timeout: 5))
        emailField.tap()
        emailField.typeText(email)
        let send = app.buttons["发送验证码"]
        reveal(send, in: app)
        send.tap()
        XCTAssertTrue(app.staticTexts["验证码已发送，十分钟内有效。"].waitForExistence(timeout: 10))
        var inbox = URLRequest(url: server.appendingPathComponent("_fixture/mailbox"))
        inbox.httpMethod = "POST"
        inbox.setValue("application/json", forHTTPHeaderField: "Content-Type")
        inbox.httpBody = try JSONEncoder().encode(["email": email])
        let (data, response) = try await URLSession.shared.data(for: inbox)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let code = try XCTUnwrap(JSONDecoder().decode([String: String].self, from: data)["code"])
        let codeField = app.textFields["六位验证码"]
        reveal(codeField, in: app)
        codeField.tap()
        codeField.typeText(code)
        let verify = app.buttons["登录"]
        reveal(verify, in: app)
        verify.tap()
        let nameField = app.textFields["呼号"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 10))
        nameField.tap()
        nameField.typeText(name)
        let save = app.buttons["保存呼号"]
        reveal(save, in: app)
        save.tap()
        XCTAssertTrue(app.staticTexts["呼号已保存。"].waitForExistence(timeout: 10))
        app.buttons["关闭 平台账号"].tap()

    }

    @MainActor
    private func launch(callsign: String? = nil, arguments: [String] = [], extraModes: Bool = true)
        -> XCUIApplication
    {
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        let env = ProcessInfo.processInfo.environment
        let server = env["LEQRA_NATIVE_FIXTURE_URL"] ?? env["LEQRA_TEST_SERVER"] ?? "http://127.0.0.1:18081"
        // Argument-domain defaults override writes, so mutable settings are
        // deliberately read and restored inside the test instead.
        let name = callsign ?? "SWIFT FOX " + publicSessionTestNamespace.suffix(4).uppercased()
        app.launchArguments =
            [
                "-serverURL", server, "-callsign", name,
                "--public-session-test-namespace", publicSessionTestNamespace,
                "--skip-public-session-restore",
            ] + arguments
        if extraModes { app.launchArguments.append("--test-extra-game-modes") }
        app.launch()
        let keyboardAlert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons[
            "Not Now"]
        if keyboardAlert.exists, keyboardAlert.isHittable {
            let frame = keyboardAlert.frame
            XCUIApplication(bundleIdentifier: "com.apple.springboard").coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
        }
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 10))
        if extraModes { XCTAssertTrue(app.switches["publicInfinityToggle"].exists) }
        return app
    }

    @MainActor
    func testGuestCanSignInForRoomPlayWithRankedEntryClosed() {
        let app = launch(extraModes: false)
        defer { app.terminate() }
        XCTAssertFalse(app.buttons["joinHumanRanked"].exists)
        XCTAssertFalse(app.buttons["休闲联机匹配"].exists)
        XCTAssertTrue(app.buttons["房间大厅"].exists)
        for entry in ["playRoom", "创建公开房间"] {
            let button = app.buttons[entry]
            reveal(button, in: app)
            button.tap()
            XCTAssertTrue(app.textFields["邮箱"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["发送验证码"].exists)
            XCTAssertTrue(app.buttons["登录"].exists)
            XCTAssertFalse(app.buttons["pauseGame"].exists)
            app.buttons["关闭 平台账号"].tap()
        }
    }

    @MainActor
    func testOfflineTouchPauseAndFrameRateSettings() async throws {
        let app = try await launchPilot()
        selectPublic(false, in: app)
        selectMode("infinity", in: app)
        play(in: app)
        XCTAssertTrue(app.staticTexts["pilotIdentity"].label.contains("SWIFT FOX"))
        XCTAssertTrue(app.staticTexts["pilotIdentity"].label.contains("(P1)"))
        exerciseControls(in: app)
        capture(app, name: "Native Infinity portrait controls")

        pause(in: app)
        let measured = app.staticTexts["frameRateValue"]
        XCTAssertTrue(measured.waitForExistence(timeout: 5))
        print("Native playing frame rate before pause: \(measured.label), \(measured.value ?? "")")
        app.buttons["操作设置"].tap()
        let soundVolume = app.sliders["Sound volume"]
        let soundVolumeValue = app.staticTexts["soundVolumeValue"]
        XCTAssertTrue(soundVolume.waitForExistence(timeout: 5))
        XCTAssertTrue(soundVolumeValue.exists)
        guard let initialVolume = Int(soundVolumeValue.label.replacingOccurrences(of: "%", with: "")),
            (0...100).contains(initialVolume)
        else {
            XCTFail("Sound volume must expose a percentage between 0 and 100.")
            return
        }
        // A fresh-install job can assert the default without placing an
        // immutable argument-domain override over the user's preference.
        if let expected = ProcessInfo.processInfo.environment["LEQRA_EXPECT_INITIAL_SOUND_VOLUME"].flatMap(
            Int.init)
        {
            XCTAssertEqual(initialVolume, expected)
        }
        print("Initial native sound volume: \(initialVolume)%")
        // A retry after a failed gesture can restore the preference captured
        // by the first run, without changing the app's defaults domain.
        let restoreVolume =
            ProcessInfo.processInfo.environment["LEQRA_RESTORE_SOUND_VOLUME"].flatMap(Int.init)
            ?? initialVolume
        XCTAssertTrue((0...100).contains(restoreVolume))
        for percentage in [0, 100, restoreVolume] {
            soundVolume.adjust(toNormalizedSliderPosition: CGFloat(percentage) / 100)
            print(
                "Sound volume adjustment requested \(percentage)%, label \(soundVolumeValue.label), slider \(soundVolume.value ?? "nil"), frame \(soundVolume.frame)"
            )
            if soundVolumeValue.label != "\(percentage)%",
                let actual = Int(soundVolumeValue.label.replacingOccurrences(of: "%", with: ""))
            {
                // XCTest's normalized slider gesture can stop a few pixels
                // short of an endpoint. Drag the actual thumb past that edge.
                let width = soundVolume.frame.width
                let thumb = (15 + max(0, width - 30) * CGFloat(actual) / 100) / max(1, width)
                let target =
                    percentage == 0
                    ? -0.04
                    : percentage == 100
                        ? 1.04
                        : (15 + max(0, width - 30) * CGFloat(percentage) / 100) / max(1, width)
                soundVolume.coordinate(withNormalizedOffset: CGVector(dx: thumb, dy: 0.5))
                    .press(
                        forDuration: 0.05,
                        thenDragTo: soundVolume.coordinate(
                            withNormalizedOffset: CGVector(dx: target, dy: 0.5)),
                        withVelocity: .slow, thenHoldForDuration: 0.1)
            }
            let changed = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "label == %@", "\(percentage)%"), object: soundVolumeValue)
            XCTAssertEqual(
                XCTWaiter.wait(for: [changed], timeout: 5), .completed,
                "Sound volume must reach \(percentage)% after adjusting its native slider; actual: \(soundVolumeValue.label)."
            )
            XCTAssertTrue(app.buttons["关闭 操作设置"].isHittable)
        }
        capture(app, name: "Native sound-volume settings")
        let highRate = app.switches["启用 120 FPS 高帧率"]
        XCTAssertTrue(highRate.waitForExistence(timeout: 5))
        guard let initialRate = highRate.value as? String, ["0", "1"].contains(initialRate) else {
            XCTFail("A native frame-rate switch must expose its on/off state.")
            return
        }
        setSwitch(highRate, to: initialRate == "1" ? "0" : "1")
        setSwitch(highRate, to: initialRate)
        app.buttons["关闭 操作设置"].tap()
        app.buttons["Resume"].tap()
        XCTAssertFalse(app.staticTexts["Paused"].exists)

        let enterFullscreen = app.buttons["进入全屏"]
        XCTAssertTrue(enterFullscreen.isHittable)
        enterFullscreen.tap()
        XCTAssertTrue(app.buttons["退出全屏"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.frame.contains(arena(in: app).frame))
        XCTAssertTrue(app.buttons["pauseGame"].isHittable)
        app.buttons["退出全屏"].tap()
        XCTAssertTrue(enterFullscreen.waitForExistence(timeout: 5))

        XCUIDevice.shared.orientation = .landscapeLeft
        waitForOrientation(app, landscape: true)
        XCTAssertTrue(app.buttons["pauseGame"].isHittable)
        XCTAssertTrue(app.frame.contains(app.buttons["pauseGame"].frame))
        exerciseControls(in: app)
        print("Landscape app frame: \(app.frame), native arena: \(arena(in: app).frame)")
        capture(app, name: "Native Infinity landscape controls")
        pause(in: app)
        XCTAssertTrue(app.buttons["Resume"].isHittable)
        app.buttons["Resume"].tap()

        XCUIDevice.shared.orientation = .portrait
        waitForOrientation(app, landscape: false)
        XCTAssertTrue(app.buttons["pauseGame"].isHittable)
        leaveGame(in: app)
        capture(app, name: "Native room")
    }

    @MainActor
    func testOfflineFixedModesUseNativeArenaAndReturnToReadyRoom() async throws {
        let app = try await launchPilot()
        selectPublic(false, in: app)
        for mode in ["elimination", "ctf", "koth", "survival"] {
            selectMode(mode, in: app)
            XCTAssertFalse(app.staticTexts["READY ROOM."].exists)
            XCTAssertFalse(app.staticTexts["arenaTitle"].exists)
            play(in: app)
            XCTAssertTrue(app.staticTexts["pilotIdentity"].label.contains("SWIFT FOX"))
            exerciseControls(in: app, fixedPortrait: true)
            capture(app, name: "Native \(mode) arena")
            leaveGame(in: app)
        }
    }

    @MainActor
    func testPublicInfinityStandingsAndLeave() async throws {
        try requireOnlineTestServer()
        let app = try await launchPilot()
        selectPublic(true, in: app)
        play(in: app)
        XCTAssertTrue(app.staticTexts["pilotIdentity"].label.contains("SWIFT FOX"))
        capture(app, name: "Native public Infinity")
        let leaderboard = app.buttons.matching(NSPredicate(format: "label == 'LEADERBOARD'")).firstMatch
        leaderboard.tap()
        XCTAssertTrue(app.staticTexts["+1 per kill, -1 per death"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["pauseGame"].isHittable)
        capture(app, name: "Native in-arena public standings")
        leaderboard.tap()
        XCTAssertFalse(app.staticTexts["+1 per kill, -1 per death"].exists)
        leaveGame(in: app)
    }

    /// Run alone against a fresh disposable database so this unique pilot
    /// appears in the public top ten. The separate Keychain service never touches a user's
    /// normal recovery credential, even on a connected physical device.
    @MainActor
    func testPublicInfinityColdRelaunchRestoresIdentityAndExitStopsAutomaticRejoin() async throws {
        guard ProcessInfo.processInfo.environment["LEQRA_PUBLIC_RECOVERY_UI"] == "1" else {
            throw XCTSkip("Opt in to authenticated public Infinity cold-launch recovery.")
        }
        try requireOnlineTestServer()
        try await prepareRunnerLocalNetworkAccess()
        let name = "REC " + UUID().uuidString.prefix(8).uppercased()
        let app = try await launchPilot(callsign: name)
        let namespaceIndex =
            try XCTUnwrap(app.launchArguments.firstIndex(of: "--public-session-test-namespace")) + 1
        let otherNamespace = publicSessionTestNamespace + "-other"
        defer {
            app.terminate()
            app.launchArguments += ["--skip-public-session-restore", "--reset-public-session-test-store"]
            for namespace in [publicSessionTestNamespace, otherNamespace] {
                app.launchArguments[namespaceIndex] = namespace
                app.launch()
                _ = app.buttons["playRoom"].waitForExistence(timeout: 10)
                app.terminate()
            }
        }
        selectPublic(true, in: app)
        play(in: app)
        XCTAssertFalse(
            app.alerts.firstMatch.exists,
            "Authenticated recovery requires successful Keychain storage; use a signed simulator build.")
        let original = try await publicLeader(named: name)
        app.terminate()

        app.launchArguments.removeAll { $0 == "--skip-public-session-restore" }
        app.launch()
        XCTAssertTrue(
            app.buttons["pauseGame"].waitForExistence(timeout: 20),
            "An active public session must reopen without tapping PLAY.")
        XCTAssertTrue(app.staticTexts["pilotIdentity"].label.contains(name))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        let recovered = try await publicLeader(named: name)
        XCTAssertEqual(
            recovered.id, original.id,
            "The Keychain bearer must recover the original identity; matching callsigns do not authenticate.")

        leaveGame(in: app)
        app.terminate()
        app.launch()
        XCTAssertTrue(
            app.buttons["playRoom"].waitForExistence(timeout: 10),
            "Explicit Exit must clear automatic-rejoin intent.")
        XCTAssertFalse(app.buttons["pauseGame"].exists)
        selectPublic(true, in: app)
        play(in: app)
        let deliberateRejoin = try await publicLeader(named: name)
        XCTAssertEqual(
            deliberateRejoin.id, original.id,
            "Explicit Exit retains the authenticated identity for a later deliberate PLAY.")
        leaveGame(in: app)

        app.terminate()
        app.launchArguments[namespaceIndex] = otherNamespace
        app.launch()
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 10))
        for online in [false, true] {
            selectPublic(online, in: app)
            let play = app.buttons["playRoom"]
            reveal(play, in: app)
            play.tap()
            XCTAssertTrue(app.textFields["邮箱"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["pauseGame"].exists)
            app.buttons["关闭 平台账号"].tap()
        }
    }

    private struct PublicLeader {
        let id: Int
    }

    @MainActor
    private func prepareRunnerLocalNetworkAccess(activate: Bool = true) async throws {
        #if !targetEnvironment(simulator)
            let address = try XCTUnwrap(ProcessInfo.processInfo.environment["LEQRA_TEST_SERVER"])
            let base = try XCTUnwrap(URL(string: address))
            let runnerID = try XCTUnwrap(Bundle.main.bundleIdentifier)
            let runner = XCUIApplication(bundleIdentifier: runnerID)
            if activate {
                runner.activate()
                XCTAssertTrue(runner.wait(for: .runningForeground, timeout: 5))
            }

            // iOS cannot present the runner's first local-network prompt while
            // leqra is in front. Establish this permission before testing recovery.
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 5
            configuration.timeoutIntervalForResource = 5
            let session = URLSession(configuration: configuration)
            defer { session.invalidateAndCancel() }
            let endpoint = base.appendingPathComponent("api/build")
            let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            for attempt in 0..<3 {
                let request = Task { try await session.data(from: endpoint) }
                await Task.yield()
                let alert = springboard.alerts.firstMatch
                if alert.waitForExistence(timeout: 2),
                    alert.label.localizedCaseInsensitiveContains("local network")
                        || alert.staticTexts.matching(
                            NSPredicate(format: "label CONTAINS[c] 'local network'")
                        ).count > 0
                {
                    let allow = alert.buttons["Allow"]
                    XCTAssertTrue(allow.exists, "The runner's local-network prompt must offer Allow.")
                    if allow.exists { allow.tap() }
                }
                do {
                    let (_, response) = try await request.value
                    let http = try XCTUnwrap(response as? HTTPURLResponse)
                    XCTAssertEqual(
                        http.statusCode, 200, "The UI test runner must reach the disposable server.")
                    return
                } catch let error as URLError
                    where attempt < 2
                    && [.notConnectedToInternet, .networkConnectionLost, .timedOut].contains(error.code)
                {
                    // The first request can fail before the permission is granted.
                    try await Task.sleep(nanoseconds: 250_000_000)
                }
            }
        #endif
    }

    @MainActor
    private func publicLeader(named name: String) async throws -> PublicLeader {
        let address = try XCTUnwrap(ProcessInfo.processInfo.environment["LEQRA_NATIVE_FIXTURE_URL"])
        let base = try XCTUnwrap(URL(string: address))
        let endpoint = base.appendingPathComponent("api/infinity")
        let deadline = Date().addingTimeInterval(10)
        repeat {
            let (data, _) = try await URLSession.shared.data(from: endpoint)
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            if let leaders = object["leaders"] as? [[String: Any]],
                let leader = leaders.first(where: { $0["name"] as? String == name }),
                let id = leader["id"] as? Int
            {
                return PublicLeader(id: id)
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        } while Date() < deadline
        XCTFail("The unique recovery pilot must appear in the disposable server's public standings.")
        throw NSError(domain: "leqraUITests", code: 1)
    }

    @MainActor
    func testPrivateInfinityReturnsToRoomWithLocalIdentityThenStartsFixedMatch() async throws {
        try requireOnlineTestServer()
        let app = try await launchPilot()
        selectPublic(false, in: app)
        selectMode("infinity", in: app)
        let share = app.buttons["分享联机房间 ↗"]
        reveal(share, in: app)
        share.tap()
        XCTAssertTrue(
            app.staticTexts["roomCodeValue"].waitForExistence(timeout: 15),
            "The local Go server must be listening on port 18081.")
        let roomCode = app.staticTexts["roomCodeValue"].label
        selectPublic(false, in: app)
        openPlayers(in: app)
        XCTAssertTrue(app.staticTexts["localRoomIdentity"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["localRoomIdentity"].label.contains("SWIFT FOX"))
        reveal(app.buttons["Add bot"], in: app)
        app.buttons["Add bot"].tap()
        play(in: app)
        capture(app, name: "Native private Infinity portrait")
        pause(in: app)
        reveal(app.buttons["Leave game"], in: app)
        app.buttons["Leave game"].tap()
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 10))
        XCTAssertTrue(
            app.staticTexts["roomCodeValue"].exists, "Exiting Infinity must retain its source private room.")
        XCTAssertEqual(app.staticTexts["roomCodeValue"].label, roomCode)
        openPlayers(in: app)
        XCTAssertTrue(app.staticTexts["localRoomIdentity"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["localRoomIdentity"].label.contains("SWIFT FOX"))
        play(in: app)
        pause(in: app)
        app.buttons["Return to room"].tap()
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 10))
        openPlayers(in: app)
        XCTAssertTrue(
            app.staticTexts["localRoomIdentity"].waitForExistence(timeout: 5),
            "Room IDs must be restored after Infinity assigns its arena tank ID.")

        selectMode("elimination", in: app)
        play(in: app)
        capture(app, name: "Native online fixed-maze match")
        pause(in: app)
        app.buttons["Return to room"].tap()
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 10))
        openPlayers(in: app)
        XCTAssertTrue(app.staticTexts["localRoomIdentity"].waitForExistence(timeout: 5))
        reveal(app.buttons["离开房间"], in: app)
        app.buttons["离开房间"].tap()
        XCTAssertTrue(app.switches["publicInfinityToggle"].waitForExistence(timeout: 5))
    }

    private func requireOnlineTestServer() throws {
        #if !targetEnvironment(simulator)
            guard let server = ProcessInfo.processInfo.environment["LEQRA_TEST_SERVER"],
                !server.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else {
                throw XCTSkip("Physical-device online tests require LEQRA_TEST_SERVER.")
            }
        #endif
    }

    @MainActor
    private func selectPublic(_ enabled: Bool, in app: XCUIApplication) {
        let toggle = app.switches["publicInfinityToggle"]
        reveal(toggle, in: app)
        let target = enabled ? "1" : "0"
        if toggle.value as? String != target { setSwitch(toggle, to: target) }
    }

    @MainActor
    private func selectMode(_ mode: String, in app: XCUIApplication) {
        let choice = app.buttons["mode_" + mode]
        if !choice.exists {
            let settings = app.buttons["房间设置"]
            reveal(settings, in: app)
            settings.tap()
        }
        reveal(choice, in: app)
        choice.tap()
    }

    @MainActor
    private func openPlayers(in app: XCUIApplication) {
        guard app.buttons["玩家与机器人"].value as? String != "Expanded" else { return }
        let players = app.buttons["玩家与机器人"]
        reveal(players, in: app)
        players.tap()
    }

    @MainActor
    private func play(in app: XCUIApplication) {
        let button = app.buttons["playRoom"]
        reveal(button, in: app)
        let enabled = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "enabled == true"), object: button)
        XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 5), .completed)
        button.tap()
        XCTAssertTrue(app.buttons["pauseGame"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["pilotIdentity"].waitForExistence(timeout: 5))
    }

    @MainActor
    private func pause(in app: XCUIApplication) {
        app.buttons["pauseGame"].tap()
        XCTAssertTrue(app.staticTexts["Paused"].waitForExistence(timeout: 5))
    }

    @MainActor
    private func leaveGame(in app: XCUIApplication) {
        pause(in: app)
        reveal(app.buttons["Leave game"], in: app)
        app.buttons["Leave game"].tap()
        XCTAssertTrue(app.buttons["playRoom"].waitForExistence(timeout: 5))
    }

    @MainActor
    private func arena(in app: XCUIApplication) -> XCUIElement {
        let element = app.descendants(matching: .any)["arenaStage"].firstMatch
        XCTAssertTrue(element.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(element.frame.width, 100)
        XCTAssertGreaterThan(element.frame.height, 100)
        return element
    }

    @MainActor
    private func revealTabletHeaderItem(_ item: XCUIElement, in lane: XCUIElement) {
        for trailing in [false, true] {
            for _ in 0..<8 {
                let viewport = lane.frame
                let frame = item.frame
                let edge = trailing ? frame.maxX : frame.minX
                if edge >= viewport.minX - 1 && edge <= viewport.maxX + 1 { break }
                let delta = viewport.midX - edge
                let direction: CGFloat = delta > 0 ? 1 : -1
                let distance = min(viewport.width * 0.6, max(24, abs(delta)))
                let center = lane.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
                center.withOffset(CGVector(dx: -direction * distance / 2, dy: 0))
                    .press(
                        forDuration: 0.05,
                        thenDragTo: center.withOffset(CGVector(dx: direction * distance / 2, dy: 0)),
                        withVelocity: .slow, thenHoldForDuration: 0.1)
            }
            let viewport = lane.frame.insetBy(dx: -1, dy: -1)
            let edge = trailing ? item.frame.maxX : item.frame.minX
            XCTAssertGreaterThanOrEqual(edge, viewport.minX, "Reachable leading/trailing header edge")
            XCTAssertLessThanOrEqual(edge, viewport.maxX, "Reachable leading/trailing header edge")
        }
        if item.elementType == .button { XCTAssertTrue(item.isHittable) }
    }

    @MainActor
    private func assertTabletRows(
        in app: XCUIApplication, stage: XCUIElement, ready: Bool, context: String
    ) {
        let header = app.descendants(matching: .any)["gameHeader"].firstMatch
        let brand = app.staticTexts["brand"]
        XCTAssertFalse(header.staticTexts["TANK ARENA"].exists, context)
        XCTAssertLessThanOrEqual(header.frame.height, 58, "One compact tablet header row: " + context)
        let rowY = brand.frame.midY
        for identifier in ["arenaTitle", "gameScore"] {
            let item = app.descendants(matching: .any)[identifier].firstMatch
            XCTAssertTrue(item.exists, context + " " + identifier)
            XCTAssertEqual(item.frame.midY, rowY, accuracy: 2, context + " " + identifier)
            XCTAssertLessThanOrEqual(item.frame.height, 18, context + " " + identifier)
        }
        let fps = header.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'fps:'")).firstMatch
        XCTAssertTrue(fps.exists, context)
        XCTAssertEqual(fps.frame.midY, rowY, accuracy: 2, context + " FPS")
        let action = ready ? header.buttons["操作设置"] : app.buttons["pauseGame"]
        XCTAssertEqual(action.frame.midY, rowY, accuracy: 2, context + " header action")
        if !ready {
            let identity = app.staticTexts["pilotIdentity"]
            let pilotY = identity.frame.midY
            for identifier in ["pilotAmmo", "pilotWeapon", "pilotReadiness"] {
                let item = app.descendants(matching: .any)[identifier].firstMatch
                XCTAssertTrue(item.exists, context + " " + identifier)
                XCTAssertEqual(item.frame.midY, pilotY, accuracy: 2, context + " " + identifier)
                XCTAssertLessThanOrEqual(item.frame.maxY, stage.frame.minY + 1, context + " " + identifier)
            }
            XCTAssertLessThanOrEqual(
                stage.frame.minY - header.frame.maxY, 60, "One compact pilot row: " + context)
        }
    }

    @MainActor
    private func exerciseControls(in app: XCUIApplication, fixedPortrait: Bool = false) {
        let frame = arena(in: app).frame
        let bottom = fixedPortrait ? 59.5 : 67.5
        let stickX = frame.minX + (fixedPortrait ? 93 : 84)
        let fireX = frame.maxX - (fixedPortrait ? 85.5 : 63.5)
        let y = frame.maxY - bottom
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let stick = origin.withOffset(CGVector(dx: stickX, dy: y))
        let target = origin.withOffset(CGVector(dx: stickX + 25, dy: y - 25))
        XCTAssertTrue(app.frame.contains(CGPoint(x: stickX, y: y)))
        XCTAssertTrue(app.frame.contains(CGPoint(x: fireX, y: y)))
        stick.press(forDuration: 0.05, thenDragTo: target, withVelocity: .slow, thenHoldForDuration: 0.2)
        origin.withOffset(CGVector(dx: fireX, dy: y)).press(forDuration: 0.2)
        XCTAssertTrue(app.buttons["pauseGame"].isHittable)
    }

    @MainActor
    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        let modal = app.scrollViews["modalScroll"]
        let ready = app.scrollViews["readyRoomScroll"]
        let pause = app.scrollViews.containing(.button, identifier: "Leave game").firstMatch
        let scroll = modal.exists ? modal : pause.exists ? pause : ready.exists ? ready : app
        for attempt in 0..<8 {
            let before = element.frame
            let viewport = scroll.frame.intersection(app.frame).insetBy(dx: 4, dy: 8)
            guard !viewport.isEmpty else { break }
            if element.isHittable && viewport.contains(before) { return }
            if scroll.frame.insetBy(dx: -1, dy: -1).contains(before) { return }
            if viewport.contains(before) {
                let settled = XCTNSPredicateExpectation(
                    predicate: NSPredicate(format: "hittable == true"), object: element)
                if XCTWaiter.wait(for: [settled], timeout: 1) == .completed { return }
                print(
                    "Visible but not hittable: \(element.identifier), element \(before), viewport \(viewport)"
                )
                capture(app, name: "Visible but unreachable " + element.identifier)
                break
            }
            let upward = before.midY > viewport.midY
            let distance = min(viewport.height * 0.48, max(65, abs(before.midY - viewport.midY)))
            // Use the card's empty left padding. Centered swipes can begin on
            // a field; right-edge drags can grab the native scroll indicator
            // and move the content in the opposite direction.
            let x = viewport.minX + min(14, viewport.width / 6)
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let startY = viewport.midY + (upward ? distance / 2 : -distance / 2)
            let endY = viewport.midY - (upward ? distance / 2 : -distance / 2)
            origin.withOffset(CGVector(dx: x, dy: startY))
                .press(
                    forDuration: 0.08, thenDragTo: origin.withOffset(CGVector(dx: x, dy: endY)),
                    withVelocity: .slow, thenHoldForDuration: 0.15)
            print(
                "Reveal \(attempt) \(element.identifier), before \(before), after \(element.frame), hittable \(element.isHittable), viewport \(viewport)"
            )
        }
        if !element.isHittable {
            print(
                "Unreachable element: \(element.debugDescription), frame \(element.frame), scroll \(scroll.frame)"
            )
        }
        XCTAssertTrue(element.isHittable)
    }

    @MainActor
    private func capture(_ app: XCUIApplication, name: String) {
        // Local Xcode runs retain screenshots. Set TEST_RUNNER_LEQRA_UI_SCREENSHOTS=0
        // to skip these optional captures.
        guard ProcessInfo.processInfo.environment["LEQRA_UI_SCREENSHOTS"] != "0" else { return }
        // Application screenshots can crop a rotated UIKit window using its
        // portrait backing dimensions. Capture the display to retain the full
        // native landscape surface, including controls at both screen edges.
        let screenshot = XCUIScreen.main.screenshot()
        let raster = screenshot.image
        print(
            "Screenshot \(name): app \(app.frame), image \(raster.size), pixels \(raster.cgImage?.width ?? 0)x\(raster.cgImage?.height ?? 0), orientation \(raster.imageOrientation.rawValue)"
        )
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    private func waitForOrientation(_ app: XCUIApplication, landscape: Bool) {
        let changed = expectation(
            for: NSPredicate { _, _ in
                (app.frame.width > app.frame.height) == landscape
            }, evaluatedWith: nil)
        wait(for: [changed], timeout: 10)
        let showcase = app.descendants(matching: .any)["showcaseStage"].firstMatch
        let split = app.descendants(matching: .any)["secondaryArenaStage"].firstMatch
        let stage = showcase.exists ? showcase : app.descendants(matching: .any)["arenaStage"].firstMatch
        guard stage.exists, !app.scrollViews["modalScroll"].exists else { return }
        let resized = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                guard stage.exists else { return false }
                let frame = stage.frame
                return (split.exists || (frame.width > frame.height) == landscape)
                    && app.frame.contains(frame)
            }, object: stage)
        let result = XCTWaiter.wait(for: [resized], timeout: 10)
        if result != .completed {
            let stageExists = stage.exists
            let frame = stageExists ? stage.frame : .zero
            print(
                "Orientation did not settle: landscape=\(landscape), app=\(app.frame), stageExists=\(stageExists), stage=\(frame), splitExists=\(split.exists)"
            )
            capture(app, name: "Orientation did not settle")
        }
        XCTAssertEqual(result, .completed)
    }

    @MainActor
    private func assertStatusAboveArena(in app: XCUIApplication) {
        let stage = arena(in: app)
        let header = app.buttons["pauseGame"]
        XCTAssertTrue(app.staticTexts["pilotIdentity"].waitForExistence(timeout: 5))
        for suffix in ["", "P2"] {
            let identity = app.staticTexts["pilotIdentity" + suffix]
            guard identity.exists else { continue }
            XCTAssertGreaterThanOrEqual(identity.frame.minY, header.frame.maxY)
            for id in ["pilotIdentity", "pilotAmmo", "pilotReadiness"] {
                let element = app.descendants(matching: .any)[id + suffix].firstMatch
                XCTAssertTrue(element.exists)
                XCTAssertLessThanOrEqual(
                    element.frame.maxY, stage.frame.minY + 1,
                    "Pilot status must stay above the arena and touch controls")
                XCTAssertTrue(app.frame.contains(element.frame))
            }
        }
    }

    @MainActor
    private func setSwitch(_ element: XCUIElement, to value: String) {
        let descendant = element.switches.firstMatch
        let control = descendant.exists ? descendant : element
        print("Toggling native switch from \(element.value ?? "nil") to \(value), frame \(control.frame)")
        control.tap()
        let changed = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", value), object: element)
        XCTAssertEqual(
            XCTWaiter.wait(for: [changed], timeout: 5), .completed,
            "The switch must change after tapping it; actual value: \(element.value ?? "nil")")
    }
}
