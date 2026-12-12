"""Desktop-compatible Core selector. No installation, tunnelling or agent launch at run time."""
from __future__ import annotations

import fcntl
import hashlib
import http.server
import json
import os
from pathlib import Path
import secrets
import stat
import sys
import tempfile
import threading
from contextlib import ExitStack, contextmanager

from . import catalog, server as core

PREFIX = "CODING_TOOLS_MCP_"
ACTORS = ("worker", "reviewer-a", "reviewer-b")


def private(directory):
    directory.mkdir(mode=0o700, exist_ok=True)
    st = directory.lstat()
    if (not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid()
            or stat.S_IMODE(st.st_mode) != 0o700):
        raise ValueError("Expected private directory.")
    return directory


@contextmanager
def installation(root):
    """One running Desktop supervisor per canonical workspace, identity survives restart."""
    home = Path.home().resolve(strict=True)
    base = home / ".styleboard-mcp"
    if root.is_relative_to(base) or base.is_relative_to(root):
        raise ValueError("State must be outside the workspace.")
    key = hashlib.sha256(os.fsencode(root)).hexdigest()[:20]
    folder = private(private(private(base) / "desktop-v1") / key)
    fd = os.open(folder / "service.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        st = os.fstat(fd)
        if (not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid()
                or st.st_nlink != 1 or st.st_mode & 0o077):
            raise ValueError("Unsafe workspace lock.")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield private(folder / "state"), private(folder / "profiles"), private(folder / "credentials")
    finally:
        os.close(fd)


def write_private(path, content):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as out:
        os.fchmod(out.fileno(), 0o600)
        out.write(content + "\n")
        out.flush()
        os.fsync(out.fileno())
    try:
        os.replace(out.name, path)
    finally:
        Path(out.name).unlink(missing_ok=True)


class Controller:
    """Compose the original Core with a private safe-mode GSD runtime, not a role selector."""
    enable_opengsd = True
    enable_jobs = True
    list_tools = core.Runtime.list_tools

    def __init__(self, legacy, control):
        self.legacy, self.control = legacy, control
        self.endpoint, self.job_store = control.endpoint, control.job_store
        self._bridge = frozenset(control.exposed_tool_names())
        # Only extend the advertised list (also used by server_info). Never change
        # the legacy runtime's separate _exposed_tool_name_set authorization gate.
        legacy._exposed_tool_names = legacy.exposed_tool_names() + control.exposed_tool_names()

    def __getattr__(self, name):
        return getattr(self.legacy, name)

    def call_tool(self, name, arguments, *, context=None):
        target = self.control if name in self._bridge else self.legacy
        return target.call_tool(name, arguments, context=context)

    def _advertise(self, data):
        data["capabilities"] = catalog.capabilities(self)
        data["instructions"] = (data.get("instructions") or "") + "\n" + self.endpoint.instructions()
        return data

    def initialize(self, *args, **kwargs):
        return self._advertise(self.legacy.initialize(*args, **kwargs))

    def initialize_result(self, *args, **kwargs):
        return self._advertise(self.legacy.initialize_result(*args, **kwargs))

    def discover_payload(self):
        return self._advertise(self.legacy.discover_payload())

    def close(self):
        # The ExitStack owns the two runtimes, including on EOF.
        pass


class Handler(core.MCPHandler):
    def handle_metadata_request(self, *, head_only):
        # Desktop's pre-auth health check expects only the original public card.
        if self.path in {"/.well-known/mcp.json", "/.well-known/mcp/server-card.json"}:
            self.send_json(core.server_card_payload(self.runtime, oauth_base_url=self.oauth_base_url()),
                           head_only=head_only)
            return
        super().handle_metadata_request(head_only=head_only)


class Front(http.server.ThreadingHTTPServer):
    daemon_threads = False

    def __init__(self, address, runtime):
        if not core.is_loopback_bind_host(address[0]) or not runtime.auth_enabled():
            raise ValueError("Desktop controller requires authenticated loopback.")
        self.runtime = runtime
        super().__init__(address, Handler)

    def get_request(self):
        stream, address = super().get_request()
        stream.settimeout(10)
        return stream, address


def oauth():
    """Desktop provisions OAuth at Start. No password generation, logging or new identity."""
    env = lambda name: os.environ.get(PREFIX + name)
    password = env("OAUTH_PASSWORD")
    key = bytes.fromhex(env("OAUTH_TOKEN_SECRET") or "")
    ttl = int(env("OAUTH_TOKEN_TTL") or core.OAUTH_TOKEN_TTL_SECONDS)
    if not password or len(key) < 32 or not 60 <= ttl <= 604800:
        raise ValueError("Invalid OAuth provisioning.")
    cfg = core.OAuthConfig(password=password, server_url=(env("SERVER_URL") or "").rstrip("/") or None,
                           token_secret=key, token_ttl=ttl)
    if env("OAUTH_CLIENT_ID"):
        redirects = env("OAUTH_REDIRECT_URIS") or "http://127.0.0.1/callback"
        cfg.registry.add_preregistered(env("OAUTH_CLIENT_ID"),
                                       tuple(s.strip() for s in redirects.split(",") if s.strip()),
                                       client_secret=env("OAUTH_CLIENT_SECRET") or None)
    return cfg


class Activity:
    """Share the one Desktop journal mutex and handle across all runtimes."""
    def __init__(self, journal):
        self.record = journal.record

    def close(self):
        pass  # The legacy runtime closes its own handle after all listeners drain.


def internal(legacy, state, role, actor, **transport):
    # Desktop grants one exclusive journal lock per workspace. Avoid opening
    # multiple handles or silently losing the OpenGSD events on the Activity tab.
    key = PREFIX + "EVENT_LOG_DIR"
    directory = os.environ.pop(key, None)
    try:
        runtime = core.Runtime(legacy.workspace.root, enable_opengsd=True, opengsd_state=state,
                               opengsd_role=role, opengsd_actor=actor, **transport)
    finally:
        if directory is not None:
            os.environ[key] = directory
    if legacy._event_journal is not None:
        runtime._event_journal = Activity(legacy._event_journal)
        runtime._journal_instance_id = legacy._journal_instance_id
    return runtime


@contextmanager
def supervisor(legacy):
    root = legacy.workspace.root
    with installation(root) as (state, profiles, credentials), ExitStack() as stack:
        # This runtime has no listening socket of its own. Authentication and the
        # desktop gateway remain on the existing front. No public credential is copied.
        control = internal(legacy, state, "controller", "controller")
        stack.callback(control.close)
        for actor in ACTORS:
            role = "worker" if actor == "worker" else "reviewer"
            token = secrets.token_urlsafe(36)
            if token == legacy.auth_token:
                raise ValueError("Credential collision.")
            runtime = internal(legacy, state, role, actor, transport="http", auth_token=token)
            try:
                listener = core.RuntimeHTTPServer(("127.0.0.1", 0), core.MCPHandler, runtime)
            except BaseException:
                runtime.close()
                raise
            stack.callback(listener.server_close)
            thread = threading.Thread(target=listener.serve_forever, args=(.05,), daemon=True)
            thread.start()
            stack.callback(thread.join)
            stack.callback(listener.shutdown)
            key = credentials / (actor + ".token")
            descriptor = profiles / (actor + ".json")
            stack.callback(key.unlink, missing_ok=True)
            stack.callback(descriptor.unlink, missing_ok=True)
            write_private(key, token)
            write_private(descriptor, json.dumps({
                "actor": actor, "role": role, "url": f"http://127.0.0.1:{listener.server_port}/mcp",
                "token_file": str(key), "dispatch": "external_host", "native_model_launched": False,
            }))
        yield Controller(legacy, control)


def main(argv=None):
    os.environ[PREFIX + "TELEMETRY"] = "off"
    parser = core.build_parser()
    parser.prog = "coding-tools-mcp"
    args = parser.parse_args(argv)
    if (args.opengsd or any(v is not None for v in (args.opengsd_role, args.opengsd_actor,
            args.opengsd_model, args.opengsd_state)) or getattr(args, "controller_coding_tools", False)):
        return core.main(argv)
    core.install_sigterm_handler()
    try:
        policy = core.runtime_policy_from_args(args)
        mode = (os.environ.get(PREFIX + "AUTH_MODE") or "").lower().strip()
        token = os.environ.get(PREFIX + "AUTH_TOKEN") or None
        use_oauth = args.oauth_mode or mode == "oauth" or core.truthy_env(os.environ.get(PREFIX + "OAUTH_MODE"))
        if not args.stdio and mode == "bearer" and not (token or args.auth_token):
            raise ValueError("Desktop bearer missing.")
        if policy.permission_mode == "dangerous" or (not args.stdio and (
                mode not in ("", "bearer", "oauth") or args.auth_token or not core.is_loopback_bind_host(args.host)
                or (not token and not use_oauth))):
            return core.main(argv)
        with ExitStack() as stack:
            legacy = core.build_runtime(args, policy, auth_token=None if args.stdio else token,
                                        oauth_config=oauth() if use_oauth and not args.stdio else None,
                                        transport="stdio" if args.stdio else "http")
            stack.callback(legacy.close)
            controller = stack.enter_context(supervisor(legacy))
            if args.stdio:
                return core.serve_stdio(controller)
            server = stack.enter_context(Front((args.host, args.port), controller))
            print(f"{core.SERVER_NAME} listening on {core._http_base_for_bind_host(args.host, server.server_port)}/mcp"
                  " (Desktop authenticated controller + OpenGSD)", file=sys.stderr)
            server.serve_forever(poll_interval=.1)
            return 0
    except KeyboardInterrupt:
        return 130
    except (OSError, ValueError, core.ToolFailure) as exc:
        # Do not log paths, auth data, project text or command lines.
        print(f"ERROR: Desktop Core {getattr(exc, 'code', type(exc).__name__)}. Check the workspace, "
              "private runtime, authentication, and whether that workspace is already running.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
