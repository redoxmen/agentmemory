# AgentMemory Phase 8 audit

Date: 2026-12-12. Scope: Phases 0–7, before Phase 8 changes. This audit reads the
code, the tests, the packaging scripts and the phase reports. It does not repeat
the implementation reports.

## 1. Architecture as found

```
React 19 dashboard (Vite) ── Tauri 2 Rust shell
        │ api_request (admin token, /api/v1 only)
        ▼
Fastify admin API 127.0.0.1:4765 ── SQLite (WAL) + FTS5 + sqlite-vec
        ▲
Fastify MCP endpoint 127.0.0.1:4766/mcp ── agent token, per-project permissions
        ▲
STDIO bridge (Node) ── runtime.json + challenge-response + credential file
        ▲
Claude Desktop / Claude Code / OpenCode / other MCP clients
```

- One backend per data folder, guarded by a Windows named pipe.
- Data folder: `%LOCALAPPDATA%\AgentMemory` unless `AGENTMEMORY_DATA_DIR` is set.
- Database: `agentmemory.db` in WAL mode, `schema_migrations` with five released
  migrations. SQLite integrity is checked on open.
- Admin API auth: bearer admin token, SHA-256 compared in constant time.
  `health` and `identity` are public.
- MCP auth: agent token only; admin token is refused. Tokens are stored as
  SHA-256 hashes, shown once, and a per-agent credential file is also written.
- Host and Origin checks reject non-local hosts and every browser Origin.
- Dashboard: 13 pages, real API data, no HTML injection, no token in browser
  storage. The packaged shell proxies the API and reads only `port` from
  `runtime.json`.

## 2. Implemented and covered by tests

| Area | Status | Evidence |
|---|---|---|
| Projects, memories, status, supersede, confirm | Implemented | `tests/backend.test.ts`, `tests/phase2.test.ts` |
| Keyword, semantic, hybrid search and fallback | Implemented | `tests/phase3*.test.ts`; hybrid with a real Ollama model not measured on this machine |
| Tasks and decisions | Implemented | `tests/phase2.test.ts` |
| Agents, tokens, permissions, request log | Implemented | `tests/phase4.test.ts` |
| Checkpoints, handovers, resume, compare | Implemented | `tests/phase5*.test.ts` |
| HTTP MCP tools, resources, prompts | Implemented | `tests/phase5-mcp.test.ts` |
| STDIO bridge, discovery, startup, credential refusal | Implemented | `tests/phase6-bridge.test.ts` |
| Dashboard pages, states, token-free config | Implemented | `apps/dashboard/tests/dashboard.test.tsx` |
| Packaged backend, native modules, ACL, bridge paths | Implemented | `scripts/verify-win.ps1` |
| Native Tauri window | Built, launched, read real data | Phase 7 report, 36 packaged checks |

## 3. Reported but not verified

1. **A real MCP client completed a tool call.** Phase 6 recorded Claude Code
   2.1.312 as pending approval; Claude Desktop was absent; OpenCode had no CLI.
   No client-level memory save or checkpoint read was ever confirmed.
2. **The STDIO bridge works in the packaged layout.** Phase 7 checked paths and
   forwarded `tools/list` from the packaged bridge. It did not run the full
   packaged cycle: save, search, task, checkpoint, handover, restart, read.
3. **An installer exists.** No MSI or NSIS package was built. The only
   deliverable was a folder plus `AgentMemory.exe`.
4. **Install, upgrade, repair and uninstall behaviour.** Never exercised.
5. **Clean-machine use.** Never tested on a Windows machine without Node.js,
   Rust or Visual Studio Build Tools.
6. **Backup and restore.** The dashboard said "not supported". There was no
   manual backup, validation, restore, or WAL-safe copy path.
7. **Hybrid search latency with real embeddings.** Only the offline hash
   provider was measured; Ollama was not installed.
8. **Idle resource use and multi-agent load.** Not measured.

## 4. Missing release requirements

