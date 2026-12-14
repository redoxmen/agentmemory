# AgentMemory: Phase 5 report

Date: 11 December 2026. Status: implemented and checked on the development Windows machine.
The clean Windows machine test is still **untested**. There is no stdio bridge, dashboard or tray app.

## 1. What was added

| Feature | Where |
|---|---|
| Persistent checkpoints with history and parent links | migration 5, `packages/database/src/checkpoints.ts`, `packages/core/src/checkpoints.ts` |
| Checkpoint lifecycle: create, list, get, latest, update, supersede, restore, compare | `CheckpointService`, HTTP routes |
| Structured handover with provenance | `HandoverService`, `handoverDocumentSchema` |
| Resume context for a new agent | `ResumeService` |
| 8 MCP tools | `packages/mcp/src/tools.ts` |
| 3 MCP resources and 3 prompts | `packages/mcp/src/resources.ts`, `prompts.ts` |
| Owner confirmation of a memory | `POST /api/v1/memories/:id/confirm` |

Agent A can save its working state and Agent B can resume it with no manual context copy. This is
tested with two independent agent tokens over MCP, including a full backend restart.

## 2. Database migration 5

New tables only; existing rows are untouched.

- `checkpoints`: all checkpoint fields below, plus `status`, `parent_checkpoint_id`,
  `superseded_by`, `restored_at`, creator and times. List fields are JSON text.
  Indexes on `(project_id, created_at)`, `(project_id, status)` and the parent.
- `handovers`: `project_id`, `checkpoint_id`, the validated document JSON, status, creator and time.
  A handover is a snapshot. Later checkpoint edits do not change a saved handover.

Versions 1–4 upgrade in place. A test opens a version 4 database, upgrades it, and checks the schema
version, the old memory and both new tables. `vec_768` and the FTS index are not touched.

## 3. Checkpoint schema

| Field | Rule |
|---|---|
| `id` | UUID |
| `projectId` | Existing, live project |
| `title` | 1–200 characters |
| `summary` | 10–4000 characters. A shorter summary is rejected. |
| `objective` | Up to 2000 characters |
| `completedWork`, `pendingWork` | Up to 100 strings each, 1–2000 characters |
| `blockers`, `knownBugs`, `assumptions`, `avoidChanges` | Up to 50 strings each |
| `decisions` | Up to 30 `{ title, decision, reason }` objects |
| `memoryIds`, `taskIds` | Up to 100 ids each; every id must exist in the same project and must not be deleted |
| `changedFiles` | Up to 200 `{ path, change }` objects. Only what the caller sends. |
| `tests` | Up to 100 `{ name, result, notes }` objects; `result` is passed, failed, skipped or unknown |
| `gitRef` | Up to 300 characters or null. Never read from Git. |
| `nextAction` | Up to 1000 characters. Required unless `informational` is true. |
| `informational` | Boolean. Such a checkpoint may have no next action or work lists, but still needs a summary. |
| `status` | `active` or `superseded` |
| `parentCheckpointId` | Optional. Must be in the same project and must not make a cycle. |
| `createdBy` | `agent` or `owner`, plus `createdByAgentId` |

Quality rules:

- A non-informational checkpoint needs a next action, and at least one work item or a next action.
- Unknown, foreign or deleted memory and task ids are rejected.
- The parent chain is checked for cycles, up to 100 links.
- Id lists are de-duplicated.
- The checkpoint is written with all references and its parent link in one transaction. A failure
  writes no row.

## 4. Checkpoint lifecycle

| Action | Rule |
|---|---|
| Create | New row. If no parent is given, the current latest active checkpoint becomes the parent. The old checkpoint stays active and unchanged. |
| List | Newest first; filter by status; limit 1–200. |
| Latest | Newest active checkpoint. A restored checkpoint counts from its restore time. |
| Update | Active checkpoints only. A superseded checkpoint returns 409. A patch keeps fields it does not mention. |
| Supersede | One transaction: inserts the replacement, then marks the old row `superseded` with `superseded_by`. The replacement's parent defaults to the old checkpoint. |
| Restore | A superseded checkpoint becomes active again, gets `restored_at`, and becomes the latest. History is kept. |
| Compare | Two checkpoints in one project. Returns changed fields and added/removed items for every list, including memory and task ids. |

