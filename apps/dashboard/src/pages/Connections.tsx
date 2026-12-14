import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Cable, CheckCircle2, Copy, FileCode2, Info, Laptop, ShieldCheck, Terminal,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatJson } from '../lib/format';
import { useAsync } from '../lib/hooks';
import type { AgentDetails, BridgeInfo } from '../lib/types';
import { useApp } from '../state/AppContext';
import {
  Badge, Button, CopyButton, EmptyState, ErrorState, LoadingList, PageHeader, Panel, Tabs,
} from '../components/ui';

type Client = 'claude-desktop' | 'claude-code' | 'opencode';

const CLIENT_LABELS: Record<Client, string> = {
  'claude-desktop': 'Claude Desktop',
  'claude-code': 'Claude Code',
  opencode: 'OpenCode',
};

function configFor(client: Client, agentId: string, bridge: BridgeInfo): string {
  if (!bridge.available || !bridge.nodePath || !bridge.bridgePath) return '';
  if (client === 'opencode') {
    return formatJson({
      mcp: {
        servers: {
          agentmemory: {
            type: 'local',
            command: [bridge.nodePath, bridge.bridgePath, '--agent', agentId],
          },
        },
      },
    });
  }
  if (client === 'claude-code') {
    return formatJson({
      mcpServers: {
        agentmemory: { type: 'stdio', command: bridge.nodePath, args: [bridge.bridgePath, '--agent', agentId] },
      },
    });
  }
  return formatJson({
    mcpServers: {
      agentmemory: { command: bridge.nodePath, args: [bridge.bridgePath, '--agent', agentId] },
    },
  });
}

const CLIENT_HELP: Record<Client, { location: string; steps: string[] }> = {
  'claude-desktop': {
    location: 'Settings → Developer → Edit Config, usually %APPDATA%\\Claude\\claude_desktop_config.json',
    steps: [
      'Open the Claude Desktop config file.',
      'Add the agentmemory entry under mcpServers.',
      'Restart Claude Desktop.',
      'Approve the server if the client asks.',
    ],
  },
  'claude-code': {
    location: 'Project file .mcp.json, or ~/.claude.json for user scope',
    steps: [
      'Save .mcp.json in the project root.',
      'Start a new Claude Code session in that project.',
      'Approve the project server when Claude Code asks.',
      'Check /mcp for the connection state.',
    ],
  },
  opencode: {
    location: 'opencode.jsonc in the project, or ~/.config/opencode/opencode.jsonc globally',
    steps: [
      'Add the server under mcp.servers.',
      'Keep the command array in the order shown.',
      'Restart OpenCode.',
      'Check the MCP panel for the server state.',
    ],
  },
};

