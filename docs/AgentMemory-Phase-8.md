# AgentMemory Phase 8 — production readiness, installer and release validation

Date: 2026-12-12. Scope: release engineering for the existing Phase 0–7 application.
No cloud service, remote MCP hosting, automatic repository indexing or new embedding
model was added. Phase 9 was not started.

## 1. Release architecture

```
%LOCALAPPDATA%\AgentMemory Desktop\        program files, replaced on upgrade
  agentmemory-dashboard.exe                Tauri 2 shell, starts the backend
  runtime\node.exe                         Node 24.24.0, SHA-256 checked at package time
  app\backend.cjs                          bundled admin API and MCP server
  app\bridge.cjs                           STDIO MCP bridge
  app\maintenance.cjs                      backup, validate and restore
  app\selftest.cjs                         native module check
  app\node_modules\                        better-sqlite3, sqlite-vec, sqlite-vec-windows-x64
  uninstall.exe

%LOCALAPPDATA%\AgentMemory\                user data, never removed by the installer
  agentmemory.db                           SQLite, WAL, FTS5 and vec_768
  admin-token                              owner-only file
  credentials\<agent-id>.json              owner-only agent tokens
  backend.log
  backups\                                 default backup folder
```

The installation folder and the data folder are different on purpose. Tauri NSIS
`currentUser` installs under `%LOCALAPPDATA%\<productName>`. The product name is
**AgentMemory Desktop**, so the install folder is `%LOCALAPPDATA%\AgentMemory Desktop`
and the existing data folder `%LOCALAPPDATA%\AgentMemory` is not touched.

The Rust shell starts `runtime\node.exe app\backend.cjs` on launch, waits at most
10 seconds for the API port in `runtime.json`, then shows the window. A second start is
harmless: the named-pipe lock makes it exit with code 3. Closing the window does not
stop the backend. The only stop path is Settings, behind a confirmation.

## 2. Installer format and build

### Why NSIS

| Format | Install scope | Administrator | Data safety | Decision |
|---|---|---|---|---|
| MSI (WiX) | Per-machine by default | Usually required | Can be configured | Not used |
| NSIS | Per-user under `%LOCALAPPDATA%` | Not required | Install folder separate from data | **Used** |

AgentMemory is a local tool for one Windows user. A per-user NSIS installer avoids
elevation, needs no Windows service, and keeps program files separate from user data.
MSI is not produced. A future enterprise deployment can add MSI without changing the
application.

### Build

```powershell
npm ci
npm run check
.\scripts\package-win.ps1          # builds dist\win: Node, backend, bridge, maintenance, shell
.\scripts\build-installer.ps1      # NSIS bundle -> dist\win\AgentMemory-Desktop-Setup.exe
.\scripts\verify-win.ps1
```

`bundle.resources` in `apps/dashboard/src-tauri/tauri.conf.json` maps
`dist\win\runtime\node.exe` and `dist\win\app` into the install folder. The web assets
are embedded in the executable.

Result on this machine:

- Installer: `dist\win\AgentMemory-Desktop-Setup.exe`, **26.10 MiB**.
- SHA-256: `b324638da78af39f5f672d8ac393a29f57f771770e66e5860d942edd1536aeb4`.
- Installed size: **105 MB**.
- Installer target: `x64`, NSIS 3.13, `installMode: currentUser`.
- Start Menu shortcut is created. No desktop shortcut is created by default.
- The installer is **not code signed**. SmartScreen can warn.

Tauri downloads NSIS and `nsis_tauri_utils` on the first bundle. On this machine the
GitHub download timed out at the Tauri 30-second limit. The tools were fetched with
`curl` and placed in the documented cache:

```
%LOCALAPPDATA%\tauri\NSIS-3.13
%LOCALAPPDATA%\tauri\NSIS-plugins\nsis_tauri_utils-0.6.1
```

This is a build-machine workaround. It does not affect the installed application.
See section 12 for the end-user WebView2 dependency.

## 3. Installation, upgrade, repair and uninstall

