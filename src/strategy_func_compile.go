package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/scanner"
	"go/token"
	"math"
	"strconv"
	"strings"
)

// The parser supplies source positions and Go's expression precedence. Only
// the constructs lowered below become executable instructions.
func compileStrategyFunctions(source string) ([]*strategyFunction, error) {
	if len(source) > maxScriptBytes {
		return nil, fmt.Errorf("函数源码超过 %d 字节。", maxScriptBytes)
	}
	files := token.NewFileSet()
	file, err := parser.ParseFile(files, "", "package strategy\n"+strings.TrimPrefix(source, "\uFEFF"), parser.SkipObjectResolution)
	if err != nil {
		if list, ok := err.(scanner.ErrorList); ok && len(list) > 0 {
			first := list[0]
			parsedFile := files.File(token.Pos(files.Base() - 1))
			physical := files.PositionFor(parsedFile.Pos(first.Pos.Offset), false)
			return nil, fmt.Errorf("第 %d 行，第 %d 列，%s", max(1, physical.Line-1), physical.Column, first.Msg)
		}
		return nil, err
	}
	if len(file.Decls) == 0 {
		return nil, fmt.Errorf("函数区至少需要一个 func 声明。")
	}
	earlier := make(map[string]*strategyFunction)
	var functions []*strategyFunction
	remaining := maxScriptNodes
	for _, declaration := range file.Decls {
		c := functionCompiler{files: files, function: &strategyFunction{callDepth: 1}, earlier: earlier, scope: &functionScope{names: make(map[string]functionRegister)}}
		fn, ok := declaration.(*ast.FuncDecl)
		if !ok {
			return nil, c.errorAt(declaration, "函数区只接受 func 声明。")
		}
		if !strategyFunctionName(fn.Name.Name) || earlier[fn.Name.Name] != nil {
			return nil, c.errorAt(fn.Name, "无效或重复的函数名 %q。", fn.Name.Name)
		}
		if _, primitive := strategyFuncSignatures[fn.Name.Name]; primitive {
			return nil, c.errorAt(fn.Name, "函数名称 %q 已保留给公开原语。", fn.Name.Name)
		}
		c.function.name = fn.Name.Name
		// Count source AST nodes even in branches that are never taken, before
		// recursive compilation. The caller shares this count with the CEL entry.
		depth := 0
		ast.Inspect(fn, func(n ast.Node) bool {
			if n == nil {
				depth--
				return true
			}
			if c.err != nil {
				return false
			}
			if depth > maxScriptDepth || remaining == 0 {
				c.fail(n, "函数超过策略的 %d 个节点或 %d 层嵌套上限。", maxScriptNodes, maxScriptDepth)
				return false
			}
			c.function.nodes++
			remaining--
			depth++
			return true
		})
		if c.err == nil {
			c.compileFunction(fn)
		}
		if c.err != nil {
			return nil, c.err
		}
		earlier[c.function.name] = c.function
		functions = append(functions, c.function)
	}
	return functions, nil
}

func strategyFunctionName(name string) bool {
	if name == "" || name == "_" || name == "true" || name == "false" || name == "nil" {
		return false
	}
	for i, r := range name {
		if r != '_' && !(r >= 'a' && r <= 'z') && !(r >= 'A' && r <= 'Z') && !(i > 0 && r >= '0' && r <= '9') {
			return false
		}
	}
	return true
}

type functionRegister struct {
	slot int
	kind strategyFuncType
}

type functionScope struct {
	parent *functionScope
	names  map[string]functionRegister
}

type functionLoop struct {
	breaks, continues []int
}

type functionCompiler struct {
	files    *token.FileSet
	function *strategyFunction
	earlier  map[string]*strategyFunction
	scope    *functionScope
	loop     *functionLoop
	next     int // first free register; temporaries are reused after each statement
	err      error
}

func (c *functionCompiler) errorAt(n ast.Node, format string, args ...any) error {
	p := c.files.PositionFor(n.Pos(), false)
	return fmt.Errorf("第 %d 行，第 %d 列，%s", p.Line-1, p.Column, fmt.Sprintf(format, args...))
}

func (c *functionCompiler) fail(n ast.Node, format string, args ...any) {
	if c.err == nil {
		c.err = c.errorAt(n, format, args...)
	}
}

func (c *functionCompiler) newRegister(kind strategyFuncType) functionRegister {
	r := functionRegister{slot: c.next, kind: kind}
	c.next++
	c.function.registers = max(c.function.registers, c.next)
	return r
}

func (c *functionCompiler) emit(instruction strategyFuncInstruction) int {
	pc := len(c.function.code)
	c.function.code = append(c.function.code, instruction)
	return pc
}

