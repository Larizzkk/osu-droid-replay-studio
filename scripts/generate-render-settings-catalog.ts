/**
 * Generates public/catalog/render-settings.json, the settings catalog that
 * Telegram/Discord bots use to print the current settings set. It describes
 * every renderConfig key (label, type, default, server-enforced bounds,
 * options, deep-link param) plus HUD presets, mods and mod settings.
 *
 * The catalog is derived from the real sources (LeftPanel renderConfig,
 * DEFAULT_SETTINGS, RenderSettings, server.ts validation), so it stays in
 * sync with the app. The script fails loudly when a source shape changes.
 *
 * Run from the repo root: npm run catalog:settings
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HUD_PRESETS, resolveHudPreset } from '../src/engine/hudPresets.ts';
import { INTRO_STYLES, OUTRO_STYLES, resolveIntroStyle, resolveOutroStyle } from '../src/engine/introOutroPresets.ts';
import {
  THUMBNAIL_STYLES,
  getThumbnailDurationMs,
  resolveThumbnailStyle,
} from '../src/engine/playThumbnailPresets.ts';
import { DEFAULT_BATTLE_SETTINGS } from '../src/engine/battleEngine.ts';

const OUT = process.argv[2] ?? 'public/catalog/render-settings.json';

const errors: string[] = [];
function check(cond: boolean, msg: string): void {
  if (!cond) errors.push(msg);
}

async function readText(rel: string): Promise<string> {
  return readFile(path.resolve(rel), 'utf8');
}

/** Returns the substring of src[from..] enclosed by the first balanced pair. */
function extractBalanced(src: string, from: number, open: string, close: string): string {
  let depth = 0;
  let quote = '';
  for (let i = from; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return src.slice(from, i + 1);
    }
  }
  throw new Error(`unbalanced ${open}${close} starting at ${from}`);
}

/** Evaluates a literal object/array with the given names in scope. */
function evalLiteral<T>(literal: string, names: Record<string, unknown>): T {
  const keys = Object.keys(names);
  const fn = new Function(...keys, `return (${literal});`);
  return fn(...Object.values(names)) as T;
}

function literalAfter(src: string, marker: string, open: '{' | '['): string {
  const at = src.indexOf(marker);
  if (at < 0) throw new Error(`marker not found: ${marker}`);
  // Start one char back so markers that already end with the opening bracket
  // (for example "new Set([") keep their own bracket instead of the next one.
  const openIdx = src.indexOf(open, at + marker.length - 1);
  if (openIdx < 0) throw new Error(`literal not found after: ${marker}`);
  return extractBalanced(src, openIdx, open, open === '{' ? '}' : ']');
}

interface FieldDef {
  key: string;
  typeText: string;
  comment?: string;
}

function parseInterface(src: string, name: string): Map<string, FieldDef> {
  const fields = new Map<string, FieldDef>();
  const body = literalAfter(src, `export interface ${name} {`, '{');
  for (const raw of body.split('\n').slice(1)) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    const m = /^(\w+)(\??):\s*(.+?);(?:\s*\/\/\s*(.*))?$/.exec(line);
    if (!m) continue;
    fields.set(m[1], { key: m[1], typeText: m[3].trim(), comment: m[4]?.trim() });
  }
  if (fields.size === 0) throw new Error(`interface ${name} has no fields`);
  return fields;
}

function parseTypeAlias(src: string, name: string): string[] {
  const m = new RegExp(`export type ${name} =([\\s\\S]*?);`).exec(src);
  if (!m) throw new Error(`type alias not found: ${name}`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

/** First "a..b" range inside a comment, if any. */
function rangeFromComment(comment?: string): [number, number] | undefined {
  if (!comment) return undefined;
  const m = /(\d+(?:\.\d+)?)\.\.(\d+(?:\.\d+)?)/.exec(comment);
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}

/** Comments like "0..1" carry no words; only wordy comments become descriptions. */
function informativeComment(comment?: string): string | undefined {
  if (!comment) return undefined;
  const withoutRange = comment.replace(/\d+(?:\.\d+)?\.\.\d+(?:\.\d+)?/g, '').replace(/[(),]/g, ' ');
  return /[a-z]/i.test(withoutRange) ? comment : undefined;
}

function humanize(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  const words = spaced.split(/[\s_]+/).filter(Boolean);
  return words
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()))
    .join(' ');
}

