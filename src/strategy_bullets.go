package main

import (
	"encoding/json"
	"sync"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

// This projection copies only the visible scalars. Live projectiles can move
// or die before a preview or another consumer inspects an old observation.
type sampledScriptBullet struct {
	id, owner, target, bounces int
	kind                       string
	x, y, vx, vy, life, radius float64
	rangeLeft, seekDelay, age  float64
	hitMask                    uint8
	remote, usesAmmoSlot       bool
	once                       sync.Once
	fields                     map[string]any
}

func sampleScriptBullet(g *Game, b *Bullet) sampledScriptBullet {
	var remote, usesAmmoSlot bool
	if b.Owner >= 0 && b.Owner < len(g.Tanks) {
		if owner := g.Tanks[b.Owner]; owner != nil {
			remote = b.Kind == "grenade" && b.AmmoEpoch == grenadeControlEpoch(owner)
			usesAmmoSlot = !b.boosted && owner.currentMagazine(b.Kind, b.AmmoEpoch, b.SpawnSerial)
		}
	}
	// A cannon may damage the same seat again after it respawns. Store only
	// current lives, and never retain the mutable hit ledger in a snapshot.
	var hitMask uint8
	if b.cannonHits != nil {
		for id, life := range *b.cannonHits {
			if id >= 0 && id < len(g.Tanks) && g.Tanks[id] != nil && g.Tanks[id].SpawnSerial+1 == life {
				hitMask |= 1 << id
			}
		}
	}
	return sampledScriptBullet{id: b.ID, owner: b.Owner, target: b.Target, bounces: b.Bounces,
		kind: b.Kind, x: b.X, y: b.Y, vx: b.VX, vy: b.VY, life: b.Life, radius: b.R,
		rangeLeft: b.RangeLeft, seekDelay: b.SeekDelay, age: b.Age, remote: remote, hitMask: hitMask, usesAmmoSlot: usesAmmoSlot}
}

func (s *sampledScriptBullet) observation() map[string]any {
	s.once.Do(func() {
		s.fields = map[string]any{
			"id": s.id, "owner": s.owner, "kind": s.kind, "x": s.x, "y": s.y,
			"vx": s.vx, "vy": s.vy, "life": s.life, "radius": s.radius,
			"rangeLeft": s.rangeLeft, "seekDelay": s.seekDelay, "target": s.target,
			"age": s.age, "bounces": s.bounces, "remoteGrenade": s.remote,
			"hitMask": int(s.hitMask), "usesAmmoSlot": s.usesAmmoSlot,
		}
	})
	return s.fields
}

func (s *sampledScriptBullet) MarshalJSON() ([]byte, error) {
	return json.Marshal(s.observation())
}

// The inline CEL list points at the same rows as bulletAt. Conversion to
// ordinary maps is only necessary for the JSON preview.
// Both views point at the same frozen rows. CEL and JSON retain the inline
// prefix; compiled functions may index the entire slice without adapting a row.
type scriptBulletList struct {
	bullets       []sampledScriptBullet
	inlineBullets []*sampledScriptBullet
}

func (list *scriptBulletList) MarshalJSON() ([]byte, error) {
	return json.Marshal(list.inlineBullets)
}

func (list *scriptBulletList) observations() []map[string]any {
	result := make([]map[string]any, len(list.inlineBullets))
	for i, sample := range list.inlineBullets {
		result[i] = sample.observation()
	}
	return result
}

func (a *gameStrategyQueries) bulletAt(index int64) map[string]any {
	if b := a.sampledBulletAt(index); b != nil {
		return b.observation()
	}
	return nil
}

func (a *gameStrategyQueries) sampledBulletAt(index int64) *sampledScriptBullet {
	if a.frame == nil || a.frame.scriptBulletList == nil || index < 0 || index >= int64(len(a.frame.bullets)) {
		return nil
	}
	return &a.frame.bullets[index]
}

func (a *strategyArena) bulletAt(args []ref.Val) ref.Val {
	if index, ok := args[0].(types.Int); ok {
		if bullet := a.queries.bulletAt(int64(index)); bullet != nil {
			return strategyResult(bullet)
		}
	}
	return types.NewErr("bulletAt 的下标须为零至 bulletCount 减一之间的整数。")
}
