// Real STDIO integration test against the packaged bridge and bundled Node.
// It starts the packaged backend, speaks MCP over the bridge, restarts the
// backend, and reads the same memory and checkpoint again.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = join(import.meta.dirname, '..');
const pkg = join(root, 'dist', 'win');
const node = join(pkg, 'runtime', 'node.exe');
const backendEntry = join(pkg, 'app', 'backend.cjs');
const bridgeEntry = join(pkg, 'app', 'bridge.cjs');
for (const file of [node, backendEntry, bridgeEntry]) {
  if (!existsSync(file)) throw new Error(`Missing packaged file: ${file}. Run package-win.ps1 first.`);
}

const work = mkdtempSync(join(tmpdir(), 'am stdio '));
const data = join(work, 'My Data');
let port = 0;
let mcpPort = 0;
let backend = null;
let client = null;
let token = '';
const steps = [];
const started = Date.now();
let stderr = '';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const value = typeof address === 'object' && address ? address.port : 0;
    server.close(() => resolve(value));
  });
});
const env = () => ({
  ...process.env,
  AGENTMEMORY_DATA_DIR: data,
  AGENTMEMORY_PORT: String(port),
  AGENTMEMORY_MCP_PORT: String(mcpPort),
  AGENTMEMORY_EMBEDDINGS: 'off',
});

async function waitFor(fn, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error('Timed out while waiting for AgentMemory');
}

async function startBackend(label) {
  port = await freePort();
  mcpPort = await freePort();
  const t = Date.now();
  backend = spawn(node, [backendEntry], { env: env(), stdio: 'ignore', windowsHide: true });
  await waitFor(async () => {
    try {
      const reply = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { signal: AbortSignal.timeout(400) });
      return reply.ok;
    } catch { return false; }
  });
  token = readFileSync(join(data, 'admin-token'), 'utf8').trim();
  steps.push({ step: `backend ${label}`, ms: Date.now() - t });
}

async function api(method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} failed: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

function valueOf(result) {
  if (result.isError) throw new Error(`MCP tool failed: ${result.content?.[0]?.text ?? 'unknown error'}`);
  const text = result.content?.[0]?.text;
  try { return JSON.parse(text); } catch { return text; }
}

