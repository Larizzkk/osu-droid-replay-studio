import express from 'express';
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

async function safeFetch(url: string, options?: { timeoutMs?: number; headers?: Record<string, string> }) {
  const parsed = assertAllowedUrl(url);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options?.timeoutMs ?? REQUEST_TIMEOUT_MS);
  try {
    return await fetch(parsed.toString(), {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'osu-droid-replay-studio/1.0',
        ...(options?.headers ?? {}),
      },
    });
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

function normalizeMirrorSet(raw: Record<string, unknown>, mirrorName: string): NormalizedBeatmapSet | null {
  const id = Number(raw.id ?? raw.SetID ?? raw.beatmapset_id ?? 0);
  if (!Number.isInteger(id) || id <= 0) return null;

  const rawMaps = Array.isArray(raw.beatmaps)
    ? raw.beatmaps
    : Array.isArray(raw.ChildrenBeatmaps)
      ? raw.ChildrenBeatmaps
      : [];

  const beatmaps: NormalizedBeatmapDiff[] = rawMaps
    .map((m: Record<string, unknown>) => ({
      id: Number(m.id ?? m.BeatmapID ?? 0),
      version: String(m.version ?? m.DiffName ?? 'Normal'),
      difficultyRating: Number(m.difficulty_rating ?? m.DifficultyRating ?? 0),
      ar: Number(m.ar ?? m.AR ?? 0),
      cs: Number(m.cs ?? m.CS ?? 0),
      od: Number(m.accuracy ?? m.od ?? m.OD ?? 0),
      hp: Number(m.drain ?? m.hp ?? m.HP ?? 0),
      bpm: Number(m.bpm ?? raw.bpm ?? 0),
      totalLength: Number(m.total_length ?? m.TotalLength ?? 0),
      mode: Number(m.mode_int ?? m.Mode ?? 0),
      checksum: typeof m.checksum === 'string' ? m.checksum : typeof m.FileMD5 === 'string' ? m.FileMD5 : undefined,
    }))
    .filter((m) => m.id > 0 && m.mode === 0)
    .sort((a, b) => a.difficultyRating - b.difficultyRating);

  const rawStatus = raw.status ?? raw.RankedStatus ?? 'unknown';
  let status = 'unknown';
  if (typeof rawStatus === 'string') {
    status = rawStatus.toLowerCase();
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
    status = map[rawStatus] ?? 'unknown';
  }

  return {
    id,
    title: String(raw.title ?? raw.Title ?? 'Unknown Title'),
    artist: String(raw.artist ?? raw.Artist ?? 'Unknown Artist'),
    creator: String(raw.creator ?? raw.Creator ?? 'Unknown Mapper'),
    status,
    bpm: Number(raw.bpm ?? beatmaps[0]?.bpm ?? 0),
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
app.use(express.json({ limit: '1mb' }));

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

async function fetchFullSet(setId: number, preferMirror: 'osudirect' | 'catboy'): Promise<NormalizedBeatmapSet | null> {
  const urls =
    preferMirror === 'catboy'
      ? [
          { mirror: 'catboy', url: `https://catboy.best/api/v2/s/${setId}` },
          { mirror: 'osudirect', url: `https://osu.direct/api/v2/s/${setId}` },
        ]
      : [
          { mirror: 'osudirect', url: `https://osu.direct/api/v2/s/${setId}` },
          { mirror: 'catboy', url: `https://catboy.best/api/v2/s/${setId}` },
        ];
  for (const u of urls) {
    try {
      const r = await safeFetch(u.url, { timeoutMs: 8_000 });
      if (!r.ok) continue;
      const json = (await r.json()) as Record<string, unknown>;
      const normalized = normalizeMirrorSet(json, u.mirror);
      if (normalized) return normalized;
    } catch {
      continue;
    }
  }
  return null;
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

  const errors: string[] = [];

  // 1. Exact MD5 lookup (osu.direct v2 + v1 index MD5 reliably; catboy is fallback)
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
        const obj = (await response.json()) as Record<string, unknown>;
        const setId = Number(
          obj.beatmapset_id ??
            obj.ParentSetID ??
            (obj.beatmapset as Record<string, unknown> | undefined)?.id ??
            0,
        );
        const foundDiffId = Number(obj.id ?? obj.BeatmapID ?? 0);
        if (setId > 0) {
          const fullSet = await fetchFullSet(setId, c.mirror);
          res.json({
            beatmapset: fullSet ?? {
              id: setId,
              title: String((obj.beatmapset as Record<string, unknown> | undefined)?.title ?? 'Beatmap'),
              artist: String((obj.beatmapset as Record<string, unknown> | undefined)?.artist ?? ''),
              creator: String((obj.beatmapset as Record<string, unknown> | undefined)?.creator ?? ''),
              status: 'unknown',
              bpm: Number(obj.bpm ?? 0),
              source: c.mirror,
              coverUrl: `/api/maps/cover/${setId}`,
              beatmaps: [],
            },
            beatmapId: foundDiffId || undefined,
            matchedBy: 'md5',
            source: c.mirror,
          });
          return;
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
        const setId = Number(
          obj.beatmapset_id ?? (obj.beatmapset as Record<string, unknown> | undefined)?.id ?? 0,
        );
        if (setId > 0) {
          const fullSet = await fetchFullSet(setId, c.mirror);
          if (fullSet) {
            res.json({
              beatmapset: fullSet,
              beatmapId: Number(beatmapId),
              matchedBy: 'beatmapId',
              source: c.mirror,
            });
            return;
          }
        }
      } catch (err) {
        errors.push(`${c.mirror} b: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
  }

  // 3. Direct BeatmapSetID extracted from osu!droid folder name (e.g. "1011011 Artist - Title")
  if (setIdRaw) {
    const parsedSetId = Number(setIdRaw);
    if (Number.isInteger(parsedSetId) && parsedSetId > 0) {
      const fullSet = await fetchFullSet(parsedSetId, 'osudirect');
      if (fullSet) {
        // Verify it resembles the query if provided to avoid random folder number collisions
        const score = query ? scoreSetCandidate(fullSet, query, version, creator, md5) : 50;
        if (!query || score >= 25) {
          const matchedDiff = version
            ? fullSet.beatmaps.find((b) => b.version.toLowerCase() === version.toLowerCase())
            : undefined;
          res.json({
            beatmapset: fullSet,
            beatmapId: matchedDiff?.id,
            matchedBy: 'setId',
            source: fullSet.source,
          });
          return;
        }
      }
    }
  }

  // 4. Smart text-search fallback across ALL statuses (ranked, loved, graveyard, pending)
  if (query) {
    const searchCandidates: Array<{ mirror: string; url: string }> = [
      {
        mirror: 'osudirect',
        url: `https://osu.direct/api/v2/search?mode=0&amount=12&q=${encodeURIComponent(query)}`,
      },
      {
        mirror: 'catboy',
        url: `https://catboy.best/api/v2/search?mode=0&limit=12&query=${encodeURIComponent(query)}`,
      },
    ];
    let bestSet: NormalizedBeatmapSet | null = null;
    let bestScore = -1;
    for (const c of searchCandidates) {
      try {
        const response = await safeFetch(c.url, { timeoutMs: 10_000 });
        if (!response.ok) {
          errors.push(`${c.mirror} search: HTTP ${response.status}`);
          continue;
        }
        const payload = (await response.json()) as unknown;
        const list = Array.isArray(payload) ? payload : [];
        for (const raw of list) {
          if (!raw || typeof raw !== 'object') continue;
          const set = normalizeMirrorSet(raw as Record<string, unknown>, c.mirror);
          if (!set) continue;
          const s = scoreSetCandidate(set, query, version, creator, md5);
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
    if (bestSet && bestScore >= 30) {
      const matchedDiff: NormalizedBeatmapDiff | undefined =
        (md5 ? bestSet.beatmaps.find((b) => b.checksum?.toLowerCase() === md5) : undefined) ??
        (version ? bestSet.beatmaps.find((b) => b.version.toLowerCase() === version.toLowerCase()) : undefined) ??
        (version ? bestSet.beatmaps.find((b) => b.version.toLowerCase().includes(version.toLowerCase())) : undefined);
      res.json({
        beatmapset: bestSet,
        beatmapId: matchedDiff ? matchedDiff.id : undefined,
        matchedBy: md5 && matchedDiff?.checksum?.toLowerCase() === md5 ? 'md5' : 'search',
        source: bestSet.source,
      });
      return;
    }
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
      // Basic ZIP signature check (PK\x03\x04)
      if (buffer.byteLength < 100 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
        errors.push(`${item.mirror}: invalid osz payload`);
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
