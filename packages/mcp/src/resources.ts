import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/server';
import { guarded, McpToolError, requireRead, text, type McpAgentContext } from './context';

const one = (value: string | string[] | undefined): string =>
  (Array.isArray(value) ? value[0] : value) ?? '';

export function registerResources(server: McpServer, ctx: McpAgentContext): void {
  const read = async (
    name: string, uri: URL, projectId: string | null, variables: object,
    body: () => Promise<ReturnType<typeof text>> | ReturnType<typeof text>,
  ) => {
    const result = await guarded(ctx, 'resource', name, projectId, variables, body);
    if (result.isError) throw new Error(result.content[0]?.text ?? 'resource read failed');
    return {
      contents: [{ uri: uri.href, mimeType: 'application/json', text: result.content[0]?.text ?? '' }],
    };
  };

  server.registerResource('projects', 'agentmemory://projects', {
    title: 'Projects this agent may read',
    description: 'The projects this agent has a permission for, with the permission level.',
    mimeType: 'application/json',
  }, async (uri) => read('projects', uri, null, {}, () => text(ctx.projects.list()
    .filter((project) => ctx.canRead(project.id))
    .map((project) => ({ ...project, permission: ctx.canWrite(project.id) ? 'write' : 'read' })))));

  const project = new ResourceTemplate('agentmemory://projects/{projectId}', { list: undefined });
  server.registerResource('project', project, {
    title: 'Project summary',
    description: 'One project with its recent memories, open tasks and active decisions.',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const projectId = one(variables.projectId);
    return read('project', uri, projectId, variables, () => {
      requireRead(ctx, projectId);
      return text({
        project: ctx.projects.get(projectId),
        recentMemories: ctx.memories.list(projectId, { limit: 10, offset: 0 }),
        openTasks: ctx.tasks.list(projectId, { limit: 50, offset: 0 })
          .filter((task) => task.status !== 'done' && task.status !== 'cancelled'),
        activeDecisions: ctx.decisions.list(projectId, { status: 'active', limit: 20, offset: 0 }),
      });
    });
  });

  const checkpoints = new ResourceTemplate('agentmemory://projects/{projectId}/checkpoints', { list: undefined });
  server.registerResource('checkpoints', checkpoints, {
    title: 'Checkpoints',
    description: 'Saved working states for this project, newest first.',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const projectId = one(variables.projectId);
    return read('checkpoints', uri, projectId, variables, () => {
      requireRead(ctx, projectId);
      return text(ctx.checkpoints.list(projectId, { limit: 20, offset: 0 }));
    });
  });

  const latestCheckpoint = new ResourceTemplate('agentmemory://projects/{projectId}/checkpoints/latest', { list: undefined });
  server.registerResource('latest-checkpoint', latestCheckpoint, {
    title: 'Latest checkpoint',
    description: 'The newest active checkpoint for this project.',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const projectId = one(variables.projectId);
    return read('latest-checkpoint', uri, projectId, variables, () => {
      requireRead(ctx, projectId);
      const checkpoint = ctx.checkpoints.latest(projectId);
      if (!checkpoint) throw new McpToolError('not_found: this project has no active checkpoint');
      return text(checkpoint);
    });
  });

  const latestHandover = new ResourceTemplate('agentmemory://projects/{projectId}/handover/latest', { list: undefined });
  server.registerResource('latest-handover', latestHandover, {
    title: 'Latest handover',
    description: 'The latest saved handover, or one generated from the latest checkpoint.',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const projectId = one(variables.projectId);
    return read('latest-handover', uri, projectId, variables, () => {
      requireRead(ctx, projectId);
      const stored = ctx.handovers.latest(projectId);
      if (stored) return text(stored);
      const document = ctx.handovers.build(projectId);
      return text({ id: null, projectId, checkpointId: document.checkpointId, generated: true, document });
    });
  });

  const memory = new ResourceTemplate('agentmemory://projects/{projectId}/memories/{memoryId}', { list: undefined });
  server.registerResource('memory', memory, {
    title: 'Memory',
    description: 'One saved memory, with its source and confirmation state.',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const projectId = one(variables.projectId);
    return read('memory', uri, projectId, variables, () => {
      requireRead(ctx, projectId);
      const found = ctx.memories.get(one(variables.memoryId));
      if (found.projectId !== projectId) throw new McpToolError('not_found: memory is not in this project');
      return text(found);
    });
  });
}
