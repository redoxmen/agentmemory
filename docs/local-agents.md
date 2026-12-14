# Local agents

A local agent runs on the same Windows computer as AgentMemory. It can use the STDIO
bridge or the local HTTP MCP endpoint.

## Connection types

| Type | Address | Authentication |
|---|---|---|
| STDIO bridge | `runtime\node.exe app\bridge.cjs --agent <id>` | Bridge reads the credential file |
| Streamable HTTP | `http://127.0.0.1:4766/mcp` | `Authorization: Bearer am_agent_...` |

The bridge is the safer default for desktop clients: the token never appears in the
client configuration.

## Claude Desktop

File: `%APPDATA%\Claude\claude_desktop_config.json`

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

Restart Claude Desktop and approve the server if asked.

## Claude Code

Project file: `.mcp.json` in the project root. User scope: `~/.claude.json`.

```json
{
  "mcpServers": {
    "agentmemory": {
      "type": "stdio",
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

Run `/mcp` in Claude Code to see the server state. Approve the project server when
Claude Code asks.

## OpenCode

File: `opencode.jsonc` in the project, or the global config.

```json
{
  "mcp": {
    "servers": {
      "agentmemory": {
        "type": "local",
        "command": [
          "C:\\Users\\<you>\\AppData\\Local\\AgentMemory Desktop\\runtime\\node.exe",
          "C:\\Users\\<you>\\AppData\\Local\\AgentMemory Desktop\\app\\bridge.cjs",
          "--agent",
          "<agent-id>"
        ]
      }
    }
  }
}
```

Check the MCP panel in OpenCode for the server state.

## Other MCP clients

Any client that supports STDIO servers or Streamable HTTP can connect. For STDIO,
use the same command and `--agent <id>` argument. For HTTP, send the agent token as
a bearer token.

## Verification status

| Client | v1.0.0 status |
|---|---|
| Official MCP client SDK (`npm run verify:stdio`) | Verified |
| Claude Desktop | Config generated; connection not verified end to end |
| Claude Code | Config generated; connection not verified end to end |
| OpenCode | Config generated; connection not verified end to end |

Configuration is not the same as a working connection. Test the client and check its
MCP status page. A tool call that returns data is the proof.

## Permissions

- `read` — list and read projects, memories, tasks, decisions, checkpoints and handovers.
- `write` — also save and update memories, tasks, decisions, checkpoints and handovers.
- Revoking an agent stops its next request.
- An agent cannot read a project it has no permission for, even with a valid id.

## Token rules

- Shown once at agent creation.
- Stored as a SHA-256 hash in the database.
- Plaintext copy in the credential file, ACL-restricted to your Windows user.
- Never in the client configuration, the log or the process arguments.
