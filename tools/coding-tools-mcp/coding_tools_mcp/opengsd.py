"""Opt-in, bounded adapter to the official OpenGSD MCP companion."""
from __future__ import annotations

import hashlib
import functools
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any

from .errors import ToolFailure

VERSION = "1.24.0"
PROTOCOL = "2024-11-05"
READ = ("status", "workflow", "phase", "milestone_preview", "catalog", "prompt", "resource", "artifacts", "artifact", "roadmap")
WRITE = ("initialize", "add_phase", "put_plan", "put_summary", "put_verification",
         "complete_phase", "archive_milestone")
WORKFLOWS = ("new-project", "new-milestone", "plan-phase", "execute-phase", "verify-work",
             "audit-milestone", "complete-milestone")
PHASE_RE = re.compile(r"[0-9]{1,3}(?:\.[0-9]{1,3})?\Z")
VERSION_RE = re.compile(r"v[0-9]{1,5}\.[0-9]{1,5}(?:\.[0-9]{1,5})?\Z")
REVISION_RE = re.compile(r"[a-f0-9]{64}\Z")
PART = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\Z")
MAX_FILE = 196608
MAX_TOTAL = 4 * 1024 * 1024
MAX_ENTRIES = 500
MAX_CHANGES = 90
CONFIG = ".planning/config.json"
ISOLATED_CONFIG = b'{"commit_docs":false,"branching_strategy":"none"}\n'
RUNTIME = Path(__file__).resolve().parent.parent / "opengsd-runtime"
WORKFLOW = {
    "catalog": {"cursor"}, "prompt": {"name"}, "resource": {"uri"},
    "artifacts": set(), "artifact": {"artifact"}, "roadmap": set(),
    "status": set(), "workflow": {"workflow", "arguments"}, "phase": {"phase"},
    "milestone_preview": {"version"}, "initialize": {"name", "goal", "revision", "dry_run"},
    "add_phase": {"name", "revision", "dry_run"},
    "put_plan": {"phase", "plan", "content", "revision", "dry_run"},
    "put_summary": {"phase", "plan", "content", "revision", "dry_run"},
    "put_verification": {"phase", "content", "revision", "dry_run"},
    "complete_phase": {"phase", "revision", "dry_run", "confirm"},
    "archive_milestone": {"version", "revision", "dry_run", "confirm"},
}
REQUIRED = {
    "prompt": {"name"}, "resource": {"uri"}, "artifact": {"artifact"},
    "workflow": {"workflow"}, "phase": {"phase"}, "milestone_preview": {"version"},
    "initialize": {"name", "goal", "revision"}, "add_phase": {"name", "revision"},
    "put_plan": {"phase", "plan", "content", "revision"},
    "put_summary": {"phase", "plan", "content", "revision"},
    "put_verification": {"phase", "content", "revision"},
    "complete_phase": {"phase", "revision"},
    "archive_milestone": {"version", "revision"},
}


def fail(code: str, message: str, category: str = "validation") -> ToolFailure:
    return ToolFailure("OPENGSD_" + code, message, category=category)


def input_properties(actions: tuple[str, ...]) -> dict[str, Any]:
    props = {
        "action": {"type": "string", "enum": list(actions)},
        "cursor": {"type": "string", "maxLength": 256}, "uri": {"type": "string", "maxLength": 512},
        "artifact": {"type": "string", "maxLength": 1024},
        "workflow": {"type": "string", "enum": list(WORKFLOWS)},
        "arguments": {"type": "string", "maxLength": 200}, "phase": {"type": "string", "maxLength": 7},
        "plan": {"type": "integer", "minimum": 1, "maximum": 99},
        "version": {"type": "string", "maxLength": 18}, "name": {"type": "string", "maxLength": 100},
        "goal": {"type": "string", "maxLength": 4000},
        "content": {"type": "string", "maxLength": MAX_FILE},
        "revision": {"type": "string", "minLength": 64, "maxLength": 64},
        "dry_run": {"type": "boolean"}, "confirm": {"type": "string", "maxLength": 18},
    }
    enabled = set().union(*(WORKFLOW[a] for a in actions), {"action"})
    return {key: value for key, value in props.items() if key in enabled}


