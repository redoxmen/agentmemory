import { randomUUID } from 'node:crypto';
import {
  DecisionRepository, MemoryRepository, ProjectRepository, TaskRepository, type Db,
} from '@agentmemory/database';
import {
  AppError, confirmMemorySchema, createDecisionSchema, createMemorySchema, createProjectSchema,
  createTaskSchema, listDecisionsSchema, listMemoriesSchema, listTasksSchema, searchMemoriesSchema,
  supersedeDecisionSchema, supersedeMemorySchema, updateDecisionSchema, updateMemorySchema,
  updateProjectSchema, updateTaskSchema,
  type Decision, type Memory, type Project, type SearchRequest, type Task,
} from '@agentmemory/shared';

export * from './agents';
export * from './checkpoints';

export class ProjectService {
  private readonly repo: ProjectRepository;
  constructor(db: Db) {
    this.repo = new ProjectRepository(db);
  }

  create(input: unknown): Project {
    const data = createProjectSchema.parse(input);
    const now = new Date().toISOString();
    const project: Project = { id: randomUUID(), ...data, createdAt: now, updatedAt: now };
    uniqueName(() => this.repo.insert(project));
    return project;
  }

  get(id: string): Project {
    const project = this.repo.find(id);
    if (!project) throw new AppError('not_found', 'Project not found');
    return project;
  }

  list(): Project[] {
    return this.repo.list();
  }

  update(id: string, input: unknown): Project {
    const changes = updateProjectSchema.parse(input);
    const current = this.get(id);
    const next: Project = {
      ...current,
      name: changes.name ?? current.name,
      description: changes.description ?? current.description,
      folderPath: changes.folderPath === undefined ? current.folderPath : changes.folderPath,
      techStack: changes.techStack ?? current.techStack,
      updatedAt: new Date().toISOString(),
    };
    uniqueName(() => this.repo.update(next));
    return next;
  }

  /** Hides the project. Its rows stay in the database. */
  delete(id: string): void {
    if (!this.repo.softDelete(id, new Date().toISOString())) throw new AppError('not_found', 'Project not found');
  }
}

export interface SearchResult<T> {
  query: string;
  count: number;
  results: T[];
}

export type KeywordHit = Memory & { score: number; rank: number; matchedBy: ['keyword'] };
export type KeywordSearchResult = { query: string; count: number; results: KeywordHit[] };

const WORDS = /[\p{L}\p{N}_]+/gu;

/** Turns user text into a safe FTS5 query. Only whole words are kept. */
export function toFtsQuery(text: string): string {
  const words = text.normalize('NFKC').match(WORDS) ?? [];
  if (words.length === 0) throw new AppError('invalid', 'Search text needs at least one letter or number');
  if (words.length > 20) throw new AppError('invalid', 'Search text has more than 20 words');
  return words.map((word) => `"${word}"*`).join(' AND ');
}

export class MemoryService {
  private readonly repo: MemoryRepository;
  constructor(private readonly db: Db, private readonly projects: ProjectService) {
    this.repo = new MemoryRepository(db);
  }

  saveManual(projectId: string, input: unknown): Memory {
    const data = createMemorySchema.parse(input);
    this.projects.get(projectId);
    const now = new Date().toISOString();
    const memory: Memory = {
      id: randomUUID(), projectId, ...data,
      sourceType: 'manual_entry', sourceAgent: null, status: 'active', supersededBy: null,
      contentVersion: 1, confirmed: true, createdAt: now, updatedAt: now,
    };
    this.repo.insert(memory);
    return memory;
  }

  /** An agent wrote this. It is not confirmed by the user, whatever its category. */
  saveAgent(projectId: string, agent: { id: string; name: string }, input: unknown): Memory {
    const data = createMemorySchema.parse(input);
    this.projects.get(projectId);
    const now = new Date().toISOString();
    const memory: Memory = {
      id: randomUUID(), projectId, ...data,
      sourceType: 'agent_observation', sourceAgent: agent.name, status: 'active',
      supersededBy: null, contentVersion: 1, confirmed: false, createdAt: now, updatedAt: now,
    };
    this.repo.insert(memory);
    return memory;
  }

  get(id: string): Memory {
    const memory = this.repo.find(id);
    if (!memory) throw new AppError('not_found', 'Memory not found');
    return memory;
  }