| Requirement | Finding |
|---|---|
| Installer with shortcuts | Missing. Only a portable folder. |
| Runtime bundled into the install | The folder has `runtime\node.exe` and `app`, but no installer carries them. |
| Normal launch | The shell did not start the backend. If the backend was stopped, the first screen was offline until the user pressed Reconnect or a bridge started it. |
| Persistent data separate from binaries | Data already lives in `%LOCALAPPDATA%\AgentMemory`. This is correct, but the installer must not use the same folder. |
| Uninstall must keep data | Not tested. Also a real risk: Tauri NSIS `currentUser` installs under `%LOCALAPPDATA%\<productName>`. With product name `AgentMemory`, that is the data folder. |
| Backup and restore | Missing entirely. |
| Credential preservation | Credentials already live outside the database. No test covered uninstall or upgrade. |
| Recovery from interrupted upgrade | No marker or documented procedure. |

## 5. Security findings

### Good

- Localhost-only binding for both servers.
- Exact Host check and an Origin deny rule.
- Admin token and agent tokens are separated; the admin token cannot use MCP.
- Agent token hashes only in SQLite; plaintext token is shown once.
- Credential files use atomic replace and an `icacls` user-only ACL.
- The bridge verifies `/health` and an HMAC challenge before it sends the agent
  token. A stale `runtime.json` is ignored.
- MCP exposes no admin routes. Every project read and write checks a permission.
- Cross-project access is rejected by explicit `projectId` checks on rows.
- Request events store names, sizes, timing and cleaned errors only. Logs are
  redacted. Tokens are not process arguments.
- Rust `api_request` accepts only `/api/v1/` paths and five methods. The admin
  token never reaches the web view. CSP forbids remote script and connections.
- No `dangerouslySetInnerHTML`.

### Gaps found and fixed in Phase 8

- `admin-token` and `runtime.json` were written with POSIX mode 0600, which does
  not set a Windows ACL. A custom data folder could inherit broader access.
  Phase 8 applies the same `icacls` user-only rule to both files.
- The installed app did not start the backend. Phase 8 starts the packaged
  backend from Rust and waits for its port before the window appears.

### Remaining risks (cannot be removed by this design)

- The trust boundary is the Windows user account. Any process running as the
  same user can read the admin token, credential files, `runtime.json` and the
  database. This software is not safe against malicious code under that user.
- `runtime.json` holds the instance secret, so the challenge-response proves
  "the process that owns this data folder", not a separate security principal.
- Agent ids are not secret. A local process that can read an agent credential
  can act as that agent.
- A backup contains the database, including agent token hashes and all project
  text, but not credential files or the admin token. Restoring a backup keeps
  the existing credential files. A backup is sensitive data.
- The uninstaller intentionally does not delete data. There is no data-deletion
  option, so a user must remove the data folder by hand if they want that.
- No code signing. Windows SmartScreen will warn on an unsigned installer.

## 6. Packaging problems found

- Tauri `productName` was `AgentMemory`. A per-user NSIS install would use
  `%LOCALAPPDATA%\AgentMemory`, which is the data folder. Uninstall would then
  remove the database. Phase 8 renames the product to **AgentMemory Desktop**
  so the install folder is `%LOCALAPPDATA%\AgentMemory Desktop`.
- `--no-bundle` was used, so no shortcuts, no uninstaller and no WebView2
  bootstrap policy existed.
- `package-win.ps1` copied a stale portable executable if the Rust build was
  older than the current source. The release flow now builds the bundle from the
  assembled `dist\win` resources.
- No installer test covered a path with spaces or a non-admin user.
- The portable folder and installed folder use different executable names
  (`AgentMemory.exe` versus the product executable). Both read the same data
  folder and the same `runtime\` + `app\` layout.

## 7. Decisions for Phase 8

1. Use **NSIS**, not MSI. NSIS supports a per-user install with no administrator
   rights, which matches a local desktop tool that stores data in the user
   profile. MSI (WiX) defaults to a per-machine install and needs elevation.
2. Install binaries under `%LOCALAPPDATA%\AgentMemory Desktop`; keep data under
   `%LOCALAPPDATA%\AgentMemory`. Never delete data from the uninstaller.
3. Add a maintenance CLI for backup, validate and restore. Use SQLite's online
   backup API so a running backend is safe. Keep the old database on restore.
4. Add a packaged STDIO verification script that uses the real MCP client SDK,
   the packaged `runtime\node.exe`, `app\bridge.cjs` and a backend restart.
5. Do not add cloud sync, a new database, a second MCP implementation or a
   feature outside release engineering.
