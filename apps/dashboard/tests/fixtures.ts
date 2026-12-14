import type {
  ActivityEvent, Agent, AgentDetails, Checkpoint, CheckpointComparison, Decision, Handover,
  Memory, Project, StatusInfo, Task,
} from '../src/lib/types';

const now = '2026-12-10T12:00:00.000Z';

export const project: Project = {
  id: 'p1', name: 'Alpha', description: 'A test project', folderPath: 'E:\\dev\\alpha',
  techStack: ['TypeScript'], createdAt: now, updatedAt: now,
};

export const memory = (overrides: Partial<Memory> = {}): Memory => ({
  id: 'm1', projectId: 'p1', category: 'discovery', content: 'The API listens on port 4765',
  importance: 3, sourceType: 'agent_observation', sourceAgent: 'Claude', sourceRef: null,
  status: 'active', supersededBy: null, contentVersion: 1, confirmed: false,
  createdAt: now, updatedAt: now, ...overrides,
});

export const task = (overrides: Partial<Task> = {}): Task => ({
  id: 't1', projectId: 'p1', title: 'Fix login', description: 'Login retries forever',
  status: 'todo', priority: 4, sourceRef: null, createdAt: now, updatedAt: now, completedAt: null,
  ...overrides,
});

export const decision = (overrides: Partial<Decision> = {}): Decision => ({
  id: 'd1', projectId: 'p1', title: 'Use SQLite', decision: 'Use one local SQLite database',
  reason: 'No server to operate', status: 'active', supersededBy: null, createdAt: now, updatedAt: now,
  ...overrides,
});

export const checkpoint = (overrides: Partial<Checkpoint> = {}): Checkpoint => ({
  id: 'c1', projectId: 'p1', title: 'Phase 7 checkpoint',
  summary: 'The dashboard shell and pages are written.',
  objective: 'Finish the desktop dashboard', completedWork: ['Wrote pages'], pendingWork: ['Test it'],
  blockers: [], knownBugs: [], decisions: [], assumptions: ['Rust is unavailable'],
  avoidChanges: ['Do not stop the backend'], memoryIds: ['m1'], taskIds: ['t1'],
  changedFiles: [{ path: 'apps/dashboard/src/App.tsx', change: 'added' }],
  tests: [{ name: 'dashboard tests', result: 'passed', notes: null }],
  gitRef: 'abc123', nextAction: 'Run the tests', informational: false, status: 'active',
  parentCheckpointId: null, supersededBy: null, createdBy: 'owner', createdByAgentId: null,
  createdAt: now, updatedAt: now, restoredAt: null, ...overrides,
});

export const handover = (overrides: Partial<Handover> = {}): Handover => ({
  id: 'h1', projectId: 'p1', checkpointId: 'c1', status: 'active', createdBy: 'owner',
  createdByAgentId: null, createdAt: now,
  document: {
    version: 1, projectId: 'p1', checkpointId: 'c1', generatedAt: now,
    project: { id: 'p1', name: 'Alpha', description: 'A test project', techStack: ['TypeScript'] },
    summary: 'A snapshot of the work.', objective: 'Finish the dashboard', nextAction: 'Run the tests',
    gitRef: null,
    verifiedFacts: [{ text: 'The project is Alpha', source: 'project', confidence: 'verified' }],
    agentObservations: [{ text: 'The API works', source: 'checkpoint', confidence: 'reported' }],
    assumptions: [{ text: 'Rust is unavailable', source: 'checkpoint', confidence: 'unverified' }],
    pendingWork: [{ text: 'Write tests', source: 'checkpoint', confidence: 'pending' }],
    blockers: [], knownBugs: [], decisions: [],
    changedFiles: [], tests: [{ name: 'unit', result: 'passed', notes: null }], avoidChanging: [],
    inspect: {
      memories: [{ id: 'm1', category: 'discovery', content: 'Port 4765', importance: 3, sourceType: 'agent_observation', sourceAgent: 'Claude', confirmed: false, status: 'active' }],
      tasks: [{ id: 't1', title: 'Fix login', status: 'todo', priority: 4 }],
    },
  },
  ...overrides,
});

export const agent: Agent = {
  id: 'a1', name: 'Claude Code', description: 'Local client', tokenPrefix: 'abc123',
  createdAt: now, lastUsedAt: now, revokedAt: null,
};

export const agentDetails = (overrides: Partial<AgentDetails> = {}): AgentDetails => ({
  ...agent, connections: 1, requests: 4,
  permissions: [{ projectId: 'p1', projectName: 'Alpha', permission: 'write', createdAt: now }],
  ...overrides,
});

export const activity = (overrides: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id: 1, agentId: 'a1', agentName: 'Claude Code', projectId: 'p1', projectName: 'Alpha',
  kind: 'tool', name: 'save_memory', durationMs: 42, requestBytes: 120, responseBytes: 80,
  success: true, error: null, createdAt: now, ...overrides,
});

export const status: StatusInfo = {
  version: '0.7.0', pid: 1234, node: 'v24.24.0', execPath: 'C:\\AgentMemory\\runtime\\node.exe',
  uptimeSeconds: 300, apiPort: 4765, mcpPort: 4766, dataDir: 'C:\\Users\\test\\AgentMemory',
  database: { sqliteVersion: '3.50.0', vecVersion: '0.1.6', schemaVersion: 5, projects: 1, memories: 1, tasks: 1, decisions: 1 },
};

export const comparison: CheckpointComparison = {
  from: { id: 'c0', title: 'Older', status: 'superseded', createdAt: now },
  to: { id: 'c1', title: 'Phase 7 checkpoint', status: 'active', createdAt: now },
  fields: [{ field: 'Next action', from: 'Write pages', to: 'Run the tests' }],
  sections: { pendingWork: { added: ['Test it'], removed: ['Write pages'] } },
};
