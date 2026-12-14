import { CheckCircle2, XCircle } from 'lucide-react';
import { formatBytes, formatDateTime, formatDuration, titleCase } from '../lib/format';
import type { ActivityEvent } from '../lib/types';
import { Badge, EmptyState } from './ui';

export function ActivityTable({ events, showProject = true, compact = false }: {
  events: ActivityEvent[]; showProject?: boolean; compact?: boolean;
}) {
  if (events.length === 0) {
    return (
      <EmptyState
        icon={CheckCircle2}
        title="No MCP traffic yet"
        body="Tool, resource and prompt calls appear here. Argument values are never recorded."
      />
    );
  }
  return (
    <div className="table-scroll">
      <table className={`data-table ${compact ? 'compact' : ''}`.trim()}>
        <thead>
          <tr>
            <th scope="col">Result</th>
            <th scope="col">Operation</th>
            <th scope="col">Agent</th>
            {showProject ? <th scope="col">Project</th> : null}
            <th scope="col">Duration</th>
            {!compact ? <th scope="col">Size in / out</th> : null}
            <th scope="col">Time</th>
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.id}>
              <td>
                <span className={event.success ? 'result-ok' : 'result-fail'}>
                  {event.success
                    ? <CheckCircle2 size={15} aria-label="Success" />
                    : <XCircle size={15} aria-label="Failure" />}
                </span>
              </td>
              <td>
                <div className="operation-cell">
                  <span className="mono">{event.name}</span>
                  <Badge tone="neutral">{titleCase(event.kind)}</Badge>
                </div>
                {event.error ? <span className="row-error">{event.error}</span> : null}
              </td>
              <td>{event.agentName}</td>
              {showProject ? <td className="muted">{event.projectName ?? '—'}</td> : null}
              <td className="mono">{formatDuration(event.durationMs)}</td>
              {!compact ? (
                <td className="mono muted">{formatBytes(event.requestBytes)} / {formatBytes(event.responseBytes)}</td>
              ) : null}
              <td className="muted nowrap" title={formatDateTime(event.createdAt)}>{formatDateTime(event.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
