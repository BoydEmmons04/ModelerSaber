import { NavLink, Outlet, useLocation } from 'react-router-dom';
// 96px source for a 30px mark: crisp on high-DPI without the 512px file's weight.
import logoUrl from '../assets/logo-mark.png';
import { useAuth } from '../auth';
import {
  CATEGORY_LABELS,
  PLATFORMS,
  PLATFORM_CATEGORIES,
  PLATFORM_LABELS,
  type Category,
  type Platform,
} from '../types';
import { DiscordAvatar } from './ui';

/**
 * The active platform comes from the first path segment (/pc/sabers), so it
 * survives refreshes and is shareable. Anything else falls back to PC.
 */
export function currentPlatformFromPath(pathname: string): Platform {
  const first = pathname.split('/')[1];
  return PLATFORMS.includes(first as Platform) ? (first as Platform) : 'pc';
}

export function Layout() {
  const { user, loading, login, logout } = useAuth();
  const location = useLocation();

  const platform = currentPlatformFromPath(location.pathname);
  const categories = PLATFORM_CATEGORIES[platform];
  const activeCategory = location.pathname.split('/')[2] as Category | undefined;

  // Switching platform keeps you on the same category when it exists there
  // (Sabers -> Sabers), and drops to the platform root when it does not
  // (PC Avatars -> Quest has no avatars).
  const platformTarget = (target: Platform) => {
    const available = PLATFORM_CATEGORIES[target];
    return activeCategory && available.includes(activeCategory)
      ? `/${target}/${activeCategory}`
      : `/${target}`;
  };

  return (
    <div className="app">
      <header className="site-header">
        <NavLink to="/" className="brand">
          <img className="brand-logo" src={logoUrl} alt="" width={30} height={30} />
          ModelerSaber
        </NavLink>

        <div className="platform-switch" role="group" aria-label="Platform">
          {PLATFORMS.map((p) => (
            <NavLink
              key={p}
              to={platformTarget(p)}
              className={p === platform ? 'active' : undefined}
              aria-current={p === platform ? 'true' : undefined}
            >
              {PLATFORM_LABELS[p]}
            </NavLink>
          ))}
        </div>

        <nav className="nav">
          {categories.map((category) => (
            <NavLink key={category} to={`/${platform}/${category}`}>
              {CATEGORY_LABELS[category]}
            </NavLink>
          ))}

          {user && (
            <>
              <span className="nav-divider" role="separator" aria-orientation="vertical" />
              <NavLink to="/upload">Upload</NavLink>
              <NavLink to="/my-uploads">My uploads</NavLink>
              {user.isAdmin && <NavLink to="/admin">Admin</NavLink>}
            </>
          )}
        </nav>

        <div className="header-right">
          {loading ? null : user ? (
            <>
              <DiscordAvatar discordId={user.discordId} avatar={user.avatar} />
              <span className="muted" style={{ fontSize: 14 }}>
                {user.username}
              </span>
              <button type="button" className="btn btn-sm" onClick={() => void logout()}>
                Sign out
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => login()}>
              Sign in with Discord
            </button>
          )}
        </div>
      </header>

      <main className="main">
        <Outlet />
      </main>

      <footer className="site-footer">
        Community-uploaded Unity asset bundles. Every file is scanned and reviewed before it
        appears here — download at your own discretion.
      </footer>
    </div>
  );
}
