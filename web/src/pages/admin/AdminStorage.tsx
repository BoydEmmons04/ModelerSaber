import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api } from '../../api';
import { Alert, Spinner, formatBytes, formatDate } from '../../components/ui';
import { CATEGORY_LABELS, PLATFORM_LABELS, type Category, type Platform } from '../../types';

interface DirectoryUsage {
  files: number;
  bytes: number;
}

interface StorageStats {
  uploads: { bundles: DirectoryUsage; covers: DirectoryUsage; temp: DirectoryUsage; total: DirectoryUsage };
  orphans: DirectoryUsage;
  database: { totalBytes: number; tables: { name: string; bytes: number }[] };
  grandTotalBytes: number;
  assets: { live: number; softDeleted: number; imported: number; averageBundleBytes: number };
  byPlatform: { platform: Platform; assets: number; bytes: number }[];
  byCategory: { platform: Platform; category: Category; assets: number; bytes: number }[];
  topUploaders: { username: string; assets: number; bytes: number }[];
  largestAssets: { id: string; title: string; bytes: number }[];
  disk: { totalBytes: number; freeBytes: number } | null;
  computedAt: string;
  scanMs: number;
}

/** Proportional bar, so the split is readable at a glance. */
function Bar({ value, total }: { value: number; total: number }) {
  const percent = total > 0 ? (value / total) * 100 : 0;
  return (
    <div className="usage-bar" title={`${percent.toFixed(1)}%`}>
      <div style={{ width: `${Math.max(percent, 0.5)}%` }} />
    </div>
  );
}

