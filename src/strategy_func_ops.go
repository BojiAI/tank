package main

// Types, instructions and call signatures shared by the function compiler and
// evaluator.
type strategyFuncType uint8

const (
	funcInvalid strategyFuncType = iota
	funcNumber
	funcBool
	funcString
	funcMuzzle
	funcSegment
	funcMove
	funcWall
	funcBullet
	funcWorkspace
	funcIntGrid
	funcSnapshot
	funcMemory
	funcDecision
	funcSelf
	funcWorld
	funcOtherTank
	funcObjectives
	funcFlagRow
	funcPickupRow
	funcWallRow
	funcTankList
	funcPickupList
	funcFlagList
	funcWallList
	funcBulletList
	funcBulletRow
	funcScores
	funcProjectileList
	funcSurvival
	funcRules
	funcStringList
	funcRespawnList
	funcWeaponLaunch
	funcWeaponContact
)

type strategyFunction struct {
	native    *strategyNativeFunction
	name      string
	params    []strategyFuncType
	result    strategyFuncType
	registers int
	callDepth int
	code      []strategyFuncInstruction
	literals  []strategyRecordLiteral
	nodes     int
}

type strategyFuncInstruction struct {
	op        strategyFuncOp
	dst, a, b int
	target    int
	number    float64
	text      string
	args      []int
	callee    *strategyFunction
}

type strategyFuncOp uint8

const (
	fnNumber strategyFuncOp = iota
	fnBool
	fnString
	fnCopy
	fnNeg
	fnNot
	fnAbs
	fnSqrt
	fnSin
	fnCos
	fnAtan2
	fnMin
	fnMax
	fnHypot
	fnFloor
	fnCeil
	fnExp
	fnAdd
	fnSub
	fnMul
	fnDiv
	fnMod
	fnLT
	fnLE
	fnGT
	fnGE
	fnNumEq
	fnBoolEq
	fnStringEq
	fnJump
	fnJumpFalse
	fnCall
	fnField
	fnFuelLeft
	fnQueriesLeft
	fnWorkGet
	fnWorkGetFloat
	fnWorkPut
	fnWorkPutFloat
	fnGridRows
	fnGridCount
	fnGridAt
	fnUserCall
	fnReturn
	fnSnapshotField
	fnSnapshotLen
	fnSnapshotIndex
	fnMemoryHas
	fnMemoryRead
	fnRecordLiteral
)

type strategyFuncSignature struct {
	arity  int
	result strategyFuncType
	points int
	op     strategyFuncOp
}

// Most primitive arguments are numbers. Query fields retain their
// public meanings; numeric fields use the function language's float64 type.
var strategyFuncSignatures = map[string]strategyFuncSignature{
	"abs":           {1, funcNumber, 0, fnAbs},
	"sqrt":          {1, funcNumber, 0, fnSqrt},
	"sin":           {1, funcNumber, 0, fnSin},
	"cos":           {1, funcNumber, 0, fnCos},
	"atan2":         {2, funcNumber, 0, fnAtan2},
	"min":           {2, funcNumber, 0, fnMin},
	"max":           {2, funcNumber, 0, fnMax},
	"hypot":         {2, funcNumber, 0, fnHypot},
	"floor":         {1, funcNumber, 0, fnFloor},
	"ceil":          {1, funcNumber, 0, fnCeil},
	"math.exp":      {1, funcNumber, 0, fnExp},
	"weaponLaunch":  {4, funcWeaponLaunch, projectileQueryPoints, fnCall},
	"weaponSegment": {7, funcWeaponContact, projectileQueryPoints, fnCall},
	"shotMuzzle":    {2, funcMuzzle, projectileQueryPoints, fnCall},
	"shotSegment":   {5, funcSegment, projectileQueryPoints, fnCall},
	"traceWall":     {5, funcWall, 1, fnCall},
	"traceMove":     {4, funcMove, moveQueryPoints, fnCall},
	"bulletAt":      {1, funcBullet, 1, fnCall},
}

func strategyFuncCallType(name string) ([]strategyFuncType, strategyFuncType) {
	sig := strategyFuncSignatures[name]
	numbers := [...]strategyFuncType{funcNumber, funcNumber, funcNumber, funcNumber, funcNumber}
	if name == "weaponLaunch" || name == "weaponSegment" {
		weaponArgs := [...]strategyFuncType{funcString, funcNumber, funcNumber, funcNumber, funcNumber, funcNumber, funcNumber}
		return weaponArgs[:sig.arity], sig.result
	}
	return numbers[:sig.arity], sig.result
}

var strategyFuncFields = map[strategyFuncType]map[string]strategyFuncType{
	funcWeaponLaunch: {
		"valid": funcBool, "bounced": funcBool, "x": funcNumber, "y": funcNumber, "dirX": funcNumber, "dirY": funcNumber,
		"offsetDistance": funcNumber, "muzzle": funcNumber, "radius": funcNumber, "speed": funcNumber, "life": funcNumber, "rangeLimit": funcNumber,
		"pellets": funcNumber, "bounceLimit": funcNumber, "cooldown": funcNumber,
	},
	funcWeaponContact: {
		"kind": funcString, "tankId": funcNumber, "hitBit": funcNumber, "x": funcNumber, "y": funcNumber, "fraction": funcNumber,
		"normalX": funcNumber, "normalY": funcNumber,
	},
	funcMuzzle: {
		"kind": funcString, "tankId": funcNumber, "x": funcNumber, "y": funcNumber,
		"dirX": funcNumber, "dirY": funcNumber, "remaining": funcNumber,
		"bounces": funcNumber, "bounceLimit": funcNumber,
	},
	funcSegment: {
		"kind": funcString, "tankId": funcNumber, "x": funcNumber, "y": funcNumber,
		"normalX": funcNumber, "normalY": funcNumber, "push": funcNumber, "remaining": funcNumber,
	},
	funcMove: {
		"x": funcNumber, "y": funcNumber, "bodyAngle": funcNumber, "blocked": funcBool,
	},
	funcWall: {
		"hit": funcBool, "x": funcNumber, "y": funcNumber, "normalX": funcNumber,
		"normalY": funcNumber, "fraction": funcNumber,
	},
	funcBullet: {
		"id": funcNumber, "owner": funcNumber, "kind": funcString, "x": funcNumber, "y": funcNumber,
		"vx": funcNumber, "vy": funcNumber, "life": funcNumber, "radius": funcNumber,
		"rangeLeft": funcNumber, "seekDelay": funcNumber, "target": funcNumber,
		"age": funcNumber, "bounces": funcNumber, "remoteGrenade": funcBool,
		"hitMask": funcNumber, "usesAmmoSlot": funcBool,
	},
}

func strategyFuncFieldType(record strategyFuncType, name string) strategyFuncType {
	return strategyFuncFields[record][name]
}
