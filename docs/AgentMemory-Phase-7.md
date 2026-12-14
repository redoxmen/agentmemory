# AgentMemory Phase 7 — desktop dashboard

Phase 7 adds a Tauri 2 + React 19 dashboard for the existing local backend. The
dashboard reads and writes only through the same `/api/v1` routes that tests and
the MCP bridge already use. There is no second database, no cloud service and no
new authentication system.

## Architecture

```
Tauri window (React 19 + Vite)
  │  invoke("api_request", { method, path, body })
  ▼
Rust command (src-tauri/src/main.rs)
  │  1. read %LOCALAPPDATA%\AgentMemory\admin-token
  │  2. read runtime.json for the live API port (the instance secret is ignored)
  │  3. HTTP/1.1 request to 127.0.0.1, Authorization: Bearer <admin token>
  ▼
existing backend  → SQLite
```

Browser development mode uses a Vite proxy on `127.0.0.1:5173`. The proxy adds
the admin token and removes `Origin`; the token never reaches the page. The page
has no token in JavaScript, cookies, `localStorage` or `sessionStorage`.

The dashboard never starts or stops the backend on window close. The only stop
path is the Settings button, behind a confirmation dialog, which calls the
existing `/api/v1/admin/shutdown`. Closing the window does nothing to the
backend process.

## Pages

| Page | What it does |
|---|---|
| Dashboard | Real totals, recent activity, recent checkpoints and handovers, backend and embedding status. |
| Projects | List, search, create, edit, soft-delete. Shows real per-project counts. |
| Project overview | Latest checkpoint, recent activity, details, connected agents, project delete. |
| Memories | Search (keyword/semantic/hybrid with honest fallback), category/status/confirmation filters, pagination, create/edit/supersede, owner confirmation, delete. |
| Tasks | Open/completed/all views, priority and text filters, create/edit, inline status change, delete. |
| Decisions | Active/history/all views, create, edit, supersede, history chain, explicit no-alternatives note. |
| Checkpoints | Timeline, status and restored badges, parent/child links, manual create, detail view, compare two checkpoints. Author-reported tests, Git and files are labelled. |
| Handovers | Saved handovers, detail with verified facts, agent observations, assumptions, pending work, blockers, bugs, decisions, changed files, reported tests, avoid-changing and next action. Deep links to memories and tasks. |
| Agents | Create with per-project read/write permissions, view status and last use, connections, recent activity, change permissions, revoke. New token shown once. |
| MCP Connections | Agent selector, backend/bridge/configuration readiness, token-free JSON for Claude Desktop, Claude Code and OpenCode, copy button, client file location and steps. |
| Activity | MCP tool/resource/prompt traffic with agent, project, kind, result and time filters, plus pagination. Sizes and timings only. |
| Embeddings | Provider, model, digest, dimension, health, index status, queue counts, last error. Retry and confirmed reindex. Hash provider is labelled as not real semantic quality. |
| Settings | Version, health, ports, runtime, data folder, database counts, diagnostics JSON, confirmed shutdown. |

Sidebar project selection persists per tab in `sessionStorage` (a project id,
never a credential). Large lists load up to 200 rows and paginate in the page.

## Security

- The admin token stays in Rust in packaged mode and in the Vite proxy in
  development mode. It is never returned to the page.
- Agent tokens are shown only once, in the create dialog. The token is not kept
  in component state after the dialog closes and never appears in the agent list,
  configuration snippets or diagnostics.
- Credential files and `runtime.json` contents are never sent to the page. The
  Rust proxy reads only `port` from the runtime file and ignores `instanceSecret`.
- `api_request` accepts only `/api/v1/` paths and five HTTP methods.
- All text is rendered as text. The app uses no `dangerouslySetInnerHTML`.
- Closing the window does not stop the backend. Shutdown needs a confirmation.
- Agent observations stay unconfirmed. The owner confirms or removes
  confirmation explicitly; the confirm dialog explains the effect on handovers.
- Test results, Git references and changed files from checkpoints and handovers
  are labelled "reported, not verified" or "reported, not checked".
- MCP configuration is always labelled as generated, not installed or tested.
  The dashboard writes no client configuration file.

## MCP configuration

