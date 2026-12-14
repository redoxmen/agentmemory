import { randomUUID } from 'node:crypto';
import type {
  Agent, AgentConnection, AgentPermission, AgentPermissionEntry, RequestEvent,
} from '@agentmemory/shared';
import type { Db } from './db';

interface AgentRow extends Agent {
  tokenHash: string;
}

const AGENT_COLUMNS = `id, name, description, token_prefix AS tokenPrefix, token_hash AS tokenHash,
  created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt`;

const CONNECTION_COLUMNS = `id, agent_id AS agentId, client_name AS clientName,
  client_version AS clientVersion, protocol_era AS protocolEra,
  connected_at AS connectedAt, last_seen_at AS lastSeenAt, disconnected_at AS disconnectedAt`;

export type AgentPermissionRow = AgentPermissionEntry;
type RequestEventRow = Omit<RequestEvent, 'success'> & { success: number };

export class AgentRepository {
  constructor(private readonly db: Db) {}

  insert(agent: Agent, tokenHash: string): void {
    this.db.prepare(`INSERT INTO agents (id, name, description, token_prefix, token_hash,
      created_at, last_used_at, revoked_at)
      VALUES (@id, @name, @description, @tokenPrefix, @tokenHash, @createdAt, @lastUsedAt, @revokedAt)`)
      .run({ ...agent, tokenHash });
  }

  find(id: string): Agent | undefined {
    return this.db.prepare(`SELECT ${AGENT_COLUMNS} FROM agents WHERE id = ?`).get(id) as Agent | undefined;
  }

  findByPrefix(prefix: string): AgentRow | undefined {
    return this.db.prepare(`SELECT ${AGENT_COLUMNS} FROM agents WHERE token_prefix = ?`)
      .get(prefix) as AgentRow | undefined;
  }

  list(): Agent[] {
    return this.db.prepare(`SELECT ${AGENT_COLUMNS} FROM agents ORDER BY created_at DESC, rowid DESC`)
      .all() as Agent[];
  }

  touch(id: string, at: string): void {
    this.db.prepare('UPDATE agents SET last_used_at = ? WHERE id = ?').run(at, id);
  }

  revoke(id: string, at: string): boolean {
    return this.db.prepare(`UPDATE agents SET revoked_at = ?, last_used_at = COALESCE(last_used_at, ?)
      WHERE id = ? AND revoked_at IS NULL`).run(at, at, id).changes === 1;
  }

  permissions(agentId: string): AgentPermissionRow[] {
    return this.db.prepare(`SELECT ap.project_id AS projectId, ap.permission,
      ap.created_at AS createdAt, p.name AS projectName
      FROM agent_permissions ap JOIN projects p ON p.id = ap.project_id AND p.deleted_at IS NULL
      WHERE ap.agent_id = ? ORDER BY p.name COLLATE NOCASE`).all(agentId) as AgentPermissionRow[];
  }

  permission(agentId: string, projectId: string): AgentPermission | null {
    const row = this.db.prepare(`SELECT permission FROM agent_permissions
      WHERE agent_id = ? AND project_id = ?`).get(agentId, projectId) as { permission: AgentPermission } | undefined;
    return row?.permission ?? null;
  }

  grant(agentId: string, projectId: string, permission: AgentPermission, at: string): void {
    this.db.prepare(`INSERT INTO agent_permissions (agent_id, project_id, permission, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (agent_id, project_id) DO UPDATE SET permission = excluded.permission`).run(agentId, projectId, permission, at);
  }

  removePermission(agentId: string, projectId: string): boolean {
    return this.db.prepare('DELETE FROM agent_permissions WHERE agent_id = ? AND project_id = ?')
      .run(agentId, projectId).changes === 1;
  }

  /** One open connection per agent. Client details are kept from the first request. */
  connect(agentId: string, info: { clientName: string | null; clientVersion: string | null; protocolEra: string | null }, at: string): void {
    const open = this.db.prepare(`SELECT id FROM agent_connections
      WHERE agent_id = ? AND disconnected_at IS NULL`).get(agentId) as { id: string } | undefined;
    if (open) {
      this.db.prepare(`UPDATE agent_connections SET last_seen_at = ?,
        client_name = COALESCE(?, client_name), client_version = COALESCE(?, client_version),
        protocol_era = COALESCE(?, protocol_era) WHERE id = ?`)
        .run(at, info.clientName, info.clientVersion, info.protocolEra, open.id);
      return;
    }
    this.db.prepare(`INSERT INTO agent_connections (id, agent_id, client_name, client_version,
      protocol_era, connected_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), agentId, info.clientName, info.clientVersion, info.protocolEra, at, at);
  }

  /** Returns false when the agent has no open connection row. */
  touchConnection(agentId: string, at: string): boolean {
    return this.db.prepare(`UPDATE agent_connections SET last_seen_at = ?
      WHERE agent_id = ? AND disconnected_at IS NULL`).run(at, agentId).changes >= 1;
  }

  closeConnections(agentId: string, at: string): void {
    this.db.prepare(`UPDATE agent_connections SET disconnected_at = ?, last_seen_at = ?
      WHERE agent_id = ? AND disconnected_at IS NULL`).run(at, at, agentId);
  }

  connections(agentId: string, limit: number): AgentConnection[] {
    return this.db.prepare(`SELECT ${CONNECTION_COLUMNS} FROM agent_connections
      WHERE agent_id = ? ORDER BY connected_at DESC LIMIT ?`).all(agentId, limit) as AgentConnection[];
  }

  addEvent(event: RequestEvent): void {
    this.db.prepare(`INSERT INTO request_events (agent_id, project_id, kind, name, duration_ms,
      request_bytes, response_bytes, success, error, created_at)
      VALUES (@agentId, @projectId, @kind, @name, @durationMs, @requestBytes,
      @responseBytes, @success, @error, @createdAt)`)
      .run({ ...event, success: event.success ? 1 : 0 });
  }

  events(agentId: string, limit: number): RequestEvent[] {
    return (this.db.prepare(`SELECT id, agent_id AS agentId, project_id AS projectId, kind, name,
      duration_ms AS durationMs, request_bytes AS requestBytes, response_bytes AS responseBytes,
      success, error, created_at AS createdAt FROM request_events
      WHERE agent_id = ? ORDER BY id DESC LIMIT ?`).all(agentId, limit) as RequestEventRow[])
      .map((row) => ({ ...row, success: row.success === 1 }));
  }

  eventCount(agentId: string): number {
    return this.db.prepare('SELECT count(*) FROM request_events WHERE agent_id = ?')
      .pluck().get(agentId) as number;
  }
}
