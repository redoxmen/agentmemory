# Development

## Requirements

- Node.js 22.12 or newer (24 recommended)
- npm 10 or newer
- Rust and the MSVC C++ build tools, only for the desktop shell
- NSIS 3.13, only for the installer (Tauri downloads it on first use)

Install the Visual Studio build tools once, in an elevated PowerShell:

```powershell
.\scripts\install-build-tools.ps1
```

## Install and run

```bash
npm ci
npm run build
npm run dev
```

The backend prints its data folder and ports. It listens on `127.0.0.1:4765` (API)
and `127.0.0.1:4766` (MCP). Data defaults to `%LOCALAPPDATA%\AgentMemory`; set
`AGENTMEMORY_DATA_DIR` to use another folder.

Dashboard with hot reload:

```bash
npm run dashboard:dev
```

It listens on `127.0.0.1:5173` and adds the admin token on a local proxy. The token
never reaches the browser page.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `AGENTMEMORY_DATA_DIR` | `%LOCALAPPDATA%\AgentMemory` | Data folder |
| `AGENTMEMORY_PORT` | `4765` | Admin API port |
| `AGENTMEMORY_MCP_PORT` | `4766` | MCP port |
| `AGENTMEMORY_EMBEDDINGS` | on | `off` disables the embedding worker |
| `AGENTMEMORY_EMBEDDING_TIMEOUT_MS` | `60000` | Document embedding timeout |
| `AGENTMEMORY_EMBEDDING_QUERY_TIMEOUT_MS` | `30000` | Query embedding timeout |
| `AGENTMEMORY_BRIDGE_DEBUG` | off | `1` prints bridge debug lines |

## Repository layout

```
apps/backend       admin API and MCP server
apps/bridge        STDIO MCP bridge
apps/dashboard     React dashboard and Tauri shell
packages/core      business services
packages/database  schema, migrations, search storage, backup
packages/embeddings embedding provider and job queue
packages/mcp       MCP tools, resources and prompts
packages/shared    schemas and shared types
packages/credentials credential files and ACLs
scripts            build, package, verify and release scripts
tests              backend and package tests
docs               project documentation
```

## Checks

```bash
npm run typecheck
npm test
npm run check          # typecheck + tests + dashboard build
npm run verify:stdio   # packaged STDIO cycle
```

Packaged Windows checks (PowerShell):

```powershell
.\scripts\verify-win.ps1
```

## Build the installer

```powershell
.\scripts\package-win.ps1
.\scripts\build-installer.ps1
```

Output: `dist\win\AgentMemory-Desktop-Setup.exe`.

## Versioning

One version across all packages. Set it with:

```bash
node scripts/set-version.mjs 1.0.1
```

The script updates `package.json` files, dependency versions, the Tauri config, the
Rust crate, the backend and bridge version constants, the backup manifest version and
the dashboard display. Update `CHANGELOG.md` by hand.

## Code style

- TypeScript strict mode.
- Zod at every input boundary.
- No HTML injection in the dashboard.
- Keep secrets out of logs, URLs and process arguments.
- Add a test for every behaviour change in the backend.
