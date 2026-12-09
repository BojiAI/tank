package main

import (
	"fmt"
	"strings"
	"testing"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

func TestStrategyFunctionCompilesBoundedControlFlow(t *testing.T) {
	const source = `func total(skip bool) float64 {
		sum := 0
		for i := range 8 {
			if i == 2 && skip { continue }
			if i == 6 { break }
			for j := range 2 {
				if j == 1 { continue }
				sum = sum + i
			}
			i = -1
		}
		return sum
	}
	func safe(test bool) bool {
		if test || (false && 1 / 0 > 0) { return true } else { return false }
	}
	func scope(x float64) float64 {
		if x > 2 {
			x := x * 2
			return x
		}
		for range 0 { return 123 }
		return x
	}`
	functions, err := compileStrategyFunctions(source)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		fn   int
		arg  ref.Val
		want ref.Val
	}{
		{0, types.False, types.Double(15)}, {0, types.True, types.Double(13)},
		{1, types.False, types.False}, {1, types.True, types.True},
		{2, types.Double(4), types.Double(8)}, {2, types.Double(1), types.Double(1)},
	} {
		budget := 1200
		result, err := functions[tc.fn].eval(nil, []ref.Val{tc.arg}, &budget)
		if err != nil || result != tc.want {
			t.Errorf("%s(%v) = %v, %v; want %v", functions[tc.fn].name, tc.arg, result, err, tc.want)
		}
	}
}

func TestStrategyFunctionCompilerValidatesAllBranchesAndLocations(t *testing.T) {
	for _, tc := range []struct{ name, source, message string }{
		{"physical syntax location", "func f() bool {\n//line elsewhere:99\nreturn + }", "第 3 行"},
		{"invalid return", "func f(x float64) bool {\n return x\n}", "第 2 行"},
		{"unterminated", "func f(x bool) bool { if x { return true } }", "可能未执行 return"},
		{"named result", "func f() (x float64) { return 1 }", "未命名"},
		{"initializer", "func f() bool { if x:=1; x>0 { return true }; return false }", "if"},
		{"unbounded loop", "func f() float64 { for {} }", "不支持此语句"},
		{"variable bound", "func f(n float64) bool { for range n {} ; return false }", "整数字面量"},
		{"large bound", "func f() bool { for range 65 {} ; return false }", "0 至 64"},
		{"recursive call", "func f() bool { return f() }", "递归"},
		{"forward reference", "func first() bool {return later()}\nfunc later() bool {return true}", "先声明"},
		{"mutual recursion", "func first() bool {return later()}\nfunc later() bool {return first()}", "先声明"},
		{"reserved primitive", "func sqrt(x float64) float64 {return x}", "已保留"},
		{"wrong helper type", "func one(x float64) float64 {return x}\nfunc two() float64 {return one(false)}", "参数类型"},
		{"wrong helper arity", "func one(x float64) float64 {return x}\nfunc two() float64 {return one()}", "需要 1 个参数"},
		{"internal query", "func f(x float64) bool { return aim(x).clear }", "未知函数"},
		{"unknown query field", "func f() bool { return shotMuzzle(1,0).clear }", "字段"},
		{"incompatible assignment", "func f() float64 { x:=1; x=true; return x }", "类型"},
		{"nonbool logical", "func f() bool { return false && 1 }", "逻辑运算"},
		{"unreachable invalid branch", "func f() bool { if false { return bad() }; return true }", "未知函数"},
		{"loop leaked variable", "func f() float64 { for i := range 1 {}; return i }", "未知局部变量"},
		{"break outside loop", "func f() bool { break }", "循环内"},
		{"duplicate function", "func f() bool {return true}\nfunc f() bool {return true}", "重复"},
		{"duplicate parameter", "func f(a, a float64) bool { return true }", "重复"},
		{"duplicate local", "func f(x float64) bool { x:=1; return true }", "重复"},
		{"empty", "// none", "至少需要"},
		{"unsupported import", "import \"math\"\nfunc f() bool{return true}", "只接受 func"},
		{"extra statement", "func f() bool {return false; return true}", "不可到达"},
		{"source depth", "func f() bool {return " + strings.Repeat("(", maxScriptDepth) + "true" + strings.Repeat(")", maxScriptDepth) + "}", "嵌套上限"},
		{"total nodes", "func f() float64 {x:=0;" + strings.Repeat("x=x+1;", maxScriptNodes/5+1) + "return x}", "节点"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := compileStrategyFunctions(tc.source); err == nil || !strings.Contains(err.Error(), tc.message) {
				t.Fatalf("compile error %v, want %q", err, tc.message)
			}
		})
	}
}

