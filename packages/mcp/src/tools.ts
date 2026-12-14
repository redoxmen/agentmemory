import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  CHECKPOINT_STATUSES, DECISION_STATUSES, MEMORY_CATEGORIES, MEMORY_STATUSES, SEARCH_MODES,
  TASK_STATUSES, changedFileSchema, checkpointDecisionSchema, testResultSchema,
} from '@agentmemory/shared';
import { guarded, McpToolError, requireRead, requireWrite, text, type McpAgentContext } from './context';

const projectId = z.string().min(1).max(100).describe('Project id from list_projects');
const memoryId = z.string().min(1).max(100);
const taskId = z.string().min(1).max(100);

const defined = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));

const checkpointInput = z.object({
  projectId,
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(10).max(4000),
  objective: z.string().trim().max(2000).default(''),
  completedWork: z.array(z.string().trim().min(1).max(2000)).max(100).default([]),
  pendingWork: z.array(z.string().trim().min(1).max(2000)).max(100).default([]),
  blockers: z.array(z.string().trim().min(1).max(2000)).max(50).default([]),
  knownBugs: z.array(z.string().trim().min(1).max(2000)).max(50).default([]),
  decisions: z.array(checkpointDecisionSchema).max(30).default([]),
  assumptions: z.array(z.string().trim().min(1).max(2000)).max(50).default([]),
  avoidChanges: z.array(z.string().trim().min(1).max(2000)).max(50).default([]),
  memoryIds: z.array(z.string().min(1).max(100)).max(100).default([]),
  taskIds: z.array(z.string().min(1).max(100)).max(100).default([]),
  changedFiles: z.array(changedFileSchema).max(200).default([]),
  tests: z.array(testResultSchema).max(100).default([]),
  gitRef: z.string().trim().max(300).nullable().default(null),
  nextAction: z.string().trim().max(1000).default(''),
  informational: z.boolean().default(false),
  parentCheckpointId: z.string().min(1).max(100).nullable().default(null),
});

