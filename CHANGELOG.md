# Changelog

All notable changes to AgentMemory are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] — 2026-12-14

First public release. Local-first memory for AI coding agents on Windows.

### Added

- Desktop dashboard (Tauri 2, React 19) with projects, memories, tasks, decisions,
  checkpoints, handovers, agents, MCP connections, activity, embeddings and settings.
- Local admin API on `127.0.0.1:4765` and MCP server on `127.0.0.1:4766`.
- STDIO MCP bridge with backend discovery, HMAC challenge and credential files.
- 20 MCP tools, one resource type and four prompts with per-project permissions.
- Keyword search with FTS5, semantic search with sqlite-vec, and hybrid ranking.
- Optional Ollama embeddings. The default model is `embeddinggemma-2:270m`.
- Checkpoints, handovers, resume context and checkpoint comparison.
- Agent tokens with SHA-256 storage, project permissions and revocation.
- Online backup, validation and restore with a SHA-256 manifest.
- Per-user NSIS installer with a bundled Node 24 runtime and no admin rights.
- Public documentation, brand assets, screenshots and GitHub Actions workflows.

### Security

- Both servers bind to `127.0.0.1` with exact Host and Origin checks.
- Admin and agent tokens are separated. The admin token is refused on MCP routes.
- Credential files, the admin token and `runtime.json` get a user-only ACL.
- Token-like strings are redacted from logs and stored errors.

### Known limitations

- No remote gateway or remote MCP access.
- The installer is unsigned, so SmartScreen may warn.
- No clean-machine test was possible before this release.
- No coding-agent product completed a tool call in this verification round. The
  packaged bridge was verified with the official MCP client SDK.
- Backup and restore are command-line only and restore needs a stopped backend.
- Uninstall keeps all user data by design.
- Semantic search needs Ollama; keyword search always works.

## [0.1.0] — development

Internal phase builds 0 to 8. Not published.

- Phase 1: SQLite schema, projects and memories.
- Phase 2: tasks, decisions, status and supersede.
- Phase 3: embeddings, keyword, semantic and hybrid search.
- Phase 4: agents, tokens, permissions and request events.
- Phase 5: checkpoints, handovers, resume and MCP tools.
- Phase 6: STDIO bridge and client configurations.
- Phase 7: desktop dashboard and Tauri shell.
- Phase 8: installer, backup and restore, security audit, release validation.