The test used a temporary install folder under `dist\test-install\App` and a data
folder with a space: `dist\test-install\User Data`.

| Test | Result |
|---|---|
| First installation into a folder with no spaces | Pass |
| Default install path and Start Menu shortcut observed | Pass |
| Native executable, `runtime\node.exe`, `app\bridge.cjs`, `app\maintenance.cjs` present | Pass |
| Create project, memory, checkpoint and agent | Pass |
| Upgrade over the same installation folder | Pass |
| Data and credentials present after upgrade | Pass |
| Installed app starts the backend and shows a window | Pass |
| Backend survives closing the app window | Pass |
| Uninstall removes program files and the Start Menu shortcut | Pass |
| Uninstall keeps the database, admin token and credential files | Pass |
| Reinstall over existing user data | Pass |
| Reinstalled app reads the old project and memory | Pass |
| Final uninstall keeps the data folder | Pass |

NSIS has no separate "repair" mode. Running the installer again over the existing
install is the repair path; it was tested as the upgrade and reinstall cases. A broken
installation is fixed the same way.

The uninstaller does not offer data deletion. This is deliberate. A user who wants to
remove data must delete `%LOCALAPPDATA%\AgentMemory` by hand. The installer never
deletes it silently. There is no "delete my data" checkbox.

## 4. Data storage, backup and restore

### New maintenance tool

`app\maintenance.cjs` uses the bundled Node runtime. The dashboard does not run backups;
the tool is available in the installed folder and in the portable folder.

```powershell
cd "$env:LOCALAPPDATA\AgentMemory Desktop"
.\runtime\node.exe .\app\maintenance.cjs backup
.\runtime\node.exe .\app\maintenance.cjs validate <backup-folder>
.\runtime\node.exe .\app\maintenance.cjs restore <backup-folder> --confirm
```

`backup` uses SQLite's online backup API. It is safe while the backend runs and includes
the WAL state. Default output is
`%LOCALAPPDATA%\AgentMemory\backups\agentmemory-<time>\` with:

- `agentmemory.db` — the complete database, including FTS5, `vec_768`, embedding
  indexes, jobs and metadata.
- `manifest.json` — format, application version, creation time, size, SHA-256, SQLite
  and sqlite-vec versions, schema version and row counts.

`validate` checks the manifest, file size, SHA-256, `quick_check`, all required tables,
the `vec_768` table, schema version and row counts. A backup created by a newer schema is
refused.

`restore` validates first, requires a stopped backend, copies the backup into place, and
keeps the old file as `agentmemory.pre-restore-<time>.db`. It never deletes credentials or
the admin token. It never overwrites the original during a test.

### Verified

| Test | Result |
|---|---|
| Backup while the backend is running | Pass |
| Manifest, SHA-256, schema and row-count validation | Pass |
| Restore into a separate temporary data folder | Pass |
| Project, memory and checkpoint after restore | Pass |
| sqlite-vec table and embedding index metadata after restore | Pass (1 vector row, 1 index row) |
| Original database untouched by restore to another folder | Pass |
| Restore over an existing data folder keeps the previous database | Pass |
| Tampered database and missing manifest are rejected | Pass |
| Packaged maintenance tool backup and validate (`verify-win.ps1`) | Pass |
| Packaged restore into a separate folder, then backend read | Pass |

Test database size: 5.2 MiB for 1000 memories, 150 tasks and 20 checkpoints.

### Limits

- A backup does **not** include `admin-token` or `credentials\*.json`. It contains agent
  token hashes in SQLite, but not the plaintext credential files. Restoring keeps the
  existing admin token and credentials in the data folder. To move to a new machine,
  copy the whole data folder or register agents again.
- A backup is sensitive: it contains all project text and token hashes.
- Restore is offline. It refuses when the backend answers `/health`.
- An interrupted upgrade is recovered with a backup and `restore --confirm`. The
  installer itself has no transaction or rollback.
- Older-schema backups are accepted. `openDatabase` migrates them on the next start;
  this path was not tested with a real schema 1–4 backup.

## 5. Real STDIO bridge verification

Script: `scripts/verify-stdio.mjs`, run with `npm run verify:stdio`. It uses the packaged
`dist\win\runtime\node.exe` and `dist\win\app\bridge.cjs`, the official
`@modelcontextprotocol/client` SDK over `StdioClientTransport`, and a temporary data
folder with a space in its name.

Exact result: **pass**, 2194 ms total.

| Step | Result |
|---|---|
| Packaged backend start | Pass, 275 ms |
| MCP initialize through the packaged bridge | Pass, 215 ms |
| `tools/list` | 20 tools |
| `resources/list`, read `agentmemory://projects/{id}` | Pass, 1 resource |
| `prompts/list`, `getPrompt start_work` | Pass, 4 prompts |
| `save_memory`, then `search_memories` for it | Pass |
| `create_task` | Pass |
| `create_checkpoint`, `create_handover`, `get_handover` | Pass |
| Read-only agent tries `save_memory` | Denied with `permission_denied` |
| Backend shutdown, restart | Pass, 242 ms |
| Reconnect through the bridge | Pass, 195 ms |
| Read the same memory and checkpoint after restart | Pass |
| Token in bridge stderr | None |

