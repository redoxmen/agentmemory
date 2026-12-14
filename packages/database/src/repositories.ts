import type { Decision, Memory, Project, Task } from '@agentmemory/shared';
import type { Db } from './db';

const PROJECT_COLUMNS = `id, name, description, folder_path AS folderPath, tech_stack AS techStack,
  created_at AS createdAt, updated_at AS updatedAt`;
export const MEMORY_COLUMNS = `m.id, m.project_id AS projectId, m.category, m.content, m.importance,
  m.source_type AS sourceType, m.source_agent AS sourceAgent, m.source_ref AS sourceRef, m.status,
  m.superseded_by AS supersededBy, m.content_version AS contentVersion, m.confirmed,
  m.created_at AS createdAt, m.updated_at AS updatedAt`;
type MemoryRow = Omit<Memory, 'confirmed'> & { confirmed: number };
const toMemory = (row: MemoryRow): Memory => ({ ...row, confirmed: row.confirmed === 1 });
const TASK_COLUMNS = `t.id, t.project_id AS projectId, t.title, t.description, t.status, t.priority,
  t.source_ref AS sourceRef, t.created_at AS createdAt, t.updated_at AS updatedAt,
  t.completed_at AS completedAt`;
const DECISION_COLUMNS = `d.id, d.project_id AS projectId, d.title, d.decision, d.reason, d.status,
  d.superseded_by AS supersededBy, d.created_at AS createdAt, d.updated_at AS updatedAt`;

type ProjectRow = Omit<Project, 'techStack'> & { techStack: string };
const toProject = (row: ProjectRow): Project => ({ ...row, techStack: JSON.parse(row.techStack) as string[] });

export class ProjectRepository {
  constructor(private readonly db: Db) {}

  insert(p: Project): void {
    this.db.prepare(`INSERT INTO projects (id, name, description, folder_path, tech_stack, created_at, updated_at)
      VALUES (@id, @name, @description, @folderPath, @techStack, @createdAt, @updatedAt)`)
      .run({ ...p, techStack: JSON.stringify(p.techStack) });
  }

  update(p: Project): void {
    this.db.prepare(`UPDATE projects SET name = @name, description = @description, folder_path = @folderPath,
      tech_stack = @techStack, updated_at = @updatedAt WHERE id = @id AND deleted_at IS NULL`)
      .run({ ...p, techStack: JSON.stringify(p.techStack) });
  }

  softDelete(id: string, at: string): boolean {
    return this.db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(at, id).changes === 1;
  }

  find(id: string): Project | undefined {
    const row = this.db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ? AND deleted_at IS NULL`)
      .get(id) as ProjectRow | undefined;
    return row && toProject(row);
  }

  list(): Project[] {
    return (this.db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE deleted_at IS NULL
      ORDER BY name COLLATE NOCASE`).all() as ProjectRow[]).map(toProject);
  }
}

export interface MemoryFilter {
  category: string | null;
  status: string | null;
  limit: number;
  offset: number;
}

export class MemoryRepository {
  constructor(private readonly db: Db) {}

  insert(m: Memory): void {
    this.db.prepare(`INSERT INTO memories (id, project_id, category, content, importance, source_type,
      source_agent, source_ref, status, superseded_by, content_version, confirmed, created_at, updated_at)
      VALUES (@id, @projectId, @category, @content, @importance, @sourceType,
      @sourceAgent, @sourceRef, @status, @supersededBy, @contentVersion, @confirmed, @createdAt, @updatedAt)`)
      .run({ ...m, confirmed: m.confirmed ? 1 : 0 });
  }

  update(m: Memory): boolean {
    return this.db.prepare(`UPDATE memories SET category = @category, content = @content,
      importance = @importance, source_ref = @sourceRef, status = @status, updated_at = @updatedAt
      WHERE id = @id AND deleted_at IS NULL`).run(m).changes === 1;
  }

  supersede(id: string, replacementId: string, at: string): boolean {
    return this.db.prepare(`UPDATE memories SET status = 'superseded', superseded_by = ?, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL`).run(replacementId, at, id).changes === 1;
  }

