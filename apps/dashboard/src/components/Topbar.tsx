import { Menu, RefreshCw } from 'lucide-react';
import type { PageName } from '../lib/router';
import { useApp } from '../state/AppContext';
import { Button, Dot } from './ui';

const LABELS: Record<PageName, string> = {
  overview: 'Dashboard', projects: 'Projects', memories: 'Memories', tasks: 'Tasks',
  decisions: 'Decisions', checkpoints: 'Checkpoints', handovers: 'Handovers',
  activity: 'Activity', agents: 'Agents', connections: 'MCP Connections',
  embeddings: 'Embeddings', settings: 'Settings',
};

export function Topbar({ page, projectId, onMenu }: {
  page: PageName; projectId: string | null; onMenu: () => void;
}) {
  const { projects, online, refreshStatus, status } = useApp();
  const project = projects.find((item) => item.id === projectId) ?? null;
  const label = project ? (page === 'overview' ? 'Project overview' : LABELS[page]) : LABELS[page];

  return (
    <header className="topbar">
      <Button className="menu-button" variant="ghost" icon={Menu} onClick={onMenu} aria-label="Open navigation" />
      <div className="breadcrumbs">
        <span className="breadcrumb-root">AgentMemory</span>
        <span className="breadcrumb-sep">/</span>
        {project ? (
          <>
            <a href={`#/projects/${project.id}/overview`} className="breadcrumb-project">{project.name}</a>
            <span className="breadcrumb-sep">/</span>
          </>
        ) : null}
        <span className="breadcrumb-current">{label}</span>
      </div>
      <div className="topbar-right">
        <span className={online ? 'status-inline' : 'status-inline offline'}>
          <Dot tone={online ? 'success' : 'danger'} />
          {online ? 'Connected' : 'Offline'}
        </span>
        {status ? <span className="topbar-port">API :{status.apiPort ?? '—'}</span> : null}
        <Button variant="ghost" size="sm" icon={RefreshCw} onClick={refreshStatus} aria-label="Refresh backend status" />
      </div>
    </header>
  );
}