This is an SDK client. It is not a coding-agent product. Section 6 records the product
clients separately.

## 6. Real coding-agent integration

| Client | Version / state | Configuration | Result |
|---|---|---|---|
| Claude Code | 2.1.312 at `%USERPROFILE%\.local\bin\claude.exe` | Temporary `dist\client-test\mcp.json`, no user file changed | **Untested connection.** `claude auth status` returns `loggedIn: false`, `authMethod: none`. No model session could run, so no tool call was made. |
| Claude Desktop | Store app `AnthropicPBC.Claude 18.35363.2.0` is installed | `%APPDATA%\Claude\claude_desktop_config.json` was absent; no user configuration was changed | **Untested.** The config was not created or changed, and the app was not restarted. |
| OpenCode | Desktop `OpenCode.exe` installed, no `opencode` CLI on PATH | No configuration changed | **Untested.** |
| Ollama | 0.40.22 installed locally | Model `embeddinggemma-2:270m` (303 MB) pulled | Real embeddings measured: index active, 1 memory indexed, hybrid search returns semantic results |

No claim is made that any coding-agent product completed a tool call. The
generated configurations remain unverified by a product client. The SDK-level stdio
test above is the only end-to-end MCP client verification.

The generated configuration still uses the packaged paths and contains no token:

```json
{
  "mcpServers": {
    "agentmemory": {
      "command": "%LOCALAPPDATA%\\AgentMemory Desktop\\runtime\\node.exe",
      "args": [
        "%LOCALAPPDATA%\\AgentMemory Desktop\\app\\bridge.cjs",
        "--agent",
        "AGENT_ID"
      ]
    }
  }
}
```

Claude Code and OpenCode shapes are in `docs/AgentMemory-Phase-6.md`. Claude Code needs
interactive approval for a project server. Do not read this phase as approval of any
client.

## 7. Security audit

### Controls verified

| Control | Result |
|---|---|
| Admin token: 256-bit random, owner-only file, constant-time hash compare | Pass |
| Agent token: 256-bit random, shown once, SHA-256 hash in SQLite | Pass |
| Credential files and `runtime.json`: `icacls` user-only ACL | Pass |
| Admin token and `runtime.json` ACL after Phase 8 change | Pass |
| Credentials and tokens absent from the database and backup bytes | Pass |
| Tokens absent from backend log and bridge stderr | Pass |
| Tokens absent from process command line | Pass (`verify-win.ps1`) |
| Host header must be `127.0.0.1:<port>` or `localhost:<port>` | Pass, 403 otherwise |
| Any browser `Origin` is rejected | Pass, 403 |
| Servers bind only to `127.0.0.1` | Pass |
| Agent token cannot open any admin route | Pass, 401 |
| MCP exposes no admin, confirm or permission tools | Pass |
| Read-only agent cannot write | Pass |
| Agent cannot read another project through tools or resources | Pass |
| Revoked agent fails on the next request | Pass |
| Bridge verifies health and HMAC challenge before sending the token | Pass (Phase 6 tests) |
| Rust proxy allows only `/api/v1/` and five methods; token stays in Rust | Pass by code inspection and packaged launch |
| No `dangerouslySetInnerHTML`; CSP forbids remote script and connections | Pass by code inspection |