export function ConnectionsPage() {
  const { online } = useApp();
  const agents = useAsync(() => api.agents.list(), []);
  const bridge = useAsync(() => api.bridgeInfo(), []);
  const [agentId, setAgentId] = useState('');
  const [client, setClient] = useState<Client>('claude-desktop');
  const [copied, setCopied] = useState<Client | null>(null);
  const [markCopied, setMarkCopied] = useState(false);

  const live = (agents.data ?? []).filter((agent) => !agent.revokedAt);
  const selected = live.find((agent) => agent.id === agentId) ?? live[0] ?? null;

  useEffect(() => {
    if (!agentId && live[0]) setAgentId(live[0].id);
  }, [agentId, live]);

  const details = useAsync(
    () => selected ? api.agents.details(selected.id) : Promise.resolve(null),
    [selected?.id],
  );

  const config = useMemo(
    () => selected && bridge.data ? configFor(client, selected.id, bridge.data) : '',
    [client, selected, bridge.data],
  );

  const copy = async () => {
    if (!config) return;
    try {
      await navigator.clipboard.writeText(config);
      setCopied(client);
      setMarkCopied(true);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setCopied(null);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="MCP Connections"
        description="Generate a client configuration for the packaged bridge. AgentMemory never writes client files."
        actions={<Badge tone={online ? 'success' : 'danger'}>{online ? 'Backend connected' : 'Backend offline'}</Badge>}
      />

      {agents.error ? <ErrorState error={agents.error} retry={agents.reload} /> : null}
      {agents.loading && !agents.data ? <Panel><LoadingList rows={3} /></Panel> : null}

      {!agents.loading && live.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Cable}
            title="No live agents"
            body="Create an agent first. Its token is stored in the credential file; the configuration uses only its id."
            action={<Button variant="primary" onClick={() => { window.location.hash = '#/agents'; }}>Go to Agents</Button>}
          />
        </Panel>
      ) : null}

      {live.length > 0 ? (
        <div className="connections-grid">
          <Panel title="Connection">
            <div className="form-stack">
              <div className="field">
                <label htmlFor="connection-agent">Agent</label>
                <select id="connection-agent" className="input select" value={selected?.id ?? ''} onChange={(event) => setAgentId(event.target.value)}>
                  {live.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select>
              </div>
              <div className="status-list">
                <StatusRow label="Backend" ok={online} detail={online ? 'Reachable on the local API' : 'Not reachable'} />
                <StatusRow
                  label="Bridge files"
                  ok={Boolean(bridge.data?.available)}
                  detail={bridge.data?.available ? 'Packaged Node and bridge found' : (bridge.data?.reason ?? 'Checking…')}
                />
                <StatusRow label="Configuration" ok={Boolean(config)} detail={config ? 'Generated below. Not installed.' : 'Path detection unavailable'} />
                <StatusRow
                  label="Copied"
                  ok={markCopied}
                  detail={markCopied ? 'Copied in this session. Installation is still your action.' : 'Not copied yet'}
                  neutral={!markCopied}
                />
                <div className="status-row">
                  <AlertTriangle size={15} aria-hidden />
                  <div><strong>Installed and tested</strong><span>Not verified by AgentMemory. Check the client itself.</span></div>
                  <Badge tone="warning">Unverified</Badge>
                </div>
              </div>
              {details.data ? <Permissions agent={details.data} /> : null}
            </div>
          </Panel>

          <Panel
            title="Client configuration"
            actions={(
              <div className="row-actions">
                <Button size="sm" icon={copied === client ? CheckCircle2 : Copy} onClick={copy} disabled={!config}>
                  {copied === client ? 'Copied' : 'Copy'}
                </Button>
                <CopyButton value={config} label="Copy raw" />
              </div>
            )}
          >
            <Tabs
              value={client}
              onChange={(value) => { setClient(value); setMarkCopied(false); }}
              tabs={(['claude-desktop', 'claude-code', 'opencode'] as Client[]).map((id) => ({ id, label: CLIENT_LABELS[id] }))}
            />
            {!bridge.data ? <LoadingList rows={3} /> : !bridge.data.available ? (
              <div className="note note-warning">
                <Info size={16} aria-hidden />
                <span>{bridge.data.reason ?? 'Start the packaged dashboard to detect the bridge paths.'}</span>
              </div>
            ) : null}
            {config ? (
              <>
                <div className="code-block"><code>{config}</code></div>
                <div className="config-meta">
                  <span><ShieldCheck size={14} aria-hidden /> No token in this configuration.</span>
                  <span><FileCode2 size={14} aria-hidden /> Agent id: <code>{selected?.id}</code></span>
                </div>
              </>
            ) : (
              <div className="empty-code">Configuration is unavailable until the packaged paths are detected.</div>
            )}
            <div className="client-help">
              <h3><Laptop size={15} aria-hidden /> Where this goes</h3>
              <p className="mono path-text">{CLIENT_HELP[client].location}</p>
              <ol>
                {CLIENT_HELP[client].steps.map((step) => <li key={step}>{step}</li>)}
              </ol>
            </div>
          </Panel>

          <Panel title="Bridge status">
            <dl className="key-values">
              <div><dt>Packaged Node</dt><dd className="mono truncate">{bridge.data?.nodePath ?? 'Not detected'}</dd></div>
              <div><dt>Bridge entry</dt><dd className="mono truncate">{bridge.data?.bridgePath ?? 'Not detected'}</dd></div>
              <div><dt>Package root</dt><dd className="mono truncate">{bridge.data?.packageRoot ?? 'Not detected'}</dd></div>
            </dl>
            <div className="note">
              <Terminal size={15} aria-hidden />
              <span>
                The client starts the bridge. The bridge discovers or starts the backend, verifies it,
                and reads the agent credential file. Closing the client does not stop the backend.
              </span>
            </div>
            <div className="note note-warning">
              <AlertTriangle size={15} aria-hidden />
              <span>
                Configuration generated is not the same as connected. This page never claims a working
                connection. Test it in the client and check its MCP status.
              </span>
            </div>
          </Panel>
        </div>
      ) : null}
    </div>
  );
}

function StatusRow({ label, ok, detail, neutral }: { label: string; ok: boolean; detail: string; neutral?: boolean }) {
  return (
    <div className="status-row">
      {neutral ? <Info size={15} aria-hidden /> : ok ? <CheckCircle2 size={15} className="text-success" aria-hidden /> : <AlertTriangle size={15} className="text-warning" aria-hidden />}
      <div><strong>{label}</strong><span>{detail}</span></div>
      <Badge tone={neutral ? 'neutral' : ok ? 'success' : 'warning'}>{neutral ? 'Pending' : ok ? 'Ready' : 'Attention'}</Badge>
    </div>
  );
}

function Permissions({ agent }: { agent: AgentDetails }) {
  return (
    <div className="connection-permissions">
      <h3>Project permissions</h3>
      {agent.permissions.length === 0 ? <p className="muted">No project access. The agent cannot read or write.</p> : (
        <ul>
          {agent.permissions.map((permission) => (
            <li key={permission.projectId}>
              <span>{permission.projectName}</span>
              <Badge tone={permission.permission === 'write' ? 'accent' : 'neutral'}>{permission.permission}</Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
