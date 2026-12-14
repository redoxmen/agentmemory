import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/App';
import { AppProvider } from '../src/state/AppContext';
import {
  activity, agent, agentDetails, checkpoint, comparison, decision, handover, memory, project, status, task,
} from './fixtures';

const h = vi.hoisted(() => {
  class MockApiError extends Error {
    status: number;
    code: string | null;
    constructor(message: string, status = 0, code: string | null = null) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
    }
    get unauthorized() { return this.status === 401; }
    get unavailable() { return this.status === 0; }
  }
  return {
    MockApiError,
    api: {
      health: vi.fn(), status: vi.fn(), dashboard: vi.fn(), activity: vi.fn(), bridgeInfo: vi.fn(),
      projects: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
      memories: {
        list: vi.fn(), search: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(),
        confirm: vi.fn(), supersede: vi.fn(), remove: vi.fn(),
      },
      tasks: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
      decisions: { list: vi.fn(), create: vi.fn(), update: vi.fn(), supersede: vi.fn(), history: vi.fn() },
      checkpoints: { list: vi.fn(), latest: vi.fn(), get: vi.fn(), create: vi.fn(), compare: vi.fn() },
      handovers: { list: vi.fn(), latest: vi.fn(), get: vi.fn(), create: vi.fn() },
      agents: {
        list: vi.fn(), details: vi.fn(), create: vi.fn(), revoke: vi.fn(), connections: vi.fn(),
        requests: vi.fn(), setPermission: vi.fn(), removePermission: vi.fn(),
      },
      embeddings: { status: vi.fn(), retry: vi.fn(), reindex: vi.fn() },
      admin: { shutdown: vi.fn() },
    },
  };
});

vi.mock('../src/lib/api', () => ({
  api: h.api,
  ApiError: h.MockApiError,
  isTauri: () => false,
}));

const api = h.api;
const ApiError = h.MockApiError;

const emptyDashboard = {
  generatedAt: '2026-12-10T12:00:00.000Z',
  totals: { projects: 1, activeMemories: 2, pendingTasks: 1, liveAgents: 1, activeAgents: 1 },
  projects: [{ ...project, activeMemories: 2, pendingTasks: 1, agents: 1, latestCheckpoint: null }],
  recentCheckpoints: [],
  recentHandovers: [],
  recentActivity: [],
};

const agentToken = 'am_agent_abc123_SUPERSECRETTOKENVALUE';

function renderAt(hash: string) {
  window.location.hash = hash;
  return render(<AppProvider><App /></AppProvider>);
}

async function heading(name: string) {
  return screen.findByRole('heading', { level: 1, name });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.location.hash = '';
  api.status.mockResolvedValue(status);
  api.dashboard.mockResolvedValue(emptyDashboard);
  api.activity.mockResolvedValue([]);
  api.bridgeInfo.mockResolvedValue({
    available: false, nodePath: null, bridgePath: null, packageRoot: null, reason: 'Not packaged',
  });
  api.projects.list.mockResolvedValue([project]);
  api.projects.get.mockResolvedValue(project);
  api.projects.create.mockResolvedValue(project);
  api.projects.update.mockResolvedValue(project);
  api.projects.remove.mockResolvedValue(undefined);
  api.memories.list.mockResolvedValue([]);
  api.memories.search.mockResolvedValue({
    query: '', requestedMode: 'hybrid', mode: 'hybrid', count: 0, limit: 50, offset: 0,
    semantic: { available: true }, results: [],
  });
  api.memories.update.mockResolvedValue(memory());
  api.memories.confirm.mockResolvedValue(memory({ confirmed: true }));
  api.tasks.list.mockResolvedValue([]);
  api.tasks.update.mockResolvedValue(task());
  api.decisions.list.mockResolvedValue([]);
  api.decisions.history.mockResolvedValue([]);
  api.checkpoints.list.mockResolvedValue([]);
  api.checkpoints.compare.mockResolvedValue(comparison);
  api.handovers.list.mockResolvedValue([]);
  api.agents.list.mockResolvedValue([]);
  api.agents.connections.mockResolvedValue([]);
  api.embeddings.status.mockResolvedValue({
    enabled: true,
    provider: { reachable: true, name: 'transformers', model: 'all-MiniLM-L6-v2', modelDigest: 'sha256:abc', runtimeVersion: '2.17.0', dimension: 384 },
    index: {
      id: 'idx1', identity: 'i', provider: 'transformers', runtimeVersion: '2.17.0', model: 'all-MiniLM-L6-v2',
      modelDigest: 'sha256:abc', dimension: 384, documentPrefix: '', queryPrefix: '', normalized: true,
      distanceMetric: 'cosine', status: 'active', createdAt: '2026-12-10T12:00:00.000Z', activatedAt: '2026-12-10T12:01:00.000Z',
      items: 12, jobs: { pending: 1, processing: 0, completed: 20, failed: 2 },
    },
    indexes: [],
    lastError: null,
    lastTickAt: '2026-12-10T12:05:00.000Z',
  });
  api.embeddings.retry.mockResolvedValue({ enabled: true, requeued: 2 });
  api.embeddings.reindex.mockResolvedValue({ enabled: true, queued: true });
  api.admin.shutdown.mockResolvedValue({ stopping: true });
});

