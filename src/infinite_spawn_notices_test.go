package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func noticeBoss(a *infiniteArena, number int, x, y float64) *infinitePilot {
	a.publicBotLives = 63
	bot := a.addPilot("Bot", true, 0, 0, 1, 3)
	bot.ambientNumber = number
	bot.X, bot.Y = x, y
	bot.publicBotName()
	a.recordHardSpawn(bot)
	return bot
}

func TestHardSpawnNoticesUseBirthLocationTTLAndBothLocalSeats(t *testing.T) {
	now := time.Unix(100, 0)
	a := newSeededInfiniteArena(37)
	primary, local := a.joinSeats(partySnapshotClient(), infiniteSeat{name: "Pilot"}, &infiniteSeat{name: "Wing"}, 0, now)
	primary.X, primary.Y, local.X, local.Y = 0, 0, 10000, 0
	bot := noticeBoss(a, 1, local.X+hardSpawnNoticeRange, local.Y)
	if len(a.hardSpawns) != 1 || a.hardSpawns[0].Name != "Bot 1 - Hard" {
		t.Fatal("true boss birth lacked its original raw name")
	}
	event := a.hardSpawns[0]
	if !primary.nearHardSpawn(event, now.Add(7*time.Second)) {
		t.Fatal("P2-only proximity did not warn its controller")
	}
	local.X -= .001
	if primary.nearHardSpawn(event, now) {
		t.Fatal("notice escaped the exact 12-cell radius")
	}
	local.X += .001
	if primary.nearHardSpawn(event, now.Add(8*time.Second)) {
		t.Fatal("notice outlived eight real seconds")
	}
	if primary.nearHardSpawn(event, now.Add(-time.Nanosecond)) {
		t.Fatal("future birth notice appeared early")
	}
	bot.X, bot.Y = 0, 0
	if a.hardSpawns[0].x != event.x || a.hardSpawns[0].y != event.y || !a.hardSpawns[0].at.Equal(now) {
		t.Fatal("moving the body rewrote its birth coordinates/time")
	}
	data, _ := json.Marshal(event)
	if strings.Contains(string(data), `"x"`) || strings.Contains(string(data), `"at"`) || strings.Contains(string(data), `"y"`) || !strings.Contains(string(data), `"spawnSerial"`) {
		t.Fatal("spawn event exposed private state or lost life identity", string(data))
	}
}

func TestHardSpawnNoticeMembershipSeparatesOtherwiseSharedSnapshots(t *testing.T) {
	now := time.Unix(100, 0)
	a := newSeededInfiniteArena(37)
	nearClient, farClient := partySnapshotClient(), partySnapshotClient()
	near, far := a.join(nearClient, "Near", now), a.join(farClient, "Far", now)
	near.X, near.Y, far.X, far.Y = 0, 0, -cellSize, 0
	bot := noticeBoss(a, 1, hardSpawnNoticeRange, 0)
	a.broadcast()
	nearState, farState := readPartySnapshot(t, nearClient), readPartySnapshot(t, farClient)
	if len(nearState.Tanks) != len(farState.Tanks) || len(nearState.HardSpawns) != 1 || len(farState.HardSpawns) != 0 {
		t.Fatal("cached view leaked or dropped a nearby spawn notice", len(nearState.HardSpawns), len(farState.HardSpawns))
	}
	if nearState.HardSpawns[0].ID != bot.ID || nearState.HardSpawns[0].Spawn != bot.Spawn {
		t.Fatal("snapshot did not identify the actual boss life")
	}
	a.clock = now.Add(8 * time.Second)
	a.broadcast()
	if len(readPartySnapshot(t, nearClient).HardSpawns) != 0 || len(readPartySnapshot(t, farClient).HardSpawns) != 0 || len(a.hardSpawns) != 0 {
		t.Fatal("expired birth persisted in encoded snapshots")
	}
}

func TestHardSpawnNoticesOnlyTrackTruePublicBossLives(t *testing.T) {
	now := time.Unix(100, 0)
	a := newSeededInfiniteArena(37)
	human := a.join(partySnapshotClient(), "Pilot", now)
	bot := noticeBoss(a, 1, 0, 0)
	a.recordHardSpawn(bot)
	if len(a.hardSpawns) != 1 {
		t.Fatal("same true life was recorded more than once")
	}
	first := a.hardSpawns[0]
	human.X, human.Y = 10000, 10000
	a.spawn(bot, human.X, human.Y, 3, 6)
	if len(a.hardSpawns) != 1 || a.hardSpawns[0].Spawn != first.Spawn || human.nearHardSpawn(first, now) {
		t.Fatal("offscreen relocation created a new near-birth warning")
	}
	// A parked boss cannot reappear on an ordinary encounter slot.
	for i, p := range a.pilots {
		if p == bot {
			a.parkAmbientBot(i)
			break
		}
	}
	a.nextBot = a.tick
	a.populate()
	if bot.HP != 0 || len(a.hardSpawns) != 0 {
		t.Fatal("ordinary opportunity reactivated a boss or retained its warning")
	}
	a.publicBotLives = 127
	a.clock = now.Add(time.Second)
	a.nextBot = a.tick
	a.populate()
	if bot.HP == 0 || len(a.hardSpawns) != 1 || a.hardSpawns[0].Spawn != bot.Spawn || a.hardSpawns[0].at != now.Add(time.Second) {
		t.Fatal("matching Hard opportunity lacked its new life warning")
	}

	a.connected = 0
	a.trimRoamingBots()
	if len(a.hardSpawns) != 0 {
		t.Fatal("parked boss retained a stale spawn warning")
	}
	private := newRoomInfiniteArena(defaultRules(), nil)
	private.clock = now
	private.connected = 1
	p := private.addPilot("Custom", true, 0, 0, 1, 3)
	p.botLevel = infiniteBotLevel("hard")
	p.ambientNumber = 1
	private.recordHardSpawn(p)
	if len(private.hardSpawns) != 0 {
		t.Fatal("private/custom boss emitted a public spawn warning")
	}
	private.recordHardSpawn(human)
	if len(private.hardSpawns) != 0 {
		t.Fatal("human emitted a boss warning")
	}
}

func TestHardSpawnNoticeHistoryIsBoundedAndLifeDeduplicated(t *testing.T) {
	a := newSeededInfiniteArena(37)
	a.clock = time.Unix(100, 0)
	a.connected = 1
	bot := noticeBoss(a, 1, 0, 0)
	for range 40 {
		bot.Spawn++
		a.clock = a.clock.Add(time.Millisecond)
		a.recordHardSpawn(bot)
		a.recordHardSpawn(bot)
	}
	if len(a.hardSpawns) != infiniteHardNoticeLimit || a.hardSpawns[len(a.hardSpawns)-1].Spawn != bot.Spawn {
		t.Fatal("spawn history was unbounded or not deduplicated")
	}
}
