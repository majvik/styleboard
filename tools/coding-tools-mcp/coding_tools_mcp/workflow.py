"""Bind official OpenGSD work to scoped external jobs; never spawn a model.

The companion supplies prompts, the plan index, dependency readiness, roadmap
and verifier status. This adapter enforces a narrower *dispatchable* subset of
valid plans and authenticates evidence against the private local job store.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import tempfile
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterator
from xml.etree import ElementTree as ET

from . import jobs, opengsd as gsd
from .errors import ToolFailure

STAMP = "\n<!-- opengsd-relay:v1 "
PHASE = re.compile(r"(?:0[1-9]|[1-9][0-9])\Z")
TASK = re.compile(r"[1-9][0-9]?\Z")
HEX = re.compile(r"[a-f0-9]{64}\Z")
GATED = {"put_summary", "put_verification", "complete_phase", "archive_milestone"}


def _gate(message: str) -> ToolFailure:
    return gsd.fail("GATE", message)


def _json(obj: Any) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def _phase(value: Any) -> str:
    value = str(value).zfill(2)
    if not PHASE.fullmatch(value):
        raise _gate("The job relay requires phase and plan numbers 01 through 99.")
    return value


def _unique(values: list[str], what: str) -> None:
    if len(values) != len({v.casefold() for v in values}):
        raise _gate(f"Duplicate or case-conflicting {what}.")


@lru_cache(maxsize=32)
def _prompts(phase: str) -> tuple[str, str, str]:
    # Only immutable installed resources, never a project, enter this cache.
    prompts: list[str] = []
    manifest = {}
    with tempfile.TemporaryDirectory(prefix="gsd-command-") as dirname:
        home, cwd = Path(dirname) / "home", Path(dirname) / "work"
        home.mkdir()
        cwd.mkdir()
        api = gsd.Official(home, cwd)
        for name in ("execute-phase", "verify-work"):
            uri = f"gsd://workflows/{name}.md"
            prompt = api.raw("prompts/get", {"name": name, "arguments": {"arguments": phase}})
            source = api.raw("resources/read", {"uri": uri})
            try:
                message, = prompt["messages"]
                doc, = source["contents"]
                raw = message["content"]["text"]
                if (message["role"] != "user" or message["content"]["type"] != "text"
                        or f"name: gsd:{name}\n" not in raw or doc["uri"] != uri
                        or len(doc["text"]) < 1000 or len(doc["text"]) > gsd.MAX_FILE):
                    raise ValueError
                # Core 1.24.0 returns the literal variable even for a supplied argument.
                text = raw.replace("<arguments>$ARGUMENTS</arguments>",
                                   f"<arguments>{phase}</arguments>", 1)
                if f"<arguments>{phase}</arguments>" not in text:
                    raise ValueError
                # Read-only worker/reviewer endpoints cannot obtain companion
                # resources by filename: bind the actual workflow to the claim.
                prompts.append(text + "\n\nOpenGSD reference only. The assigned task, endpoint role and "
                               "operator-approved file scope take precedence. No shell, external services, "
                               "commits or publishing are authorized by this document.\n"
                               f"{uri} sha256={gsd.text_digest(doc['text'].encode())}\n\n" + doc["text"])
                manifest[name] = {"uri": uri, "source_sha256": gsd.text_digest(doc["text"].encode()),
                                  "prompt_sha256": gsd.text_digest(raw.encode())}
            except (TypeError, KeyError, ValueError, AttributeError):
                raise gsd.fail("UPSTREAM", "Unexpected pinned OpenGSD command or resource.") from None
    return prompts[0], prompts[1], _json(manifest).decode()


def _task_files(paths: list[str]) -> list[str]:
    try:
        # Discovery and the actual writer must apply exactly the same policy.
        jobs._paths(paths)
    except jobs.JobError as e:
        raise _gate(str(e)) from None
    return sorted(paths)


def _scalar(header: str, key: str) -> str:
    values = re.findall(rf"^{key}:[ \t]*(.*)$", header, re.M)
    if len(values) != 1:
        raise _gate(f"One top-level {key} is required.")
    return values[0].strip().strip("\"'")


def _tasks(text: str, path: str, row: dict) -> list[dict]:
    section = text.replace("\r\n", "\n").split("---\n", 2)
    if len(section) != 3 or section[0] or _scalar(section[1], "phase") != Path(path).parent.name:
        raise _gate("Plan phase must match its OpenGSD phase directory.")
    if (_phase(_scalar(section[1], "plan")) != row["id"].split("-")[1]
            or _scalar(section[1], "type") != "execute"
            or row.get("files_deleted") or row.get("autonomous") is not True):
        raise _gate("Only exact, autonomous execute plans without deletion are dispatchable.")
    fragments = re.findall(r"<tasks>.*?</tasks>", section[2], re.S)
    if len(fragments) != 1:
        raise _gate("One unambiguous tasks section is required.")
    try:
        tasks = ET.fromstring(fragments[0])
    except ET.ParseError:
        raise _gate("Use well-formed XML within the tasks section.") from None
    if not 1 <= len(tasks) <= 99 or len(tasks) != row.get("task_count"):
        raise _gate("Task count does not match the official OpenGSD index.")
    parsed = []
    union = []
    for i, task in enumerate(tasks, 1):
        if task.tag != "task" or task.get("type") != "auto" or task.findall(".//task"):
            raise _gate("Non-auto and nested tasks must not be delegated.")
        for field in ("name", "files", "action", "verify", "done"):
            if len(task.findall(field)) != 1 or not "".join(task.find(field).itertext()).strip():
                raise _gate(f"Every task needs one non-empty {field}.")
        if len(task.find("files")):
            raise _gate("Use plain relative paths in the files element.")
        paths = _task_files([p.strip() for p in re.split(r"[,\n]", task.findtext("files").strip())])
        union.extend(paths)
        parsed.append({"task": str(i), "name": "".join(task.find("name").itertext()).strip()[:200],
                       "allowed_paths": paths, "task_text": ET.tostring(task, encoding="unicode")})
    _unique(union, "paths across tasks")
    if sorted(union) != _task_files(row.get("files_modified", [])):
        raise _gate("files_modified must exactly equal the union of task file lists.")
    return parsed


def _dependencies(raw: str | None) -> list[str]:
    if not raw or raw.strip().lower() in {"none", "nothing", "n/a", "-"}:
        return []
    found = re.fullmatch(r"(?:phases?\s+)?\d{1,2}(?:(?:\s*,\s*|\s+and\s+)(?:phase\s+)?\d{1,2})*",
                         raw.strip(), re.I)
    if not found:
        raise _gate("Unrecognized roadmap dependencies; list numbered phases explicitly.")
    return [_phase(n) for n in re.findall(r"\d+", raw)]


def _criteria(files: dict[str, bytes], phase: str) -> str:
    """Bind the acceptance contract, not mutable OpenGSD completion markers."""
    roadmap = files[".planning/ROADMAP.md"].decode()
    heading = re.compile(rf"^###\s+Phase\s+0*{int(phase)}\s*:[^\n]*$", re.I | re.M)
    headings = list(heading.finditer(roadmap))
    if len(headings) != 1:
        raise _gate("One canonical roadmap detail heading per phase is required.")
    section = re.split(r"^#{1,3}\s", roadmap[headings[0].end():], maxsplit=1, flags=re.M)[0]
    section = re.sub(r"(?im)^\*\*Plans:?\*\*:?\s*\d+(?:/\d+)? +plans?(?: +complete)? *$", "", section)
    requirements = files.get(".planning/REQUIREMENTS.md", b"").decode()
    requirements = re.sub(r"(?i)(?<=\|)[ \t]*(pending|in progress|gaps found|complete|completed)[ \t]*(?=\|)",
                          "STATUS", requirements)
    docs = [re.sub(r"(?m)^(\s*[-*] )\[[ xX]\]", r"\1[_]", t).strip() for t in (requirements, section)]
    return gsd.text_digest(_json(docs))


def _archive_scope(root: Path, files: dict[str, bytes]) -> None:
    """Refuse an archive which would silently leave unmirrored phase files."""
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        fd = os.open(root / ".planning", flags)
        try:
            def failed(exc: OSError) -> None:
                raise exc
            count = 0
            for name, dirs, leaves, _ in os.fwalk("phases", dir_fd=fd, follow_symlinks=False, onerror=failed):
                count += len(dirs) + len(leaves)
                if (count > gsd.MAX_ENTRIES or any(f".planning/{name}/{file}" not in files for file in leaves)
                        or (name != "phases" and dirs)):
                    raise _gate("Archive supports flat phases containing only mirrored Markdown and JSON files.")
        finally:
            os.close(fd)
    except OSError:
        raise _gate("Cannot verify every phase artifact before archive.") from None


def _report_body(raw: str) -> str:
    # Editing a previous report is fine; never silently truncate data after a
    # misplaced marker, or let a supplied marker stand in for our own.
    body = raw.replace("\r\n", "\n")
    if STAMP in body:
        body, _, suffix = body.rpartition(STAMP)
        if STAMP in body or not re.fullmatch(r"[a-f0-9]{64} -->\n?", suffix):
            raise _gate("Supply an unambiguous report body without relay markers.")
    return body


def _report_header(body: str, phase_directory: str, plan: str | None) -> None:
    sections = body.split("---\n", 2)
    if (len(sections) != 3 or sections[0] or not sections[2].strip()
            or _scalar(sections[1], "phase") != Path(phase_directory).name):
        raise _gate("A nonempty report with the current phase in its front matter is required.")
    if plan is not None:
        if _phase(_scalar(sections[1], "plan")) != plan:
            raise _gate("The summary must be for the current plan.")
    elif not _scalar(sections[1], "status"):
        raise _gate("One nonempty verifier status is required.")


def _stamp(content: str, evidence: list[dict], path: str, store: Any, summaries: dict) -> str:
    """Authenticate the exact report bytes, proof identities and summary bytes."""
    if STAMP in content:
        raise _gate("Submit report text without any relay stamp.")
    proof = {"artifact": path, "body": gsd.text_digest(content.encode()), "evidence": evidence,
             "summaries": summaries, "core": gsd.VERSION, "version": 1}
    mac = store.seal(_json(proof))
    return f"{STAMP}{mac} -->\n"


def _attest(store: Any, task: dict) -> dict:
    key = {k: task[k] for k in ("phase", "plan", "task", "digest")}
    try:
        data = store.attest(**key)
        if (not isinstance(data, dict) or any(data.get(k) != v for k, v in key.items())
                or data.get("state") != "accepted" or not data.get("job_id")
                or data.get("provider") != "external_host" or data.get("effort") != "ultra"
                or data.get("model") not in {"gpt-6.2-astra", "gpt-6.3-astra"}
                or data.get("native_model_launched") is not False
                or data.get("evidence_source") != "agent_report"):
            raise ValueError
        worker, reviewers = data["worker"], data["reviewers"]
        actors = [worker, *reviewers]
        if (not isinstance(reviewers, list) or len(actors) < 3 or not all(actors)
                or len({ident.casefold() for ident in actors}) != len(actors)):
            raise ValueError
        reports = data["evidence"]
        for actor in actors:
            role, outcome = ("worker", "submit") if actor == worker else ("reviewer", "approve")
            if not any(r.get("actor") == actor and r.get("role") == role
                       and r.get("outcome") == outcome and r.get("evidence", "").strip()
                       and isinstance(r.get("at"), int) for r in reports):
                raise ValueError
        files, checks = data["files"], data["machine_checks"]
        if sorted(files) != task["allowed_paths"] or set(checks) != set(files):
            raise ValueError
        for path, digest in files.items():
            entry = checks[path]
            if (not HEX.fullmatch(digest) or entry["sha256"] != digest or entry["passed"] is not True
                    or entry.get("check") not in {"python-ast", "json", "utf8", "node-js", "node-ts"}):
                raise ValueError
        # The private job store keeps free-text reports. Return only attributable
        # references and local checks, never label actor reports as executed tests.
        return {**key, "job_id": data["job_id"], "worker": worker, "reviewers": sorted(reviewers),
                "effort": data["effort"], "model": data["model"], "provider": "external_host",
                "native_model_launched": False, "machine_checks": checks,
                "evidence_source": "agent_report", "reports_sha256": gsd.text_digest(_json(reports))}
    except (ValueError, KeyError, TypeError, AttributeError):
        raise _gate(f"Missing, stale or incomplete cross-review for {key['phase']}-{key['plan']}"
                    f" task {key['task']}; recheck the accepted job and source.") from None


class _Cycle:
    def __init__(self, api: gsd.Official, files: dict[str, bytes], store: Any) -> None:
        self.api = api
        self.files = files
        self.store = store
        self.revision = gsd.revision(files)
        self.plans: dict[str, dict] = {}
        self.verifications: dict[str, list[dict]] = {}
        self.summaries: dict[str, list[dict]] = {}
        self.roadmap = api.command("roadmap", "analyze")
        rows = self.roadmap.get("phases") or []
        if not rows or self.roadmap.get("checkbox_conflict"):
            raise _gate("The official roadmap is missing phases or has conflicting status.")
        self.rows = {_phase(r["number"]): r for r in rows}
        if len(self.rows) != len(rows):
            raise _gate("Ambiguous roadmap phase IDs.")

    def index(self, phase: str) -> dict:
        if phase in self.plans:
            return self.plans[phase]
        phase_row = self.rows.get(phase)
        if not phase_row:
            raise _gate("Phase not in the official roadmap.")
        path, phase = gsd.phase_path(self.files, phase)
        index = self.api.command("phase-plan-index", phase)
        if index.get("phase") != phase or not index.get("plans"):
            raise _gate("No indexed plans for this phase.")
        execute, verify, manifest = _prompts(phase)
        output = {}
        for plan in index["plans"]:
            key = plan["id"]
            if not re.fullmatch(phase + r"-(?:0[1-9]|[1-9][0-9])", key) or key in output:
                raise _gate("Ambiguous plan ID.")
            filename = f"{path}/{key}-PLAN.md"
            if filename not in self.files:
                raise _gate("Plan filename does not match the official plan ID.")
            text = self.files[filename].decode()
            fields = {"phase": phase, "plan": key[3:], "path": filename, "wave": plan["wave"],
                      "depends_on": plan.get("depends_on", []), "has_summary": plan.get("has_summary") is True,
                      "revision": self.revision}
            scope = {"v": 1, "core": gsd.VERSION, "phase": phase, "plan": key, "path": filename,
                     "project": gsd.text_digest(self.files.get(".planning/PROJECT.md", b"")),
                     "context": gsd.text_digest(self.files.get(f"{path}/{phase}-CONTEXT.md", b"")),
                     "plan_sha256": gsd.text_digest(self.files[filename]), "workflows": manifest,
                     "criteria": _criteria(self.files, phase),
                     "roadmap": {k: phase_row.get(k) for k in ("name", "goal", "depends_on", "mode")}}
            tasks = []
            for item in _tasks(text, filename, plan):
                digest = gsd.text_digest(_json({**scope, "task": item["task"], "paths": item["allowed_paths"]}))
                tasks.append({**fields, **item, "digest": digest, "text": text, "plan_sha256": scope["plan_sha256"],
                              "execute_prompt": execute, "verify_prompt": verify,
                              "workflows": json.loads(manifest), "native_model_launched": False})
            output[key] = {"raw": plan, "tasks": tasks, "path": filename,
                           "is_ready": key in index.get("ready_plans", []) and plan.get("ready") is True}
        expected = {plan["path"] for plan in output.values()}
        actual = {f for f in self.files if f.startswith(path + "/") and f.lower().endswith("-plan.md")}
        if actual != expected or len(output) != phase_row.get("plan_count"):
            raise _gate("Official plan count disagrees with workspace files.")
        self.plans[phase] = output
        return output

    def prerequisites(self, phase: str, key: str, *, dispatch: bool = False, recheck: bool = False) -> None:
        plans = self.index(phase)
        if key not in plans:
            raise _gate("Unknown plan ID.")
        plan = plans[key]
        row = plan["raw"]
        if (row.get("halted") or row.get("blocked_by") or row.get("unresolved_dependencies")
                or row.get("missing_dependencies")):
            raise _gate("OpenGSD has halted or blocked this plan.")
        if dispatch and not plan["is_ready"] and not (recheck and row.get("has_summary")):
            raise _gate("This plan is not ready in the OpenGSD plan index.")
        deps = _dependencies(self.rows[phase].get("depends_on"))
        for dep in deps:
            if dep >= phase:
                raise _gate("Roadmap dependencies must point to an earlier phase.")
            self.verified(dep, closed=True)
        wave = row.get("wave")
        if type(wave) is not int or wave < 1:
            raise _gate("A positive execution wave is required.")
        required = set(row.get("depends_on") or [])
        required.update(k for k, p in plans.items() if p["raw"].get("wave", 0) < wave)
        for dep in sorted(required):
            if dep not in plans or plans[dep]["raw"]["wave"] >= wave:
                raise _gate("Plan dependencies must be local and precede this wave.")
            self.summarized(phase, dep)

    def plan_evidence(self, phase: str, key: str) -> list[dict]:
        self.prerequisites(phase, key)
        if self.store is None:
            raise _gate("The job store with independent approvals is required.")
        return [_attest(self.store, task) for task in self.index(phase)[key]["tasks"]]

    def _checked_stamp(self, path: str, evidence: list[dict], summaries: dict) -> None:
        content = self.files.get(path, b"").decode()
        body, sep, suffix = content.rpartition(STAMP)
        if not sep or not hmac.compare_digest((sep + suffix).encode(),
                                             _stamp(body, evidence, path, self.store, summaries).encode()):
            raise _gate(f"Unsealed or stale report: {Path(path).name}. Regenerate it with current evidence.")

    def summarized(self, phase: str, key: str) -> list[dict]:
        if key not in self.summaries:
            plan = self.index(phase)[key]
            if plan["raw"].get("has_summary") is not True:
                raise _gate(f"Missing summary for plan {key}.")
            evidence = self.plan_evidence(phase, key)
            self._checked_stamp(plan["path"].replace("-PLAN.md", "-SUMMARY.md"), evidence, {})
            self.summaries[key] = evidence
        return self.summaries[key]

    def phase_evidence(self, phase: str) -> tuple[list[dict], dict]:
        evidence, summaries = [], {}
        for key, plan in sorted(self.index(phase).items()):
            evidence.extend(self.summarized(phase, key))
            path = plan["path"].replace("-PLAN.md", "-SUMMARY.md")
            summaries[path] = gsd.text_digest(self.files[path])
        return evidence, summaries

    def verified(self, phase: str, *, closed: bool = False) -> list[dict]:
        if closed and self.roadmap.get("roadmap_record", {}).get(str(int(phase))) is not True:
            raise _gate(f"Close phase {phase} in the official roadmap first.")
        if phase not in self.verifications:
            path, phase = gsd.phase_path(self.files, phase)
            report = f"{path}/{phase}-VERIFICATION.md"
            evidence, summaries = self.phase_evidence(phase)
            self._checked_stamp(report, evidence, summaries)
            details = gsd.phase_details(self.api, path, phase, self.files[report])
            if not details["ready_for_phase_close"]:
                raise _gate(f"Phase {phase} lacks current, passing OpenGSD verification.")
            self.verifications[phase] = evidence
        if closed:
            seal = self.closure_artifact(phase, self.verifications[phase])
            if not hmac.compare_digest(self.files.get(seal["path"], b""), seal["content"].encode()):
                raise _gate(f"Close phase {phase} again: the authenticated close record is missing or stale.")
        return self.verifications[phase]

    def closure_artifact(self, phase: str, evidence: list[dict]) -> dict[str, str]:
        directory, phase = gsd.phase_path(self.files, phase)
        path = f"{directory}/{phase}-RELAY-CLOSED.md"
        report = f"{directory}/{phase}-VERIFICATION.md"
        body = f"# Phase {phase} closed\n\nCurrent external review records: {len(evidence)}.\n"
        stamp = _stamp(body, evidence, path, self.store, {report: gsd.text_digest(self.files[report])})
        return {"path": path, "content": body + stamp}


@contextmanager
def _cycle(root: Path, store: Any) -> Iterator[_Cycle]:
    times: dict[str, int] = {}
    files = gsd.snapshot(root, times)
    _unique(list(files), "planning names")
    if ".planning/PROJECT.md" not in files:
        raise _gate("Initialize a project before dispatching work.")
    with tempfile.TemporaryDirectory(prefix="gsd-dispatch-") as dirname:
        home, cwd = Path(dirname) / "home", Path(dirname) / "work"
        home.mkdir()
        cwd.mkdir()
        for relative, data in files.items():
            dest = cwd / relative
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(gsd.ISOLATED_CONFIG if relative == gsd.CONFIG else data)
            os.utime(dest, ns=(times[relative], times[relative]))
        try:
            yield _Cycle(gsd.Official(home, cwd), files, store)
        except (ValueError, KeyError, TypeError, IndexError, AttributeError):
            raise _gate("Cannot interpret the current OpenGSD index or job evidence.") from None
        now: dict[str, int] = {}
        if gsd.snapshot(root, now) != files or times != now:
            raise gsd.fail("CONFLICT", "Planning changed during dispatch. Refresh the phase.", "conflict")


def discover_tasks(root: Path, phase: str, job_store: Any = None) -> list[dict]:
    phase = _phase(phase)
    with _cycle(root, job_store) as cycle:
        output = []
        for key, plan in sorted(cycle.index(phase).items()):
            blockers = []
            try:
                cycle.prerequisites(phase, key, dispatch=True)
            except ToolFailure as e:
                blockers.append(e.message)
            for record in plan["tasks"]:
                fields = {k: record[k] for k in ("phase", "plan", "task", "digest", "revision", "path",
                                                 "allowed_paths", "name", "wave", "depends_on", "has_summary")}
                output.append({**fields, "ready": not blockers, "blockers": blockers})
        return output


def resolve_task(root: Path, phase: str, plan: str, task: str, job_store: Any = None,
                 *, recheck: bool = False) -> dict:
    phase, plan = _phase(phase), _phase(plan)
    if not isinstance(task, str) or not TASK.fullmatch(task):
        raise _gate("Choose a 1-based task number from the phase.")
    with _cycle(root, job_store) as cycle:
        key = f"{phase}-{plan}"
        cycle.prerequisites(phase, key, dispatch=True, recheck=recheck)
        entry = cycle.index(phase)[key]
        if len(entry["tasks"]) < int(task):
            raise _gate("Unknown task number.")
        if cycle.api.invoke("verify", "plan-structure", (entry["path"],)).strip() != "valid":
            raise _gate("OpenGSD rejected the current plan structure.")
        return entry["tasks"][int(task) - 1]


def validate_closure(root: Path, args: dict, job_store: Any) -> dict:
    """Call under the server's write guard before applying the companion diff."""
    action = args["action"]
    if action not in GATED:
        raise _gate("Unexpected closure action.")
    if job_store is None:
        raise _gate("Use the job controller with an enrolled worker and two independent reviewers.")
    with _cycle(root, job_store) as cycle:
        if "revision" in args and args["revision"] != cycle.revision:
            raise gsd.fail("CONFLICT", "Refresh the planning revision.", "conflict")
        stamp = None
        closure = {}
        if action == "archive_milestone":
            _archive_scope(root, cycle.files)
            if gsd.overview(cycle.api).get("milestone_version") != args.get("version"):
                raise _gate("Milestone mismatch.")
            directories = {f.split("/")[2] for f in cycle.files if f.startswith(".planning/phases/")}
            expected = {Path(gsd.phase_path(cycle.files, p)[0]).name for p in cycle.rows}
            if directories != expected or any(f.startswith(".planning/workstreams/") for f in cycle.files):
                raise _gate("Archive limited to exact, indexed roadmap phases in a single workspace.")
            evidence = [r for p in sorted(cycle.rows) for r in cycle.verified(p, closed=True)]
        else:
            phase = _phase(args["phase"])
            directory, phase = gsd.phase_path(cycle.files, phase)
            if action == "complete_phase":
                evidence = cycle.verified(phase)
                closure = {"closure_artifact": cycle.closure_artifact(phase, evidence)}
            else:
                if action == "put_summary":
                    key = f"{phase}-{_phase(args['plan'])}"
                    evidence = cycle.plan_evidence(phase, key)
                    summaries = {}
                    path = f"{directory}/{key}-SUMMARY.md"
                else:
                    evidence, summaries = cycle.phase_evidence(phase)
                    path = f"{directory}/{phase}-VERIFICATION.md"
                body = _report_body(args["content"])
                _report_header(body, directory, _phase(args["plan"]) if action == "put_summary" else None)
                stamp = _stamp(body, evidence, path, job_store, summaries)
        return {"ok": True, "evidence": evidence, "revision": cycle.revision, "stamp": stamp, **closure}


def closure_status(root: Path, args: dict, job_store: Any) -> dict:
    try:
        report = validate_closure(root, args, job_store)
    except ToolFailure as exc:
        return {"ready": False, "blockers": [exc.message], "evidence": []}
    return {"ready": True, "blockers": [], "evidence": report["evidence"]}


def stamp_content(args: dict, report: dict) -> str:
    if args["action"] not in {"put_summary", "put_verification"} or not report.get("stamp"):
        raise _gate("No receipt for this report.")
    text = _report_body(args["content"]) + report["stamp"]
    if len(text.encode()) > gsd.MAX_FILE:
        raise _gate("Report and receipt are too large.")
    return text