  softDelete(id: string, at: string): boolean {
    return this.db.prepare('UPDATE memories SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(at, id).changes === 1;
  }

  find(id: string): Memory | undefined {
    const row = this.db.prepare(`SELECT ${MEMORY_COLUMNS} FROM memories m
      JOIN projects p ON p.id = m.project_id AND p.deleted_at IS NULL
      WHERE m.id = ? AND m.deleted_at IS NULL`).get(id) as MemoryRow | undefined;
    return row && toMemory(row);
  }

  /** Direct read for the embedding worker. Ignores project deletes; the caller decides. */
  findRaw(id: string): Memory | undefined {
    const row = this.db.prepare(`SELECT ${MEMORY_COLUMNS} FROM memories m
      WHERE m.id = ? AND m.deleted_at IS NULL`).get(id) as MemoryRow | undefined;
    return row && toMemory(row);
  }

  list(projectId: string, filter: MemoryFilter): Memory[] {
    return (this.db.prepare(`SELECT ${MEMORY_COLUMNS} FROM memories m
      WHERE m.project_id = @projectId AND m.deleted_at IS NULL
        AND (@category IS NULL OR m.category = @category)
        AND (@status IS NULL OR m.status = @status)
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT @limit OFFSET @offset`)
      .all({ ...filter, projectId }) as MemoryRow[]).map(toMemory);
  }

  /** bm25 is lower for a better match. projectId null searches every project. */
  search(projectId: string | null, match: string, query: {
    category?: string; includeInactive: boolean; limit: number; offset: number;
  }) {
    return (this.db.prepare(`SELECT ${MEMORY_COLUMNS}, bm25(memories_fts) AS score FROM memories_fts
      JOIN memories m ON m.id = memories_fts.memory_id
      JOIN projects p ON p.id = m.project_id AND p.deleted_at IS NULL
      WHERE memories_fts MATCH @match AND m.deleted_at IS NULL
        AND (@projectId IS NULL OR m.project_id = @projectId)
        AND (@category IS NULL OR m.category = @category)
        AND (@includeInactive = 1 OR m.status = 'active')
      ORDER BY score, m.created_at DESC, m.rowid DESC LIMIT @limit OFFSET @offset`)
      .all({
        match, projectId, category: query.category ?? null,
        includeInactive: query.includeInactive ? 1 : 0, limit: query.limit, offset: query.offset,
      }) as (MemoryRow & { score: number })[]).map(({ score, ...row }) => ({ ...toMemory(row), score }));
  }
}

export interface TaskFilter {
  status: string | null;
  limit: number;
  offset: number;
}

export class TaskRepository {
  constructor(private readonly db: Db) {}

  insert(t: Task): void {
    this.db.prepare(`INSERT INTO tasks (id, project_id, title, description, status, priority,
      source_ref, created_at, updated_at, completed_at)
      VALUES (@id, @projectId, @title, @description, @status, @priority,
      @sourceRef, @createdAt, @updatedAt, @completedAt)`).run(t);
  }

  update(t: Task): boolean {
    return this.db.prepare(`UPDATE tasks SET title = @title, description = @description, status = @status,
      priority = @priority, source_ref = @sourceRef, updated_at = @updatedAt, completed_at = @completedAt
      WHERE id = @id AND deleted_at IS NULL`).run(t).changes === 1;
  }

  softDelete(id: string, at: string): boolean {
    return this.db.prepare('UPDATE tasks SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(at, id).changes === 1;
  }

  find(id: string): Task | undefined {
    return this.db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks t
      JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
      WHERE t.id = ? AND t.deleted_at IS NULL`).get(id) as Task | undefined;
  }

  list(projectId: string, filter: TaskFilter): Task[] {
    return this.db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks t
      WHERE t.project_id = @projectId AND t.deleted_at IS NULL
        AND (@status IS NULL OR t.status = @status)
      ORDER BY t.created_at DESC, t.rowid DESC LIMIT @limit OFFSET @offset`)
      .all({ ...filter, projectId }) as Task[];
  }
}

export interface DecisionFilter {
  status: string | null;
  limit: number;
  offset: number;
}

export class DecisionRepository {
  constructor(private readonly db: Db) {}

  insert(d: Decision): void {
    this.db.prepare(`INSERT INTO decisions (id, project_id, title, decision, reason, status,
      superseded_by, created_at, updated_at)
      VALUES (@id, @projectId, @title, @decision, @reason, @status,
      @supersededBy, @createdAt, @updatedAt)`).run(d);
  }

  update(d: Decision): boolean {
    return this.db.prepare(`UPDATE decisions SET title = @title, decision = @decision, reason = @reason,
      updated_at = @updatedAt WHERE id = @id AND deleted_at IS NULL`).run(d).changes === 1;
  }

  supersede(id: string, replacementId: string, at: string): boolean {
    return this.db.prepare(`UPDATE decisions SET status = 'superseded', superseded_by = ?, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL`).run(replacementId, at, id).changes === 1;
  }

  softDelete(id: string, at: string): boolean {
    return this.db.prepare('UPDATE decisions SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(at, id).changes === 1;
  }

  find(id: string): Decision | undefined {
    return this.db.prepare(`SELECT ${DECISION_COLUMNS} FROM decisions d
      JOIN projects p ON p.id = d.project_id AND p.deleted_at IS NULL
      WHERE d.id = ? AND d.deleted_at IS NULL`).get(id) as Decision | undefined;
  }

  list(projectId: string, filter: DecisionFilter): Decision[] {
    return this.db.prepare(`SELECT ${DECISION_COLUMNS} FROM decisions d
      WHERE d.project_id = @projectId AND d.deleted_at IS NULL
        AND (@status IS NULL OR d.status = @status)
      ORDER BY d.created_at DESC, d.rowid DESC LIMIT @limit OFFSET @offset`)
      .all({ ...filter, projectId }) as Decision[];
  }

  findReplacing(id: string): Decision | undefined {
    return this.db.prepare(`SELECT ${DECISION_COLUMNS} FROM decisions d
      WHERE d.superseded_by = ? AND d.deleted_at IS NULL`).get(id) as Decision | undefined;
  }
}
