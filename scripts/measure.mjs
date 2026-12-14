// Measures the packaged backend with seeded data. No claims are made about
// real embeddings: this machine has no Ollama model, so hybrid falls back.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = join(import.meta.dirname, '..');
const node = join(root, 'dist', 'win', 'runtime', 'node.exe');
const backendEntry = join(root, 'dist', 'win', 'app', 'backend.cjs');
const bridgeEntry = join(root, 'dist', 'win', 'app', 'bridge.cjs');
for (const file of [node, backendEntry, bridgeEntry]) {
  if (!existsSync(file)) throw new Error(`Missing ${file}. Run package-win.ps1 first.`);
}

const work = mkdtempSync(join(tmpdir(), 'am perf '));
const data = join(work, 'data');
let port = 0;
let mcpPort = 0;
let backend = null;
let token = '';
const clients = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const percentile = (values, p) => values.slice().sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];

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

async function waitHealthy(timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const reply = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { signal: AbortSignal.timeout(300) });
      if (reply.ok) return;
    } catch {}
    await sleep(50);
  }
  throw new Error('Backend did not become healthy');
}

async function startBackend() {
  port = await freePort();
  mcpPort = await freePort();
  const started = performance.now();
  backend = spawn(node, [backendEntry], { env: env(), stdio: 'ignore', windowsHide: true });
  await waitHealthy();
  token = readFileSync(join(data, 'admin-token'), 'utf8').trim();
  return performance.now() - started;
}

async function stopBackend() {
  if (!backend) return;
  await api('POST', '/admin/shutdown', {});
  const deadline = Date.now() + 15_000;
  while (existsSync(join(data, 'runtime.json')) && Date.now() < deadline) await sleep(50);
  backend = null;
}

async function api(method, path, body) {
  const started = performance.now();
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return { body: text ? JSON.parse(text) : null, ms: performance.now() - started };
}

