"""Isolated macOS/Linux launcher. No service changes, global installs or tunnel setup."""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import hashlib
import http.client
import json
import os
import platform
import re
import runpy
import secrets
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1]
CODING_TOOLS = {
    "server_info", "check_exec_environment", "read_file", "list_dir", "list_files", "search_text",
    "apply_patch", "apply_changes", "exec_command", "write_stdin", "kill_command", "read_output",
    "git_status", "git_diff", "git_log", "git_show", "git_blame", "view_image",
}
ROLES = {"controller": "controller", "worker": "worker", "reviewer-a": "reviewer", "reviewer-b": "reviewer"}
LOOPBACK = "127.0.0.1"
NODE = "v24.24.0"
NPM = "11.21.3"
# https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
ARCHIVES = {
    ("Darwin", "arm64"): ("darwin-arm64", "b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960"),
    ("Darwin", "x86_64"): ("darwin-x64", "9f749d88dc6e897408052afabe47634f9543b3f79a1e019324cbc8adba4c4862"),
    ("Linux", "x86_64"): ("linux-x64", "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17"),
}
PINS = {
    "opengsd-runtime/package.json": "0ec76ce2aef4bf60a5cba58f34bcc78c64916d958f35c59b9175283cfe472307",
    "opengsd-runtime/package-lock.json": "bf658a9bb3bd42dfc94e505d6d5546632ce97439836576ecadead3a63736b1a4",
    "requirements-fork.txt": "27c37b9193d0914bffb1c411d8f02ef39e73017e6067b60d1ce4ae2135018056",
}


class Stop(RuntimeError):
    """Only operator-safe messages, never child process output or RPC bodies."""


def need(condition, reason):
    if not condition:
        raise Stop(reason)


def info(message):
    print(message, flush=True)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def overlaps(left, right):
    return left.is_relative_to(right) or right.is_relative_to(left)


def private(folder):
    folder.mkdir(mode=0o700, exist_ok=True)
    st = folder.lstat()
    need(stat.S_ISDIR(st.st_mode) and st.st_uid == os.getuid() and stat.S_IMODE(st.st_mode) == 0o700,
         f"Private directory must be operator-owned, not linked, mode 0700: {folder}")
    return folder


def secret(path):
    if not path.exists():
        with path.open("x", encoding="ascii") as f:
            os.fchmod(f.fileno(), 0o600)
            f.write(secrets.token_urlsafe(32) + "\n")
    st = path.lstat()
    need(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and st.st_nlink == 1
         and stat.S_IMODE(st.st_mode) == 0o600 and st.st_size == 44,
         f"Invalid private credential; check owner, type and mode 0600: {path.name}")
    token = path.read_text(encoding="ascii")
    need(re.fullmatch(r"[A-Za-z0-9_-]{43}\n", token), f"Invalid private credential: {path.name}")
    return token.rstrip()


def workspace_and_home(workspace, runtime):
    need(workspace and workspace.is_absolute() and workspace.is_dir() and not workspace.is_symlink(),
         "Pass --workspace with an existing absolute, non-linked repository directory.")
    ws = workspace.resolve(strict=True)
    home = Path.home().resolve()
    need(len(ws.parts) >= 3 and not home.is_relative_to(ws), "Do not serve /, a system root or a home directory.")
    need(not overlaps(SOURCE, ws) and not Path(sys.executable).resolve().is_relative_to(ws),
         "Use an operator copy and Python outside the served repository. See START-HERE.md.")
    if runtime:
        need(runtime.is_absolute() and not runtime.is_symlink(), "Use an absolute, non-linked private --runtime.")
        base = runtime.resolve()
    else:
        base = home / ".styleboard-mcp" / sha(os.fsencode(ws))[:20]
    need(not overlaps(base, ws) and not overlaps(base, SOURCE), "The private runtime must be outside source and workspace.")
    if not runtime:
        private(base.parent)
    private(base)
    return ws, base


