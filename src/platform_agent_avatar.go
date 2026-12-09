package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"image"
	"image/color"
	"image/draw"
	_ "image/jpeg"
	"image/png"
	"net/http"
	"time"
)

const (
	maxAvatarBytes        = 256 << 10
	maxAvatarDimension    = 1024
	avatarThumbnailSize   = 128
	maxAvatarRequestBytes = (maxAvatarBytes+2)/3*4 + 4096
)

var errInvalidAvatar = &platformError{400, "invalid_avatar", "请使用 256 KiB 以内、宽高各不超过 1024 像素的 PNG 或 JPEG 图片。"}

type agentAvatar struct {
	digest string
	png    []byte
}

func agentAvatarURL(agentID, digest string) string {
	if digest == "" {
		return ""
	}
	return "/api/platform/agent/avatar/" + agentID + "/" + digest
}

func (p *platformStore) decodeAgentAvatar(encoded string) (agentAvatar, error) {
	if len(encoded) > base64.StdEncoding.EncodedLen(maxAvatarBytes) {
		return agentAvatar{}, errInvalidAvatar
	}
	select {
	case p.avatarUploads <- struct{}{}:
		defer func() { <-p.avatarUploads }()
	default:
		return agentAvatar{}, errPlatformRate
	}
	data, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil || len(data) > maxAvatarBytes {
		return agentAvatar{}, errInvalidAvatar
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (format != "png" && format != "jpeg") ||
		cfg.Width < 1 || cfg.Height < 1 || max(cfg.Width, cfg.Height) > maxAvatarDimension {
		return agentAvatar{}, errInvalidAvatar
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return agentAvatar{}, errInvalidAvatar
	}
	// Encode pixels only, discarding client metadata and trailing file content.
	var result bytes.Buffer
	if err = png.Encode(&result, avatarThumbnail(src)); err != nil {
		return agentAvatar{}, err
	}
	sum := sha256.Sum256(result.Bytes())
	return agentAvatar{digest: hex.EncodeToString(sum[:]), png: result.Bytes()}, nil
}

// Average premultiplied pixels in each source region, preserving transparency
// and thin details. The stored thumbnail uses at most four bytes per pixel.
func avatarThumbnail(src image.Image) *image.RGBA {
	bounds := src.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	side := max(w, h)
	if side <= avatarThumbnailSize {
		dst := image.NewRGBA(image.Rect(0, 0, w, h))
		draw.Draw(dst, dst.Bounds(), src, bounds.Min, draw.Src)
		return dst
	}
	tw := max(1, (w*avatarThumbnailSize+side/2)/side)
	th := max(1, (h*avatarThumbnailSize+side/2)/side)
	dst := image.NewRGBA(image.Rect(0, 0, tw, th))
	for y := range th {
		y0, y1 := bounds.Min.Y+y*h/th, bounds.Min.Y+(y+1)*h/th
		for x := range tw {
			x0, x1 := bounds.Min.X+x*w/tw, bounds.Min.X+(x+1)*w/tw
			var red, green, blue, alpha uint32
			for sy := y0; sy < y1; sy++ {
				for sx := x0; sx < x1; sx++ {
					r, g, b, a := src.At(sx, sy).RGBA()
					red, green, blue, alpha = red+r, green+g, blue+b, alpha+a
				}
			}
			divisor := uint32((y1-y0)*(x1-x0)) * 257 // 16-bit to 8-bit
			dst.SetRGBA(x, y, color.RGBA{R: uint8(red / divisor), G: uint8(green / divisor), B: uint8(blue / divisor), A: uint8(alpha / divisor)})
		}
	}
	return dst
}

func (v agentAvatar) save(tx *sql.Tx, agentID string) error {
	if v.digest == "" {
		_, err := tx.Exec("DELETE FROM platform_agent_avatars WHERE agent_id=?", agentID)
		return err
	}
	_, err := tx.Exec(`INSERT INTO platform_agent_avatars(agent_id,digest,png) VALUES(?,?,?)
		ON CONFLICT(agent_id) DO UPDATE SET digest=excluded.digest,png=excluded.png
		WHERE digest!=excluded.digest`, agentID, v.digest, v.png)
	return err
}

func (a *App) serveAgentAvatar(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if a.platform == nil {
		http.Error(w, "账号服务尚未就绪。", http.StatusServiceUnavailable)
		return
	}
	id, digest := r.PathValue("agent_id"), r.PathValue("hash")
	if len(id) != 24 || len(digest) != 2*sha256.Size {
		http.NotFound(w, r)
		return
	}
	// Browsing several leaderboard pages must not exhaust the source's room
	// admission budget. Bound concurrent reads separately from room requests.
	select {
	case a.platform.avatarReads <- struct{}{}:
	default:
		w.Header().Set("Retry-After", "1")
		http.Error(w, "请稍后重试。", http.StatusTooManyRequests)
		return
	}
	var data []byte
	err := a.platform.db.QueryRowContext(r.Context(), "SELECT png FROM platform_agent_avatars WHERE agent_id=? AND digest=?", id, digest).Scan(&data)
	<-a.platform.avatarReads
	if errors.Is(err, sql.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "头像暂不可用。", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "private, max-age=60, must-revalidate")
	w.Header().Set("ETag", `"`+digest+`"`)
	http.ServeContent(w, r, "avatar.png", time.Time{}, bytes.NewReader(data))
}