func TestStrategyFunctionSeparatorUsesSourceTokens(t *testing.T) {
	header := "/* strategy header\n---\n*/\nfunc different() bool {\n\treturn `first\n---\nlast` != `other`\n}\n"
	entry := "{\"fire\": arena.different()}"
	for _, eol := range []string{"\n", "\r\n"} {
		h := strings.ReplaceAll(header, "\n", eol)
		source := h + " \t--- \t" + eol + entry
		gotHeader, gotEntry, err := splitStrategyFunctions(source)
		if err != nil || gotHeader != h || gotEntry != strings.Repeat("\n", strings.Count(h, "\n")+1)+entry {
			t.Fatalf("split %q: header %q, entry %q, error %v", eol, gotHeader, gotEntry, err)
		}
		if _, err := compileScript(source); err != nil {
			t.Fatalf("valid script %q: %v", eol, err)
		}
		bad := h + "---" + eol + "{\"fire\": unknown}"
		if _, err := compileScript(bad); err == nil || !strings.Contains(err.Error(), "第 10 行") {
			t.Fatalf("expected error on original CEL line, got %v", err)
		}
	}
	for _, plain := range []string{"\n// func\n{}", "{\"fire\": '''first\n---\nlast''' == ''}", "/* func */\n{}"} {
		h, e, err := splitStrategyFunctions(plain)
		if err != nil || h != "" || e != plain {
			t.Fatalf("plain source was split: %q, %q, %v", h, e, err)
		}
	}
	for _, suffix := range []string{"", "--- discard\n", "---", "---\r\n  // comment only"} {
		_, _, err := splitStrategyFunctions("func empty() bool {return true}\n" + suffix)
		if err == nil || !strings.Contains(err.Error(), "CEL 入口") {
			t.Errorf("missing separator or entry %q: %v", suffix, err)
		}
	}
}

func TestStrategyFunctionsCallEarlierDeclarations(t *testing.T) {
	const source = `func score(x float64, active bool) float64 {
		if active { return x * 2 }
		return 0
	}
	func vote(x float64) bool { return score(x, x > 0) >= 2 }
	func combine(count bool) float64 {
		total := 0
		for i := range 3 {
			total = total + score(i, vote(i) && count)
		}
		return total
	}`
	fns, err := compileStrategyFunctions(source)
	if err != nil {
		t.Fatal(err)
	}
	if fns[2].callDepth != 3 {
		t.Fatalf("call depth = %d, want 3", fns[2].callDepth)
	}
	for _, tc := range []struct {
		arg  types.Bool
		want types.Double
	}{{types.True, 6}, {types.False, 0}} {
		budget := 400
		val, err := fns[2].eval(nil, []ref.Val{tc.arg}, &budget)
		if err != nil || val != tc.want {
			t.Fatalf("combine(%v) = %v, %v, want %v", tc.arg, val, err, tc.want)
		}
	}
	var chain strings.Builder
	chain.WriteString("func level0() bool {return true}\n")
	for i := 1; i < maxScriptDepth; i++ {
		fmt.Fprintf(&chain, "func level%d() bool {return level%d()}\n", i, i-1)
	}
	if _, err := compileStrategyFunctions(chain.String()); err != nil {
		t.Fatalf("maximum allowed depth: %v", err)
	}
	fmt.Fprintf(&chain, "func deep() bool {return level%d()}\n", maxScriptDepth-1)
	if _, err := compileStrategyFunctions(chain.String()); err == nil || !strings.Contains(err.Error(), "调用链") {
		t.Fatalf("excessive call depth: %v", err)
	}
}
