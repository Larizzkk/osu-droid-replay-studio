/**
 * Beatmap mirror search shared by the Express server and the browser client.
 * The static GitHub Pages build has no backend, so the client runs the same
 * normalization against the mirrors directly when the API is missing.
 */

export interface NormalizedBeatmapDiff {
  id: number;
  version: string;
  difficultyRating: number;
  ar: number;
  cs: number;
  od: number;
  hp: number;
  bpm: number;
  totalLength: number;
  mode: number;
  checksum?: string;
}

export interface NormalizedBeatmapSet {
  id: number;
  title: string;
  artist: string;
  creator: string;
  status: string;
  bpm: number;
  source: string;
  coverUrl: string;
  beatmaps: NormalizedBeatmapDiff[];
}

export type MirrorName = 'nerinyan' | 'catboy' | 'osudirect';

export const MIRRORS_UNREACHABLE_MESSAGE =
  'Could not reach the beatmap mirrors. Try again later or upload the .osz/.osu manually.';

export function pickCleanStr(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const s = v.trim();
    if (!s) continue;
    const lower = s.toLowerCase();
    if (
      lower === 'null' ||
      lower === 'undefined' ||
      lower === '[object object]' ||
      lower === 'unknown' ||
      lower === 'unknown title' ||
      lower === 'unknown artist' ||
      lower === 'unknown mapper' ||
      lower === 'unknown beatmap'
    ) {
      continue;
    }
    return s;
  }
  return '';
}

export function finiteNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function absoluteHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return null;
}

function directCoverUrl(raw: Record<string, unknown>): string | null {
  const covers = raw.covers;
  if (covers && typeof covers === 'object') {
    const cover = absoluteHttpUrl((covers as Record<string, unknown>).cover);
    if (cover) return cover;
  }
  return absoluteHttpUrl(raw.cover);
}

export function normalizeMirrorSet(raw: Record<string, unknown>, mirrorName: string): NormalizedBeatmapSet | null {
  const id = Math.trunc(finiteNum(raw.id ?? raw.SetID ?? raw.beatmapset_id ?? raw.sid, 0));
  if (!Number.isInteger(id) || id <= 0) return null;

  const rawMaps = Array.isArray(raw.beatmaps)
    ? raw.beatmaps
    : Array.isArray(raw.ChildrenBeatmaps)
      ? raw.ChildrenBeatmaps
      : Array.isArray(raw.bid_data)
        ? raw.bid_data
        : [];

  const beatmaps: NormalizedBeatmapDiff[] = rawMaps
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
    .map((m) => ({
      id: Math.trunc(finiteNum(m.id ?? m.BeatmapID ?? m.bid, 0)),
      version: pickCleanStr(m.version, m.DiffName) || 'Normal',
      difficultyRating: finiteNum(m.difficulty_rating ?? m.DifficultyRating ?? m.star, 0),
      ar: finiteNum(m.ar ?? m.AR, 0),
      cs: finiteNum(m.cs ?? m.CS, 0),
      od: finiteNum(m.accuracy ?? m.od ?? m.OD, 0),
      hp: finiteNum(m.drain ?? m.hp ?? m.HP, 0),
      bpm: finiteNum(m.bpm ?? raw.bpm, 0),
      totalLength: finiteNum(m.total_length ?? m.TotalLength ?? m.length, 0),
      mode: Math.trunc(finiteNum(m.mode_int ?? m.Mode ?? m.mode, 0)),
      checksum: pickCleanStr(m.checksum, m.FileMD5, m.md5).toLowerCase() || undefined,
    }))
    .filter((m) => m.id > 0 && m.mode === 0)
    .sort((a, b) => a.difficultyRating - b.difficultyRating);

  const rawStatus = raw.status ?? raw.RankedStatus ?? raw.approved;
  let status = 'pending';
  if (typeof rawStatus === 'string' && rawStatus.trim()) {
    const low = rawStatus.trim().toLowerCase();
    status = low === 'unknown' ? 'pending' : low;
  } else if (typeof rawStatus === 'number') {
    const map: Record<number, string> = {
      [-2]: 'graveyard',
      [-1]: 'wip',
      [0]: 'pending',
      [1]: 'ranked',
      [2]: 'approved',
      [3]: 'qualified',
      [4]: 'loved',
    };
    status = map[rawStatus] ?? 'pending';
  }

  const userObj = raw.user && typeof raw.user === 'object' ? (raw.user as Record<string, unknown>) : undefined;
  return {
    id,
    title: pickCleanStr(raw.title, raw.Title, raw.title_unicode, raw.name) || `Beatmap #${id}`,
    artist: pickCleanStr(raw.artist, raw.Artist, raw.artist_unicode) || '-',
    creator: pickCleanStr(raw.creator, raw.Creator, raw.creator_name, raw.author, userObj?.username) || '-',
    status,
    bpm: finiteNum(raw.bpm ?? beatmaps[0]?.bpm, 0),
    source: mirrorName,
    coverUrl: directCoverUrl(raw) ?? `/api/maps/cover/${id}`,
    beatmaps,
  };
}

