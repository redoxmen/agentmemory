import { useState } from 'react';
import { AlertTriangle, Database, FileJson, RefreshCw, Server, Settings as SettingsIcon } from 'lucide-react';
import { api, isTauri } from '../lib/api';
import { formatDateTime, formatJson, formatUptime } from '../lib/format';
import { useApp } from '../state/AppContext';
import {
  Badge, Button, ConfirmDialog, CopyButton, ErrorState, PageHeader, Panel, Skeleton,
} from '../components/ui';

export function SettingsPage() {
  const { status, online, statusError, refreshStatus, notify } = useApp();
  const [stopOpen, setStopOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const diagnostics = status ? {
    version: status.version,
    node: status.node,
    pid: status.pid,
    uptimeSeconds: status.uptimeSeconds,
    apiPort: status.apiPort,
    mcpPort: status.mcpPort,
    dataDir: status.dataDir,
    database: status.database,
    generatedAt: new Date().toISOString(),
  } : null;

  const stop = async () => {
    setBusy(true);
    try {
      await api.admin.shutdown();
      setStopOpen(false);
      notify('success', 'Backend shutdown requested', 'The dashboard stays open. Closing it never stops the backend.');
      window.setTimeout(refreshStatus, 1500);
    } catch (error) {
      notify('error', 'Could not stop the backend', error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Settings"
        description="Backend, runtime and local data information. No secret is shown here."
        actions={<Button icon={RefreshCw} onClick={refreshStatus}>Refresh</Button>}
      />

      {statusError && !status ? <ErrorState error={statusError} retry={refreshStatus} /> : null}

      <div className="two-column">
        <Panel title="Application" actions={<SettingsIcon size={15} className="muted-icon" aria-hidden />}>
          <dl className="key-values">
            <div><dt>Application</dt><dd>AgentMemory Dashboard</dd></div>
            <div><dt>Dashboard version</dt><dd>1.0.0</dd></div>
            <div><dt>Desktop shell</dt><dd>{isTauri() ? 'Tauri' : 'Browser development mode'}</dd></div>
            <div><dt>Backend version</dt><dd>{status?.version ?? '—'}</dd></div>
            <div><dt>Backend state</dt><dd>{online ? <Badge tone="success">Healthy</Badge> : <Badge tone="danger">Unreachable</Badge>}</dd></div>
          </dl>
          <div className="note">
            <Server size={15} aria-hidden />
            <span>Closing this window does not stop the backend. Use the shutdown action below only when you mean to stop it.</span>
          </div>
        </Panel>

        <Panel title="Runtime" actions={<Server size={15} className="muted-icon" aria-hidden />}>
          {status ? (
            <dl className="key-values">
              <div><dt>Node</dt><dd className="mono">{status.node}</dd></div>
              <div><dt>Process id</dt><dd className="mono">{status.pid}</dd></div>
              <div><dt>Uptime</dt><dd>{formatUptime(status.uptimeSeconds)}</dd></div>
              <div><dt>API port</dt><dd className="mono">{status.apiPort ?? '—'}</dd></div>
              <div><dt>MCP port</dt><dd className="mono">{status.mcpPort ?? '—'}</dd></div>
              <div><dt>Executable</dt><dd className="mono truncate" title={status.execPath}>{status.execPath}</dd></div>
            </dl>
          ) : <Skeleton lines={5} />}
        </Panel>

        <Panel title="Local data" actions={<Database size={15} className="muted-icon" aria-hidden />}>
          {status ? (
            <>
              <dl className="key-values">
                <div><dt>Data folder</dt><dd className="mono truncate" title={status.dataDir}>{status.dataDir}</dd></div>
                <div><dt>Database</dt><dd>SQLite {status.database.sqliteVersion}</dd></div>
                <div><dt>sqlite-vec</dt><dd>{status.database.vecVersion}</dd></div>
                <div><dt>Schema</dt><dd>Version {status.database.schemaVersion}</dd></div>
                <div><dt>Rows</dt><dd>{status.database.projects} projects · {status.database.memories} memories · {status.database.tasks} tasks · {status.database.decisions} decisions</dd></div>
              </dl>
              <div className="note">
                <Database size={15} aria-hidden />
                <span>Agent tokens are hashed in the database. The admin token and agent credential files are stored separately and are never displayed.</span>
              </div>
            </>
          ) : <Skeleton lines={5} />}
        </Panel>

        <Panel title="Diagnostics" actions={diagnostics ? <CopyButton value={formatJson(diagnostics)} label="Copy JSON" /> : null}>
          <div className="note"><FileJson size={15} aria-hidden /><span>This export contains ports, paths and counts. It contains no tokens or instance secret.</span></div>
          <pre className="code-block diagnostics">{diagnostics ? formatJson(diagnostics) : 'Unavailable until the backend answers.'}</pre>
          <p className="muted">Backup and restore use <code>app\maintenance.cjs</code> with the bundled Node runtime. This dashboard does not run or delete backups.</p>
        </Panel>
      </div>

      <Panel title="Danger zone">
        <div className="danger-row">
          <div>
            <strong>Stop the backend</strong>
            <p className="muted">Agents disconnect. The dashboard stays open. Start the backend again from the bridge or the app.</p>
          </div>
          <Button variant="danger" icon={AlertTriangle} onClick={() => setStopOpen(true)}>Stop backend</Button>
        </div>
      </Panel>

      <ConfirmDialog
        open={stopOpen}
        title="Stop the AgentMemory backend?"
        danger
        confirmLabel="Stop backend"
        busy={busy}
        onCancel={() => setStopOpen(false)}
        onConfirm={stop}
        body={(
          <p>
            Running agents lose their connection. The dashboard does not close, and closing it never
            stops the backend. You must start the backend again before agents can reconnect.
          </p>
        )}
      />

      {status ? <p className="page-footnote">Status read at {formatDateTime(new Date().toISOString())}.</p> : null}
      {!online && status ? <p className="page-footnote">The last status is cached from before the backend became unavailable.</p> : null}
    </div>
  );
}
