import { safeUnzipSync } from './zipUtils';
import { fetchOsuDroidFile, fetchOsuDroidManifest, fetchSkinWebsiteIndex, isBackendUp } from '../lib/backendless';
import { apiUrl, readJsonResponse } from '../lib/http';
import { queryOrdrCatalog, type OrdrCatalogSnapshot, type OrdrSkinEntry } from '../../shared/ordrCatalog';
import type {
  CustomOrdrSkinInfo,
  OsuDroidSkinCatalogItem,
  SkinAssets,
  SkinJsonConfig,
  SkinLibraryItem,
  StoredSkinMeta,
} from '../types/osu';

const DB_NAME = 'osudroid_replay_studio_skins';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_BLOBS = 'blobs';

export const SKIN_IMAGE_KEYS = [
  'hitcircle',
  'hitcircleoverlay',
  'approachcircle',
  'cursor',
  'cursortrail',
  'cursormiddle',
  'lighting',
  'sliderstartcircle',
  'sliderstartcircleoverlay',
  'sliderendcircle',
  'sliderendcircleoverlay',
  'sliderb',
  'sliderb-nd',
  'sliderb-spec',
  'sliderb0',
  'sliderb1',
  'sliderb2',
  'sliderb3',
  'sliderb4',
  'sliderb5',
  'sliderb6',
  'sliderb7',
  'sliderb8',
  'sliderb9',
  'sliderfollowcircle',
  'reversearrow',
  'sliderscorepoint',
  'sliderpoint10',
  'sliderpoint30',
  'sliderborder',
  'slidertrack',
  'followpoint',
  'flashlight_dim_layer',
  'flashlight_cursor',
  'hit300',
  'hit300g',
  'hit300k',
  'hit100',
  'hit100k',
  'hit50',
  'hit0',
  'score-0',
  'score-1',
  'score-2',
  'score-3',
  'score-4',
  'score-5',
  'score-6',
  'score-7',
  'score-8',
  'score-9',
  'score-comma',
  'score-dot',
  'score-d',
  'score-p',
  'score-percent',
  'score-x',
  'combo-0',
  'combo-1',
  'combo-2',
  'combo-3',
  'combo-4',
  'combo-5',
  'combo-6',
  'combo-7',
  'combo-8',
  'combo-9',
  'combo-x',
  'scorebar-bg',
  'scorebar-colour',
  'scorebar-ki',
  'scorebar-kidanger',
  'scorebar-kidanger2',
  'scorebar-marker',
  'spinner-background',
  'spinner-bottom',
  'spinner-top',
  'spinner-circle',
  'spinner-approachcircle',
  'spinner-middle',
  'spinner-middle2',
  'spinner-glow',
  'spinner-metre',
  'spinner-osu',
  'spinner-spin',
  'spinner-clear',
  'spinner-rpm',
  'ready',
  'count3',
  'count2',
  'count1',
  'go',
  'play-warningarrow',
  'play-skip',
  'play-unranked',
  'section-pass',
  'section-fail',
  'comboburst',
  'comboburst-0',
  'comboburst-1',
  'comboburst-2',
  'comboburst-3',
  'comboburst-4',
  'comboburst-5',
  'comboburst-6',
  'comboburst-7',
  'comboburst-8',
  'comboburst-9',
  'ranking-x-small',
  'ranking-xh-small',
  'ranking-s-small',
  'ranking-sh-small',
  'ranking-a-small',
  'ranking-b-small',
  'ranking-c-small',
  'ranking-d-small',
  'ranking-x',
  'ranking-xh',
  'ranking-s',
  'ranking-sh',
  'ranking-a',
  'ranking-b',
  'ranking-c',
  'ranking-d',
  'ranking-panel',
  'ranking-title',
  'ranking-perfect',
  'ranking-maxcombo',
  'ranking-accuracy',
  'ranking-back',
  'ranking-replay',
  'ranking-retry',
  'menu-button-background',
  'fail-background',
  'loading-background',
  'loading-title',
  'loading',
  'emptyavatar',
  'hitcircleselect',
  'star',
  'star2',
  'defaultapproachcircle',
  'selection-mod-hidden',
  'selection-mod-hardrock',
  'selection-mod-doubletime',
  'selection-mod-nightcore',
  'selection-mod-easy',
  'selection-mod-halftime',
  'selection-mod-flashlight',
  'selection-mod-nofail',
  'selection-mod-autoplay',
  'selection-mod-relax',
  'selection-mod-relax2',
  'selection-mod-scorev2',
  'selection-mod-precise',
  'selection-mod-speedup',
  'selection-mod-perfect',
  'selection-mod-suddendeath',
  'selection-mod-smallcircle',
  'selection-mod-reallyeasy',
  'selection-mod-difficultyadjust',
  'selection-mod-customspeed',
  'selection-mod-mirror',
  'selection-mod-freezeframe',
  'selection-mod-random',
  'selection-mod-muted',
  'selection-mod-windup',
  'selection-mod-winddown',
  'selection-mod-synesthesia',
  'selection-mod-traceable',
  'selection-mod-approachdifferent',
  'selection-mod-barrelroll',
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
  'comboburst',
  'spinnerbonus',
  'sectionpass',
  'sectionfail',
  'failsound',
  'applause',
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
  const r = Math.max(0, Math.min(255, Math.round(Number(arr[0]) || 0)));
  const g = Math.max(0, Math.min(255, Math.round(Number(arr[1]) || 0)));
  const b = Math.max(0, Math.min(255, Math.round(Number(arr[2]) || 0)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function parseRgbString(str: string): string | undefined {
  const parts = str.split(',').map((n) => Number(n.trim()));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return undefined;
  return rgbArrayToHex(parts);
}

function parseBool(val: string): boolean {
  const v = val.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function normalizeHexColor(val: unknown): string | undefined {
  if (Array.isArray(val)) return rgbArrayToHex(val);
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return trimmed;
  if (/^([0-9a-f]{6})$/i.test(trimmed)) return `#${trimmed}`;
  if (/^\d+\s*,\s*\d+\s*,\s*\d+/.test(trimmed)) return parseRgbString(trimmed);
  return undefined;
}

/**
 * Full osu! / osu!droid skin.ini parser matching GameScene.java & SkinIniReader behavior.
 */
export function parseSkinIni(text: string): SkinJsonConfig {
  const cfg: SkinJsonConfig = { hasSkinIni: true };
  const comboEntries: Array<{ num: number; hex: string }> = [];
  // Strip UTF-8 BOM if present
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = clean.split('\n');
  let section = '';

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith(';')) continue;
    // Strip inline // comments while preserving hex/paths
    const commentIdx = trimmed.indexOf('//');
    const line = (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
    if (!line) continue;

    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim().toLowerCase();
      continue;
    }

    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const keyLow = key.toLowerCase();
    const val = line.slice(idx + 1).trim();

    if (section === 'general') {
      if (keyLow === 'name') cfg.name = val;
      else if (keyLow === 'author') cfg.author = val;
      else if (keyLow === 'version') {
        cfg.version = val.toLowerCase() === 'latest' ? 2.7 : Number(val) || 2;
      } else if (keyLow === 'cursorrotate') cfg.cursorRotate = parseBool(val);
      else if (keyLow === 'rotatecursortrail') cfg.rotateCursorTrail = parseBool(val);
      else if (keyLow === 'cursorexpand') cfg.cursorExpand = parseBool(val);
      else if (keyLow === 'cursorcentre') cfg.cursorCentre = parseBool(val);
      else if (keyLow === 'sliderballtint' || keyLow === 'allowsliderballtint') {
        cfg.sliderBallTint = parseBool(val);
      } else if (keyLow === 'sliderballflip') cfg.sliderBallFlip = parseBool(val);
      else if (keyLow === 'animationframerate') {
        const fps = Number(val);
        if (Number.isFinite(fps) && fps > 0) cfg.animationFramerate = fps;
      }
    } else if (section === 'colours' || section === 'colors') {
      const comboMatch = /^combo(\d+)$/i.exec(key);
      if (comboMatch) {
        const hex = parseRgbString(val);
        if (hex) comboEntries.push({ num: Number(comboMatch[1]), hex });
      } else if (keyLow === 'sliderborder') {
        const hex = parseRgbString(val);
        if (hex) cfg.sliderBorderColor = hex;
      } else if (keyLow === 'slidertrackoverride') {
        const hex = parseRgbString(val);
        if (hex) {
          cfg.sliderTrackOverride = hex;
          cfg.sliderBodyColor = hex;
          cfg.sliderFollowComboColor = false;
        }
      } else if (keyLow === 'sliderball') {
        const hex = parseRgbString(val);
        if (hex) cfg.sliderBallColor = hex;
      }
    } else if (section === 'fonts') {
      if (keyLow === 'hitcircleprefix') cfg.hitCirclePrefix = val.replace(/\\/g, '/').toLowerCase();
      else if (keyLow === 'hitcircleoverlap') {
        const n = Number(val);
        if (Number.isFinite(n)) cfg.hitCircleOverlap = n;
      } else if (keyLow === 'scoreprefix') cfg.scorePrefix = val.replace(/\\/g, '/').toLowerCase();
      else if (keyLow === 'scoreoverlap') {
        const n = Number(val);
        if (Number.isFinite(n)) cfg.scoreOverlap = n;
      } else if (keyLow === 'comboprefix') cfg.comboPrefix = val.replace(/\\/g, '/').toLowerCase();
      else if (keyLow === 'combooverlap') {
        const n = Number(val);
        if (Number.isFinite(n)) cfg.comboOverlap = n;
      }
    }
  }

  if (comboEntries.length > 0) {
    comboEntries.sort((a, b) => a.num - b.num);
    cfg.comboColors = comboEntries.map((c) => c.hex);
  }
  return cfg;
}

/**
 * Full official osu!droid skin.json parser (osudroid/osu-droid SkinJsonReader).
 * Supports ComboColor, Slider, Cursor, Fonts, Utils, Layout, and Color sections.
 */
export function parseSkinJson(text: string): SkinJsonConfig {
  try {
    const clean = text.replace(/^\uFEFF/, '');
    const raw = JSON.parse(clean) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return {};

    const cfg: SkinJsonConfig = { hasSkinJson: true };

    // Top-level optional metadata
    if (typeof raw.name === 'string') cfg.name = raw.name;
    if (typeof raw.author === 'string') cfg.author = raw.author;

    // ComboColor
    const comboSection = (raw.ComboColor ?? raw.comboColor) as Record<string, unknown> | undefined;
    if (comboSection && typeof comboSection === 'object') {
      if (typeof comboSection.forceOverride === 'boolean') {
        cfg.forceOverrideComboColor = comboSection.forceOverride;
      }
      if (Array.isArray(comboSection.colors)) {
        const parsed = comboSection.colors
          .map((c) => normalizeHexColor(c))
          .filter((c): c is string => Boolean(c));
        if (parsed.length > 0) cfg.comboColors = parsed;
      }
    }

    // Slider (1-to-1 with osu!droid wiki specification)
    const sliderSection = (raw.Slider ?? raw.slider) as Record<string, unknown> | undefined;
    if (sliderSection && typeof sliderSection === 'object') {
      if (typeof sliderSection.sliderFollowComboColor === 'boolean') {
        cfg.sliderFollowComboColor = sliderSection.sliderFollowComboColor;
      }
      const borderHex = normalizeHexColor(sliderSection.sliderBorderColor);
      if (borderHex) cfg.sliderBorderColor = borderHex;
      const bodyHex = normalizeHexColor(sliderSection.sliderBodyColor);
      if (bodyHex) {
        cfg.sliderBodyColor = bodyHex;
        cfg.sliderTrackOverride = bodyHex;
      }
      if (typeof sliderSection.sliderBodyBaseAlpha === 'number' && Number.isFinite(sliderSection.sliderBodyBaseAlpha)) {
        cfg.sliderBodyBaseAlpha = Math.max(0, Math.min(1, sliderSection.sliderBodyBaseAlpha));
      }
      if (typeof sliderSection.sliderBodyWidth === 'number' && Number.isFinite(sliderSection.sliderBodyWidth)) {
        cfg.sliderBodyWidth = Math.max(10, Math.min(120, sliderSection.sliderBodyWidth));
      }
      if (typeof sliderSection.sliderBorderWidth === 'number' && Number.isFinite(sliderSection.sliderBorderWidth)) {
        cfg.sliderBorderWidth = Math.max(0, Math.min(30, sliderSection.sliderBorderWidth));
      }
      if (typeof sliderSection.sliderHintEnable === 'boolean') {
        cfg.sliderHintEnable = sliderSection.sliderHintEnable;
      }
      if (typeof sliderSection.sliderHintAlpha === 'number' && Number.isFinite(sliderSection.sliderHintAlpha)) {
        cfg.sliderHintAlpha = Math.max(0, Math.min(1, sliderSection.sliderHintAlpha));
      }
      if (typeof sliderSection.sliderHintWidth === 'number' && Number.isFinite(sliderSection.sliderHintWidth)) {
        cfg.sliderHintWidth = Math.max(0.5, Math.min(20, sliderSection.sliderHintWidth));
      }
      if (
        typeof sliderSection.sliderHintShowMinLength === 'number' &&
        Number.isFinite(sliderSection.sliderHintShowMinLength)
      ) {
        cfg.sliderHintShowMinLength = Math.max(0, sliderSection.sliderHintShowMinLength);
      }
      const hintHex = normalizeHexColor(sliderSection.sliderHintColor);
      if (hintHex) cfg.sliderHintColor = hintHex;
      if (typeof sliderSection.sliderBallFlip === 'boolean') {
        cfg.sliderBallFlip = sliderSection.sliderBallFlip;
      }
      if (typeof sliderSection.sliderBallTint === 'boolean') {
        cfg.sliderBallTint = sliderSection.sliderBallTint;
      }
      const ballHex = normalizeHexColor(sliderSection.sliderBallColor);
      if (ballHex) cfg.sliderBallColor = ballHex;
    }

    // Cursor
    const cursorSection = (raw.Cursor ?? raw.cursor) as Record<string, unknown> | undefined;
    if (cursorSection && typeof cursorSection === 'object') {
      if (typeof cursorSection.rotateCursor === 'boolean') cfg.cursorRotate = cursorSection.rotateCursor;
      if (typeof cursorSection.cursorRotate === 'boolean') cfg.cursorRotate = cursorSection.cursorRotate;
      if (typeof cursorSection.rotateCursorTrail === 'boolean') cfg.rotateCursorTrail = cursorSection.rotateCursorTrail;
      if (typeof cursorSection.cursorExpand === 'boolean') cfg.cursorExpand = cursorSection.cursorExpand;
      if (typeof cursorSection.cursorSize === 'number' && Number.isFinite(cursorSection.cursorSize)) {
        cfg.cursorSize = Math.max(0.4, Math.min(2.5, cursorSection.cursorSize));
      }
    }

    // Fonts
    const fontsSection = (raw.Fonts ?? raw.fonts) as Record<string, unknown> | undefined;
    if (fontsSection && typeof fontsSection === 'object') {
      if (typeof fontsSection.hitCirclePrefix === 'string') {
        cfg.hitCirclePrefix = fontsSection.hitCirclePrefix.replace(/\\/g, '/').toLowerCase();
      }
      if (typeof fontsSection.hitCircleOverlap === 'number') {
        cfg.hitCircleOverlap = fontsSection.hitCircleOverlap;
      }
      if (typeof fontsSection.scorePrefix === 'string') {
        cfg.scorePrefix = fontsSection.scorePrefix.replace(/\\/g, '/').toLowerCase();
      }
      if (typeof fontsSection.scoreOverlap === 'number') {
        cfg.scoreOverlap = fontsSection.scoreOverlap;
      }
      if (typeof fontsSection.comboPrefix === 'string') {
        cfg.comboPrefix = fontsSection.comboPrefix.replace(/\\/g, '/').toLowerCase();
      }
      if (typeof fontsSection.comboOverlap === 'number') {
        cfg.comboOverlap = fontsSection.comboOverlap;
      }
      if (typeof fontsSection.comboTextScale === 'number' && Number.isFinite(fontsSection.comboTextScale)) {
        cfg.comboTextScale = Math.max(0.3, Math.min(3, fontsSection.comboTextScale));
      }
    }

    // Utils
    const utilsSection = (raw.Utils ?? raw.utils) as Record<string, unknown> | undefined;
    if (utilsSection && typeof utilsSection === 'object') {
      if (typeof utilsSection.limitComboTextLength === 'boolean') {
        cfg.limitComboTextLength = utilsSection.limitComboTextLength;
      }
      if (typeof utilsSection.disableKiai === 'boolean') {
        cfg.disableKiai = utilsSection.disableKiai;
      }
      if (typeof utilsSection.comboTextScale === 'number' && Number.isFinite(utilsSection.comboTextScale)) {
        cfg.comboTextScale = Math.max(0.3, Math.min(3, utilsSection.comboTextScale));
      }
      if (typeof utilsSection.animationFramerate === 'number' && utilsSection.animationFramerate > 0) {
        cfg.animationFramerate = utilsSection.animationFramerate;
      }
    }

    // Color
    const colorSection = (raw.Color ?? raw.color) as Record<string, unknown> | undefined;
    if (colorSection && typeof colorSection === 'object') {
      cfg.menuItemDefaultColor = normalizeHexColor(colorSection.MenuItemDefaultColor);
      cfg.menuItemVersionsDefaultColor = normalizeHexColor(colorSection.MenuItemVersionsDefaultColor);
      cfg.menuItemSelectedTextColor = normalizeHexColor(colorSection.MenuItemSelectedTextColor);
      cfg.menuItemDefaultTextColor = normalizeHexColor(colorSection.MenuItemDefaultTextColor);
    }

    // HUD v2 (HUDSkinData.kt array)
    const rawHud = raw.HUD ?? raw.hud;
    if (Array.isArray(rawHud)) {
      const hudItems: NonNullable<SkinJsonConfig['hudLayout']> = [];
      for (const entry of rawHud) {
        if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).type === 'string') {
          const item = entry as Record<string, unknown>;
          const posObj =
            item.position && typeof item.position === 'object'
              ? (item.position as Record<string, unknown>)
              : undefined;
          const xVal =
            typeof item.x === 'number' && Number.isFinite(item.x)
              ? item.x
              : typeof posObj?.x === 'number' && Number.isFinite(posObj.x)
                ? posObj.x
                : 0;
          const yVal =
            typeof item.y === 'number' && Number.isFinite(item.y)
              ? item.y
              : typeof posObj?.y === 'number' && Number.isFinite(posObj.y)
                ? posObj.y
                : 0;
          const rawScale = typeof item.scale === 'number' && Number.isFinite(item.scale) ? item.scale : 1;
          const safeScale = rawScale > 0 ? Math.max(0.1, Math.min(4, rawScale)) : 1;
          hudItems.push({
            type: String(item.type).trim(),
            x: xVal,
            y: yVal,
            anchor: typeof item.anchor === 'string' && item.anchor.trim() ? item.anchor.trim() : 'Center',
            origin: typeof item.origin === 'string' && item.origin.trim() ? item.origin.trim() : 'Center',
            scale: safeScale,
          });
        }
      }
      if (hudItems.length > 0) cfg.hudLayout = hudItems;
    }

    // Layout
    const layoutSection = (raw.Layout ?? raw.layout) as Record<string, unknown> | undefined;
    if (layoutSection && typeof layoutSection === 'object') {
      const parsedLayout: NonNullable<SkinJsonConfig['layout']> = {};
      for (const [k, v] of Object.entries(layoutSection)) {
        if (v && typeof v === 'object') {
          const item = v as Record<string, unknown>;
          parsedLayout[k] = {
            w: typeof item.w === 'number' ? item.w : undefined,
            h: typeof item.h === 'number' ? item.h : undefined,
            x: typeof item.x === 'number' ? item.x : undefined,
            y: typeof item.y === 'number' ? item.y : undefined,
            scale: typeof item.scale === 'number' ? item.scale : undefined,
            scaleWhenHold: typeof item.scaleWhenHold === 'boolean' ? item.scaleWhenHold : undefined,
          };
        }
      }
      if (Object.keys(parsedLayout).length > 0) cfg.layout = parsedLayout;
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
    name: 'Vector (Studio)',
    source: 'procedural',
    config: {
      name: 'Studio Vector',
      cursorRotate: false,
      cursorExpand: true,
      comboColors: ['#F4A9C4', '#8FD3E8', '#F2D69B', '#B8B5F5'],
      sliderFollowComboColor: true,
      sliderBodyBaseAlpha: 0.72,
      sliderHintEnable: true,
      sliderHintAlpha: 0.28,
      sliderHintWidth: 2.5,
      sliderHintShowMinLength: 260,
    },
    images: {},
    sounds: {},
    loadedImageCount: 0,
    loadedSoundCount: 0,
  };
}

const CORE_PRIORITY_KEYS = new Set([
  'hitcircle',
  'hitcircleoverlay',
  'approachcircle',
  'sliderstartcircle',
  'sliderstartcircleoverlay',
  'sliderendcircle',
  'sliderendcircleoverlay',
  'cursor',
  'cursortrail',
  'sliderb0',
  'sliderfollowcircle',
  'reversearrow',
  'sliderscorepoint',
  'followpoint',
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
  'hit300',
  'hit100',
  'hit50',
  'hit0',
  'lighting',
  'scorebar-bg',
  'scorebar-colour',
  'scorebar-ki',
  'scorebar-kidanger',
  'scorebar-kidanger2',
  'scorebar-marker',
  'score-0',
  'score-1',
  'score-2',
  'score-3',
  'score-4',
  'score-5',
  'score-6',
  'score-7',
  'score-8',
  'score-9',
  'score-comma',
  'score-dot',
  'score-d',
  'score-p',
  'score-percent',
  'score-x',
  'menu-button-background',
]);

/**
 * Loads official osu!droid textures, skin.json/skin.ini and hitsounds via the
 * server proxy, or straight from osudroid/osu-droid when no server is present.
 * Supports real AbortSignal cancellation.
 */
export async function loadOfficialOsuDroidSkin(
  onProgress?: (loaded: number, total: number, currentKey?: string) => void,
  onPartialUpdate?: (skin: SkinAssets) => void,
  signal?: AbortSignal,
): Promise<SkinAssets> {
  const skin: SkinAssets = {
    id: 'osudroid-official',
    name: 'osu!droid Official',
    source: 'osudroid',
    config: {
      name: 'osu!droid Official',
      author: 'osudroid/osu-droid',
      cursorRotate: false,
      cursorExpand: true,
      comboColors: ['#F4A9C4', '#8FD3E8', '#F2D69B', '#B8B5F5'],
      sliderFollowComboColor: true,
      sliderBodyBaseAlpha: 0.72,
      sliderHintEnable: true,
      sliderHintAlpha: 0.25,
      sliderHintWidth: 2.5,
      sliderHintShowMinLength: 300,
    },
    images: {},
    sounds: {},
    loadedImageCount: 0,
    loadedSoundCount: 0,
  };

  let manifestFiles: string[] = [];
  let assetBranch = 'master';
  try {
    const manifest = await fetchOsuDroidManifest(signal);
    manifestFiles = manifest.files;
    assetBranch = manifest.branch;
  } catch (err) {
    if (signal?.aborted) throw err;
  }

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
    // Check for official skin.json / skin.ini in assets
    if (file.toLowerCase() === 'skin.json' || file.toLowerCase() === 'skin.ini') {
      try {
        const cfgRes = await fetchOsuDroidFile(fullPath, assetBranch, signal);
        if (cfgRes.ok) {
          const text = await cfgRes.text();
          const parsed = file.toLowerCase() === 'skin.json' ? parseSkinJson(text) : parseSkinIni(text);
          skin.config = { ...skin.config, ...parsed };
        }
      } catch {
        // Ignore config fetch failure
      }
    }
  }

  const tasks: Array<{ kind: 'img' | 'snd'; key: string; path: string; mime: string; priority: number }> = [];
  for (const key of SKIN_IMAGE_KEYS) {
    const priority = CORE_PRIORITY_KEYS.has(key) ? 0 : 1;
    const found = byBase.get(key.toLowerCase());
    if (found && (found.ext === '.png' || found.ext === '.jpg' || found.ext === '.webp')) {
      tasks.push({
        kind: 'img',
        key,
        path: found.path,
        mime: found.ext === '.png' ? 'image/png' : found.ext === '.webp' ? 'image/webp' : 'image/jpeg',
        priority,
      });
    } else if (manifestFiles.length === 0) {
      tasks.push({
        kind: 'img',
        key,
        path: key.startsWith('flashlight_') ? `assets/${key}.png` : `assets/gfx/${key}.png`,
        mime: 'image/png',
        priority,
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
        priority: 2,
      });
    } else if (manifestFiles.length === 0) {
      tasks.push({
        kind: 'snd',
        key,
        path: `assets/sfx/${key}.ogg`,
        mime: 'audio/ogg',
        priority: 2,
      });
    }
  }

  tasks.sort((a, b) => a.priority - b.priority);

  let completed = 0;
  let lastNotifyAt = 0;
  const total = Math.max(1, tasks.length);
  const concurrency = 10;
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      if (signal?.aborted) return;
      const task = tasks[cursor++];
      try {
        const res = await fetchOsuDroidFile(task.path, assetBranch, signal);
        if (!res.ok) continue;
        const ab = await res.arrayBuffer();
        if (ab.byteLength < 64) continue;
        if (task.kind === 'img') {
          const decoded = await decodeImage(new Uint8Array(ab), task.mime);
          if (decoded) {
            skin.images[task.key] = decoded;
            skin.loadedImageCount++;
            const now = performance.now();
            if (onPartialUpdate && !signal?.aborted && (skin.loadedImageCount <= 6 || now - lastNotifyAt > 120)) {
              lastNotifyAt = now;
              onPartialUpdate({ ...skin, images: { ...skin.images }, sounds: { ...skin.sounds } });
            }
          }
        } else {
          skin.sounds[task.key] = ab;
          skin.loadedSoundCount++;
        }
      } catch {
        if (signal?.aborted) return;
      } finally {
        completed++;
        onProgress?.(completed, total, task.key);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return skin;
}

function normalizeArchivePath(rawPath: string): string | null {
  const norm = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return null;
  const parts = norm.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  if (parts[0].toLowerCase() === '__macosx') return null;
  for (const seg of parts) {
    if (seg.startsWith('._') || seg === '.DS_Store') return null;
  }
  return parts.join('/');
}

function stripArchiveRootFolder(entries: Array<{ path: string; bytes: Uint8Array }>): Array<{ path: string; bytes: Uint8Array }> {
  if (entries.length === 0) return entries;
  // 1. If every file lives inside a single top-level directory, strip that wrapper directory.
  const firstSegs = new Set<string>();
  let allNested = true;
  for (const e of entries) {
    const slash = e.path.indexOf('/');
    if (slash <= 0) {
      allNested = false;
      break;
    }
    firstSegs.add(e.path.slice(0, slash).toLowerCase());
  }
  if (allNested && firstSegs.size === 1) {
    return entries.map((e) => {
      const slash = e.path.indexOf('/');
      return { path: e.path.slice(slash + 1), bytes: e.bytes };
    });
  }

  // 2. If there is no root skin.ini/skin.json, find the shallowest folder containing skin.ini/skin.json.
  const hasRootCfg = entries.some((e) => {
    const low = e.path.toLowerCase();
    return low === 'skin.ini' || low === 'skin.json';
  });
  if (!hasRootCfg) {
    let bestDir = '';
    let bestDepth = Infinity;
    for (const e of entries) {
      const low = e.path.toLowerCase();
      if (low.endsWith('/skin.ini') || low.endsWith('/skin.json')) {
        const dir = e.path.slice(0, e.path.lastIndexOf('/'));
        const depth = dir.split('/').length;
        if (depth < bestDepth) {
          bestDepth = depth;
          bestDir = dir;
        }
      }
    }
    if (bestDir) {
      const prefixLow = `${bestDir.toLowerCase()}/`;
      const trimmed: Array<{ path: string; bytes: Uint8Array }> = [];
      for (const e of entries) {
        if (e.path.toLowerCase().startsWith(prefixLow)) {
          trimmed.push({ path: e.path.slice(prefixLow.length), bytes: e.bytes });
        }
      }
      if (trimmed.length > 0) return trimmed;
    }
  }

  return entries;
}

function matchFontPrefixKey(
  relNoExt: string,
  baseNoExt: string,
  isRoot: boolean,
  prefix: string | undefined,
  targetPrefix: string,
): { key: string; exact: boolean } | null {
  if (!prefix) return null;
  const norm = prefix.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase().trim();
  if (!norm) return null;
  const hasSlash = norm.includes('/');
  const baseName = norm.split('/').pop() ?? norm;
  if (!baseName) return null;

  const checkMatch = (candidate: string, pref: string): string | null => {
    if (!candidate.startsWith(`${pref}-`)) return null;
    const suffix = candidate.slice(pref.length + 1);
    if (
      /^[0-9]$/.test(suffix) ||
      suffix === 'comma' ||
      suffix === 'dot' ||
      suffix === 'percent' ||
      suffix === 'x' ||
      suffix === 'd' ||
      suffix === 'p'
    ) {
      return `${targetPrefix}-${suffix}`;
    }
    return null;
  };

  if (hasSlash) {
    const exactKey = checkMatch(relNoExt, norm);
    if (exactKey) return { key: exactKey, exact: true };
    const flatKey = checkMatch(baseNoExt, baseName);
    if (flatKey) return { key: flatKey, exact: false };
    return null;
  }

  if (isRoot) {
    const exactKey = checkMatch(baseNoExt, baseName);
    if (exactKey) return { key: exactKey, exact: true };
  } else {
    const fallbackKey = checkMatch(baseNoExt, baseName);
    if (fallbackKey) return { key: fallbackKey, exact: false };
  }
  return null;
}

async function decodeSkinFromFiles(
  id: string,
  fallbackName: string,
  files: Record<string, Uint8Array>,
  onProgress?: (loaded: number, total: number) => void,
  source: 'custom' | 'ordr' = 'custom',
): Promise<SkinAssets> {
  const decoder = new TextDecoder('utf-8');
  const rawEntries: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const [rawKey, bytes] of Object.entries(files)) {
    const cleanPath = normalizeArchivePath(rawKey);
    if (!cleanPath) continue;
    rawEntries.push({ path: cleanPath, bytes });
  }
  const entries = stripArchiveRootFolder(rawEntries);

  let iniConfig: SkinJsonConfig = {};
  let jsonConfig: SkinJsonConfig = {};
  let iniDepth = Infinity;
  let jsonDepth = Infinity;

  // Parse skin.ini first, then overlay osu!droid skin.json on top (preferring shallowest/root config)
  for (const { path: relPath, bytes } of entries) {
    const low = relPath.toLowerCase();
    const base = low.split('/').pop() ?? '';
    const depth = low.split('/').length;
    if (base === 'skin.ini' && depth < iniDepth) {
      iniDepth = depth;
      iniConfig = parseSkinIni(decoder.decode(bytes));
    } else if (base === 'skin.json' && depth < jsonDepth) {
      jsonDepth = depth;
      jsonConfig = parseSkinJson(decoder.decode(bytes));
    }
  }

  const config: SkinJsonConfig = { ...iniConfig };
  for (const [k, v] of Object.entries(jsonConfig)) {
    if (v !== undefined) {
      (config as Record<string, unknown>)[k] = v;
    }
  }
  if (iniConfig.hasSkinIni) config.hasSkinIni = true;
  if (jsonConfig.hasSkinJson) config.hasSkinJson = true;
  config.name = jsonConfig.name || iniConfig.name;
  config.author = jsonConfig.author || iniConfig.author;
  config.comboColors = jsonConfig.comboColors?.length ? jsonConfig.comboColors : iniConfig.comboColors;

  const images: Record<string, ImageBitmap | HTMLImageElement> = {};
  const imageScales: Record<string, 1 | 2> = {};
  const imageRanks = new Map<string, number>();
  const sounds: Record<string, ArrayBuffer> = {};
  const soundRanks = new Map<string, number>();

  const total = Math.max(1, entries.length);
  let processed = 0;
  const knownImageSet = new Set(SKIN_IMAGE_KEYS);
  const knownSoundSet = new Set(SKIN_SOUND_KEYS);

  const isStandardKey = (key: string): boolean =>
    knownImageSet.has(key) ||
    /^sliderb\d+$/.test(key) ||
    /^sliderfollowcircle(-\d+|\d+)?$/.test(key) ||
    /^followpoint(-\d+|\d+)?$/.test(key) ||
    key.startsWith('default-') ||
    key.startsWith('score-') ||
    key.startsWith('combo-') ||
    key.startsWith('comboburst') ||
    key.startsWith('hit300') ||
    key.startsWith('hit100') ||
    key.startsWith('hit50') ||
    key.startsWith('hit0') ||
    key.startsWith('ranking-') ||
    key.startsWith('selection-mod-') ||
    key === 'menu-button-background' ||
    key === 'star' ||
    key === 'star2' ||
    key === 'emptyavatar' ||
    key === 'hitcircleselect';

  for (const { path: relPath, bytes } of entries) {
    processed++;
    if (processed % 8 === 0 || processed === total) {
      onProgress?.(processed, total);
    }
    if (bytes.byteLength < 32) continue;

    const relLower = relPath.toLowerCase();
    const dot = relLower.lastIndexOf('.');
    if (dot === -1) continue;
    let relNoExt = relLower.slice(0, dot);
    const ext = relLower.slice(dot);

    const is2x = relNoExt.endsWith('@2x');
    if (is2x) relNoExt = relNoExt.slice(0, -3);

    const slash = relNoExt.lastIndexOf('/');
    const isRoot = slash === -1;
    const dirLower = isRoot ? '' : relNoExt.slice(0, slash);
    const base = isRoot ? relNoExt : relNoExt.slice(slash + 1);
    const isAssetsSubdir =
      dirLower === 'assets' ||
      dirLower === 'assets/gfx' ||
      dirLower === 'assets/sfx' ||
      dirLower === 'gfx' ||
      dirLower === 'sfx';

    if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp') {
      const targets: Array<{ key: string; rank: number }> = [];
      const resRank = is2x ? 2 : 1;

      const mDefault = matchFontPrefixKey(relNoExt, base, isRoot, config.hitCirclePrefix, 'default');
      if (mDefault) targets.push({ key: mDefault.key, rank: (mDefault.exact ? 100 : 20) + resRank });

      const mScore = matchFontPrefixKey(relNoExt, base, isRoot, config.scorePrefix, 'score');
      if (mScore) targets.push({ key: mScore.key, rank: (mScore.exact ? 100 : 20) + resRank });

      const mCombo = matchFontPrefixKey(relNoExt, base, isRoot, config.comboPrefix, 'combo');
      if (mCombo) targets.push({ key: mCombo.key, rank: (mCombo.exact ? 100 : 20) + resRank });

      // Standard skin textures live in skin root (or osu!droid assets/gfx). Ignore Extras/Alt/Old subfolders.
      if ((isRoot || isAssetsSubdir) && isStandardKey(base)) {
        const baseRank = (isRoot ? 50 : 30) + resRank;
        if (!targets.some((t) => t.key === base && t.rank >= baseRank)) {
          targets.push({ key: base, rank: baseRank });
        }
      }

      if (targets.length === 0) continue;
      // Skip decode if every target already has a strictly higher-ranked image
      const needed = targets.filter((t) => t.rank > (imageRanks.get(t.key) ?? -1));
      if (needed.length === 0) continue;

      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      const decoded = await decodeImage(bytes, mime);
      if (decoded) {
        for (const t of needed) {
          images[t.key] = decoded;
          imageScales[t.key] = is2x ? 2 : 1;
          imageRanks.set(t.key, t.rank);
        }
      }
    } else if (ext === '.wav' || ext === '.ogg' || ext === '.mp3') {
      if (!(isRoot || isAssetsSubdir) || !knownSoundSet.has(base)) continue;
      const rank = isRoot ? 50 : 30;
      if (rank <= (soundRanks.get(base) ?? -1)) continue;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      sounds[base] = copy.buffer;
      soundRanks.set(base, rank);
    }
  }

  return {
    id,
    name: config.name || fallbackName,
    source,
    config,
    images,
    imageScales,
    sounds,
    loadedImageCount: Object.keys(images).length,
    loadedSoundCount: Object.keys(sounds).length,
  };
}

