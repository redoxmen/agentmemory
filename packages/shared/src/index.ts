import { z } from 'zod';

export const MEMORY_CATEGORIES = [
  'project_overview', 'architecture', 'technical_decision', 'user_requirement',
  'completed_work', 'pending_work', 'bug_fix', 'dependency',
  'configuration', 'discovery', 'checkpoint', 'git_reference',
] as const;

export const MEMORY_STATUSES = ['active', 'outdated', 'superseded'] as const;
export const TASK_STATUSES = ['todo', 'in_progress', 'blocked', 'done', 'cancelled'] as const;
export const DECISION_STATUSES = ['active', 'superseded', 'reversed'] as const;
export const SEARCH_MODES = ['keyword', 'semantic', 'hybrid'] as const;
export const EMBEDDING_INDEX_STATUSES = ['building', 'active', 'retired'] as const;
export const EMBEDDING_JOB_STATUSES = ['pending', 'processing', 'completed', 'failed'] as const;
export const EMBEDDING_DIMENSION = 768;
export const AGENT_PERMISSIONS = ['read', 'write'] as const;

const name = z.string().trim().min(1).max(120);
const description = z.string().trim().max(4000);
// Stored as text only. Nothing opens this path.
const folderPath = z.string().trim().max(1000);
const techStack = z.array(z.string().trim().min(1).max(60)).max(50);
const memoryContent = z.string().trim().min(1).max(8000);
const importance = z.number().int().min(1).max(5);
const sourceRef = z.string().trim().max(500).nullable();
const limit = z.coerce.number().int().min(1).max(200);
const offset = z.coerce.number().int().min(0);
// HTTP queries send text; MCP tools send a real boolean.
const booleanFlag = z.union([z.boolean(), z.enum(['true', 'false'])])
  .default(false).transform((v) => v === true || v === 'true');

const hasChange = (v: object) => Object.keys(v).length > 0;

export const createProjectSchema = z.strictObject({
  name,
  description: description.default(''),
  folderPath: folderPath.nullable().default(null),
  techStack: techStack.default([]),
});

export const updateProjectSchema = z
  .strictObject({
    name: name.optional(),
    description: description.optional(),
    folderPath: folderPath.nullable().optional(),
    techStack: techStack.optional(),
  })
  .refine(hasChange, 'No changes given');

// source_type is deliberately not accepted: the server sets it.
export const createMemorySchema = z.strictObject({
  category: z.enum(MEMORY_CATEGORIES),
  content: memoryContent,
  importance: importance.default(3),
  sourceRef: sourceRef.default(null),
});

// A memory cannot be marked 'superseded' here. Use the supersede route.
export const updateMemorySchema = z
  .strictObject({
    category: z.enum(MEMORY_CATEGORIES).optional(),
    content: memoryContent.optional(),
    importance: importance.optional(),
    status: z.enum(['active', 'outdated']).optional(),
    sourceRef: sourceRef.optional(),
  })
  .refine(hasChange, 'No changes given');

export const supersedeMemorySchema = z.strictObject({
  category: z.enum(MEMORY_CATEGORIES),
  content: memoryContent,
  importance: importance.default(3),
  sourceRef: sourceRef.default(null),
});

export const listMemoriesSchema = z.strictObject({
  category: z.enum(MEMORY_CATEGORIES).optional(),
  status: z.enum(MEMORY_STATUSES).optional(),
  limit: limit.default(50),
  offset: offset.default(0),
});

export const searchMemoriesSchema = z.strictObject({
  q: z.string().trim().min(1).max(200),
  category: z.enum(MEMORY_CATEGORIES).optional(),
  includeInactive: booleanFlag,
  limit: limit.default(20),
  offset: offset.default(0),
});

// The HTTP search routes take one extra field: the search mode.
export const searchRequestSchema = searchMemoriesSchema.extend({
  mode: z.enum(SEARCH_MODES).default('hybrid'),
});

