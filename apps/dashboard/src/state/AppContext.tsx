import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api, ApiError } from '../lib/api';
import type { Project, StatusInfo } from '../lib/types';

export interface Toast {
  id: number;
  tone: 'success' | 'error' | 'info';
  title: string;
  detail?: string;
}

interface AppContextValue {
  projects: Project[];
  projectsLoading: boolean;
  projectsError: Error | null;
  refreshProjects: () => void;
  status: StatusInfo | null;
  online: boolean;
  statusError: Error | null;
  refreshStatus: () => void;
  notify: (tone: Toast['tone'], title: string, detail?: string) => void;
  toasts: Toast[];
  dismissToast: (id: number) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState<Error | null>(null);
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [statusError, setStatusError] = useState<Error | null>(null);
  const [online, setOnline] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);

  const notify = useCallback((tone: Toast['tone'], title: string, detail?: string) => {
    const id = ++toastId.current;
    setToasts((current) => [...current.slice(-3), { id, tone, title, detail }]);
    window.setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 6000);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const refreshProjects = useCallback(() => {
    setProjectsLoading(true);
    api.projects.list()
      .then((value) => { setProjects(value); setProjectsError(null); })
      .catch((error: unknown) => setProjectsError(error instanceof Error ? error : new Error(String(error))))
      .finally(() => setProjectsLoading(false));
  }, []);

  const refreshStatus = useCallback(() => {
    api.status()
      .then((value) => { setStatus(value); setStatusError(null); setOnline(true); })
      .catch((error: unknown) => {
        setStatusError(error instanceof Error ? error : new Error(String(error)));
        setOnline(false);
        if (error instanceof ApiError && error.unauthorized) setStatus(null);
      });
  }, []);

  useEffect(() => { refreshProjects(); refreshStatus(); }, [refreshProjects, refreshStatus]);

  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'visible') refreshStatus();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshStatus]);

  // A 401 means every other request will fail too. Refresh status so the banner is honest.
  const value = useMemo<AppContextValue>(() => ({
    projects, projectsLoading, projectsError, refreshProjects,
    status, online, statusError, refreshStatus,
    notify, toasts, dismissToast,
  }), [
    projects, projectsLoading, projectsError, refreshProjects,
    status, online, statusError, refreshStatus, notify, toasts, dismissToast,
  ]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside AppProvider');
  return value;
}
