"""Read-only, controller-only native MCP access to pinned OpenGSD documentation."""
from __future__ import annotations

import re
import tempfile
from pathlib import Path
from typing import Any

from . import opengsd
from .errors import JsonRpcError, ToolFailure

METHODS = frozenset({"prompts/list", "prompts/get", "resources/list", "resources/read"})
PARAMS = {"prompts/list": set(), "prompts/get": {"name", "arguments"},
          "resources/list": {"cursor", "pageSize"}, "resources/read": {"uri"}}


def enabled(runtime: Any) -> bool:
    endpoint = getattr(runtime, "endpoint", None)
    return bool(endpoint and endpoint.role == "controller" and runtime.job_store is not None)


def capabilities(runtime: Any) -> dict:
    result = {"tools": {"listChanged": False}}
    if enabled(runtime):
        result.update(prompts={"listChanged": False}, resources={"subscribe": False, "listChanged": False})
    return result


def query(api: opengsd.Official, method: str, supplied: dict) -> dict:
    """Only listed public document namespaces; no caller paths, command or project parameters."""
    args = {k: v for k, v in supplied.items() if k != "_meta"}
    if method not in METHODS or not args.keys() <= PARAMS[method]:
        raise opengsd.fail("ARGUMENT", "Unexpected catalog parameter.")
    if method == "prompts/get":
        name = args.get("name")
        if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9-]{1,96}", name):
            raise opengsd.fail("ARGUMENT", "Use a bare command name from prompts/list.")
        if "arguments" in args and args["arguments"] != {}:
            raise opengsd.fail("ARGUMENT", "Pinned Core declares no prompt parameters. Read the literal prompt.")
    if method == "resources/list":
        cursor = args.get("cursor", "start")
        size = args.get("pageSize", 50)
        if (not isinstance(cursor, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,256}", cursor)
                or type(size) is not int or not 1 <= size <= 100):
            raise opengsd.fail("ARGUMENT", "Supply the returned cursor and a page size 1-100.")
    if method == "resources/read":
        uri = args.get("uri")
        if (not isinstance(uri, str) or len(uri) > 512 or ".." in uri
                or not re.fullmatch(r"gsd://(?:commands|workflows|references)/[A-Za-z0-9_./-]+[.]md", uri)):
            raise opengsd.fail("ARGUMENT", "Choose a public gsd:// document from resources/list.")
    # Pinned Core resolves against an immutable index, never a caller-controlled filesystem path.
    result = api.raw(method, args)
    if method == "resources/read" and result.get("contents", [{}])[0].get("uri") != args["uri"]:
        raise opengsd.fail("UPSTREAM", "Unexpected OpenGSD document response.")
    return result


def dispatch(runtime: Any, method: str, params: dict) -> dict:
    if not enabled(runtime):
        raise JsonRpcError(-32601, "Method not available on this endpoint.")
    try:
        # Never populate this catalog shadow with project data.
        with runtime.endpoint.transaction(), tempfile.TemporaryDirectory(prefix="gsd-public-") as directory:
            runtime.job_store.ensure_current()
            home, cwd = Path(directory) / "home", Path(directory) / "work"
            home.mkdir()
            cwd.mkdir()
            return query(opengsd.Official(home, cwd), method, params)
    except ToolFailure as e:
        if e.code == "OPENGSD_UNAVAILABLE":
            raise JsonRpcError(-32603, "Pinned OpenGSD companion unavailable.") from None
        raise JsonRpcError(-32602, "Unknown or invalid OpenGSD catalog selection.") from None
    except (OSError, ValueError, TypeError, IndexError, KeyError):
        raise JsonRpcError(-32603, "OpenGSD catalog unavailable.") from None
