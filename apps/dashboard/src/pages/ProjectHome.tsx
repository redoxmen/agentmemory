import { useState } from 'react';
import {
  ArrowRight, Bot, Brain, Calendar, Flag, Folder, ListTodo, Pencil, ShieldCheck, Trash2,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDate, formatDateTime, relativeTime } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { navigate } from '../lib/router';
import type { AgentDetails, Project } from '../lib/types';
import { useApp } from '../state/AppContext';
import { ActivityTable } from '../components/ActivityTable';
import { ProjectForm, type ProjectFormValues } from '../components/ProjectForm';
import {
  Badge, Button, ConfirmDialog, EmptyState, ErrorState, PageHeader, Panel, Skeleton, StatCard,
} from '../components/ui';

export function ProjectHomePage({ projectId }: { projectId: string }) {
  const { refreshProjects, notify } = useApp();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const data = useAsync(async () => {
    const dashboard = await api.dashboard();
    const summary = dashboard.projects.find((item) => item.id === projectId);
    if (!summary) throw new Error('Project not found. It may have been deleted.');
    const [activity, agents, checkpoints] = await Promise.all([
      api.activity(300),
      api.agents.list(),
      api.checkpoints.list(projectId, { limit: 200 }),
    ]);
    const details = await Promise.all(agents.filter((agent) => !agent.revokedAt).map((agent) => api.agents.details(agent.id)));
    return {
      summary,
      checkpoints,
      activity: activity.filter((event) => event.projectId === projectId),
      agents: details.filter((detail) => detail.permissions.some((permission) => permission.projectId === projectId)),
    };
  }, [projectId]);

  if (data.error) return <ErrorState error={data.error} retry={data.reload} />;
  if (data.loading || !data.data) {
    return <div className="page-stack"><Skeleton lines={3} /><div className="stats-grid">{Array.from({ length: 4 }, (_, i) => <div key={i} className="stat-card"><Skeleton lines={3} /></div>)}</div></div>;
  }

  const { summary, checkpoints, activity, agents } = data.data;
  const project = summary as Project;
  const active = checkpoints.filter((item) => item.status === 'active').length;

  const save = async (values: ProjectFormValues) => {
    setBusy(true);
    try {
      await api.projects.update(projectId, {
        name: values.name,
        description: values.description,
        folderPath: values.folderPath || null,
        techStack: values.techStack.split(',').map((item) => item.trim()).filter(Boolean),
      });
      setEditOpen(false);
      refreshProjects();
      data.reload();
      notify('success', 'Project updated');
    } catch (error) {
      notify('error', 'Could not update the project', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.projects.remove(projectId);
      refreshProjects();
      notify('success', 'Project deleted');
      navigate('projects');
    } catch (error) {
      notify('error', 'Could not delete the project', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Project overview"
        title={project.name}
        description={project.description || 'No description yet.'}
        actions={(
          <>
            <Button icon={Pencil} onClick={() => setEditOpen(true)}>Edit</Button>
            <Button variant="danger" icon={Trash2} onClick={() => setDeleteOpen(true)}>Delete</Button>
          </>
        )}
      />

      <div className="stats-grid">
        <StatCard icon={Brain} label="Active memories" value={summary.activeMemories} detail="Agents and owner" />
        <StatCard icon={ListTodo} label="Pending tasks" value={summary.pendingTasks} detail="Open or blocked" />
        <StatCard icon={Flag} label="Checkpoints" value={checkpoints.length} detail={`${active} active`} />
        <StatCard icon={Bot} label="Connected agents" value={agents.length} detail="With a permission" />
      </div>

      <div className="overview-grid">
        <div className="page-stack">
          <Panel title="Latest checkpoint" actions={<Button size="sm" variant="ghost" icon={ArrowRight} onClick={() => navigate('checkpoints', projectId)}>All checkpoints</Button>}>
            {summary.latestCheckpoint ? (
              <div className="checkpoint-summary">
                <div className="checkpoint-summary-head">
                  <a href={`#/projects/${projectId}/checkpoints/${summary.latestCheckpoint.id}`}>{summary.latestCheckpoint.title}</a>
                  <Badge tone={summary.latestCheckpoint.createdBy === 'owner' ? 'accent' : 'info'}>
                    {summary.latestCheckpoint.createdBy === 'owner' ? 'Owner' : 'Agent'}
                  </Badge>
                </div>
                <p>{summary.latestCheckpoint.summary}</p>
                <div className="meta-row">
                  <span><Calendar size={14} />{formatDateTime(summary.latestCheckpoint.createdAt)}</span>
                  {summary.latestCheckpoint.nextAction ? <span className="next-action">Next: {summary.latestCheckpoint.nextAction}</span> : null}
                </div>
              </div>
            ) : (
              <EmptyState icon={Flag} title="No checkpoint yet" body="A checkpoint saves the working state before a handover." />
            )}
          </Panel>

          <Panel title="Recent project activity" actions={<Button size="sm" variant="ghost" onClick={() => navigate('activity')}>All activity</Button>}>
            <ActivityTable events={activity.slice(0, 10)} showProject={false} compact />
          </Panel>
        </div>

        <aside className="page-stack">
          <Panel title="Project details">
            <dl className="key-values">
              <div><dt>Created</dt><dd>{formatDate(project.createdAt)}</dd></div>
              <div><dt>Updated</dt><dd>{relativeTime(project.updatedAt)}</dd></div>
              <div><dt>Folder</dt><dd className="mono truncate" title={project.folderPath ?? ''}>{project.folderPath ?? 'Not set'}</dd></div>
              <div><dt>Project id</dt><dd className="mono truncate" title={project.id}>{project.id}</dd></div>
            </dl>
            {project.folderPath ? (
              <div className="note"><Folder size={15} aria-hidden /><span>The folder is stored as text. AgentMemory does not read it.</span></div>
            ) : null}
            {project.techStack.length ? (
              <div className="chip-row">{project.techStack.map((item) => <span className="chip" key={item}>{item}</span>)}</div>
            ) : null}
          </Panel>

          <Panel title="Connected agents" actions={<Button size="sm" variant="ghost" onClick={() => navigate('agents')}>Manage</Button>}>
            {agents.length ? (
              <ul className="agent-mini-list">
                {agents.map((agent: AgentDetails) => {
                  const permission = agent.permissions.find((item) => item.projectId === projectId);
                  return (
                    <li key={agent.id}>
                      <div>
                        <strong>{agent.name}</strong>
                        <span>{agent.lastUsedAt ? `Last used ${relativeTime(agent.lastUsedAt)}` : 'Never used'}</span>
                      </div>
                      <Badge tone={permission?.permission === 'write' ? 'accent' : 'neutral'}>
                        <ShieldCheck size={12} aria-hidden /> {permission?.permission ?? 'none'}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            ) : <EmptyState icon={Bot} title="No agents" body="Create an agent and give it access to this project." />}
          </Panel>
        </aside>
      </div>

      <ProjectForm
        open={editOpen}
        project={project}
        busy={busy}
        onClose={() => setEditOpen(false)}
        onSubmit={save}
      />
      <ConfirmDialog
        open={deleteOpen}
        title="Delete project?"
        danger
        confirmLabel="Delete project"
        busy={busy}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={remove}
        body={<p><strong>{project.name}</strong> will be hidden from the dashboard and from agents. Its rows stay in SQLite.</p>}
      />
    </div>
  );
}
