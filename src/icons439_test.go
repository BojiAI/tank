package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image/color"
	"image/png"
	"maps"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

func TestCheckAppIconsRejectsInvalidExports(t *testing.T) {
	if err := checkAppIcons(embeddedWeb); err != nil {
		t.Fatalf("checkAppIcons rejected the embedded icons: %v", err)
	}
	dir := "web/assets/" + version + "/"
	web := fstest.MapFS{}
	for _, name := range append(appIconPNGs[:], "favicon.svg") {
		data, err := embeddedWeb.ReadFile(dir + name)
		if err != nil {
			t.Fatal(err)
		}
		web[dir+name] = &fstest.MapFile{Data: data}
	}
	for _, tc := range []struct{ name, icon, contents, want string }{
		{"missing PNG", "icon-512.png", "", "required app icon"},
		{"truncated PNG", "favicon-256.png", "\x89PNG\r\n\x1a\n", "invalid app icon"},
		{"Git LFS pointer", "apple-touch-icon.png", "version https://git-lfs.github.com/spec/v1\n", "git lfs pull"},
		{"legacy Git LFS pointer", "icon-192.png", "version https://hawser.github.com/spec/v1\n", "git lfs pull"},
		{"missing SVG", "favicon.svg", "", "required app icon"},
		{"invalid SVG", "favicon.svg", "<html/>", "invalid app icon"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			files := maps.Clone(web)
			path := dir + tc.icon
			if tc.contents == "" {
				delete(files, path)
			} else {
				files[path] = &fstest.MapFile{Data: []byte(tc.contents)}
			}
			if err := checkAppIcons(files); err == nil || !strings.Contains(err.Error(), path) || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("checkAppIcons = %v, want %q and %q", err, path, tc.want)
			}
		})
	}
}

func TestCheckAppAssetsRequiresACompleteMatchingShell(t *testing.T) {
	const index = "web/index.html"
	dir := "web/" + assetPath
	if err := checkAppAssets(embeddedWeb); err != nil {
		t.Fatalf("shipped shell failed preflight: %v", err)
	}
	web := fstest.MapFS{}
	paths := []string{index}
	for _, name := range slices.Concat(appShellFiles[:], appIconPNGs[:], deletionFiles[:], guestPlayFiles[:]) {
		paths = append(paths, dir+name)
	}
	for _, path := range paths {
		data, err := embeddedWeb.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		web[path] = &fstest.MapFile{Data: data}
	}
	for _, compact := range []bool{true, false} {
		t.Run(fmt.Sprintf("formatting compact=%t", compact), func(t *testing.T) {
			files := maps.Clone(web)
			meta := fmt.Sprintf(`<meta name="leqra-version" content="%s">`, version)
			if !compact {
				meta = fmt.Sprintf("<meta\n name=\"leqra-version\"\n content=\"%s\" />", version)
			}
			files[index] = &fstest.MapFile{Data: shellVersionMeta.ReplaceAll(web[index].Data, []byte(meta))}
			for name, marker := range shellVersionMarkers {
				key := "VERSION"
				if name == "game.js" {
					key = "GAME_VERSION"
				}
				declaration := fmt.Sprintf("const %s='%s';", key, version)
				if !compact {
					declaration = fmt.Sprintf("const %s = \"%s\"", key, version)
				}
				path := dir + name
				files[path] = &fstest.MapFile{Data: marker.ReplaceAll(web[path].Data, []byte(declaration))}
			}
			if err := checkAppAssets(files); err != nil {
				t.Fatalf("formatting changed preflight: %v", err)
			}
		})
	}
	for _, path := range []string{index, dir + "account-deletion.html", dir + "account-deletion.js", dir + "guest-play.html", dir + "guest-play.js", dir + "training.js", dir + "game.js", dir + "infinite.js", dir + "sw.js", dir + "style.css", dir + "manifest.webmanifest"} {
		t.Run("missing "+path, func(t *testing.T) {
			files := maps.Clone(web)
			delete(files, path)
			if err := checkAppAssets(files); err == nil || !strings.Contains(err.Error(), path) {
				t.Fatalf("preflight = %v, want error identifying %s", err, path)
			}
		})
	}
	t.Run("empty script", func(t *testing.T) {
		files := maps.Clone(web)
		files[dir+"game.js"] = &fstest.MapFile{Data: []byte(" \n")}
		if err := checkAppAssets(files); err == nil || !strings.Contains(err.Error(), "game.js is empty") {
			t.Fatalf("preflight = %v, want empty game.js error", err)
		}
	})
	t.Run("different browser protocol", func(t *testing.T) {
		files := maps.Clone(web)
		path := dir + "game.js"
		other := fmt.Sprintf("const GAME_PROTOCOL=%d;", protocolVersion+1)
		files[path] = &fstest.MapFile{Data: shellProtocolMarker.ReplaceAll(web[path].Data, []byte(other))}
		if err := checkAppAssets(files); err == nil || !strings.Contains(err.Error(), "does not use leqra protocol") {
			t.Fatalf("preflight = %v, want browser protocol mismatch", err)
		}
	})
	for _, name := range []string{"game.js", "pwa.js", "sw.js"} {
		t.Run("stale "+name, func(t *testing.T) {
			files := maps.Clone(web)
			path := dir + name
			files[path] = &fstest.MapFile{Data: bytes.ReplaceAll(web[path].Data, []byte(version), []byte("0.0.0"))}
			if err := checkAppAssets(files); err == nil || !strings.Contains(err.Error(), path) {
				t.Fatalf("preflight = %v, want stale %s error", err, path)
			}
		})
	}
	for _, contents := range []string{
		`{`,
		`{"start_url":"/wrong","scope":"/","icons":[{"src":"icon-192.png"}]}`,
		`{"start_url":"/","scope":"/","icons":[{"src":"missing.png"}]}`,
	} {
		files := maps.Clone(web)
		path := dir + "manifest.webmanifest"
		files[path] = &fstest.MapFile{Data: []byte(contents)}
		if err := checkAppAssets(files); err == nil || !strings.Contains(err.Error(), path) {
			t.Fatalf("preflight = %v for invalid manifest %q", err, contents)
		}
	}
	for _, tc := range []struct{ name, before, after, want string }{
		{"stale shell", `content="` + version + `"`, `content="v0.0.0"`, "must declare leqra version"},
		{"stale script", assetPath + "game.js", "assets/v0.0.0/game.js", "references unavailable asset"},
		{"unlinked script", `src="` + assetPath + `game.js"`, "", "is missing asset reference"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			files := maps.Clone(web)
			files[index] = &fstest.MapFile{Data: bytes.Replace(web[index].Data, []byte(tc.before), []byte(tc.after), 1)}
			if err := checkAppAssets(files); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("preflight = %v, want %q", err, tc.want)
			}
		})
	}
}