const LABEL_OVERRIDES: Record<string, string> = {
  preset: 'Quality preset',
  showHud: 'Show HUD',
  hudPreset: 'HUD preset',
  showPpCounter: 'PP counter',
  showUrCounter: 'UR counter',
  showTosuOverlay: 'tosu! overlay',
  fadeInOut: 'Fade in/out',
  playfieldVerticalPos: 'Playfield vertical position',
  parallaxEnabled: 'Parallax',
  trianglesEnabled: 'Background triangles',
  longTrailEnabled: 'Long cursor trail',
  autoSliderDance: 'Slider dance',
  autoSpinnerMover: 'Spinner mover',
  autoSpinnerRadius: 'Spinner radius (px)',
  autoBreakStyle: 'Break movement',
  resolve2BObjects: 'Resolve 2B objects',
  exportHeight: 'Export resolution height',
  exportFps: 'Export frame rate',
  exportBitrateMbps: 'Export bitrate (Mbps)',
  exportAudioBitrateKbps: 'Export audio bitrate (kbps)',
  exportKeyframeIntervalSec: 'Export keyframe interval (s)',
  cursorSquashStretch: 'Cursor squash and stretch',
  exportIncludeAudio: 'Include audio',
  exportAspect: 'Aspect ratio',
  includeThumbnail: 'Include play cover',
  thumbnailStyle: 'Play cover style',
  thumbnailDurationMs: 'Play cover duration (ms)',
  introStyle: 'Intro style',
  outroStyle: 'Outro style',
};

const DESC_OVERRIDES: Record<string, string> = {
  preset: 'Quality preset; "compact" is exported as "telegram" and renders 720p/60fps at 8 Mbps.',
  mods: 'Active mod keys; unknown keys are dropped by the server.',
  modSettings: 'Per-mod options; only sent when mods are active.',
  backgroundDim: 'Darkens the background behind the playfield.',
  cursorSize: 'Cursor size multiplier.',
  showHud: 'Master switch for the HUD overlay.',
  hudPreset: 'HUD layout preset id; see hudPresets below.',
  showKeyOverlay: 'Shows the K1/K2 key overlay.',
  showHitErrorBar: 'Shows the hit error bar under the playfield.',
  showUrCounter: 'Shows the unstable rate (UR) counter.',
  showPpCounter: 'Shows the live PP counter.',
  showHitCounters: 'Shows 300/100/50/X hit counters.',
  showSpeedCounters: 'Shows BPM/NPS/TPS speed counters.',
  showColorHitErrorMeter: 'Shows the colored hit error meter.',
  showAimErrorMeter: 'Shows the aim error radar.',
  showLinearProgress: 'Shows the linear map progress bar.',
  showLeaderboard: 'Shows the live leaderboard.',
  showStrainOverlay: 'Shows the strain graph.',
  showFollowPoints: 'Shows follow points between objects.',
  showHitBursts: 'Shows hit burst effects.',
  snakingSliders: 'Sliders grow while they are being followed.',
  backgroundBlur: 'Blurs the background image.',
  parallaxEnabled: 'Moves the background slightly with the cursor.',
  trianglesEnabled: 'Shows animated background triangles.',
  kiaiFlash: 'Flashes the screen during kiai time.',
  kiaiParticles: 'Spawns particles during kiai time.',
  hitCirclePulse: 'Pulses hit circles on impact.',
  shaderEffects: 'Enables post-processing shaders such as bloom.',
  cursorSquashStretch: 'Squashes and stretches the cursor with speed.',
  cursorDirectionalBlur: 'Blurs the cursor along its movement direction.',
  cursorRipple: 'Shows a ripple on cursor clicks.',
  automaticCursorSizing: 'Derives the cursor size from cursorSize.',
  autoPlayStyle: 'Cursor dance style used for auto play.',
  triangleDensity: 'Background triangle density.',
  triangleSpeed: 'Background triangle animation speed.',
  kiaiFlashBrightness: 'Brightness of the kiai flash.',
  bloomIntensity: 'Bloom glow strength.',
  mandalaMirrors: 'Copies replay objects into mirrored lanes; 0 disables. The server maps 1 to 2.',
  breakOverlayStyle: 'Style of the break time overlay.',
  musicVolume: 'Music volume in the rendered video.',
  hitsoundVolume: 'Hitsound volume in the rendered video.',
  playbackRate: 'Playback speed multiplier.',
  exportHeight: 'Output height in pixels; width follows the aspect ratio.',
  exportFps: 'Output frame rate.',
  exportBitrateMbps: 'Video bitrate in Mbps.',
  exportBitrateMode: 'Bitrate control mode.',
  exportKeyframeIntervalSec: 'Keyframe interval in seconds.',
  exportAudioBitrateKbps: 'Audio bitrate in kbps.',
  exportEncoderSpeed: 'Encoder preset: "fast" renders quicker, "quality" is slower but cleaner.',
  exportAspect: 'Output aspect ratio.',
  exportFormat: 'Container format; "auto" picks mp4 or webm from encoder support.',
  exportIncludeAudio: 'Renders the video with an audio track.',
  includeThumbnail: 'Shows a 1:1 osu! play cover card at the very start of the video.',
  thumbnailStyle: 'Play cover layout id; see thumbnailStyles below.',
  thumbnailDurationMs: 'How long the play cover stays on screen in milliseconds (1000 to 5000).',
  introStyle: 'Intro style id; see introStyles below.',
  outroStyle: 'Outro style id; see outroStyles below.',
};