const taskFields = {
  title: z.string().trim().min(1).max(200),
  description: description.default(''),
  status: z.enum(TASK_STATUSES).default('todo'),
  priority: importance.default(3),
  sourceRef: sourceRef.default(null),
};

export const createTaskSchema = z.strictObject(taskFields);

export const updateTaskSchema = z
  .strictObject({
    title: taskFields.title.optional(),
    description: description.optional(),
    status: z.enum(TASK_STATUSES).optional(),
    priority: importance.optional(),
    sourceRef: sourceRef.optional(),
  })
  .refine(hasChange, 'No changes given');

export const listTasksSchema = z.strictObject({
  status: z.enum(TASK_STATUSES).optional(),
  limit: limit.default(50),
  offset: offset.default(0),
});

const decisionFields = {
  title: z.string().trim().min(1).max(200),
  decision: memoryContent,
  reason: description.default(''),
};

export const createDecisionSchema = z.strictObject(decisionFields);

export const updateDecisionSchema = z
  .strictObject({
    title: decisionFields.title.optional(),
    decision: decisionFields.decision.optional(),
    reason: description.optional(),
  })
  .refine(hasChange, 'No changes given');

export const supersedeDecisionSchema = z.strictObject({
  title: decisionFields.title.optional(),
  decision: decisionFields.decision,
  reason: description.default(''),
});