func (c *functionCompiler) bind(id *ast.Ident, r functionRegister) {
	if !strategyFunctionName(id.Name) || c.scope.names[id.Name].kind != funcInvalid {
		c.fail(id, "无效或重复的局部变量名 %q。", id.Name)
		return
	}
	c.scope.names[id.Name] = r
}

func (c *functionCompiler) lookup(id *ast.Ident) functionRegister {
	for scope := c.scope; scope != nil; scope = scope.parent {
		if r, ok := scope.names[id.Name]; ok {
			return r
		}
	}
	c.fail(id, "未知局部变量 %q。", id.Name)
	return functionRegister{}
}

func (c *functionCompiler) declaredType(e ast.Expr) strategyFuncType {
	if id, ok := e.(*ast.Ident); ok {
		switch id.Name {
		case "snapshot":
			return funcSnapshot
		case "memory":
			return funcMemory
		case "decision":
			return funcDecision
		case "workspace":
			return funcWorkspace
		case "intGrid":
			return funcIntGrid
		case "float64":
			return funcNumber
		case "bool":
			return funcBool
		case "string":
			return funcString
		}
	}
	c.fail(e, "未知函数类型。可用 float64、bool、string、workspace、intGrid、snapshot、memory 或 decision。")
	return funcInvalid
}

func (c *functionCompiler) compileFunction(fn *ast.FuncDecl) {
	if fn.Recv != nil || fn.Type.TypeParams != nil || fn.Body == nil {
		c.fail(fn, "策略函数须有函数体，且不能声明方法或类型参数。")
		return
	}
	for _, group := range fn.Type.Params.List {
		kind := c.declaredType(group.Type)
		if len(group.Names) == 0 {
			c.fail(group, "每个参数必须命名。")
			return
		}
		for _, id := range group.Names {
			c.bind(id, c.newRegister(kind))
			c.function.params = append(c.function.params, kind)
		}
	}
	results := fn.Type.Results
	if results == nil || len(results.List) != 1 || len(results.List[0].Names) != 0 {
		c.fail(fn.Type, "函数须声明一个未命名的返回值。")
		return
	}
	c.function.result = c.declaredType(results.List[0].Type)
	if !c.statements(fn.Body.List) {
		c.fail(fn.Body, "函数可能未执行 return。")
	}
}

// A terminated block cannot fall through. A loop may always finish, so a
// function which only returns inside a loop must supply a fallback return.
func (c *functionCompiler) statements(body []ast.Stmt) bool {
	terminated := false
	for _, statement := range body {
		if c.err != nil {
			return false
		}
		if terminated {
			c.fail(statement, "此语句不可到达。")
			return false
		}
		terminated = c.statement(statement)
	}
	return terminated
}

func (c *functionCompiler) block(block *ast.BlockStmt) bool {
	saved, mark := c.scope, c.next
	c.scope = &functionScope{parent: saved, names: make(map[string]functionRegister)}
	terminated := c.statements(block.List)
	c.scope, c.next = saved, mark
	return terminated
}

func (c *functionCompiler) statement(statement ast.Stmt) bool {
	mark := c.next
	switch s := statement.(type) {
	case *ast.AssignStmt:
		if len(s.Lhs) != 1 || len(s.Rhs) != 1 || (s.Tok != token.ASSIGN && s.Tok != token.DEFINE) {
			c.fail(s, "每次用 := 或 = 给一个局部变量赋值。")
			return false
		}
		id, ok := s.Lhs[0].(*ast.Ident)
		if !ok {
			c.fail(s.Lhs[0], "只能给局部变量赋值。")
			return false
		}
		var dst functionRegister
		if s.Tok == token.DEFINE {
			dst = c.newRegister(funcInvalid)
			mark = c.next // keep the local, discard RHS temporaries
		} else {
			dst = c.lookup(id)
		}
		value := c.expr(s.Rhs[0])
		if s.Tok == token.DEFINE {
			dst.kind = value.kind
			c.bind(id, dst)
		} else if dst.kind != value.kind {
			c.fail(s, "赋值时变量类型必须保持一致。")
		}
		c.emit(strategyFuncInstruction{op: fnCopy, dst: dst.slot, a: value.slot})
	case *ast.ReturnStmt:
		if len(s.Results) != 1 {
			c.fail(s, "return 需要一个返回值。")
			return false
		}
		value := c.expr(s.Results[0])
		if value.kind != c.function.result {
			c.fail(s, "返回值与声明的类型不符。")
		}
		c.emit(strategyFuncInstruction{op: fnReturn, a: value.slot})
		c.next = mark
		return true
	case *ast.IfStmt:
		return c.ifStatement(s)
	case *ast.RangeStmt:
		c.rangeStatement(s)
	case *ast.BranchStmt:
		if c.loop == nil || s.Label != nil || (s.Tok != token.BREAK && s.Tok != token.CONTINUE) {
			c.fail(s, "只支持循环内无标签的 break 或 continue。")
			return false
		}
		jump := c.emit(strategyFuncInstruction{op: fnJump})
		if s.Tok == token.BREAK {
			c.loop.breaks = append(c.loop.breaks, jump)
		} else {
			c.loop.continues = append(c.loop.continues, jump)
		}
		return true
	case *ast.BlockStmt:
		return c.block(s)
	default:
		c.fail(s, "不支持此语句，只接受赋值、条件、定长循环和返回。")
	}
	c.next = mark
	return false
}

