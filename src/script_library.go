package main

import (
	"database/sql"
	"errors"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

const scriptLibraryPageSize = 25

var (
	errScriptLibraryForbidden = &platformError{403, "script_library_forbidden", "此账号没有游客脚本库权限。"}
	errScriptLibraryMissing   = &platformError{404, "script_missing", "脚本不存在。"}
	errScriptLibraryRoom      = &platformError{409, "room_unavailable", "请在自己主持的联机固定迷宫房间准备阶段添加脚本。"}
)

type libraryScript struct {
	ID       string         `json:"id"`
	Name     string         `json:"name"`
	Disabled bool           `json:"disabled"`
	Created  int64          `json:"created"`
	Models   []libraryModel `json:"models"`
}

type libraryScriptDetail struct {
	libraryScript
	Source string `json:"source"`
}

type libraryModel struct {
	Name      string   `json:"name"`
	Harnesses []string `json:"harnesses"`
}

func scriptLibraryAccess(accountID string) bool {
	for _, id := range strings.Split(os.Getenv("LEQRA_SCRIPT_ADMIN_ACCOUNTS"), ",") {
		if accountID != "" && accountID == strings.TrimSpace(id) {
			return true
		}
	}
	return false
}

func scriptLibraryRoute[T any](mux *http.ServeMux, a *App, method, path string, run func(*rankedStore, platformAccount, *http.Request, T) (any, error)) {
	platformRoute(mux, a, method, "script-library"+path, func(p *platformStore, r *http.Request, v T) (any, error) {
		account, err := p.account(p.db, platformBearer(r))
		if err != nil {
			return nil, err
		}
		allowed := scriptLibraryAccess(account.AccountID)
		if path == "/access" {
			return map[string]bool{"allowed": allowed && a.hub.ranked != nil}, nil
		}
		if !allowed {
			return nil, errScriptLibraryForbidden
		}
		if a.hub.ranked == nil {
			return nil, &platformError{503, "unavailable", "脚本库暂时不可用。"}
		}
		return run(a.hub.ranked, account, r, v)
	})
}

func (a *App) registerScriptLibrary(mux *http.ServeMux) {
	scriptLibraryRoute[struct{}](mux, a, "GET", "/access", nil)
	scriptLibraryRoute(mux, a, "GET", "", func(s *rankedStore, _ platformAccount, r *http.Request, _ struct{}) (any, error) {
		offset := 0
		if raw := r.URL.Query().Get("offset"); raw != "" {
			var err error
			offset, err = strconv.Atoi(raw)
			if err != nil || offset < 0 {
				return nil, errPlatformRequest
			}
		}
		return s.scriptLibraryPage(offset)
	})
	scriptLibraryRoute(mux, a, "GET", "/detail", func(s *rankedStore, _ platformAccount, r *http.Request, _ struct{}) (any, error) {
		return s.scriptLibraryDetail(r.URL.Query().Get("id"))
	})
	scriptLibraryRoute(mux, a, "POST", "/update", func(s *rankedStore, _ platformAccount, _ *http.Request, v struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Disabled *bool  `json:"disabled"`
	}) (any, error) {
		name := cleanCallsign(v.Name)
		if name == "" || v.Disabled == nil {
			return nil, errPlatformRequest
		}
		a.hub.mu.Lock()
		defer a.hub.mu.Unlock()
		result, err := s.db.Exec("UPDATE ranked_guest_scripts SET name=?, disabled=? WHERE id=?", name, *v.Disabled, v.ID)
		if err != nil {
			return nil, err
		}
		n, err := result.RowsAffected()
		if err == nil && n == 0 {
			return nil, errScriptLibraryMissing
		}
		return nil, err
	})
	scriptLibraryRoute(mux, a, "POST", "/add", func(s *rankedStore, account platformAccount, r *http.Request, v struct {
		ID   string `json:"id"`
		Room string `json:"room"`
	}) (any, error) {
		return nil, a.hub.addLibraryScript(s, account.AccountID, platformBearer(r), v.Room, v.ID)
	})
}

func (s *rankedStore) scriptLibraryPage(offset int) (any, error) {
	rows, err := s.db.Query(`
		WITH scripts AS (
			SELECT id,name,disabled,created FROM ranked_guest_scripts
			ORDER BY created DESC,id LIMIT ? OFFSET ?
		)
		SELECT scripts.id,scripts.name,scripts.disabled,scripts.created,COALESCE(m.model,''),COALESCE(h.harness,''),
			COALESCE(r.rating,1500),COALESCE(r.tier,0),COALESCE(r.stars,0)
		FROM scripts
		LEFT JOIN ranked_guest_script_models AS m ON m.script=scripts.id
		LEFT JOIN ranked_guest_script_harnesses AS h ON h.script=m.script AND h.model=m.model
		LEFT JOIN ranked_standings AS r ON r.game=? AND r.category=? AND r.participant=scripts.id
		ORDER BY scripts.created DESC,scripts.id,m.model,h.harness`, scriptLibraryPageSize+1, offset, rankedGame, "cel")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type listedScript struct {
		libraryScript
		Rating   float64 `json:"rating"`
		TierName string  `json:"tierName"`
		Stars    int     `json:"stars"`
	}
	page := struct {
		Scripts []listedScript `json:"scripts"`
		More    bool           `json:"more"`
	}{Scripts: make([]listedScript, 0, scriptLibraryPageSize)}
	for rows.Next() {
		var script listedScript
		var model, harness string
		var tier int
		if err := rows.Scan(&script.ID, &script.Name, &script.Disabled, &script.Created, &model, &harness, &script.Rating, &tier, &script.Stars); err != nil {
			return nil, err
		}
		n := len(page.Scripts)
		if n == 0 || page.Scripts[n-1].ID != script.ID {
			if n == scriptLibraryPageSize {
				page.More = true
				break
			}
			script.Models = []libraryModel{}
			if tier >= 0 && tier < len(rankedTiers) {
				script.TierName = rankedTiers[tier]
			}
			page.Scripts = append(page.Scripts, script)
		}
		page.Scripts[len(page.Scripts)-1].addModelMetadata(model, harness)
	}
	return page, rows.Err()
}

