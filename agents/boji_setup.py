"""Install this server's verified MCP wheel and prepare a local stdio launch configuration."""

import argparse
from hashlib import sha256
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

from leqra_identity import setup_origin


def download(origin, path, limit):
    url = urlsplit(origin)
    connection = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    client = connection(url.hostname, url.port, timeout=30)
    try:
        client.request("GET", path)
        response = client.getresponse()
        if response.status != 200:
            raise ValueError(f"BOJI download failed (HTTP {response.status}); fetch /agent/setup.json again")
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("The BOJI download exceeded its expected size")
        return data
    finally:
        client.close()


def install_wheel(origin, expected):
    manifest = json.loads(download(origin, "/agent/setup.json", 16384))
    if manifest["version"] != 1:
        raise ValueError("Unsupported BOJI setup manifest version")
    path, digest = manifest["wheel"]["path"], manifest["wheel"]["sha256"]
    if not re.fullmatch(r"[0-9a-f]{64}", digest) or (expected and expected != digest):
        raise ValueError("The BOJI release changed; fetch /agent/setup.json again")
    if not re.fullmatch(r"/agent/packages/" + digest + r"/boji_mcp-[a-zA-Z0-9.+_]+-py3-none-any\.whl", path):
        raise ValueError("Unexpected BOJI package path")

    base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    directory = base.resolve() / "boji" / "mcp" / digest
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    target = directory / path.rsplit("/", 1)[1]
    limit = 8 * 1024 * 1024
    if target.is_file() and target.stat().st_size <= limit and sha256(target.read_bytes()).hexdigest() == digest:
        return target
    data = download(origin, path, limit)
    if sha256(data).hexdigest() != digest:
        raise ValueError("The downloaded BOJI wheel did not match its SHA-256")
    staged = tempfile.NamedTemporaryFile(dir=directory, delete=False)
    try:
        with staged:
            staged.write(data)
        os.replace(staged.name, target)
    finally:
        Path(staged.name).unlink(missing_ok=True)
    return target


def add_to_codex(name, launch):
    # The host owns its configuration format and preserves its other servers.
    existing = json.loads(subprocess.check_output(["codex", "mcp", "list", "--json"], text=True))
    for entry in existing:
        if entry["name"] == name:
            transport = entry.get("transport", {})
            if (transport.get("type") == "stdio" and transport.get("command") == launch["command"]
                    and transport.get("args") == launch["args"] and entry.get("enabled", True)):
                return
            raise ValueError(f"Codex already has a different or disabled entry named {name}. "
                             "Review that entry before updating it, or import the default JSON configuration.")
    subprocess.run(["codex", "mcp", "add", name, "--", launch["command"], *launch["args"]],
                   check=True, stdout=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", required=True, help="BOJI HTTPS origin, or HTTP on loopback")
    parser.add_argument("--sha256", help="Release digest from the setup manifest")
    parser.add_argument("--client", choices=("config", "codex"), default="config",
                        help="Emit JSON for a stdio host, or register with the local Codex CLI")
    args = parser.parse_args()
    try:
        origin = setup_origin(args.server)
        uvx = shutil.which("uvx")
        if not uvx:
            raise ValueError("Install uv and put uvx on PATH")
        wheel = install_wheel(origin, args.sha256)
        name = "boji-" + sha256(origin.encode()).hexdigest()[:12]
        launch = {"command": os.path.abspath(uvx),
                  "args": ["--python", "3.12", "--from", str(wheel), "boji-mcp", "--server", origin]}
        if args.client == "codex":
            add_to_codex(name, launch)
        print(json.dumps({"mcpServers": {name: launch}}, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException, subprocess.SubprocessError) as exc:
        parser.exit(1, f"BOJI setup: {exc}\n")


if __name__ == "__main__":
    main()
