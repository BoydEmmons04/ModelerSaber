import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Spinner, formatBytes } from '../../components/ui';
import type { AdminOverview } from '../../types';

interface SiteConfig {
  devToolsEnabled?: boolean;
}

export function AdminLayout() {
  const { user, loading, login } = useAuth();
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [devTools, setDevTools] = useState(false);

  useEffect(() => {
    if (!user?.isAdmin) return;
    api.get<AdminOverview>('/api/admin/overview').then(setOverview).catch(() => {});
    // Only present when the API was started with DEV_TOOLS_ENABLED, which it
    // refuses to accept on a non-local site.
    api
      .get<SiteConfig>('/api/config')
      .then((c) => setDevTools(Boolean(c.devToolsEnabled)))
      .catch(() => {});
  }, [user]);

  if (loading) return <Spinner />;

  if (!user) {
    return (
      <div className="panel">
        <h1>Administrator sign-in</h1>
        <button type="button" className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => login('/admin')}>
          Sign in with Discord
        </button>
      </div>
    );
  }

  if (!user.isAdmin) {
    return (
      <div className="panel">
        <h1>Not authorised</h1>
        <p className="muted">This area is restricted to site administrators.</p>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Admin</h1>
          <p className="subtitle">
            Signed in as {user.username}
            {user.isOwner ? ' · owner' : ' · administrator'}
          </p>
        </div>
      </div>

      {overview && (
        <div className="stat-grid">
          <Stat label="Awaiting review" value={overview.pendingAssets} />
          <Stat label="Approved" value={overview.approvedAssets} />
          <Stat label="Users" value={overview.totalUsers} />
          <Stat label="Admins" value={overview.adminUsers} />
          <Stat label="Banned" value={overview.bannedUsers} />
          <Stat label="Active sessions" value={overview.activeSessions} />
          {overview.storageBytes != null && (
            <div className="stat">
              <div className="value">{formatBytes(overview.storageBytes)}</div>
              <div className="label">Storage used</div>
            </div>
          )}
        </div>
      )}

      <nav className="toolbar" style={{ gap: 4 }}>
        <AdminTab to="/admin" end label={`Queue${overview?.pendingAssets ? ` (${overview.pendingAssets})` : ''}`} />
        <AdminTab to="/admin/assets" label="All assets" />
        <AdminTab to="/admin/users" label="Users & roles" />
        <AdminTab to="/admin/sessions" label="Live sessions" />
        <AdminTab to="/admin/storage" label="Storage" />
        <AdminTab to="/admin/audit" label="Audit log" />
        {devTools && <AdminTab to="/admin/dev" label="Dev" />}
      </nav>

      <Outlet />
    </>
  );
}

function AdminTab({ to, label, end }: { to: string; label: string; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) => `btn btn-sm${isActive ? ' btn-primary' : ''}`}
    >
      {label}
    </NavLink>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="stat">
      <div className="value">{value.toLocaleString()}</div>
      <div className="label">{label}</div>
    </div>
  );
}
