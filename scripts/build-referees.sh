#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
out=${1:-src/referee_packages}
if [ "$#" -gt 0 ]; then shift; fi
if [ "$#" -eq 0 ]; then
	set -- darwin-amd64 darwin-arm64 linux-amd64 linux-arm64 windows-amd64 windows-arm64
fi
mkdir -p "$out"
tmp=$(mktemp -d "$out/.build.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
for platform do
	case "$platform" in
		darwin-amd64|darwin-arm64|linux-amd64|linux-arm64) suffix= ;;
		windows-amd64|windows-arm64) suffix=.exe ;;
		*) echo "Unsupported referee platform: $platform" >&2; exit 1 ;;
	esac
	name=boji-referee-$platform$suffix
	CGO_ENABLED=0 GOOS=${platform%-*} GOARCH=${platform#*-} go build -tags localreferee -trimpath -ldflags="-s -w" -o "$tmp/$name" ./src
	mv "$tmp/$name" "$out/$name"
done
