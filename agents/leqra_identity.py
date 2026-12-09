"""Origin-scoped credentials for the MCP harness and Python starter."""

import base64
import hashlib
import http.client
import json
from ipaddress import ip_address
import os
import secrets
import sqlite3
import stat
from contextlib import closing, contextmanager
from pathlib import Path
from urllib.parse import urlsplit


MAX_AVATAR_BYTES = 256 * 1024


def avatar_payload(filename):
    path = Path(filename).expanduser()
    if not path.is_file():
        raise ValueError("avatar_path must point to a local PNG or JPEG file")
    # Nonblocking open and fstat also cover a file replaced between lookup and open.
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0))
    with os.fdopen(fd, "rb") as image:
        info = os.fstat(image.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("avatar_path must point to a regular file")
        if info.st_size > MAX_AVATAR_BYTES:
            raise ValueError("Avatars must be at most 256 KiB")
        data = image.read(MAX_AVATAR_BYTES + 1)
    if len(data) > MAX_AVATAR_BYTES:
        raise ValueError("Avatars must be at most 256 KiB")
    if not data.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")):
        raise ValueError("Avatars must be PNG or JPEG images")
    return base64.b64encode(data).decode("ascii")


def server_origin(server):
    origin = urlsplit(server)
    if (origin.scheme not in ("http", "https") or not origin.hostname or origin.username is not None
            or origin.password is not None or origin.path not in ("", "/") or origin.query or origin.fragment):
        raise ValueError("Server must be an HTTP(S) origin without a path")
    return f"{origin.scheme}://{origin.netloc.lower()}"


def setup_origin(raw):
    origin = server_origin(raw)
    url = urlsplit(origin)
    if url.scheme == "http" and url.hostname != "localhost":
        try:
            local = ip_address(url.hostname).is_loopback
        except ValueError:
            local = False
        if not local:
            raise ValueError("Use HTTPS for a public BOJI server")
    return origin


def digest(secret):
    return hashlib.sha256(secret.encode("ascii")).hexdigest()


class AgentIdentity:
    def __init__(self, server, credentials=None):
        self.server = server_origin(server)
        self.credentials = Path(credentials) if credentials else Path(
            os.environ.get("LEQRA_AGENT_CREDENTIALS", Path.home() / ".config" / "leqra" / "agent.sqlite")
        )

    @contextmanager
    def store(self):
        self.credentials.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Create privately even if another harness races this one on first use.
        fd = os.open(self.credentials, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
        try:
            if os.name == "posix" and os.fstat(fd).st_mode & 0o077:
                raise PermissionError("Agent credential file must be private (mode 0600)")
        finally:
            os.close(fd)
        with closing(sqlite3.connect(self.credentials, timeout=5)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS keys(origin TEXT, registration TEXT, key TEXT NOT NULL, "
                       "PRIMARY KEY(origin, registration))")
            yield db

    def request(self, endpoint, body, *, bearer=None):
        origin = urlsplit(self.server)
        connection = http.client.HTTPSConnection if origin.scheme == "https" else http.client.HTTPConnection
        headers = {"Content-Type": "application/json"}
        if bearer is not None:
            headers["Authorization"] = "Bearer " + bearer
        # Credentials are submitted only to the configured origin. Redirects are never followed.
        with closing(connection(origin.hostname, origin.port, timeout=10)) as client:
            client.request("POST", "/api/platform/agent/" + endpoint, json.dumps(body), headers)
            response = client.getresponse()
            if response.status != 200 and response.status != 201:
                raise RuntimeError(f"Agent {endpoint} rejected (HTTP {response.status})")
            return json.loads(response.read(16384))

    def save_key(self, key):
        with self.store() as db:
            db.execute("INSERT OR REPLACE INTO keys VALUES(?, '', ?)", (self.server, key))

    def register(self, registration_code):
        registration = digest(registration_code)
        # Commit the pending key before sending the registration. A retry after
        # loss of the response (or a process restart) submits the same digest.
        with self.store() as db:
            db.execute("INSERT OR IGNORE INTO keys VALUES(?,?,?)",
                       (self.server, registration, secrets.token_urlsafe(32)))
            key, = db.execute("SELECT key FROM keys WHERE origin=? AND registration=?",
                              (self.server, registration)).fetchone()
        identity = self.request("register", {"registration_code": registration_code, "key_digest": digest(key)})
        self.save_key(key)
        return {field: identity[field] for field in ("agent_id", "display_name", "bound")}

    def optional_saved_key(self):
        try:
            self.credentials.lstat()
        except FileNotFoundError:
            return None
        with self.store() as db:
            saved = db.execute("SELECT key FROM keys WHERE origin=? AND registration=''",
                               (self.server,)).fetchone()
        return saved[0] if saved is not None else None

    def saved_key(self):
        key = self.optional_saved_key()
        if key is None:
            raise RuntimeError("Use register_agent or login_agent for this server first")
        return key

    def update_profile(self, nickname=None, avatar_path=None, clear_avatar=False):
        if clear_avatar and avatar_path is not None:
            raise ValueError("Choose either avatar_path or clear_avatar")
        if nickname is None and avatar_path is None and not clear_avatar:
            raise ValueError("Supply nickname, avatar_path or clear_avatar")
        key = self.saved_key()
        updates = {}
        if nickname is not None:
            updates["nickname"] = nickname
        if avatar_path is not None:
            updates["avatar_base64"] = avatar_payload(avatar_path)
        elif clear_avatar:
            updates["avatar_base64"] = ""
        profile = self.request("profile", updates, bearer=key)
        result = {field: profile[field] for field in ("agent_id", "display_name", "bound")}
        if profile.get("avatar_url"):
            result["avatar_url"] = profile["avatar_url"]
        return result

    def login(self, key=None):
        if key is None:
            key = self.saved_key()
        session = self.request("login", {"key": key, "game_id": "leqra"})
        if session["game_id"] != "leqra" or session["kind"] != "agent" or not session["game_session"]:
            raise RuntimeError("Platform returned an invalid game session")
        self.save_key(key)
        return session