export function statusToMirrorParam(status: string, mirror: MirrorName): string | null {
  const s = status.toLowerCase();
  if (s === 'all' || s === '') return null;
  if (mirror === 'nerinyan' || mirror === 'catboy') {
    const codes: Record<string, string> = {
      ranked: '1',
      approved: '2',
      qualified: '3',
      loved: '4',
      pending: '0',
      wip: '-1',
      graveyard: '-2',
    };
    return codes[s] ?? null;
  }
  return s;
}

export interface MirrorFetchOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export type MirrorFetch = (url: string, options?: MirrorFetchOptions) => Promise<Response>;

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

async function defaultMirrorFetch(url: string, options?: MirrorFetchOptions): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 12_000);
  const onAbort = () => controller.abort();
  if (options?.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await fetch(url, { signal: controller.signal, headers: options?.headers });
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener('abort', onAbort);
  }
}

export interface MirrorSearchOptions {
  q: string;
  status: string;
  preferredMirror: string;
  offset: number;
  signal?: AbortSignal;
  fetchImpl?: MirrorFetch;
}

export interface MirrorSearchResult {
  results: NormalizedBeatmapSet[];
  source: MirrorName | null;
  errors: string[];
}

/**
 * Queries the mirrors in preference order and returns the first one that
 * answers. `source` is null when every mirror failed; `errors` then holds the
 * reason per mirror.
 */
export async function searchMirrors(options: MirrorSearchOptions): Promise<MirrorSearchResult> {
  const doFetch = options.fetchImpl ?? defaultMirrorFetch;
  const q = options.q.trim().slice(0, 120);
  const status = options.status.trim().toLowerCase();
  const preferred = options.preferredMirror.trim().toLowerCase();
  const offset = Math.max(0, Math.min(200, options.offset || 0));

  const allMirrors: MirrorName[] =
    preferred === 'catboy'
      ? ['catboy', 'osudirect', 'nerinyan']
      : preferred === 'nerinyan'
        ? ['nerinyan', 'osudirect', 'catboy']
        : ['osudirect', 'catboy', 'nerinyan'];

  const errors: string[] = [];
  for (const mirror of allMirrors) {
    try {
      let url = '';
      if (mirror === 'nerinyan') {
        const params = new URLSearchParams({
          m: '0',
          ps: '24',
          p: String(Math.floor(offset / 24)),
          sort: 'plays_desc',
        });
        if (q) params.set('q', q);
        const s = statusToMirrorParam(status, 'nerinyan');
        if (s !== null) params.set('s', s);
        url = `https://api.nerinyan.moe/search?${params.toString()}`;
      } else if (mirror === 'catboy') {
        const params = new URLSearchParams({
          mode: '0',
          limit: '24',
          offset: String(offset),
        });
        if (q) params.set('query', q);
        const s = statusToMirrorParam(status, 'catboy');
        if (s !== null) params.set('status', s);
        url = `https://catboy.best/api/v2/search?${params.toString()}`;
      } else {
        const params = new URLSearchParams({
          mode: '0',
          amount: '24',
          offset: String(offset),
        });
        if (q) params.set('q', q);
        const s = statusToMirrorParam(status, 'osudirect');
        if (s !== null) params.set('status', s);
        url = `https://osu.direct/api/v2/search?${params.toString()}`;
      }

      const response = await doFetch(url, { timeoutMs: 12_000 });
      if (!response.ok) {
        errors.push(`${mirror}: HTTP ${response.status}`);
        continue;
      }

      const payload = (await response.json()) as unknown;
      const list = Array.isArray(payload)
        ? payload
        : payload && typeof payload === 'object' && Array.isArray((payload as Record<string, unknown>).beatmapsets)
          ? ((payload as Record<string, unknown>).beatmapsets as unknown[])
          : [];

      const normalized = list
        .map((item) =>
          item && typeof item === 'object'
            ? normalizeMirrorSet(item as Record<string, unknown>, mirror)
            : null,
        )
        .filter((item): item is NormalizedBeatmapSet => item !== null && item.beatmaps.length > 0);

      return { results: normalized, source: mirror, errors };
    } catch (err) {
      if (options.signal?.aborted) throw err;
      errors.push(`${mirror}: ${isAbortError(err) ? 'timeout' : err instanceof Error ? err.message : 'failed'}`);
    }
  }

  return { results: [], source: null, errors };
}
