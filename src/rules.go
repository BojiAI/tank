package main

import (
	"errors"
	"math"
	"reflect"
	"sort"
	"time"
)

// Rules are room-owned, validated atomically, and immutable during a match.
// Never trust a browser to set objective scores, respawns, or pickup state.
type MatchRules struct {
	Mode                     string                 `json:"mode"`
	Infinity                 bool                   `json:"infinity,omitempty"`
	InfinityTarget           int                    `json:"infinityTarget,omitempty"`
	InfinityRandomBots       bool                   `json:"infinityRandomBots,omitempty"`
	InfinityBotSpawnRate     float64                `json:"infinityBotSpawnRate"`
	InfinityBotSpawnRates    *infinityBotSpawnRates `json:"infinityBotSpawnRates,omitempty"`
	InfinityBotDifficulty    string                 `json:"infinityBotDifficulty,omitempty"`
	InfinityRandomDifficulty bool                   `json:"infinityRandomDifficulty,omitempty"`
	TeamMode                 string                 `json:"teamMode"`
	MapSize                  string                 `json:"mapSize"`
	PortraitMaze             bool                   `json:"portraitMaze"`
	ScoreTarget              int                    `json:"scoreTarget"`
	TimeLimit                int                    `json:"timeLimit"`
	RespawnSeconds           int                    `json:"respawnSeconds"`
	PickupRate               string                 `json:"pickupRate"`
	Weapons                  []string               `json:"weapons"`
	FriendlyFire             bool                   `json:"friendlyFire"`
	TeamNames                []string               `json:"teamNames,omitempty"`
	TeamColors               []int                  `json:"teamColors,omitempty"`
}

func defaultRules() MatchRules {
	return MatchRules{Mode: "elimination", InfinityBotDifficulty: "normal", InfinityBotSpawnRate: 2, TeamMode: "ffa", TeamNames: defaultTeamNames(), TeamColors: defaultTeamColors(), MapSize: "large", ScoreTarget: 5, TimeLimit: 75, RespawnSeconds: 3, PickupRate: "superfast", Weapons: append([]string{}, pickupTypes...)}
}
func (g *Game) settings() MatchRules {
	if g.Rules.Mode == "" {
		return defaultRules()
	}
	return g.Rules
}
func validateRules(r MatchRules) error {
	if err := validateTeamColors(r.TeamColors); err != nil {
		return err
	}
	if err := validateTeamNames(r.TeamNames); err != nil {
		return err
	}
	if r.Mode != "elimination" && r.Mode != "ctf" && r.Mode != "koth" && r.Mode != "survival" {
		return errors.New("请选择淘汰赛、夺旗、占点或生存。")
	}
	if r.TeamMode != "teams" && r.TeamMode != "ffa" {
		return errors.New("请选择组队对战或自由混战。")
	}
	if !r.Infinity && r.Mode == "survival" && r.TeamMode != "teams" {
		return errors.New("生存模式需要组队对战，所有玩家加入同一小队。")
	}
	if !r.Infinity && r.Mode == "ctf" && r.TeamMode != "teams" {
		return errors.New("夺旗模式需要两支编号队伍。")
	}
	if r.MapSize != "compact" && r.MapSize != "standard" && r.MapSize != "large" && r.MapSize != "huge" && r.MapSize != "giant" && r.MapSize != "ultrawide" {
		return errors.New("请选择有效的地图大小。")
	}
	max := 20
	if r.Mode == "koth" {
		max = 300
	}
	if r.ScoreTarget < 1 || r.ScoreTarget > max {
		return errors.New("目标比分须为 1–20，占点模式可设为 1–300。")
	}
	if r.InfinityTarget < 0 || r.InfinityTarget > 999 {
		return errors.New("无限模式目标积分须为 0–999，0 表示没有结束条件。")
	}
	if r.InfinityBotDifficulty != "" && !validDifficulty(r.InfinityBotDifficulty) {
		return errors.New("请选择有效的无限模式机器人难度。")
	}
	if r.InfinityBotSpawnRate != 0 && r.InfinityBotSpawnRate != .5 && r.InfinityBotSpawnRate != 1 && r.InfinityBotSpawnRate != 2 && r.InfinityBotSpawnRate != 4 {
		return errors.New("请选择无限模式机器人生成倍率，0.5×、1×、2× 或 4×。")
	}
	if r.InfinityBotSpawnRates != nil {
		for tier, rate := range *r.InfinityBotSpawnRates {
			if !validDifficulty(tier) || math.IsNaN(rate) || math.IsInf(rate, 0) || rate < 0 || rate > 4 {
				return errors.New("请为无限模式的各档机器人选择 0–4 的生成倍率。")
			}
		}
	}
	if r.TimeLimit < 30 || r.TimeLimit > 600 {
		return errors.New("时间限制须为 30–600 秒。")
	}
	if r.RespawnSeconds < 1 || r.RespawnSeconds > 10 {
		return errors.New("重生延迟须为 1–10 秒。")
	}
	if r.PickupRate != "superfast" && r.PickupRate != "fast" && r.PickupRate != "normal" && r.PickupRate != "slow" && r.PickupRate != "off" {
		return errors.New("请选择有效的强化道具频率。")
	}
	if len(r.Weapons) > len(pickupTypes) {
		return errors.New("武器类型数量过多。")
	}
	seen := map[string]bool{}
	for _, w := range r.Weapons {
		valid := false
		for _, p := range pickupTypes {
			if p == w {
				valid = true
			}
		}
		if !valid || seen[w] {
			return errors.New("强化道具类型未知或重复。")
		}
		seen[w] = true
	}
	return nil
}
func (g *Game) mapDimensions() (int, int) {
	rules := g.settings()
	cols, rows := 9, 8
	switch rules.MapSize {
	case "compact":
		cols, rows = 7, 7
	case "large":
		cols, rows = 12, 10
	case "huge":
		cols, rows = 14, 12
	case "giant":
		cols, rows = 16, 14
	case "ultrawide":
		cols, rows = 24, 14
	}
	if rules.PortraitMaze {
		return rows, cols
	}
	return cols, rows
}

