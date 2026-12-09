package main

import (
	"errors"
	"fmt"
	"math"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/ast"
	celenv "cel.dev/cel-go/common/env"
	"cel.dev/cel-go/common/operators"
	"cel.dev/cel-go/common/overloads"
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
	"cel.dev/cel-go/common/types/traits"
	"cel.dev/cel-go/ext"
)

const (
	maxScriptBytes    = 32 << 10
	scriptCostLimit   = 8000
	maxScriptMemory   = 24
	maxScriptNodes    = 8192
	maxScriptList     = 12
	maxScriptDepth    = 64
	scriptParserDepth = 48
)

var scriptEnv = newScriptEnv()
var errScriptResult = errors.New("策略须返回驾驶指令对象，空对象 {} 表示释放全部控制。")

func newScriptEnv() *cel.Env {
	// Numeric addition only. List concatenation can multiply the size of a
	// lazily evaluated list before CEL can charge for traversing it.
	standard := &celenv.LibrarySubset{
		IncludeMacros: []string{operators.Has, operators.All, operators.Exists},
		IncludeFunctions: []*celenv.Function{
			{Name: operators.Conditional}, {Name: operators.LogicalAnd}, {Name: operators.LogicalOr},
			{Name: operators.LogicalNot}, {Name: operators.NotStrictlyFalse},
			{Name: operators.Equals}, {Name: operators.NotEquals}, {Name: operators.Index},
			{Name: operators.Less}, {Name: operators.LessEquals}, {Name: operators.Greater}, {Name: operators.GreaterEquals},
			{Name: operators.Subtract}, {Name: operators.Multiply}, {Name: operators.Divide},
			{Name: operators.Modulo}, {Name: operators.Negate},
			{Name: "size"}, {Name: "int"}, {Name: "double"},
		},
	}
	add := func(lhs, rhs ref.Val) ref.Val {
		switch n := lhs.(type) {
		case types.Int:
			return n.Add(rhs)
		case types.Double:
			return n.Add(rhs)
		case types.Uint:
			return n.Add(rhs)
		default:
			return types.MaybeNoSuchOverloadErr(lhs)
		}
	}
	options := []cel.EnvOption{cel.StdLib(cel.StdLibSubset(standard)), cel.CustomTypeAdapter(strategyValueAdapter{}),
		cel.Variable("observation", cel.MapType(cel.StringType, cel.DynType)),
		cel.Variable("memory", cel.MapType(cel.StringType, cel.DynType)),
		cel.Function(operators.Add,
			cel.Overload(overloads.AddInt64, []*cel.Type{cel.IntType, cel.IntType}, cel.IntType, cel.BinaryBinding(add)),
			cel.Overload(overloads.AddDouble, []*cel.Type{cel.DoubleType, cel.DoubleType}, cel.DoubleType, cel.BinaryBinding(add)),
			cel.Overload(overloads.AddUint64, []*cel.Type{cel.UintType, cel.UintType}, cel.UintType, cel.BinaryBinding(add))),
		ext.Bindings(ext.BindingsVersion(0)), cel.CrossTypeNumericComparisons(true),
		cel.ParserExpressionSizeLimit(maxScriptBytes), cel.ParserRecursionLimit(scriptParserDepth),
	}
	options = append(options, strategyGeometryOptions()...)
	options = append(options, strategyReduceOptions()...)
	options = append(options, strategyWorkOptions()...)
	e, err := cel.NewCustomEnv(append(options, strategyArenaOptions()...)...)
	if err != nil {
		panic(err) // These options are compiled into the server.
	}
	return e
}

func compileScript(source string) (cel.Program, error) {
	return compileScriptIn(scriptEnv, source)
}