describe('navigation, loading and failure states', () => {
  it('navigates between the dashboard, projects and a project workspace from real API data', async () => {
    const user = userEvent.setup();
    renderAt('#/');
    expect(await heading('Dashboard')).toBeInTheDocument();
    expect(api.dashboard).toHaveBeenCalled();

    await user.click(screen.getByRole('link', { name: 'Projects' }));
    expect(await heading('Projects')).toBeInTheDocument();

    await user.click(await screen.findByRole('link', { name: /Alpha/ }));
    expect(await heading('Alpha')).toBeInTheDocument();
    expect(api.projects.list).toHaveBeenCalled();
  });

  it('shows loading skeletons before data resolves', async () => {
    api.memories.list.mockReturnValue(new Promise(() => {}));
    renderAt('#/projects/p1/memories');
    expect(await screen.findByLabelText('Loading')).toBeInTheDocument();
  });

  it('shows an empty state with no memories', async () => {
    renderAt('#/projects/p1/memories');
    expect(await screen.findByText('No memories yet')).toBeInTheDocument();
  });

  it('shows the backend-unavailable banner and error state when the backend is down', async () => {
    api.status.mockRejectedValue(new ApiError('The AgentMemory backend is not reachable.', 0, 'unavailable'));
    api.dashboard.mockRejectedValue(new ApiError('The AgentMemory backend is not reachable.', 0, 'unavailable'));
    renderAt('#/');
    expect(await screen.findByText(/The backend is offline/)).toBeInTheDocument();
    expect(await screen.findByText('Backend unavailable')).toBeInTheDocument();
  });

  it('shows an authentication failure instead of data when the admin token is rejected', async () => {
    api.status.mockRejectedValue(new ApiError('The admin token was rejected.', 401, 'unauthorized'));
    api.dashboard.mockRejectedValue(new ApiError('The admin token was rejected.', 401, 'unauthorized'));
    renderAt('#/');
    expect(await screen.findByText('Authentication failed')).toBeInTheDocument();
    expect(screen.getByText(/admin-token/)).toBeInTheDocument();
  });
});

