import type {
  ActiveGameplayState,
  BeatmapData,
  ModKey,
  RenderSettings,
} from '../types/osu';
import type { ComputedDifficulty } from './osuParser';
import type { HudPresetId } from './hudPresets';
import type { KeyTrailSegment } from './tosuHudRenderers';
import {
  drawLeaderboardAvatar,
  getHudLeaderboardTracker,
} from './leaderboardAnim';

export interface OrdRenderContext {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  preset: HudPresetId;
  map: BeatmapData;
  diff: ComputedDifficulty;
  settings: RenderSettings;
  state: ActiveGameplayState;
  playerName: string;
  bgImage: HTMLImageElement | null;
  playerAvatarImg: HTMLImageElement | null;
  playerAvatarUrl?: string;
  onAssetReady?: () => void;
  lastJudgIdx: number;
  recentHits: Array<{ time: number; offset: number; judgement: 300 | 100 | 50 | 0 }>;
  leaderboardOpponents: Array<{
    scoreId: string;
    name: string;
    score: number;
    combo: number;
    scoreLabel: string;
    avatarUrl?: string;
  }>;
  k1Segments: KeyTrailSegment[];
  k2Segments: KeyTrailSegment[];
  frameDt: number;
  didSeek: boolean;
  enterEase: number;
  firstObjTime: number;
  lastObjEndTime: number;
  displayHp: number;
  displayAcc: number;
  displayScore: number;
  displayPp: number;
  displayFcPp: number;
  displaySr: number;
  displayBpm: number;
  displayUr: number;
  displaySongProg: number;
  displayErrorAvgFrac: number;
  hitPulse300: number;
  hitPulse100: number;
  hitPulse50: number;
  hitPulseMiss: number;
  comboPulse: number;
  comboBreakPulse: number;
  displayPpPulse: number;
  rankPopAnim: number;
  k1PressAnim: number;
  k2PressAnim: number;
  k1CountPulse: number;
  k2CountPulse: number;
  gradeRaw: string;
  gradeText: string;
  smoothRankColor: string;
  drawOdometerText: (
    ctx: CanvasRenderingContext2D,
    rollKey: string,
    text: string,
    x: number,
    y: number,
    fontPx: number,
    align: 'left' | 'center' | 'right',
    baseline: 'alphabetic' | 'bottom' | 'middle' | 'top',
    tauMs?: number,
  ) => number;
  traceRoundedRect: (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ) => void;
  drawTruncatedText: (
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    maxW: number,
  ) => void;
  getModIcon: (modCode: ModKey) => ImageBitmap | HTMLImageElement | undefined;
}

type SetLookId = 'arc' | 'block' | 'hairline' | 'arcade' | 'riso' | 'visor' | 'facet';

interface OrdThemeSpec {
  id: SetLookId | 'director' | 'classic';
  accent: string;
  secondInk?: string;
  text: string;
  muted: string;
  surface: string;
  surfaceAlpha: number;
  border: string;
  outline?: string;
  displayFont: string;
  bodyFont: string;
  numbersFont: string;
  uppercase: boolean;
  letterSpacing: number;
  slant: number;
  rule: number;
  shadow: { x: number; y: number } | null;
  textOutline: { width: number; colour: string } | null;
  danger: string;
  dangerAt: number;
  popScale: number;
  popOutBack: boolean;
  plateKind: 'plate' | 'rule' | 'paper' | 'bracket' | 'cut';
  cutSize: number;
  healthKind: 'curve' | 'frame' | 'line' | 'chips' | 'paperFrame' | 'scale' | 'hex';
  strainKind: 'areas' | 'bars' | 'lines' | 'slants' | 'sheets' | 'scaleLines' | 'shards';
  avatarRadius: number;
  great: string;
  ok: string;
  meh: string;
  miss: string;
}

// Exact themes ported 1:1 from ChingJe/osu-replay-director packages/core/src/theme/theme.ts
const ORD_THEMES: Record<SetLookId | 'director' | 'classic', OrdThemeSpec> = {
  classic: {
    id: 'classic',
    accent: '#ff66aa',
    text: '#ffffff',
    muted: '#c8c8d0',
    surface: '#111116',
    surfaceAlpha: 0.72,
    border: '#2f2f35',
    displayFont: '"Inter", sans-serif',
    bodyFont: '"Inter", sans-serif',
    numbersFont: '"Inter", sans-serif',
    uppercase: false,
    letterSpacing: 0,
    slant: 0,
    rule: 0,
    shadow: { x: 0, y: 2 },
    textOutline: null,
    danger: '#ff6b6b',
    dangerAt: 0.3,
    popScale: 1.14,
    popOutBack: false,
    plateKind: 'plate',
    cutSize: 0,
    healthKind: 'curve',
    strainKind: 'areas',
    avatarRadius: 6,
    great: '#31bae6',
    ok: '#55e112',
    meh: '#d8ac45',
    miss: '#ff6b6b',
  },
  director: {
    id: 'director',
    accent: '#8e9aff',
    text: '#ededf0',
    muted: '#93939d',
    surface: '#141416',
    surfaceAlpha: 0.86,
    border: '#2f2f35',
    displayFont: '"Saira Semi Condensed", sans-serif',
    bodyFont: '"Saira Semi Condensed", sans-serif',
    numbersFont: '"Saira Semi Condensed", sans-serif',
    uppercase: true,
    letterSpacing: 0.08,
    slant: 0,
    rule: 2,
    shadow: null,
    textOutline: null,
    danger: '#ff6b6b',
    dangerAt: 0.3,
    popScale: 1.12,
    popOutBack: false,
    plateKind: 'plate',
    cutSize: 0,
    healthKind: 'curve',
    strainKind: 'areas',
    avatarRadius: 4,
    great: '#62b8ff',
    ok: '#7fdc8a',
    meh: '#e8c23a',
    miss: '#ff6b6b',
  },
  arc: {
    id: 'arc',
    accent: '#4aa3df',
    text: '#f0f0f0',
    muted: '#9aa0a6',
    surface: '#16181b',
    surfaceAlpha: 0.92,
    border: '#2f2f35',
    displayFont: '"Nunito", sans-serif',
    bodyFont: '"Nunito", sans-serif',
    numbersFont: '"Nunito", sans-serif',
    uppercase: false,
    letterSpacing: 0.06,
    slant: 14,
    rule: 3,
    shadow: { x: 1, y: 2 },
    textOutline: null,
    danger: '#ff6b78',
    dangerAt: 0.3,
    popScale: 1.12,
    popOutBack: false,
    plateKind: 'plate',
    cutSize: 0,
    healthKind: 'curve',
    strainKind: 'areas',
    avatarRadius: 4,
    great: '#62b8ff',
    ok: '#7fdc8a',
    meh: '#e8c23a',
    miss: '#ff6b6b',
  },
  block: {
    id: 'block',
    accent: '#ffd200',
    text: '#f4f4f0',
    muted: '#8d8d93',
    surface: '#0b0b0c',
    surfaceAlpha: 1,
    border: '#2f2f35',
    displayFont: '"Saira Semi Condensed", sans-serif',
    bodyFont: '"Saira Semi Condensed", sans-serif',
    numbersFont: '"Saira Semi Condensed", sans-serif',
    uppercase: true,
    letterSpacing: 0.12,
    slant: 0,
    rule: 5,
    shadow: null,
    textOutline: null,
    danger: '#ff3b30',
    dangerAt: 0.3,
    popScale: 1.12,
    popOutBack: false,
    plateKind: 'plate',
    cutSize: 0,
    healthKind: 'frame',
    strainKind: 'bars',
    avatarRadius: 0,
    great: '#62b8ff',
    ok: '#7fdc8a',
    meh: '#e8c23a',
    miss: '#ff6b6b',
  },
  hairline: {
    id: 'hairline',
    accent: '#ff4f1f',
    text: '#f2efe8',
    muted: '#a8a59f',
    surface: '#000000',
    surfaceAlpha: 0,
    border: '#2f2f35',
    displayFont: '"Newsreader", serif',
    bodyFont: '"Outfit", sans-serif',
    numbersFont: '"Outfit", sans-serif',
    uppercase: true,
    letterSpacing: 0.2,
    slant: 0,
    rule: 1,
    shadow: null,
    textOutline: null,
    danger: '#ff4f1f',
    dangerAt: 0.3,
    popScale: 1.12,
    popOutBack: false,
    plateKind: 'rule',
    cutSize: 0,
    healthKind: 'line',
    strainKind: 'lines',
    avatarRadius: 0,
    great: '#62b8ff',
    ok: '#7fdc8a',
    meh: '#e8c23a',
    miss: '#ff6b6b',
  },
  arcade: {
    id: 'arcade',
    accent: '#c6f432',
    text: '#ffffff',
    muted: '#cfcfcf',
    surface: '#111111',
    surfaceAlpha: 1,
    border: '#2f2f35',
    displayFont: '"Nunito", sans-serif',
    bodyFont: '"Nunito", sans-serif',
    numbersFont: '"Nunito", sans-serif',
    uppercase: false,
    letterSpacing: 0.04,
    slant: 16,
    rule: 4,
    shadow: { x: 3, y: 3 },
    textOutline: null,
    danger: '#ff3d3d',
    dangerAt: 0.3,
    popScale: 1.25,
    popOutBack: true,
    plateKind: 'plate',
    cutSize: 0,
    healthKind: 'chips',
    strainKind: 'slants',
    avatarRadius: 32,
    great: '#62b8ff',
    ok: '#7fdc8a',
    meh: '#e8c23a',
    miss: '#ff6b6b',
  },
  riso: {
    id: 'riso',
    accent: '#ff3d8b',
    secondInk: '#2a55e6',
    text: '#15181d',
    muted: '#4a525c',
    surface: '#e0e4e8',
    surfaceAlpha: 1,
    border: '#15181d',
    displayFont: '"Nunito", sans-serif',
    bodyFont: '"Outfit", sans-serif',
    numbersFont: '"Nunito", sans-serif',
    uppercase: true,
    letterSpacing: 0.14,
    slant: 0,
    rule: 0,
    shadow: null,
    textOutline: null,
    danger: '#2a55e6',
    dangerAt: 0.3,
    popScale: 1.12,
    popOutBack: false,
    plateKind: 'paper',
    cutSize: 0,
    healthKind: 'paperFrame',
    strainKind: 'sheets',
    avatarRadius: 0,
    great: '#62b8ff',
    ok: '#7fdc8a',
    meh: '#e8c23a',
    miss: '#ff5a4f',
  },
  visor: {
    id: 'visor',
    accent: '#3ee8c4',
    text: '#e6fff8',
    muted: '#8fb9b0',
    surface: '#03120f',
    surfaceAlpha: 0,
    border: '#2f2f35',
    displayFont: '"JetBrains Mono", monospace',
    bodyFont: '"JetBrains Mono", monospace',
    numbersFont: '"JetBrains Mono", monospace',
    uppercase: true,
    letterSpacing: 0.16,
    slant: 0,
    rule: 0,
    shadow: null,
    textOutline: { width: 1.5, colour: '#03120f' },
    danger: '#ff6b6b',
    dangerAt: 0.3,
    popScale: 1.12,
    popOutBack: false,
    plateKind: 'bracket',
    cutSize: 0,
    healthKind: 'scale',
    strainKind: 'scaleLines',
    avatarRadius: 0,
    great: '#62b8ff',
    ok: '#7fdc8a',
    meh: '#e8c23a',
    miss: '#ff6b6b',
  },
  facet: {
    id: 'facet',
    accent: '#a47dff',
    text: '#f3efff',
    muted: '#a49dbb',
    surface: '#15111f',
    surfaceAlpha: 1,
    border: '#3a2d63',
    outline: '#c3abff',
    displayFont: '"Outfit", sans-serif',
    bodyFont: '"Outfit", sans-serif',
    numbersFont: '"Outfit", sans-serif',
    uppercase: true,
    letterSpacing: 0.1,
    slant: 0,
    rule: 0,
    shadow: null,
    textOutline: null,
    danger: '#ff6b6b',
    dangerAt: 0.3,
    popScale: 1.12,
    popOutBack: false,
    plateKind: 'cut',
    cutSize: 12,
    healthKind: 'hex',
    strainKind: 'shards',
    avatarRadius: 0,
    great: '#62b8ff',
    ok: '#7fdc8a',
    meh: '#e8c23a',
    miss: '#ff6b6b',
  },
};

