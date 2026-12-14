import { useEffect, useState } from 'react';

export const PROJECT_SECTIONS = [
  'overview', 'memories', 'tasks', 'decisions', 'checkpoints', 'handovers',
] as const;
export const GLOBAL_SECTIONS = ['overview', 'projects', 'activity', 'agents', 'connections', 'embeddings', 'settings'] as const;

export type PageName = typeof GLOBAL_SECTIONS[number] | (typeof PROJECT_SECTIONS)[number];

export interface Route {
  page: PageName;
  projectId: string | null;
  itemId: string | null;
}

const PROJECT_PAGES = new Set<string>(PROJECT_SECTIONS);
const GLOBAL_PAGES = new Set<string>(GLOBAL_SECTIONS);

export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'projects' && parts[1]) {
    const projectId = decodeURIComponent(parts[1]);
    const section = parts[2] ?? 'overview';
    return {
      page: PROJECT_PAGES.has(section) ? (section as PageName) : 'overview',
      projectId,
      itemId: parts[3] ? decodeURIComponent(parts[3]) : null,
    };
  }
  if (parts[0] === 'projects' && !parts[1]) return { page: 'projects', projectId: null, itemId: null };
  const page = parts[0] && GLOBAL_PAGES.has(parts[0]) ? (parts[0] as PageName) : 'overview';
  return { page, projectId: null, itemId: null };
}

export function href(page: PageName, projectId?: string | null, itemId?: string | null): string {
  if (projectId && (PROJECT_PAGES.has(page) || page === 'overview')) {
    const base = `#/projects/${encodeURIComponent(projectId)}/${page}`;
    return itemId ? `${base}/${encodeURIComponent(itemId)}` : base;
  }
  return `#/${page}`;
}

export function navigate(page: PageName, projectId?: string | null, itemId?: string | null): void {
  const next = href(page, projectId, itemId);
  if (window.location.hash === next) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    return;
  }
  window.location.hash = next;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const update = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return route;
}

export const projectHref = (section: (typeof PROJECT_SECTIONS)[number], projectId: string, itemId?: string) =>
  href(section, projectId, itemId);
