"""Replay the Desktop Core subprocess contract on disposable loopback workspaces.

Optional DESKTOP_CORE_COMMAND_JSON='["/absolute/path/to/coding-tools-mcp"]'
selects an installed candidate instead of the current isolated checkout. No
Desktop settings, host tunnels, model or external credentials are involved.
"""
from __future__ import annotations

import contextlib
import hashlib
import http.client
import json
import os
from pathlib import Path
import runpy
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
INSTALL = runpy.run_path(str(ROOT / "scripts" / "compat.py"))
API = INSTALL["API"]
ACTORS = ("worker", "reviewer-a", "reviewer-b")
ADDRESS = "127.0.0.1"
INITIALIZE = dict(protocolVersion="2025-11-25", capabilities={},
                  clientInfo={"name": "desktop-contract", "version": "1"})


class CoreContract(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = self.home = Path(tmp.name).resolve()
        self.workspace = API["private"](home / "Selected workspace (test)")
        self.env = API["environment"](home, Path(os.environ["PATH"].split(os.pathsep)[0]))
        self.env["PATH"] = os.environ["PATH"]
        self.env["CODING_TOOLS_MCP_EVENT_LOG_DIR"] = str(API["private"](home / "events"))
        key = hashlib.sha256(os.fsencode(self.workspace)).hexdigest()[:20]
        self.base = home / ".styleboard-mcp" / "desktop-v1" / key
        selection = os.environ.get("DESKTOP_CORE_COMMAND_JSON")
        if selection:
            self.command = json.loads(selection)
            self.assertTrue(len(self.command) == 1 and Path(self.command[0]).is_absolute())
        else:
            self.command = [sys.executable, "-I", "-B", "-c",
                            f"import sys;sys.path.insert(0,{str(ROOT)!r});"
                            "from coding_tools_mcp.compat import main; raise SystemExit(main())"]
        self.port = API["ports"](0)["controller"]

    def get(self, path, port=None):
        with contextlib.closing(http.client.HTTPConnection(ADDRESS, port or self.port, timeout=3)) as conn:
            conn.request("GET", path)
            res = conn.getresponse()
            return res.status, json.loads(res.read())

    @contextlib.contextmanager
    def serve(self, mode="bearer", permission="trusted"):
        # desktop-manager/src/core.rs command_supervised: cwd, env-only secrets, literal argv.
        token = secrets.token_urlsafe(36)
        manager = dict(self.env, CODING_TOOLS_MCP_AUTH_MODE=mode)
        command = [*self.command, "--workspace", str(self.workspace), "--host", ADDRESS,
                   "--port", str(self.port), "--permission-mode", permission]
        if mode == "bearer":
            manager["CODING_TOOLS_MCP_AUTH_TOKEN"] = token
        if mode == "oauth":
            command.append("--oauth-mode")
            manager["CODING_TOOLS_MCP_OAUTH_PASSWORD"] = token
            manager["CODING_TOOLS_MCP_OAUTH_TOKEN_SECRET"] = secrets.token_hex(32)
            manager["CODING_TOOLS_MCP_SERVER_URL"] = "https://desktop.example.invalid"
        with tempfile.TemporaryFile(dir=self.home) as log:
            proc = subprocess.Popen(command, env=manager, cwd=self.workspace, stdin=subprocess.DEVNULL,
                                    stdout=log, stderr=log)
            try:
                deadline = time.monotonic() + 10
                while True:
                    self.assertIsNone(proc.poll(), "Desktop Core exited before discovery")
                    self.assertLess(time.monotonic(), deadline)
                    try:
                        status, card = self.get("/.well-known/mcp.json")
                        break
                    except ConnectionRefusedError:
                        time.sleep(.05)
                self.assertEqual(status, 200)
                self.assertEqual(card["server"]["name"], "coding-tools-mcp")
                self.assertEqual(card["transport"]["endpoint"], "/mcp")
                self.assertEqual(card["tools"]["count"], 18 if mode == "noauth" else 21)
                self.assertNotIn(token, json.dumps(card))
                yield API["Client"](proc, self.port, "controller", token)
            finally:
                if proc.poll() is None:
                    proc.terminate()
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    self.fail("Desktop stop did not drain its local endpoints")
                log.seek(0)
                data = log.read()
                self.assertFalse(token.encode() in data)
                self.assertFalse(b"Traceback" in data)

    def test_stdio_preserves_upstream_descriptors_and_isolated_status(self):
        version = subprocess.check_output(self.command + ["--version"], env=self.env, cwd=self.workspace)
        self.assertEqual(version.strip(), b"coding-tools-mcp 0.5.0")
        calls = [("initialize", INITIALIZE), ("tools/list", {}),
                 ("tools/call", {"name": "server_info", "arguments": {}}),
                 ("tools/call", {"name": "opengsd_read", "arguments": {"action": "status"}})]
        payload = "".join(json.dumps(dict(jsonrpc="2.0", method=method, id=i, params=args)) + "\n"
                          for i, (method, args) in enumerate(calls, 1))
        out = subprocess.check_output(self.command + ["--stdio"], input=payload, text=True, timeout=20,
                                      env=self.env, cwd=self.workspace)
        init, catalog, info, gsd = [json.loads(line)["result"] for line in out.splitlines()]
        self.assertIn("prompts", init["capabilities"])
        INSTALL["check_catalog"](catalog["tools"])
        self.assertEqual(info["structuredContent"]["tool_count"], 21)
        self.assertEqual(gsd["structuredContent"]["backend"]["version"], "1.24.0")
        self.assertEqual(list(self.workspace.iterdir()), [])

    def profiles(self, ctl):
        users = {"controller": ctl}
        for actor in ACTORS:
            path = self.base / "profiles" / (actor + ".json")
            data = json.loads(path.read_text())
            self.assertEqual(data["actor"], actor)
            self.assertFalse(data["native_model_launched"])
            address = urlsplit(data["url"])
            self.assertEqual((address.hostname, address.path), (ADDRESS, "/mcp"))
            self.assertFalse(address.query)
            key = Path(data["token_file"])
            self.assertEqual(key, self.base / "credentials" / (actor + ".token"))
            for entry in path, key:
                self.assertEqual(stat.S_IMODE(entry.stat().st_mode), 0o600)
                self.assertEqual(stat.S_IMODE(entry.parent.stat().st_mode), 0o700)
            user = API["Client"](ctl.process, address.port, actor, key.read_text().strip())
            user.verify(ctl._token)
            ctl.request("tools/list", {}, auth=user._token)
            self.assertEqual(self.get("/.well-known/mcp.json", user.port)[0], 401)
            users[actor] = user
        self.assertEqual(len({client._token for client in users.values()}), 4)
        self.assertEqual(len({client.port for client in users.values()}), 4)
        return users

    def test_trusted_controller_all_roles_cycle_and_restart(self):
        with self.serve() as ctl:
            ctl.request("tools/list", {}, auth="")
            ctl.request("initialize", INITIALIZE)
            ctl.request("notifications/initialized", {})
            INSTALL["check_catalog"](ctl.request("tools/list", {})["tools"])
            info = ctl.request("tools/call", {"name": "server_info", "arguments": {}})["structuredContent"]
            self.assertEqual(info["tool_count"], 21)
            self.assertTrue(info["auth_enabled"])
            self.assertEqual(info["permission_mode"], "trusted")
            users = self.profiles(ctl)
            runpy.run_path(str(ROOT / "scripts" / "accept_operator.py"))["accept"](
                users, self.workspace, API["need"], lambda _: None)
            activity = (self.home / "events" / "events.jsonl").read_text()
            names = {json.loads(line)["tool"] for line in activity.splitlines()}
            self.assertTrue({"server_info", "opengsd_read", "opengsd_write", "opengsd_jobs"} <= names)
            self.assertFalse(any(c._token in activity for c in users.values()))
        for folder in ("profiles", "credentials"):
            self.assertFalse(list((self.base / folder).iterdir()))
        for c in users.values():
            with socket.socket() as sock:
                self.assertNotEqual(sock.connect_ex((ADDRESS, c.port)), 0)
        with self.serve() as again:
            again.request("tools/list", {}, auth=ctl._token)
            active = self.profiles(again)
            for actor in ACTORS:
                active[actor].request("tools/list", {}, auth=users[actor]._token)
            self.assertEqual(len(again.job("list")["jobs"]), 1)

    def test_desktop_oauth_health_and_noauth_no_jobs(self):
        with self.serve(mode="oauth", permission="safe") as ctl:
            ctl.request("initialize", INITIALIZE, auth="")
            ctl.request("tools/list", {}, auth=secrets.token_urlsafe(32))
            status, data = self.get("/.well-known/oauth-authorization-server")
            self.assertEqual(status, 200)
            self.assertEqual(data["issuer"], "https://desktop.example.invalid")
        with self.serve(mode="noauth", permission="safe"):
            card = self.get("/.well-known/mcp.json")[1]
            self.assertNotIn("opengsd_jobs", card["tools"]["names"])
            self.assertFalse(list((self.base / "profiles").iterdir()))

    def test_missing_desktop_bearer_is_fatal(self):
        proc = subprocess.run(self.command + ["--workspace", str(self.workspace), "--port", str(self.port)],
                              cwd=self.workspace, timeout=5, capture_output=True,
                              env=dict(self.env, CODING_TOOLS_MCP_AUTH_MODE="bearer"))
        self.assertEqual(proc.returncode, 2)
        self.assertFalse(self.base.exists())


if __name__ == "__main__":
    unittest.main()