// Exact 1:1 boxes from packages/core/src/style-packs/builtin/sets/geometry.ts
const LAYOUT_BOXES = {
  health: { x: 460, y: 0, width: 1000, height: 64 },
  playerInfo: { x: 770, y: 0, width: 380, height: 124 },
  stars: { x: 470, y: 38, width: 140, height: 36 },
  bpm: { x: 614, y: 38, width: 150, height: 36 },
  score: { x: 1156, y: 38, width: 160, height: 36 },
  accuracy: { x: 1320, y: 38, width: 130, height: 36 },
  strainGraph: { x: 0, y: 200, width: 316, height: 162 },
  leaderboard: { x: 0, y: 374, width: 316, height: 424 },
  keys: { x: 1604, y: 396, width: 296, height: 104 },
  combo: { x: 560, y: 1000, width: 240, height: 56 },
  hitError: { x: 816, y: 1000, width: 288, height: 56 },
  pp: { x: 1120, y: 1000, width: 240, height: 56 },
} as const;

// Exact vertical health bar positions from packages/core/src/layout-presets/builtin-layout-presets.ts
const VERTICAL_HEALTH_BOX: Record<SetLookId, { x: number; y: number; width: number; height: number }> = {
  arc: { x: 72, y: 327.5, width: 936, height: 59.904 },
  block: { x: -11, y: 350.5, width: 1102, height: 70.528 },
  hairline: { x: 72, y: 276.75, width: 936, height: 96 },
  arcade: { x: 72, y: 338, width: 936, height: 59.904 },
  riso: { x: 72, y: 370, width: 936, height: 59.904 },
  visor: { x: 72, y: 366.5, width: 936, height: 59.904 },
  facet: { x: 72, y: 286, width: 936, height: 59.904 },
};

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  if (h.length !== 6) return `rgba(255,255,255,${alpha})`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function easeOutBack(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

function staggerEnter(enterEase: number, idx: number): number {
  // Smooth staggered reveal matching DIRECTOR_THEME.motion: { enterMs: 450, stagger: 1, easing: 'out-cubic' }
  const delay = idx * 0.045;
  return easeOutCubic((enterEase - delay) / Math.max(0.25, 1 - delay));
}

function formatLabel(theme: OrdThemeSpec, raw: string): string {
  return theme.uppercase ? raw.toUpperCase() : raw;
}

function drawStyledText(
  ctx: CanvasRenderingContext2D,
  theme: OrdThemeSpec,
  text: string,
  x: number,
  y: number,
  color: string,
  font: string,
  align: CanvasTextAlign = 'left',
  baseline: CanvasTextBaseline = 'middle',
  skipShadow = false,
): void {
  ctx.save();
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  if (theme.textOutline) {
    ctx.strokeStyle = theme.textOutline.colour;
    ctx.lineWidth = theme.textOutline.width * 2;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
  }
  if (theme.shadow && !skipShadow) {
    ctx.fillStyle = 'rgba(0,0,0,0.88)';
    ctx.fillText(text, x + theme.shadow.x, y + theme.shadow.y);
  }
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function traceCutRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cut: number,
): void {
  const c = Math.max(0, Math.min(cut, Math.min(w, h) * 0.45));
  ctx.beginPath();
  ctx.moveTo(x + c, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + c);
  ctx.closePath();
}

function traceSlantPlate(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  lean: number,
  side: 'left' | 'right',
): void {
  const l = Math.max(0, Math.min(lean, w * 0.3));
  ctx.beginPath();
  if (side === 'left') {
    ctx.moveTo(x + l, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w - l, y + h);
    ctx.lineTo(x, y + h);
  } else {
    ctx.moveTo(x, y);
    ctx.lineTo(x + w - l, y);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x + l, y + h);
  }
  ctx.closePath();
}

function drawCornerBrackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  arm: number,
  stroke: number,
  colour: string,
): void {
  ctx.save();
  ctx.fillStyle = colour;
  // Top-left
  ctx.fillRect(x, y, arm, stroke);
  ctx.fillRect(x, y, stroke, arm);
  // Top-right
  ctx.fillRect(x + w - arm, y, arm, stroke);
  ctx.fillRect(x + w - stroke, y, stroke, arm);
  // Bottom-left
  ctx.fillRect(x, y + h - stroke, arm, stroke);
  ctx.fillRect(x, y + h - arm, stroke, arm);
  // Bottom-right
  ctx.fillRect(x + w - arm, y + h - stroke, arm, stroke);
  ctx.fillRect(x + w - stroke, y + h - arm, stroke, arm);
  ctx.restore();
}

