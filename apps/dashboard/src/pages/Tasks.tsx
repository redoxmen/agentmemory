import { useEffect, useMemo, useState } from 'react';
import { ListTodo, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { formatDate, titleCase } from '../lib/format';
import { useAsync } from '../lib/hooks';
import type { Task, TaskStatus } from '../lib/types';
import { useApp } from '../state/AppContext';
import {
  Badge, Button, ConfirmDialog, EmptyState, ErrorState, Field, LoadingList, Modal, PageHeader,
  Panel, Priority, SearchInput, Select, Tabs, TextArea, TextInput,
} from '../components/ui';

const STATUSES: TaskStatus[] = ['todo', 'in_progress', 'blocked', 'done', 'cancelled'];
const OPEN: TaskStatus[] = ['todo', 'in_progress', 'blocked'];

type View = 'open' | 'done' | 'all';
type FormMode = 'create' | 'edit';

interface TaskForm {
  title: string;
  description: string;
  status: TaskStatus;
  priority: number;
}

const blank: TaskForm = { title: '', description: '', status: 'todo', priority: 3 };

export function TasksPage({ projectId, focusId }: { projectId: string; focusId: string | null }) {
  const { notify } = useApp();
  const [view, setView] = useState<View>('open');
  const [search, setSearch] = useState('');
  const [priority, setPriority] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<FormMode>('create');
  const [editing, setEditing] = useState<Task | null>(null);
  const [form, setForm] = useState<TaskForm>(blank);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Task | null>(null);

  const data = useAsync(() => api.tasks.list(projectId, { limit: 200 }), [projectId]);

  useEffect(() => {
    if (!focusId || !data.data) return;
    const task = data.data.find((item) => item.id === focusId);
    if (task) openEdit(task);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, data.data]);

  const filtered = useMemo(() => {
    let rows = [...(data.data ?? [])];
    if (view === 'open') rows = rows.filter((task) => OPEN.includes(task.status));
    if (view === 'done') rows = rows.filter((task) => task.status === 'done' || task.status === 'cancelled');
    if (priority) rows = rows.filter((task) => task.priority === Number(priority));
    const term = search.trim().toLowerCase();
    if (term) rows = rows.filter((task) => `${task.title} ${task.description}`.toLowerCase().includes(term));
    return rows;
  }, [data.data, view, priority, search]);

  const counts = useMemo(() => {
    const rows = data.data ?? [];
    return {
      open: rows.filter((task) => OPEN.includes(task.status)).length,
      done: rows.filter((task) => task.status === 'done' || task.status === 'cancelled').length,
      all: rows.length,
    };
  }, [data.data]);

  const openCreate = () => {
    setFormMode('create');
    setEditing(null);
    setForm(blank);
    setError('');
    setFormOpen(true);
  };

  function openEdit(task: Task) {
    setFormMode('edit');
    setEditing(task);
    setForm({ title: task.title, description: task.description, status: task.status, priority: task.priority });
    setError('');
    setFormOpen(true);
  }

  const submit = async () => {
    if (!form.title.trim()) { setError('A task title is required.'); return; }
    setBusy(true);
    try {
      const body = {
        title: form.title.trim(), description: form.description.trim(),
        status: form.status, priority: form.priority,
      };
      if (formMode === 'create') await api.tasks.create(projectId, body);
      else if (editing) await api.tasks.update(editing.id, body);
      setFormOpen(false);
      data.reload();
      notify('success', formMode === 'create' ? 'Task created' : 'Task updated');
    } catch (reason) {
      notify('error', 'Could not save the task', reason instanceof Error ? reason.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const changeStatus = async (task: Task, status: TaskStatus) => {
    try {
      await api.tasks.update(task.id, { status });
      data.reload();
      notify('success', 'Task status updated');
    } catch (reason) {
      notify('error', 'Could not update the task', reason instanceof Error ? reason.message : undefined);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.tasks.remove(deleting.id);
      setDeleting(null);
      data.reload();
      notify('success', 'Task deleted');
    } catch (reason) {
      notify('error', 'Could not delete the task', reason instanceof Error ? reason.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Tasks"
        description="Work that remains. Agents update the same tasks you see here."
        actions={<Button variant="primary" icon={Plus} onClick={openCreate}>New task</Button>}
      />

      <div className="filter-bar">
        <Tabs
          value={view}
          onChange={setView}
          tabs={[
            { id: 'open', label: 'Open', count: counts.open },
            { id: 'done', label: 'Completed', count: counts.done },
            { id: 'all', label: 'All', count: counts.all },
          ]}
        />
        <SearchInput value={search} onChange={setSearch} placeholder="Search tasks" label="Search tasks" />
        <Select aria-label="Filter by priority" value={priority} onChange={(event) => setPriority(event.target.value)}>
          <option value="">All priorities</option>
          {[5, 4, 3, 2, 1].map((value) => <option key={value} value={value}>Priority {value}</option>)}
        </Select>
      </div>

      {data.error ? <ErrorState error={data.error} retry={data.reload} /> : null}
      {data.loading && !data.data ? <Panel><LoadingList rows={4} /></Panel> : null}

      {!data.loading && filtered.length === 0 ? (
        <Panel>
          <EmptyState
            icon={ListTodo}
            title={view === 'done' ? 'No completed tasks' : 'No tasks match'}
            body="Tasks use the existing backend task system. No second list is created here."
            action={view !== 'done' ? <Button variant="primary" icon={Plus} onClick={openCreate}>Add a task</Button> : undefined}
          />
        </Panel>
      ) : null}

      <div className="task-list">
        {filtered.map((task) => (
          <article key={task.id} className={`task-row ${task.status === 'done' ? 'task-done' : ''}`}>
            <div className="task-main">
              <div className="task-title-row">
                <button type="button" className="task-title" onClick={() => openEdit(task)}>{task.title}</button>
                <Badge tone={task.status === 'blocked' ? 'danger' : task.status === 'done' ? 'success' : task.status === 'in_progress' ? 'info' : 'neutral'}>
                  {titleCase(task.status)}
                </Badge>
                <Priority value={task.priority} />
              </div>
              {task.description ? <p className="task-description">{task.description}</p> : null}
              <div className="task-meta">
                <span>Created {formatDate(task.createdAt)}</span>
                {task.completedAt ? <span>Completed {formatDate(task.completedAt)}</span> : null}
              </div>
            </div>
            <div className="task-actions">
              <Select
                aria-label={`Status for ${task.title}`}
                value={task.status}
                onChange={(event) => changeStatus(task, event.target.value as TaskStatus)}
              >
                {STATUSES.map((status) => <option key={status} value={status}>{titleCase(status)}</option>)}
              </Select>
              <Button size="sm" variant="ghost" icon={Pencil} onClick={() => openEdit(task)} aria-label={`Edit ${task.title}`} />
              <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setDeleting(task)} aria-label={`Delete ${task.title}`} />
            </div>
          </article>
        ))}
      </div>

      <Modal
        open={formOpen}
        title={formMode === 'create' ? 'New task' : 'Edit task'}
        onClose={() => setFormOpen(false)}
        footer={(
          <>
            <Button onClick={() => setFormOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={submit}>
              {formMode === 'create' ? 'Create task' : 'Save changes'}
            </Button>
          </>
        )}
      >
        <div className="form-stack">
          <Field label="Title" error={error || undefined} htmlFor="task-title">
            <TextInput
              id="task-title"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              maxLength={200}
            />
          </Field>
          <Field label="Description" htmlFor="task-description">
            <TextArea
              id="task-description"
              rows={4}
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              maxLength={4000}
            />
          </Field>
          <div className="form-row">
            <Field label="Status" htmlFor="task-status">
              <Select
                id="task-status"
                value={form.status}
                onChange={(event) => setForm({ ...form, status: event.target.value as TaskStatus })}
              >
                {STATUSES.map((status) => <option key={status} value={status}>{titleCase(status)}</option>)}
              </Select>
            </Field>
            <Field label="Priority" htmlFor="task-priority">
              <Select
                id="task-priority"
                value={form.priority}
                onChange={(event) => setForm({ ...form, priority: Number(event.target.value) })}
              >
                {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}</option>)}
              </Select>
            </Field>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete task?"
        danger
        confirmLabel="Delete task"
        busy={busy}
        onCancel={() => setDeleting(null)}
        onConfirm={remove}
        body={<p><strong>{deleting?.title}</strong> will be soft-deleted and disappear from agent views.</p>}
      />
    </div>
  );
}
