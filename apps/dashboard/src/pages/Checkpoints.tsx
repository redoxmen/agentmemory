import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight, CheckCircle2, Flag, GitCompare, GitBranch, Link2, Plus, ShieldAlert,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime, relativeTime, titleCase } from '../lib/format';
import { useAsync } from '../lib/hooks';
import type { Checkpoint, CheckpointComparison } from '../lib/types';
import { useApp } from '../state/AppContext';
import {
  Badge, Button, Checkbox, EmptyState, ErrorState, Field, LoadingList, Modal,
  PageHeader, Panel, Select, Tabs, TextArea, TextInput,
} from '../components/ui';

const lines = (text: string): string[] => text.split('\n').map((item) => item.trim()).filter(Boolean);

interface CheckpointForm {
  title: string;
  summary: string;
  objective: string;
  completedWork: string;
  pendingWork: string;
  blockers: string;
  knownBugs: string;
  assumptions: string;
  avoidChanges: string;
  nextAction: string;
  gitRef: string;
  informational: boolean;
  parentCheckpointId: string;
}

const blank: CheckpointForm = {
  title: '', summary: '', objective: '', completedWork: '', pendingWork: '', blockers: '',
  knownBugs: '', assumptions: '', avoidChanges: '', nextAction: '', gitRef: '',
  informational: false, parentCheckpointId: '',
};