function drawOrdBacking(
  ctx: CanvasRenderingContext2D,
  theme: OrdThemeSpec,
  x: number,
  y: number,
  w: number,
  h: number,
  side: 'left' | 'right' = 'left',
  flashRed = 0,
): void {
  ctx.save();
  if (theme.plateKind === 'paper') {
    const off = 4;
    ctx.fillStyle = theme.secondInk ?? '#2a55e6';
    ctx.fillRect(x + off, y + off, w - off, h - off);
    ctx.fillStyle = flashRed > 0.05 ? hexToRgba('#ff5a4f', 0.35 + flashRed * 0.45) : theme.surface;
    ctx.fillRect(x, y, w - off, h - off);
    if (flashRed > 0.05) {
      ctx.fillStyle = hexToRgba('#ff5a4f', flashRed * 0.45);
      ctx.fillRect(x, y, w - off, h - off);
    }
    ctx.strokeStyle = theme.text;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x, y, w - off, h - off);
  } else if (theme.plateKind === 'bracket') {
    ctx.fillStyle = hexToRgba('#03120f', 0.36);
    ctx.fillRect(x, y, w, h);
    if (flashRed > 0.05) {
      ctx.fillStyle = hexToRgba('#ff6b6b', flashRed * 0.38);
      ctx.fillRect(x, y, w, h);
    }
    drawCornerBrackets(ctx, x, y, w, h, 10, 2, flashRed > 0.15 ? '#ff6b6b' : theme.accent);
  } else if (theme.plateKind === 'rule') {
    ctx.fillStyle = hexToRgba(theme.text, 0.45);
    ctx.fillRect(x, y, w, Math.max(1, theme.rule));
    if (flashRed > 0.05) {
      ctx.fillStyle = hexToRgba('#ff4f1f', flashRed * 0.65);
      ctx.fillRect(x, y, w, 2);
    }
  } else if (theme.plateKind === 'cut') {
    traceCutRect(ctx, x, y, w, h, theme.cutSize);
    ctx.fillStyle = theme.surface;
    ctx.fill();
    if (flashRed > 0.05) {
      ctx.fillStyle = hexToRgba('#ff6b6b', flashRed * 0.35);
      ctx.fill();
    }
    ctx.strokeStyle = flashRed > 0.15 ? '#ff6b6b' : (theme.border || '#3a2d63');
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // Subtle lilac top accent line
    ctx.fillStyle = hexToRgba(theme.accent, 0.72);
    ctx.fillRect(x + theme.cutSize, y, w - theme.cutSize * 2, 2);
  } else {
    // Leaning plate (Arc, Arcade) or square plate (Block, Director)
    if (theme.slant > 0) {
      traceSlantPlate(ctx, x, y, w, h, theme.slant, side);
      ctx.fillStyle = hexToRgba(theme.surface, theme.surfaceAlpha);
      ctx.fill();
      if (flashRed > 0.05) {
        ctx.fillStyle = hexToRgba('#ff3b30', flashRed * 0.38);
        ctx.fill();
      }
      if (theme.rule > 0) {
        ctx.fillStyle = flashRed > 0.15 ? '#ff3b30' : theme.accent;
        const rx = side === 'left' ? x + theme.slant : x;
        ctx.fillRect(rx, y, w - theme.slant, theme.rule);
      }
    } else {
      ctx.fillStyle = hexToRgba(theme.surface, theme.surfaceAlpha);
      ctx.fillRect(x, y, w, h);
      if (flashRed > 0.05) {
        ctx.fillStyle = hexToRgba('#ff3b30', flashRed * 0.38);
        ctx.fill();
      }
      if (theme.border && theme.id === 'director') {
        ctx.strokeStyle = theme.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, w, h);
      }
      if (theme.rule > 0) {
        ctx.fillStyle = flashRed > 0.15 ? '#ff3b30' : theme.accent;
        ctx.fillRect(x, y, w, theme.rule);
      }
    }
  }
  ctx.restore();
}

function drawHealthBar(
  ctx: CanvasRenderingContext2D,
  theme: OrdThemeSpec,
  x: number,
  y: number,
  w: number,
  h: number,
  hpFrac: number,
  timeMs: number,
): void {
  const frac = Math.max(0, Math.min(1, hpFrac));
  const lowDanger = frac < theme.dangerAt;
  const dangerPulse = lowDanger ? 0.65 + 0.35 * Math.sin(timeMs * 0.015) : 1;
  const fillCol = lowDanger ? theme.danger : theme.accent;

  ctx.save();
  if (theme.healthKind === 'chips') {
    // Arcade: 20 slanted chips
    const count = 20;
    const gap = 3;
    const chipH = 24;
    const chipY = y + 14;
    const chipW = (w - gap * (count - 1)) / count;
    const activeCount = Math.ceil(frac * count);
    for (let i = 0; i < count; i++) {
      const cx = x + i * (chipW + gap);
      traceSlantPlate(ctx, cx, chipY, chipW, chipH, 6, 'left');
      ctx.fillStyle = i < activeCount ? fillCol : 'rgba(255,255,255,0.16)';
      ctx.globalAlpha = i < activeCount ? dangerPulse : 1;
      ctx.fill();
    }
  } else if (theme.healthKind === 'scale') {
    // Visor: 20-tick instrument scale + thin phosphor line
    const ticks = 20;
    const trackY = y + 23;
    ctx.fillStyle = hexToRgba(theme.muted, 0.32);
    ctx.fillRect(x, trackY, w, 2);
    ctx.fillStyle = fillCol;
    ctx.globalAlpha = dangerPulse;
    ctx.fillRect(x, trackY - 1, w * frac, 4);
    ctx.globalAlpha = 1;
    for (let i = 0; i <= ticks; i++) {
      const tx = x + (w * i) / ticks;
      const major = i % 5 === 0;
      const th = major ? 9 : 4;
      ctx.fillStyle = i / ticks <= frac ? fillCol : theme.muted;
      ctx.fillRect(tx - 1, y + 19 - th, 2, th);
    }
  } else if (theme.healthKind === 'hex') {
    // Facet: pointed hexagonal bar
    const by = y + 10;
    const bh = 14;
    const tip = 7;
    ctx.beginPath();
    ctx.moveTo(x + tip, by);
    ctx.lineTo(x + w - tip, by);
    ctx.lineTo(x + w, by + bh * 0.5);
    ctx.lineTo(x + w - tip, by + bh);
    ctx.lineTo(x + tip, by + bh);
    ctx.lineTo(x, by + bh * 0.5);
    ctx.closePath();
    ctx.fillStyle = hexToRgba(theme.surface, 0.92);
    ctx.fill();
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const fw = Math.max(0, (w - 8) * frac);
    if (fw > 4) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 4, by + 3, fw, bh - 6);
      ctx.clip();
      ctx.fillStyle = fillCol;
      ctx.globalAlpha = dangerPulse;
      ctx.fillRect(x + 4, by + 3, w - 8, bh - 6);
      ctx.restore();
    }
  } else if (theme.healthKind === 'line') {
    // Hairline: ultra-thin 1px frame & glowing accent fill
    const ly = y + 23;
    ctx.fillStyle = hexToRgba(theme.text, 0.25);
    ctx.fillRect(x, ly, w, 1);
    ctx.fillStyle = lowDanger ? theme.danger : theme.text;
    ctx.globalAlpha = dangerPulse;
    ctx.fillRect(x, ly - 1, w * frac, 3);
  } else if (theme.healthKind === 'paperFrame') {
    // Riso: paper frame with second ink shadow
    const by = y + 8;
    const bh = 18;
    ctx.fillStyle = theme.secondInk ?? '#2a55e6';
    ctx.fillRect(x + 3, by + 3, w, bh);
    ctx.fillStyle = theme.surface;
    ctx.fillRect(x, by, w, bh);
    ctx.strokeStyle = theme.text;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x, by, w, bh);
    ctx.fillStyle = fillCol;
    ctx.fillRect(x + 3, by + 3, Math.max(0, (w - 6) * frac), bh - 6);
  } else if (theme.healthKind === 'frame') {
    // Block: thick black frame + inset bar
    const by = y + 14;
    const bh = 22;
    ctx.fillStyle = theme.surface;
    ctx.fillRect(x, by, w, bh);
    ctx.strokeStyle = hexToRgba(theme.text, 0.3);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x, by, w, bh);
    ctx.fillStyle = lowDanger ? theme.danger : theme.text;
    ctx.globalAlpha = dangerPulse;
    ctx.fillRect(x + 4, by + 4, Math.max(0, (w - 8) * frac), bh - 8);
  } else {
    // Arc / Director / Classic smooth bar
    const by = y + 14;
    const bh = 12;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(x, by, w, bh);
    if (frac > 0.005) {
      const grad = ctx.createLinearGradient(x, by, x + w * frac, by);
      grad.addColorStop(0, fillCol);
      grad.addColorStop(1, lowDanger ? '#ff9999' : '#ffffff');
      ctx.fillStyle = grad;
      ctx.globalAlpha = dangerPulse;
      ctx.fillRect(x, by, w * frac, bh);
      // Glowing leading tip
      ctx.globalAlpha = 0.85 * dangerPulse;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(Math.max(x, x + w * frac - 3), by - 1, 3, bh + 2);
    }
  }
  ctx.restore();
}

