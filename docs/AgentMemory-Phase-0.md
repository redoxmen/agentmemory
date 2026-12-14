# AgentMemory: Phase 0 (Architecture and Plan, revision 2)

Date: 11 December 2026. No application code has been written yet.

## 1. In simple words
AgentMemory is a **shared notebook** on your computer. One AI agent writes what it did. The next agent reads it and continues.

## 2. Tested, untested, assumed

**Tested (cloud Linux, Node 22 only. None of this is a Windows acceptance test)**
- MCP v2 over Fastify: an old-style and a new-style client both called a tool
- In that test, a missing token got 401 and a foreign Origin got 403
- better-sqlite3 13.2.0 loads sqlite-vec 0.1.9; keyword search (FTS5) works with node:sqlite
- Vector search kept two indexes separate and rejected a wrong dimension

**Untested**
- Everything on Windows: native modules, packaging, tray, process start and stop
- Embeddings with Ollama or llama.cpp
- Claude Code, OpenCode or any other real client
- The stdio bridge

**Assumed (must be proven)**
- The Windows files shipped inside better-sqlite3 and sqlite-vec load with the Node 24 we bundle
- They need no extra DLL on a clean PC
- A backend started separately by Tauri survives the window app closing

## 3. Stack decisions

| Part | Choice | Why |
|---|---|---|
| Desktop | Tauri 2 (2.13) | Small installer, official sidecar support |
| UI | React 19, Vite 8, Tailwind 4, Lucide | As you asked |
| Language | TypeScript, pinned in Phase 1 | Version 7 is very new. Use 6 if any tool breaks on 7 |
| Runtime | Node 24 LTS, shipped inside the app | You never install Node |
| Local API | Fastify 5 | Mature and simple |
| MCP | See section 3a | v2 only. The v1 package `@modelcontextprotocol/sdk` is banned |
| Database | SQLite, better-sqlite3, FTS5, sqlite-vec | Tested together above |
| Vector storage | Behind a small adapter | sqlite-vec is still version 0.x |
| Tests | Vitest | Fits Vite |
| Embeddings | `embeddinggemma-2:270m`, 768 numbers per text | The model and tag exist |

**Packaging:** ship the official `node.exe` plus our bundled JavaScript and native files. This is easier to debug than squeezing everything into one .exe. Tauri's own guide shows the one-file method, so we prove ours with a small test in Phase 1.

**Embeddings plan**
- Version 1 development: Ollama adapter.
- Installer goal: bundle `llama-server` (from llama.cpp) and download the model on first run, so Ollama is not needed. llama.cpp supports this model from build b11454.
- Ollama support for this model was uneven at launch, especially outside Mac. You need a recent Ollama, and we test it on your PC before Phase 3.
- Ollama and llama.cpp vectors are treated as different indexes unless tests prove they match.

## 3a. MCP SDK v2 (checked against npm and official docs)

| Package (exact version) | Use |
|---|---|
| @modelcontextprotocol/server 2.5.0 | `McpServer`, `createMcpHandler` |
| @modelcontextprotocol/client 2.5.0 | bridge and tests |
| @modelcontextprotocol/node 2.1.2 | `toNodeHandler` |
| @modelcontextprotocol/fastify 2.0.1 | `createMcpFastifyApp` (needs Fastify 5.2+) |

- HTTP: `createMcpHandler(factory)` wrapped by `toNodeHandler`. It builds a new server per request.
- `legacy: 'stateless'` is the default and also serves 2025-era clients. We keep it.
- Clients: `StreamableHTTPClientTransport`; `versionNegotiation: {mode: 'auto'}` for the new protocol.
- stdio: `serveStdio` from `@modelcontextprotocol/server/stdio`.
- **Trap:** the Fastify package README shows `NodeStreamableHTTPServerTransport` per request. The protocol docs list that transport as the 2025-era entry, so we do not copy that example.
- `createMcpFastifyApp` checks Host. Our test also saw a bad Origin rejected. We add our own tests for both.
- A test blocks any import of the v1 package.

## 3b. Backend lifecycle

The backend is **its own per-user background process**. It is not tied to the window.

