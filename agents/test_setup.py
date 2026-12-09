import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from boji_setup import add_to_codex, install_wheel, setup_origin


class SetupTests(unittest.TestCase):
    def test_release_pin_and_safe_package_path(self):
        digest = hashlib.sha256(b"verified wheel").hexdigest()
        origin = "https://boji.example.test"
        package = f"/agent/packages/{digest}/boji_mcp-0.1.0+r0-py3-none-any.whl"

        def manifest(path=package):
            return json.dumps({"version": 1, "wheel": {"path": path, "sha256": digest}}).encode()

        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {"XDG_DATA_HOME": folder}):
            with patch("boji_setup.download", return_value=manifest()) as fetch:
                with self.assertRaisesRegex(ValueError, "release changed"):
                    install_wheel(origin, "0" * 64)
                self.assertEqual(fetch.call_count, 1)
            for path in ("//outside.example/boji_mcp-0-py3-none-any.whl", "/agent/packages/../private.whl"):
                with patch("boji_setup.download", return_value=manifest(path)), self.assertRaisesRegex(ValueError, "path"):
                    install_wheel(origin, digest)
            with patch("boji_setup.download", side_effect=[manifest(), b"wrong bytes"]), self.assertRaisesRegex(ValueError, "SHA-256"):
                install_wheel(origin, digest)
            self.assertEqual(list(Path(folder).rglob("*.whl")), [])
            with patch("boji_setup.download", side_effect=[manifest(), b"verified wheel"]):
                path = install_wheel(origin, digest)
            self.assertEqual(path.read_bytes(), b"verified wheel")
            with patch("boji_setup.download", return_value=manifest()) as fetch:
                self.assertEqual(install_wheel(origin, digest), path)
                self.assertEqual(fetch.call_count, 1)

    def test_codex_add_is_idempotent_and_preserves_existing_configuration(self):
        launch = {"command": "/user/bin/uvx", "args": ["--from", "/a b/pkg.whl", "boji-mcp", "--server", "https://boji.test"]}
        with patch("subprocess.run") as add, patch("subprocess.check_output", return_value='[{"name":"unrelated"}]'):
            add_to_codex("boji-test", launch)
            self.assertEqual(add.call_args.args[0], ["codex", "mcp", "add", "boji-test", "--", launch["command"], *launch["args"]])
        entry = {"name": "boji-test", "transport": {"type": "stdio", **launch}}
        with patch("subprocess.run") as add:
            with patch("subprocess.check_output", return_value=json.dumps([entry])):
                add_to_codex("boji-test", launch)
            entry["transport"]["command"] = "/operator/other"
            with patch("subprocess.check_output", return_value=json.dumps([entry])), self.assertRaisesRegex(ValueError, "different"):
                add_to_codex("boji-test", launch)
            add.assert_not_called()

    def test_public_origin_requires_https(self):
        for raw in ("https://boji.test", "http://127.0.0.1:8123", "http://[::1]:8080"):
            self.assertEqual(setup_origin(raw), raw)
        for raw in ("http://boji.test", "https://boji.test/path", "https://user@boji.test"):
            with self.assertRaises(ValueError):
                setup_origin(raw)