  /** For handovers: a deleted memory or project is not an error, it is absent. */
  getOptional(id: string): Memory | null {
    return this.repo.find(id) ?? null;
  }

  /** Only the owner can do this. Agents never reach this method. */
  setConfirmed(id: string, input: unknown): Memory {
    const { confirmed } = confirmMemorySchema.parse(input);
    this.get(id);
    this.db.prepare('UPDATE memories SET confirmed = ?, updated_at = ? WHERE id = ?')
      .run(confirmed ? 1 : 0, new Date().toISOString(), id);
    return this.get(id);
  }

  list(projectId: string, query: unknown): Memory[] {
    const q = listMemoriesSchema.parse(query);
    this.projects.get(projectId);
    return this.repo.list(projectId, {
      category: q.category ?? null, status: q.status ?? null, limit: q.limit, offset: q.offset,
    });
  }

  /** Changes the words of a memory, never where it came from. */
  update(id: string, input: unknown): Memory {
    const changes = updateMemorySchema.parse(input);
    const current = this.get(id);
    if (current.status === 'superseded') {
      throw new AppError('invalid', 'This memory was replaced. Edit the newer memory instead.');
    }
    const next: Memory = {
      ...current,
      category: changes.category ?? current.category,
      content: changes.content ?? current.content,
      importance: changes.importance ?? current.importance,
      sourceRef: changes.sourceRef === undefined ? current.sourceRef : changes.sourceRef,
      status: changes.status ?? current.status,
      updatedAt: new Date().toISOString(),
    };
    this.repo.update(next);
    // Read again: the trigger may have raised content_version.
    return this.get(id);
  }

  /** Marks the memory as replaced and saves the new one in one transaction. */
  supersede(id: string, input: unknown): { previous: Memory; replacement: Memory } {
    const data = supersedeMemorySchema.parse(input);
    const previous = this.get(id);
    if (previous.status === 'superseded') throw new AppError('invalid', 'This memory is already superseded');
    const now = new Date().toISOString();
    const replacement: Memory = {
      id: randomUUID(), projectId: previous.projectId, ...data,
      sourceType: 'manual_entry', sourceAgent: null, status: 'active', supersededBy: null,
      contentVersion: 1, confirmed: true, createdAt: now, updatedAt: now,
    };
    this.db.transaction(() => {
      this.repo.insert(replacement);
      this.repo.supersede(id, replacement.id, now);
    })();
    return { previous: { ...previous, status: 'superseded', supersededBy: replacement.id, updatedAt: now }, replacement };
  }

  delete(id: string): void {
    if (!this.repo.softDelete(id, new Date().toISOString())) throw new AppError('not_found', 'Memory not found');
  }

  /** Keyword search. projectId null searches every project. */
  search(projectId: string | null, input: unknown): SearchResult<Memory & { score: number }> {
    return this.keyword(projectId, { ...searchMemoriesSchema.parse(input), mode: 'keyword' });
  }

  /** Keyword ranks for the search routes, without parsing again. */
  keyword(projectId: string | null, q: SearchRequest): KeywordSearchResult {
    if (projectId) this.projects.get(projectId);
    const match = toFtsQuery(q.q);
    const results = this.repo
      .search(projectId, match, {
        category: q.category, includeInactive: q.includeInactive, limit: q.limit, offset: q.offset,
      })
      .map((hit, i) => ({ ...hit, rank: i + 1, matchedBy: ['keyword'] as ['keyword'] }));
    return { query: q.q, count: results.length, results };
  }
}

export class TaskService {
  private readonly repo: TaskRepository;
  constructor(db: Db, private readonly projects: ProjectService) {
    this.repo = new TaskRepository(db);
  }

  create(projectId: string, input: unknown): Task {
    const data = createTaskSchema.parse(input);
    this.projects.get(projectId);
    const now = new Date().toISOString();
    const task: Task = {
      id: randomUUID(), projectId, ...data,
      completedAt: data.status === 'done' ? now : null,
      createdAt: now, updatedAt: now,
    };
    this.repo.insert(task);
    return task;
  }

  get(id: string): Task {
    const task = this.repo.find(id);
    if (!task) throw new AppError('not_found', 'Task not found');
    return task;
  }

  getOptional(id: string): Task | null {
    return this.repo.find(id) ?? null;
  }

