"""Independent acceptance: pinned Core, actual role runtimes, private SQLite, no LLM or network."""
from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from coding_tools_mcp import jobs, opengsd, workflow
from coding_tools_mcp.errors import ToolFailure
from coding_tools_mcp.server import Runtime
from tests.test_opengsd import PLAN as TEMPLATE, SUMMARY, VERIFICATION


PLAN = (TEMPLATE.replace("files_modified: []", "files_modified: [fixture.txt]")
        .replace("Test planning without application writes.", "Edit a synthetic fixture only.")
        .replace("Check unchanged synthetic source bytes independently.", "Write a two-line test fixture.")
        .replace("Report the digest and make no source changes.", "Check the resulting two lines."))


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, {"CODING_TOOLS_MCP_TELEMETRY": "off", "DO_NOT_TRACK": "1", "CI": "true"})
        env.start()
        self.addCleanup(env.stop)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "work"
        self.root.mkdir()
        state = self.root.parent / "state"
        state.mkdir(mode=0o700)

        def endpoint(role, actor):
            runtime = Runtime(self.root, enable_opengsd=True, opengsd_state=state,
                              opengsd_role=role, opengsd_actor=actor, opengsd_model="gpt-6.3-astra")
            self.addCleanup(runtime.close)
            return runtime

        self.controller = endpoint("controller", "controller")
        self.store = self.controller.job_store
        self.worker = endpoint("worker", "editor").job_store
        self.reviews = [endpoint("reviewer", name).job_store for name in ("red", "blue")]
        self.plan = self.root / ".planning/phases/01-prepare-fixture/01-01-PLAN.md"
        self.plan.parent.mkdir(parents=True)
        self.plan.write_text(PLAN)
        self.planning = self.root / ".planning"
        (self.planning / "PROJECT.md").write_text("# Test Project\n")
        (self.planning / "STATE.md").write_text("# Project State\n\nMilestone: v1.0\nStatus: Planning\n")
        (self.planning / "ROADMAP.md").write_text(
            "# Roadmap: Test\n\n## Milestones\n\n- Active: v1.0\n\n## Phases\n\n## Phase Details\n\n"
            "## Progress\n\n| Phase | Plans Complete | Status | Completed |\n| --- | --- | --- | --- |\n"
            "| 1. Prepare Fixture | 0/0 | Not started | - |\n\n### Phase 1: Prepare Fixture\n\n"
            "**Goal:** Test\n**Requirements**: TBD\n**Depends on:** Nothing\n**Plans:** 0 plans\n\n")
        self.source = self.root / "fixture.txt"
        self.source.write_text("before\n")

    def revision(self):
        return opengsd.revision(opengsd.snapshot(self.root))

    def enqueue(self, **args):
        return self.store.run("enqueue", phase="01", plan="01", task="1",
                              revision=self.revision(), worker="editor", reviewers=["red", "blue"], **args)

    def invoke_write(self, action, **args):
        packet = self.controller.call_tool("opengsd_write", {"action": action, "revision": self.revision(),
                                                             "dry_run": False, **args})["structuredContent"]
        self.assertTrue(packet["ok"], packet.get("error"))
        return packet

    def test_scoped_plan_must_agree_with_core_task_count_and_paths(self):
        row = {"id": "01-01", "task_count": 1, "files_modified": ["fixture.txt"], "autonomous": True}
        for path in ("../fixture.txt", "/etc/data", "src/**", ".planning/STATE.md", "data.pem",
                     "a//b", "unlisted.txt", "a\\b", "fixture.txt,Fixture.txt"):
            with self.subTest(path=path), self.assertRaises(ToolFailure):
                workflow._tasks(PLAN.replace(">fixture.txt</", f">{path}</"), str(self.plan), row)
        for tag in ("checkpoint", "interactive"):
            with self.assertRaises(ToolFailure):
                workflow._tasks(PLAN.replace('type="auto"', f'type="{tag}"'), str(self.plan), row)
        with self.assertRaises(ToolFailure):
            workflow._tasks(PLAN, str(self.plan), {**row, "task_count": 2})
        with self.assertRaises(ToolFailure):
            workflow._tasks(PLAN, str(self.plan), {**row, "files_deleted": ["fixture.txt"]})

    def test_official_ready_not_runnable_and_no_fake_dependencies(self):
        second = self.plan.with_name("01-02-PLAN.md")
        second.write_text(PLAN.replace('plan: "01"', 'plan: "02"').replace("wave: 1", "wave: 2")
                          .replace("depends_on: []", 'depends_on: ["01-01"]').replace("fixture.txt", "two.txt"))
        tasks = workflow.discover_tasks(self.root, "1", self.store)
        self.assertEqual([task["ready"] for task in tasks], [True, False])
        self.assertEqual(tasks[1]["depends_on"], ["01-01"])
        with self.assertRaises(ToolFailure):
            workflow.resolve_task(self.root, "01", "02", "1", self.store)
        self.plan.with_name("01-01-SUMMARY.md").write_text(SUMMARY)
        with self.assertRaises(ToolFailure):
            workflow.resolve_task(self.root, "01", "02", "1", self.store)
        with self.assertRaises(ToolFailure):
            workflow.resolve_task(self.root, "01", "01", "1", self.store)

    def test_roadmap_dependency_and_exact_policy_digest(self):
        task = workflow.resolve_task(self.root, "01", "01", "1", self.store)
        self.assertEqual(task["plan_sha256"], opengsd.text_digest(PLAN.encode()))
        self.assertNotEqual(task["plan_sha256"], task["digest"])
        self.assertIn("<arguments>01</arguments>", task["execute_prompt"])
        self.assertIn("gsd://workflows/verify-work.md", task["verify_prompt"])
        self.assertFalse(task["native_model_launched"])
        self.plan.write_text(PLAN.replace("resulting two lines", "resulting three lines"))
        self.assertNotEqual(workflow.resolve_task(self.root, "01", "01", "1", self.store)["digest"], task["digest"])
        other = self.plan.parent.parent / "02-check-changes/02-01-PLAN.md"
        other.parent.mkdir()
        other.write_text(PLAN.replace("01-prepare-fixture", "02-check-changes"))
        roadmap = self.planning / "ROADMAP.md"
        roadmap.write_text(roadmap.read_text() + "### Phase 2: Check Changes\n\n**Goal:** Check\n"
                           "**Requirements**: TBD\n**Depends on:** Phase 1\n**Plans:** 0 plans\n")
        with self.assertRaisesRegex(ToolFailure, "Close phase 01"):
            workflow.resolve_task(self.root, "02", "01", "1", self.store)

    def test_independent_cancel_lease_and_stale_target_rejection(self):
        task = workflow.discover_tasks(self.root, "01", self.store)[0]
        with self.assertRaises(jobs.JobError):
            self.enqueue(digest="0" * 64)
        job = self.enqueue(digest=task["digest"])
        job_id = job["job_id"]
        with self.assertRaises(jobs.JobError):
            self.reviews[0].run("claim", job_id=job_id)
        claim = self.worker.run("claim", job_id=job_id)
        self.assertIn("execute_prompt", claim)
        self.assertNotIn("verify_prompt", claim)
        with self.assertRaises(jobs.JobError):
            self.worker.run("claim", job_id=job_id)
        self.store.run("cancel", job_id=job_id, reason="scope revision")
        with self.assertRaises(jobs.JobError):
            self.worker.run("read", job_id=job_id, lease=claim["lease"], path="fixture.txt")
        retry = self.store.run("requeue", job_id=job_id, revision=self.revision())
        self.plan.write_text(PLAN + "\nChanged after dispatch.\n")
        with self.assertRaises(jobs.JobError):
            self.worker.run("claim", job_id=retry["job_id"])
        self.assertEqual(self.source.read_text(), "before\n")

    def test_authenticated_evidence_rejects_stale_reports_source_and_forged_close(self):
        job_id = self.enqueue()["job_id"]
        lease = self.worker.run("claim", job_id=job_id)["lease"]
        file = {"job_id": job_id, "lease": lease, "path": "fixture.txt"}
        rev = self.worker.run("read", **file)["revision"]
        self.worker.run("write", **file, revision=rev, content="row1\nrow2\n")
        self.worker.run("submit", job_id=job_id, lease=lease, evidence="Wrote two rows; no application tests.")
        summary_args = {"action": "put_summary", "phase": "01", "plan": 1, "content": SUMMARY}
        for i, reviewer in enumerate(self.reviews):
            with self.assertRaises(ToolFailure):
                workflow.validate_closure(self.root, summary_args, self.store)
            claim = reviewer.run("claim", job_id=job_id)
            self.assertIn("verify_prompt", claim)
            self.assertNotIn("execute_prompt", claim)
            self.assertFalse(any(e["role"] == "reviewer" for e in claim["evidence"]))
            receipt = reviewer.run("read", job_id=job_id, lease=claim["lease"], path="fixture.txt")
            self.assertEqual(receipt["content"].splitlines(), ["row1", "row2"])
            reviewer.run("approve", job_id=job_id, lease=claim["lease"], evidence=f"Checked row {i+1} and length.")
        result = self.invoke_write(**summary_args)["result"]["job_gate"]["evidence"][0]
        self.assertEqual(result["reviewers"], ["blue", "red"])
        self.assertEqual(result["machine_checks"]["fixture.txt"]["check"], "utf8")
        self.assertEqual(result["evidence_source"], "agent_report")
        self.invoke_write("put_verification", phase="01", content=VERIFICATION)
        close = {"action": "complete_phase", "phase": "01"}
        archive = {"action": "archive_milestone", "version": "v1.0"}
        self.assertFalse(workflow.closure_status(self.root, archive, self.store)["ready"])
        self.invoke_write(**close, confirm="01")
        self.assertTrue(workflow.closure_status(self.root, archive, self.store)["ready"])
        for artifact in ("01-RELAY-CLOSED.md", "01-VERIFICATION.md", "01-01-SUMMARY.md", "01-01-PLAN.md"):
            path = self.plan.with_name(artifact)
            before = path.read_bytes()
            path.write_bytes(before + b"\nUnapproved edit.\n")
            self.assertFalse(workflow.closure_status(self.root, archive, self.store)["ready"])
            path.write_bytes(before)
        self.source.write_text("unreviewed\n")
        self.assertFalse(workflow.closure_status(self.root, archive, self.store)["ready"])
        self.assertFalse(workflow.closure_status(self.root, close, self.store)["ready"])
