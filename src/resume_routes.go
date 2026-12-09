package main

import (
	"crypto/sha256"
	"time"
)

const maxResumeRoutes = 1024

// Called with Hub.mu held. Routes follow the destination room across renames.
func (h *Hub) resumeDestination(code, token string, now time.Time) (*Room, string) {
	route, ok := h.resumeRoutes[resumeRouteKey{code, sha256.Sum256([]byte(token))}]
	if ok && now.Before(route.Until) && route.Room != nil && h.rooms[route.Room.Code] == route.Room {
		if p := route.Returned; p != nil {
			if p.Away != nil || !route.Room.contains(p) {
				return nil, token
			}
			return route.Room, p.Token
		}
		return route.Room, token
	}
	return nil, token
}

// Room renames and matchmaking returns share the same bounded reconnect cache.
// Called with Hub.mu held. Refreshing a route never evicts another credential.
func (h *Hub) rememberResumeRoute(code, token string, room *Room, now time.Time, returned ...*Player) {
	if token == "" {
		return
	}
	if h.resumeRoutes == nil {
		h.resumeRoutes = make(map[resumeRouteKey]resumeRoute)
	}
	key := resumeRouteKey{code, sha256.Sum256([]byte(token))}
	if _, exists := h.resumeRoutes[key]; !exists && len(h.resumeRoutes) >= maxResumeRoutes {
		// Recover stale capacity before discarding a still-valid reconnect.
		for oldKey, route := range h.resumeRoutes {
			if !now.Before(route.Until) || route.Room == nil || h.rooms[route.Room.Code] != route.Room {
				delete(h.resumeRoutes, oldKey)
			}
		}
		if len(h.resumeRoutes) >= maxResumeRoutes {
			var oldest resumeRouteKey
			var earliest time.Time
			for oldKey, route := range h.resumeRoutes {
				if earliest.IsZero() || route.Until.Before(earliest) {
					oldest, earliest = oldKey, route.Until
				}
			}
			delete(h.resumeRoutes, oldest)
		}
	}
	route := resumeRoute{Room: room, Until: now.Add(reconnectGrace)}
	if len(returned) != 0 {
		route.Returned = returned[0]
	}
	h.resumeRoutes[key] = route
}