func (c *functionCompiler) ifStatement(s *ast.IfStmt) bool {
	if s.Init != nil {
		c.fail(s.Init, "请在 if 之前声明条件变量。")
		return false
	}
	mark := c.next
	condition := c.expr(s.Cond)
	if condition.kind != funcBool {
		c.fail(s.Cond, "if 条件须为 bool。")
	}
	no := c.emit(strategyFuncInstruction{op: fnJumpFalse, a: condition.slot})
	c.next = mark
	yesDone := c.block(s.Body)
	if s.Else == nil {
		c.function.code[no].target = len(c.function.code)
		return false
	}
	end := c.emit(strategyFuncInstruction{op: fnJump})
	c.function.code[no].target = len(c.function.code)
	noDone := c.statement(s.Else)
	c.function.code[end].target = len(c.function.code)
	return yesDone && noDone
}

func (c *functionCompiler) rangeStatement(s *ast.RangeStmt) {
	lit, ok := s.X.(*ast.BasicLit)
	if !ok || lit.Kind != token.INT {
		c.fail(s.X, "range 需要 0 至 64 的整数字面量。")
		return
	}
	limit, err := strconv.ParseUint(lit.Value, 0, 8)
	if err != nil || limit > 64 || s.Value != nil || (s.Key != nil && s.Tok != token.DEFINE) {
		c.fail(s, "循环写作 for i := range N 或 for range N，N 为 0 至 64 的整数。")
		return
	}
	savedScope, savedLoop, mark := c.scope, c.loop, c.next
	c.scope = &functionScope{parent: savedScope, names: make(map[string]functionRegister)}
	c.loop = &functionLoop{}
	index, end, one, cond := c.newRegister(funcNumber), c.newRegister(funcNumber), c.newRegister(funcNumber), c.newRegister(funcBool)
	c.emit(strategyFuncInstruction{op: fnNumber, dst: index.slot})
	c.emit(strategyFuncInstruction{op: fnNumber, dst: end.slot, number: float64(limit)})
	c.emit(strategyFuncInstruction{op: fnNumber, dst: one.slot, number: 1})
	test := c.emit(strategyFuncInstruction{op: fnLT, dst: cond.slot, a: index.slot, b: end.slot})
	exit := c.emit(strategyFuncInstruction{op: fnJumpFalse, a: cond.slot})
	if s.Key != nil {
		id, ok := s.Key.(*ast.Ident)
		if !ok {
			c.fail(s.Key, "循环变量必须是标识符。")
			return
		}
		// A script may assign to its iteration variable. Keep the actual
		// cursor private so this cannot extend the declared loop bound.
		item := c.newRegister(funcNumber)
		c.bind(id, item)
		c.emit(strategyFuncInstruction{op: fnCopy, dst: item.slot, a: index.slot})
	}
	c.block(s.Body)
	for _, pc := range c.loop.continues {
		c.function.code[pc].target = len(c.function.code)
	}
	c.emit(strategyFuncInstruction{op: fnAdd, dst: index.slot, a: index.slot, b: one.slot})
	c.emit(strategyFuncInstruction{op: fnJump, target: test})
	c.function.code[exit].target = len(c.function.code)
	for _, pc := range c.loop.breaks {
		c.function.code[pc].target = len(c.function.code)
	}
	c.scope, c.loop, c.next = savedScope, savedLoop, mark
}

