package main

import (
	"maps"
	"reflect"
	"slices"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
	"cel.dev/cel-go/common/types/traits"
)

// A short-circuiting CEL comprehension can spend a different number of query
// points depending on which key it visits first. Give scripts the same order
// on every run without sorting observation fields on ordinary field access.
type strategyValueAdapter struct{}

func (a strategyValueAdapter) NativeToValue(v any) ref.Val {
	switch value := v.(type) {
	case map[string]any:
		return orderedStrategyMap(value)
	case *sampledScriptBullet:
		return a.NativeToValue(value.observation())
	case *scriptBulletList:
		return types.NewDynamicList(a, value.inlineBullets)
	case []map[string]any:
		return types.NewDynamicList(a, value)
	default:
		return types.DefaultTypeAdapter.NativeToValue(v)
	}
}

// Wrap an immutable native map without allocating intermediate CEL objects
// on every nested observation lookup.
type orderedStrategyMap map[string]any

func (m orderedStrategyMap) Find(key ref.Val) (ref.Val, bool) {
	name, ok := key.(types.String)
	if !ok {
		return nil, false
	}
	value, found := m[string(name)]
	if !found {
		return nil, false
	}
	return (strategyValueAdapter{}).NativeToValue(value), true
}

func (m orderedStrategyMap) Get(key ref.Val) ref.Val {
	value, found := m.Find(key)
	if !found {
		return types.ValOrErr(value, "no such key: %v", key)
	}
	return value
}

func (m orderedStrategyMap) Contains(key ref.Val) ref.Val {
	_, found := m.Find(key)
	return types.Bool(found)
}

func (m orderedStrategyMap) Size() ref.Val  { return types.Int(len(m)) }
func (m orderedStrategyMap) Type() ref.Type { return types.MapType }
func (m orderedStrategyMap) Value() any     { return map[string]any(m) }

// Delegate general CEL conversions and structural equality to cel-go.
func (m orderedStrategyMap) standard() traits.Mapper {
	return types.NewStringInterfaceMap(strategyValueAdapter{}, map[string]any(m))
}

func (m orderedStrategyMap) ConvertToNative(t reflect.Type) (any, error) {
	return m.standard().ConvertToNative(t)
}

func (m orderedStrategyMap) ConvertToType(t ref.Type) ref.Val { return m.standard().ConvertToType(t) }
func (m orderedStrategyMap) Equal(other ref.Val) ref.Val      { return m.standard().Equal(other) }

func (m orderedStrategyMap) Iterator() traits.Iterator {
	keys := slices.Sorted(maps.Keys(m))
	return types.NewStringList(types.DefaultTypeAdapter, keys).Iterator()
}
