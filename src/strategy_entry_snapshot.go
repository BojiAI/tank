package main

import (
	"fmt"
	"go/ast"
	"strings"
)

// These are views of the same immutable observation rows the CEL entry receives.
// Only the fields that a pilot actually reads are inspected or adapted.
var strategySnapshotFields = func() map[strategyFuncType]map[string]strategyFuncType {
	fields := map[strategyFuncType]map[string]strategyFuncType{
		funcSnapshot:   {"self": funcSelf, "world": funcWorld, "rules": funcRules, "opponents": funcTankList, "allies": funcTankList, "bullets": funcBulletList, "projectiles": funcProjectileList, "scores": funcScores, "seatTeams": funcScores, "respawnIn": funcRespawnList, "pickups": funcPickupList, "objectives": funcObjectives},
		funcWorld:      {"neighbors": funcIntGrid, "walls": funcWallList},
		funcRules:      {"weapons": funcStringList},
		funcObjectives: {"flags": funcFlagList, "survival": funcSurvival},
		funcSurvival:   {}, funcSelf: {}, funcOtherTank: {}, funcFlagRow: {}, funcPickupRow: {}, funcWallRow: {},
		funcBulletRow: strategyFuncFields[funcBullet],
	}
	add := func(record, kind strategyFuncType, names string) {
		for _, name := range strings.Fields(names) {
			fields[record][name] = kind
		}
	}
	add(funcSnapshot, funcNumber, "tick round clock scoreTarget bulletCount")
	add(funcSnapshot, funcBool, "friendlyFire frontBlocked")
	add(funcSnapshot, funcString, "mode")
	for _, tank := range []strategyFuncType{funcSelf, funcOtherTank} {
		add(tank, funcNumber, "id seatBit team score x y vx vy angle bodyAngle radius cooldown invulnerable shield shieldCharges speedTime speedStacks ghostTime starmanTime powerTime charges machineRounds")
		add(tank, funcBool, "spawnProtected survivalEnemy survivalBoss")
		add(tank, funcString, "power")
	}
	add(funcSelf, funcNumber, "shotSerial ammoCapacity")
	add(funcSelf, funcBool, "grenadeActive fireHeld")
	add(funcOtherTank, funcNumber, "distance dirX dirY")
	add(funcOtherTank, funcBool, "visible")
	add(funcWorld, funcNumber, "rows cols width height cellSize")
	add(funcRules, funcString, "teamMode pickupRate")
	add(funcRules, funcNumber, "timeLimit respawnSeconds")
	add(funcWallRow, funcNumber, "x y w h")
	add(funcObjectives, funcString, "mode")
	add(funcObjectives, funcNumber, "hillX hillY radius owner hold showdown")
	add(funcObjectives, funcBool, "suddenDeath contested")
	add(funcSurvival, funcNumber, "wave wavesCleared waveTarget enemiesRemaining breakTime")
	add(funcSurvival, funcBool, "active boss")
	add(funcSurvival, funcString, "status")
	add(funcFlagRow, funcNumber, "team x y homeX homeY carrier returnIn")
	add(funcFlagRow, funcBool, "home")
	add(funcPickupRow, funcNumber, "id x y life")
	// "type" is a keyword in the function grammar.
	add(funcPickupRow, funcString, "kind")
	return fields
}()

var strategySnapshotElement = map[strategyFuncType]strategyFuncType{
	funcTankList: funcOtherTank, funcFlagList: funcFlagRow, funcPickupList: funcPickupRow, funcWallList: funcWallRow,
	funcBulletList: funcBulletRow, funcProjectileList: funcBulletRow, funcScores: funcNumber, funcRespawnList: funcNumber, funcStringList: funcString,
}

func (c *functionCompiler) snapshotIndex(x *ast.IndexExpr) functionRegister {
	list := c.expr(x.X)
	index := c.expr(x.Index)
	elem := strategySnapshotElement[list.kind]
	if elem == funcInvalid || index.kind != funcNumber {
		c.fail(x, "快照列表需要数值下标。")
		return functionRegister{}
	}
	dst := c.newRegister(elem)
	c.emit(strategyFuncInstruction{op: fnSnapshotIndex, a: list.slot, b: index.slot, dst: dst.slot})
	return dst
}

