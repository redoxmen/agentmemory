import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startBackend } from '../apps/backend/src';

let dir: string;
const running: { stop: (reason: string) => Promise<void> }[] = [];
const clients: Client[] = [];

beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'am p5 mcp '))));
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const backend of running.splice(0)) await backend.stop('test end');
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function start() {
  const backend = await startBackend({ dataDir: dir, port: 0, mcpPort: 0, embeddings: false });
  running.push(backend);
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
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode!, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function project(backend: Awaited<ReturnType<typeof start>>, name: string) {
  return (await call(backend.port, '/api/v1/projects', {
    method: 'POST', token: backend.adminToken, body: { name },
  })).body as { id: string };
}

async function agent(
  backend: Awaited<ReturnType<typeof start>>, name: string, projectId: string, permission: 'read' | 'write',
) {
  return (await call(backend.port, '/api/v1/agents', {
    method: 'POST', token: backend.adminToken,
    body: { name, permissions: [{ projectId, permission }] },
  })).body as { agent: { id: string }; token: string };
}

async function connect(mcpPort: number, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpPort}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'phase5-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  await client.connect(transport);
  clients.push(client);
  return client;
}

const json = (result: { content: { type: string; text?: string }[]; isError?: boolean }) => {
  const part = result.content[0];
  if (part?.type !== 'text' || part.text === undefined) throw new Error('no text content');
  let value: any = part.text;
  try { value = JSON.parse(part.text); } catch { /* error text */ }
  return { value, isError: result.isError === true, text: part.text };
};

const checkpointArgs = (projectId: string, over: Record<string, unknown> = {}) => ({
  projectId,
  title: 'Parser handover',
  summary: 'The parser reads tokens and is blocked on output formatting.',
  objective: 'Finish the parser output',
  completedWork: ['The tokenizer is complete'],
  pendingWork: ['Format the output'],
  blockers: ['Waiting for the output format decision'],
  knownBugs: ['Trailing comma fails'],
  assumptions: ['The cache is safe to delete'],
  avoidChanges: ['Do not change the token grammar'],
  changedFiles: [{ path: 'src/parser.ts', change: 'edited' }],
  tests: [{ name: 'npm test', result: 'passed', notes: '12 tests' }],
  gitRef: 'main@abc1234',
  nextAction: 'Fix the trailing comma and format the output',
  ...over,
});