export function AdminStorage() {
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (force = false) => {
    setRefreshing(true);
    setError(null);
    try {
      setStats(await api.get<StorageStats>(`/api/admin/storage${force ? '?refresh=1' : ''}`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not read storage usage.');
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!stats) return <Spinner />;

  const { uploads, database, disk } = stats;
  const diskUsedPercent =
    disk && disk.totalBytes > 0
      ? ((disk.totalBytes - disk.freeBytes) / disk.totalBytes) * 100
      : null;

  return (
    <>
      <div className="stat-grid">
        <div className="stat">
          <div className="value">{formatBytes(stats.grandTotalBytes)}</div>
          <div className="label">Total stored</div>
        </div>
        <div className="stat">
          <div className="value">{formatBytes(uploads.bundles.bytes)}</div>
          <div className="label">Asset files ({uploads.bundles.files})</div>
        </div>
        <div className="stat">
          <div className="value">{formatBytes(uploads.covers.bytes)}</div>
          <div className="label">Covers ({uploads.covers.files})</div>
        </div>
        <div className="stat">
          <div className="value">{formatBytes(database.totalBytes)}</div>
          <div className="label">Database</div>
        </div>
        <div className="stat">
          <div className="value">{formatBytes(stats.assets.averageBundleBytes)}</div>
          <div className="label">Average asset</div>
        </div>
        {disk && (
          <div className="stat">
            <div className="value">{formatBytes(disk.freeBytes)}</div>
            <div className="label">Free on disk</div>
          </div>
        )}
      </div>

      <div className="toolbar">
        <button type="button" className="btn btn-sm" disabled={refreshing} onClick={() => void load(true)}>
          {refreshing ? 'Scanning…' : 'Rescan now'}
        </button>
        <span className="faint">
          Measured {formatDate(stats.computedAt)} · scan took {stats.scanMs} ms · cached for 30 s
        </span>
      </div>

      {disk && diskUsedPercent !== null && (
        <div className="panel">
          <h2>Disk</h2>
          <Bar value={disk.totalBytes - disk.freeBytes} total={disk.totalBytes} />
          <p className="faint" style={{ marginTop: 8 }}>
            {formatBytes(disk.totalBytes - disk.freeBytes)} used of {formatBytes(disk.totalBytes)} (
            {diskUsedPercent.toFixed(1)}%) on the volume holding uploads. This site accounts for{' '}
            {formatBytes(stats.grandTotalBytes)} of it.
          </p>
        </div>
      )}

      <div className="panel">
        <h2>Where it goes</h2>
        <table>
          <tbody>
            <tr>
              <td style={{ width: 150 }}>Asset files</td>
              <td style={{ width: 110 }}>{formatBytes(uploads.bundles.bytes)}</td>
              <td className="faint" style={{ width: 90 }}>{uploads.bundles.files} files</td>
              <td><Bar value={uploads.bundles.bytes} total={stats.grandTotalBytes} /></td>
            </tr>
            <tr>
              <td>Cover images</td>
              <td>{formatBytes(uploads.covers.bytes)}</td>
              <td className="faint">{uploads.covers.files} files</td>
              <td><Bar value={uploads.covers.bytes} total={stats.grandTotalBytes} /></td>
            </tr>
            <tr>
              <td>Database</td>
              <td>{formatBytes(database.totalBytes)}</td>
              <td className="faint">{stats.assets.live} rows</td>
              <td><Bar value={database.totalBytes} total={stats.grandTotalBytes} /></td>
            </tr>
            {uploads.temp.files > 0 && (
              <tr>
                <td>Incomplete uploads</td>
                <td>{formatBytes(uploads.temp.bytes)}</td>
                <td className="faint">{uploads.temp.files} files</td>
                <td><Bar value={uploads.temp.bytes} total={stats.grandTotalBytes} /></td>
              </tr>
            )}
          </tbody>
        </table>

        {stats.orphans.files > 0 ? (
          <Alert kind="error">
            <strong>{stats.orphans.files} orphaned file(s)</strong> using{' '}
            {formatBytes(stats.orphans.bytes)} — on disk but referenced by no live asset. These are
            reclaimable; they normally only appear if rows were deleted directly in the database.
          </Alert>
        ) : (
          <p className="faint" style={{ marginBottom: 0 }}>
            No orphaned files — every file on disk belongs to a live asset.
          </p>
        )}
      </div>

      <div className="panel">
        <h2>By platform and category</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Platform</th>
                <th>Category</th>
                <th>Assets</th>
                <th>Size</th>
                <th style={{ width: '35%' }} />
              </tr>
            </thead>
            <tbody>
              {stats.byCategory.map((row) => (
                <tr key={`${row.platform}-${row.category}`}>
                  <td>{PLATFORM_LABELS[row.platform] ?? row.platform}</td>
                  <td>{CATEGORY_LABELS[row.category] ?? row.category}</td>
                  <td>{row.assets.toLocaleString()}</td>
                  <td>{formatBytes(row.bytes)}</td>
                  <td><Bar value={row.bytes} total={stats.uploads.bundles.bytes} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <h2>Largest uploaders</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Assets</th>
                <th>Size</th>
                <th style={{ width: '35%' }} />
              </tr>
            </thead>
            <tbody>
              {stats.topUploaders.map((row) => (
                <tr key={row.username}>
                  <td>{row.username}</td>
                  <td>{row.assets.toLocaleString()}</td>
                  <td>{formatBytes(row.bytes)}</td>
                  <td><Bar value={row.bytes} total={stats.topUploaders[0]?.bytes ?? 1} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <h2>Largest single assets</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Asset</th>
                <th>Size</th>
              </tr>
            </thead>
            <tbody>
              {stats.largestAssets.map((row) => (
                <tr key={row.id}>
                  <td>
                    <Link to={`/asset/${row.id}`}>{row.title}</Link>
                  </td>
                  <td>{formatBytes(row.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <h2>Database tables</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Table</th>
                <th>Size</th>
                <th style={{ width: '35%' }} />
              </tr>
            </thead>
            <tbody>
              {database.tables.map((t) => (
                <tr key={t.name}>
                  <td className="mono">{t.name}</td>
                  <td>{formatBytes(t.bytes)}</td>
                  <td><Bar value={t.bytes} total={database.totalBytes} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="faint" style={{ marginBottom: 0, marginTop: 10 }}>
          Asset files are stored on disk, never in the database — these tables hold only metadata,
          sessions, and the audit log. {stats.assets.imported.toLocaleString()} of{' '}
          {stats.assets.live.toLocaleString()} live assets were imported.
        </p>
      </div>
    </>
  );
}
