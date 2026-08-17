import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../api';
import { Alert, DiscordAvatar, Empty, Spinner, formatDate } from '../../components/ui';
import type { AdminSession } from '../../types';

const REFRESH_MS = 20_000;

export function AdminSessions() {
  const [sessions, setSessions] = useState<AdminSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .get<{ sessions: AdminSession[] }>('/api/admin/sessions')
      .then((data) => setSessions(data.sessions))
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : 'Could not load sessions.'),
      );
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  async function revoke(session: AdminSession) {
    try {
      await api.del(`/api/admin/sessions/${session.id}`);
      setNotice(`Revoked a session for ${session.username}.`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not revoke that session.');
    }
  }

  return (
    <>
      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      <p className="subtitle" style={{ marginBottom: 14 }}>
        Every signed-in browser session, newest activity first. Refreshes automatically every{' '}
        {REFRESH_MS / 1000} seconds.
      </p>

      {!sessions ? (
        <Spinner />
      ) : sessions.length === 0 ? (
        <Empty>Nobody is signed in right now.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Discord ID</th>
                <th>IP address</th>
                <th>Browser</th>
                <th>Signed in</th>
                <th>Last active</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td>
                    <div className="user-cell">
                      <DiscordAvatar discordId={s.discordId} avatar={s.avatar} />
                      <div>
                        <div>
                          {s.username}
                          {s.isCurrent && <span className="faint"> · this device</span>}
                        </div>
                        <div>
                          {s.isOwner && <span className="badge badge-owner">Owner</span>}
                          {!s.isOwner && s.isAdmin && <span className="badge badge-admin">Admin</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="mono">{s.discordId}</td>
                  <td className="mono">{s.ip ?? '—'}</td>
                  <td className="faint" style={{ maxWidth: 260 }}>
                    {s.userAgent ?? '—'}
                  </td>
                  <td className="faint">{formatDate(s.createdAt)}</td>
                  <td className="faint">{formatDate(s.lastSeenAt)}</td>
                  <td>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => void revoke(s)}>
                      {s.isCurrent ? 'Sign myself out' : 'Revoke'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
