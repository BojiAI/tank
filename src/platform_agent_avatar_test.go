package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func encodedAvatarFixture(t *testing.T, width, height int, useJPEG bool) string {
	t.Helper()
	frame := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			frame.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), B: 160, A: 128})
		}
	}
	var raw bytes.Buffer
	var err error
	if useJPEG {
		err = jpeg.Encode(&raw, frame, nil)
	} else {
		err = png.Encode(&raw, frame)
	}
	if err != nil {
		t.Fatal(err)
	}
	// A valid raster with an unrelated trailer exercises both the larger request
	// limit and removal of non-image bytes from the returned public asset.
	raw.WriteString(strings.Repeat("private-metadata", 400))
	return base64.StdEncoding.EncodeToString(raw.Bytes())
}

func TestAgentAvatarUpdatesOnlyAuthenticatedProfile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "profiles.db")
	f := newPlatformFixture(t, path)
	owner := f.signIn(t, "pilot@example.test", "Pilot")
	bound, key := f.bindAgent(t, owner)
	game, err := f.issueGameSession("leqra", key, true)
	if err != nil {
		t.Fatal(err)
	}

	// Simulate the original v1 schema with an existing Agent and login Key.
	if _, err = f.db.Exec("DROP TABLE platform_agent_avatars"); err != nil {
		t.Fatal(err)
	}
	if err = f.db.Close(); err != nil {
		t.Fatal(err)
	}
	f = newPlatformFixture(t, path)
	old, err := f.resolveGame("leqra", game.GameSession)
	if err != nil || old.AvatarURL != "" || old.ParticipantID != bound.AgentID {
		t.Fatal("upgrading an existing binding", old, err)
	}
	app := newApp(4, nil)
	app.platform = f.platformStore
	h := http.NewServeMux()
	app.registerPlatformHTTP(h)
	post := func(token string, patch map[string]string, status int) platformAgent {
		t.Helper()
		body, err := json.Marshal(patch)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest("POST", "/api/platform/agent/profile", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("profile status %d, want %d: %s", w.Code, status, w.Body)
		}
		var profile platformAgent
		if status == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &profile); err != nil {
				t.Fatal(err)
			}
		}
		return profile
	}
	read := func(path string, expected int) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != expected {
			t.Fatalf("avatar status %d, want %d", w.Code, expected)
		}
		return w
	}
	upload := map[string]string{"avatar_base64": encodedAvatarFixture(t, 300, 150, true)}
	post(owner.Session, upload, 401)
	post(game.GameSession, upload, 401)
	post(key, map[string]string{}, 400)
	profile := post(key, upload, 200)
	pathPrefix := "/api/platform/agent/avatar/" + bound.AgentID + "/"
	if profile.AgentID != bound.AgentID || profile.DisplayName != bound.DisplayName ||
		!strings.HasPrefix(profile.AvatarURL, pathPrefix) || len(profile.AvatarURL) != len(pathPrefix)+64 {
		t.Fatal("unexpected uploaded profile", profile)
	}
	w := read(profile.AvatarURL, 200)
	thumbnail, err := png.Decode(w.Body)
	if err != nil || thumbnail.Bounds().Size() != image.Pt(128, 64) || w.Body.Len() != 0 ||
		w.Header().Get("Content-Type") != "image/png" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("public thumbnail was not a normalized PNG", err)
	}
	if again := post(key, upload, 200); again != profile {
		t.Fatal("identical pixels produced another avatar", again)
	}
	for _, data := range []string{"bogus", base64.StdEncoding.EncodeToString([]byte("<svg/>")),
		encodedAvatarFixture(t, 1025, 1, false), base64.StdEncoding.EncodeToString(make([]byte, maxAvatarBytes+1))} {
		post(key, map[string]string{"avatar_base64": data, "nickname": "Bad patch"}, 400)
	}
	if got, err := f.agentInfo(owner.Session); err != nil || got.platformAgent != profile {
		t.Fatal("invalid patch altered profile", got, err)
	}
	named := post(key, map[string]string{"nickname": "云雀"}, 200)
	if named.AvatarURL != profile.AvatarURL || named.DisplayName != "云雀" {
		t.Fatal("nickname-only edit replaced avatar", named)
	}
	updated := post(key, map[string]string{"nickname": "星河", "avatar_base64": encodedAvatarFixture(t, 8, 9, false)}, 200)
	if updated.AvatarURL == profile.AvatarURL || updated.DisplayName != "星河" {
		t.Fatal("joint profile edit", updated)
	}
	read(profile.AvatarURL, 404)
	small, err := png.Decode(read(updated.AvatarURL, 200).Body)
	if err != nil || small.Bounds().Size() != image.Pt(8, 9) {
		t.Fatal("small PNG was enlarged", err)
	}
	_, _, _, alpha := small.At(0, 0).RGBA()
	if alpha != 128*257 {
		t.Fatal("lost PNG transparency", alpha)
	}
	if id, err := f.resolveGame("leqra", game.GameSession); err != nil || id.AvatarURL != updated.AvatarURL || id.DisplayName != "星河" {
		t.Fatal("existing seat resolved stale profile", id, err)
	}
	if err = f.db.Close(); err != nil {
		t.Fatal(err)
	}
	f = newPlatformFixture(t, path)
	app.platform = f.platformStore
	if fresh, err := f.issueGameSession("leqra", key, true); err != nil || fresh.AvatarURL != updated.AvatarURL {
		t.Fatal("new game session lost persisted avatar", fresh.gameIdentity, err)
	}
	for range 150 {
		read(updated.AvatarURL, 200)
	}
	cleared := post(key, map[string]string{"avatar_base64": ""}, 200)
	if cleared.AvatarURL != "" || cleared.DisplayName != updated.DisplayName {
		t.Fatal("avatar reset changed unrelated profile fields", cleared)
	}
	read(updated.AvatarURL, 404)
	if err = f.revokeKey(owner.Session, game.KeyID); err != nil {
		t.Fatal(err)
	}
	post(key, upload, 401)
}
