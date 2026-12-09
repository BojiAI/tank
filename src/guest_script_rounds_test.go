package main

import "testing"

// Drive the same program as an invited guest and as a script-library bot,
// then replace only the guest's program for the following match.
func TestArchivedScriptRoundAttributionAcrossSeatsAndMatches(t *testing.T) {
	app, f, accounts := roundFixture(t)
	h := app.hub
	var err error
	h.ranked, err = openRankedStore(f.db)
	if err != nil {
		t.Fatal(err)
	}
	account := accounts[0]
	hostSession, err := f.issueGameSession(rankedGame, account.Session, false)
	if err != nil {
		t.Fatal(err)
	}
	host := fakeClient()
	h.addClient(host)
	mmAction(t, h, host, map[string]any{"type": "create", "game_session": hostSession.GameSession})
	room := host.room
	invite := hostedRoomArgs{RoomCode: room.Code, InviteToken: guestInviteForTest(t, h, host)}
	joinGuest := func() string {
		t.Helper()
		return callHostedForTest(t, h, "join_guest_room", "", invite)["seat_token"].(string)
	}
	upload := func(token, source string) map[string]any {
		t.Helper()
		return callHostedForTest(t, h, "upload_cel_script", token, hostedRoomArgs{Source: source, Model: "Guest Model"})
	}
	const original = `{"forward":true}`
	guest := joinGuest()
	receipt := upload(guest, original)
	var originalID string
	if err := f.db.QueryRow("SELECT id FROM ranked_guest_scripts WHERE source=?", original).Scan(&originalID); err != nil {
		t.Fatal(err)
	}
	if receipt["script_participant_id"] != originalID {
		t.Fatal("guest receipt did not identify its archived program")
	}
	if err := h.addLibraryScript(h.ranked, account.AccountID, account.Session, room.Code, originalID); err != nil {
		t.Fatal(err)
	}
	// A bound Agent using the same source still earns its own result.
	agent, key := f.bindAgent(t, account)
	boundSession, err := f.issueGameSession(rankedGame, key, true)
	if err != nil {
		t.Fatal(err)
	}
	bound := fakeClient()
	h.addClient(bound)
	mmAction(t, h, bound, map[string]any{"type": "join", "code": room.Code, "game_session": boundSession.GameSession})
	scriptAction(t, h, bound, "script_upload", original)
	if bound.player == nil || bound.player.script == nil {
		t.Fatal("bound Agent did not load its own strategy")
	}
	joinGuest() // A manually driven guest must stay off the permanent board.
	begin := func() {
		h.startPreparedMatch(room, f.clock)
		room.Game.Phase = "playing"
		room.Game.roundAt, room.Game.rounds = f.clock, h.rounds
	}
	begin()
	guestID := receipt["tank_id"].(int)
	var library *Player
	for _, p := range room.Players {
		if p != nil && p.libraryScriptID == originalID {
			library = p
		}
	}
	if library == nil {
		t.Fatal("archived program did not take a library seat")
	}
	const replacement = `{"reverse":true}`
	queued := upload(guest, replacement)
	waiter := joinGuest()
	late := upload(waiter, `{"fire":true}`)
	if late["waiting_for_next_match"] != true || late["script_participant_id"] != nil {
		t.Fatal("late guest unexpectedly joined the active roster")
	}
	room.Game.eliminateTank(room.Game.Tanks[library.ID], guestID)
	room.Game.finishRound(guestID)
	h.rounds.flush(f.clock)
	standings := func() map[string]roundStanding {
		t.Helper()
		rows, _, err := h.rounds.leaderboard("all", "online", 0)
		if err != nil {
			t.Fatal(err)
		}
		items := make(map[string]roundStanding, len(rows))
		for _, row := range rows {
			items[row.ParticipantID] = row
		}
		return items
	}
	first := standings()
	shared := first[originalID]
	if len(first) != 3 || first[agent.AgentID].Losses != 1 || first[account.AccountID].Losses != 1 ||
		shared.Kind != "script" || shared.Wins != 1 || shared.Losses != 1 || shared.CombatRounds != 2 ||
		shared.Combat == nil || *shared.Combat != (roundCombat{Deaths: 1, Eliminations: 1}) {
		t.Fatalf("unexpected first round standings: %+v; shared combat: %+v", first, shared.Combat)
	}

	room.Game.Phase, room.Game.roundFence = "matchOver", nil
	promoteRoomScripts(room, f.clock)
	updated := room.Players[guestID]
	var replacementID string
	if err := f.db.QueryRow("SELECT id FROM ranked_guest_scripts WHERE source=?", replacement).Scan(&replacementID); err != nil {
		t.Fatal(err)
	}
	if queued["script_participant_id"] != originalID || queued["next_script_participant_id"] != replacementID ||
		updated.script.archiveID != replacementID || replacementID == originalID {
		t.Fatal("promotion lost the new script's archived identity")
	}
	begin()
	// A departing seat keeps its combat without acquiring the round's result.
	room.Game.eliminateTank(room.Game.Tanks[bound.player.ID], guestID)
	h.expirePlayer(room, guestID)
	room.Game.finishRound(-1)
	h.rounds.flush(f.clock)
	second := standings()
	partial := second[replacementID]
	if len(second) != 4 || partial.Rounds != 0 || partial.Combat == nil || partial.Combat.Eliminations != 1 ||
		second[originalID].Rounds != 3 || second[originalID].Draws != 1 {
		t.Fatalf("unexpected second round standings: %+v; departed combat: %+v", second, partial.Combat)
	}
}
