package main

import (
	"crypto/sha256"
	"debug/buildinfo"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"
)

type localRefereeDownload struct {
	Platform string `json:"platform"`
	Path     string `json:"path"`
	SHA256   string `json:"sha256"`
	Size     int64  `json:"size"`
}

type localRefereeCatalog struct {
	Version   string                 `json:"version"`
	Downloads []localRefereeDownload `json:"downloads"`
	Usage     string                 `json:"usage"`
}

// Check that packaging cannot accidentally publish the full server under a referee filename.
func isLocalReferee(file io.ReaderAt, platform string) bool {
	info, err := buildinfo.Read(file)
	if err != nil || info.Path != "leqra/src" {
		return false
	}
	settings := make(map[string]string, len(info.Settings))
	for _, setting := range info.Settings {
		settings[setting.Key] = setting.Value
	}
	return settings["-tags"] == "localreferee" && settings["GOOS"]+"-"+settings["GOARCH"] == platform
}

func registerRefereePackages(mux *http.ServeMux, packages fs.FS) []localRefereeDownload {
	downloads := make([]localRefereeDownload, 0)
	for _, platform := range []string{"darwin-amd64", "darwin-arm64", "linux-amd64", "linux-arm64", "windows-amd64", "windows-arm64"} {
		name := "boji-referee-" + platform
		if strings.HasPrefix(platform, "windows-") {
			name += ".exe"
		}
		file, err := packages.Open(name)
		if err != nil {
			continue
		}
		reader, ok := file.(io.ReaderAt)
		if !ok || !isLocalReferee(reader, platform) {
			file.Close()
			continue
		}
		hash := sha256.New()
		size, err := io.Copy(hash, file)
		file.Close()
		if err != nil {
			continue
		}
		digest := fmt.Sprintf("%x", hash.Sum(nil))
		route := path.Join("/agent/referees", digest, name)
		downloads = append(downloads, localRefereeDownload{platform, route, digest, size})
		mux.HandleFunc("GET "+route, func(w http.ResponseWriter, r *http.Request) {
			file, err := packages.Open(name)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			defer file.Close()
			content, ok := file.(io.ReadSeeker)
			if !ok {
				http.Error(w, "referee download unavailable", http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", name))
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			w.Header().Set("ETag", fmt.Sprintf("%q", digest))
			http.ServeContent(w, r, name, time.Time{}, content)
		})
	}
	return downloads
}