func compileScriptIn(env *cel.Env, source string) (cel.Program, error) {
	if len(source) == 0 || len(source) > maxScriptBytes {
		return nil, fmt.Errorf("策略文件须为 1 至 %d 字节。", maxScriptBytes)
	}
	public := env == scriptEnv
	nodeBudget := maxScriptNodes
	options := []cel.ProgramOption{cel.CostLimit(scriptCostLimit), strategyWorkCost()}
	var functions []*strategyFunction
	header, entry, err := splitStrategyFunctions(source)
	if err != nil {
		return nil, err
	}
	if header != "" {
		if !public {
			return nil, errors.New("内置策略不支持自定义函数声明。")
		}
		functions, err = compileStrategyFunctions(header)
		if err != nil {
			return nil, err
		}
		var costs cel.ProgramOption
		env, costs, err = strategyFunctionEnvironment(env, functions)
		if err != nil {
			return nil, err
		}
		options = append(options, costs)
		for _, f := range functions {
			nodeBudget -= f.nodes
		}
		source = entry
	}
	parsed, issues := env.Parse(source)
	if issues.Err() != nil {
		return nil, scriptCompileError(issues)
	}
	// Check the expanded tree before type checking or planning. The only
	// allocated collections are control maps, bounded memory and short literal
	// numeric lists. Observation lists and maps have a fixed maximum size.
	validation := scriptSyntax{public: public, remaining: nodeBudget, memoryMaps: make(map[int64]bool)}
	for _, f := range functions {
		if f.result == funcDecision {
			if validation.decisionCalls == nil {
				validation.decisionCalls = make(map[string]bool)
			}
			validation.decisionCalls[f.name] = true
		}
	}
	if err := validation.check(parsed.NativeRep().Expr(), true, 0); err != nil {
		return nil, err
	}
	checked, issues := env.Check(parsed)
	if issues.Err() != nil {
		return nil, scriptCompileError(issues)
	}
	if checked.OutputType().Kind() != types.MapKind && !strategyDecisionType.IsExactType(checked.OutputType()) {
		return nil, errScriptResult
	}
	if err := validateScriptTypes(checked.NativeRep(), validation.memoryMaps); err != nil {
		return nil, err
	}
	program, err := env.Program(checked, options...)
	if err != nil || len(functions) == 0 {
		return program, err
	}
	entryProgram, err := newStrategyFunctionProgram(env, program, options)
	if err == nil {
		installStrategyNativeFunctions(functions)
	}
	return entryProgram, err
}

func scriptCompileError(issues *cel.Issues) error {
	first := issues.Errors()[0]
	return fmt.Errorf("第 %d 行，第 %d 列，%s", first.Location.Line(), first.Location.Column()+1, first.Message)
}

type scriptSyntax struct {
	public        bool
	remaining     int
	memoryMaps    map[int64]bool
	decisionCalls map[string]bool
}

func (s *scriptSyntax) check(expr ast.Expr, result bool, depth int) error {
	s.remaining--
	if s.remaining < 0 {
		return fmt.Errorf("策略展开后超过 %d 个表达式节点。", maxScriptNodes)
	}
	if depth > maxScriptDepth {
		return fmt.Errorf("策略表达式嵌套超过 %d 层。", maxScriptDepth)
	}
	check := func(nodes []ast.Expr, result bool) error {
		for _, node := range nodes {
			if err := s.check(node, result, depth+1); err != nil {
				return err
			}
		}
		return nil
	}
	if result {
		switch expr.Kind() {
		case ast.MapKind, ast.ComprehensionKind:
		case ast.CallKind:
			call := expr.AsCall()
			if call.FunctionName() == operators.Conditional || (call.IsMemberFunction() && s.decisionCalls[call.FunctionName()]) {
				break
			}
			fallthrough
		default:
			return errScriptResult
		}
	}
	switch expr.Kind() {
	case ast.MapKind:
		if !result {
			return errors.New("只有策略返回值可以创建对象。")
		}
		var input Input
		seen := make(map[string]bool)
		for _, item := range expr.AsMap().Entries() {
			entry := item.AsMapEntry()
			key := entry.Key()
			if key.Kind() != ast.LiteralKind {
				return errors.New("指令名称须为字符串常量。")
			}
			name, ok := key.AsLiteral().(types.String)
			button, axis := scriptControlField(&input, string(name))
			if !ok || (button == nil && axis == nil && name != "memory" && name != "work") || seen[string(name)] {
				return fmt.Errorf("无效或重复的指令名称 %q。", name)
			}
			seen[string(name)] = true
			if name == "memory" {
				if err := s.checkMemory(entry.Value(), depth+1); err != nil {
					return err
				}
				continue
			}
			if err := check([]ast.Expr{entry.Value()}, false); err != nil {
				return err
			}
		}
	case ast.ListKind:
		list := expr.AsList()
		items := list.Elements()
		if len(items) > maxScriptList || len(list.OptionalIndices()) > 0 {
			return fmt.Errorf("列表字面量最多包含 %d 个固定数值。", maxScriptList)
		}
		for _, item := range items {
			if !scriptNumericLiteral(item) {
				return errors.New("列表元素须为有限数值常量。")
			}
		}
		return check(items, false)
	case ast.StructKind:
		return errors.New("只有策略返回值可以创建对象。")
	case ast.SelectKind:
		return check([]ast.Expr{expr.AsSelect().Operand()}, false)
	case ast.CallKind:
		call := expr.AsCall()
		if call.IsMemberFunction() {
			if s.public {
				if reservedPlannerName(call.FunctionName()) {
					return fmt.Errorf("参赛脚本已停用 %s 查询。请自行选择动作与目标，可用的战场数据与查询见 /agent/strategy-guide。", call.FunctionName())
				}
			}
			if err := check([]ast.Expr{call.Target()}, false); err != nil {
				return err
			}
		}
		args := call.Args()
		if result && call.FunctionName() == operators.Conditional {
			if err := check(args[:1], false); err != nil {
				return err
			}
			return check(args[1:], true)
		}
		return check(args, false)
	case ast.ComprehensionKind:
		fold := expr.AsComprehension()
		if err := check([]ast.Expr{fold.IterRange(), fold.AccuInit(), fold.LoopCondition(), fold.LoopStep()}, false); err != nil {
			return err
		}
		return check([]ast.Expr{fold.Result()}, result)
	}
	return nil
}