const MOD_LABEL_OVERRIDES: Record<string, string> = {
  customSpeed: 'Custom speed',
  daCS: 'DA circle size',
  daAR: 'DA approach rate',
  daOD: 'DA overall difficulty',
  daHP: 'DA HP drain',
  mirrorMode: 'Mirror mode',
  hdOnlyFadeApproach: 'HD fades approach circles only',
  flFollowDelay: 'Flashlight follow delay',
  flSizeMultiplier: 'Flashlight size',
  flComboBasedSize: 'Flashlight combo size',
  adScale: 'Approach different scale',
  adStyle: 'Approach different style',
  wuInitialRate: 'Wind up start rate',
  wuFinalRate: 'Wind up end rate',
  wdInitialRate: 'Wind down start rate',
  wdFinalRate: 'Wind down end rate',
  mutedInverse: 'Muted inverse',
  mutedComboCount: 'Muted combo count',
  mutedAffectsHitSounds: 'Muted removes hitsounds',
  randomSeed: 'Random seed',
  randomAngleSharpness: 'Random angle sharpness',
  showFirstApproachCircle: 'First approach circle',
  brSpinSpeed: 'Barrel roll speed',
  brDirection: 'Barrel roll direction',
};

const MOD_DESC_OVERRIDES: Record<string, string> = {
  customSpeed: 'Track speed multiplier for the CS mod.',
  daCS: 'Circle size override for the DA mod; null keeps the map value.',
  daAR: 'Approach rate override for the DA mod; null keeps the map value.',
  daOD: 'Overall difficulty override for the DA mod; null keeps the map value.',
  daHP: 'HP drain override for the DA mod; null keeps the map value.',
  mirrorMode: 'Mirror axis for the MR mod.',
  hdOnlyFadeApproach: 'When set, HD fades only the approach circles.',
  flFollowDelay: 'Flashlight follow delay in seconds.',
  flSizeMultiplier: 'Flashlight radius multiplier.',
  flComboBasedSize: 'Grows the flashlight with combo.',
  adScale: 'Approach different curve scale.',
  adStyle: 'Approach different curve style.',
  wuInitialRate: 'Wind up start speed multiplier.',
  wuFinalRate: 'Wind up end speed multiplier.',
  wdInitialRate: 'Wind down start speed multiplier.',
  wdFinalRate: 'Wind down end speed multiplier.',
  mutedInverse: 'Mutes the map instead of the music as combo grows.',
  mutedComboCount: 'Combo count where the muted mod kicks in.',
  mutedAffectsHitSounds: 'Muted mod also removes hitsounds.',
  randomSeed: 'Seed for the RN layout; null picks a random seed.',
  randomAngleSharpness: 'RN rotation sharpness from 1 to 10.',
  showFirstApproachCircle: 'Draws the first approach circle.',
  brSpinSpeed: 'Barrel roll rotations per second.',
  brDirection: 'Barrel roll direction.',
};

