import { useState } from 'react';
import { AlertTriangle, Boxes, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime, relativeTime, titleCase } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { useApp } from '../state/AppContext';
import {
  Badge, Button, ConfirmDialog, EmptyState, ErrorState, LoadingList, PageHeader, Panel,
} from '../components/ui';

export function EmbeddingsPage() {
  const { notify } = useApp();
  const status = useAsync(() => api.embeddings.status(), []);
  const [reindexOpen, setReindexOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const data = status.data;
  const hashProvider = data?.provider.name === 'hash';

  const retry = async () => {
    setBusy(true);
    try {
      const result = await api.embeddings.retry();
      status.reload();
      notify('success', 'Retry queued', result.enabled ? `${result.requeued} job(s) queued` : 'Embeddings are disabled');
    } catch (error) {
      notify('error', 'Could not retry jobs', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const reindex = async () => {
    setBusy(true);
    try {
      const result = await api.embeddings.reindex();
      setReindexOpen(false);
      status.reload();
      notify('success', 'Reindex started', result.queued ? 'The active index is rebuilding.' : (result.reason ?? 'Nothing to reindex.'));
    } catch (error) {
      notify('error', 'Could not start reindex', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Embeddings"
        description="Local vector search for memories. Keyword search still works when the provider is offline."
        actions={(
          <>
            <Button icon={RefreshCw} onClick={status.reload}>Refresh</Button>
            <Button icon={RotateCcw} onClick={retry} disabled={!data?.enabled || busy}>Retry failed</Button>
            <Button variant="primary" icon={RotateCcw} onClick={() => setReindexOpen(true)} disabled={!data?.enabled || busy}>Reindex</Button>
          </>
        )}
      />

      {status.error ? <ErrorState error={status.error} retry={status.reload} /> : null}
      {status.loading && !data ? <Panel><LoadingList rows={4} /></Panel> : null}

      {data && !data.enabled ? (
        <Panel>
          <EmptyState
            icon={Boxes}
            title="Embeddings are off"
            body="Keyword search works. Semantic and hybrid requests fall back to keyword until a provider is configured."
          />
        </Panel>
      ) : null}

      {data?.enabled ? (
        <>
          {hashProvider ? (
            <div className="note note-warning">
              <AlertTriangle size={16} aria-hidden />
              <span>
                The active provider is <strong>hash</strong>. It is an offline check, not a real embedding
                model. Do not treat its results as semantic quality.
              </span>
            </div>
          ) : null}

          <div className="stats-grid">
            <div className="stat-card">
              <div className="stat-top"><span>Provider</span><Boxes size={16} aria-hidden /></div>
              <strong className="stat-value">{data.provider.name ?? 'Unknown'}</strong>
              <span className="stat-detail">{data.provider.reachable ? 'Reachable' : (data.provider.error ?? 'Unreachable')}</span>
            </div>
            <div className="stat-card">
              <div className="stat-top"><span>Dimension</span><Search size={16} aria-hidden /></div>
              <strong className="stat-value">{data.provider.dimension ?? '—'}</strong>
              <span className="stat-detail">Cosine distance</span>
            </div>
            <div className="stat-card">
              <div className="stat-top"><span>Indexed memories</span><Boxes size={16} aria-hidden /></div>
              <strong className="stat-value">{data.index?.items ?? 0}</strong>
              <span className="stat-detail">{data.index?.status ?? 'No index'}</span>
            </div>
            <div className="stat-card">
              <div className="stat-top"><span>Queue</span><RefreshCw size={16} aria-hidden /></div>
              <strong className="stat-value">{data.index?.jobs?.pending ?? 0}</strong>
              <span className="stat-detail">{data.index?.jobs?.failed ?? 0} failed</span>
            </div>
          </div>

          <div className="two-column">
            <Panel title="Active provider">
              <dl className="key-values">
                <div><dt>Provider</dt><dd>{data.provider.name ?? '—'}</dd></div>
                <div><dt>Model</dt><dd className="truncate" title={data.provider.model}>{data.provider.model ?? '—'}</dd></div>
                <div><dt>Digest</dt><dd className="mono truncate" title={data.provider.modelDigest}>{data.provider.modelDigest ?? '—'}</dd></div>
                <div><dt>Runtime</dt><dd className="mono">{data.provider.runtimeVersion ?? '—'}</dd></div>
                <div><dt>Dimension</dt><dd>{data.provider.dimension ?? '—'}</dd></div>
                <div><dt>Health</dt><dd>{data.provider.reachable ? <Badge tone="success">Reachable</Badge> : <Badge tone="danger">Offline</Badge>}</dd></div>
              </dl>
              {!data.provider.reachable ? (
                <div className="note note-warning"><AlertTriangle size={15} aria-hidden /><span>{data.provider.error ?? 'Provider is not reachable.'}</span></div>
              ) : null}
              <div className="note">
                <Search size={15} aria-hidden />
                <span>When the provider is offline, hybrid search returns keyword results and says so. Nothing is invented.</span>
              </div>
            </Panel>

            <Panel title="Index">
              {data.index ? (
                <>
                  <dl className="key-values">
                    <div><dt>Status</dt><dd><Badge tone={data.index.status === 'active' ? 'success' : 'warning'}>{titleCase(data.index.status)}</Badge></dd></div>
                    <div><dt>Index id</dt><dd className="mono truncate">{data.index.id}</dd></div>
                    <div><dt>Created</dt><dd>{formatDateTime(data.index.createdAt)}</dd></div>
                    <div><dt>Activated</dt><dd>{data.index.activatedAt ? relativeTime(data.index.activatedAt) : 'Not yet'}</dd></div>
                    <div><dt>Items</dt><dd>{data.index.items ?? 0}</dd></div>
                  </dl>
                  <div className="job-grid">
                    <div><strong>{data.index?.jobs?.pending ?? 0}</strong><span>Pending</span></div>
                    <div><strong>{data.index?.jobs?.processing ?? 0}</strong><span>Processing</span></div>
                    <div><strong>{data.index?.jobs?.completed ?? 0}</strong><span>Completed</span></div>
                    <div className={data.index.jobs?.failed ? 'danger' : ''}><strong>{data.index.jobs?.failed ?? 0}</strong><span>Failed</span></div>
                  </div>
                </>
              ) : <EmptyState icon={Boxes} title="No index" body="The first memory with embeddings on starts an index." />}
              <dl className="key-values">
                <div><dt>Last worker tick</dt><dd>{data.lastTickAt ? relativeTime(data.lastTickAt) : 'Never'}</dd></div>
              </dl>
              {data.lastError ? (
                <div className="note note-warning"><AlertTriangle size={15} aria-hidden /><span>{data.lastError}</span></div>
              ) : null}
            </Panel>
          </div>

          <Panel title="All indexes">
            {data.indexes.length === 0 ? <EmptyState icon={Boxes} title="No indexes" /> : (
              <div className="table-scroll">
                <table className="data-table compact">
                  <thead><tr><th>Model</th><th>Provider</th><th>Status</th><th>Dimension</th><th>Created</th><th>Activated</th></tr></thead>
                  <tbody>
                    {data.indexes.map((index) => (
                      <tr key={index.id}>
                        <td>{index.model}</td>
                        <td>{index.provider}</td>
                        <td><Badge tone={index.status === 'active' ? 'success' : index.status === 'building' ? 'warning' : 'neutral'}>{index.status}</Badge></td>
                        <td>{index.dimension}</td>
                        <td>{formatDateTime(index.createdAt)}</td>
                        <td>{index.activatedAt ? formatDateTime(index.activatedAt) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      ) : null}

      <ConfirmDialog
        open={reindexOpen}
        title="Reindex all memories?"
        danger
        confirmLabel="Start reindex"
        busy={busy}
        onCancel={() => setReindexOpen(false)}
        onConfirm={reindex}
        body={(
          <p>
            This clears the active index and queues every live memory again. Search falls back to
            keyword while the new index builds. No memory content is deleted.
          </p>
        )}
      />
    </div>
  );
}
