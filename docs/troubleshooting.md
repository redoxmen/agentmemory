# Troubleshooting

## The backend does not start

1. Open **Settings** and check the backend state.
2. Read `%LOCALAPPDATA%\AgentMemory\backend.log`.
3. Close the app, then start it again.
4. If the log says the port is in use, find the other process:

   ```powershell
   Get-NetTCPConnection -LocalPort 4765 -ErrorAction SilentlyContinue
   ```

5. Change the port for a manual start:

   ```powershell
   $env:AGENTMEMORY_PORT = 4865
   $env:AGENTMEMORY_MCP_PORT = 4866
   .\runtime\node.exe .\app\backend.cjs
   ```

Exit codes: `0` normal stop, `1` failure, `3` already running, `4` port in use.

## Port conflicts

The default ports are `4765` (API) and `4766` (MCP). Only one backend can own a data
folder. Close the other instance, or set `AGENTMEMORY_PORT` and
`AGENTMEMORY_MCP_PORT` before you start the backend.

Remember that closing the window does **not** stop the backend. Stop it in
**Settings → Stop backend**.

## The app opens but shows "Backend offline"

- Wait a few seconds; the shell starts the backend on launch.
- Check `backend.log`.
- Check Windows Security or antivirus quarantine.
- Start the backend by hand with the bundled runtime and read the error.

## MCP client cannot connect

1. In **MCP Connections**, confirm **Bridge files** shows **Ready**.
2. Confirm the paths in the client configuration match the installed folder.
   The default is `%LOCALAPPDATA%\AgentMemory Desktop`.
3. Confirm the agent is not revoked and has permission on the project.
4. Use the full path to `runtime\node.exe`; do not rely on a global `node`.
5. Restart the client after you change the configuration.
6. Check the client's own MCP status page. Generated configuration is not a
   connection.

Test the bridge directly:

```powershell
cd "$env:LOCALAPPDATA\AgentMemory Desktop"
.\runtime\node.exe .\app\bridge.cjs --agent <agent-id>
```

A line `Connected to AgentMemory at http://127.0.0.1:4765` means the bridge works.

## Agent authentication fails

- The token is shown once. If it is lost, create a new agent or re-register the
  credential file.
- A revoked agent fails on its next request.
- The admin token cannot be used on MCP routes.
- Check that the credential file exists:
  `%LOCALAPPDATA%\AgentMemory\credentials\<agent-id>.json`.

## Remote gateway is offline

There is no remote gateway in v1.0.0. Remote access is not supported. See
[Remote agents](remote-agents.md).

## Embeddings are off or the provider is unreachable

Keyword search still works.

1. Install Ollama.
2. Pull the model:

   ```powershell
   ollama pull embeddinggemma-2:270m
   ```

3. Check that Ollama answers:

   ```powershell
   curl http://127.0.0.1:11434/api/tags
   ```

4. Open **Embeddings** in the app and choose **Reindex**, or **Retry failed**.
5. On a slow machine, raise the timeouts before the backend starts:

   ```powershell
   $env:AGENTMEMORY_EMBEDDING_TIMEOUT_MS = "120000"
   $env:AGENTMEMORY_EMBEDDING_QUERY_TIMEOUT_MS = "60000"
   ```

6. Set `AGENTMEMORY_EMBEDDINGS=off` to skip the worker completely.

The first request can take about a minute while Ollama loads the model.

## Search returns no results

- Search is scoped to one project. Select the project first.
- Inactive memories are hidden unless you include them.
- Hybrid mode falls back to keyword when embeddings fail.
- Try a shorter query and the `keyword` mode to separate search from embeddings.

## Installer is blocked by SmartScreen

The installer is unsigned. Check the SHA-256 against `SHA256SUMS.txt` in the same
release, then use "More info → Run anyway" if the values match. Do not bypass the
warning without checking.

## Uninstall kept my data

That is by design. Delete `%LOCALAPPDATA%\AgentMemory` by hand to remove all data.

## Reset the admin token

Stop the backend, delete `%LOCALAPPDATA%\AgentMemory\admin-token`, then start the
backend. A new token is created. The dashboard reads it automatically. Other tools
that used the old token must use the new one.

## Collect diagnostics

**Settings → Copy JSON** exports version, runtime, ports, paths and row counts. It
contains no tokens or instance secret. Attach it to an issue.
