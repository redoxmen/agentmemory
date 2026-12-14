export interface Migration {
  version: number;
  name: string;
  sql: string;
}

// Released migrations are never edited. Add a new one instead.
export const migrations: Migration[] = [
  {
    version: 1,
    name: 'projects_and_memories',
    sql: `
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        folder_path TEXT,
        tech_stack TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE UNIQUE INDEX projects_name_live ON projects(name COLLATE NOCASE) WHERE deleted_at IS NULL;

      CREATE TABLE memories (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        category TEXT NOT NULL CHECK (category IN (
          'project_overview','architecture','technical_decision','user_requirement',
          'completed_work','pending_work','bug_fix','dependency',
          'configuration','discovery','checkpoint','git_reference')),
        content TEXT NOT NULL CHECK (length(content) > 0),
        importance INTEGER NOT NULL CHECK (importance BETWEEN 1 AND 5),
        source_type TEXT NOT NULL CHECK (source_type IN (
          'user_instruction','agent_observation','code_analysis','git_commit','manual_entry')),
        source_agent TEXT,
        source_ref TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','outdated','superseded')),
        superseded_by TEXT REFERENCES memories(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX memories_project_recent ON memories(project_id, created_at DESC);
      CREATE INDEX memories_project_category ON memories(project_id, category);
    `,
  },
  {
    version: 2,
    name: 'memory_lifecycle_search_tasks_decisions',
    sql: `
      ALTER TABLE memories ADD COLUMN deleted_at TEXT;
      CREATE INDEX memories_project_status ON memories(project_id, status);

      -- Keyword index. Kept in step with memories by the triggers below,
      -- so a search must also check the live row for deletes and projects.
      CREATE VIRTUAL TABLE memories_fts USING fts5(
        memory_id UNINDEXED,
        project_id UNINDEXED,
        category UNINDEXED,
        content,
        tokenize = 'unicode61 remove_diacritics 2'
      );
      INSERT INTO memories_fts (memory_id, project_id, category, content)
        SELECT id, project_id, category, content FROM memories;

      CREATE TRIGGER memories_fts_after_insert AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts (memory_id, project_id, category, content)
        VALUES (new.id, new.project_id, new.category, new.content);
      END;
      CREATE TRIGGER memories_fts_after_delete AFTER DELETE ON memories BEGIN
        DELETE FROM memories_fts WHERE memory_id = old.id;
      END;
      CREATE TRIGGER memories_fts_after_update AFTER UPDATE ON memories BEGIN
        DELETE FROM memories_fts WHERE memory_id = old.id;
        INSERT INTO memories_fts (memory_id, project_id, category, content)
        SELECT new.id, new.project_id, new.category, new.content
        WHERE new.deleted_at IS NULL;
      END;

      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        title TEXT NOT NULL CHECK (length(title) > 0),
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','done','cancelled')),
        priority INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
        source_ref TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        deleted_at TEXT
      );
      CREATE INDEX tasks_project_status ON tasks(project_id, status);

      CREATE TABLE decisions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        title TEXT NOT NULL CHECK (length(title) > 0),
        decision TEXT NOT NULL CHECK (length(decision) > 0),
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','reversed')),
        superseded_by TEXT REFERENCES decisions(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE INDEX decisions_project_status ON decisions(project_id, status);
      CREATE INDEX decisions_superseded_by ON decisions(superseded_by);
    `,
  },
  {
    version: 3,
    name: 'embeddings',
    sql: `
      ALTER TABLE memories ADD COLUMN content_version INTEGER NOT NULL DEFAULT 1;
      -- Any change to the words of a memory makes old vectors stale.
      CREATE TRIGGER memories_bump_content_version AFTER UPDATE OF content ON memories
      WHEN new.content IS NOT old.content
      BEGIN
        UPDATE memories SET content_version = old.content_version + 1 WHERE id = old.id;
      END;

      CREATE TABLE embedding_indexes (
        id TEXT PRIMARY KEY,
        identity TEXT NOT NULL UNIQUE,
        provider TEXT NOT NULL,
        runtime_version TEXT NOT NULL,
        model TEXT NOT NULL,
        model_digest TEXT NOT NULL,
        dimension INTEGER NOT NULL CHECK (dimension = 768),
        document_prefix TEXT NOT NULL,
        query_prefix TEXT NOT NULL,
        normalized INTEGER NOT NULL CHECK (normalized IN (0, 1)),
        distance_metric TEXT NOT NULL DEFAULT 'cosine' CHECK (distance_metric = 'cosine'),
        status TEXT NOT NULL DEFAULT 'building' CHECK (status IN ('building', 'active', 'retired')),
        created_at TEXT NOT NULL,
        activated_at TEXT
      );

      CREATE TABLE embedding_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        index_id TEXT NOT NULL REFERENCES embedding_indexes(id) ON DELETE CASCADE,
        memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        content_version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (index_id, memory_id)
      );
      CREATE INDEX embedding_items_memory ON embedding_items(memory_id);

      CREATE TABLE embedding_jobs (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        index_id TEXT NOT NULL REFERENCES embedding_indexes(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        next_attempt_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        UNIQUE (memory_id, index_id)
      );
      CREATE INDEX embedding_jobs_status ON embedding_jobs(index_id, status, next_attempt_at);

      -- One vector table per dimension. Indexes share it, separated by index_id.
      CREATE VIRTUAL TABLE vec_768 USING vec0(
        embedding float[768] distance_metric=cosine,
        index_id text partition key
      );
    `,
  },
  {
    version: 4,
    name: 'agents_mcp',
    sql: `
      -- Only the user confirms a memory. Agent writes set this to 0.
      ALTER TABLE memories ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 1
        CHECK (confirmed IN (0, 1));

      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        -- The public part of the token, so a token can be found without a scan.
        token_prefix TEXT NOT NULL UNIQUE,
        -- SHA-256 of the full token. The token itself is never stored.
        token_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        revoked_at TEXT
      );
      CREATE UNIQUE INDEX agents_name_live ON agents(name COLLATE NOCASE)
        WHERE revoked_at IS NULL;

      CREATE TABLE agent_permissions (
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        permission TEXT NOT NULL CHECK (permission IN ('read', 'write')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, project_id)
      );
      CREATE INDEX agent_permissions_project ON agent_permissions(project_id);

      -- The MCP protocol has no session on HTTP, so one open row per agent is
      -- kept and its last_seen_at is updated. Revoke closes it.
      CREATE TABLE agent_connections (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        client_name TEXT,
        client_version TEXT,
        protocol_era TEXT,
        connected_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        disconnected_at TEXT
      );
      CREATE UNIQUE INDEX agent_connections_open ON agent_connections(agent_id)
        WHERE disconnected_at IS NULL;
      CREATE INDEX agent_connections_agent ON agent_connections(agent_id, connected_at DESC);

      -- Tool, resource and prompt traffic. Never stores arguments, results
      -- or the Authorization header; only names, sizes and cleaned errors.
      CREATE TABLE request_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        project_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('tool', 'resource', 'prompt')),
        name TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        request_bytes INTEGER NOT NULL DEFAULT 0,
        response_bytes INTEGER NOT NULL DEFAULT 0,
        success INTEGER NOT NULL CHECK (success IN (0, 1)),
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX request_events_agent ON request_events(agent_id, created_at DESC);
    `,
  },
  {
    version: 5,
    name: 'checkpoints_and_handovers',
    sql: `
      -- A checkpoint is a saved working state. Old rows are never overwritten.
      -- List fields are JSON arrays of strings or validated objects.
      CREATE TABLE checkpoints (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (length(title) > 0),
        summary TEXT NOT NULL CHECK (length(summary) > 0),
        objective TEXT NOT NULL DEFAULT '',
        completed_work TEXT NOT NULL DEFAULT '[]',
        pending_work TEXT NOT NULL DEFAULT '[]',
        blockers TEXT NOT NULL DEFAULT '[]',
        known_bugs TEXT NOT NULL DEFAULT '[]',
        decisions TEXT NOT NULL DEFAULT '[]',
        assumptions TEXT NOT NULL DEFAULT '[]',
        avoid_changes TEXT NOT NULL DEFAULT '[]',
        memory_ids TEXT NOT NULL DEFAULT '[]',
        task_ids TEXT NOT NULL DEFAULT '[]',
        changed_files TEXT NOT NULL DEFAULT '[]',
        tests TEXT NOT NULL DEFAULT '[]',
        git_ref TEXT,
        next_action TEXT NOT NULL DEFAULT '',
        informational INTEGER NOT NULL DEFAULT 0 CHECK (informational IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded')),
        parent_checkpoint_id TEXT REFERENCES checkpoints(id),
        superseded_by TEXT REFERENCES checkpoints(id),
        created_by TEXT NOT NULL CHECK (created_by IN ('agent', 'owner')),
        created_by_agent_id TEXT REFERENCES agents(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        restored_at TEXT
      );
      CREATE INDEX checkpoints_project_created ON checkpoints(project_id, created_at DESC);
      CREATE INDEX checkpoints_project_status ON checkpoints(project_id, status);
      CREATE INDEX checkpoints_parent ON checkpoints(parent_checkpoint_id);

      -- A handover is the document one agent gives the next agent. It is a
      -- snapshot: later checkpoint edits do not change it.
      CREATE TABLE handovers (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        checkpoint_id TEXT NOT NULL REFERENCES checkpoints(id) ON DELETE CASCADE,
        document TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded')),
        created_by TEXT NOT NULL CHECK (created_by IN ('agent', 'owner')),
        created_by_agent_id TEXT REFERENCES agents(id),
        created_at TEXT NOT NULL
      );
      CREATE INDEX handovers_project_created ON handovers(project_id, created_at DESC);
      CREATE INDEX handovers_checkpoint ON handovers(checkpoint_id);
    `,
  },
];
