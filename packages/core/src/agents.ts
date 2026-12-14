import type { Agent, AgentPermission, AgentPermissionEntry, RequestEvent } from '@agentmemory/shared';
import { AppError, createAgentSchema, grantPermissionSchema } from '@agentmemory/shared';
import { AgentRepository, type Db } from '@agentmemory/database';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const TOKEN_PATTERN = /^am_agent_([A-Za-z0-9_-]{12})_([A-Za-z0-9_-]{43})$/;
const hash = (token: string) => createHash('sha256').update(token).digest();

export interface CreatedAgent {
  agent: Agent;
  /** Shown once. It cannot be read again. */
  token: string;
}

export interface AgentDetails extends Agent {
  permissions: AgentPermissionEntry[];
  connections: number;
  requests: number;
}

export class AgentService {
  private readonly repo: AgentRepository;
  constructor(private readonly db: Db) {
    this.repo = new AgentRepository(db);
  }

  create(input: unknown): CreatedAgent {
    const data = createAgentSchema.parse(input);
    const prefix = randomBytes(9).toString('base64url').slice(0, 12);
    const token = `am_agent_${prefix}_${randomBytes(32).toString('base64url')}`;
    const now = new Date().toISOString();
    const agent: Agent = {
      id: randomUUID(), name: data.name, description: data.description,
      tokenPrefix: prefix, createdAt: now, lastUsedAt: null, revokedAt: null,
    };
    this.db.transaction(() => {
      try {
        this.repo.insert(agent, hash(token).toString('hex'));
      } catch (error) {
        if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') {
          throw new AppError('conflict', 'An agent with this name already exists');
        }
        throw error;
      }
      for (const entry of data.permissions) {
        if (!this.projectExists(entry.projectId)) {
          throw new AppError('invalid', `Project not found: ${entry.projectId}`);
        }
        this.repo.grant(agent.id, entry.projectId, entry.permission, now);
      }
    })();
    return { agent, token };
  }

  list(): Agent[] {
    return this.repo.list();
  }

  get(id: string): Agent {
    const agent = this.repo.find(id);
    if (!agent) throw new AppError('not_found', 'Agent not found');
    return agent;
  }

  details(id: string): AgentDetails {
    const agent = this.get(id);
    return {
      ...agent,
      permissions: this.repo.permissions(id),
      connections: this.repo.connections(id, 1000).length,
      requests: this.repo.eventCount(id),
    };
  }

  /** Returns the agent for a valid, live token. Never throws for a bad token. */
  authenticate(token: string): Agent | null {
    const match = TOKEN_PATTERN.exec(token);
    if (!match?.[1]) return null;
    const row = this.repo.findByPrefix(match[1]);
    if (!row || row.revokedAt !== null) return null;
    const given = hash(token);
    const stored = Buffer.from(row.tokenHash, 'hex');
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) return null;
    this.repo.touch(row.id, new Date().toISOString());
    const { tokenHash: _hash, ...agent } = row;
    return agent;
  }

  revoke(id: string): Agent {
    this.get(id);
    const now = new Date().toISOString();
    if (!this.repo.revoke(id, now)) throw new AppError('conflict', 'Agent is already revoked');
    this.repo.closeConnections(id, now);
    return this.get(id);
  }

  permission(agentId: string, projectId: string): AgentPermission | null {
    return this.repo.permission(agentId, projectId);
  }

  canRead(agentId: string, projectId: string): boolean {
    return this.repo.permission(agentId, projectId) !== null;
  }

  canWrite(agentId: string, projectId: string): boolean {
    return this.repo.permission(agentId, projectId) === 'write';
  }

  setPermission(agentId: string, projectId: string, input: unknown): AgentPermission {
    this.get(agentId);
    const { permission } = grantPermissionSchema.parse(input);
    if (!this.projectExists(projectId)) throw new AppError('not_found', 'Project not found');
    this.repo.grant(agentId, projectId, permission, new Date().toISOString());
    return permission;
  }

  removePermission(agentId: string, projectId: string): void {
    this.get(agentId);
    if (!this.repo.removePermission(agentId, projectId)) {
      throw new AppError('not_found', 'This agent has no permission for this project');
    }
  }

  connect(agentId: string, info: { clientName?: string | null; clientVersion?: string | null; protocolEra?: string | null }): void {
    this.repo.connect(agentId, {
      clientName: info.clientName ?? null,
      clientVersion: info.clientVersion ?? null,
      protocolEra: info.protocolEra ?? null,
    }, new Date().toISOString());
  }

  /** Modern clients send no initialize, so the first request opens the row. */
  touchConnection(agentId: string): void {
    const now = new Date().toISOString();
    if (!this.repo.touchConnection(agentId, now)) {
      this.repo.connect(agentId, { clientName: null, clientVersion: null, protocolEra: 'modern' }, now);
    }
  }

  connections(agentId: string, limit = 50) {
    return this.repo.connections(agentId, limit);
  }

  logRequest(event: Omit<RequestEvent, 'id' | 'createdAt'>): void {
    this.repo.addEvent({ ...event, id: 0, createdAt: new Date().toISOString() });
  }

  requests(agentId: string, limit = 100): RequestEvent[] {
    this.get(agentId);
    return this.repo.events(agentId, limit);
  }

  private projectExists(projectId: string): boolean {
    return this.db.prepare('SELECT 1 FROM projects WHERE id = ? AND deleted_at IS NULL')
      .get(projectId) !== undefined;
  }
}
