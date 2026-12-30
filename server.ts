import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Strict outbound allowlist for all proxy requests
const ALLOWED_HOSTS = new Set([
  'api.nerinyan.moe',
  'nerinyan.moe',
  'catboy.best',
  'osu.direct',
  'beatconnect.io',
  'dl.sayobot.cn',
  'assets.ppy.sh',
  'new.osudroid.moe',
  'osudroid.moe',
  'raw.githubusercontent.com',
  'api.github.com',
]);

const MAX_OSZ_BYTES = 90 * 1024 * 1024; // 90 MB
const MAX_REPLAY_BYTES = 12 * 1024 * 1024; // 12 MB
const MAX_ASSET_BYTES = 12 * 1024 * 1024; // 12 MB
const REQUEST_TIMEOUT_MS = 18_000;

interface CacheEntry {
  data: Buffer;
  contentType: string;
  expiresAt: number;
}

const assetCache = new Map<string, CacheEntry>();
const MAX_CACHE_ENTRIES = 240;

let cachedAssetManifest: { files: string[]; branch: string; expiresAt: number } | null = null;

function assertAllowedUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Unsupported URL protocol');
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`Disallowed host: ${parsed.hostname}`);
  }
  return parsed;
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '0.0.0.0' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

async function safeFetch(url: string, options?: { timeoutMs?: number; headers?: Record<string, string> }) {
  let current = assertAllowedUrl(url);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options?.timeoutMs ?? REQUEST_TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= 4; hop++) {
      const res = await fetch(current.toString(), {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': 'osu-droid-replay-studio/1.0',
          ...(options?.headers ?? {}),
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return res;
        const nextUrl = new URL(loc, current);
        if (nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') {
          throw new Error('Blocked redirect protocol');
        }
        if (isPrivateOrBlockedHost(nextUrl.hostname)) {
          throw new Error(`Blocked private redirect host: ${nextUrl.hostname}`);
        }
        current = nextUrl;
        continue;
      }
      return res;
    }
    throw new Error('Too many redirects');
  } finally {
    clearTimeout(timeout);
  }
}

async function readBoundedBuffer(response: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error('Remote file exceeds allowed size limit');
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) throw new Error('Remote file exceeds allowed size limit');
    return Buffer.from(ab);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('Remote file exceeds allowed size limit');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

function setCache(key: string, data: Buffer, contentType: string, ttlMs = 30 * 60 * 1000) {
  if (assetCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = assetCache.keys().next().value;
    if (oldestKey) assetCache.delete(oldestKey);
  }
  assetCache.set(key, { data, contentType, expiresAt: Date.now() + ttlMs });
}