Phase 8 fixed two gaps found in the audit:

1. `admin-token` and `runtime.json` had POSIX mode 0600 only. Windows does not enforce
   that as an ACL. Both now get the same user-only `icacls` rule as credential files.
2. The shell did not start the backend. The packaged shell now starts it and waits for
   the port, so the first screen is not offline on a normal launch.

### Threat model

The trust boundary is the signed-in Windows user. AgentMemory protects against:

- Another local user account.
- A browser page or DNS rebinding that tries to reach the local ports.
- An agent with no permission, a read-only permission, or a revoked token.
- A stale or fake process at the port in `runtime.json`.
- Accidental token display in UI, logs, configs or process arguments.

It does not protect against malicious code running as the same Windows user. Such code
can read the admin token, credential files, `runtime.json` and the database. It can also
start a bridge as any agent whose credential it can read. This is the normal limit of a
local desktop tool without a separate OS security principal or per-process attestation.

Other limits: no code signing, no Windows Credential Manager, no encryption at rest.
The database and backups are plain SQLite files. An unsigned installer can be blocked or
warned about by SmartScreen.

## 8. Clean Windows environment

**Unverified.** No clean Windows VM or separate machine was available. The development
machine has Node.js, Rust, MSVC, npm and the repository. No large toolchain was installed
to fake a clean machine.

The packaged checks do hide Node from `PATH` and use only `runtime\node.exe`, and the
installer test used a fresh install folder and data folder. That is not the same as a
machine that never had Node, Rust or MSVC. A release check on a clean Windows 11 VM
must still verify:

1. Install without admin rights.
2. WebView2 present or installed by the bootstrapper.
3. Launch and create a project and memory.
4. Connect a real MCP client, save and read a memory.
5. Create and read a checkpoint.
6. Restart the app and confirm persistence.
7. Uninstall and confirm data remains.

## 9. Performance and resources

Measured by `scripts/measure.mjs` on the packaged runtime with 1000 memories, 150 tasks
and 20 checkpoints. Keyword numbers are from that run. Semantic numbers below are from
the live Ollama setup on this machine (model `embeddinggemma-2:270m`, 768 numbers).

| Metric | Result |
|---|---|
| Backend cold start to healthy | 287 ms |
| Backend warm start, median of 4 | 253 ms |
| Bridge initialize through MCP | 316 ms (3 concurrent) |
| `/api/v1/dashboard` | 2 ms median, 3 ms p95 |
| Memory list (50 rows) | 1 ms median |
| Keyword search (1000 rows) | 4 ms median, 7 ms p95 |
| Hybrid request with fallback | 4 ms median |
| Save memory | 4 ms median, 6 ms p95 |
| 3 agents, 45 concurrent tool calls | 849 ms, 0 failures |
| Idle backend working set | 74 MiB |
| Idle CPU over 5 s | 0.21% of total machine CPU |
| Database size for the seed | 5.2 MiB |

Not measured: desktop window time to first paint, dashboard browser paint time, long-running
memory growth, and many-agent soak tests. Real hybrid search with Ollama was measured after
the release: one memory indexed, query embed about 13 seconds on this machine, search mode
`hybrid` with semantic available. The
dashboard static build is 367.39 kB JavaScript and 37.24 kB CSS (uncompressed); the API
latency above is not a UI paint measurement.

## 10. Automated verification

