import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request, type Server as HttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startBackend } from '../apps/backend/src';
import { AGENT_TOKEN_PATTERN, credentialFile } from '../packages/credentials/src';

const ROOT = join(import.meta.dirname, '..');
const BRIDGE = join(ROOT, 'dist', 'js', 'bridge.cjs');

type Backend = Awaited<ReturnType<typeof startBackend>>;

let dir: string;
let backend: Backend | null = null;
const clients: { client: Client; stderr: () => string; agentId: string }[] = [];
const children: ChildProcess[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'am p6 '));
  backend = null;
});

afterEach(async () => {
  for (const item of clients.splice(0)) await item.client.close().catch(() => {});
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  if (backend) await backend.stop('test end').catch(() => {});
  await shutdownDataDir(dir);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function start(embeddings = false): Promise<Backend> {
  backend = await startBackend({ dataDir: dir, port: 0, mcpPort: 0, embeddings });
  return backend;
}

function call(port: number, path: string, o: { method?: string; token?: string; body?: unknown } = {}) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
    const req = request({
      host: '127.0.0.1', port, path, method: o.method ?? 'GET', agent: false,
      headers: {
        ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
        ...(payload ? { 'content-type': 'application/json' } : {}),
      },
    }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function project(b: Backend, name: string) {
  return (await call(b.port, '/api/v1/projects', {
    method: 'POST', token: b.adminToken, body: { name },
  })).body as { id: string; name: string };
}

async function agent(b: Backend, name: string, projectId: string, permission: 'read' | 'write') {
  return (await call(b.port, '/api/v1/agents', {
    method: 'POST', token: b.adminToken,
    body: { name, permissions: [{ projectId, permission }] },
  })).body as { agent: { id: string }; token: string };
}

const bridgeEnv = (data: string, extra: Record<string, string> = {}) => ({
  ...process.env,
  AGENTMEMORY_DATA_DIR: data,
  AGENTMEMORY_EMBEDDINGS: 'off',
  ...extra,
});

async function connectBridge(data: string, agentId: string, extra: Record<string, string> = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BRIDGE, '--agent', agentId],
    env: bridgeEnv(data, extra),
    stderr: 'pipe',
  });
  const chunks: string[] = [];
  transport.stderr?.on('data', (chunk) => chunks.push(String(chunk)));
  const client = new Client({ name: 'phase6-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(transport);
  clients.push({ client, stderr: () => chunks.join(''), agentId });
  return client;
}

const json = (result: { content: { type: string; text?: string }[]; isError?: boolean }) => {
  const part = result.content[0];
  if (part?.type !== 'text' || part.text === undefined) throw new Error('no text content');
  let value: any = part.text;
  try {
    value = JSON.parse(part.text);
  } catch { /* error text */ }
  return { value, isError: result.isError === true, text: part.text };
};

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn: () => Promise<boolean> | boolean, timeout = 15_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error('timed out');
}

async function readRuntime(data: string): Promise<{ pid: number; port: number; mcpPort: number }> {
  return JSON.parse(readFileSync(join(data, 'runtime.json'), 'utf8'));
}

async function shutdownDataDir(data: string): Promise<void> {
  try {
    const runtime = await readRuntime(data);
    const token = readFileSync(join(data, 'admin-token'), 'utf8').trim();
    await call(runtime.port, '/api/v1/admin/shutdown', { method: 'POST', token });
    // The backend removes runtime.json only after it closed the database.
    await waitFor(() => !existsSync(join(data, 'runtime.json')), 5_000);
    await sleep(200);
  } catch {
    // No backend was started in this directory.
  }
}

function spawnBridge(data: string, args: string[], extra: Record<string, string> = {}) {
  const child = spawn(process.execPath, [BRIDGE, ...args], {
    env: bridgeEnv(data, extra),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push(child);
  let stdout = '';
  let stderr = '';
  child.stdout!.on('data', (chunk) => (stdout += chunk));
  child.stderr!.on('data', (chunk) => (stderr += chunk));
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  return { child, stdout: () => stdout, stderr: () => stderr, exited };
}

function lineReader(stream: NodeJS.ReadableStream) {
  const lines: string[] = [];
  let buffer = '';
  const waiters: { count: number; resolve: () => void }[] = [];
  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    let index: number;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) lines.push(line);
    }
    for (const waiter of [...waiters]) {
      if (lines.length >= waiter.count) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  });
  return {
    lines,
    async waitForCount(count: number, timeout = 15_000) {
      if (lines.length >= count) return;
      await new Promise<void>((resolve, reject) => {
        const waiter = { count, resolve };
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          reject(new Error(`timed out waiting for ${count} lines, got ${lines.length}`));
        }, timeout);
        waiters.push({ count, resolve: () => { clearTimeout(timer); resolve(); } });
      });
    },
  };
}