interface NormalizedBeatmapDiff {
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

interface NormalizedBeatmapSet {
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

function pickCleanStr(...values: unknown[]): string {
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

function finiteNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeMirrorSet(raw: Record<string, unknown>, mirrorName: string): NormalizedBeatmapSet | null {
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
    title: pickCleanStr(raw.title, raw.Title, raw.title_unicode, raw.name) || `Карта #${id}`,
    artist: pickCleanStr(raw.artist, raw.Artist, raw.artist_unicode) || '-',
    creator: pickCleanStr(raw.creator, raw.Creator, raw.creator_name, raw.author, userObj?.username) || '-',
    status,
    bpm: finiteNum(raw.bpm ?? beatmaps[0]?.bpm, 0),
    source: mirrorName,
    coverUrl: `/api/maps/cover/${id}`,
    beatmaps,
  };
}

function statusToMirrorParam(status: string, mirror: 'nerinyan' | 'catboy' | 'osudirect'): string | null {
  const s = status.toLowerCase();
  if (s === 'all' || s === '') return null;
  if (mirror === 'nerinyan') {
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
  if (mirror === 'catboy') {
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

function parseScoreIdInput(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (/^\d{1,12}$/.test(trimmed)) return trimmed;
  // Support osudroid.moe / new.osudroid.moe score links
  const match = trimmed.match(/(?:score|replay|leaderboard|scoreid)[=/:-]?(\d{4,12})/i)
    ?? trimmed.match(/[?&](?:id|scoreId|score_id)=(\d{4,12})/i)
    ?? trimmed.match(/\/(\d{5,12})(?:$|[/?#])/);
  return match ? match[1] : null;
}

function sanitizeAssetPath(rawPath: string): string | null {
  const cleaned = rawPath.replace(/^\/+/, '').trim();
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\\') || cleaned.includes('//')) {
    return null;
  }
  if (!/^[a-zA-Z0-9._\-/@+]+\.(png|jpg|jpeg|webp|wav|mp3|ogg|json|ini|txt)$/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.json': 'application/json; charset=utf-8',
  '.ini': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const app = express();
app.disable('x-powered-by');
const defaultJsonParser = express.json({ limit: '1mb' });
app.use((req, res, next) => {
  if (req.path === '/api/bot/upload' || /^\/api\/bot\/job\/[^/]+\/result$/.test(req.path)) {
    next();
    return;
  }
  defaultJsonParser(req, res, next);
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/maps/search', async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 120);
  const status = String(req.query.status ?? 'ranked').trim().toLowerCase();
  const preferredMirror = String(req.query.mirror ?? 'auto').trim().toLowerCase();
  const offset = Math.max(0, Math.min(200, Number(req.query.offset ?? 0) || 0));

  const errors: string[] = [];
  const allMirrors: Array<'nerinyan' | 'catboy' | 'osudirect'> =
    preferredMirror === 'catboy'
      ? ['catboy', 'osudirect', 'nerinyan']
      : preferredMirror === 'nerinyan'
        ? ['nerinyan', 'osudirect', 'catboy']
        : ['osudirect', 'catboy', 'nerinyan'];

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

      const response = await safeFetch(url, { timeoutMs: 12_000 });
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

      res.json({ results: normalized, source: mirror, errors });
      return;
    } catch (err) {
      errors.push(`${mirror}: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  res.status(502).json({
    error: 'Не удалось подключиться к зеркалам карт. Попробуй позже или загрузи .osz/.osu вручную.',
    errors,
    results: [],
  });
});

function scoreSetCandidate(
  set: NormalizedBeatmapSet,
  query: string,
  version: string,
  creator: string,
  md5: string,
): number {
  let score = 0;
  const qNorm = query.toLowerCase();
  const vNorm = version.toLowerCase();
  const cNorm = creator.toLowerCase();
  const titleNorm = set.title.toLowerCase();
  const artistNorm = set.artist.toLowerCase();
  const creatorNorm = set.creator.toLowerCase();

  if (md5 && set.beatmaps.some((b) => b.checksum?.toLowerCase() === md5)) {
    score += 1000;
  }
  if (vNorm && set.beatmaps.some((b) => b.version.toLowerCase() === vNorm)) {
    score += 120;
  } else if (vNorm && set.beatmaps.some((b) => b.version.toLowerCase().includes(vNorm))) {
    score += 60;
  }
  if (cNorm && creatorNorm === cNorm) {
    score += 80;
  } else if (cNorm && creatorNorm.includes(cNorm)) {
    score += 35;
  }
  const combined = `${artistNorm} - ${titleNorm}`;
  if (qNorm && (combined === qNorm || titleNorm === qNorm)) {
    score += 90;
  } else if (qNorm) {
    const tokens = qNorm.split(/[\s\-_]+/).filter((t) => t.length >= 2);
    let hits = 0;
    for (const t of tokens) {
      if (artistNorm.includes(t) || titleNorm.includes(t) || creatorNorm.includes(t)) {
        hits++;
      }
    }
    if (tokens.length > 0) score += (hits / tokens.length) * 65;
  }
  return score;
}

async function fetchFullSet(setId: number, preferMirror: 'osudirect' | 'catboy' | 'nerinyan'): Promise<NormalizedBeatmapSet | null> {
  const candidates: Array<{ mirror: string; url: string }> = [
    { mirror: 'osudirect', url: `https://osu.direct/api/v2/s/${setId}` },
    { mirror: 'catboy', url: `https://catboy.best/api/v2/s/${setId}` },
    { mirror: 'nerinyan', url: `https://api.nerinyan.moe/search?m=0&ps=1&q=${setId}` },
  ];
  candidates.sort((a, b) => (a.mirror === preferMirror ? -1 : b.mirror === preferMirror ? 1 : 0));

  for (const u of candidates) {
    try {
      const r = await safeFetch(u.url, { timeoutMs: 8_000 });
      if (!r.ok) continue;
      const json = (await r.json()) as unknown;
      if (Array.isArray(json)) {
        for (const item of json) {
          if (item && typeof item === 'object') {
            const normalized = normalizeMirrorSet(item as Record<string, unknown>, u.mirror);
            if (normalized && normalized.id === setId) return normalized;
          }
        }
        continue;
      }
      if (json && typeof json === 'object') {
        const normalized = normalizeMirrorSet(json as Record<string, unknown>, u.mirror);
        if (normalized) return normalized;
      }
    } catch {
      continue;
    }
  }
  return null;
}

interface LookupResult {
  beatmapset: NormalizedBeatmapSet;
  beatmapId?: number;
  matchedBy: 'md5' | 'beatmapId' | 'setId' | 'search';
  source: string;
}

async function lookupBeatmapInternal(params: {
  md5?: string;
  beatmapId?: string;
  setIdRaw?: string;
  query?: string;
  version?: string;
  creator?: string;
}): Promise<{ result?: LookupResult; errors: string[] }> {
  const { md5 = '', beatmapId = '', setIdRaw = '', query = '', version = '', creator = '' } = params;
  const errors: string[] = [];

  // 1. Exact MD5 lookup
  if (md5) {
    const md5Endpoints: Array<{ mirror: 'osudirect' | 'catboy'; url: string }> = [
      { mirror: 'osudirect', url: `https://osu.direct/api/v2/md5/${md5}` },
      { mirror: 'osudirect', url: `https://osu.direct/api/md5/${md5}` },
      { mirror: 'catboy', url: `https://catboy.best/api/v2/md5/${md5}` },
    ];
    for (const c of md5Endpoints) {
      try {
        const response = await safeFetch(c.url, { timeoutMs: 8_000 });
        if (!response.ok) {
          errors.push(`${c.mirror} md5: HTTP ${response.status}`);
          continue;
        }
        const rawObj = (await response.json()) as Record<string, unknown>;
        const obj =
          rawObj && typeof rawObj.data === 'object' && rawObj.data && !Array.isArray(rawObj.data)
            ? (rawObj.data as Record<string, unknown>)
            : rawObj;
        const setObj = obj.beatmapset && typeof obj.beatmapset === 'object' ? (obj.beatmapset as Record<string, unknown>) : undefined;
        const setId = Math.trunc(finiteNum(obj.beatmapset_id ?? obj.ParentSetID ?? setObj?.id, 0));
        const foundDiffId = Math.trunc(finiteNum(obj.id ?? obj.BeatmapID, 0));
        if (setId > 0) {
          const fullSet = await fetchFullSet(setId, c.mirror);
          return {
            errors,
            result: {
              beatmapset: fullSet ?? {
                id: setId,
                title: pickCleanStr(setObj?.title, obj.title) || `Карта #${setId}`,
                artist: pickCleanStr(setObj?.artist, obj.artist) || '-',
                creator: pickCleanStr(setObj?.creator, obj.creator) || '-',
                status: pickCleanStr(setObj?.status, obj.status) || 'pending',
                bpm: finiteNum(obj.bpm ?? setObj?.bpm, 0),
                source: c.mirror,
                coverUrl: `/api/maps/cover/${setId}`,
                beatmaps: foundDiffId > 0
                  ? [
                      {
                        id: foundDiffId,
                        version: pickCleanStr(obj.version, obj.DiffName) || 'Normal',
                        difficultyRating: finiteNum(obj.difficulty_rating ?? obj.DifficultyRating, 0),
                        ar: finiteNum(obj.ar ?? obj.AR, 0),
                        cs: finiteNum(obj.cs ?? obj.CS, 0),
                        od: finiteNum(obj.accuracy ?? obj.od ?? obj.OD, 0),
                        hp: finiteNum(obj.drain ?? obj.hp ?? obj.HP, 0),
                        bpm: finiteNum(obj.bpm, 0),
                        totalLength: finiteNum(obj.total_length ?? obj.TotalLength, 0),
                        mode: Math.trunc(finiteNum(obj.mode_int ?? obj.Mode, 0)),
                        checksum: md5,
                      },
                    ]
                  : [],
              },
              beatmapId: foundDiffId || undefined,
              matchedBy: 'md5',
              source: c.mirror,
            },
          };
        }
      } catch (err) {
        errors.push(`${c.mirror} md5: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
  }

  // 2. Exact beatmapId lookup
  if (beatmapId) {
    const bEndpoints: Array<{ mirror: 'osudirect' | 'catboy'; url: string }> = [
      { mirror: 'osudirect', url: `https://osu.direct/api/v2/b/${beatmapId}` },
      { mirror: 'catboy', url: `https://catboy.best/api/v2/b/${beatmapId}` },
    ];
    for (const c of bEndpoints) {
      try {
        const response = await safeFetch(c.url, { timeoutMs: 8_000 });
        if (!response.ok) {
          errors.push(`${c.mirror} b: HTTP ${response.status}`);
          continue;
        }
        const obj = (await response.json()) as Record<string, unknown>;
        const setObj = obj.beatmapset && typeof obj.beatmapset === 'object' ? (obj.beatmapset as Record<string, unknown>) : undefined;
        const setId = Math.trunc(finiteNum(obj.beatmapset_id ?? setObj?.id, 0));
        if (setId > 0) {
          const fullSet = await fetchFullSet(setId, c.mirror);
          return {
            errors,
            result: {
              beatmapset: fullSet ?? {
                id: setId,
                title: pickCleanStr(setObj?.title, obj.title) || `Карта #${setId}`,
                artist: pickCleanStr(setObj?.artist, obj.artist) || '-',
                creator: pickCleanStr(setObj?.creator, obj.creator) || '-',
                status: pickCleanStr(setObj?.status, obj.status) || 'pending',
                bpm: finiteNum(obj.bpm ?? setObj?.bpm, 0),
                source: c.mirror,
                coverUrl: `/api/maps/cover/${setId}`,
                beatmaps: [],
              },
              beatmapId: Number(beatmapId),
              matchedBy: 'beatmapId',
              source: c.mirror,
            },
          };
        }
      } catch (err) {
        errors.push(`${c.mirror} b: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
  }

  // 3. Direct BeatmapSetID
  if (setIdRaw) {
    const parsedSetId = Number(setIdRaw);
    if (Number.isInteger(parsedSetId) && parsedSetId > 0) {
      const fullSet = await fetchFullSet(parsedSetId, 'osudirect');
      if (fullSet) {
        const score = query ? scoreSetCandidate(fullSet, query, version, creator, md5) : 50;
        if (!query || score >= 25) {
          const normVer = version.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '');
          const matchedDiff = version
            ? fullSet.beatmaps.find((b) => b.version.toLowerCase() === version.toLowerCase()) ??
              (normVer ? fullSet.beatmaps.find((b) => b.version.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '') === normVer) : undefined)
            : undefined;
          return {
            errors,
            result: {
              beatmapset: fullSet,
              beatmapId: matchedDiff?.id,
              matchedBy: 'setId',
              source: fullSet.source,
            },
          };
        }
      }
    }
  }

  // 4. Smart multi-query text-search fallback across osudirect, catboy, and nerinyan
  if (query) {
    const normalizedQ = query.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    const queryVariants: string[] = [normalizedQ];
    const dashIdx = normalizedQ.indexOf(' - ');
    if (dashIdx > 0) {
      const titleOnly = normalizedQ.slice(dashIdx + 3).replace(/\([^)]*\)/g, '').trim();
      if (titleOnly.length >= 2 && titleOnly.toLowerCase() !== normalizedQ.toLowerCase()) {
        queryVariants.push(titleOnly);
      }
    }

    let bestSet: NormalizedBeatmapSet | null = null;
    let bestScore = -1;

    for (const qTry of queryVariants) {
      const searchCandidates: Array<{ mirror: string; url: string }> = [
        {
          mirror: 'osudirect',
          url: `https://osu.direct/api/v2/search?mode=0&amount=12&q=${encodeURIComponent(qTry)}`,
        },
        {
          mirror: 'catboy',
          url: `https://catboy.best/api/v2/search?mode=0&limit=12&query=${encodeURIComponent(qTry)}`,
        },
        {
          mirror: 'nerinyan',
          url: `https://api.nerinyan.moe/search?m=0&ps=12&q=${encodeURIComponent(qTry)}`,
        },
      ];
      for (const c of searchCandidates) {
        try {
          const response = await safeFetch(c.url, { timeoutMs: 10_000 });
          if (!response.ok) {
            errors.push(`${c.mirror} search: HTTP ${response.status}`);
            continue;
          }
          const payload = (await response.json()) as unknown;
          const list = Array.isArray(payload)
            ? payload
            : payload && typeof payload === 'object' && Array.isArray((payload as Record<string, unknown>).beatmapsets)
              ? ((payload as Record<string, unknown>).beatmapsets as unknown[])
              : payload && typeof payload === 'object' && Array.isArray((payload as Record<string, unknown>).data)
                ? ((payload as Record<string, unknown>).data as unknown[])
                : [];
          for (const raw of list) {
            if (!raw || typeof raw !== 'object') continue;
            const set = normalizeMirrorSet(raw as Record<string, unknown>, c.mirror);
            if (!set) continue;
            const s = scoreSetCandidate(set, normalizedQ, version, creator, md5);
            if (s > bestScore) {
              bestScore = s;
              bestSet = set;
            }
          }
          if (bestSet && bestScore >= 55) break;
        } catch (err) {
          errors.push(`${c.mirror} search: ${err instanceof Error ? err.message : 'failed'}`);
        }
      }
      if (bestSet && bestScore >= 55) break;
    }

    if (bestSet && bestScore >= 30) {
      const normVer = version.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '');
      const matchedDiff: NormalizedBeatmapDiff | undefined =
        (md5 ? bestSet.beatmaps.find((b) => b.checksum?.toLowerCase() === md5) : undefined) ??
        (version ? bestSet.beatmaps.find((b) => b.version.toLowerCase() === version.toLowerCase()) : undefined) ??
        (normVer ? bestSet.beatmaps.find((b) => b.version.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '') === normVer) : undefined) ??
        (version ? bestSet.beatmaps.find((b) => b.version.toLowerCase().includes(version.toLowerCase())) : undefined);
      return {
        errors,
        result: {
          beatmapset: bestSet,
          beatmapId: matchedDiff ? matchedDiff.id : undefined,
          matchedBy: md5 && matchedDiff?.checksum?.toLowerCase() === md5 ? 'md5' : 'search',
          source: bestSet.source,
        },
      };
    }
  }

  return { errors };
}

app.get('/api/maps/lookup', async (req, res) => {
  const md5 = String(req.query.md5 ?? '').trim().toLowerCase();
  const beatmapId = String(req.query.beatmapId ?? '').trim();
  const setIdRaw = String(req.query.setId ?? '').trim();
  const query = String(req.query.query ?? '').trim().slice(0, 100);
  const version = String(req.query.version ?? '').trim().slice(0, 80);
  const creator = String(req.query.creator ?? '').trim().slice(0, 60);

  if (md5 && !/^[a-f0-9]{32}$/.test(md5)) {
    res.status(400).json({ error: 'Некорректный MD5-хеш карты.' });
    return;
  }
  if (beatmapId && !/^\d{1,12}$/.test(beatmapId)) {
    res.status(400).json({ error: 'Некорректный ID карты.' });
    return;
  }
  if (setIdRaw && !/^\d{1,12}$/.test(setIdRaw)) {
    res.status(400).json({ error: 'Некорректный ID битмапсета.' });
    return;
  }
  if (!md5 && !beatmapId && !setIdRaw && !query) {
    res.status(400).json({ error: 'Укажи md5, beatmapId, setId или query.' });
    return;
  }

  const { result, errors } = await lookupBeatmapInternal({
    md5,
    beatmapId,
    setIdRaw,
    query,
    version,
    creator,
  });

  if (result) {
    res.json(result);
    return;
  }

  res.status(404).json({ error: 'Карта не найдена на зеркалах по MD5, ID или названию.', errors });
});

app.get('/api/maps/download/:setId', async (req, res) => {
  const setId = req.params.setId.trim();
  const noVideo = req.query.noVideo !== 'false';
  if (!/^\d{1,12}$/.test(setId)) {
    res.status(400).json({ error: 'Некорректный ID битмапсета.' });
    return;
  }

  const urls = [
    { mirror: 'catboy', url: `https://catboy.best/d/${setId}${noVideo ? 'n' : ''}` },
    { mirror: 'osudirect', url: `https://osu.direct/api/d/${setId}${noVideo ? '?noVideo=true' : ''}` },
    { mirror: 'beatconnect', url: `https://beatconnect.io/b/${setId}/` },
    { mirror: 'sayobot', url: `https://dl.sayobot.cn/beatmaps/download/novideo/${setId}` },
    { mirror: 'nerinyan', url: `https://api.nerinyan.moe/d/${setId}${noVideo ? '?nv=1' : ''}` },
  ];

  const errors: string[] = [];
  for (const item of urls) {
    try {
      const response = await safeFetch(item.url, { timeoutMs: 30_000 });
      if (!response.ok) {
        errors.push(`${item.mirror}: HTTP ${response.status}`);
        continue;
      }
      const buffer = await readBoundedBuffer(response, MAX_OSZ_BYTES);
      // Validate ZIP local header AND End-Of-Central-Directory (PK\x05\x06) + Central Directory bounds
      if (buffer.byteLength < 100 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
        errors.push(`${item.mirror}: invalid osz header`);
        continue;
      }
      let hasValidZipStructure = false;
      const minEocd = Math.max(0, buffer.byteLength - 65558);
      for (let i = buffer.byteLength - 22; i >= minEocd; i--) {
        if (buffer[i] === 0x50 && buffer[i + 1] === 0x4b && buffer[i + 2] === 0x05 && buffer[i + 3] === 0x06) {
          const commentLen = buffer.readUInt16LE(i + 20);
          const cdSize = buffer.readUInt32LE(i + 12);
          const cdOffset = buffer.readUInt32LE(i + 16);
          if (
            i + 22 + commentLen <= buffer.byteLength &&
            (cdOffset === 0xffffffff ||
              (cdOffset + cdSize <= i &&
                cdOffset + 4 <= buffer.byteLength &&
                buffer[cdOffset] === 0x50 &&
                buffer[cdOffset + 1] === 0x4b))
          ) {
            hasValidZipStructure = true;
            break;
          }
        }
      }
      if (!hasValidZipStructure) {
        errors.push(`${item.mirror}: truncated or invalid zip central directory`);
        continue;
      }
      res.setHeader('Content-Type', 'application/x-osu-beatmap-archive');
      res.setHeader('X-Mirror-Source', item.mirror);
      res.setHeader('Content-Length', String(buffer.byteLength));
      res.send(buffer);
      return;
    } catch (err) {
      errors.push(`${item.mirror}: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  res.status(502).json({
    error: 'Не удалось скачать архив .osz ни с одного зеркала.',
    errors,
  });
});

app.get('/api/maps/cover/:setId', async (req, res) => {
  const setId = req.params.setId.trim();
  if (!/^\d{1,12}$/.test(setId)) {
    res.status(400).end();
    return;
  }
  const cacheKey = `cover:${setId}`;
  const cached = assetCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(cached.data);
    return;
  }

  const coverUrls = [
    `https://assets.ppy.sh/beatmaps/${setId}/covers/card.jpg`,
    `https://assets.ppy.sh/beatmaps/${setId}/covers/cover.jpg`,
  ];

  for (const url of coverUrls) {
    try {
      const response = await safeFetch(url, { timeoutMs: 8_000 });
      if (!response.ok) continue;
      const buffer = await readBoundedBuffer(response, 3 * 1024 * 1024);
      const contentType = response.headers.get('content-type') || 'image/jpeg';
      setCache(cacheKey, buffer, contentType, 6 * 60 * 60 * 1000);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(buffer);
      return;
    } catch {
      continue;
    }
  }
  res.status(404).end();
});

app.get('/api/replays/fetch', async (req, res) => {
  const rawInput = String(req.query.input ?? req.query.scoreId ?? '').trim();
  const scoreId = parseScoreIdInput(rawInput);
  if (!scoreId) {
    res.status(400).json({
      error: 'Укажи числовой Score ID или ссылку на рекорд osudroid.moe.',
    });
    return;
  }

  // Try official osu!droid replay download endpoints in order
  const replayUrls = [
    `https://new.osudroid.moe/api2/frontend/score/${scoreId}/replay`,
    `https://osudroid.moe/api/upload/${scoreId}.odr`,
    `https://new.osudroid.moe/api/upload/${scoreId}.odr`,
    `https://osudroid.moe/api2/frontend/score/${scoreId}/replay`,
  ];

  const metaUrls = [
    `https://new.osudroid.moe/api2/frontend/score/${scoreId}`,
    `https://osudroid.moe/api2/frontend/score/${scoreId}`,
  ];

  let scoreMeta: Record<string, unknown> | null = null;
  for (const url of metaUrls) {
    try {
      const r = await safeFetch(url, { timeoutMs: 8_000 });
      if (r.ok) {
        scoreMeta = (await r.json()) as Record<string, unknown>;
        break;
      }
    } catch {
      continue;
    }
  }

  const errors: string[] = [];
  for (const url of replayUrls) {
    try {
      const r = await safeFetch(url, { timeoutMs: 15_000 });
      if (!r.ok) {
        errors.push(`${new URL(url).hostname}: HTTP ${r.status}`);
        continue;
      }
      const buffer = await readBoundedBuffer(r, MAX_REPLAY_BYTES);
      if (buffer.byteLength < 16) {
        errors.push(`${new URL(url).hostname}: empty replay`);
        continue;
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Score-Id', scoreId);
      if (scoreMeta) {
        const metaHeader = Buffer.from(
          JSON.stringify({
            id: scoreId,
            uid: scoreMeta.uid ?? scoreMeta.userid ?? undefined,
            username: scoreMeta.username ?? scoreMeta.player ?? undefined,
            hash: scoreMeta.hash ?? scoreMeta.mapHash ?? scoreMeta.md5 ?? undefined,
            beatmapId: scoreMeta.beatmap_id ?? scoreMeta.beatmapId ?? undefined,
            score: scoreMeta.score ?? undefined,
            combo: scoreMeta.combo ?? undefined,
            accuracy: scoreMeta.accuracy ?? undefined,
            mods: scoreMeta.mods ?? scoreMeta.mode ?? undefined,
          }),
          'utf8',
        ).toString('base64');
        if (metaHeader.length < 2048) {
          res.setHeader('X-Score-Meta', metaHeader);
        }
      }
      res.send(buffer);
      return;
    } catch (err) {
      errors.push(`${new URL(url).hostname}: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  res.status(404).json({
    error: `Реплей #${scoreId} не найден на серверах osudroid.moe. Можно загрузить файл .odr / .osr локально.`,
    scoreId,
    errors,
  });
});

// ================= osu!droid API v2 Proxy (https://new.osudroid.moe/api2/docs) =================

function formatApiMods(rawMods: unknown): string {
  if (typeof rawMods === 'string') return rawMods;
  if (Array.isArray(rawMods)) {
    return rawMods
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).acronym === 'string') {
          return String((item as Record<string, unknown>).acronym);
        }
        return '';
      })
      .filter(Boolean)
      .join('');
  }
  return '';
}

function normalizeOsuDroidScore(raw: Record<string, unknown>): {
  scoreId: string;
  uid: number;
  username: string;
  filename: string;
  hash: string;
  beatmapId?: number;
  score: number;
  combo: number;
  mark: string;
  mods: string;
  accuracy: number;
  pp?: number;
  perfect?: number;
  good?: number;
  bad?: number;
  miss?: number;
  date?: string | number;
  rank?: number;
  avatarUrl: string;
} | null {
  const rawId = raw.id ?? raw.ScoreId ?? raw.scoreId ?? raw.scoreid ?? '';
  const scoreId = String(rawId).trim();
  if (!/^\d{1,12}$/.test(scoreId)) return null;

  const uid = Number(raw.uid ?? raw.UserId ?? raw.userid ?? 0) || 0;
  let accuracy = Number(raw.accuracy ?? raw.MapAccuracy ?? 1);
  if (accuracy > 1.0001) accuracy = accuracy / 100;
  accuracy = Math.max(0, Math.min(1, Number.isFinite(accuracy) ? accuracy : 1));

  const beatmapUrl = typeof raw.beatmapUrl === 'string' ? raw.beatmapUrl : '';
  const urlBidMatch = beatmapUrl.match(/\/b\/(\d+)/);
  const beatmapId = Number(raw.beatmapId ?? raw.beatmap_id ?? urlBidMatch?.[1] ?? 0) || undefined;

  const safeOptNum = (v: unknown): number | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const artistTitle = [pickCleanStr(raw.artist, raw.Artist), pickCleanStr(raw.title, raw.Title)].filter(Boolean).join(' - ');
  const resolvedFilename =
    pickCleanStr(raw.filename, raw.Filename, raw.beatmapName, raw.beatmap, raw.mapName) ||
    artistTitle ||
    (beatmapId ? `Beatmap #${beatmapId}` : 'Без названия');
  const rawHash = pickCleanStr(raw.hash, raw.MapHash, raw.md5, raw.beatmapHash).toLowerCase();

  return {
    scoreId,
    uid,
    username: pickCleanStr(raw.username, raw.Username, raw.player) || 'Player',
    filename: resolvedFilename,
    hash: /^[a-f0-9]{32}$/.test(rawHash) ? rawHash : '',
    beatmapId,
    score: Math.max(0, finiteNum(raw.score ?? raw.MapScore ?? raw.MapTotalScore, 0)),
    combo: Math.max(0, Math.round(finiteNum(raw.combo ?? raw.MapCombo, 0))),
    mark: pickCleanStr(raw.mark, raw.MapRank) || 'C',
    mods: formatApiMods(raw.mods ?? raw.Mods),
    accuracy,
    pp: safeOptNum(raw.pp ?? raw.MapPP),
    perfect: safeOptNum(raw.perfect ?? raw.MapPerfect),
    good: safeOptNum(raw.good ?? raw.MapGood),
    bad: safeOptNum(raw.bad ?? raw.MapBad),
    miss: safeOptNum(raw.miss ?? raw.MapMiss),
    date: (raw.date ?? raw.PlayedDate) as string | number | undefined,
    rank: safeOptNum(raw.Rank ?? raw.rank),
    avatarUrl: uid > 0 ? `/api/osudroid/avatar/${uid}` : '/api/osudroid/avatar/0',
  };
}

app.get('/api/osudroid/avatar/:uid', async (req, res) => {
  const uid = req.params.uid.trim();
  if (!/^\d{1,12}$/.test(uid)) {
    res.status(400).end();
    return;
  }
  const cacheKey = `osudroid-avatar:${uid}`;
  const cached = assetCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(cached.data);
    return;
  }
  const urls =
    uid === '0'
      ? ['https://new.osudroid.moe/api2/frontend/avatar/default']
      : [
          `https://new.osudroid.moe/api2/frontend/avatar/userid/${uid}?size=128`,
          'https://new.osudroid.moe/api2/frontend/avatar/default',
        ];
  for (const url of urls) {
    try {
      const r = await safeFetch(url, { timeoutMs: 7_000 });
      if (!r.ok) continue;
      const buf = await readBoundedBuffer(r, 2 * 1024 * 1024);
      const ct = r.headers.get('content-type') || 'image/webp';
      setCache(cacheKey, buf, ct, 60 * 60 * 1000);
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(buf);
      return;
    } catch {
      continue;
    }
  }
  res.status(404).end();
});

app.get('/api/osudroid/activity', async (_req, res) => {
  const cacheKey = 'osudroid:activity';
  const cached = assetCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(cached.data);
    return;
  }
  try {
    const r = await safeFetch('https://new.osudroid.moe/api2/frontend/activity-feed', { timeoutMs: 8_000 });
    if (r.status === 429) {
      res.status(429).json({ error: 'Лимит запросов osu!droid API (20/мин). Подожди немного.' });
      return;
    }
    if (!r.ok) {
      res.status(r.status).json({ error: `osu!droid API HTTP ${r.status}` });
      return;
    }
    const raw = (await r.json()) as unknown;
    const arr = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
    const items = arr
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((x) => {
        const uid = Number(x.uid ?? 0) || 0;
        const beatmapUrl = typeof x.beatmapUrl === 'string' ? x.beatmapUrl : '';
        const bidMatch = beatmapUrl.match(/\/b\/(\d+)/);
        return {
          uid,
          username: String(x.username ?? 'Player'),
          filename: String(x.filename ?? ''),
          mark: String(x.mark ?? 'B'),
          mapRank: Number(x.mapRank ?? 0) || 0,
          beatmapId: bidMatch ? Number(bidMatch[1]) : undefined,
          avatarUrl: `/api/osudroid/avatar/${uid}`,
        };
      });
    const out = Buffer.from(JSON.stringify({ items }), 'utf8');
    setCache(cacheKey, out, 'application/json', 15_000);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(out);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Ошибка API osu!droid' });
  }
});

app.get('/api/osudroid/profile', async (req, res) => {
  const uid = String(req.query.uid ?? '').trim();
  const username = String(req.query.username ?? '').trim();

  if (uid && !/^\d{1,12}$/.test(uid)) {
    res.status(400).json({ error: 'Некорректный UID игрока.' });
    return;
  }
  if (!uid && (!username || !/^[a-zA-Z0-9_\-\s\[\].]{1,32}$/.test(username))) {
    res.status(400).json({ error: 'Укажи UID или никнейм игрока.' });
    return;
  }

  const cacheKey = `osudroid:profile:${uid || username.toLowerCase()}`;
  const cached = assetCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(cached.data);
    return;
  }

  const url = uid
    ? `https://new.osudroid.moe/api2/frontend/profile-uid/${uid}`
    : `https://new.osudroid.moe/api2/frontend/profile-username/${encodeURIComponent(username)}`;

  try {
    const r = await safeFetch(url, { timeoutMs: 10_000 });
    if (r.status === 404) {
      res.status(404).json({ error: 'Игрок не найден в osu!droid.' });
      return;
    }
    if (r.status === 429) {
      res.status(429).json({ error: 'Лимит запросов osu!droid API (20/мин). Подожди немного.' });
      return;
    }
    if (!r.ok) {
      res.status(r.status).json({ error: `osu!droid API HTTP ${r.status}` });
      return;
    }
    const raw = (await r.json()) as Record<string, unknown>;
    const resolvedUid = Number(raw.UserId ?? raw.uid ?? 0) || 0;
    const resolvedUsername = String(raw.Username ?? raw.username ?? username);
    const rawPlays = Array.isArray(raw.Top50Plays)
      ? raw.Top50Plays
      : Array.isArray(raw.RecentPlays)
        ? raw.RecentPlays
        : [];
    const topPlays = rawPlays
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        return normalizeOsuDroidScore({
          uid: resolvedUid,
          username: resolvedUsername,
          ...(item as Record<string, unknown>),
        });
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    let acc = Number(raw.OverallAccuracy ?? 0);
    if (acc > 1.0001) acc /= 100;

    const payload = {
      profile: {
        uid: resolvedUid,
        username: resolvedUsername,
        globalRank: Number(raw.GlobalRank ?? 0) || 0,
        countryRank: Number(raw.CountryRank ?? 0) || 0,
        region: String(raw.Region ?? ''),
        overallScore: Number(raw.OverallScore ?? 0) || 0,
        overallPp: Number(raw.OverallPP ?? 0) || 0,
        overallAccuracy: acc,
        playcount: Number(raw.OverallPlaycount ?? 0) || 0,
        avatarUrl: `/api/osudroid/avatar/${resolvedUid}`,
        topPlays,
      },
    };
    const out = Buffer.from(JSON.stringify(payload), 'utf8');
    setCache(cacheKey, out, 'application/json', 30_000);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(out);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Ошибка API osu!droid' });
  }
});

app.get('/api/osudroid/scores', async (req, res) => {
  const uid = String(req.query.uid ?? '').trim();
  const username = String(req.query.username ?? '').trim();
  const hash = String(req.query.hash ?? '').trim().toLowerCase();
  const order = String(req.query.order ?? 'date').trim().toLowerCase();

  if (uid && !/^\d{1,12}$/.test(uid)) {
    res.status(400).json({ error: 'Некорректный UID.' });
    return;
  }
  if (username && !/^[a-zA-Z0-9_\-\s\[\].]{1,32}$/.test(username)) {
    res.status(400).json({ error: 'Некорректный никнейм.' });
    return;
  }
  if (hash && !/^[a-f0-9]{32}$/.test(hash)) {
    res.status(400).json({ error: 'Некорректный MD5 карты.' });
    return;
  }
  const safeOrder = order === 'score' || order === 'pp' ? order : 'date';
  if (!uid && !username && !hash) {
    res.status(400).json({ error: 'Укажи uid, username или hash карты.' });
    return;
  }

  const params = new URLSearchParams({ order: safeOrder });
  if (uid) params.set('uid', uid);
  if (username) params.set('username', username);
  if (hash) params.set('hash', hash);

  const cacheKey = `osudroid:scores:${params.toString()}`;
  const cached = assetCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(cached.data);
    return;
  }

  try {
    const r = await safeFetch(`https://new.osudroid.moe/api2/frontend/score-search?${params.toString()}`, {
      timeoutMs: 10_000,
    });
    if (r.status === 429) {
      res.status(429).json({ error: 'Лимит запросов osu!droid API (20/мин). Подожди 20–30 сек.' });
      return;
    }
    if (!r.ok) {
      res.status(r.status).json({ error: `osu!droid API HTTP ${r.status}` });
      return;
    }
    const raw = (await r.json()) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    const scores = list
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map(normalizeOsuDroidScore)
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const out = Buffer.from(JSON.stringify({ scores }), 'utf8');
    setCache(cacheKey, out, 'application/json', 20_000);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(out);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Ошибка API osu!droid' });
  }
});

app.get('/api/osudroid/leaderboard', async (req, res) => {
  const hash = String(req.query.hash ?? '').trim().toLowerCase();
  const type = String(req.query.type ?? 'score').trim().toLowerCase() === 'pp' ? 'pp' : 'score';
  const uid = String(req.query.uid ?? '').trim();

  if (!/^[a-f0-9]{32}$/.test(hash)) {
    res.status(400).json({ error: 'Некорректный MD5-хеш карты.' });
    return;
  }
  if (uid && !/^\d{1,12}$/.test(uid)) {
    res.status(400).json({ error: 'Некорректный UID.' });
    return;
  }

  const params = new URLSearchParams({ hash, type });
  if (uid) params.set('uid', uid);

  const cacheKey = `osudroid:lb:${params.toString()}`;
  const cached = assetCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(cached.data);
    return;
  }

  try {
    const r = await safeFetch(`https://new.osudroid.moe/api2/game/leaderboard/?${params.toString()}`, {
      timeoutMs: 10_000,
    });
    if (r.status === 429) {
      res.status(429).json({ error: 'Лимит запросов osu!droid API (20/мин).' });
      return;
    }
    if (!r.ok) {
      res.status(r.status).json({ error: `osu!droid API HTTP ${r.status}` });
      return;
    }
    const raw = (await r.json()) as Record<string, unknown>;
    const top50 = Array.isArray(raw.Top50Plays) ? raw.Top50Plays : [];
    const scores = top50
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((item) => normalizeOsuDroidScore({ hash, ...item }))
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const out = Buffer.from(JSON.stringify({ hash, type, scores }), 'utf8');
    setCache(cacheKey, out, 'application/json', 25_000);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(out);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Ошибка API osu!droid' });
  }
});

// ================= Telegram / Discord Bot Automation Endpoint =================

const VALID_MODS = new Set([
  'AT', 'HD', 'HR', 'DT', 'NC', 'EZ', 'HT', 'FL', 'NF', 'PR', 'SD', 'PF',
  'RX', 'AP', 'SC', 'RE', 'DA', 'CS', 'MR', 'V2', 'FR', 'RN', 'MU', 'WU',
  'WD', 'SY', 'TC', 'AD', 'RV6', 'BR',
]);

const VALID_AD_STYLES = new Set([
  'Linear', 'Gravity', 'InOut1', 'InOut2',
  'Accelerate1', 'Accelerate2', 'Accelerate3',
  'Decelerate1', 'Decelerate2', 'Decelerate3',
  'BounceIn', 'BounceOut', 'BounceInOut',
]);

const VALID_AUTO_PLAY_STYLES = new Set(['linear', 'flower', 'circular', 'axis', 'momentum', 'pippi']);

type BotFileKind = 'replay' | 'map' | 'skin';

interface StagedBotFile {
  token: string;
  kind: BotFileKind;
  filename: string;
  data: Buffer;
  sizeBytes: number;
  createdAt: number;
  expiresAt: number;
}

interface BotJobRecord {
  jobId: string;
  workerToken: string;
  status: 'queued' | 'preparing' | 'rendering' | 'finalizing' | 'done' | 'error' | 'cancelled';
  progress: number;
  currentFrame: number;
  totalFrames: number;
  elapsedSec: number;
  etaSec: number;
  codecLabel: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  scoreId: string | null;
  replayToken: string | null;
  mapToken: string | null;
  skinToken: string | null;
  scoreMeta: ReturnType<typeof normalizeOsuDroidScore> | null;
  beatmapInfo: {
    setId: number;
    beatmapId?: number;
    title: string;
    artist: string;
    creator: string;
    matchedBy: string;
    downloadOszPath: string;
  } | null;
  replayInfo?: {
    playerName?: string;
    beatmapMd5?: string;
    mods?: string[];
  };
  config: Record<string, unknown>;
  resultBuffer?: Buffer;
  resultMime?: string;
  resultFilename?: string;
  resultSizeBytes?: number;
  error?: string;
}

const BOT_TTL_MS = 15 * 60 * 1000;
const MAX_BOT_STAGED_TOTAL_BYTES = Math.max(32, Number(process.env.BOT_MAX_STAGED_MB) || 120) * 1024 * 1024;
const MAX_BOT_RESULTS_TOTAL_BYTES = Math.max(64, Number(process.env.BOT_MAX_RESULTS_MB) || 180) * 1024 * 1024;
const MAX_BOT_SKIN_BYTES = 90 * 1024 * 1024;
const MAX_BOT_VIDEO_RESULT_BYTES = 160 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const botStagedFiles = new Map<string, StagedBotFile>();
const botJobs = new Map<string, BotJobRecord>();

function pruneBotStores(): void {
  const now = Date.now();
  let stagedBytes = 0;
  for (const [k, v] of botStagedFiles) {
    if (v.expiresAt <= now) {
      botStagedFiles.delete(k);
    } else {
      stagedBytes += v.sizeBytes;
    }
  }
  while (stagedBytes > MAX_BOT_STAGED_TOTAL_BYTES && botStagedFiles.size > 0) {
    const oldest = botStagedFiles.keys().next().value;
    if (!oldest) break;
    const item = botStagedFiles.get(oldest);
    botStagedFiles.delete(oldest);
    if (item) stagedBytes -= item.sizeBytes;
  }

  let resultBytes = 0;
  for (const [k, v] of botJobs) {
    if (v.expiresAt <= now) {
      botJobs.delete(k);
    } else if (v.resultBuffer) {
      resultBytes += v.resultBuffer.byteLength;
    }
  }
  while (resultBytes > MAX_BOT_RESULTS_TOTAL_BYTES && botJobs.size > 0) {
    let freed = false;
    for (const [k, v] of botJobs) {
      if (v.resultBuffer) {
        resultBytes -= v.resultBuffer.byteLength;
        v.resultBuffer = undefined;
        botJobs.delete(k);
        freed = true;
        break;
      }
    }
    if (!freed) break;
  }
}

function safeTimingEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function getBotApiToken(): string {
  return String(process.env.BOT_API_TOKEN ?? '').trim();
}

function checkBotAuth(req: express.Request): boolean {
  const configured = getBotApiToken();
  if (!configured) return true;
  const auth = String(req.headers.authorization ?? '');
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const xHeader = String(req.headers['x-bot-token'] ?? '').trim();
  const candidate = bearer || xHeader;
  if (!candidate) return false;
  return safeTimingEqual(candidate, configured);
}

function checkJobWorkerOrBotAuth(req: express.Request, job?: BotJobRecord): boolean {
  if (checkBotAuth(req)) return true;
  if (!job) return false;
  const wt = String(req.query.workerToken ?? req.headers['x-worker-token'] ?? '').trim();
  if (!wt) return false;
  return safeTimingEqual(wt, job.workerToken);
}

function checkAnyWorkerForFile(req: express.Request, token: string): boolean {
  if (checkBotAuth(req)) return true;
  const jobId = String(req.query.jobId ?? '').trim();
  const wt = String(req.query.workerToken ?? req.headers['x-worker-token'] ?? '').trim();
  if (!UUID_RE.test(jobId) || !wt) return false;
  const job = botJobs.get(jobId);
  if (!job || !safeTimingEqual(wt, job.workerToken)) return false;
  return job.replayToken === token || job.mapToken === token || job.skinToken === token;
}

function sanitizeUploadFilename(raw: string, fallback: string): string {
  const base = path.basename(String(raw || '').trim()).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  return base.slice(0, 120) || fallback;
}

function detectAndValidateBotFile(
  filename: string,
  buf: Buffer,
  requestedKind?: string,
): { ok: true; kind: BotFileKind; filename: string } | { ok: false; error: string } {
  const ext = path.extname(filename).toLowerCase();
  const isZip = buf.byteLength >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;
  const isEdr = buf.byteLength >= 3 && buf[0] === 0x45 && buf[1] === 0x44 && buf[2] === 0x52;
  const isJavaStream =
    buf.byteLength >= 4 && buf[0] === 0xac && buf[1] === 0xed && buf[2] === 0x00 && buf[3] === 0x05;
  const isGzip = buf.byteLength >= 4 && buf[0] === 0x1f && buf[1] === 0x8b;
  const isZlib =
    buf.byteLength >= 4 &&
    buf[0] === 0x78 &&
    (buf[1] === 0x01 || buf[1] === 0x5e || buf[1] === 0x9c || buf[1] === 0xda);

  let kind: BotFileKind | null = null;
  if (ext === '.odr' || ext === '.edr' || ext === '.osr' || requestedKind === 'replay') kind = 'replay';
  else if (ext === '.osz' || ext === '.osu' || requestedKind === 'map') kind = 'map';
  else if (ext === '.osk' || requestedKind === 'skin') kind = 'skin';
  else if (ext === '.zip') kind = requestedKind === 'skin' ? 'skin' : 'map';

  if (!kind) {
    return { ok: false, error: 'Поддерживаются только файлы .odr, .edr, .osr, .osz, .osu, .osk и .zip.' };
  }

  if (kind === 'replay') {
    if (buf.byteLength < 12 || buf.byteLength > MAX_REPLAY_BYTES) {
      return { ok: false, error: 'Некорректный размер файла реплея (до 12 МБ).' };
    }
    if ((ext === '.odr' || ext === '.edr') && !isZip && !isEdr && !isJavaStream && !isGzip && !isZlib) {
      return { ok: false, error: 'Файл .odr/.edr не имеет корректного заголовка ZIP/EDR/Java/zlib/gzip.' };
    }
    if (ext === '.osr' && buf[0] > 3) {
      return { ok: false, error: 'Некорректный заголовок .osr реплея.' };
    }
  } else if (kind === 'map') {
    if (ext === '.osu') {
      if (buf.byteLength < 32 || buf.byteLength > 8 * 1024 * 1024) {
        return { ok: false, error: 'Некорректный размер файла .osu.' };
      }
      const head = buf.subarray(0, Math.min(buf.byteLength, 16384)).toString('utf8');
      if (!head.includes('osu file format') && !head.includes('[HitObjects]')) {
        return { ok: false, error: 'Файл .osu не похож на корректную карту osu!.' };
      }
    } else {
      if (buf.byteLength < 64 || buf.byteLength > MAX_OSZ_BYTES || !isZip) {
        return { ok: false, error: 'Архив карты (.osz/.zip) повреждён или превышает 90 МБ.' };
      }
    }
  } else if (kind === 'skin') {
    if (buf.byteLength < 64 || buf.byteLength > MAX_BOT_SKIN_BYTES || !isZip) {
      return { ok: false, error: 'Архив скина (.osk/.zip) повреждён или превышает 90 МБ.' };
    }
  }

  return { ok: true, kind, filename };
}

function clampFinite(val: unknown, min: number, max: number): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  return Math.max(min, Math.min(max, val));
}

function sanitizeBotModSettings(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const cs = clampFinite(src.customSpeed, 0.4, 2.5);
  if (cs !== undefined) out.customSpeed = cs;
  if (src.daCS === null) out.daCS = null;
  else {
    const v = clampFinite(src.daCS, 0, 15);
    if (v !== undefined) out.daCS = v;
  }
  if (src.daAR === null) out.daAR = null;
  else {
    const v = clampFinite(src.daAR, 0, 12.5);
    if (v !== undefined) out.daAR = v;
  }
  if (src.daOD === null) out.daOD = null;
  else {
    const v = clampFinite(src.daOD, 0, 11);
    if (v !== undefined) out.daOD = v;
  }
  if (src.daHP === null) out.daHP = null;
  else {
    const v = clampFinite(src.daHP, 0, 11);
    if (v !== undefined) out.daHP = v;
  }
  if (src.mirrorMode === 'horizontal' || src.mirrorMode === 'vertical' || src.mirrorMode === 'both') {
    out.mirrorMode = src.mirrorMode;
  }
  if (typeof src.hdOnlyFadeApproach === 'boolean') out.hdOnlyFadeApproach = src.hdOnlyFadeApproach;
  const flDelay = clampFinite(src.flFollowDelay, 0, 1.2);
  if (flDelay !== undefined) out.flFollowDelay = flDelay;
  const flSize = clampFinite(src.flSizeMultiplier, 0.5, 2.0);
  if (flSize !== undefined) out.flSizeMultiplier = flSize;
  if (typeof src.flComboBasedSize === 'boolean') out.flComboBasedSize = src.flComboBasedSize;
  const adScale = clampFinite(src.adScale, 1.5, 10);
  if (adScale !== undefined) out.adScale = adScale;
  if (typeof src.adStyle === 'string' && VALID_AD_STYLES.has(src.adStyle)) out.adStyle = src.adStyle;
  const wuInit = clampFinite(src.wuInitialRate, 0.5, 2.0);
  if (wuInit !== undefined) out.wuInitialRate = wuInit;
  const wuFin = clampFinite(src.wuFinalRate, 0.5, 2.0);
  if (wuFin !== undefined) out.wuFinalRate = wuFin;
  const wdInit = clampFinite(src.wdInitialRate, 0.5, 2.0);
  if (wdInit !== undefined) out.wdInitialRate = wdInit;
  const wdFin = clampFinite(src.wdFinalRate, 0.5, 2.0);
  if (wdFin !== undefined) out.wdFinalRate = wdFin;
  if (typeof src.mutedInverse === 'boolean') out.mutedInverse = src.mutedInverse;
  const muCombo = clampFinite(src.mutedComboCount, 1, 1000);
  if (muCombo !== undefined) out.mutedComboCount = Math.round(muCombo);
  if (typeof src.mutedAffectsHitSounds === 'boolean') out.mutedAffectsHitSounds = src.mutedAffectsHitSounds;
  if (typeof src.randomSeed === 'number' && Number.isFinite(src.randomSeed)) {
    out.randomSeed = Math.trunc(src.randomSeed);
  }
  const rnSharp = clampFinite(src.randomAngleSharpness, 1, 10);
  if (rnSharp !== undefined) out.randomAngleSharpness = rnSharp;
  if (typeof src.showFirstApproachCircle === 'boolean') out.showFirstApproachCircle = src.showFirstApproachCircle;
  return Object.keys(out).length > 0 ? out : undefined;
}

function buildBotRenderSettings(body: Record<string, unknown>): Record<string, unknown> {
  const nested = body.renderConfig && typeof body.renderConfig === 'object' ? (body.renderConfig as Record<string, unknown>) : {};
  const src: Record<string, unknown> = { ...nested, ...body };
  const out: Record<string, unknown> = {};

  const preset = typeof src.preset === 'string' ? src.preset.toLowerCase() : '';
  if (preset === 'telegram' || preset === 'compact') {
    out.exportQualityPreset = 'compact';
    out.exportHeight = 720;
    out.exportWidth = 1280;
    out.exportFps = 60;
    out.exportBitrateMbps = 8;
    out.exportBitrateMode = 'variable';
    out.exportAudioBitrateKbps = 128;
    out.exportEncoderSpeed = 'fast';
  } else if (preset === 'balanced') {
    out.exportQualityPreset = 'balanced';
    out.exportHeight = 1080;
    out.exportWidth = 1920;
    out.exportFps = 60;
    out.exportBitrateMbps = 18;
    out.exportBitrateMode = 'variable';
    out.exportAudioBitrateKbps = 192;
  } else if (preset === 'high') {
    out.exportQualityPreset = 'high';
    out.exportHeight = 1080;
    out.exportWidth = 1920;
    out.exportFps = 60;
    out.exportBitrateMbps = 30;
    out.exportAudioBitrateKbps = 256;
  } else if (preset === 'ultra') {
    out.exportQualityPreset = 'ultra';
    out.exportHeight = 1440;
    out.exportWidth = 2560;
    out.exportFps = 120;
    out.exportBitrateMbps = 48;
    out.exportAudioBitrateKbps = 320;
  }

  const rawMods = Array.isArray(src.mods) ? src.mods : null;
  if (rawMods) {
    out.mods = rawMods
      .map((m) => String(m).trim().toUpperCase())
      .filter((m) => VALID_MODS.has(m));
  }
  const modSettings = sanitizeBotModSettings(src.modSettings);
  if (modSettings) out.modSettings = modSettings;

  const boolKeys = [
    'includeIntro', 'includeOutro', 'showPlayfieldBorder', 'showSliderEndCircles', 'showComboNumbers',
    'showHud', 'showKeyOverlay', 'showHitErrorBar', 'showUrCounter', 'showPpCounter', 'showHitCounters',
    'showSpeedCounters', 'showColorHitErrorMeter', 'showAimErrorMeter', 'showLinearProgress',
    'showLeaderboard', 'showStrainOverlay', 'showFollowPoints', 'showHitBursts', 'snakingSliders',
    'backgroundBlur', 'parallaxEnabled', 'trianglesEnabled', 'kiaiFlash', 'kiaiParticles',
    'hitCirclePulse', 'shaderEffects', 'cursorSquashStretch', 'cursorDirectionalBlur', 'cursorRipple',
    'automaticCursorSizing', 'useReplay', 'exportIncludeAudio',
  ] as const;
  for (const k of boolKeys) {
    if (typeof src[k] === 'boolean') out[k] = src[k];
  }

  const numericBounds: Array<[string, number, number]> = [
    ['backgroundDim', 0, 1],
    ['playfieldSize', 0.5, 1],
    ['playfieldVerticalPos', 0, 1],
    ['cursorSize', 0.5, 2.0],
    ['cursorTrailLength', 0, 40],
    ['parallaxStrength', 0, 1],
    ['triangleDensity', 0.25, 2.5],
    ['triangleScale', 0.4, 2.2],
    ['triangleSpeed', 0.3, 2.5],
    ['kiaiFlashBrightness', 0.02, 0.6],
    ['bloomIntensity', 0.04, 0.35],
    ['musicVolume', 0, 1],
    ['hitsoundVolume', 0, 1],
    ['playbackRate', 0.25, 2.5],
    ['exportBitrateMbps', 2, 60],
  ];
  for (const [k, min, max] of numericBounds) {
    const v = clampFinite(src[k], min, max);
    if (v !== undefined) out[k] = k === 'cursorTrailLength' || k === 'exportBitrateMbps' ? Math.round(v) : v;
  }

  if (typeof src.mandalaMirrors === 'number' && Number.isFinite(src.mandalaMirrors)) {
    const m = Math.max(0, Math.min(8, Math.round(src.mandalaMirrors)));
    out.mandalaMirrors = m === 1 ? 2 : m;
  }
  if (src.circleSizeMode === 'droid' || src.circleSizeMode === 'standard') out.circleSizeMode = src.circleSizeMode;
  if (src.spinnerStyle === 'modern' || src.spinnerStyle === 'classic') out.spinnerStyle = src.spinnerStyle;
  if (typeof src.autoPlayStyle === 'string' && VALID_AUTO_PLAY_STYLES.has(src.autoPlayStyle)) {
    out.autoPlayStyle = src.autoPlayStyle;
  }
  if (src.breakOverlayStyle === 'lazer' || src.breakOverlayStyle === 'classic') {
    out.breakOverlayStyle = src.breakOverlayStyle;
  }

  const allowedFps = new Set([24, 30, 48, 60, 90, 120, 144, 240]);
  if (typeof src.exportFps === 'number' && allowedFps.has(src.exportFps)) out.exportFps = src.exportFps;
  const allowedRes = new Set([480, 720, 1080, 1440, 2160]);
  if (typeof src.exportHeight === 'number' && allowedRes.has(src.exportHeight)) {
    out.exportHeight = src.exportHeight;
    out.exportWidth = Math.round((src.exportHeight * 16) / 9);
  }
  if (src.exportBitrateMode === 'variable' || src.exportBitrateMode === 'constant') {
    out.exportBitrateMode = src.exportBitrateMode;
  }
  if (
    src.exportKeyframeIntervalSec === 1 ||
    src.exportKeyframeIntervalSec === 2 ||
    src.exportKeyframeIntervalSec === 4
  ) {
    out.exportKeyframeIntervalSec = src.exportKeyframeIntervalSec;
  }
  if (
    src.exportAudioBitrateKbps === 128 ||
    src.exportAudioBitrateKbps === 192 ||
    src.exportAudioBitrateKbps === 256 ||
    src.exportAudioBitrateKbps === 320
  ) {
    out.exportAudioBitrateKbps = src.exportAudioBitrateKbps;
  }
  if (src.exportEncoderSpeed === 'fast' || src.exportEncoderSpeed === 'quality') {
    out.exportEncoderSpeed = src.exportEncoderSpeed;
  }
  if (src.exportAspect === '16:9' || src.exportAspect === '4:3' || src.exportAspect === '9:16') {
    out.exportAspect = src.exportAspect;
  }
  if (src.exportFormat === 'auto' || src.exportFormat === 'mp4' || src.exportFormat === 'webm') {
    out.exportFormat = src.exportFormat;
  }
  return out;
}

app.get('/api/bot/capabilities', (req, res) => {
  if (!checkBotAuth(req)) {
    res.status(401).json({ error: 'Требуется корректный BOT_API_TOKEN.' });
    return;
  }
  pruneBotStores();
  res.json({
    ok: true,
    authRequired: Boolean(getBotApiToken()),
    mods: Array.from(VALID_MODS),
    adStyles: Array.from(VALID_AD_STYLES),
    autoPlayStyles: Array.from(VALID_AUTO_PLAY_STYLES),
    presets: ['telegram', 'compact', 'balanced', 'high', 'ultra'],
    resolutions: [480, 720, 1080, 1440, 2160],
    fpsOptions: [24, 30, 48, 60, 90, 120, 144, 240],
    limits: {
      maxOszBytes: MAX_OSZ_BYTES,
      maxReplayBytes: MAX_REPLAY_BYTES,
      maxSkinBytes: MAX_BOT_SKIN_BYTES,
      maxVideoResultBytes: MAX_BOT_VIDEO_RESULT_BYTES,
      jobTtlSec: Math.round(BOT_TTL_MS / 1000),
    },
    activeJobs: botJobs.size,
    stagedFiles: botStagedFiles.size,
  });
});

app.get('/api/bot/resolve', async (req, res) => {
  if (!checkBotAuth(req)) {
    res.status(401).json({ error: 'Требуется корректный BOT_API_TOKEN.' });
    return;
  }
  const rawScoreId = String(req.query.scoreId ?? '').trim();
  const scoreId = rawScoreId ? parseScoreIdInput(rawScoreId) : null;
  let md5 = String(req.query.md5 ?? '').trim().toLowerCase();
  let beatmapId = String(req.query.beatmapId ?? '').trim();
  const setIdRaw = String(req.query.setId ?? '').trim();
  let query = String(req.query.q ?? req.query.query ?? '').trim().slice(0, 100);
  const player = String(req.query.player ?? '').trim().slice(0, 32);

  if (md5 && !/^[a-f0-9]{32}$/.test(md5)) {
    res.status(400).json({ error: 'Некорректный md5.' });
    return;
  }
  if (beatmapId && !/^\d{1,12}$/.test(beatmapId)) {
    res.status(400).json({ error: 'Некорректный beatmapId.' });
    return;
  }
  if (setIdRaw && !/^\d{1,12}$/.test(setIdRaw)) {
    res.status(400).json({ error: 'Некорректный setId.' });
    return;
  }

  let score: ReturnType<typeof normalizeOsuDroidScore> = null;
  if (scoreId) {
    try {
      const r = await safeFetch(`https://new.osudroid.moe/api2/frontend/score/${scoreId}`, { timeoutMs: 8_000 });
      if (r.ok) {
        const raw = (await r.json()) as Record<string, unknown>;
        score = normalizeOsuDroidScore({ id: scoreId, ...raw });
        if (score?.hash && !md5) md5 = score.hash;
        if (score?.beatmapId && !beatmapId) beatmapId = String(score.beatmapId);
        if (score?.filename && !query) query = score.filename.replace(/\[[^\]]+\]\s*$/, '').trim().slice(0, 100);
      }
    } catch {
      // ignore
    }
  }

  let playerProfile: Record<string, unknown> | null = null;
  if (player) {
    const isUid = /^\d{1,12}$/.test(player);
    const url = isUid
      ? `https://new.osudroid.moe/api2/frontend/profile-uid/${player}`
      : `https://new.osudroid.moe/api2/frontend/profile-username/${encodeURIComponent(player)}`;
    try {
      const r = await safeFetch(url, { timeoutMs: 9_000 });
      if (r.ok) {
        const raw = (await r.json()) as Record<string, unknown>;
        const resolvedUid = Number(raw.UserId ?? raw.uid ?? 0) || 0;
        const resolvedName = String(raw.Username ?? raw.username ?? player);
        const topRaw = Array.isArray(raw.Top50Plays) ? raw.Top50Plays : [];
        const recentRaw = Array.isArray(raw.RecentPlays) ? raw.RecentPlays : [];
        const mapScore = (arr: unknown[]) =>
          arr
            .map((item) =>
              item && typeof item === 'object'
                ? normalizeOsuDroidScore({ uid: resolvedUid, username: resolvedName, ...(item as Record<string, unknown>) })
                : null,
            )
            .filter((x): x is NonNullable<typeof x> => x !== null)
            .slice(0, 15);
        playerProfile = {
          uid: resolvedUid,
          username: resolvedName,
          globalRank: Number(raw.GlobalRank ?? 0) || 0,
          overallPp: Number(raw.OverallPP ?? 0) || 0,
          topPlays: mapScore(topRaw),
          recentPlays: mapScore(recentRaw),
        };
      }
    } catch {
      // ignore
    }
  }

  const lookup =
    md5 || beatmapId || setIdRaw || query
      ? await lookupBeatmapInternal({ md5, beatmapId, setIdRaw, query })
      : { errors: [] };

  let leaderboard: ReturnType<typeof normalizeOsuDroidScore>[] = [];
  const targetMd5 =
    md5 ||
    (lookup.result?.beatmapId
      ? lookup.result.beatmapset.beatmaps.find((b) => b.id === lookup.result?.beatmapId)?.checksum?.toLowerCase()
      : undefined) ||
    lookup.result?.beatmapset.beatmaps[lookup.result.beatmapset.beatmaps.length - 1]?.checksum?.toLowerCase() ||
    '';

  if (targetMd5 && /^[a-f0-9]{32}$/.test(targetMd5)) {
    try {
      const r = await safeFetch(
        `https://new.osudroid.moe/api2/game/leaderboard/?hash=${encodeURIComponent(targetMd5)}&type=pp`,
        { timeoutMs: 8_000 },
      );
      if (r.ok) {
        const raw = (await r.json()) as Record<string, unknown>;
        const top50 = Array.isArray(raw.Top50Plays) ? raw.Top50Plays : [];
        leaderboard = top50
          .map((item) =>
            item && typeof item === 'object'
              ? normalizeOsuDroidScore({ hash: targetMd5, ...(item as Record<string, unknown>) })
              : null,
          )
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .slice(0, 20);
      }
    } catch {
      // ignore
    }
  }

  res.json({
    ok: true,
    scoreId,
    score,
    player: playerProfile,
    beatmap: lookup.result
      ? {
          setId: lookup.result.beatmapset.id,
          beatmapId: lookup.result.beatmapId,
          matchedBy: lookup.result.matchedBy,
          title: lookup.result.beatmapset.title,
          artist: lookup.result.beatmapset.artist,
          creator: lookup.result.beatmapset.creator,
          beatmaps: lookup.result.beatmapset.beatmaps,
        }
      : null,
    leaderboardHash: targetMd5 || null,
    leaderboard,
  });
});

const botUploadRawParser = express.raw({ limit: '105mb', type: '*/*' });

app.post('/api/bot/upload', botUploadRawParser, (req, res) => {
  if (!checkBotAuth(req)) {
    res.status(401).json({ error: 'Требуется корректный BOT_API_TOKEN.' });
    return;
  }
  pruneBotStores();

  const ct = String(req.headers['content-type'] ?? '').toLowerCase();
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (rawBody.byteLength === 0) {
    res.status(400).json({ error: 'Пустое тело запроса при загрузке файла.' });
    return;
  }

  let fileBuf: Buffer = rawBody;
  let filename = sanitizeUploadFilename(
    String(req.headers['x-filename'] ?? req.query.filename ?? ''),
    'upload.bin',
  );
  let requestedKind = String(req.query.kind ?? req.headers['x-file-kind'] ?? '').trim().toLowerCase();

  if (ct.includes('application/json')) {
    try {
      const parsed = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
      if (typeof parsed.filename === 'string') {
        filename = sanitizeUploadFilename(parsed.filename, filename);
      }
      if (typeof parsed.kind === 'string') {
        requestedKind = parsed.kind.trim().toLowerCase();
      }
      if (typeof parsed.base64 !== 'string' || !parsed.base64) {
        res.status(400).json({ error: 'В JSON-загрузке требуется поле base64.' });
        return;
      }
      const cleanB64 = parsed.base64.includes(',') ? parsed.base64.split(',', 2)[1] : parsed.base64;
      fileBuf = Buffer.from(cleanB64, 'base64');
    } catch {
      res.status(400).json({ error: 'Некорректный JSON при загрузке файла.' });
      return;
    }
  }

  const check = detectAndValidateBotFile(filename, fileBuf, requestedKind);
  if (!check.ok) {
    res.status(400).json({ error: check.error });
    return;
  }

  const token = crypto.randomUUID();
  const now = Date.now();
  const item: StagedBotFile = {
    token,
    kind: check.kind,
    filename: check.filename,
    data: fileBuf,
    sizeBytes: fileBuf.byteLength,
    createdAt: now,
    expiresAt: now + BOT_TTL_MS,
  };
  botStagedFiles.set(token, item);
  pruneBotStores();

  res.json({
    ok: true,
    token,
    kind: item.kind,
    filename: item.filename,
    sizeBytes: item.sizeBytes,
    expiresAt: item.expiresAt,
  });
});

app.get('/api/bot/file/:token', (req, res) => {
  pruneBotStores();
  const token = String(req.params.token ?? '').trim();
  if (!UUID_RE.test(token)) {
    res.status(400).json({ error: 'Некорректный token файла.' });
    return;
  }
  if (!checkAnyWorkerForFile(req, token)) {
    res.status(401).json({ error: 'Нет доступа к файлу.' });
    return;
  }
  const item = botStagedFiles.get(token);
  if (!item) {
    res.status(404).json({ error: 'Файл не найден или срок хранения истёк.' });
    return;
  }
  item.expiresAt = Math.max(item.expiresAt, Date.now() + 5 * 60 * 1000);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(item.sizeBytes));
  res.setHeader('X-Filename', encodeURIComponent(item.filename));
  res.setHeader('X-File-Kind', item.kind);
  res.send(item.data);
});

app.post('/api/bot/prepare', async (req, res) => {
  if (!checkBotAuth(req)) {
    res.status(401).json({ error: 'Требуется корректный BOT_API_TOKEN.' });
    return;
  }
  pruneBotStores();

  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const rawScoreInput = String(body.scoreId ?? '').trim();
  const scoreId = rawScoreInput ? parseScoreIdInput(rawScoreInput) : null;
  if (rawScoreInput && !scoreId) {
    res.status(400).json({ error: 'Некорректный scoreId.' });
    return;
  }

  const replayToken = typeof body.replayToken === 'string' ? body.replayToken.trim() : '';
  const mapToken = typeof body.mapToken === 'string' ? body.mapToken.trim() : '';
  const skinToken = typeof body.skinToken === 'string' ? body.skinToken.trim() : '';

  if (replayToken && (!UUID_RE.test(replayToken) || botStagedFiles.get(replayToken)?.kind !== 'replay')) {
    res.status(400).json({ error: 'Некорректный или истекший replayToken.' });
    return;
  }
  if (mapToken && (!UUID_RE.test(mapToken) || botStagedFiles.get(mapToken)?.kind !== 'map')) {
    res.status(400).json({ error: 'Некорректный или истекший mapToken.' });
    return;
  }
  if (skinToken && (!UUID_RE.test(skinToken) || botStagedFiles.get(skinToken)?.kind !== 'skin')) {
    res.status(400).json({ error: 'Некорректный или истекший skinToken.' });
    return;
  }

  let md5 = typeof body.md5 === 'string' ? body.md5.trim().toLowerCase() : '';
  let setId = typeof body.setId === 'number' || typeof body.setId === 'string' ? String(body.setId).trim() : '';
  let beatmapId =
    typeof body.beatmapId === 'number' || typeof body.beatmapId === 'string' ? String(body.beatmapId).trim() : '';

  if (md5 && !/^[a-f0-9]{32}$/.test(md5)) {
    res.status(400).json({ error: 'Некорректный md5.' });
    return;
  }
  if (setId && !/^\d{1,12}$/.test(setId)) {
    res.status(400).json({ error: 'Некорректный setId.' });
    return;
  }
  if (beatmapId && !/^\d{1,12}$/.test(beatmapId)) {
    res.status(400).json({ error: 'Некорректный beatmapId.' });
    return;
  }

  let scoreMeta: ReturnType<typeof normalizeOsuDroidScore> = null;
  let query = typeof body.query === 'string' ? body.query.trim().slice(0, 100) : '';
  const version = typeof body.version === 'string' ? body.version.trim().slice(0, 80) : '';
  if (scoreId) {
    try {
      const r = await safeFetch(`https://new.osudroid.moe/api2/frontend/score/${scoreId}`, { timeoutMs: 8_000 });
      if (r.ok) {
        const raw = (await r.json()) as Record<string, unknown>;
        scoreMeta = normalizeOsuDroidScore({ id: scoreId, ...raw });
        if (scoreMeta?.hash && !md5) md5 = scoreMeta.hash;
        if (scoreMeta?.beatmapId && !beatmapId) beatmapId = String(scoreMeta.beatmapId);
        if (scoreMeta?.filename && !query) query = scoreMeta.filename.replace(/\[[^\]]+\]\s*$/, '').trim().slice(0, 100);
      }
    } catch {
      // Score metadata lookup optional; replay stream still resolves by scoreId
    }
  }

  const lookup =
    !mapToken && (md5 || beatmapId || setId || query)
      ? await lookupBeatmapInternal({ md5, beatmapId, setIdRaw: setId, query, version })
      : { errors: [] };

  const renderSettings = buildBotRenderSettings(body);
  const resolvedSetId = lookup.result?.beatmapset.id ?? (setId ? Number(setId) : undefined);
  const resolvedBeatmapId = lookup.result?.beatmapId ?? (beatmapId ? Number(beatmapId) : undefined);

  const jobId = crypto.randomUUID();
  const workerToken = crypto.randomBytes(24).toString('hex');
  const now = Date.now();

  const beatmapInfo = lookup.result
    ? {
        setId: lookup.result.beatmapset.id,
        beatmapId: lookup.result.beatmapId,
        title: lookup.result.beatmapset.title,
        artist: lookup.result.beatmapset.artist,
        creator: lookup.result.beatmapset.creator,
        matchedBy: lookup.result.matchedBy,
        downloadOszPath: `/api/maps/download/${lookup.result.beatmapset.id}`,
      }
    : null;

  const job: BotJobRecord = {
    jobId,
    workerToken,
    status: 'queued',
    progress: 0,
    currentFrame: 0,
    totalFrames: 0,
    elapsedSec: 0,
    etaSec: 0,
    codecLabel: '',
    createdAt: now,
    updatedAt: now,
    expiresAt: now + BOT_TTL_MS,
    scoreId,
    replayToken: replayToken || null,
    mapToken: mapToken || null,
    skinToken: skinToken || null,
    scoreMeta,
    beatmapInfo,
    config: {
      scoreId,
      setId: resolvedSetId,
      beatmapId: resolvedBeatmapId,
      md5: md5 || undefined,
      version: version || undefined,
      replayToken: replayToken || undefined,
      mapToken: mapToken || undefined,
      skinToken: skinToken || undefined,
      settings: renderSettings,
      uploadResult: body.uploadResult !== false,
    },
  };
  botJobs.set(jobId, job);

  const params = new URLSearchParams();
  params.set('jobId', jobId);
  params.set('workerToken', workerToken);
  params.set('autorun', '1');
  params.set('bot', '1');

  const host = req.get('host');
  const proto = req.protocol || 'http';
  const renderPath = `/?${params.toString()}`;
  const renderUrl = host ? `${proto}://${host}${renderPath}` : renderPath;

  res.json({
    ok: true,
    jobId,
    scoreId,
    score: scoreMeta,
    beatmap: beatmapInfo,
    replayDownloadPath: scoreId ? `/api/replays/fetch?scoreId=${scoreId}` : null,
    statusPath: `/api/bot/job/${jobId}`,
    videoPath: `/api/bot/job/${jobId}/video`,
    renderPath,
    renderUrl,
    expiresAt: job.expiresAt,
  });
});

app.get('/api/bot/job/:jobId', (req, res) => {
  pruneBotStores();
  const jobId = String(req.params.jobId ?? '').trim();
  if (!UUID_RE.test(jobId)) {
    res.status(400).json({ error: 'Некорректный jobId.' });
    return;
  }
  const job = botJobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'Задача рендера не найдена или истекла.' });
    return;
  }
  if (!checkJobWorkerOrBotAuth(req, job)) {
    res.status(401).json({ error: 'Нет доступа к задаче.' });
    return;
  }

  res.json({
    ok: true,
    jobId: job.jobId,
    status: job.status,
    progress: job.progress,
    currentFrame: job.currentFrame,
    totalFrames: job.totalFrames,
    elapsedSec: job.elapsedSec,
    etaSec: job.etaSec,
    codecLabel: job.codecLabel,
    score: job.scoreMeta,
    beatmap: job.beatmapInfo,
    replayInfo: job.replayInfo ?? null,
    config: job.config,
    resultAvailable: Boolean(job.resultBuffer),
    resultFilename: job.resultFilename ?? null,
    resultMime: job.resultMime ?? null,
    resultSizeBytes: job.resultSizeBytes ?? null,
    videoPath: job.resultBuffer ? `/api/bot/job/${job.jobId}/video` : null,
    error: job.error ?? null,
    updatedAt: job.updatedAt,
    expiresAt: job.expiresAt,
  });
});

