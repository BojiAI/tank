package main

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	releaseassets "leqra"
)

func scriptAction(t *testing.T, h *Hub, c *Client, kind, source string) {
	t.Helper()
	action(t, h, c, map[string]any{"type": kind, "room": c.room.Code, "member": c.player.Member, "source": source, "model": "test-model"})
}

func TestCELGuideDescribesControlsAndQueriesWithoutSupplyingAPilot(t *testing.T) {
	guide := releaseassets.BotGuide
	for name, function := range scriptEnv.Functions() {
		for _, overload := range function.OverloadDecls() {
			if strings.HasPrefix(overload.ID(), "leqra_arena_") && !strings.Contains(guide, "arena."+name+"(") {
				t.Errorf("participant guide is missing the registered query %s", name)
			}
		}
	}
	for _, field := range []string{"observation", "memory", "forward", "reverse", "left", "right", "fire", "aimOnly", "stickX", "stickY", "aimX", "aimY"} {
		if !strings.Contains(guide, "`"+field+"`") {
			t.Errorf("participant guide is missing %s", field)
		}
	}
	for _, block := range strings.Split(guide, "\n```cel\n")[1:] {
		source, _, closed := strings.Cut(block, "\n```")
		if !closed || strings.TrimSpace(source) != "{}" {
			t.Fatal("participant guide contains a prewritten CEL example")
		}
	}
}

func TestScriptDriverSamplesAndLatchesControlsAcrossLives(t *testing.T) {
	// Toggle a test signal at a chosen clock tick. This exercises the sampling
	// interval and press edges independently of any particular driving strategy.
	program, err := compileScript(fmt.Sprintf(`{"fire": observation.tick %% %d == 0, "stickX": 1, "aimX": 1}`, scriptTickInterval+1))
	if err != nil {
		t.Fatal(err)
	}
	g := battle(2)
	g.Tick = 0
	s := newStrategyDriver(program)
	var frame strategyFrame
	input, err := s.controls(g, &frame, 0, 7)
	if err != nil || !input.Fire || !input.FirePressed || input.Seq != 7 || input.AimX != 1 || input.StickX != 1 {
		t.Fatalf("unexpected first control %+v, %v", input, err)
	}
	for i := 1; i < scriptTickInterval; i++ {
		g.Tick++
		input, err = s.controls(g, &frame, 0, 7)
		if err != nil || !input.Fire || input.FirePressed {
			t.Fatalf("unexpected held control at tick %d: %+v, %v", g.Tick, input, err)
		}
	}
	g.Tick++
	input, err = s.controls(g, &frame, 0, 7)
	if err != nil || input.Fire || input.StickX != 1 {
		t.Fatalf("expected the new signal at the next sample: %+v, %v", input, err)
	}
	g.Tick++
	g.Tanks[0].SpawnSerial++
	input, err = s.controls(g, &frame, 0, 7)
	if err != nil || !input.FirePressed {
		t.Fatalf("expected a fresh sample and press in the new life: %+v, %v", input, err)
	}
}

func TestScriptRuntimeLimitsAndInputTypes(t *testing.T) {
	for _, source := range []string{
		"", strings.Repeat(" ", maxScriptBytes+1), "{", "1", "observation.self",
		`{"fire": 1}`, `{"fire": true, "fire": false}`, `{"seq": 999}`, `{"snapAim":true}`,
		`{"fire": size([1, observation.tick, 3]) > 0}`, `{"fire": "a".matches(".*")}`,
		`{"fire": observation.world == observation.world}`,
		`cel.bind(a, {"a": 1}, {"fire": a.a == 1})`,
	} {
		if _, err := compileScript(source); err == nil {
			t.Fatalf("accepted invalid source %q", source)
		}
	}
	obs := map[string]any{"values": make([]int, 100), "nonFinite": math.Inf(1), "name": "test"}
	for _, source := range []string{
		`{"fire": observation.name}`, `{"aimX": observation.nonFinite}`, `{"left": observation.missing}`,
		`{"fire": size(observation.values + observation.values) > 0}`,
		`{"fire": size(observation.name + observation.name) > 0}`,
	} {
		program, err := compileScript(source)
		if err != nil {
			t.Fatalf("expected a dynamically checked script, got %v for %q", err, source)
		}
		if _, _, err := evaluateScript(program, obs, nil, nil); err == nil {
			t.Fatalf("accepted invalid or over-budget control %q", source)
		}
	}
	budgeted, err := compileScript(`{"fire": observation.values.all(x, observation.values.all(y, x == y + 0))}`)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := evaluateScript(budgeted, obs, nil, nil); err == nil || !strings.Contains(err.Error(), "cost limit") {
		t.Fatalf("expected the runtime cost limit, got %v", err)
	}
	program, err := compileScript(`{"left": true, "stickX": 10, "stickY": -10, "aimY": 5.0}`)
	if err != nil {
		t.Fatal(err)
	}
	input, _, err := evaluateScript(program, obs, nil, nil)
	if err != nil || !input.Left || input.AimY != 1 || math.Abs(math.Hypot(input.StickX, input.StickY)-1) > 1e-9 {
		t.Fatalf("script axes and buttons didn't use normal control limits: %+v, %v", input, err)
	}
}

