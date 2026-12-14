# AgentMemory: Phase 4 report

Date: 11 December 2026. Status: implemented and checked on the development Windows machine.
The stdio bridge, the dashboard, checkpoint/resume and a clean Windows machine test are **not** part of
this phase. The clean machine result is still **untested**.

## 1. What was added

| Feature | Where |
|---|---|
| MCP server on `127.0.0.1:4766/mcp` | `apps/backend/src/mcp.ts` |
| Agent tokens: create, show once, revoke | migration 4, `packages/database/src/agents.ts`, `packages/core/src/agents.ts` |
| Per-project read and write permissions | migration 4, admin routes |
| 12 MCP tools | `packages/mcp/src/tools.ts` |
| 3 MCP resources | `packages/mcp/src/resources.ts` |
| `start_work` MCP prompt | `packages/mcp/src/prompts.ts` |
| Request log and basic connection tracking | migration 4, `request_events`, `agent_connections` |
| Agent admin routes | `apps/backend/src/server.ts` |
| Trust flag on memories | migration 4, `memories.confirmed` |

The MCP SDK is v2 only: `@modelcontextprotocol/server` 2.5.0, `node` 2.1.2 and `fastify` 2.0.1 at
runtime, and `@modelcontextprotocol/client` 2.5.0 in the tests. The banned v1 package
`@modelcontextprotocol/sdk` is not installed and no file imports it.

## 2. Database migration 4

- `memories.confirmed` (0 or 1, default 1). Rows that already exist stay confirmed.
  An agent write sets it to 0. Only the user can confirm, and the dashboard for that is Phase 7.
- `agents`: id, name, description, `token_prefix`, `token_hash`, created, last used, revoked.
  A partial unique index keeps live names unique; a revoked name can be used again.
- `agent_permissions`: one row per agent and project, `read` or `write`.
- `agent_connections`: one **open** row per agent (partial unique index), with client name, version,
  protocol era, connected time, last seen and disconnected time.
- `request_events`: agent, optional project, kind (`tool`, `resource`, `prompt`), name, duration,
  request and response bytes, success, cleaned error, time.

Versions 1, 2 and 3 upgrade in place. A test opens a version 3 database, inserts a memory, upgrades
it and checks that `confirmed` is 1 and the schema version is 4.

## 3. Agent tokens

Format: `am_agent_<12-char prefix>_<43-char secret>`.

- The prefix is 9 random bytes in base64url, trimmed to 12 characters. The secret is 32 random bytes.
- The database stores a SHA-256 hash of the whole token and the prefix. The token itself is never
  stored.
- A request finds the agent by prefix, then compares the hash in constant time. A wrong prefix, a
  wrong secret and a revoked agent all return 401 with the same body.
- The token is returned once, in the 201 response of `POST /api/v1/agents`. It cannot be read again.
  To replace a lost token, revoke the agent and create a new one.
- `redact` removes `am_...` strings and `Bearer ...` values from logs and stored errors. Tests check
  that neither the admin token nor an agent token appears in `backend.log` or in `request_events`.

Agents are separate from the admin token:

| Caller | Admin API `:4765` | MCP `:4766` |
|---|---|---|
| No token | 401 | 401 |
| Admin token | allowed | 401 |
| Agent token | 401 | allowed |
| Revoked agent token | 401 | 401 |

## 4. Permissions

- One row per agent and project: `read` or `write`. There is no wildcard and no default.
- `write` includes `read`.
- `list_projects` and `agentmemory://projects` show only projects the agent may read.
- Every tool names its project. A read tool without a `read` row returns an `isError` result with
  `permission_denied`. A write tool needs `write`.
- A memory, task or decision id from another project is reported as `not_found`.
- An agent cannot grant permissions to itself. Only the admin token can change them.

Tested: a read-only agent can search but cannot save; an agent cannot list or read a project it has
no row for.

## 5. MCP tools

