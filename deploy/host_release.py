#!/usr/bin/env python3
"""Host side of deploy/server.sh. Requires Linux systemd and Python 3 stdlib."""
import contextlib
import datetime
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid


def report(*args):
    # A disconnected SSH client must not turn a healthy deployment into a
    # rollback simply because stdout stopped accepting progress messages.
    try:
        print(*args, flush=True)
    except BrokenPipeError:
        pass


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def copy_atomic(source, destination, mode, owner=None):
    # Same-filesystem rename also replaces an existing destination symlink.
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as f:
        tmp = Path(f.name)
    try:
        shutil.copyfile(source, tmp)
        os.chmod(tmp, mode)
        if owner:
            os.chown(tmp, *owner)
        os.replace(tmp, destination)
    finally:
        tmp.unlink(missing_ok=True)


def identifier(value):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", value):
        raise ValueError("invalid release or backup ID")
    return value


def integrity(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("missing SQLite backup")
    with contextlib.closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as conn:
        if conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")


def journal_files(root):
    if not root.exists() and not root.is_symlink():
        return None
    if root.is_symlink() or not root.is_dir():
        raise ValueError("invalid round journal directory")
    result = {}
    for path in root.rglob("*"):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError("unexpected entry in round journal")
        result[path.relative_to(root).as_posix()] = None if path.is_dir() else digest(path)
    return result


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Service:
    def __init__(self, url):
        self.url = None
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        if url:
            self.set_url(url)

    def set_url(self, url):
        parts = urllib.parse.urlsplit(url)
        if (parts.scheme != "http" or parts.port == 0 or not ipaddress.ip_address(parts.hostname).is_loopback
                or parts.username or parts.password or parts.path not in ("", "/") or parts.query or parts.fragment):
            raise ValueError("health URL must use an HTTP loopback IP and port")
        self.url = url.rstrip("/")

    def control(self, verb):
        cmd = ["systemctl", verb]
        if verb != "daemon-reload":
            cmd.append("leqra.service")
        subprocess.run(cmd, check=True)

    def active(self):
        return subprocess.run(["systemctl", "is-active", "--quiet", "leqra.service"]).returncode == 0

    def pid(self):
        return int(subprocess.check_output(["systemctl", "show", "--value", "-p", "MainPID", "leqra.service"]))

    def process_settings(self):
        pid = self.pid()
        if pid <= 0:
            raise RuntimeError("service has no running process")
        proc = Path("/proc") / str(pid)
        env = dict(item.split(b"=", 1) for item in (proc / "environ").read_bytes().split(b"\0") if b"=" in item)
        return (proc / "cwd").resolve(), {
            name: os.fsdecode(env[name.encode()]) for name in ("LEQRA_DATA", "PORT", "ADDR") if name.encode() in env
        }

    def active_database(self):
        cwd, env = self.process_settings()
        return (cwd / env.get("LEQRA_DATA", "data.sqlite")).resolve()

    def check_database(self, path):
        if self.active_database() != path.resolve():
            raise RuntimeError("active LEQRA_DATA differs from --database; pass the host's configured path")

    def wait(self, binary, database, legacy=False):
        deadline = time.monotonic() + 30
        expected = digest(binary)
        verified_process = None
        while True:
            try:
                pid = self.pid()
                if pid <= 0:
                    raise RuntimeError("service has no running process")
                executable = Path("/proc") / str(pid) / "exe"
                info = executable.stat()
                process = (pid, info.st_dev, info.st_ino)
                if process != verified_process:
                    if digest(executable) != expected:
                        raise RuntimeError("running binary does not match release SHA-256")
                    verified_process = process
                self.check_database(database)
                try:
                    response = self.http.open(self.url + "/readyz", timeout=2)
                except urllib.error.HTTPError as err:
                    if not legacy or err.code != 404:
                        raise
                    response = self.http.open(self.url + "/healthz", timeout=2)
                with response:
                    if response.status != 200 or urllib.parse.urlsplit(response.geturl()).netloc != urllib.parse.urlsplit(self.url).netloc:
                        raise RuntimeError("unexpected readiness response")
                return
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as err:
                if time.monotonic() >= deadline:
                    raise RuntimeError(f"health check failed: {err}") from err
                time.sleep(0.5)


class Host:
    def __init__(self, state, binary, unit, env, database, svc, owner):
        self.state, self.binary, self.unit, self.env = state, binary, unit, env
        self.database, self.svc, self.owner = database, svc, owner
        self.journal = Path(str(database) + ".rounds")
        self.releases, self.backups = state / "releases", state / "backups"
        for path in (state, self.releases, self.backups):
            path.mkdir(mode=0o700, parents=True, exist_ok=True)

    def register(self, binary, unit, legacy, commit=None):
        if not binary.is_file() or not unit.is_file():
            raise ValueError("both executable and systemd unit are required")
        key = "r-" + digest(binary)[:20] + "-" + digest(unit)[:12]
        if commit:
            key += "-" + commit[:12]
        path = self.releases / key
        if not path.exists():
            with tempfile.TemporaryDirectory(dir=self.releases) as tmp:
                stage = Path(tmp) / "release"
                stage.mkdir()
                shutil.copyfile(binary, stage / "binary")
                shutil.copyfile(unit, stage / "unit")
                (stage / "health").write_text("legacy" if legacy else "ready")
                (stage / "source.json").write_text(json.dumps({
                    "commit": commit, "clean": True if commit else None,
                    "binary_sha256": digest(binary), "unit_sha256": digest(unit),
                }) + "\n")
                stage.rename(path)
        return key

    def capture(self):
        if not self.binary.exists() and not self.unit.exists():
            return None
        catalog = self.state / "active.json"
        if catalog.exists():
            key = identifier(json.loads(catalog.read_text())["current"])
            known = self.releases / key
            if known.is_dir() and digest(self.binary) == digest(known / "binary") and digest(self.unit) == digest(known / "unit"):
                return key
        return self.register(self.binary, self.unit, True)

    def verified_release(self, key):
        src = self.releases / identifier(key)
        source = json.loads((src / "source.json").read_text())
        if digest(src / "binary") != source["binary_sha256"] or digest(src / "unit") != source["unit_sha256"]:
            raise ValueError("stored release checksum mismatch")
        return src

    def install(self, key):
        src = self.verified_release(key)
        copy_atomic(src / "binary", self.binary, 0o755)
        copy_atomic(src / "unit", self.unit, 0o644)
        self.svc.control("daemon-reload")

    def ready(self, key):
        path = self.releases / key
        self.svc.wait(path / "binary", self.database, (path / "health").read_text() == "legacy")

    def snapshot(self):
        if not self.database.is_file() or self.database.is_symlink():
            raise ValueError("configured database is missing or a symlink")
        key = datetime.datetime.now(datetime.timezone.utc).strftime("b-%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex[:12]
        with tempfile.TemporaryDirectory(dir=self.backups) as tmp:
            stage = Path(tmp) / "snapshot"
            stage.mkdir()
            image = stage / "data.sqlite"
            with contextlib.closing(sqlite3.connect(self.database.as_uri() + "?mode=ro", uri=True)) as source:
                with contextlib.closing(sqlite3.connect(image)) as destination:
                    deadline = time.monotonic() + 10

                    def check_lock(status, remaining, total):
                        if status in (5, 6) and time.monotonic() >= deadline:
                            raise RuntimeError("SQLite is still locked by another writer")

                    source.backup(destination, pages=256, progress=check_lock, sleep=0.1)
                    destination.execute("PRAGMA journal_mode=DELETE")
            integrity(image)
            journal = journal_files(self.journal)
            if journal is not None:
                shutil.copytree(self.journal, stage / "rounds")
                if journal != journal_files(stage / "rounds"):
                    raise RuntimeError("journal changed during offline backup")
            manifest = {"format": 1, "id": key, "sha256": digest(image), "rounds": journal}
            (stage / "manifest.json").write_text(json.dumps(manifest, sort_keys=True) + "\n")
            stage.rename(self.backups / key)
        return key

    def verify_backup(self, folder):
        image = folder / "data.sqlite"
        metadata = folder / "manifest.json"
        if image.is_symlink() or not image.is_file() or metadata.is_symlink() or not metadata.is_file():
            raise ValueError("backup must contain a regular database and manifest")
        manifest = json.loads(metadata.read_text())
        if (manifest.get("format") != 1 or digest(image) != manifest["sha256"]
                or manifest["rounds"] != journal_files(folder / "rounds")):
            raise ValueError("backup checksum mismatch")
        integrity(image)
        return image

    def restore(self, folder):
        image = self.verify_backup(folder)
        # Prepare the replacement on the target filesystem before moving any
        # live file. A copy error (including ENOSPC) leaves the originals intact.
        with tempfile.TemporaryDirectory(dir=self.database.parent) as tmp:
            work = Path(tmp)
            copy_atomic(image, work / "replacement", 0o600, self.owner)
            journals = folder / "rounds"
            if journals.exists():
                restored = work / "rounds"
                shutil.copytree(journals, restored)
                for path in [restored, *restored.rglob("*")]:
                    os.chmod(path, 0o700 if path.is_dir() else 0o600)
                    os.chown(path, *self.owner)
            saved = []
            installed = []
            try:
                for suffix in ("-wal", "-shm", "-journal", ".rounds", ""):
                    path = Path(str(self.database) + suffix)
                    if path.exists():
                        previous = work / ("original" + suffix)
                        path.rename(previous)
                        saved.append((previous, path))
                for name, live in (("replacement", self.database), ("rounds", self.journal)):
                    if (work / name).exists():
                        os.replace(work / name, live)
                        installed.append((live, work / name))
            except BaseException:
                for live, staged in reversed(installed):
                    os.replace(live, staged)
                for previous, path in reversed(saved):
                    os.replace(previous, path)
                raise

    def guard(self):
        if self.svc.active():
            self.svc.check_database(self.database)
            return True
        return False

    def run(self, stage):
        action = (stage / "action").read_text()
        arg = (stage / "identifier").read_text() if (stage / "identifier").is_file() else ""
        if action == "list":
            catalog = self.state / "active.json"
            if catalog.exists():
                state = json.loads(catalog.read_text())
                report("Last healthy release:", state["current"], "previous:", state.get("previous") or "none")
            for release in sorted(self.releases.glob("r-*")):
                source = json.loads((release / "source.json").read_text())
                report("Release:", release.name, "commit:", source["commit"] or "legacy/unknown",
                       "source:", "clean" if source["clean"] else "unknown", "binary SHA-256:", source["binary_sha256"])
            report("Backups:", *sorted(p.name for p in self.backups.glob("b-*")))
            return
        if action not in ("deploy", "rollback", "backup", "restore"):
            raise ValueError("unknown release action")
        catalog = self.state / "active.json"
        history = json.loads(catalog.read_text()) if catalog.exists() else {}
        old = self.capture()
        candidate = None
        if action == "deploy":
            commit = (stage / "commit").read_text()
            if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", commit):
                raise ValueError("missing full Git commit ID")
            candidate = self.register(stage / "leqra-server", stage / "leqra.service", False, commit)
            if not self.env.exists():
                copy_atomic(stage / "leqra.env", self.env, 0o600)
        elif action == "rollback":
            candidate = identifier(arg or history.get("previous") or "")
            if not (self.releases / candidate / "unit").is_file():
                raise ValueError("release not found")
        elif action == "restore":
            incoming = stage / "import" if (stage / "import").is_dir() else self.backups / identifier(arg)
            self.verify_backup(incoming)

        if candidate:
            self.verified_release(candidate)
        if old:
            self.verified_release(old)
        active = self.guard()
        if active and (not old or not self.database.is_file()):
            raise ValueError("cannot identify live installation or database")
        backup = None
        changed = False
        try:
            if active:
                self.svc.control("stop")
            if old and self.svc.pid() > 0:
                raise RuntimeError("service still owns the database")
            if self.database.exists() or action == "backup":
                backup = self.snapshot()
                report("Snapshot:", backup)
            if action == "restore":
                if not old:
                    raise ValueError("install the server before restoring a backup")
                changed = True
                self.restore(incoming)
            if candidate:
                changed = True
                self.install(candidate)
                if not old:
                    self.svc.control("enable")
            if active or candidate:
                self.svc.control("start")
                self.ready(candidate or old)
            if candidate:
                source = json.loads((self.releases / candidate / "source.json").read_text())
                previous = old if old != candidate else history.get("previous")
                with tempfile.NamedTemporaryFile(mode="w", dir=self.state, delete=False) as f:
                    json.dump({"current": candidate, "previous": previous}, f)
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(f.name, catalog)
                report("Active release:", candidate, "commit:", source["commit"] or "legacy/unknown",
                       "source:", "clean" if source["clean"] else "unknown")
        except BaseException as original:
            try:
                if changed:
                    self.svc.control("stop")
                    if self.svc.pid() > 0:
                        raise RuntimeError("candidate still owns the database")
                    if backup:
                        self.restore(self.backups / backup)
                    if old:
                        self.install(old)
                    else:
                        self.svc.control("disable")
                        self.unit.unlink(missing_ok=True)
                        self.binary.unlink(missing_ok=True)
                        self.svc.control("daemon-reload")
                if active:
                    self.svc.control("reset-failed")
                    self.svc.control("start")
                    self.ready(old)
            except BaseException as recovery:
                try:
                    self.svc.control("stop")
                    if self.svc.pid() > 0:
                        raise RuntimeError("service still has a writer")
                except BaseException as stop_error:
                    raise RuntimeError(f"{original}; recovery failed: {recovery}; cannot confirm shutdown: {stop_error}. Isolate traffic and recover manually.") from original
                raise RuntimeError(f"{original}; recovery failed: {recovery}. Service stopped. Restore a verified release and snapshot manually.") from original
            raise


def health_url(service, env_file):
    if service.active():
        _, settings = service.process_settings()
    else:
        settings = {}
        if env_file.is_file():
            for line in env_file.read_text().splitlines():
                key, equals, value = line.partition("=")
                if equals and key in ("ADDR", "PORT"):
                    settings[key] = value.strip()
    host, port = "127.0.0.1", settings.get("PORT") or "8080"
    if settings.get("ADDR"):
        address, separator, port = settings["ADDR"].rpartition(":")
        if not separator:
            raise ValueError("use --health-url for a custom ADDR")
        address = address.strip("[]")
        if address not in ("", "localhost"):
            ip = ipaddress.ip_address(address)
            if ip.is_loopback:
                host = f"[{ip}]" if ip.version == 6 else str(ip)
            elif ip.is_unspecified:
                host = "[::1]" if ip.version == 6 else "127.0.0.1"
            else:
                raise ValueError("set --health-url for a host with a non-loopback bind")
    if not port.isdigit() or not 1 <= int(port) <= 65535:
        raise ValueError("use --health-url for a custom port")
    return f"http://{host}:{port}"


def database_path(explicit, service, env_file, binary):
    if explicit:
        db = Path(explicit)
    elif service.active():
        db = service.active_database()
    elif env_file.is_file():
        db = Path("/opt/leqra/data.sqlite")
        for line in env_file.read_text().splitlines():
            if line.startswith("LEQRA_DATA="):
                # Complex systemd escapes and drop-in overrides require an
                # explicit path on a stopped host. Never execute host secrets.
                value = line.split("=", 1)[1].strip()
                if not re.fullmatch(r"/[a-zA-Z0-9 _./-]+", value):
                    raise ValueError("pass --database for custom LEQRA_DATA on a stopped host")
                db = Path(value)
    else:
        db = Path("/opt/leqra/data.sqlite" if binary.exists() else "/var/lib/leqra/data.sqlite")
    if not db.is_absolute():
        raise ValueError("database path must be absolute")
    return db


def main(stage):
    url = (stage / "health-url").read_text()
    service = Service(url)
    state = Path("/var/lib/boji-releases")
    state.mkdir(mode=0o700, exist_ok=True)
    with (state / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        action = (stage / "action").read_text()
        binary = Path("/opt/leqra/leqra-server")
        env_file = Path("/etc/leqra/leqra.env")
        if not service.url:
            service.set_url(health_url(service, env_file))
        db = database_path((stage / "database").read_text(), service, env_file, binary)
        try:
            user = pwd.getpwnam("leqra")
        except KeyError:
            if action != "deploy":
                raise ValueError("leqra service account is missing")
            subprocess.run(["useradd", "--system", "--user-group", "--home", "/opt/leqra", "--shell", "/usr/sbin/nologin", "leqra"], check=True)
            user = pwd.getpwnam("leqra")
        if action == "deploy":
            for path in (Path("/opt/leqra"), Path("/var/lib/leqra")):
                if not path.exists():
                    path.mkdir()
                    if path == Path("/opt/leqra"):
                        path.chmod(0o755)
                    else:
                        os.chown(path, user.pw_uid, user.pw_gid)
            Path("/etc/leqra").mkdir(mode=0o755, exist_ok=True)
        host = Host(state, binary, Path("/etc/systemd/system/leqra.service"), env_file, db, service, (user.pw_uid, user.pw_gid))
        host.run(stage)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit("release interrupted"))
    try:
        main(Path(sys.argv[1]))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, sqlite3.Error) as exc:
        sys.exit(f"Release failed: {exc}")