def verify_args(args: dict[str, Any], actions: tuple[str, ...]) -> str:
    action = args.get("action")
    if not isinstance(action, str) or action not in actions:
        raise fail("ARGUMENT", "Choose a documented OpenGSD action.")
    provided = set(args) - {"action"}
    if not REQUIRED.get(action, set()) <= provided <= WORKFLOW[action]:
        raise fail("ARGUMENT", "Missing or unexpected fields for this OpenGSD action.")
    for key, pattern in (("phase", PHASE_RE), ("version", VERSION_RE), ("revision", REVISION_RE)):
        if key in args and not pattern.fullmatch(args[key]):
            raise fail("ARGUMENT", f"Invalid {key} for this OpenGSD action.")
    for key in ("name", "goal", "content", "arguments"):
        value = args.get(key)
        if value is not None and (any(ord(c) < 32 and c not in "\n\r\t" for c in value)
                                  or "\x7f" in value):
            raise fail("ARGUMENT", f"Invalid text in {key}.")
    if args.get("arguments") and not (PHASE_RE.fullmatch(args["arguments"]) or VERSION_RE.fullmatch(args["arguments"])):
        raise fail("ARGUMENT", "Workflow arguments accept only a phase number or version.")
    if "name" in args and not re.fullmatch(r"[A-Za-z0-9][\w .-]{0,99}", args["name"]):
        raise fail("ARGUMENT", "Use a short title that starts with an ASCII letter or digit.")
    if any(key in args and not args[key].strip() for key in ("goal", "content")):
        raise fail("ARGUMENT", "The goal or artifact cannot be empty.")
    return action


def ensure_install_isolation(root: Path) -> None:
    node = shutil.which("node")
    paths = [Path(__file__).resolve(), RUNTIME.resolve(), Path(tempfile.gettempdir()).resolve()]
    if node:
        paths.append(Path(node).resolve())
    if any(p.is_relative_to(root) for p in paths):
        raise fail("SCOPE", "Install the fork and Node outside its served workspace.", "permission")


def result_text(payload: dict[str, Any]) -> list[dict[str, str]]:
    return [{"type": "text", "text": json.dumps({k:v for k,v in payload.items() if not k.startswith("_")},
                                            ensure_ascii=False, indent=2)}]


