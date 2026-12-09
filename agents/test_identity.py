import base64
import hashlib
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

from leqra_identity import AgentIdentity, MAX_AVATAR_BYTES


class RegistrationTests(unittest.TestCase):
    def test_partial_profile_updates_and_local_avatar_validation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "portrait"
            identity = AgentIdentity("https://leqra.example", Path(directory) / "agent.sqlite")
            identity.save_key("bound-key")
            identity.request = Mock(return_value={"agent_id": "a_1", "display_name": "云雀", "bound": True})
            for data in (b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff"):
                path.write_bytes(data)
                identity.update_profile(avatar_path=path)
                identity.request.assert_called_with("profile", {"avatar_base64": base64.b64encode(data).decode()},
                                                    bearer="bound-key")
            identity.update_profile("云雀", clear_avatar=True)
            identity.request.assert_called_with("profile", {"nickname": "云雀", "avatar_base64": ""}, bearer="bound-key")
            identity.update_profile("云雀")
            identity.request.assert_called_with("profile", {"nickname": "云雀"}, bearer="bound-key")

            identity.request.reset_mock()
            with self.assertRaisesRegex(ValueError, "Supply"):
                identity.update_profile()
            with self.assertRaisesRegex(ValueError, "either"):
                identity.update_profile(avatar_path=path, clear_avatar=True)
            with self.assertRaisesRegex(ValueError, "local PNG or JPEG file"):
                identity.update_profile(avatar_path=directory)
            path.write_bytes(b"plain text")
            with self.assertRaisesRegex(ValueError, "PNG or JPEG"):
                identity.update_profile(avatar_path=path)
            with path.open("wb") as oversized:
                oversized.truncate(MAX_AVATAR_BYTES + 1)
            with self.assertRaisesRegex(ValueError, "256 KiB"):
                identity.update_profile(avatar_path=path)
            identity.request.assert_not_called()

    def test_lost_reply_and_new_harness(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "agent.sqlite"
            code = "owner-code"
            accepted = []
            def register(endpoint, body):
                self.assertEqual(endpoint, "register")
                self.assertEqual(body["registration_code"], code)
                accepted.append(body["key_digest"])
                if len(accepted) == 1:
                    raise TimeoutError("lost reply")
                return {"agent_id": "agent-1", "display_name": "Pilot", "bound": True}

            first = AgentIdentity("https://leqra.example", path)
            first.request = register
            with self.assertRaises(TimeoutError):
                first.register(code)
            retry = AgentIdentity("https://leqra.example", path)
            retry.request = register
            self.assertEqual(retry.register(code), {"agent_id": "agent-1", "display_name": "Pilot", "bound": True})
            self.assertEqual(accepted[0], accepted[1])

            def login(endpoint, body):
                self.assertEqual(endpoint, "login")
                self.assertEqual(hashlib.sha256(body["key"].encode()).hexdigest(), accepted[0])
                return {"kind": "agent", "participant_id": "agent-1", "game_session": "session", "game_id": "leqra"}

            retry.request = login
            self.assertEqual(retry.login()["participant_id"], "agent-1")
            if os.name == "posix":
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            other_origin = AgentIdentity("https://another.example", path)
            with self.assertRaisesRegex(RuntimeError, "register_agent"):
                other_origin.login()
