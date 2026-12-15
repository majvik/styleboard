"""Integration controls for the launch-time, fail-closed OpenGSD role profile."""
from __future__ import annotations

import contextlib
import io
import json
import os
import secrets
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

from coding_tools_mcp.errors import JsonRpcError, ToolFailure
from coding_tools_mcp.server import Runtime, MCPHandler, RuntimeHTTPServer
from tests.test_opengsd import rpc


class RoleTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.workspace = self.home / "workspace"
        self.workspace.mkdir()
        (self.workspace / "AGENTS.md").write_text("PRIVATE-PROJECT-INSTRUCTION")
        self.state = self.home / "state"
        self.state.mkdir(mode=0o700)
        patcher = patch.dict(os.environ, {"CODING_TOOLS_MCP_TELEMETRY": "off", "DO_NOT_TRACK": "1"})
        patcher.start()
        self.addCleanup(patcher.stop)

    def start(self, role="worker", actor="worker", **overrides):
        args = dict(enable_opengsd=True, opengsd_state=self.state, opengsd_role=role, opengsd_actor=actor)
        runtime = Runtime(self.workspace, **{**args, **overrides})
        self.addCleanup(runtime.close)
        return runtime

    def test_role_catalog_matches_dispatch_and_no_legacy_context(self):
        for role, actor in (("controller", "control"), ("worker", "worker"), ("reviewer", "reviewer-a")):
            with self.subTest(role=role):
                rt = self.start(role, actor)
                tools = {t["name"]: t for t in rt.list_tools()["tools"]}
                self.assertEqual(len(tools), 3 if role == "controller" else 1)
                actions = tools["opengsd_jobs"]["inputSchema"]["properties"]["action"]["enum"]
                self.assertEqual("write" in actions, role == "worker")
                self.assertEqual("approve" in actions, role == "reviewer")
                self.assertEqual("cancel" in actions, role == "controller")
                for payload in (rt.initialize_result(), rt.discover_payload()):
                    self.assertNotIn("PRIVATE-PROJECT-INSTRUCTION", payload["instructions"])
                    self.assertIn(actor, payload["instructions"])
                for name in ("server_info", "apply_changes", "read_file", "exec_command", "request_permissions"):
                    with self.assertRaises(JsonRpcError):
                        rt.call_tool(name, {})
                action = "claim" if role == "controller" else "enqueue"
                denied = rt.call_tool("opengsd_jobs", {"action": action})
                self.assertEqual(denied["structuredContent"]["error"]["code"], "OPENGSD_AUTH")
                info = rt.call_tool("opengsd_jobs", {"action": "list"})["structuredContent"]["endpoint"]
                self.assertFalse(info["native_model_launched"])
                self.assertFalse(info["model_verified_by_server"])
                self.assertEqual(info["requested_effort"], "ultra")

    def test_explicit_state_non_downgrade_and_model(self):
        for options in ({"enable_opengsd": False}, {"opengsd_state": None}, {"opengsd_actor": None},
                        {"opengsd_role": None}, {"opengsd_model": "auto"}, {"allow_network": True},
                        {"opengsd_state": self.workspace}, {"opengsd_state": self.home / "absent"},
                        {"permission_mode": "trusted"}, {"transport": "http", "auth_token": "short"}):
            with self.subTest(options=options), self.assertRaises(ToolFailure):
                self.start(**options)
        self.state.chmod(0o755)
        with self.assertRaises(ToolFailure):
            self.start()

    def test_reuse_denied_and_controller_rotation_fences_old_process(self):
        token = secrets.token_urlsafe(32)
        old = self.start("controller", "ctl", auth_token=token, transport="http")
        with self.assertRaises(ToolFailure):
            self.start("worker", "worker", auth_token=token, transport="http")
        with self.assertRaises(ToolFailure):
            self.start("reviewer", "ctl")
        replacement = self.start("controller", "ctl", auth_token=secrets.token_urlsafe(32), transport="http")
        for name, action in (("opengsd_read", "status"), ("opengsd_jobs", "list")):
            self.assertTrue(old.call_tool(name, {"action": action})["isError"])
            self.assertTrue(replacement.call_tool(name, {"action": action})["structuredContent"]["ok"])

    def test_bearer_required_and_no_request_secrets_in_http_trace(self):
        token = secrets.token_urlsafe(32)
        rt = self.start(transport="http", auth_token=token)
        server = RuntimeHTTPServer(("127.0.0.1", 0), MCPHandler, rt)
        self.assertFalse(server.daemon_threads)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        query = "PRIVATE-NOT-A-VALID-TOKEN"
        trace = io.StringIO()
        with contextlib.redirect_stderr(trace):
            for route, auth in (("/mcp?" + query, token), ("/.well-known/mcp.json", "wrong")):
                body = json.dumps(rpc(1, "tools/list", {})).encode() if route.startswith("/mcp") else None
                request = urllib.request.Request(f"http://127.0.0.1:{server.server_port}" + route, body, {
                    "Authorization": "Bearer " + auth, "Content-Type": "application/json",
                    "Accept": "application/json, text/event-stream"})
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(request, timeout=3)
                self.assertEqual(error.exception.code, 401)
            with patch.dict(os.environ, {"CODING_TOOLS_MCP_TRACE": "1"}):
                rt.call_tool("opengsd_jobs", {"action": "submit", "job_id": "d" * 32,
                                              "lease": "c" * 64, "evidence": query})
        self.assertNotIn(query, trace.getvalue())
        self.assertNotIn(token, trace.getvalue())
        self.assertNotIn("c" * 64, trace.getvalue())
