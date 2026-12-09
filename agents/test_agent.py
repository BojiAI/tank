import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

import leqra_agent


class PythonRunnerTests(unittest.TestCase):
    def test_requires_strategy_before_connecting(self):
        with patch("sys.argv", ["runner", "--room", "ROOM"]), patch("sys.stderr", new=io.StringIO()) as errors, \
                patch.object(leqra_agent, "play") as play, self.assertRaises(SystemExit):
            leqra_agent.main()
        self.assertIn("--strategy", errors.getvalue())
        play.assert_not_called()

    def test_loads_explicit_decision_function_before_connecting(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "pilot.py"
            argv = ["runner", "--room", "ROOM", "--strategy", str(path)]
            with patch("sys.argv", argv), patch.object(leqra_agent, "play", new_callable=AsyncMock) as play:
                path.write_text('def decide(frame):\n    return frame["my_input"]\n', encoding="utf-8")
                leqra_agent.main()
                play.assert_awaited_once()
                self.assertEqual(play.await_args.args[3]({"my_input": {"left": True}}), {"left": True})
                play.reset_mock()
                path.write_text("async def decide(frame):\n    return {}\n", encoding="utf-8")
                with patch("sys.stderr", new=io.StringIO()) as errors, self.assertRaises(SystemExit):
                    leqra_agent.main()
                self.assertIn("synchronous decide(observation)", errors.getvalue())
                play.assert_not_awaited()
                path.write_text("def decide(first, second):\n    return {}\n", encoding="utf-8")
                with patch("sys.stderr", new=io.StringIO()) as errors, self.assertRaises(SystemExit):
                    leqra_agent.main()
                self.assertIn("one positional argument", errors.getvalue())
                play.assert_not_awaited()

    def test_decisions_accept_only_named_controls_and_finite_axes(self):
        controls = dict(forward=True, reverse=False, left=True, right=False, fire=False, aimOnly=True,
                        stickX=-1, stickY=.5, aimX=1, aimY=0)
        self.assertEqual(leqra_agent.normalize(controls), controls)
        self.assertEqual(leqra_agent.normalize({}), {})
        for action in (7, {"direction": 7}, {"fire": 1}, {"aimX": True}, {"stickX": 1.1}, {"aimY": float("nan")}):
            with self.subTest(action=action), self.assertRaises(ValueError):
                leqra_agent.normalize(action)