app.post('/api/bot/job/:jobId/progress', (req, res) => {
  const jobId = String(req.params.jobId ?? '').trim();
  if (!UUID_RE.test(jobId)) {
    res.status(400).json({ error: 'Некорректный jobId.' });
    return;
  }
  const job = botJobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'Задача не найдена.' });
    return;
  }
  if (!checkJobWorkerOrBotAuth(req, job)) {
    res.status(401).json({ error: 'Нет доступа к обновлению задачи.' });
    return;
  }

  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const allowedStatuses = new Set(['queued', 'preparing', 'rendering', 'finalizing', 'done', 'error', 'cancelled']);
  if (typeof body.status === 'string' && allowedStatuses.has(body.status)) {
    job.status = body.status as BotJobRecord['status'];
  }
  const prog = clampFinite(body.progress, 0, 1);
  if (prog !== undefined) job.progress = prog;
  const curF = clampFinite(body.currentFrame, 0, 2_000_000);
  if (curF !== undefined) job.currentFrame = Math.round(curF);
  const totF = clampFinite(body.totalFrames, 0, 2_000_000);
  if (totF !== undefined) job.totalFrames = Math.round(totF);
  const el = clampFinite(body.elapsedSec, 0, 86400);
  if (el !== undefined) job.elapsedSec = el;
  const eta = clampFinite(body.etaSec, 0, 86400);
  if (eta !== undefined) job.etaSec = eta;
  if (typeof body.codecLabel === 'string') job.codecLabel = body.codecLabel.slice(0, 120);
  if (typeof body.error === 'string') job.error = body.error.slice(0, 500);
  if (body.replayInfo && typeof body.replayInfo === 'object') {
    const ri = body.replayInfo as Record<string, unknown>;
    job.replayInfo = {
      playerName: typeof ri.playerName === 'string' ? ri.playerName.slice(0, 64) : undefined,
      beatmapMd5: typeof ri.beatmapMd5 === 'string' ? ri.beatmapMd5.slice(0, 32) : undefined,
      mods: Array.isArray(ri.mods) ? ri.mods.map((m) => String(m).slice(0, 8)).slice(0, 16) : undefined,
    };
  }
  job.updatedAt = Date.now();
  job.expiresAt = Math.max(job.expiresAt, job.updatedAt + BOT_TTL_MS);

  res.json({ ok: true });
});

