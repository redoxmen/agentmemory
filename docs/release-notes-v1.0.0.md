# AgentMemory 1.0.0

**One memory. Every agent. Never lose context.**

First public release of AgentMemory: local-first persistent memory for AI coding
agents on Windows.

## What is new

- Desktop app with a dark dashboard for projects, memories, tasks, decisions,
  checkpoints, handovers, agents and MCP connections.
- Local admin API and MCP server on `127.0.0.1`.
- STDIO MCP bridge with backend discovery and per-agent credentials.
- 20 MCP tools, 1 resource type and 4 prompts with project permissions.
- Keyword search (FTS5), semantic search (sqlite-vec) and hybrid ranking.
- Optional Ollama embeddings; default model `embeddinggemma-2:270m`.
- Checkpoints, handovers, resume context and checkpoint comparison.
- Online backup, validation and restore.
- Per-user Windows installer with a bundled Node runtime. No admin rights.

## Download

| File | Purpose |
|---|---|
| `AgentMemory-Setup.exe` | Windows 10/11 x64 installer |
| `SHA256SUMS.txt` | SHA-256 checksum |

Verify before you run:

```powershell
Get-FileHash .\AgentMemory-Setup.exe -Algorithm SHA256
```

The installer is not code signed, so SmartScreen may warn. Check the checksum and
the release page before you continue.

## Install

1. Run `AgentMemory-Setup.exe`.
2. Open **AgentMemory** from the Start Menu.
3. Create a project and an agent.
4. Copy the MCP configuration from **MCP Connections**.

Full guide: `docs/installation.md` and `docs/quick-start.md`.

## Upgrade

Install over the existing version. User data in `%LOCALAPPDATA%\AgentMemory` is kept.

## Uninstall

Uninstall removes program files. It keeps user data. Delete
`%LOCALAPPDATA%\AgentMemory` by hand to remove all data.

## System requirements

- Windows 10 1809+ or Windows 11, x64
- Microsoft Edge WebView2
- Optional: Ollama for semantic search

## Known limitations

- No remote gateway or remote MCP access. Local agents only.
- The installer is unsigned.
- No clean-machine test was possible before this release.
- No coding-agent product completed a tool call in this verification round. The
  packaged bridge was verified with the official MCP client SDK.
- Backup and restore are command-line only; restore needs a stopped backend.
- Uninstall keeps all data by design.
- Semantic search needs Ollama; keyword search always works.

## Verification

- 95 backend tests, 17 dashboard tests: pass.
- Packaged Windows checks: 40 pass, 0 fail.
- Packaged STDIO MCP cycle with the official client SDK: pass, 20 tools.

See `docs/audit.md` for what was verified and what was not.
