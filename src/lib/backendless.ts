/**
 * Data paths for the browser build. Every helper probes the configured API
 * (/api/health, see VITE_API_BASE in ./http.ts) once and, when the API is
 * missing, talks to the upstream hosts directly (raw.githubusercontent.com,
 * GitHub's tree API and the beatmap mirrors all send
 * Access-Control-Allow-Origin: *).
 */
import { searchMirrors, type MirrorSearchResult } from '../../shared/mirrorSearch';
import type { OsuDroidSkinCatalogItem } from '../types/osu';
import { apiUrl, hasApiBase } from './http';

const RAW_BASE = 'https://raw.githubusercontent.com/osudroid/osu-droid';
const REPO_API = 'https://api.github.com/repos/osudroid/osu-droid';

type BackendState = 'unknown' | 'up' | 'down';

let backendState: BackendState = 'unknown';
let cachedBranch: string | null = null;
let cachedManifest: { branch: string; files: string[] } | null = null;

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

/** True when the Express API (configured server, dev server or `npm start`) answers /api/health. */
export async function isBackendUp(signal?: AbortSignal): Promise<boolean> {
  if (backendState !== 'unknown') return backendState === 'up';
  // Without an API base the GitHub Pages build is static-only; probing it
  // would only produce a 404.
  if (!hasApiBase() && typeof location !== 'undefined' && location.hostname.endsWith('.github.io')) {
    backendState = 'down';
    return false;
  }
  try {
    const res = await fetch(apiUrl('/api/health'), { signal });
    const contentType = res.headers.get('content-type') ?? '';
    backendState = res.ok && contentType.includes('application/json') ? 'up' : 'down';
  } catch (err) {
    if (signal?.aborted) throw err;
    backendState = 'down';
  }
  return backendState === 'up';
}