func TestLargeScriptUploadUsesItsOwnMessageLimit(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	c, now := clients[0], time.Now()
	controls := "\n{\"forward\":true}"
	source := "//" + strings.Repeat("\"", maxScriptBytes-2-len(controls)) + controls
	packet, err := json.Marshal(clientMessage{
		Type: "script_upload", RoomCode: r.Code, Member: c.player.Member, Source: source,
	})
	if err != nil || len(packet) <= maxMessage || len(packet) > maxScriptMessageBytes {
		t.Fatalf("expected a full-size script in the upload envelope: size=%d error=%v", len(packet), err)
	}
	if err := h.handle(c, packet, now); err != nil || c.player.script == nil {
		t.Fatalf("a full-size script could not be installed: %v, %v", err, drain(c))
	}
	installed := c.player.script
	scriptAction(t, h, c, "script_upload", source+" ")
	if !hasError(c, "bad_script") || c.player.script != installed {
		t.Fatal("an oversized CEL source replaced the installed strategy")
	}
	wire := h.roomWire(r)
	if wire.ScriptLimit != maxScriptBytes || wire.ScriptMessageLimit != maxScriptMessageBytes {
		t.Fatalf("room advertised the wrong upload limits: %d, %d", wire.ScriptLimit, wire.ScriptMessageLimit)
	}
	for _, message := range []string{
		`{"type":"ping"}` + strings.Repeat(" ", maxMessage),
		string(packet) + strings.Repeat(" ", maxScriptMessageBytes-len(packet)+1),
	} {
		err := h.handle(c, []byte(message), now)
		if closeError, ok := err.(*wsError); !ok || closeError.code != 1009 {
			t.Fatalf("expected a message-size error, got %v", err)
		}
	}
}

func TestCELProjectileViewReportsTruncationAndKeepsOrder(t *testing.T) {
	g := battle(2)
	owner := g.Tanks[0]
	g.Bullets = []*Bullet{nil, {Dead: true}}
	for id := range maxScriptBullets {
		g.Bullets = append(g.Bullets, &Bullet{ID: id, Owner: 1, Life: 1})
	}
	g.Bullets = append(g.Bullets, &Bullet{
		ID: maxScriptBullets, Owner: owner.ID, Kind: "grenade", AmmoEpoch: owner.AmmoEpoch, Life: 1,
	})
	var frame strategyFrame
	view := frame.observation(g, owner)
	bullets := view["bullets"].(*scriptBulletList).observations()
	if len(bullets) != maxScriptBullets || view["bulletCount"] != maxScriptBullets+1 {
		t.Fatalf("bad projectile count: %d visible, %v total", len(bullets), view["bulletCount"])
	}
	for i, bullet := range bullets {
		if bullet["id"] != i {
			t.Fatalf("script projectile %d was reordered: %v", i, bullet)
		}
	}
	if view["self"].(map[string]any)["grenadeActive"] != true {
		t.Fatal("projectile truncation hid control of an active grenade")
	}
	g.Bullets = nil
	g.Tick++
	if current := frame.observation(g, owner); current["bulletCount"] != 0 ||
		len(current["bullets"].(*scriptBulletList).inlineBullets) != 0 {
		t.Fatal("a fresh observation reported old projectiles")
	}
}