/** renderConfig key -> settings group. Fails when a key is missing here. */
const GROUP_OF: Record<string, string> = {
  preset: 'export',
  mods: 'mods',
  modSettings: 'mods',
  circleSizeMode: 'playfield',
  spinnerStyle: 'playfield',
  breakOverlayStyle: 'playfield',
  includeThumbnail: 'timeline',
  thumbnailStyle: 'timeline',
  thumbnailDurationMs: 'timeline',
  includeIntro: 'timeline',
  introStyle: 'timeline',
  includeOutro: 'timeline',
  outroStyle: 'timeline',
  skipIntro: 'timeline',
  fadeInOut: 'timeline',
  showPlayfieldBorder: 'playfield',
  showSliderEndCircles: 'playfield',
  showComboNumbers: 'playfield',
  showFollowPoints: 'playfield',
  showHitBursts: 'playfield',
  snakingSliders: 'playfield',
  showHud: 'hud',
  hudPreset: 'hud',
  showKeyOverlay: 'hud',
  showHitErrorBar: 'hud',
  showUrCounter: 'hud',
  showPpCounter: 'hud',
  showTosuOverlay: 'hud',
  showHitCounters: 'hud',
  showSpeedCounters: 'hud',
  showColorHitErrorMeter: 'hud',
  showAimErrorMeter: 'hud',
  showLinearProgress: 'hud',
  showLeaderboard: 'hud',
  showStrainOverlay: 'hud',
  autoPlayStyle: 'autoplay',
  autoSliderDance: 'autoplay',
  autoSpinnerMover: 'autoplay',
  autoSpinnerRadius: 'autoplay',
  autoBreakStyle: 'autoplay',
  linearChoppyLongObjects: 'autoplay',
  resolve2BObjects: 'autoplay',
  mandalaMirrors: 'autoplay',
  cursorSize: 'cursor',
  cursorTrailLength: 'cursor',
  longTrailEnabled: 'cursor',
  longTrailLength: 'cursor',
  longTrailDensity: 'cursor',
  cursorSquashStretch: 'cursor',
  cursorDirectionalBlur: 'cursor',
  cursorRipple: 'cursor',
  automaticCursorSizing: 'cursor',
  backgroundDim: 'background',
  backgroundBlur: 'background',
  parallaxEnabled: 'background',
  parallaxStrength: 'background',
  trianglesEnabled: 'background',
  triangleDensity: 'background',
  triangleScale: 'background',
  triangleSpeed: 'background',
  kiaiFlash: 'background',
  kiaiFlashBrightness: 'background',
  kiaiParticles: 'background',
  hitCirclePulse: 'background',
  shaderEffects: 'background',
  bloomIntensity: 'background',
  playfieldSize: 'playfield',
  playfieldVerticalPos: 'playfield',
  musicVolume: 'audio',
  hitsoundVolume: 'audio',
  playbackRate: 'audio',
  exportIncludeAudio: 'audio',
  exportHeight: 'export',
  exportFps: 'export',
  exportBitrateMbps: 'export',
  exportBitrateMode: 'export',
  exportKeyframeIntervalSec: 'export',
  exportAudioBitrateKbps: 'export',
  exportFormat: 'export',
  exportAspect: 'export',
  exportEncoderSpeed: 'export',
};

const GROUPS = [
  { id: 'export', label: 'Export' },
  { id: 'playfield', label: 'Playfield' },
  { id: 'hud', label: 'HUD' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'background', label: 'Background and effects' },
  { id: 'autoplay', label: 'Auto play' },
  { id: 'audio', label: 'Audio' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'mods', label: 'Mods' },
];

/** renderConfig key -> RenderSettings key when the names differ. */
const SOURCE_OF: Record<string, string> = { preset: 'exportQualityPreset' };

/** Bounds the UI slider enforces but server.ts does not clamp. */
const EXTRA_BOUNDS: Record<string, [number, number]> = { mandalaMirrors: [0, 8] };

const PARAM_NOTES: Record<string, string> = {
  scoreId: 'Score id to load.',
  setId: 'Beatmap set id to load.',
  beatmapId: 'Beatmap id to load.',
  thumbnail: 'Set to 1 when the play cover is enabled.',
  thumbnailMs: 'Play cover duration in milliseconds; written only when not 2000.',
  thumbnailStyle: 'Play cover style id; written only when not the default.',
  intro: 'Set to 1 when the intro card is enabled.',
  introStyle: 'Intro style id; written only when not the default.',
  outro: 'Set to 1 when the outro ranking screen is enabled.',
  outroStyle: 'Outro style id; written only when not the default.',
  skipIntro: 'Set to 0 when auto-skip is disabled.',
  fadeInOut: 'Set to 0 when fade in/out is disabled.',
  includeAudio: 'Set to 0 when the audio track is excluded.',
  noEndCircles: 'Set to 1 when slider end circles are hidden.',
  noNumbers: 'Set to 1 when combo numbers are hidden.',
  hud: 'HUD preset id; "0" means off.',
  autorun: 'Starts rendering immediately after load.',
  bot: 'Compact bot deep link mode.',
  mods: 'Comma separated mod keys.',
};

