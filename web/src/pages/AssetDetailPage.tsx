import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { Alert, DiscordAvatar, Spinner, StatusBadge, formatBytes, formatDate } from '../components/ui';
import { CATEGORY_LABELS, PLATFORM_LABELS, type Asset } from '../types';

export function AssetDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [asset, setAsset] = useState<Asset | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setError(null);
    api
      .get<{ asset: Asset }>(`/api/assets/${id}`, controller.signal)
      .then((data) => setAsset(data.asset))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : 'Could not load this asset.');
      });
    return () => controller.abort();
  }, [id]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!asset) return <Spinner />;

  const uploaderName = asset.uploader.globalName
    ? `${asset.uploader.globalName} (@${asset.uploader.username})`
    : asset.uploader.username;

  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => navigate(-1)} style={{ marginBottom: 18 }}>
        ← Back
      </button>

      <div className="detail-layout">
        <img className="detail-cover" src={asset.coverUrl} alt={`${asset.title} cover`} width={512} height={512} />

        <div>
          <div className="page-header" style={{ marginBottom: 12 }}>
            <div>
              <h1>{asset.title}</h1>
              <p className="subtitle">
                <Link to={`/${asset.platform}`}>{PLATFORM_LABELS[asset.platform]}</Link>
                {' · '}
                <Link to={`/${asset.platform}/${asset.category}`}>
                  {CATEGORY_LABELS[asset.category]}
                </Link>
              </p>
            </div>
            {asset.status !== 'approved' && <StatusBadge status={asset.status} />}
          </div>

          {asset.status !== 'approved' && asset.statusReason && (
            <Alert kind="info">Moderator note: {asset.statusReason}</Alert>
          )}

          <div className="asset-uploader" style={{ fontSize: 14, marginBottom: 14 }}>
            <DiscordAvatar discordId={asset.uploader.discordId} avatar={asset.uploader.avatar} size={24} className="" />
            <span>Uploaded by {uploaderName}</span>
          </div>

          <p className="detail-description">{asset.description || 'No description provided.'}</p>

          {asset.tags.length > 0 && (
            <div className="tag-row" style={{ marginBottom: 20 }}>
              {asset.tags.map((tag) => (
                <Link
                  className="tag"
                  key={tag}
                  to={`/${asset.platform}/${asset.category}?tag=${encodeURIComponent(tag)}`}
                >
                  {tag}
                </Link>
              ))}
            </div>
          )}

          <a className="btn btn-primary" href={asset.downloadUrl} style={{ marginBottom: 22 }}>
            Download ({formatBytes(asset.bundleSize)})
          </a>

          <dl className="spec-list">
            <dt>File</dt>
            <dd className="mono">{asset.bundleFilename}</dd>
            <dt>Size</dt>
            <dd>{formatBytes(asset.bundleSize)}</dd>
            <dt>Downloads</dt>
            <dd>{asset.downloadCount.toLocaleString()}</dd>
            <dt>Published</dt>
            <dd>{formatDate(asset.createdAt)}</dd>
            <dt>Last updated</dt>
            <dd>{formatDate(asset.updatedAt)}</dd>
          </dl>
        </div>
      </div>
    </>
  );
}
