import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startBackend } from '../apps/backend/src';
import { closeDatabase, databaseInfo, migrations, openDatabase } from '../packages/database/src';

let dir: string;
const running: { stop: (reason: string) => Promise<void> }[] = [];
const clients: Client[] = [];

beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'am p4 '))));
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const backend of running.splice(0)) await backend.stop('test end');
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function start() {
  const backend = await startBackend({ dataDir: dir, port: 0, embeddings: false });
  running.push(backend);
  return backend;
}

function call(port: number, path: string, o: {
  method?: string; token?: string; body?: unknown; headers?: Record<string, string>;
} = {}) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
    const req = request({
      host: '127.0.0.1', port, path, method: o.method ?? 'GET', agent: false,
      headers: {
        ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
        ...(payload ? { 'content-type': 'application/json' } : {}),
        ...o.headers,
      },
    }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        const isJson = String(res.headers['content-type'] ?? '').includes('application/json');
        resolve({ status: res.statusCode!, body: isJson && text ? JSON.parse(text) : text || null });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function connect(mcpPort: number, token: string, mode: 'legacy' | 'auto' = 'legacy') {
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpPort}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'phase4-test', version: '1.0.0' }, {
    versionNegotiation: { mode },
  });
  await client.connect(transport);
  clients.push(client);
  return client;
}

const json = (result: { content: { type: string; text?: string }[]; isError?: boolean }) => {
  const part = result.content[0];
  if (part?.type !== 'text' || part.text === undefined) throw new Error('no text content');
  let value: any = part.text;
  try { value = JSON.parse(part.text); } catch { /* an error message, not JSON */ }
  return { value, isError: result.isError === true, text: part.text };
};

describe('agent tokens', () => {
  it('refuses calls without an agent token and keeps the two token types apart', async () => {
    const backend = await start();
    const project = await call(backend.port, '/api/v1/projects', {
      method: 'POST', token: backend.adminToken, body: { name: 'Tokens' },
    });
    const created = await call(backend.port, '/api/v1/agents', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Reader', permissions: [{ projectId: project.body.id, permission: 'read' }] },
    });
    expect(created.status).toBe(201);
    expect(created.body.token).toMatch(/^am_agent_[A-Za-z0-9_-]{12}_[A-Za-z0-9_-]{43}$/);
    expect(created.body.agent.tokenPrefix).toHaveLength(12);
    expect(JSON.stringify(created.body.agent)).not.toContain('tokenHash');

    const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } };
    const mcpHeaders = { accept: 'application/json, text/event-stream' };
    expect((await call(backend.mcpPort, '/mcp', { method: 'POST', body: initialize, headers: mcpHeaders })).status).toBe(401);
    expect((await call(backend.mcpPort, '/mcp', {
      method: 'POST', token: backend.adminToken, body: initialize, headers: mcpHeaders,
    })).status).toBe(401);
    expect((await call(backend.mcpPort, '/mcp', {
      method: 'POST', token: created.body.token, body: initialize, headers: mcpHeaders,
    })).status).toBe(200);

    expect((await call(backend.port, '/api/v1/projects', { token: created.body.token })).status).toBe(401);
    expect((await call(backend.port, '/api/v1/agents', { token: backend.adminToken })).body[0])
      .toMatchObject({ name: 'Reader' });
    expect(JSON.stringify((await call(backend.port, '/api/v1/agents', { token: backend.adminToken })).body))
      .not.toContain(created.body.token);
  });

  it('rejects a revoked token on the next request', async () => {
    const backend = await start();
    const project = await call(backend.port, '/api/v1/projects', {
      method: 'POST', token: backend.adminToken, body: { name: 'Revoke' },
    });
    const created = await call(backend.port, '/api/v1/agents', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Temp', permissions: [{ projectId: project.body.id, permission: 'write' }] },
    });
    const client = await connect(backend.mcpPort, created.body.token);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);

    const revoked = await call(backend.port, `/api/v1/agents/${created.body.agent.id}/revoke`, {
      method: 'POST', token: backend.adminToken,
    });
    expect(revoked.body.revokedAt).toBeTruthy();
    await expect(client.callTool({ name: 'list_projects', arguments: {} })).rejects.toThrow();
  });
});