describe('memories', () => {
  it('searches, filters and edits a memory through the API', async () => {
    const user = userEvent.setup();
    const open = memory();
    api.memories.list.mockResolvedValue([open]);
    api.memories.search.mockResolvedValue({
      query: 'port', requestedMode: 'hybrid', mode: 'keyword', count: 1, limit: 50, offset: 0,
      semantic: { available: false, reason: 'Provider offline' }, results: [open],
    });
    renderAt('#/projects/p1/memories');
    expect(await screen.findByText(open.content)).toBeInTheDocument();

    const search = screen.getByLabelText('Search memories');
    await user.type(search, 'port');
    await waitFor(() => expect(api.memories.search).toHaveBeenCalled(), { timeout: 2000 });
    expect(await screen.findByText(/keyword results/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open' }));
    const detail = await screen.findByRole('dialog', { name: 'Memory detail' });
    await user.click(within(detail).getByRole('button', { name: 'Edit' }));

    const form = await screen.findByRole('dialog', { name: 'Edit memory' });
    const content = within(form).getByLabelText('Content');
    await user.clear(content);
    await user.type(content, 'The API listens on port 4765');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(api.memories.update).toHaveBeenCalledWith('m1', expect.objectContaining({
      content: 'The API listens on port 4765',
    })));
    expect(await screen.findByText('Memory updated')).toBeInTheDocument();
  });

  it('requires an explicit owner confirmation and does not confirm automatically', async () => {
    const user = userEvent.setup();
    api.memories.list.mockResolvedValue([memory()]);
    renderAt('#/projects/p1/memories');
    await user.click(await screen.findByRole('button', { name: 'Open' }));

    const detail = await screen.findByRole('dialog', { name: 'Memory detail' });
    expect(within(detail).getByText('Unconfirmed')).toBeInTheDocument();
    expect(api.memories.confirm).not.toHaveBeenCalled();

    await user.click(within(detail).getByRole('button', { name: 'Confirm as owner' }));
    const confirm = await screen.findByRole('dialog', { name: 'Confirm this memory as the owner?' });
    await user.click(within(confirm).getByRole('button', { name: 'Confirm memory' }));

    await waitFor(() => expect(api.memories.confirm).toHaveBeenCalledWith('m1', true));
    expect(await screen.findByText('Memory confirmed by the owner')).toBeInTheDocument();
  });

  it('keeps API failures visible and does not render injected HTML', async () => {
    const user = userEvent.setup();
    api.memories.list.mockResolvedValue([memory({ content: '<img src=x onerror="alert(1)">' })]);
    api.memories.update.mockRejectedValue(new ApiError('The memory was changed by another client.', 409, 'conflict'));
    renderAt('#/projects/p1/memories');

    expect(await screen.findByText('<img src=x onerror="alert(1)">')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Open' }));
    const detail = await screen.findByRole('dialog', { name: 'Memory detail' });
    await user.click(within(detail).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog', { name: 'Edit memory' });
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Could not save the memory')).toBeInTheDocument();
    expect(await screen.findByText('The memory was changed by another client.')).toBeInTheDocument();
  });
});

describe('tasks and decisions', () => {
  it('updates a task status and marks the row as done', async () => {
    const user = userEvent.setup();
    const open = task();
    api.tasks.list.mockResolvedValue([open]);
    api.tasks.update.mockResolvedValue({ ...open, status: 'done', completedAt: '2026-12-10T13:00:00.000Z' });
    renderAt('#/projects/p1/tasks');
    expect(await screen.findByText('Fix login')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Status for Fix login'), 'done');
    await waitFor(() => expect(api.tasks.update).toHaveBeenCalledWith('t1', { status: 'done' }));
    expect(await screen.findByText('Task status updated')).toBeInTheDocument();
  });

  it('preserves decision history and supersedes without overwriting', async () => {
    const user = userEvent.setup();
    const active = decision();
    const old = decision({
      id: 'd0', title: 'Use JSON files', decision: 'Store state in JSON', status: 'superseded',
      supersededBy: active.id, createdAt: '2026-01-01T00:00:00.000Z',
    });
    api.decisions.list.mockResolvedValue([active, old]);
    api.decisions.history.mockResolvedValue([old, active]);
    api.decisions.supersede.mockResolvedValue({ previous: active, replacement: decision({ id: 'd2', title: 'Use SQLite' }) });
    renderAt('#/projects/p1/decisions');

    expect(await screen.findByText('Use SQLite')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'History' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Use SQLite' });
    expect(await within(dialog).findByText('Use JSON files')).toBeInTheDocument();
    expect(within(dialog).getByText(/no separate\s+“alternatives” field/i)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));

    await user.click(screen.getAllByRole('button', { name: 'Supersede' })[0]!);
    const form = await screen.findByRole('dialog', { name: 'Supersede decision' });
    const chosen = within(form).getByLabelText('Chosen option') as HTMLTextAreaElement;
    await user.type(chosen, 'Keep SQLite and add indices');
    expect(chosen.value).toBe('Keep SQLite and add indices');
    await user.click(within(form).getByRole('button', { name: 'Save replacement' }));
    await waitFor(() => expect(api.decisions.supersede).toHaveBeenCalledWith('d1', expect.objectContaining({
      decision: 'Keep SQLite and add indices',
    })));
    expect(await screen.findByText('The old decision is preserved in history.')).toBeInTheDocument();
  });
});

describe('checkpoints and handovers', () => {
  it('renders checkpoint provenance, parent links and a comparison', async () => {
    const user = userEvent.setup();
    const older = checkpoint({ id: 'c0', title: 'Older', status: 'superseded', supersededBy: 'c1' });
    const current = checkpoint({ parentCheckpointId: 'c0', restoredAt: '2026-12-10T11:00:00.000Z' });
    api.checkpoints.list.mockResolvedValue([current, older]);
    renderAt('#/projects/p1/checkpoints');

    expect(await screen.findByText('Phase 7 checkpoint')).toBeInTheDocument();
    expect(screen.getByText('Restored')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    const detail = await screen.findByRole('dialog', { name: 'Phase 7 checkpoint' });
    expect(within(detail).getByText(/reported by the author, not verified/)).toBeInTheDocument();
    expect(within(detail).getAllByText(/reported, not checked/).length).toBeGreaterThan(0);
    expect(within(detail).getByRole('button', { name: /Parent: Older/ })).toBeInTheDocument();
    await user.click(within(detail).getByRole('button', { name: 'Close' }));

    await user.click(screen.getAllByRole('button', { name: 'Compare' })[0]!);
    const compareDialog = await screen.findByRole('dialog', { name: 'Compare checkpoints' });
    await user.click(within(compareDialog).getByRole('button', { name: 'Compare' }));
    expect(await within(compareDialog).findByText('Run the tests')).toBeInTheDocument();
    expect(within(compareDialog).getByText('Pending Work')).toBeInTheDocument();
  });

  it('shows verified, reported and unverified handover facts with links', async () => {
    api.handovers.list.mockResolvedValue([handover()]);
    renderAt('#/projects/p1/handovers');

    expect(await screen.findByText('A snapshot of the work.')).toBeInTheDocument();
    expect(screen.getByText('Verified facts')).toBeInTheDocument();
    expect(screen.getByText('Agent observations')).toBeInTheDocument();
    expect(screen.getByText('Assumptions')).toBeInTheDocument();
    expect(screen.getByText('verified')).toBeInTheDocument();
    expect(screen.getByText('reported')).toBeInTheDocument();
    expect(screen.getByText('unverified')).toBeInTheDocument();
    expect(screen.getByText(/reported, not verified/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Port 4765/ })).toHaveAttribute('href', '#/projects/p1/memories/m1');
  });
});

describe('agents and MCP configuration', () => {
  it('creates an agent, shows the token once, and hides it after closing', async () => {
    const user = userEvent.setup();
    api.agents.create.mockResolvedValue({ agent, token: agentToken });
    api.agents.details.mockResolvedValue(agentDetails());
    renderAt('#/agents');
    expect(await screen.findByText('No agents')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Create agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create an agent' });
    await user.type(within(dialog).getByLabelText('Name'), 'Claude Code');
    await user.selectOptions(within(dialog).getByLabelText('Access to Alpha'), 'write');
    await user.click(within(dialog).getByRole('button', { name: 'Create agent' }));

    await waitFor(() => expect(api.agents.create).toHaveBeenCalledWith({
      name: 'Claude Code', description: '', permissions: [{ projectId: 'p1', permission: 'write' }],
    }));
    const tokenDialog = await screen.findByRole('dialog', { name: 'Copy this agent token now' });
    expect(within(tokenDialog).getByText(agentToken)).toBeInTheDocument();
    expect(within(tokenDialog).getByText(/cannot retrieve this token later/i)).toBeInTheDocument();

    await user.click(within(tokenDialog).getByRole('button', { name: 'I saved it' }));
    expect(screen.queryByText(agentToken)).toBeNull();
    expect(document.body.innerHTML).not.toContain(agentToken);
    expect(localStorage.length).toBe(0);
  });

  it('revokes an agent only after confirmation and never shows a stored secret', async () => {
    const user = userEvent.setup();
    api.agents.list.mockResolvedValue([agent]);
    api.agents.details.mockResolvedValue(agentDetails());
    api.agents.revoke.mockResolvedValue({ ...agent, revokedAt: '2026-12-10T13:00:00.000Z' });
    renderAt('#/agents');

    expect(await screen.findByRole('heading', { name: 'Claude Code' })).toBeInTheDocument();
    expect(api.agents.revoke).not.toHaveBeenCalled();
    expect(screen.getByText(/Existing tokens cannot be read/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    const confirm = await screen.findByRole('dialog', { name: 'Revoke this agent?' });
    await user.click(within(confirm).getByRole('button', { name: 'Revoke agent' }));
    await waitFor(() => expect(api.agents.revoke).toHaveBeenCalledWith('a1'));
    expect(await screen.findByText('Agent revoked')).toBeInTheDocument();
  });

  it('generates a token-free client configuration from packaged paths', async () => {
    api.agents.list.mockResolvedValue([agent]);
    api.agents.details.mockResolvedValue(agentDetails());
    api.bridgeInfo.mockResolvedValue({
      available: true,
      nodePath: 'C:\\Program Files\\AgentMemory\\runtime\\node.exe',
      bridgePath: 'C:\\Program Files\\AgentMemory\\app\\bridge.cjs',
      packageRoot: 'C:\\Program Files\\AgentMemory',
      reason: null,
    });
    renderAt('#/connections');

    expect(await screen.findByText(/Packaged Node and bridge found/)).toBeInTheDocument();
    const text = document.body.textContent ?? '';
    expect(text).toContain('C:\\\\Program Files\\\\AgentMemory\\\\runtime\\\\node.exe');
    expect(text).toContain('--agent');
    expect(text).toContain('a1');
    expect(text).not.toContain(agentToken);
    expect(text).toContain('No token in this configuration');
    expect(text).toContain('Not verified by AgentMemory');
  });
});

describe('activity and embeddings', () => {
  it('filters traffic by agent and failure, and shows safe fields only', async () => {
    const user = userEvent.setup();
    api.activity.mockResolvedValue([
      activity(),
      activity({ id: 2, agentId: 'a2', agentName: 'OpenCode', name: 'list_tasks', success: false, error: 'Permission denied' }),
    ]);
    renderAt('#/activity');

    expect(await screen.findByText('save_memory')).toBeInTheDocument();
    expect(screen.getByText('list_tasks')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Filter by agent'), 'OpenCode');
    await waitFor(() => expect(screen.queryByText('save_memory')).toBeNull());
    expect(screen.getByText('list_tasks')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Filter by result'), 'failure');
    expect(screen.getByText('Permission denied')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/am_agent_/);
  });

  it('explains hash embeddings honestly and requires confirmation before reindex', async () => {
    const user = userEvent.setup();
    api.embeddings.status.mockResolvedValue({
      enabled: true,
      provider: { reachable: true, name: 'hash', model: 'hash-v1', modelDigest: 'digest', runtimeVersion: 'local', dimension: 64 },
      index: null,
      indexes: [],
      lastError: 'One job failed: timeout',
      lastTickAt: null,
    });
    renderAt('#/embeddings');

    expect(await screen.findByText(/not a real embedding model/)).toBeInTheDocument();
    expect(screen.getByText('One job failed: timeout')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry failed' }));
    await waitFor(() => expect(api.embeddings.retry).toHaveBeenCalled());

    expect(api.embeddings.reindex).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Reindex' }));
    const confirm = await screen.findByRole('dialog', { name: 'Reindex all memories?' });
    await user.click(within(confirm).getByRole('button', { name: 'Start reindex' }));
    await waitFor(() => expect(api.embeddings.reindex).toHaveBeenCalled());
  });
});
