package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"
)

func parseTrustedProxies(raw string) (map[netip.Addr]struct{}, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	peers := make(map[netip.Addr]struct{})
	for _, item := range strings.Split(raw, ",") {
		ip, err := netip.ParseAddr(strings.TrimSpace(item))
		ip = ip.Unmap()
		if err != nil || ip.Zone() != "" || ip.IsUnspecified() || ip.IsMulticast() {
			return nil, errors.New("LEQRA_TRUSTED_PROXY_IPS requires a comma-separated list of individual IP addresses")
		}
		peers[ip] = struct{}{}
	}
	return peers, nil
}

func (a *App) isTrustedProxy(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || len(a.trustedProxies) == 0 {
		return false
	}
	peer, err := netip.ParseAddr(host)
	_, trusted := a.trustedProxies[peer.Unmap()]
	return err == nil && trusted
}

// Only an explicitly configured immediate peer may supply one canonical client address.
func (a *App) requestSource(r *http.Request) string {
	if a.isTrustedProxy(r) {
		values := r.Header.Values("X-Real-IP")
		if len(values) == 1 {
			ip, err := netip.ParseAddr(strings.TrimSpace(values[0]))
			ip = ip.Unmap()
			if err == nil && ip.Zone() == "" && !ip.IsUnspecified() && !ip.IsMulticast() {
				return connectionSource(ip.String())
			}
		}
	}
	return connectionSource(r.RemoteAddr)
}

func (a *App) withReadBudget(handler http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		source := a.requestSource(r)
		if !a.reserve(source, time.Now()) {
			w.Header().Set("Retry-After", "60")
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "请稍后重试。", http.StatusTooManyRequests)
			return
		}
		defer a.release(source)
		handler(w, r)
	}
}

func (a *App) readiness(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	a.upgradeMu.RLock()
	stopping := a.stopping
	a.upgradeMu.RUnlock()
	reason := ""
	switch {
	case stopping:
		reason = "draining"
	case a.platform == nil || a.hub.rounds == nil || a.hub.ranked == nil:
		reason = "storage_unavailable"
	case a.platform.host == nil && a.platform.send == nil:
		reason = "mail_unconfigured"
	default:
		ctx, cancel := context.WithTimeout(r.Context(), time.Second)
		defer cancel()
		if err := a.hub.rounds.health(ctx); err != nil {
			reason = "storage_unavailable"
		} else if host := a.platform.host; host != nil {
			var ready bool
			if err := a.platform.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM platform_host_access h
				JOIN platform_accounts a USING(account_id) WHERE h.account_id=? AND a.callsign<>'' AND h.key_digest=?)`, host.accountID, host.keyDigest).Scan(&ready); err != nil || !ready {
				reason = "host_unavailable"
			}
		}
	}
	if reason != "" {
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "unavailable", "reason": reason})
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}