async function connect(agentId, label) {
  const transport = new StdioClientTransport({
    command: node,
    args: [bridgeEntry, '--agent', agentId],
    env: env(),
    stderr: 'pipe',
  });
  transport.stderr?.on('data', (chunk) => { stderr += String(chunk); });
  const mcp = new Client({ name: 'phase8-packaged-stdio', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  const t = Date.now();
  await mcp.connect(transport);
  steps.push({ step: `MCP initialize through bridge ${label}`, ms: Date.now() - t });
  return mcp;
}

async function stopBackend() {
  if (!backend) return;
  await api('POST', '/admin/shutdown', {});
  await waitFor(() => !existsSync(join(data, 'runtime.json')), 15_000);
  backend = null;
}

try {
  await startBackend('first start');
  const project = await api('POST', '/projects', { name: 'Packaged stdio project' });
  const agent = await api('POST', '/agents', {
    name: 'Packaged stdio agent',
    permissions: [{ projectId: project.id, permission: 'write' }],
  });
  const readOnly = await api('POST', '/agents', {
    name: 'Packaged read-only agent',
    permissions: [{ projectId: project.id, permission: 'read' }],
  });

  client = await connect(agent.agent.id, 'first connection');
  const tools = (await client.listTools()).tools.map((tool) => tool.name);
  steps.push({ step: 'tools/list', tools: tools.length });
  for (const required of ['save_memory', 'search_memories', 'create_task', 'create_checkpoint', 'create_handover', 'get_handover']) {
    if (!tools.includes(required)) throw new Error(`Missing tool ${required}`);
  }

  const resources = (await client.listResources()).resources.map((resource) => resource.uri);
  const projectResource = await client.readResource({ uri: `agentmemory://projects/${project.id}` });
  const projectBody = JSON.parse(projectResource.contents[0].text);
  steps.push({ step: 'resources/list and project read', resources: resources.length, project: projectBody.project.name });

  const prompts = (await client.listPrompts()).prompts.map((prompt) => prompt.name);
  const prompt = await client.getPrompt({ name: 'start_work', arguments: { projectId: project.id } });
  if (!prompt.messages?.[0]?.content?.text?.includes('AgentMemory')) throw new Error('start_work prompt was empty');
  steps.push({ step: 'prompts/list and start_work', prompts: prompts.length });

  const memory = valueOf(await client.callTool({
    name: 'save_memory',
    arguments: { projectId: project.id, category: 'discovery', content: 'Packaged stdio memory survives a backend restart.' },
  }));
  const search = valueOf(await client.callTool({
    name: 'search_memories', arguments: { projectId: project.id, q: 'packaged restart', limit: 10 },
  }));
  if (!search.results?.some((row) => row.id === memory.id)) throw new Error('Saved memory was not found by search');
  steps.push({ step: 'save_memory and search_memories', memoryId: memory.id });

  const task = valueOf(await client.callTool({
    name: 'create_task', arguments: { projectId: project.id, title: 'Check the packaged bridge', status: 'in_progress' },
  }));
  steps.push({ step: 'create_task', taskId: task.id });

  const checkpoint = valueOf(await client.callTool({
    name: 'create_checkpoint',
    arguments: {
      projectId: project.id,
      title: 'Packaged bridge checkpoint',
      summary: 'The packaged stdio bridge completed a full checkpoint cycle.',
      objective: 'Verify the packaged bridge',
      completedWork: ['Saved and searched a memory', 'Created a task'],
      pendingWork: ['Restart the backend and read the checkpoint'],
      memoryIds: [memory.id], taskIds: [task.id],
      nextAction: 'Restart the backend',
    },
  }));
  const handover = valueOf(await client.callTool({ name: 'create_handover', arguments: { projectId: project.id, checkpointId: checkpoint.id } }));
  const fetchedHandover = valueOf(await client.callTool({ name: 'get_handover', arguments: { projectId: project.id, handoverId: handover.id } }));
  if (fetchedHandover.checkpointId !== checkpoint.id) throw new Error('Saved handover could not be read back');
  steps.push({ step: 'create_checkpoint, create_handover, get_handover', checkpointId: checkpoint.id, handoverId: handover.id });

  await client.close();
  client = null;

  const readClient = await connect(readOnly.agent.id, 'read-only connection');
  const denied = await readClient.callTool({
    name: 'save_memory', arguments: { projectId: project.id, category: 'discovery', content: 'A read-only agent must not write this.' },
  });
  if (denied.isError !== true || !String(denied.content?.[0]?.text).includes('permission_denied')) {
    throw new Error('A read-only agent was not denied a write');
  }
  await readClient.close();
  steps.push({ step: 'read-only write denied' });

  await stopBackend();
  await startBackend('restart');
  client = await connect(agent.agent.id, 'after restart');
  const saved = valueOf(await client.callTool({ name: 'get_memory', arguments: { projectId: project.id, memoryId: memory.id } }));
  const savedCheckpoint = valueOf(await client.callTool({ name: 'get_checkpoint', arguments: { projectId: project.id, checkpointId: checkpoint.id } }));
  if (saved.id !== memory.id || savedCheckpoint.id !== checkpoint.id) throw new Error('Rows did not survive the restart');
  steps.push({ step: 'memory and checkpoint read after restart' });

  if (stderr.includes(agent.token) || stderr.includes(token)) throw new Error('A token appeared in bridge diagnostics');

  console.log(JSON.stringify({
    ok: true,
    package: pkg,
    node: node,
    bridge: bridgeEntry,
    totalMs: Date.now() - started,
    steps,
    tokenLeaked: false,
  }, null, 2));
} catch (error) {
  console.error(`STDIO verification failed: ${error instanceof Error ? error.message : String(error)}`);
  if (stderr) console.error(stderr);
  process.exitCode = 1;
} finally {
  if (client) await client.close().catch(() => {});
  try { await stopBackend(); } catch { if (backend) backend.kill(); }
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
