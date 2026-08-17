import { useEffect, useState } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { AssetGrid } from '../components/AssetGrid';
import { Alert, Empty, Pagination, Spinner } from '../components/ui';
import {
  CATEGORY_LABELS,
  PLATFORMS,
  PLATFORM_CATEGORIES,
  PLATFORM_LABELS,
  bundleExtension,
  type Asset,
  type Category,
  type Page,
  type Platform,
} from '../types';

const SORTS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'downloads', label: 'Most downloaded' },
  { value: 'title', label: 'Title A–Z' },
] as const;

export function BrowsePage() {
  const { platform: platformParam, category: categoryParam } = useParams<{
    platform?: string;
    category?: string;
  }>();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Page<Asset> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState(params.get('q') ?? '');

  // The bare "/" route has no platform segment and means PC.
  const platform = (
    platformParam === undefined ? 'pc' : PLATFORMS.includes(platformParam as Platform) ? platformParam : null
  ) as Platform | null;

  const availableCategories = platform ? PLATFORM_CATEGORIES[platform] : [];
  const category =
    categoryParam && availableCategories.includes(categoryParam as Category)
      ? (categoryParam as Category)
      : undefined;

  // A URL naming a platform or category that does not exist — including a
  // category that exists on the other platform, like /quest/avatars.
  const unknownRoute =
    platform === null || (categoryParam !== undefined && category === undefined);

  const page = Number(params.get('page') ?? '1');
  const sort = params.get('sort') ?? 'newest';
  const search = params.get('q') ?? '';
  const tag = params.get('tag') ?? '';

  useEffect(() => {
    setSearchInput(search);
  }, [search]);

  useEffect(() => {
    if (unknownRoute || !platform) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const query = new URLSearchParams();
    query.set('platform', platform);
    if (category) query.set('category', category);
    query.set('page', String(page));
    query.set('sort', sort);
    if (search) query.set('q', search);
    if (tag) query.set('tag', tag);

    api
      .get<Page<Asset>>(`/api/assets?${query}`, controller.signal)
      .then(setData)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : 'Could not load assets.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [platform, category, unknownRoute, page, sort, search, tag]);

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '') next.delete(key);
      else next.set(key, value);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (unknownRoute) return <Navigate to="/404" replace />;

  const platformLabel = PLATFORM_LABELS[platform];
  const heading = category ? CATEGORY_LABELS[category] : 'All assets';
  const extension = category ? bundleExtension(platform, category) : null;

  return (
    <>
      <div className="page-header">
        <div>
          <h1>
            {platformLabel} · {heading}
          </h1>
          <p className="subtitle">
            {data
              ? `${data.total.toLocaleString()} approved ${data.total === 1 ? 'asset' : 'assets'}`
              : ' '}
            {extension && (
              <>
                {' · '}
                <code>{extension}</code> files
              </>
            )}
          </p>
        </div>
      </div>

      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          update({ q: searchInput.trim() || null });
        }}
      >
        <input
          type="search"
          placeholder="Search title or uploader…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          aria-label="Search assets"
        />
        <button type="submit" className="btn btn-sm">
          Search
        </button>
        <select value={sort} onChange={(e) => update({ sort: e.target.value })} aria-label="Sort by">
          {SORTS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {tag && (
          <button type="button" className="btn btn-sm" onClick={() => update({ tag: null })}>
            Clear tag: {tag} ✕
          </button>
        )}
      </form>

      {error && <Alert kind="error">{error}</Alert>}

      {loading && !data ? (
        <Spinner />
      ) : data && data.items.length > 0 ? (
        <>
          <AssetGrid assets={data.items} />
          <Pagination
            page={data.page}
            totalPages={data.totalPages}
            onChange={(next) => update({ page: String(next) })}
          />
        </>
      ) : (
        !error && (
          <Empty>
            No {platformLabel} {category ? CATEGORY_LABELS[category].toLowerCase() : 'assets'} yet.
            Approved uploads will appear on this page.
          </Empty>
        )
      )}
    </>
  );
}