const API_ENDPOINTS = [
  { method: 'GET', path: '/api/bot/capabilities', purpose: 'Mods, HUD presets, quality presets, resolutions, frame rates and limits.' },
  { method: 'GET', path: '/api/bot/resolve', purpose: 'Unified lookup by scoreId, player, md5, beatmapId or free-text query.' },
  { method: 'POST', path: '/api/bot/upload', purpose: 'Stage a .odr/.edr/.osr/.osz/.osk file and receive a token.' },
  { method: 'GET', path: '/api/bot/file/:token', purpose: 'Download a staged file.' },
  { method: 'POST', path: '/api/bot/prepare', purpose: 'Create a render job from tokens or scoreId plus renderConfig.' },
  { method: 'GET', path: '/api/bot/job/:jobId', purpose: 'Job progress, etaSec and result availability.' },
  { method: 'GET', path: '/api/bot/job/:jobId/video', purpose: 'Download the finished MP4 or WebM.' },
  { method: 'DELETE', path: '/api/bot/job/:jobId', purpose: 'Free server memory after the video is downloaded.' },
];

// ---------------------------------------------------------------- read sources

const [appSrc, leftSrc, typesSrc, serverSrc] = await Promise.all([
  readText('src/App.tsx'),
  readText('src/components/LeftPanel.tsx'),
  readText('src/types/osu.ts'),
  readText('server.ts'),
]);

// ---------------------------------------------------------------- evaluate literals

const defaultSettings = evalLiteral<Record<string, unknown>>(
  literalAfter(appSrc, 'const DEFAULT_SETTINGS: RenderSettings =', '{'),
  { DEFAULT_BATTLE_SETTINGS },
);

const defaultModSettings = evalLiteral<Record<string, unknown>>(
  literalAfter(leftSrc, 'const DEFAULT_MOD_SETTINGS: ModSettingsConfig =', '{'),
  {},
);

const renderConfig = evalLiteral<Record<string, unknown>>(
  literalAfter(leftSrc, 'const renderConfig: Record<string, unknown> =', '{'),
  {
    settings: defaultSettings,
    activeMods: [] as string[],
    modCfg: defaultModSettings,
    activeHudPreset: resolveHudPreset(defaultSettings as never),
    activeThumbStyle: resolveThumbnailStyle(defaultSettings as never),
    activeIntroStyle: resolveIntroStyle(defaultSettings as never),
    activeOutroStyle: resolveOutroStyle(defaultSettings as never),
    getThumbnailDurationMs,
  },
);

const modGroups = evalLiteral<Array<{ title: string; items: Array<{ key: string; label: string; title: string }> }>>(
  literalAfter(leftSrc, 'const MOD_GROUPS: Array<{', '['),
  {},
);
const configurableMods = evalLiteral<string[]>(
  literalAfter(leftSrc, 'const CONFIGURABLE_MODS = new Set<ModKey>(', '['),
  {},
);
const modMutex = evalLiteral<Record<string, string[]>>(
  literalAfter(leftSrc, 'const MOD_MUTEX_MAP: Partial<Record<ModKey, ModKey[]>> =', '{'),
  {},
);
const adStyles = evalLiteral<Array<{ value: string; label: string }>>(
  literalAfter(leftSrc, 'const AD_STYLES: Array<{ value: ApproachDifferentStyle; label: string }> =', '['),
  {},
);

// ---------------------------------------------------------------- parse interfaces

const renderFields = parseInterface(typesSrc, 'RenderSettings');
const modFields = parseInterface(typesSrc, 'ModSettingsConfig');

const typeAliases = new Map<string, string[]>();
function aliasOptions(name: string): string[] {
  let opts = typeAliases.get(name);
  if (!opts) {
    opts = name === 'HudPresetId' ? HUD_PRESETS.map((p) => p.id) : parseTypeAlias(typesSrc, name);
    typeAliases.set(name, opts);
  }
  return opts;
}

// ---------------------------------------------------------------- parse server.ts validation

function evalAfter(marker: string, open: '{' | '['): unknown {
  return evalLiteral<unknown>(literalAfter(serverSrc, marker, open), {});
}

const serverNumericBounds = new Map<string, [number, number]>();
for (const [k, min, max] of evalAfter('const numericBounds: Array<[string, number, number]> =', '[') as Array<
  [string, number, number]
>) {
  serverNumericBounds.set(k, [min, max]);
}
const serverBoolKeys = new Set(evalAfter('const boolKeys = [', '[') as string[]);
const serverValidMods = new Set(evalAfter('const VALID_MODS = new Set([', '[') as string[]);
const serverPresets = [...(evalAfter('presets: ', '[') as string[])];
const serverResolutions = [...(evalAfter('resolutions: ', '[') as number[])];
const serverFpsOptions = [...(evalAfter('fpsOptions: ', '[') as number[])];

const modSanitizeBody = serverSrc.slice(
  serverSrc.indexOf('function sanitizeBotModSettings'),
  serverSrc.indexOf('function buildBotRenderSettings'),
);
const modClamps = new Map<string, [number, number]>();
for (const m of modSanitizeBody.matchAll(/clampFinite\(src\.(\w+),\s*(-?[\d.]+),\s*(-?[\d.]+)\)/g)) {
  modClamps.set(m[1], [Number(m[2]), Number(m[3])]);
}

