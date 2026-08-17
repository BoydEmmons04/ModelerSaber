import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../api';
import { useAuth } from '../../auth';
import {
  Alert,
  DiscordAvatar,
  Empty,
  Modal,
  Pagination,
  Spinner,
  formatDate,
} from '../../components/ui';
import type { AdminUser, Page } from '../../types';

export function AdminUsers() {
  const { user: me } = useAuth();
  const [filter, setFilter] = useState<'all' | 'admins' | 'banned'>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Page<AdminUser> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [banTarget, setBanTarget] = useState<AdminUser | null>(null);

  const load = useCallback(() => {
    const query = new URLSearchParams({ filter, page: String(page) });
    if (search) query.set('q', search);
    setError(null);
    api
      .get<Page<AdminUser>>(`/api/admin/users?${query}`)
      .then(setData)
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : 'Could not load users.'));
  }, [filter, search, page]);

  useEffect(load, [load]);

  async function run(action: () => Promise<unknown>, message: string) {
    try {
      await action();
      setNotice(message);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That action failed.');
    }
  }

  return (
    <>
      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setSearch(searchInput.trim());
        }}
      >
        <select
          value={filter}
          aria-label="Filter"
          onChange={(e) => {
            setPage(1);
            setFilter(e.target.value as typeof filter);
          }}
        >
          <option value="all">All users</option>
          <option value="admins">Administrators</option>
          <option value="banned">Banned</option>
        </select>
        <input
          type="search"
          placeholder="Discord username or ID…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          aria-label="Search users"
        />
        <button type="submit" className="btn btn-sm">
          Search
        </button>
      </form>

      {!data ? (
        <Spinner />
      ) : data.items.length === 0 ? (
        <Empty>No users match those filters.</Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>User</th>
                  <th>Discord ID</th>
                  <th>Role</th>
                  <th>Uploads</th>
                  <th>Sessions</th>
                  <th>Last login</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <div className="user-cell">
                        <DiscordAvatar discordId={u.discordId} avatar={u.avatar} />
                        <div>
                          <div>{u.username}</div>
                          {u.globalName && <div className="faint">{u.globalName}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="mono">{u.discordId}</td>
                    <td>
                      {u.isOwner && <span className="badge badge-owner">Owner</span>}
                      {!u.isOwner && u.isAdmin && <span className="badge badge-admin">Admin</span>}
                      {!u.isOwner && !u.isAdmin && <span className="faint">Member</span>}
                      {u.isBanned && (
                        <div>
                          <span className="badge badge-banned">Banned</span>
                          {u.banReason && <div className="faint">{u.banReason}</div>}
                        </div>
                      )}
                    </td>
                    <td>{u.assetCount}</td>
                    <td>{u.activeSessions}</td>
                    <td className="faint">
                      {formatDate(u.lastLoginAt)}
                      {u.lastLoginIp && <div className="mono">{u.lastLoginIp}</div>}
                    </td>
                    <td>
                      <div className="row-actions">
                        {!u.isOwner && u.id !== me?.id && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              void run(
                                () => api.post(`/api/admin/users/${u.id}/admin`, { grant: !u.isAdmin }),
                                u.isAdmin
                                  ? `Removed the admin role from ${u.username}.`
                                  : `${u.username} is now an administrator.`,
                              )
                            }
                          >
                            {u.isAdmin ? 'Revoke admin' : 'Make admin'}
                          </button>
                        )}
                        {u.activeSessions > 0 && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              void run(
                                () => api.del(`/api/admin/users/${u.id}/sessions`),
                                `Signed ${u.username} out everywhere.`,
                              )
                            }
                          >
                            Sign out
                          </button>
                        )}
                        {!u.isOwner &&
                          u.id !== me?.id &&
                          (u.isBanned ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-success"
                              onClick={() =>
                                void run(
                                  () => api.post(`/api/admin/users/${u.id}/unban`),
                                  `${u.username} was unbanned. Their uploads stay unpublished until re-approved.`,
                                )
                              }
                            >
                              Unban
                            </button>
                          ) : (
                            <button type="button" className="btn btn-sm btn-danger" onClick={() => setBanTarget(u)}>
                              Ban
                            </button>
                          ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Pagination page={data.page} totalPages={data.totalPages} onChange={setPage} />
        </>
      )}

      {banTarget && (
        <BanModal
          user={banTarget}
          onClose={() => setBanTarget(null)}
          onConfirm={(reason) => {
            setBanTarget(null);
            void run(
              () => api.post(`/api/admin/users/${banTarget.id}/ban`, { reason }),
              `${banTarget.username} was banned. Their uploads were unpublished and sessions revoked.`,
            );
          }}
        />
      )}
    </>
  );
}

function BanModal({
  user,
  onClose,
  onConfirm,
}: {
  user: AdminUser;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Modal title={`Ban ${user.username}?`} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        This immediately revokes their sessions, blocks future sign-ins, and unpublishes all
        {user.assetCount > 0 ? ` ${user.assetCount} of their uploads` : ' of their uploads'}.
      </p>
      <div className="field">
        <label htmlFor="ban-reason">Reason</label>
        <input
          id="ban-reason"
          type="text"
          value={reason}
          maxLength={500}
          placeholder="e.g. Repeatedly uploading stolen models"
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-danger" onClick={() => onConfirm(reason)}>
          Ban user
        </button>
      </div>
    </Modal>
  );
}