| Check | Result |
|---|---|
| `npm ci` | Pass, 184 packages, 0 vulnerabilities |
| `npm run check` | Pass |
| Backend tests | **95 passed in 14 files** |
| Dashboard tests | **17 passed in 1 file** |
| Dashboard type check and build | Pass |
| `scripts/verify-win.ps1` | **40 PASS, 0 FAIL, 0 SKIP** |
| `npm run verify:stdio` | Pass, all 13 steps |
| Installer build | Pass, NSIS 3.10? no: 3.13, 26.10 MiB |
| Install / upgrade / reinstall / uninstall script | 18 of 18 checks true |
| Packaged backup, validate, restore | Pass |
| Security tests | 4 passed in `tests/phase8-security.test.ts` |
| Backup tests | 3 passed in `tests/phase8-backup.test.ts` |

Phase 1–7 tests remain in the suite. The new tests are in
`tests/phase8-backup.test.ts` and `tests/phase8-security.test.ts`.

## 11. Known limitations

1. No real coding-agent product completed an MCP tool call. Claude Code was not logged
   in, Claude Desktop was not configured, and OpenCode had no CLI.
2. No clean-machine test.
3. The installer is unsigned. SmartScreen may warn.
4. The installer uses the default Tauri WebView2 `downloadBootstrapper`. A machine without
   WebView2 needs internet during install. No offline WebView2 installer is embedded.
5. No MSI. Per-machine or enterprise deployment is not prepared.
6. Backup and restore are command-line only. There is no dashboard button and no
   scheduled backup.
7. The uninstaller keeps all user data by design and offers no data-deletion option.
8. Restore requires a stopped backend.
9. NSIS has no repair mode; reinstalling is the repair path.
10. No code signing, auto-update, crash reporting or telemetry.
11. Same-user malicious software can read secrets. Localhost-only binding does not stop
    that.
12. A backup excludes plaintext credential files and the admin token. Moving to a new
    machine needs the whole data folder or new agent registration.
13. Real hybrid search with Ollama is now measured on this machine: index active,
    1 memory indexed, `mode: hybrid`, semantic available. The offline hash provider is not a
    semantic-quality benchmark and is not used when Ollama is available.

## 12. Release blockers

The following must be resolved before a public release:

1. **Real client test.** Connect at least one coding-agent product, with approval, and
   record tool discovery, memory save/search and checkpoint retrieval.
2. **Clean Windows VM test.** Follow the list in section 8, including a machine without
   Node, Rust or MSVC.
3. **Code signing.** Sign the installer and the executable, or document the SmartScreen
   warning as accepted.
4. **WebView2 decision.** Either accept the internet-dependent bootstrapper or embed the
   offline installer (about 130 MB more).

Items that are not blockers for a private, local, unsigned build: no MSI, no GUI backup,
no auto-update, and no code signing. The known limitations above still apply.

## 13. Files added or changed in Phase 8

Added:

- `packages/database/src/backup.ts` — online backup, manifest, validation, restore.
- `apps/backend/src/maintenance.ts` — CLI for backup, validate and restore.
- `scripts/verify-stdio.mjs` — packaged STDIO integration test.
- `scripts/build-installer.ps1` — NSIS build.
- `scripts/measure.mjs` — performance sample.
- `tests/phase8-backup.test.ts`, `tests/phase8-security.test.ts`.
- `docs/AgentMemory-Phase-8.md`, `docs/AgentMemory-Phase-8-Audit.md`.

Changed:

- `apps/dashboard/src-tauri/tauri.conf.json` — NSIS, per-user install, product name,
  resource mapping.
- `apps/dashboard/src-tauri/src/main.rs` — backend auto-start on launch.
- `packages/credentials/src/index.ts` — exported user-only ACL helper.
- `apps/backend/src/files.ts` — ACL on `admin-token` and `runtime.json`.
- `scripts/build.mjs`, `package.json` — maintenance entry and scripts.
- `scripts/package-win.ps1` — copies Phase 8 docs and README.
- `scripts/verify-win.ps1` — 4 new packaged checks.
- `apps/dashboard/src/pages/Settings.tsx` — backup note corrected.
- `README.md` — install, data, backup and build instructions.