// ---------------------------------------------------------------- parse UI sliders (steps)

const sliderSteps = new Map<string, { min: number; max: number; step: number }>();
for (const m of leftSrc.matchAll(/type="range"([\s\S]{0,600}?)\/>/g)) {
  const block = m[1];
  const key = /value=\{settings\.(\w+)/.exec(block)?.[1];
  const min = /min=\{(-?[\d.]+)\}/.exec(block)?.[1];
  const max = /max=\{(-?[\d.]+)\}/.exec(block)?.[1];
  const step = /step=\{(-?[\d.]+)\}/.exec(block)?.[1];
  if (key && min && max && step) sliderSteps.set(key, { min: Number(min), max: Number(max), step: Number(step) });
}

// ---------------------------------------------------------------- parse deep link params

interface DeepLinkParam {
  param: string;
  section?: 'settings' | 'modSettings' | 'mods';
  source?: string;
  note?: string;
}

const FLAG_PARAM_SOURCES: Record<string, string> = {
  thumbnail: 'includeThumbnail',
  thumbnailMs: 'thumbnailDurationMs',
  intro: 'includeIntro',
  outro: 'includeOutro',
};

const deepLinkParams: DeepLinkParam[] = [];
{
  const start = leftSrc.indexOf('const p = new URLSearchParams();');
  const end = leftSrc.indexOf('const botDeepLink', start);
  if (start < 0 || end < 0) throw new Error('bot deep link block not found');
  const lines = leftSrc.slice(start, end).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const set = /p\.set\('([^']+)',\s*([^)]*)/.exec(lines[i]);
    if (!set) continue;
    const param = set[1];
    const value = set[2];
    // Nearest condition above, used to spot inverted flags such as !settings.x.
    let cond = '';
    for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
      const ifAt = lines[j].indexOf('if (');
      if (ifAt < 0) continue;
      const rest = lines[j].slice(ifAt + 4);
      const inline = /^([^)]*)\)\s*p\.set/.exec(rest);
      cond = inline ? inline[1] : rest.replace(/\)\s*\{\s*$/, '');
      break;
    }
    const entry: DeepLinkParam = { param };
    if (value.includes('activeMods')) {
      entry.section = 'mods';
      entry.source = 'mods';
    } else if (value.includes('activeHudPreset')) {
      entry.section = 'settings';
      entry.source = 'hudPreset';
    } else if (value.includes('activeThumbStyle')) {
      entry.section = 'settings';
      entry.source = 'thumbnailStyle';
    } else if (value.includes('activeIntroStyle')) {
      entry.section = 'settings';
      entry.source = 'introStyle';
    } else if (value.includes('activeOutroStyle')) {
      entry.section = 'settings';
      entry.source = 'outroStyle';
    } else if (value.includes('modCfg.')) {
      entry.section = 'modSettings';
      entry.source = /modCfg\.(\w+)/.exec(value)?.[1];
    } else if (value.includes('settings.')) {
      entry.section = 'settings';
      entry.source = /settings\.(\w+)/.exec(value)?.[1];
    }
    // Flag params are written as literals ('1', '0', String(...)), so map them by name.
    const flagSource = FLAG_PARAM_SOURCES[param];
    if (!entry.source && flagSource) {
      entry.section = 'settings';
      entry.source = flagSource;
    }
    if (PARAM_NOTES[param]) entry.note = PARAM_NOTES[param];
    else if (/!\s*settings\.|=== false|!== true/.test(cond)) entry.note = 'Written only when the setting is off.';
    deepLinkParams.push(entry);
  }
}

const urlParamOf = new Map<string, DeepLinkParam>();
for (const p of deepLinkParams) {
  if (p.section && p.source) urlParamOf.set(`${p.section}.${p.source}`, p);
}

// ---------------------------------------------------------------- build settings entries

interface CatalogEntry {
  key: string;
  group: string;
  label: string;
  type: 'number' | 'boolean' | 'enum' | 'string' | 'array' | 'object';
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<string | number>;
  nullable?: boolean;
  description: string;
  source?: string;
  urlParam?: string;
  urlParamNote?: string;
}

