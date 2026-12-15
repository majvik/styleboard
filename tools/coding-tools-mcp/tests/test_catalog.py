"""Controller-level native MCP coverage; real pinned companion, no test model."""
import tempfile
import unittest
from collections import Counter
from pathlib import Path

from coding_tools_mcp.protocol import dispatch_rpc
from coding_tools_mcp.server import Runtime
from tests.test_opengsd import rpc


class CatalogTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name)
        self.root, self.state = home / "project", home / "state"
        self.root.mkdir()
        self.state.mkdir(mode=0o700)
        self.control = self.make("controller")

    def make(self, role):
        rt = Runtime(self.root, enable_opengsd=True, opengsd_role=role, opengsd_actor=role,
                     opengsd_state=self.state)
        self.addCleanup(rt.close)
        return rt

    def wire(self, method, **args):
        reply = dispatch_rpc(self.control, rpc(1, method, args))
        self.assertIn("result", reply, reply.get("error"))
        return reply["result"]

    def read(self, action, **args):
        return self.control.call_tool("opengsd_read", {"action": action, **args})["structuredContent"]

    def test_native_mcp_catalog_and_portable_tool_roundtrip(self):
        self.assertIn("prompts", self.control.initialize_result()["capabilities"])
        self.assertIn("resources", self.control.discover_payload()["capabilities"])
        prompts = self.wire("prompts/list")["prompts"]
        self.assertEqual(len(prompts), 72)
        resources, params = [], {}
        for page in range(10):
            data = self.wire("resources/list", **params)
            resources.extend(row["uri"] for row in data["resources"])
            if not data.get("nextCursor"):
                break
            params = {"cursor": data["nextCursor"]}
        self.assertEqual(len(set(resources)), 380)
        self.assertEqual(Counter(uri.split("/")[2] for uri in resources),
                         {"commands": 72, "references": 120, "workflows": 188})
        self.assertEqual(prompts, self.read("catalog")["result"]["prompts"])
        for name in ("debug", "execute-phase", "map-codebase"):
            prompt = self.wire("prompts/get", name=name)
            self.assertTrue(prompt["messages"][0]["content"]["text"])
            self.assertEqual(prompt, self.read("prompt", name=name)["result"])
        for prefix in ("references", "commands", "workflows"):
            uri = next(v for v in resources if v.startswith("gsd://" + prefix + "/"))
            doc = self.wire("resources/read", uri=uri)
            self.assertTrue(doc["contents"][0]["text"])
            self.assertEqual(doc, self.read("resource", uri=uri)["result"])
        self.assertFalse((self.root / ".planning").exists())

    def test_worker_stays_scoped_and_artifact_read_is_indexed(self):
        for role in ("worker", "reviewer"):
            rt = self.make(role)
            self.assertNotIn("prompts", rt.initialize_result()["capabilities"])
            self.assertEqual(dispatch_rpc(rt, rpc(1, "prompts/list", {}))["error"]["code"], -32601)
        state = self.root / ".planning"
        state.mkdir()
        (state / "PROJECT.md").write_text("# Test project")
        (state / "config.json").write_text("{}")
        self.assertEqual(list(self.read("artifacts")["result"]["artifacts"]), [".planning/PROJECT.md"])
        self.assertEqual(self.read("artifact", artifact=".planning/PROJECT.md")["result"]["content"], "# Test project")
        self.assertFalse(self.read("artifact", artifact=".planning/config.json")["ok"])
        self.assertFalse(self.read("resource", uri="file:///not-a-doc")["ok"])
        self.assertFalse(self.read("prompt", name="not-a-command")["ok"])