func Test439IconExportsRoutesAndOfflineCache(t *testing.T) {
	h := newApp(4, nil).handler()
	prefix := "/assets/" + version + "/"
	get := func(t *testing.T, name string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", prefix+name, nil))
		if w.Code != 200 {
			t.Fatalf("%s: status %d", name, w.Code)
		}
		return w
	}
	sw := get(t, "sw.js").Body.String()
	exports := map[string]int{
		"icon-192.png": 192, "icon-512.png": 512, "icon-1024.png": 1024,
		"favicon-256.png": 256, "apple-touch-icon.png": 180, "apple-touch-icon-512.png": 512,
	}
	for name, size := range exports {
		t.Run(name, func(t *testing.T) {
			w := get(t, name)
			if got := w.Header().Get("Content-Type"); got != "image/png" {
				t.Fatalf("PNG content type: %q", got)
			}
			if got := w.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
				t.Fatalf("versioned cache policy: %q", got)
			}
			im, err := png.Decode(bytes.NewReader(w.Body.Bytes()))
			if err != nil {
				t.Fatal(err)
			}
			if im.Bounds().Dx() != size || im.Bounds().Dy() != size {
				t.Fatalf("export dimensions: %v, want %dx%d", im.Bounds(), size, size)
			}
			if !regexp.MustCompile(`BASE\s*\+\s*["']` + regexp.QuoteMeta(name) + `["']`).MatchString(sw) {
				t.Fatal("icon is missing from offline precache")
			}
			opaque := strings.HasPrefix(name, "apple-touch")
			_, _, _, alpha := im.At(0, 0).RGBA()
			if opaque && alpha != 65535 || !opaque && alpha != 0 {
				t.Fatalf("corner alpha = %d; opaque export = %v", alpha, opaque)
			}
			// All sizes retain the official lime background and dark brand mark.
			lime, dark := false, false
			for y := 0; y < size; y++ {
				for x := 0; x < size; x++ {
					pixel := color.NRGBAModel.Convert(im.At(x, y)).(color.NRGBA)
					lime = lime || pixel == (color.NRGBA{0xc6, 0xf4, 0x32, 0xff})
					dark = dark || pixel == (color.NRGBA{0x0b, 0x0b, 0x0b, 0xff})
				}
			}
			if !lime || !dark {
				t.Fatal("official brand colors missing from icon")
			}

		})
	}

	var manifest struct {
		Icons []struct {
			Src, Sizes, Type, Purpose string
		}
	}
	manifestResponse := get(t, "manifest.webmanifest")
	if got := manifestResponse.Header().Get("Content-Type"); got != "application/manifest+json" {
		t.Fatalf("manifest content type: %q", got)
	}
	if err := json.Unmarshal(manifestResponse.Body.Bytes(), &manifest); err != nil {
		t.Fatal(err)
	}
	highResolution := map[string]bool{}
	for _, icon := range manifest.Icons {
		size, ok := exports[icon.Src]
		if !ok || icon.Sizes != fmt.Sprintf("%dx%d", size, size) || icon.Type != "image/png" {
			t.Fatalf("manifest icon does not match its export: %+v", icon)
		}
		if size >= 1024 {
			highResolution[icon.Purpose] = true
		}
	}
	if !highResolution["any"] || highResolution["maskable"] {
		t.Fatal("manifest must offer transparent artwork without a maskable background")
	}

	index := httptest.NewRecorder()
	h.ServeHTTP(index, httptest.NewRequest("GET", "/", nil))
	markup := strings.ReplaceAll(index.Body.String(), "?build="+index.Header().Get("X-Leqra-Build"), "")
	markup = strings.Join(strings.Fields(markup), " ")
	if strings.Count(markup, `src="`+assetPath+`brand-mark.svg"`) != 2 {
		t.Fatal("the lobby and game headers must use the shared BOJI mark")
	}
	for _, link := range []string{
		`favicon-256.png" type="image/png" sizes="256x256"`,
		`favicon.svg" type="image/svg+xml" sizes="any"`,
		`apple-touch-icon.png" sizes="180x180"`,
		`apple-touch-icon-512.png" sizes="512x512"`,
	} {
		if !strings.Contains(markup, link) {
			t.Fatalf("index does not advertise %s", link)
		}
	}
}
