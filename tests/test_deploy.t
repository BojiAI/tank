use strict;
use warnings;
use FindBin;
use lib $FindBin::Bin;
use LeqraTest;
use Test::More;

my $tmp = scratch();
my $bin = "$tmp/commands";
write_text( "$bin/go", <<'SH', 0755 );
#!/bin/sh
set -eu
echo "go $* ${GOOS:-} ${GOARCH:-}" >> "$COMMAND_LOG"
if [ "$1" = run ]; then
    for file in release_assets.go LICENSE docs/BOT_SCRIPTS.md agents/boji_setup.py; do
        test -f "$file"
    done
    exit "${FAIL_CHECK:-0}"
fi
[ "$1" = build ]
while [ "$1" != -o ]; do shift; done
echo 'linux binary' >"$2"
SH
write_text( "$bin/ssh", <<'SH', 0755 );
#!/bin/sh
set -eu
[ "$1" = -T ] && [ "$2" = -o ] && [ "$3" = BatchMode=yes ]
[ "$4" = -o ] && [ "$5" = StrictHostKeyChecking=yes ] && [ "$6" = -- ] && [ "$7" = test-operator@staging ]
echo ssh >> "$COMMAND_LOG"
# Decode the tar without executing commands sent for a Linux host.
cat > "$INSPECT_DIR/payload.tgz"
tar -xzf "$INSPECT_DIR/payload.tgz" -C "$INSPECT_DIR"
SH
my %env = ( %ENV, PATH => "$bin:$ENV{PATH}", COMMAND_LOG => "$tmp/log", INSPECT_DIR => "$tmp/payload" );
delete $env{LEQRA_DEPLOY_TARGET};
make_path( $env{INSPECT_DIR} );
my $project = "$tmp/work tree";

for my $file (qw(server.sh host_release.py leqra.service leqra.env)) {
    copy_file( root() . "/deploy/$file", "$project/deploy/$file" );
}
copy_file( root() . "/scripts/build-referees.sh", "$project/scripts/build-referees.sh" );
chmod 0755, "$project/scripts/build-referees.sh" or die $!;
write_text( "$project/go.mod", "module boji_fixture\n" );
write_text( "$project/$_",     "fixture\n" )
  for qw(release_assets.go LICENSE docs/BOT_SCRIPTS.md agents/boji_setup.py);
for my $cmd ( [qw(init -q)], [qw(add .)],
    [qw(-c user.name=Fixture -c user.email=test@example.test commit -qm release)] )
{
    my $r = run_cmd( [ 'git', @$cmd ], cwd => $project );
    die $r->{err} if $r->{code};
}
my $script = "$project/deploy/server.sh";
sub invoke { run_cmd( [ '/bin/sh', $script, @_ ], cwd => $tmp, env => \%env ) }

isnt( invoke('deploy')->{code},                        0, 'target is explicit' );
isnt( invoke( '--target', '-Fbad', 'backup' )->{code}, 0, 'reject SSH option as target' );
ok( !-e $env{COMMAND_LOG}, 'no build or transfer on invalid input' );
$env{LEQRA_DEPLOY_TARGET} = 'test-operator@staging';
$env{FAIL_CHECK}          = 6;
is( invoke('deploy')->{code}, 6, 'asset failure aborts before remote operations' );
unlike( read_text( $env{COMMAND_LOG} ), qr/build|ssh/, 'no build or SSH' );
delete $env{FAIL_CHECK};
write_text( "$project/uncommitted", 'pending change' );
isnt( invoke('deploy')->{code}, 0, 'dirty release rejected' );
unlink "$project/uncommitted" or die $!;

my $r = invoke( '--arch', 'arm64', '--database', '/opt/alternate/data.sqlite', 'deploy' );
is( $r->{code}, 0, $r->{err} );
like( read_text( $env{COMMAND_LOG} ), qr/build .*windows arm64/, 'builds standalone referee packages' );
like( read_text( $env{COMMAND_LOG} ),   qr/build .*leqra-server.*linux arm64/,           'cross-build architecture' );
like( read_text("$tmp/payload/commit"), qr/^([a-f0-9]{40}|[a-f0-9]{64})$/, 'full source commit shipped' );
is( read_text("$tmp/payload/action"),       'deploy',                     'release action' );
is( read_text("$tmp/payload/database"),     '/opt/alternate/data.sqlite', 'database path' );
is( read_text("$tmp/payload/leqra-server"), "linux binary\n",             'compiled binary shipped' );
ok( -f "$tmp/payload/host_release.py" && -f "$tmp/payload/leqra.service",
    'host operations and unit shipped' );
my $members = run_cmd(
    [
        'python3',
        '-c',
'import sys, tarfile; print("\n".join(sorted(m.name[2:] if m.name.startswith("./") else m.name for m in tarfile.open(sys.argv[1]) if m.isfile())))',
        "$tmp/payload/payload.tgz"
    ]
);
is( $members->{code}, 0, $members->{err} );
is(
    $members->{out},
    join( "\n",
        sort qw(action commit database health-url host_release.py leqra-server leqra.env leqra.service) )
      . "\n",
    'Linux archive contains only intended files on every build host'
);
make_path("$tmp/copy of backup");
write_text( "$tmp/copy of backup/manifest.json", '{}' );
write_text( "$tmp/copy of backup/data.sqlite",   'saved' );
$r = invoke( 'restore', 'copy of backup' );
is( $r->{code},                                   0,       $r->{err} );
is( read_text("$tmp/payload/import/data.sqlite"), 'saved', 'restore imports files from caller directory' );
$r = run_cmd( [ 'python3', '-B', root() . '/tests/release_drill.py' ] );
is( $r->{code}, 0, "SQLite and service lifecycle drills\n$r->{out}$r->{err}" );
done_testing;