describe('Agent A to Agent B over MCP', () => {
  it('saves a checkpoint and lets a second agent resume after a restart', async () => {
    let backend = await start();
    const p = await project(backend, 'Handover');
    const writer = await agent(backend, 'Agent A', p.id, 'write');
    const reader = await agent(backend, 'Agent B', p.id, 'write');

    const first = await connect(backend.mcpPort, writer.token);
    const tools = (await first.listTools()).tools.map((tool) => tool.name);
    expect(tools).toEqual(expect.arrayContaining([
      'create_checkpoint', 'get_checkpoint', 'list_checkpoints', 'get_latest_checkpoint',
      'create_handover', 'get_handover', 'resume_project', 'compare_checkpoints',
    ]));

    const empty = json(await first.callTool({ name: 'resume_project', arguments: { projectId: p.id } }));
    expect(empty.value.checkpoint).toBeNull();

    const saved = json(await first.callTool({
      name: 'save_memory',
      arguments: { projectId: p.id, category: 'discovery', content: 'The parser uses recursive descent.' },
    }));
    const task = json(await first.callTool({
      name: 'create_task',
      arguments: { projectId: p.id, title: 'Format the parser output', status: 'in_progress' },
    }));
    const checkpoint = json(await first.callTool({
      name: 'create_checkpoint',
      arguments: checkpointArgs(p.id, {
        memoryIds: [saved.value.id], taskIds: [task.value.id],
      }),
    }));
    expect(checkpoint.isError).toBe(false);
    expect(checkpoint.value).toMatchObject({
      projectId: p.id, createdBy: 'agent', createdByAgentId: writer.agent.id, status: 'active',
    });

    const handover = json(await first.callTool({
      name: 'create_handover', arguments: { projectId: p.id },
    }));
    expect(handover.isError).toBe(false);
    expect(handover.value.document.checkpointId).toBe(checkpoint.value.id);
    expect(handover.value.document.verifiedFacts.length).toBeGreaterThan(0);
    expect(handover.value.document.inspect.tasks[0].title).toBe('Format the parser output');

    const second = await connect(backend.mcpPort, reader.token);
    const resumed = json(await second.callTool({
      name: 'resume_project', arguments: { projectId: p.id, q: 'parser' },
    }));
    expect(resumed.isError).toBe(false);
    expect(resumed.value.checkpoint.id).toBe(checkpoint.value.id);
    expect(resumed.value.handover.checkpointId).toBe(checkpoint.value.id);
    expect(resumed.value.pendingTasks.map((t: { id: string }) => t.id)).toContain(task.value.id);
    expect(resumed.value.nextSteps).toEqual(expect.arrayContaining([
      'Fix the trailing comma and format the output',
      'Resolve blocker: Waiting for the output format decision',
    ]));
    expect(resumed.value.memories.length).toBeGreaterThan(0);

    const latest = json(await second.callTool({ name: 'get_latest_checkpoint', arguments: { projectId: p.id } }));
    expect(latest.value.id).toBe(checkpoint.value.id);
    const byId = json(await second.callTool({
      name: 'get_checkpoint', arguments: { projectId: p.id, checkpointId: checkpoint.value.id },
    }));
    expect(byId.value.id).toBe(checkpoint.value.id);
    const savedHandover = json(await second.callTool({ name: 'get_handover', arguments: { projectId: p.id } }));
    expect(savedHandover.value.id).toBe(handover.value.id);

    const done = json(await second.callTool({
      name: 'update_task', arguments: { projectId: p.id, taskId: task.value.id, status: 'done' },
    }));
    expect(done.value.status).toBe('done');
    const next = json(await second.callTool({
      name: 'create_checkpoint',
      arguments: checkpointArgs(p.id, {
        title: 'Output format done',
        completedWork: ['The tokenizer is complete', 'Output format is done'],
        pendingWork: [],
        blockers: [],
        nextAction: 'Review the output format',
      }),
    }));
    expect(next.value.parentCheckpointId).toBe(checkpoint.value.id);
    const compared = json(await second.callTool({
      name: 'compare_checkpoints',
      arguments: { projectId: p.id, fromCheckpointId: checkpoint.value.id, toCheckpointId: next.value.id },
    }));
    expect(compared.value.sections.completedWork.added).toContain('Output format is done');
    expect(compared.value.sections.blockers.removed).toEqual(['Waiting for the output format decision']);

    const events = await call(backend.port, `/api/v1/agents/${reader.agent.id}/requests`, {
      token: backend.adminToken,
    });
    expect(events.body.map((event: { name: string }) => event.name))
      .toEqual(expect.arrayContaining(['resume_project', 'create_checkpoint', 'get_latest_checkpoint']));

    // The same token and data must work after a full backend restart.
    await backend.stop('restart');
    backend = await start();
    const afterRestart = await connect(backend.mcpPort, reader.token);
    const latestAgain = json(await afterRestart.callTool({
      name: 'get_latest_checkpoint', arguments: { projectId: p.id },
    }));
    expect(latestAgain.value.id).toBe(next.value.id);
    const resumedAgain = json(await afterRestart.callTool({
      name: 'resume_project', arguments: { projectId: p.id },
    }));
    expect(resumedAgain.value.checkpoint.id).toBe(next.value.id);
    expect(resumedAgain.value.pendingTasks).toHaveLength(0);
  });
});