// Pickup density is based on the actual maze, not a fixed room-wide cap.
func pickupCap(cols, rows int) int {
	if cols <= 0 || rows <= 0 {
		return 0
	}
	return int(math.Round(float64(cols*rows) / 9.8))
}

// Ground pickup lifetime scales with the maze pickup cap, with at least 30s
// through Large. Whole-second arithmetic keeps Giant cap 23 -> 61s.
func pickupLifetime(cols, rows int) float64 {
	cap := pickupCap(cols, rows)
	if cap <= 0 {
		return 0
	}
	lifetime := (cap * 8) / 3
	if cols*rows <= 12*10 {
		lifetime = max(30, lifetime)
	}
	return float64(lifetime)
}
func (g *Game) pickupInterval() (float64, float64) {
	switch g.settings().PickupRate {
	case "superfast":
		return 1, 2
	case "normal":
		return 4, 6
	case "slow":
		return 7, 10
	case "off":
		return math.Inf(1), math.Inf(1)
	default:
		return 2, 3.5
	}
}
func (g *Game) pickupDelay() float64 { lo, _ := g.pickupInterval(); return lo }
func (g *Game) objectiveMode() bool  { return g.settings().Mode == "ctf" || g.settings().Mode == "koth" }
func (g *Game) lineupError(ps [maxTanks]*Player) string {
	if g.survivalMode() {
		return g.survivalLineupError(ps)
	}
	if availableSides(ps) < 2 {
		return "请设置至少两个对立阵营。"
	}
	if g.settings().Mode == "ctf" {
		teams := map[int]bool{}
		for id, p := range ps {
			if p != nil && participantAvailable(ps, id) {
				if p.Team < 1 || p.Team > 2 {
					return "夺旗模式使用 1 队和 2 队，请为每名参与者分队。"
				}
				teams[p.Team] = true
			}
		}
		if len(teams) != 2 {
			return "夺旗模式需要恰好两支编号队伍。"
		}
	}
	return ""
}

func activeTeamCount(rules MatchRules) int {
	if rules.Infinity {
		if rules.TeamMode == "teams" {
			return 4
		}
		return 0
	}
	if rules.Mode == "survival" {
		return 1
	}
	if rules.TeamMode == "ffa" {
		return 0
	}
	if rules.Mode == "ctf" {
		return 2
	}
	return 4
}

// Rebalance only when enabling teams or changing the available team count.
// Ordinary edits preserve the host's manual assignments.
func balanceRoomTeams(r *Room) {
	count := activeTeamCount(r.Game.settings())
	players := make([]*Player, 0, maxTanks)
	for _, p := range r.Players {
		if p != nil {
			players = append(players, p)
		}
	}
	sort.SliceStable(players, func(i, j int) bool { return players[i].Member < players[j].Member })
	for i, p := range players {
		p.Team = 0
		if count > 0 {
			p.Team = 1
			if count > 1 && i >= (len(players)+1)/2 {
				p.Team = 2
			}
		}
		p.ColorIndex = nil
	}
}

