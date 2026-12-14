# Security

## Reporting a vulnerability

Do not open a public issue for a security problem. Use GitHub private vulnerability
reporting on the repository, or contact the maintainer listed in `SECURITY.md`.
Include the version, the steps and the impact. You will get a reply as soon as
possible. Please give time for a fix before public disclosure.

## Trust model

The trust boundary is the **signed-in Windows user**. AgentMemory protects against:

- Another local Windows user account.
- A web page or DNS rebinding that tries to reach the local ports.
- An agent with no permission, read-only permission or a revoked token.
- A stale or fake process at the port in `runtime.json`.
- Accidental token display in the UI, logs, configuration or process arguments.

AgentMemory does **not** protect against malicious code that runs as the same
Windows user. Such code can read the admin token, credential files, `runtime.json`
and the database. This is the normal limit of a local desktop tool.

## Controls

| Control | Implementation |
|---|---|
| Network binding | Both servers bind to `127.0.0.1` only |
| Host check | `Host` must be `127.0.0.1:<port>` or `localhost:<port>` |
| Origin check | Every browser `Origin` is rejected |
| Admin auth | 256-bit token, SHA-256, constant-time compare |
| Agent auth | 256-bit token, SHA-256 hash at rest, shown once |
| Credential files | `icacls` rule for the current user only |
| Runtime file | User-only ACL; instance secret never leaves the backend process |
| Bridge | Health check and HMAC challenge before the token is sent |
| Permissions | Every MCP read and write checks the project permission |
| Cross-project access | Rejected by explicit `projectId` checks |
| Redaction | Token-like strings are removed from logs and stored errors |
| Dashboard | Admin token stays in Rust; CSP forbids remote scripts |
| HTML injection | No `dangerouslySetInnerHTML` |

## Secrets at rest

| Secret | Location | Protection |
|---|---|---|
| Admin token | `%LOCALAPPDATA%\AgentMemory\admin-token` | User-only ACL, plaintext |
| Agent token | `credentials\<id>.json` | User-only ACL, plaintext |
| Agent token hash | SQLite `agents` table | SHA-256 |
| Instance secret | `runtime.json` | User-only ACL, plaintext |

There is **no encryption at rest**. The database and backups are plain SQLite files.
Use Windows BitLocker or another full-disk encryption product if the disk can be
stolen.

## Backups

A backup contains all project text, task and decision text, checkpoint content and
agent token hashes. It does not contain plaintext credential files or the admin
token. Treat a backup as sensitive data.

## Data sent off the computer

Nothing, unless you enable embeddings with a provider that is not local. The default
Ollama endpoint is `http://127.0.0.1:11434`, so text stays on the machine. Do not
point `AGENTMEMORY_EMBEDDING_URL` at a remote service unless you accept that project
text leaves the computer.

## Installer

The v1.0.0 installer is unsigned. Windows SmartScreen may warn. Verify the SHA-256
checksum from the same GitHub release. A future release can add code signing.

## Known limits

- Same-user malware can read all secrets and data.
- No encryption at rest, no Windows Credential Manager integration.
- No remote gateway, so no remote attack surface exists today.
- No auto-update channel, so updates are manual.
- Local denial of service is possible if another process takes the ports.
