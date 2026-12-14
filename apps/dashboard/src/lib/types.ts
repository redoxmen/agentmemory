export type MemoryCategory =
  | 'project_overview' | 'architecture' | 'technical_decision' | 'user_requirement'
  | 'completed_work' | 'pending_work' | 'bug_fix' | 'dependency'
  | 'configuration' | 'discovery' | 'checkpoint' | 'git_reference';

export type MemoryStatus = 'active' | 'outdated' | 'superseded';
export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'done' | 'cancelled';
export type DecisionStatus = 'active' | 'superseded' | 'reversed';
export type Permission = 'read' | 'write';
export type SearchMode = 'keyword' | 'semantic' | 'hybrid';

export interface Project {
  id: string;
  name: string;
  description: string;
  folderPath: string | null;
  techStack: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CheckpointSummary {
  id: string;
  title: string;
  status: 'active' | 'superseded';
  createdAt: string;
}

export interface ProjectSummary extends Project {
  activeMemories: number;
  pendingTasks: number;
  agents: number;
  latestCheckpoint: Checkpoint | null;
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
  contentVersion: number;
  confirmed: boolean;
  createdAt: string;
  updatedAt: string;
  score?: number;
  rank?: number;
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

export interface ChangedFile { path: string; change: string | null }
export interface TestResult { name: string; result: 'passed' | 'failed' | 'skipped' | 'unknown'; notes: string | null }
export interface CheckpointDecision { title: string; decision: string; reason: string }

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
  status: 'active' | 'superseded';
  parentCheckpointId: string | null;
  supersededBy: string | null;
  createdBy: 'agent' | 'owner';
  createdByAgentId: string | null;
  createdAt: string;
  updatedAt: string;
  restoredAt: string | null;
}

export type Confidence = 'verified' | 'reported' | 'unverified' | 'pending';
export interface HandoverFact {
  text: string;
  source: 'checkpoint' | 'project' | 'memory' | 'task' | 'decision';
  confidence: Confidence;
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
  inspect: {
    memories: {
      id: string; category: MemoryCategory; content: string; importance: number;
      sourceType: string; sourceAgent: string | null; confirmed: boolean; status: MemoryStatus;
    }[];
    tasks: { id: string; title: string; status: TaskStatus; priority: number }[];
  };
}

export interface Handover {
  id: string;
  projectId: string;
  checkpointId: string;
  document: HandoverDocument;
  status: 'active' | 'superseded';
  createdBy: 'agent' | 'owner';
  createdByAgentId: string | null;
  createdAt: string;
}

export interface CheckpointComparison {
  from: { id: string; title: string; status: string; createdAt: string };
  to: { id: string; title: string; status: string; createdAt: string };
  fields: { field: string; from: string | null; to: string | null }[];
  sections: Record<string, { added: string[]; removed: string[] }>;
}

export interface Agent {
  id: string;
  name: string;
  description: string;
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface AgentPermission {
  projectId: string;
  projectName: string;
  permission: Permission;
  createdAt: string;
}

export interface AgentDetails extends Agent {
  permissions: AgentPermission[];
  connections: number;
  requests: number;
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

export interface ActivityEvent {
  id: number;
  agentId: string;
  agentName: string;
  projectId: string | null;
  projectName: string | null;
  kind: 'tool' | 'resource' | 'prompt';
  name: string;
  durationMs: number;
  requestBytes: number;
  responseBytes: number;
  success: boolean;
  error: string | null;
  createdAt: string;
}

export interface DashboardData {
  generatedAt: string;
  totals: {
    projects: number;
    activeMemories: number;
    pendingTasks: number;
    liveAgents: number;
    activeAgents: number;
  };
  projects: ProjectSummary[];
  recentCheckpoints: {
    id: string; projectId: string; projectName: string; title: string; status: string;
    createdBy: string; createdAt: string;
  }[];
  recentHandovers: {
    id: string; projectId: string; projectName: string; checkpointId: string;
    status: string; createdBy: string; createdAt: string;
  }[];
  recentActivity: ActivityEvent[];
}

export interface SearchResponse {
  query: string;
  requestedMode: SearchMode;
  mode: SearchMode;
  count: number;
  limit: number;
  offset: number;
  semantic: { available: boolean; reason?: string; provider?: string; model?: string };
  results: Memory[];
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
  status: 'building' | 'active' | 'retired';
  createdAt: string;
  activatedAt: string | null;
  items?: number;
  jobs?: { pending: number; processing: number; completed: number; failed: number };
}

export interface EmbeddingStatus {
  enabled: boolean;
  provider: {
    reachable: boolean; name?: string; model?: string; modelDigest?: string;
    runtimeVersion?: string; dimension?: number; error?: string;
  };
  index: EmbeddingIndex | null;
  indexes: EmbeddingIndex[];
  lastError: string | null;
  lastTickAt: string | null;
}

export interface StatusInfo {
  version: string;
  pid: number;
  node: string;
  execPath: string;
  uptimeSeconds: number;
  apiPort: number | null;
  mcpPort: number | null;
  dataDir: string;
  database: {
    sqliteVersion: string;
    vecVersion: string;
    schemaVersion: number;
    projects: number;
    memories: number;
    tasks: number;
    decisions: number;
  };
}

export interface BridgeInfo {
  available: boolean;
  nodePath: string | null;
  bridgePath: string | null;
  packageRoot: string | null;
  reason: string | null;
}

export interface CreatedAgent {
  agent: Agent;
  token: string;
}
