import { randomUUID } from 'node:crypto';
import {
  AppError, createCheckpointSchema, createHandoverSchema, handoverDocumentSchema, resumeRequestSchema,
  updateCheckpointSchema,
  type Checkpoint, type CheckpointComparison, type CheckpointDecision, type ChangedFile,
  type CreateCheckpointInput, type Decision, type Handover, type HandoverDocument, type HandoverFact,
  type HandoverMemoryRef, type HandoverTaskRef, type Memory, type Project, type ResumeContext,
  type ResumeMemory, type SearchRequest, type Task, type TestResult,
} from '@agentmemory/shared';
import {
  CheckpointRepository, type CheckpointRow, type Db, type HandoverRow,
} from '@agentmemory/database';
import { DecisionService, MemoryService, ProjectService, TaskService } from './index';

export interface CheckpointActor {
  type: 'agent' | 'owner';
  agentId: string | null;
}

export const OWNER: CheckpointActor = { type: 'owner', agentId: null };

const parseList = <T>(text: string): T[] => {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
};

const toCheckpoint = (row: CheckpointRow): Checkpoint => ({
  ...row,
  completedWork: parseList<string>(row.completedWork),
  pendingWork: parseList<string>(row.pendingWork),
  blockers: parseList<string>(row.blockers),
  knownBugs: parseList<string>(row.knownBugs),
  decisions: parseList<CheckpointDecision>(row.decisions),
  assumptions: parseList<string>(row.assumptions),
  avoidChanges: parseList<string>(row.avoidChanges),
  memoryIds: parseList<string>(row.memoryIds),
  taskIds: parseList<string>(row.taskIds),
  changedFiles: parseList<ChangedFile>(row.changedFiles),
  tests: parseList<TestResult>(row.tests),
  informational: row.informational === 1,
});

