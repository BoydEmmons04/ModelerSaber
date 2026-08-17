import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../api';
import { Alert, Empty, Pagination, Spinner, formatDate } from '../../components/ui';
import type { AuditEntry, Page } from '../../types';

export function AdminAudit() {
  const [actions, setActions] = useState<string[]>([]);
  const [action, setAction] = useState('');
  const [outcome, setOutcome] = useState<'any' | 'success' | 'failure'>('any');
  const [userInput, setUserInput] = useState('');
  const [ipInput, setIpInput] = useState('');
  const [filters, setFilters] = useState({ q: '', ip: '' });
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Page<AuditEntry> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ actions: string[] }>('/api/admin/audit/actions')
      .then((d) => setActions(d.actions))
      .catch(() => {});
  }, []);

  const load = useCallback(() => {
    const query = new URLSearchParams({ page: String(page), outcome });
    if (action) query.set('action', action);
    if (filters.q) query.set('q', filters.q);
    if (filters.ip) query.set('ip', filters.ip);

    setError(null);
    api
      .get<Page<AuditEntry>>(`/api/admin/audit?${query}`)
      .then(setData)
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : 'Could not load the audit log.'),
      );
  }, [page, action, outcome, filters]);

  useEffect(load, [load]);

  return (
    <>
      {error && <Alert kind="error">{error}</Alert>}

      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setFilters({ q: userInput.trim(), ip: ipInput.trim() });
        }}
      >
        <select
          value={action}
          aria-label="Action"
          onChange={(e) => {
            setPage(1);
            setAction(e.target.value);
          }}
        >
          <option value="">All actions</option>
          {actions.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <select
          value={outcome}
          aria-label="Outcome"
          onChange={(e) => {
            setPage(1);
            setOutcome(e.target.value as typeof outcome);
          }}
        >
          <option value="any">Any outcome</option>
          <option value="success">Success</option>
          <option value="failure">Failure</option>
        </select>
        <input
          type="search"
          placeholder="Discord username…"
          value={userInput}
          onChange={(e) => setUserInput(e.target.value)}
          aria-label="Filter by username"
        />
        <input
          type="search"
          placeholder="IP address…"
          value={ipInput}
          onChange={(e) => setIpInput(e.target.value)}
          aria-label="Filter by IP address"
        />
        <button type="submit" className="btn btn-sm">
          Filter
        </button>
      </form>

      {!data ? (
        <Spinner />
      ) : data.items.length === 0 ? (
        <Empty>No audit entries match those filters.</Empty>
      ) : (
        <>
          <p className="faint" style={{ marginTop: 0 }}>
            {data.total.toLocaleString()} entries
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Account</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>IP</th>
                  <th>Request</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((entry) => (
                  <tr key={entry.id}>
                    <td className="faint" style={{ whiteSpace: 'nowrap' }}>
                      {formatDate(entry.createdAt)}
                    </td>
                    <td>
                      {entry.actorUsername ?? <span className="faint">anonymous</span>}
                      {entry.actorDiscordId && <div className="mono faint">{entry.actorDiscordId}</div>}
                    </td>
                    <td>
                      <span className={`badge badge-${entry.outcome === 'failure' ? 'rejected' : 'approved'}`}>
                        {entry.action}
                      </span>
                    </td>
                    <td className="faint">
                      {entry.targetType ? (
                        <>
                          {entry.targetType}
                          <div className="mono">{entry.targetId}</div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="mono">{entry.ip ?? '—'}</td>
                    <td className="mono faint">
                      {entry.method} {entry.path}
                    </td>
                    <td>
                      {Object.keys(entry.detail ?? {}).length > 0 ? (
                        <pre className="detail-json">{JSON.stringify(entry.detail, null, 1)}</pre>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Pagination page={data.page} totalPages={data.totalPages} onChange={setPage} />
        </>
      )}
    </>
  );
}