func (c *functionCompiler) expr(e ast.Expr) functionRegister {
	if c.err != nil {
		return functionRegister{}
	}
	switch x := e.(type) {
	case *ast.ParenExpr:
		return c.expr(x.X)
	case *ast.Ident:
		if x.Name == "true" || x.Name == "false" {
			dst := c.newRegister(funcBool)
			value := 0.0
			if x.Name == "true" {
				value = 1
			}
			c.emit(strategyFuncInstruction{op: fnBool, dst: dst.slot, number: value})
			return dst
		}
		return c.lookup(x)
	case *ast.BasicLit:
		return c.literal(x)
	case *ast.UnaryExpr:
		value := c.expr(x.X)
		op := fnNeg
		switch {
		case x.Op == token.ADD && value.kind == funcNumber:
			return value
		case x.Op == token.SUB && value.kind == funcNumber:
		case x.Op == token.NOT && value.kind == funcBool:
			op = fnNot
		default:
			c.fail(x, "一元运算 %s 的类型不匹配。", x.Op)
			return functionRegister{}
		}
		dst := c.newRegister(value.kind)
		c.emit(strategyFuncInstruction{op: op, dst: dst.slot, a: value.slot})
		return dst
	case *ast.BinaryExpr:
		return c.binary(x)
	case *ast.SelectorExpr:
		object := c.expr(x.X)
		if schema := strategySnapshotFields[object.kind]; schema != nil {
			kind := schema[x.Sel.Name]
			if kind == funcInvalid {
				c.fail(x, "战场快照没有字段 %q。", x.Sel.Name)
				return functionRegister{}
			}
			dst := c.newRegister(kind)
			key := x.Sel.Name
			if kind == funcProjectileList {
				key = "bullets"
			} else if object.kind == funcPickupRow && key == "kind" {
				key = "type"
			}
			c.emit(strategyFuncInstruction{op: fnSnapshotField, a: object.slot, dst: dst.slot, target: int(kind), text: key})
			return dst
		}
		kind := strategyFuncFieldType(object.kind, x.Sel.Name)
		if kind == funcInvalid {
			c.fail(x, "无法读取查询结果字段 %q。", x.Sel.Name)
		}
		dst := c.newRegister(kind)
		c.emit(strategyFuncInstruction{op: fnField, dst: dst.slot, a: object.slot, target: int(object.kind), text: x.Sel.Name})
		return dst
	case *ast.CallExpr:
		return c.call(x)
	case *ast.IndexExpr:
		return c.snapshotIndex(x)
	case *ast.CompositeLit:
		return c.recordLiteral(x)
	default:
		c.fail(x, "不支持此表达式。")
		return functionRegister{}
	}
}

func (c *functionCompiler) literal(x *ast.BasicLit) functionRegister {
	if x.Kind == token.STRING {
		value, err := strconv.Unquote(x.Value)
		if err != nil {
			c.fail(x, "无效的字符串。")
		}
		dst := c.newRegister(funcString)
		c.emit(strategyFuncInstruction{op: fnString, dst: dst.slot, text: value})
		return dst
	}
	var number float64
	var err error
	switch x.Kind {
	case token.INT:
		var n uint64
		n, err = strconv.ParseUint(x.Value, 0, 64)
		number = float64(n)
	case token.FLOAT:
		number, err = strconv.ParseFloat(x.Value, 64)
	default:
		c.fail(x, "只接受数值和字符串字面量。")
		return functionRegister{}
	}
	if err != nil || math.IsNaN(number) || math.IsInf(number, 0) {
		c.fail(x, "无效或过大的数值字面量。")
	}
	dst := c.newRegister(funcNumber)
	c.emit(strategyFuncInstruction{op: fnNumber, dst: dst.slot, number: number})
	return dst
}

var strategyNumericOps = map[token.Token]strategyFuncOp{
	token.ADD: fnAdd, token.SUB: fnSub, token.MUL: fnMul, token.QUO: fnDiv, token.REM: fnMod,
	token.LSS: fnLT, token.LEQ: fnLE, token.GTR: fnGT, token.GEQ: fnGE,
}

