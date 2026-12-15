"""Operator-side checks; never touches a real project or opens an external service."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
from pathlib import Path
import socket
import stat
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("operator_launcher", ROOT / "scripts/styleboard_mcp.py")
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class OperatorTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.ws = self.root / "Repo with spaces"
        self.ws.mkdir()

    def test_workspace_is_never_its_own_operator_directory(self):
        for ws, base in [(self.ws, self.ws), (self.ws, self.ws / "runtime"),
                         (self.ws, self.root), (ROOT, self.root), (Path.home(), self.root),
                         (Path("."), self.root / "state")]:
            with self.subTest(ws=ws, base=base), self.assertRaises(launcher.Stop):
                launcher.workspace_and_home(ws, base)
        self.assertEqual(list(self.ws.iterdir()), [])
        ws, home = launcher.workspace_and_home(self.ws, self.root / "private")
        self.assertEqual(ws, self.ws)
        self.assertEqual(stat.S_IMODE(home.stat().st_mode), 0o700)

    def test_public_or_linked_state_never_accepted(self):
        state = self.root / "state"
        state.mkdir(mode=0o700)
        link = self.root / "link"
        link.symlink_to(state, target_is_directory=True)
        with self.assertRaises(launcher.Stop):
            launcher.workspace_and_home(self.ws, link)
        state.chmod(0o755)
        with self.assertRaises(launcher.Stop):
            launcher.workspace_and_home(self.ws, state)

    def test_credential_rotation_is_not_silent(self):
        key = self.root / "operator.token"
        token = launcher.secret(key)
        self.assertEqual(stat.S_IMODE(key.stat().st_mode), 0o600)
        self.assertTrue(launcher.secret(key) == token)
        key.chmod(0o644)
        with self.assertRaises(launcher.Stop):
            launcher.secret(key)
        key.chmod(0o600)
        alias = self.root / "linked"
        alias.symlink_to(key)
        with self.assertRaises(launcher.Stop):
            launcher.secret(alias)
        key.write_text("invalid\n")
        with self.assertRaises(launcher.Stop):
            launcher.secret(key)

    def test_clean_child_environment(self):
        forbidden = {"CODING_TOOLS_MCP_AUTH_TOKEN", "OPENAI_API_KEY", "NPM_TOKEN", "GITHUB_TOKEN",
                     "NODE_OPTIONS", "PYTHONPATH", "GIT_SSH_COMMAND", "CODING_TOOLS_MCP_ALLOW_NETWORK"}
        with patch.dict(os.environ, {k: "synthetic" for k in forbidden}):
            for installer in [False, True]:
                child = launcher.environment(self.root, installer=installer)
                self.assertFalse(forbidden.intersection(child))
                self.assertEqual(child["CODING_TOOLS_MCP_TELEMETRY"], "off")

    def test_dependency_pins(self):
        for rel, expected in launcher.PINS.items():
            self.assertEqual(hashlib.sha256((ROOT / rel).read_bytes()).hexdigest(), expected)
        lock = json.loads((ROOT / "opengsd-runtime/package-lock.json").read_text())
        self.assertEqual(lock["packages"]["node_modules/@opengsd/gsd-core"]["version"], "1.24.0")

    def test_no_node_means_refusal_without_opt_in(self):
        with patch.dict(os.environ, {"PATH": ""}):
            with self.assertRaisesRegex(launcher.Stop, "Node"):
                launcher.node_bin(self.root, self.ws, False)

    def test_cannot_displace_existing_service(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            sock.listen(1)
            port = sock.getsockname()[1]
            with self.assertRaises(launcher.Stop):
                launcher.ports(port)
            self.assertEqual(sock.getsockname()[1], port)
            # SO_ACCEPTCONN reports ENOPROTOOPT on some Darwin versions.
            # Prove the existing listener, not a socket option, survived.
            sock.settimeout(1)
            with socket.create_connection(("127.0.0.1", port), timeout=1):
                accepted, _ = sock.accept()
                with accepted:
                    self.assertEqual(accepted.getsockname()[1], port)
