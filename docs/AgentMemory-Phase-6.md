# AgentMemory Phase 6 — MCP stdio bridge

Phase 6 adds a standard local MCP server over stdio. A coding agent starts one
small bridge process. The bridge finds or starts the existing backend, verifies
it, authenticates as one agent and forwards MCP calls to the HTTP endpoint on
`127.0.0.1:4766/mcp`. The database, permissions and handover logic are unchanged.

The bridge never owns the database, never exposes admin routes and never stops
the backend when its client disconnects.

## Architecture

```
coding agent (Claude Code, Claude Desktop, OpenCode)
        │  MCP JSON-RPC over stdin/stdout
        ▼
agentmemory-bridge  (one process per client connection)
        │  1. read %LOCALAPPDATA%\AgentMemory\credentials\<agent-id>.json
        │  2. read runtime.json, health check, identity challenge
        │  3. start app/backend.cjs if needed
        │  4. Streamable HTTP + Bearer agent token
        ▼
127.0.0.1:4766/mcp  →  existing backend  →  SQLite
```

The bridge is a proxy, not a second MCP implementation:

| MCP method | Forwarded to |
|---|---|
| `tools/list`, `tools/call` | HTTP MCP client |
| `resources/list`, `resources/templates/list`, `resources/read` | HTTP MCP client |
| `prompts/list`, `prompts/get` | HTTP MCP client |

Initialization and protocol negotiation are handled by the official v2
`@modelcontextprotocol/server` stdio transport. The bridge also uses
`@modelcontextprotocol/client` with `StreamableHTTPClientTransport`. It does not
import the v1 `@modelcontextprotocol/sdk` package.

The low-level server declares only `tools`, `resources` and `prompts`. There is
no handler for any admin route, so admin HTTP endpoints cannot be reached
through MCP.

## STDIO purity

- stdout carries only MCP protocol messages.
- All diagnostics, including errors, go to stderr with the `agentmemory-bridge:`
  prefix. Tokens are redacted.
- Stack traces are hidden unless `AGENTMEMORY_BRIDGE_DEBUG=1`.
- Malformed input receives a JSON-RPC parse error or is dropped by the SDK; it
  does not write text to stdout.
- The bridge exits when stdin closes. On Windows it sets the exit code and lets
  the event loop drain instead of calling `process.exit()` during socket close,
  which can abort libuv.

## Backend discovery and startup

The bridge reads `%LOCALAPPDATA%\AgentMemory\runtime.json` (or the folder in
`AGENTMEMORY_DATA_DIR`) and validates every field: `pid`, `port`, `mcpPort`,
`instanceSecret` shape and `version`.

1. `GET /api/v1/health` must answer with `{ "ok": true }`.
2. `GET /api/v1/identity?nonce=<random>` must return an HMAC-SHA256 signature of
   the nonce made with `instanceSecret`. The bridge compares it in constant time.
3. Only after both checks does it create the HTTP MCP connection and send the
   agent bearer token.

A PID alone is never trusted. If the challenge fails, the bridge does not send
the token. A stale `runtime.json` is ignored. If no backend is healthy, the
bridge starts `app/backend.cjs` with the same Node executable, detached and
unreferenced. Startup is bounded by `AGENTMEMORY_BRIDGE_TIMEOUT_MS` (default
20000 ms). The backend's named-pipe lock makes simultaneous starts safe: one
wins, the others exit with code 3 and the bridges keep polling. Exit code 4
means a port is in use; the bridge reports it and never selects another port.
The bridge does not stop the backend, and it does not restart it forever.

## Credentials

One file per agent:

```
%LOCALAPPDATA%\AgentMemory\credentials\<agent-id>.json
{ "agentId": "...", "token": "am_agent_...", "createdAt": "..." }
```

- The backend writes the file when the owner creates an agent with
  `POST /api/v1/agents`. The token is still shown once in the API response.
- The credentials directory is created with mode 0700. Each file is written
  atomically with mode 0600.
- On Windows, `icacls` removes inheritance and grants full control only to the
  current user, on a best-effort basis. The default data folder already inherits
  the user's profile permissions.
- The token is never stored in the database in plaintext, never appears in a
  client configuration, never goes to stdout/stderr, never appears in process
  arguments and never goes through the bridge.
- An admin token is rejected before any network call because it does not match
  the `am_agent_...` format.
- Unknown or invalid agent ids fail safely. Revoked agents fail on the next
  request.
- `agentmemory-bridge register --agent <id>` reads a token from stdin and
  rewrites a missing or damaged credential file.