async function resolveBranch(signal?: AbortSignal): Promise<string> {
  if (cachedBranch) return cachedBranch;
  try {
    const res = await fetch(REPO_API, {
      headers: { Accept: 'application/vnd.github+json' },
      signal,
    });
    if (res.ok) {
      const data = (await res.json()) as { default_branch?: unknown };
      if (typeof data.default_branch === 'string' && data.default_branch) {
        cachedBranch = data.default_branch;
        return cachedBranch;
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }
  cachedBranch = 'master';
  return cachedBranch;
}

/** File list of the official skin repo, via the API or the GitHub tree endpoint. */
export async function fetchOsuDroidManifest(
  signal?: AbortSignal,
): Promise<{ branch: string; files: string[] }> {
  if (cachedManifest) return cachedManifest;

  if (await isBackendUp(signal)) {
    try {
      const res = await fetch(apiUrl('/api/assets/osudroid/list'), { signal });
      if (res.ok) {
        const data = (await res.json()) as { branch?: unknown; files?: unknown };
        if (Array.isArray(data.files)) {
          const branch =
            typeof data.branch === 'string' && data.branch ? data.branch : await resolveBranch(signal);
          cachedManifest = { branch, files: data.files as string[] };
          return cachedManifest;
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  const branch = await resolveBranch(signal);
  try {
    const res = await fetch(`${REPO_API}/git/trees/${branch}?recursive=1`, {
      headers: { Accept: 'application/vnd.github+json' },
      signal,
    });
    if (res.ok) {
      const payload = (await res.json()) as { tree?: Array<{ path?: string; type?: string }> };
      const files = (payload.tree ?? [])
        .filter(
          (item) =>
            item.type === 'blob' &&
            typeof item.path === 'string' &&
            item.path.startsWith('assets/') &&
            /\.(png|jpg|jpeg|webp|wav|mp3|ogg|json)$/i.test(item.path),
        )
        .map((item) => item.path as string);
      cachedManifest = { branch, files };
      return cachedManifest;
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  // Without a manifest the caller falls back to conventional asset paths.
  cachedManifest = { branch, files: [] };
  return cachedManifest;
}

/** One skin asset: server proxy when present, raw.githubusercontent.com otherwise. */
export async function fetchOsuDroidFile(
  filePath: string,
  branch: string,
  signal?: AbortSignal,
): Promise<Response> {
  if (await isBackendUp(signal)) {
    try {
      return await fetch(apiUrl(`/api/assets/osudroid/file?path=${encodeURIComponent(filePath)}`), {
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }
  return fetch(`${RAW_BASE}/${branch}/${filePath}`, { signal });
}

function safeHttpsUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? raw : '';
  } catch {
    return '';
  }
}

/**
 * The osudroid/Skin-Website index straight from GitHub, which sends CORS
 * headers, so the static build does not need the /api proxy for it.
 */
export async function fetchSkinWebsiteIndex(signal?: AbortSignal): Promise<OsuDroidSkinCatalogItem[]> {
  const listRes = await fetch('https://api.github.com/repos/osudroid/Skin-Website/contents/static/skinJson', {
    headers: { Accept: 'application/vnd.github+json' },
    signal,
  });
  if (!listRes.ok) {
    throw new Error(`GitHub API HTTP ${listRes.status}`);
  }
  const files = (await listRes.json()) as Array<{ name?: string }>;
  const jsonFiles = files
    .filter((f) => typeof f.name === 'string' && f.name.endsWith('.json') && f.name.toLowerCase() !== 'example.json')
    .slice(0, 24);

  const items: OsuDroidSkinCatalogItem[] = [];
  await Promise.all(
    jsonFiles.map(async (f) => {
      const safeName = String(f.name).replace(/[^a-zA-Z0-9._\-()]/g, '');
      if (!safeName) return;
      try {
        const itemRes = await fetch(
          `https://raw.githubusercontent.com/osudroid/Skin-Website/main/static/skinJson/${encodeURIComponent(safeName)}`,
          { signal },
        );
        if (!itemRes.ok) return;
        const data = (await itemRes.json()) as Record<string, unknown>;
        const downloadLink = safeHttpsUrl(data.downloadSkinLink);
        if (!downloadLink) return;
        items.push({
          name:
            (typeof data.skinName === 'string' && data.skinName.trim()) ||
            safeName.replace(/\.json$/i, ''),
          jsonName: (typeof data.jsonName === 'string' && data.jsonName.trim()) || safeName,
          version: (typeof data.skinVersion === 'string' && data.skinVersion.trim()) || '1.0',
          lastUpdated: (typeof data.lastUpdated === 'string' && data.lastUpdated.trim()) || '',
          downloadLink,
          previewLink: safeHttpsUrl(data.previewImagesDownloadLink),
        });
      } catch {
        // Skip broken single entry
      }
    }),
  );

  items.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return items;
}

export interface BeatmapSearchOptions {
  q: string;
  status: string;
  mirror: string;
  offset?: number;
  signal?: AbortSignal;
}

/**
 * Searches through the API when it exists, otherwise queries the mirrors from
 * the browser. Returns `source: null` when nothing answered.
 */
export async function searchBeatmaps(options: BeatmapSearchOptions): Promise<MirrorSearchResult> {
  if (await isBackendUp(options.signal)) {
    try {
      const params = new URLSearchParams({
        q: options.q,
        status: options.status,
        mirror: options.mirror,
      });
      if (options.offset) params.set('offset', String(options.offset));
      const res = await fetch(apiUrl(`/api/maps/search?${params.toString()}`), {
        signal: options.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as MirrorSearchResult;
        if (Array.isArray(data.results)) return data;
      }
    } catch (err) {
      if (options.signal?.aborted) throw err;
    }
  }
  return searchMirrors({
    q: options.q,
    status: options.status,
    preferredMirror: options.mirror,
    offset: options.offset ?? 0,
    signal: options.signal,
  });
}

async function fetchBytesWithProgress(
  url: string,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number | null) => void,
): Promise<Uint8Array> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const totalHeader = res.headers.get('Content-Length');
  const total = totalHeader ? Number(totalHeader) : null;
  const body = res.body;
  if (!body || typeof body.getReader !== 'function') {
    const ab = await res.arrayBuffer();
    onProgress(ab.byteLength, ab.byteLength);
    return new Uint8Array(ab);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress(loaded, total && Number.isFinite(total) && total > 0 ? total : null);
    }
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function oszMirrorUrls(setId: number): string[] {
  return [
    `https://catboy.best/d/${setId}n`,
    `https://osu.direct/api/d/${setId}?noVideo=true`,
    `https://api.nerinyan.moe/d/${setId}?nv=1`,
  ];
}

/**
 * Downloads a .osz archive through the API when present, otherwise straight
 * from a mirror. All candidates are checked for a ZIP header.
 */
export async function downloadOsz(
  setId: number,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number | null) => void,
): Promise<Uint8Array> {
  if (await isBackendUp(signal)) {
    try {
      return await fetchBytesWithProgress(apiUrl(`/api/maps/download/${setId}`), signal, onProgress);
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  for (const url of oszMirrorUrls(setId)) {
    try {
      const bytes = await fetchBytesWithProgress(url, signal, onProgress);
      if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) return bytes;
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }
  throw new Error('Could not download the .osz archive from any mirror.');
}
