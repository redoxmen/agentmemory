import { useEffect, useState } from 'react';
import {
  AlertTriangle, Bot, KeyRound, Plus, ShieldCheck, ShieldOff, XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime, relativeTime } from '../lib/format';
import { useAsync } from '../lib/hooks';
import type { ActivityEvent, Agent, AgentConnection, AgentDetails, Permission } from '../lib/types';
import { useApp } from '../state/AppContext';
import { ActivityTable } from '../components/ActivityTable';
import {
  Badge, Button, ConfirmDialog, CopyButton, EmptyState, ErrorState, Field, LoadingList,
  Modal, PageHeader, Panel, Select, TextArea, TextInput,
} from '../components/ui';

export function AgentsPage() {
  const { projects, notify, refreshProjects } = useApp();
  const agents = useAsync(() => api.agents.list(), []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createdToken, setCreatedToken] = useState<{ name: string; token: string } | null>(null);
  const [revoking, setRevoking] = useState<Agent | null>(null);
  const [busy, setBusy] = useState(false);

  const list = agents.data ?? [];
  const selected = list.find((agent) => agent.id === selectedId) ?? list[0] ?? null;

  useEffect(() => {
    if (!selectedId && list[0]) setSelectedId(list[0].id);
  }, [list, selectedId]);

  const details = useAsync(
    () => selected ? api.agents.details(selected.id) : Promise.resolve(null),
    [selected?.id],
  );
  const connections = useAsync(
    () => selected ? api.agents.connections(selected.id) : Promise.resolve([]),
    [selected?.id],
  );
  const activity = useAsync(() => api.activity(300), []);
  const agentEvents = (activity.data ?? []).filter((event) => event.agentId === selected?.id);

  const refresh = () => {
    agents.reload();
    details.reload();
    connections.reload();
    activity.reload();
  };

  const revoke = async () => {
    if (!revoking) return;
    setBusy(true);
    try {
      await api.agents.revoke(revoking.id);
      setRevoking(null);
      refresh();
      refreshProjects();
      notify('success', 'Agent revoked', 'Its next MCP request will fail.');
    } catch (error) {
      notify('error', 'Could not revoke the agent', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const changePermission = async (agent: AgentDetails, projectId: string, permission: Permission | '') => {
    try {
      if (permission === '') await api.agents.removePermission(agent.id, projectId);
      else await api.agents.setPermission(agent.id, projectId, permission);
      details.reload();
      refreshProjects();
      notify('success', permission === '' ? 'Permission removed' : `Permission set to ${permission}`);
    } catch (error) {
      notify('error', 'Could not change the permission', error instanceof Error ? error.message : undefined);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Agents"
        description="Each agent has its own token and per-project permissions. Tokens are shown once."
        actions={<Button variant="primary" icon={Plus} onClick={() => setCreateOpen(true)}>Create agent</Button>}
      />

      {agents.error ? <ErrorState error={agents.error} retry={agents.reload} /> : null}
      {agents.loading && !agents.data ? <Panel><LoadingList rows={4} /></Panel> : null}

      {!agents.loading && list.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Bot}
            title="No agents"
            body="Create an agent, give it project access, then connect a client through the MCP bridge."
            action={<Button variant="primary" icon={Plus} onClick={() => setCreateOpen(true)}>Create the first agent</Button>}
          />
        </Panel>
      ) : null}

      {list.length > 0 ? (
        <div className="agents-layout">
          <aside className="agent-list panel">
            <h2>Registered agents</h2>
            {list.map((agent) => (
              <button
                key={agent.id}
                type="button"
                className={selected?.id === agent.id ? 'agent-item active' : 'agent-item'}
                onClick={() => setSelectedId(agent.id)}
              >
                <div className="agent-avatar" aria-hidden>{agent.name.slice(0, 2).toUpperCase()}</div>
                <div className="agent-item-main">
                  <strong>{agent.name}</strong>
                  <span>{agent.lastUsedAt ? `Used ${relativeTime(agent.lastUsedAt)}` : 'Never used'}</span>
                </div>
                <Badge tone={agent.revokedAt ? 'danger' : 'success'}>{agent.revokedAt ? 'Revoked' : 'Live'}</Badge>
              </button>
            ))}
          </aside>

          <main className="agent-detail">
            {details.error ? <ErrorState error={details.error} retry={details.reload} /> : null}
            {!details.data ? <Panel><LoadingList rows={4} /></Panel> : (
              <AgentDetail
                agent={details.data}
                projects={projects}
                connections={connections.data ?? []}
                events={agentEvents}
                onPermission={changePermission}
                onRevoke={() => setRevoking(selected)}
              />
            )}
          </main>
        </div>
      ) : null}

      <CreateAgentModal
        open={createOpen}
        projects={projects}
        onClose={() => setCreateOpen(false)}
        onCreated={(agent, token) => {
          setCreateOpen(false);
          setCreatedToken({ name: agent.name, token });
          refresh();
          refreshProjects();
          setSelectedId(agent.id);
        }}
      />

      <Modal
        open={Boolean(createdToken)}
        title="Copy this agent token now"
        description="The token is shown only once. It is also stored in the agent credential file for the bridge."
        onClose={() => setCreatedToken(null)}
        width="620px"
        footer={<Button variant="primary" onClick={() => setCreatedToken(null)}>I saved it</Button>}
      >
        {createdToken ? (
          <div className="detail-stack">
            <div className="note note-warning">
              <AlertTriangle size={16} aria-hidden />
              <span>
                You cannot retrieve this token later. If you lose it, revoke the agent and create a new one.
                Do not put it in a client configuration file.
              </span>
            </div>
            <div className="token-box">
              <code>{createdToken.token}</code>
              <CopyButton value={createdToken.token} />
            </div>
            <dl className="key-values">
              <div><dt>Agent</dt><dd>{createdToken.name}</dd></div>
              <div><dt>Credential file</dt><dd className="mono">%LOCALAPPDATA%\AgentMemory\credentials\&lt;agent-id&gt;.json</dd></div>
            </dl>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={Boolean(revoking)}
        title="Revoke this agent?"
        danger
        confirmLabel="Revoke agent"
        busy={busy}
        onCancel={() => setRevoking(null)}
        onConfirm={revoke}
        body={(
          <p>
            <strong>{revoking?.name}</strong> will stop working immediately. The next MCP request fails.
            Its token cannot be restored. Create a new agent to replace it.
          </p>
        )}
      />
    </div>
  );
}

function AgentDetail({ agent, projects, connections, events, onPermission, onRevoke }: {
  agent: AgentDetails;
  projects: { id: string; name: string }[];
  connections: AgentConnection[];
  events: ActivityEvent[];
  onPermission: (agent: AgentDetails, projectId: string, permission: Permission | '') => void;
  onRevoke: () => void;
}) {
  const available = projects.filter((project) => !agent.permissions.some((item) => item.projectId === project.id));

  return (
    <div className="page-stack">
      <Panel>
        <div className="agent-head">
          <div className="agent-avatar large" aria-hidden>{agent.name.slice(0, 2).toUpperCase()}</div>
          <div className="agent-head-main">
            <div className="agent-title-row">
              <h2>{agent.name}</h2>
              <Badge tone={agent.revokedAt ? 'danger' : 'success'}>{agent.revokedAt ? 'Revoked' : 'Live'}</Badge>
            </div>
            <p className="muted">{agent.description || 'No description.'}</p>
            <div className="meta-row">
              <span>Created {formatDateTime(agent.createdAt)}</span>
              <span>Last used {relativeTime(agent.lastUsedAt)}</span>
              <span className="mono">Token prefix {agent.tokenPrefix}</span>
            </div>
          </div>
          {!agent.revokedAt ? (
            <Button variant="danger" icon={XCircle} onClick={onRevoke}>Revoke</Button>
          ) : null}
        </div>
        <div className="agent-metrics">
          <div><strong>{agent.permissions.length}</strong><span>Projects</span></div>
          <div><strong>{agent.connections}</strong><span>Connections</span></div>
          <div><strong>{agent.requests}</strong><span>Requests</span></div>
        </div>
        <div className="note">
          <KeyRound size={15} aria-hidden />
          <span>Existing tokens cannot be read by the dashboard. The credential file is never sent to the browser.</span>
        </div>
      </Panel>

      <Panel title="Project permissions">
        {agent.permissions.length ? (
          <ul className="permission-list">
            {agent.permissions.map((permission) => (
              <li key={permission.projectId}>
                <div>
                  <strong>{permission.projectName}</strong>
                  <span>Granted {formatDateTime(permission.createdAt)}</span>
                </div>
                <div className="row-actions">
                  <Select
                    aria-label={`Permission for ${permission.projectName}`}
                    value={permission.permission}
                    disabled={Boolean(agent.revokedAt)}
                    onChange={(event) => onPermission(agent, permission.projectId, event.target.value as Permission | '')}
                  >
                    <option value="read">Read</option>
                    <option value="write">Write</option>
                    {!agent.revokedAt ? <option value="">Remove access</option> : null}
                  </Select>
                  <Badge tone={permission.permission === 'write' ? 'accent' : 'neutral'}>
                    {permission.permission === 'write' ? <ShieldCheck size={12} aria-hidden /> : <ShieldOff size={12} aria-hidden />}
                    {permission.permission}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        ) : <EmptyState icon={ShieldOff} title="No project access" body="This agent cannot read or write any project." />}

        {available.length && !agent.revokedAt ? (
          <div className="add-permission">
            <Field label="Add project access" htmlFor="add-permission-project">
              <Select
                id="add-permission-project"
                defaultValue=""
                onChange={(event) => {
                  if (event.target.value) onPermission(agent, event.target.value, 'read');
                  event.target.value = '';
                }}
              >
                <option value="">Choose a project</option>
                {available.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </Select>
            </Field>
          </div>
        ) : null}
      </Panel>

      <Panel title="Connections">
        {connections.length === 0 ? <EmptyState icon={Bot} title="No connections" body="A connection appears after the agent makes its first MCP request." /> : (
          <div className="table-scroll">
            <table className="data-table compact">
              <thead><tr><th>Client</th><th>Protocol</th><th>Connected</th><th>Last seen</th><th>State</th></tr></thead>
              <tbody>
                {connections.map((connection) => (
                  <tr key={connection.id}>
                    <td>{connection.clientName ?? 'Unknown client'}{connection.clientVersion ? ` ${connection.clientVersion}` : ''}</td>
                    <td>{connection.protocolEra ?? '—'}</td>
                    <td>{formatDateTime(connection.connectedAt)}</td>
                    <td>{relativeTime(connection.lastSeenAt)}</td>
                    <td><Badge tone={connection.disconnectedAt ? 'neutral' : 'success'}>{connection.disconnectedAt ? 'Closed' : 'Open'}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Recent agent activity">
        <ActivityTable events={events.slice(0, 10)} showProject compact />
      </Panel>
    </div>
  );
}

function CreateAgentModal({ open, projects, onClose, onCreated }: {
  open: boolean;
  projects: { id: string; name: string }[];
  onClose: () => void;
  onCreated: (agent: Agent, token: string) => void;
}) {
  const { notify } = useApp();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [permissions, setPermissions] = useState<Record<string, '' | Permission>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(''); setDescription(''); setPermissions({}); setError('');
  }, [open]);

  const submit = async () => {
    if (!name.trim()) { setError('An agent name is required.'); return; }
    setBusy(true);
    try {
      const granted = Object.entries(permissions)
        .filter(([, permission]) => permission === 'read' || permission === 'write')
        .map(([projectId, permission]) => ({ projectId, permission: permission as Permission }));
      const result = await api.agents.create({ name: name.trim(), description: description.trim(), permissions: granted });
      onCreated(result.agent, result.token);
      notify('success', 'Agent created', 'Copy the token now. It is shown once.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create the agent.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Create an agent"
      description="Choose project access now. You can change it later."
      onClose={onClose}
      width="640px"
      footer={(
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={submit}>Create agent</Button>
        </>
      )}
    >
      <div className="form-stack">
        <Field label="Name" error={error || undefined} htmlFor="agent-name">
          <TextInput id="agent-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} placeholder="Claude Code" />
        </Field>
        <Field label="Description" htmlFor="agent-description">
          <TextArea id="agent-description" rows={2} value={description} onChange={(event) => setDescription(event.target.value)} maxLength={4000} />
        </Field>
        <div className="permission-editor">
          <h3>Project access</h3>
          {projects.length === 0 ? <p className="muted">Create a project first.</p> : projects.map((project) => (
            <div className="permission-row" key={project.id}>
              <span>{project.name}</span>
              <Select
                aria-label={`Access to ${project.name}`}
                value={permissions[project.id] ?? ''}
                onChange={(event) => setPermissions({ ...permissions, [project.id]: event.target.value as '' | Permission })}
              >
                <option value="">No access</option>
                <option value="read">Read</option>
                <option value="write">Write</option>
              </Select>
            </div>
          ))}
        </div>
        <div className="note note-warning">
          <AlertTriangle size={15} aria-hidden />
          <span>The new token is shown once. Do not put it in a client configuration.</span>
        </div>
      </div>
    </Modal>
  );
}
