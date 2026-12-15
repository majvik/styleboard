"""Synthetic lifetime guard tests. No network, workspace or live processes targeted."""
import signal
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from coding_tools_mcp import opengsd


class CompanionLifetimeTests(unittest.TestCase):
    def test_adapter_uses_private_process_group_and_reaps_on_timeout_or_stop(self):
        for exc in (subprocess.TimeoutExpired("node", 12), KeyboardInterrupt()):
            with self.subTest(error=type(exc).__name__), tempfile.TemporaryDirectory() as d:
                with patch.object(opengsd.subprocess, "Popen") as start, patch.object(opengsd.os, "killpg") as kill:
                    child = start.return_value.__enter__.return_value
                    child.pid = 123456
                    child.communicate.side_effect = exc
                    with self.assertRaises(type(exc)):
                        opengsd._companion_output("node", Path("test.js"), cwd=Path(d), home=Path(d),
                                                  env={}, requests=[{"id": 1}])
                    self.assertIs(start.call_args.kwargs["start_new_session"], True)
                    kill.assert_called_once_with(child.pid, signal.SIGKILL)
                    child.wait.assert_called_once()

    def test_adapter_bounds_output_before_decoding(self):
        with tempfile.TemporaryDirectory() as d, patch.object(opengsd, "MAX_TOTAL", 4):
            with patch.object(opengsd.subprocess, "Popen") as start:
                child = start.return_value.__enter__.return_value
                child.returncode = 0
                def oversized(**kwargs):
                    start.call_args.kwargs["stdout"].write(b"x"*9)
                child.communicate.side_effect = oversized
                with self.assertRaisesRegex(ValueError, "companion output"):
                    opengsd._companion_output("node", Path("test.js"), cwd=Path(d), home=Path(d),
                                              env={}, requests=[{"id": 1}])

    def test_actual_companion_responds_without_cleanup_signal(self):
        with tempfile.TemporaryDirectory() as d:
            cwd, home = Path(d) / "work", Path(d) / "home"
            cwd.mkdir()
            home.mkdir()
            with patch.object(opengsd.os, "killpg") as kill:
                response = opengsd.Official(home, cwd).command("init", "new-project")
                self.assertFalse(response["project_exists"])
                kill.assert_not_called()
