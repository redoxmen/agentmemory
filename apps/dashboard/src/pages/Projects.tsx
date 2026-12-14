import { useState } from 'react';
import { Bot, Brain, FolderKanban, ListTodo, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { formatDate, relativeTime } from '../lib/format';
import { useAsync } from '../lib/hooks';
import type { Project } from '../lib/types';
import { useApp } from '../state/AppContext';
import { ProjectForm, type ProjectFormValues } from '../components/ProjectForm';
import {
  Button, ConfirmDialog, EmptyState, ErrorState, PageHeader, Panel, SearchInput, Skeleton,
} from '../components/ui';

export function ProjectsPage() {
  const dashboard = useAsync(() => api.dashboard(), []);
  const { refreshProjects, notify } = useApp();
  const [search, setSearch] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);

  const projects = dashboard.data?.projects ?? [];
  const filtered = projects.filter((project) =>
    `${project.name} ${project.description} ${project.techStack.join(' ')}`
      .toLowerCase().includes(search.trim().toLowerCase()));

  const openCreate = () => { setEditing(null); setFormOpen(true); };
  const openEdit = (project: Project) => { setEditing(project); setFormOpen(true); };

  const submit = async (values: ProjectFormValues) => {
    setBusy(true);
    try {
      const body = {
        name: values.name,
        description: values.description,
        folderPath: values.folderPath || null,
        techStack: values.techStack.split(',').map((item) => item.trim()).filter(Boolean),
      };
      if (editing) await api.projects.update(editing.id, body);
      else await api.projects.create(body);
      setFormOpen(false);
      setEditing(null);
      refreshProjects();
      dashboard.reload();
      notify('success', editing ? 'Project updated' : 'Project created');
    } catch (error) {
      notify('error', 'Could not save the project', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.projects.remove(deleting.id);
      setDeleting(null);
      refreshProjects();
      dashboard.reload();
      notify('success', 'Project deleted', 'Its rows stay in the database but are hidden.');
    } catch (error) {
      notify('error', 'Could not delete the project', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Projects"
        description="Each project has its own memories, tasks, decisions, checkpoints and agents."
        actions={<Button variant="primary" icon={Plus} onClick={openCreate}>New project</Button>}
      />

      <div className="toolbar">
        <SearchInput value={search} onChange={setSearch} placeholder="Filter projects" label="Filter projects" />
        <span className="toolbar-count">{filtered.length} of {projects.length}</span>
      </div>

      {dashboard.error ? <ErrorState error={dashboard.error} retry={dashboard.reload} /> : null}
      {dashboard.loading && !dashboard.data ? (
        <div className="project-grid">{Array.from({ length: 4 }, (_, index) => (
          <div className="project-card" key={index}><Skeleton lines={5} /></div>
        ))}</div>
      ) : null}

      {!dashboard.loading && projects.length === 0 ? (
        <Panel>
          <EmptyState
            icon={FolderKanban}
            title="Start with a project"
            body="A project is the shared context that agents read and write. No folder is scanned."
            action={<Button variant="primary" icon={Plus} onClick={openCreate}>Create the first project</Button>}
          />
        </Panel>
      ) : null}

      {filtered.length > 0 ? (
        <div className="project-grid">
          {filtered.map((project) => (
            <article className="project-card" key={project.id}>
              <div className="project-card-head">
                <div className="project-avatar" aria-hidden>{project.name.slice(0, 2).toUpperCase()}</div>
                <div className="project-card-title">
                  <a href={`#/projects/${project.id}/overview`}>{project.name}</a>
                  <span>Created {formatDate(project.createdAt)}</span>
                </div>
                <div className="row-actions">
                  <Button size="sm" variant="ghost" icon={Pencil} onClick={() => openEdit(project)} aria-label={`Edit ${project.name}`} />
                  <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setDeleting(project)} aria-label={`Delete ${project.name}`} />
                </div>
              </div>
              <p className="project-description">{project.description || 'No description.'}</p>
              {project.folderPath ? <code className="path-text" title={project.folderPath}>{project.folderPath}</code> : null}
              <div className="project-metrics">
                <span><Brain size={14} />{project.activeMemories} memories</span>
                <span><ListTodo size={14} />{project.pendingTasks} pending</span>
                <span><Bot size={14} />{project.agents} agents</span>
              </div>
              <div className="project-card-foot">
                <span className="muted">
                  {project.latestCheckpoint
                    ? <>Latest: {project.latestCheckpoint.title} · {relativeTime(project.latestCheckpoint.createdAt)}</>
                    : 'No checkpoint yet'}
                </span>
                <a className="text-link" href={`#/projects/${project.id}/overview`}>Open project</a>
              </div>
            </article>
          ))}
        </div>
      ) : null}

      {filtered.length === 0 && projects.length > 0 ? (
        <EmptyState icon={FolderKanban} title="No matching projects" body="Change the filter text." />
      ) : null}

      <ProjectForm
        open={formOpen}
        project={editing}
        busy={busy}
        onClose={() => { setFormOpen(false); setEditing(null); }}
        onSubmit={submit}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete project?"
        danger
        confirmLabel="Delete project"
        busy={busy}
        onCancel={() => setDeleting(null)}
        onConfirm={remove}
        body={(
          <p>
            <strong>{deleting?.name}</strong> will be hidden. Its memories, checkpoints and handovers stay
            in the database, but the dashboard and agents can no longer reach them.
          </p>
        )}
      />
    </div>
  );
}