func applyFormat(r *Room) {
	count := activeTeamCount(r.Game.settings())
	// Migrate old CTF presets/imports that used arbitrary numbered sides.
	if count == 2 {
		for _, p := range r.Players {
			if p != nil && (p.Team < 1 || p.Team > count) {
				balanceRoomTeams(r)
				break
			}
		}
	}
	for _, p := range r.members() {
		if count == 0 {
			p.Team = 0
		} else {
			// Team paint is authoritative. Do not retain a hidden FFA override that
			// could unexpectedly reappear after switching formats later.
			p.ColorIndex = nil
			if p.Team < 1 || p.Team > count {
				p.Team = joinTeam(r)
			}
		}
	}
}
func (h *Hub) setRules(c *Client, m clientMessage, now time.Time) {
	r, ok := h.editableHost(c, "rules")
	if !ok {
		return
	}
	fail := func(code, text string) { v := roomError(code, text); v["action"] = "rules"; c.enqueue(v) }
	if !r.setupOpen() {
		fail("match_active", "请结束对战后再更改规则。")
		return
	}
	if m.Rules == nil {
		fail("bad_rules", "请发送完整的对战规则。")
		return
	}
	rules := *m.Rules
	if err := validateRules(rules); err != nil {
		fail("bad_rules", err.Error())
		return
	}
	if rules.Infinity && r.hasFixedOnlySeats() {
		fail("guests_present", "房间内有仅能参与固定迷宫的席位，请先移除该席位再切换到无限模式。")
		return
	}
	if !rules.Infinity && rules.Mode == "survival" && participantCount(r.Players) > survivalMaxPlayers {
		fail("survival_full", "生存小队最多支持 4 辆坦克，请先移除多余坦克或将部分玩家转为观战。")
		return
	}
	previous := r.Game.settings()
	previousTeamCount := activeTeamCount(previous)
	nextRules := normalizedRules(rules)
	if !reflect.DeepEqual(r.Game.settings(), nextRules) {
		r.Game.survivalCheckpoint = nil
	}
	r.Game.Rules = nextRules
	r.Game.Clock = float64(rules.TimeLimit)
	if previous.Infinity && !nextRules.Infinity {
		addDefaultRoomBots(r, c.player, now)
	}
	if rules.TeamMode == "teams" && previousTeamCount != activeTeamCount(rules) {
		balanceRoomTeams(r)
	}
	applyFormat(r)
	resetReady(r)
	r.LastAction = now
	h.broadcastRoom(r)
}

// Selecting fixed play gives a lone primary pilot opponents without changing
// an existing party. Spectators are not combat opponents; reserved seats are.
func addDefaultRoomBots(r *Room, host *Player, now time.Time) {
	if r.Game.settings().Infinity || !r.setupOpen() || host == nil || r.Host != host.ID {
		return
	}
	for _, p := range r.members() {
		if p.Kind == "bot" || p.Kind == "local" || !p.Spectating && p.ID != host.ID {
			return
		}
	}
	for _, name := range []string{"Rust", "Vapor", "Ember"} {
		id := r.freeCombatSeat()
		if id < 0 {
			return
		}
		r.NextMember++
		r.Players[id] = &Player{ID: id, Member: r.NextMember, Kind: "bot", Name: name, Team: joinTeam(r), Owner: host.ID, Controller: host, Difficulty: "normal", InputAt: now}
	}
}