export function CheckpointsPage({ projectId, focusId }: { projectId: string; focusId: string | null }) {
  const { notify } = useApp();
  const [view, setView] = useState<'all' | 'active' | 'superseded'>('all');
  const [selected, setSelected] = useState<Checkpoint | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [form, setForm] = useState<CheckpointForm>(blank);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [comparison, setComparison] = useState<CheckpointComparison | null>(null);
  const [compareError, setCompareError] = useState('');

  const data = useAsync(() => api.checkpoints.list(projectId, { limit: 200 }), [projectId]);
  const checkpoints = data.data ?? [];

  useEffect(() => {
    if (!focusId) return;
    const found = checkpoints.find((item) => item.id === focusId);
    if (found) setSelected(found);
    else api.checkpoints.get(focusId).then(setSelected).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, data.data]);

  const filtered = useMemo(() => view === 'all' ? checkpoints : checkpoints.filter((item) => item.status === view), [checkpoints, view]);
  const childrenOf = (id: string) => checkpoints.filter((item) => item.parentCheckpointId === id);
  const parentOf = (checkpoint: Checkpoint) =>
    checkpoints.find((item) => item.id === checkpoint.parentCheckpointId) ?? null;

  const openCreate = () => {
    setForm({ ...blank, parentCheckpointId: checkpoints.find((item) => item.status === 'active')?.id ?? '' });
    setFormError('');
    setCreateOpen(true);
  };

  const submit = async () => {
    if (!form.title.trim()) { setFormError('A title is required.'); return; }
    if (form.summary.trim().length < 10) { setFormError('The summary needs at least 10 characters.'); return; }
    if (!form.informational && !form.nextAction.trim()) {
      setFormError('Add a next action, or mark this as informational.');
      return;
    }
    setBusy(true);
    try {
      await api.checkpoints.create(projectId, {
        title: form.title.trim(),
        summary: form.summary.trim(),
        objective: form.objective.trim(),
        completedWork: lines(form.completedWork),
        pendingWork: lines(form.pendingWork),
        blockers: lines(form.blockers),
        knownBugs: lines(form.knownBugs),
        assumptions: lines(form.assumptions),
        avoidChanges: lines(form.avoidChanges),
        nextAction: form.nextAction.trim(),
        gitRef: form.gitRef.trim() || null,
        informational: form.informational,
        parentCheckpointId: form.parentCheckpointId || null,
      });
      setCreateOpen(false);
      data.reload();
      notify('success', 'Checkpoint created');
    } catch (error) {
      notify('error', 'Could not create the checkpoint', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const openCompare = (checkpoint?: Checkpoint) => {
    const active = checkpoints[0];
    setFromId(checkpoint?.id ?? checkpoints[1]?.id ?? '');
    setToId(checkpoint ? (checkpoints.find((item) => item.id !== checkpoint.id)?.id ?? '') : (active?.id ?? ''));
    setComparison(null);
    setCompareError('');
    setCompareOpen(true);
  };

  const runCompare = async () => {
    if (!fromId || !toId) { setCompareError('Choose two checkpoints.'); return; }
    if (fromId === toId) { setCompareError('Choose two different checkpoints.'); return; }
    setBusy(true);
    try {
      setComparison(await api.checkpoints.compare(fromId, toId));
      setCompareError('');
    } catch (error) {
      setCompareError(error instanceof Error ? error.message : 'Could not compare these checkpoints.');
    } finally {
      setBusy(false);
    }
  };

  const counts = {
    all: checkpoints.length,
    active: checkpoints.filter((item) => item.status === 'active').length,
    superseded: checkpoints.filter((item) => item.status === 'superseded').length,
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Checkpoints"
        description="Saved working states. Old checkpoints stay as history; nothing is overwritten."
        actions={(
          <>
            <Button icon={GitCompare} onClick={() => openCompare()}>Compare</Button>
            <Button variant="primary" icon={Plus} onClick={openCreate}>New checkpoint</Button>
          </>
        )}
      />

      <div className="filter-bar">
        <Tabs
          value={view}
          onChange={setView}
          tabs={[
            { id: 'all', label: 'All', count: counts.all },
            { id: 'active', label: 'Active', count: counts.active },
            { id: 'superseded', label: 'Superseded', count: counts.superseded },
          ]}
        />
      </div>

      {data.error ? <ErrorState error={data.error} retry={data.reload} /> : null}
      {data.loading && !data.data ? <Panel><LoadingList rows={4} /></Panel> : null}

      {!data.loading && filtered.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Flag}
            title="No checkpoints"
            body="A checkpoint records what is done, what remains and the next action. Agents can create one too."
            action={<Button variant="primary" icon={Plus} onClick={openCreate}>Create a checkpoint</Button>}
          />
        </Panel>
      ) : null}

      <div className="timeline">
        {filtered.map((checkpoint) => {
          const children = childrenOf(checkpoint.id);
          return (
            <article key={checkpoint.id} className={`checkpoint-card ${checkpoint.status}`}>
              <div className="timeline-marker" aria-hidden><Flag size={13} /></div>
              <div className="checkpoint-body">
                <div className="checkpoint-head">
                  <button type="button" className="task-title" onClick={() => setSelected(checkpoint)}>{checkpoint.title}</button>
                  <Badge tone={checkpoint.status === 'active' ? 'success' : 'neutral'}>{titleCase(checkpoint.status)}</Badge>
                  {checkpoint.restoredAt ? <Badge tone="info">Restored</Badge> : null}
                  {checkpoint.informational ? <Badge tone="neutral">Informational</Badge> : null}
                  <Badge tone={checkpoint.createdBy === 'owner' ? 'accent' : 'info'}>
                    {checkpoint.createdBy === 'owner' ? 'Owner' : 'Agent'}
                  </Badge>
                </div>
                <p className="checkpoint-summary">{checkpoint.summary}</p>
                {checkpoint.nextAction ? <p className="checkpoint-next"><ArrowRight size={14} aria-hidden /> {checkpoint.nextAction}</p> : null}
                <div className="meta-row">
                  <span>{formatDateTime(checkpoint.createdAt)}</span>
                  <span>{checkpoint.completedWork.length} completed</span>
                  <span>{checkpoint.pendingWork.length} pending</span>
                  {checkpoint.tests.length ? <span className="reported">{checkpoint.tests.length} reported tests</span> : null}
                  {checkpoint.parentCheckpointId ? (
                    <span className="mono"><GitBranch size={12} aria-hidden /> Parent {checkpoint.parentCheckpointId.slice(0, 8)}</span>
                  ) : null}
                  {children.length ? <span>{children.length} child checkpoint(s)</span> : null}
                </div>
              </div>
              <div className="checkpoint-actions">
                <Button size="sm" variant="ghost" onClick={() => setSelected(checkpoint)}>Open</Button>
                <Button size="sm" variant="ghost" icon={GitCompare} onClick={() => openCompare(checkpoint)}>Compare</Button>
              </div>
            </article>
          );
        })}
      </div>

      <CheckpointDetail
        checkpoint={selected}
        parent={selected ? parentOf(selected) : null}
        children={selected ? childrenOf(selected.id) : []}
        projectId={projectId}
        onClose={() => setSelected(null)}
        onOpen={(item) => setSelected(item)}
        onCompare={(item) => { setSelected(null); openCompare(item); }}
      />

      <Modal
        open={compareOpen}
        title="Compare checkpoints"
        description="Both checkpoints must belong to this project."
        onClose={() => setCompareOpen(false)}
        width="760px"
        footer={<Button onClick={() => setCompareOpen(false)}>Close</Button>}
      >
        <div className="form-stack">
          <div className="form-row">
            <Field label="From" htmlFor="compare-from">
              <Select id="compare-from" value={fromId} onChange={(event) => setFromId(event.target.value)}>
                <option value="">Choose a checkpoint</option>
                {checkpoints.map((item) => <option key={item.id} value={item.id}>{item.title} ({item.status})</option>)}
              </Select>
            </Field>
            <Field label="To" htmlFor="compare-to">
              <Select id="compare-to" value={toId} onChange={(event) => setToId(event.target.value)}>
                <option value="">Choose a checkpoint</option>
                {checkpoints.map((item) => <option key={item.id} value={item.id}>{item.title} ({item.status})</option>)}
              </Select>
            </Field>
          </div>
          <Button variant="primary" icon={GitCompare} loading={busy} onClick={runCompare}>Compare</Button>
          {compareError ? <p className="field-error">{compareError}</p> : null}
          {comparison ? <ComparisonView comparison={comparison} /> : null}
        </div>
      </Modal>

      <Modal
        open={createOpen}
        title="New checkpoint"
        description="Manual checkpoints are owned by you. Agents can create their own."
        onClose={() => setCreateOpen(false)}
        width="720px"
        footer={(
          <>
            <Button onClick={() => setCreateOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={submit}>Create checkpoint</Button>
          </>
        )}
      >
        <div className="form-stack">
          <Field label="Title" error={formError || undefined} htmlFor="cp-title">
            <TextInput id="cp-title" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} maxLength={200} />
          </Field>
          <Field label="Summary" hint="At least 10 characters. What state is the project in?" htmlFor="cp-summary">
            <TextArea id="cp-summary" rows={3} value={form.summary} onChange={(event) => setForm({ ...form, summary: event.target.value })} maxLength={4000} />
          </Field>
          <Field label="Objective" htmlFor="cp-objective">
            <TextInput id="cp-objective" value={form.objective} onChange={(event) => setForm({ ...form, objective: event.target.value })} maxLength={2000} />
          </Field>
          <div className="form-row">
            <Field label="Completed work" hint="One item per line." htmlFor="cp-done">
              <TextArea id="cp-done" rows={3} value={form.completedWork} onChange={(event) => setForm({ ...form, completedWork: event.target.value })} />
            </Field>
            <Field label="Pending work" hint="One item per line." htmlFor="cp-pending">
              <TextArea id="cp-pending" rows={3} value={form.pendingWork} onChange={(event) => setForm({ ...form, pendingWork: event.target.value })} />
            </Field>
          </div>
          <div className="form-row">
            <Field label="Blockers" hint="One item per line." htmlFor="cp-blockers">
              <TextArea id="cp-blockers" rows={2} value={form.blockers} onChange={(event) => setForm({ ...form, blockers: event.target.value })} />
            </Field>
            <Field label="Known bugs" hint="One item per line." htmlFor="cp-bugs">
              <TextArea id="cp-bugs" rows={2} value={form.knownBugs} onChange={(event) => setForm({ ...form, knownBugs: event.target.value })} />
            </Field>
          </div>
          <div className="form-row">
            <Field label="Assumptions" hint="One item per line." htmlFor="cp-assumptions">
              <TextArea id="cp-assumptions" rows={2} value={form.assumptions} onChange={(event) => setForm({ ...form, assumptions: event.target.value })} />
            </Field>
            <Field label="Do not change" hint="One item per line." htmlFor="cp-avoid">
              <TextArea id="cp-avoid" rows={2} value={form.avoidChanges} onChange={(event) => setForm({ ...form, avoidChanges: event.target.value })} />
            </Field>
          </div>
          <Field label="Next action" htmlFor="cp-next">
            <TextInput id="cp-next" value={form.nextAction} onChange={(event) => setForm({ ...form, nextAction: event.target.value })} maxLength={1000} />
          </Field>
          <div className="form-row">
            <Field label="Git reference" hint="Stored as text. Not checked by AgentMemory." htmlFor="cp-git">
              <TextInput id="cp-git" value={form.gitRef} onChange={(event) => setForm({ ...form, gitRef: event.target.value })} maxLength={300} />
            </Field>
            <Field label="Parent checkpoint" htmlFor="cp-parent">
              <Select id="cp-parent" value={form.parentCheckpointId} onChange={(event) => setForm({ ...form, parentCheckpointId: event.target.value })}>
                <option value="">No parent</option>
                {checkpoints.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
              </Select>
            </Field>
          </div>
          <Checkbox
            label="This is only an informational note (no next action required)"
            checked={form.informational}
            onChange={(event) => setForm({ ...form, informational: event.target.checked })}
          />
        </div>
      </Modal>
    </div>
  );
}

function CheckpointDetail({ checkpoint, parent, children, projectId, onClose, onOpen, onCompare }: {
  checkpoint: Checkpoint | null;
  parent: Checkpoint | null;
  children: Checkpoint[];
  projectId: string;
  onClose: () => void;
  onOpen: (checkpoint: Checkpoint) => void;
  onCompare: (checkpoint: Checkpoint) => void;
}) {
  return (
    <Modal
      open={Boolean(checkpoint)}
      title={checkpoint?.title ?? 'Checkpoint'}
      onClose={onClose}
      width="820px"
      footer={checkpoint ? (
        <div className="modal-actions-split">
          <span className="muted">Created {formatDateTime(checkpoint.createdAt)}</span>
          <Button icon={GitCompare} onClick={() => onCompare(checkpoint)}>Compare</Button>
        </div>
      ) : null}
    >
      {checkpoint ? (
        <div className="detail-stack">
          <div className="badge-row">
            <Badge tone={checkpoint.status === 'active' ? 'success' : 'neutral'}>{titleCase(checkpoint.status)}</Badge>
            <Badge tone={checkpoint.createdBy === 'owner' ? 'accent' : 'info'}>
              {checkpoint.createdBy === 'owner' ? 'Owner-created' : 'Agent-reported'}
            </Badge>
            {checkpoint.restoredAt ? <Badge tone="info">Restored {relativeTime(checkpoint.restoredAt)}</Badge> : null}
            {checkpoint.informational ? <Badge tone="neutral">Informational</Badge> : null}
          </div>

          <section>
            <h3 className="detail-label">Summary</h3>
            <p className="pre-wrap">{checkpoint.summary}</p>
          </section>
          {checkpoint.objective ? (
            <section><h3 className="detail-label">Objective</h3><p>{checkpoint.objective}</p></section>
          ) : null}
          {checkpoint.nextAction ? (
            <div className="note note-accent"><ArrowRight size={15} aria-hidden /><span><strong>Next action:</strong> {checkpoint.nextAction}</span></div>
          ) : null}

          <div className="detail-columns">
            <ListSection title="Completed work" items={checkpoint.completedWork} />
            <ListSection title="Pending work" items={checkpoint.pendingWork} />
            <ListSection title="Blockers" items={checkpoint.blockers} tone="danger" />
            <ListSection title="Known bugs" items={checkpoint.knownBugs} tone="danger" />
            <ListSection title="Assumptions" items={checkpoint.assumptions} tone="warning" />
            <ListSection title="Do not change" items={checkpoint.avoidChanges} tone="warning" />
          </div>

          {checkpoint.decisions.length ? (
            <section>
              <h3 className="detail-label">Decisions</h3>
              <ul className="detail-list">
                {checkpoint.decisions.map((decision, index) => (
                  <li key={index}><strong>{decision.title || 'Decision'}:</strong> {decision.decision}
                    {decision.reason ? <span className="muted"> — {decision.reason}</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {checkpoint.changedFiles.length ? (
            <section>
              <h3 className="detail-label">Changed files <span className="reported-label">reported, not checked</span></h3>
              <ul className="detail-list mono">
                {checkpoint.changedFiles.map((file, index) => (
                  <li key={index}>{file.path}{file.change ? ` — ${file.change}` : ''}</li>
                ))}
              </ul>
            </section>
          ) : null}

          {checkpoint.tests.length ? (
            <section>
              <h3 className="detail-label">Tests <span className="reported-label">reported by the author, not verified</span></h3>
              <ul className="detail-list">
                {checkpoint.tests.map((test, index) => (
                  <li key={index}>
                    <Badge tone={test.result === 'passed' ? 'success' : test.result === 'failed' ? 'danger' : 'neutral'}>{test.result}</Badge>{' '}
                    {test.name}{test.notes ? <span className="muted"> — {test.notes}</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {checkpoint.gitRef ? (
            <section>
              <h3 className="detail-label">Git reference <span className="reported-label">reported, not checked</span></h3>
              <code className="path-text">{checkpoint.gitRef}</code>
            </section>
          ) : null}

          <section>
            <h3 className="detail-label">Links and lineage</h3>
            <div className="link-chip-row">
              {parent ? <Button size="sm" variant="ghost" icon={GitBranch} onClick={() => onOpen(parent)}>Parent: {parent.title}</Button> : null}
              {children.map((child) => (
                <Button key={child.id} size="sm" variant="ghost" icon={GitBranch} onClick={() => onOpen(child)}>Child: {child.title}</Button>
              ))}
              {checkpoint.memoryIds.map((id) => (
                <a className="chip chip-link" href={`#/projects/${projectId}/memories/${id}`} key={id}>
                  <Link2 size={12} aria-hidden /> Memory {id.slice(0, 8)}
                </a>
              ))}
              {checkpoint.taskIds.map((id) => (
                <a className="chip chip-link" href={`#/projects/${projectId}/tasks/${id}`} key={id}>
                  <Link2 size={12} aria-hidden /> Task {id.slice(0, 8)}
                </a>
              ))}
              {!parent && children.length === 0 && checkpoint.memoryIds.length === 0 && checkpoint.taskIds.length === 0
                ? <span className="muted">No linked rows.</span> : null}
            </div>
          </section>

          <dl className="key-values detail-grid">
            <div><dt>Creator</dt><dd>{checkpoint.createdBy === 'owner' ? 'Owner' : `Agent ${checkpoint.createdByAgentId?.slice(0, 8) ?? ''}`}</dd></div>
            <div><dt>Created</dt><dd>{formatDateTime(checkpoint.createdAt)}</dd></div>
            <div><dt>Updated</dt><dd>{formatDateTime(checkpoint.updatedAt)}</dd></div>
            <div><dt>Checkpoint id</dt><dd className="mono">{checkpoint.id}</dd></div>
            {checkpoint.supersededBy ? <div><dt>Superseded by</dt><dd className="mono">{checkpoint.supersededBy}</dd></div> : null}
          </dl>

          <div className="note">
            <ShieldAlert size={15} aria-hidden />
            <span>Test results, Git references and changed files are supplied by the author. AgentMemory does not inspect the working tree.</span>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

function ListSection({ title, items, tone }: { title: string; items: string[]; tone?: 'danger' | 'warning' }) {
  if (items.length === 0) return null;
  return (
    <section>
      <h3 className="detail-label">{title}</h3>
      <ul className={`detail-list ${tone ? `tone-${tone}` : ''}`}>
        {items.map((item, index) => <li key={index}>{item}</li>)}
      </ul>
    </section>
  );
}

function ComparisonView({ comparison }: { comparison: CheckpointComparison }) {
  return (
    <div className="comparison">
      <div className="comparison-head">
        <div><span className="muted">From</span><strong>{comparison.from.title}</strong></div>
        <ArrowRight size={16} aria-hidden />
        <div><span className="muted">To</span><strong>{comparison.to.title}</strong></div>
      </div>
      {comparison.fields.length === 0 ? <p className="muted">No field changes.</p> : (
        <table className="data-table compact">
          <thead><tr><th>Field</th><th>From</th><th>To</th></tr></thead>
          <tbody>
            {comparison.fields.map((field) => (
              <tr key={field.field}>
                <td>{field.field}</td>
                <td className="muted">{field.from ?? '—'}</td>
                <td>{field.to ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="comparison-sections">
        {Object.entries(comparison.sections).map(([name, section]) => (
          section.added.length || section.removed.length ? (
            <div key={name} className="comparison-section">
              <h4>{titleCase(name)}</h4>
              {section.added.map((item) => (
                <div className="diff-line added" key={`a-${item}`}><CheckCircle2 size={13} aria-hidden />{item}</div>
              ))}
              {section.removed.map((item) => (
                <div className="diff-line removed" key={`r-${item}`}>− {item}</div>
              ))}
            </div>
          ) : null
        ))}
      </div>
    </div>
  );
}
