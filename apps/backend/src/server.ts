import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  AgentService, CheckpointService, DecisionService, HandoverService, MemoryService, OWNER,
  ProjectService, ResumeService, TaskService, type ResumeSearchResult,
} from '@agentmemory/core';
import { saveAgentCredential } from '@agentmemory/credentials';
import { databaseInfo, type Db } from '@agentmemory/database';
import type { EmbeddingRuntime } from '@agentmemory/embeddings';
import { AppError } from '@agentmemory/shared';
import type { Log } from './files';
import { createSearch } from './search';

export const VERSION = '1.0.0';

export interface ServerOptions {
  db: Db;
  dataDir: string;
  agents: AgentService;
  adminToken: string;
  instanceSecret: string;
  log: Log;
  onShutdownRequest: () => void;
  /** Absent when embeddings are off. Search then stays keyword-only. */
  embeddings?: EmbeddingRuntime | undefined;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest();
export const sign = (secret: string, nonce: string) => createHmac('sha256', secret).update(nonce).digest('hex');
const PUBLIC_ROUTES = new Set(['/api/v1/health', '/api/v1/identity']);

export function buildServer(options: ServerOptions): FastifyInstance {
  const { db, agents, log, embeddings } = options;
  const projects = new ProjectService(db);
  const memories = new MemoryService(db, projects);
  const tasks = new TaskService(db, projects);
  const decisions = new DecisionService(db, projects);
  const expected = sha256(`Bearer ${options.adminToken}`);
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024, forceCloseConnections: 'idle' });

  app.addHook('onRequest', async (request, reply) => {
    // Host check blocks DNS rebinding. No browser origin is allowed until the dashboard exists.
    const port = request.socket.localPort;
    const host = request.headers.host;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      return reply.code(403).send({ error: 'forbidden_host' });
    }
    if (request.headers.origin !== undefined) return reply.code(403).send({ error: 'forbidden_origin' });
    if (PUBLIC_ROUTES.has(request.routeOptions.url ?? '')) return;
    if (!timingSafeEqual(sha256(request.headers.authorization ?? ''), expected)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
  });

  app.setErrorHandler((error: Error & { statusCode?: number; issues?: { path: PropertyKey[]; message: string }[] }, request, reply) => {
    if (error.name === 'ZodError') {
      return reply.code(400).send({
        error: 'invalid',
        details: error.issues?.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    if (error instanceof AppError) {
      const status = { not_found: 404, conflict: 409, invalid: 400 }[error.code];
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'bad_request' });
    }
    // Route pattern only: never the URL, headers or body.
    log('error', `${request.method} ${request.routeOptions.url}: ${error.stack ?? error.message}`);
    return reply.code(500).send({ error: 'internal' });
  });

  app.get('/api/v1/health', async () => ({ ok: true }));

  app.get<{ Querystring: { nonce?: string } }>('/api/v1/identity', async (request) => {
    const nonce = request.query.nonce;
    if (typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
      throw new AppError('invalid', 'nonce must be 16 to 128 safe characters');
    }
    return { signature: sign(options.instanceSecret, nonce) };
  });

  app.get('/api/v1/status', async (request) => {
    let ports: { apiPort: number | null; mcpPort: number | null } = { apiPort: null, mcpPort: null };
    try {
      // Only the two ports are read. The instance secret never leaves this function.
      const runtime = JSON.parse(readFileSync(join(options.dataDir, 'runtime.json'), 'utf8')) as
        { port?: unknown; mcpPort?: unknown };
      ports = {
        apiPort: typeof runtime.port === 'number' ? runtime.port : null,
        mcpPort: typeof runtime.mcpPort === 'number' ? runtime.mcpPort : null,
      };
    } catch {
      // A missing runtime file only affects the displayed ports.
    }
    return {
      version: VERSION,
      pid: process.pid,
      node: process.version,
      execPath: process.execPath,
      uptimeSeconds: Math.round(process.uptime()),
      apiPort: ports.apiPort ?? request.socket.localPort ?? null,
      mcpPort: ports.mcpPort,
      dataDir: options.dataDir,
      database: databaseInfo(db),
    };
  });

  type Id = { Params: { id: string } };
  app.get('/api/v1/projects', async () => projects.list());
  app.post('/api/v1/projects', async (request, reply) => reply.code(201).send(projects.create(request.body)));
  app.get<Id>('/api/v1/projects/:id', async (request) => projects.get(request.params.id));
  app.patch<Id>('/api/v1/projects/:id', async (request) => projects.update(request.params.id, request.body));
  app.delete<Id & { Querystring: { confirm?: string } }>('/api/v1/projects/:id', async (request, reply) => {
    if (request.query.confirm !== 'true') throw new AppError('invalid', 'Add ?confirm=true to delete');
    projects.delete(request.params.id);
    return reply.code(204).send();
  });
  app.get<Id>('/api/v1/projects/:id/memories', async (request) => memories.list(request.params.id, request.query));
  app.post<Id>('/api/v1/projects/:id/memories', async (request, reply) => {
    const memory = memories.saveManual(request.params.id, request.body);
    embeddings?.syncMemory(memory.id);
    return reply.code(201).send(memory);
  });
  app.get<Id>('/api/v1/memories/:id', async (request) => memories.get(request.params.id));
  app.patch<Id>('/api/v1/memories/:id', async (request) => {
    const memory = memories.update(request.params.id, request.body);
    embeddings?.syncMemory(memory.id);
    return memory;
  });
  app.post<Id>('/api/v1/memories/:id/supersede', async (request, reply) => {
    const result = memories.supersede(request.params.id, request.body);
    embeddings?.syncMemory(result.replacement.id);
    return reply.code(201).send(result);
  });
  app.delete<Id & { Querystring: { confirm?: string } }>('/api/v1/memories/:id', async (request, reply) => {
    if (request.query.confirm !== 'true') throw new AppError('invalid', 'Add ?confirm=true to delete');
    embeddings?.removeMemory(request.params.id);
    memories.delete(request.params.id);
    return reply.code(204).send();
  });

  const search = createSearch(memories, embeddings);
  const checkpoints = new CheckpointService(db, projects);
  const handovers = new HandoverService(db, checkpoints, projects, memories, tasks, decisions);
  const resume = new ResumeService(checkpoints, handovers, projects, memories, tasks, decisions,
    async (projectId, input) => (await search(projectId, input)) as ResumeSearchResult);
  app.get<Id>('/api/v1/projects/:id/search', async (request) => search(request.params.id, request.query));
  app.get('/api/v1/search', async (request) => search(null, request.query));

  app.get('/api/v1/embeddings/status', async () =>
    (embeddings ? embeddings.status() : { enabled: false, index: null, indexes: [] }));
  app.post('/api/v1/embeddings/retry', async () => ({
    enabled: embeddings !== undefined, requeued: embeddings?.retryFailed() ?? 0,
  }));
  app.post('/api/v1/embeddings/reindex', async () => {
    if (!embeddings) return { enabled: false, queued: false, reason: 'embeddings_disabled' };
    const result = await embeddings.reindex();
    return { enabled: true, queued: true, ...result };
  });

  app.get<Id>('/api/v1/projects/:id/tasks', async (request) => tasks.list(request.params.id, request.query));
  app.post<Id>('/api/v1/projects/:id/tasks', async (request, reply) =>
    reply.code(201).send(tasks.create(request.params.id, request.body)));
  app.get<Id>('/api/v1/tasks/:id', async (request) => tasks.get(request.params.id));
  app.patch<Id>('/api/v1/tasks/:id', async (request) => tasks.update(request.params.id, request.body));
  app.delete<Id & { Querystring: { confirm?: string } }>('/api/v1/tasks/:id', async (request, reply) => {
    if (request.query.confirm !== 'true') throw new AppError('invalid', 'Add ?confirm=true to delete');
    tasks.delete(request.params.id);
    return reply.code(204).send();
  });

  app.get<Id>('/api/v1/projects/:id/decisions', async (request) => decisions.list(request.params.id, request.query));
  app.post<Id>('/api/v1/projects/:id/decisions', async (request, reply) =>
    reply.code(201).send(decisions.create(request.params.id, request.body)));
  app.get<Id>('/api/v1/decisions/:id', async (request) => decisions.get(request.params.id));
  app.patch<Id>('/api/v1/decisions/:id', async (request) => decisions.update(request.params.id, request.body));
  app.post<Id>('/api/v1/decisions/:id/supersede', async (request, reply) =>
    reply.code(201).send(decisions.supersede(request.params.id, request.body)));
  app.get<Id>('/api/v1/decisions/:id/history', async (request) => decisions.history(request.params.id));
  app.delete<Id & { Querystring: { confirm?: string } }>('/api/v1/decisions/:id', async (request, reply) => {
    if (request.query.confirm !== 'true') throw new AppError('invalid', 'Add ?confirm=true to delete');
    decisions.delete(request.params.id);
    return reply.code(204).send();
  });

  app.post<Id>('/api/v1/projects/:id/checkpoints', async (request, reply) =>
    reply.code(201).send(checkpoints.create(request.params.id, request.body, OWNER)));
  app.get<Id>('/api/v1/projects/:id/checkpoints', async (request) => checkpoints.list(request.params.id, request.query));
  app.get<Id>('/api/v1/projects/:id/checkpoints/latest', async (request) => {
    const checkpoint = checkpoints.latest(request.params.id);
    if (!checkpoint) throw new AppError('not_found', 'This project has no active checkpoint');
    return checkpoint;
  });
  app.get<Id>('/api/v1/checkpoints/:id', async (request) => checkpoints.get(request.params.id));
  app.patch<Id>('/api/v1/checkpoints/:id', async (request) => checkpoints.update(request.params.id, request.body));
  app.post<Id>('/api/v1/checkpoints/:id/supersede', async (request, reply) =>
    reply.code(201).send(checkpoints.supersede(request.params.id, request.body, OWNER)));
  app.post<Id>('/api/v1/checkpoints/:id/restore', async (request) => checkpoints.restore(request.params.id));
  app.get<Id & { Querystring: { with?: string } }>('/api/v1/checkpoints/:id/compare', async (request) => {
    if (!request.query.with) throw new AppError('invalid', 'Add ?with=<checkpoint id>');
    return checkpoints.compare(request.params.id, request.query.with);
  });
  app.post<Id>('/api/v1/projects/:id/handovers', async (request, reply) =>
    reply.code(201).send(handovers.create(request.params.id, request.body, OWNER)));
  app.get<Id>('/api/v1/projects/:id/handovers/latest', async (request) => {
    const handover = handovers.latest(request.params.id);
    if (!handover) throw new AppError('not_found', 'This project has no handover yet');
    return handover;
  });
  app.get<Id>('/api/v1/handovers/:id', async (request) => handovers.get(request.params.id));
  app.get<Id & { Querystring: { limit?: string; offset?: string } }>(
    '/api/v1/projects/:id/handovers', async (request) => handovers.list(request.params.id, request.query));
  app.get<Id & { Querystring: { q?: string; mode?: string; memoryLimit?: string; taskLimit?: string } }>(
    '/api/v1/projects/:id/resume', async (request) => resume.build(request.params.id, request.query));
  app.post<Id>('/api/v1/memories/:id/confirm', async (request) =>
    memories.setConfirmed(request.params.id, request.body ?? {}));

  /** Read-only rows for the dashboard. No business rules live here. */
  const activityRows = (limit: number) => (db.prepare(`SELECT e.id, e.agent_id AS agentId,
      a.name AS agentName, e.project_id AS projectId, p.name AS projectName, e.kind, e.name,
      e.duration_ms AS durationMs, e.request_bytes AS requestBytes,
      e.response_bytes AS responseBytes, e.success, e.error, e.created_at AS createdAt
    FROM request_events e JOIN agents a ON a.id = e.agent_id
    LEFT JOIN projects p ON p.id = e.project_id AND p.deleted_at IS NULL
    ORDER BY e.id DESC LIMIT ?`).all(limit) as (Record<string, unknown> & { success: number })[])
    .map((row) => ({ ...row, success: row.success === 1 }));

  app.get<{ Querystring: { limit?: string } }>('/api/v1/activity', async (request) => {
    const limit = Number(request.query.limit ?? 100);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new AppError('invalid', 'limit must be 1 to 500');
    }
    return activityRows(limit);
  });

  app.get('/api/v1/dashboard', async () => {
    const list = projects.list();
    const activeMemories = db.prepare(`SELECT count(*) FROM memories
      WHERE project_id = ? AND deleted_at IS NULL AND status = 'active'`).pluck();
    const pendingTasks = db.prepare(`SELECT count(*) FROM tasks
      WHERE project_id = ? AND deleted_at IS NULL AND status IN ('todo','in_progress','blocked')`).pluck();
    const projectAgents = db.prepare(`SELECT count(DISTINCT ap.agent_id) FROM agent_permissions ap
      JOIN agents a ON a.id = ap.agent_id AND a.revoked_at IS NULL WHERE ap.project_id = ?`).pluck();
    const rows = list.map((project) => ({
      ...project,
      activeMemories: activeMemories.get(project.id) as number,
      pendingTasks: pendingTasks.get(project.id) as number,
      agents: projectAgents.get(project.id) as number,
      latestCheckpoint: checkpoints.latest(project.id),
    }));
    const liveAgents = db.prepare('SELECT count(*) FROM agents WHERE revoked_at IS NULL').pluck().get() as number;
    const activeAgents = db.prepare(`SELECT count(*) FROM agents WHERE revoked_at IS NULL
      AND last_used_at IS NOT NULL AND last_used_at >= ?`).pluck()
      .get(new Date(Date.now() - 30 * 86_400_000).toISOString()) as number;
    const recentCheckpoints = db.prepare(`SELECT c.id, c.project_id AS projectId, p.name AS projectName,
        c.title, c.status, c.created_by AS createdBy, c.created_at AS createdAt
      FROM checkpoints c JOIN projects p ON p.id = c.project_id AND p.deleted_at IS NULL
      ORDER BY c.created_at DESC LIMIT 6`).all();
    const recentHandovers = db.prepare(`SELECT h.id, h.project_id AS projectId, p.name AS projectName,
        h.checkpoint_id AS checkpointId, h.status, h.created_by AS createdBy, h.created_at AS createdAt
      FROM handovers h JOIN projects p ON p.id = h.project_id AND p.deleted_at IS NULL
      ORDER BY h.created_at DESC LIMIT 6`).all();
    return {
      generatedAt: new Date().toISOString(),
      totals: {
        projects: list.length,
        activeMemories: rows.reduce((sum, row) => sum + row.activeMemories, 0),
        pendingTasks: rows.reduce((sum, row) => sum + row.pendingTasks, 0),
        liveAgents,
        activeAgents,
      },
      projects: rows,
      recentCheckpoints,
      recentHandovers,
      recentActivity: activityRows(8),
    };
  });

  app.post('/api/v1/agents', async (request, reply) => {
    const created = agents.create(request.body);
    try {
      saveAgentCredential(options.dataDir, created.agent.id, created.token);
    } catch (error) {
      // The token is still returned once. The owner can repair the file with register.
      log('error', `Could not save the credential for agent ${created.agent.id}: ${(error as Error).message}`);
    }
    return reply.code(201).send(created);
  });
  app.get('/api/v1/agents', async () => agents.list());
  app.get<Id>('/api/v1/agents/:id', async (request) => agents.details(request.params.id));
  app.post<Id>('/api/v1/agents/:id/revoke', async (request) => agents.revoke(request.params.id));
  app.get<Id & { Querystring: { limit?: string } }>('/api/v1/agents/:id/requests', async (request) => {
    const limit = Number(request.query.limit ?? 100);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new AppError('invalid', 'limit must be 1 to 500');
    }
    return agents.requests(request.params.id, limit);
  });
  app.get<Id>('/api/v1/agents/:id/connections', async (request) => agents.connections(request.params.id));
  type PermissionParams = { Params: { id: string; projectId: string } };
  app.put<PermissionParams>('/api/v1/agents/:id/permissions/:projectId', async (request) => ({
    projectId: request.params.projectId,
    permission: agents.setPermission(request.params.id, request.params.projectId, request.body),
  }));
  app.delete<PermissionParams>('/api/v1/agents/:id/permissions/:projectId', async (request, reply) => {
    agents.removePermission(request.params.id, request.params.projectId);
    return reply.code(204).send();
  });

  app.post('/api/v1/admin/shutdown', async (_request, reply) => {
    reply.raw.once('finish', options.onShutdownRequest);
    return reply.code(202).send({ stopping: true });
  });

  return app;
}