describe('MCP tools', () => {
  it('lets one agent save knowledge and another agent find it', async () => {
    const backend = await start();
    const project = await call(backend.port, '/api/v1/projects', {
      method: 'POST', token: backend.adminToken, body: { name: 'Handover' },
    });
    const writer = await call(backend.port, '/api/v1/agents', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Writer', permissions: [{ projectId: project.body.id, permission: 'write' }] },
    });
    const reader = await call(backend.port, '/api/v1/agents', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Reader', permissions: [{ projectId: project.body.id, permission: 'read' }] },
    });

    const writeClient = await connect(backend.mcpPort, writer.body.token);
    const tools = (await writeClient.listTools()).tools.map((tool) => tool.name);
    expect(tools).toEqual(expect.arrayContaining([
      'list_projects', 'save_memory', 'search_memories', 'create_task', 'save_decision',
    ]));

    const saved = json(await writeClient.callTool({
      name: 'save_memory',
      arguments: { projectId: project.body.id, category: 'discovery', content: 'The database uses SQLite with WAL mode.' },
    }));
    expect(saved.isError).toBe(false);
    expect(saved.value).toMatchObject({
      projectId: project.body.id, sourceType: 'agent_observation', sourceAgent: 'Writer', confirmed: false,
    });

    const readClient = await connect(backend.mcpPort, reader.body.token);
    const found = json(await readClient.callTool({
      name: 'search_memories', arguments: { projectId: project.body.id, q: 'SQLite' },
    }));
    expect(found.value.count).toBe(1);
    expect(found.value.results[0]).toMatchObject({ id: saved.value.id, confirmed: false });

    const denied = json(await readClient.callTool({
      name: 'save_memory',
      arguments: { projectId: project.body.id, category: 'discovery', content: 'I should not be able to write.' },
    }));
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('permission_denied');

    const projects = json(await readClient.callTool({ name: 'list_projects', arguments: {} }));
    expect(projects.value).toHaveLength(1);
    expect(projects.value[0]).toMatchObject({ id: project.body.id, permission: 'read' });
  });

  it('hides projects the agent has no permission for', async () => {
    const backend = await start();
    const allowed = await call(backend.port, '/api/v1/projects', {
      method: 'POST', token: backend.adminToken, body: { name: 'Allowed' },
    });
    const hidden = await call(backend.port, '/api/v1/projects', {
      method: 'POST', token: backend.adminToken, body: { name: 'Hidden' },
    });
    const agent = await call(backend.port, '/api/v1/agents', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Scoped', permissions: [{ projectId: allowed.body.id, permission: 'read' }] },
    });
    const client = await connect(backend.mcpPort, agent.body.token);

    const projects = json(await client.callTool({ name: 'list_projects', arguments: {} }));
    expect(projects.value.map((p: { id: string }) => p.id)).toEqual([allowed.body.id]);

    const denied = json(await client.callTool({
      name: 'list_memories', arguments: { projectId: hidden.body.id },
    }));
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('permission_denied');
  });

  it('works with a modern protocol client', async () => {
    const backend = await start();
    const project = await call(backend.port, '/api/v1/projects', {
      method: 'POST', token: backend.adminToken, body: { name: 'Modern' },
    });
    const agent = await call(backend.port, '/api/v1/agents', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Modern agent', permissions: [{ projectId: project.body.id, permission: 'write' }] },
    });
    const client = await connect(backend.mcpPort, agent.body.token, 'auto');
    const saved = json(await client.callTool({
      name: 'save_memory',
      arguments: { projectId: project.body.id, category: 'architecture', content: 'Modern protocol works.' },
    }));
    expect(saved.isError).toBe(false);
    expect((await client.listResources()).resources.map((r) => r.uri)).toContain('agentmemory://projects');
  });
});

describe('MCP resources and prompts', () => {
  it('reads project resources and the start_work prompt', async () => {
    const backend = await start();
    const project = await call(backend.port, '/api/v1/projects', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Resources', description: 'Resource test project' },
    });
    const memory = await call(backend.port, `/api/v1/projects/${project.body.id}/memories`, {
      method: 'POST', token: backend.adminToken,
      body: { category: 'discovery', content: 'A manual memory for the resource.' },
    });
    const agent = await call(backend.port, '/api/v1/agents', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Resource reader', permissions: [{ projectId: project.body.id, permission: 'read' }] },
    });
    const client = await connect(backend.mcpPort, agent.body.token);

    const list = await client.readResource({ uri: 'agentmemory://projects' });
    expect(JSON.parse((list.contents[0] as { text: string }).text)).toHaveLength(1);

    const summary = await client.readResource({ uri: `agentmemory://projects/${project.body.id}` });
    const summaryValue = JSON.parse((summary.contents[0] as { text: string }).text);
    expect(summaryValue.project.id).toBe(project.body.id);
    expect(summaryValue.recentMemories[0].id).toBe(memory.body.id);

    const one = await client.readResource({
      uri: `agentmemory://projects/${project.body.id}/memories/${memory.body.id}`,
    });
    expect(JSON.parse((one.contents[0] as { text: string }).text)).toMatchObject({
      id: memory.body.id, confirmed: true,
    });

    const prompt = await client.getPrompt({
      name: 'start_work', arguments: { projectId: project.body.id },
    });
    const message = prompt.messages[0];
    expect(message?.role).toBe('user');
    expect((message?.content as { text: string }).text).toContain('Resources');
    expect((message?.content as { text: string }).text).toContain('confirmed=false');
  });
});

