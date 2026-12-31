/**
 * o!rdr skin catalog logic shared by the Express proxy, the deploy-time
 * snapshot script and the static GitHub Pages build. The upstream API
 * (apis.issou.best) sends no CORS headers, so the static site reads a
 * snapshot of this data instead of calling the API from the browser.
 */
import { finiteNum, pickCleanStr } from './mirrorSearch.ts';

export interface OrdrSkinEntry {
  id: number;
  slug: string;
  name: string;
  author: string;
  version: string;
  timesUsed: number;
  hasCursorMiddle: boolean;
  modified: boolean;
  sourceUrl: string;
  lowResPreviewUrl: string;
  gridPreviewUrl: string;
  highResPreviewUrl: string;
}

export interface OrdrCatalogSnapshot {
  generatedAt: string;
  items: OrdrSkinEntry[];
}

/** Only the o!rdr CDN may serve skin archives and previews. */
export function isAllowedSkinCdnUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === 'dl.issou.best' && u.pathname.startsWith('/ordr/');
  } catch {
    return false;
  }
}

function normalizeEntry(raw: unknown): OrdrSkinEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const slug = typeof o.skin === 'string' ? o.skin.trim() : '';
  if (!slug || slug.length > 140 || !/^[a-zA-Z0-9._\-()+\s]+$/.test(slug)) return null;
  if (!isAllowedSkinCdnUrl(o.url)) return null;
  return {
    id: Math.trunc(finiteNum(o.id, 0)),
    slug,
    name: pickCleanStr(o.presentationName, slug) || slug,
    author: pickCleanStr(o.author) || '-',
    version: pickCleanStr(o.version) || 'Normal',
    timesUsed: Math.max(0, Math.trunc(finiteNum(o.timesUsed, 0))),
    hasCursorMiddle: Boolean(o.hasCursorMiddle),
    modified: Boolean(o.modified),
    sourceUrl: o.url,
    lowResPreviewUrl: isAllowedSkinCdnUrl(o.lowResPreview) ? o.lowResPreview : '',
    gridPreviewUrl: isAllowedSkinCdnUrl(o.gridPreview) ? o.gridPreview : '',
    highResPreviewUrl: isAllowedSkinCdnUrl(o.highResPreview) ? o.highResPreview : '',
  };
}

/** Maps an o!rdr API payload to unique catalog entries, dropping unusable records. */
export function normalizeOrdrCatalog(json: unknown): OrdrSkinEntry[] {
  const rawList =
    json && typeof json === 'object' && Array.isArray((json as { skins?: unknown[] }).skins)
      ? (json as { skins: unknown[] }).skins
      : [];
  const items: OrdrSkinEntry[] = [];
  const seen = new Set<string>();
  for (const raw of rawList) {
    const entry = normalizeEntry(raw);
    if (!entry || seen.has(entry.slug)) continue;
    seen.add(entry.slug);
    items.push(entry);
  }
  return items;
}

export interface OrdrCatalogQuery {
  q?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
}

export interface OrdrCatalogPage {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  items: OrdrSkinEntry[];
}

/** Search, sort and paginate a catalog the same way the /api proxy does. */
export function queryOrdrCatalog(items: OrdrSkinEntry[], query: OrdrCatalogQuery): OrdrCatalogPage {
  const q = (query.q ?? '').trim().toLowerCase().slice(0, 80);
  const sort = (query.sort ?? '').trim().toLowerCase();
  const page = Math.max(1, Math.min(100, Math.trunc(Number(query.page ?? 1) || 1)));
  const pageSize = Math.max(6, Math.min(48, Math.trunc(Number(query.pageSize ?? 18) || 18)));

  let list = items;
  if (q) {
    const tokens = q.split(/\s+/).filter(Boolean);
    list = list.filter((s) => {
      const hay = `${s.name} ${s.slug} ${s.author}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }

  const sorted = [...list];
  if (sort === 'name') {
    sorted.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  } else if (sort === 'newest') {
    sorted.sort((a, b) => b.id - a.id);
  } else {
    sorted.sort((a, b) => b.timesUsed - a.timesUsed);
  }

  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    total,
    page: safePage,
    pageSize,
    totalPages,
    items: sorted.slice(start, start + pageSize),
  };
}