const botResultRawParser = express.raw({
  limit: '160mb',
  type: ['video/mp4', 'video/webm', 'application/octet-stream'],
});

app.post('/api/bot/job/:jobId/result', botResultRawParser, (req, res) => {
  const jobId = String(req.params.jobId ?? '').trim();
  if (!UUID_RE.test(jobId)) {
    res.status(400).json({ error: 'Некорректный jobId.' });
    return;
  }
  const job = botJobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'Задача не найдена.' });
    return;
  }
  if (!checkJobWorkerOrBotAuth(req, job)) {
    res.status(401).json({ error: 'Нет доступа к загрузке результата.' });
    return;
  }
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (buf.byteLength < 64 || buf.byteLength > MAX_BOT_VIDEO_RESULT_BYTES) {
    res.status(400).json({ error: 'Некорректный размер итогового видео.' });
    return;
  }

  const ct = String(req.headers['content-type'] ?? '').toLowerCase();
  const isMp4 = ct.includes('mp4') || (buf.byteLength >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp');
  const isWebm = ct.includes('webm') || (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3);
  if (!isMp4 && !isWebm) {
    res.status(400).json({ error: 'Ожидается MP4 или WebM видеофайл.' });
    return;
  }

  const mime = isMp4 ? 'video/mp4' : 'video/webm';
  const rawHeader = String(req.headers['x-filename'] ?? '');
  let rawName = rawHeader;
  try {
    rawName = decodeURIComponent(rawHeader);
  } catch {
    rawName = rawHeader;
  }
  const filename = sanitizeUploadFilename(rawName, `osudroid-${jobId.slice(0, 8)}.${isMp4 ? 'mp4' : 'webm'}`);

  job.resultBuffer = buf;
  job.resultMime = mime;
  job.resultFilename = filename;
  job.resultSizeBytes = buf.byteLength;
  job.status = 'done';
  job.progress = 1;
  job.etaSec = 0;
  job.updatedAt = Date.now();
  job.expiresAt = Math.max(job.expiresAt, job.updatedAt + BOT_TTL_MS);
  pruneBotStores();

  res.json({
    ok: true,
    jobId,
    videoPath: `/api/bot/job/${jobId}/video`,
    sizeBytes: buf.byteLength,
    filename,
  });
});