describe('MCP packages', () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = `${dir}/${name}`;
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

  it('uses the v2 packages and never the banned v1 package', () => {
    const banned = `@modelcontextprotocol/${'sdk'}`;
    const files = ['packages', 'apps', 'tests'].flatMap(walk)
      .filter((file) => file.endsWith('.ts') || file.endsWith('package.json'));
    for (const file of files) expect(readFileSync(file, 'utf8')).not.toContain(banned);

    const pkg = JSON.parse(readFileSync('packages/mcp/package.json', 'utf8'));
    expect(pkg.dependencies).toMatchObject({
      '@modelcontextprotocol/server': '2.5.0',
      '@modelcontextprotocol/node': '2.1.2',
      '@modelcontextprotocol/fastify': '2.0.1',
    });
    expect(pkg.devDependencies['@modelcontextprotocol/client']).toBe('2.5.0');
  });
});

describe('migration 4', () => {
  it('upgrades a version 3 database and keeps old memories confirmed', () => {
    const file = join(dir, 'v3.db');
    const now = new Date().toISOString();
    const old = openDatabase(file, migrations.slice(0, 3));
    old.prepare(`INSERT INTO projects (id, name, description, folder_path, tech_stack, created_at, updated_at)
      VALUES ('p1', 'Old', '', NULL, '[]', ?, ?)`).run(now, now);
    old.prepare(`INSERT INTO memories (id, project_id, category, content, importance, source_type,
      source_ref, status, created_at, updated_at)
      VALUES ('m1', 'p1', 'discovery', 'old words', 3, 'manual_entry', NULL, 'active', ?, ?)`)
      .run(now, now);
    closeDatabase(old);

    const upgraded = openDatabase(file);
    expect(databaseInfo(upgraded).schemaVersion).toBe(migrations.length);
    expect(upgraded.prepare('SELECT confirmed FROM memories WHERE id = ?').pluck().get('m1')).toBe(1);
    closeDatabase(upgraded);
  });
});

describe('MCP traffic log', () => {
  it('records tools, connections and sizes but never the token', async () => {
    const backend = await start();
    const project = await call(backend.port, '/api/v1/projects', {
      method: 'POST', token: backend.adminToken, body: { name: 'Traffic' },
    });
    const agent = await call(backend.port, '/api/v1/agents', {
      method: 'POST', token: backend.adminToken,
      body: { name: 'Traffic agent', permissions: [{ projectId: project.body.id, permission: 'write' }] },
    });
    const client = await connect(backend.mcpPort, agent.body.token);
    await client.callTool({
      name: 'save_memory',
      arguments: { projectId: project.body.id, category: 'discovery', content: 'Traffic is logged.' },
    });
    await client.callTool({ name: 'list_projects', arguments: {} });

    const events = await call(backend.port, `/api/v1/agents/${agent.body.agent.id}/requests`, {
      token: backend.adminToken,
    });
    expect(events.body.map((event: { name: string }) => event.name))
      .toEqual(expect.arrayContaining(['save_memory', 'list_projects']));
    expect(events.body.find((event: { name: string }) => event.name === 'save_memory')).toMatchObject({
      kind: 'tool', projectId: project.body.id, success: true,
    });
    expect(JSON.stringify(events.body)).not.toContain(agent.body.token);

    const connections = await call(backend.port, `/api/v1/agents/${agent.body.agent.id}/connections`, {
      token: backend.adminToken,
    });
    expect(connections.body[0]).toMatchObject({ clientName: 'phase4-test', disconnectedAt: null });

    const log = readFileSync(join(dir, 'backend.log'), 'utf8');
    expect(log).not.toContain(agent.body.token);
    expect(log).not.toContain(backend.adminToken);
  });
});
