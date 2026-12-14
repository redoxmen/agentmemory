import { useMemo, useState } from 'react';
import { ArrowRight, History, Pencil, Plus, Scale, Undo2 } from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime, relativeTime, titleCase } from '../lib/format';
import { useAsync } from '../lib/hooks';
import type { Decision } from '../lib/types';
import { useApp } from '../state/AppContext';
import {
  Badge, Button, EmptyState, ErrorState, Field, LoadingList, Modal, PageHeader, Panel,
  SearchInput, Tabs, TextArea, TextInput,
} from '../components/ui';

type View = 'active' | 'history' | 'all';
type FormMode = 'create' | 'edit' | 'supersede';

interface DecisionForm { title: string; decision: string; reason: string }
const blank: DecisionForm = { title: '', decision: '', reason: '' };

export function DecisionsPage({ projectId }: { projectId: string }) {
  const { notify } = useApp();
  const [view, setView] = useState<View>('active');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Decision | null>(null);
  const [history, setHistory] = useState<Decision[] | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<FormMode>('create');
  const [editing, setEditing] = useState<Decision | null>(null);
  const [form, setForm] = useState<DecisionForm>(blank);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const data = useAsync(() => api.decisions.list(projectId, { limit: 200 }), [projectId]);

  const filtered = useMemo(() => {
    let rows = [...(data.data ?? [])];
    if (view === 'active') rows = rows.filter((decision) => decision.status === 'active');
    if (view === 'history') rows = rows.filter((decision) => decision.status !== 'active');
    const term = search.trim().toLowerCase();
    if (term) rows = rows.filter((decision) => `${decision.title} ${decision.decision} ${decision.reason}`.toLowerCase().includes(term));
    return rows;
  }, [data.data, view, search]);

  const counts = useMemo(() => {
    const rows = data.data ?? [];
    return {
      active: rows.filter((decision) => decision.status === 'active').length,
      history: rows.filter((decision) => decision.status !== 'active').length,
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

  const openEdit = (decision: Decision) => {
    setFormMode('edit');
    setEditing(decision);
    setForm({ title: decision.title, decision: decision.decision, reason: decision.reason });
    setError('');
    setFormOpen(true);
  };

  const openSupersede = (decision: Decision) => {
    setFormMode('supersede');
    setEditing(decision);
    setForm({ title: decision.title, decision: '', reason: '' });
    setError('');
    setFormOpen(true);
  };

  const openDetail = async (decision: Decision) => {
    setSelected(decision);
    setHistory(null);
    try {
      setHistory(await api.decisions.history(decision.id));
    } catch {
      setHistory([decision]);
    }
  };

  const submit = async () => {
    if (!form.title.trim()) { setError('A decision title is required.'); return; }
    if (!form.decision.trim()) { setError('The chosen option is required.'); return; }
    setBusy(true);
    try {
      if (formMode === 'create') {
        await api.decisions.create(projectId, {
          title: form.title.trim(), decision: form.decision.trim(), reason: form.reason.trim(),
        });
        notify('success', 'Decision recorded');
      } else if (formMode === 'edit' && editing) {
        await api.decisions.update(editing.id, {
          title: form.title.trim(), decision: form.decision.trim(), reason: form.reason.trim(),
        });
        notify('success', 'Decision updated');
      } else if (formMode === 'supersede' && editing) {
        await api.decisions.supersede(editing.id, {
          title: form.title.trim(), decision: form.decision.trim(), reason: form.reason.trim(),
        });
        notify('success', 'Decision superseded', 'The old decision is preserved in history.');
      }
      setFormOpen(false);
      data.reload();
      setSelected(null);
    } catch (reason) {
      notify('error', 'Could not save the decision', reason instanceof Error ? reason.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Decisions"
        description="Why the project works the way it does. Superseding never overwrites the old decision."
        actions={<Button variant="primary" icon={Plus} onClick={openCreate}>New decision</Button>}
      />

      <div className="filter-bar">
        <Tabs
          value={view}
          onChange={setView}
          tabs={[
            { id: 'active', label: 'Active', count: counts.active },
            { id: 'history', label: 'History', count: counts.history },
            { id: 'all', label: 'All', count: counts.all },
          ]}
        />
        <SearchInput value={search} onChange={setSearch} placeholder="Search decisions" label="Search decisions" />
      </div>

      {data.error ? <ErrorState error={data.error} retry={data.reload} /> : null}
      {data.loading && !data.data ? <Panel><LoadingList rows={4} /></Panel> : null}

      {!data.loading && filtered.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Scale}
            title={view === 'history' ? 'No superseded decisions' : 'No decisions yet'}
            body="Record a choice once, then supersede it if the team changes direction."
            action={view !== 'history' ? <Button variant="primary" icon={Plus} onClick={openCreate}>Record a decision</Button> : undefined}
          />
        </Panel>
      ) : null}

      <div className="decision-list">
        {filtered.map((decision) => (
          <article key={decision.id} className="decision-card">
            <div className="decision-main">
              <div className="decision-head">
                <button type="button" className="task-title" onClick={() => openDetail(decision)}>{decision.title}</button>
                <Badge tone={decision.status === 'active' ? 'success' : 'neutral'}>{titleCase(decision.status)}</Badge>
              </div>
              <p className="decision-choice">{decision.decision}</p>
              {decision.reason ? <p className="decision-reason">{decision.reason}</p> : null}
              <div className="meta-row">
                <span>Recorded {relativeTime(decision.createdAt)}</span>
                {decision.supersededBy ? <span className="mono">Replaced by {decision.supersededBy.slice(0, 8)}</span> : null}
              </div>
            </div>
            <div className="row-actions">
              <Button size="sm" variant="ghost" icon={History} onClick={() => openDetail(decision)}>History</Button>
              {decision.status === 'active' ? (
                <>
                  <Button size="sm" variant="ghost" icon={Pencil} onClick={() => openEdit(decision)}>Edit</Button>
                  <Button size="sm" variant="ghost" icon={Undo2} onClick={() => openSupersede(decision)}>Supersede</Button>
                </>
              ) : null}
            </div>
          </article>
        ))}
      </div>

      <Modal
        open={Boolean(selected)}
        title={selected?.title ?? 'Decision'}
        onClose={() => { setSelected(null); setHistory(null); }}
        width="700px"
        footer={selected?.status === 'active' ? (
          <Button variant="primary" icon={Undo2} onClick={() => { const current = selected; setSelected(null); openSupersede(current); }}>
            Supersede decision
          </Button>
        ) : null}
      >
        {selected ? (
          <div className="detail-stack">
            <div className="badge-row">
              <Badge tone={selected.status === 'active' ? 'success' : 'neutral'}>{titleCase(selected.status)}</Badge>
              <Badge tone="neutral">Recorded {formatDateTime(selected.createdAt)}</Badge>
            </div>
            <section>
              <h3 className="detail-label">Chosen option</h3>
              <p className="pre-wrap">{selected.decision}</p>
            </section>
            <section>
              <h3 className="detail-label">Context and reasoning</h3>
              <p className="pre-wrap muted">{selected.reason || 'No reason was stored.'}</p>
            </section>
            <div className="note">
              <Scale size={15} aria-hidden />
              <span>
                The data model stores one chosen option and its reasoning. It has no separate
                “alternatives” field, so alternatives are not shown or invented here.
              </span>
            </div>
            <section>
              <h3 className="detail-label">History</h3>
              {history === null ? <p className="muted">Loading history…</p> : (
                <ol className="history-chain">
                  {history.map((item) => (
                    <li key={item.id} className={item.id === selected.id ? 'current' : ''}>
                      <div className="history-dot" aria-hidden />
                      <div>
                        <div className="history-head">
                          <strong>{item.title}</strong>
                          <Badge tone={item.status === 'active' ? 'success' : 'neutral'}>{item.status}</Badge>
                        </div>
                        <p>{item.decision}</p>
                        <span className="muted">{formatDateTime(item.createdAt)}</span>
                        {item.supersededBy ? (
                          <span className="history-arrow"><ArrowRight size={12} aria-hidden /> replaced by {item.supersededBy.slice(0, 8)}</span>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={formOpen}
        title={formMode === 'create' ? 'New decision' : formMode === 'edit' ? 'Edit decision' : 'Supersede decision'}
        description={formMode === 'supersede' ? 'The old decision stays in history and links to this one.' : undefined}
        onClose={() => setFormOpen(false)}
        footer={(
          <>
            <Button onClick={() => setFormOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={submit}>
              {formMode === 'create' ? 'Record decision' : formMode === 'edit' ? 'Save changes' : 'Save replacement'}
            </Button>
          </>
        )}
      >
        <div className="form-stack">
          <Field label="Title" error={error || undefined} htmlFor="decision-title">
            <TextInput
              id="decision-title"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              maxLength={200}
            />
          </Field>
          <Field label="Chosen option" htmlFor="decision-choice">
            <TextArea
              id="decision-choice"
              rows={3}
              value={form.decision}
              onChange={(event) => setForm({ ...form, decision: event.target.value })}
              maxLength={8000}
            />
          </Field>
          <Field
            label="Context and reasoning"
            hint="The model has no separate alternatives field. Record alternatives here if they matter."
            htmlFor="decision-reason"
          >
            <TextArea
              id="decision-reason"
              rows={4}
              value={form.reason}
              onChange={(event) => setForm({ ...form, reason: event.target.value })}
              maxLength={4000}
            />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
