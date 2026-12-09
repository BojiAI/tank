package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBojiAppearanceAssetsAreServedSameOrigin(t *testing.T) {
	app := newApp(4, nil)
	for _, path := range []string{"/assets/" + version + "/theme.js", "/assets/" + version + "/theme.css"} {
		w := httptest.NewRecorder()
		app.handler().ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 200 || w.Body.Len() < 100 {
			t.Fatalf("missing appearance asset %s", path)
		}
		if w.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
			t.Fatal("versioned appearance asset is not immutable-cacheable")
		}
	}
}
func TestBojiPaperAppearanceIsConsistent(t *testing.T) {
	app := newApp(4, nil)
	w := httptest.NewRecorder()
	app.handler().ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	html := w.Body.String()
	if !strings.Contains(html, `content="light"`) {
		t.Fatal("document does not declare light color scheme")
	}
	for _, path := range []string{"/assets/" + version + "/theme.js", "/assets/" + version + "/theme.css", "/assets/" + version + "/game.js"} {
		w := httptest.NewRecorder()
		app.handler().ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		body := strings.ToLower(w.Body.String())
		for _, bad := range []string{"prefers-color-scheme", "neon purple", "themeMode"} {
			if strings.Contains(body, strings.ToLower(bad)) {
				t.Fatalf("%s still contains retired theme preference %q", path, bad)
			}
		}
	}
}
func Test45ThemeBootstrapPrecedesStyles(t *testing.T) {
	app := newApp(4, nil)
	w := httptest.NewRecorder()
	app.handler().ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	html := w.Body.String()
	boot := strings.Index(html, `<script src="assets/`+version+`/theme.js?build=`)
	css := strings.Index(html, `rel="stylesheet"`)
	if boot < 0 || css < 0 || boot > css {
		t.Fatal("paper palette must initialize before styles")
	}
}
