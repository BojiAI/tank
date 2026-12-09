package main

import "strings"

type callsignReservedError struct{ Conflicts []callsignConflict }

func (e *callsignReservedError) Error() string {
	return "以 Bot 和空格开头的游戏昵称仅供机器人使用，请选择其他游戏昵称。"
}

func reservedCallsign(name string) bool {
	key := canonicalCallsign(name)
	return key == "bot" || strings.HasPrefix(key, "bot ")
}

func reservedCallsigns(names []string) error {
	var conflicts []callsignConflict
	for seat, name := range names {
		if reservedCallsign(name) {
			conflicts = append(conflicts, callsignConflict{Seat: seat, Name: cleanCallsign(name)})
		}
	}
	if len(conflicts) != 0 {
		return &callsignReservedError{Conflicts: conflicts}
	}
	return nil
}