function drawStrainGraph(
  ctx: CanvasRenderingContext2D,
  theme: OrdThemeSpec,
  x: number,
  y: number,
  w: number,
  h: number,
  map: BeatmapData,
  prog: number,
  showLegend = true,
): void {
  const pts = map.strainPoints;
  if (!pts || pts.length < 2) return;

  ctx.save();
  drawOrdBacking(ctx, theme, x, y, w, h, 'left');

  const padX = 12;
  const topY = showLegend ? 32 : 12;
  const botPad = 14;
  const gw = Math.max(10, w - padX * 2);
  const gh = Math.max(10, h - topY - botPad);
  const gx = x + padX;
  const gy = y + topY;

  if (showLegend) {
    drawStyledText(
      ctx,
      theme,
      formatLabel(theme, 'Strain'),
      gx,
      y + 16,
      theme.muted,
      `600 11px ${theme.bodyFont}`,
      'left',
      'middle',
    );
    ctx.fillStyle = theme.accent;
    ctx.fillRect(x + w - 120, y + 14.5, 12, 3);
    drawStyledText(
      ctx,
      theme,
      formatLabel(theme, 'Peak'),
      x + w - 104,
      y + 16,
      theme.muted,
      `600 11px ${theme.bodyFont}`,
      'left',
      'middle',
    );
    const spdCol = theme.secondInk ?? theme.muted;
    ctx.fillStyle = spdCol;
    ctx.fillRect(x + w - 64, y + 14.5, 12, 3);
    drawStyledText(
      ctx,
      theme,
      formatLabel(theme, 'Avg'),
      x + w - 48,
      y + 16,
      theme.muted,
      `600 11px ${theme.bodyFont}`,
      'left',
      'middle',
    );
  }

  let maxVal = 0.01;
  for (let i = 0; i < pts.length; i++) {
    const v = Number.isFinite(pts[i]) ? pts[i] : 0;
    if (v > maxVal) maxVal = v;
  }

  // Smoothed rolling average curve for secondary visual depth
  const smoothed: number[] = new Array(pts.length);
  let ema = Number.isFinite(pts[0]) ? pts[0] : 0;
  for (let i = 0; i < pts.length; i++) {
    const raw = Number.isFinite(pts[i]) ? pts[i] : 0;
    ema = ema * 0.72 + raw * 0.28;
    smoothed[i] = ema;
  }

  const headX = gx + gw * Math.max(0, Math.min(1, prog));

  if (theme.strainKind === 'bars' || theme.strainKind === 'shards' || theme.strainKind === 'slants') {
    const bars = theme.strainKind === 'shards' ? 36 : 32;
    const gap = theme.strainKind === 'shards' ? 1 : 2;
    const bw = (gw - gap * (bars - 1)) / bars;
    for (let i = 0; i < bars; i++) {
      const idx = Math.min(pts.length - 1, Math.floor((i / bars) * pts.length));
      const norm = Math.max(0.06, Math.min(1, (Number.isFinite(pts[idx]) ? pts[idx] : 0) / maxVal));
      const bh = gh * norm;
      const bx = gx + i * (bw + gap);
      const by = gy + gh - bh;
      const played = i / bars <= prog;
      ctx.globalAlpha = played ? 0.95 : 0.3;
      ctx.fillStyle = played ? theme.accent : theme.muted;
      if (theme.strainKind === 'shards') {
        ctx.beginPath();
        ctx.moveTo(bx, gy + gh);
        ctx.lineTo(bx + bw * 0.5, by);
        ctx.lineTo(bx + bw, gy + gh);
        ctx.closePath();
        ctx.fill();
      } else if (theme.strainKind === 'slants') {
        traceSlantPlate(ctx, bx, by, bw, bh, 4, 'left');
        ctx.fill();
      } else {
        ctx.fillRect(bx, by, bw, bh);
      }
    }
    ctx.globalAlpha = 1;
  } else {
    const drawCurve = (untilX: number | null, areaAlpha: number, lineW: number, alphaAll: number) => {
      ctx.save();
      if (untilX !== null) {
        ctx.beginPath();
        ctx.rect(gx, gy - 6, Math.max(0, untilX - gx), gh + 12);
        ctx.clip();
      }
      ctx.globalAlpha = alphaAll;
      // Filled intensity area
      ctx.beginPath();
      ctx.moveTo(gx, gy + gh);
      for (let i = 0; i < pts.length; i++) {
        const px = gx + (gw * i) / (pts.length - 1);
        const py = gy + gh - Math.min(1, (Number.isFinite(pts[i]) ? pts[i] : 0) / maxVal) * gh;
        ctx.lineTo(px, py);
      }
      ctx.lineTo(gx + gw, gy + gh);
      ctx.closePath();
      ctx.fillStyle = hexToRgba(theme.accent, areaAlpha);
      ctx.fill();

      // Peak stroke
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const px = gx + (gw * i) / (pts.length - 1);
        const py = gy + gh - Math.min(1, (Number.isFinite(pts[i]) ? pts[i] : 0) / maxVal) * gh;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = lineW;
      ctx.stroke();

      // Smoothed trend stroke
      ctx.beginPath();
      for (let i = 0; i < smoothed.length; i++) {
        const px = gx + (gw * i) / (smoothed.length - 1);
        const py = gy + gh - Math.min(1, smoothed[i] / maxVal) * gh;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = theme.secondInk ?? theme.muted;
      ctx.lineWidth = lineW * 0.85;
      ctx.stroke();
      ctx.restore();
    };
    drawCurve(null, 0.16, 1.5, 0.4);
    drawCurve(headX, 0.28, 2.0, 1.0);
  }

  // Baseline + playhead marker
  ctx.fillStyle = hexToRgba(theme.text, 0.22);
  ctx.fillRect(gx, gy + gh, gw, 1);
  if (prog > 0.002 && prog < 0.998) {
    ctx.fillStyle = theme.plateKind === 'paper' ? theme.text : '#ffffff';
    ctx.fillRect(headX - 1, gy - 4, 2, gh + 8);
  }
  ctx.restore();
}

function drawKeysTrail(
  c: OrdRenderContext,
  theme: OrdThemeSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const { ctx, state, k1Segments, k2Segments, k1PressAnim, k2PressAnim, k1CountPulse, k2CountPulse } = c;
  const gap = 8;
  const laneH = (h - gap) * 0.5;
  const labelW = 68;
  const labelGap = 8;
  const trackW = Math.max(40, w - labelW - labelGap);
  const labelX = x + trackW + labelGap;
  const speedPxPerMs = 0.6; // Exact 600 px/s from keys-trail.ts

  const lanes: Array<{
    idx: number;
    label: string;
    count: number;
    pressed: boolean;
    pressAnim: number;
    countPulse: number;
    segs: KeyTrailSegment[];
    color: string;
  }> = [
    {
      idx: 0,
      label: 'K1',
      count: state.k1Count,
      pressed: state.k1Pressed,
      pressAnim: k1PressAnim,
      countPulse: k1CountPulse,
      segs: k1Segments,
      color: theme.accent,
    },
    {
      idx: 1,
      label: 'K2',
      count: state.k2Count,
      pressed: state.k2Pressed,
      pressAnim: k2PressAnim,
      countPulse: k2CountPulse,
      segs: k2Segments,
      color: theme.secondInk ?? theme.muted,
    },
  ];

  ctx.save();
  for (const lane of lanes) {
    const ly = y + lane.idx * (laneH + gap);
    // Track backing
    drawOrdBacking(ctx, theme, x, ly, trackW, laneH, 'right');
    // Clipped scrolling trail bars
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 2, ly + 2, trackW - 4, laneH - 4);
    ctx.clip();
    const inset = 6;
    const barH = Math.max(6, laneH - inset * 2);
    for (let i = Math.max(0, lane.segs.length - 60); i < lane.segs.length; i++) {
      const seg = lane.segs[i];
      const endMs = seg.end === null ? state.time : seg.end;
      const rightX = x + trackW - (state.time - endMs) * speedPxPerMs;
      const leftX = x + trackW - (state.time - seg.start) * speedPxPerMs;
      const clampedL = Math.max(x, Math.min(leftX, rightX - 3));
      const clampedR = Math.min(x + trackW, rightX);
      const bw = clampedR - clampedL;
      if (bw <= 0 || clampedR <= x) continue;
      const distFrac = (x + trackW - clampedR) / trackW;
      const alpha = Math.max(0, Math.min(1, 1 - 0.6 * distFrac));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = lane.color;
      ctx.fillRect(clampedL, ly + inset, bw, barH);
    }
    ctx.restore();

    // Label plate with press animation & corner marks
    const scalePop = 1 - lane.pressAnim * 0.06;
    ctx.save();
    ctx.translate(labelX + labelW * 0.5, ly + laneH * 0.5);
    ctx.scale(scalePop, scalePop);
    drawOrdBacking(ctx, theme, -labelW * 0.5, -laneH * 0.5, labelW, laneH, 'right');
    if (lane.pressAnim > 0.05) {
      ctx.fillStyle = hexToRgba(lane.color, lane.pressAnim * 0.25);
      ctx.fillRect(-labelW * 0.5, -laneH * 0.5, labelW, laneH);
      drawCornerBrackets(ctx, -labelW * 0.5, -laneH * 0.5, labelW, laneH, 9, 2, lane.color);
    }
    drawStyledText(
      ctx,
      theme,
      lane.label,
      0,
      -7,
      lane.pressAnim > 0.2 ? lane.color : theme.text,
      `700 15px ${theme.numbersFont}`,
      'center',
      'middle',
    );
    const cntSize = Math.round(12 + lane.countPulse * 2.5);
    drawStyledText(
      ctx,
      theme,
      String(lane.count),
      0,
      10,
      theme.muted,
      `600 ${cntSize}px ${theme.bodyFont}`,
      'center',
      'middle',
    );
    ctx.restore();
  }
  ctx.restore();
}