async function bridge(agentId) {
  const transport = new StdioClientTransport({
    command: node, args: [bridgeEntry, '--agent', agentId], env: env(), stderr: 'ignore',
  });
  const client = new Client({ name: 'phase8-measure', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(transport);
  clients.push(client);
  return client;
}

const tool = async (client, name, args) => {
  const started = performance.now();
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`${name}: ${result.content?.[0]?.text}`);
  return { body: JSON.parse(result.content[0].text), ms: performance.now() - started };
};

try {
  const startups = [];
  for (let i = 0; i < 5; i += 1) {
    startups.push(await startBackend());
    if (i < 4) await stopBackend();
  }
  const coldStart = startups[0];
  const warmStart = median(startups.slice(1));

  const project = (await api('POST', '/projects', { name: 'Performance project' })).body;
  const saveLatencies = [];
  for (let i = 0; i < 1000; i += 1) {
    const result = await api('POST', `/projects/${project.id}/memories`, {
      category: 'discovery', importance: 3,
      content: `Seeded memory ${i}: the project uses a local SQLite database with vector search and a retry limit of ${i % 7}.`,
    });
    if (i < 100) saveLatencies.push(result.ms);
  }
  for (let i = 0; i < 150; i += 1) {
    await api('POST', `/projects/${project.id}/tasks`, {
      title: `Seeded task ${i}`, status: i % 3 === 0 ? 'done' : 'todo', priority: (i % 5) + 1,
    });
  }
  for (let i = 0; i < 20; i += 1) {
    await api('POST', `/projects/${project.id}/checkpoints`, {
      title: `Seeded checkpoint ${i}`, summary: `Seeded state ${i} for a realistic timeline.`, nextAction: 'Continue',
    });
  }

  const dashboard = [];
  for (let i = 0; i < 20; i += 1) dashboard.push((await api('GET', '/dashboard')).ms);
  const list = [];
  for (let i = 0; i < 20; i += 1) list.push((await api('GET', `/projects/${project.id}/memories?limit=50`)).ms);
  const keyword = [];
  for (let i = 0; i < 30; i += 1) keyword.push((await api('GET', `/projects/${project.id}/search?q=retry%20limit&mode=keyword&limit=20`)).ms);
  const hybrid = [];
  for (let i = 0; i < 30; i += 1) hybrid.push((await api('GET', `/projects/${project.id}/search?q=retry%20limit&mode=hybrid&limit=20`)).ms);

  const agents = [];
  for (let i = 0; i < 3; i += 1) {
    agents.push((await api('POST', '/agents', {
      name: `Measure agent ${i}`,
      permissions: [{ projectId: project.id, permission: 'write' }],
    })).body);
  }
  const bridges = [];
  const bridgeStarted = performance.now();
  await Promise.all(agents.map(async (agent) => bridges.push(await bridge(agent.agent.id))));
  const bridgeInitMs = performance.now() - bridgeStarted;
  const concurrentStarted = performance.now();
  const calls = await Promise.all(bridges.flatMap((client, index) => Array.from({ length: 15 }, (_, i) =>
    i % 2 === 0
      ? tool(client, 'search_memories', { projectId: project.id, q: `seeded ${index}`, limit: 10 })
      : tool(client, 'save_memory', { projectId: project.id, category: 'discovery', content: `Concurrent write ${index}-${i}` }))));
  const concurrentMs = performance.now() - concurrentStarted;

  await sleep(4000);
  const pid = JSON.parse(readFileSync(join(data, 'runtime.json'), 'utf8')).pid;
  const stats = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `$p=Get-Process -Id ${pid}; [pscustomobject]@{workingSet=$p.WorkingSet64;cpuSeconds=$p.CPU} | ConvertTo-Json -Compress`],
  { encoding: 'utf8' }));
  const cpuAtIdle = stats.cpuSeconds;
  await sleep(5000);
  const stats2 = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `$p=Get-Process -Id ${pid}; [pscustomobject]@{workingSet=$p.WorkingSet64;cpuSeconds=$p.CPU} | ConvertTo-Json -Compress`],
  { encoding: 'utf8' }));
  const idleCpuPercent = ((stats2.cpuSeconds - cpuAtIdle) / 5 / (await import('node:os')).cpus().length) * 100;

  const db = join(data, 'agentmemory.db');
  const dbBytes = statSync(db).size + (existsSync(`${db}-wal`) ? statSync(`${db}-wal`).size : 0);

  const result = {
    measuredAt: new Date().toISOString(),
    environment: { node: process.version, os: process.platform, arch: process.arch, embeddings: 'off' },
    seed: { memories: 1000, tasks: 150, checkpoints: 20 },
    startupMs: { cold: Math.round(coldStart), warmMedian: Math.round(warmStart), samples: startups.map((v) => Math.round(v)) },
    apiMs: {
      dashboardMedian: Math.round(median(dashboard)), dashboardP95: Math.round(percentile(dashboard, 0.95)),
      memoryListMedian: Math.round(median(list)),
      keywordSearchMedian: Math.round(median(keyword)), keywordSearchP95: Math.round(percentile(keyword, 0.95)),
      hybridFallbackMedian: Math.round(median(hybrid)),
      saveMemoryMedian: Math.round(median(saveLatencies)), saveMemoryP95: Math.round(percentile(saveLatencies, 0.95)),
    },
    bridgeInitMs: Math.round(bridgeInitMs),
    multiAgent: { agents: 3, toolCalls: calls.length, wallMs: Math.round(concurrentMs), failures: 0 },
    idle: { workingSetMiB: Math.round(stats2.workingSet / 1048576), cpuPercent: Number(idleCpuPercent.toFixed(2)) },
    databaseMiB: Number((dbBytes / 1048576).toFixed(1)),
    notes: [
      'Dashboard load is reported as API latency, not browser paint time.',
      'Hybrid mode fell back to keyword because embeddings were off; no Ollama model is installed.',
      'Dashboard static assets are 0.44 kB HTML, 37.24 kB CSS and 367.29 kB JS (uncompressed).',
    ],
  };
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(`Measurement failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  for (const client of clients) await client.close().catch(() => {});
  try { await stopBackend(); } catch { if (backend) backend.kill(); }
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