export const listDecisionsSchema = z.strictObject({
  status: z.enum(DECISION_STATUSES).optional(),
  limit: limit.default(50),
  offset: offset.default(0),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type CreateMemoryInput = z.infer<typeof createMemorySchema>;
export type UpdateMemoryInput = z.infer<typeof updateMemorySchema>;
export type SupersedeMemoryInput = z.infer<typeof supersedeMemorySchema>;
export type ListMemoriesQuery = z.infer<typeof listMemoriesSchema>;
export type SearchMemoriesQuery = z.infer<typeof searchMemoriesSchema>;
export type SearchRequest = z.infer<typeof searchRequestSchema>;
export type SearchMode = (typeof SEARCH_MODES)[number];
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
export type ListTasksQuery = z.infer<typeof listTasksSchema>;
export type CreateDecisionInput = z.infer<typeof createDecisionSchema>;
export type UpdateDecisionInput = z.infer<typeof updateDecisionSchema>;
export type SupersedeDecisionInput = z.infer<typeof supersedeDecisionSchema>;
export type ListDecisionsQuery = z.infer<typeof listDecisionsSchema>;

export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type DecisionStatus = (typeof DECISION_STATUSES)[number];
export type EmbeddingIndexStatus = (typeof EMBEDDING_INDEX_STATUSES)[number];
export type EmbeddingJobStatus = (typeof EMBEDDING_JOB_STATUSES)[number];

export interface Project {
  id: string;
  name: string;
  description: string;
  folderPath: string | null;
  techStack: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Memory {
  id: string;
  projectId: string;
  category: MemoryCategory;
  content: string;
  importance: number;
  sourceType: string;
  sourceAgent: string | null;
  sourceRef: string | null;
  status: MemoryStatus;
  supersededBy: string | null;
  /** Rises when the content changes, so old vectors can be ignored. */
  contentVersion: number;
  /** True only when the user saved or confirmed this memory. Agent writes are false. */
  confirmed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: number;
  sourceRef: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface Decision {
  id: string;
  projectId: string;
  title: string;
  decision: string;
  reason: string;
  status: DecisionStatus;
  supersededBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmbeddingIndex {
  id: string;
  identity: string;
  provider: string;
  runtimeVersion: string;
  model: string;
  modelDigest: string;
  dimension: number;
  documentPrefix: string;
  queryPrefix: string;
  normalized: boolean;
  distanceMetric: 'cosine';
  status: EmbeddingIndexStatus;
  createdAt: string;
  activatedAt: string | null;
}

export const CHECKPOINT_STATUSES = ['active', 'superseded'] as const;
export const CHECKPOINT_AUTHORS = ['agent', 'owner'] as const;
export const TEST_RESULTS = ['passed', 'failed', 'skipped', 'unknown'] as const;
export const HANDOVER_SOURCES = ['checkpoint', 'project', 'memory', 'task', 'decision'] as const;
export const HANDOVER_CONFIDENCES = ['verified', 'reported', 'unverified', 'pending'] as const;

const checkpointText = z.string().trim().min(1).max(2000);
const checkpointIdList = z.array(z.string().trim().min(1).max(100)).max(100).default([]);

export const changedFileSchema = z.strictObject({
  path: z.string().trim().min(1).max(1000),
  change: z.string().trim().max(300).nullable().default(null),
});

export const testResultSchema = z.strictObject({
  name: z.string().trim().min(1).max(300),
  result: z.enum(TEST_RESULTS),
  notes: z.string().trim().max(1000).nullable().default(null),
});

export const checkpointDecisionSchema = z.strictObject({
  title: z.string().trim().max(200).default(''),
  decision: z.string().trim().min(1).max(2000),
  reason: z.string().trim().max(2000).default(''),
});

export const checkpointFields = {
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(10).max(4000),
  objective: z.string().trim().max(2000).default(''),
  completedWork: z.array(checkpointText).max(100).default([]),
  pendingWork: z.array(checkpointText).max(100).default([]),
  blockers: z.array(checkpointText).max(50).default([]),
  knownBugs: z.array(checkpointText).max(50).default([]),
  decisions: z.array(checkpointDecisionSchema).max(30).default([]),
  assumptions: z.array(checkpointText).max(50).default([]),
  avoidChanges: z.array(checkpointText).max(50).default([]),
  memoryIds: checkpointIdList,
  taskIds: checkpointIdList,
  changedFiles: z.array(changedFileSchema).max(200).default([]),
  tests: z.array(testResultSchema).max(100).default([]),
  gitRef: z.string().trim().max(300).nullable().default(null),
  nextAction: z.string().trim().max(1000).default(''),
  informational: z.boolean().default(false),
  parentCheckpointId: z.string().trim().min(1).max(100).nullable().default(null),
};

// A checkpoint must be useful unless the caller says it is only informational.
export const createCheckpointSchema = z.strictObject(checkpointFields).superRefine((value, ctx) => {
  if (!value.informational && value.nextAction.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['nextAction'], message: 'nextAction is required unless informational is true' });
  }
  if (!value.informational && value.completedWork.length === 0
    && value.pendingWork.length === 0 && value.nextAction.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['summary'], message: 'a checkpoint needs some work or a next action' });
  }
});

// No defaults here: a patch must not reset fields the caller did not send.
export const updateCheckpointSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  summary: z.string().trim().min(10).max(4000).optional(),
  objective: z.string().trim().max(2000).optional(),
  completedWork: z.array(checkpointText).max(100).optional(),
  pendingWork: z.array(checkpointText).max(100).optional(),
  blockers: z.array(checkpointText).max(50).optional(),
  knownBugs: z.array(checkpointText).max(50).optional(),
  decisions: z.array(checkpointDecisionSchema).max(30).optional(),
  assumptions: z.array(checkpointText).max(50).optional(),
  avoidChanges: z.array(checkpointText).max(50).optional(),
  memoryIds: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  taskIds: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  changedFiles: z.array(changedFileSchema).max(200).optional(),
  tests: z.array(testResultSchema).max(100).optional(),
  gitRef: z.string().trim().max(300).nullable().optional(),
  nextAction: z.string().trim().max(1000).optional(),
  informational: z.boolean().optional(),
  parentCheckpointId: z.string().trim().min(1).max(100).nullable().optional(),
}).refine(hasChange, 'No changes given');

export const createHandoverSchema = z.strictObject({
  checkpointId: z.string().trim().min(1).max(100).optional(),
});

export const resumeRequestSchema = z.strictObject({
  q: z.string().trim().max(200).optional(),
  mode: z.enum(SEARCH_MODES).default('hybrid'),
  memoryLimit: z.coerce.number().int().min(1).max(30).default(10),
  taskLimit: z.coerce.number().int().min(1).max(50).default(15),
});

