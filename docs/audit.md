# AgentMemory — project audit

Audit date: 2026-12-14. This report is based on the source code in this repository,
the automated tests, the packaged build and a live run of the installed application.
The phase reports in `docs/AgentMemory-Phase-*.md` are kept as build history.

## 1. What AgentMemory is

AgentMemory is a local-first memory application for AI coding agents. A local
backend stores projects, memories, tasks, decisions, checkpoints and handovers in
one SQLite database. Agents read and write that data through MCP. A Tauri desktop
dashboard shows and edits the same data.

One backend runs per Windows user and data folder. Both HTTP servers bind to
`127.0.0.1` only.

## 2. Architecture as implemented

```
React 19 dashboard (Vite) ── Tauri 2 Rust shell
        │ api_request (admin token, /api/v1 only)
        ▼
Fastify admin API 127.0.0.1:4765 ── SQLite (WAL) + FTS5 + sqlite-vec
        ▲
Fastify MCP endpoint 127.0.0.1:4766/mcp ── agent token, per-project permissions
        ▲
STDIO bridge (Node) ── runtime.json + HMAC challenge + credential file
        ▲
Claude Desktop / Claude Code / OpenCode / other MCP clients
```

- **Desktop:** Tauri 2 shell. It starts the bundled backend on launch, waits for
  the API port, then shows the window. Closing the window does not stop the backend.
- **Backend:** Fastify 5. Admin API and MCP server in one process.
- **Database:** SQLite in WAL mode with FTS5 full-text search and sqlite-vec
  vector search. Schema migrations are versioned.
- **MCP:** 20 tools, 1 resource type and 4 prompts over Streamable HTTP and STDIO.
- **Embeddings:** optional Ollama provider, default model `embeddinggemma-2:270m`
  (768 dimensions). Keyword search always works. Hybrid search falls back to keyword.
- **Packaging:** per-user NSIS installer with a bundled Node runtime. No admin rights.

## 3. Features actually implemented

| Area | Status | Notes |
|---|---|---|
| Projects | Implemented | Create, read, update, delete with confirmation |
| Memories | Implemented | Categories, importance, confirm, supersede, status |
| Keyword search (FTS5) | Implemented | Always available |
| Semantic search (sqlite-vec) | Implemented | Requires Ollama or the offline hash provider |
| Hybrid search | Implemented | Merges keyword and semantic ranks, falls back on failure |
| Tasks | Implemented | Status, priority, completion |
| Decisions | Implemented | Reason, supersede, history |
| Checkpoints | Implemented | Full working-state snapshot, compare, restore, supersede |
| Handovers | Implemented | Generated document from a checkpoint |
| Resume context | Implemented | Size-limited package for the next agent |
| Agents and tokens | Implemented | 256-bit tokens, hashed at rest, shown once, revoke |
| Project permissions | Implemented | Read or write per agent per project |
| Request activity log | Implemented | Tool, duration, size, success; errors redacted |
| STDIO bridge | Implemented | Discovery, health check, HMAC challenge, credential read |
| Remote MCP gateway | **Not implemented** | No gateway, connector or remote transport exists in the code |
| Cloud sync | **Not implemented** | Out of scope for this release |
| Desktop dashboard | Implemented | 13 pages, dark theme, real API data |
| Backup / validate / restore | Implemented | Command-line maintenance tool |
| Installer | Implemented | NSIS per-user, bundles Node runtime |
| Code signing | **Not implemented** | Installer is unsigned |
| Auto-update | **Not implemented** | Manual download and install |

## 4. Partially implemented or limited

1. **Embeddings setup is manual.** The user must install Ollama and pull the model.
   Without it, search stays keyword-only.
2. **Backup is command-line only.** There is no dashboard button and no scheduler.
3. **Restore needs a stopped backend.** The tool refuses while the backend answers.
4. **Uninstall keeps all data.** There is no data-deletion option in the installer.
5. **Repair is a reinstall.** NSIS has no separate repair mode.
6. **WebView2 bootstrapper needs internet** on a machine that does not have WebView2.
7. **Remote access is not built.** The desktop PC and backend must be local.

## 5. Verified by automated tests

| Check | Result |
|---|---|
| Backend and package tests (`npm test`) | 95 tests pass |
| Dashboard tests | 17 tests pass |
| Type check (backend + dashboard) | Pass |
| Packaged Windows checks (`scripts/verify-win.ps1`) | 40 pass, 0 fail |
| Packaged STDIO cycle with the real MCP SDK | Pass, 20 tools |
| Backup, validate, restore tests | Pass |
| Security boundary tests | Pass |

## 6. Verified manually

- Installer build and silent install on Windows 11.
- Install, upgrade, reinstall and uninstall with data preserved.
- Installed app starts the backend and shows the window.
- Closing the window leaves the backend running.
- Ollama embeddings active; hybrid search returns semantic results.
- Real STDIO MCP calls from the installed bridge: `list_projects`,
  `get_latest_checkpoint`, `search_memories`.

## 7. Not verified

- **A real coding-agent product completed a tool call.** The installed bridge was
  tested with the official MCP client SDK and by direct JSON-RPC. Claude Code was
  not logged in on this machine.
- **Clean Windows machine.** No clean VM was available. Installer checks used a
  fresh install folder, not a machine without Node, Rust or MSVC.
- **Code-signed installer.** No certificate is available.
- **Remote gateway.** It does not exist, so there is nothing to verify.

## 8. Build and installer status

- Installer: `dist/win/AgentMemory-Desktop-Setup.exe` (about 27 MB).
- Installer is rebuilt from current source for this release.
- Bundle target: NSIS, x64, per-user.
- Runtime: bundled Node 24.24.0, SHA-256 checked at package time.
- No code signing.

## 9. Missing documentation (before this release)

- No README landing page for public users.
- No LICENSE, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT or CHANGELOG.
- No architecture, installation, quick-start, troubleshooting, backup, development
  or release-process documents outside the phase reports.
- No GitHub Actions workflow.
- No brand assets, screenshots, architecture diagram or social preview.
- No versioning policy. Every package is `0.1.0`.

## 10. Security and release risks

| Risk | Severity | Status |
|---|---|---|
| No remote gateway; remote claims would be false | High | Documented as not implemented |
| Installer is unsigned; SmartScreen warns | Medium | Documented with checksum verification |
| Any process as the same Windows user can read secrets | Medium | Accepted limit of a local tool |
| Database and backups are plaintext | Medium | Documented |
| No clean-machine test | Medium | Documented as unverified |
| No real coding-agent product test | Medium | Documented as unverified |
| WebView2 bootstrapper needs internet | Low | Documented |
| Repository contains local build output | Medium | Excluded by `.gitignore` before the first commit |

No secret was found in version-controlled source. Local runtime files
(`admin-token`, `credentials/`, `runtime.json`, `*.db`, logs) are outside the
repository and are ignored. See `docs/security.md`.
