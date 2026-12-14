import { invoke } from '@tauri-apps/api/core';
import type {
  ActivityEvent, Agent, AgentConnection, AgentDetails, AgentPermission, BridgeInfo,
  Checkpoint, CheckpointComparison, CreatedAgent, DashboardData, Decision, EmbeddingStatus,
  Handover, Memory, Project, ProjectSummary, SearchMode, SearchResponse, StatusInfo, Task,
  Permission,
} from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get unauthorized(): boolean { return this.status === 401; }
  get unavailable(): boolean { return this.status === 0; }
}

interface TauriReply { status: number; body: unknown }

export const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const errorFrom = (status: number, body: unknown): ApiError => {
  if (body && typeof body === 'object') {
    const value = body as { error?: unknown; message?: unknown; details?: unknown };
    const code = typeof value.error === 'string' ? value.error : null;
    const message = typeof value.message === 'string'
      ? value.message
      : Array.isArray(value.details)
        ? value.details.map((item) => (item as { message?: string }).message).filter(Boolean).join('; ')
        : code;
    if (message) return new ApiError(message, status, code);
  }
  if (status === 401) return new ApiError('The admin token was rejected. Check the admin-token file.', 401, 'unauthorized');
  if (status === 0) return new ApiError('The AgentMemory backend is not reachable.', 0, 'unavailable');
  return new ApiError(`Request failed with status ${status}.`, status);
};

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (isTauri()) {
    let reply: TauriReply;
    try {
      reply = await invoke<TauriReply>('api_request', { method, path, body: body ?? null });
    } catch (error) {
      const message = typeof error === 'string' ? error : 'The AgentMemory backend is not reachable.';
      throw new ApiError(message, message.includes('401') ? 401 : 0);
    }
    if (reply.status >= 400) throw errorFrom(reply.status, reply.body);
    return reply.body as T;
  }
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('The AgentMemory backend is not reachable.', 0, 'unavailable');
  }
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = { message: text.slice(0, 500) }; }
  }
  if (!response.ok) throw errorFrom(response.status, payload);
  return payload as T;
}

const query = (params: object): string => {
  const values = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') values.set(key, String(value));
  }
  const text = values.toString();
  return text ? `?${text}` : '';
};

const projectPath = (projectId: string, suffix = '') => `/api/v1/projects/${encodeURIComponent(projectId)}${suffix}`;

export interface MemoryQuery {
  category?: string;
  status?: string;
  limit?: number;
  offset?: number;
}

export interface MemorySearchQuery extends MemoryQuery {
  q: string;
  mode?: SearchMode;
  includeInactive?: boolean;
}

