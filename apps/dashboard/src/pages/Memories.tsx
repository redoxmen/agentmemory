import { useEffect, useMemo, useState } from 'react';
import {
  Brain, CheckCircle2, CircleHelp, Info, Pencil, Plus, ShieldCheck, ShieldOff, Trash2, Undo2,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime, relativeTime, titleCase } from '../lib/format';
import { useAsync, useDebounced } from '../lib/hooks';
import { navigate } from '../lib/router';
import type { Memory, MemoryCategory, MemoryStatus } from '../lib/types';
import { useApp } from '../state/AppContext';
import {
  Badge, Button, ConfirmDialog, EmptyState, ErrorState, Field, LoadingList, Modal, PageHeader,
  Pagination, Panel, SearchInput, Select, TextArea, TextInput,
} from '../components/ui';

const CATEGORIES: MemoryCategory[] = [
  'project_overview', 'architecture', 'technical_decision', 'user_requirement',
  'completed_work', 'pending_work', 'bug_fix', 'dependency',
  'configuration', 'discovery', 'checkpoint', 'git_reference',
];
const STATUSES: MemoryStatus[] = ['active', 'outdated', 'superseded'];
const PAGE_SIZE = 25;

type SourceFilter = 'all' | 'confirmed' | 'unconfirmed';
type Sort = 'newest' | 'oldest' | 'importance';
type FormMode = 'create' | 'edit' | 'supersede';

interface MemoryFormState {
  category: MemoryCategory;
  content: string;
  importance: number;
  status: 'active' | 'outdated';
  sourceRef: string;
}

const blankForm: MemoryFormState = {
  category: 'discovery', content: '', importance: 3, status: 'active', sourceRef: '',
};

