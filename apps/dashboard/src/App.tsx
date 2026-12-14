import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useRoute } from './lib/router';
import { useApp } from './state/AppContext';
import { Sidebar } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { ProjectGate } from './components/ProjectGate';
import { Toasts } from './components/Toasts';
import { Button } from './components/ui';
import { OverviewPage } from './pages/Overview';
import { ProjectsPage } from './pages/Projects';
import { ProjectHomePage } from './pages/ProjectHome';
import { MemoriesPage } from './pages/Memories';
import { TasksPage } from './pages/Tasks';
import { DecisionsPage } from './pages/Decisions';
import { CheckpointsPage } from './pages/Checkpoints';
import { HandoversPage } from './pages/Handovers';
import { ActivityPage } from './pages/Activity';
import { AgentsPage } from './pages/Agents';
import { ConnectionsPage } from './pages/Connections';
import { EmbeddingsPage } from './pages/Embeddings';
import { SettingsPage } from './pages/Settings';

export function App() {
  const route = useRoute();
  const { online, refreshStatus } = useApp();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const scrollRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setSidebarOpen(false);
    const scroller = scrollRef.current;
    if (scroller) {
      if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: 0 });
      else scroller.scrollTop = 0;
    }
  }, [route.page, route.projectId, route.itemId]);

  const projectPage = (projectId: string) => {
    switch (route.page) {
      case 'memories': return <MemoriesPage projectId={projectId} focusId={route.itemId} />;
      case 'tasks': return <TasksPage projectId={projectId} focusId={route.itemId} />;
      case 'decisions': return <DecisionsPage projectId={projectId} />;
      case 'checkpoints': return <CheckpointsPage projectId={projectId} focusId={route.itemId} />;
      case 'handovers': return <HandoversPage projectId={projectId} focusId={route.itemId} />;
      default: return <ProjectHomePage projectId={projectId} />;
    }
  };

  const content = (() => {
    if (route.projectId) {
      return <ProjectGate projectId={route.projectId}>{(project) => projectPage(project.id)}</ProjectGate>;
    }
    switch (route.page) {
      case 'projects': return <ProjectsPage />;
      case 'activity': return <ActivityPage />;
      case 'agents': return <AgentsPage />;
      case 'connections': return <ConnectionsPage />;
      case 'embeddings': return <EmbeddingsPage />;
      case 'settings': return <SettingsPage />;
      default: return <OverviewPage />;
    }
  })();

  return (
    <div className="app-shell">
      <Sidebar
        open={sidebarOpen}
        projectId={route.projectId}
        page={route.page}
        onNavigate={() => setSidebarOpen(false)}
      />
      {sidebarOpen ? <button type="button" className="sidebar-scrim" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} /> : null}
      <div className="app-main">
        <Topbar page={route.page} projectId={route.projectId} onMenu={() => setSidebarOpen((value) => !value)} />
        {!online ? (
          <div className="offline-banner" role="status">
            <AlertTriangle size={15} aria-hidden />
            <span>The backend is offline. The dashboard shows the last data it could read.</span>
            <Button size="sm" variant="ghost" icon={RefreshCw} onClick={refreshStatus}>Reconnect</Button>
          </div>
        ) : null}
        <main className="page-scroll" ref={scrollRef}>
          <div className="page">{content}</div>
        </main>
      </div>
      <Toasts />
    </div>
  );
}