describe('checkpoint permissions', () => {
  it('stops a read-only agent from writing and hides other projects', async () => {
    const backend = await start();
    const own = await project(backend, 'Own');
    const other = await project(backend, 'Other');
    const owner = await agent(backend, 'Writer', own.id, 'write');
    const reader = await agent(backend, 'Reader', own.id, 'read');

    const writer = await connect(backend.mcpPort, owner.token);
    const checkpoint = json(await writer.callTool({
      name: 'create_checkpoint', arguments: checkpointArgs(own.id),
    }));
    expect(checkpoint.isError).toBe(false);

    const otherWriter = await connect(backend.mcpPort, (await agent(backend, 'Other writer', other.id, 'write')).token);
    const otherCheckpoint = json(await otherWriter.callTool({
      name: 'create_checkpoint', arguments: checkpointArgs(other.id, { title: 'Other project' }),
    }));
    expect(otherCheckpoint.isError).toBe(false);

    const readOnly = await connect(backend.mcpPort, reader.token);
    const denied = json(await readOnly.callTool({
      name: 'create_checkpoint', arguments: checkpointArgs(own.id, { title: 'Not allowed' }),
    }));
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('permission_denied');
    const deniedHandover = json(await readOnly.callTool({
      name: 'create_handover', arguments: { projectId: own.id },
    }));
    expect(deniedHandover.isError).toBe(true);
    expect(deniedHandover.text).toContain('permission_denied');

    expect(json(await readOnly.callTool({
      name: 'get_latest_checkpoint', arguments: { projectId: own.id },
    })).value.id).toBe(checkpoint.value.id);
    expect(json(await readOnly.callTool({
      name: 'resume_project', arguments: { projectId: own.id },
    })).value.checkpoint.id).toBe(checkpoint.value.id);

    const foreignRead = json(await readOnly.callTool({
      name: 'get_checkpoint', arguments: { projectId: other.id, checkpointId: otherCheckpoint.value.id },
    }));
    expect(foreignRead.isError).toBe(true);
    const wrongProject = json(await readOnly.callTool({
      name: 'get_checkpoint', arguments: { projectId: own.id, checkpointId: otherCheckpoint.value.id },
    }));
    expect(wrongProject.isError).toBe(true);
    expect(wrongProject.text).toContain('not_found');
    await expect(readOnly.readResource({ uri: `agentmemory://projects/${other.id}/checkpoints` })).rejects.toThrow();
  });
});

describe('checkpoint resources and prompts', () => {
  it('serves checkpoints, the handover and the three prompts', async () => {
    const backend = await start();
    const p = await project(backend, 'Resources');
    const writer = await agent(backend, 'Writer', p.id, 'write');
    const client = await connect(backend.mcpPort, writer.token);
    const checkpoint = json(await client.callTool({
      name: 'create_checkpoint', arguments: checkpointArgs(p.id),
    }));
    const handover = json(await client.callTool({ name: 'create_handover', arguments: { projectId: p.id } }));

    const list = await client.readResource({ uri: `agentmemory://projects/${p.id}/checkpoints` });
    expect(JSON.parse((list.contents[0] as { text: string }).text)[0].id).toBe(checkpoint.value.id);
    const latest = await client.readResource({ uri: `agentmemory://projects/${p.id}/checkpoints/latest` });
    expect(JSON.parse((latest.contents[0] as { text: string }).text).title).toBe('Parser handover');
    const latestHandover = await client.readResource({ uri: `agentmemory://projects/${p.id}/handover/latest` });
    expect(JSON.parse((latestHandover.contents[0] as { text: string }).text).document.checkpointId)
      .toBe(checkpoint.value.id);

    const resume = await client.getPrompt({ name: 'resume_project', arguments: { projectId: p.id } });
    expect((resume.messages[0]?.content as { text: string }).text).toContain('Resume context');
    expect((resume.messages[0]?.content as { text: string }).text).toContain('Parser handover');
    const create = await client.getPrompt({ name: 'create_checkpoint', arguments: { projectId: p.id } });
    expect((create.messages[0]?.content as { text: string }).text).toContain('nextAction');
    const hand = await client.getPrompt({ name: 'handover_to_another_agent', arguments: { projectId: p.id } });
    expect((hand.messages[0]?.content as { text: string }).text)
      .toContain('Checkpoint: Parser handover');
    expect(handover.value.document.nextAction).toContain('trailing comma');
  });
});
