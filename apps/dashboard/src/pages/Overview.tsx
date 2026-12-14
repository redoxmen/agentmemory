import {
  Activity, ArrowRight, Bot, Brain, CheckCircle2, CircleAlert, FolderKanban,
  ListTodo, Server, Boxes, ArrowRightLeft, Flag,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime, formatUptime, relativeTime } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { navigate } from '../lib/router';
import { useApp } from '../state/AppContext';
import { ActivityTable } from '../components/ActivityTable';
import {
  Badge, Button, Dot, EmptyState, ErrorState, LoadingList, PageHeader, Panel, Skeleton, StatCard,
} from '../components/ui';

export function OverviewPage() {
  const dashboard = useAsync(() => api.dashboard(), []);
  const embeddings = useAsync(() => api.embeddings.status(), []);
  const { online, status, statusError, refreshStatus } = useApp();

  if (dashboard.error) return <ErrorState error={dashboard.error} retry={dashboard.reload} />;
  const data = dashboard.data;
  const totals = data?.totals;

  return (
    <div className="page-stack">
      <PageHeader
        title="Dashboard"
        description="One local memory for every coding agent. These numbers come from the running backend."
        actions={<Button icon={FolderKanban} onClick={() => navigate('projects')}>Projects</Button>}
      />

      {dashboard.loading && !data ? (
        <div className="stats-grid">{Array.from({ length: 4 }, (_, index) => (
          <div className="stat-card" key={index}><Skeleton lines={3} /></div>
        ))}</div>
      ) : (
        <div className="stats-grid">
          <StatCard icon={FolderKanban} label="Projects" value={totals?.projects ?? 0}
            detail="Live projects" onClick={() => navigate('projects')} />
          <StatCard icon={Brain} label="Active memories" value={totals?.activeMemories ?? 0}
            detail="Not outdated or superseded" onClick={() => navigate('projects')} />
          <StatCard icon={ListTodo} label="Pending tasks" value={totals?.pendingTasks ?? 0}
            detail="Todo, in progress or blocked" onClick={() => navigate('projects')} />
          <StatCard icon={Bot} label="Active agents" value={totals?.activeAgents ?? 0}
            detail={`${totals?.liveAgents ?? 0} live agents`} onClick={() => navigate('agents')} />
        </div>
      )}

      {data && data.projects.length === 0 ? (
        <Panel>
          <EmptyState
            icon={FolderKanban}
            title="No projects yet"
            body="Create a project, then create an agent. Agents share the project through MCP."
            action={<Button variant="primary" onClick={() => navigate('projects')}>Create a project</Button>}
          />
        </Panel>
      ) : null}

      <div className="overview-grid">
        <div className="page-stack">
          <Panel
            title="Recent activity"
            actions={<Button variant="ghost" size="sm" icon={Activity} onClick={() => navigate('activity')}>All activity</Button>}
          >
            {dashboard.loading && !data ? <LoadingList rows={3} /> : (
              <ActivityTable events={data?.recentActivity ?? []} compact />
            )}
          </Panel>

          <div className="two-column">
            <Panel
              title="Recent checkpoints"
              actions={<Flag size={15} className="muted-icon" aria-hidden />}
            >
              {data?.recentCheckpoints.length ? (
                <ul className="link-list">
                  {data.recentCheckpoints.map((item) => (
                    <li key={item.id}>
                      <a href={`#/projects/${item.projectId}/checkpoints/${item.id}`}>
                        <span className="link-list-title">{item.title}</span>
                        <span className="link-list-meta">{item.projectName} · {relativeTime(item.createdAt)}</span>
                      </a>
                      <Badge tone={item.status === 'active' ? 'success' : 'neutral'}>{item.status}</Badge>
                    </li>
                  ))}
                </ul>
              ) : <EmptyState icon={Flag} title="No checkpoints" body="Agents create checkpoints to save a working state." />}
            </Panel>

            <Panel
              title="Recent handovers"
              actions={<ArrowRightLeft size={15} className="muted-icon" aria-hidden />}
            >
              {data?.recentHandovers.length ? (
                <ul className="link-list">
                  {data.recentHandovers.map((item) => (
                    <li key={item.id}>
                      <a href={`#/projects/${item.projectId}/handovers/${item.id}`}>
                        <span className="link-list-title">{item.projectName}</span>
                        <span className="link-list-meta">
                          For checkpoint {item.checkpointId.slice(0, 8)} · {relativeTime(item.createdAt)}
                        </span>
                      </a>
                      <Badge tone={item.createdBy === 'owner' ? 'accent' : 'info'}>{item.createdBy}</Badge>
                    </li>
                  ))}
                </ul>
              ) : <EmptyState icon={ArrowRightLeft} title="No handovers" body="A handover gives the next agent a snapshot of the work." />}
            </Panel>
          </div>
        </div>

        <aside className="page-stack">
          <Panel title="Backend" actions={<Server size={15} className="muted-icon" aria-hidden />}>
            <div className="status-block">
              <div className="status-line">
                <Dot tone={online ? 'success' : 'danger'} />
                <strong>{online ? 'Healthy' : 'Unreachable'}</strong>
              </div>
              {status ? (
                <dl className="key-values">
                  <div><dt>Version</dt><dd>{status.version}</dd></div>
                  <div><dt>Node</dt><dd className="mono">{status.node}</dd></div>
                  <div><dt>API port</dt><dd className="mono">{status.apiPort ?? '—'}</dd></div>
                  <div><dt>MCP port</dt><dd className="mono">{status.mcpPort ?? '—'}</dd></div>
                  <div><dt>Uptime</dt><dd>{formatUptime(status.uptimeSeconds)}</dd></div>
                </dl>
              ) : statusError ? (
                <ErrorState error={statusError} retry={refreshStatus} compact />
              ) : <Skeleton lines={4} />}
            </div>
            <Button className="full-width" size="sm" variant="ghost" icon={ArrowRight} onClick={() => navigate('settings')}>
              Open system settings
            </Button>
          </Panel>

          <Panel title="Embeddings" actions={<Boxes size={15} className="muted-icon" aria-hidden />}>
            {embeddings.error ? <ErrorState error={embeddings.error} retry={embeddings.reload} compact />
              : !embeddings.data ? <Skeleton lines={3} />
                : !embeddings.data.enabled ? (
                  <div className="note"><CircleAlert size={15} aria-hidden /><span>Embeddings are off. Keyword search still works.</span></div>
                ) : (
                  <div className="status-block">
                    <div className="status-line">
                      <Dot tone={embeddings.data.provider.reachable ? 'success' : 'warning'} />
                      <strong>{embeddings.data.provider.reachable ? 'Provider reachable' : 'Provider offline'}</strong>
                    </div>
                    <dl className="key-values">
                      <div><dt>Provider</dt><dd>{embeddings.data.provider.name ?? '—'}</dd></div>
                      <div><dt>Model</dt><dd className="truncate" title={embeddings.data.provider.model}>{embeddings.data.provider.model ?? '—'}</dd></div>
                      <div><dt>Index</dt><dd>{embeddings.data.index?.status ?? 'None'}</dd></div>
                      <div><dt>Indexed</dt><dd>{embeddings.data.index?.items ?? 0}</dd></div>
                    </dl>
                    {embeddings.data.index?.jobs ? (
                      <div className="job-row">
                        <Badge tone={embeddings.data.index.jobs.pending ? 'warning' : 'neutral'}>
                          {embeddings.data.index.jobs.pending} pending
                        </Badge>
                        <Badge tone={embeddings.data.index.jobs.failed ? 'danger' : 'neutral'}>
                          {embeddings.data.index.jobs.failed} failed
                        </Badge>
                      </div>
                    ) : null}
                  </div>
                )}
            <Button className="full-width" size="sm" variant="ghost" icon={ArrowRight} onClick={() => navigate('embeddings')}>
              Manage embeddings
            </Button>
          </Panel>

          <Panel title="Quick actions">
            <div className="quick-actions">
              <button type="button" onClick={() => navigate('agents')}><Bot size={16} />Create or revoke an agent<ArrowRight size={14} /></button>
              <button type="button" onClick={() => navigate('connections')}><CheckCircle2 size={16} />Connect a coding agent<ArrowRight size={14} /></button>
              <button type="button" onClick={() => navigate('activity')}><Activity size={16} />Inspect MCP traffic<ArrowRight size={14} /></button>
            </div>
          </Panel>
        </aside>
      </div>

      {data ? (
        <p className="page-footnote">
          Snapshot generated {formatDateTime(data.generatedAt)}. Counts cover live projects only.
        </p>
      ) : null}
    </div>
  );
}
