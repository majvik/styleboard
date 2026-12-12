"""Opt-in contract replay: real Core, simulated Desktop gateway, upstream offline tunnel fixture.

Not a test of the native UI or Cloudflare. DESKTOP_REFERENCE points at an isolated checkout of
coding-tools-mcp/desktop, 16e4b0d061b39adb6c7431d1b917e75ef064b225. DESKTOP_CORE_COMMAND_JSON
is the same one-element absolute executable array used by the official manager's acceptance test.
"""
import contextlib
import hashlib
import hmac
import http.client
import http.server
import json
import os
from pathlib import Path
import runpy
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[1]
INSTALLER = runpy.run_path(str(ROOT / "scripts" / "compat.py"))
API = INSTALLER["API"]
STUB_SHA = "795b8f98e8f7630e2f67341a404cb1deb055860bb484ef33cbc07a9dfbf39ba1"
ADDRESS = "127.0.0.1"


def post(port, path, body, bearer=None):
    headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
               "MCP-Protocol-Version": "2025-11-25"}
    if bearer:
        headers["Authorization"] = "Bearer " + bearer
    with contextlib.closing(http.client.HTTPConnection(ADDRESS, port, timeout=10)) as conn:
        conn.request("POST", path, body, headers)
        res = conn.getresponse()
        return res.status, res.read()


def fake_gateway(private_port, client_key, core_key):
    # Test fixture only. Fixed loopback destination and fixed /mcp path.
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            parsed = urlsplit(self.path)
            keys = parse_qs(parsed.query).get("token", [])
            if parsed.path != "/mcp" or len(keys) != 1 or not hmac.compare_digest(keys[0], client_key):
                self.send_error(401)
                return
            size = int(self.headers.get("content-length", "0"))
            if not 0 < size < 32768:
                self.send_error(400)
                return
            code, data = post(private_port, "/mcp", self.rfile.read(size), core_key)
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(data)
    return http.server.HTTPServer((ADDRESS, 0), Handler)


@unittest.skipUnless(os.environ.get("DESKTOP_REFERENCE") and os.environ.get("DESKTOP_CORE_COMMAND_JSON"),
                     "requires selected external Core and official Desktop offline fixture")
class DesktopContract(unittest.TestCase):
    def test_selected_core_local_gateway_and_offline_quick_tunnel(self):
        path = Path(os.environ["DESKTOP_REFERENCE"]) / "crates/desktop-manager/tests/fixtures/mock_cloudflared.py"
        stub = path.read_bytes()
        self.assertEqual(hashlib.sha256(stub).hexdigest(), STUB_SHA)
        command = json.loads(os.environ["DESKTOP_CORE_COMMAND_JSON"])
        self.assertTrue(len(command) == 1 and Path(command[0]).is_absolute())
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name).resolve()
        project = API["private"](home / "Selected workspace (MCP)")
        nested = API["private"](project / ".astra-worktree-f16c8c0b")
        (project / "hello.txt").write_text("selected root\n")
        (nested / "hello.txt").write_text("other root\n")
        (home / "mock_cloudflared.py").write_bytes(stub)
        (home / "scenario.json").write_text("{}")
        (home / "cloudflared.json").write_text("{}")
        private_port = API["ports"](0)["controller"]
        env = API["environment"](home)
        key = secrets.token_hex(32)
        private_key = secrets.token_hex(32)
        events = API["private"](home / "events")
        client, manager = API["Client"], env.copy()
        manager.update(CODING_TOOLS_MCP_AUTH_MODE="bearer", CODING_TOOLS_MCP_AUTH_TOKEN=private_key,
                       CODING_TOOLS_MCP_EVENT_LOG_DIR=str(events))
        argv = command + ["--workspace", str(project), "--host", ADDRESS, "--port", str(private_port),
                          "--permission-mode", "safe"]
        start = time.monotonic()
        with tempfile.TemporaryFile(dir=home) as log:
            core = subprocess.Popen(argv, cwd=project, env=manager, stdout=log, stderr=log)
            try:
                local = client(core, private_port, "controller", private_key)
                while True:
                    self.assertLess(time.monotonic() - start, 20)
                    try:
                        local.request("tools/list", {}, auth="")
                        break
                    except ConnectionRefusedError:
                        time.sleep(.1)
                local.request("tools/list", {}, auth=key)
                with fake_gateway(private_port, key, private_key) as gateway:
                    thread = threading.Thread(target=gateway.serve_forever, daemon=True)
                    thread.start()
                    exposed = gateway.server_port
                    try:
                        origin = f"http://{ADDRESS}:{exposed}"
                        args = [sys.executable, "-I", str(home / "mock_cloudflared.py"), "tunnel",
                                "--no-autoupdate", "--config", str(home / "cloudflared.json"), "--url", origin]
                        mock = subprocess.Popen(args, cwd=home, env=env, stdout=subprocess.PIPE,
                                                stderr=subprocess.STDOUT, text=True)
                        try:
                            self.assertEqual(mock.stdout.readline().strip(), "https://offline-fixture.trycloudflare.com")
                            self.assertEqual(mock.stdout.readline().strip(), "Registered tunnel connection")
                            calls = json.loads((home / "calls.jsonl").read_text())
                            self.assertEqual(calls["arguments"][-2:], ["--url", origin])
                            self.assertIsNone(calls["token"])
                            self.assertEqual(post(exposed, "/mcp", b"{}")[0], 401)
                            self.assertEqual(post(exposed, "/mcp?token=wrong", b"{}")[0], 401)

                            def rpc(method, **params):
                                body = json.dumps(dict(id=1, jsonrpc="2.0", method=method, params=params)).encode()
                                status, raw = post(exposed, "/mcp?token=" + key, body)
                                self.assertEqual(status, 200)
                                self.assertFalse(any(k.encode() in raw for k in (private_key, key)))
                                return json.loads(raw)["result"]

                            rpc("initialize", protocolVersion="2025-11-25", capabilities={},
                                clientInfo={"name": "offline-gateway", "version": "1"})
                            INSTALLER["check_catalog"](rpc("tools/list")["tools"])
                            result = rpc("tools/call", name="read_file", arguments={"path": "hello.txt"})
                            self.assertIn("selected root", json.dumps(result))
                            result = rpc("tools/call", name="opengsd_read", arguments={"action": "status"})
                            self.assertEqual(result["structuredContent"]["backend"]["version"], "1.24.0")
                            self.assertEqual(len(rpc("prompts/list")["prompts"]), 72)
                        finally:
                            mock.terminate()
                            mock.communicate(timeout=6)
                    finally:
                        gateway.shutdown()
                        thread.join(3)
                # Disconnecting the simulated tunnel must leave local Core usable.
                local.request("initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                                             "clientInfo": {"name": "local-check", "version": "1"}})
                self.assertEqual(local.call("opengsd_read", "status")["backend"]["version"], "1.24.0")
                self.assertTrue((events / "journal.lock").is_file())
                journal = (events / "events.jsonl").read_bytes()
                self.assertIn(b"read_file", journal)
                self.assertNotIn(b"selected root", journal)
            finally:
                core.terminate()
                core.wait(timeout=8)
            log.seek(0)
            output = log.read() + journal
            self.assertFalse(any(k.encode() in output for k in (private_key, key)))
        for port in (private_port, exposed):
            with socket.socket() as sock:
                self.assertNotEqual(sock.connect_ex((ADDRESS, port)), 0)
        self.assertFalse((project / ".planning").exists())
        self.assertFalse((nested / ".planning").exists())