- `agentmemory-bridge config --agent <id> [--client ...]` prints the client
  configuration to stdout. It is a CLI mode, not MCP mode, and contains no
  secret.

Agent ids are not secret and are restricted to `[A-Za-z0-9_-]{8,100}` so they
are safe as file names.

## Registration and configuration

PowerShell, with the backend running:

```powershell
$t = Get-Content "$env:LOCALAPPDATA\AgentMemory\admin-token"
$h = @{ Authorization = "Bearer $t" }
$p = Invoke-RestMethod http://127.0.0.1:4765/api/v1/projects -Method Post -Headers $h `
  -ContentType 'application/json' -Body '{"name":"My project"}'
$a = Invoke-RestMethod http://127.0.0.1:4765/api/v1/agents -Method Post -Headers $h `
  -ContentType 'application/json' `
  -Body (@{ name = 'Claude Code'; permissions = @(@{ projectId = $p.id; permission = 'write' }) } | ConvertTo-Json -Depth 5)
$a.agent.id   # pass this to the bridge
```

The token in `$a.token` is already stored in the credential file. Generate the
configuration:

```powershell
.\agentmemory-bridge.cmd config --agent $a.agent.id
.\agentmemory-bridge.cmd config --agent $a.agent.id --client claude-code
.\agentmemory-bridge.cmd config --agent $a.agent.id --client opencode
```

Example for Claude Desktop and Claude Code:

```json
{
  "mcpServers": {
    "agentmemory": {
      "command": "C:\\path\\with spaces\\AgentMemory\\runtime\\node.exe",
      "args": [
        "C:\\path\\with spaces\\AgentMemory\\app\\bridge.cjs",
        "--agent",
        "AGENT_ID"
      ]
    }
  }
}
```

The command is `runtime\node.exe` directly, not the `.cmd` launcher. Windows
clients spawn MCP servers without a shell and cannot execute a `.cmd` file. The
`.cmd` launcher is for manual use and for the `register` and `config` commands.

OpenCode 2 uses a different shape:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "agentmemory": {
        "type": "local",
        "command": [
          "C:\\path\\AgentMemory\\runtime\\node.exe",
          "C:\\path\\AgentMemory\\app\\bridge.cjs",
          "--agent",
          "AGENT_ID"
        ]
      }
    }
  }
}
```

### Client configuration locations

| Client | Location | Status |
|---|---|---|
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json` (Settings → Developer → Edit Config) | Not installed on the test machine; untested |
| Claude Code | `.mcp.json` in the project root (project scope), or `~/.claude.json` (local/user scope) | Installed 2.1.312; config recognized; connection blocked by project approval |
| OpenCode 2 | `opencode.jsonc` project file, or `~/.config/opencode/opencode.jsonc` globally, under `mcp.servers` | Desktop app installed, no CLI; configuration format taken from the official docs; untested |

The locations above come from the official Claude Code, MCP and OpenCode
documentation. Claude Code shows an unapproved `.mcp.json` server as
`Pending approval` and does not connect to it until the user approves it in an
interactive session.

## Real client results

Test machine: Windows, 2026-12-11.

- **Claude Code 2.1.312** (`C:\Users\<user>\.local\bin\claude.exe`): a temporary
  project folder with `.mcp.json` was created; the user's own configuration was
  not changed. `claude mcp list` resolved the packaged `runtime\node.exe` and
  `app\bridge.cjs` and started a health check, but reported
  `Pending approval (run claude to approve)`. Approval is stored in the user's
  Claude state, so the test stopped there. **No tool discovery or memory
  read/write through Claude Code was verified.**
- **Claude Desktop**: not installed. Untested.
- **OpenCode**: `OpenCode.exe` (desktop) is installed, but no `opencode` CLI is
  on PATH and the desktop configuration was not modified. Untested.

Do not read this as confirmed compatibility with any client. The SDK-level
tests and the packaged stdio run pass, but a real coding agent has not completed
a tool call against this bridge on this machine.

## Lifecycle behaviour

| Case | Result |
|---|---|
| Backend already running | Discovered and verified; no new process |
| Backend stopped | Started once; both a single bridge and two simultaneous bridges tested |
| Stale `runtime.json` | Ignored; a new backend is started |
| Backend fails identity challenge | Token not sent; bounded timeout; exit 1 |
| Port in use | Clear error; no fallback port; exit 1 |
| Backend crashes while connected | The next MCP call fails; the bridge does not restart the backend |
| Agent closes normally | stdin EOF, HTTP client closed, exit 0; backend stays up |
| Bridge killed | Backend stays up |
| Credential revoked | The next request is rejected |
| Backend restarted | A new bridge (or the next request after a dropped connection) reconnects |

