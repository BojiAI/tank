package main

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"time"
)

var roundBoardID = regexp.MustCompile(`^[A-Za-z0-9_-]{16,80}$`)

func (a *App) registerRoundHTTP(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/rounds/leaderboard", a.withReadBudget(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		s := a.hub.rounds
		if s == nil {
			http.Error(w, "战绩榜暂不可用。", 503)
			return
		}
		q := r.URL.Query()
		mode, source, kind := q.Get("mode"), q.Get("source"), q.Get("kind")
		participantID := q.Get("participantId")
		if kind == "" {
			kind = "all"
		}
		if mode == "" {
			mode = "all"
		}
		if source == "" {
			source = "online"
		}
		offset := 0
		var err error
		if raw := q.Get("offset"); raw != "" {
			offset, err = strconv.Atoi(raw)
		}
		if err != nil || offset < 0 || (q.Get("game_id") != "" && q.Get("game_id") != s.game) ||
			(mode != "all" && !supportedRoundMode(mode)) || (source != "all" && source != "local" && source != "online") ||
			(kind != "all" && kind != "human" && kind != "agent" && kind != "script") || (participantID != "" && (!roundBoardID.MatchString(participantID) || offset != 0)) {
			http.Error(w, "无效的榜单筛选条件。", 400)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		list, more, err := s.leaderboardContext(ctx, roundPageKey{mode, source, kind}, offset, participantID)
		if err != nil {
			http.Error(w, "无法读取战绩。", 503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"gameId": s.game, "entries": list, "hasMore": more})
	}))
	mux.HandleFunc("POST /api/rounds/local", a.importLocalRounds)
}

func (a *App) importLocalRounds(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if a.hub.rounds == nil || a.platform == nil {
		http.Error(w, "战绩服务暂不可用。", 503)
		return
	}
	if r.Header.Get("Origin") != "" && !validOrigin(r, a.origins) {
		http.Error(w, "来源无效。", 403)
		return
	}
	source := a.requestSource(r)
	if !a.reserve(source, time.Now()) {
		http.Error(w, "请稍后重试。", 429)
		return
	}
	defer a.release(source)
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media != "application/json" {
		http.Error(w, "请发送 JSON。", 415)
		return
	}
	var body struct {
		Events []struct {
			ID, Mode, Result string
			Combat           *roundCombat `json:"combat"`
		} `json:"events"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 40<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&body) != nil || dec.Decode(new(any)) != io.EOF || len(body.Events) == 0 || len(body.Events) > 100 {
		http.Error(w, "无效的回合记录。", 400)
		return
	}
	tx, err := a.hub.rounds.db.Begin()
	if err != nil {
		a.hub.rounds.noteLocalFailure(err)
		http.Error(w, "无法保存战绩。", 503)
		return
	}
	defer tx.Rollback()
	p, err := a.platform.owner(tx, platformBearer(r))
	if err != nil {
		if pe, ok := err.(*platformError); ok {
			accountError(w, pe.status, pe.code, pe.message)
		} else {
			http.Error(w, "无法验证身份。", 503)
		}
		return
	}
	batch := make([]roundRecord, 0, len(body.Events))
	const maxLocalCombatCount = 1_000_000
	for _, e := range body.Events {
		c := e.Combat
		if !roundBoardID.MatchString(e.ID) || !supportedRoundMode(e.Mode) || !validRoundRecord(e.Result, c) ||
			(c != nil && (c.Deaths > maxLocalCombatCount || c.TeamKills > maxLocalCombatCount || c.Eliminations > maxLocalCombatCount)) {
			http.Error(w, "无效的回合记录。", 400)
			return
		}
		batch = append(batch, roundRecord{participant: p.AccountID, id: e.ID, mode: e.Mode, result: e.Result, combat: c})
	}
	if err = a.hub.rounds.save(tx, "local", batch); err != nil {
		a.hub.rounds.noteLocalFailure(err)
		http.Error(w, "无法保存战绩。", 503)
		return
	}
	if err = tx.Commit(); err != nil {
		a.hub.rounds.noteLocalFailure(err)
		http.Error(w, "无法保存战绩。", 503)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]int{"accepted": len(batch)})
}
