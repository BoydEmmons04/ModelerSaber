import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';
import {
  Alert,
  Empty,
  Modal,
  Pagination,
  Spinner,
  StatusBadge,
  formatBytes,
  formatDate,
} from '../components/ui';
import {
  CATEGORY_LABELS,
  PLATFORMS,
  PLATFORM_CATEGORIES,
  PLATFORM_LABELS,
  type Asset,
  type Category,
  type Page,
  type Platform,
} from '../types';

export function MyUploadsPage() {
  const { user, login } = useAuth();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Page<Asset> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Asset | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Asset | null>(null);

  const page = Number(params.get('page') ?? '1');
  const justUploaded = params.get('uploaded');

  const load = useCallback(() => {
    api
      .get<Page<Asset>>(`/api/me/uploads?page=${page}`)
      .then(setData)
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : 'Could not load your uploads.'),
      );
  }, [page]);

  useEffect(() => {
    if (user) load();
  }, [user, load]);

  if (!user) {
    return (
      <div className="panel">
        <h1>Sign in to see your uploads</h1>
        <button
          type="button"
          className="btn btn-primary"
          style={{ marginTop: 12 }}
          onClick={() => login('/my-uploads')}
        >
          Sign in with Discord
        </button>
      </div>
    );
  }

  async function remove(asset: Asset) {
    try {
      await api.del(`/api/me/uploads/${asset.id}`);
      setConfirmDelete(null);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete that upload.');
    }
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>My uploads</h1>
          <p className="subtitle">
            Editing an approved asset returns it to the moderation queue before it goes live again.
          </p>
        </div>
      </div>

      {justUploaded && (
        <Alert kind="success">
          Upload received. A moderator will review it shortly — it will appear in the public grid
          once approved.
        </Alert>
      )}
      {error && <Alert kind="error">{error}</Alert>}

      {!data ? (
        <Spinner />
      ) : data.items.length === 0 ? (
        <Empty>
          You have not uploaded anything yet. <Link to="/upload">Upload an asset bundle</Link>.
        </Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Platform</th>
                  <th>Category</th>
                  <th>Status</th>
                  <th>Size</th>
                  <th>Downloads</th>
                  <th>Uploaded</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((asset) => (
                  <tr key={asset.id}>
                    <td>
                      <div className="user-cell">
                        <img
                          src={asset.coverUrl}
                          alt=""
                          width={34}
                          height={34}
                          style={{ borderRadius: 6 }}
                        />
                        <Link to={`/asset/${asset.id}`}>{asset.title}</Link>
                      </div>
                    </td>
                    <td>{PLATFORM_LABELS[asset.platform]}</td>
                    <td>{CATEGORY_LABELS[asset.category]}</td>
                    <td>
                      <StatusBadge status={asset.status} />
                      {asset.statusReason && (
                        <div className="faint" style={{ maxWidth: 220 }}>
                          {asset.statusReason}
                        </div>
                      )}
                    </td>
                    <td>{formatBytes(asset.bundleSize)}</td>
                    <td>{asset.downloadCount.toLocaleString()}</td>
                    <td className="faint">{formatDate(asset.createdAt)}</td>
                    <td>
                      <div className="row-actions">
                        <button type="button" className="btn btn-sm" onClick={() => setEditing(asset)}>
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setConfirmDelete(asset)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Pagination
            page={data.page}
            totalPages={data.totalPages}
            onChange={(next) => {
              const p = new URLSearchParams(params);
              p.set('page', String(next));
              setParams(p);
            }}
          />
        </>
      )}

      {editing && (
        <EditModal
          asset={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}

      {confirmDelete && (
        <Modal title="Delete this upload?" onClose={() => setConfirmDelete(null)}>
          <p className="muted">
            “{confirmDelete.title}” and its files will be permanently removed. This cannot be undone.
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

function EditModal({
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
      await api.patch(`/api/me/uploads/${asset.id}`, {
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
    <Modal title="Edit upload" onClose={onClose}>
      <form onSubmit={save}>
        {error && <Alert kind="error">{error}</Alert>}
        <Alert kind="info">Saving returns this asset to the moderation queue.</Alert>

        <div className="field">
          <label htmlFor="edit-title">Title</label>
          <input id="edit-title" type="text" value={title} maxLength={80} required onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="edit-platform">Platform</label>
          <select
            id="edit-platform"
            value={platform}
            onChange={(e) => {
              const next = e.target.value as Platform;
              setPlatform(next);
              // The current category may not exist on the new platform.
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
          <label htmlFor="edit-category">Category</label>
          <select id="edit-category" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
            {PLATFORM_CATEGORIES[platform].map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="edit-description">Description</label>
          <textarea id="edit-description" value={description} maxLength={4000} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="edit-tags">Tags</label>
          <input id="edit-tags" type="text" value={tags} onChange={(e) => setTags(e.target.value)} />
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