// Saved rosters never contain remote people or credentials. Applying a preset
// online is atomic and only permitted while the host is the only controller.
func (h *Hub) applyPreset(c *Client, m clientMessage, now time.Time) {
	r, ok := h.editableHost(c, "preset")
	if !ok {
		return
	}
	fail := func(code, text string) { v := roomError(code, text); v["action"] = "preset"; c.enqueue(v) }
	if !r.setupOpen() {
		fail("match_active", "请结束对战后再加载预设。")
		return
	}
	previousInfinity := r.Game.settings().Infinity
	for _, p := range r.members() {
		if p.ID != r.Host && p.Kind != "local" && p.Kind != "bot" {
			fail("guests_present", "预设无法替换联机访客，请单独编辑规则或阵容。")
			return
		}
	}
	if len(r.Spectators) > 0 {
		fail("spectator_preset", "预设无法覆盖观战身份。请先让本地观战者返回场上，并让联机观战者离开。")
		return
	}
	if m.Rules == nil {
		fail("bad_rules", "预设必须包含规则。")
		return
	}
	if err := validateRules(*m.Rules); err != nil {
		fail("bad_rules", err.Error())
		return
	}
	if err := validPresetRoster(m.Roster); err != nil {
		fail("bad_roster", err.Error())
		return
	}
	if !m.Rules.Infinity && m.Rules.Mode == "survival" && len(m.Roster) > survivalMaxPlayers {
		fail("survival_full", "生存预设最多支持 4 辆小队坦克。")
		return
	}
	names := []string{cleanName(m.Roster[0].Name)}
	for _, seat := range m.Roster[1:] {
		if seat.Kind == "local" {
			names = append(names, cleanName(seat.Name))
		}
	}
	ownerToken, ok := h.claimNewRoomAccounts(c, "preset", c.player.PublicToken, m.LocalPublicToken, m.LocalNewAccount, m.IndependentAccounts || c.independentAccounts, names)
	if !ok {
		return
	}
	c.player.PublicToken, c.onlineOwnerToken = ownerToken, ownerToken
	for _, p := range r.members() {
		if p.ID != r.Host {
			h.expirePlayer(r, p.ID)
		}
	}
	host := r.Players[r.Host]
	host.Team = m.Roster[0].Team
	host.ColorIndex = copyColorIndex(m.Roster[0].ColorIndex)
	host.Name = cleanName(m.Roster[0].Name)
	for _, s := range m.Roster[1:] {
		id := 0
		for r.Players[id] != nil {
			id++
		}
		r.NextMember++
		r.Players[id] = &Player{ID: id, Member: r.NextMember, Kind: s.Kind, Name: cleanName(s.Name), Team: s.Team, ColorIndex: copyColorIndex(s.ColorIndex), Owner: r.Host, Controller: c.player, Difficulty: s.Difficulty, InputAt: now}
		if s.Kind == "local" {
			c.bindLocalSeat(r.Players[id], m)
		}
		if s.Kind == "local" && c.independentAccounts {
			r.Players[id].PublicToken = c.localOwnerToken
		}
	}
	if c.independentAccounts {
		h.sendControllerAccounts(c)
	}
	r.Game.Rules = normalizedRules(*m.Rules)
	r.Game.Clock = float64(m.Rules.TimeLimit)
	if previousInfinity && !r.Game.Rules.Infinity {
		addDefaultRoomBots(r, c.player, now)
	}
	applyFormat(r)
	r.Game.Scores = [maxTanks]int{}
	r.Game.Tanks = [maxTanks]*Tank{}
	r.Game.Bullets = []*Bullet{}
	r.Game.Pickups = []*Pickup{}
	r.Game.Objectives = nil
	r.Game.survivalCheckpoint = nil
	r.Game.Phase = "lobby"
	resetReady(r)
	r.LastAction = now
	h.broadcastRoom(r)
	h.sendState(c, r)
}
func validPresetRoster(roster []SeatSpec) error {
	if len(roster) < 1 || len(roster) > maxTanks {
		return errors.New("预设支持 1–8 名本地参与者。")
	}
	local := 0
	for i, s := range roster {
		if cleanCallsign(s.Name) == "" || s.Team < 0 || s.Team > 4 || !validColorIndex(s.ColorIndex) {
			return errors.New("预设名称或队伍无效。")
		}
		if i == 0 {
			if s.Kind != "human" {
				return errors.New("预设的首个席位必须是房主。")
			}
		} else if s.Kind == "local" {
			local++
		} else if s.Kind != "bot" {
			return errors.New("预设无法保存联机访客。")
		}
		if s.Kind == "bot" && !validDifficulty(s.Difficulty) {
			return errors.New("机器人难度无效。")
		}
	}
	if local > 1 {
		return errors.New("仅支持添加一名本地副驾驶。")
	}
	return nil
}

// Empty teams are eligible too. Spectators never consume a tank position.
func joinTeam(r *Room) int {
	count := activeTeamCount(r.Game.settings())
	if count == 0 {
		return 0
	}
	counts := [5]int{}
	for _, p := range r.Players {
		if p != nil && p.Team > 0 && p.Team <= count {
			counts[p.Team]++
		}
	}
	best := 1
	for t := 2; t <= count; t++ {
		if (t <= 2 || counts[t] > 0) && counts[t] < counts[best] {
			best = t
		}
	}
	return best
}