func TestUploadedScriptsControlOnlyTheirOwners(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	host, guest := clients[0], clients[1]
	hostID, guestID := host.player.ID, guest.player.ID
	drain(host)
	drain(guest)
	action(t, h, guest, map[string]any{"type": "script_upload", "room": r.Code, "member": host.player.Member, "player": hostID, "source": `{"fire": true}`})
	if !hasError(guest, "not_owned") || host.player.script != nil {
		t.Fatal("a guest took over another player's seat")
	}
	readyAll(t, h, clients)
	source := `{"forward": true, "fire": true}`
	scriptAction(t, h, host, "script_upload", source)
	scriptAction(t, h, guest, "script_upload", `{"reverse": true}`)
	if host.player.script == nil || guest.player.script == nil || guest.player.Ready {
		t.Fatalf("scripts weren't attached or readiness wasn't reset: %v %v", drain(host), drain(guest))
	}
	for _, msg := range drain(guest) {
		if _, found := msg["source"]; found {
			t.Fatal("script source was sent to a room participant")
		}
	}
	old := host.player.script
	scriptAction(t, h, host, "script_upload", `{"fire": 1}`)
	if !hasError(host, "bad_script") || host.player.script != old {
		t.Fatal("invalid replacement removed the active strategy")
	}
	if wire := h.roomWire(r); wire.ScriptLimit != maxScriptBytes || wire.Players[0].Script != "active" || wire.Players[1].Script != "active" {
		t.Fatalf("room did not advertise uploaded scripts: %+v", wire)
	}
	readyAll(t, h, clients)
	advanceRoomStart(t, h, host.room)
	if r.Game.Phase != "countdown" {
		t.Fatalf("room could not start: %v", drain(host))
	}
	g := r.Game
	openArena(g)
	g.spatial = nil
	g.Phase = "playing"
	g.Tanks[hostID].X, g.Tanks[hostID].Y, g.Tanks[hostID].Angle = 120, 100, 0
	g.Tanks[guestID].X, g.Tanks[guestID].Y, g.Tanks[guestID].Angle = 320, 250, 0
	for _, t := range []*Tank{g.Tanks[hostID], g.Tanks[guestID]} {
		t.Invulnerable, t.SpawnProtected = 0, false
	}
	action(t, h, host, map[string]any{"type": "input", "seq": 10, "reverse": true})
	action(t, h, guest, map[string]any{"type": "input", "seq": 10, "forward": true, "fire": true})
	h.tick(time.Now())
	if g.Tanks[hostID].X <= 120 || g.Tanks[guestID].X >= 320 || len(g.Bullets) != 1 || g.Bullets[0].Owner != hostID {
		t.Fatalf("wrong outcomes from independent scripts: host x %.1f, guest x %.1f, bullets %v", g.Tanks[hostID].X, g.Tanks[guestID].X, g.Bullets)
	}
	scriptAction(t, h, guest, "script_remove", "")
	if !hasError(guest, "script_unavailable") || guest.player.script == nil {
		t.Fatal("script could be removed mid-match")
	}
	action(t, h, host, map[string]any{"type": "lobby"})
	scriptAction(t, h, guest, "script_remove", "")
	action(t, h, guest, map[string]any{"type": "input", "seq": 11, "forward": true})
	if guest.player.script != nil || !guest.player.Input.Forward || guest.player.Input.Seq != 11 {
		t.Fatal("removing the script didn't return the seat to manual input")
	}
}