  list(projectId: string, query: unknown): Task[] {
    const q = listTasksSchema.parse(query);
    this.projects.get(projectId);
    return this.repo.list(projectId, { status: q.status ?? null, limit: q.limit, offset: q.offset });
  }

  update(id: string, input: unknown): Task {
    const changes = updateTaskSchema.parse(input);
    const current = this.get(id);
    const now = new Date().toISOString();
    const status = changes.status ?? current.status;
    const next: Task = {
      ...current,
      title: changes.title ?? current.title,
      description: changes.description ?? current.description,
      status,
      priority: changes.priority ?? current.priority,
      sourceRef: changes.sourceRef === undefined ? current.sourceRef : changes.sourceRef,
      completedAt: status === 'done' ? current.completedAt ?? now : null,
      updatedAt: now,
    };
    this.repo.update(next);
    return next;
  }

  delete(id: string): void {
    if (!this.repo.softDelete(id, new Date().toISOString())) throw new AppError('not_found', 'Task not found');
  }
}

export class DecisionService {
  private readonly repo: DecisionRepository;
  constructor(private readonly db: Db, private readonly projects: ProjectService) {
    this.repo = new DecisionRepository(db);
  }

  create(projectId: string, input: unknown): Decision {
    const data = createDecisionSchema.parse(input);
    this.projects.get(projectId);
    const now = new Date().toISOString();
    const decision: Decision = {
      id: randomUUID(), projectId, ...data,
      status: 'active', supersededBy: null, createdAt: now, updatedAt: now,
    };
    this.repo.insert(decision);
    return decision;
  }

  get(id: string): Decision {
    const decision = this.repo.find(id);
    if (!decision) throw new AppError('not_found', 'Decision not found');
    return decision;
  }

  list(projectId: string, query: unknown): Decision[] {
    const q = listDecisionsSchema.parse(query);
    this.projects.get(projectId);
    return this.repo.list(projectId, { status: q.status ?? null, limit: q.limit, offset: q.offset });
  }

  /** Only an active decision can change. Old ones are history. */
  update(id: string, input: unknown): Decision {
    const changes = updateDecisionSchema.parse(input);
    const current = this.get(id);
    if (current.status !== 'active') throw new AppError('conflict', 'Only an active decision can change');
    const next: Decision = {
      ...current,
      title: changes.title ?? current.title,
      decision: changes.decision ?? current.decision,
      reason: changes.reason ?? current.reason,
      updatedAt: new Date().toISOString(),
    };
    this.repo.update(next);
    return next;
  }

  /** Saves the new decision and links the old one to it in one transaction. */
  supersede(id: string, input: unknown): { previous: Decision; replacement: Decision } {
    const data = supersedeDecisionSchema.parse(input);
    const previous = this.get(id);
    if (previous.status !== 'active') throw new AppError('conflict', 'Only an active decision can be replaced');
    const now = new Date().toISOString();
    const replacement: Decision = {
      id: randomUUID(), projectId: previous.projectId,
      title: data.title ?? previous.title, decision: data.decision, reason: data.reason,
      status: 'active', supersededBy: null, createdAt: now, updatedAt: now,
    };
    this.db.transaction(() => {
      this.repo.insert(replacement);
      this.repo.supersede(id, replacement.id, now);
    })();
    return { previous: { ...previous, status: 'superseded', supersededBy: replacement.id, updatedAt: now }, replacement };
  }

  /** Oldest first, ending with the newest replacement of this decision. */
  history(id: string): Decision[] {
    let first = this.get(id);
    for (let i = 0; i < 100; i++) {
      const older = this.repo.findReplacing(first.id);
      if (!older) break;
      first = older;
    }
    const chain: Decision[] = [first];
    for (let i = 0; i < 100; i++) {
      const next = chain[chain.length - 1]?.supersededBy;
      if (!next) break;
      const newer = this.repo.find(next);
      if (!newer) break;
      chain.push(newer);
    }
    return chain;
  }

  delete(id: string): void {
    if (!this.repo.softDelete(id, new Date().toISOString())) throw new AppError('not_found', 'Decision not found');
  }
}

function uniqueName(write: () => void): void {
  try {
    write();
  } catch (error) {
    if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw new AppError('conflict', 'A project with this name already exists');
    }
    throw error;
  }
}