def text_digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def snapshot(root: Path, times: dict[str, int] | None = None) -> dict[str, bytes]:
    """Read only bounded, regular UTF-8 plan artifacts. Never follow symlinks."""
    items: dict[str, bytes] = {}
    count = total = 0

    def walk(fd: int, prefix: str, depth: int) -> None:
        nonlocal count, total
        if not depth:
            raise fail("LIMIT", "Planning directory is too deeply nested.")
        with os.scandir(fd) as entries:
            for entry in entries:
                count += 1
                if count > MAX_ENTRIES:
                    raise fail("LIMIT", "Too many planning entries.")
                mode = entry.stat(follow_symlinks=False).st_mode
                if stat.S_ISLNK(mode) or not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
                    raise fail("SCOPE", "Linked or special planning entries are not supported.")
                if not PART.fullmatch(entry.name):
                    # GSD status caches/locks are not product planning artifacts.
                    if entry.name.startswith(".") and entry.is_file(follow_symlinks=False):
                        continue
                    raise fail("SCOPE", "A planning entry has an unsupported name.")
                file = f"{prefix}/{entry.name}"
                if stat.S_ISDIR(mode):
                    child = os.open(entry.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                    try:
                        walk(child, file, depth - 1)
                    finally:
                        os.close(child)
                elif entry.name.endswith((".md", ".json")):
                    child = os.open(entry.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
                    with os.fdopen(child, "rb") as source:
                        st = os.fstat(source.fileno())
                        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                            raise fail("SCOPE", "Linked or special planning entries are not supported.")
                        data = source.read(MAX_FILE + 1)
                    total += len(data)
                    if len(data) > MAX_FILE or total > MAX_TOTAL:
                        raise fail("LIMIT", "Planning text exceeds the bridge limit.")
                    data.decode("utf-8")
                    items[file] = data
                    if times is not None:
                        times[file] = st.st_mtime_ns
    try:
        fd = os.open(root / ".planning", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return items
    except OSError:
        raise fail("SCOPE", "A real workspace-local .planning directory is required.") from None
    try:
        walk(fd, ".planning", 8)
    except (OSError, UnicodeError):
        raise fail("SCOPE", "Planning directory changed or contains unreadable text.") from None
    finally:
        os.close(fd)
    return items


def revision(files: dict[str, bytes]) -> str:
    return text_digest(json.dumps([(name, text_digest(data)) for name, data in sorted(files.items())],
                                  separators=(",", ":")).encode())


def phase_path(files: dict[str, bytes], phase: str) -> tuple[str, str]:
    normalized = ".".join([phase.split(".")[0].zfill(2), *phase.split(".")[1:]])
    paths = {"/".join(parts[:3]) for name in files for parts in [name.split("/")]
             if len(parts) == 4 and parts[:2] == [".planning", "phases"]
             and parts[2].startswith(normalized + "-")}
    if len(paths) != 1:
        raise fail("PHASE", "Expected one known phase. Add it first and check status.")
    return (paths.pop(), normalized)


@functools.lru_cache(maxsize=8)
def require_node(node: str) -> None:
    try:
        version = subprocess.run([node, "--version"], env={"PATH": "/usr/bin:/bin"}, cwd=os.path.sep,
                                 text=True, capture_output=True, timeout=3, check=True).stdout.strip()
        major = re.fullmatch(r"v([0-9]+)[.][0-9]+[.][0-9]+", version)
        if not major or int(major.group(1)) < 24:
            raise ValueError
    except (OSError, ValueError, subprocess.SubprocessError):
        raise fail("UNAVAILABLE", "OpenGSD requires a supported Node 24+ runtime.", "runtime") from None


def _companion_output(node: str, entry: Path, *, cwd: Path, home: Path,
                      env: dict[str, str], requests: list[dict[str, Any]]) -> str:
    """Contain the official stdio adapter and its own gsd-tools subprocess.

    POSIX only, like the dir_fd/openat planning guard. Neither command nor
    timeout is supplied by the MCP caller. The spool is private and unlinked.
    """
    wire = "".join(json.dumps(req) + "\n" for req in requests).encode("utf-8")
    with tempfile.TemporaryFile(dir=home) as spool:
        with subprocess.Popen([node, str(entry)], cwd=cwd, env=env, stdin=subprocess.PIPE,
                              stdout=spool, stderr=subprocess.DEVNULL,
                              start_new_session=True) as proc:
            try:
                proc.communicate(input=wire, timeout=12)
            except BaseException:
                # The companion delegates to a second Node process with a
                # longer timeout. Stop only our private process group, then
                # reap the direct child before releasing the shadow/lock.
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                finally:
                    proc.wait()
                raise
            if proc.returncode:
                raise ValueError("companion failed")
        spool.seek(0)
        data = spool.read(2 * MAX_TOTAL + 1)
        if len(data) > 2 * MAX_TOTAL:
            raise ValueError("companion output")
        return data.decode("utf-8")


class Official:
    """Same stdio protocol as the pinned standalone companion; no command strings."""
    def __init__(self, home: Path, cwd: Path) -> None:
        self.cwd = cwd
        self.home = home
        node = shutil.which("node")
        self.node = str(Path(node).resolve()) if node else None
        self.package = RUNTIME / "node_modules" / "@opengsd" / "gsd-core"
        self.entry = self.package / "bin" / "gsd-mcp-server.js"
        try:
            package = json.loads((self.package / "package.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise fail("UNAVAILABLE", f"Install pinned OpenGSD {VERSION} via START-HERE.md.", "runtime") from None
        if package.get("name") != "@opengsd/gsd-core" or package.get("version") != VERSION or not self.entry.is_file() or not self.node:
            raise fail("UNAVAILABLE", f"Expected Node 24+ and OpenGSD Core {VERSION}.", "runtime")
        require_node(self.node)

    def raw(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        requests = [{"jsonrpc": "2.0", "id": 1, "method": "initialize",
                    "params": {"protocolVersion": PROTOCOL, "capabilities": {},
                               "clientInfo": {"name": "coding-tools-opengsd-bridge", "version": "1"}}},
                    {"jsonrpc": "2.0", "method": "notifications/initialized"},
                    {"jsonrpc": "2.0", "id": 2, "method": method, "params": params}]
        node = self.node
        assert node is not None
        env = {"PATH": os.pathsep.join([str(Path(node).parent), "/usr/bin", "/bin"]),
               "HOME": str(self.home), "TMPDIR": str(self.home), "XDG_CONFIG_HOME": str(self.home),
               "CI": "true", "NO_COLOR": "1", "GIT_CONFIG_NOSYSTEM": "1",
               "GIT_CONFIG_GLOBAL": os.devnull, "GIT_TERMINAL_PROMPT": "0",
               "GIT_CEILING_DIRECTORIES": str(self.cwd.parent), "GIT_OPTIONAL_LOCKS": "0"}
        try:
            stdout = _companion_output(node, self.entry, cwd=self.cwd, home=self.home,
                                       env=env, requests=requests)
            messages = {x["id"]: x for line in stdout.splitlines() if line
                        for x in [json.loads(line)] if x.get("id") in (1, 2)}
            if messages[1]["result"]["serverInfo"] != {"name": "gsd-core", "version": VERSION}:
                raise ValueError("companion version")
            result = messages[2].get("result")
            if not isinstance(result, dict) or result.get("isError"):
                raise fail("UPSTREAM", "The pinned OpenGSD operation declined. Check the planning inputs.", "runtime")
            return result
        except ToolFailure:
            raise
        except (OSError, KeyError, TypeError, ValueError, subprocess.TimeoutExpired):
            raise fail("UNAVAILABLE", "The pinned OpenGSD companion failed or timed out.", "runtime") from None

    def call(self, name: str, data: dict[str, Any]) -> str:
        return "".join(item["text"] for item in self.raw("tools/call", {"name": name, "arguments": data})
                       .get("content", []) if item.get("type") == "text")

    def invoke(self, family: str, subcommand: str = "", args: tuple[str, ...] = ()) -> str:
        return self.call("gsd_invoke_command", {"family": family, "subcommand": subcommand, "args": list(args)})

    def command(self, family: str, subcommand: str = "", args: tuple[str, ...] = ()) -> dict[str, Any]:
        try:
            result = json.loads(self.invoke(family, subcommand, args))
            if not isinstance(result, dict) or result.get("ok") is False or result.get("error"):
                raise ValueError
            return result
        except ValueError:
            raise fail("UPSTREAM", "OpenGSD did not confirm this planning operation.", "runtime") from None

    def write(self, relative: str, content: str) -> None:
        target = self.cwd / relative
        if not relative.startswith(".planning/") or ".." in Path(relative).parts:
            raise fail("SCOPE", "Plan artifact must be workspace-relative.")
        target.parent.mkdir(parents=True, exist_ok=True)
        self.call("gsd_write_state", {"path": str(target), "content": content})


def overview(api: Official) -> dict[str, Any]:
    data = api.command("progress", "json")
    fields = ("milestone_version", "milestone_name", "phase_scope", "total_plans", "total_summaries", "percent")
    return {**{key: data.get(key) for key in fields}, "phases":
            [{key: phase[key] for key in ("number", "name", "status", "plans", "summaries") if key in phase}
             for phase in data.get("phases", []) if isinstance(phase, dict)]}


def phase_details(api: Official, path: str, phase: str, verification: bytes | None) -> dict[str, Any]:
    plans = api.command("phase-plan-index", phase)
    records = plans.get("plans", [])
    passed = bool(verification and re.search(rb"(?m)^status: (?:passed|verified)\s*$",
                                              verification.split(b"---", 2)[1]
                                              if verification.startswith(b"---") and verification.count(b"---") >= 2 else b""))
    summaries = bool(records) and all(row.get("has_summary") is True for row in records)
    upstream = api.command("verification", "status", (path,))
    status = upstream.get("status")
    indeterminate = upstream.get("staleCheckIndeterminate") is True
    return {"phase": phase, "plan_count": len(records), "summaries_present": summaries,
            "verification_status": status,
            "verification_passed": passed and status == "passed" and not indeterminate,
            "ready_for_phase_close": passed and status == "passed" and summaries and not indeterminate,
            "gates_are_document_checks_not_executed_tests": True}


GATED_ACTIONS = frozenset({"put_summary", "put_verification", "complete_phase", "archive_milestone"})


def job_gates(runtime: Any, args: dict[str, Any]) -> dict[str, Any]:
    """Combine authoritative job records with, never in place of, upstream checks."""
    from . import workflow
    if runtime.job_store is None:
        raise fail("GATE", "Closure requires a stateful controller with independent job evidence.")
    return workflow.validate_closure(runtime.workspace.root, args, runtime.job_store)


def read_gates(runtime: Any, args: dict[str, Any], result: dict[str, Any]) -> None:
    from . import workflow
    action = args["action"]
    phase = action == "phase"
    close = ({"action": "complete_phase", "phase": args["phase"]} if phase else
             {"action": "archive_milestone", "version": args["version"]})
    key = "ready_for_phase_close" if phase else "ready"
    result["documents_ready"] = result[key]
    result[key] = False
    result["gates_are_document_checks_not_executed_tests"] = True
    result["job_evidence_required"] = True
    if runtime.job_store is None:
        result["job_gate"] = {"ready": False, "blockers": ["Stateful controller required."]}
        return
    root = runtime.workspace.root
    try:
        if phase:
            result["tasks"] = workflow.discover_tasks(root, args["phase"], runtime.job_store)
        report = workflow.closure_status(root, close, runtime.job_store)
        result["job_gate"] = report
        result[key] = bool(result["documents_ready"] and report["ready"])
    except ToolFailure as e:
        result["job_gate"] = {"ready": False, "blockers": [e.message]}


class Bridge:
    def __init__(self) -> None:
        self.lock = threading.Lock()

    def act(self, runtime: Any, args: dict[str, Any], write: bool) -> dict[str, Any]:
        action = verify_args(args, WRITE if write else READ)
        if action in ("catalog", "prompt", "resource", "artifacts", "artifact", "roadmap"):
            if runtime.endpoint is None or runtime.endpoint.role != "controller":
                raise fail("AUTH", "This read requires a dedicated controller.", "permission")
        with self.lock, tempfile.TemporaryDirectory(prefix="coding-tools-opengsd-") as dirname:
            outer = Path(dirname)
            cwd, home = outer / "work", outer / "home"
            cwd.mkdir()
            home.mkdir()
            times: dict[str,int] = {}
            before = snapshot(runtime.workspace.root, times)
            token = revision(before)
            if write and args["revision"] != token:
                raise fail("CONFLICT", "Planning changed. Read status and review the current revision.", "conflict")
            for rel, content in before.items():
                dest = cwd / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                # Existing operator config is never read by the companion or
                # changed in the real project; it may contain hooks/path settings.
                dest.write_bytes(ISOLATED_CONFIG if rel == CONFIG else content)
                # Preserve chronological evidence. Creating the shadow must not
                # make an old summary appear newer than its verifier report.
                os.utime(dest, ns=(times[rel], times[rel]))
            api = Official(home, cwd)
            report = None
            requested = args
            if action in GATED_ACTIONS:
                report = job_gates(runtime, requested)
                if action in ("put_summary", "put_verification"):
                    from .workflow import stamp_content
                    args = {**requested, "content": stamp_content(requested, report)}
            result = self.workflow(api, action, args, before)
            if action == "put_plan" and runtime.job_store is not None:
                from .workflow import discover_tasks
                tasks = discover_tasks(cwd, args["phase"], runtime.job_store)
                result["tasks"] = [t for t in tasks if t["plan"] == str(args["plan"]).zfill(2)]
                if not result["tasks"]:
                    raise fail("PLAN", "New plan is not present in the official index.")
            if action in ("phase", "milestone_preview"):
                read_gates(runtime, args, result)
            if action == "status":
                result["jobs_enabled"] = runtime.job_store is not None
                result["native_codex"] = "not_configured_no_fallback"
                result["closure_requires_independent_reviews"] = True
            if report is not None:
                if action == "complete_phase":
                    if "closure_artifact" not in report:
                        raise fail("GATE", "Missing signed closure receipt.")
                    artifact = report["closure_artifact"]
                    api.write(artifact["path"], artifact["content"])
                result["job_gate"] = report
            payload = {"ok": True, "action": action, "backend": {"name": "gsd-core", "version": VERSION,
                       "protocol": PROTOCOL}, "revision": token, "result": result,
                       "executor": "external_agent_only", "native_model_launched": False}
            if runtime.endpoint:
                payload["endpoint"] = runtime.endpoint.info()
                payload["executor"] = "external_host_jobs"
            if not write:
                if action in ("phase", "milestone_preview") and snapshot(runtime.workspace.root) != before:
                    raise fail("CONFLICT", "Planning changed during review. Read status again.", "conflict")
                return payload
            after = snapshot(cwd)
            if CONFIG in before:
                after[CONFIG] = before[CONFIG]
            elif action != "initialize":
                after.pop(CONFIG, None)
            edits: list[dict[str, Any]] = []
            for path in sorted(before.keys() | after.keys()):
                old, new = before.get(path), after.get(path)
                if old == new:
                    continue
                info: dict[str, Any] = {"path": path}
                if old is None:
                    info["action"] = "create"
                else:
                    info.update(action="delete" if new is None else "write", revision=text_digest(old))
                if new is not None:
                    info["content"] = new.decode()
                edits.append(info)
            dry_run = args.get("dry_run", True)
            claimed = {edit["path"] for edit in edits}
            unchanged = [{"action": "write", "path": path, "revision": text_digest(old), "content": old.decode()}
                         for path, old in sorted(before.items()) if path not in claimed]
            if len(edits) + len(unchanged) > MAX_CHANGES:
                raise fail("LIMIT", "The planning transaction exceeds the change limit.")
            current_times: dict[str,int] = {}
            if snapshot(runtime.workspace.root, current_times) != before or current_times != times:
                raise fail("CONFLICT", "Planning changed. No changes were applied.", "conflict")
            if report is not None and job_gates(runtime, requested) != report:
                raise fail("CONFLICT", "Job evidence changed before closure. Review again.", "conflict")
            if edits:
                receipt = runtime.apply_changes({"changes": edits + unchanged, "dry_run": dry_run})
                payload["_workspace_mutated"] = receipt["_workspace_mutated"]
            return {**payload, "dry_run": dry_run, "applied": bool(edits) and not dry_run,
                    "changed": [{"path": edit["path"], "action": edit["action"]} for edit in edits],
                    "revision": token if dry_run else revision(snapshot(runtime.workspace.root))}

    def workflow(self, api: Official, action: str, args: dict[str, Any],
                 before: dict[str, bytes]) -> dict[str, Any]:
        if action in ("catalog", "prompt", "resource"):
            from .catalog import query
            if action == "resource":
                return query(api, "resources/read", {"uri": args["uri"]})
            if action == "prompt":
                return query(api, "prompts/get", {"name": args["name"]})
            page = query(api, "resources/list", {"cursor": args["cursor"]} if "cursor" in args else {})
            if "cursor" not in args:
                page["prompts"] = query(api, "prompts/list", {})["prompts"]
                page["core_tools"] = [row["name"] for row in api.raw("tools/list", {})["tools"]]
                page["read_actions"] = list(READ)
                page["write_actions"] = list(WRITE)
                page["command_policy"] = "typed_actions_only"
            return page
        if action == "roadmap":
            return api.command("roadmap", "analyze")
        if action in ("artifacts", "artifact"):
            available = {k: text_digest(v) for k, v in before.items() if k.endswith(".md")}
            if action == "artifacts":
                return {"artifacts": available}
            path = args["artifact"]
            if path not in available:
                raise fail("SCOPE", "Use an indexed planning Markdown document.")
            value = api.call("gsd_read_state", {"path": str(api.cwd / path)})
            if text_digest(value.encode()) != available[path]:
                raise fail("UPSTREAM", "OpenGSD returned different artifact bytes.")
            return {"artifact": path, "sha256": available[path], "content": value}
        if action == "status":
            initial = api.command("init", "new-project")
            return {"planning_initialized": bool(initial.get("project_exists")), **overview(api)}
        if action == "workflow":
            name = args["workflow"]
            upstream = api.raw("prompts/get", {"name": name, "arguments": {"arguments": args.get("arguments", "")}})
            source = api.raw("resources/read", {"uri": "gsd://workflows/" + name + ".md"})
            # Keep exact official text and URI; the external agent decides what to execute.
            return {"workflow": name, "prompt": upstream, "source": source, "planning_scope": ".planning only"}
        if action == "initialize":
            initial = api.command("init", "new-project")
            if before or initial.get("project_exists"):
                raise fail("EXISTS", "Existing planning was not modified.")
            seed = {
                "PROJECT.md": f'# {args["name"]}\n\n## What This Is\n\n{args["goal"]}\n',
                "REQUIREMENTS.md": '# Requirements\n\n## v1.0 Requirements\n\n## Traceability\n\n| Requirement | Phase | Status |\n| --- | --- | --- |\n',
                "ROADMAP.md": f'# Roadmap: {args["name"]}\n\n## Milestones\n\n- Active: v1.0\n\n## Phases\n\n## Phase Details\n\n## Progress\n\n| Phase | Plans Complete | Status | Completed |\n| --- | --- | --- | --- |\n',
                "STATE.md": '# Project State\n\n## Current Position\n\nMilestone: v1.0\nStatus: Planning\n',
                "config.json": '{"commit_docs":false,"branching_strategy":"none"}\n',
            }
            for file, content in seed.items():
                api.write(".planning/" + file, content)
            return {"planning_initialized": bool(api.command("init", "new-project").get("project_exists"))}
        if ".planning/PROJECT.md" not in before:
            raise fail("UNINITIALIZED", "Initialize this workspace first.")
        if action == "add_phase":
            _ = api.invoke("phase", "add", (args["name"],))
            after = snapshot(api.cwd)
            # The upstream phase-add creates an empty directory. Preserve its
            # identity as a local context note when applying the file-only diff.
            new_dirs = sorted(p for p in (api.cwd / ".planning/phases").iterdir() if p.is_dir()
                              and not any(x.startswith(f".planning/phases/{p.name}/") for x in after))
            if len(new_dirs) != 1 or not PART.fullmatch(new_dirs[0].name):
                raise fail("PHASE", "OpenGSD did not yield one named phase.", "runtime")
            phase = new_dirs[0].name
            api.write(f".planning/phases/{phase}/{phase.split('-',1)[0]}-CONTEXT.md",
                      f'# {args["name"]}\n\nAwaiting the planned scope and evidence.\n')
            return {"phase_directory": ".planning/phases/" + phase}
        if action in ("milestone_preview", "archive_milestone"):
            target = args["version"]
            preview = api.command("milestone", "complete", (target, "--dry-run"))
            steps = overview(api)
            ready = (steps.get("milestone_version") == target and steps.get("total_plans", 0) > 0
                     and steps.get("total_plans") == steps.get("total_summaries")
                     and all(p.get("status") == "Complete" for p in steps["phases"]))
            details = {"version": target, "ready": ready, "stats": preview.get("stats"), "progress": steps}
            if action == "milestone_preview":
                return details
            if not ready or (not args.get("dry_run", True) and args.get("confirm") != target):
                raise fail("GATE", "Archive requires a complete verified milestone and its exact version confirmation.")
            api.invoke("milestone", "complete", (target, "--confirm"))
            if snapshot(api.cwd).get(".planning/MILESTONES.md") == before.get(".planning/MILESTONES.md"):
                raise fail("UPSTREAM", "OpenGSD did not produce a new milestone record.", "runtime")
            return details
        path, phase = phase_path(before, args["phase"])
        verify = f"{path}/{phase}-VERIFICATION.md"
        if action == "phase":
            return phase_details(api, path, phase, before.get(verify))
        if action == "complete_phase":
            details = phase_details(api, path, phase, before.get(verify))
            if not details["ready_for_phase_close"] or (not args.get("dry_run", True) and args.get("confirm") != args["phase"]):
                raise fail("GATE", "Close requires summaries, a passed verification and exact phase confirmation.")
            api.invoke("phase", "complete", (phase,))
            if snapshot(api.cwd).get(".planning/ROADMAP.md") == before.get(".planning/ROADMAP.md"):
                already_closed = api.command("roadmap", "analyze").get("roadmap_record", {}).get(str(int(phase)))
                if already_closed is not True or f"{path}/{phase}-RELAY-CLOSED.md" not in before:
                    raise fail("UPSTREAM", "OpenGSD did not update the roadmap when closing this phase.", "runtime")
            return details
        if action == "put_verification":
            existing = before.get(verify, b"").decode()
            declares = lambda text: bool(re.search(r"(?m)^covered_(?:files|digest):", text))
            content = args["content"]
            if declares(existing) and not (re.search(r"(?m)^covered_files:", content)
                                           and re.search(r"(?m)^covered_digest:", content)):
                raise fail("GATE", "Keep the existing verifier fingerprint contract. Do not downgrade a report to timestamp-only verification.")
            api.write(verify, content)
            return {"artifact": verify}
        plan = f"{path}/{phase}-{args['plan']:02}-PLAN.md"
        if action == "put_plan":
            if (plan.replace("-PLAN.md", "-SUMMARY.md") in before
                    or f"{path}/{phase}-RELAY-CLOSED.md" in before):
                raise fail("GATE", "Preserve summarized plans and closed phases. Use a new plan or phase.")
            api.write(plan, args["content"])
            try:
                valid = api.invoke("verify", "plan-structure", (plan,)).strip() == "valid"
            except ToolFailure:
                valid = False
            if not valid:
                raise fail("PLAN", "OpenGSD did not validate the plan structure; no source files changed.")
            return {"artifact": plan, "plan_valid": True}
        if plan not in before:
            raise fail("PLAN", "An existing plan is required before adding its summary.")
        summary = plan.replace("-PLAN.md", "-SUMMARY.md")
        api.write(summary, args["content"])
        return {"artifact": summary}
