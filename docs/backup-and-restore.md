# Backup and restore

Backups use SQLite's online backup API, so they are safe while the backend runs.
The backup is one database file plus a manifest.

## Create a backup

```powershell
cd "$env:LOCALAPPDATA\AgentMemory Desktop"
.\runtime\node.exe .\app\maintenance.cjs backup
```

Default output:

```
%LOCALAPPDATA%\AgentMemory\backups\agentmemory-<time>\
  agentmemory.db
  manifest.json
```

`manifest.json` records the format, application version, time, size, SHA-256,
SQLite and sqlite-vec versions, schema version and row counts.

Choose another folder:

```powershell
.\runtime\node.exe .\app\maintenance.cjs backup --out D:\backups\agentmemory
```

## Validate a backup

```powershell
.\runtime\node.exe .\app\maintenance.cjs validate "$env:LOCALAPPDATA\AgentMemory\backups\agentmemory-2026-12-14T10-00-00"
```

Validation checks the manifest, file size, SHA-256, `quick_check`, required tables,
the vector table, schema version and row counts. A backup from a newer schema is
refused.

## Restore a backup

Restore needs a **stopped** backend. The tool refuses while `/health` answers.

1. Stop the backend: **Settings → Stop backend**.
2. Run:

   ```powershell
   cd "$env:LOCALAPPDATA\AgentMemory Desktop"
   .\runtime\node.exe .\app\maintenance.cjs restore "<backup-folder>" --confirm
   ```

3. The old database is kept as `agentmemory.pre-restore-<time>.db`.
4. Start the app again.

Restore into a different data folder (safe test):

```powershell
.\runtime\node.exe .\app\maintenance.cjs restore "<backup-folder>" --data-dir "$env:TEMP\am-restore" --confirm
```

## What a backup contains

- The complete SQLite database, including FTS5, the vector table, embedding indexes
  and jobs.
- Agent token **hashes**, not plaintext tokens.
- All project, memory, task, decision, checkpoint and handover text.

## What a backup excludes

- `admin-token`.
- `credentials\*.json` (plaintext agent tokens).
- `runtime.json` and the log.

To move to a new computer, copy the whole data folder, or register agents again.
Backups are sensitive: store them with the same care as the database.

## Limits

- No scheduled backups and no dashboard button.
- Restore is offline only.
- An interrupted upgrade is recovered with a backup and `restore --confirm`.
- Older-schema backups are accepted and migrated on the next start.