function drawLeaderboard(
  c: OrdRenderContext,
  theme: OrdThemeSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const { ctx, state, playerName, leaderboardOpponents, frameDt, didSeek } = c;
  const maxVisible = 6;
  const rowGap = 6;
  const rowH = Math.min(54, Math.floor((h - rowGap * (maxVisible - 1)) / maxVisible));
  const rowStep = rowH + rowGap;

  const tracker = getHudLeaderboardTracker(`ord:${c.preset}`);
  const { rows } = tracker.update(
    `${c.preset}:${leaderboardOpponents.length}:${rowH}`,
    leaderboardOpponents,
    {
      name: playerName,
      score: Math.round(state.score),
      combo: state.combo,
      avatarUrl: c.playerAvatarUrl,
    },
    maxVisible,
    rowStep,
    state.time,
    frameDt,
    didSeek,
  );

  ctx.save();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const drawH = rowH * r.scale;
    const drawW = w * r.scale;
    const ry = y + r.y - (drawH - rowH) * 0.5;
    const rx = x;

    ctx.globalAlpha = r.alpha;
    drawOrdBacking(ctx, theme, rx, ry, drawW, drawH, 'left');
    if (r.isSelf) {
      ctx.fillStyle = hexToRgba(theme.accent, 0.22);
      ctx.fillRect(rx, ry, drawW, drawH);
      ctx.fillStyle = theme.accent;
      ctx.fillRect(rx, ry, 4, drawH);
    }
    if (r.climbFlash > 0.03 || r.dropFlash > 0.03) {
      const up = r.climbFlash >= r.dropFlash;
      const g = Math.max(r.climbFlash, r.dropFlash);
      ctx.fillStyle = up
        ? `rgba(74, 222, 128, ${(g * 0.26).toFixed(3)})`
        : `rgba(248, 113, 113, ${(g * 0.26).toFixed(3)})`;
      ctx.fillRect(rx, ry, drawW, drawH);
      ctx.fillStyle = up ? '#4ADE80' : '#F87171';
      ctx.fillRect(rx, ry, 4, drawH);
    }

    const avSize = Math.max(22, drawH - 12);
    const avX = rx + 10;
    const avY = ry + (drawH - avSize) * 0.5;
    drawLeaderboardAvatar(
      ctx,
      r.avatarUrl,
      r.isSelf ? c.playerAvatarImg : null,
      r.name,
      avX,
      avY,
      avSize,
      Math.min(6, avSize * 0.2),
      r.isSelf ? theme.accent : '#94A3B8',
      c.traceRoundedRect,
      c.onAssetReady,
    );

    const textX = avX + avSize + 9;
    ctx.save();
    ctx.font = `600 14px ${theme.bodyFont}`;
    ctx.fillStyle = theme.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    c.drawTruncatedText(ctx, r.name, textX, ry + drawH * 0.34, Math.max(40, drawW - (textX - rx) - 82));
    ctx.restore();
    drawStyledText(
      ctx,
      theme,
      `${r.scoreLabel} · ${r.combo}x`,
      textX,
      ry + drawH * 0.69,
      theme.muted,
      `600 11px ${theme.numbersFont}`,
      'left',
      'middle',
    );
    drawStyledText(
      ctx,
      theme,
      `#${r.rank}`,
      rx + drawW - 12,
      ry + drawH * 0.5,
      r.climbFlash > 0.1 ? '#4ADE80' : r.dropFlash > 0.1 ? '#F87171' : r.isSelf ? theme.accent : theme.text,
      `700 14px ${theme.numbersFont}`,
      'right',
      'middle',
    );
  }
  ctx.restore();
}

