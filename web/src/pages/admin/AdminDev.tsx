import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api, uploadWithProgress } from '../../api';
import { Alert, formatBytes } from '../../components/ui';
import { ModelSaberImport } from './ModelSaberImport';
import {
  CATEGORY_LABELS,
  PLATFORMS,
  PLATFORM_CATEGORIES,
  PLATFORM_LABELS,
  acceptedExtensions,
  type Asset,
  type Category,
  type Platform,
} from '../../types';

interface DevStatus {
  enabled: boolean;
  siteUrl: string;
  seededUsers: number;
  activeImportId: string | null;
}


/**
 * Local seeding tool. The route only exists when the API was started with
 * DEV_TOOLS_ENABLED, which it refuses to accept unless the site is served from
 * localhost — so this cannot appear on a deployed instance.
 */
export function AdminDev() {
  const [status, setStatus] = useState<DevStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  const [discordId, setDiscordId] = useState('');
  const [username, setUsername] = useState('');
  const [autoApprove, setAutoApprove] = useState(true);
  const [platform, setPlatform] = useState<Platform>('pc');
  const [category, setCategory] = useState<Category>('sabers');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [bundle, setBundle] = useState<File | null>(null);
  const [cover, setCover] = useState<File | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  useEffect(() => {
    api
      .get<DevStatus>('/api/dev/status')
      .then(setStatus)
      .catch(() => setUnavailable(true));
  }, []);

  if (unavailable) {
    return (
      <Alert kind="info">
        Developer tools are not enabled on this server. Set <code>DEV_TOOLS_ENABLED=true</code> in{' '}
        <code>.env</code> and restart. The API refuses to start with this on unless{' '}
        <code>SITE_URL</code> is localhost.
      </Alert>
    );
  }

  const accepted = acceptedExtensions(platform, category);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (!bundle) return setError('Choose an asset bundle file.');
    if (!cover) return setError('Choose a cover image.');
    if (!/^\d{15,25}$/.test(discordId.trim())) {
      return setError('Enter a numeric Discord user ID (17–19 digits).');
    }

    const form = new FormData();
    form.append('discordId', discordId.trim());
    if (username.trim()) form.append('username', username.trim());
    form.append('autoApprove', String(autoApprove));
    form.append('platform', platform);
    form.append('category', category);
    form.append('title', title);
    form.append('description', description);
    form.append('tags', tags);
    form.append('cover', cover);
    form.append('bundle', bundle);

    setProgress(0);
    try {
      const result = await uploadWithProgress<{ asset: Asset; createdPlaceholderUser: boolean }>(
        '/api/dev/seed-upload',
        form,
        setProgress,
      );
      setNotice(
        `Created “${result.asset.title}” as ${result.asset.uploader.username}` +
          `${result.createdPlaceholderUser ? ' (new placeholder account)' : ''}` +
          `${autoApprove ? ' — approved and live.' : ' — waiting in the review queue.'}`,
      );
      setTitle('');
      setBundle(null);
      setCover(null);
      setProgress(null);
      api.get<DevStatus>('/api/dev/status').then(setStatus).catch(() => {});
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Seeding failed.');
      setProgress(null);
    }
  }

  const busy = progress !== null;

  return (
    <>
      <Alert kind="error">
        <strong>Developer tool.</strong> Uploads made here are attributed to whatever Discord ID you
        type, which is impersonation. It exists to populate a local catalogue with realistic
        authorship. Every use is recorded in the audit log as <code>dev.asset_seeded</code>.
      </Alert>

      {status && (
        <p className="faint" style={{ marginTop: 0 }}>
          Site: <code>{status.siteUrl}</code> · {status.seededUsers} account
          {status.seededUsers === 1 ? '' : 's'} that have never signed in
        </p>
      )}

      <ModelSaberImport initialJobId={status?.activeImportId ?? null} />

      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      <h2 style={{ marginTop: 28 }}>Seed a single asset</h2>
      <form className="panel" onSubmit={submit} style={{ maxWidth: 640 }}>
        <div className="field">
          <label htmlFor="d-discord">Attribute to Discord ID</label>
          <input
            id="d-discord"
            type="text"
            inputMode="numeric"
            value={discordId}
            placeholder="210937465812345678"
            required
            disabled={busy}
            onChange={(e) => setDiscordId(e.target.value)}
          />
          <span className="hint">
            If no account with this ID exists, a placeholder is created. Should that person ever
            sign in for real, they take over the same account and inherit these uploads.
          </span>
        </div>

        <div className="field">
          <label htmlFor="d-username">Display username (optional)</label>
          <input
            id="d-username"
            type="text"
            value={username}
            placeholder="derived from the ID if left blank"
            disabled={busy}
            onChange={(e) => setUsername(e.target.value)}
          />
          <span className="hint">Overwritten with the real one if that account signs in.</span>
        </div>

        <div className="field">
          <label>Platform</label>
          <div className="platform-choice" role="radiogroup" aria-label="Platform">
            {PLATFORMS.map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={p === platform}
                className={p === platform ? 'selected' : undefined}
                disabled={busy}
                onClick={() => {
                  setPlatform(p);
                  if (!PLATFORM_CATEGORIES[p].includes(category)) {
                    setCategory(PLATFORM_CATEGORIES[p][0] as Category);
                  }
                }}
              >
                <strong>{PLATFORM_LABELS[p]}</strong>
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="d-category">Category</label>
          <select
            id="d-category"
            value={category}
            disabled={busy}
            onChange={(e) => setCategory(e.target.value as Category)}
          >
            {PLATFORM_CATEGORIES[platform].map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]} ({acceptedExtensions(platform, c).join(', ')})
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="d-title">Title</label>
          <input
            id="d-title"
            type="text"
            value={title}
            maxLength={80}
            required
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="d-description">Description</label>
          <textarea
            id="d-description"
            value={description}
            maxLength={4000}
            disabled={busy}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="d-tags">Tags</label>
          <input
            id="d-tags"
            type="text"
            value={tags}
            placeholder="neon, glow"
            disabled={busy}
            onChange={(e) => setTags(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="d-cover">Cover image</label>
          <input
            id="d-cover"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            required
            disabled={busy}
            onChange={(e) => setCover(e.target.files?.[0] ?? null)}
          />
        </div>

        <div className="field">
          <label htmlFor="d-bundle">Asset file</label>
          <input
            id="d-bundle"
            type="file"
            accept={accepted.join(',')}
            required
            disabled={busy}
            onChange={(e) => setBundle(e.target.files?.[0] ?? null)}
          />
          <span className="hint">
            A <code>{accepted.join(' or ')}</code> file
            {bundle && ` — ${bundle.name} (${formatBytes(bundle.size)})`}. Same validation and
            malware scanning as a real upload.
          </span>
        </div>

        <div className="field">
          <label htmlFor="d-approve" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              id="d-approve"
              type="checkbox"
              checked={autoApprove}
              disabled={busy}
              style={{ width: 'auto' }}
              onChange={(e) => setAutoApprove(e.target.checked)}
            />
            Approve immediately
          </label>
          <span className="hint">
            Otherwise it lands in the <Link to="/admin">review queue</Link> like any submission.
          </span>
        </div>

        {busy && (
          <div className="field">
            <div className="progress">
              <div style={{ width: `${progress}%` }} />
            </div>
            <span className="hint">
              {progress === 100 ? 'Scanning and processing…' : `Uploading… ${progress}%`}
            </span>
          </div>
        )}

        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Seeding…' : 'Seed asset'}
        </button>
      </form>
    </>
  );
}