Retries are bounded. The bridge never loops forever and never leaves orphan
children: the backend is detached, and the bridge only starts it.

## Tests

`npm run check`: typecheck, build and **84 tests in 11 files**.

Phase 6 adds 12 tests in `tests/phase6-bridge.test.ts`:

- STDIO: tools/resources/prompts, malformed input, stdout purity, clean exit.
- Credentials: stored file, ACL, register from stdin, missing/damaged/unknown,
  admin token as agent token, revoked agent.
- Lifecycle: discovery, auto-start with simultaneous bridges, stale runtime,
  identity failure (no token sent), port conflict, backend crash.
- Cross-agent: A writes a memory, task, checkpoint and handover; B resumes,
  updates, creates a linked checkpoint; a read-only agent is denied; restart
  persistence; no token in any bridge stderr.

`scripts/verify-win.ps1`: **31 of 31 checks pass** on the packaged folder with
bundled Node 24.24.0, `PATH` without system Node, and a directory containing a
space. New checks cover the credential file and ACL, generated config (bundled
Node, no token), `.cmd` launcher, bridge startup over stdio, JSON-only stdout,
forwarded `tools/list`, and no token in bridge diagnostics.

Not tested:

- A clean Windows machine that never had Node or the repository.
- A complete real-client session (see above).
- Revocation during an in-flight tool call.
- A real EmbeddingGemma benchmark (no Ollama on this machine).

## Troubleshooting

| Symptom | Check |
|---|---|
| `No credential is stored for agent ...` | Create the agent in the admin API, or run `agentmemory-bridge register --agent <id>` |
| `credential ... is damaged` | Register the token again |
| `rejected the agent credential` | Agent revoked or token rotated; register the current token |
| `backend did not become ready` | Read `%LOCALAPPDATA%\AgentMemory\backend.log`; check `AGENTMEMORY_PORT`/`AGENTMEMORY_MCP_PORT` |
| `ports are in use` | Close the other program; AgentMemory will not choose another port |
| Client shows the server but no tools | Check stderr; in Claude Code approve the project server |
| Icons/status show a disconnected server | Ensure the configured `node.exe` path exists and contains no unquoted issue in JSON |

Diagnostics:

```powershell
$env:AGENTMEMORY_BRIDGE_DEBUG = '1'
.\agentmemory-bridge.cmd --agent AGENT_ID
```

`AGENTMEMORY_DATA_DIR` changes the data and credential folder for all components.
`AGENTMEMORY_BRIDGE_TIMEOUT_MS` changes the startup bound (minimum 1000 ms).

## Security limitations

- The trust boundary is the Windows user account. Any process running as the
  same user can read the credential file and the admin token. There is no
  per-process attestation.
- Any local process that can start the bridge can claim to be the agent, if it
  can read that agent's credential file. This is the same trust model as a local
  MCP server configured with an environment token.
- The bridge's HTTP client identifies itself as `agentmemory-bridge` to the
  backend. Connection records therefore show the bridge, not the product name of
  the coding agent.
- Credentials are files, not the Windows Credential Manager. ACL restriction is
  best effort and was checked with `icacls` on this machine.
- A revoked agent is rejected by the backend on its next request. The bridge
  reports the failure but does not erase the credential file.
- The backend stays running after all bridges exit. There is no idle shutdown or
  tray control yet.

## Files

Added:

- `packages/credentials` — path, validation, atomic save/read, Windows ACL.
- `apps/bridge/src/backend.ts` — runtime validation, health, challenge, startup.
- `apps/bridge/src/proxy.ts` — HTTP MCP client, proxy server, error mapping.
- `apps/bridge/src/main.ts` — CLI, `register`, `config`, MCP mode.
- `apps/bridge/src/log.ts` — stderr and redaction.
- `tests/phase6-bridge.test.ts`.
- `docs/AgentMemory-Phase-6.md`.

Modified:

- `apps/backend/src/server.ts` — `dataDir` option; writes the credential file on
  agent creation.
- `apps/backend/src/lifecycle.ts` — passes `dataDir`.
- `scripts/build.mjs` — `bridge.cjs` entry.
- `scripts/package-win.ps1` — `.cmd` launcher and this document in the package.
- `scripts/verify-win.ps1` — bridge checks.
- `package.json` — `bridge` script.
- `README.md`.

## Remaining work (Phase 7, not started)

- Dashboard for projects, memories, agents, credential rotation and owner
  confirmation.
- Real-client test matrix on clean machines, including approval flows.
- Optional idle backend shutdown and tray control.
- Rotation of the instance secret and admin token.