function resolveType(
  key: string,
  field: FieldDef | undefined,
): Pick<CatalogEntry, 'type' | 'options' | 'nullable'> {
  if (key === 'mods') return { type: 'array', options: [...serverValidMods] };
  if (key === 'modSettings') return { type: 'object' };
  if (key === 'preset') return { type: 'enum', options: serverPresets };
  if (key === 'exportHeight') return { type: 'enum', options: serverResolutions };
  const typeText = field?.typeText ?? '';
  if (typeText.includes('|')) {
    const parts = typeText.split('|').map((p) => p.trim());
    if (parts.every((p) => /^'.*'$/.test(p))) {
      return { type: 'enum', options: parts.map((p) => p.slice(1, -1)) };
    }
    if (parts.every((p) => /^\d+$/.test(p))) {
      return { type: 'enum', options: parts.map(Number) };
    }
    if (parts.length === 1 && /^[A-Za-z]+$/.test(parts[0])) {
      return { type: 'enum', options: aliasOptions(parts[0]) };
    }
    if (parts.includes('null')) {
      const nonNull = parts.filter((p) => p !== 'null');
      if (nonNull.length === 1) return resolveType(key, { key, typeText: nonNull[0] });
    }
  }
  if (typeText === 'number') return { type: 'number' };
  if (typeText === 'boolean') return { type: 'boolean' };
  if (/^[A-Za-z]+$/.test(typeText)) return { type: 'enum', options: aliasOptions(typeText) };
  if (typeText.endsWith('[]')) return { type: 'array', options: [...serverValidMods] };
  return { type: 'string' };
}

function boundsFor(key: string, field: FieldDef | undefined): [number, number] | undefined {
  return serverNumericBounds.get(key) ?? EXTRA_BOUNDS[key] ?? rangeFromComment(field?.comment);
}

const settings: CatalogEntry[] = [];
// modSettings is conditional in renderConfig (only sent with active mods), so
// it is appended explicitly instead of coming from the evaluated object.
for (const key of [...Object.keys(renderConfig), 'modSettings']) {
  const isModSettings = key === 'modSettings';
  const source = SOURCE_OF[key] ?? key;
  const field = renderFields.get(source);
  const group = GROUP_OF[key];
  check(Boolean(group), `renderConfig key without group: ${key}`);
  if (!group) continue;
  check(renderFields.has(source), `RenderSettings key not found: ${source}`);

  const entry: CatalogEntry = {
    key,
    group,
    label: LABEL_OVERRIDES[key] ?? humanize(key),
    ...resolveType(key, field),
    default: isModSettings ? defaultModSettings : renderConfig[key],
    description: DESC_OVERRIDES[key] ?? informativeComment(field?.comment) ?? '',
  };
  if (SOURCE_OF[key]) entry.source = source;

  if (entry.type === 'number') {
    const bounds = boundsFor(key, field);
    if (bounds) {
      entry.min = bounds[0];
      entry.max = bounds[1];
    } else {
      // Nullable numbers such as randomSeed have no server-side clamp.
      check(Boolean(entry.nullable), `no bounds for numeric setting: ${key}`);
    }
    const slider = sliderSteps.get(key);
    if (slider) entry.step = slider.step;
  }

  const param = urlParamOf.get(`settings.${source}`);
  if (param) {
    entry.urlParam = param.param;
    if (param.note) entry.urlParamNote = param.note;
  }

  check(entry.description.length > 0, `no description for setting: ${key}`);
  settings.push(entry);
}

// ---------------------------------------------------------------- build mod settings entries

const modSettings: CatalogEntry[] = [];
for (const [key, field] of modFields) {
  const entry: CatalogEntry = {
    key,
    group: 'mods',
    label: MOD_LABEL_OVERRIDES[key] ?? humanize(key),
    ...resolveType(key, field),
    default: defaultModSettings[key],
    description: MOD_DESC_OVERRIDES[key] ?? informativeComment(field.comment) ?? '',
  };
  if (field.typeText.includes('null')) entry.nullable = true;
  if (entry.type === 'number') {
    const bounds = modClamps.get(key) ?? rangeFromComment(field.comment);
    if (bounds) {
      entry.min = bounds[0];
      entry.max = bounds[1];
    } else {
      // Nullable numbers such as randomSeed have no server-side clamp.
      check(Boolean(entry.nullable), `no bounds for numeric mod setting: ${key}`);
    }
  }
  const param = urlParamOf.get(`modSettings.${key}`);
  if (param) {
    entry.urlParam = param.param;
    if (param.note) entry.urlParamNote = param.note;
  }
  check(entry.description.length > 0, `no description for mod setting: ${key}`);
  check(key in defaultModSettings, `mod setting without default: ${key}`);
  modSettings.push(entry);
}

// ---------------------------------------------------------------- reference lists

