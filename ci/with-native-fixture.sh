#!/bin/sh
# Run native client tests against a fresh, loopback-only instance of the game.
set -eu
cd "$(dirname "$0")/.."
fixture_dir=$(mktemp -d "${TMPDIR:-/tmp}/leqra-native-fixture.XXXXXX")
fixture_pid=
cleanup() {
	if [ -n "$fixture_pid" ]; then
		kill "$fixture_pid" 2>/dev/null || :
		wait "$fixture_pid" 2>/dev/null || :
	fi
	rm -rf "$fixture_dir"
}
trap cleanup 0
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

go test -c -o "$fixture_dir/server.test" ./src
LEQRA_NATIVE_FIXTURE_ADDR=127.0.0.1:0 "$fixture_dir/server.test" -test.v \
	-test.run '^TestNativePlatformFixture$' -test.timeout=0 >"$fixture_dir/server.log" 2>&1 &
fixture_pid=$!
attempt=0
while [ "$attempt" -lt 100 ]; do
	LEQRA_NATIVE_FIXTURE_URL=$(sed -n 's/^.*LEQRA_NATIVE_FIXTURE_URL=\(http:\/\/127\.0\.0\.1:[0-9]*\)$/\1/p' "$fixture_dir/server.log")
	[ -z "$LEQRA_NATIVE_FIXTURE_URL" ] || break
	kill -0 "$fixture_pid" 2>/dev/null || break
	sleep 0.1
	attempt=$((attempt + 1))
done
if [ -z "$LEQRA_NATIVE_FIXTURE_URL" ]; then
	cat "$fixture_dir/server.log" >&2
	exit 1
fi
export LEQRA_NATIVE_FIXTURE_URL
export TEST_RUNNER_LEQRA_NATIVE_FIXTURE_URL="$LEQRA_NATIVE_FIXTURE_URL"
"$@"
