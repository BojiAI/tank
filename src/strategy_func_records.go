package main

import (
	"fmt"
	"sync"
)

// Compiled functions keep local record variables by value. Their scalar registers
// hold an index into the immutable bullet snapshot or the decision's collision measurements.
// Wrappers supplying custom query results retain the ordinary map representation.
type strategyRecordBuffer struct {
	contacts       []scriptWallContact
	weaponContacts []weaponContact
	weaponLaunches []weaponLaunchMeasurement
}

// Only executions that retain a geometry measurement take a buffer. Its size grows with actual
// work; the per-decision query meter bounds the number of appended records.
var strategyRecordPool = sync.Pool{New: func() any { return &strategyRecordBuffer{} }}

func (a *strategyArena) recordBuffer() *strategyRecordBuffer {
	if a.records == nil {
		a.records = strategyRecordPool.Get().(*strategyRecordBuffer)
	}
	return a.records
}

func (a *strategyArena) addWallContact(wall scriptWallContact) int {
	buf := a.recordBuffer()
	at := len(buf.contacts)
	buf.contacts = append(buf.contacts, wall)
	return at
}

func (a *strategyArena) addWeaponLaunch(hit weaponLaunchMeasurement) int {
	buf := a.recordBuffer()
	at := len(buf.weaponLaunches)
	buf.weaponLaunches = append(buf.weaponLaunches, hit)
	return at
}

func (a *strategyArena) addWeaponContact(hit weaponContact) int {
	buf := a.recordBuffer()
	at := len(buf.weaponContacts)
	buf.weaponContacts = append(buf.weaponContacts, hit)
	return at
}

func (a *strategyArena) releaseRecords() {
	if a.records != nil {
		a.records.contacts = a.records.contacts[:0]
		a.records.weaponContacts = a.records.weaponContacts[:0]
		clear(a.records.weaponLaunches)
		a.records.weaponLaunches = a.records.weaponLaunches[:0]
		strategyRecordPool.Put(a.records)
		a.records = nil
	}
}

func (a *strategyArena) nativeRecordField(kind strategyFuncType, index int, name string) (strategyFuncValue, error) {
	var value float64
	switch kind {
	case funcWall:
		hit := &a.records.contacts[index]
		switch name {
		case "x":
			value = hit.x
		case "y":
			value = hit.y
		case "hit":
			value = funcFlag(hit.hit)
		case "normalX":
			value = hit.contact.NX
		case "normalY":
			value = hit.contact.NY
		case "fraction":
			value = hit.contact.T
		default:
			return strategyFuncValue{}, fmt.Errorf("战场查询未返回字段 %s。", name)
		}
	case funcWeaponLaunch:
		h := &a.records.weaponLaunches[index]
		switch name {
		case "valid":
			value = funcFlag(h.launch.valid)
		case "bounced":
			value = funcFlag(h.launch.bounced)
		case "x":
			value = h.launch.x
		case "y":
			value = h.launch.y
		case "dirX":
			value = h.launch.ux
		case "dirY":
			value = h.launch.uy
		case "muzzle":
			value = h.launch.muzzle
		case "offsetDistance":
			value = h.launch.distance
		case "radius":
			value = h.profile.radius
		case "cooldown":
			value = h.profile.cooldown
		case "speed":
			value = h.profile.speed
		case "life":
			value = h.profile.life
		case "rangeLimit":
			value = h.profile.rangeLimit
		case "pellets":
			value = float64(h.profile.pellets)
		case "bounceLimit":
			value = float64(h.profile.bounceLimit)
		default:
			return strategyFuncValue{}, fmt.Errorf("战场查询未返回字段 %s。", name)
		}
	case funcWeaponContact:
		hit := &a.records.weaponContacts[index]
		switch name {
		case "kind":
			return strategyFuncValue{storage: &hit.kind}, nil
		case "tankId":
			value = float64(hit.tankID)
		case "hitBit":
			value = float64(hit.hitBit)
		case "x":
			value = hit.x
		case "y":
			value = hit.y
		case "fraction":
			value = hit.fraction
		case "normalX":
			value = hit.normalX
		case "normalY":
			value = hit.normalY
		default:
			return strategyFuncValue{}, fmt.Errorf("战场查询未返回字段 %s。", name)
		}
	case funcBullet:
		return a.queries.(*gameStrategyQueries).frame.bullets[index].functionField(name)
	default:
		return strategyFuncValue{}, fmt.Errorf("战场查询未返回字段 %s。", name)
	}
	if !funcFinite(value) {
		return strategyFuncValue{}, errStrategyFuncNumber
	}
	return strategyFuncValue{number: value}, nil
}

func (b *sampledScriptBullet) functionField(name string) (strategyFuncValue, error) {
	var value float64
	switch name {
	case "x":
		value = b.x
	case "y":
		value = b.y
	case "vx":
		value = b.vx
	case "vy":
		value = b.vy
	case "id":
		value = float64(b.id)
	case "owner":
		value = float64(b.owner)
	case "kind":
		return strategyFuncValue{storage: &b.kind}, nil
	case "target":
		value = float64(b.target)
	case "radius":
		value = b.radius
	case "life":
		value = b.life
	case "age":
		value = b.age
	case "rangeLeft":
		value = b.rangeLeft
	case "seekDelay":
		value = b.seekDelay
	case "bounces":
		value = float64(b.bounces)
	case "remoteGrenade":
		value = funcFlag(b.remote)
	case "usesAmmoSlot":
		value = funcFlag(b.usesAmmoSlot)
	case "hitMask":
		value = float64(b.hitMask)
	default:
		return strategyFuncValue{}, fmt.Errorf("战场查询未返回字段 %s。", name)
	}
	if !funcFinite(value) {
		return strategyFuncValue{}, errStrategyFuncNumber
	}
	return strategyFuncValue{number: value}, nil
}
