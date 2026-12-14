# Quick start

This guide takes you from a fresh install to a memory saved by an agent.

## 1. Open the app

Start **AgentMemory** from the Start Menu. The top-right corner shows
**Connected** when the backend is healthy.

## 2. Create a project

1. Open **Projects**.
2. Choose **New project**.
3. Enter a name, for example `My API`.
4. Optional: add a description, folder path and tech stack.
5. Save.

## 3. Add a memory by hand

1. Open the project.
2. Open **Memories**.
3. Choose **New memory**.
4. Pick a category, for example `architecture`.
5. Write one useful fact. Save.

The dashboard marks a memory you wrote as confirmed. Agent writes are unconfirmed
until you confirm them.

## 4. Create an agent

1. Open **Agents**.
2. Choose **New agent**.
3. Give it a name, for example `claude-code`.
4. Choose the project and **write** permission.
5. Copy the token when it appears. It is shown once.

The token is also saved in
`%LOCALAPPDATA%\AgentMemory\credentials\<agent-id>.json`. The file is readable only
by your Windows user.

## 5. Connect a client

1. Open **MCP Connections**.
2. Choose the agent.
3. Choose your client tab.
4. Copy the configuration.
5. Paste it into the client config file shown on the page.
6. Restart the client and approve the server.

The configuration contains the agent id, not the token. The bridge reads the token
from the credential file.

## 6. First agent calls

Ask the agent to run these tools in order:

```text
list_projects
resume_project { "projectId": "<id>" }
```

`list_projects` returns projects the agent can read. `resume_project` returns the
latest checkpoint, handover, memories, decisions, pending tasks and next steps.

## 7. Save work before you stop

Ask the agent to:

```text
create_checkpoint
```

Give it a title, a summary, what is done, what is pending and the next action. The
next session can start with `resume_project` or `get_latest_checkpoint`.

## Where to go next

- [Local agents](local-agents.md) — client configuration details
- [Backup and restore](backup-and-restore.md)
- [Troubleshooting](troubleshooting.md)