| Event | What happens |
|---|---|
| Start | The tray app or the stdio bridge checks health. If none answers, it starts `node.exe backend.js` detached, with no console |
| Only one copy | Lock file plus fixed ports. A second copy exits |
| Discovery | `%LOCALAPPDATA%\AgentMemory\runtime.json`: process id, ports, instance secret. Readable by your user only |
| Talking | Tauri uses the HTTP API on 4765 with the admin token. Live updates use server-sent events |
| Is it really ours? | Before sending a token, the caller sends a random number and the backend must sign it with the instance secret |
| Close window | Window hides. Backend keeps running |
| Quit tray app | Backend keeps running |
| "Stop AgentMemory" | A separate, confirmed menu item. Calls an admin shutdown endpoint |
| Shutdown | Stop new requests, finish current ones (5 s limit), checkpoint WAL, close database, remove runtime.json |
| Crash | The tray app checks every 5 s and restarts with growing delay, at most 5 times in 10 minutes, then shows an error |
| Crash with no tray app | The bridge restarts it on next use. HTTP-only agents wait until the app is opened (optional start at login) |
| Port taken | Clear error. Never silently switch ports |

Tauri must not start it as a child that dies with the app. Proving this on Windows is Phase 7 work, with an early spike if you want it.

## 3c. Authentication

- **Admin token** for the dashboard, **one agent token per agent**. Agent tokens never open admin routes.
- Token: 32 random bytes with a short public id. Shown once.
- The database stores only a SHA-256 hash, compared in constant time. Revoke sets `revoked_at`; the next request fails.
- **stdio bridge:** "Add agent" saves that agent's token in a user-only file under `%LOCALAPPDATA%\AgentMemory\credentials`. The client config holds only `--agent <id>`. The bridge reads the file and sends `Authorization: Bearer`.
- **HTTP clients** must be given the token in their own config (an environment variable where the client allows it).
- Logs and telemetry never store the Authorization header or token. They record the agent id. A redaction test enforces this.
- **Limit:** the admin token and bridge tokens must be readable to be used. A program running as your Windows user could read them.

## 3d. Embeddings

- One provider interface: describe, health, embed documents, embed query.
- An index is identified by provider, runtime version, model, model digest, dimension, text prefix and normalisation. Any difference means a new index, unless a test proves compatibility.
- Switching: build the new index, then activate it in one step. The old one stays usable meanwhile.
- Saving a memory never waits for embeddings. Keyword search needs no embedding runtime.

## 3e. Vector storage

- One sqlite-vec table per **dimension**, with a fixed name from a migration: `vec_768`.
- Many indexes share it, separated by an `index_id` partition key.
- A new dimension (for example 1024) needs a new reviewed migration. Unsupported dimensions are refused.
- Model names are only ever stored as bound values, never used to build SQL.
- A mapping table links vector row, index and memory. Our code deletes vectors with their memory, since virtual tables have no foreign keys.

## 3f. Project safety

The first version saves only what you or an agent **explicitly sends**. A project folder path is stored as text and never opened. Folder indexing comes later, with preview, your approval, `.gitignore` and secret exclusions.

## 4. Architecture

```mermaid
flowchart TD
  UI[Dashboard: Tauri + React] -->|API 127.0.0.1:4765| S
  A[Agent using HTTP] -->|127.0.0.1:4766/mcp| S
  B[Agent using stdio] --> BR[stdio bridge] -->|4766/mcp| S
  S[One backend service] --> C[Memory, retrieval, handover]
  C --> DB[(SQLite + FTS5 + vectors)]
  C --> E[Embedding provider]
  S --> M[Permissions and traffic log]
```

Important design points:
1. **Only the backend touches the database.** This avoids two programs writing at once.
2. **The new MCP version has no sessions.** So each agent gets its **own access token**. The token is its identity and can be revoked. For HTTP agents, "connected" means "active recently". The stdio bridge can report real connect and disconnect.
3. **Every tool call names its project.** The "active project" on screen is the last one used.
4. **The backend outlives the window.** See section 3b.
5. **Older MCP clients** must also work. We test both protocol styles.
6. **`resume_project` is a tool**, not only a resource or prompt, because clients differ in what they support.

## 5. Folder structure

```
AgentMemory/
  apps/
    desktop/       React UI and src-tauri
    backend/       API, MCP hosting, startup
    bridge/        stdio to HTTP
  packages/
    shared/        types and validation
    database/      migrations and repositories
    core/          memory, tasks, retrieval, handover, permissions
    embeddings/    providers and queue
    mcp/           tools, resources, prompt
  tests/           integration and retrieval quality
  docs/            decisions and guides
  scripts/
```
Git integration and backup start as folders inside `core`. They become packages only if they grow.

## 6. Database plan

| Table | Main contents |
|---|---|
| projects | name, folder path, description, tech stack |
| memories | project, category, content, importance, source type, agent, confirmed, status, superseded_by |
| memories_fts | keyword index |
| embedding_indexes | provider, model, dimension, state |
| embedding_items | links memory, index and vector row |
| vec_768 | vectors, partitioned by index |
| embedding_jobs | waiting and failed work |
| tasks | title, status, priority |
| decisions | decision, reason, replaced_by |
| checkpoints | state, next steps, files, Git commit, agent |
| events | project history |
| agents | name, token hash, revoked time |
| agent_permissions | agent, project, read or write |
| agent_connections | connect and disconnect times |
| request_events | tool, duration, sizes, success, cleaned error |
| schema_migrations | applied versions |

