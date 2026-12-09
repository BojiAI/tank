package main

import (
	"errors"
	"fmt"
	"math"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

// Register types are established at upload time. Flags use 0 and 1; record
// registers point at the read-only query results of the current decision.
type strategyFuncValue struct {
	number  float64
	storage any // Text, workspace, immutable integer grid or fallback query record.
}

// Literals and frame snapshots own their strings for the entire invocation.
// Map-backed query fields already hold a boxed string that can be reused.
func (v strategyFuncValue) stringValue() string {
	if text, ok := v.storage.(*string); ok {
		return *text
	}
	return v.storage.(string)
}

var errStrategyFuncBudget = errors.New("策略函数超出本次决策的计算预算。")
var errStrategyFuncNumber = errors.New("策略函数的数字须为有限值。")

func funcFlag(v bool) float64 {
	if v {
		return 1
	}
	return 0
}

func funcFinite(x float64) bool {
	return !math.IsNaN(x) && !math.IsInf(x, 0)
}

func (a *strategyArena) spendQueryPoints(cost int) error {
	if a == nil || a.queries == nil {
		return errors.New("战场查询只在对局中可用。")
	}
	if a.remaining < cost {
		a.exhausted = true
		return errors.New("策略本次调用的战场查询过多。")
	}
	a.remaining -= cost
	return nil
}

// CEL values cross into the VM only for an outer call. Nested functions copy
// typed registers directly from their caller and return their typed value.
func (f *strategyFunction) eval(arena *strategyArena, args []ref.Val, remaining *int) (ref.Val, error) {
	if len(args) != len(f.params) {
		return nil, errors.New("策略函数参数数量错误。")
	}
	result, err := f.execute(arena, remaining, strategyFuncArgs{cel: args})
	if err != nil {
		return nil, err
	}
	switch f.result {
	case funcMemory:
		return orderedStrategyMap(result.entryFields()), nil
	case funcSnapshot:
		return orderedStrategyMap(result.storage.(map[string]any)), nil
	case funcDecision:
		return result.storage.(*strategyDecision), nil
	case funcBool:
		return types.Bool(result.number != 0), nil
	case funcString:
		return types.String(result.stringValue()), nil
	case funcWorkspace:
		return result.storage.(*strategyWork), nil
	case funcIntGrid:
		return types.NewDynamicList(strategyValueAdapter{}, result.storage), nil
	}
	return types.Double(result.number), nil
}

type strategyFuncArgs struct {
	cel   []ref.Val
	frame []strategyFuncValue
	slots []int
}

func spendFuncUnits(remaining *int, cost int) bool {
	if *remaining < cost {
		*remaining = 0
		return false
	}
	*remaining -= cost
	return true
}

// The compiler proves register and jump bounds. Every taken instruction is
// charged, including backward branches. Charge for clearing the register file
// as well, so repeatedly taking a short path through a large function is bounded.
func (f *strategyFunction) execute(arena *strategyArena, remaining *int, inputs strategyFuncArgs) (strategyFuncValue, error) {
	if !spendFuncUnits(remaining, ((f.registers+7)/8)*functionInstructionsPerCost) {
		return strategyFuncValue{}, errStrategyFuncBudget
	}
	var small [64]strategyFuncValue
	var regs []strategyFuncValue
	size := f.registers
	if f.native != nil {
		// Native code owns its locals. Only the validated parameters need
		// Go registers unless the backend asks us to replay on the VM.
		size = len(f.params)
	}
	if size <= len(small) {
		regs = small[:size]
	} else {
		regs = make([]strategyFuncValue, size)
	}
	for i, param := range f.params {
		if inputs.frame != nil {
			regs[i] = inputs.frame[inputs.slots[i]]
			continue
		}
		switch param {
		case funcMemory, funcSnapshot, funcDecision:
			v, err := entryArgument(param, inputs.cel[i], remaining)
			if err != nil {
				return strategyFuncValue{}, err
			}
			regs[i] = v
		case funcWorkspace:
			w, ok := inputs.cel[i].(*strategyWork)
			if !ok || w == nil {
				return strategyFuncValue{}, errors.New("策略函数需要数值工作区。")
			}
			regs[i].storage = w
		case funcIntGrid:
			grid, ok := inputs.cel[i].Value().([][]int)
			if !ok {
				return strategyFuncValue{}, errors.New("intGrid 参数需要游戏提供的二维整数表。")
			}
			regs[i].storage = grid
		case funcNumber:
			x, ok := strategyNumber(inputs.cel[i])
			if !ok {
				return strategyFuncValue{}, errStrategyFuncNumber
			}
			regs[i].number = x
		case funcBool:
			b, ok := inputs.cel[i].(types.Bool)
			if !ok {
				return strategyFuncValue{}, errors.New("策略函数需要布尔参数。")
			}
			regs[i].number = funcFlag(bool(b))
		case funcString:
			value, ok := inputs.cel[i].(types.String)
			if !ok {
				return strategyFuncValue{}, errors.New("策略函数需要字符串参数。")
			}
			regs[i].storage = string(value)
		}
	}
	if f.native != nil {
		if result, err, executed := f.native.run(regs, remaining); executed {
			return result, err
		}
		if f.registers <= len(small) {
			regs = small[:f.registers]
		} else {
			frame := make([]strategyFuncValue, f.registers)
			copy(frame, regs)
			regs = frame
		}
	}
	fuel := *remaining
	defer func() { *remaining = fuel }()
	for pc := 0; pc < len(f.code); {
		if fuel <= 0 {
			return strategyFuncValue{}, errStrategyFuncBudget
		}
		fuel -= 1
		ins := &f.code[pc]
		pc++
		var n float64
		switch ins.op {
		case fnRecordLiteral:
			value, err := f.literals[ins.target].build(regs, &fuel)
			if err != nil {
				return strategyFuncValue{}, err
			}
			regs[ins.dst] = value
			continue
		case fnSnapshotField, fnSnapshotIndex, fnSnapshotLen, fnMemoryHas, fnMemoryRead:
			value, err := ins.entryValue(regs)
			if err != nil {
				return strategyFuncValue{}, err
			}
			regs[ins.dst] = value
			continue
		case fnNumber, fnBool:
			n = ins.number
		case fnString:
			regs[ins.dst] = strategyFuncValue{storage: &ins.text}
			continue
		case fnFuelLeft:
			n = float64(fuel)
		case fnQueriesLeft:
			if arena == nil {
				return strategyFuncValue{}, errors.New("预算查询需要本次决策的战场上下文。")
			}
			n = float64(arena.remaining)
		case fnCopy:
			regs[ins.dst] = regs[ins.a]
			continue
		case fnAbs:
			n = math.Abs(regs[ins.a].number)
		case fnSqrt:
			n = math.Sqrt(regs[ins.a].number)
		case fnSin:
			n = math.Sin(regs[ins.a].number)
		case fnCos:
			n = math.Cos(regs[ins.a].number)
		case fnExp:
			n = math.Exp(regs[ins.a].number)
		case fnAtan2:
			n = math.Atan2(regs[ins.a].number, regs[ins.b].number)
		case fnMin:
			n = math.Min(regs[ins.a].number, regs[ins.b].number)
		case fnMax:
			n = math.Max(regs[ins.a].number, regs[ins.b].number)
		case fnHypot:
			n = math.Hypot(regs[ins.a].number, regs[ins.b].number)
		case fnFloor:
			n = math.Floor(regs[ins.a].number)
		case fnCeil:
			n = math.Ceil(regs[ins.a].number)
		case fnNeg:
			n = -regs[ins.a].number
		case fnNot:
			n = funcFlag(regs[ins.a].number == 0)
		case fnAdd:
			n = regs[ins.a].number + regs[ins.b].number
		case fnSub:
			n = regs[ins.a].number - regs[ins.b].number
		case fnMul:
			n = regs[ins.a].number * regs[ins.b].number
		case fnDiv:
			n = regs[ins.a].number / regs[ins.b].number
		case fnMod:
			x, y := regs[ins.a].number, regs[ins.b].number
			// math.Mod can repeatedly subtract scaled copies of the divisor.
			// A large exponent gap has data-dependent cost even for one opcode.
			if y != 0 && math.Abs(x) > math.Abs(y) {
				extra := max(0, math.Ilogb(x)-math.Ilogb(y)-8)
				if !spendFuncUnits(&fuel, extra*functionInstructionsPerCost) {
					return strategyFuncValue{}, errStrategyFuncBudget
				}
			}
			n = math.Mod(x, y)
		case fnLT:
			n = funcFlag(regs[ins.a].number < regs[ins.b].number)
		case fnLE:
			n = funcFlag(regs[ins.a].number <= regs[ins.b].number)
		case fnGT:
			n = funcFlag(regs[ins.a].number > regs[ins.b].number)
		case fnGE:
			n = funcFlag(regs[ins.a].number >= regs[ins.b].number)
		case fnNumEq, fnBoolEq:
			n = funcFlag(regs[ins.a].number == regs[ins.b].number)
		case fnStringEq:
			left, right := regs[ins.a].stringValue(), regs[ins.b].stringValue()
			if len(left) == len(right) && len(left) > 16 {
				extra := (len(left) - 1) / 16
				if !spendFuncUnits(&fuel, extra*functionInstructionsPerCost) {
					return strategyFuncValue{}, errStrategyFuncBudget
				}
			}
			n = funcFlag(left == right)
		case fnJump:
			pc = ins.target
			continue
		case fnJumpFalse:
			if regs[ins.a].number == 0 {
				pc = ins.target
			}
			continue
		case fnWorkGet, fnWorkGetFloat, fnWorkPut, fnWorkPutFloat, fnGridRows, fnGridCount, fnGridAt:
			v, err := ins.collectionValue(regs, &fuel)
			if err != nil {
				return strategyFuncValue{}, err
			}
			regs[ins.dst] = v
			continue
		case fnCall:
			result, err := ins.call(arena, regs)
			if err != nil {
				return strategyFuncValue{}, err
			}
			regs[ins.dst] = result
			continue
		case fnUserCall:
			result, err := ins.callee.execute(arena, &fuel, strategyFuncArgs{frame: regs, slots: ins.args})
			if err != nil {
				return strategyFuncValue{}, err
			}
			regs[ins.dst] = result
			continue
		case fnField:
			row := regs[ins.a]
			if row.storage == nil {
				value, err := arena.nativeRecordField(strategyFuncType(ins.target), int(row.number), ins.text)
				if err != nil {
					return strategyFuncValue{}, err
				}
				regs[ins.dst] = value
				continue
			}
			value := row.storage.(map[string]any)[ins.text]
			switch v := value.(type) {
			case float64:
				n = v
			case int:
				n = float64(v)
			case bool:
				n = funcFlag(v)
			case string:
				regs[ins.dst] = strategyFuncValue{storage: value}
				continue
			default:
				return strategyFuncValue{}, fmt.Errorf("战场查询未返回字段 %s。", ins.text)
			}
		case fnReturn:
			return regs[ins.a], nil
		default:
			return strategyFuncValue{}, errors.New("无效的策略函数指令。")
		}
		if !funcFinite(n) {
			return strategyFuncValue{}, errStrategyFuncNumber
		}
		regs[ins.dst].number = n
	}
	return strategyFuncValue{}, errors.New("策略函数缺少返回值。")
}

func (i *strategyFuncInstruction) call(arena *strategyArena, regs []strategyFuncValue) (strategyFuncValue, error) {
	var args [7]float64
	for j, reg := range i.args {
		args[j] = regs[reg].number
	}
	sig := strategyFuncSignatures[i.text]
	if sig.points != 0 {
		if err := arena.spendQueryPoints(sig.points); err != nil {
			return strategyFuncValue{}, err
		}
		q := arena.queries
		var row map[string]any
		switch i.text {
		case "weaponLaunch":
			pellet := args[3]
			if pellet >= 0 && pellet <= 2 && pellet == math.Trunc(pellet) {
				kind := regs[i.args[0]].stringValue()
				if game, ok := q.(*gameStrategyQueries); ok {
					h, valid := game.measureWeaponLaunch(kind, args[1], args[2], int(pellet))
					if valid {
						return strategyFuncValue{number: float64(arena.addWeaponLaunch(h))}, nil
					}
					break
				}
				row = q.weaponLaunch(kind, args[1], args[2], int(pellet))
			}
		case "weaponSegment":
			owner, skip := args[1], args[6]
			if owner >= 0 && owner < maxTanks && owner == math.Trunc(owner) && skip >= 0 && skip < 1<<maxTanks && skip == math.Trunc(skip) {
				kind := regs[i.args[0]].stringValue()
				if game, ok := q.(*gameStrategyQueries); ok {
					contact, valid := game.measureWeaponSegment(kind, int(owner), args[2], args[3], args[4], args[5], uint8(skip))
					if valid {
						return strategyFuncValue{number: float64(arena.addWeaponContact(contact))}, nil
					}
					break
				}
				row = q.weaponSegment(kind, int(owner), args[2], args[3], args[4], args[5], uint8(skip))
			}
		case "shotMuzzle":
			if args[0] != 0 || args[1] != 0 {
				row = q.shotMuzzle(args[0], args[1])
			}
		case "shotSegment":
			row = q.shotSegment(args[0], args[1], args[2], args[3], args[4])
		case "traceWall":
			if game, ok := q.(*gameStrategyQueries); ok {
				hit, valid := game.measureWall(args[0], args[1], args[2], args[3], args[4])
				if valid {
					return strategyFuncValue{number: float64(arena.addWallContact(hit))}, nil
				}
				break
			}
			row = q.traceWall(args[0], args[1], args[2], args[3], args[4])
		case "traceMove":
			ticks := args[3]
			if (args[0] != 0 || args[1] != 0) && args[2] >= -1 && args[2] <= 1 && ticks >= 1 && ticks <= maxTraceMoveTicks && ticks == math.Trunc(ticks) {
				row = q.traceMove(args[0], args[1], args[2], int(ticks))
			}
		case "bulletAt":
			index := args[0]
			if index >= 0 && index < 0x1p63 && index == math.Trunc(index) {
				if game, ok := q.(*gameStrategyQueries); ok {
					if game.sampledBulletAt(int64(index)) != nil {
						return strategyFuncValue{number: index}, nil
					}
					break
				}
				row = q.bulletAt(int64(index))
			}
		}
		if row == nil {
			return strategyFuncValue{}, fmt.Errorf("%s 的参数超出范围。", i.text)
		}
		return strategyFuncValue{storage: row}, nil
	}
	return strategyFuncValue{}, errors.New("无效的策略函数操作。")
}