function drawHitErrorUrBox(
  c: OrdRenderContext,
  theme: OrdThemeSpec,
  x: number,
  y: number,
  w: number,
  h: number,
  isCompact: boolean,
): void {
  const { ctx, state, displayUr, displayErrorAvgFrac, diff } = c;
  ctx.save();
  drawOrdBacking(ctx, theme, x, y, w, h, 'left');
  const midX = x + w * 0.5;

  if (!isCompact) {
    // Exact HIT_ERROR_UR layout (280x92): Miss / UR / 100 header + bar
    const cells = [
      { label: 'Miss', val: String(state.countMiss), color: theme.miss, cx: midX - 92, size: 22 },
      { label: 'UR', val: displayUr > 0.1 ? displayUr.toFixed(1) : '-', color: theme.text, cx: midX, size: 28 },
      { label: '100', val: String(state.count100), color: theme.ok, cx: midX + 92, size: 22 },
    ];
    for (const cell of cells) {
      drawStyledText(ctx, theme, formatLabel(theme, cell.label), cell.cx, y + 18, theme.muted, `600 11px ${theme.bodyFont}`, 'center', 'middle');
      drawStyledText(ctx, theme, cell.val, cell.cx, y + 44, cell.color, `600 ${cell.size}px ${theme.numbersFont}`, 'center', 'middle');
    }
  } else {
    drawStyledText(
      ctx,
      theme,
      `UR ${displayUr > 0.1 ? displayUr.toFixed(1) : '-'}`,
      midX,
      y + 18,
      theme.text,
      `600 15px ${theme.numbersFont}`,
      'center',
      'middle',
    );
  }

  const barW = Math.min(240, w - 32);
  const barX = midX - barW * 0.5;
  const barY = y + h - 18;
  const barH = 4;
  const win50 = Math.max(1, diff.hitWindow50 || 140);
  const win100 = Math.max(1, diff.hitWindow100 || 90);
  const win300 = Math.max(1, diff.hitWindow300 || 50);

  ctx.fillStyle = theme.meh;
  ctx.fillRect(barX, barY, barW, barH);
  const w100 = barW * Math.min(1, win100 / win50);
  ctx.fillStyle = theme.ok;
  ctx.fillRect(midX - w100 * 0.5, barY, w100, barH);
  const w300 = barW * Math.min(1, win300 / win50);
  ctx.fillStyle = theme.great;
  ctx.fillRect(midX - w300 * 0.5, barY, w300, barH);

  // Center zero tick
  ctx.fillStyle = theme.muted;
  ctx.fillRect(midX - 1, barY - 6, 2, 16);

  // Recent hit ticks with fade
  for (let i = Math.max(0, c.recentHits.length - 40); i < c.recentHits.length; i++) {
    const ev = c.recentHits[i];
    const age = (state.time - ev.time) / 3600;
    if (age < 0 || age > 1) continue;
    const frac = Math.max(-1, Math.min(1, ev.offset / win50));
    const tx = midX + frac * (barW * 0.5);
    ctx.globalAlpha = Math.max(0, 1 - age);
    ctx.fillStyle = theme.plateKind === 'paper' ? theme.text : '#ffffff';
    ctx.fillRect(tx - 1, barY - 4, 2, 12);
  }
  ctx.globalAlpha = 1;

  // Gliding average error triangle
  const avgX = midX + Math.max(-1, Math.min(1, displayErrorAvgFrac)) * (barW * 0.5);
  ctx.fillStyle = theme.accent;
  ctx.beginPath();
  ctx.moveTo(avgX - 5, barY - 10);
  ctx.lineTo(avgX + 5, barY - 10);
  ctx.lineTo(avgX, barY - 4);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawComboModule(
  c: OrdRenderContext,
  theme: OrdThemeSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const { ctx, state, map, comboPulse, comboBreakPulse } = c;
  const popProgress = Math.max(0, Math.min(1, 1 - comboPulse));
  const popCurve = theme.popOutBack ? easeOutBack(popProgress) : easeOutCubic(popProgress);
  const scale = comboPulse > 0.01 ? theme.popScale + (1 - theme.popScale) * popCurve : 1;

  ctx.save();
  drawOrdBacking(ctx, theme, x, y, w, h, 'left', comboBreakPulse);
  drawStyledText(
    ctx,
    theme,
    formatLabel(theme, 'Combo'),
    x + 18,
    y + h * 0.5,
    theme.muted,
    `600 13px ${theme.bodyFont}`,
    'left',
    'middle',
  );

  ctx.save();
  ctx.translate(x + w - 18, y + h * 0.5);
  ctx.scale(scale, scale);
  const maxC = state.maxCombo > 0 ? state.maxCombo : map.hitObjects.length;
  const valStr = `${Math.round(state.combo).toLocaleString('en-US')}`;
  const mainW = c.drawOdometerText(
    ctx,
    'ord-combo',
    valStr,
    maxC > 0 ? -52 : 0,
    0,
    28,
    'right',
    'middle',
    72,
  );
  if (maxC > 0) {
    drawStyledText(
      ctx,
      theme,
      `/ ${maxC}x`,
      0,
      2,
      theme.muted,
      `600 16px ${theme.numbersFont}`,
      'right',
      'middle',
    );
  }
  void mainW;
  ctx.restore();
  ctx.restore();
}

function drawPpModule(
  c: OrdRenderContext,
  theme: OrdThemeSpec,
  x: number,
  y: number,
  w: number,
  h: number,
  withCornerMarks = false,
): void {
  const { ctx, displayPp, displayFcPp, displayPpPulse } = c;
  ctx.save();
  drawOrdBacking(ctx, theme, x, y, w, h, 'right');
  if (withCornerMarks) {
    drawCornerBrackets(ctx, x, y, w, h, 14, 2, theme.accent);
  }
  drawStyledText(
    ctx,
    theme,
    formatLabel(theme, 'PP'),
    x + 18,
    y + h * 0.5,
    theme.muted,
    `600 13px ${theme.bodyFont}`,
    'left',
    'middle',
  );

  const pulseScale = 1 + displayPpPulse * 0.08;
  ctx.save();
  ctx.translate(x + w - 18, y + h * 0.5);
  ctx.scale(pulseScale, pulseScale);
  const fcStr = displayFcPp > 1 ? ` / ${Math.round(displayFcPp)}` : '';
  const ppStr = `${Math.round(displayPp)}`;
  drawStyledText(
    ctx,
    theme,
    ppStr,
    fcStr ? -52 : 0,
    0,
    theme.text,
    `700 ${displayPpPulse > 0.2 ? 30 : 28}px ${theme.numbersFont}`,
    'right',
    'middle',
  );
  if (fcStr) {
    drawStyledText(
      ctx,
      theme,
      fcStr,
      0,
      2,
      theme.muted,
      `600 16px ${theme.numbersFont}`,
      'right',
      'middle',
    );
  }
  ctx.restore();
  ctx.restore();
}

function drawAvatar(
  ctx: CanvasRenderingContext2D,
  theme: OrdThemeSpec,
  avatarImg: HTMLImageElement | null,
  playerName: string,
  x: number,
  y: number,
  size: number,
  missShake: number,
  traceRoundedRect: OrdRenderContext['traceRoundedRect'],
): void {
  ctx.save();
  const cx = x + size * 0.5;
  const cy = y + size * 0.5;
  ctx.translate(cx, cy);
  if (missShake > 0.02) {
    const angle = Math.sin(missShake * Math.PI * 3.5) * missShake * 0.14;
    ctx.rotate(angle);
  }
  const r = Math.min(theme.avatarRadius, size * 0.5);
  ctx.save();
  if (r > 0) {
    traceRoundedRect(ctx, -size * 0.5, -size * 0.5, size, size, r);
  } else {
    ctx.beginPath();
    ctx.rect(-size * 0.5, -size * 0.5, size, size);
  }
  ctx.clip();
  if (avatarImg && avatarImg.naturalWidth > 0) {
    ctx.drawImage(avatarImg, -size * 0.5, -size * 0.5, size, size);
  } else {
    ctx.fillStyle = theme.surfaceAlpha > 0.5 ? '#26282f' : 'rgba(20,24,32,0.85)';
    ctx.fillRect(-size * 0.5, -size * 0.5, size, size);
    ctx.fillStyle = theme.accent;
    ctx.font = `800 ${Math.round(size * 0.48)}px ${theme.displayFont}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((playerName[0] || 'P').toUpperCase(), 0, 1);
  }
  if (missShake > 0.05) {
    ctx.fillStyle = `rgba(255, 65, 65, ${(missShake * 0.48).toFixed(3)})`;
    ctx.fillRect(-size * 0.5, -size * 0.5, size, size);
  }
  ctx.restore();
  ctx.restore();
}

function drawShowcaseHud(c: OrdRenderContext): void {
  const { ctx, map, state, displaySr, displayBpm, displayScore, displayAcc, displaySongProg, gradeText, smoothRankColor, settings } = c;
  const theme = ORD_THEMES.director;

  // 1. Broadcast map-info bar: {x:460, y:0, w:1000, h:120}, band 66px
  const e0 = staggerEnter(c.enterEase, 0);
  ctx.save();
  ctx.globalAlpha = e0;
  ctx.translate(0, (1 - e0) * -18);
  const bx = 460;
  const bw = 1000;
  const bandH = 66;
  ctx.fillStyle = hexToRgba(theme.surface, theme.surfaceAlpha);
  ctx.fillRect(bx, 0, bw, bandH);
  ctx.fillStyle = theme.border;
  ctx.fillRect(bx, bandH, bw, 1);
  // Subtle progress line along bottom of band
  ctx.fillStyle = theme.accent;
  ctx.fillRect(bx, bandH - 2, bw * Math.max(0, Math.min(1, displaySongProg)), 2);

  // Left items: Stars, BPM, Mods
  drawStyledText(ctx, theme, 'STARS', bx + 40, 18, theme.muted, `600 11px ${theme.bodyFont}`, 'left', 'middle');
  drawStyledText(ctx, theme, `${displaySr.toFixed(2)}★`, bx + 40, 46, theme.text, `600 28px ${theme.numbersFont}`, 'left', 'middle');

  drawStyledText(ctx, theme, 'BPM', bx + 190, 18, theme.muted, `600 11px ${theme.bodyFont}`, 'left', 'middle');
  drawStyledText(ctx, theme, `${Math.round(displayBpm)}`, bx + 190, 46, theme.accent, `600 28px ${theme.numbersFont}`, 'left', 'middle');

  // Center avatar / beatmap cover 88x88 at y=6
  drawAvatar(ctx, theme, c.playerAvatarImg ?? c.bgImage, c.playerName, bx + bw * 0.5 - 44, 6, 88, c.hitPulseMiss, c.traceRoundedRect);
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = 2;
  ctx.strokeRect(bx + bw * 0.5 - 44, 6, 88, 88);
  drawStyledText(ctx, theme, c.playerName, bx + bw * 0.5, 110, theme.text, `700 20px ${theme.displayFont}`, 'center', 'middle');

  // Mods badges
  if (settings.mods.length > 0) {
    drawStyledText(ctx, theme, 'MODS', bx + 268, 18, theme.muted, `600 11px ${theme.bodyFont}`, 'left', 'middle');
    drawStyledText(ctx, theme, settings.mods.join(' '), bx + 268, 46, theme.text, `600 20px ${theme.numbersFont}`, 'left', 'middle');
  }

  // Right items: Score, Accuracy + Grade
  drawStyledText(ctx, theme, 'SCORE', bx + bw - 190, 18, theme.muted, `600 11px ${theme.bodyFont}`, 'right', 'middle');
  drawStyledText(ctx, theme, Math.round(displayScore).toLocaleString('en-US'), bx + bw - 190, 46, theme.text, `600 28px ${theme.numbersFont}`, 'right', 'middle');

  drawStyledText(ctx, theme, 'ACC', bx + bw - 40, 18, theme.muted, `600 11px ${theme.bodyFont}`, 'right', 'middle');
  drawStyledText(ctx, theme, `${(displayAcc * 100).toFixed(2)}%`, bx + bw - 78, 46, theme.text, `600 26px ${theme.numbersFont}`, 'right', 'middle');
  drawStyledText(ctx, theme, gradeText, bx + bw - 40, 46, smoothRankColor, `800 ${Math.round(28 + c.rankPopAnim * 6)}px ${theme.displayFont}`, 'right', 'middle');
  ctx.restore();

  // 2. Strain Graph: {x:0, y:139.125, w:315, h:196.875}
  const e1 = staggerEnter(c.enterEase, 1);
  ctx.save();
  ctx.globalAlpha = e1;
  ctx.translate((1 - e1) * -22, 0);
  drawStrainGraph(ctx, theme, 0, 139.125, 315, 196.875, map, displaySongProg, true);
  ctx.restore();

  // 3. Leaderboard: {x:0, y:350, w:315, h:408}
  const e2 = staggerEnter(c.enterEase, 2);
  ctx.save();
  ctx.globalAlpha = e2;
  ctx.translate((1 - e2) * -22, 0);
  drawLeaderboard(c, theme, 0, 350, 315, 408);
  ctx.restore();

  // 4. Keys Trail: {x:1605, y:406, w:315, h:84}
  const e3 = staggerEnter(c.enterEase, 3);
  ctx.save();
  ctx.globalAlpha = e3;
  ctx.translate((1 - e3) * 22, 0);
  drawKeysTrail(c, theme, 1605, 406, 315, 84);
  ctx.restore();

  // 5. Bottom Trio: Combo {580,996,220,64}, HitError UR {820,972,280,92}, PP {1120,996,220,64}
  const e4 = staggerEnter(c.enterEase, 4);
  ctx.save();
  ctx.globalAlpha = e4;
  ctx.translate(0, (1 - e4) * 18);
  drawComboModule(c, theme, 580, 996, 220, 64);
  drawHitErrorUrBox(c, theme, 820, 972, 280, 92, false);
  drawPpModule(c, theme, 1120, 996, 220, 64, true);
  ctx.restore();

  void state;
}

function drawStablePlusHud(c: OrdRenderContext): void {
  const { ctx, diff, displayHp, displayScore, displayAcc, displayUr, displayErrorAvgFrac, displaySongProg, gradeText, smoothRankColor } = c;
  const theme = ORD_THEMES.classic;

  // Classic Top-Left Health Bar
  ctx.save();
  drawHealthBar(ctx, theme, 24, 18, 620, 32, displayHp, c.state.time);

  // Classic Top-Right Score & Acc
  drawStyledText(
    ctx,
    theme,
    Math.round(displayScore).toLocaleString('en-US').padStart(8, '0'),
    1896,
    46,
    '#ffffff',
    `700 44px ${theme.numbersFont}`,
    'right',
    'middle',
  );
  drawStyledText(
    ctx,
    theme,
    `${(displayAcc * 100).toFixed(2)}%`,
    1896,
    92,
    '#ffffff',
    `600 28px ${theme.numbersFont}`,
    'right',
    'middle',
  );
  // Corner Progress Pie
  ctx.beginPath();
  ctx.arc(1712, 92, 14, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(1712, 92);
  ctx.arc(1712, 92, 13, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * Math.max(0, Math.min(1, displaySongProg)));
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  // pp.plain at exact {x:1736, y:136, w:170, h:52}
  drawStyledText(
    ctx,
    theme,
    `${Math.round(c.displayPp)}pp`,
    1902,
    162,
    '#ffffff',
    `700 ${Math.round(36 + c.displayPpPulse * 4)}px ${theme.numbersFont}`,
    'right',
    'middle',
  );
  if (c.displayFcPp > 1) {
    drawStyledText(
      ctx,
      theme,
      `FC ${Math.round(c.displayFcPp)}pp`,
      1902,
      196,
      theme.muted,
      `600 18px ${theme.numbersFont}`,
      'right',
      'middle',
    );
  }

  // Bottom-Left Combo
  const popP = Math.max(0, Math.min(1, 1 - c.comboPulse));
  const popS = c.comboPulse > 0.01 ? 1.15 - 0.15 * easeOutCubic(popP) : 1;
  ctx.save();
  ctx.translate(32, 1020);
  ctx.scale(popS, popS);
  drawStyledText(ctx, theme, `${Math.round(c.state.combo)}x`, 0, 0, c.comboBreakPulse > 0.1 ? '#ff6b6b' : '#ffffff', `700 58px ${theme.numbersFont}`, 'left', 'middle');
  ctx.restore();

  // Exact hitError.game from hit-error-game.ts: {x:625, y:1053, w:670, h:27}
  const heX = 625;
  const heY = 1053;
  const heW = 670;
  const heH = 27;
  const unit = 2.25;
  const win50 = Math.max(1, diff.hitWindow50 || 140);
  const win100 = Math.max(1, diff.hitWindow100 || 90);
  const win300 = Math.max(1, diff.hitWindow300 || 50);
  const barW = Math.min(heW - 220, unit * win50);
  const left = heX + (heW - barW) * 0.5;
  const mid = heX + heW * 0.5;
  const bandH = 3 * unit;
  const bandY = heY + (heH - bandH) * 0.5;

  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(left, heY, barW, heH);
  ctx.fillStyle = theme.meh;
  ctx.fillRect(left, bandY, barW, bandH);
  const w100 = barW * Math.min(1, win100 / win50);
  ctx.fillStyle = theme.ok;
  ctx.fillRect(mid - w100 * 0.5, bandY, w100, bandH);
  const w300 = barW * Math.min(1, win300 / win50);
  ctx.fillStyle = theme.great;
  ctx.fillRect(mid - w300 * 0.5, bandY, w300, bandH);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(mid - 1, heY, 2, heH);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = Math.max(0, c.recentHits.length - 50); i < c.recentHits.length; i++) {
    const ev = c.recentHits[i];
    const age = (c.state.time - ev.time) / 4000;
    if (age < 0 || age > 1) continue;
    const mx = mid + Math.max(-1, Math.min(1, ev.offset / win50)) * (barW * 0.5);
    ctx.globalAlpha = Math.max(0, (1 - age) * 0.45);
    ctx.fillStyle = ev.judgement === 300 ? theme.great : ev.judgement === 100 ? theme.ok : theme.meh;
    ctx.fillRect(mx - 2, heY, 4, heH);
  }
  ctx.restore();

  const avgX = mid + Math.max(-1, Math.min(1, displayErrorAvgFrac)) * (barW * 0.5);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(avgX - 7, heY);
  ctx.lineTo(avgX + 7, heY);
  ctx.lineTo(avgX, heY + 7);
  ctx.closePath();
  ctx.fill();

  drawStyledText(
    ctx,
    theme,
    `UR ${displayUr > 0.1 ? displayUr.toFixed(2) : '-'}`,
    left + barW + 10,
    heY + heH - 11,
    '#ffffff',
    `600 15px ${theme.numbersFont}`,
    'left',
    'middle',
  );

  // Grade badge near score
  drawStyledText(ctx, theme, gradeText, 1666, 92, smoothRankColor, `800 32px ${theme.displayFont}`, 'center', 'middle');
  // Compact K1/K2 trail
  drawKeysTrail(c, theme, 1604, 396, 296, 96);
  ctx.restore();
}

function drawSetHorizontalHud(c: OrdRenderContext, lookId: SetLookId): void {
  const { ctx, map, displaySr, displayBpm, displayScore, displayAcc, displayHp, displaySongProg, gradeText, smoothRankColor } = c;
  const theme = ORD_THEMES[lookId];

  // 1. Health Bar: {x:460, y:0, w:1000, h:64}
  const e0 = staggerEnter(c.enterEase, 0);
  ctx.save();
  ctx.globalAlpha = e0;
  ctx.translate(0, (1 - e0) * -14);
  drawHealthBar(ctx, theme, LAYOUT_BOXES.health.x, LAYOUT_BOXES.health.y, LAYOUT_BOXES.health.width, LAYOUT_BOXES.health.height, displayHp, c.state.time);
  ctx.restore();

  // 2. Top Row modules: Stars, BPM, Score, Accuracy
  const e1 = staggerEnter(c.enterEase, 1);
  ctx.save();
  ctx.globalAlpha = e1;
  ctx.translate(0, (1 - e1) * -12);
  // Stars
  drawOrdBacking(ctx, theme, LAYOUT_BOXES.stars.x, LAYOUT_BOXES.stars.y, LAYOUT_BOXES.stars.width, LAYOUT_BOXES.stars.height, 'left');
  drawStyledText(ctx, theme, `${displaySr.toFixed(2)}★`, LAYOUT_BOXES.stars.x + LAYOUT_BOXES.stars.width * 0.5, LAYOUT_BOXES.stars.y + 18, theme.accent, `700 18px ${theme.numbersFont}`, 'center', 'middle');
  // BPM
  drawOrdBacking(ctx, theme, LAYOUT_BOXES.bpm.x, LAYOUT_BOXES.bpm.y, LAYOUT_BOXES.bpm.width, LAYOUT_BOXES.bpm.height, 'left');
  drawStyledText(ctx, theme, `${Math.round(displayBpm)} BPM`, LAYOUT_BOXES.bpm.x + LAYOUT_BOXES.bpm.width * 0.5, LAYOUT_BOXES.bpm.y + 18, theme.text, `700 17px ${theme.numbersFont}`, 'center', 'middle');
  // Score
  drawOrdBacking(ctx, theme, LAYOUT_BOXES.score.x, LAYOUT_BOXES.score.y, LAYOUT_BOXES.score.width, LAYOUT_BOXES.score.height, 'right');
  drawStyledText(ctx, theme, Math.round(displayScore).toLocaleString('en-US'), LAYOUT_BOXES.score.x + LAYOUT_BOXES.score.width - 14, LAYOUT_BOXES.score.y + 18, theme.text, `700 18px ${theme.numbersFont}`, 'right', 'middle');
  // Accuracy + Grade
  drawOrdBacking(ctx, theme, LAYOUT_BOXES.accuracy.x, LAYOUT_BOXES.accuracy.y, LAYOUT_BOXES.accuracy.width, LAYOUT_BOXES.accuracy.height, 'right');
  drawStyledText(ctx, theme, `${(displayAcc * 100).toFixed(2)}%`, LAYOUT_BOXES.accuracy.x + 14, LAYOUT_BOXES.accuracy.y + 18, theme.text, `700 16px ${theme.numbersFont}`, 'left', 'middle');
  drawStyledText(ctx, theme, gradeText, LAYOUT_BOXES.accuracy.x + LAYOUT_BOXES.accuracy.width - 14, LAYOUT_BOXES.accuracy.y + 18, smoothRankColor, `800 ${Math.round(17 + c.rankPopAnim * 4)}px ${theme.displayFont}`, 'right', 'middle');
  ctx.restore();

  // 3. Center Player Info: {x:770, y:0, w:380, h:124}
  const e2 = staggerEnter(c.enterEase, 2);
  ctx.save();
  ctx.globalAlpha = e2;
  ctx.translate(0, (1 - e2) * -18);
  const pi = LAYOUT_BOXES.playerInfo;
  drawAvatar(ctx, theme, c.playerAvatarImg ?? c.bgImage, c.playerName, pi.x + 158, pi.y + 10, 64, c.hitPulseMiss, c.traceRoundedRect);
  drawStyledText(ctx, theme, c.playerName, pi.x + pi.width * 0.5, pi.y + 98, theme.plateKind === 'paper' ? '#e8ebed' : theme.text, `700 20px ${theme.displayFont}`, 'center', 'middle');
  ctx.restore();

  // 4. Left Column: Strain Graph & Leaderboard
  const e3 = staggerEnter(c.enterEase, 3);
  ctx.save();
  ctx.globalAlpha = e3;
  ctx.translate((1 - e3) * -22, 0);
  drawStrainGraph(ctx, theme, LAYOUT_BOXES.strainGraph.x, LAYOUT_BOXES.strainGraph.y, LAYOUT_BOXES.strainGraph.width, LAYOUT_BOXES.strainGraph.height, map, displaySongProg, true);
  drawLeaderboard(c, theme, LAYOUT_BOXES.leaderboard.x, LAYOUT_BOXES.leaderboard.y, LAYOUT_BOXES.leaderboard.width, LAYOUT_BOXES.leaderboard.height);
  ctx.restore();

  // 5. Right Column: Keys Trail + Judgements (300/100/50/X)
  const e4 = staggerEnter(c.enterEase, 4);
  ctx.save();
  ctx.globalAlpha = e4;
  ctx.translate((1 - e4) * 22, 0);
  drawKeysTrail(c, theme, LAYOUT_BOXES.keys.x, LAYOUT_BOXES.keys.y, LAYOUT_BOXES.keys.width, LAYOUT_BOXES.keys.height);

  // Horizontal Judgements module directly under Keys Trail
  const jx = LAYOUT_BOXES.keys.x;
  const jy = LAYOUT_BOXES.keys.y + LAYOUT_BOXES.keys.height + 16;
  const jw = LAYOUT_BOXES.keys.width;
  const jh = 112;
  drawOrdBacking(ctx, theme, jx, jy, jw, jh, 'right');
  const jItems: Array<{ label: string; value: number; color: string }> = [
    { label: '300', value: c.state.count300, color: theme.great },
    { label: '100', value: c.state.count100, color: theme.ok },
    { label: '50', value: c.state.count50, color: theme.meh },
    { label: 'X', value: c.state.countMiss, color: theme.danger },
  ];
  const colW = (jw - 24) / 4;
  jItems.forEach((it, idx) => {
    const cx = jx + 12 + colW * idx + colW * 0.5;
    drawStyledText(ctx, theme, it.label, cx, jy + 32, it.color, `700 13px ${theme.bodyFont}`, 'center', 'middle');
    drawStyledText(ctx, theme, String(it.value), cx, jy + 72, theme.text, `700 22px ${theme.numbersFont}`, 'center', 'middle');
  });

  // Compact Song Info + Progress module beneath judgements
  const mx = jx;
  const my = jy + jh + 14;
  const mh = 76;
  drawOrdBacking(ctx, theme, mx, my, jw, mh, 'right');
  ctx.save();
  ctx.font = `700 14px ${theme.displayFont}`;
  ctx.fillStyle = theme.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  c.drawTruncatedText(ctx, map.metadata.title, mx + 14, my + 24, jw - 28);
  ctx.font = `500 11px ${theme.bodyFont}`;
  ctx.fillStyle = theme.muted;
  c.drawTruncatedText(ctx, `${map.metadata.artist} · [${map.metadata.version}]`, mx + 14, my + 44, jw - 28);
  ctx.restore();
  ctx.fillStyle = hexToRgba(theme.muted, 0.25);
  ctx.fillRect(mx + 14, my + 60, jw - 28, 4);
  ctx.fillStyle = theme.accent;
  ctx.fillRect(mx + 14, my + 60, (jw - 28) * Math.max(0, Math.min(1, displaySongProg)), 4);
  ctx.restore();

  // 6. Bottom Row: Combo, Hit Error UR, PP
  const e5 = staggerEnter(c.enterEase, 5);
  ctx.save();
  ctx.globalAlpha = e5;
  ctx.translate(0, (1 - e5) * 18);
  drawComboModule(c, theme, LAYOUT_BOXES.combo.x, LAYOUT_BOXES.combo.y, LAYOUT_BOXES.combo.width, LAYOUT_BOXES.combo.height);
  drawHitErrorUrBox(c, theme, LAYOUT_BOXES.hitError.x, LAYOUT_BOXES.hitError.y, LAYOUT_BOXES.hitError.width, LAYOUT_BOXES.hitError.height, true);
  drawPpModule(c, theme, LAYOUT_BOXES.pp.x, LAYOUT_BOXES.pp.y, LAYOUT_BOXES.pp.width, LAYOUT_BOXES.pp.height, false);
  ctx.restore();

  // Subtle horizontal source credit
  ctx.save();
  ctx.font = '600 11px "JetBrains Mono", monospace';
  ctx.fillStyle = hexToRgba(theme.text, 0.34);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`osu-replay-director · ${lookId.toUpperCase()}`, 18, 1068);
  ctx.restore();
}

function drawSetVerticalHud(c: OrdRenderContext, lookId: SetLookId): void {
  const { ctx, map, displaySr, displayBpm, displayAcc, displayHp, displaySongProg, gradeText, smoothRankColor } = c;
  const theme = ORD_THEMES[lookId];
  const hb = VERTICAL_HEALTH_BOX[lookId];

  // Top Header (Map Info & Player Info above playfield y=467)
  drawOrdBacking(ctx, theme, 72, 72, 936, 130, 'left');
  drawAvatar(ctx, theme, c.playerAvatarImg ?? c.bgImage, c.playerName, 96, 97, 80, c.hitPulseMiss, c.traceRoundedRect);
  ctx.save();
  ctx.font = `700 28px ${theme.displayFont}`;
  ctx.fillStyle = theme.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  c.drawTruncatedText(ctx, `${map.metadata.artist} - ${map.metadata.title}`, 196, 120, 780);
  ctx.restore();
  drawStyledText(ctx, theme, `[${map.metadata.version}]  ·  ${displaySr.toFixed(2)}★  ·  ${Math.round(displayBpm)} BPM`, 196, 160, theme.muted, `600 18px ${theme.bodyFont}`, 'left', 'middle');

  // Health Bar at exact vertical y
  drawHealthBar(ctx, theme, hb.x, hb.y, hb.width, hb.height, displayHp, c.state.time);

  // Hit Error Bar at VERTICAL_HIT_ERROR {x:200, y:1183, width:680}
  drawHitErrorUrBox(c, theme, 200, 1183, 680, 74, true);

  // Combo & PP row
  drawComboModule(c, theme, 72, 1320, 444, 90);
  drawPpModule(c, theme, 564, 1320, 444, 90, false);

  // Accuracy badge row
  const accBox = lookId === 'arc' || lookId === 'visor' || lookId === 'facet'
    ? { x: 200, y: 1516, w: 260, h: 72 }
    : { x: 620, y: 1514, w: 260, h: 72 };
  drawOrdBacking(ctx, theme, accBox.x, accBox.y, accBox.w, accBox.h, 'left');
  drawStyledText(ctx, theme, `${(displayAcc * 100).toFixed(2)}%`, accBox.x + 22, accBox.y + 36, theme.text, `700 28px ${theme.numbersFont}`, 'left', 'middle');
  drawStyledText(ctx, theme, gradeText, accBox.x + accBox.w - 22, accBox.y + 36, smoothRankColor, `800 30px ${theme.displayFont}`, 'right', 'middle');

  // Strain Graph at exact VERTICAL_STRAIN {x:72, y:1650, w:936, h:130}
  drawStrainGraph(ctx, theme, 72, 1650, 936, 130, map, displaySongProg, false);
}

export function drawOrdPresetHud(c: OrdRenderContext): void {
  const { ctx, w, h, preset } = c;
  const isVertical = preset.endsWith('-vertical');
  const refW = isVertical ? 1080 : 1920;
  const refH = isVertical ? 1920 : 1080;
  const scale = Math.min(w / refW, h / refH);
  const ox = (w - refW * scale) * 0.5;
  const oy = (h - refH * scale) * 0.5;

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);

  if (preset === 'ord-stable-plus') {
    drawStablePlusHud(c);
  } else if (preset === 'ord-showcase') {
    drawShowcaseHud(c);
  } else {
    const rawLook = preset.replace(/^ord-/, '').replace(/-vertical$/, '');
    const validLooks: readonly SetLookId[] = ['arc', 'block', 'hairline', 'arcade', 'riso', 'visor', 'facet'];
    const lookId: SetLookId = (validLooks as readonly string[]).includes(rawLook) ? (rawLook as SetLookId) : 'arc';
    if (isVertical) drawSetVerticalHud(c, lookId);
    else drawSetHorizontalHud(c, lookId);
  }

  ctx.restore();
}