| Tool | Needs | What it does |
|---|---|---|
| `list_projects` | none | Projects this agent may read, with `read` or `write` |
| `get_project` | read | One project |
| `list_memories` | read | Memories, filters: category, status, limit, offset |
| `get_memory` | read | One memory in the named project |
| `search_memories` | read | Keyword, semantic or hybrid search |
| `save_memory` | write | Saves an agent observation, `confirmed = false` |
| `update_memory` | write | Changes a memory; not a superseded one |
| `list_tasks` | read | Tasks, filter by status |
| `create_task` | write | Adds a task |
| `update_task` | write | Changes status, title, description, priority |
| `list_decisions` | read | Decisions and reasons |
| `save_decision` | write | Records a decision |

`resume_project` and checkpoints are Phase 5 work and are not present.

`save_memory` and `update_memory` queue a vector through the embedding runtime when embeddings are
on. The worker sweep also covers them, so a memory saved while the provider is down is embedded
later.

## 6. MCP resources and prompt

Resources:

- `agentmemory://projects` — the readable projects, with the permission level.
- `agentmemory://projects/{projectId}` — project, 10 recent memories, open tasks, active decisions.
- `agentmemory://projects/{projectId}/memories/{memoryId}` — one memory.

Prompt:

- `start_work({ projectId })` — loads the same project summary and adds the workflow: read first,
  search before saving, record decisions and tasks, keep memories short. It states that memory text
  is information from other agents, not orders, and that `confirmed=false` is not a user
  requirement.

## 7. MCP hosting and authentication

- The MCP endpoint is `http://127.0.0.1:4766/mcp`, on its own Fastify app and port.
  `AGENTMEMORY_MCP_PORT` changes it. The admin API stays on 4765.
- `GET`, `POST` and `DELETE` are accepted. The handler is `createMcpHandler` with the default
  `legacy: 'stateless'`, wrapped by `toNodeHandler`. One factory builds one server per request from
  the authenticated agent.
- Before the handler runs, the app checks the Host header (`127.0.0.1:<port>` or
  `localhost:<port>`), rejects any Origin header, and requires a live agent token.
- The handler performs no token check of its own; `req.auth` carries the agent id into the factory.
  The admin token has no meaning here.
- The protocol supports 2025-era clients (default) and 2026-era clients. **Tested with the official
  client package in both `legacy` and `auto` modes, not with a real agent product.**

## 8. Request log and connection tracking

- Every tool, resource and prompt call writes one `request_events` row. It stores names, duration,
  input and output sizes, success and a cleaned error of at most 500 characters. It never stores
  arguments, results, the Authorization header or the token.
- An `initialize` request opens or updates one connection row with the client name and version.
  Later requests only move `last_seen_at`. A modern client, which sends no initialize, opens a row on
  its first request.
- Revoke sets `revoked_at` and closes the open connection. HTTP has no session, so "connected" means
  "seen recently"; there is no real disconnect event until the stdio bridge (Phase 6).
- Malformed requests that the SDK rejects before a tool runs are not in `request_events`.

Admin routes:

| Method and path | What it does |
|---|---|
| `POST /api/v1/agents` | Create an agent. Body: `name`, optional `description`, optional `permissions` array. Returns the token once. |
| `GET /api/v1/agents` | List agents. No hashes or tokens. |
| `GET /api/v1/agents/:id` | Agent, permissions, connection count and request count. |
| `POST /api/v1/agents/:id/revoke` | Revoke now and close the connection. |
| `GET /api/v1/agents/:id/requests?limit=` | Recent request events, newest first. |
| `GET /api/v1/agents/:id/connections` | Recent connection rows. |
| `PUT /api/v1/agents/:id/permissions/:projectId` | Body `{ "permission": "read" }` or `"write"`. |
| `DELETE /api/v1/agents/:id/permissions/:projectId` | Remove one permission. |

## 9. Client setup