func scriptNumericLiteral(expr ast.Expr) bool {
	// Depending on how the numeric token was written, a minus sign may be
	// represented by a unary operator over the literal.
	if expr.Kind() == ast.CallKind {
		call := expr.AsCall()
		if call.FunctionName() != operators.Negate || len(call.Args()) != 1 {
			return false
		}
		expr = call.Args()[0]
	}
	if expr.Kind() != ast.LiteralKind {
		return false
	}
	switch v := expr.AsLiteral().(type) {
	case types.Int, types.Uint:
		return true
	case types.Double:
		return !math.IsNaN(float64(v)) && !math.IsInf(float64(v), 0)
	}
	return false
}

func (s *scriptSyntax) checkMemory(expr ast.Expr, depth int) error {
	if expr.Kind() != ast.MapKind || len(expr.AsMap().Entries()) > maxScriptMemory {
		return fmt.Errorf("memory 须为最多包含 %d 个字段的对象。", maxScriptMemory)
	}
	s.memoryMaps[expr.ID()] = true
	seen := make(map[types.String]bool)
	for _, item := range expr.AsMap().Entries() {
		entry := item.AsMapEntry()
		key := entry.Key()
		if key.Kind() != ast.LiteralKind {
			return errors.New("memory 字段名须为字符串常量。")
		}
		name, ok := key.AsLiteral().(types.String)
		if !ok || len(name) == 0 || len(name) > 24 || seen[name] {
			return fmt.Errorf("无效或重复的 memory 字段名 %q。", name)
		}
		seen[name] = true
		if err := s.check(entry.Value(), false, depth+1); err != nil {
			return err
		}
	}
	return nil
}

func validateScriptTypes(checked *ast.AST, memoryMaps map[int64]bool) error {
	var err error
	ast.PostOrderVisit(checked.Expr(), ast.NewExprVisitor(func(expr ast.Expr) {
		if err != nil {
			return
		}
		switch expr.Kind() {
		case ast.MapKind:
			var input Input
			for _, item := range expr.AsMap().Entries() {
				entry := item.AsMapEntry()
				name := entry.Key().AsLiteral().Value().(string)
				valueType := checked.GetType(entry.Value().ID())
				kind := valueType.Kind()
				if kind == types.DynKind {
					continue
				}
				numeric := kind == types.IntKind || kind == types.UintKind || kind == types.DoubleKind
				if memoryMaps[expr.ID()] {
					if !numeric && kind != types.BoolKind {
						err = fmt.Errorf("memory.%s 须为布尔值或有限数字。", name)
						return
					}
					continue
				}
				if name == "memory" {
					continue
				}
				if name == "work" {
					if !strategyWorkType.IsExactType(valueType) {
						err = errors.New("work 字段须为工作区。")
						return
					}
					continue
				}
				button, _ := scriptControlField(&input, name)
				if button != nil && kind != types.BoolKind {
					err = fmt.Errorf("%s 须为 true 或 false。", name)
					return
				}
				if button == nil && !numeric {
					err = fmt.Errorf("%s 须为数字。", name)
					return
				}
			}
		case ast.CallKind:
			call := expr.AsCall()
			if call.FunctionName() != operators.Equals && call.FunctionName() != operators.NotEquals {
				return
			}
			for _, arg := range call.Args() {
				switch checked.GetType(arg.ID()).Kind() {
				case types.BoolKind, types.DoubleKind, types.IntKind, types.UintKind, types.StringKind:
					return // Comparing against a scalar cannot recursively traverse collections.
				}
			}
			err = errors.New("相等比较至少需要一个已知类型的布尔值、数字或字符串。")
		}
	}))
	return err
}

