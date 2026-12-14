import type { Checkpoint, Handover } from '@agentmemory/shared';
import type { Db } from './db';

/** A checkpoint as stored: list fields are JSON text until the service parses them. */
export interface CheckpointRow {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  objective: string;
  completedWork: string;
  pendingWork: string;
  blockers: string;
  knownBugs: string;
  decisions: string;
  assumptions: string;
  avoidChanges: string;
  memoryIds: string;
  taskIds: string;
  changedFiles: string;
  tests: string;
  gitRef: string | null;
  nextAction: string;
  informational: number;
  status: Checkpoint['status'];
  parentCheckpointId: string | null;
  supersededBy: string | null;
  createdBy: Checkpoint['createdBy'];
  createdByAgentId: string | null;
  createdAt: string;
  updatedAt: string;
  restoredAt: string | null;
}

export interface HandoverRow {
  id: string;
  projectId: string;
  checkpointId: string;
  document: string;
  status: Handover['status'];
  createdBy: Handover['createdBy'];
  createdByAgentId: string | null;
  createdAt: string;
}

const CHECKPOINT_COLUMNS = `id, project_id AS projectId, title, summary, objective,
  completed_work AS completedWork, pending_work AS pendingWork, blockers, known_bugs AS knownBugs,
  decisions, assumptions, avoid_changes AS avoidChanges, memory_ids AS memoryIds,
  task_ids AS taskIds, changed_files AS changedFiles, tests, git_ref AS gitRef,
  next_action AS nextAction, informational, status, parent_checkpoint_id AS parentCheckpointId,
  superseded_by AS supersededBy, created_by AS createdBy, created_by_agent_id AS createdByAgentId,
  created_at AS createdAt, updated_at AS updatedAt, restored_at AS restoredAt`;

const HANDOVER_COLUMNS = `id, project_id AS projectId, checkpoint_id AS checkpointId, document,
  status, created_by AS createdBy, created_by_agent_id AS createdByAgentId, created_at AS createdAt`;

const checkpointValues = (c: Checkpoint) => ({
  ...c,
  completedWork: JSON.stringify(c.completedWork),
  pendingWork: JSON.stringify(c.pendingWork),
  blockers: JSON.stringify(c.blockers),
  knownBugs: JSON.stringify(c.knownBugs),
  decisions: JSON.stringify(c.decisions),
  assumptions: JSON.stringify(c.assumptions),
  avoidChanges: JSON.stringify(c.avoidChanges),
  memoryIds: JSON.stringify(c.memoryIds),
  taskIds: JSON.stringify(c.taskIds),
  changedFiles: JSON.stringify(c.changedFiles),
  tests: JSON.stringify(c.tests),
  informational: c.informational ? 1 : 0,
});

export class CheckpointRepository {
  constructor(private readonly db: Db) {}

  insert(checkpoint: Checkpoint): void {
    this.db.prepare(`INSERT INTO checkpoints (id, project_id, title, summary, objective,
      completed_work, pending_work, blockers, known_bugs, decisions, assumptions, avoid_changes,
      memory_ids, task_ids, changed_files, tests, git_ref, next_action, informational, status,
      parent_checkpoint_id, superseded_by, created_by, created_by_agent_id, created_at, updated_at, restored_at)
      VALUES (@id, @projectId, @title, @summary, @objective, @completedWork, @pendingWork, @blockers,
      @knownBugs, @decisions, @assumptions, @avoidChanges, @memoryIds, @taskIds, @changedFiles,
      @tests, @gitRef, @nextAction, @informational, @status, @parentCheckpointId, @supersededBy,
      @createdBy, @createdByAgentId, @createdAt, @updatedAt, @restoredAt)`)
      .run(checkpointValues(checkpoint));
  }

  update(checkpoint: Checkpoint): boolean {
    return this.db.prepare(`UPDATE checkpoints SET title = @title, summary = @summary,
      objective = @objective, completed_work = @completedWork, pending_work = @pendingWork,
      blockers = @blockers, known_bugs = @knownBugs, decisions = @decisions,
      assumptions = @assumptions, avoid_changes = @avoidChanges, memory_ids = @memoryIds,
      task_ids = @taskIds, changed_files = @changedFiles, tests = @tests, git_ref = @gitRef,
      next_action = @nextAction, informational = @informational,
      parent_checkpoint_id = @parentCheckpointId, updated_at = @updatedAt
      WHERE id = @id AND status = 'active'`).run(checkpointValues(checkpoint)).changes === 1;
  }

  find(id: string): CheckpointRow | undefined {
    return this.db.prepare(`SELECT ${CHECKPOINT_COLUMNS} FROM checkpoints WHERE id = ?`)
      .get(id) as CheckpointRow | undefined;
  }

  list(projectId: string, filter: { status: string | null; limit: number; offset: number }): CheckpointRow[] {
    return this.db.prepare(`SELECT ${CHECKPOINT_COLUMNS} FROM checkpoints
      WHERE project_id = @projectId AND (@status IS NULL OR status = @status)
      ORDER BY created_at DESC, rowid DESC LIMIT @limit OFFSET @offset`)
      .all({ ...filter, projectId }) as CheckpointRow[];
  }

  /** The newest active checkpoint. A restored checkpoint counts from its restore time. */
  latestActive(projectId: string): CheckpointRow | undefined {
    return this.db.prepare(`SELECT ${CHECKPOINT_COLUMNS} FROM checkpoints
      WHERE project_id = ? AND status = 'active'
      ORDER BY COALESCE(restored_at, created_at) DESC, rowid DESC LIMIT 1`)
      .get(projectId) as CheckpointRow | undefined;
  }

  supersede(id: string, replacementId: string, at: string): boolean {
    return this.db.prepare(`UPDATE checkpoints SET status = 'superseded', superseded_by = ?, updated_at = ?
      WHERE id = ? AND status = 'active'`).run(replacementId, at, id).changes === 1;
  }

  restore(id: string, at: string): boolean {
    return this.db.prepare(`UPDATE checkpoints SET status = 'active', superseded_by = NULL,
      restored_at = ?, updated_at = ? WHERE id = ? AND status = 'superseded'`)
      .run(at, at, id).changes === 1;
  }

  latestHandover(projectId: string): HandoverRow | undefined {
    return this.db.prepare(`SELECT ${HANDOVER_COLUMNS} FROM handovers
      WHERE project_id = ? AND status = 'active'
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(projectId) as HandoverRow | undefined;
  }

  listHandovers(projectId: string, limit: number, offset: number): HandoverRow[] {
    return this.db.prepare(`SELECT ${HANDOVER_COLUMNS} FROM handovers
      WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`)
      .all(projectId, limit, offset) as HandoverRow[];
  }

  findHandover(id: string): HandoverRow | undefined {
    return this.db.prepare(`SELECT ${HANDOVER_COLUMNS} FROM handovers WHERE id = ?`)
      .get(id) as HandoverRow | undefined;
  }

  latestHandoverForCheckpoint(checkpointId: string): HandoverRow | undefined {
    return this.db.prepare(`SELECT ${HANDOVER_COLUMNS} FROM handovers
      WHERE checkpoint_id = ? AND status = 'active'
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(checkpointId) as HandoverRow | undefined;
  }

  insertHandover(handover: Handover): void {
    this.db.prepare(`INSERT INTO handovers (id, project_id, checkpoint_id, document, status,
      created_by, created_by_agent_id, created_at)
      VALUES (@id, @projectId, @checkpointId, @document, @status, @createdBy, @createdByAgentId, @createdAt)`)
      .run({ ...handover, document: JSON.stringify(handover.document) });
  }
}
