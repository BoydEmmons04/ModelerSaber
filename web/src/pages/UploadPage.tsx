import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, api, uploadWithProgress } from '../api';
import { useAuth } from '../auth';
import { Alert, formatBytes } from '../components/ui';
import {
  CATEGORY_LABELS,
  PLATFORMS,
  PLATFORM_CATEGORIES,
  PLATFORM_LABELS,
  acceptedExtensions,
  findExtensionTarget,
  platformExtensions,
  type Asset,
  type Category,
  type Platform,
} from '../types';

const COVER_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';

interface SiteConfig {
  maxBundleBytes: number;
  maxCoverBytes: number;
  coverDimension: number;
  coverFit: 'cover' | 'contain';
}

const FALLBACK_CONFIG: SiteConfig = {
  maxBundleBytes: 262_144_000,
  maxCoverBytes: 33_554_432,
  coverDimension: 512,
  coverFit: 'cover',
};

export function UploadPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const [siteConfig, setSiteConfig] = useState<SiteConfig>(FALLBACK_CONFIG);

  const [platform, setPlatform] = useState<Platform>('pc');
  const [category, setCategory] = useState<Category>('sabers');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [bundle, setBundle] = useState<File | null>(null);
  const [cover, setCover] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [coverDimensions, setCoverDimensions] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    api.get<SiteConfig>('/api/config').then(setSiteConfig).catch(() => {});
  }, []);

  useEffect(() => {
    if (!cover) {
      setCoverPreview(null);
      setCoverDimensions(null);
      return;
    }
    const url = URL.createObjectURL(cover);
    setCoverPreview(url);

    // Best-effort only: some browsers refuse to decode animated GIFs here, and
    // an <img> reports its natural size regardless, so failure just means the
    // caption is omitted.
    let cancelled = false;
    const probe = new Image();
    probe.onload = () => {
      if (!cancelled) setCoverDimensions(`${probe.naturalWidth}×${probe.naturalHeight}`);
    };
    probe.onerror = () => {
      if (!cancelled) setCoverDimensions(null);
    };
    probe.src = url;

    return () => {
      cancelled = true;
      URL.revokeObjectURL(url);
    };
  }, [cover]);

  if (!user) {
    return (
      <div className="panel">
        <h1>Sign in to upload</h1>
        <p className="subtitle" style={{ marginBottom: 16 }}>
          Uploading requires a linked Discord account. Every submission is reviewed by a moderator
          before it goes live.
        </p>
        <button type="button" className="btn btn-primary" onClick={() => login('/upload')}>
          Sign in with Discord
        </button>
      </div>
    );
  }

  /**
   * Only size is enforced here. Any dimensions are fine — the server rescales
   * to a square — and decoding is deliberately NOT a gate: createImageBitmap
   * refuses animated GIFs in some browsers, which was blocking uploads the
   * server accepts perfectly well. The server is the authority on the format.
   */
  function validateCover(file: File): string | null {
    if (file.size > siteConfig.maxCoverBytes) {
      return `The cover image must be ${formatBytes(siteConfig.maxCoverBytes)} or smaller.`;
    }
    return null;
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (!bundle) return setError('Choose an asset bundle file.');
    if (!cover) return setError('Choose a cover image.');
    if (bundle.size > siteConfig.maxBundleBytes) {
      return setError(`The asset bundle must be ${formatBytes(siteConfig.maxBundleBytes)} or smaller.`);
    }

    const coverProblem = validateCover(cover);
    if (coverProblem) return setError(coverProblem);

    const form = new FormData();
    form.append('platform', platform);
    form.append('category', category);
    form.append('title', title);
    form.append('description', description);
    form.append('tags', tags);
    form.append('cover', cover);
    form.append('bundle', bundle);

    setProgress(0);
    try {
      const result = await uploadWithProgress<{ asset: Asset }>('/api/upload', form, setProgress);
      navigate(`/my-uploads?uploaded=${result.asset.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The upload failed. Please try again.');
      setProgress(null);
    }
  }

  const busy = progress !== null;
  const accepted = acceptedExtensions(platform, category);
  const expectedExtension = accepted.join(' or ');

  // Warn before uploading if the chosen file belongs to a different platform or
  // category — the server rejects this, but catching it here saves a wasted
  // transfer of a file that can be hundreds of megabytes.
  const bundleMismatch = (() => {
    if (!bundle) return null;
    const match = /\.[a-z0-9]+$/i.exec(bundle.name);
    if (!match) return null;
    const target = findExtensionTarget(match[0].toLowerCase());
    if (!target) return null;
    if (target.platform === platform && target.category === category) return null;
    return `${PLATFORM_LABELS[target.platform]} / ${CATEGORY_LABELS[target.category]}`;
  })();

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Upload an asset bundle</h1>
          <p className="subtitle">
            Submissions are scanned for malware and reviewed by a moderator before appearing in the
            public grid.
          </p>
        </div>
      </div>

      <form ref={formRef} className="panel" onSubmit={handleSubmit} style={{ maxWidth: 640 }}>
        {error && <Alert kind="error">{error}</Alert>}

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
                  // Keep the category if it exists on the new platform,
                  // otherwise fall back to its first one.
                  if (!PLATFORM_CATEGORIES[p].includes(category)) {
                    setCategory(PLATFORM_CATEGORIES[p][0] as Category);
                  }
                }}
              >
                <strong>{PLATFORM_LABELS[p]}</strong>
                <span>
                  {platformExtensions(p).join(' · ')}
                </span>
              </button>
            ))}
          </div>
          <span className="hint">
            Each platform uses its own file format — a model built for one will not load on
            another.
          </span>
        </div>

        <div className="field">
          <label htmlFor="category">Category</label>
          <select
            id="category"
            value={category}
            onChange={(e) => setCategory(e.target.value as Category)}
            disabled={busy}
          >
            {PLATFORM_CATEGORIES[platform].map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]} ({acceptedExtensions(platform, c).join(', ')})
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="title">Title</label>
          <input
            id="title"
            type="text"
            value={title}
            maxLength={80}
            required
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="description">Description</label>
          <textarea
            id="description"
            value={description}
            maxLength={4000}
            disabled={busy}
            onChange={(e) => setDescription(e.target.value)}
          />
          <span className="hint">{description.length} / 4000</span>
        </div>

        <div className="field">
          <label htmlFor="tags">Tags</label>
          <input
            id="tags"
            type="text"
            value={tags}
            placeholder="neon, glow, anime"
            disabled={busy}
            onChange={(e) => setTags(e.target.value)}
          />
          <span className="hint">Comma-separated, up to 10. Letters, numbers, spaces, - and _.</span>
        </div>

        <div className="field">
          <label htmlFor="cover">Cover image</label>
          <input
            id="cover"
            type="file"
            accept={COVER_ACCEPT}
            required
            disabled={busy}
            onChange={(e) => setCover(e.target.files?.[0] ?? null)}
          />
          <span className="hint">
            Any size — it is automatically {siteConfig.coverFit === 'cover' ? 'cropped' : 'fitted'}{' '}
            and scaled to {siteConfig.coverDimension}×{siteConfig.coverDimension} and compressed.
            PNG, JPEG, WebP, or animated GIF, max {formatBytes(siteConfig.maxCoverBytes)}.
          </span>
          {coverPreview && (
            <figure style={{ margin: '8px 0 0' }}>
              {/* Mirrors the server's resize so the crop holds no surprises. */}
              <img
                src={coverPreview}
                alt="Preview of the cover after resizing"
                width={128}
                height={128}
                style={{
                  width: 128,
                  height: 128,
                  objectFit: siteConfig.coverFit,
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--bg-input)',
                }}
              />
              <figcaption className="hint" style={{ marginTop: 4 }}>
                {coverDimensions
                  ? `${coverDimensions} → ${siteConfig.coverDimension}×${siteConfig.coverDimension}`
                  : 'How it will appear in the grid'}
              </figcaption>
            </figure>
          )}
        </div>

        <div className="field">
          <label htmlFor="bundle">Asset bundle</label>
          <input
            id="bundle"
            type="file"
            accept={accepted.join(',')}
            required
            disabled={busy}
            onChange={(e) => setBundle(e.target.files?.[0] ?? null)}
          />
          <span className="hint">
            A <code>{expectedExtension}</code> file, max {formatBytes(siteConfig.maxBundleBytes)}.
            {bundle && ` Selected: ${bundle.name} (${formatBytes(bundle.size)})`}
          </span>
          {bundleMismatch && (
            <span className="hint" style={{ color: 'var(--warning)' }}>
              That looks like a {bundleMismatch} file. Change the platform or category above, or
              pick a <code>{expectedExtension}</code> file.
            </span>
          )}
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
          {busy ? 'Uploading…' : 'Submit for review'}
        </button>
      </form>
    </>
  );
}
