import { FolderKanban } from 'lucide-react';
import type { ReactNode } from 'react';
import { navigate } from '../lib/router';
import type { Project } from '../lib/types';
import { useApp } from '../state/AppContext';
import { Button, EmptyState, ErrorState, Skeleton } from './ui';

export function ProjectGate({ projectId, children }: {
  projectId: string | null;
  children: (project: Project) => ReactNode;
}) {
  const { projects, projectsLoading, projectsError, refreshProjects } = useApp();

  if (!projectId) {
    return (
      <EmptyState
        icon={FolderKanban}
        title="Select a project"
        body="Open a project from the sidebar or the project explorer to use its workspace."
        action={<Button variant="primary" onClick={() => navigate('projects')}>Open projects</Button>}
      />
    );
  }
  if (projectsError && projects.length === 0) {
    return <ErrorState error={projectsError} retry={refreshProjects} />;
  }
  if (projectsLoading && projects.length === 0) {
    return <div className="panel"><Skeleton lines={5} /></div>;
  }
  const project = projects.find((item) => item.id === projectId);
  if (!project) {
    return (
      <EmptyState
        icon={FolderKanban}
        title="Project not found"
        body="This project was deleted, or it belongs to another data folder."
        action={<Button onClick={() => navigate('projects')}>Back to projects</Button>}
      />
    );
  }
  return <>{children(project)}</>;
}
