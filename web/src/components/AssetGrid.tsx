import { Link } from 'react-router-dom';
import type { Asset } from '../types';
import { DiscordAvatar, StatusBadge, formatBytes } from './ui';

function AssetCard({ asset, showStatus }: { asset: Asset; showStatus?: boolean }) {
  return (
    <article className="asset-card">
      <Link to={`/asset/${asset.id}`} className="asset-cover" aria-label={asset.title}>
        <img src={asset.coverUrl} alt="" width={512} height={512} loading="lazy" />
      </Link>

      <div className="asset-body">
        <div className="asset-title" title={asset.title}>
          {asset.title}
        </div>
        <div className="asset-uploader">
          <DiscordAvatar
            discordId={asset.uploader.discordId}
            avatar={asset.uploader.avatar}
            size={18}
            className=""
          />
          <span>{asset.uploader.username}</span>
        </div>
        <div className="asset-meta">
          <span>{formatBytes(asset.bundleSize)}</span>
          <span>{asset.downloadCount.toLocaleString()} downloads</span>
        </div>
        {showStatus && (
          <div style={{ marginTop: 4 }}>
            <StatusBadge status={asset.status} />
          </div>
        )}
      </div>

      <div className="asset-actions">
        <a className="btn btn-sm btn-primary" href={asset.downloadUrl}>
          Download
        </a>
        <Link className="btn btn-sm" to={`/asset/${asset.id}`}>
          Details
        </Link>
      </div>
    </article>
  );
}

export function AssetGrid({ assets, showStatus }: { assets: Asset[]; showStatus?: boolean }) {
  return (
    <div className="asset-grid">
      {assets.map((asset) => (
        <AssetCard key={asset.id} asset={asset} showStatus={showStatus} />
      ))}
    </div>
  );
}
