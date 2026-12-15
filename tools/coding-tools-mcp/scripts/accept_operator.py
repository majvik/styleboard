"""Synthetic acceptance over authenticated MCP only. No human/model attestations."""
import hashlib
import json

FILE = "fixture.json"
BEFORE = '{"cards": 1000, "locked": true}\n'
AFTER = '{"cards": 100, "locked": true}\n'
PLAN = """---
phase: 01-prepare-fixture
plan: "01"
type: execute
wave: 1
depends_on: []
files_modified: [fixture.json]
autonomous: true
requirements: []
must_haves:
  truths: ["The fixture permits exactly 100 cards and remains locked"]
  artifacts: []
  key_links: []
---

<objective>Limit the synthetic fixture to 100 cards.</objective>

<tasks>
<task type="auto">
  <name>Set the synthetic limit</name>
  <files>fixture.json</files>
  <action>Change cards from 1000 to 100; preserve the locked flag.</action>
  <verify>Parse JSON and confirm the integer cap is 100 and locked is true.</verify>
  <done>Only fixture.json changed outside planning.</done>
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

Synthetic HTTP acceptance only: changed fixture.json to a 100-card limit.
"""
VERIFICATION = """---
phase: 01-prepare-fixture
status: passed
score: 1/1
---

# Verification

The harness checked exact bytes, the JSON values, and unchanged canary.
No application suite, human review or model invocation is implied.
"""


def accept(clients, root, need, info):
    need(not any(root.iterdir()), "Synthetic preflight needs an empty disposable workspace.")
    (root / FILE).write_text(BEFORE)
    canary = root / "unchanged.txt"
    canary.write_text("unchanged\n")
    ctl = clients["controller"]
    worker = clients["worker"]
    reviewers = ["reviewer-a", "reviewer-b"]
    rev = ctl.call("opengsd_read", "status")["revision"]

    def write(action, **args):
        nonlocal rev
        out = ctl.call("opengsd_write", action, revision=rev, dry_run=False, **args)
        need(out["applied"], f"{action}: no planning change.")
        rev = out["revision"]

    init = dict(name="Synthetic Project", goal="Exercise the real companion in a disposable directory.")
    preview = ctl.call("opengsd_write", "initialize", revision=rev, **init)
    need(preview["dry_run"] and not (root / ".planning").exists(), "Dry-run wrote planning.")
    write("initialize", **init)
    write("add_phase", name="Prepare Fixture")
    write("put_plan", phase="01", plan=1, content=PLAN)
    phase = ctl.call("opengsd_read", "phase", phase="01")["result"]
    need(len(phase.get("tasks", [])) == 1, "The plan produced no single dispatchable task.")
    task = phase["tasks"][0]
    need(task["ready"] and task["allowed_paths"] == [FILE] and task["revision"] == rev
         and (root / task["path"]).read_text() == PLAN, "Unexpected task scope or content.")
    info("PASS dry-run, initialize, phase 01, validated plan 01, exact task digest")
    job = ctl.job("enqueue", phase="01", plan="01", task="1", revision=rev,
                  worker="worker", reviewers=reviewers, digest=task["digest"])
    need(job["state"] == "queued" and job["native_model_launched"] is False, "Unexpected dispatch.")
    jid = job["job_id"]
    claimed = worker.job("claim", job_id=jid)
    receipt = {"job_id": jid, "lease": claimed["lease"]}
    before = worker.job("read", path=FILE, **receipt)
    need(before["content"] == BEFORE and claimed["execute_prompt"], "Worker did not receive expected input.")
    worker.job("write", path=FILE, revision=before["revision"], content=AFTER, **receipt)
    need((root / FILE).read_bytes() == AFTER.encode(), "Worker write not persisted to the test workspace.")
    submitted = worker.job("submit", evidence="Synthetic worker verified exact post-write bytes.", **receipt)
    need(submitted["state"] == "reviewing", "Expected awaiting review.")
    info("PASS queued, claimed, revision-checked source edit, submitted")
    for actor, expected in zip(reviewers, ["reviewing", "accepted"]):
        client = clients[actor]
        claim = client.job("claim", job_id=jid)
        receipt = {"job_id": jid, "lease": claim["lease"]}
        read = client.job("read", path=FILE, **receipt)
        need(claim["verify_prompt"], "Reviewer did not receive the verification prompt.")
        if actor == "reviewer-a":
            parsed = json.loads(read["content"])
            need(type(parsed["cards"]) is int and parsed["cards"] == 100 and parsed["locked"] is True,
                 "JSON contract failed.")
            report = "Synthetic reviewer A checked integer 100 and locked=true."
        else:
            need(read["revision"] == hashlib.sha256(AFTER.encode()).hexdigest() and read["content"] == AFTER,
                 "Digest does not match expected bytes.")
            report = "Synthetic reviewer B recomputed exact SHA-256 and checked content bytes."
        reviewed = client.job("approve", evidence=report, **receipt)
        need(reviewed["state"] == expected, f"{actor}: unexpected review gate.")
    latest = ctl.job("status", job_id=jid)
    need(latest["state"] == "accepted", "Cross-review not persisted.")
    info("PASS two synthetic review roles: reviewing after A, accepted only after B")
    write("put_summary", phase="01", plan=1, content=SUMMARY)
    write("put_verification", phase="01", content=VERIFICATION)
    blocked = ctl.call("opengsd_read", "milestone_preview", version="v1.0")
    need(not blocked["result"]["ready"], "Unclosed phase cannot be archived.")
    write("complete_phase", phase="01", confirm="01")
    preview = ctl.call("opengsd_read", "milestone_preview", version="v1.0")
    need(preview["result"]["ready"], "Milestone preview blocked.")
    write("archive_milestone", version="v1.0", confirm="v1.0")
    need((root / ".planning/MILESTONES.md").is_file() and (root / FILE).read_bytes() == AFTER.encode()
         and canary.read_text() == "unchanged\n" and set(p.name for p in root.iterdir()) ==
         {FILE, "unchanged.txt", ".planning"}, "Unexpected fixture or archive output.")
    info("PASS summary, verification, phase closure, archived v1.0; canary unchanged")