export const api = {
  health: () => request<{ ok: boolean }>('GET', '/api/v1/health'),
  status: () => request<StatusInfo>('GET', '/api/v1/status'),
  dashboard: () => request<DashboardData>('GET', '/api/v1/dashboard'),
  activity: (limit = 300) => request<ActivityEvent[]>('GET', `/api/v1/activity${query({ limit })}`),
  bridgeInfo: async (): Promise<BridgeInfo> => {
    if (!isTauri()) {
      return {
        available: false, nodePath: null, bridgePath: null, packageRoot: null,
        reason: 'The desktop shell is not running. Start the packaged dashboard to detect its bridge.',
      };
    }
    try {
      return await invoke<BridgeInfo>('bridge_info');
    } catch (error) {
      return {
        available: false, nodePath: null, bridgePath: null, packageRoot: null,
        reason: typeof error === 'string' ? error : 'The bridge paths could not be read.',
      };
    }
  },

  projects: {
    list: () => request<Project[]>('GET', '/api/v1/projects'),
    get: (id: string) => request<Project>('GET', projectPath(id)),
    create: (body: { name: string; description?: string; folderPath?: string | null; techStack?: string[] }) =>
      request<Project>('POST', '/api/v1/projects', body),
    update: (id: string, body: Partial<Pick<Project, 'name' | 'description' | 'folderPath' | 'techStack'>>) =>
      request<Project>('PATCH', projectPath(id), body),
    remove: (id: string) => request<void>('DELETE', projectPath(id, '?confirm=true')),
  },

  memories: {
    list: (projectId: string, params: MemoryQuery = {}) =>
      request<Memory[]>('GET', projectPath(projectId, `/memories${query(params)}`)),
    search: (projectId: string, params: MemorySearchQuery) =>
      request<SearchResponse>('GET', projectPath(projectId, `/search${query({
        q: params.q, category: params.category, mode: params.mode ?? 'hybrid',
        includeInactive: params.includeInactive ?? false, limit: params.limit ?? 50,
        offset: params.offset ?? 0,
      })}`)),
    get: (id: string) => request<Memory>('GET', `/api/v1/memories/${encodeURIComponent(id)}`),
    create: (projectId: string, body: { category: string; content: string; importance?: number; sourceRef?: string | null }) =>
      request<Memory>('POST', projectPath(projectId, '/memories'), body),
    update: (id: string, body: Record<string, unknown>) =>
      request<Memory>('PATCH', `/api/v1/memories/${encodeURIComponent(id)}`, body),
    confirm: (id: string, confirmed: boolean) =>
      request<Memory>('POST', `/api/v1/memories/${encodeURIComponent(id)}/confirm`, { confirmed }),
    supersede: (id: string, body: { category: string; content: string; importance?: number; sourceRef?: string | null }) =>
      request<{ previous: Memory; replacement: Memory }>('POST', `/api/v1/memories/${encodeURIComponent(id)}/supersede`, body),
    remove: (id: string) => request<void>('DELETE', `/api/v1/memories/${encodeURIComponent(id)}?confirm=true`),
  },

  tasks: {
    list: (projectId: string, params: { status?: string; limit?: number; offset?: number } = {}) =>
      request<Task[]>('GET', projectPath(projectId, `/tasks${query(params)}`)),
    get: (id: string) => request<Task>('GET', `/api/v1/tasks/${encodeURIComponent(id)}`),
    create: (projectId: string, body: Record<string, unknown>) =>
      request<Task>('POST', projectPath(projectId, '/tasks'), body),
    update: (id: string, body: Record<string, unknown>) =>
      request<Task>('PATCH', `/api/v1/tasks/${encodeURIComponent(id)}`, body),
    remove: (id: string) => request<void>('DELETE', `/api/v1/tasks/${encodeURIComponent(id)}?confirm=true`),
  },

  decisions: {
    list: (projectId: string, params: { status?: string; limit?: number; offset?: number } = {}) =>
      request<Decision[]>('GET', projectPath(projectId, `/decisions${query(params)}`)),
    create: (projectId: string, body: { title: string; decision: string; reason?: string }) =>
      request<Decision>('POST', projectPath(projectId, '/decisions'), body),
    update: (id: string, body: Record<string, unknown>) =>
      request<Decision>('PATCH', `/api/v1/decisions/${encodeURIComponent(id)}`, body),
    supersede: (id: string, body: { title?: string; decision: string; reason?: string }) =>
      request<{ previous: Decision; replacement: Decision }>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/supersede`, body),
    history: (id: string) => request<Decision[]>('GET', `/api/v1/decisions/${encodeURIComponent(id)}/history`),
  },

  checkpoints: {
    list: (projectId: string, params: { status?: string; limit?: number; offset?: number } = {}) =>
      request<Checkpoint[]>('GET', projectPath(projectId, `/checkpoints${query(params)}`)),
    latest: (projectId: string) => request<Checkpoint>('GET', projectPath(projectId, '/checkpoints/latest')),
    get: (id: string) => request<Checkpoint>('GET', `/api/v1/checkpoints/${encodeURIComponent(id)}`),
    create: (projectId: string, body: Record<string, unknown>) =>
      request<Checkpoint>('POST', projectPath(projectId, '/checkpoints'), body),
    compare: (id: string, withId: string) =>
      request<CheckpointComparison>('GET', `/api/v1/checkpoints/${encodeURIComponent(id)}/compare${query({ with: withId })}`),
  },

  handovers: {
    list: (projectId: string, params: { limit?: number; offset?: number } = {}) =>
      request<Handover[]>('GET', projectPath(projectId, `/handovers${query(params)}`)),
    latest: (projectId: string) => request<Handover>('GET', projectPath(projectId, '/handovers/latest')),
    get: (id: string) => request<Handover>('GET', `/api/v1/handovers/${encodeURIComponent(id)}`),
    create: (projectId: string, body: { checkpointId?: string } = {}) =>
      request<Handover>('POST', projectPath(projectId, '/handovers'), body),
  },

  agents: {
    list: () => request<Agent[]>('GET', '/api/v1/agents'),
    details: (id: string) => request<AgentDetails>('GET', `/api/v1/agents/${encodeURIComponent(id)}`),
    create: (body: { name: string; description?: string; permissions: { projectId: string; permission: Permission }[] }) =>
      request<CreatedAgent>('POST', '/api/v1/agents', body),
    revoke: (id: string) => request<Agent>('POST', `/api/v1/agents/${encodeURIComponent(id)}/revoke`),
    connections: (id: string) =>
      request<AgentConnection[]>('GET', `/api/v1/agents/${encodeURIComponent(id)}/connections`),
    requests: (id: string, limit = 100) =>
      request<ActivityEvent[]>('GET', `/api/v1/agents/${encodeURIComponent(id)}/requests${query({ limit })}`),
    setPermission: (id: string, projectId: string, permission: Permission): Promise<AgentPermission> =>
      request<AgentPermission>('PUT', `/api/v1/agents/${encodeURIComponent(id)}/permissions/${encodeURIComponent(projectId)}`, { permission }),
    removePermission: (id: string, projectId: string) =>
      request<void>('DELETE', `/api/v1/agents/${encodeURIComponent(id)}/permissions/${encodeURIComponent(projectId)}`),
  },

  embeddings: {
    status: () => request<EmbeddingStatus>('GET', '/api/v1/embeddings/status'),
    retry: () => request<{ enabled: boolean; requeued: number }>('POST', '/api/v1/embeddings/retry', {}),
    reindex: () => request<{ enabled: boolean; queued?: boolean; indexId?: string; cleared?: number; reason?: string }>(
      'POST', '/api/v1/embeddings/reindex', {},
    ),
  },

  admin: {
    shutdown: () => request<{ stopping: boolean }>('POST', '/api/v1/admin/shutdown', {}),
  },
};

export type Api = typeof api;
export type ProjectStats = ProjectSummary;
