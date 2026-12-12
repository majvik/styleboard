"""Role-separated, persisted OpenGSD work tickets. No shell, agent launcher or model API.

Only an operator-configured server owns a role; claims are capabilities, not
identity assertions. SQLite serializes transitions for all endpoint processes.
The machine checks here inspect artifacts, not arbitrary builds or app behavior.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sqlite3
import stat
import subprocess
import sys
import time
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any, Iterator

from . import opengsd

ACTIVE = ("queued", "running", "reviewing")
ROLE_ACTIONS = {
    "controller": frozenset({"enqueue", "cancel", "requeue", "list", "status"}),
    "worker": frozenset({"claim", "read", "write", "submit", "fail", "list", "status"}),
    "reviewer": frozenset({"claim", "read", "approve", "reject", "list", "status"}),
}
FIELDS = {
    "enqueue": {"phase", "plan", "task", "revision", "worker", "reviewers"},
    "requeue": {"job_id", "revision"}, "cancel": {"job_id", "reason"},
    "list": set(), "status": {"job_id"}, "claim": {"job_id"},
    "read": {"job_id", "lease", "path"}, "write": {"job_id", "lease", "path", "revision", "content"},
    **{action: {"job_id", "lease", "evidence"} for action in ("submit", "fail", "approve", "reject")},
}
ACTOR = re.compile(r"[a-z][a-z0-9_-]{0,63}")
HEX64 = re.compile(r"[0-9a-f]{64}")
MAX_FILE = 512 * 1024
MAX_FILES = 32
ACTOR_SPEC = {"type": "string", "pattern": ACTOR.pattern, "minLength": 1, "maxLength": 64}
JOBS_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["action"],
    "properties": {
        "action": {"type": "string", "enum": sorted(FIELDS)},
        "job_id": {"type": "string", "minLength": 32, "maxLength": 32},
        "lease": {"type": "string", "minLength": 64, "maxLength": 64,
                  "description": "Private claim secret. Never put this in notes, logs or evidence."},
        "phase": {"type": "string", "minLength": 2, "maxLength": 2, "description": "e.g. 01"},
        "plan": {"type": "string", "minLength": 2, "maxLength": 2, "description": "e.g. 01"},
        "task": {"type": "string", "minLength": 1, "maxLength": 2, "description": "1-based task number"},
        "digest": {"type": "string", "minLength": 64, "maxLength": 64,
                   "description": "Optional pinned workflow task digest from discovery."},
        "worker": ACTOR_SPEC,
        "reviewers": {"type": "array", "minItems": 2, "maxItems": 2, "items": ACTOR_SPEC},
        "timeout_seconds": {"type": "integer", "minimum": 5, "maximum": 86400},
        "revision": {"type": "string", "minLength": 7, "maxLength": 64,
                     "description": "Planning SHA256 at enqueue/requeue; file SHA256 or missing at write."},
        "path": {"type": "string", "minLength": 1, "maxLength": 512},
        "content": {"type": "string", "maxLength": MAX_FILE},
        "evidence": {"type": "string", "minLength": 1, "maxLength": 4000,
                     "description": "What you checked, observations, limitations. Not machine proof."},
        "reason": {"type": "string", "minLength": 1, "maxLength": 1000},
    },
}


class JobError(ValueError):
    """Report a bounded, safe error, never a secret, a path or a raw SQL diagnostic."""


def _check(condition: Any, reason: str) -> None:
    if not condition:
        raise JobError(reason)


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _validate(role: str, action: str, args: dict[str, Any]) -> None:
    _check(isinstance(action, str) and action in ROLE_ACTIONS[role], "Action not available for this role.")
    required = FIELDS[action]
    optional = {"timeout_seconds", "digest"} if action in ("enqueue", "requeue") else set()
    _check(required <= args.keys() <= required | optional, "Missing or unexpected job arguments.")
    for key, value in args.items():
        spec = JOBS_SCHEMA["properties"][key]
        if spec["type"] == "string":
            _check(isinstance(value, str) and spec.get("minLength", 0) <= len(value) <= spec["maxLength"],
                   "Invalid job field type or size.")
    for key, regex in (("job_id", r"[a-f0-9]{32}"), ("lease", HEX64), ("worker", ACTOR),
                       ("phase", r"(?!00)[0-9]{2}"), ("plan", r"(?!00)[0-9]{2}"), ("task", r"[1-9][0-9]?")):
        if key in args:
            _check(re.fullmatch(regex, args[key]), "Invalid job selector or identity.")
    if "revision" in args:
        _check(HEX64.fullmatch(args["revision"]) or (action == "write" and args["revision"] == "missing"),
               "Expected a current revision.")
    if "reviewers" in args:
        names = args["reviewers"]
        _check(isinstance(names, list) and len(names) == 2 and
               all(isinstance(n, str) and ACTOR.fullmatch(n) for n in names),
               "Expected two named reviewers.")
    ttl = args.get("timeout_seconds", 3600)
    _check(type(ttl) is int and 5 <= ttl <= 86400, "Use a timeout from 5 to 86400 seconds.")
    for field in ("evidence", "reason"):
        if field in args:
            text = args[field]
            _check(text.strip() and all(c.isprintable() or c in "\r\n\t" for c in text),
                   "Provide a non-empty, plain-text report.")
            _check(not re.search(r"(?i)\bbearer\s+|(?:token|password|api[_-]?key)\s*[=:]", text)
                   and ("lease" not in args or args["lease"] not in text), "Do not include credentials.")


def _paths(paths: list[str]) -> None:
    _check(isinstance(paths, list) and 1 <= len(paths) <= MAX_FILES, "Specify 1 to 32 exact text file paths.")
    seen: set[str] = set()
    for path in paths:
        _check(isinstance(path, str) and 1 <= len(path) <= 512, "Invalid source path.")
        parts = path.split("/")
        key = path.casefold()
        _check(len(parts) <= 24 and all(re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,126}", part)
                                       and not part.endswith(".") for part in parts),
               "Only normalized, non-hidden paths are supported.")
        _check(not any(part.casefold() in {"node_modules", "vendor", "credentials", "secrets", "dist",
                                           "build", "coverage", "coding-tools-mcp", "opengsd-runtime"}
                       for part in parts)
               and not re.search(r"(?i)(?:^|/)(?:credentials|secrets?|id_rsa|id_ed25519|env)(?:\.|$)"
                                 r"|\.(?:key|pem|p12|pfx|crt|cer|der|jks|kdbx|env)$", path),
               "That path is outside the job editing policy.")
        _check(key not in seen and all(not (key.startswith(p + "/") or p.startswith(key + "/"))
                                       for p in seen), "Ambiguous task file paths.")
        seen.add(key)


def _read(root: Path, relative: str) -> bytes | None:
    """Only vetted paths from _paths, using no-follow directory traversal."""
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            *directories, name = relative.split("/")
            for part in directories:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                os.close(fd)
                fd = child
            handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        except FileNotFoundError:
            return None
        with os.fdopen(handle, "rb") as stream:
            info = os.fstat(handle)
            _check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "Use regular, unlinked source files.")
            data = stream.read(MAX_FILE + 1)
            _check(len(data) <= MAX_FILE and b"\0" not in data, "Source must be UTF-8 text up to 512 KiB.")
            data.decode("utf-8")
            return data
    except (OSError, UnicodeError):
        raise JobError("Source unavailable. Use regular, unlinked UTF-8 files.") from None
    finally:
        os.close(fd)


def _files(root: Path, paths: list[str]) -> dict[str, str]:
    return {path: "missing" if (data := _read(root, path)) is None else _sha(data) for path in paths}


def _node_check(root: Path, ext: str, data: bytes) -> str:
    """Parse only. Node 24 --check does not itself strip type annotations."""
    executable = shutil.which("node")
    _check(executable, "The isolated Node runtime is required to parse JavaScript and TypeScript.")
    node = Path(executable).resolve(strict=True)
    _check(not node.is_relative_to(root), "Node must be installed outside the served workspace.")
    typed = ext in (".ts", ".mts", ".cts")
    kind = "commonjs" if ext in (".cjs", ".cts") else "module"
    # Only controlled arguments enter argv. Source bytes always travel on stdin.
    # No imports resolved from the target project; never evaluate the artifact.
    try:
        if typed:
            parser = ("const ts=require('node:module').stripTypeScriptTypes;"
                      "const input=require('node:fs').readFileSync(0,'utf8');"
                      "process.stdout.write(ts(input,{mode:'transform'}));")
            transformed = subprocess.run([str(node), "--no-warnings", "-e", parser],
                                         cwd=os.path.sep, env={}, input=data, timeout=4,
                                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=False)
            _check(transformed.returncode == 0 and len(transformed.stdout) <= 8 * MAX_FILE,
                   "Invalid or unsupported TypeScript syntax.")
            data = transformed.stdout
        result = subprocess.run([str(node), "--check", "--input-type=" + kind, "-"],
                                cwd=os.path.sep, env={}, input=data, timeout=4,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise JobError("Node parser unavailable or timed out.") from None
    _check(result.returncode == 0, "Invalid or unsupported JavaScript syntax.")
    return "node-ts" if typed else "node-js"


def _verify(root: Path, expected: dict[str, str]) -> dict[str, Any]:
    checks = {}
    for path, digest in expected.items():
        data = _read(root, path)
        if data is None or not data.strip() or _sha(data) != digest:
            raise JobError("A task file is missing, empty or changed. Reconcile before continuing.")
        check = "utf8"
        if path.lower().endswith((".py", ".pyi", ".json")):
            check = "json" if path.lower().endswith(".json") else "python-ast"
            # Parser only. No imports from the workspace, bytecode, user site or shell.
            parser = ("import json,sys;json.loads(sys.stdin.buffer.read().decode('utf-8'),"
                      "parse_constant=lambda _:sys.exit(1))" if check == "json" else
                      "import ast,sys;ast.parse(sys.stdin.buffer.read().decode('utf-8'))")
            try:
                result = subprocess.run([sys.executable, "-I", "-S", "-c", parser], cwd=os.path.sep,
                                        env={}, input=data, timeout=3, stdout=subprocess.DEVNULL,
                                        stderr=subprocess.DEVNULL, check=False)
            except (OSError, subprocess.TimeoutExpired):
                raise JobError("Static parser failed or timed out.") from None
            _check(result.returncode == 0, "Invalid Python or JSON syntax; correct the file before submission.")
        elif (path.lower().endswith((".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"))
              and not path.lower().endswith((".d.ts", ".d.mts", ".d.cts"))):
            check = _node_check(root, Path(path).suffix.lower(), data)
        checks[path] = {"check": check, "sha256": digest, "passed": True}
        if check == "utf8":
            checks[path]["syntax_checked"] = False
    return checks


class JobStore:
    """One role-bound endpoint. Use a single private, local state directory per workspace."""

    def __init__(self, root: Path, state_dir: Path, role: str, actor: str,
                 model: str = "gpt-6.3-astra", effort: str = "ultra", *, runtime: Any = None,
                 token_hash: str | None = None):
        _check(role in ROLE_ACTIONS and isinstance(actor, str) and ACTOR.fullmatch(actor),
               "Configure a role and a lowercase host-assigned actor.")
        _check(model in ("gpt-6.3-astra", "gpt-6.2-astra") and effort == "ultra",
               "This profile requires Astra 6.3 or 6.2, ultra, with no fallback.")
        self.root = Path(root).resolve(strict=True)
        self.runtime, self.role, self.actor = runtime, role, actor
        self.model, self.effort = model, effort
        _check(token_hash is None or HEX64.fullmatch(token_hash), "Invalid transport identity.")
        self._token_hash = token_hash
        state = Path(state_dir).expanduser()
        _check(not state.is_symlink() and not state.resolve().is_relative_to(self.root),
               "Choose a private state directory outside the workspace.")
        self.state_dir = state.resolve()
        self.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = self.state_dir.lstat()
        _check(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077,
               "State directory must be operator-owned and private (0700).")
        self.db = self.state_dir / "jobs.sqlite3"
        fd = os.open(self.db, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        try:
            meta = os.fstat(fd)
            _check(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and meta.st_uid == os.geteuid()
                   and not meta.st_mode & 0o077, "Unsafe job store. Choose a private operator directory.")
        finally:
            os.close(fd)
        self._identity = self._workspace_identity()
        with self._tx(setup=True) as db:
            db.execute("CREATE TABLE IF NOT EXISTS metadata (k TEXT PRIMARY KEY, v TEXT NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS actors (name TEXT PRIMARY KEY, role TEXT NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS endpoints (actor TEXT PRIMARY KEY, model TEXT NOT NULL,"
                       " token_hash TEXT UNIQUE)")
            db.execute("CREATE TABLE IF NOT EXISTS bearers (digest TEXT PRIMARY KEY, actor TEXT NOT NULL)")
            db.execute("""CREATE TABLE IF NOT EXISTS jobs (
                          seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, target TEXT NOT NULL,
                          state TEXT NOT NULL, deadline INTEGER NOT NULL, record TEXT NOT NULL,
                          prompts TEXT NOT NULL)""")
            db.execute("CREATE INDEX IF NOT EXISTS target_history ON jobs(target,seq)")
            db.execute("CREATE INDEX IF NOT EXISTS active_jobs ON jobs(state,deadline)")
            db.execute("INSERT OR IGNORE INTO metadata VALUES('workspace',?)", (self._identity,))
            db.execute("INSERT OR IGNORE INTO metadata VALUES('key',?)", (secrets.token_hex(32),))
            self._assert_db(db)
            self._seal_key = bytes.fromhex(db.execute("SELECT v FROM metadata WHERE k='key'").fetchone()[0])
            self._bind(db, actor, role)
            if token_hash:
                db.execute("INSERT OR IGNORE INTO bearers VALUES(?,?)", (token_hash, actor))
                _check(db.execute("SELECT actor FROM bearers WHERE digest=?", (token_hash,)).fetchone()[0] == actor,
                       "One bearer cannot identify multiple actors.")
                db.execute("UPDATE endpoints SET token_hash=? WHERE actor=?", (token_hash, actor))
            if role == "controller":
                _check(db.execute("SELECT count(*) FROM actors WHERE role='controller'").fetchone()[0] == 1,
                       "Only one controller identity is allowed for this workspace.")

    def _workspace_identity(self) -> str:
        info = self.root.lstat()
        _check(stat.S_ISDIR(info.st_mode), "Workspace identity changed.")
        return _sha(f"{self.root}\n{info.st_dev}\n{info.st_ino}".encode())

    def _assert_db(self, db: sqlite3.Connection) -> None:
        row = db.execute("SELECT v FROM metadata WHERE k='workspace'").fetchone()
        _check(row and row[0] == self._identity == self._workspace_identity(),
               "State belongs to a different workspace or root identity changed.")

    def _bind(self, db: sqlite3.Connection, name: str, role: str) -> None:
        db.execute("INSERT OR IGNORE INTO actors VALUES(?,?)", (name, role))
        _check(db.execute("SELECT role FROM actors WHERE name=?", (name,)).fetchone()[0] == role,
               "An actor cannot switch roles.")
        db.execute("INSERT OR IGNORE INTO endpoints(actor,model) VALUES(?,?)", (name, self.model))
        _check(db.execute("SELECT model FROM endpoints WHERE actor=?", (name,)).fetchone()[0] == self.model,
               "An actor cannot switch models; all job actors must match.")

    @contextmanager
    def _tx(self, *, setup: bool = False) -> Iterator[sqlite3.Connection]:
        try:
            with closing(sqlite3.connect(self.db, timeout=10)) as db, db:
                db.execute("PRAGMA trusted_schema = OFF")
                db.execute("PRAGMA max_page_count = 131072")
                db.execute("BEGIN IMMEDIATE")
                if not setup:
                    self._assert_db(db)
                    _check(db.execute("SELECT v FROM metadata WHERE k='key'").fetchone()[0] ==
                           self._seal_key.hex(), "Job store changed. Restart the endpoint.")
                    if self._token_hash:
                        bound = db.execute("SELECT token_hash FROM endpoints WHERE actor=?", (self.actor,)).fetchone()
                        _check(bound and bound[0] == self._token_hash, "Endpoint credentials rotated. Restart.")
                    # Persist expiry even for a request subsequently rejected as stale.
                    rows = db.execute("SELECT record FROM jobs WHERE state IN (?,?,?) AND deadline<=?",
                                      (*ACTIVE, int(time.time()))).fetchall()
                    if rows:
                        for (raw,) in rows:
                            job = json.loads(raw)
                            job["state"] = "expired"
                            self._save(db, job)
                        db.commit()
                        db.execute("BEGIN IMMEDIATE")
                yield db
        except (sqlite3.Error, OSError):
            raise JobError("Workspace or private job store unavailable. Check permissions and retry.") from None

    def ensure_current(self) -> None:
        """Fence stale endpoint instances before serving any planning operations."""
        with self._tx():
            pass

    def seal(self, data: bytes) -> str:
        """Local workflow receipt signing. Never exposed as an MCP action."""
        _check(self.role == "controller", "Only the controller issues workflow receipts.")
        return hmac.digest(self._seal_key, b"opengsd-receipt-v1\0" + data, "sha256").hex()

    @staticmethod
    def _save(db: sqlite3.Connection, job: dict[str, Any]) -> None:
        if job["state"] not in ACTIVE:
            job["leases"].clear()
        db.execute("UPDATE jobs SET state=?,record=? WHERE id=?",
                   (job["state"], json.dumps(job), job["job_id"]))
        if job["state"] not in ACTIVE:
            db.execute("UPDATE jobs SET prompts='{}' WHERE id=?", (job["job_id"],))

    def _assigned(self, job: dict[str, Any]) -> bool:
        if self.role == "controller":
            return job["controller"] == self.actor
        if self.role == "worker":
            return job["worker"] == self.actor
        return self.actor in job["reviewers"]

    def _get(self, db: sqlite3.Connection, job_id: str) -> dict[str, Any]:
        row = db.execute("SELECT record FROM jobs WHERE id=?", (job_id,)).fetchone()
        job = json.loads(row[0]) if row else None
        _check(job and self._assigned(job), "No such job assigned to this actor.")
        return job

    def _public(self, job: dict[str, Any]) -> dict[str, Any]:
        result = {k: v for k, v in job.items() if k != "leases"}
        if self.role == "reviewer" and job["state"] == "reviewing":
            # Make cross-checks independent; disclose peer conclusions only once closed.
            result["evidence"] = [e for e in job["evidence"]
                                  if e["role"] != "reviewer" or e["actor"] == self.actor]
        return {"ok": True, **result}

    def _enqueue(self, args: dict[str, Any], retry: bool) -> dict[str, Any]:
        from .workflow import resolve_task
        previous = None
        if retry:
            with self._tx() as db:
                previous = self._get(db, args["job_id"])
                _check(previous["state"] not in ACTIVE, "Cancel active work before requeue.")
                args = {**{k: previous[k] for k in ("phase", "plan", "task", "worker", "reviewers",
                                                     "timeout_seconds")}, **args}
        phase, plan, task = (args[key] for key in ("phase", "plan", "task"))
        worker, reviewers = args["worker"], list(args["reviewers"])
        _check(len({worker, self.actor, *reviewers}) == 4, "Controller, worker and reviewers must be distinct.")
        options: dict[str, Any] = {"job_store": self}
        if previous and (previous["state"] == "accepted" or previous.get("recheck")):
            options["recheck"] = True
        # Resolve through the official companion outside the SQLite write lock.
        resolved = resolve_task(self.root, phase, plan, task, **options)
        _check("digest" not in args or args["digest"] == resolved["digest"], "Workflow digest changed.")
        paths = resolved["allowed_paths"]
        _paths(paths)
        prompts = json.dumps({k: resolved[k] for k in ("text", "execute_prompt", "verify_prompt")},
                             ensure_ascii=False)
        _check(len(prompts.encode()) <= 1024 * 1024, "Workflow instructions too large.")
        target = f"{phase}/{plan}/{task}"
        with self._tx() as db:
            current = opengsd.snapshot(self.root)
            _check(opengsd.revision(current) == args["revision"] == resolved["revision"]
                   and resolved["path"] in current and _sha(current[resolved["path"]]) == resolved["plan_sha256"],
                   "Planning changed. Read the current revision, then requeue.")
            recent = db.execute("SELECT id,state FROM jobs WHERE target=? ORDER BY seq DESC LIMIT 1",
                                (target,)).fetchone()
            if previous:
                _check(recent and recent[0] == previous["job_id"] and recent[1] not in ACTIVE,
                       "Only the latest closed attempt can be requeued.")
            elif recent:
                _check(recent[1] not in ACTIVE and self._get(db, recent[0])["digest"] != resolved["digest"],
                       "Task already queued. Requeue the latest closed attempt explicitly.")
            busy = db.execute("SELECT record FROM jobs WHERE state IN (?,?,?)", ACTIVE).fetchall()
            _check(len(busy) < 32, "Too many active jobs.")
            for (raw,) in busy:
                prior = json.loads(raw)
                for path in paths:
                    for other in prior["files"]:
                        a, b = path.casefold(), other.casefold()
                        _check(a != b and not a.startswith(b + "/") and not b.startswith(a + "/"),
                               "An active job owns a conflicting path.")
            self._bind(db, worker, "worker")
            for reviewer in reviewers:
                self._bind(db, reviewer, "reviewer")
            baseline = _files(self.root, paths)
            same_task = bool(previous and previous["digest"] == resolved["digest"]
                             and set(previous["files"]) == set(baseline))
            # Reuse an interrupted edit, never a verdict, only if persisted
            # fingerprints still match. Every new ticket needs both reviews.
            resume = bool(same_task and previous["state"] in ("expired", "cancelled", "failed")
                          and previous["files"] == baseline and (previous["baseline"] != baseline
                                                                 or previous.get("resume")))
            _check(not options.get("recheck") or same_task,
                   "The plan changed. A fresh task is required, not a recheck.")
            now, timeout = int(time.time()), args.get("timeout_seconds", 3600)
            job = {
                "job_id": secrets.token_hex(16), "state": "queued", "created_at": now,
                "deadline": now + timeout, "timeout_seconds": timeout,
                "previous": previous["job_id"] if previous else None, "recheck": bool(options.get("recheck")),
                "resume": resume,
                "controller": self.actor, "worker": worker, "reviewers": reviewers,
                "phase": phase, "plan": plan, "task": task, "path": resolved["path"],
                "digest": resolved["digest"], "plan_sha256": resolved["plan_sha256"],
                "planning_revision": args["revision"],
                "model": self.model, "effort": self.effort, "provider": "external_host",
                "model_source": "operator_configuration", "native_model_launched": False,
                "baseline": baseline, "files": dict(baseline), "leases": {}, "edits": [],
                "machine_checks": {}, "evidence": [], "evidence_source": "agent_report",
            }
            db.execute("INSERT INTO jobs(id,target,state,deadline,record,prompts) VALUES(?,?,?,?,?,?)",
                       (job["job_id"], target, job["state"], job["deadline"], json.dumps(job), prompts))
            return self._public(job)

    def _claim(self, db: sqlite3.Connection, job: dict[str, Any]) -> dict[str, Any]:
        worker = self.role == "worker"
        _check(job["state"] == ("queued" if worker else "reviewing"), "Job is not claimable in this role.")
        _check(self.actor not in job["leases"], "This actor already claimed the job.")
        token = secrets.token_hex(32)
        job["leases"][self.actor] = {"hash": _sha(token.encode()), "read": [], "at": int(time.time())}
        if worker:
            job["state"] = "running"
        prompts = json.loads(db.execute("SELECT prompts FROM jobs WHERE id=?", (job["job_id"],)).fetchone()[0])
        key = "execute_prompt" if worker else "verify_prompt"
        return {"lease": token, "text": prompts["text"], key: prompts[key]}

    def _io(self, action: str, job: dict[str, Any], args: dict[str, Any],
            ticket: dict[str, Any]) -> dict[str, Any]:
        path = args["path"]
        _check(path in job["files"], "Path is outside this exact task.")
        digest = job["files"][path]
        if action == "read":
            data = _read(self.root, path)
            _check(("missing" if data is None else _sha(data)) == digest, "File changed; reconcile and requeue.")
            if path not in ticket["read"]:
                ticket["read"].append(path)
            return {"content": data.decode("utf-8") if data is not None else "", "revision": digest,
                    "exists": data is not None}
        _check(self.runtime and self.runtime.workspace.root == self.root, "A matching Coding Tools runtime is required.")
        _check(path in ticket["read"] and digest == args["revision"], "Read this file and supply its exact revision.")
        _check(len(job["edits"]) < 128, "Edit budget exhausted. Reconcile and requeue.")
        _check(args["lease"] not in args["content"], "Never write the lease into the workspace.")
        data = args["content"].encode("utf-8")
        _check(len(data) <= MAX_FILE and b"\0" not in data, "Use UTF-8 text up to 512 KiB.")
        change = {"action": "create", "path": path, "content": args["content"]}
        if digest != "missing":
            change.update(action="write", revision=digest)
        _check(self.runtime.workspace.resolve_for_write(path).display == path, "Unexpected workspace resolution.")
        _check(int(time.time()) < job["deadline"], "The job timed out.")
        result = self.runtime.apply_changes({"changes": [change], "dry_run": False})
        _check(_read(self.root, path) == data, "File verification failed. Reconcile before requeue.")
        new = _sha(data)
        job["files"][path] = new
        if new != digest:
            job["edits"].append({"path": path, "before": digest, "after": new, "actor": self.actor,
                                 "at": int(time.time())})
        return {"revision": new, "affected_files": result["affected_files"], "_workspace_mutated": new != digest}

    def _report(self, action: str, job: dict[str, Any], evidence: str,
                ticket: dict[str, Any]) -> None:
        if action in ("submit", "approve"):
            _check(set(job["files"]) == set(ticket["read"]), "Read every task file before submitting or approving.")
            if action == "submit":
                _check(job["baseline"] != job["files"] or job["recheck"] or job["resume"],
                       "No net change through the scoped writer; report failure instead.")
                job["machine_checks"] = _verify(self.root, job["files"])
                job["state"] = "reviewing"
            else:
                _check(_verify(self.root, job["files"]) == job["machine_checks"], "Machine check changed.")
                _check(all(e["evidence"].strip() != evidence.strip() for e in job["evidence"]),
                       "Provide an independent review, not a duplicate report.")
        else:
            job["state"] = "failed" if action == "fail" else "rejected"
        _check(int(time.time()) < job["deadline"], "The job timed out.")
        ticket["hash"] = None
        job["evidence"].append({"actor": self.actor, "role": self.role, "outcome": action,
                                "evidence": evidence, "at": int(time.time())})
        if action == "approve":
            approved = {e["actor"] for e in job["evidence"] if e["outcome"] == "approve"}
            if approved == set(job["reviewers"]):
                job["state"] = "accepted"

    def run(self, action: str, **args: Any) -> dict[str, Any]:
        _validate(self.role, action, args)
        if action in ("enqueue", "requeue"):
            return self._enqueue(args, action == "requeue")
        with self._tx() as db:
            if action == "list":
                rows = db.execute("SELECT record FROM jobs ORDER BY seq DESC")
                jobs = []
                for (raw,) in rows:
                    job = json.loads(raw)
                    if self._assigned(job):
                        jobs.append({k: job[k] for k in ("job_id", "state", "phase", "plan", "task",
                                                         "created_at", "deadline", "worker", "reviewers")})
                    if len(jobs) == 100:
                        break
                return {"ok": True, "jobs": jobs, "limit": 100}
            job = self._get(db, args["job_id"])
            if action == "status":
                return self._public(job)
            _check(job["state"] in ACTIVE and int(time.time()) < job["deadline"], "Job is closed or expired.")
            extra: dict[str, Any] = {}
            if action == "cancel":
                job["state"] = "cancelled"
                job["evidence"].append({"actor": self.actor, "role": self.role, "outcome": action,
                                        "evidence": args["reason"], "at": int(time.time())})
            else:
                _check(self.model == job["model"] and self.effort == job["effort"],
                       "Configured model or effort does not match the ticket. No fallback.")
                if action != "claim":
                    ticket = job["leases"].get(self.actor)
                    _check(ticket and ticket["hash"] and hmac.compare_digest(
                        ticket["hash"], _sha(args["lease"].encode())), "Invalid or spent claim.")
                    _check(job["state"] == ("running" if self.role == "worker" else "reviewing"),
                           "Job is not active for this role.")
                if action not in ("fail", "reject"):
                    _check(opengsd.revision(opengsd.snapshot(self.root)) == job["planning_revision"],
                           "Planning changed. Cancel and requeue from the current planning revision.")
                    _check(_files(self.root, list(job["files"])) == job["files"],
                           "Source changed externally. Reconcile, cancel and requeue.")
                if action == "claim":
                    extra = self._claim(db, job)
                elif action in ("read", "write"):
                    extra = self._io(action, job, args, ticket)
                else:
                    self._report(action, job, args["evidence"], ticket)
            self._save(db, job)
            return {**self._public(job), **extra}

    def attest(self, phase: str, plan: str, task: str, digest: str) -> dict[str, Any]:
        """Attest the current attempt, allowing only reviewed file successors.

        An older phase may share a file with a later phase. Do not silently drop
        its proof: every changed digest must trace through later accepted jobs.
        """
        _check(self.role == "controller", "Only the controller checks workflow gates.")
        with self._tx() as db:
            row = db.execute("SELECT seq,record FROM jobs WHERE target=? ORDER BY seq DESC LIMIT 1",
                             (f"{phase}/{plan}/{task}",)).fetchone()
            _check(row, "Task has no accepted job.")
            job = json.loads(row[1])
            _check(self._assigned(job) and job["digest"] == digest and job["state"] == "accepted",
                   "Latest task attempt was not accepted for this plan digest.")
            _check({e["actor"] for e in job["evidence"] if e["outcome"] == "approve"} == set(job["reviewers"])
                   and len(set(job["reviewers"])) == 2 and job["worker"] not in job["reviewers"],
                   "Two independent approvals are required.")
            plans = opengsd.snapshot(self.root)
            _check(job["path"] in plans and _sha(plans[job["path"]]) == job["plan_sha256"],
                   "Plan changed since approval.")
            current = dict(job["files"])
            lineage = []
            for (record,) in db.execute("SELECT record FROM jobs WHERE seq>? ORDER BY seq", (row[0],)):
                later = json.loads(record)
                overlap = current.keys() & later["files"].keys()
                if not overlap:
                    continue
                _check(later["state"] not in ACTIVE, "A later job is editing approved files.")
                if later["state"] != "accepted":
                    continue
                for path in sorted(overlap):
                    _check(current[path] == later["baseline"][path], "File history includes an unreviewed change.")
                    current[path] = later["files"][path]
                lineage.append(later["job_id"])
            checks = _verify(self.root, current)
            if not lineage:
                _check(checks == job["machine_checks"], "Machine check no longer matches approved bytes.")
            return {**self._public(job), "successors": lineage, "current_files": current}