func snapshotValue(kind strategyFuncType, raw any) (v strategyFuncValue, ok bool) {
	switch kind {
	case funcNumber:
		switch x := raw.(type) {
		case float64:
			v.number = x
		case int:
			v.number = float64(x)
		case int64:
			v.number = float64(x)
		case uint64:
			v.number = float64(x)
		default:
			return v, false
		}
		return v, funcFinite(v.number)
	case funcBool:
		b, ok := raw.(bool)
		return strategyFuncValue{number: funcFlag(b)}, ok
	case funcString:
		_, ok = raw.(string)
	case funcScores:
		_, ok = raw.([maxTanks]int)
	case funcRespawnList:
		_, ok = raw.([maxTanks]float64)
	case funcStringList:
		_, ok = raw.([]string)
	case funcIntGrid:
		_, ok = raw.([][]int)
	case funcProjectileList:
		list, ok := raw.(*scriptBulletList)
		return strategyFuncValue{storage: list}, ok && list != nil
	case funcBulletList:
		switch list := raw.(type) {
		case *scriptBulletList:
			if list != nil {
				return strategyFuncValue{storage: list.inlineBullets}, true
			}
		case []map[string]any:
			return strategyFuncValue{storage: list[:min(len(list), maxScriptBullets)]}, true
		}
	case funcTankList, funcFlagList, funcPickupList, funcWallList:
		_, ok = raw.([]map[string]any)
	default:
		_, ok = raw.(map[string]any)
	}
	return strategyFuncValue{storage: raw}, ok
}

func snapshotListLen(raw any) int {
	switch list := raw.(type) {
	case []map[string]any:
		return len(list)
	case *scriptBulletList:
		return len(list.bullets)
	case []*sampledScriptBullet:
		return len(list)
	case [maxTanks]int:
		return len(list)
	case [maxTanks]float64:
		return len(list)
	case []string:
		return len(list)
	}
	return 0
}

func (ins *strategyFuncInstruction) entryValue(regs []strategyFuncValue) (strategyFuncValue, error) {
	raw := regs[ins.a].storage
	switch ins.op {
	case fnSnapshotLen:
		return strategyFuncValue{number: float64(snapshotListLen(raw))}, nil
	case fnSnapshotIndex:
		index := regs[ins.b].number
		if !validFuncIndex(index, snapshotListLen(raw)) {
			return strategyFuncValue{}, errFuncIndex
		}
		switch list := raw.(type) {
		case [maxTanks]int:
			return strategyFuncValue{number: float64(list[int(index)])}, nil
		case [maxTanks]float64:
			n := list[int(index)]
			if !funcFinite(n) {
				return strategyFuncValue{}, errStrategyFuncNumber
			}
			return strategyFuncValue{number: n}, nil
		case []string:
			return strategyFuncValue{storage: &list[int(index)]}, nil
		case []map[string]any:
			return strategyFuncValue{storage: list[int(index)]}, nil
		case *scriptBulletList:
			return strategyFuncValue{storage: &list.bullets[int(index)]}, nil
		case []*sampledScriptBullet:
			if item := list[int(index)]; item != nil {
				return strategyFuncValue{storage: item}, nil
			}
		}
		return strategyFuncValue{}, errFuncIndex
	}
	if b, ok := raw.(*sampledScriptBullet); ok {
		return b.functionField(ins.text)
	}
	fields := regs[ins.a].entryFields()
	value, present := fields[ins.text]
	if ins.op == fnMemoryHas {
		return strategyFuncValue{number: funcFlag(present)}, nil
	}
	if ins.op == fnMemoryRead && !present {
		return regs[ins.b], nil
	}
	if v, ok := snapshotValue(strategyFuncType(ins.target), value); ok {
		return v, nil
	}
	return strategyFuncValue{}, fmt.Errorf("字段 %q 不存在或类型不符。", ins.text)
}