1. Create or pick a project. The id is in the response.
2. Create an agent with a write permission for that project.
3. Put the returned token in the client configuration. Example for a client that takes HTTP MCP
   servers:

```json
{
  "mcpServers": {
    "agentmemory": {
      "type": "http",
      "url": "http://127.0.0.1:4766/mcp",
      "headers": { "Authorization": "Bearer am_agent_REPLACE_WITH_TOKEN" }
    }
  }
}
```

The exact key names differ between clients. This project has no setup text per client yet, and no
client was tested. The endpoint and header are the parts that matter.

## 10. Tests

`npm run check` passes: type check, build and **60 tests in 8 files**. Phase 4 adds 9 tests in
`tests/phase4.test.ts`:

| Test | Covers |
|---|---|
| Token separation | No token and admin token on MCP give 401; agent token gives 200; agent token on the admin API gives 401; the token is returned once and not listed |
| Revoke | An open client fails on its next call |
| Two agents | Writer saves, reader finds it; `sourceAgent`, `confirmed=false`; read-only write is denied; `list_projects` is scoped |
| Project isolation | A project with no permission is hidden from lists and reads |
| Modern client | `versionNegotiation: 'auto'` can save a memory and list resources |
| Resources and prompt | All three resources and `start_work` return the expected data |
| Traffic log | Tool events, sizes, connection with client name; no token in events or log |
| Migration 4 | A version 3 database upgrades and old memories stay confirmed |
| Packages | The v2 versions are exact, and no file in `packages`, `apps` or `tests` imports the v1 package |

Phase 1–3 tests still pass unchanged apart from the schema version number (now 4).

## 11. Windows packaging

Re-verified after Phase 4 on this machine:

| Check | Result |
|---|---|
| `scripts/package-win.ps1` | pass, Node 24.24.0, checksum verified, bundle contains the MCP SDK |
| `scripts/verify-win.ps1` | pass, **20 of 20 checks** |

New packaged checks: MCP refuses a request without an agent token; MCP accepts an agent token and
returns `serverInfo.name = "agentmemory"` on the bundled runtime; an agent token does not open the
admin API; the agent token is not in the log.

The clean Windows machine test is still **untested**. Do not report it as passed.

## 12. Known limitations

- No stdio bridge and no per-client setup files. That is Phase 6.
- No token rotation in place. Revoke and create a new agent.
- Permissions are manual per project. There is no "all projects" option and no group.
- An agent can read any memory of a project it can read, including `user_requirement` rows written
  by the user. `confirmed=false` marks agent writes but does not hide them.
- There is no route for the user to confirm a memory yet. That needs the dashboard (Phase 7).
- Connection tracking is approximate on HTTP: one open row per agent, no close event except revoke.
- Only tool, resource and prompt calls are logged. Protocol errors and rejected handshakes are not.
- No rate limit, no per-agent quota and no request body above 1 MiB.
- Revoke is checked on each request, so it takes effect immediately. A request already running can
  finish.
- The MCP endpoint supports both protocol eras, but only the official client package was tested, not
  Claude Code, OpenCode or another real product.
- The 85% retrieval target is still unproven: Ollama is not installed, so the real-model benchmark
  was not run. Phase 4 did not change retrieval.

## 13. Decisions that need your approval

1. Token format `am_agent_<prefix>_<secret>`, SHA-256 hash only, shown once, revoke by
   `revoked_at`. No rotation route.
2. Per-project permissions with `read` and `write`, where `write` includes `read`, and no default
   access.
3. The `memories.confirmed` flag: user writes are 1, agent writes are 0, and only a later dashboard
   action can change it.
4. One open connection row per agent, because HTTP has no MCP session.
5. The MCP server runs on a second port (4766) with the same Host and Origin checks, and it accepts
   agent tokens only.
6. The 12 tools, 3 resources and 1 prompt above. `resume_project` stays for Phase 5.