app.get('/api/bot/job/:jobId/video', (req, res) => {
  pruneBotStores();
  const jobId = String(req.params.jobId ?? '').trim();
  if (!UUID_RE.test(jobId)) {
    res.status(400).json({ error: 'Некорректный jobId.' });
    return;
  }
  const job = botJobs.get(jobId);
  if (!job || !job.resultBuffer) {
    res.status(404).json({ error: 'Готовое видео не найдено или ещё рендерится.' });
    return;
  }
  if (!checkJobWorkerOrBotAuth(req, job)) {
    res.status(401).json({ error: 'Нет доступа к видео.' });
    return;
  }

  res.setHeader('Content-Type', job.resultMime || 'video/mp4');
  res.setHeader('Content-Length', String(job.resultBuffer.byteLength));
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${(job.resultFilename || 'replay.mp4').replace(/"/g, '')}"`,
  );
  res.send(job.resultBuffer);
});

app.delete('/api/bot/job/:jobId', (req, res) => {
  const jobId = String(req.params.jobId ?? '').trim();
  if (!UUID_RE.test(jobId)) {
    res.status(400).json({ error: 'Некорректный jobId.' });
    return;
  }
  const job = botJobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'Задача не найдена.' });
    return;
  }
  if (!checkJobWorkerOrBotAuth(req, job)) {
    res.status(401).json({ error: 'Нет доступа.' });
    return;
  }
  if (job.replayToken) botStagedFiles.delete(job.replayToken);
  if (job.mapToken) botStagedFiles.delete(job.mapToken);
  if (job.skinToken) botStagedFiles.delete(job.skinToken);
  botJobs.delete(jobId);
  res.json({ ok: true });
});

app.get('/api/assets/osudroid/list', async (_req, res) => {
  if (cachedAssetManifest && cachedAssetManifest.expiresAt > Date.now()) {
    res.json({ branch: cachedAssetManifest.branch, files: cachedAssetManifest.files });
    return;
  }

  const branches = ['master', 'main'];
  for (const branch of branches) {
    try {
      const apiUrl = `https://api.github.com/repos/osudroid/osu-droid/git/trees/${branch}?recursive=1`;
      const response = await safeFetch(apiUrl, {
        timeoutMs: 12_000,
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!response.ok) continue;
      const payload = (await response.json()) as {
        tree?: Array<{ path?: string; type?: string }>;
      };
      const files = (payload.tree ?? [])
        .filter((item) => {
          if (item.type !== 'blob' || typeof item.path !== 'string') return false;
          return (
            item.path.startsWith('assets/') &&
            /\.(png|jpg|jpeg|webp|wav|mp3|ogg|json)$/i.test(item.path)
          );
        })
        .map((item) => item.path as string);

      cachedAssetManifest = {
        branch,
        files,
        expiresAt: Date.now() + 60 * 60 * 1000,
      };
      res.json({ branch, files });
      return;
    } catch {
      continue;
    }
  }

  res.json({
    branch: 'master',
    files: [],
    note: 'Не удалось получить список файлов GitHub API, используется прямой доступ к известным путям osudroid/osu-droid.',
  });
});

app.get('/api/assets/osudroid/file', async (req, res) => {
  const rawPath = String(req.query.path ?? '');
  const safePath = sanitizeAssetPath(rawPath);
  if (!safePath) {
    res.status(400).json({ error: 'Некорректный путь к ассету.' });
    return;
  }

  const cacheKey = `gh:${safePath}`;
  const cached = assetCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(cached.data);
    return;
  }

  const ext = path.extname(safePath).toLowerCase();
  const defaultMime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
  const branchCandidates = cachedAssetManifest?.branch
    ? [cachedAssetManifest.branch, cachedAssetManifest.branch === 'master' ? 'main' : 'master']
    : ['master', 'main'];

  const pathCandidates = safePath.startsWith('assets/')
    ? [safePath]
    : [`assets/gfx/${safePath}`, `assets/sfx/${safePath}`, `assets/${safePath}`, `app/src/main/assets/${safePath}`];

  for (const branch of branchCandidates) {
    for (const candidatePath of pathCandidates) {
      try {
        const encoded = candidatePath
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/');
        const url = `https://raw.githubusercontent.com/osudroid/osu-droid/${branch}/${encoded}`;
        const response = await safeFetch(url, { timeoutMs: 10_000 });
        if (!response.ok) continue;
        const buffer = await readBoundedBuffer(response, MAX_ASSET_BYTES);
        setCache(cacheKey, buffer, defaultMime, 60 * 60 * 1000);
        res.setHeader('Content-Type', defaultMime);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buffer);
        return;
      } catch {
        continue;
      }
    }
  }

  res.status(404).end();
});

async function start() {
  if (!IS_PROD) {
    // Provide a WebSocket-free /@vite/client shim when HMR is disabled so CSS
    // injection continues to work without failing WebSocket connection attempts.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`
const sheets = new Map();
export function updateStyle(id, content) {
  let style = sheets.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheets.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheets.get(id);
  if (style) {
    style.remove();
    sheets.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`osu!droid Replay Studio server listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