func (s *rankedStore) scriptLibraryRecord(id string) (libraryScriptDetail, error) {
	var d libraryScriptDetail
	err := s.db.QueryRow("SELECT id,name,disabled,created,source FROM ranked_guest_scripts WHERE id=?", id).
		Scan(&d.ID, &d.Name, &d.Disabled, &d.Created, &d.Source)
	if errors.Is(err, sql.ErrNoRows) {
		err = errScriptLibraryMissing
	}
	return d, err
}

func (s *rankedStore) scriptLibraryDetail(id string) (libraryScriptDetail, error) {
	detail, err := s.scriptLibraryRecord(id)
	if err != nil {
		return detail, err
	}
	rows, err := s.db.Query(`SELECT models.model,COALESCE(h.harness,'')
		FROM ranked_guest_script_models AS models
		LEFT JOIN ranked_guest_script_harnesses AS h ON h.script=models.script AND h.model=models.model
		WHERE models.script=? ORDER BY models.model,h.harness`, id)
	if err != nil {
		return detail, err
	}
	defer rows.Close()
	detail.Models = []libraryModel{}
	for rows.Next() {
		var model, harness string
		if err := rows.Scan(&model, &harness); err != nil {
			return detail, err
		}
		detail.addModelMetadata(model, harness)
	}
	return detail, rows.Err()
}

func (s *libraryScript) addModelMetadata(model, harness string) {
	if model == "" {
		return
	}
	if n := len(s.Models); n == 0 || s.Models[n-1].Name != model {
		s.Models = append(s.Models, libraryModel{Name: model, Harnesses: []string{}})
	}
	if harness != "" {
		i := len(s.Models) - 1
		s.Models[i].Harnesses = append(s.Models[i].Harnesses, harness)
	}
}

func (h *Hub) libraryScriptSeat(r *Room, accountID, scriptID string) (int, error) {
	if r == nil || !r.fixedPartyRoom() || !r.setupOpen() || r.Game.roundFence != nil {
		return -1, errScriptLibraryRoom
	}
	host := r.member(r.Host)
	if !socketLive(host) || host.identity.AccountID != accountID || !h.validRoomConnection(host.Client) {
		return -1, errScriptLibraryRoom
	}
	for _, p := range r.Players {
		if p != nil && p.libraryScriptID == scriptID {
			return -1, &platformError{409, "script_already_seated", "此脚本已在房间内。"}
		}
	}
	slot := r.freeJoinSeat()
	if slot < 0 {
		return -1, &platformError{409, "room_full", "房间参赛席位已满。"}
	}
	if h.scriptSlotsFull() {
		return -1, &platformError{409, "script_capacity", "脚本席位暂时已满。"}
	}
	return slot, nil
}

func (h *Hub) addLibraryScript(s *rankedStore, accountID, session, code, id string) error {
	if id == "" {
		return errPlatformRequest
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[code]
	if _, err := h.libraryScriptSeat(r, accountID, id); err != nil {
		return err
	}
	serial := r.scriptMatchSerial
	script, err := s.scriptLibraryRecord(id)
	if err != nil {
		return err
	}
	disabled := &platformError{409, "script_disabled", "请先启用此脚本。"}
	if script.Disabled {
		return disabled
	}
	program, err := h.compileRoomScript(script.Source)
	if errors.Is(err, errScriptCompilerBusy) {
		return &platformError{503, "script_busy", "脚本验证繁忙，请稍后重试。"}
	}
	if err != nil {
		return &platformError{409, "script_invalid", "此脚本无法通过当前版本验证。"}
	}
	if h.rooms[code] != r || r.scriptMatchSerial != serial {
		return errScriptLibraryRoom
	}
	if _, err := h.platform.account(h.platform.db, session); err != nil {
		return err
	}
	slot, err := h.libraryScriptSeat(r, accountID, id)
	if err != nil {
		return err
	}
	script, err = s.scriptLibraryRecord(id)
	if err != nil {
		return err
	}
	if script.Disabled {
		return disabled
	}
	now := time.Now()
	driver := newStrategyDriver(program)
	driver.archiveID = id
	r.NextMember++
	r.Players[slot] = &Player{ID: slot, Member: r.NextMember, Name: script.Name, Kind: "bot",
		Owner: r.Host, Team: joinTeam(r), InputAt: now, platformScript: true,
		libraryScriptID: id, script: driver}
	r.Game.Scores[slot] = 0
	applyFormat(r)
	resetReady(r)
	r.Players[slot].Ready = true
	r.LastAction = now
	h.broadcastRoomAt(r, now)
	return nil
}
