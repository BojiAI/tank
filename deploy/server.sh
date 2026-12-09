#!/bin/sh
set -eu
caller=$PWD
cd "$(dirname "$0")/.."

usage() {
	cat <<'EOF'
Usage: deploy/server.sh --target ssh-alias [--health-url http://127.0.0.1:8080]
                        [--database /absolute/data.sqlite] [--arch amd64|arm64]
                        deploy | rollback [release-id] | backup | restore backup-id|local-dir | list
LEQRA_DEPLOY_TARGET can supply the target. Restore replaces the current database.
EOF
}
target=${LEQRA_DEPLOY_TARGET:-}
url=
database=
arch=amd64
while [ "$#" -gt 0 ]; do
	case "$1" in
	-h | --help)
		usage
		exit 0
		;;
	--target | --health-url | --database | --arch)
		[ "$#" -ge 2 ] || {
			usage >&2
			exit 2
		}
		case "$1" in
		--target) target=$2 ;;
		--health-url) url=$2 ;;
		--database) database=$2 ;;
		--arch) arch=$2 ;;
		esac
		shift 2
		;;
	*) break ;;
	esac
done
case "$target" in '' | -* | *[!a-zA-Z0-9.@_-]*)
	echo 'Supply an explicit SSH alias or user@host with --target.' >&2
	exit 2
	;;
esac
case "$arch" in amd64 | arm64) ;; *)
	echo 'Invalid Linux architecture.' >&2
	exit 2
	;;
esac
action=${1-}
case "$action:$#" in deploy:1 | rollback:1 | rollback:2 | backup:1 | restore:2 | list:1) ;; *)
	usage >&2
	exit 2
	;;
esac

stage=$(mktemp -d "${TMPDIR:-/tmp}/boji-release.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' HUP INT TERM
payload=$stage/payload
mkdir "$payload"
cp deploy/host_release.py "$payload/"
printf '%s' "$action" >"$payload/action"
printf '%s' "$url" >"$payload/health-url"
printf '%s' "$database" >"$payload/database"
if [ "$action" = deploy ]; then
	commit=$(git rev-parse --verify HEAD)
	status=$(git status --porcelain=v1 --untracked-files=all --ignore-submodules=none)
	[ -z "$status" ] || {
		echo 'Commit the intended release and build from a clean checkout.' >&2
		exit 1
	}
	printf '%s' "$commit" >"$payload/commit"
	# Materialize only the tracked inputs of this immutable commit. checkout-index
	# applies Git LFS smudging; ignored files cannot enter the embedded web assets.
	mkdir "$stage/source"
	(
		export GIT_INDEX_FILE="$stage/git.index"
		git read-tree "$commit"
		git ls-files -z -- go.mod go.sum src release_assets.go LICENSE docs/BOT_SCRIPTS.md agents scripts/build-referees.sh deploy/host_release.py deploy/leqra.service deploy/leqra.env >"$stage/inputs"
		git checkout-index --stdin -z --prefix="$stage/source/" <"$stage/inputs"
	)
	(
		cd "$stage/source"
		go run ./src -check-assets
		./scripts/build-referees.sh
		CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -o "$payload/leqra-server" ./src
		cp deploy/host_release.py deploy/leqra.service deploy/leqra.env "$payload/"
	)
elif [ "$action" = restore ]; then
	case "$2" in /*) source_dir=$2 ;; *) source_dir=$caller/$2 ;; esac
	if [ -d "$source_dir" ]; then
		mkdir "$payload/import"
		cp "$source_dir/data.sqlite" "$source_dir/manifest.json" "$payload/import/"
		if [ -d "$source_dir/rounds" ]; then cp -R "$source_dir/rounds" "$payload/import/rounds"; fi
	else
		printf '%s' "$2" >"$payload/identifier"
	fi
elif [ "$#" -eq 2 ]; then
	printf '%s' "$2" >"$payload/identifier"
fi

# Finish compression locally before touching the host. Target and payload never
# participate in shell interpolation on the SSH server.
COPYFILE_DISABLE=1 tar -czf "$stage/payload.tgz" -C "$payload" .
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -- "$target" 'set -eu
umask 077
dir=$(mktemp -d /tmp/boji-release.XXXXXXXX)
trap '\''rm -rf "$dir"'\'' EXIT
trap '\''exit 1'\'' HUP INT TERM
tar -xzf - -C "$dir"
sudo -n python3 "$dir/host_release.py" "$dir"' <"$stage/payload.tgz"