Rules: foreign keys on, WAL mode, soft delete first, UTC times.
**Trust rule:** an agent cannot mark something as a confirmed user requirement. Only you can, in the dashboard.

## 7. Risks

| Risk | What we do |
|---|---|
| Embedding model is new (October 2026) | Test early; keyword search always works |
| MCP version 2 is new and clients lag | Support old and new; test real clients |
| Agents may ignore the workflow prompt | Give setup text for each client's instruction file |
| Other programs or websites calling localhost | Tokens, Host and Origin checks |
| Secrets saved inside memories | Secret detection before saving and logging (not perfect) |
| Stored text could trick the next agent | Show its source and label it as information, not orders |
| Windows antivirus warns on unsigned installer | Expected without a paid signing certificate |
| I only have Linux | Build on a Windows CI machine; you test the installer |

## 8. Phases and "done" tests
Each phase waits for your approval.

| Phase | Work | Done when |
|---|---|---|
| 1 | Backend, migrations, projects, manual memories, Windows packaging test | See section 9 |
| 2 | Full memory editing, tasks, decisions, keyword search | Add, edit, supersede and search work |
| 3 | Embeddings, vectors, hybrid search | 50 test queries; right memory in top 5 at least 85% of the time; works with model off |
| 4 | MCP tools, resources, prompt, tokens | A real client saves and reads; calls without a token fail |
| 5 | Checkpoint and resume | Agent B continues from Agent A with no copy and paste |
| 6 | stdio bridge, permissions, traffic | Two agents at once; revoke works |
| 7 | Dashboard (8 sections) | Every number comes from the database |
| 8 | Security audit, concurrency, backup, recovery | Restore gives the same data back |
| 9 | Windows installer | Installs and runs on a clean Windows PC |

Change from your order: the **admin token starts in Phase 1** and agent tokens in Phase 4, so the server is never open. Folder indexing is a separate later step, after Phase 8 unless you want it sooner.

## 9. Phase 1 final plan

**Steps**
1. Workspace: npm workspaces, exact versions, lock file, TypeScript 6, Vitest, Node 24 LTS (exact patch pinned)
2. **Packaging experiment first**, because it is the biggest unknown
3. Database: connection, WAL, foreign keys, numbered migrations (`schema_migrations`, `projects`, `memories`)
4. Project create, list, get, update. Manual memory create and list (`source_type = manual_entry`)
5. API on 127.0.0.1: health, status, the routes above, admin token, Host and Origin checks
6. Single instance, runtime.json, graceful shutdown
7. Tests and notes

**Files**
- root: `package.json`, `tsconfig.base.json`, `.gitignore`, `README.md`
- `packages/shared`, `packages/database`, `packages/core`
- `apps/backend`
- `scripts/package-win.ps1`, `scripts/verify-win.ps1`
- `tests/`, `docs/windows-packaging.md`

**Not in Phase 1:** MCP, embeddings, search, folder scanning, dashboard, tray, installer, agent tokens.

**The packaging experiment** produces a folder with official `node.exe` (checksum verified), bundled backend JavaScript, better-sqlite3, sqlite-vec and their Windows binaries.

**Acceptance criteria**

Cloud (needed, but not enough):
- [ ] Type check, build and tests pass
- [ ] Migrations run on an empty database and are safe to run twice
- [ ] A failed migration rolls back

Your Windows PC (required):
- [ ] The package script builds the folder
- [ ] With Node removed from PATH, the bundled `node.exe` starts the backend
- [ ] The verify script confirms it is using the bundled runtime
- [ ] better-sqlite3 and sqlite-vec load; a test vector insert and search works
- [ ] A project and a manual memory survive a restart
- [ ] A request without the token is refused; the server listens only on 127.0.0.1
- [ ] A second copy exits cleanly; shutdown leaves a healthy database
- [ ] The folder works from a path with spaces

Clean Windows (no Node installed: Windows Sandbox, a VM or another PC):
- [ ] The same verify script passes
- [ ] Any DLL (such as the Visual C++ runtime) or ABI problem is written in `docs/windows-packaging.md`

If no clean machine is available, this stays marked **untested** and Phase 9 cannot pass without it.

## 10. What I need from you
- Output of `node -v`, `git --version`, `winver`
- Whether you can use Windows Sandbox or another PC without Node
- Node 24 on your PC is needed to **build** (not to run). Rust is not needed until Phase 7
