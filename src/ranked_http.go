package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"
)

func (a *App) registerRankedHTTP(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/ranked/leaderboard", a.withReadBudget(a.rankedData))
	mux.HandleFunc("GET /api/ranked/record", a.withReadBudget(a.rankedData))
}

func (a *App) rankedData(w http.ResponseWriter, r *http.Request) {
	s := a.hub.ranked
	if s == nil {
		http.Error(w, "排位暂不可用。", http.StatusServiceUnavailable)
		return
	}
	q := r.URL.Query()
	game, category := q.Get("game_id"), q.Get("category")
	if game == "" {
		game = rankedGame
	}
	if game != rankedGame || !validRankCategory(category) {
		http.Error(w, "请选择游戏及排位类别。", http.StatusBadRequest)
		return
	}
	offset := 0
	if raw := q.Get("offset"); raw != "" {
		var err error
		offset, err = strconv.Atoi(raw)
		if err != nil || offset < 0 {
			http.Error(w, "无效的页码。", http.StatusBadRequest)
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	payload := map[string]any{"gameId": game, "category": category}
	var err error
	if r.URL.Path == "/api/ranked/leaderboard" {
		payload["entries"], err = s.leaderboard(ctx, game, category, offset)
	} else {
		id := q.Get("participant_id")
		if id == "" || len(id) > 128 {
			http.Error(w, "请选择参赛身份。", http.StatusBadRequest)
			return
		}
		payload["standing"], payload["matches"], err = s.record(ctx, game, category, id, offset)
	}
	if err != nil {
		http.Error(w, "无法读取排位记录。", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(payload)
}

func (s *rankedStore) leaderboard(ctx context.Context, game, category string, offset int) ([]rankStanding, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT "+s.publicRankColumns+` FROM ranked_standings WHERE game=? AND category=?
		ORDER BY tier DESC,stars DESC,reached,participant LIMIT 100 OFFSET ?`, game, category, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []rankStanding{}
	for rows.Next() {
		p, err := readRankStanding(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, p)
	}
	return list, rows.Err()
}
func (s *rankedStore) record(ctx context.Context, game, category, id string, offset int) (rankStanding, []rankedResult, error) {
	// Return a coherent snapshot if settlement commits during this request.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return rankStanding{}, nil, err
	}
	defer tx.Rollback()
	p, err := readRankStanding(tx.QueryRowContext(ctx, "SELECT "+s.publicRankColumns+" FROM ranked_standings WHERE game=? AND category=? AND participant=?", game, category, id))
	if errors.Is(err, sql.ErrNoRows) {
		p = rankStanding{ParticipantID: id, Rating: 1500, TierName: rankedTiers[0]}
		return p, []rankedResult{}, nil
	}
	if err != nil {
		return p, nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT m.result FROM ranked_tickets t JOIN ranked_matches m ON m.left_ticket=t.id OR m.right_ticket=t.id
		WHERE t.game=? AND t.category=? AND t.participant=? AND m.result IS NOT NULL ORDER BY t.created DESC,m.id LIMIT 25 OFFSET ?`, game, category, id, offset)
	if err != nil {
		return p, nil, err
	}
	defer rows.Close()
	list := []rankedResult{}
	for rows.Next() {
		var blob string
		var res rankedResult
		if err := rows.Scan(&blob); err != nil {
			return p, nil, err
		}
		if err := json.Unmarshal([]byte(blob), &res); err != nil {
			return p, nil, err
		}
		list = append(list, res)
	}
	return p, list, rows.Err()
}