export function MemoriesPage({ projectId, focusId }: { projectId: string; focusId: string | null }) {
  const { notify } = useApp();
  const [search, setSearch] = useState('');
  const query = useDebounced(search.trim(), 300);
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [source, setSource] = useState<SourceFilter>('all');
  const [sort, setSort] = useState<Sort>('newest');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Memory | null>(null);
  const [editingMemory, setEditingMemory] = useState<Memory | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<FormMode>('create');
  const [form, setForm] = useState<MemoryFormState>(blankForm);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<Memory | null>(null);
  const [deleting, setDeleting] = useState<Memory | null>(null);

  const data = useAsync(async () => {
    if (query) {
      return api.memories.search(projectId, {
        q: query, category: category || undefined, limit: 200, mode: 'hybrid',
        includeInactive: true,
      });
    }
    return {
      results: await api.memories.list(projectId, { category: category || undefined, status: status || undefined, limit: 200 }),
      mode: null,
      semantic: null,
    } as const;
  }, [projectId, query, category, status]);

  useEffect(() => { setPage(1); }, [query, category, status, source, sort]);

  useEffect(() => {
    if (!focusId) return;
    if (data.data?.results.some((memory) => memory.id === focusId)) {
      setSelected(data.data.results.find((memory) => memory.id === focusId) ?? null);
      return;
    }
    api.memories.get(focusId).then(setSelected).catch(() => {});
  }, [focusId, data.data]);

  const filtered = useMemo(() => {
    let rows = [...(data.data?.results ?? [])];
    if (status) rows = rows.filter((memory) => memory.status === status);
    if (source === 'confirmed') rows = rows.filter((memory) => memory.confirmed);
    if (source === 'unconfirmed') rows = rows.filter((memory) => !memory.confirmed);
    rows.sort((a, b) => {
      if (sort === 'importance') return b.importance - a.importance || b.createdAt.localeCompare(a.createdAt);
      if (sort === 'oldest') return a.createdAt.localeCompare(b.createdAt);
      return b.createdAt.localeCompare(a.createdAt);
    });
    return rows;
  }, [data.data, status, source, sort]);

  const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const semanticFallback = query && data.data && 'semantic' in data.data && data.data.semantic
    && !data.data.semantic.available;

  const openCreate = () => {
    setFormMode('create');
    setForm(blankForm);
    setFormError('');
    setFormOpen(true);
  };

  const openEdit = (memory: Memory) => {
    setFormMode('edit');
    setEditingMemory(memory);
    setForm({
      category: memory.category, content: memory.content, importance: memory.importance,
      status: memory.status === 'outdated' ? 'outdated' : 'active', sourceRef: memory.sourceRef ?? '',
    });
    setFormError('');
    setFormOpen(true);
  };

  const openSupersede = (memory: Memory) => {
    setFormMode('supersede');
    setEditingMemory(memory);
    setForm({
      category: memory.category, content: memory.content, importance: memory.importance,
      status: 'active', sourceRef: memory.sourceRef ?? '',
    });
    setFormError('');
    setFormOpen(true);
  };

  const reload = (nextSelected?: Memory | null) => {
    data.reload();
    if (nextSelected !== undefined) setSelected(nextSelected);
  };

  const submitForm = async () => {
    if (!form.content.trim()) { setFormError('Memory content is required.'); return; }
    setBusy(true);
    try {
      const body = {
        category: form.category, content: form.content.trim(), importance: form.importance,
        sourceRef: form.sourceRef.trim() || null,
      };
      if (formMode === 'create') {
        await api.memories.create(projectId, body);
        notify('success', 'Memory saved as owner-confirmed');
      } else if (formMode === 'edit' && editingMemory) {
        await api.memories.update(editingMemory.id, {
          category: body.category, content: body.content, importance: body.importance,
          sourceRef: body.sourceRef, status: form.status,
        });
        notify('success', 'Memory updated');
      } else if (formMode === 'supersede' && editingMemory) {
        await api.memories.supersede(editingMemory.id, body);
        notify('success', 'Memory superseded', 'The old row is preserved as history.');
      }
      setFormOpen(false);
      setEditingMemory(null);
      reload(null);
    } catch (error) {
      notify('error', 'Could not save the memory', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const confirmMemory = async () => {
    if (!confirming) return;
    const next = !confirming.confirmed;
    setBusy(true);
    try {
      const updated = await api.memories.confirm(confirming.id, next);
      notify('success', next ? 'Memory confirmed by the owner' : 'Confirmation removed');
      setConfirming(null);
      reload(updated);
    } catch (error) {
      notify('error', 'Could not change confirmation', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const deleteMemory = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.memories.remove(deleting.id);
      setDeleting(null);
      reload(null);
      notify('success', 'Memory deleted', 'The row is soft-deleted and stays in SQLite.');
    } catch (error) {
      notify('error', 'Could not delete the memory', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Memories"
        description="Durable project facts. Agent observations stay unconfirmed until you confirm them."
        actions={<Button variant="primary" icon={Plus} onClick={openCreate}>New memory</Button>}
      />

      <div className="filter-bar">
        <SearchInput value={search} onChange={setSearch} placeholder="Search memories" label="Search memories" />
        <Select aria-label="Filter by category" value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">All categories</option>
          {CATEGORIES.map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}
        </Select>
        <Select aria-label="Filter by status" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">All statuses</option>
          {STATUSES.map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}
        </Select>
        <Select aria-label="Filter by confirmation" value={source} onChange={(event) => setSource(event.target.value as SourceFilter)}>
          <option value="all">All sources</option>
          <option value="confirmed">Owner-confirmed</option>
          <option value="unconfirmed">Unconfirmed</option>
        </Select>
        <Select aria-label="Sort memories" value={sort} onChange={(event) => setSort(event.target.value as Sort)}>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="importance">Highest importance</option>
        </Select>
      </div>

      {semanticFallback ? (
        <div className="note note-warning">
          <Info size={15} aria-hidden />
          <span>
            Semantic search is unavailable, so these are keyword results.
            {data.data?.semantic?.reason ? ` Reason: ${data.data.semantic.reason}` : ''}
          </span>
        </div>
      ) : null}

      {data.error ? <ErrorState error={data.error} retry={data.reload} /> : null}
      {data.loading && !data.data ? <Panel><LoadingList rows={4} /></Panel> : null}

      {!data.loading && filtered.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Brain}
            title={query ? 'No memories match' : 'No memories yet'}
            body={query ? 'Try other words or clear a filter.' : 'Save a durable fact, or let an agent write one through MCP.'}
            action={!query ? <Button variant="primary" icon={Plus} onClick={openCreate}>Add a memory</Button> : undefined}
          />
        </Panel>
      ) : null}

      <div className="memory-list">
        {visible.map((memory) => (
          <article
            key={memory.id}
            className={[
              'memory-card',
              !memory.confirmed ? 'memory-unconfirmed' : '',
              memory.status !== 'active' ? 'memory-inactive' : '',
            ].filter(Boolean).join(' ')}
          >
            <div className="memory-card-main">
              <div className="badge-row">
                <Badge tone="accent">{titleCase(memory.category)}</Badge>
                <Badge tone="neutral">Importance {memory.importance}</Badge>
                {memory.confirmed
                  ? <Badge tone="success"><ShieldCheck size={12} aria-hidden /> Owner-confirmed</Badge>
                  : <Badge tone="warning"><ShieldOff size={12} aria-hidden /> Unconfirmed</Badge>}
                {memory.sourceType === 'agent_observation'
                  ? <Badge tone="info">Agent-reported</Badge>
                  : <Badge tone="neutral">{titleCase(memory.sourceType)}</Badge>}
                {memory.status !== 'active' ? <Badge tone="danger">{titleCase(memory.status)}</Badge> : null}
              </div>
              <button type="button" className="memory-content" onClick={() => setSelected(memory)}>
                {memory.content}
              </button>
              <div className="memory-meta">
                <span>{memory.sourceAgent ? `By ${memory.sourceAgent}` : 'Written by the owner'}</span>
                <span>{relativeTime(memory.createdAt)}</span>
                {memory.supersededBy ? <span className="mono">Replaced by {memory.supersededBy.slice(0, 8)}</span> : null}
              </div>
            </div>
            <div className="memory-actions">
              <Button size="sm" variant="ghost" onClick={() => setSelected(memory)}>Open</Button>
            </div>
          </article>
        ))}
      </div>

      {filtered.length > 0 ? (
        <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPage={setPage} />
      ) : null}

      <MemoryDetail
        memory={selected}
        onClose={() => setSelected(null)}
        onEdit={(memory) => { setSelected(null); openEdit(memory); }}
        onSupersede={(memory) => { setSelected(null); openSupersede(memory); }}
        onConfirm={(memory) => setConfirming(memory)}
        onDelete={(memory) => setDeleting(memory)}
      />

      <Modal
        open={formOpen}
        title={formMode === 'create' ? 'New memory' : formMode === 'edit' ? 'Edit memory' : 'Supersede memory'}
        description={formMode === 'supersede'
          ? 'The current memory stays in history and points to the new one.'
          : 'Owner-written memories are confirmed. Agent-written memories are not.'}
        onClose={() => { setFormOpen(false); setEditingMemory(null); }}
        footer={(
          <>
            <Button onClick={() => { setFormOpen(false); setEditingMemory(null); }} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={submitForm}>
              {formMode === 'create' ? 'Save memory' : formMode === 'edit' ? 'Save changes' : 'Save replacement'}
            </Button>
          </>
        )}
      >
        <div className="form-stack">
          <Field label="Category" htmlFor="memory-category">
            <Select
              id="memory-category"
              value={form.category}
              onChange={(event) => setForm({ ...form, category: event.target.value as MemoryCategory })}
            >
              {CATEGORIES.map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}
            </Select>
          </Field>
          <Field label="Content" error={formError || undefined} htmlFor="memory-content">
            <TextArea
              id="memory-content"
              rows={6}
              value={form.content}
              onChange={(event) => setForm({ ...form, content: event.target.value })}
              placeholder="What should the next agent know?"
              maxLength={8000}
            />
          </Field>
          <div className="form-row">
            <Field label="Importance" htmlFor="memory-importance">
              <Select
                id="memory-importance"
                value={form.importance}
                onChange={(event) => setForm({ ...form, importance: Number(event.target.value) })}
              >
                {[1, 2, 3, 4, 5].map((value) => (
                  <option key={value} value={value}>{value} — {['Low', 'Minor', 'Normal', 'High', 'Critical'][value - 1]}</option>
                ))}
              </Select>
            </Field>
            {formMode === 'edit' ? (
              <Field label="Status" htmlFor="memory-status">
                <Select
                  id="memory-status"
                  value={form.status}
                  onChange={(event) => setForm({ ...form, status: event.target.value as 'active' | 'outdated' })}
                >
                  <option value="active">Active</option>
                  <option value="outdated">Outdated</option>
                </Select>
              </Field>
            ) : null}
          </div>
          <Field label="Source reference" hint="Optional: a file, URL or commit." htmlFor="memory-ref">
            <TextInput
              id="memory-ref"
              value={form.sourceRef}
              onChange={(event) => setForm({ ...form, sourceRef: event.target.value })}
              maxLength={500}
            />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirming)}
        title={confirming?.confirmed ? 'Remove owner confirmation?' : 'Confirm this memory as the owner?'}
        confirmLabel={confirming?.confirmed ? 'Remove confirmation' : 'Confirm memory'}
        danger={confirming?.confirmed}
        busy={busy}
        onCancel={() => setConfirming(null)}
        onConfirm={confirmMemory}
        body={(
          <div className="confirm-body">
            <p className="pre-wrap">{confirming?.content}</p>
            <p>
              {confirming?.confirmed
                ? 'This removes the owner-confirmed mark. Handovers will report it as unverified.'
                : 'Only do this if you have checked the content. Agent observations do not become requirements by default.'}
            </p>
          </div>
        )}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete memory?"
        danger
        confirmLabel="Delete memory"
        busy={busy}
        onCancel={() => setDeleting(null)}
        onConfirm={deleteMemory}
        body={<p>The memory is soft-deleted. It stops appearing in searches, handovers and the dashboard.</p>}
      />
    </div>
  );
}

function MemoryDetail({ memory, onClose, onEdit, onSupersede, onConfirm, onDelete }: {
  memory: Memory | null;
  onClose: () => void;
  onEdit: (memory: Memory) => void;
  onSupersede: (memory: Memory) => void;
  onConfirm: (memory: Memory) => void;
  onDelete: (memory: Memory) => void;
}) {
  return (
    <Modal
      open={Boolean(memory)}
      title="Memory detail"
      onClose={onClose}
      width="680px"
      footer={memory ? (
        <div className="modal-actions-split">
          <Button variant="ghost" icon={Trash2} onClick={() => onDelete(memory)}>Delete</Button>
          <div className="row-actions">
            {memory.status !== 'superseded' ? (
              <>
                <Button icon={Pencil} onClick={() => onEdit(memory)}>Edit</Button>
                <Button icon={Undo2} onClick={() => onSupersede(memory)}>Supersede</Button>
              </>
            ) : null}
            <Button
              variant={memory.confirmed ? 'secondary' : 'primary'}
              icon={memory.confirmed ? ShieldOff : ShieldCheck}
              onClick={() => onConfirm(memory)}
            >
              {memory.confirmed ? 'Remove confirmation' : 'Confirm as owner'}
            </Button>
          </div>
        </div>
      ) : null}
    >
      {memory ? (
        <div className="detail-stack">
          <div className="badge-row">
            <Badge tone="accent">{titleCase(memory.category)}</Badge>
            <Badge tone="neutral">Importance {memory.importance}</Badge>
            {memory.confirmed
              ? <Badge tone="success"><ShieldCheck size={12} aria-hidden /> Owner-confirmed</Badge>
              : <Badge tone="warning"><ShieldOff size={12} aria-hidden /> Unconfirmed</Badge>}
            <Badge tone={memory.status === 'active' ? 'neutral' : 'danger'}>{titleCase(memory.status)}</Badge>
          </div>

          <p className="memory-full-text">{memory.content}</p>

          {!memory.confirmed ? (
            <div className="note note-warning">
              <CircleHelp size={16} aria-hidden />
              <span>
                This is agent-reported information. It is not a user requirement until you confirm it.
                Handovers mark it as unverified.
              </span>
            </div>
          ) : (
            <div className="note note-success">
              <CheckCircle2 size={16} aria-hidden />
              <span>The owner confirmed this fact. Handovers mark it as verified.</span>
            </div>
          )}

          <dl className="key-values detail-grid">
            <div><dt>Source type</dt><dd>{titleCase(memory.sourceType)}</dd></div>
            <div><dt>Source agent</dt><dd>{memory.sourceAgent ?? 'Owner'}</dd></div>
            <div><dt>Reference</dt><dd className="mono">{memory.sourceRef ?? '—'}</dd></div>
            <div><dt>Created</dt><dd>{formatDateTime(memory.createdAt)}</dd></div>
            <div><dt>Updated</dt><dd>{formatDateTime(memory.updatedAt)}</dd></div>
            <div><dt>Memory id</dt><dd className="mono">{memory.id}</dd></div>
            {memory.supersededBy ? (
              <div><dt>Superseded by</dt><dd className="mono">{memory.supersededBy}</dd></div>
            ) : null}
          </dl>

          <div className="detail-links">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => navigate('memories', memory.projectId, memory.id)}
            >
              Open in project workspace
            </Button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
