package main

import (
	"errors"
	"go/scanner"
	"go/token"
	"strings"
)

// Inspect only the first token of an ordinary CEL file. When it is a function
// header, the Go lexer distinguishes a real separator from text inside strings
// or comments. CEL still parses the entire entry with its own syntax.
func splitStrategyFunctions(source string) (header, entry string, err error) {
	file := token.NewFileSet().AddFile("", -1, len(source))
	var lexer scanner.Scanner
	lexer.Init(file, []byte(source), func(token.Position, string) {}, 0)
	if _, first, _ := lexer.Scan(); first != token.FUNC {
		return "", source, nil
	}
	for {
		pos, kind, _ := lexer.Scan()
		switch kind {
		case token.EOF:
			return "", "", errors.New("函数声明后需要独占一行的 ---，然后填写 CEL 入口表达式。")
		case token.DEC: // The Go lexer splits --- into -- and -.
			offset := file.Offset(pos)
			start := strings.LastIndexByte(source[:offset], '\n') + 1
			line, _, _ := strings.Cut(source[start:], "\n")
			if strings.TrimSpace(line) != "---" {
				continue
			}
			lexer.Scan() // Consume the remaining '-'.
			if _, first, _ := lexer.Scan(); first == token.EOF {
				return "", "", errors.New("--- 之后需要 CEL 入口表达式。")
			}
			// Keep the original line numbers for diagnostics from the CEL parser.
			end := min(start+len(line)+1, len(source))
			return source[:start], strings.Repeat("\n", strings.Count(source[:end], "\n")) + source[end:], nil
		}
	}
}
