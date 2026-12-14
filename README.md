<div align="center">

<img src="assets/brand/hero.svg" alt="AgentMemory — One memory. Every agent. Never lose context." width="100%" />

**One memory. Every agent. Never lose context.**

AgentMemory is a local-first persistent memory platform for AI coding agents. It lets
multiple agents share project knowledge, decisions, tasks, checkpoints and handovers
through the Model Context Protocol (MCP).

[Download for Windows](https://github.com/redoxmen/agentmemory/releases/latest) ·
[Quick start](docs/quick-start.md) ·
[Architecture](docs/architecture.md) ·
[Security](docs/security.md)

</div>

---

## The problem

AI coding agents have a limited context window. When you change agent, close a
session or start a new chat, important project knowledge disappears:

- Why was this design chosen?
- What was already tried and failed?
- What is the next step?
- Which files changed, and which tests pass?

Every new session starts again from zero. AgentMemory keeps that knowledge outside
the conversation, in one database on your computer.

## How it works

1. You create a **project** and an **agent** in the desktop app.
2. The agent starts the **STDIO bridge**. The bridge finds the local backend, proves
   it owns the data folder, and reads the agent's credential.
3. The agent calls MCP tools such as `save_memory`, `search_memories`,
   `create_checkpoint` and `resume_project`.
4. The backend stores the data in **SQLite** and indexes it for keyword and
   semantic search.
5. Any other agent with permission to the same project reads the same knowledge.
6. The desktop **dashboard** shows and edits everything, with no agent needed.

```mermaid
flowchart LR
  A[Claude Desktop / Claude Code / OpenCode] -->|STDIO| B[AgentMemory bridge]
  A -->|HTTP /mcp| C[Local MCP server]
  B --> D[Backend 127.0.0.1:4765]
  C --> D
  D --> E[(SQLite WAL + FTS5 + sqlite-vec)]
  F[Tauri desktop dashboard] -->|admin token, /api/v1| D
```

<p align="center">
  <img src="assets/brand/architecture.svg" alt="Architecture diagram" width="100%" />
</p>

## Features

| Feature | What it gives you |
|---|---|
| **Shared project memory** | Memories with categories, importance, confirmation and supersede |
| **Keyword and semantic search** | SQLite FTS5 plus sqlite-vec vectors; hybrid mode falls back to keywords |
| **Tasks and decisions** | Track pending work and keep the reason behind a choice |
| **Checkpoints** | Save objective, completed work, blockers, files, tests and the next action |
| **Handovers** | A generated brief for the next agent, built from a checkpoint |
| **Resume context** | One size-limited package with the latest state and next steps |
| **Agent permissions** | Read or write per project, per agent; revoke at any time |
| **Activity log** | Tool calls, duration, size and success; no argument values |
| **Local-only networking** | Both servers bind to `127.0.0.1`; host and origin checks block browsers |
| **Backup and restore** | Online SQLite backup with SHA-256 manifest and validation |
| **Desktop app** | Dark dashboard with 13 pages and a per-user Windows installer |

## Screenshots

| Dashboard | Project memories |
|---|---|
| ![Dashboard](assets/screenshots/dashboard.png) | ![Memories](assets/screenshots/memories.png) |

| Checkpoints | Settings |
|---|---|
| ![Checkpoints](assets/screenshots/checkpoints.png) | ![Settings](assets/screenshots/settings.png) |

The screenshots come from a demo instance with sample data. Agent connections and
remote pages are marked as pending in this release (see [Limitations](#limitations)).

## Download and install

The primary download is the Windows desktop installer:

**→ [Latest release](https://github.com/redoxmen/agentmemory/releases/latest)**

Release assets:

| File | Purpose |
|---|---|
| `AgentMemory-Setup.exe` | Windows 10/11 x64 installer, per-user, no admin rights |
| `SHA256SUMS.txt` | SHA-256 checksum for the installer |

The release page contains the full release notes.

1. Download `AgentMemory-Setup.exe`.
2. Check the SHA-256 value against `SHA256SUMS.txt`:

   ```powershell
   Get-FileHash .\AgentMemory-Setup.exe -Algorithm SHA256
   ```

3. Run the installer. Windows SmartScreen may warn because the file is not code
   signed. See [Is this file safe?](#is-this-file-safe) before you continue.
4. Open **AgentMemory** from the Start Menu. The app starts the backend.
5. Create a project, add an agent, and copy its MCP configuration.

Full steps: [Installation](docs/installation.md) · [Quick start](docs/quick-start.md).

### Is this file safe?

The installer is **not code signed** in v1.0.0. SmartScreen can show
"Windows protected your PC". Do not ignore a warning without checking:

1. Compare the SHA-256 of your download with `SHA256SUMS.txt` in the same release.
2. Confirm the release page is `github.com/redoxmen/agentmemory/releases`.
3. If the values differ, delete the file and download again.

The installer only writes to `%LOCALAPPDATA%\AgentMemory Desktop`. It does not
request administrator rights. User data stays in `%LOCALAPPDATA%\AgentMemory`.

## Quick start

```text
1. Open AgentMemory.
2. Projects → New project. Give it a name.
3. Agents → New agent. Choose the project and "write" permission.
4. Copy the token now. It is shown once.
5. MCP Connections → copy the configuration for your client.
6. Restart the client and approve the server.
7. Ask the agent to call list_projects, then resume_project.
```

The client configuration contains the agent id, not the token. The token stays in
`%LOCALAPPDATA%\AgentMemory\credentials\<agent-id>.json`.

```json
{
  "mcpServers": {
    "agentmemory": {
      "command": "C:\\Users\\<you>\\AppData\\Local\\AgentMemory Desktop\\runtime\\node.exe",
      "args": [
        "C:\\Users\\<you>\\AppData\\Local\\AgentMemory Desktop\\app\\bridge.cjs",
        "--agent",
        "<agent-id>"
      ]
    }
  }
}
```

## Agent integration

| Client | Status in v1.0.0 | Configuration |
|---|---|---|
| Official MCP client SDK | **Verified** against the packaged bridge | `npm run verify:stdio` |
| Claude Desktop | Configuration generated; **not verified end to end** | `%APPDATA%\Claude\claude_desktop_config.json` |
| Claude Code | Configuration generated; **not verified end to end** | `.mcp.json` or `~/.claude.json` |
| OpenCode | Configuration generated; **not verified end to end** | `opencode.jsonc` |

AgentMemory does not claim support for every AI agent. Any MCP client that can start
a STDIO server or connect to a local HTTP MCP endpoint can use it. Support means
"the protocol works", not "this exact product was tested".

Details: [Local agents](docs/local-agents.md) · [Remote agents](docs/remote-agents.md).

## Local and remote connections

**Local (works today).** An agent on the same Windows computer starts the bridge or
connects to `http://127.0.0.1:4766/mcp`. No internet and no account are needed.

**Remote (not in this release).** There is no remote gateway, connector, relay or
hosted MCP endpoint in the code. A cloud-hosted agent cannot reach your database.
This is planned, not built. See [Remote agents](docs/remote-agents.md).

Even with a future remote gateway, access would depend on the desktop PC, the
backend and the connector being online. AgentMemory is not a cloud service.

## Security and privacy

- Both HTTP servers bind to `127.0.0.1` only.
- The admin token is 256-bit random, stored in a user-only file.
- Agent tokens are 256-bit random, shown once, and stored as SHA-256 hashes.
- Every MCP read and write checks the agent's project permission.
- The bridge verifies a challenge before it sends an agent token.
- No telemetry, no crash upload, no analytics, no account.
- The database and backups are **not encrypted at rest**.
- Any program that runs as your Windows user can read the data folder.

Read the full [threat model and limits](docs/security.md).

## System requirements

| Item | Requirement |
|---|---|
| OS | Windows 10 1809+ or Windows 11, x64 |
| Disk | About 105 MB installed, plus data |
| Runtime | Bundled Node.js; no separate install |
| WebView | Microsoft Edge WebView2 (usually present; installer can download it) |
| Memory | About 80 MB idle for the backend |
| Embeddings (optional) | Ollama with a 768-dimension embedding model |

## Technology stack

- **Desktop:** Tauri 2, Rust, React 19, Vite 8, TypeScript
- **Backend:** Node.js 24, Fastify 5
- **Data:** SQLite (WAL), FTS5, sqlite-vec, better-sqlite3
- **Protocol:** Model Context Protocol (STDIO bridge and Streamable HTTP)
- **Embeddings:** Ollama, default model `embeddinggemma-2:270m`
- **Packaging:** NSIS per-user installer, bundled Node runtime

## Development

```bash
npm ci
npm run check          # type checks, backend tests, dashboard tests, dashboard build
npm run dev            # backend on 127.0.0.1:4765, MCP on 127.0.0.1:4766
npm run dashboard:dev  # dashboard on 127.0.0.1:5173
```

Build the Windows installer (PowerShell, Node 22.12+, Rust and MSVC installed):

```powershell
.\scripts\package-win.ps1
.\scripts\build-installer.ps1
```

Full setup: [Development](docs/development.md) · [Release process](docs/release-process.md).

## Testing and verification

| Check | Command | Last result |
|---|---|---|
| Type checks and all tests | `npm run check` | Pass: 95 backend, 17 dashboard |
| Packaged Windows checks | `.\scripts\verify-win.ps1` | 40 pass, 0 fail |
| Real STDIO MCP cycle | `npm run verify:stdio` | Pass, 20 tools |
| Performance sample | `node scripts/measure.mjs` | See `docs/architecture.md` |

See [Troubleshooting](docs/troubleshooting.md) if a check fails.

## Roadmap

- Remote MCP gateway and connector with separate authentication
- Code signing for the installer
- Backup and restore buttons in the dashboard
- More verified agent integrations
- Optional at-rest encryption

Roadmap items are not promises and are not in v1.0.0.

## Limitations

- No remote access. Local agents only.
- The installer is unsigned. SmartScreen may warn.
- No clean-machine test was possible before this release. See `docs/audit.md`.
- No coding-agent product completed a tool call in this verification round. The
  packaged bridge was verified with the official MCP client SDK instead.
- Backup and restore are command-line only.
- Backup excludes the plaintext credential files and the admin token.
- Restore needs a stopped backend.
- Uninstall keeps all data. Delete `%LOCALAPPDATA%\AgentMemory` by hand to remove it.
- Semantic search needs Ollama. Keyword search always works.
- Closing the window does not stop the backend. Stop it in Settings.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) first. For security problems, follow
[SECURITY.md](SECURITY.md) and do not open a public issue.

## License

MIT. See [LICENSE](LICENSE).

## Support

- [Open an issue](https://github.com/redoxmen/agentmemory/issues)
- [Discussions](https://github.com/redoxmen/agentmemory/discussions)
- [Troubleshooting guide](docs/troubleshooting.md)
- [Backup and restore](docs/backup-and-restore.md)