Old checkpoints are never overwritten or deleted.

## 5. Handover format

A handover is built from one checkpoint and stored as a JSON document. It answers the ten questions
in the brief:

1. **What is this project?** `project` (name, description, tech stack).
2. **What was the agent trying to do?** `objective` and `summary`.
3. **What work is done?** `agentObservations` (completed work).
4. **What files changed?** `changedFiles` — only reported files.
5. **What tests ran?** `tests` — only reported tests and results.
6. **What decisions were made?** `decisions` from the checkpoint plus active project decisions.
7. **What problems remain?** `blockers`, `knownBugs`, `pendingWork`.
8. **What first?** `nextAction`.
9. **What must not change?** `avoidChanging`.
10. **What to inspect?** `inspect.memories` and `inspect.tasks`, with ids.

Every list item carries `{ text, source, confidence }`:

| Group | Content | Confidence |
|---|---|---|
| `verifiedFacts` | Project record and memories the owner confirmed | `verified` |
| `agentObservations` | Summary, completed work, changed files, checkpoint decisions, unconfirmed memories, notes about deleted references | `reported` / `unverified` |
| `assumptions` | What the checkpoint author said they did not verify | `unverified` |
| `pendingWork`, `blockers` | Unfinished work and open tasks | `pending` |
| `knownBugs` | Reported bugs | `unverified` |

An agent observation is never turned into a confirmed user requirement. Only the owner can set
`memories.confirmed`, through the admin route.

Size limits: 40 observations, 30 pending items, 25 decisions, 20 assumptions, 10 memory references,
15 task references, 100 changed files, 50 tests. Long text is cut with `…`.

Missing records: if a referenced memory or task was deleted after the checkpoint was written, the
handover skips the row and adds an `unverified` note naming it. It does not fail.

## 6. Resume context

`ResumeService.build` returns one structured package:

| Part | Content |
|---|---|
| `project` | Project record |
| `checkpoint` | Latest active checkpoint, or null |
| `handover` | Saved handover for that checkpoint if it is up to date, else a fresh one |
| `memories` | Search results for `q`, or the most important recent memories. Default 10, maximum 30. |
| `bugFixes` | Up to 5 recent `bug_fix` memories |
| `decisions` | Up to 10 active decisions |
| `pendingTasks` | `todo`, `in_progress` and `blocked` tasks. Default 15, maximum 50. |
| `recentMemories` | 5 newest memories, short form |
| `nextSteps` | Next action, blockers and in-progress or blocked tasks, at most 8 |
| `search` | `used`, the mode actually used, and the fallback reason |

When `q` is given, the existing hybrid search is used. If embeddings are off or the provider is down,
it falls back to keyword search, and `search.mode` and `search.reason` say so. All memory entries
keep their id, category, source and `confirmed` flag.

The result is size limited: 10 memories, 15 tasks, 5 bug fixes, 10 decisions, 5 recent memories. A
test keeps the whole package under 200 KB. The database is never dumped.

## 7. MCP tools, resources and prompts

New tools:

| Tool | Needs | What it does |
|---|---|---|
| `create_checkpoint` | write | Creates a checkpoint as this agent |
| `get_checkpoint` | read | One checkpoint in the named project |
| `list_checkpoints` | read | Checkpoints, newest first |
| `get_latest_checkpoint` | read | Newest active checkpoint |
| `create_handover` | write | Handover from a checkpoint or the latest |
| `get_handover` | read | Saved handover, latest, or generated from the latest checkpoint |
| `resume_project` | read | The resume context package |
| `compare_checkpoints` | read | Diff of two checkpoints in one project |

The server now has 20 tools in total. Every tool names its project and checks permission before it
touches data. MCP handlers call the same service layer as the HTTP routes.

New resources:

- `agentmemory://projects/{projectId}/checkpoints`
- `agentmemory://projects/{projectId}/checkpoints/latest`
- `agentmemory://projects/{projectId}/handover/latest` — saved handover, or one generated from the
  latest checkpoint

New prompts:

- `resume_project({ projectId, q? })` — resume context plus the rules for trusting it
- `create_checkpoint({ projectId })` — checkpoint checklist plus current project state
- `handover_to_another_agent({ projectId, checkpointId? })` — handover plus takeover rules

`start_work` remains.

## 8. Permissions

The existing per-project `read` / `write` permission is used. No new permission table was added.

| Operation | `read` | `write` |
|---|---|---|
| get, list, latest, compare, resume, resources, prompts | yes | yes |
| create or update a checkpoint | no | yes |
| create a handover | no | yes |
| owner confirm a memory | no | no |

A read-only agent gets `permission_denied` from `create_checkpoint` and `create_handover`. It can
still read checkpoints and resume. A write permission does not open the admin API: agent tokens are
still refused there. Only the owner (admin token) can call the confirm route. Checkpoints from
another project are reported as `not_found`.

## 9. Example: Agent A to Agent B

Over MCP:

```text
Agent A (own token, write permission)
  create_task        { projectId, title: "Format the parser output", status: "in_progress" } -> task t1
  save_memory        { projectId, category: "discovery", content: "The parser uses recursive descent." } -> memory m1
  create_checkpoint  { projectId, title: "Parser handover",
                       summary: "The parser reads tokens and is blocked on output formatting.",
                       objective: "Finish the parser output",
                       completedWork: ["The tokenizer is complete"],
                       pendingWork: ["Format the output"],
                       blockers: ["Waiting for the output format decision"],
                       knownBugs: ["Trailing comma fails"],
                       assumptions: ["The cache is safe to delete"],
                       avoidChanges: ["Do not change the token grammar"],
                       changedFiles: [{ path: "src/parser.ts", change: "edited" }],
                       tests: [{ name: "npm test", result: "passed", notes: "12 tests" }],
                       gitRef: "main@abc1234",
                       nextAction: "Fix the trailing comma and format the output",
                       memoryIds: [m1], taskIds: [t1] } -> checkpoint c1
  create_handover    { projectId } -> handover h1

Agent B (different token)
  resume_project     { projectId, q: "parser" }
      -> checkpoint c1, handover h1, pending task t1,
         nextSteps: ["Fix the trailing comma and format the output",
                     "Resolve blocker: Waiting for the output format decision"]
  get_latest_checkpoint { projectId } -> c1
  get_handover          { projectId } -> h1
  update_task           { projectId, taskId: t1, status: "done" }
  create_checkpoint     { ... } -> c2, parentCheckpointId = c1
```

Neither agent copies a conversation. Both use the same database. The user does nothing between the
two sessions.

## 10. API routes

| Method and path | What it does |
|---|---|
| `POST /api/v1/projects/:id/checkpoints` | Create a checkpoint |
| `GET /api/v1/projects/:id/checkpoints` | List, filters `status`, `limit`, `offset` |
| `GET /api/v1/projects/:id/checkpoints/latest` | Latest active checkpoint, or 404 |
| `GET /api/v1/checkpoints/:id` | Read one |
| `PATCH /api/v1/checkpoints/:id` | Change an active checkpoint |
| `POST /api/v1/checkpoints/:id/supersede` | Create the replacement and mark the old one, in one transaction |
| `POST /api/v1/checkpoints/:id/restore` | Reactivate a superseded checkpoint |
| `GET /api/v1/checkpoints/:id/compare?with=<id>` | Compare two checkpoints |
| `POST /api/v1/projects/:id/handovers` | Create a handover; body may name `checkpointId` |
| `GET /api/v1/projects/:id/handovers/latest` | Latest saved handover, or 404 |
| `GET /api/v1/handovers/:id` | Read one handover |
| `GET /api/v1/projects/:id/resume` | Resume context; `q`, `mode`, `memoryLimit`, `taskLimit` |
| `POST /api/v1/memories/:id/confirm` | Owner sets `confirmed`; body `{ "confirmed": true }` |