export const confirmMemorySchema = z.strictObject({ confirmed: z.boolean().default(true) });

export type CheckpointStatus = (typeof CHECKPOINT_STATUSES)[number];
export type CheckpointAuthor = (typeof CHECKPOINT_AUTHORS)[number];
export type TestResultKind = (typeof TEST_RESULTS)[number];
export type HandoverSource = (typeof HANDOVER_SOURCES)[number];
export type HandoverConfidence = (typeof HANDOVER_CONFIDENCES)[number];
export type ChangedFile = z.infer<typeof changedFileSchema>;
export type TestResult = z.infer<typeof testResultSchema>;
export type CheckpointDecision = z.infer<typeof checkpointDecisionSchema>;
export type CreateCheckpointInput = z.infer<typeof createCheckpointSchema>;
export type UpdateCheckpointInput = z.infer<typeof updateCheckpointSchema>;
export type CreateHandoverInput = z.infer<typeof createHandoverSchema>;
export type ResumeRequest = z.infer<typeof resumeRequestSchema>;

export interface Checkpoint {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  objective: string;
  completedWork: string[];
  pendingWork: string[];
  blockers: string[];
  knownBugs: string[];
  decisions: CheckpointDecision[];
  assumptions: string[];
  avoidChanges: string[];
  memoryIds: string[];
  taskIds: string[];
  changedFiles: ChangedFile[];
  tests: TestResult[];
  gitRef: string | null;
  nextAction: string;
  informational: boolean;
  status: CheckpointStatus;
  parentCheckpointId: string | null;
  supersededBy: string | null;
  createdBy: CheckpointAuthor;
  createdByAgentId: string | null;
  createdAt: string;
  updatedAt: string;
  restoredAt: string | null;
}

export interface HandoverFact {
  text: string;
  source: HandoverSource;
  confidence: HandoverConfidence;
}

export interface HandoverMemoryRef {
  id: string;
  category: MemoryCategory;
  content: string;
  importance: number;
  sourceType: string;
  sourceAgent: string | null;
  confirmed: boolean;
  status: MemoryStatus;
}

export interface HandoverTaskRef {
  id: string;
  title: string;
  status: TaskStatus;
  priority: number;
}

export interface HandoverDocument {
  version: 1;
  projectId: string;
  checkpointId: string;
  generatedAt: string;
  project: { id: string; name: string; description: string; techStack: string[] };
  summary: string;
  objective: string;
  nextAction: string;
  gitRef: string | null;
  verifiedFacts: HandoverFact[];
  agentObservations: HandoverFact[];
  assumptions: HandoverFact[];
  pendingWork: HandoverFact[];
  blockers: HandoverFact[];
  knownBugs: HandoverFact[];
  decisions: HandoverFact[];
  changedFiles: ChangedFile[];
  tests: TestResult[];
  avoidChanging: string[];
  inspect: { memories: HandoverMemoryRef[]; tasks: HandoverTaskRef[] };
}

const handoverFactSchema = z.strictObject({
  text: z.string(),
  source: z.enum(HANDOVER_SOURCES),
  confidence: z.enum(HANDOVER_CONFIDENCES),
});

