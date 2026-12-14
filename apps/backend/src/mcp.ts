import Fastify, { type FastifyInstance } from 'fastify';
import { createMcpHandler, type AuthInfo } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { buildMcpServer, type McpAgentContext } from '@agentmemory/mcp';
import {
  AgentService, CheckpointService, DecisionService, HandoverService, MemoryService,
  ProjectService, ResumeService, TaskService, type ResumeSearchResult,
} from '@agentmemory/core';
import type { Db } from '@agentmemory/database';
import { redact } from '@agentmemory/shared';
import type { Log } from './files';
import type { SearchFn } from './search';
import { VERSION } from './server';

export interface McpAppOptions {
  db: Db;
  agents: AgentService;
  search: SearchFn;
  log: Log;
  syncMemory?: (memoryId: string) => void;
}

type Rpc = {
  method?: string;
  params?: { clientInfo?: { name?: string; version?: string } };
};

const firstMessage = (body: unknown): Rpc | undefined => {
  const list = Array.isArray(body) ? body : [body];
  return list.find((item): item is Rpc => !!item && typeof item === 'object' && 'method' in item);
};

/**
 * The MCP endpoint on its own port. It accepts agent tokens only: the admin
 * token does not work here, and an agent token does not work on the admin API.
 */
export function buildMcpApp(options: McpAppOptions): FastifyInstance {
  const { db, agents, search, log, syncMemory } = options;
  const projects = new ProjectService(db);
  const memories = new MemoryService(db, projects);
  const tasks = new TaskService(db, projects);
  const decisions = new DecisionService(db, projects);
  const checkpoints = new CheckpointService(db, projects);
  const handovers = new HandoverService(db, checkpoints, projects, memories, tasks, decisions);
  const resume = new ResumeService(checkpoints, handovers, projects, memories, tasks, decisions,
    async (projectId, input) => (await search(projectId, input)) as ResumeSearchResult);

  const contextFor = (agentId: string): McpAgentContext => {
    const agent = agents.get(agentId);
    return {
      agent: { id: agent.id, name: agent.name },
      canRead: (projectId) => agents.canRead(agent.id, projectId),
      canWrite: (projectId) => agents.canWrite(agent.id, projectId),
      projects, memories, tasks, decisions, checkpoints, handovers,
      resume: (projectId, input) => resume.build(projectId, input),
      search: (projectId, input) => search(projectId, input),
      syncMemory,
      event: (event) => {
        try {
          agents.logRequest({ ...event, agentId: agent.id, error: event.error && redact(event.error) });
        } catch (error) {
          log('error', `Could not record a request event: ${(error as Error).message}`);
        }
      },
      log,
    };
  };

  const handler = createMcpHandler((ctx) => {
    const agentId = ctx.authInfo?.clientId;
    if (!agentId) throw new Error('MCP request has no agent identity');
    return buildMcpServer(contextFor(agentId), VERSION);
  }, { onerror: (error) => log('error', `MCP: ${redact(error.message)}`) });

  const nodeHandler = toNodeHandler(handler, {
    onerror: (error) => log('error', `MCP adapter: ${redact(error.message)}`),
  });

  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024, forceCloseConnections: 'idle' });

  app.addHook('onRequest', async (request, reply) => {
    // The same DNS-rebinding and Origin rules as the admin API.
    const port = request.socket.localPort;
    const host = request.headers.host;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      return reply.code(403).send({ error: 'forbidden_host' });
    }
    if (request.headers.origin !== undefined) return reply.code(403).send({ error: 'forbidden_origin' });
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    const agent = token ? agents.authenticate(token) : null;
    if (!agent) return reply.code(401).send({ error: 'unauthorized' });
    // toNodeHandler passes this to the MCP handler as authInfo.
    (request.raw as typeof request.raw & { auth?: AuthInfo }).auth = {
      token, clientId: agent.id, scopes: [],
    };
  });

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    handler: async (request, reply) => {
      const agentId = (request.raw as typeof request.raw & { auth?: AuthInfo }).auth?.clientId;
      if (!agentId) return reply.code(401).send({ error: 'unauthorized' });
      const message = firstMessage(request.body);
      if (message?.method === 'initialize') {
        agents.connect(agentId, {
          clientName: message.params?.clientInfo?.name ?? null,
          clientVersion: message.params?.clientInfo?.version ?? null,
          protocolEra: 'legacy',
        });
      } else {
        agents.touchConnection(agentId);
      }
      reply.hijack();
      try {
        await nodeHandler(request.raw, reply.raw, request.body);
      } catch (error) {
        log('error', `MCP request failed: ${redact((error as Error).message)}`);
        if (!reply.raw.headersSent) {
          reply.raw.statusCode = 500;
          reply.raw.setHeader('content-type', 'application/json');
          reply.raw.end(JSON.stringify({ error: 'internal' }));
        }
      }
    },
  });

  app.addHook('onClose', async () => {
    await handler.close();
  });

  return app;
}
