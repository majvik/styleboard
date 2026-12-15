# Vendor provenance

- Coding Tools MCP source: https://github.com/xyTom/coding-tools-mcp
- Pinned commit: `9f37c8313344d7a3e4486dacbd36bb0c3a59b48d` (upstream version 0.5.0).
- See unmodified `LICENSE`, `NOTICE`, `SECURITY.md` and `UPSTREAM-README.md`. Changed files: new `coding_tools_mcp/opengsd.py`, opt-in `coding_tools_mcp/server.py`, runtime npm manifest/lock, Python requirement pin, test, handoff and vendor ignore file. The version printed on the inherited MCP transport identifies the compatible upstream API; the fork-specific capability and pinned backend are exposed by `opengsd_read`.
- This is a slim vendored source distribution: server Python sources are included; the optional desktop app, Docker/media/screenshots, tunnel launchers, public cloud infrastructure, benchmarks, other upstream tests and packaging files are not vendored. No upstream public fork or new remote has been created.
- Official npm package: https://registry.npmjs.org/@opengsd%2fgsd-core/1.24.0 . Its lockfile contains the published integrity and pinned transitive dependency resolutions; compiled package and MIT notice install separately via npm and are not redistributed in this source bundle.

- Stateful extension: changes to server.py and protocol.py; new roles, jobs, workflow, catalog and bridge, tests and launch helpers. See PROTOCOL.md for the precise support boundary and EVIDENCE.md for synthetic checks. Native MCP catalog methods are enabled only on the controller.
