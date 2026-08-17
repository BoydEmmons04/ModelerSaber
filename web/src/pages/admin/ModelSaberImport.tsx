import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../api';
import { Alert, formatBytes } from '../../components/ui';

interface ImportPreview {
  discordId: string;
  author: string | null;
  total: number;
  alreadyImported: number;
  toImport: number;
  byType: Record<string, number>;
  unsupported: string[];
  sample: { id: number; name: string; type: string; platform: string; imported: boolean }[];
}

export interface ImportJob {
  id: string;
  discordId: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  total: number;
  processed: number;
  imported: number;
  skipped: number;
  failed: number;
  current: string | null;
  bytesDownloaded: number;
  error: string | null;
  items: { sourceId: number; name: string; outcome: string; reason?: string }[];
}

const POLL_MS = 1500;

/**
 * Bulk import from ModelSaber. The server runs the job in the background and
 * this polls it, because a catalogue of 70 models takes minutes to fetch —
 * requests upstream are deliberately serialized and spaced out.
 */
export function ModelSaberImport({ initialJobId }: { initialJobId?: string | null }) {
  const [discordId, setDiscordId] = useState('');
  const [autoApprove, setAutoApprove] = useState(true);
  const [limit, setLimit] = useState('');

  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [job, setJob] = useState<ImportJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const jobIdRef = useRef<string | null>(initialJobId ?? null);

  const poll = useCallback(async (id: string) => {
    try {
      const { job: fresh } = await api.get<{ job: ImportJob }>(`/api/dev/import/${id}`);
      setJob(fresh);
      return fresh.status === 'running';
    } catch {
      return false;
    }
  }, []);

  // Reattach to a job already running when the tab is opened.
  useEffect(() => {
    if (!jobIdRef.current) return;
    let stop = false;
    const tick = async () => {
      if (stop || !jobIdRef.current) return;
      const stillRunning = await poll(jobIdRef.current);
      if (stillRunning && !stop) setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [poll]);

  async function runPreview() {
    setError(null);
    setPreview(null);
    setBusy(true);
    try {
      const result = await api.post<ImportPreview>('/api/dev/import/modelsaber/preview', {
        discordId: discordId.trim(),
      });
      setPreview(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach ModelSaber.');
    } finally {
      setBusy(false);
    }
  }

  async function startImport() {
    setError(null);
    setBusy(true);
    try {
      const { job: started } = await api.post<{ job: ImportJob }>('/api/dev/import/modelsaber', {
        discordId: discordId.trim(),
        autoApprove,
        ...(limit.trim() ? { limit: Number(limit.trim()) } : {}),
      });
      setJob(started);
      jobIdRef.current = started.id;

      const tick = async () => {
        const stillRunning = await poll(started.id);
        if (stillRunning) setTimeout(tick, POLL_MS);
      };
      setTimeout(tick, POLL_MS);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start the import.');
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!job) return;
    try {
      await api.post(`/api/dev/import/${job.id}/cancel`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel.');
    }
  }

  const running = job?.status === 'running';
  const percent = job && job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0;

  return (
    <div className="panel" style={{ marginTop: 18 }}>
      <h2>Import from ModelSaber</h2>
      <p className="subtitle" style={{ marginBottom: 16 }}>
        Pulls every model belonging to a Discord account and publishes it here under that same
        identity. Requests upstream are sent one at a time with a pause between them, so a large
        import is slow by design.
      </p>

      {error && <Alert kind="error">{error}</Alert>}

      <div className="field">
        <label htmlFor="i-discord">Discord ID</label>
        <input
          id="i-discord"
          type="text"
          inputMode="numeric"
          value={discordId}
          placeholder="576139238094012417"
          disabled={running}
          onChange={(e) => setDiscordId(e.target.value)}
        />
        <span className="hint">
          Models predating Discord linking carry an id of <code>-1</code> upstream and cannot be
          matched.
        </span>
      </div>

      <div className="toolbar" style={{ marginBottom: 12 }}>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy || running || !/^\d{15,25}$/.test(discordId.trim())}
          onClick={() => void runPreview()}
        >
          {busy && !running ? 'Checking…' : 'Preview'}
        </button>

        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <input
            type="checkbox"
            checked={autoApprove}
            disabled={running}
            style={{ width: 'auto' }}
            onChange={(e) => setAutoApprove(e.target.checked)}
          />
          Approve immediately
        </label>

        <input
          type="text"
          inputMode="numeric"
          value={limit}
          placeholder="limit (optional)"
          disabled={running}
          style={{ maxWidth: 150 }}
          onChange={(e) => setLimit(e.target.value)}
          aria-label="Maximum models to import"
        />
      </div>

      {preview && (
        <Alert kind="info">
          <strong>{preview.author ?? 'Unknown author'}</strong> — {preview.total} model
          {preview.total === 1 ? '' : 's'} upstream
          {preview.alreadyImported > 0 && `, ${preview.alreadyImported} already here`}.{' '}
          <strong>{preview.toImport}</strong> would be imported.
          <div className="faint" style={{ marginTop: 6 }}>
            {Object.entries(preview.byType)
              .map(([type, count]) => `${type} ${count}`)
              .join(' · ')}
            {preview.unsupported.length > 0 && ` — unsupported type(s): ${preview.unsupported.join(', ')}`}
          </div>
        </Alert>
      )}

      {preview && preview.toImport > 0 && !running && (
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={busy}
          onClick={() => void startImport()}
        >
          Import {limit.trim() ? Math.min(Number(limit.trim()), preview.toImport) : preview.toImport}{' '}
          model{preview.toImport === 1 ? '' : 's'}
        </button>
      )}

      {job && (
        <div style={{ marginTop: 18 }}>
          <div className="progress">
            <div style={{ width: `${percent}%` }} />
          </div>
          <div className="faint" style={{ marginTop: 6, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <span>
              {job.processed} / {job.total} ({percent}%)
            </span>
            <span>{job.imported} imported</span>
            <span>{job.skipped} skipped</span>
            {job.failed > 0 && <span style={{ color: 'var(--danger)' }}>{job.failed} failed</span>}
            <span>{formatBytes(job.bytesDownloaded)} fetched</span>
            <span>status: {job.status}</span>
          </div>

          {running && job.current && (
            <p className="faint" style={{ marginTop: 6 }}>
              Fetching <strong>{job.current}</strong>…
            </p>
          )}

          {job.error && <Alert kind="error">{job.error}</Alert>}

          {running && (
            <button type="button" className="btn btn-sm btn-danger" style={{ marginTop: 10 }} onClick={() => void cancel()}>
              Cancel after current model
            </button>
          )}

          {job.items.length > 0 && (
            <div className="table-wrap" style={{ marginTop: 14, maxHeight: 320, overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Model</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {[...job.items].reverse().map((item) => (
                    <tr key={`${item.sourceId}-${item.outcome}`}>
                      <td>{item.name}</td>
                      <td>
                        <span
                          className={`badge badge-${
                            item.outcome === 'imported'
                              ? 'approved'
                              : item.outcome === 'skipped'
                                ? 'unpublished'
                                : 'rejected'
                          }`}
                        >
                          {item.outcome}
                        </span>
                        {item.reason && <div className="faint">{item.reason}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
