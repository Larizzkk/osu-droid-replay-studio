import { unzipSync } from 'fflate';
import type { SkinAssets, SkinJsonConfig, StoredSkinMeta } from '../types/osu';

const DB_NAME = 'osudroid_replay_studio_skins';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_BLOBS = 'blobs';

const SKIN_IMAGE_KEYS = [
  'hitcircle',
  'hitcircleoverlay',
  'approachcircle',
  'cursor',
  'cursortrail',
  'cursormiddle',
  'sliderb0',
  'sliderfollowcircle',
  'reversearrow',
  'sliderscorepoint',
  'followpoint',
  'hit300',
  'hit100',
  'hit50',
  'hit0',
  'spinner-background',
  'spinner-circle',
  'spinner-approachcircle',
  'spinner-rpm',
  'spinner-clear',
  'default-0',
  'default-1',
  'default-2',
  'default-3',
  'default-4',
  'default-5',
  'default-6',
  'default-7',
  'default-8',
  'default-9',
];

const SKIN_SOUND_KEYS = [
  'normal-hitnormal',
  'normal-hitwhistle',
  'normal-hitfinish',
  'normal-hitclap',
  'soft-hitnormal',
  'soft-hitwhistle',
  'soft-hitfinish',
  'soft-hitclap',
  'drum-hitnormal',
  'drum-hitwhistle',
  'drum-hitfinish',
  'drum-hitclap',
  'normal-slidertick',
  'soft-slidertick',
  'drum-slidertick',
  'combobreak',
  'spinnerbonus',
];

function openSkinDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listStoredSkins(): Promise<StoredSkinMeta[]> {
  try {
    const db = await openSkinDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).getAll();
      req.onsuccess = () => {
        const list = (req.result as StoredSkinMeta[]) ?? [];
        list.sort((a, b) => b.createdAt - a.createdAt);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deleteStoredSkin(id: string): Promise<void> {
  const db = await openSkinDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_META).delete(id);
    tx.objectStore(STORE_BLOBS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function rgbArrayToHex(arr: unknown): string | undefined {
  if (!Array.isArray(arr) || arr.length < 3) return undefined;
  const r = Math.max(0, Math.min(255, Number(arr[0]) || 0));
  const g = Math.max(0, Math.min(255, Number(arr[1]) || 0));
  const b = Math.max(0, Math.min(255, Number(arr[2]) || 0));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function parseRgbString(str: string): string | undefined {
  const parts = str.split(',').map((n) => Number(n.trim()));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return undefined;
  return rgbArrayToHex(parts);
}

function parseSkinIni(text: string): SkinJsonConfig {
  const cfg: SkinJsonConfig = { comboColors: [] };
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let section = '';

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim();
      continue;
    }
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();

    if (section === 'General') {
      if (key === 'Name') cfg.name = val;
      if (key === 'Author') cfg.author = val;
      if (key === 'CursorRotate') cfg.cursorRotate = val === '1' || val.toLowerCase() === 'true';
      if (key === 'Version') cfg.version = Number(val) || 2;
    } else if (section === 'Colours') {
      if (/^Combo\d+$/i.test(key)) {
        const hex = parseRgbString(val);
        if (hex) cfg.comboColors?.push(hex);
      } else if (key === 'SliderBorder') {
        cfg.sliderBorderColor = parseRgbString(val);
      } else if (key === 'SliderTrackOverride') {
        cfg.sliderTrackOverride = parseRgbString(val);
      }
    } else if (section === 'Fonts') {
      if (key === 'HitCirclePrefix') cfg.hitCirclePrefix = val;
      if (key === 'HitCircleOverlap') cfg.hitCircleOverlap = Number(val) || 0;
      if (key === 'ScoreOverlap') cfg.scoreOverlap = Number(val) || 0;
    }
  }

  if (cfg.comboColors && cfg.comboColors.length === 0) delete cfg.comboColors;
  return cfg;
}

function parseSkinJson(text: string): SkinJsonConfig {
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const cfg: SkinJsonConfig = {};
    const comboSection = raw.ComboColor as Record<string, unknown> | undefined;
    if (comboSection && Array.isArray(comboSection.colors)) {
      const parsed = comboSection.colors
        .map((c) => (typeof c === 'string' && c.startsWith('#') ? c : undefined))
        .filter((c): c is string => Boolean(c));
      if (parsed.length > 0) cfg.comboColors = parsed;
    }
    const cursorSection = raw.Cursor as Record<string, unknown> | undefined;
    if (cursorSection) {
      if (typeof cursorSection.rotateCursor === 'boolean') cfg.cursorRotate = cursorSection.rotateCursor;
    }
    const sliderSection = raw.Slider as Record<string, unknown> | undefined;
    if (sliderSection) {
      if (typeof sliderSection.sliderBorderColor === 'string') {
        cfg.sliderBorderColor = sliderSection.sliderBorderColor;
      }
      if (typeof sliderSection.sliderBodyColor === 'string') {
        cfg.sliderTrackOverride = sliderSection.sliderBodyColor;
      }
    }
    const layout = raw.Fonts as Record<string, unknown> | undefined;
    if (layout && typeof layout.hitCirclePrefix === 'string') {
      cfg.hitCirclePrefix = layout.hitCirclePrefix;
    }
    return cfg;
  } catch {
    return {};
  }
}

async function decodeImage(bytes: Uint8Array, mime: string): Promise<ImageBitmap | HTMLImageElement | null> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  try {
    if (typeof createImageBitmap === 'function') {
      return await createImageBitmap(blob);
    }
  } catch {
    // Fallback to HTMLImageElement
  }
  return await new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export function createProceduralSkin(): SkinAssets {
  return {
    id: 'procedural',
    name: 'Векторный (Студия)',
    source: 'procedural',
    config: {
      name: 'Studio Vector',
      cursorRotate: false,
      comboColors: ['#E84A7F', '#56B6C2', '#E5C07B', '#7AA2F7'],
    },
    images: {},
    sounds: {},
    loadedImageCount: 0,
    loadedSoundCount: 0,
  };
}

/**
 * Loads official osu!droid textures and hitsounds via our cached server proxy
 * targeting https://github.com/osudroid/osu-droid.
 */
export async function loadOfficialOsuDroidSkin(
  onProgress?: (loaded: number, total: number) => void,
): Promise<SkinAssets> {
  const skin: SkinAssets = {
    id: 'osudroid-official',
    name: 'osu!droid Official',
    source: 'osudroid',
    config: {
      name: 'osu!droid Official',
      author: 'osudroid/osu-droid',
      cursorRotate: false,
    },
    images: {},
    sounds: {},
    loadedImageCount: 0,
    loadedSoundCount: 0,
  };

  let manifestFiles: string[] = [];
  try {
    const res = await fetch('/api/assets/osudroid/list');
    if (res.ok) {
      const data = (await res.json()) as { files?: string[] };
      manifestFiles = Array.isArray(data.files) ? data.files : [];
    }
  } catch {
    // Fallback to direct probing below
  }

  // Build map from lowercase basename (without ext) -> repo path
  const byBase = new Map<string, { path: string; ext: string }>();
  for (const fullPath of manifestFiles) {
    const file = fullPath.split('/').pop() ?? '';
    const dot = file.lastIndexOf('.');
    if (dot === -1) continue;
    const base = file.slice(0, dot).toLowerCase();
    const ext = file.slice(dot).toLowerCase();
    if (!byBase.has(base)) {
      byBase.set(base, { path: fullPath, ext });
    }
  }

  const tasks: Array<{ kind: 'img' | 'snd'; key: string; path: string; mime: string }> = [];
  for (const key of SKIN_IMAGE_KEYS) {
    const found = byBase.get(key.toLowerCase());
    if (found && (found.ext === '.png' || found.ext === '.jpg' || found.ext === '.webp')) {
      tasks.push({
        kind: 'img',
        key,
        path: found.path,
        mime: found.ext === '.png' ? 'image/png' : found.ext === '.webp' ? 'image/webp' : 'image/jpeg',
      });
    } else if (manifestFiles.length === 0) {
      tasks.push({
        kind: 'img',
        key,
        path: `assets/gfx/${key}.png`,
        mime: 'image/png',
      });
    }
  }

  for (const key of SKIN_SOUND_KEYS) {
    const found = byBase.get(key.toLowerCase());
    if (found && (found.ext === '.wav' || found.ext === '.ogg' || found.ext === '.mp3')) {
      tasks.push({
        kind: 'snd',
        key,
        path: found.path,
        mime: found.ext === '.wav' ? 'audio/wav' : found.ext === '.ogg' ? 'audio/ogg' : 'audio/mpeg',
      });
    } else if (manifestFiles.length === 0) {
      tasks.push({
        kind: 'snd',
        key,
        path: `assets/sfx/${key}.wav`,
        mime: 'audio/wav',
      });
    }
  }

  let completed = 0;
  const total = Math.max(1, tasks.length);
  const concurrency = 6;
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const task = tasks[cursor++];
      try {
        const res = await fetch(`/api/assets/osudroid/file?path=${encodeURIComponent(task.path)}`);
        if (!res.ok) continue;
        const ab = await res.arrayBuffer();
        if (ab.byteLength < 64) continue;
        if (task.kind === 'img') {
          const decoded = await decodeImage(new Uint8Array(ab), task.mime);
          if (decoded) {
            skin.images[task.key] = decoded;
            skin.loadedImageCount++;
          }
        } else {
          skin.sounds[task.key] = ab;
          skin.loadedSoundCount++;
        }
      } catch {
        // Ignore missing individual asset — procedural fallback covers it
      } finally {
        completed++;
        onProgress?.(completed, total);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return skin;
}

async function decodeSkinFromFiles(
  id: string,
  fallbackName: string,
  files: Record<string, Uint8Array>,
): Promise<SkinAssets> {
  const decoder = new TextDecoder('utf-8');
  let config: SkinJsonConfig = {};

  // Parse skin.json / skin.ini first
  for (const [rawKey, bytes] of Object.entries(files)) {
    const base = (rawKey.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase();
    if (base === 'skin.json') {
      config = { ...config, ...parseSkinJson(decoder.decode(bytes)) };
    } else if (base === 'skin.ini') {
      config = { ...parseSkinIni(decoder.decode(bytes)), ...config };
    }
  }

  const images: Record<string, ImageBitmap | HTMLImageElement> = {};
  const sounds: Record<string, ArrayBuffer> = {};

  const entries = Object.entries(files);
  for (const [rawKey, bytes] of entries) {
    if (bytes.byteLength < 32) continue;
    const baseFile = (rawKey.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase();
    const dot = baseFile.lastIndexOf('.');
    if (dot === -1) continue;
    let base = baseFile.slice(0, dot);
    const ext = baseFile.slice(dot);

    // Strip @2x retina suffix preferring 2x or standard
    const is2x = base.endsWith('@2x');
    if (is2x) base = base.slice(0, -3);

    if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp') {
      const interesting =
        SKIN_IMAGE_KEYS.includes(base) ||
        base.startsWith('default-') ||
        base.startsWith('hit300') ||
        base.startsWith('hit100') ||
        base.startsWith('hit50') ||
        base.startsWith('hit0');
      if (!interesting) continue;
      if (images[base] && !is2x) continue;
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      const decoded = await decodeImage(bytes, mime);
      if (decoded) images[base] = decoded;
    } else if (ext === '.wav' || ext === '.ogg' || ext === '.mp3') {
      if (!SKIN_SOUND_KEYS.includes(base)) continue;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      sounds[base] = copy.buffer;
    }
  }

  return {
    id,
    name: config.name || fallbackName,
    source: 'custom',
    config,
    images,
    sounds,
    loadedImageCount: Object.keys(images).length,
    loadedSoundCount: Object.keys(sounds).length,
  };
}

export async function importCustomSkinZip(file: File): Promise<SkinAssets> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const files = unzipSync(raw);
  const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const cleanName = file.name.replace(/\.(osk|zip)$/i, '').slice(0, 64) || 'Custom Skin';
  const skin = await decodeSkinFromFiles(id, cleanName, files);

  // Persist raw archive in IndexedDB for instant reload
  try {
    const db = await openSkinDb();
    const meta: StoredSkinMeta = {
      id,
      name: skin.name,
      source: 'custom',
      createdAt: Date.now(),
      fileCount: skin.loadedImageCount + skin.loadedSoundCount,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
      tx.objectStore(STORE_META).put(meta);
      tx.objectStore(STORE_BLOBS).put({ id, bytes: raw.buffer });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal if browser quota prevents saving
  }

  return skin;
}

export async function loadStoredSkin(id: string): Promise<SkinAssets | null> {
  try {
    const db = await openSkinDb();
    const meta = await new Promise<StoredSkinMeta | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(id);
      req.onsuccess = () => resolve(req.result as StoredSkinMeta | undefined);
      req.onerror = () => reject(req.error);
    });
    const record = await new Promise<{ id: string; bytes: ArrayBuffer } | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_BLOBS).get(id);
      req.onsuccess = () => resolve(req.result as { id: string; bytes: ArrayBuffer } | undefined);
      req.onerror = () => reject(req.error);
    });
    if (!meta || !record) return null;
    const files = unzipSync(new Uint8Array(record.bytes));
    return await decodeSkinFromFiles(id, meta.name, files);
  } catch {
    return null;
  }
}