const checkpointArgs = (projectId: string, over: Record<string, unknown> = {}) => ({
  projectId,
  title: 'Bridge handover',
  summary: 'The bridge test project is in a known state and ready for another agent.',
  objective: 'Finish the bridge integration',
  completedWork: ['The bridge forwards MCP requests'],
  pendingWork: ['Test the real clients'],
  blockers: [],
  knownBugs: [],
  assumptions: ['The backend stays independent'],
  avoidChanges: ['Do not change the database schema'],
  changedFiles: [{ path: 'apps/bridge/src/main.ts', change: 'created' }],
  tests: [{ name: 'npm test', result: 'passed', notes: 'phase 6' }],
  gitRef: 'main@abc1234',
  nextAction: 'Run the cross-agent check',
  ...over,
});

describe('STDIO protocol', () => {
  it('serves tools, resources and prompts, and never leaks secrets to stderr', async () => {
    const b = await start();
    const p = await project(b, 'Bridge');
    const writer = await agent(b, 'Writer', p.id, 'write');
    expect(readFileSync(credentialFile(dir, writer.agent.id), 'utf8')).toContain(writer.token);

    const client = await connectBridge(dir, writer.agent.id);
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    expect(tools).toEqual(expect.arrayContaining([
      'list_projects', 'save_memory', 'create_task', 'resume_project',
      'create_checkpoint', 'create_handover', 'get_handover',
    ]));

    const saved = json(await client.callTool({
      name: 'save_memory',
      arguments: { projectId: p.id, category: 'discovery', content: 'The bridge speaks MCP over stdio.' },
    }));
    expect(saved.isError).toBe(false);
    expect(saved.value.id).toBeTruthy();

    const resources = (await client.listResources()).resources.map((resource) => resource.uri);
    expect(resources).toContain('agentmemory://projects');
    const templates = (await client.listResourceTemplates()).resourceTemplates.map((template) => template.uriTemplate);
    expect(templates).toEqual(expect.arrayContaining([
      'agentmemory://projects/{projectId}',
      'agentmemory://projects/{projectId}/checkpoints',
      'agentmemory://projects/{projectId}/handover/latest',
    ]));
    const read = await client.readResource({ uri: `agentmemory://projects/${p.id}` });
    expect(JSON.parse((read.contents[0] as { text: string }).text).project.id).toBe(p.id);

    const prompts = (await client.listPrompts()).prompts.map((prompt) => prompt.name);
    expect(prompts).toEqual(expect.arrayContaining(['start_work', 'resume_project', 'create_checkpoint']));
    const prompt = await client.getPrompt({ name: 'start_work', arguments: { projectId: p.id } });
    expect((prompt.messages[0]?.content as { text: string }).text).toContain('AgentMemory');

    const stderr = clients[0]!.stderr();
    expect(stderr).not.toContain(writer.token);
    expect(stderr).not.toContain(b.adminToken);
    expect(stderr).not.toContain(JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')).instanceSecret);
  });

  it('answers malformed input, keeps stdout pure and exits when stdin closes', async () => {
    const b = await start();
    const p = await project(b, 'Pure');
    const writer = await agent(b, 'Pure writer', p.id, 'write');
    const bridge = spawnBridge(dir, ['--agent', writer.agent.id]);
    const reader = lineReader(bridge.child.stdout!);

    bridge.child.stdin!.write(`${JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'purity-test', version: '1.0.0' },
      },
    })}\n`);
    bridge.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    bridge.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
    await reader.waitForCount(2);

    // Malformed input must not corrupt stdout: it gets a parse error or is dropped.
    bridge.child.stdin!.write('{ this is not json\n');
    await sleep(500);

    for (const line of reader.lines) {
      const message = JSON.parse(line); // every stdout line is one JSON-RPC message
      expect(message.jsonrpc).toBe('2.0');
    }
    const parseError = reader.lines.map((line) => JSON.parse(line)).find((message) => message.error);
    if (parseError) expect(parseError.error.code).toBe(-32700);
    const list = reader.lines.map((line) => JSON.parse(line)).find((message) => message.id === 2);
    expect(list.result.tools.length).toBeGreaterThan(10);

    bridge.child.stdin!.end();
    await expect(bridge.exited).resolves.toBe(0);
    expect(bridge.stdout()).not.toContain(writer.token);
    expect(bridge.stderr()).not.toContain(writer.token);
    expect(bridge.stderr()).not.toContain(b.adminToken);
  }, 30_000);
});

describe('agent credentials', () => {
  it('stores one user-only file per agent and gives the token only once', async () => {
    const b = await start();
    const p = await project(b, 'Credentials');
    const created = await agent(b, 'Credential agent', p.id, 'read');
    const file = credentialFile(dir, created.agent.id);
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    expect(parsed).toMatchObject({ agentId: created.agent.id, token: created.token });
    expect(AGENT_TOKEN_PATTERN.test(parsed.token)).toBe(true);
    const list = JSON.stringify((await call(b.port, '/api/v1/agents', { token: b.adminToken })).body);
    expect(list).not.toContain(created.token);

    if (process.platform === 'win32') {
      // Validate the ACL with the same tool that set it.
      const { execFileSync } = await import('node:child_process');
      const acl = execFileSync('icacls', [file], { windowsHide: true }).toString();
      expect(acl).toMatch(/\(F\)/);
      expect(acl).not.toMatch(/BUILTIN\\Users|Everyone/i);
    }
  });

  it('registers a token from stdin without printing it', async () => {
    const agentId = 'register_agent_1';
    const token = `am_agent_${'c'.repeat(12)}_${'d'.repeat(43)}`;
    const bridge = spawnBridge(dir, ['register', '--agent', agentId]);
    bridge.child.stdin!.end(`${token}\n`);
    await expect(bridge.exited).resolves.toBe(0);
    expect(readFileSync(credentialFile(dir, agentId), 'utf8')).toContain(token);
    expect(bridge.stdout()).toBe('');
    expect(bridge.stderr()).not.toContain(token);
  });

  it('refuses a missing, damaged, unknown or admin credential before contacting MCP', async () => {
    const b = await start();
    const p = await project(b, 'Refusals');
    const writer = await agent(b, 'Refusal writer', p.id, 'write');

    const missing = spawnBridge(dir, ['--agent', 'unknown_agent_1234']);
    await expect(missing.exited).resolves.toBe(1);
    expect(missing.stderr()).toContain('No credential is stored');
    expect(missing.stdout()).toBe('');

    const badId = spawnBridge(dir, ['--agent', '../escape']);
    await expect(badId.exited).resolves.toBe(2);
    expect(badId.stderr()).toContain('agent id is not valid');

    const damagedAgent = 'damaged_agent_1';
    mkdirSync(join(dir, 'credentials'), { recursive: true });
    writeFileSync(credentialFile(dir, damagedAgent), '{ not json');
    const damaged = spawnBridge(dir, ['--agent', damagedAgent]);
    await expect(damaged.exited).resolves.toBe(1);
    expect(damaged.stderr()).toContain('damaged');

    // The admin token must never pass as an agent token.
    writeFileSync(credentialFile(dir, writer.agent.id), JSON.stringify({
      agentId: writer.agent.id, token: b.adminToken, createdAt: new Date().toISOString(),
    }));
    const adminAsAgent = spawnBridge(dir, ['--agent', writer.agent.id]);
    await expect(adminAsAgent.exited).resolves.toBe(1);
    expect(adminAsAgent.stderr()).toMatch(/damaged|rejected the agent credential/);
    expect(adminAsAgent.stderr()).not.toContain(b.adminToken);

    // A revoked agent fails immediately.
    writeFileSync(credentialFile(dir, writer.agent.id), JSON.stringify({
      agentId: writer.agent.id, token: writer.token, createdAt: new Date().toISOString(),
    }));
    await call(b.port, `/api/v1/agents/${writer.agent.id}/revoke`, { method: 'POST', token: b.adminToken });
    const revoked = spawnBridge(dir, ['--agent', writer.agent.id]);
    const revokedCode = await revoked.exited;
    expect(revokedCode, revoked.stderr()).toBe(1);
    expect(revoked.stderr()).toContain('rejected the agent credential');
  });
});

describe('backend lifecycle', () => {
  it('discovers an already running backend and leaves it running when the bridge exits', async () => {
    const b = await start();
    const p = await project(b, 'Discovery');
    const writer = await agent(b, 'Discovery writer', p.id, 'write');
    const client = await connectBridge(dir, writer.agent.id);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await client.close();
    const health = await call(b.port, '/api/v1/health');
    expect(health.body).toEqual({ ok: true });
  });

  it('starts the backend when it is stopped, and two bridges do not start two backends', async () => {
    const p = await freePort();
    const extra = { AGENTMEMORY_PORT: String(p), AGENTMEMORY_MCP_PORT: '0' };
    const setup = spawn(process.execPath, [join(ROOT, 'dist', 'js', 'backend.cjs')], {
      env: bridgeEnv(dir, extra), stdio: 'ignore', windowsHide: true,
    });
    await waitFor(async () => {
      try {
        await readRuntime(dir);
        return true;
      } catch {
        return false;
      }
    });
    const runtime = await readRuntime(dir);
    const token = readFileSync(join(dir, 'admin-token'), 'utf8').trim();
    const created = (await call(runtime.port, '/api/v1/agents', {
      method: 'POST', token, body: { name: 'Auto', permissions: [] },
    })).body as { agent: { id: string } };
    const created2 = (await call(runtime.port, '/api/v1/agents', {
      method: 'POST', token, body: { name: 'Second', permissions: [] },
    })).body as { agent: { id: string } };
    await call(runtime.port, '/api/v1/admin/shutdown', { method: 'POST', token });
    await waitFor(async () => {
      try {
        await fetch(`http://127.0.0.1:${runtime.port}/api/v1/health`, { signal: AbortSignal.timeout(200) });
        return false;
      } catch {
        return true;
      }
    });
    setup.kill();

    // Both bridges start at the same time from a stopped backend.
    const [first, second] = await Promise.all([
      connectBridge(dir, created.agent.id, extra),
      connectBridge(dir, created2.agent.id, extra),
    ]);
    expect((await first.listTools()).tools.length).toBeGreaterThan(0);
    expect((await second.listTools()).tools.length).toBeGreaterThan(0);
    expect(readFileSync(credentialFile(dir, created.agent.id), 'utf8')).toContain('am_agent_');
    const after = await readRuntime(dir);
    await sleep(300);
    expect((await readRuntime(dir)).pid).toBe(after.pid);
  });

  it('rejects a stale runtime file and starts the backend instead', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'runtime.json'), JSON.stringify({
      pid: 999_999, port: await freePort(), mcpPort: await freePort(),
      instanceSecret: 'stale-secret-that-is-long-enough-to-pass', version: '0.1.0',
    }));
    const extra = { AGENTMEMORY_PORT: '0', AGENTMEMORY_MCP_PORT: '0', AGENTMEMORY_BRIDGE_TIMEOUT_MS: '20000' };
    const p = await freePort();
    const setup = spawn(process.execPath, [join(ROOT, 'dist', 'js', 'backend.cjs')], {
      env: bridgeEnv(dir, { ...extra, AGENTMEMORY_PORT: String(p) }), stdio: 'ignore', windowsHide: true,
    });
    await waitFor(async () => {
      try {
        return (await readRuntime(dir)).port === p;
      } catch {
        return false;
      }
    });
    const runtime = await readRuntime(dir);
    const token = readFileSync(join(dir, 'admin-token'), 'utf8').trim();
    const created = (await call(runtime.port, '/api/v1/agents', {
      method: 'POST', token, body: { name: 'Stale', permissions: [] },
    })).body as { agent: { id: string } };
    await call(runtime.port, '/api/v1/admin/shutdown', { method: 'POST', token });
    await waitFor(async () => {
      try {
        await fetch(`http://127.0.0.1:${runtime.port}/api/v1/health`, { signal: AbortSignal.timeout(200) });
        return false;
      } catch {
        return true;
      }
    });
    setup.kill();

    const client = await connectBridge(dir, created.agent.id, extra);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    const started = await readRuntime(dir);
    expect(started.pid).not.toBe(999_999);
    expect(started.mcpPort).toBeGreaterThan(0);
  });

  it('refuses a backend that cannot answer the identity challenge', async () => {
    const b = await start();
    const p = await project(b, 'Identity');
    const writer = await agent(b, 'Identity writer', p.id, 'write');
    const runtime = await readRuntime(dir);
    let authorization: string | undefined;
    const fake: HttpServer = createHttpServer((req, res) => {
      authorization = req.headers.authorization;
      res.setHeader('content-type', 'application/json');
      if (req.url?.startsWith('/api/v1/identity')) {
        res.end(JSON.stringify({ signature: 'f'.repeat(64) }));
      } else {
        res.end(JSON.stringify({ ok: true }));
      }
    });
    const fakePort = await freePort();
    await new Promise<void>((resolve) => fake.listen(fakePort, '127.0.0.1', resolve));
    try {
      writeFileSync(join(dir, 'runtime.json'), JSON.stringify({
        ...runtime, port: fakePort, mcpPort: fakePort,
      }));
      const bridge = spawnBridge(dir, ['--agent', writer.agent.id], {
        AGENTMEMORY_BRIDGE_TIMEOUT_MS: '2000',
      });
      await expect(bridge.exited).resolves.toBe(1);
      expect(bridge.stderr()).toContain('did not become ready');
      expect(authorization).toBeUndefined();
      expect(bridge.stderr()).not.toContain(writer.token);
    } finally {
      await new Promise<void>((resolve) => fake.close(() => resolve()));
    }
  });

  it('reports a port conflict without trying another port', async () => {
    const occupied = createNetServer();
    await new Promise<void>((resolve) => occupied.listen(0, '127.0.0.1', resolve));
    const address = occupied.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    mkdirSync(join(dir, 'credentials'), { recursive: true });
    const agentId = 'port_conflict_1';
    writeFileSync(credentialFile(dir, agentId), JSON.stringify({
      agentId, token: `am_agent_${'a'.repeat(12)}_${'b'.repeat(43)}`, createdAt: new Date().toISOString(),
    }));
    try {
      const bridge = spawnBridge(dir, ['--agent', agentId], {
        AGENTMEMORY_PORT: String(port), AGENTMEMORY_MCP_PORT: '0',
      });
      await expect(bridge.exited).resolves.toBe(1);
      expect(bridge.stderr()).toContain('ports are in use');
    } finally {
      await new Promise<void>((resolve) => occupied.close(() => resolve()));
    }
  });

  it('reports a backend crash while connected and does not restart it', async () => {
    const b = await start();
    const p = await project(b, 'Crash');
    const writer = await agent(b, 'Crash writer', p.id, 'write');
    const client = await connectBridge(dir, writer.agent.id);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await b.stop('crash test');
    backend = null;
    await expect(client.listTools()).rejects.toThrow();
    const bridge = clients[0]!;
    expect(bridge.stderr()).not.toContain(writer.token);
    await client.close();
    expect((await readRuntime(dir).catch(() => null))).toBeNull();
  });
});