export function registerTools(server: McpServer, ctx: McpAgentContext): void {
  server.registerTool('list_projects', {
    title: 'List projects',
    description: 'List the projects this agent may read. Start here when you do not know the project id.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => guarded(ctx, 'tool', 'list_projects', null, {},
    () => text(ctx.projects.list()
      .filter((project) => ctx.canRead(project.id))
      .map((project) => ({ ...project, permission: ctx.canWrite(project.id) ? 'write' : 'read' })))));

  server.registerTool('get_project', {
    title: 'Get project',
    description: 'Read one project: name, description, tech stack and folder path (text only).',
    inputSchema: z.object({ projectId }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'get_project', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    return text(ctx.projects.get(args.projectId));
  }));

  server.registerTool('list_memories', {
    title: 'List memories',
    description: 'List saved project memories, newest first. Filter by category or status.',
    inputSchema: z.object({
      projectId,
      category: z.enum(MEMORY_CATEGORIES).optional(),
      status: z.enum(MEMORY_STATUSES).optional(),
      limit: z.number().int().min(1).max(200).default(20),
      offset: z.number().int().min(0).default(0),
    }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'list_memories', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    return text(ctx.memories.list(args.projectId, {
      category: args.category, status: args.status, limit: args.limit, offset: args.offset,
    }));
  }));

  server.registerTool('get_memory', {
    title: 'Get memory',
    description: 'Read one memory by id. The memory must belong to the given project.',
    inputSchema: z.object({ projectId, memoryId }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'get_memory', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    const memory = ctx.memories.get(args.memoryId);
    if (memory.projectId !== args.projectId) throw new McpToolError('not_found: memory is not in this project');
    return text(memory);
  }));

  server.registerTool('search_memories', {
    title: 'Search memories',
    description: 'Search this project. Hybrid mode uses keywords and embeddings; it falls back to keywords when embeddings are off.',
    inputSchema: z.object({
      projectId,
      q: z.string().trim().min(1).max(200),
      category: z.enum(MEMORY_CATEGORIES).optional(),
      includeInactive: z.boolean().default(false),
      mode: z.enum(SEARCH_MODES).default('hybrid'),
      limit: z.number().int().min(1).max(50).default(10),
    }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'search_memories', args.projectId, args, async () => {
    requireRead(ctx, args.projectId);
    return text(await ctx.search(args.projectId, {
      q: args.q, category: args.category, includeInactive: args.includeInactive,
      mode: args.mode, limit: args.limit, offset: 0,
    }));
  }));

  server.registerTool('save_memory', {
    title: 'Save memory',
    description: 'Save one useful fact about this project. It is marked as an agent observation and is not confirmed by the user.',
    inputSchema: z.object({
      projectId,
      category: z.enum(MEMORY_CATEGORIES),
      content: z.string().trim().min(1).max(8000),
      importance: z.number().int().min(1).max(5).default(3),
      sourceRef: z.string().trim().max(500).optional(),
    }),
  }, async (args) => guarded(ctx, 'tool', 'save_memory', args.projectId, args, () => {
    requireWrite(ctx, args.projectId);
    const memory = ctx.memories.saveAgent(args.projectId, ctx.agent, {
      category: args.category, content: args.content, importance: args.importance,
      sourceRef: args.sourceRef ?? null,
    });
    ctx.syncMemory?.(memory.id);
    return text(memory);
  }));

  server.registerTool('update_memory', {
    title: 'Update memory',
    description: 'Change a memory this agent wrote, or mark it outdated. A superseded memory cannot change.',
    inputSchema: z.object({
      projectId,
      memoryId,
      category: z.enum(MEMORY_CATEGORIES).optional(),
      content: z.string().trim().min(1).max(8000).optional(),
      importance: z.number().int().min(1).max(5).optional(),
      status: z.enum(['active', 'outdated']).optional(),
      sourceRef: z.string().trim().max(500).nullable().optional(),
    }),
  }, async (args) => guarded(ctx, 'tool', 'update_memory', args.projectId, args, () => {
    requireWrite(ctx, args.projectId);
    const memory = ctx.memories.get(args.memoryId);
    if (memory.projectId !== args.projectId) throw new McpToolError('not_found: memory is not in this project');
    const updated = ctx.memories.update(args.memoryId, defined({
      category: args.category, content: args.content, importance: args.importance,
      status: args.status, sourceRef: args.sourceRef,
    }));
    ctx.syncMemory?.(updated.id);
    return text(updated);
  }));

  server.registerTool('list_tasks', {
    title: 'List tasks',
    description: 'List project tasks, newest first. Filter by status.',
    inputSchema: z.object({
      projectId,
      status: z.enum(TASK_STATUSES).optional(),
      limit: z.number().int().min(1).max(200).default(20),
      offset: z.number().int().min(0).default(0),
    }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'list_tasks', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    return text(ctx.tasks.list(args.projectId, {
      status: args.status, limit: args.limit, offset: args.offset,
    }));
  }));

  server.registerTool('create_task', {
    title: 'Create task',
    description: 'Add a task to the project so the next agent can continue the work.',
    inputSchema: z.object({
      projectId,
      title: z.string().trim().min(1).max(200),
      description: z.string().trim().max(4000).default(''),
      status: z.enum(TASK_STATUSES).default('todo'),
      priority: z.number().int().min(1).max(5).default(3),
      sourceRef: z.string().trim().max(500).optional(),
    }),
  }, async (args) => guarded(ctx, 'tool', 'create_task', args.projectId, args, () => {
    requireWrite(ctx, args.projectId);
    return text(ctx.tasks.create(args.projectId, {
      title: args.title, description: args.description, status: args.status,
      priority: args.priority, sourceRef: args.sourceRef ?? null,
    }));
  }));

  server.registerTool('update_task', {
    title: 'Update task',
    description: 'Change a task: status, title, description or priority. Set status to done to close it.',
    inputSchema: z.object({
      projectId,
      taskId,
      title: z.string().trim().min(1).max(200).optional(),
      description: z.string().trim().max(4000).optional(),
      status: z.enum(TASK_STATUSES).optional(),
      priority: z.number().int().min(1).max(5).optional(),
      sourceRef: z.string().trim().max(500).nullable().optional(),
    }),
  }, async (args) => guarded(ctx, 'tool', 'update_task', args.projectId, args, () => {
    requireWrite(ctx, args.projectId);
    const task = ctx.tasks.get(args.taskId);
    if (task.projectId !== args.projectId) throw new McpToolError('not_found: task is not in this project');
    return text(ctx.tasks.update(args.taskId, defined({
      title: args.title, description: args.description, status: args.status,
      priority: args.priority, sourceRef: args.sourceRef,
    })));
  }));

  server.registerTool('list_decisions', {
    title: 'List decisions',
    description: 'List project decisions and their reasons. Use this before you change a settled choice.',
    inputSchema: z.object({
      projectId,
      status: z.enum(DECISION_STATUSES).optional(),
      limit: z.number().int().min(1).max(200).default(20),
      offset: z.number().int().min(0).default(0),
    }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'list_decisions', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    return text(ctx.decisions.list(args.projectId, {
      status: args.status, limit: args.limit, offset: args.offset,
    }));
  }));

  server.registerTool('save_decision', {
    title: 'Save decision',
    description: 'Record a technical decision and its reason so the next agent does not undo it.',
    inputSchema: z.object({
      projectId,
      title: z.string().trim().min(1).max(200),
      decision: z.string().trim().min(1).max(8000),
      reason: z.string().trim().max(4000).default(''),
    }),
  }, async (args) => guarded(ctx, 'tool', 'save_decision', args.projectId, args, () => {
    requireWrite(ctx, args.projectId);
    return text(ctx.decisions.create(args.projectId, {
      title: args.title, decision: args.decision, reason: args.reason,
    }));
  }));

  server.registerTool('create_checkpoint', {
    title: 'Create checkpoint',
    description: 'Save the current working state: objective, completed and pending work, blockers, files, tests and the next action. Old checkpoints are never overwritten.',
    inputSchema: checkpointInput,
  }, async (args) => guarded(ctx, 'tool', 'create_checkpoint', args.projectId, args, () => {
    requireWrite(ctx, args.projectId);
    const { projectId: _projectId, ...input } = args;
    return text(ctx.checkpoints.create(args.projectId, input, { type: 'agent', agentId: ctx.agent.id }));
  }));

  server.registerTool('get_checkpoint', {
    title: 'Get checkpoint',
    description: 'Read one checkpoint of this project.',
    inputSchema: z.object({ projectId, checkpointId: z.string().min(1).max(100) }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'get_checkpoint', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    const checkpoint = ctx.checkpoints.get(args.checkpointId);
    if (checkpoint.projectId !== args.projectId) throw new McpToolError('not_found: checkpoint is not in this project');
    return text(checkpoint);
  }));

  server.registerTool('list_checkpoints', {
    title: 'List checkpoints',
    description: 'List saved checkpoints for this project, newest first.',
    inputSchema: z.object({
      projectId,
      status: z.enum(CHECKPOINT_STATUSES).optional(),
      limit: z.number().int().min(1).max(200).default(20),
      offset: z.number().int().min(0).default(0),
    }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'list_checkpoints', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    return text(ctx.checkpoints.list(args.projectId, {
      status: args.status, limit: args.limit, offset: args.offset,
    }));
  }));

  server.registerTool('get_latest_checkpoint', {
    title: 'Get latest checkpoint',
    description: 'Read the newest active checkpoint for this project.',
    inputSchema: z.object({ projectId }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'get_latest_checkpoint', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    const checkpoint = ctx.checkpoints.latest(args.projectId);
    if (!checkpoint) throw new McpToolError('not_found: this project has no active checkpoint');
    return text(checkpoint);
  }));

  server.registerTool('create_handover', {
    title: 'Create handover',
    description: 'Create a handover document from a checkpoint, for the next agent. Defaults to the latest active checkpoint.',
    inputSchema: z.object({
      projectId,
      checkpointId: z.string().min(1).max(100).optional(),
    }),
  }, async (args) => guarded(ctx, 'tool', 'create_handover', args.projectId, args, () => {
    requireWrite(ctx, args.projectId);
    return text(ctx.handovers.create(args.projectId, { checkpointId: args.checkpointId },
      { type: 'agent', agentId: ctx.agent.id }));
  }));

  server.registerTool('get_handover', {
    title: 'Get handover',
    description: 'Read a saved handover, the latest handover, or one generated from the latest checkpoint.',
    inputSchema: z.object({
      projectId,
      handoverId: z.string().min(1).max(100).optional(),
    }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'get_handover', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    const stored = args.handoverId
      ? ctx.handovers.get(args.handoverId)
      : ctx.handovers.latest(args.projectId);
    if (stored) {
      if (stored.projectId !== args.projectId) throw new McpToolError('not_found: handover is not in this project');
      return text(stored);
    }
    const document = ctx.handovers.build(args.projectId);
    return text({ id: null, projectId: args.projectId, checkpointId: document.checkpointId, generated: true, document });
  }));

  server.registerTool('resume_project', {
    title: 'Resume project',
    description: 'Get a size-limited context package to continue this project: latest checkpoint, handover, memories, decisions, pending tasks and next steps.',
    inputSchema: z.object({
      projectId,
      q: z.string().trim().max(200).optional(),
      mode: z.enum(SEARCH_MODES).default('hybrid'),
      memoryLimit: z.number().int().min(1).max(30).default(10),
      taskLimit: z.number().int().min(1).max(50).default(15),
    }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'resume_project', args.projectId, args, async () => {
    requireRead(ctx, args.projectId);
    return text(await ctx.resume(args.projectId, {
      q: args.q, mode: args.mode, memoryLimit: args.memoryLimit, taskLimit: args.taskLimit,
    }));
  }));

  server.registerTool('compare_checkpoints', {
    title: 'Compare checkpoints',
    description: 'Compare two checkpoints of the same project. Shows changed fields and added or removed work, files, tests and references.',
    inputSchema: z.object({
      projectId,
      fromCheckpointId: z.string().min(1).max(100),
      toCheckpointId: z.string().min(1).max(100),
    }),
    annotations: { readOnlyHint: true },
  }, async (args) => guarded(ctx, 'tool', 'compare_checkpoints', args.projectId, args, () => {
    requireRead(ctx, args.projectId);
    const from = ctx.checkpoints.get(args.fromCheckpointId);
    const to = ctx.checkpoints.get(args.toCheckpointId);
    if (from.projectId !== args.projectId || to.projectId !== args.projectId) {
      throw new McpToolError('not_found: a checkpoint is not in this project');
    }
    return text(ctx.checkpoints.compare(args.fromCheckpointId, args.toCheckpointId));
  }));
}
