import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api } from '../../api';
import {
  Alert,
  Empty,
  Modal,
  Pagination,
  Spinner,
  StatusBadge,
  formatBytes,
  formatDate,
} from '../../components/ui';
import {
  CATEGORIES,
  CATEGORY_LABELS,
  PLATFORMS,
  PLATFORM_CATEGORIES,
  PLATFORM_LABELS,
  type Asset,
  type Category,
  type Page,
  type Platform,
} from '../../types';

type StatusFilter = 'pending' | 'approved' | 'rejected' | 'unpublished' | 'any';

export function AdminAssets({ fixedStatus }: { fixedStatus?: StatusFilter }) {
  const [status, setStatus] = useState<StatusFilter>(fixedStatus ?? 'any');
  const [platform, setPlatform] = useState<Platform | ''>('');
  const [category, setCategory] = useState<Category | ''>('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<Page<Asset> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<Asset | null>(null);
  const [reasonFor, setReasonFor] = useState<{ asset: Asset; action: 'reject' | 'unpublish' } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Asset | null>(null);

  const effectiveStatus = fixedStatus ?? status;

  const load = useCallback(() => {
    const query = new URLSearchParams({ status: effectiveStatus, page: String(page) });
    if (platform) query.set('platform', platform);
    if (category) query.set('category', category);
    if (search) query.set('q', search);
    query.set('sort', effectiveStatus === 'pending' ? 'oldest' : 'newest');

    setError(null);
    api
      .get<Page<Asset>>(`/api/admin/assets?${query}`)
      .then(setData)
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : 'Could not load assets.'),
      );
  }, [effectiveStatus, platform, category, search, page]);

  useEffect(load, [load]);

  async function act(asset: Asset, action: 'approve' | 'reject' | 'unpublish', reason = '') {
    try {
      await api.post(`/api/admin/assets/${asset.id}/${action}`, { reason });
      setNotice(`“${asset.title}” was ${action === 'approve' ? 'approved' : `${action}ed`}.`);
      setReasonFor(null);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That action failed.');
    }
  }

  async function remove(asset: Asset) {
    try {
      await api.del(`/api/admin/assets/${asset.id}`);
      setNotice(`“${asset.title}” was deleted.`);
      setConfirmDelete(null);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete that asset.');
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
        {!fixedStatus && (
          <select
            value={status}
            aria-label="Status"
            onChange={(e) => {
              setPage(1);
              setStatus(e.target.value as StatusFilter);
            }}
          >
            <option value="any">All statuses</option>
            <option value="pending">Awaiting review</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="unpublished">Unpublished</option>
          </select>
        )}
        <select
          value={platform}
          aria-label="Platform"
          onChange={(e) => {
            setPage(1);
            setPlatform(e.target.value as Platform | '');
            setCategory('');
          }}
        >
          <option value="">All platforms</option>
          {PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {PLATFORM_LABELS[p]}
            </option>
          ))}
        </select>
        <select
          value={category}
          aria-label="Category"
          onChange={(e) => {
            setPage(1);
            setCategory(e.target.value as Category | '');
          }}
        >
          <option value="">All categories</option>
          {(platform ? PLATFORM_CATEGORIES[platform] : CATEGORIES).map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
        <input
          type="search"
          placeholder="Search title or uploader…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          aria-label="Search"
        />
        <button type="submit" className="btn btn-sm">
          Search
        </button>
      </form>

      {!data ? (
        <Spinner />
      ) : data.items.length === 0 ? (
        <Empty>
          {effectiveStatus === 'pending' ? 'The review queue is empty. Nice.' : 'No assets match those filters.'}
        </Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Uploader</th>
                  <th>Platform</th>
                  <th>Category</th>
                  <th>Status</th>
                  <th>Size</th>
                  <th>Submitted</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((asset) => (
                  <tr key={asset.id}>
                    <td>
                      <div className="user-cell">
                        <img src={asset.coverUrl} alt="" width={40} height={40} style={{ borderRadius: 6 }} />
                        <div>
                          <Link to={`/asset/${asset.id}`}>{asset.title}</Link>
                          <div className="faint">{asset.tags.join(', ') || 'no tags'}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      {asset.uploader.username}
                      {asset.uploader.isBanned && <span className="badge badge-banned"> banned</span>}
                    </td>
                    <td>{PLATFORM_LABELS[asset.platform]}</td>
                    <td>{CATEGORY_LABELS[asset.category]}</td>
                    <td>
                      <StatusBadge status={asset.status} />
                      {asset.statusReason && <div className="faint">{asset.statusReason}</div>}
                    </td>
                    <td>{formatBytes(asset.bundleSize)}</td>
                    <td className="faint">{formatDate(asset.createdAt)}</td>
                    <td>
                      <div className="row-actions">
                        <a className="btn btn-sm" href={asset.downloadUrl}>
                          File
                        </a>
                        {asset.status !== 'approved' && (
                          <button type="button" className="btn btn-sm btn-success" onClick={() => void act(asset, 'approve')}>
                            Approve
                          </button>
                        )}
                        {asset.status === 'pending' && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => setReasonFor({ asset, action: 'reject' })}
                          >
                            Reject
                          </button>
                        )}
                        {asset.status === 'approved' && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setReasonFor({ asset, action: 'unpublish' })}
                          >
                            Unpublish
                          </button>
                        )}
                        <button type="button" className="btn btn-sm" onClick={() => setEditing(asset)}>
                          Edit
                        </button>
                        <button type="button" className="btn btn-sm btn-danger" onClick={() => setConfirmDelete(asset)}>
                          Delete
                        </button>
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

      {reasonFor && (
        <ReasonModal
          title={reasonFor.action === 'reject' ? 'Reject this asset' : 'Unpublish this asset'}
          assetTitle={reasonFor.asset.title}
          onClose={() => setReasonFor(null)}
          onSubmit={(reason) => void act(reasonFor.asset, reasonFor.action, reason)}
        />
      )}

      {editing && (
        <AdminEditModal
          asset={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}

      {confirmDelete && (
        <Modal title="Delete this asset?" onClose={() => setConfirmDelete(null)}>
          <p className="muted">
            “{confirmDelete.title}” and its stored files will be permanently removed. The audit trail
            is preserved.
          </p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={() => setConfirmDelete(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={() => void remove(confirmDelete)}>
              Delete permanently
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function ReasonModal({
  title,
  assetTitle,
  onClose,
  onSubmit,
}: {
  title: string;
  assetTitle: string;
  onClose: () => void;
  onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Modal title={title} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        “{assetTitle}”. The reason is shown to the uploader and recorded in the audit log.
      </p>
      <div className="field">
        <label htmlFor="reason">Reason</label>
        <input
          id="reason"
          type="text"
          value={reason}
          maxLength={500}
          placeholder="e.g. Cover image does not match the model"
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-danger" onClick={() => onSubmit(reason)}>
          Confirm
        </button>
      </div>
    </Modal>
  );
}

function AdminEditModal({
  asset,
  onClose,
  onSaved,
}: {
  asset: Asset;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(asset.title);
  const [description, setDescription] = useState(asset.description);
  const [tags, setTags] = useState(asset.tags.join(', '));
  const [platform, setPlatform] = useState<Platform>(asset.platform);
  const [category, setCategory] = useState<Category>(asset.category);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.patch(`/api/admin/assets/${asset.id}`, {
        title,
        description,
        tags,
        platform,
        category,
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save those changes.');
      setSaving(false);
    }
  }

  return (
    <Modal title="Edit asset" onClose={onClose}>
      <form onSubmit={save}>
        {error && <Alert kind="error">{error}</Alert>}
        <div className="field">
          <label htmlFor="a-title">Title</label>
          <input id="a-title" type="text" value={title} maxLength={80} required onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="a-platform">Platform</label>
          <select
            id="a-platform"
            value={platform}
            onChange={(e) => {
              const next = e.target.value as Platform;
              setPlatform(next);
              if (!PLATFORM_CATEGORIES[next].includes(category)) {
                setCategory(PLATFORM_CATEGORIES[next][0] as Category);
              }
            }}
          >
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABELS[p]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="a-category">Category</label>
          <select id="a-category" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
            {PLATFORM_CATEGORIES[platform].map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="a-description">Description</label>
          <textarea id="a-description" value={description} maxLength={4000} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="a-tags">Tags</label>
          <input id="a-tags" type="text" value={tags} onChange={(e) => setTags(e.target.value)} />
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