describe('cross-agent integration', () => {
  it('carries memory, tasks, a checkpoint and a handover from A to B and across a restart', async () => {
    let b = await start();
    const p = await project(b, 'Handover');
    const other = await project(b, 'Other');
    const a = await agent(b, 'Agent A', p.id, 'write');
    const bw = await agent(b, 'Agent B', p.id, 'write');
    const ro = await agent(b, 'Read only', p.id, 'read');

    const bridgeA = await connectBridge(dir, a.agent.id);
    const saved = json(await bridgeA.callTool({
      name: 'save_memory',
      arguments: { projectId: p.id, category: 'discovery', content: 'Agent A found the retry limit.' },
    }));
    expect(saved.isError).toBe(false);
    const task = json(await bridgeA.callTool({
      name: 'create_task',
      arguments: { projectId: p.id, title: 'Review the bridge', status: 'in_progress' },
    }));
    const checkpoint = json(await bridgeA.callTool({
      name: 'create_checkpoint',
      arguments: checkpointArgs(p.id, { memoryIds: [saved.value.id], taskIds: [task.value.id] }),
    }));
    expect(checkpoint.isError).toBe(false);
    expect(checkpoint.value.createdByAgentId).toBe(a.agent.id);
    const handover = json(await bridgeA.callTool({
      name: 'create_handover', arguments: { projectId: p.id },
    }));
    expect(handover.isError).toBe(false);
    expect(handover.value.document.checkpointId).toBe(checkpoint.value.id);
    await bridgeA.close();

    const bridgeB = await connectBridge(dir, bw.agent.id);
    const resumed = json(await bridgeB.callTool({
      name: 'resume_project', arguments: { projectId: p.id, q: 'retry' },
    }));
    expect(resumed.isError).toBe(false);
    expect(resumed.value.checkpoint.id).toBe(checkpoint.value.id);
    expect(resumed.value.handover.checkpointId).toBe(checkpoint.value.id);
    expect(JSON.stringify(resumed.value.memories)).toContain('retry limit');
    expect(resumed.value.pendingTasks.map((t: { id: string }) => t.id)).toContain(task.value.id);

    const updated = json(await bridgeB.callTool({
      name: 'update_task', arguments: { projectId: p.id, taskId: task.value.id, status: 'done' },
    }));
    expect(updated.value.status).toBe('done');
    const next = json(await bridgeB.callTool({
      name: 'create_checkpoint',
      arguments: checkpointArgs(p.id, {
        title: 'Bridge review done',
        completedWork: ['The bridge forwards MCP requests', 'The review is done'],
        pendingWork: [],
        nextAction: 'Hand over to the next agent',
      }),
    }));
    expect(next.value.parentCheckpointId).toBe(checkpoint.value.id);
    await bridgeB.close();

    const readOnly = await connectBridge(dir, ro.agent.id);
    const denied = json(await readOnly.callTool({
      name: 'save_memory',
      arguments: { projectId: p.id, category: 'discovery', content: 'Not allowed to write.' },
    }));
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('permission_denied');
    const foreign = json(await readOnly.callTool({
      name: 'get_latest_checkpoint', arguments: { projectId: other.id },
    }));
    expect(foreign.isError).toBe(true);
    await readOnly.close();

    for (const entry of clients) {
      expect(entry.stderr()).not.toContain(a.token);
      expect(entry.stderr()).not.toContain(bw.token);
    }

    await b.stop('restart');
    backend = null;
    b = await start();
    const afterRestart = await connectBridge(dir, bw.agent.id);
    const latest = json(await afterRestart.callTool({
      name: 'get_latest_checkpoint', arguments: { projectId: p.id },
    }));
    expect(latest.value.id).toBe(next.value.id);
    const resumeAgain = json(await afterRestart.callTool({
      name: 'resume_project', arguments: { projectId: p.id },
    }));
    expect(resumeAgain.value.checkpoint.id).toBe(next.value.id);
    expect(resumeAgain.value.pendingTasks).toHaveLength(0);
  });
});