func scriptControlField(in *Input, name string) (*bool, *float64) {
	switch name {
	case "forward":
		return &in.Forward, nil
	case "reverse":
		return &in.Reverse, nil
	case "left":
		return &in.Left, nil
	case "right":
		return &in.Right, nil
	case "fire":
		return &in.Fire, nil
	case "aimOnly":
		return &in.AimOnly, nil
	case "stickX":
		return nil, &in.StickX
	case "stickY":
		return nil, &in.StickY
	case "aimX":
		return nil, &in.AimX
	case "aimY":
		return nil, &in.AimY
	default:
		return nil, nil
	}
}

func evaluateScript(program cel.Program, observation, memory map[string]any, arena *strategyArena) (Input, map[string]any, error) {
	var work *strategyWork
	return evaluateScriptDecision(program, observation, memory, arena, &work)
}

// Publish work only after every returned control and memory value is valid.
func evaluateScriptDecision(program cel.Program, observation, memory map[string]any, arena *strategyArena, stored **strategyWork) (Input, map[string]any, error) {
	work := *stored
	if work == nil {
		work = emptyStrategyWork
	}
	out, _, err := program.Eval(map[string]any{"observation": observation, "memory": memory, "arena": arena, "work": work})
	if err != nil {
		return Input{}, nil, err
	}
	if arena != nil && arena.exhausted {
		return Input{}, nil, errors.New("策略本次调用的战场查询过多。")
	}
	if d, ok := out.(*strategyDecision); ok {
		if d.hasMemory {
			memory = d.memory
		}
		if d.work != nil {
			work = d.work
		}
		*stored = work
		return d.input, memory, nil
	}
	controls, ok := out.(traits.Mapper)
	if !ok {
		return Input{}, nil, errors.New("策略须返回指令对象。")
	}
	var input Input
	for key, value := range scriptResultEntries(controls) {
		name, ok := key.(types.String)
		if !ok {
			return Input{}, nil, fmt.Errorf("无效的指令名称 %s。", key)
		}
		button, axis := scriptControlField(&input, string(name))
		switch {
		case button != nil:
			b, ok := value.(types.Bool)
			if !ok {
				return Input{}, nil, fmt.Errorf("%s 须为 true 或 false。", key)
			}
			*button = bool(b)
		case axis != nil:
			switch n := value.(type) {
			case types.Double:
				*axis = float64(n)
			case types.Int:
				*axis = float64(n)
			case types.Uint:
				*axis = float64(n)
			default:
				return Input{}, nil, fmt.Errorf("%s 须为数字。", key)
			}
			if math.IsNaN(*axis) || math.IsInf(*axis, 0) {
				return Input{}, nil, fmt.Errorf("%s 须为有限数字。", key)
			}
		case name == "work":
			next, ok := value.(*strategyWork)
			if !ok {
				return Input{}, nil, errors.New("work 字段须为工作区。")
			}
			work = next
		case name == "memory":
			memory, err = readScriptMemory(value)
			if err != nil {
				return Input{}, nil, err
			}
		default:
			return Input{}, nil, fmt.Errorf("无效的指令名称 %s。", key)
		}
	}
	normalizeControlAxes(&input)
	*stored = work
	return input, memory, nil
}

func readScriptMemory(value ref.Val) (map[string]any, error) {
	values, ok := value.(traits.Mapper)
	if !ok || values.Size().(types.Int) > maxScriptMemory {
		return nil, errors.New("memory 字段数量超出限制。")
	}
	memory := make(map[string]any, int(values.Size().(types.Int)))
	for key, v := range scriptResultEntries(values) {
		switch n := v.(type) {
		case types.Bool, types.Int, types.Uint:
		case types.Double:
			if math.IsNaN(float64(n)) || math.IsInf(float64(n), 0) {
				return nil, fmt.Errorf("memory.%s 须为有限数字。", key)
			}
		default:
			return nil, fmt.Errorf("memory.%s 须为布尔值或有限数字。", key)
		}
		name, ok := key.(types.String)
		if !ok {
			return nil, errors.New("memory 字段名须为字符串常量。")
		}
		memory[string(name)] = v.Value()
	}
	return memory, nil
}

// CEL map literals already contain fully adapted keys and values. Read each
// pair once, keeping the Mapper protocol for other representations.
func scriptResultEntries(m traits.Mapper) map[ref.Val]ref.Val {
	if entries, ok := m.Value().(map[ref.Val]ref.Val); ok {
		return entries
	}
	entries := make(map[ref.Val]ref.Val, int(m.Size().(types.Int)))
	for it := m.Iterator(); it.HasNext() == types.True; {
		key := it.Next()
		entries[key] = m.Get(key)
	}
	return entries
}