/** Stored handovers are checked again when read, so bad data cannot leak out. */
export const handoverDocumentSchema = z.strictObject({
  version: z.literal(1),
  projectId: z.string(),
  checkpointId: z.string(),
  generatedAt: z.string(),
  project: z.strictObject({
    id: z.string(), name: z.string(), description: z.string(), techStack: z.array(z.string()),
  }),
  summary: z.string(),
  objective: z.string(),
  nextAction: z.string(),
  gitRef: z.string().nullable(),
  verifiedFacts: z.array(handoverFactSchema).max(100),
  agentObservations: z.array(handoverFactSchema).max(100),
  assumptions: z.array(handoverFactSchema).max(100),
  pendingWork: z.array(handoverFactSchema).max(100),
  blockers: z.array(handoverFactSchema).max(100),
  knownBugs: z.array(handoverFactSchema).max(100),
  decisions: z.array(handoverFactSchema).max(100),
  changedFiles: z.array(changedFileSchema).max(200),
  tests: z.array(testResultSchema).max(100),
  avoidChanging: z.array(z.string()).max(100),
  inspect: z.strictObject({
    memories: z.array(z.strictObject({
      id: z.string(), category: z.enum(MEMORY_CATEGORIES), content: z.string(),
      importance: z.number(), sourceType: z.string(), sourceAgent: z.string().nullable(),
      confirmed: z.boolean(), status: z.enum(MEMORY_STATUSES),
    })).max(100),
    tasks: z.array(z.strictObject({
      id: z.string(), title: z.string(), status: z.enum(TASK_STATUSES), priority: z.number(),
    })).max(100),
  }),
});

export interface Handover {
  id: string;
  projectId: string;
  checkpointId: string;
  document: HandoverDocument;
  status: 'active' | 'superseded';
  createdBy: CheckpointAuthor;
  createdByAgentId: string | null;
  createdAt: string;
}

export interface ResumeMemory {
  id: string;
  category: MemoryCategory;
  content: string;
  importance: number;
  sourceType: string;
  sourceAgent: string | null;
  confirmed: boolean;
  status: MemoryStatus;
  score?: number;
}

export interface ResumeContext {
  generatedAt: string;
  project: Project;
  checkpoint: Checkpoint | null;
  handover: HandoverDocument | null;
  memories: ResumeMemory[];
  bugFixes: ResumeMemory[];
  decisions: Decision[];
  pendingTasks: Task[];
  recentMemories: { id: string; category: MemoryCategory; content: string; createdAt: string }[];
  nextSteps: string[];
  search: { used: boolean; mode: string; reason: string | null };
}

export interface CheckpointComparison {
  from: { id: string; title: string; status: CheckpointStatus; createdAt: string };
  to: { id: string; title: string; status: CheckpointStatus; createdAt: string };
  fields: { field: string; from: string | null; to: string | null }[];
  sections: Record<string, { added: string[]; removed: string[] }>;
}

export type AgentPermission = (typeof AGENT_PERMISSIONS)[number];
export type RequestKind = 'tool' | 'resource' | 'prompt';

export interface Agent {
  id: string;
  name: string;
  description: string;
  /** Short public part of the token. Not the secret. */
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface AgentPermissionEntry {
  projectId: string;
  projectName: string;
  permission: AgentPermission;
  createdAt: string;
}

export interface AgentConnection {
  id: string;
  agentId: string;
  clientName: string | null;
  clientVersion: string | null;
  protocolEra: string | null;
  connectedAt: string;
  lastSeenAt: string;
  disconnectedAt: string | null;
}

export interface RequestEvent {
  id: number;
  agentId: string;
  projectId: string | null;
  kind: RequestKind;
  name: string;
  durationMs: number;
  requestBytes: number;
  responseBytes: number;
  success: boolean;
  error: string | null;
  createdAt: string;
}

export const createAgentSchema = z.strictObject({
  name,
  description: description.default(''),
  permissions: z.array(z.strictObject({
    projectId: z.string().trim().min(1).max(100),
    permission: z.enum(AGENT_PERMISSIONS),
  })).max(200).default([]),
});

export const grantPermissionSchema = z.strictObject({ permission: z.enum(AGENT_PERMISSIONS) });

export type CreateAgentInput = z.infer<typeof createAgentSchema>;

/** Removes token-like strings from text before it is logged or stored. */
export const redact = (text: string): string =>
  text.replace(/am_[A-Za-z0-9_-]{20,}/g, '[redacted]').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');

export class AppError extends Error {
  constructor(
    readonly code: 'not_found' | 'conflict' | 'invalid',
    message: string,
  ) {
    super(message);
  }
}