func TestManualLocalPilotCanFightUploadedStrategy(t *testing.T) {
	h := newHub(4)
	controller := fakeClient()
	h.addClient(controller)
	action(t, h, controller, map[string]any{
		"type": "publish", "code": "Solo script duel",
		"roster": []SeatSpec{{Kind: "human", Name: "SCRIPT"}, {Kind: "local", Name: "PILOT"}},
	})
	r := controller.room
	if r == nil || r.Players[1] == nil || r.Players[1].Kind != "local" {
		t.Fatal("two-seat room was not published", drain(controller))
	}
	scriptAction(t, h, controller, "script_upload", `{"forward": true, "fire": true}`)
	h.tick(controller.player.scriptReadyAt)
	if r.Players[0].script == nil || !canStart(r) {
		t.Fatal("script versus local player was not ready to start", drain(controller))
	}
	r.Game.Rules.PickupRate = "off"
	advanceRoomStart(t, h, controller.room)
	g := r.Game
	if g.Phase != "countdown" {
		t.Fatal("the two-seat duel did not enter countdown", drain(controller))
	}
	openArena(g)
	g.Phase = "playing"
	for id, tank := range g.Tanks {
		if tank != nil {
			tank.X, tank.Y, tank.Angle = 220, 100+float64(id)*168, 0
			tank.Invulnerable, tank.SpawnProtected = 0, false
		}
	}
	action(t, h, controller, map[string]any{"type": "input", "seq": 11, "reverse": true})
	action(t, h, controller, map[string]any{"type": "input", "player": 1, "seq": 1, "reverse": true, "fire": true})
	h.tick(time.Now())
	script, manual := g.Tanks[0], g.Tanks[1]
	if script.X <= 220 || script.Ack != 0 || script.ShotSerial != 1 ||
		manual.X >= 220 || manual.Ack != 1 || manual.ShotSerial != 1 {
		t.Fatalf("shared socket mixed up scripted and manual controls: P1 x=%v ack=%d shots=%d, P2 x=%v ack=%d shots=%d",
			script.X, script.Ack, script.ShotSerial, manual.X, manual.Ack, manual.ShotSerial)
	}
}

func TestScriptFailureStopsControlsAndOnlyReportsOnce(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	c := clients[0]
	scriptAction(t, h, c, "script_upload", `{"fire": observation.missing}`)
	g := battle(2)
	r.Game = g
	id, startingX := c.player.ID, g.Tanks[c.player.ID].X
	drain(c)
	now := time.Now()
	h.tick(now)
	h.tick(now.Add(17 * time.Millisecond))
	reports := 0
	for _, msg := range drain(c) {
		if msg["type"] == "script_status" && msg["status"] == "failed" {
			reports++
		}
	}
	if reports != 1 || !c.player.script.runner.failed || g.Tanks[id].X != startingX || len(g.Bullets) != 0 {
		t.Fatalf("script failure did not stay neutral: reports %d, tank x %.1f, bullets %d", reports, g.Tanks[id].X, len(g.Bullets))
	}
}

func TestScriptUploadsRequireFixedRoomAndActiveSeat(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	host, guest := clients[0], clients[1]
	r.Game.Rules.Infinity = true
	scriptAction(t, h, host, "script_upload", `{"fire": true}`)
	if !hasError(host, "script_unavailable") || h.roomWire(r).ScriptLimit != 0 {
		t.Fatal("strategy upload was exposed in Infinity")
	}
	r.Game.Rules.Infinity = false
	action(t, h, guest, map[string]any{"type": "spectate", "spectating": true})
	if !guest.player.Spectating {
		t.Fatal("fixture failed to move the guest to spectator")
	}
	scriptAction(t, h, guest, "script_upload", `{"fire": true}`)
	if !hasError(guest, "script_unavailable") {
		t.Fatal("spectator could upload a control script")
	}
}

func TestCELCompilesLargerPoliciesWithinTheStaticNodeLimit(t *testing.T) {
	// A balanced expression tests total work independently of nesting depth.
	var expression func(int) string
	expression = func(leaves int) string {
		if leaves == 1 {
			return "1"
		}
		half := leaves / 2
		return "(" + expression(half) + "+" + expression(leaves-half) + ")"
	}
	source := func(leaves int) string { return `{"memory":{"value":` + expression(leaves) + "}}" }
	const validLeaves = maxScriptNodes / 2
	program, err := compileScript(source(validLeaves))
	if err != nil {
		t.Fatal(err)
	}
	if _, memory, err := evaluateScript(program, nil, nil, nil); err != nil || memory["value"] != int64(validLeaves) {
		t.Fatalf("expanded strategy did not run: %v, %v", memory, err)
	}
	if _, err := compileScript(source(validLeaves + 1)); err == nil || !strings.Contains(err.Error(), fmt.Sprint(maxScriptNodes)) {
		t.Fatalf("expected the static node limit, got %v", err)
	}
}
