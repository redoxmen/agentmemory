# Architecture

AgentMemory is one local backend, one SQLite database, one desktop dashboard and a
thin MCP bridge. Everything runs under one Windows user account.

![Architecture](../assets/brand/architecture.svg)

## Components

| Component | Path | Role |
|---|---|---|
| Desktop shell | `apps/dashboard/src-tauri` | Tauri 2 window, starts the backend, proxies `/api/v1` with the admin token |
| Dashboard | `apps/dashboard` | React 19 pages for projects, memories, tasks, decisions, checkpoints, handovers, agents, activity, embeddings and settings |
| Backend | `apps/backend` | Fastify 5 admin API on `127.0.0.1:4765` and MCP server on `127.0.0.1:4766` |
| Bridge | `apps/bridge` | STDIO MCP proxy; finds or starts the backend, checks identity, reads the credential |
| MCP tools | `packages/mcp` | 20 tools, 1 resource type, 4 prompts with permission checks |
| Core services | `packages/core` | Business rules for projects, memories, tasks, decisions, checkpoints, handovers and resume |
| Database | `packages/database` | Schema, migrations, FTS5, sqlite-vec, agents, backup |
| Embeddings | `packages/embeddings` | Ollama provider, job queue, index lifecycle |
| Credentials | `packages/credentials` | Token files and Windows ACL helper |
| Shared | `packages/shared` | Zod schemas, types, redaction |

## Request paths

### Admin API (dashboard)

```
React page → Tauri api_request → Rust adds admin token → 127.0.0.1:4765/api/v1/...
```

- The token never reaches the web view.
- Rust allows only `/api/v1/` paths and five methods.
- CSP blocks remote scripts and connections.

### MCP over STDIO (most agents)

```
client → runtime\node.exe app\bridge.cjs --agent <id> → 127.0.0.1:4766/mcp
```

1. The bridge reads `runtime.json` from the data folder.
2. It calls `/api/v1/health` and an HMAC challenge on `/api/v1/identity`.
3. It checks the answer against the instance secret in `runtime.json`.
4. It reads `credentials\<agent-id>.json`.
5. It forwards MCP messages and adds the agent token to HTTP requests.

A stale `runtime.json` is ignored. If the backend is not running, the bridge starts it
with the bundled Node runtime.

### MCP over HTTP

A local client can connect directly to `http://127.0.0.1:4766/mcp` with an agent
bearer token. The admin token is refused on MCP routes.

## Data model

| Table group | Contents |
|---|---|
| `projects` | Name, description, folder path (text only), tech stack |
| `memories` | Category, content, importance, status, source, confirmation |
| `tasks` | Title, status, priority, completion time |
| `decisions` | Title, decision, reason, status, supersede chain |
| `checkpoints` | Objective, completed and pending work, blockers, bugs, decisions, files, tests, next action |
| `handovers` | Stored JSON document built from a checkpoint |
| `agents`, `agent_permissions` | Token hash, prefix, project access |
| `request_events` | Tool name, duration, byte counts, success, cleaned error |
| `embedding_*` | Indexes, items, jobs |

Deletes are soft deletes (`deleted_at`) where history matters.

## Search

1. **Keyword:** SQLite FTS5 with BM25 ranking.
2. **Semantic:** sqlite-vec cosine distance over 768-number vectors.
3. **Hybrid:** merges both ranks with reciprocal-rank fusion.

If the embedding provider is offline, times out, or the index is not active, hybrid
search returns keyword results and reports `semantic.available: false` with a reason.
Keyword search never depends on embeddings.

## Process and data locations

| Item | Location |
|---|---|
| Program files | `%LOCALAPPDATA%\AgentMemory Desktop` |
| Database | `%LOCALAPPDATA%\AgentMemory\agentmemory.db` |
| Admin token | `%LOCALAPPDATA%\AgentMemory\admin-token` |
| Agent credentials | `%LOCALAPPDATA%\AgentMemory\credentials\<agent-id>.json` |
| Runtime ports and secret | `%LOCALAPPDATA%\AgentMemory\runtime.json` |
| Log | `%LOCALAPPDATA%\AgentMemory\backend.log` |
| Backups | `%LOCALAPPDATA%\AgentMemory\backups\` |

One backend per data folder, guarded by a named pipe. A second start exits with code 3.

## Performance (development machine, 1000 memories)

| Metric | Result |
|---|---|
| Cold start to healthy | 287 ms |
| Warm start, median | 253 ms |
| Dashboard endpoint | 2 ms median |
| Keyword search | 4 ms median |
| Save memory | 4 ms median |
| 45 concurrent tool calls | 849 ms, 0 failures |
| Idle working set | 74 MiB |

Semantic queries depend on the embedding model and hardware. On the reference
machine one Ollama query embedding took about 13 seconds.

## What is not in the architecture

- No cloud service, account system or sync.
- No remote gateway or connector.
- No background repository indexing.
- No auto-update.
