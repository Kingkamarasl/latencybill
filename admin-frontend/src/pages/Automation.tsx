import { useCallback, useEffect, useState } from 'react';
import {
  getAutomationJob, getAutomationSummary, listAutomationJobs, listAutomationQueue,
  type AutomationJob, type AutomationQueueJob, type AutomationSummary
} from '../lib/api';

const STATUSES = ['all', 'queued', 'running', 'succeeded', 'failed', 'skipped'] as const;
type StatusFilter = typeof STATUSES[number];

function when(value: string | null): string {
  return value ? new Date(value).toLocaleString() : '—';
}
function duration(job: AutomationJob): string {
  if (!job.started_at) return '—';
  const end = job.finished_at ? new Date(job.finished_at).getTime() : Date.now();
  const seconds = Math.max(0, Math.round((end - new Date(job.started_at).getTime()) / 1000));
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's';
}
function statusClass(status: string): string {
  if (status === 'succeeded') return 'ok';
  if (status === 'failed') return 'danger';
  if (status === 'running' || status === 'queued') return 'warn';
  return '';
}

export default function Automation() {
  const [summary, setSummary] = useState<AutomationSummary | null>(null);
  const [jobs, setJobs] = useState<AutomationJob[]>([]);
  const [queueJobs, setQueueJobs] = useState<AutomationQueueJob[]>([]);
  const [selected, setSelected] = useState<AutomationJob | null>(null);
  const [status, setStatus] = useState<StatusFilter>('all');
  const [jobKey, setJobKey] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (append = false, nextCursor?: string | null) => {
    setLoading(true);
    try {
      const [overview, result, queue] = await Promise.all([
        getAutomationSummary(),
        listAutomationJobs({
          status: status === 'all' ? undefined : status,
          jobKey: jobKey.trim() || undefined,
          limit: 25,
          cursor: append ? (nextCursor || undefined) : undefined
        }),
        listAutomationQueue()
      ]);
      setSummary(overview);
      setQueueJobs(queue.jobs);
      setJobs((current) => append ? [...current, ...result.jobs] : result.jobs);
      setCursor(result.nextCursor);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load automation history');
    } finally {
      setLoading(false);
    }
  }, [status, jobKey]);

  useEffect(() => { void load(); }, []); // Initial load; filters apply only on explicit submit

  const openJob = async (id: string) => {
    try {
      setSelected(await getAutomationJob(id));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load run details');
    }
  };

  const metrics = summary?.metrics;
  const queueMetrics = summary?.queue;
  return (
    <>
      <div className="panel spread">
        <div>
          <h2 style={{ margin: 0 }}>Automation operations</h2>
          <p className="muted" style={{ marginBottom: 0 }}>Execution history, worker health and failure diagnostics across the platform.</p>
        </div>
        <button className="primary" disabled={loading} onClick={() => void load()}>Refresh</button>
      </div>

      <div className="row">
        {[
          ['Runs · 24 hours', metrics?.runs_24h ?? '—'],
          ['Running now', queueMetrics?.running ?? '—'],
          ['Queued · queue', queueMetrics?.queued ?? '—'],
          ['Dead-lettered', queueMetrics?.dead ?? '—'],
          ['Failed · 24 hours', metrics?.failed_24h ?? '—'],
          ['Failed · all time', metrics?.failed_total ?? '—']
        ].map(([label, value]) => (
          <div className="panel" key={label} style={{ flex: 1, minWidth: 145 }}>
            <div className="muted" style={{ fontSize: 12 }}>{label}</div>
            <div style={{ fontSize: 26, fontWeight: 700, marginTop: 5 }}>{value}</div>
          </div>
        ))}
      </div>

      {error && <div className="panel error" role="alert">{error}</div>}

      <div className="panel">
        <div className="spread" style={{ marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>Worker queue</h3>
          <span className="muted">{queueMetrics?.running ?? 0} running · {queueMetrics?.queued ?? 0} queued · {queueMetrics?.dead ?? 0} dead-lettered</span>
        </div>
        <p className="muted">Oldest queued job: {when(queueMetrics?.oldest_queued_at || null)}. Jobs in the dead-letter state require investigation; they are not automatically replayed.</p>
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr><th>Created</th><th>Job</th><th>Tenant scope</th><th>Queue state</th><th>Attempts</th><th>Lease / Worker</th><th>Last error</th></tr></thead>
            <tbody>
              {queueJobs.map((job) => (
                <tr key={job.id}>
                  <td className="muted">{when(job.created_at)}</td>
                  <td><code>{job.job_key}</code></td>
                  <td>{job.tenant_id || 'All tenants'}</td>
                  <td><span className={'badge ' + statusClass(job.status === 'dead' ? 'failed' : job.status)}>{job.status}</span></td>
                  <td>{job.attempt_count}/{job.max_attempts}</td>
                  <td className="muted">{job.locked_by || (job.lease_expires_at ? when(job.lease_expires_at) : '—')}</td>
                  <td className="error">{job.last_error || '—'}</td>
                </tr>
              ))}
              {!queueJobs.length && <tr><td colSpan={7} className="muted">No queued automation jobs yet. The scheduler will enqueue the next hourly expiry cycle.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <div className="spread" style={{ marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>Job runs</h3>
          <span className="muted">Latest execution records</span>
        </div>
        <div className="row" style={{ marginBottom: 14 }}>
          <div className="field">
            <label htmlFor="automation-status">Status</label>
            <select id="automation-status" value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
              {STATUSES.map((item) => <option key={item} value={item}>{item === 'all' ? 'All statuses' : item}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="automation-key">Job type</label>
            <input id="automation-key" value={jobKey} onChange={(e) => setJobKey(e.target.value)} placeholder="e.g. expiry_cron" />
          </div>
          <button className="primary" style={{ alignSelf: 'flex-end' }} disabled={loading} onClick={() => void load()}>Apply filters</button>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr><th>Created</th><th>Job</th><th>Scope</th><th>Status</th><th>Duration</th><th>Attempt</th><th>Run ID</th></tr></thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id} onClick={() => void openJob(job.id)} style={{ cursor: 'pointer' }}>
                  <td className="muted">{when(job.created_at)}</td>
                  <td><code>{job.job_key}</code></td>
                  <td>{job.scope_key}</td>
                  <td><span className={'badge ' + statusClass(job.status)}>{job.status}</span></td>
                  <td>{duration(job)}</td>
                  <td>{job.attempt_count}/{job.max_attempts}</td>
                  <td className="muted"><code>{job.id.slice(0, 8)}</code></td>
                </tr>
              ))}
              {!jobs.length && <tr><td colSpan={7} className="muted">{loading ? 'Loading job history…' : 'No automation runs match these filters.'}</td></tr>}
            </tbody>
          </table>
        </div>
        {cursor && <p><button disabled={loading} onClick={() => void load(true, cursor)}>Load more</button></p>}
      </div>

      {selected && (
        <div className="panel">
          <div className="spread">
            <div>
              <h3 style={{ margin: 0 }}>Run details</h3>
              <p className="muted" style={{ margin: '4px 0 0' }}>{selected.job_key} · {selected.id}</p>
            </div>
            <button onClick={() => setSelected(null)}>Close details</button>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <span className={'badge ' + statusClass(selected.status)}>{selected.status}</span>
            <span className="muted">Scope: {selected.scope_key}</span>
            <span className="muted">Tenant: {selected.tenant_id || 'Platform-wide'}</span>
            <span className="muted">Attempt: {selected.attempt_count}/{selected.max_attempts}</span>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <div><div className="muted">Scheduled</div><strong>{when(selected.scheduled_at)}</strong></div>
            <div><div className="muted">Started</div><strong>{when(selected.started_at)}</strong></div>
            <div><div className="muted">Finished</div><strong>{when(selected.finished_at)}</strong></div>
            <div><div className="muted">Duration</div><strong>{duration(selected)}</strong></div>
          </div>
          {selected.error_message && (
            <div style={{ marginTop: 14 }}>
              <h4 className="error">Failure details</h4>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{selected.error_message}</pre>
            </div>
          )}
          {selected.result && (
            <div style={{ marginTop: 14 }}>
              <h4>Execution result</h4>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(selected.result, null, 2)}</pre>
            </div>
          )}
          <p className="muted">Idempotency key: <code>{selected.idempotency_key}</code></p>
        </div>
      )}

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Automation health by job</h3>
        {!summary?.byJob.length && <p className="muted">No job types have reported a run yet.</p>}
        {summary?.byJob.map((item) => (
          <div className="spread" key={item.job_key} style={{ padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
            <strong><code>{item.job_key}</code></strong>
            <span>{item.runs_24h} runs / 24h</span>
            <span className={item.failed_24h ? 'error' : 'ok'}>{item.failed_24h} failures</span>
            <span className="muted">Last: {when(item.last_run_at)}</span>
          </div>
        ))}
      </div>
    </>
  );
}
