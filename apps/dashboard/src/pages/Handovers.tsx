import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight, ArrowRightLeft, CheckCircle2, Flag, Link2, Plus, ShieldAlert,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime, relativeTime, titleCase } from '../lib/format';
import { useAsync } from '../lib/hooks';
import type { Confidence, Handover, HandoverFact } from '../lib/types';
import { useApp } from '../state/AppContext';
import {
  Badge, Button, EmptyState, ErrorState, Field, LoadingList, Modal, PageHeader, Panel, Select,
} from '../components/ui';

const confidenceTone = (confidence: Confidence) =>
  confidence === 'verified' ? 'success' : confidence === 'reported' ? 'info' : confidence === 'unverified' ? 'warning' : 'neutral';

export function HandoversPage({ projectId, focusId }: { projectId: string; focusId: string | null }) {
  const { notify } = useApp();
  const [selectedId, setSelectedId] = useState<string | null>(focusId);
  const [createOpen, setCreateOpen] = useState(false);
  const [checkpointId, setCheckpointId] = useState('');
  const [busy, setBusy] = useState(false);

  const data = useAsync(async () => {
    const [handovers, checkpoints] = await Promise.all([
      api.handovers.list(projectId, { limit: 200 }),
      api.checkpoints.list(projectId, { limit: 200 }),
    ]);
    return { handovers, checkpoints };
  }, [projectId]);

  const handovers = data.data?.handovers ?? [];
  const checkpoints = data.data?.checkpoints ?? [];
  const selected = useMemo(
    () => handovers.find((item) => item.id === selectedId) ?? handovers[0] ?? null,
    [handovers, selectedId],
  );

  useEffect(() => {
    if (!focusId) return;
    if (handovers.some((item) => item.id === focusId)) setSelectedId(focusId);
    else api.handovers.get(focusId).then((item) => {
      setSelectedId(item.id);
      data.reload();
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, handovers.length]);

  const openCreate = () => {
    const latest = checkpoints.find((item) => item.status === 'active');
    setCheckpointId(latest?.id ?? checkpoints[0]?.id ?? '');
    setCreateOpen(true);
  };

  const create = async () => {
    if (!checkpointId) {
      notify('error', 'Choose a checkpoint');
      return;
    }
    setBusy(true);
    try {
      const created = await api.handovers.create(projectId, { checkpointId });
      setCreateOpen(false);
      setSelectedId(created.id);
      data.reload();
      notify('success', 'Handover created');
    } catch (error) {
      notify('error', 'Could not create the handover', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Handovers"
        description="Snapshots for the next agent. Provenance stays visible: verified, reported and unverified."
        actions={<Button variant="primary" icon={Plus} onClick={openCreate}>New handover</Button>}
      />

      {data.error ? <ErrorState error={data.error} retry={data.reload} /> : null}
      {data.loading && !data.data ? <Panel><LoadingList rows={4} /></Panel> : null}

      {!data.loading && handovers.length === 0 ? (
        <Panel>
          <EmptyState
            icon={ArrowRightLeft}
            title="No handovers yet"
            body="A handover is built from a checkpoint. Agents can create one before they stop."
            action={<Button variant="primary" icon={Plus} onClick={openCreate}>Create a handover</Button>}
          />
        </Panel>
      ) : null}

      {handovers.length > 0 ? (
        <div className="handover-layout">
          <aside className="handover-list panel">
            <h2>Saved handovers</h2>
            <div className="handover-items">
              {handovers.map((handover) => (
                <button
                  key={handover.id}
                  type="button"
                  className={selected?.id === handover.id ? 'handover-item active' : 'handover-item'}
                  onClick={() => setSelectedId(handover.id)}
                >
                  <span className="handover-item-title">
                    <Flag size={14} aria-hidden />
                    Checkpoint {handover.checkpointId.slice(0, 8)}
                  </span>
                  <span className="handover-item-meta">
                    {handover.createdBy === 'owner' ? 'Owner' : 'Agent'} · {relativeTime(handover.createdAt)}
                  </span>
                  <span className="handover-item-generate">Created {formatDateTime(handover.createdAt)}</span>
                </button>
              ))}
            </div>
          </aside>
          <main className="handover-detail">
            {selected ? <HandoverDocumentView handover={selected} projectId={projectId} /> : null}
          </main>
        </div>
      ) : null}

      <Modal
        open={createOpen}
        title="Create a handover"
        description="The saved document is a snapshot. Later checkpoint edits do not change it."
        onClose={() => setCreateOpen(false)}
        footer={(
          <>
            <Button onClick={() => setCreateOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={create} disabled={!checkpointId}>Create handover</Button>
          </>
        )}
      >
        <Field label="Checkpoint" hint="The latest active checkpoint is the default." htmlFor="handover-checkpoint">
          <Select id="handover-checkpoint" value={checkpointId} onChange={(event) => setCheckpointId(event.target.value)}>
            <option value="">Choose a checkpoint</option>
            {checkpoints.map((checkpoint) => (
              <option key={checkpoint.id} value={checkpoint.id}>
                {checkpoint.title} ({checkpoint.status})
              </option>
            ))}
          </Select>
        </Field>
        {checkpoints.length === 0 ? <p className="field-error">Create a checkpoint first.</p> : null}
      </Modal>
    </div>
  );
}

function HandoverDocumentView({ handover, projectId }: { handover: Handover; projectId: string }) {
  const document = handover.document;
  return (
    <Panel>
      <div className="handover-head">
        <div>
          <div className="eyebrow">Handover · checkpoint {handover.checkpointId.slice(0, 8)}</div>
          <h2>{document.project.name}</h2>
          <p className="muted">Generated {formatDateTime(document.generatedAt)} · {handover.createdBy === 'owner' ? 'Created by the owner' : 'Created by an agent'}</p>
        </div>
        <div className="badge-row">
          <Badge tone={handover.createdBy === 'owner' ? 'accent' : 'info'}>{titleCase(handover.createdBy)}</Badge>
          <Badge tone="neutral">{handover.status}</Badge>
        </div>
      </div>

      <div className="note note-accent">
        <ArrowRight size={15} aria-hidden />
        <span><strong>Next action:</strong> {document.nextAction || 'None recorded.'}</span>
      </div>

      <section className="handover-section">
        <h3>Summary</h3>
        <p className="pre-wrap">{document.summary}</p>
        {document.objective ? <p className="muted">Objective: {document.objective}</p> : null}
      </section>

      <FactGroup title="Verified facts" description="Project data and owner-confirmed memories." facts={document.verifiedFacts} />
      <FactGroup title="Agent observations" description="Reported by a checkpoint author. Check them against the code." facts={document.agentObservations} />
      <FactGroup title="Assumptions" description="Unverified. Do not act on these without checking." facts={document.assumptions} />
      <FactGroup title="Pending work" facts={document.pendingWork} />
      <FactGroup title="Blockers" facts={document.blockers} tone="danger" />
      <FactGroup title="Known bugs" facts={document.knownBugs} tone="danger" />
      <FactGroup title="Decisions" facts={document.decisions} />

      {document.changedFiles.length ? (
        <section className="handover-section">
          <h3>Changed files <span className="reported-label">reported, not checked</span></h3>
          <ul className="detail-list mono">
            {document.changedFiles.map((file, index) => (
              <li key={index}>{file.path}{file.change ? ` — ${file.change}` : ''}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {document.tests.length ? (
        <section className="handover-section">
          <h3>Test results <span className="reported-label">reported, not verified</span></h3>
          <ul className="detail-list">
            {document.tests.map((test, index) => (
              <li key={index}>
                <Badge tone={test.result === 'passed' ? 'success' : test.result === 'failed' ? 'danger' : 'neutral'}>{test.result}</Badge>{' '}
                {test.name}{test.notes ? <span className="muted"> — {test.notes}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {document.gitRef ? (
        <section className="handover-section">
          <h3>Git reference <span className="reported-label">reported, not checked</span></h3>
          <code className="path-text">{document.gitRef}</code>
        </section>
      ) : null}

      {document.avoidChanging.length ? (
        <section className="handover-section">
          <h3>Do not change</h3>
          <ul className="detail-list tone-warning">
            {document.avoidChanging.map((item, index) => <li key={index}>{item}</li>)}
          </ul>
        </section>
      ) : null}

      <section className="handover-section">
        <h3>Inspect next</h3>
        <div className="inspect-grid">
          <div>
            <h4><CheckCircle2 size={14} aria-hidden /> Memories</h4>
            {document.inspect.memories.length ? (
              <ul className="inspect-list">
                {document.inspect.memories.map((memory) => (
                  <li key={memory.id}>
                    <a href={`#/projects/${projectId}/memories/${memory.id}`}>
                      <Link2 size={12} aria-hidden /> {memory.content.slice(0, 90)}{memory.content.length > 90 ? '…' : ''}
                    </a>
                    <Badge tone={memory.confirmed ? 'success' : 'warning'}>{memory.confirmed ? 'confirmed' : 'unconfirmed'}</Badge>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">None.</p>}
          </div>
          <div>
            <h4><ArrowRight size={14} aria-hidden /> Tasks</h4>
            {document.inspect.tasks.length ? (
              <ul className="inspect-list">
                {document.inspect.tasks.map((task) => (
                  <li key={task.id}>
                    <a href={`#/projects/${projectId}/tasks/${task.id}`}><Link2 size={12} aria-hidden /> {task.title}</a>
                    <Badge tone="neutral">{titleCase(task.status)}</Badge>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">None.</p>}
          </div>
        </div>
      </section>

      <div className="note">
        <ShieldAlert size={15} aria-hidden />
        <span>Provenance is part of the document. Agent text is not a user requirement unless it is owner-confirmed.</span>
      </div>
    </Panel>
  );
}

function FactGroup({ title, description, facts, tone }: {
  title: string; description?: string; facts: HandoverFact[]; tone?: 'danger';
}) {
  if (facts.length === 0) return null;
  return (
    <section className="handover-section">
      <h3>{title}{description ? <span className="section-hint">{description}</span> : null}</h3>
      <ul className={`fact-list ${tone === 'danger' ? 'tone-danger' : ''}`}>
        {facts.map((fact, index) => (
          <li key={index}>
            <span className="fact-text">{fact.text}</span>
            <span className="fact-badges">
              <Badge tone={confidenceTone(fact.confidence)}>{fact.confidence}</Badge>
              <Badge tone="neutral">{fact.source}</Badge>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