All routes need the admin token. Existing routes are unchanged.

## 11. Tests

`npm run check` passes: type check, build and **72 tests in 10 files**. Phase 5 adds 12 tests:

| File | Tests | Covers |
|---|---|---|
| `tests/phase5.test.ts` | 9 | Validation and atomicity, parent links, supersede, restore, update rules, compare, handover provenance, deleted references, resume limits, keyword fallback, project isolation, owner-only routes, migration 5 |
| `tests/phase5-mcp.test.ts` | 3 | Agent A writes and Agent B resumes over MCP, restart persistence, read-only denial, cross-project denial, resources and prompts |

The two-agent test uses two separately authenticated MCP clients on the same database. Agent B reads
the handover, closes the task, writes the next checkpoint with the old one as parent, and finds the
data again after a full backend restart. Phase 1–4 tests still pass; only the schema version numbers
changed.

## 12. Windows packaging

| Check | Result |
|---|---|
| `scripts/package-win.ps1` | pass, Node 24.24.0, checksum verified |
| `scripts/verify-win.ps1` | pass, **21 of 21 checks** |

The packaged runtime ran migration 5, created a checkpoint, restarted, and read the same checkpoint
back. The existing MCP, token, database and shutdown checks still pass.

The clean Windows machine test is still **untested**. Do not report it as passed.

## 13. Phase 4 audit

Checked against the Phase 4 brief and report:

- **Fixed here:** the `memories.confirmed` flag existed, but there was no way for the owner to
  confirm a memory. Phase 5 adds `POST /api/v1/memories/:id/confirm`, admin only. Agents still
  cannot confirm, and no MCP tool exposes it.
- **Not a gap:** Phase 4 reported 12 tools, 3 resources and 1 prompt (`start_work`). The brief
  required tools, resources and prompts but did not name more. Phase 5 adds the checkpoint surface.
- **Still open:** no real agent product (Claude Code, OpenCode) was tested. Only the official SDK
  client in both protocol styles.
- **Still open:** connection tracking is approximate on HTTP; one open row per agent, no disconnect
  event except revoke.
- **Still open:** the real-model retrieval benchmark and the clean Windows test.

No Phase 4 tool, resource or route was removed.

## 14. Known limitations

- Checkpoints and handovers are agent-reported. The server cannot verify a changed file, a test run
  or a Git commit. The handover labels them `reported`, not `verified`.
- There is no automatic Git or file inspection, by design.
- MCP exposes create, read, list, latest, handover, resume and compare. Update, supersede and restore
  are HTTP routes only in this phase.
- Handovers have no supersede or delete route. A new handover is added; the latest one wins, and old
  ones stay readable by id.
- There is no dashboard UI to write or confirm a checkpoint. The owner uses the HTTP API.
- Resume context is capped. A very large project needs a query or a checkpoint that names the
  important memories and tasks.
- Search over-fetch is still capped at 500 semantic candidates; the Phase 3 limits are unchanged.
- Two agents can write checkpoints at the same moment. SQLite serializes the writes; the parent link
  may point to whichever checkpoint was latest at that instant.
- No secrets scan and no size limit beyond the field limits. A checkpoint can hold up to about
  200 KB of text.
- The clean Windows machine test is still untested.
- No `.git` folder in this workspace, so there is no commit.

## 15. Decisions that need your approval

1. Checkpoint lists are JSON validated by Zod; references are ids, not copies.
2. A new checkpoint does not supersede the old one by default. It links to it as parent. Supersede is
   an explicit action that creates a replacement in one transaction.
3. Restoring a checkpoint makes it the latest again through `restored_at`, without changing the
   others.
4. Permissions reuse `read` and `write`: checkpoint and handover writes need `write`; all reads need
   `read`. No new permission names were added.
5. Handover provenance rules: verified = project record and owner-confirmed memories; everything
   from a checkpoint is reported or unverified; pending work is pending.
6. Resume uses hybrid search when asked, with keyword fallback, and hard caps on memories and tasks.
7. The owner confirm route is admin-only and is not an MCP tool.
