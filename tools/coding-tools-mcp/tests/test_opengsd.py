"""Wire/transaction tests against the installed, pinned OpenGSD companion."""
from __future__ import annotations

import contextlib
import io
import json
import os
import secrets
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

from coding_tools_mcp.errors import ToolFailure
from coding_tools_mcp.server import MCPHandler, Runtime, RuntimeHTTPServer

PLAN = """---
phase: 01-prepare-fixture
plan: "01"
type: execute
wave: 1
depends_on: []
files_modified: []
autonomous: true
requirements: []
must_haves:
  truths: ["The independent fixture verifies the planning boundary"]
  artifacts: []
  key_links: []
---

<objective>Test planning without application writes.</objective>

<tasks>
<task type="auto">
  <name>Verify isolated synthetic fixture</name>
  <files>fixture.txt</files>
  <action>Check unchanged synthetic source bytes independently.</action>
  <verify>Read the deterministic fixture and check its digest.</verify>
  <done>Report the digest and make no source changes.</done>
</task>
</tasks>
"""
SUMMARY = """---
phase: 01-prepare-fixture
plan: "01"
subsystem: test
tags: [fixture]
---

# Summary

Checked the synthetic fixture; recorded evidence separately.
"""
VERIFICATION = """---
phase: 01-prepare-fixture
status: passed
score: 1/1
---

# Verification

The synthetic source marker stayed byte-for-byte unchanged.
"""


def rpc(id, method, params):
    return {"jsonrpc": "2.0", "id": id, "method": method, "params": params}


def tool(id, name, args):
    return rpc(id, "tools/call", {"name": name, "arguments": args})


