package main

import "context"

type roundStanding struct {
	Rank          int          `json:"rank"`
	ParticipantID string       `json:"participantId"`
	Name          string       `json:"name"`
	Kind          string       `json:"kind"`
	AvatarURL     string       `json:"avatarUrl,omitempty"`
	Wins          int64        `json:"wins"`
	Losses        int64        `json:"losses"`
	Draws         int64        `json:"draws"`
	Rounds        int64        `json:"rounds"`
	LocalRounds   int64        `json:"localRounds"`
	Combat        *roundCombat `json:"combat,omitempty"`
	CombatRounds  int64        `json:"combatRounds"`
}

const roundPageSize = 50

type roundPageKey struct{ mode, source, kind string }
type cachedRoundPage struct {
	revision int64
	entries  []roundStanding
	more     bool
}

func (s *roundStore) leaderboard(mode, source string, offset int) ([]roundStanding, bool, error) {
	return s.leaderboardContext(context.Background(), roundPageKey{mode, source, "all"}, offset, "")
}

func (s *roundStore) leaderboardContext(ctx context.Context, key roundPageKey, offset int, participantID string) ([]roundStanding, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	// Only the first ordinary page of each supported filter combination is cached.
	// Personal lookups do not grow the cache with the number of platform identities.
	cacheable := offset == 0 && participantID == ""
	var revision int64
	if cacheable {
		if err = tx.QueryRowContext(ctx, "SELECT revision FROM round_board_version WHERE singleton=1").Scan(&revision); err != nil {
			return nil, false, err
		}
		s.mu.Lock()
		page, hit := s.pages[key]
		s.mu.Unlock()
		if hit && page.revision == revision {
			return page.entries, page.more, nil
		}
	}
	query := `WITH totals AS (
		SELECT t.participant AS id, COALESCE(a.callsign,g.display_name,scripts.name) AS name,
			CASE WHEN g.agent_id IS NOT NULL THEN 'agent' WHEN scripts.id IS NOT NULL THEN 'script' ELSE 'human' END AS kind, COALESCE(v.digest,'') AS avatar,
			SUM(t.wins) AS w,SUM(t.losses) AS l,SUM(t.draws) AS d,
			SUM(CASE WHEN t.source='local' THEN t.wins+t.losses+t.draws ELSE 0 END) AS local,
			COUNT(c.participant) AS observed, COALESCE(SUM(c.eliminations),0) AS kills,
			COALESCE(SUM(c.deaths),0) AS deaths, COALESCE(SUM(c.self_destructs),0) AS self_destructs,
			COALESCE(SUM(c.team_kills),0) AS team_kills, COALESCE(SUM(c.covered_rounds),0) AS covered
		FROM round_totals t LEFT JOIN platform_accounts a ON a.account_id=t.participant
			LEFT JOIN platform_agents g ON g.agent_id=t.participant
			LEFT JOIN ranked_guest_scripts scripts ON scripts.id=t.participant AND t.source='online'
			LEFT JOIN platform_agent_avatars v ON v.agent_id=g.agent_id
			LEFT JOIN round_combat_totals c USING (game,participant,source,mode)
		WHERE t.game=? AND ((a.account_id IS NOT NULL AND a.callsign!='') OR g.agent_id IS NOT NULL OR scripts.id IS NOT NULL)`
	args := []any{s.game}
	if key.source != "all" {
		query += " AND t.source=?"
		args = append(args, key.source)
	}
	if key.mode != "all" {
		query += " AND t.mode=?"
		args = append(args, key.mode)
	}
	switch key.kind {
	case "human":
		query += " AND a.account_id IS NOT NULL"
	case "agent":
		query += " AND g.agent_id IS NOT NULL"
	case "script":
		query += " AND scripts.id IS NOT NULL"
	}
	const ordering = "w DESC,d DESC,l,id"
	query += " GROUP BY t.participant)"
	if participantID == "" {
		query += " SELECT *,0 FROM totals ORDER BY " + ordering + " LIMIT ? OFFSET ?"
		args = append(args, roundPageSize+1, offset)
	} else {
		query += " SELECT * FROM (SELECT *,ROW_NUMBER() OVER (ORDER BY " + ordering + ") AS rank FROM totals) WHERE id=?"
		args = append(args, participantID)
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	list := []roundStanding{}
	more := false
	for rows.Next() {
		var p roundStanding
		var digest string
		var observed int
		var combat roundCombat
		if err := rows.Scan(&p.ParticipantID, &p.Name, &p.Kind, &digest, &p.Wins, &p.Losses, &p.Draws, &p.LocalRounds,
			&observed, &combat.Eliminations, &combat.Deaths, &combat.SelfDestructs, &combat.TeamKills, &p.CombatRounds, &p.Rank); err != nil {
			return nil, false, err
		}
		if len(list) == roundPageSize {
			more = true
			break
		}
		if observed > 0 {
			p.Combat = &combat
		}
		if participantID == "" {
			p.Rank = offset + len(list) + 1
		}
		p.Rounds = p.Wins + p.Losses + p.Draws
		p.AvatarURL = agentAvatarURL(p.ParticipantID, digest)
		list = append(list, p)
	}
	if err = rows.Err(); err != nil {
		return nil, false, err
	}
	if cacheable {
		s.mu.Lock()
		if s.pages == nil {
			s.pages = make(map[roundPageKey]cachedRoundPage)
		}
		s.pages[key] = cachedRoundPage{revision, list, more}
		s.mu.Unlock()
	}
	return list, more, nil
}