The configuration contains the packaged Node executable and
`app\bridge.cjs` plus `--agent <agent-id>`. It contains no token. The bridge
reads the credential file and starts or finds the backend. Generated JSON is
shown for three clients:

- Claude Desktop: `mcpServers.agentmemory`, `command` + `args`.
- Claude Code: `.mcp.json`, `mcpServers.agentmemory` with `type: "stdio"`.
- OpenCode: `mcp.servers.agentmemory` with `type: "local"` and a `command` array.

`bridge_info` returns paths only when `runtime\node.exe` and `app\bridge.cjs`
exist next to the dashboard executable. In browser development mode the paths
are unavailable and the page says so.

## Backend additions for this phase

Three read-only routes were added so the dashboard does not calculate numbers
in the frontend:

| Route | Purpose |
|---|---|
| `GET /api/v1/dashboard` | Totals, project summaries, latest checkpoint, recent checkpoints/handovers/activity. |
| `GET /api/v1/activity?limit=` | Recent request events joined to agent and project names, `limit` 1–500. |
| `GET /api/v1/projects/:id/handovers` | Saved handovers, newest first. |

`GET /api/v1/status` now also returns `apiPort`, `mcpPort` and `dataDir`.

No route returns a token, credential file, instance secret or raw request
arguments.

## Tests

Backend: `tests/phase7-api.test.ts` covers admin-token enforcement on the new
routes, real dashboard totals, activity field shape and `limit` bounds, safe
activity rows, and saved-handover listing.

Frontend: `apps/dashboard/tests/dashboard.test.tsx` covers navigation and
project selection, loading and empty states, backend-unavailable and 401 states,
memory search/filter/edit, owner confirmation, unsafe HTML, API errors, task
status updates, decision history and supersede, checkpoint rendering and
comparison, handover provenance, agent creation with a one-time token and
revocation, MCP configuration without a token, activity filters, and embedding
status/retry/confirmed reindex.

The tests found and fixed two real bugs: a modal effect re-focused the close
button on every keystroke, and memory edit/supersede from the detail dialog used
a cleared selection.

## Windows packaging

`package-win.ps1` now also builds the dashboard and copies `dist` to
`dist\win\dashboard`. If a native release executable exists at
`apps\dashboard\src-tauri\target\release\agentmemory-dashboard.exe`, it is copied
to `dist\win\AgentMemory.exe`. `verify-win.ps1` checks the dashboard assets and,
only when the executable is present, starts it and confirms the backend stays
healthy when the window process exits.

### Native build

`scripts\install-build-tools.ps1` installs what the build needs, with an
elevated PowerShell: the MSVC v143 x64/x86 build tools and a Windows 11 SDK
through the Visual Studio Build Tools bootstrapper, then Rust stable with the
`x86_64-pc-windows-msvc` host through rustup. The dashboard uses the
`@tauri-apps/cli` development dependency (`npm run tauri -w @agentmemory/dashboard
-- build`).

Built and checked on this machine with cargo 1.100.1, rustc 1.100.1, MSVC
14.44.35207 and Windows SDK 10.0.22621.0:

- `npx tauri build --no-bundle` compiled `agentmemory-dashboard.exe` in 3m 49s
  (release, web assets embedded from `apps\dashboard\dist`).
- `package-win.ps1` copied it to `dist\win\AgentMemory.exe`.
- `verify-win.ps1` passed all 36 checks with no skip, including the desktop
  shell checks: the shell launches and its exit does not stop the backend.
- Live run: the packaged backend was seeded with one project, two memories and
  one agent, then `dist\win\AgentMemory.exe` was started against that data
  directory. The window rendered real totals (1 project, 2 active memories),
  version, ports and health, so the Rust proxy read the admin token and reached
  the API. The MCP Connections page reported "Packaged Node and bridge found"
  and generated a config pointing at
  `dist\win\runtime\node.exe` and `dist\win\app\bridge.cjs` with the agent id
  and no token.
- The running backend stayed up after the shell process was killed.

### Still not done

- No real Claude Desktop, Claude Code or OpenCode client was connected with the
  generated configuration.
- No installer bundle was produced: the build used `--no-bundle`, so there is no
  MSI or NSIS setup.
- No clean-machine test was performed in this phase.