def init(id=1):
    return rpc(id, "initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                "clientInfo": {"name": "opengsd-synthetic-fixture", "version": "1"}})


class OpenGSDTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.workspace = Path(self.tmp.name) / "workspace"
        self.workspace.mkdir()
        self.addCleanup(patch.stopall)
        patch.dict(os.environ, {"CODING_TOOLS_MCP_TELEMETRY": "off", "DO_NOT_TRACK": "1", "CI": "true"}).start()

    def build(self, **kwargs):
        runtime = Runtime(self.workspace, enable_opengsd=True, **kwargs)
        self.addCleanup(runtime.close)
        return runtime

    def test_default_catalog_inherited_and_opt_in_policy(self):
        runtime = Runtime(self.workspace)
        self.addCleanup(runtime.close)
        self.assertEqual(len(runtime.exposed_tool_names()), 18)
        self.assertNotIn("opengsd_read", runtime.exposed_tool_names())
        with self.assertRaisesRegex(ToolFailure, "authentication"):
            Runtime(self.workspace, enable_opengsd=True, transport="http")
        with self.assertRaisesRegex(ToolFailure, "safe"):
            Runtime(self.workspace, enable_opengsd=True, permission_mode="trusted")
        with self.assertRaisesRegex(ToolFailure, "outside"):
            Runtime(Path.cwd(), enable_opengsd=True)

    def test_stdio_real_companion_health_resources_and_no_implicit_init(self):
        req = [init(), rpc(2, "tools/list", {}), tool(3, "opengsd_read", {"action": "status"}),
               tool(4, "opengsd_read", {"action": "workflow", "workflow": "execute-phase", "arguments": "01"}),
               tool(5, "opengsd_read", {"action": "workflow", "workflow": "verify-work", "arguments": "01"}),
               tool(6, "opengsd_read", {"action": "status", "path": "../outside"})]
        result = subprocess.run([sys.executable, "-m", "coding_tools_mcp", "--opengsd",
                                 "--stdio", "--workspace", str(self.workspace)],
                                input="".join(json.dumps(x) + "\n" for x in req),
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, text=True, check=True)
        rows = {x["id"]: x for line in result.stdout.splitlines() for x in [json.loads(line)]}
        names = {x["name"]: x["annotations"] for x in rows[2]["result"]["tools"]}
        self.assertEqual(len(names), 20)
        self.assertTrue(names["opengsd_read"]["readOnlyHint"])
        self.assertFalse(names["opengsd_write"]["readOnlyHint"])
        status = rows[3]["result"]["structuredContent"]
        self.assertEqual(status["backend"]["version"], "1.24.0")
        self.assertFalse(status["native_model_launched"])
        self.assertFalse(status["result"]["planning_initialized"])
        for num, workflow in ((4,"execute-phase"), (5,"verify-work")):
            content = rows[num]["result"]["structuredContent"]["result"]["source"]["contents"][0]
            self.assertEqual(content["uri"], f"gsd://workflows/{workflow}.md")
            self.assertGreater(len(content["text"]), 1000)
        self.assertIn("error", rows[6])
        self.assertFalse((self.workspace / ".planning").exists())

    def test_http_requires_bearer_before_catalog_or_planning(self):
        token = secrets.token_urlsafe(32)
        srv = RuntimeHTTPServer(("127.0.0.1", 0), MCPHandler, self.build(transport="http", auth_token=token))
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        self.addCleanup(th.join, 3)
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)

        def req(body, auth):
            h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                 "MCP-Protocol-Version": "2025-11-25"}
            if auth:
                h["Authorization"] = "Bearer " + token
            url = f"http://127.0.0.1:{srv.server_port}/mcp"
            with urllib.request.urlopen(urllib.request.Request(url, json.dumps(body).encode(), h), timeout=5) as res:
                data = res.read().decode()
                if "event-stream" in res.headers.get("Content-Type",""):
                    data = next(line[6:] for line in data.splitlines() if line.startswith("data: "))
                self.assertNotIn(token, data)
                return json.loads(data)
        with self.assertRaises(urllib.error.HTTPError) as err:
            req(rpc(1, "tools/list", {}), False)
        self.assertEqual(err.exception.code, 401)
        req(init(), True)
        self.assertIn("opengsd_write", [x["name"] for x in req(rpc(2, "tools/list", {}), True)["result"]["tools"]])
        self.assertEqual(req(tool(3, "opengsd_read", {"action": "status"}), True)
                         ["result"]["structuredContent"]["backend"]["version"],"1.24.0")
        self.assertFalse((self.workspace / ".planning").exists())

    def test_pinned_backend_real_project_to_verified_phase_and_archive(self):
        runtime = self.build()
        marker = self.workspace / "fixture.txt"
        marker.write_text("UNRELATED SYNTHETIC BYTES\n")
        def invoke(mode, action, **args):
            return runtime.call_tool("opengsd_" + mode, {"action": action, **args})["structuredContent"]
        def write(action, prior, **k):
            result = invoke("write", action, revision=prior["revision"], dry_run=False, **k)
            self.assertTrue(result["ok"], result)
            return result
        empty = invoke("read", "status")
        prep = invoke("write", "initialize", revision=empty["revision"], name="Synthetic Project", goal="Verify scoped planning.")
        self.assertTrue(prep["dry_run"])
        self.assertFalse((self.workspace / ".planning").exists())
        created = write("initialize", empty, name="Synthetic Project", goal="Verify scoped planning.")
        self.assertTrue(created["result"]["planning_initialized"])
        stale = invoke("write", "add_phase", revision=empty["revision"], name="Do Not Write", dry_run=False)
        self.assertEqual(stale["error"]["code"], "OPENGSD_CONFLICT")
        added = write("add_phase", created, name="Prepare Fixture")
        premature = invoke("write", "complete_phase", revision=added["revision"], phase="01", confirm="01", dry_run=False)
        self.assertEqual(premature["error"]["code"], "OPENGSD_GATE")
        malformed = invoke("write","put_plan",phase="01",plan=1,content="Not a plan",revision=added["revision"],dry_run=False)
        self.assertEqual(malformed["error"]["code"],"OPENGSD_PLAN")
        approved = write("put_plan",added,phase="01",plan=1,content=PLAN)
        summarized = write("put_summary",approved,phase="01",plan=1,content=SUMMARY)
        verified = write("put_verification",summarized,phase="01",content=VERIFICATION)
        gate = invoke("read","phase",phase="01")["result"]
        self.assertTrue(gate["ready_for_phase_close"], gate)
        done = write("complete_phase",verified,phase="01",confirm="01")
        preflight=invoke("read","milestone_preview",version="v1.0")
        self.assertTrue(preflight["result"]["ready"], preflight)
        refused = invoke("write","archive_milestone",version="v1.0",confirm="v2.0",revision=done["revision"],dry_run=False)
        self.assertEqual(refused["error"]["code"],"OPENGSD_GATE")
        archive = write("archive_milestone",done,version="v1.0",confirm="v1.0")
        self.assertTrue(archive["applied"])
        self.assertTrue((self.workspace / ".planning/MILESTONES.md").is_file())
        self.assertTrue(any((self.workspace / ".planning/milestones").rglob("*SUMMARY.md")))
        self.assertEqual(marker.read_text(), "UNRELATED SYNTHETIC BYTES\n")
        self.assertFalse((self.workspace/".git").exists())

    def test_linked_planning_refused_and_local_trace_excludes_private_text(self):
        runtime = self.build()
        destination = self.workspace.parent / "outside"
        destination.mkdir()
        (self.workspace / ".planning").symlink_to(destination, target_is_directory=True)
        result = runtime.call_tool("opengsd_read", {"action":"status"})["structuredContent"]
        self.assertEqual(result["error"]["code"], "OPENGSD_SCOPE")
        self.assertFalse(list(destination.iterdir()))
        (self.workspace / ".planning").unlink()
        status = runtime.call_tool("opengsd_read", {"action":"status"})["structuredContent"]
        private="SYNTHETIC_PRIVATE_VALUE_DO_NOT_RECORD"
        trace=io.StringIO()
        with patch.dict(os.environ, {"CODING_TOOLS_MCP_TRACE":"1"}), contextlib.redirect_stderr(trace):
            new = runtime.call_tool("opengsd_write", {"action":"initialize","name":"Synthetic","goal":private,
                                     "revision":status["revision"],"dry_run":False})["structuredContent"]
        self.assertTrue(new["ok"])
        self.assertNotIn(private, trace.getvalue())
        self.assertEqual(json.loads(trace.getvalue().splitlines()[-1])["args"], {"action": "initialize"})
