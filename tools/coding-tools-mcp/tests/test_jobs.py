"""Synthetic job tests with real Coding Tools writes; workflow e2e runs separately."""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from coding_tools_mcp import jobs, opengsd
from coding_tools_mcp.jobs import JobError, JobStore
from coding_tools_mcp.server import Runtime


def sha(data):
    return hashlib.sha256(data).hexdigest()


class JobTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root, self.state = Path(tmp.name) / "fixture", Path(tmp.name) / "private"
        self.root.mkdir()
        (self.root / ".planning").mkdir()
        self.plan = ".planning/PLAN.md"
        (self.root / self.plan).write_text("Synthetic plan", encoding="utf-8")
        self.paths = ["src/example.json"]
        self.rt = Runtime(self.root)
        self.addCleanup(self.rt.close)
        self.c = self.store("controller", "owner")
        self.w = self.store("worker", "author")
        self.a = self.store("reviewer", "alpha")
        self.b = self.store("reviewer", "beta")
        # No model or official companion is impersonated: this stub supplies
        # only the deterministic plan fixture for the state machine under test.
        resolver = patch("coding_tools_mcp.workflow.resolve_task", side_effect=self.resolve)
        resolver.start()
        self.addCleanup(resolver.stop)

    def store(self, role, actor, **kwargs):
        return JobStore(self.root, self.state, role, actor, runtime=self.rt, **kwargs)

    def resolve(self, root, phase, plan, task, **kwargs):
        doc = (root / self.plan).read_bytes()
        return dict(path=self.plan, digest=sha(doc + task.encode()), plan_sha256=sha(doc),
                    allowed_paths=self.paths, revision=self.revision(), text=doc.decode(),
                    execute_prompt="Synthetic worker", verify_prompt="Synthetic reviewer")

    def revision(self):
        return opengsd.revision(opengsd.snapshot(self.root))

    def enqueue(self, **kwargs):
        data = dict(phase="01", plan="01", task="1", worker="author", reviewers=["alpha", "beta"],
                    revision=self.revision())
        self.job = self.c.run("enqueue", **{**data, **kwargs})
        self.key = {"job_id": self.job["job_id"]}
        return self.key

    def claim(self, role):
        grant = role.run("claim", **self.key)
        return {**self.key, "lease": grant["lease"]}

    def write(self, ticket, content='{"ok":true}\n', path=None):
        path = path or self.paths[0]
        read = self.w.run("read", **ticket, path=path)
        return self.w.run("write", **ticket, path=path, revision=read["revision"], content=content)

    def submit(self, content='{"ok":true}\n'):
        ticket = self.claim(self.w)
        self.write(ticket, content)
        self.w.run("submit", **ticket, evidence="Wrote expected fixture.")
        return ticket

    def approve(self, role):
        ticket = self.claim(role)
        for path in self.paths:
            role.run("read", **ticket, path=path)
        return role.run("approve", **ticket, evidence=role.actor + " verified fixture.")

    def proof(self):
        return self.c.attest(self.job["phase"], self.job["plan"], self.job["task"], self.job["digest"])

    def test_scoped_write_resume_and_two_independent_reviews(self):
        self.enqueue()
        ticket = self.claim(self.w)
        self.assertNotIn(ticket["lease"], json.dumps(self.c.run("status", **self.key)))
        self.assertNotIn(ticket["lease"].encode(), self.c.db.read_bytes())
        with self.assertRaises(JobError):
            self.w.run("claim", **self.key)
        with self.assertRaises(JobError):
            self.w.run("write", **ticket, path=self.paths[0], revision="missing", content="{}")
        self.write(ticket)
        self.w = self.store("worker", "author")
        response = self.w.run("submit", **ticket, evidence="Wrote expected shape.")
        self.assertEqual(response["state"], "reviewing")
        self.assertEqual(response["machine_checks"][self.paths[0]]["check"], "json")
        self.assertFalse(response["native_model_launched"])
        self.assertEqual(response["provider"], "external_host")
        self.assertEqual(response["evidence_source"], "agent_report")
        with self.assertRaises(JobError):
            self.w.run("read", **ticket, path=self.paths[0])
        self.assertEqual(self.approve(self.a)["state"], "reviewing")
        with self.assertRaises(JobError):
            self.proof()
        with self.assertRaises(JobError):
            self.claim(self.a)
        self.assertNotIn("alpha verified", json.dumps(self.b.run("status", **self.key)))
        peer = self.claim(self.b)
        with self.assertRaises(JobError):
            self.b.run("approve", **peer, evidence="Made no observations.")
        self.b.run("read", **peer, path=self.paths[0])
        with self.assertRaises(JobError):
            self.b.run("approve", **peer, evidence="alpha verified fixture.")
        self.b.run("approve", **peer, evidence="beta checked immutable bytes.")
        self.assertEqual(self.proof()["state"], "accepted")
        self.assertEqual(self.c.seal(b"report"), self.store("controller", "owner").seal(b"report"))
        with self.assertRaises(JobError):
            self.b.seal(b"report")
        (self.root / self.paths[0]).write_text("{}")
        with self.assertRaises(JobError):
            self.proof()

    def test_disjoint_principals_roles_workspace_and_rotation(self):
        with self.assertRaises(JobError):
            self.store("worker", "alpha")
        with self.assertRaises(JobError):
            self.store("worker", "author", model="gpt-6.2-astra")
        with self.assertRaises(JobError):
            self.store("worker", "other", effort="low")
        with self.assertRaises(JobError):
            self.store("controller", "other")
        other = self.root / "other"
        other.mkdir()
        with self.assertRaises(JobError):
            JobStore(other, self.state, "worker", "author")
        with self.assertRaises(JobError):
            JobStore(self.root, other, "worker", "author")
        old, fresh = sha(b"credential one"), sha(b"credential two")
        prior = self.store("worker", "author", token_hash=old)
        self.store("worker", "author", token_hash=fresh)
        with self.assertRaises(JobError):
            prior.ensure_current()
        with self.assertRaises(JobError):
            self.store("reviewer", "gamma", token_hash=old)
        # A failed bind is atomic, so a failed role registration cannot poison a valid one.
        self.store("worker", "gamma", token_hash=sha(b"credential three"))

    def test_immutable_scope_and_optimistic_revisions(self):
        with self.assertRaises(JobError):
            self.enqueue(reviewers=["alpha", "author"])
        with self.assertRaises(JobError):
            self.enqueue(digest="0" * 64)
        with self.assertRaises(JobError):
            self.enqueue(revision="0" * 64)
        self.enqueue()
        ticket = self.claim(self.w)
        with self.assertRaises(JobError):
            self.w.run("read", **ticket, path="src/other.json")
        with self.assertRaises(JobError):
            self.w.run("read", **ticket, path=self.paths[0], model="gpt-6.2-astra")
        with self.assertRaises(JobError):
            self.w.run("submit", **ticket, evidence="Nothing changed.")
        with self.assertRaises(JobError):
            self.w.run("submit", **ticket, evidence=ticket["lease"])
        with self.assertRaises(JobError):
            self.write(ticket, ticket["lease"])
        self.write(ticket)
        with self.assertRaises(JobError):
            self.w.run("write", **ticket, path=self.paths[0], revision="missing", content="{}")
        (self.root / self.paths[0]).write_text('{"local_change":true}')
        with self.assertRaises(JobError):
            self.write(ticket)
        self.assertEqual((self.root / self.paths[0]).read_text(), '{"local_change":true}')
        (self.root / ".planning" / "STATE.md").write_text("Planning revision changed")
        with self.assertRaises(JobError):
            self.w.run("submit", **ticket, evidence="Out of date.")
        self.c.run("cancel", **self.key, reason="Review new plan.")
        with self.assertRaises(JobError):
            self.w.run("read", **ticket, path=self.paths[0])
        next_job = self.c.run("requeue", **self.key, revision=self.revision())
        self.assertNotEqual(next_job["job_id"], ticket["job_id"])
        self.assertFalse(next_job["resume"])
        with self.assertRaises(JobError):
            self.c.run("requeue", **self.key, revision=self.revision())

    def test_concurrent_claim_and_durable_expiry(self):
        self.enqueue(timeout_seconds=5)
        def compete(_):
            try:
                return self.claim(self.w)
            except JobError:
                return None
        with ThreadPoolExecutor(max_workers=4) as pool:
            winners = [ticket for ticket in pool.map(compete, range(4)) if ticket]
        self.assertEqual(len(winners), 1)
        ticket = winners[0]
        self.write(ticket)
        with patch.object(time, "time", return_value=self.job["deadline"]):
            with self.assertRaises(JobError):
                self.w.run("submit", **ticket, evidence="Late report")
        self.assertEqual(self.c.run("status", **self.key)["state"], "expired")
        resumed = self.c.run("requeue", **self.key, revision=self.revision())
        self.assertTrue(resumed["resume"])
        self.key = {"job_id": resumed["job_id"]}
        new = self.claim(self.w)
        self.w.run("read", **new, path=self.paths[0])
        self.w.run("submit", **new, evidence="Resumed and read prior successful edit.")
        self.assertEqual(self.approve(self.a)["state"], "reviewing")
        self.assertEqual(self.approve(self.b)["state"], "accepted")

    def test_reject_cancel_fail_and_nonassigned_actors(self):
        self.enqueue()
        self.submit()
        with self.assertRaises(JobError):
            self.claim(self.store("reviewer", "unassigned"))
        first, second = self.claim(self.a), self.claim(self.b)
        with self.assertRaises(JobError):
            self.a.run("read", **second, path=self.paths[0])
        with self.assertRaises(JobError):
            self.a.run("write", **first, path=self.paths[0], revision="missing", content="{}")
        self.a.run("reject", **first, evidence="Missing a requirement.")
        with self.assertRaises(JobError):
            self.b.run("read", **second, path=self.paths[0])
        with self.assertRaises(JobError):
            self.proof()
        self.key = {"job_id": self.c.run("requeue", **self.key, revision=self.revision())["job_id"]}
        second = self.claim(self.w)
        failed = self.w.run("fail", **second, evidence="Missing prerequisites.")
        self.assertEqual(failed["state"], "failed")
        self.assertFalse(failed["resume"])

    def test_static_checks_and_lineage(self):
        self.enqueue()
        ticket = self.claim(self.w)
        self.write(ticket, '{"ok": NaN}')
        with self.assertRaises(JobError):
            self.w.run("submit", **ticket, evidence="Invalid JSON.")
        self.write(ticket, '{"ok": 1}')
        self.w.run("submit", **ticket, evidence="First change.")
        self.approve(self.a)
        self.approve(self.b)
        earlier = self.proof()
        self.enqueue(task="2")
        self.submit('{"ok":2}')
        self.approve(self.a)
        self.approve(self.b)
        proof = self.c.attest("01", "01", "1", earlier["digest"])
        self.assertEqual(proof["successors"], [self.job["job_id"]])
        self.assertNotEqual(proof["files"], proof["current_files"])
        self.c.run("requeue", **self.key, revision=self.revision())
        with self.assertRaises(JobError):
            self.proof()
        with self.assertRaises(JobError):
            self.c.attest("01", "01", "1", earlier["digest"])

    def test_python_parser_never_runs_the_module(self):
        self.paths = ["src/example.py"]
        self.enqueue()
        ticket = self.claim(self.w)
        self.write(ticket, "def unfinished(:")
        with self.assertRaises(JobError):
            self.w.run("submit", **ticket, evidence="Invalid syntax.")
        self.write(ticket, "raise RuntimeError('must never execute')\n")
        result = self.w.run("submit", **ticket, evidence="Parser only.")
        self.assertEqual(result["machine_checks"][self.paths[0]]["check"], "python-ast")

    def test_normalized_casefolded_paths_and_links(self):
        for paths in ([".env"], ["src/.hidden"], ["src/Example.ts", "src/example.ts"], ["src/secret.json"],
                      ["src/a", "src/a/b"], ["tools/coding-tools-mcp/source.py"]):
            with self.subTest(paths=paths), self.assertRaises(JobError):
                jobs._paths(paths)
        self.enqueue()
        self.paths = ["Src/Example.json"]
        with self.assertRaises(JobError):
            self.enqueue(task="2")
        d = self.root / "docs"
        d.mkdir()
        path = d / "fixture.txt"
        path.write_text("Synthetic text")
        (d / "linked.txt").symlink_to(path)
        with self.assertRaises(JobError):
            jobs._read(self.root, "docs/linked.txt")
        os.link(path, d / "copy.txt")
        with self.assertRaises(JobError):
            jobs._read(self.root, "docs/fixture.txt")


    def test_node_parsers_typescript_and_javascript_without_execution(self):
        for suffix, valid, check in (
            (".js", "export const x = 1;", "node-js"),
            (".mjs", "throw Error('must never run');", "node-js"),
            (".cjs", "module.exports = 1;", "node-js"),
            (".ts", "export const x: number = 1;", "node-ts"),
            (".mts", "export const x: number = 1; throw Error('do not run');", "node-ts"),
            (".cts", "const value: number = 42; module.exports = value;", "node-ts"),
        ):
            with self.subTest(suffix=suffix):
                path = "source" + suffix
                file = self.root / path
                file.write_bytes(valid.encode())
                self.assertEqual(jobs._verify(self.root, {path: sha(valid.encode())})[path]["check"], check)
                file.write_bytes(b"const x = ;")
                with self.assertRaises(JobError):
                    jobs._verify(self.root, {path: sha(file.read_bytes())})
        with patch.object(jobs.shutil, "which", return_value=None), self.assertRaises(JobError):
            jobs._node_check(self.root, ".ts", b"const x: number = 1;")

    def test_unsupported_syntax_does_not_claim_a_parser(self):
        for path in ("App.tsx", "App.jsx", "styles.css", "types.d.ts"):
            file = self.root / path
            file.write_bytes(b"Text only")
            check = jobs._verify(self.root, {path: sha(file.read_bytes())})[path]
            self.assertEqual(check["check"], "utf8")
            self.assertFalse(check["syntax_checked"])
