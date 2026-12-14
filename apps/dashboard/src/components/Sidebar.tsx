import {
  Activity, Bot, Boxes, Cable, FolderKanban, LayoutDashboard, ListTodo, Settings,
  ArrowRightLeft, Flag, Scale, Brain, ChevronDown,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { href, navigate, type PageName } from '../lib/router';
import { useApp } from '../state/AppContext';
import { Dot } from './ui';

interface NavItem { page: PageName; label: string; icon: LucideIcon }

const main: NavItem[] = [
  { page: 'overview', label: 'Dashboard', icon: LayoutDashboard },
  { page: 'projects', label: 'Projects', icon: FolderKanban },
];

const workspace: NavItem[] = [
  { page: 'overview', label: 'Project overview', icon: LayoutDashboard },
  { page: 'memories', label: 'Memories', icon: Brain },
  { page: 'tasks', label: 'Tasks', icon: ListTodo },
  { page: 'decisions', label: 'Decisions', icon: Scale },
  { page: 'checkpoints', label: 'Checkpoints', icon: Flag },
  { page: 'handovers', label: 'Handovers', icon: ArrowRightLeft },
];

const connections: NavItem[] = [
  { page: 'agents', label: 'Agents', icon: Bot },
  { page: 'connections', label: 'MCP Connections', icon: Cable },
];

const system: NavItem[] = [
  { page: 'activity', label: 'Activity', icon: Activity },
  { page: 'embeddings', label: 'Embeddings', icon: Boxes },
  { page: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar({ open, projectId, page, onNavigate }: {
  open: boolean;
  projectId: string | null;
  page: PageName;
  onNavigate: () => void;
}) {
  const { projects, status, online } = useApp();
  const project = projects.find((item) => item.id === projectId) ?? null;

  const link = (item: NavItem) => {
    const active = item.page === page && !projectId;
    const target = href(item.page);
    return (
      <a
        key={item.label}
        href={target}
        className={active ? 'nav-item active' : 'nav-item'}
        onClick={onNavigate}
        aria-current={active ? 'page' : undefined}
      >
        <item.icon size={16} aria-hidden />
        <span>{item.label}</span>
      </a>
    );
  };

  const projectLink = (item: NavItem) => {
    if (!projectId) return null;
    const active = page === item.page;
    return (
      <a
        key={item.label}
        href={href(item.page, projectId)}
        className={active ? 'nav-item active' : 'nav-item'}
        onClick={onNavigate}
        aria-current={active ? 'page' : undefined}
      >
        <item.icon size={16} aria-hidden />
        <span>{item.label}</span>
      </a>
    );
  };

  return (
    <aside className={open ? 'sidebar open' : 'sidebar'}>
      <div className="brand">
        <div className="brand-mark" aria-hidden>AM</div>
        <div>
          <strong>AgentMemory</strong>
          <span>v{status?.version ?? '1.0.0'}</span>
        </div>
      </div>

      <div className="project-picker">
        <label htmlFor="project-select">Current project</label>
        <div className="select-wrap">
          <select
            id="project-select"
            value={projectId ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              navigate(value ? 'overview' : 'projects', value || null);
              onNavigate();
            }}
          >
            <option value="">All projects</option>
            {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <ChevronDown size={14} aria-hidden />
        </div>
      </div>

      <nav className="nav" aria-label="Main navigation">
        <div className="nav-group"><span className="nav-label">Overview</span>{main.map(link)}</div>
        <div className="nav-group">
          <span className="nav-label">Project workspace</span>
          {projectId
            ? workspace.map(projectLink)
            : <span className="nav-hint">Select a project to open its workspace.</span>}
        </div>
        <div className="nav-group"><span className="nav-label">Connections</span>{connections.map(link)}</div>
        <div className="nav-group"><span className="nav-label">System</span>{system.map(link)}</div>
      </nav>

      <footer className="sidebar-footer">
        <div className={online ? 'connection-line' : 'connection-line offline'}>
          <Dot tone={online ? 'success' : 'danger'} />
          <span>{online ? 'Backend connected' : 'Backend offline'}</span>
        </div>
        {project ? <span className="sidebar-project" title={project.name}>{project.name}</span> : null}
      </footer>
    </aside>
  );
}