export async function importSkinFromBuffer(
  raw: Uint8Array,
  id: string,
  fallbackName: string,
  source: 'custom' | 'ordr',
  slug?: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<SkinAssets> {
  const files = safeUnzipSync(raw);
  const skin = await decodeSkinFromFiles(id, fallbackName, files, onProgress, source);

  try {
    const db = await openSkinDb();
    const meta: StoredSkinMeta = {
      id,
      name: skin.name,
      source,
      slug,
      createdAt: Date.now(),
      fileCount: skin.loadedImageCount + skin.loadedSoundCount,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
      tx.objectStore(STORE_META).put(meta);
      tx.objectStore(STORE_BLOBS).put({ id, bytes: raw.slice().buffer });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal if browser quota prevents saving
  }

  return skin;
}

export async function importCustomSkinZip(
  file: File,
  onProgress?: (loaded: number, total: number) => void,
): Promise<SkinAssets> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const cleanName = file.name.replace(/\.(osk|zip)$/i, '').slice(0, 64) || 'Custom Skin';
  return importSkinFromBuffer(raw, id, cleanName, 'custom', undefined, onProgress);
}

export interface SkinLibraryResponse {
  source: string;
  total: number;
  catalogTotal: number;
  page: number;
  pageSize: number;
  totalPages: number;
  items: SkinLibraryItem[];
  error?: string;
}

let staticCatalog: OrdrSkinEntry[] | null = null;

/** The deploy-time catalog snapshot the static build ships instead of the API. */
async function fetchStaticOrdrCatalog(signal?: AbortSignal): Promise<OrdrSkinEntry[]> {
  if (staticCatalog) return staticCatalog;
  const base = import.meta.env.BASE_URL || '/';
  const res = await fetch(`${base}catalog/ordr-skins.json`, { signal });
  const snapshot = await readJsonResponse<OrdrCatalogSnapshot>(res, 'The skin catalog snapshot');
  if (!Array.isArray(snapshot.items)) {
    throw new Error('The skin catalog snapshot is malformed.');
  }
  staticCatalog = snapshot.items;
  return staticCatalog;
}

async function fetchStaticSkinLibrary(params: {
  q?: string;
  sort?: 'popular' | 'name' | 'newest';
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}): Promise<SkinLibraryResponse> {
  const items = await fetchStaticOrdrCatalog(params.signal);
  const page = queryOrdrCatalog(items, {
    q: params.q,
    sort: params.sort,
    page: params.page,
    pageSize: params.pageSize,
  });
  return {
    source: 'ordr',
    total: page.total,
    catalogTotal: items.length,
    page: page.page,
    pageSize: page.pageSize,
    totalPages: page.totalPages,
    items: page.items.map((entry) => ({
      id: entry.id,
      slug: entry.slug,
      name: entry.name,
      author: entry.author,
      version: entry.version,
      timesUsed: entry.timesUsed,
      hasCursorMiddle: entry.hasCursorMiddle,
      modified: entry.modified,
      previewUrl: entry.lowResPreviewUrl || entry.gridPreviewUrl,
      gridPreviewUrl: entry.gridPreviewUrl || entry.lowResPreviewUrl,
      downloadUrl: entry.sourceUrl,
    })),
  };
}

export async function fetchSkinLibrary(params: {
  q?: string;
  sort?: 'popular' | 'name' | 'newest';
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}): Promise<SkinLibraryResponse> {
  if (await isBackendUp(params.signal)) {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    sp.set('sort', params.sort ?? 'popular');
    sp.set('page', String(params.page ?? 1));
    sp.set('pageSize', String(params.pageSize ?? 12));
    const res = await fetch(apiUrl(`/api/skins/library?${sp.toString()}`), { signal: params.signal });
    const data = await readJsonResponse<SkinLibraryResponse>(res, 'The skin catalog');
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }
  return fetchStaticSkinLibrary(params);
}

export async function downloadOrdrSkin(
  item: SkinLibraryItem,
  onDownloadProgress?: (loadedBytes: number, totalBytes: number | null) => void,
  onExtractProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<SkinAssets> {
  const res = await fetch(item.downloadUrl, { signal });
  if (!res.ok) {
    let msg = `Skin download failed (HTTP ${res.status}).`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) msg = errJson.error;
    } catch {
      // Ignore non-JSON error
    }
    throw new Error(msg);
  }

  const contentLengthHeader = res.headers.get('content-length');
  const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : NaN;
  const knownTotal = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : null;

  let raw: Uint8Array;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        onDownloadProgress?.(received, knownTotal);
      }
    }
    raw = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      raw.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const ab = await res.arrayBuffer();
    raw = new Uint8Array(ab);
    onDownloadProgress?.(raw.byteLength, raw.byteLength);
  }

  const id = `ordr-${item.slug}`;
  return importSkinFromBuffer(raw, id, item.name, 'ordr', item.slug, onExtractProgress);
}

