//go:build !localreferee

package main

import (
	"embed"
	"io/fs"
	"net/http"
)

//go:embed all:referee_packages
var embeddedRefereePackages embed.FS

func registerLocalReferees(mux *http.ServeMux) []localRefereeDownload {
	packages, err := fs.Sub(embeddedRefereePackages, "referee_packages")
	if err != nil {
		panic(err)
	}
	return registerRefereePackages(mux, packages)
}

func main() { runServer() }
