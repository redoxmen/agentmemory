# AgentMemory: Phase 2 report

Date: 11 December 2026. Status: implemented and checked on the development Windows machine.
Clean-machine check for the package is still outstanding.

## 1. What exists now (Phase 2 scope)

| Feature | Where |
|---|---|
| Memory create, read, change, delete (soft) | `packages/core/src/index.ts`, `packages/database/src/repositories.ts` |
| Memory status: active, outdated, superseded | Migration 2, `MemoryService` |
| Memory supersede with a two-way link | `POST /api/v1/memories/:id/supersede` |
| Memory categories (12) and provenance | `packages/shared/src/index.ts`; server sets `source_type` |
| SQLite FTS5 keyword search | Migration 2, `memories_fts` plus three triggers |
| Search filters and paging | `GET .../search?q=&category=&includeInactive=&limit=&offset=` |
| Tasks with a life cycle and completion time | `tasks` table, `TaskService` |
| Decisions with a superseding chain | `decisions` table, `DecisionService`, `GET .../history` |
| Input validation | Zod schemas in `packages/shared`, errors as HTTP 400 with field details |
| Permissions | Every route needs the admin token; Host and Origin checks stay on |
| Migrations | Version 2; version 1 databases upgrade in place and get their old memories indexed |

## 2. Rules in the code

- A memory change can change category, content, importance, source reference and
  the status `active`/`outdated`. It cannot change `source_type` or `source_agent`.
- A superseded memory is read-only. Save a new one with the supersede route.
- Superseding a memory or a decision is one transaction: insert the new row and
  link the old one, or nothing happens.
- A superseded decision keeps its text. Only an active decision can be changed or replaced.
- Deleting is a soft delete on memories, tasks, decisions and projects. All reads,
  lists and searches skip deleted rows.
- Search treats the input as words only. Punctuation and FTS5 syntax are dropped,
  each word must be present, and the last word uses prefix matching.
  At most 20 words. Text with no letter or number is a 400 error.
- Search leaves out rows that are not `active` unless `includeInactive=true`.
- The FTS index follows `memories` by triggers, so an edit, a supersede and a delete
  cannot leave stale words behind.

## 3. Database changes (migration 2)

- `memories.deleted_at` and an index on `(project_id, status)`.
- `memories_fts` (FTS5, `unicode61` tokenizer, diacritics removed) with
  `memory_id`, `project_id` and `category` as unindexed columns.
  Insert, update and delete triggers keep it in step. Old rows are copied in
  when the migration runs.
- `tasks`: title, description, status (`todo`, `in_progress`, `blocked`, `done`,
  `cancelled`), priority 1 to 5, source reference, times, `completed_at`.
- `decisions`: title, decision, reason, status (`active`, `superseded`, `reversed`),
  `superseded_by` self reference, times.

## 4. Tests

`npm run check` passes: type check, build and 22 tests in 3 files.

| File | Tests | Covers |
|---|---|---|
| `tests/database.test.ts` | 5 | migrations, rollback, newer/edited refusal, projects, memories |
| `tests/backend.test.ts` | 5 | auth, Host and Origin, CRUD, identity, one copy, restart, kill |
| `tests/phase2.test.ts` | 12 | upgrade and backfill, memory edit and supersede, delete, search, tasks, decisions, API |

Saw these pass on this machine:
- migration 1 database upgrades to 2 and old memories are searchable
- editing a memory changes the index; provenance cannot be changed
- supersede sets both links; the old memory cannot be changed or replaced again
- deleted memories leave lists, reads, search and the index
- search: words, prefix, category filter, project isolation, inactive rows,
  punctuation-only input, 20-word limit, SQL-looking text is only words
- tasks: default status, completion time set and cleared, filters, delete
- decisions: chain of three, history from any member, no change after supersede
- API: 401 without a token, all Phase 2 routes, 400/404/409 errors, new counts

Not covered by tests: the Phase 2 routes on the packaged `dist/win` runtime.
The package check still runs only the Phase 1 flow.

## 5. Remaining limitations

- No agent tokens and no per-agent permissions yet. Every route is admin-only (Phase 4, Phase 6).
- No confirmed-by-user flag yet. The trust rule (only the user confirms a user
  requirement) arrives with agent writes in Phase 4.
- Search is keyword-only. No ranking beyond bm25, no synonyms, no stemming.
- Task and decision lists have no cross-project route. Use the project routes.
- A soft-deleted project keeps its rows; there is no purge or restore route yet.
- The clean Windows machine test of `dist/win` is still not done.
- No `.git` folder in this workspace, so there is no commit.

## 6. Windows verification

Same steps as Phase 1, in PowerShell in the project folder:

    node -v
    npm ci
    npm run check
    .\scripts\package-win.ps1
    .\scripts\verify-win.ps1

Then a manual check of the new routes against the running backend:

    $t = Get-Content "$env:LOCALAPPDATA\AgentMemory\admin-token"
    $h = @{ Authorization = "Bearer $t" }
    $p = Invoke-RestMethod http://127.0.0.1:4765/api/v1/projects -Method Post -Headers $h -ContentType 'application/json' -Body '{"name":"Phase 2"}'
    $m = Invoke-RestMethod "http://127.0.0.1:4765/api/v1/projects/$($p.id)/memories" -Method Post -Headers $h -ContentType 'application/json' -Body '{"category":"discovery","content":"keyword search works"}'
    Invoke-RestMethod "http://127.0.0.1:4765/api/v1/projects/$($p.id)/search?q=keyword" -Headers $h
    Invoke-RestMethod "http://127.0.0.1:4765/api/v1/memories/$($m.id)/supersede" -Method Post -Headers $h -ContentType 'application/json' -Body '{"category":"discovery","content":"keyword search works after an upgrade"}'
    Invoke-RestMethod "http://127.0.0.1:4765/api/v1/memories/$($m.id)" -Headers $h

The last call must show `status` = `superseded` and `supersededBy` set.

Clean Windows: copy `dist\win` to a PC without Node and run `.\verify-win.ps1` there.
Until that is done, the clean-machine result stays **untested**.

## 7. Results on this machine

| Check | Result |
|---|---|
| `npm run check` | pass, 22 of 22 tests |
| `scripts/package-win.ps1` | pass, Node 24.24.0, checksum verified |
| `scripts/verify-win.ps1` | pass, 16 of 16 checks, now with migration 2 |

The verify script creates a new data folder, so its database runs migration 1 and 2 on
the bundled runtime. Both native modules and the search index work there.