export async function lookupCustomOrdrSkin(id: string, signal?: AbortSignal): Promise<CustomOrdrSkinInfo> {
  const cleanId = id.trim();
  if (!(await isBackendUp(signal))) {
    throw new Error('Custom skin lookup needs the app server, so it is unavailable on the static site.');
  }
  const res = await fetch(apiUrl(`/api/skins/custom/${encodeURIComponent(cleanId)}`), { signal });
  const data = await readJsonResponse<CustomOrdrSkinInfo & { error?: string }>(res, 'Custom skin lookup');
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchOsuDroidSkinIndex(signal?: AbortSignal): Promise<OsuDroidSkinCatalogItem[]> {
  if (await isBackendUp(signal)) {
    const res = await fetch(apiUrl('/api/skins/osudroid-index'), { signal });
    const data = await readJsonResponse<{ items?: OsuDroidSkinCatalogItem[]; error?: string }>(
      res,
      'The osudroid skin index',
    );
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return Array.isArray(data.items) ? data.items : [];
  }
  return fetchSkinWebsiteIndex(signal);
}

export async function loadStoredSkin(
  id: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<SkinAssets | null> {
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
    const files = safeUnzipSync(new Uint8Array(record.bytes));
    return await decodeSkinFromFiles(id, meta.name, files, onProgress, meta.source);
  } catch {
    return null;
  }
}