const truncate = (text: string, max: number): string =>
  (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

const fact = (
  text: string, source: HandoverFact['source'], confidence: HandoverFact['confidence'],
): HandoverFact => ({ text, source, confidence });

const unique = (values: string[]): string[] => [...new Set(values)];

export class CheckpointService {
  private readonly repo: CheckpointRepository;
  constructor(private readonly db: Db, private readonly projects: ProjectService) {
    this.repo = new CheckpointRepository(db);
  }

  create(projectId: string, input: unknown, actor: CheckpointActor): Checkpoint {
    const data = createCheckpointSchema.parse(input);
    this.projects.get(projectId);
    const now = new Date().toISOString();
    const checkpoint: Checkpoint = {
      id: randomUUID(), projectId, ...data,
      memoryIds: unique(data.memoryIds), taskIds: unique(data.taskIds),
      status: 'active', supersededBy: null, restoredAt: null,
      createdBy: actor.type, createdByAgentId: actor.agentId,
      createdAt: now, updatedAt: now,
    };
    if (!checkpoint.parentCheckpointId) {
      const latest = this.repo.latestActive(projectId);
      if (latest) checkpoint.parentCheckpointId = latest.id;
    }
    // All checks and the write happen in one transaction. A failure writes nothing.
    this.db.transaction(() => {
      this.validate(projectId, checkpoint, null);
      this.repo.insert(checkpoint);
    })();
    return checkpoint;
  }

  get(id: string): Checkpoint {
    const row = this.repo.find(id);
    if (!row) throw new AppError('not_found', 'Checkpoint not found');
    const checkpoint = toCheckpoint(row);
    // A deleted project hides its checkpoints.
    this.projects.get(checkpoint.projectId);
    return checkpoint;
  }

  list(projectId: string, query: unknown): Checkpoint[] {
    this.projects.get(projectId);
    const q = parseListQuery(query);
    return this.repo.list(projectId, q).map(toCheckpoint);
  }

  latest(projectId: string): Checkpoint | null {
    this.projects.get(projectId);
    const row = this.repo.latestActive(projectId);
    return row ? toCheckpoint(row) : null;
  }

  /** Only an active checkpoint can change, and only its own content. */
  update(id: string, input: unknown): Checkpoint {
    const changes = updateCheckpointSchema.parse(input);
    const current = this.get(id);
    if (current.status !== 'active') throw new AppError('conflict', 'A superseded checkpoint cannot change');
    const next: Checkpoint = {
      ...current,
      ...changes,
      memoryIds: changes.memoryIds ? unique(changes.memoryIds) : current.memoryIds,
      taskIds: changes.taskIds ? unique(changes.taskIds) : current.taskIds,
      updatedAt: new Date().toISOString(),
    };
    if (!next.informational && next.nextAction.length === 0) {
      throw new AppError('invalid', 'nextAction is required unless informational is true');
    }
    this.validate(current.projectId, next, id);
    if (!this.repo.update(next)) throw new AppError('conflict', 'A superseded checkpoint cannot change');
    return next;
  }

  /** Creates the replacement and marks the old one in one transaction. */
  supersede(id: string, input: unknown, actor: CheckpointActor): { previous: Checkpoint; replacement: Checkpoint } {
    const previous = this.get(id);
    if (previous.status !== 'active') throw new AppError('conflict', 'This checkpoint is already superseded');
    const data: CreateCheckpointInput = createCheckpointSchema.parse(input);
    const now = new Date().toISOString();
    const replacement: Checkpoint = {
      id: randomUUID(), projectId: previous.projectId, ...data,
      memoryIds: unique(data.memoryIds), taskIds: unique(data.taskIds),
      parentCheckpointId: data.parentCheckpointId ?? previous.id,
      status: 'active', supersededBy: null, restoredAt: null,
      createdBy: actor.type, createdByAgentId: actor.agentId,
      createdAt: now, updatedAt: now,
    };
    this.db.transaction(() => {
      this.validate(previous.projectId, replacement, null);
      this.repo.insert(replacement);
      if (!this.repo.supersede(id, replacement.id, now)) {
        throw new AppError('conflict', 'This checkpoint is already superseded');
      }
    })();
    return {
      previous: { ...previous, status: 'superseded', supersededBy: replacement.id, updatedAt: now },
      replacement,
    };
  }

  /** Reactivates an old checkpoint. It becomes the latest one again. */
  restore(id: string): Checkpoint {
    const checkpoint = this.get(id);
    if (checkpoint.status === 'active') return checkpoint;
    const now = new Date().toISOString();
    if (!this.repo.restore(id, now)) throw new AppError('conflict', 'This checkpoint cannot be restored');
    return this.get(id);
  }

  compare(fromId: string, toId: string): CheckpointComparison {
    const from = this.get(fromId);
    const to = this.get(toId);
    if (from.projectId !== to.projectId) {
      throw new AppError('invalid', 'Both checkpoints must be in the same project');
    }
    const sections: CheckpointComparison['sections'] = {};
    const compareList = (name: string, a: string[], b: string[]) => {
      const left = new Set(a);
      const right = new Set(b);
      sections[name] = {
        added: b.filter((value) => !left.has(value)),
        removed: a.filter((value) => !right.has(value)),
      };
    };
    compareList('completedWork', from.completedWork, to.completedWork);
    compareList('pendingWork', from.pendingWork, to.pendingWork);
    compareList('blockers', from.blockers, to.blockers);
    compareList('knownBugs', from.knownBugs, to.knownBugs);
    compareList('assumptions', from.assumptions, to.assumptions);
    compareList('avoidChanges', from.avoidChanges, to.avoidChanges);
    compareList('decisions', from.decisions.map((d) => d.decision), to.decisions.map((d) => d.decision));
    compareList('changedFiles', from.changedFiles.map((f) => f.path), to.changedFiles.map((f) => f.path));
    compareList('tests', from.tests.map((t) => `${t.name}: ${t.result}`), to.tests.map((t) => `${t.name}: ${t.result}`));
    compareList('memoryIds', from.memoryIds, to.memoryIds);
    compareList('taskIds', from.taskIds, to.taskIds);
    const fields: CheckpointComparison['fields'] = [];
    const compareField = (name: string, a: string | null, b: string | null) => {
      if (a !== b) fields.push({ field: name, from: a, to: b });
    };
    compareField('title', from.title, to.title);
    compareField('summary', from.summary, to.summary);
    compareField('objective', from.objective, to.objective);
    compareField('nextAction', from.nextAction, to.nextAction);
    compareField('gitRef', from.gitRef, to.gitRef);
    compareField('informational', String(from.informational), String(to.informational));
    compareField('status', from.status, to.status);
    return {
      from: { id: from.id, title: from.title, status: from.status, createdAt: from.createdAt },
      to: { id: to.id, title: to.title, status: to.status, createdAt: to.createdAt },
      fields, sections,
    };
  }

  /** Rejects unknown references, a foreign parent and a parent cycle. */
  private validate(projectId: string, checkpoint: Checkpoint, selfId: string | null): void {
    const memory = this.db.prepare(`SELECT 1 FROM memories m JOIN projects p ON p.id = m.project_id
      WHERE m.id = ? AND m.project_id = ? AND m.deleted_at IS NULL AND p.deleted_at IS NULL`);
    for (const id of checkpoint.memoryIds) {
      if (!memory.get(id, projectId)) throw new AppError('invalid', `Memory not found in this project: ${id}`);
    }
    const task = this.db.prepare(`SELECT 1 FROM tasks t JOIN projects p ON p.id = t.project_id
      WHERE t.id = ? AND t.project_id = ? AND t.deleted_at IS NULL AND p.deleted_at IS NULL`);
    for (const id of checkpoint.taskIds) {
      if (!task.get(id, projectId)) throw new AppError('invalid', `Task not found in this project: ${id}`);
    }
    if (checkpoint.parentCheckpointId) {
      if (checkpoint.parentCheckpointId === selfId) throw new AppError('invalid', 'A checkpoint cannot be its own parent');
      const parent = this.repo.find(checkpoint.parentCheckpointId);
      if (!parent || parent.projectId !== projectId) {
        throw new AppError('invalid', 'Parent checkpoint not found in this project');
      }
      // Walk up the chain. A cycle is a caller error, not a crash.
      let cursor: string | null = checkpoint.parentCheckpointId;
      for (let i = 0; i < 100 && cursor; i++) {
        if (cursor === selfId) throw new AppError('invalid', 'The parent chain contains a cycle');
        cursor = this.repo.find(cursor)?.parentCheckpointId ?? null;
      }
    }
  }
}

const parseListQuery = (query: unknown): { status: string | null; limit: number; offset: number } => {
  const value = (query ?? {}) as { status?: string; limit?: string; offset?: string };
  const status = value.status === 'active' || value.status === 'superseded' ? value.status : null;
  const limit = Number(value.limit ?? 50);
  const offset = Number(value.offset ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new AppError('invalid', 'limit must be 1 to 200');
  if (!Number.isInteger(offset) || offset < 0) throw new AppError('invalid', 'offset must be 0 or more');
  return { status, limit, offset };
};

export interface ResumeSearchResult {
  results?: (ResumeMemory & { score?: number })[];
  mode?: string;
  semantic?: { available?: boolean; reason?: string };
}

export type ResumeSearch = (projectId: string, input: SearchRequest) => Promise<ResumeSearchResult>;

export class HandoverService {
  private readonly repo: CheckpointRepository;
  constructor(
    private readonly db: Db,
    private readonly checkpoints: CheckpointService,
    private readonly projects: ProjectService,
    private readonly memories: MemoryService,
    private readonly tasks: TaskService,
    private readonly decisions: DecisionService,
  ) {
    this.repo = new CheckpointRepository(db);
  }

  create(projectId: string, input: unknown, actor: CheckpointActor): Handover {
    const data = createHandoverSchema.parse(input);
    this.projects.get(projectId);
    const checkpoint = data.checkpointId
      ? this.checkpoints.get(data.checkpointId)
      : this.checkpoints.latest(projectId);
    if (!checkpoint) throw new AppError('not_found', 'No checkpoint to hand over');
    if (checkpoint.projectId !== projectId) {
      throw new AppError('invalid', 'The checkpoint is not in this project');
    }
    const now = new Date().toISOString();
    const handover: Handover = {
      id: randomUUID(), projectId, checkpointId: checkpoint.id,
      document: this.document(checkpoint, now), status: 'active',
      createdBy: actor.type, createdByAgentId: actor.agentId, createdAt: now,
    };
    this.repo.insertHandover(handover);
    return handover;
  }

  /** Creates a handover in memory without saving it. Used by resume and resources. */
  build(projectId: string, checkpointId?: string): HandoverDocument {
    this.projects.get(projectId);
    const checkpoint = checkpointId
      ? this.checkpoints.get(checkpointId)
      : this.checkpoints.latest(projectId);
    if (!checkpoint) throw new AppError('not_found', 'No checkpoint to hand over');
    if (checkpoint.projectId !== projectId) throw new AppError('invalid', 'The checkpoint is not in this project');
    return this.document(checkpoint, new Date().toISOString());
  }

  latest(projectId: string): Handover | null {
    this.projects.get(projectId);
    const row = this.repo.latestHandover(projectId);
    return row ? toHandover(row) : null;
  }

  list(projectId: string, query: unknown): Handover[] {
    this.projects.get(projectId);
    const value = (query ?? {}) as { limit?: string; offset?: string };
    const limit = Number(value.limit ?? 50);
    const offset = Number(value.offset ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new AppError('invalid', 'limit must be 1 to 200');
    }
    if (!Number.isInteger(offset) || offset < 0) throw new AppError('invalid', 'offset must be 0 or more');
    return this.repo.listHandovers(projectId, limit, offset).map(toHandover);
  }

  get(id: string): Handover {
    const row = this.repo.findHandover(id);
    if (!row) throw new AppError('not_found', 'Handover not found');
    const handover = toHandover(row);
    this.projects.get(handover.projectId);
    return handover;
  }

  private document(checkpoint: Checkpoint, generatedAt: string): HandoverDocument {
    const project = this.projects.get(checkpoint.projectId);
    const referencedMemories = this.loadMemories(checkpoint);
    const referencedTasks = this.loadTasks(checkpoint);
    const activeDecisions = this.decisions.list(checkpoint.projectId, { status: 'active', limit: 20, offset: 0 });
    const missing: string[] = [];
    for (const id of checkpoint.memoryIds) if (!referencedMemories.some((m) => m.id === id)) missing.push(`memory ${id}`);
    for (const id of checkpoint.taskIds) if (!referencedTasks.some((t) => t.id === id)) missing.push(`task ${id}`);

    const verifiedFacts: HandoverFact[] = [
      fact(`Project: ${project.name}`, 'project', 'verified'),
      ...(project.description ? [fact(`Description: ${truncate(project.description, 1000)}`, 'project', 'verified')] : []),
      ...(project.techStack.length ? [fact(`Tech stack: ${project.techStack.join(', ')}`, 'project', 'verified')] : []),
      ...referencedMemories.filter((m) => m.confirmed)
        .map((m) => fact(`Confirmed memory: ${truncate(m.content, 1000)}`, 'memory', 'verified')),
    ];
    const agentObservations: HandoverFact[] = [
      fact(`Checkpoint: ${checkpoint.title}`, 'checkpoint', 'reported'),
      fact(`Summary: ${truncate(checkpoint.summary, 2000)}`, 'checkpoint', 'reported'),
      ...checkpoint.completedWork.map((item) => fact(truncate(item, 1500), 'checkpoint', 'reported')),
      ...checkpoint.changedFiles.map((file) => fact(
        `Changed file: ${file.path}${file.change ? ` (${file.change})` : ''}`, 'checkpoint', 'reported',
      )),
      ...missing.map((item) => fact(`Referenced ${item} was deleted or is unavailable.`, 'checkpoint', 'unverified')),
      ...referencedMemories.filter((m) => !m.confirmed)
        .map((m) => fact(`Unconfirmed memory: ${truncate(m.content, 800)}`, 'memory', 'unverified')),
    ];
    const decisions: HandoverFact[] = [
      ...checkpoint.decisions.map((d) => fact(
        `${d.title ? `${d.title}: ` : ''}${d.decision}${d.reason ? ` — ${d.reason}` : ''}`, 'checkpoint', 'reported',
      )),
      ...activeDecisions.map((d) => fact(`${d.title}: ${d.decision}${d.reason ? ` — ${d.reason}` : ''}`, 'decision', 'reported')),
    ];
    return {
      version: 1,
      projectId: project.id,
      checkpointId: checkpoint.id,
      generatedAt,
      project: { id: project.id, name: project.name, description: project.description, techStack: project.techStack },
      summary: truncate(checkpoint.summary, 4000),
      objective: truncate(checkpoint.objective, 2000),
      nextAction: truncate(checkpoint.nextAction, 1000),
      gitRef: checkpoint.gitRef,
      verifiedFacts: verifiedFacts.slice(0, 20),
      agentObservations: uniqueFacts(agentObservations).slice(0, 40),
      assumptions: checkpoint.assumptions.map((item) => fact(truncate(item, 1000), 'checkpoint', 'unverified')).slice(0, 20),
      pendingWork: [
        ...checkpoint.pendingWork.map((item) => fact(truncate(item, 1000), 'checkpoint', 'pending')),
        ...referencedTasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled')
          .map((t) => fact(`${t.title} (${t.status})`, 'task', 'pending')),
      ].slice(0, 30),
      blockers: checkpoint.blockers.map((item) => fact(truncate(item, 1000), 'checkpoint', 'pending')).slice(0, 20),
      knownBugs: checkpoint.knownBugs.map((item) => fact(truncate(item, 1000), 'checkpoint', 'unverified')).slice(0, 20),
      decisions: uniqueFacts(decisions).slice(0, 25),
      changedFiles: checkpoint.changedFiles.slice(0, 100),
      tests: checkpoint.tests.slice(0, 50),
      avoidChanging: checkpoint.avoidChanges.map((item) => truncate(item, 1000)).slice(0, 20),
      inspect: { memories: referencedMemories.slice(0, 10), tasks: referencedTasks.slice(0, 15) },
    };
  }

  private loadMemories(checkpoint: Checkpoint): HandoverMemoryRef[] {
    const found: HandoverMemoryRef[] = [];
    for (const id of checkpoint.memoryIds.slice(0, 100)) {
      const memory = this.memories.getOptional(id);
      if (memory) found.push(toMemoryRef(memory));
    }
    return found;
  }

  private loadTasks(checkpoint: Checkpoint): HandoverTaskRef[] {
    const found: HandoverTaskRef[] = [];
    for (const id of checkpoint.taskIds.slice(0, 100)) {
      const task = this.tasks.getOptional(id);
      if (task) {
        found.push({ id: task.id, title: task.title, status: task.status, priority: task.priority });
      }
    }
    return found;
  }
}

const uniqueFacts = (facts: HandoverFact[]): HandoverFact[] => {
  const seen = new Set<string>();
  return facts.filter((item) => {
    const key = `${item.source}|${item.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const toMemoryRef = (memory: Memory): HandoverMemoryRef => ({
  id: memory.id, category: memory.category, content: truncate(memory.content, 800),
  importance: memory.importance, sourceType: memory.sourceType, sourceAgent: memory.sourceAgent,
  confirmed: memory.confirmed, status: memory.status,
});

const toHandover = (row: HandoverRow): Handover => ({
  ...row,
  document: handoverDocumentSchema.parse(JSON.parse(row.document)) as HandoverDocument,
});

export class ResumeService {
  constructor(
    private readonly checkpoints: CheckpointService,
    private readonly handovers: HandoverService,
    private readonly projects: ProjectService,
    private readonly memories: MemoryService,
    private readonly tasks: TaskService,
    private readonly decisions: DecisionService,
    private readonly search: ResumeSearch | undefined,
  ) {}

  async build(projectId: string, input: unknown): Promise<ResumeContext> {
    const request = resumeRequestSchema.parse(input ?? {});
    const project = this.projects.get(projectId);
    const checkpoint = this.checkpoints.latest(projectId);
    let handover: HandoverDocument | null = null;
    if (checkpoint) {
      const stored = this.handovers.latest(projectId);
      // Use the saved snapshot only while it is newer than the checkpoint text.
      handover = stored && stored.checkpointId === checkpoint.id && stored.createdAt >= checkpoint.updatedAt
        ? stored.document
        : this.handovers.build(projectId, checkpoint.id);
    }

    let memories: ResumeMemory[] = [];
    let mode = 'keyword';
    let reason: string | null = null;
    if (request.q) {
      if (this.search) {
        const found = await this.search(projectId, {
          q: request.q, includeInactive: false, limit: request.memoryLimit, offset: 0, mode: request.mode,
        });
        memories = (found.results ?? []).map(toResumeMemory);
        mode = found.mode ?? 'keyword';
        reason = found.semantic?.reason ?? null;
      } else {
        const keyword = this.memories.keyword(projectId, {
          q: request.q, includeInactive: false, limit: request.memoryLimit, offset: 0, mode: 'keyword',
        });
        memories = keyword.results.map(toResumeMemory);
        reason = 'search_unavailable';
      }
    } else {
      memories = this.memories.list(projectId, { limit: 50, offset: 0 })
        .sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.importance - a.importance
          || b.createdAt.localeCompare(a.createdAt))
        .slice(0, request.memoryLimit)
        .map(toResumeMemory);
    }

    const bugFixes = this.memories.list(projectId, { category: 'bug_fix', limit: 5, offset: 0 })
      .map(toResumeMemory);
    const decisions = this.decisions.list(projectId, { status: 'active', limit: 10, offset: 0 });
    const pendingTasks = this.tasks.list(projectId, { limit: 50, offset: 0 })
      .filter((task) => task.status === 'todo' || task.status === 'in_progress' || task.status === 'blocked')
      .slice(0, request.taskLimit);
    const recentMemories = this.memories.list(projectId, { limit: 5, offset: 0 })
      .map((memory) => ({
        id: memory.id, category: memory.category,
        content: truncate(memory.content, 300), createdAt: memory.createdAt,
      }));

    const nextSteps = unique([
      ...(checkpoint?.nextAction ? [checkpoint.nextAction] : []),
      ...(checkpoint?.blockers ?? []).map((item) => `Resolve blocker: ${item}`),
      ...pendingTasks.filter((task) => task.status === 'in_progress' || task.status === 'blocked')
        .map((task) => `${task.status === 'blocked' ? 'Unblock' : 'Continue'}: ${task.title}`),
    ]).slice(0, 8);
    if (nextSteps.length === 0 && pendingTasks[0]) nextSteps.push(`Start: ${pendingTasks[0].title}`);

    return {
      generatedAt: new Date().toISOString(),
      project, checkpoint, handover, memories, bugFixes, decisions, pendingTasks,
      recentMemories, nextSteps,
      search: { used: Boolean(request.q), mode, reason },
    };
  }
}

const toResumeMemory = (memory: ResumeMemory & { score?: number }): ResumeMemory => ({
  id: memory.id, category: memory.category, content: truncate(memory.content, 800),
  importance: memory.importance, sourceType: memory.sourceType, sourceAgent: memory.sourceAgent,
  confirmed: memory.confirmed, status: memory.status,
  ...(typeof memory.score === 'number' ? { score: memory.score } : {}),
});