const configurable = new Set(configurableMods);
const mods = modGroups.flatMap((g) =>
  g.items.map((item) => ({
    key: item.key,
    label: item.label,
    title: item.title,
    group: g.title,
    configurable: configurable.has(item.key),
  })),
);
mods.push({
  key: 'RV6',
  label: 'RV6',
  title: 'Replay V6 - applied automatically by v6 replays in droid mode',
  group: 'Special / Conversion',
  configurable: false,
});

// ---------------------------------------------------------------- sanity checks

check(settings.length >= 70, `too few settings: ${settings.length}`);
check(modSettings.length >= 20, `too few mod settings: ${modSettings.length}`);
check(mods.length >= 25, `too few mods: ${mods.length}`);
check(HUD_PRESETS.length >= 30, `too few HUD presets: ${HUD_PRESETS.length}`);
for (const key of Object.keys(GROUP_OF)) {
  check(key in renderConfig || key === 'modSettings', `group defined for unknown renderConfig key: ${key}`);
}
for (const entry of settings) {
  if (entry.type === 'enum') check(Boolean(entry.options?.length), `enum without options: ${entry.key}`);
  if (entry.type === 'array') check(Boolean(entry.options?.length), `array without options: ${entry.key}`);
}
for (const p of deepLinkParams) {
  if (p.section === 'settings') {
    check(settings.some((s) => s.key === p.source), `deep link points at unknown setting: ${p.param}`);
  }
  if (p.section === 'modSettings') {
    check(modSettings.some((s) => s.key === p.source), `deep link points at unknown mod setting: ${p.param}`);
  }
}

if (errors.length > 0) {
  throw new Error(`catalog validation failed:\n- ${errors.join('\n- ')}`);
}

// ---------------------------------------------------------------- assemble output

const catalog = {
  schemaVersion: 1,
  name: 'osu-droid replay render settings',
  description:
    'Catalog of the renderConfig keys exported by the site as osudroid-render-settings.json. ' +
    'Use it to print the current settings set: compare values with defaults, resolve labels from ' +
    'settings[].label and group rows by settings[].group. Only keys present in a payload override ' +
    'the defaults.',
  settingsFile: 'osudroid-render-settings.json',
  groups: GROUPS,
  settings,
  defaultRenderConfig: renderConfig,
  modSettings,
  hudPresets: HUD_PRESETS.map((p) => ({
    id: p.id,
    group: p.group,
    label: p.label,
    description: p.description,
    ...(p.source ? { source: p.source } : {}),
  })),
  introStyles: INTRO_STYLES.map((s) => ({
    id: s.id,
    group: s.group,
    label: s.label,
    description: s.description,
    source: s.source,
  })),
  outroStyles: OUTRO_STYLES.map((s) => ({
    id: s.id,
    group: s.group,
    label: s.label,
    description: s.description,
    source: s.source,
  })),
  thumbnailStyles: THUMBNAIL_STYLES.map((s) => ({
    id: s.id,
    label: s.label,
    description: s.description,
    source: s.source,
  })),
  mods,
  modMutex,
  adStyles: adStyles.map((a) => a.value),
  exportPresets: serverPresets,
  resolutions: serverResolutions,
  fpsOptions: serverFpsOptions,
  deepLink: {
    note: 'Append autorun=1&bot=1 to the site URL with these params to open it preconfigured; only non-default values are written.',
    params: deepLinkParams,
  },
  api: {
    auth: 'Send Authorization: Bearer <BOT_API_TOKEN> or X-Bot-Token: <BOT_API_TOKEN>; no auth is needed while the server has no BOT_API_TOKEN set.',
    endpoints: API_ENDPOINTS,
  },
};

const json = `${JSON.stringify(catalog, null, 2)}\n`;
const cyr = /\p{Script=Cyrillic}/u;
const emDash = /\u2014/;
for (const [i, line] of json.split('\n').entries()) {
  check(!cyr.test(line), `Cyrillic in output at line ${i + 1}: ${line.trim()}`);
  check(!emDash.test(line), `em dash in output at line ${i + 1}: ${line.trim()}`);
}
if (errors.length > 0) {
  throw new Error(`catalog validation failed:\n- ${errors.join('\n- ')}`);
}

await mkdir(path.dirname(path.resolve(OUT)), { recursive: true });
await writeFile(path.resolve(OUT), json, 'utf8');
console.log(
  `wrote ${settings.length} settings, ${modSettings.length} mod settings, ${mods.length} mods, ` +
    `${HUD_PRESETS.length} HUD presets, ${INTRO_STYLES.length} intro styles, ` +
    `${OUTRO_STYLES.length} outro styles, ${THUMBNAIL_STYLES.length} cover styles to ${OUT}`,
);