func (c *functionCompiler) binary(x *ast.BinaryExpr) functionRegister {
	left := c.expr(x.X)
	if x.Op == token.LAND || x.Op == token.LOR {
		if left.kind != funcBool {
			c.fail(x.X, "逻辑运算需要 bool。")
		}
		dst := c.newRegister(funcBool)
		c.emit(strategyFuncInstruction{op: fnCopy, dst: dst.slot, a: left.slot})
		jump := c.emit(strategyFuncInstruction{op: fnJumpFalse, a: dst.slot})
		if x.Op == token.LOR {
			c.function.code[jump].target = jump + 2
			jump = c.emit(strategyFuncInstruction{op: fnJump})
		}
		right := c.expr(x.Y)
		if right.kind != funcBool {
			c.fail(x.Y, "逻辑运算需要 bool。")
		}
		c.emit(strategyFuncInstruction{op: fnCopy, dst: dst.slot, a: right.slot})
		c.function.code[jump].target = len(c.function.code)
		return dst
	}
	right := c.expr(x.Y)
	op, valid := strategyNumericOps[x.Op]
	kind := funcNumber
	switch x.Op {
	case token.EQL, token.NEQ:
		kind = funcBool
		switch left.kind {
		case funcNumber:
			op, valid = fnNumEq, true
		case funcString:
			op, valid = fnStringEq, true
		case funcBool:
			op, valid = fnBoolEq, true
		}
	case token.LSS, token.LEQ, token.GTR, token.GEQ:
		kind = funcBool
	}
	if !valid || left.kind != right.kind || (x.Op != token.EQL && x.Op != token.NEQ && left.kind != funcNumber) {
		c.fail(x, "运算 %s 不支持这两个操作数类型。", x.Op)
	}
	dst := c.newRegister(kind)
	c.emit(strategyFuncInstruction{op: op, dst: dst.slot, a: left.slot, b: right.slot})
	if x.Op == token.NEQ {
		c.emit(strategyFuncInstruction{op: fnNot, dst: dst.slot, a: dst.slot})
	}
	return dst
}

func (c *functionCompiler) call(call *ast.CallExpr) functionRegister {
	if sel, ok := call.Fun.(*ast.SelectorExpr); ok && !call.Ellipsis.IsValid() {
		if namespace, ok := sel.X.(*ast.Ident); ok && namespace.Name == "budget" && len(call.Args) == 0 {
			var op strategyFuncOp
			switch sel.Sel.Name {
			case "fuel":
				op = fnFuelLeft
			case "queries":
				op = fnQueriesLeft
			default:
				return c.collectionCall(call, sel)
			}
			dst := c.newRegister(funcNumber)
			c.emit(strategyFuncInstruction{op: op, dst: dst.slot})
			return dst
		}
		if ns, ok := sel.X.(*ast.Ident); ok && ns.Name == "math" {
			name := ns.Name + "." + sel.Sel.Name
			if _, exists := strategyFuncSignatures[name]; exists {
				return c.namedCall(call, name)
			}
		}
		return c.collectionCall(call, sel)
	}
	id, ok := call.Fun.(*ast.Ident)
	if !ok || call.Ellipsis.IsValid() {
		c.fail(call, "只能按函数名称调用。")
		return functionRegister{}
	}
	return c.namedCall(call, id.Name)
}

func (c *functionCompiler) namedCall(call *ast.CallExpr, name string) functionRegister {
	if name == c.function.name {
		c.fail(call.Fun, "策略函数不能递归调用自身。")
		return functionRegister{}
	}
	if name == "len" && c.earlier[name] == nil && len(call.Args) == 1 {
		arg := c.expr(call.Args[0])
		if strategySnapshotElement[arg.kind] == funcInvalid {
			c.fail(call, "len 需要快照中的列表。")
			return functionRegister{}
		}
		dst := c.newRegister(funcNumber)
		c.emit(strategyFuncInstruction{op: fnSnapshotLen, a: arg.slot, dst: dst.slot})
		return dst
	}
	params, kind := strategyFuncCallType(name)
	instruction := strategyFuncInstruction{op: strategyFuncSignatures[name].op, text: name}
	if callee := c.earlier[name]; callee != nil {
		params, kind = callee.params, callee.result
		instruction.op, instruction.callee = fnUserCall, callee
		c.function.callDepth = max(c.function.callDepth, callee.callDepth+1)
		if c.function.callDepth > maxScriptDepth {
			c.fail(call, "函数调用链超过 %d 层。", maxScriptDepth)
			return functionRegister{}
		}
	}
	if kind == funcInvalid {
		c.fail(call, "未知函数 %q，只能调用公开原语和先声明的函数。", name)
		return functionRegister{}
	}
	if len(params) != len(call.Args) {
		c.fail(call, "函数 %q 需要 %d 个参数。", name, len(params))
		return functionRegister{}
	}
	if instruction.op == fnCall || instruction.op == fnUserCall {
		instruction.args = make([]int, len(call.Args))
	}
	for i, arg := range call.Args {
		value := c.expr(arg)
		if value.kind != params[i] {
			c.fail(arg, "函数 %q 的第 %d 个参数类型不匹配。", name, i+1)
		}
		if instruction.args != nil {
			instruction.args[i] = value.slot
		} else if i == 0 {
			instruction.a = value.slot
		} else {
			instruction.b = value.slot
		}
	}
	dst := c.newRegister(kind)
	instruction.dst = dst.slot
	c.emit(instruction)
	return dst
}
