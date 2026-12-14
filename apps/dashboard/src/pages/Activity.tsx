import { useMemo, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { relativeTime } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { useApp } from '../state/AppContext';
import { ActivityTable } from '../components/ActivityTable';
import {
  Button, EmptyState, ErrorState, LoadingList, PageHeader, Pagination, Panel, SearchInput, Select,
} from '../components/ui';

const PAGE_SIZE = 25;
type Period = 'all' | 'hour' | 'day' | 'week';

export function ActivityPage() {
  const { refreshStatus } = useApp();
  const data = useAsync(() => api.activity(300), []);
  const [agent, setAgent] = useState('');
  const [project, setProject] = useState('');
  const [kind, setKind] = useState('');
  const [result, setResult] = useState('');
  const [period, setPeriod] = useState<Period>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const events = data.data ?? [];
  const agents = useMemo(() => [...new Set(events.map((event) => event.agentName))].sort(), [events]);
  const projects = useMemo(
    () => [...new Set(events.map((event) => event.projectName).filter((name): name is string => Boolean(name)))].sort(),
    [events],
  );

  const filtered = useMemo(() => {
    const cutoff = period === 'all' ? 0 : Date.now() - ({ hour: 3_600_000, day: 86_400_000, week: 604_800_000 }[period] ?? 0);
    const term = search.trim().toLowerCase();
    return events.filter((event) => {
      if (agent && event.agentName !== agent) return false;
      if (project && event.projectName !== project) return false;
      if (kind && event.kind !== kind) return false;
      if (result === 'success' && !event.success) return false;
      if (result === 'failure' && event.success) return false;
      if (cutoff && new Date(event.createdAt).getTime() < cutoff) return false;
      if (term && !`${event.name} ${event.agentName} ${event.error ?? ''}`.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [events, agent, project, kind, result, period, search]);

  const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const failures = filtered.filter((event) => !event.success).length;

  const reset = () => {
    setAgent(''); setProject(''); setKind(''); setResult(''); setPeriod('all'); setSearch(''); setPage(1);
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="Activity"
        description="MCP tool, resource and prompt traffic. Names, sizes and timings only — never arguments or results."
        actions={(
          <>
            <Button icon={RefreshCw} onClick={data.reload}>Refresh</Button>
            <Button icon={RefreshCw} variant="ghost" onClick={refreshStatus} aria-label="Refresh backend status" />
          </>
        )}
      />

      <div className="filter-bar activity-filters">
        <SearchInput value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="Filter operation, agent or error" label="Filter activity" />
        <Select aria-label="Filter by agent" value={agent} onChange={(event) => { setAgent(event.target.value); setPage(1); }}>
          <option value="">All agents</option>
          {agents.map((name) => <option key={name} value={name}>{name}</option>)}
        </Select>
        <Select aria-label="Filter by project" value={project} onChange={(event) => { setProject(event.target.value); setPage(1); }}>
          <option value="">All projects</option>
          {projects.map((name) => <option key={name} value={name}>{name}</option>)}
        </Select>
        <Select aria-label="Filter by operation kind" value={kind} onChange={(event) => { setKind(event.target.value); setPage(1); }}>
          <option value="">All operations</option>
          <option value="tool">Tools</option>
          <option value="resource">Resources</option>
          <option value="prompt">Prompts</option>
        </Select>
        <Select aria-label="Filter by result" value={result} onChange={(event) => { setResult(event.target.value); setPage(1); }}>
          <option value="">All results</option>
          <option value="success">Success</option>
          <option value="failure">Failure</option>
        </Select>
        <Select aria-label="Filter by time period" value={period} onChange={(event) => { setPeriod(event.target.value as Period); setPage(1); }}>
          <option value="all">All time</option>
          <option value="hour">Last hour</option>
          <option value="day">Last 24 hours</option>
          <option value="week">Last 7 days</option>
        </Select>
        <Button size="sm" variant="ghost" onClick={reset}>Reset</Button>
      </div>

      <div className="activity-summary">
        <span>{filtered.length} events shown</span>
        <span className="muted">Loaded {events.length} recent records</span>
        {failures > 0 ? <span className="text-danger">{failures} failed</span> : <span className="text-success">No failures in this view</span>}
        {events[0] ? <span className="muted">Latest {relativeTime(events[0].createdAt)}</span> : null}
      </div>

      {data.error ? <ErrorState error={data.error} retry={data.reload} /> : null}
      {data.loading && !data.data ? <Panel><LoadingList rows={5} /></Panel> : null}

      {!data.loading && filtered.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Activity}
            title={events.length === 0 ? 'No traffic recorded' : 'No events match'}
            body={events.length === 0
              ? 'Connect an agent through MCP and call a tool. Traffic appears here.'
              : 'Clear a filter to see more events.'}
            action={events.length > 0 ? <Button onClick={reset}>Reset filters</Button> : undefined}
          />
        </Panel>
      ) : null}

      {filtered.length > 0 ? (
        <Panel>
          <ActivityTable events={visible} />
          <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPage={setPage} />
        </Panel>
      ) : null}
    </div>
  );
}