def environment(home, bindir=None, installer=False):
    # No inherited MCP, Python, git, model or npm credentials/configuration in served processes.
    paths = ([str(bindir)] if bindir else []) + ["/usr/bin", "/bin"]
    env = {"HOME": str(home), "PATH": os.pathsep.join(paths), "TMPDIR": str(home),
           "CI": "true", "DO_NOT_TRACK": "1", "CODING_TOOLS_MCP_TELEMETRY": "off",
           "PYTHONNOUSERSITE": "1", "PYTHONUTF8": "1", "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": os.devnull, "GIT_TERMINAL_PROMPT": "0"}
    if installer:
        for name in ("HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "PIP_PROXY", "PIP_CERT",
                     "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "NPM_CONFIG_PROXY", "NPM_CONFIG_HTTPS_PROXY"):
            if name in os.environ:
                env[name] = os.environ[name]
        env.update(PIP_CONFIG_FILE=os.devnull, PIP_DISABLE_PIP_VERSION_CHECK="1",
                   NPM_CONFIG_USERCONFIG=os.devnull, NPM_CONFIG_UPDATE_NOTIFIER="false")
    return env


def run(argv, cwd, env, step, timeout=180):
    result = subprocess.run(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=timeout, check=False)
    need(not result.returncode, f"{step} failed (exit {result.returncode}).")
    return result.stdout.decode("utf-8").strip()


def versions(directory, home):
    node, npm = directory / "node", directory / "npm"
    if not (node.is_file() and npm.is_file()):
        return False
    env = environment(home, directory)
    return (run([node, "--version"], home, env, "Node version", 10) == NODE and
            run([node, npm.resolve(), "--version"], home, env, "npm version", 10) == NPM)


def node_bin(root, ws, fetch, *, private_node=False):
    home = private(root / "install-home")
    local = None if private_node else shutil.which("node")
    if local:
        path = Path(local).resolve().parent
        if not any((path / x).resolve().is_relative_to(parent) for x in ("node", "npm")
                   for parent in (ws, SOURCE)) and versions(path, home):
            return path
    target = root / NODE
    if not target.exists():
        need(fetch, f"Need Node {NODE} + npm {NPM}. Re-run with --fetch-node for a pinned private copy.")
        platform_id = (platform.system(), platform.machine())
        need(platform_id in ARCHIVES, "No verified archive for this platform. Supply matching Node + npm in PATH.")
        flavor, digest = ARCHIVES[platform_id]
        name = f"node-{NODE}-{flavor}"
        info(f"Fetching private {name} from nodejs.org; global Node is unchanged.")
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            archive = Path(tmp) / "node.tar.xz"
            with urllib.request.urlopen(f"https://nodejs.org/dist/{NODE}/{name}.tar.xz", timeout=60) as res:
                data = res.read(80 * 1024 * 1024)
            need(sha(data) == digest, "Node SHA-256 mismatch; nothing extracted.")
            archive.write_bytes(data)
            with tarfile.open(archive, "r:xz") as tar:
                tar.extractall(tmp, filter="data")
            (Path(tmp) / name).rename(target)
    need(not target.is_symlink() and versions(target / "bin", home), "Private Node/npm version mismatch.")
    return target / "bin"


def install(root, ws, fetch, *, private_node=False):
    files = {}
    for rel in [*PINS, *sorted(str(path.relative_to(SOURCE)) for path in (SOURCE / "coding_tools_mcp").glob("*.py"))]:
        path = SOURCE / rel
        need(path.is_file() and path.resolve() == path, f"Missing or linked release file: {rel}")
        files[rel] = path.read_bytes()
        if rel in PINS:
            need(sha(files[rel]) == PINS[rel], f"Dependency lock digest mismatch: {rel}")
    need("coding_tools_mcp/server.py" in files, "Incomplete fork release.")
    bindir = node_bin(root, ws, fetch, private_node=private_node)
    info(f"Python {platform.python_version()}, Node {NODE}, npm {NPM}, Core 1.24.0, PyJWT 2.13.0")
    release = sha(json.dumps([sys.version, str(Path(sys.executable).resolve()), str(bindir),
                              {name: sha(data) for name, data in files.items()}], sort_keys=True).encode())
    packages = private(root / "releases")
    target = packages / release
    marker = target / ".ready"
    if not marker.is_file():
        # venv must stay at the original path; isolate interrupted installs instead of reusing them.
        if target.exists():
            target.rename(packages / f"incomplete-{secrets.token_hex(8)}")
        private(target)
        for rel, data in files.items():
            dest = target / rel
            dest.parent.mkdir(mode=0o700, exist_ok=True)
            dest.write_bytes(data)
        env = environment(root / "install-home", bindir, installer=True)
        info("Preparing isolated venv and npm lock (lifecycle scripts off).")
        run([sys.executable, "-I", "-m", "venv", "venv"], target, env, "Python venv/ensurepip")
        run([target / "venv/bin/python", "-I", "-m", "pip", "install", "--no-input", "--require-hashes",
             "--only-binary=:all:", "--no-deps", "-r", "requirements-fork.txt"], target, env,
            "PyJWT wheel: verify access to pypi.org and files.pythonhosted.org")
        run([bindir / "node", (bindir / "npm").resolve(), "ci", "--omit=optional", "--ignore-scripts",
             "--no-audit", "--no-fund", "--fetch-retries=1"], target / "opengsd-runtime", env,
            "npm ci: verify access to registry.npmjs.org")
        marker.write_text(release)
    private(target)
    need(marker.read_text() == release and all((target / rel).read_bytes() == data for rel, data in files.items()),
         "Private installation changed. Quarantine that release and reinstall.")
    py = target / "venv/bin/python"
    need(run([py, "-I", "-c", "import jwt;print(jwt.__version__)"], target,
             environment(root / "install-home", bindir), "PyJWT import") == "2.13.0", "Unexpected PyJWT version.")
    info("Release " + release[:16])
    return target, bindir


def ports(base):
    out = {}
    need(not base or 1024 <= base <= 65532, "Base port must be 1024..65532.")
    with contextlib.ExitStack() as stack:
        for actor in ROLES:
            sock = stack.enter_context(socket.socket())
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            port = base + len(out) if base else 0
            try:
                sock.bind((LOOPBACK, port))
                sock.listen(1)
            except OSError:
                raise Stop(f"Port {port} unavailable. Choose a free --port block; do not stop the old service.") from None
            out[actor] = sock.getsockname()[1]
    return out


class Client:
    def __init__(self, process, port, actor, token):
        self.process, self.port, self.actor, self._token = process, port, actor, token
        self.request_id = 0

    def request(self, method, params, *, auth=None):
        need(self.process.poll() is None, f"{self.actor} stopped before {method}.")
        self.request_id += 1
        data = {"jsonrpc": "2.0", "method": method, "params": params}
        if not method.startswith("notifications/"):
            data["id"] = self.request_id
        headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                   "MCP-Protocol-Version": "2025-11-25"}
        credential = self._token if auth is None else auth
        if credential:
            headers["Authorization"] = "Bearer " + credential
        with contextlib.closing(http.client.HTTPConnection(LOOPBACK, self.port, timeout=60)) as conn:
            conn.request("POST", "/mcp", json.dumps(data).encode(), headers)
            reply = conn.getresponse()
            raw = reply.read(4 * 1024 * 1024).decode()
        need(self._token not in raw, "Private bearer unexpectedly reflected.")
        if auth is not None:
            need(reply.status == 401, f"{self.actor} did not reject missing or incorrect bearer.")
            return
        need(reply.status in (200, 202), f"{self.actor} {method}: HTTP {reply.status}")
        if "id" not in data:
            return
        if "event-stream" in reply.getheader("Content-Type", ""):
            raw = next((line[5:].strip() for line in raw.splitlines() if line.startswith("data:")), "")
        msg = json.loads(raw)
        need(msg.get("id") == self.request_id and "result" in msg, f"{self.actor} {method}: JSON-RPC failed.")
        return msg["result"]

    def call(self, tool, action, **args):
        reply = self.request("tools/call", {"name": tool, "arguments": {"action": action, **args}})
        result = reply.get("structuredContent", {})
        code = (result.get("error") or {}).get("code", "")
        code = code if re.fullmatch(r"[A-Z_]{1,48}", code) else "check tool inputs"
        need(not reply.get("isError") and result.get("ok"), f"{self.actor}: {tool}/{action}: {code}.")
        return result

    def job(self, action, **args):
        return self.call("opengsd_jobs", action, **args)

    def verify(self, other, *, controller_coding_tools=False):
        self.request("tools/list", {}, auth="")
        self.request("tools/list", {}, auth=other)
        self.request("initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                                    "clientInfo": {"name": "styleboard-operator", "version": "2"}})
        self.request("notifications/initialized", {})
        tools = {item["name"] for item in self.request("tools/list", {})["tools"]}
        expected = {"opengsd_jobs"}
        if self.actor == "controller":
            expected.update({"opengsd_read", "opengsd_write"})
            if controller_coding_tools:
                expected.update(CODING_TOOLS)
        need(tools == expected, f"{self.actor}: unexpected tool catalog.")
        self.job("list")


@contextlib.contextmanager
def servers(release, bindir, ws, folder, endpoints, *, controller_coding_tools=False):
    roles = private(folder / "credentials")
    state = private(folder / "state")
    tokens = {name: secret(roles / (name + ".token")) for name in ROLES}
    need(len(set(tokens.values())) == len(ROLES), "Each role must have a separate credential.")
    clients = {}
    with contextlib.ExitStack() as stack:
        try:
            for actor, role in ROLES.items():
                env = environment(private(folder / (actor + "-home")), bindir)
                env.update(CODING_TOOLS_MCP_AUTH_TOKEN=tokens[actor], CODING_TOOLS_MCP_AUTH_MODE="bearer")
                err = stack.enter_context(tempfile.TemporaryFile(dir=folder))
                args = [release / "venv/bin/python", "-B", "-m", "coding_tools_mcp", "--opengsd",
                        "--host", LOOPBACK, "--port", str(endpoints[actor]), "--permission-mode", "safe",
                        "--workspace", ws, "--opengsd-state", state, "--opengsd-actor", actor,
                        "--opengsd-role", role, "--opengsd-model", "gpt-6.3-astra"]
                if actor == "controller" and controller_coding_tools:
                    args.append("--controller-coding-tools")
                child = subprocess.Popen(args, cwd=release, env=env, stdin=subprocess.DEVNULL,
                                         stdout=subprocess.DEVNULL, stderr=err)
                clients[actor] = Client(child, endpoints[actor], actor, tokens[actor])
                end = time.monotonic() + 15
                ready = f"listening on http://{LOOPBACK}:{endpoints[actor]}/mcp (bearer auth enabled)".encode()
                while ready not in os.pread(err.fileno(), 16384, 0):
                    need(child.poll() is None and time.monotonic() < end,
                         f"{actor} did not bind. Check port, permissions and fork version.")
                    time.sleep(.05)
            for actor, client in clients.items():
                client.verify(next(v for k, v in tokens.items() if k != actor),
                              controller_coding_tools=controller_coding_tools)
            status = clients["controller"].call("opengsd_read", "status")
            need(status["backend"]["version"] == "1.24.0" and status["native_model_launched"] is False,
                 "Unexpected OpenGSD backend.")
            controller_count = 3 + len(CODING_TOOLS) if controller_coding_tools else 3
            info(f"PASS loopback HTTP: 4 actors, 4x missing + 4x cross-role bearer denied, catalogs {controller_count}/1/1/1, Core 1.24.0")
            yield clients
        finally:
            children = [c.process for c in clients.values()]
            for child in children:
                if child.poll() is None:
                    child.terminate()
            for child in children:
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


def run_all(root, ws, args):
    lock = os.open(root / "run.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock, "r+b"):
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Stop("This runtime is already in use. Leave the existing process alone.") from None
        if ws:
            stamp = root / "workspace.sha256"
            ident = sha(os.fsencode(ws))
            if not stamp.exists():
                stamp.write_text(ident)
            need(stamp.read_text() == ident, "Private runtime belongs to a different workspace.")
            live_ports = ports(args.port)
        with tempfile.TemporaryDirectory(prefix="preflight-", dir=root) as tmp:
            fixture = private(Path(tmp) / "workspace")
            release, bindir = install(root, ws or fixture, args.fetch_node)
            with servers(release, bindir, fixture, Path(tmp), ports(0),
                         controller_coding_tools=args.controller_coding_tools) as clients:
                smoke = runpy.run_path(str(SOURCE / "scripts" / "accept_operator.py"))["accept"]
                smoke(clients, fixture, need, info)
        info("SELFTEST PASS (synthetic only; native model not launched)")
        if not ws:
            return
        with servers(release, bindir, ws, root, live_ports,
                     controller_coding_tools=args.controller_coding_tools) as clients:
            for actor, port in live_ports.items():
                info(f"{actor} http://{LOOPBACK}:{port}/mcp  credential file: {root / 'credentials' / (actor + '.token')}")
            info("READY: read-only preflight passed. No tunnel, deployment or native model. Ctrl-C stops this set only.")
            while True:
                need(all(c.process.poll() is None for c in clients.values()), "One actor stopped; stopping the whole set.")
                time.sleep(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    sub = parser.add_subparsers(dest="command", required=True)
    test = sub.add_parser("selftest", allow_abbrev=False)
    start = sub.add_parser("start", allow_abbrev=False)
    for cmd in (test, start):
        cmd.add_argument("--controller-coding-tools", action="store_true",
                         help="also expose the 18 safe-mode coding tools to the operator controller")
        cmd.add_argument("--fetch-node", action="store_true", help="allow verified private Node if local pair mismatches")
    start.add_argument("--workspace", type=Path, required=True)
    start.add_argument("--runtime", type=Path, help="override private directory, must be 0700")
    start.add_argument("--port", type=int, default=8766, help="first of four adjacent loopback ports")
    args = parser.parse_args()
    need(sys.flags.isolated and sys.version_info >= (3, 12), "Use python3 (3.12+) -I scripts/styleboard_mcp.py ...")
    os.umask(0o077)
    if args.command == "start":
        need(1024 <= args.port <= 65532, "Use a free block starting at 1024..65532.")
        ws, root = workspace_and_home(args.workspace, args.runtime)
        run_all(root, ws, args)
    else:
        with tempfile.TemporaryDirectory(prefix="styleboard-clean-") as root:
            run_all(Path(root).resolve(), None, args)


if __name__ == "__main__":
    def interrupt(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupt)
    try:
        main()
    except KeyboardInterrupt:
        info("STOPPED: no cutover performed.")
        sys.exit(130)
    except Stop as exc:
        sys.exit("STOP: " + str(exc))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, tarfile.TarError) as exc:
        # Never include raw child output, credentials, request data, or connection details.
        sys.exit(f"STOP: {type(exc).__name__}. Check paths, versions, package access and START-HERE.md.")
