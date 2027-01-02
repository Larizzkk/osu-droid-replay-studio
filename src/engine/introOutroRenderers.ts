import type {
  BeatmapData,
  IntroStyleId,
  ModKey,
  OutroStyleId,
  RenderSettings,
  ReplayData,
  SkinAssets,
} from '../types/osu';
import type { ComputedDifficulty } from './osuParser';
import { MOD_ICON_MAP, getBundledModIconImage } from './modIcons';
import { getBundledClientImage } from './clientAssets';

export interface IntroRenderContext {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  prog: number;
  style: IntroStyleId;
  map: BeatmapData;
  diff: ComputedDifficulty;
  settings: RenderSettings;
  replay: ReplayData | null;
  useRealReplay: boolean;
  bgImage: HTMLImageElement | null;
  blurredBgCanvas: HTMLCanvasElement | null;
  playerAvatarImg: HTMLImageElement | null;
  skin: SkinAssets;
  estSr: number;
  durationMs: number;
  onAssetReady?: () => void;
  getImageLogicalSize?: (key: string, img: ImageBitmap | HTMLImageElement) => { w: number; h: number };
}

export interface OutroComputedStats {
  playerName: string;
  timestamp: number;
  score: number;
  maxCombo: number;
  maxComboMap: number;
  accuracy: number;
  count300: number;
  count100: number;
  count50: number;
  countMiss: number;
  countGeki: number;
  countKatu: number;
  gradeLetter: string;
  smallGradeKey: string;
  isPerfect: boolean;
  sr: number;
  pp: number;
  maxPp: number;
  ppUnit: 'dpp' | 'pp';
  ur: number;
  negErr: number;
  posErr: number;
  hitOffsets: number[];
  hpGraph: Array<{ time: number; hp: number }>;
  sliderTicks: [number, number];
  sliderRepeats: [number, number];
  sliderEnds: [number, number];
  durationMs: number;
}

export interface OutroRenderContext {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  prog: number;
  style: OutroStyleId;
  map: BeatmapData;
  diff: ComputedDifficulty;
  settings: RenderSettings;
  stats: OutroComputedStats;
  bgImage: HTMLImageElement | null;
  blurredBgCanvas: HTMLCanvasElement | null;
  playerAvatarImg: HTMLImageElement | null;
  skin: SkinAssets;
  onAssetReady?: () => void;
  drawScoreSprites?: (
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    heightPx: number,
    align: 'left' | 'right' | 'center',
    fixedCell?: boolean,
  ) => { drawn: boolean; width: number };
  getImageLogicalSize?: (key: string, img: ImageBitmap | HTMLImageElement) => { w: number; h: number };
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const easeOutQuad = (t: number): number => {
  const x = clamp01(t);
  return x * (2 - x);
};
const easeOutCubic = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);
const easeOutQuint = (t: number): number => 1 - Math.pow(1 - clamp01(t), 5);
const easeOutPow10 = (t: number): number => 1 - Math.pow(1 - clamp01(t), 10);
const easeOutBack = (t: number, s = 1.70158): number => {
  const x = clamp01(t);
  const c3 = s + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + s * Math.pow(x - 1, 2);
};

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawTruncated(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
): void {
  if (maxWidth <= 8) return;
  if (ctx.measureText(text).width <= maxWidth) {
    ctx.fillText(text, x, y);
    return;
  }
  const ell = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + ell).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  ctx.fillText(text.slice(0, lo) + ell, x, y);
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | HTMLCanvasElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
  zoom = 1,
): void {
  if (!img) return;
  const iw = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
  const ih = img instanceof HTMLImageElement ? img.naturalHeight : img.height;
  if (!iw || !ih) return;
  const ratio = Math.max(w / iw, h / ih) * zoom;
  const dw = iw * ratio;
  const dh = ih * ratio;
  ctx.drawImage(img, x + (w - dw) * 0.5, y + (h - dh) * 0.5, dw, dh);
}

function drawFullBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  bgImage: HTMLImageElement | null,
  blurredBgCanvas: HTMLCanvasElement | null,
  dimAlpha: number,
  useBlur = true,
  zoom = 1,
): void {
  ctx.fillStyle = '#070609';
  ctx.fillRect(0, 0, w, h);
  if (useBlur && blurredBgCanvas && blurredBgCanvas.width > 0) {
    drawCoverImage(ctx, blurredBgCanvas, 0, 0, w, h, zoom);
  } else if (bgImage && bgImage.naturalWidth > 0) {
    drawCoverImage(ctx, bgImage, 0, 0, w, h, zoom);
  }
  if (dimAlpha > 0.002) {
    ctx.fillStyle = `rgba(0, 0, 0, ${clamp01(dimAlpha).toFixed(4)})`;
    ctx.fillRect(0, 0, w, h);
  }
}

function getTexSize(
  tex: ImageBitmap | HTMLImageElement,
  key: string,
  skin: SkinAssets,
  getLogical?: (key: string, img: ImageBitmap | HTMLImageElement) => { w: number; h: number },
): { w: number; h: number } {
  if (skin.images[key] && getLogical) return getLogical(key, tex);
  const w = (tex instanceof HTMLImageElement ? tex.naturalWidth : tex.width) || 1;
  const h = (tex instanceof HTMLImageElement ? tex.naturalHeight : tex.height) || 1;
  return { w, h };
}

function drawPlayerAvatarBox(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  skin: SkinAssets,
  onAssetReady: (() => void) | undefined,
  playerName: string,
  x: number,
  y: number,
  size: number,
  radius: number,
  ringColor?: string,
): void {
  const avatar = img && img.complete && img.naturalWidth > 0 ? img : getBundledClientImage('emptyavatar', onAssetReady);
  ctx.save();
  roundRectPath(ctx, x, y, size, size, radius);
  ctx.fillStyle = '#18181D';
  ctx.fill();
  ctx.clip();
  if (avatar && avatar.naturalWidth > 0) {
    drawCoverImage(ctx, avatar, x, y, size, size, 1);
  } else {
    ctx.fillStyle = '#FAF4F7';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(size * 0.45)}px "Exo 2", sans-serif`;
    ctx.fillText((playerName.trim()[0] || 'O').toUpperCase(), x + size * 0.5, y + size * 0.52);
  }
  ctx.restore();
  if (ringColor) {
    ctx.save();
    roundRectPath(ctx, x, y, size, size, radius);
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = Math.max(1.5, size * 0.035);
    ctx.stroke();
    ctx.restore();
  }
}

function drawModIconsRow(
  ctx: CanvasRenderingContext2D,
  mods: ModKey[],
  skin: SkinAssets,
  onAssetReady: (() => void) | undefined,
  x: number,
  y: number,
  iconSize: number,
  stepOrGap: number,
  align: 'left' | 'center' | 'right' = 'left',
  accentColor = '#8e9aff',
  overlapMode = false,
): void {
  const visible = mods.filter((m) => Boolean(MOD_ICON_MAP[m]) || m.length > 0);
  if (visible.length === 0) return;
  const step = overlapMode ? Math.max(iconSize * 0.44, iconSize - stepOrGap) : iconSize + stepOrGap;
  const totalW = iconSize + Math.max(0, visible.length - 1) * step;
  let mx = align === 'center' ? x - totalW * 0.5 : align === 'right' ? x - totalW : x;

  for (let i = 0; i < visible.length; i++) {
    const mod = visible[i];
    const imgKey = MOD_ICON_MAP[mod];
    const modImg = imgKey
      ? skin.images[imgKey] ?? getBundledModIconImage(imgKey, onAssetReady)
      : undefined;
    if (modImg) {
      ctx.drawImage(modImg, mx, y, iconSize, iconSize * 0.94);
    } else {
      roundRectPath(ctx, mx, y + iconSize * 0.14, iconSize, iconSize * 0.68, iconSize * 0.16);
      ctx.fillStyle = 'rgba(18, 18, 22, 0.88)';
      ctx.fill();
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = Math.max(1, iconSize * 0.05);
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.max(9, Math.round(iconSize * 0.34))}px "JetBrains Mono", monospace`;
      ctx.fillText(mod, mx + iconSize * 0.5, y + iconSize * 0.49);
    }
    mx += step;
  }
}

// Exact ppy/osu OsuColour.ForRank & ForRankClassic
function getLazerRankColor(grade: string): string {
  switch (grade) {
    case 'X':
    case 'XH':
      return '#de31ae';
    case 'S':
    case 'SH':
      return '#02b5c3';
    case 'A':
      return '#88da20';
    case 'B':
      return '#e3b130';
    case 'C':
      return '#ff8e5d';
    case 'D':
    default:
      return '#ff5a5a';
  }
}

function getClassicRankColor(grade: string): string {
  switch (grade) {
    case 'XH':
      return '#b6b6b6';
    case 'X':
      return '#ffac12';
    case 'SH':
      return '#848484';
    case 'S':
      return '#ff7930';
    case 'A':
      return '#66d80c';
    case 'B':
      return '#0367ee';
    case 'C':
      return '#c017df';
    case 'D':
    default:
      return '#dd0011';
  }
}

// Exact ppy/osu StarRatingDisplay color mapping
function getStarRatingColor(sr: number): string {
  if (sr < 2.0) return '#4FC0FF';
  if (sr < 2.7) return '#4FFFD5';
  if (sr < 4.0) return '#7CFF4F';
  if (sr < 5.3) return '#F6F05C';
  if (sr < 6.5) return '#FF8068';
  if (sr < 8.0) return '#FF4E6F';
  return '#6563DE';
}

function formatGradeLabel(gradeLetter: string): string {
  if (gradeLetter === 'XH' || gradeLetter === 'X') return 'SS';
  if (gradeLetter === 'SH') return 'S';
  return gradeLetter;
}

function formatDurationMMSS(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatDateYMDHMS(ts: number, dash = false): string {
  const d = new Date(ts > 0 ? ts : Date.now());
  const p = (n: number) => String(n).padStart(2, '0');
  const sep = dash ? '-' : '/';
  return `${d.getFullYear()}${sep}${p(d.getMonth() + 1)}${sep}${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function drawDanserTriangles(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  prog: number,
  palette: string[],
  maxTriangles = 40,
): void {
  const scale = Math.min(w / 1280, h / 720);
  ctx.save();
  for (let i = 0; i < maxTriangles; i++) {
    const r1 = ((i * 9301 + 49297) % 233280) / 233280;
    const r2 = ((i * 7919 + 12345) % 99991) / 99991;
    const r3 = ((i * 3571 + 2911) % 65521) / 65521;
    const size = (44 + r3 * 116) * scale;
    const px = r1 * w;
    const speed = 90 + r3 * 190;
    const py = (((r2 * (h + size * 2) - prog * speed) % (h + size * 2)) + (h + size * 2)) % (h + size * 2) - size;
    ctx.fillStyle = palette[i % palette.length];
    ctx.globalAlpha = 0.06 + r3 * 0.12;
    ctx.beginPath();
    ctx.moveTo(px, py - size * 0.577);
    ctx.lineTo(px + size * 0.5, py + size * 0.289);
    ctx.lineTo(px - size * 0.5, py + size * 0.289);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

// Shared exact osu!stable / danser-go / Droid-Render HP polyline graph using official ranking-graph.png
function drawRankingHpGraph(
  ctx: CanvasRenderingContext2D,
  hpGraph: Array<{ time: number; hp: number }>,
  gx: number,
  gy: number,
  graphScale: number,
  skin: SkinAssets,
  onAssetReady: (() => void) | undefined,
  getLogical?: (key: string, img: ImageBitmap | HTMLImageElement) => { w: number; h: number },
): void {
  const frameTex = skin.images['ranking-graph'] ?? getBundledClientImage('ranking-graph', onAssetReady);
  const gw = 308 * graphScale;
  const gh = 156 * graphScale;
  if (frameTex) {
    const { w: lw, h: lh } = getTexSize(frameTex, 'ranking-graph', skin, getLogical);
    ctx.drawImage(frameTex, gx, gy, lw * graphScale, lh * graphScale);
  } else {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(gx, gy, gw, gh);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = Math.max(1, 1.5 * graphScale);
    ctx.strokeRect(gx, gy, gw, gh);
  }

  if (hpGraph.length < 2) return;
  const begin = hpGraph[0].time;
  const span = Math.max(1, hpGraph[hpGraph.length - 1].time - begin);
  const px = (t: number) => gx + graphScale * (8 + (298 * (t - begin)) / span);
  const py = (hp: number) => gy + graphScale * (8 + 137.6 * (1 - clamp01(hp)));

  ctx.save();
  ctx.lineWidth = Math.max(1.5, 2 * graphScale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i + 1 < hpGraph.length; i++) {
    const a = hpGraph[i];
    const b = hpGraph[i + 1];
    ctx.strokeStyle = (a.hp + b.hp) * 0.5 > 0.5 ? '#33FF33' : '#FF3333';
    ctx.beginPath();
    ctx.moveTo(px(a.time), py(a.hp));
    ctx.lineTo(px(b.time), py(b.hp));
    ctx.stroke();
  }
  ctx.restore();
}

// 1:1 Wieku/danser-go ranking.go & osu!stable PC RankingPanel (v2.0+ 768p coordinate space)
function drawClassicRankingPanel(
  rc: OutroRenderContext,
  options: {
    showDanserStatsBox: boolean;
    showPpBottomRight: boolean;
  },
): void {
  const { ctx, w, h, prog, map, diff, settings, stats, bgImage, skin, onAssetReady, drawScoreSprites, getImageLogicalSize } = rc;
  const s = h / 768;
  const scaledW = w / s;
  const enter = easeOutCubic(prog / 0.16);
  const markT = Math.min(1, prog * 2.1);
  const dateStr = formatDateYMDHMS(stats.timestamp, options.showDanserStatsBox);

  // danser draws map background at 0.75 brightness
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);
  if (bgImage && bgImage.naturalWidth > 0) {
    drawCoverImage(ctx, bgImage, 0, 0, w, h, 1);
  }
  ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.globalAlpha = enter;

  const getClientTex = (key: string) =>
    skin.images[key] ?? skin.images[key.toLowerCase()] ?? getBundledClientImage(key, onAssetReady);

  const drawNum = (
    text: string,
    x768: number,
    y768: number,
    h768: number,
    align: 'left' | 'right' | 'center' = 'left',
    fixedCell = false,
  ) => {
    const dx = x768 * s;
    const dy = y768 * s;
    const dh = h768 * s;
    if (drawScoreSprites) {
      const res = drawScoreSprites(ctx, text, dx, dy, dh, align, fixedCell);
      if (res.drawn) return;
    }
    ctx.textAlign = align;
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(dh * 0.9)}px "Exo 2", sans-serif`;
    ctx.fillText(text, dx, dy);
  };

  // Exact constants from Wieku/danser-go ranking.go:
  // img1=64, img2=384, text1=128, text2=448, row1=256, row2=352, row3=448, row4=512
  const panelTex = getClientTex('ranking-panel');
  if (panelTex) {
    const { w: pw, h: ph } = getTexSize(panelTex, 'ranking-panel', skin, getImageLogicalSize);
    ctx.drawImage(panelTex, 0, 102 * s, pw * s, ph * s);
  } else {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
    ctx.fillRect(0, 102 * s, 622 * s, 505 * s);
  }

  // fnt.DrawOrigin(batch, 220/0.625=352, 94/0.625=150.4, vector.Centre, fnt.GetSize()*1.3, true, panel.score)
  drawNum(String(Math.max(0, Math.round(stats.score))).padStart(8, '0'), 352, 127.4, 46, 'center', true);

  const drawHitRow = (
    primaryKey: string,
    fallbackKey: string,
    fallbackLabel: string,
    fallbackCol: string,
    cx: number,
    cy: number,
    val: number,
    tx: number,
  ) => {
    const tex = skin.images[primaryKey] ?? skin.images[fallbackKey];
    if (tex) {
      const useKey = skin.images[primaryKey] ? primaryKey : fallbackKey;
      const { w: iw, h: ih } = getTexSize(tex, useKey, skin, getImageLogicalSize);
      const fit = Math.min(1, 74 / Math.max(1, ih));
      const dw = iw * fit * s;
      const dh = ih * fit * s;
      ctx.drawImage(tex, cx * s - dw * 0.5, cy * s - dh * 0.5, dw, dh);
    } else {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = fallbackCol;
      ctx.font = `800 ${Math.round(32 * s)}px "Exo 2", sans-serif`;
      ctx.fillText(fallbackLabel, cx * s, cy * s);
    }
    drawNum(`${val}x`, tx, cy - 20, 40, 'left', false);
  };

  drawHitRow('hit300', 'hit300', '300', '#66CCFF', 64, 256, stats.count300, 128);
  drawHitRow('hit100', 'hit100', '100', '#88DA20', 64, 352, stats.count100, 128);
  drawHitRow('hit50', 'hit50', '50', '#FFCC22', 64, 448, stats.count50, 128);
  drawHitRow('hit300g', 'hit300', '300g', '#FFDD55', 384, 256, stats.countGeki, 448);
  drawHitRow('hit100k', 'hit100', '100k', '#88DA20', 384, 352, stats.countKatu, 448);
  drawHitRow('hit0', 'hit0', '×', '#FF5A5A', 384, 448, stats.countMiss, 448);

  // ranking-maxcombo at (8, 480) & text1 - 104 = 24, row4 + 16 = 528
  const comboTex = getClientTex('ranking-maxcombo');
  if (comboTex) {
    const { w: lw, h: lh } = getTexSize(comboTex, 'ranking-maxcombo', skin, getImageLogicalSize);
    ctx.drawImage(comboTex, 8 * s, 480 * s, lw * s, lh * s);
  }
  drawNum(`${stats.maxCombo}x`, 24, 528, 42, 'left', false);

  // ranking-accuracy at (291, 480) & text2 - 137.6 = 310.4, row4 + 16 = 528
  const accTex = getClientTex('ranking-accuracy');
  if (accTex) {
    const { w: lw, h: lh } = getTexSize(accTex, 'ranking-accuracy', skin, getImageLogicalSize);
    ctx.drawImage(accTex, 291 * s, 480 * s, lw * s, lh * s);
  }
  drawNum(`${(stats.accuracy * 100).toFixed(2)}%`, 310.4, 528, 42, 'left', false);

  // ranking-perfect centered at (416, 688) drawn at z=0 before ranking-graph (z=2) per danser ranking.go
  if (stats.isPerfect) {
    const perfTex = getClientTex('ranking-perfect');
    if (perfTex) {
      const { w: lw, h: lh } = getTexSize(perfTex, 'ranking-perfect', skin, getImageLogicalSize);
      ctx.drawImage(perfTex, (416 - lw * 0.5) * s, (688 - lh * 0.5) * s, lw * s, lh * s);
    }
  }

  // ranking-graph at (256, 608)
  drawRankingHpGraph(ctx, stats.hpGraph, 256 * s, 608 * s, s, skin, onAssetReady, getImageLogicalSize);

  // Top black bar rTop: (0, 0, ScaledWidth, 96), alpha 0.8
  ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
  ctx.fillRect(0, 0, w, 96 * s);

  const titleTex = getClientTex('ranking-title');
  if (titleTex) {
    const { w: lw, h: lh } = getTexSize(titleTex, 'ranking-title', skin, getImageLogicalSize);
    ctx.drawImage(titleTex, (scaledW - 32 - lw) * s, 0, lw * s, lh * s);
  }

  const topMaxW = Math.max(240, (scaledW - 360) * s);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `500 ${Math.round(28 * s)}px "Onest", "Ubuntu", sans-serif`;
  drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title} [${map.metadata.version}]`, 5 * s, 4 * s, topMaxW);
  ctx.font = `400 ${Math.round(21 * s)}px "Onest", "Ubuntu", sans-serif`;
  drawTruncated(ctx, `Beatmap by ${map.metadata.creator}`, 5 * s, 35 * s, topMaxW);
  drawTruncated(ctx, `Played by ${stats.playerName} on ${dateStr}`, 5 * s, 60 * s, topMaxW);

  // Grade mark centered at (ScaledWidth - 192, 320)
  const markTex = getClientTex(`ranking-${stats.gradeLetter}`) ?? skin.images[stats.smallGradeKey];
  const gradeX = (scaledW - 192) * s;
  const gradeY = 320 * s;
  ctx.save();
  ctx.globalAlpha = enter * markT;
  ctx.translate(gradeX, gradeY);
  const gScale = 2 - markT;
  ctx.scale(gScale, gScale);
  if (markTex) {
    const useKey = skin.images[`ranking-${stats.gradeLetter}`] ? `ranking-${stats.gradeLetter}` : stats.smallGradeKey;
    const { w: lw, h: lh } = getTexSize(markTex, useKey, skin, getImageLogicalSize);
    ctx.drawImage(markTex, -lw * 0.5 * s, -lh * 0.5 * s, lw * s, lh * s);
  } else {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = getClassicRankColor(stats.gradeLetter);
    ctx.font = `800 ${Math.round(260 * s)}px "Exo 2", sans-serif`;
    ctx.fillText(formatGradeLabel(stats.gradeLetter), 0, 0);
  }
  ctx.restore();

  // Overlapping mod icons at (ScaledWidth - 64, 416) stepping -32
  drawModIconsRow(ctx, settings.mods, skin, onAssetReady, (scaledW - 32) * s, 384 * s, 64 * s, 32 * s, 'right', '#FFFFFF', true);

  // Exact danser white-bordered black stats box: sX=582, sY=684.8, fontSize=12
  if (options.showDanserStatsBox) {
    const rate = diff.speedMultiplier || 1;
    const speedChanged = Math.abs(rate - 1) > 1e-3;
    const lines = [
      `Slider ticks: ${stats.sliderTicks[0]}/${stats.sliderTicks[1]}`,
      `Slider ends: ${stats.sliderEnds[0]}/${stats.sliderEnds[1]}`,
      'Accuracy:',
      `Error: ${stats.negErr.toFixed(2)}ms - ${stats.posErr.toFixed(2)}ms avg`,
      ...(speedChanged ? [`            (${(stats.negErr / rate).toFixed(2)}ms - ${(stats.posErr / rate).toFixed(2)}ms)`] : []),
      `Unstable Rate: ${stats.ur.toFixed(2)}`,
      ...(speedChanged ? [`                             (${(stats.ur / rate).toFixed(2)})`] : []),
    ];
    const fs = Math.round(12 * s);
    const lineStep = Math.round(13.5 * s);
    ctx.font = `500 ${fs}px "Onest", "Ubuntu", sans-serif`;
    let maxW = 0;
    for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width);
    const boxW = maxW + 10 * s;
    const boxH = lines.length * lineStep + 10 * s;
    const boxX = 582 * s;
    const boxY = 684.8 * s - boxH * 0.5;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = Math.max(1.5, 2 * s);
    ctx.strokeRect(boxX, boxY, boxW, boxH);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], boxX + 5 * s, boxY + 5 * s + i * lineStep);
    }
  }

  // Exact danser HUDFont PP at (ScaledWidth - 205, 637), size 61
  if (options.showPpBottomRight) {
    const ppText = `${stats.pp.toFixed(2)}${stats.ppUnit}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(61 * s)}px "Exo 2", sans-serif`;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillText(ppText, (scaledW - 204) * s, 638 * s);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(ppText, (scaledW - 205) * s, 637 * s);
  }

  ctx.restore();
}

// 1:1 Wieku/danser-go player.go + coin.go + visualiser.go Intro (NO fake text box below coin!)
function drawDanserOfficialIntro(rc: IntroRenderContext, showEpilepsyPhase: boolean): void {
  const { ctx, w, h, prog, map, diff, settings, bgImage, blurredBgCanvas, onAssetReady } = rc;
  const s = Math.min(w / 1280, h / 720);
  const targetDim = clamp01(settings.backgroundDim);
  const bpm = Math.max(40, (map.metadata.bpmMain || 120) * diff.speedMultiplier);
  const beatMs = 60000 / bpm;
  const elapsedMs = prog * 2800;

  // Phase 1: optional Danser seizure warning (player.go lines 501-505 & 981-997)
  if (showEpilepsyPhase && prog < 0.28) {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    const epiTex = getBundledClientImage('danser-warning', onAssetReady);
    const epiAlpha = prog < 0.08 ? easeOutCubic(prog / 0.08) : prog > 0.2 ? 1 - easeOutCubic((prog - 0.2) / 0.08) : 1;
    if (epiTex && epiTex.naturalWidth > 0) {
      const fit = Math.min(w / epiTex.naturalWidth, h / epiTex.naturalHeight) * 0.66;
      const dw = epiTex.naturalWidth * fit;
      const dh = epiTex.naturalHeight * fit;
      ctx.save();
      ctx.globalAlpha = clamp01(epiAlpha);
      ctx.drawImage(epiTex, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
      ctx.restore();
    }
    return;
  }

  const coinProg = showEpilepsyPhase ? clamp01((prog - 0.24) / 0.76) : prog;
  const enter = easeOutCubic(coinProg / 0.14);
  const exit = coinProg > 0.85 ? easeOutCubic((coinProg - 0.85) / 0.15) : 0;
  const alpha = enter * (1 - exit);

  drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.5 + (targetDim - 0.5) * exit, true, 1.0);
  if (alpha <= 0.005) return;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Triangles
  drawDanserTriangles(ctx, w, h, prog, ['#FF66AA', '#FFFFFF', '#66CCFF'], 36);

  const cx = w * 0.5;
  const cy = h * 0.5;
  // coin.go + player.go: coin.SetScale(0.25 * min(w, h))
  const baseRadius = 0.25 * Math.min(w, h);
  const beatRaw = 0.5 * (1 - ((elapsedMs % beatMs) / beatMs));
  const easedBeat = easeOutQuad(beatRaw);
  const innerCircleScale = 1.05 - easedBeat * 0.05;
  const outerCircleScale = 1.05 + easedBeat * 0.03;
  const startDistance = baseRadius * innerCircleScale;

  const coinTex = getBundledClientImage('danser-coin', onAssetReady);
  if (coinTex && coinTex.naturalWidth > 0) {
    const dBot = baseRadius * 2 * innerCircleScale;
    const dTop = baseRadius * 2 * outerCircleScale;
    ctx.drawImage(coinTex, cx - dBot * 0.5, cy - dBot * 0.5, dBot, dBot);
    ctx.save();
    ctx.globalAlpha = alpha * 0.3 * (1 - easedBeat);
    ctx.drawImage(coinTex, cx - dTop * 0.5, cy - dTop * 0.5, dTop, dTop);
    ctx.restore();
  } else {
    ctx.fillStyle = '#181420';
    ctx.beginPath();
    ctx.arc(cx, cy, startDistance, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 4 * s;
    ctx.stroke();
  }

  ctx.restore();
}

// Shared StrainChart drawing for ChingJe/osu-replay-director
function drawOrdStrainChart(
  ctx: CanvasRenderingContext2D,
  pts: number[],
  x: number,
  y: number,
  w: number,
  h: number,
  accentColor: string,
  revealProg: number,
): void {
  const safePts = pts && pts.length >= 2 ? pts : [0.2, 0.35, 0.5, 0.42, 0.68, 0.85, 0.62, 0.45, 0.72, 0.3];
  const drawW = w * clamp01(revealProg);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, drawW, h + 2);
  ctx.clip();

  ctx.beginPath();
  ctx.moveTo(x, y + h);
  for (let i = 0; i < safePts.length; i++) {
    const px = x + (i / (safePts.length - 1)) * w;
    const py = y + h - Math.max(0.05, safePts[i]) * (h * 0.9);
    ctx.lineTo(px, py);
  }
  ctx.lineTo(x + w, y + h);
  ctx.closePath();

  const grad = ctx.createLinearGradient(x, y, x, y + h);
  grad.addColorStop(0, accentColor + '66');
  grad.addColorStop(1, accentColor + '10');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  for (let i = 0; i < safePts.length; i++) {
    const px = x + (i / (safePts.length - 1)) * w;
    const py = y + h - Math.max(0.05, safePts[i]) * (h * 0.9);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = Math.max(1.5, h * 0.018);
  ctx.stroke();
  ctx.restore();
}

// ============================================================================
// INTRO RENDERERS (1:1 Faithful to Original Sources)
// ============================================================================
export function renderStyledIntro(rc: IntroRenderContext): void {
  const { ctx, w, h, prog, style, map, diff, settings, replay, useRealReplay, bgImage, blurredBgCanvas, playerAvatarImg, skin, estSr, durationMs, onAssetReady, getImageLogicalSize } = rc;
  const s = Math.min(w / 1280, h / 720);
  const ox = (w - 1280 * s) * 0.5;
  const oy = (h - 720 * s) * 0.5;

  const enter = easeOutCubic(prog / 0.16);
  const exit = prog > 0.88 ? easeOutCubic((prog - 0.88) / 0.12) : 0;
  const alpha = enter * (1 - exit);
  const targetDim = clamp01(settings.backgroundDim);
  const playerName = useRealReplay && replay ? replay.playerName : 'Autoplay';
  const bpm = Math.round((map.metadata.bpmMain || 120) * diff.speedMultiplier);
  const blendDim = (baseDim: number) => baseDim + (targetDim - baseDim) * exit;

  // 1. osu!stable Classic Lead-in (clean unblurred BG fading smoothly to targetDim + osu!stable title/creator)
  if (style === 'osustable') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.35), false, 1.0);
    if (alpha <= 0.005) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    const cx = w * 0.5;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 10 * s;

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${Math.round(34 * s)}px "Onest", "Exo 2", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title} [${map.metadata.version}]`, cx, oy + 318 * s, 1020 * s);

    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    ctx.font = `400 ${Math.round(20 * s)}px "Onest", sans-serif`;
    drawTruncated(ctx, `Beatmap by ${map.metadata.creator}`, cx, oy + 368 * s, 860 * s);
    ctx.shadowBlur = 0;

    ctx.restore();
    return;
  }

  // 2. osu!lazer Argon PlayerLoader + BeatmapMetadataDisplay (1:1 ppy/osu OsuLogo.cs & BeatmapMetadataDisplay.cs)
  if (style === 'lazer-argon') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.28), true, 1.0);
    if (alpha <= 0.005) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    const cx = w * 0.5;
    const beatMs = 60000 / Math.max(40, bpm);
    const beatPhase = ((prog * 2800) % beatMs) / beatMs;
    const logoBeat = 1 + 0.045 * Math.pow(1 - beatPhase, 3);

    // BeatmapMetadataDisplay FillFlowContainer vertically centered in 720p
    const topFlowY = oy + 104 * s;
    const logoDrawSize = 114 * s;
    const logoCy = topFlowY + logoDrawSize * 0.5;
    const logoTex = getBundledClientImage('lazer-logo', onAssetReady);

    if (logoTex && logoTex.naturalWidth > 0) {
      // OsuLogo.cs: SCALE_ADJUST = 0.94, additive outer beat ripple
      const rippleProgress = easeOutCubic(beatPhase);
      const rippleSize = logoDrawSize * (0.94 + 0.34 * rippleProgress);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = alpha * 0.28 * (1 - rippleProgress);
      ctx.drawImage(logoTex, cx - rippleSize * 0.5, logoCy - rippleSize * 0.5, rippleSize, rippleSize);
      ctx.restore();

      const pulsedSize = logoDrawSize * logoBeat;
      ctx.drawImage(logoTex, cx - pulsedSize * 0.5, logoCy - pulsedSize * 0.5, pulsedSize, pulsedSize);
    } else {
      const r = 48 * s * 0.94 * logoBeat;
      ctx.fillStyle = '#FF66AB';
      ctx.beginPath();
      ctx.arc(cx, logoCy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 4 * s;
      ctx.stroke();
    }

    // BeatmapMetadataDisplay.cs: Title (36px italic, Margin.Top = 15), Artist (26px italic)
    const titleY = topFlowY + logoDrawSize + 15 * s;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `italic 600 ${Math.round(36 * s)}px "Exo 2", "Onest", sans-serif`;
    drawTruncated(ctx, map.metadata.title, cx, titleY, 960 * s);

    const artistY = titleY + 42 * s;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `italic 500 ${Math.round(26 * s)}px "Exo 2", "Onest", sans-serif`;
    drawTruncated(ctx, map.metadata.artist, cx, artistY, 920 * s);

    // Exact 300x60 CornerRadius=10 cover strip (Margin = 10 top & bottom) with centered LoadingSpinner
    const stripW = 300 * s;
    const stripH = 60 * s;
    const stripX = cx - stripW * 0.5;
    const stripY = artistY + 32 * s + 10 * s;
    ctx.save();
    roundRectPath(ctx, stripX, stripY, stripW, stripH, 10 * s);
    ctx.fillStyle = '#18181D';
    ctx.fill();
    ctx.clip();
    drawCoverImage(ctx, bgImage, stripX, stripY, stripW, stripH, 1.0);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillRect(stripX, stripY, stripW, stripH);

    // Centered LoadingSpinner inside 300x60 strip
    ctx.translate(cx, stripY + stripH * 0.5);
    ctx.rotate(prog * Math.PI * 5);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 3 * s;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, 0, 14 * s, 0, Math.PI * 1.35);
    ctx.stroke();
    ctx.restore();

    // versionFlow: DifficultyName (26px italics) + 5px spacing + StarRatingDisplay (Margin.Bottom = 40)
    const diffY = stripY + stripH + 10 * s;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `italic 600 ${Math.round(26 * s)}px "Exo 2", "Onest", sans-serif`;
    drawTruncated(ctx, map.metadata.version, cx, diffY, 860 * s);

    const srColor = getStarRatingColor(estSr);
    const pillW = 70 * s;
    const pillH = 22 * s;
    const srPillY = diffY + 31 * s;
    roundRectPath(ctx, cx - pillW * 0.5, srPillY, pillW, pillH, 11 * s);
    ctx.fillStyle = srColor;
    ctx.fill();
    ctx.fillStyle = estSr >= 5.3 ? '#FFFFFF' : '#111111';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(13 * s)}px "Exo 2", sans-serif`;
    ctx.fillText(`★ ${estSr.toFixed(2)}`, cx, srPillY + pillH * 0.52);

    // 2-column MetadataLineLabel / MetadataLineInfo grid: Source & Mapper (Margin.Bottom = 40 -> gridY)
    const gridY = srPillY + pillH + 34 * s;
    ctx.textBaseline = 'top';
    ctx.font = `500 ${Math.round(15 * s)}px "Onest", sans-serif`;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#CCCCCC';
    ctx.fillText('Source', cx - 5 * s, gridY);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#FFFFFF';
    drawTruncated(ctx, map.metadata.source || '-', cx + 5 * s, gridY, 340 * s);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#CCCCCC';
    ctx.fillText('Mapper', cx - 5 * s, gridY + 23 * s);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#FFFFFF';
    drawTruncated(ctx, map.metadata.creator, cx + 5 * s, gridY + 23 * s, 340 * s);

    // ModDisplay (Margin.Top = 20)
    drawModIconsRow(
      ctx,
      settings.mods,
      skin,
      onAssetReady,
      cx,
      gridY + 62 * s,
      40 * s,
      settings.mods.length > 5 ? 12 * s : 6 * s,
      'center',
      '#FF66AB',
      settings.mods.length > 5,
    );
    ctx.restore();
    return;
  }

  // 3. danser-go (1:1 Wieku/danser-go player.go + coin.go - real warning.png + coinbig.png, ZERO invented text)
  if (style === 'danser') {
    drawDanserOfficialIntro(rc, true);
    return;
  }

  // 5. Droid-Render (1:1 Shenac10/Droid-Render src/engine/intro.ts - ONLY real intro-logo.png beat pulse, ZERO invented metadata text)
  if (style === 'droid-render') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.55), true, 1.0);
    if (alpha <= 0.005) return;

    const beatMs = 60000 / Math.max(40, bpm);
    const beatRaw = 0.5 * (1 - (((prog * 2800) % beatMs) / beatMs));
    const eased = easeOutQuad(beatRaw);
    const LOGO_SIZE = 0.25 * 2 * 1.05; // exact intro.ts line 11
    const baseSize = LOGO_SIZE * Math.min(w, h);
    const botSize = baseSize * (1.05 - eased * 0.05);
    const topSize = baseSize * (1.05 + eased * 0.03);
    const cx = w * 0.5;
    const cy = h * 0.5;

    const logoTex = getBundledClientImage('droid-render-logo', onAssetReady);
    ctx.save();
    ctx.globalAlpha = alpha;
    if (logoTex && logoTex.naturalWidth > 0) {
      ctx.drawImage(logoTex, cx - botSize * 0.5, cy - botSize * 0.5, botSize, botSize);
      ctx.globalAlpha = alpha * 0.3 * (1 - eased);
      ctx.drawImage(logoTex, cx - topSize * 0.5, cy - topSize * 0.5, topSize, topSize);
    }
    ctx.restore();
    return;
  }

  // 6. Director (1:1 ChingJe/osu-replay-director beatmap-card.ts + DIRECTOR_THEME)
  if (style === 'ord-director') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.82), true, 1.0);
    if (alpha <= 0.005) return;

    const s1080 = Math.min(w / 1920, h / 1080);
    const ox1080 = (w - 1920 * s1080) * 0.5;
    const oy1080 = (h - 1080 * s1080) * 0.5;
    const pX = (x: number) => ox1080 + x * s1080;
    const pY = (y: number) => oy1080 + y * s1080;

    // geometry.ts: CARD_X=300, CARD_WIDTH=1320, BANNER_Y=214, BANNER_HEIGHT=206, BANNER_RIGHT=1584
    const cardX = pX(300);
    const cardY = pY(214);
    const cardW = 1320 * s1080;
    const bannerH = 206 * s1080;
    const panelH = 440 * s1080;

    const wipeT = easeOutCubic(prog / 0.24);
    const unfoldT = easeOutQuint(Math.max(0, (prog - 0.14) / 0.24));

    ctx.save();
    ctx.globalAlpha = alpha;

    // Director banner with wipe
    ctx.save();
    ctx.beginPath();
    ctx.rect(cardX, cardY, cardW * wipeT, bannerH);
    ctx.clip();
    ctx.fillStyle = '#141416';
    ctx.fillRect(cardX, cardY, cardW, bannerH);
    drawCoverImage(ctx, bgImage, cardX, cardY, cardW, bannerH, 1.0);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.fillRect(cardX, cardY, cardW, bannerH);
    ctx.fillStyle = '#8e9aff';
    ctx.fillRect(cardX, cardY, cardW, 2 * s1080);

    // Exact thumb: x=328 (28px inside card), width=250, height=152, radius=4, hard shadow y=3
    const thX = pX(328);
    const thY = cardY + (bannerH - 152 * s1080) * 0.5;
    const thW = 250 * s1080;
    const thH = 152 * s1080;
    roundRectPath(ctx, thX, thY + 3 * s1080, thW, thH, 4 * s1080);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fill();
    ctx.save();
    roundRectPath(ctx, thX, thY, thW, thH, 4 * s1080);
    ctx.clip();
    drawCoverImage(ctx, bgImage, thX, thY, thW, thH, 1.0);
    ctx.restore();

    // Exact TITLES_X = 612
    const tx = pX(612);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#ededf0';
    ctx.font = `800 ${Math.round(44 * s1080)}px "Saira Semi Condensed", "Exo 2", sans-serif`;
    drawTruncated(ctx, map.metadata.title.toUpperCase(), tx, cardY + 26 * s1080, 660 * s1080);
    ctx.fillStyle = '#93939d';
    ctx.font = `700 ${Math.round(28 * s1080)}px "Saira Semi Condensed", sans-serif`;
    drawTruncated(ctx, map.metadata.artist.toUpperCase(), tx, cardY + 86 * s1080, 640 * s1080);
    ctx.fillStyle = '#8e9aff';
    ctx.font = `700 ${Math.round(23 * s1080)}px "Saira Semi Condensed", sans-serif`;
    drawTruncated(ctx, `[${map.metadata.version.toUpperCase()}]  ·  MAPPED BY ${map.metadata.creator.toUpperCase()}`, tx, cardY + 130 * s1080, 640 * s1080);

    // BANNER_RIGHT = 1584: starsPlate + modChips
    const brX = pX(1584);
    const starText = `★ ${estSr.toFixed(2)}`;
    ctx.font = `900 ${Math.round(48 * s1080)}px "Saira Semi Condensed", sans-serif`;
    const stW = ctx.measureText(starText).width + 32 * s1080;
    roundRectPath(ctx, brX - stW, cardY + 28 * s1080, stW, 64 * s1080, 4 * s1080);
    ctx.fillStyle = '#8e9aff';
    ctx.fill();
    ctx.fillStyle = '#141416';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(starText, brX - stW * 0.5, cardY + 61 * s1080);
    drawModIconsRow(ctx, settings.mods, skin, onAssetReady, brX, cardY + 106 * s1080, 38 * s1080, 6 * s1080, 'right', '#8e9aff', false);
    ctx.restore();

    // Unfolding panel below banner
    const panelY = cardY + bannerH;
    const curPanelH = panelH * unfoldT;
    if (curPanelH > 4) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(cardX, panelY, cardW, curPanelH);
      ctx.clip();
      ctx.fillStyle = 'rgba(20, 20, 22, 0.86)';
      ctx.fillRect(cardX, panelY, cardW, panelH);
      ctx.strokeStyle = '#2f2f35';
      ctx.lineWidth = Math.max(1, 1.5 * s1080);
      ctx.strokeRect(cardX, panelY, cardW, panelH);

      // Exact barsRow: 2x2 grid (BAR_WIDTH=590, BAR_GAP=40, BAR_ROW=62, x=30)
      const bars = [
        { name: 'AR', val: diff.ar, color: '#7ee07a', full: 11 },
        { name: 'OD', val: diff.od, color: '#b98cff', full: 11 },
        { name: 'CS', val: diff.cs, color: '#ff7d7d', full: 10 },
        { name: 'HP', val: diff.hp, color: '#6f9bff', full: 10 },
      ];
      const barFillT = easeOutCubic(Math.max(0, (prog - 0.22) / 0.3));
      const barW = 590 * s1080;
      for (let i = 0; i < bars.length; i++) {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const bx = cardX + (30 + col * 630) * s1080;
        const by = panelY + (34 + row * 62) * s1080;
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        ctx.fillStyle = '#93939d';
        ctx.font = `700 ${Math.round(22 * s1080)}px "Saira Semi Condensed", sans-serif`;
        ctx.fillText(bars[i].name, bx, by);
        ctx.textAlign = 'right';
        ctx.fillStyle = '#ededf0';
        ctx.fillText(bars[i].val.toFixed(1), bx + barW, by);

        roundRectPath(ctx, bx, by + 30 * s1080, barW, 10 * s1080, 4 * s1080);
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fill();
        roundRectPath(ctx, bx, by + 30 * s1080, barW * clamp01(bars[i].val / bars[i].full) * barFillT, 10 * s1080, 4 * s1080);
        ctx.fillStyle = bars[i].color;
        ctx.fill();
      }

      // chartRow: "Difficulty over time" + 1260x132 strain chart
      ctx.textAlign = 'left';
      ctx.fillStyle = '#93939d';
      ctx.font = `700 ${Math.round(20 * s1080)}px "Saira Semi Condensed", sans-serif`;
      ctx.fillText('DIFFICULTY OVER TIME', cardX + 30 * s1080, panelY + 178 * s1080);
      drawOrdStrainChart(ctx, map.strainPoints, cardX + 30 * s1080, panelY + 214 * s1080, 1260 * s1080, 132 * s1080, '#8e9aff', barFillT);

      // factsRow: 1px rule + facts
      ctx.fillStyle = '#2f2f35';
      ctx.fillRect(cardX + 30 * s1080, panelY + 372 * s1080, 1260 * s1080, 1 * s1080);
      const facts = [
        { v: `${bpm}`, l: 'BPM' },
        { v: formatDurationMMSS(durationMs), l: 'LENGTH' },
        { v: `${map.hitObjects.length}`, l: 'OBJECTS' },
        { v: playerName.toUpperCase(), l: 'PLAYER' },
      ];
      for (let i = 0; i < facts.length; i++) {
        const fx = cardX + (30 + i * 315) * s1080;
        ctx.fillStyle = '#ededf0';
        ctx.font = `900 ${Math.round(26 * s1080)}px "Saira Semi Condensed", sans-serif`;
        drawTruncated(ctx, facts[i].v, fx, panelY + 388 * s1080, 175 * s1080);
        const vw = Math.min(175 * s1080, ctx.measureText(facts[i].v).width);
        ctx.fillStyle = '#93939d';
        ctx.font = `700 ${Math.round(19 * s1080)}px "Saira Semi Condensed", sans-serif`;
        ctx.fillText(facts[i].l, fx + vw + 8 * s1080, panelY + 394 * s1080);
      }
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  // 7. CPOL / DarkAndWhite by cyperdark (tosuapp/counters - pure black #000000 pill + white top progress + raised white #FFF counter)
  if (style === 'cpol') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.58), false, 1.0);
    if (alpha <= 0.005) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    const bx = ox + 46 * s;
    const by = oy + 536 * s;
    const bw = 1188 * s;
    const bh = 122 * s;
    roundRectPath(ctx, bx, by, bw, bh, 8 * s);
    ctx.fillStyle = '#000000';
    ctx.fill();

    // Top white progress line (.main .line)
    roundRectPath(ctx, bx + 18 * s, by + 8 * s, bw - 36 * s, 4 * s, 2 * s);
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.fill();
    roundRectPath(ctx, bx + 18 * s, by + 8 * s, (bw - 36 * s) * clamp01(prog), 4 * s, 2 * s);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    // Left white map title & player in Roboto
    drawPlayerAvatarBox(ctx, playerAvatarImg, skin, onAssetReady, playerName, bx + 24 * s, by + 26 * s, 72 * s, 8 * s);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(28 * s)}px "Roboto", "Onest", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title}`, bx + 114 * s, by + 28 * s, 680 * s);
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.font = `500 ${Math.round(19 * s)}px "Roboto", "Onest", sans-serif`;
    drawTruncated(ctx, `[${map.metadata.version}]  ·  ${playerName}  ·  Mapped by ${map.metadata.creator}`, bx + 114 * s, by + 68 * s, 680 * s);

    // Iconic raised white pill on right (box-shadow: 0 6px 0 #ccc, black text)
    const rw = 310 * s;
    const rh = 68 * s;
    const rx = bx + bw - rw - 24 * s;
    const ry = by + 28 * s;
    roundRectPath(ctx, rx, ry + 6 * s, rw, rh, 10 * s);
    ctx.fillStyle = '#CCCCCC';
    ctx.fill();
    roundRectPath(ctx, rx, ry, rw, rh, 10 * s);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(26 * s)}px "Roboto", "Onest", sans-serif`;
    ctx.fillText(`${estSr.toFixed(2)}★  ·  ${bpm} BPM`, rx + rw * 0.5, ry + rh * 0.5);
    ctx.restore();
    return;
  }

  // 8. Circle People (Classic Circle People replay header + signature white/pink split rings)
  if (style === 'circle-people') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.72), true, 1.02);
    if (alpha <= 0.005) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    const cx = w * 0.5;
    const cy = oy + 250 * s;
    const r = 104 * s * (0.85 + 0.15 * easeOutBack(prog / 0.25));

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(prog * Math.PI * 1.4);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 6 * s;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 1.5);
    ctx.stroke();

    ctx.rotate(-prog * Math.PI * 2.8);
    ctx.strokeStyle = '#FF4E88';
    ctx.lineWidth = 4.5 * s;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.78, 0, Math.PI * 1.3);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
    ctx.clip();
    drawCoverImage(ctx, bgImage, cx - r * 0.62, cy - r * 0.62, r * 1.24, r * 1.24, 1);
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(32 * s)}px "Onest", "Exo 2", sans-serif`;
    drawTruncated(ctx, `${playerName} | ${map.metadata.artist} - ${map.metadata.title}`, cx, oy + 392 * s, 1020 * s);
    ctx.fillStyle = '#FF4E88';
    ctx.font = `600 ${Math.round(22 * s)}px "Onest", sans-serif`;
    drawTruncated(ctx, `[${map.metadata.version}]  ·  Mapper: ${map.metadata.creator}  ·  ${estSr.toFixed(2)}★`, cx, oy + 436 * s, 920 * s);

    drawModIconsRow(ctx, settings.mods, skin, onAssetReady, cx, oy + 482 * s, 42 * s, 8 * s, 'center', '#FF4E88', false);
    ctx.restore();
    return;
  }

  // 9. BTMC-Overlay by Happy_24 (1:1 tosuapp/counters: 570x92 #1D3860->#072045 + #F3F589 BPM glow + #F06363 SR + dashed #254982 + difficulty-graph)
  if (style === 'btmc-stream') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.64), true, 1.0);
    if (alpha <= 0.005) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    const beatMs = Math.max(120, 60000 / Math.max(40, bpm));
    const beatPhase = ((prog * 2800) % beatMs) / beatMs;
    const glowBlur = beatPhase < 0.25 ? 20 - 5 * (beatPhase / 0.25) : 12 * (1 - beatPhase);

    const cs = 1.48 * s;
    const cardW = 570 * cs;
    const cardH = 104 * cs;
    const cardX = (w - cardW) * 0.5;
    const cardY = (h - cardH) * 0.44;
    const leftW = cardW * 0.6;
    const rightX = cardX + leftW;
    const rightW = cardW * 0.4;

    // Mod-container tab sitting cleanly sized above main-container (exact mod-bg + mods)
    if (settings.mods.length > 0) {
      const modCount = settings.mods.length;
      const tabW = Math.min(cardW - 40 * s, Math.max(96 * s, modCount * 34 * s + 24 * s));
      const tabH = 38 * s;
      roundRectPath(ctx, cardX + 20 * s, cardY - tabH + 4 * s, tabW, tabH, 10 * s);
      ctx.fillStyle = '#072045';
      ctx.fill();
      ctx.strokeStyle = '#F3F589';
      ctx.lineWidth = 3 * s;
      ctx.stroke();
      drawModIconsRow(
        ctx,
        settings.mods,
        skin,
        onAssetReady,
        cardX + 32 * s,
        cardY - tabH + 7 * s,
        30 * s,
        modCount > 6 ? 10 * s : 4 * s,
        'left',
        '#F3F589',
        modCount > 6,
      );
    }

    ctx.save();
    ctx.shadowColor = '#F3F589';
    ctx.shadowBlur = glowBlur * s;
    roundRectPath(ctx, cardX, cardY, cardW, cardH, 18 * s);
    ctx.fillStyle = '#072045';
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRectPath(ctx, cardX, cardY, cardW, cardH, 18 * s);
    ctx.clip();
    const bgG = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
    bgG.addColorStop(0, '#1D3860');
    bgG.addColorStop(1, '#072045');
    ctx.fillStyle = bgG;
    ctx.fillRect(cardX, cardY, cardW, cardH);

    // Left 60% bg + overlay
    ctx.save();
    ctx.beginPath();
    ctx.rect(cardX, cardY, leftW, cardH);
    ctx.clip();
    drawCoverImage(ctx, bgImage, cardX, cardY, leftW, cardH, 1.0);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(cardX, cardY, leftW, cardH);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(24 * s)}px "Baloo 2", "Exo 2", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title}`, cardX + 16 * s, cardY + 12 * s, leftW - 32 * s);
    ctx.fillStyle = '#C2C2C2';
    ctx.font = `500 ${Math.round(18 * s)}px "Baloo 2", "Onest", sans-serif`;
    drawTruncated(ctx, `[${map.metadata.version}]`, cardX + 16 * s, cardY + 42 * s, leftW - 32 * s);

    // #F06363 sr-container with #FFDD55 star + BPM/CS/AR/OD/HP
    const srX = cardX + 16 * s;
    const srY = cardY + cardH - 42 * s;
    roundRectPath(ctx, srX, srY, 92 * s, 30 * s, 8 * s);
    ctx.fillStyle = '#F06363';
    ctx.fill();
    ctx.fillStyle = '#FFDD55';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(18 * s)}px "Baloo 2", sans-serif`;
    ctx.fillText(`★ ${estSr.toFixed(2)}`, srX + 46 * s, srY + 16 * s);

    const cols = [
      { l: 'BPM', v: String(bpm) },
      { l: 'CS', v: diff.cs.toFixed(1) },
      { l: 'AR', v: diff.ar.toFixed(1) },
      { l: 'OD', v: diff.od.toFixed(1) },
      { l: 'HP', v: diff.hp.toFixed(1) },
    ];
    let cxCol = srX + 104 * s;
    const cStep = (leftW - 128 * s) / cols.length;
    ctx.fillStyle = '#FFFFFF';
    for (const c of cols) {
      const mx = cxCol + cStep * 0.5;
      ctx.font = `700 ${Math.round(12 * s)}px "Baloo 2", sans-serif`;
      ctx.fillText(c.l, mx, srY + 4 * s);
      ctx.font = `700 ${Math.round(16 * s)}px "Baloo 2", sans-serif`;
      ctx.fillText(c.v, mx, srY + 21 * s);
      cxCol += cStep;
    }
    ctx.restore();

    // Dashed #254982 divider + right section
    ctx.save();
    ctx.strokeStyle = '#254982';
    ctx.lineWidth = Math.max(2, 3.5 * s);
    ctx.setLineDash([7 * s, 5 * s]);
    ctx.beginPath();
    ctx.moveTo(rightX, cardY);
    ctx.lineTo(rightX, cardY + cardH);
    ctx.moveTo(rightX, cardY + cardH * 0.56);
    ctx.lineTo(cardX + cardW, cardY + cardH * 0.56);
    ctx.stroke();
    ctx.restore();

    const dots = ['#6EF063', '#F0E263', '#F06363'];
    for (let i = 0; i < 3; i++) {
      const dx = rightX + rightW * ((i + 0.5) / 3);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.round(22 * s)}px "Baloo 2", sans-serif`;
      ctx.fillText('0', dx, cardY + 28 * s);
      roundRectPath(ctx, dx - 18 * s, cardY + 46 * s, 36 * s, 7 * s, 3.5 * s);
      ctx.fillStyle = dots[i];
      ctx.fill();
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(22 * s)}px "Baloo 2", sans-serif`;
    drawTruncated(ctx, playerName, rightX + rightW * 0.5, cardY + cardH * 0.79, rightW - 24 * s);
    ctx.restore();

    roundRectPath(ctx, cardX, cardY, cardW, cardH, 18 * s);
    ctx.strokeStyle = '#F3F589';
    ctx.lineWidth = Math.max(2, 4.5 * s);
    ctx.stroke();

    // difficulty-graph directly under main-container
    drawOrdStrainChart(ctx, map.strainPoints, cardX + 20 * s, cardY + cardH + 6 * s, cardW - 40 * s, 72 * s, '#F3F589', easeOutCubic(prog / 0.45));
    ctx.restore();
    return;
  }

  // 10. OWC Broadcast / WaveTournament by VictimCrasher (1:1 tosuapp/counters: #007E93 player pill + white Now Playing card)
  if (style === 'owc-broadcast') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.72), true, 1.0);
    if (alpha <= 0.005) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    // Top WaveTournament bar
    const barH = 128 * s;
    ctx.fillStyle = 'rgba(10, 14, 22, 0.88)';
    ctx.fillRect(0, 0, w, barH);

    // Team Blue left player pill (#007E93)
    roundRectPath(ctx, ox + 100 * s, 37 * s, 390 * s, 54 * s, 25 * s);
    ctx.fillStyle = '#007E93';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(24 * s)}px "Rubik", "Onest", sans-serif`;
    drawTruncated(ctx, playerName, ox + 128 * s, 64 * s, 330 * s);

    // Right Beatmap Stat pill (matching tournament header styling without fake Red opponent)
    roundRectPath(ctx, ox + 790 * s, 37 * s, 390 * s, 54 * s, 25 * s);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = Math.max(1, 1.5 * s);
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'right';
    ctx.font = `600 ${Math.round(20 * s)}px "Rubik", "Onest", sans-serif`;
    ctx.fillText(`★ ${estSr.toFixed(2)}  ·  ${bpm} BPM  ·  ${formatDurationMMSS(durationMs)}`, ox + 1152 * s, 64 * s);

    // Center "Now Playing" white pill over beatmap card (exact WaveTournament #nowPlayingContainer)
    const mw = 680 * s;
    const mh = 152 * s;
    const mx = (w - mw) * 0.5;
    const my = oy + 292 * s;
    ctx.save();
    roundRectPath(ctx, mx, my, mw, mh, 14 * s);
    ctx.clip();
    drawCoverImage(ctx, bgImage, mx, my, mw, mh, 1.0);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(mx, my, mw, mh);
    ctx.restore();

    roundRectPath(ctx, w * 0.5 - 120 * s, my - 20 * s, 240 * s, 36 * s, 25 * s);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.fillStyle = '#007E93';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(18 * s)}px "Rubik", "Onest", sans-serif`;
    ctx.fillText('Now Playing', w * 0.5, my - 2 * s);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(28 * s)}px "Rubik", "Exo 2", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title}`, w * 0.5, my + 58 * s, mw - 48 * s);
    ctx.fillStyle = '#E2E8F0';
    ctx.font = `500 ${Math.round(20 * s)}px "Rubik", "Onest", sans-serif`;
    drawTruncated(ctx, `[${map.metadata.version}]  ·  Mapper: ${map.metadata.creator}`, w * 0.5, my + 104 * s, mw - 48 * s);

    if (settings.mods.length > 0) {
      drawModIconsRow(ctx, settings.mods, skin, onAssetReady, w * 0.5, my + mh + 26 * s, 40 * s, 8 * s, 'center', '#38BDF8', false);
    }
    ctx.restore();
    return;
  }

  // 11. Tokyo / ANON OVERLAY by ANON TOKYO (1:1 tosuapp/counters: rounded [20px] avatar, skewX(5deg) dark glass plates, clipped to 1920x1080 frame)
  if (style === 'tokyo-neon') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.55), false, 1.0);
    if (alpha <= 0.005) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    const s1080 = Math.min(w / 1920, h / 1080);
    const ox1080 = (w - 1920 * s1080) * 0.5;
    const oy1080 = (h - 1080 * s1080) * 0.5;
    const px = (x: number) => ox1080 + x * s1080;
    const py = (y: number) => oy1080 + y * s1080;

    ctx.beginPath();
    ctx.rect(ox1080, oy1080, 1920 * s1080, 1080 * s1080);
    ctx.clip();

    const drawSkewPlate = (
      x: number,
      y: number,
      cw: number,
      ch: number,
      skewDeg: number,
      fill: string,
      border?: string,
    ) => {
      ctx.save();
      ctx.translate(x + cw * 0.5, y + ch * 0.5);
      ctx.transform(1, 0, Math.tan((skewDeg * Math.PI) / 180), 1, 0, 0);
      roundRectPath(ctx, -cw * 0.5, -ch * 0.5, cw, ch, 20 * s1080);
      ctx.fillStyle = fill;
      ctx.fill();
      if (border) {
        ctx.strokeStyle = border;
        ctx.lineWidth = Math.max(1, 1.5 * s1080);
        ctx.stroke();
      }
      ctx.restore();
    };

    // Top-left user profile (rounded-[20px] avatar + user-name)
    drawPlayerAvatarBox(ctx, playerAvatarImg, skin, onAssetReady, playerName, px(44), py(44), 104 * s1080, 20 * s1080);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(36 * s1080)}px "Onest", "Exo 2", sans-serif`;
    drawTruncated(ctx, playerName, px(170), py(58), 540 * s1080);
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.font = `500 ${Math.round(22 * s1080)}px "Onest", sans-serif`;
    ctx.fillText(`${estSr.toFixed(2)}★  ·  ${bpm} BPM  ·  ${formatDurationMMSS(durationMs)}`, px(170), py(104));

    if (settings.mods.length > 0) {
      drawSkewPlate(px(1540), py(48), 400 * s1080, 96 * s1080, 5, 'rgba(255,255,255,0.95)');
      drawModIconsRow(ctx, settings.mods, skin, onAssetReady, px(1880), py(70), 50 * s1080, 8 * s1080, 'right', '#1E293B', settings.mods.length > 5);
    }

    // Centered skewed dark glass map plate (skewCard bg-black/50 border-white/40)
    const cw = 1240 * s1080;
    const ch = 190 * s1080;
    const cx = w * 0.5;
    const cy = h * 0.52;
    drawSkewPlate(cx - cw * 0.5, cy - ch * 0.5, cw, ch, 5, 'rgba(0, 0, 0, 0.56)', 'rgba(255, 255, 255, 0.40)');

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(44 * s1080)}px "Onest", "Exo 2", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title}`, cx, cy - 26 * s1080, cw - 96 * s1080);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = `italic 500 ${Math.round(28 * s1080)}px "Onest", sans-serif`;
    drawTruncated(ctx, `Difficulty: ${map.metadata.version} - Mapped by ${map.metadata.creator}`, cx, cy + 32 * s1080, cw - 96 * s1080);
    ctx.restore();
    return;
  }

  // 12. PP Blossom by rosekki (1:1 tosuapp/counters: #111014 + rgba(18,18,19,0.92) pill panels, DM Sans)
  if (style === 'sakura-kiai') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.36), true, 1.04 - 0.02 * prog);
    if (alpha <= 0.005) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    const pill = (px: number, py: number, pw: number, ph: number, r = ph * 0.5) => {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 24 * s;
      roundRectPath(ctx, px, py, pw, ph, r);
      ctx.fillStyle = 'rgba(18, 18, 19, 0.92)';
      ctx.fill();
      ctx.restore();
    };

    // Beatmap pill (width min(880px), radius 999px)
    const bw = 820 * s;
    const bh = 104 * s;
    const bx = (w - bw) * 0.5;
    const by = oy + 190 * s;
    pill(bx, by, bw, bh);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#F7F7F8';
    ctx.font = `700 ${Math.round(28 * s)}px "DM Sans", "Onest", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title}`, w * 0.5, by + 38 * s, bw - 80 * s);
    ctx.font = `italic 500 ${Math.round(18 * s)}px "DM Sans", "Onest", sans-serif`;
    drawTruncated(ctx, `Difficulty: ${map.metadata.version} - Mapped by ${map.metadata.creator}`, w * 0.5, by + 72 * s, bw - 80 * s);

    // Stats pill below it
    const sw = 620 * s;
    const sh = 64 * s;
    const sx = (w - sw) * 0.5;
    const sy = by + bh + 28 * s;
    pill(sx, sy, sw, sh);
    ctx.fillStyle = '#F7F7F8';
    ctx.font = `700 ${Math.round(20 * s)}px "DM Sans", "Onest", sans-serif`;
    ctx.fillText(`★ ${estSr.toFixed(2)}   ·   ${bpm} BPM   ·   ${formatDurationMMSS(durationMs)}   ·   AR ${diff.ar.toFixed(1)}   OD ${diff.od.toFixed(1)}   HP ${diff.hp.toFixed(1)}`, w * 0.5, sy + sh * 0.52);

    if (settings.mods.length > 0) {
      drawModIconsRow(ctx, settings.mods, skin, onAssetReady, w * 0.5, sy + sh + 26 * s, 44 * s, 8 * s, 'center', '#F7F7F8', false);
    }
    ctx.restore();
    return;
  }

  // 13. Triangles Lazer / Minimal (1:1 Triangles Lazer PP by uwuclxdy + ppy/osu drifting triangles)
  drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, blendDim(0.70), true, 1.0 + 0.02 * prog);
  if (alpha <= 0.005) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  drawDanserTriangles(ctx, w, h, prog, ['#E0FFFF', '#FFFFFF', '#7CC4FF'], 28);

  const cx = w * 0.5;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#E0FFFF';
  ctx.font = `700 ${Math.round(40 * s)}px "Exo 2", "Onest", sans-serif`;
  drawTruncated(ctx, map.metadata.title, cx, oy + 272 * s, 980 * s);
  ctx.fillStyle = 'rgba(224,255,255,0.78)';
  ctx.font = `500 ${Math.round(22 * s)}px "Onest", sans-serif`;
  drawTruncated(ctx, `${map.metadata.artist}  ·  [${map.metadata.version}]`, cx, oy + 328 * s, 920 * s);
  ctx.fillStyle = 'rgba(224,255,255,0.62)';
  ctx.font = `500 ${Math.round(17 * s)}px "Onest", sans-serif`;
  drawTruncated(ctx, `${playerName}  ·  ${estSr.toFixed(2)}★  ·  Mapper: ${map.metadata.creator}`, cx, oy + 372 * s, 880 * s);
  drawModIconsRow(ctx, settings.mods, skin, onAssetReady, cx, oy + 414 * s, 38 * s, 8 * s, 'center', '#E0FFFF', false);
  ctx.restore();
}

// ============================================================================
// OUTRO RENDERERS (1:1 Faithful to Original Sources)
// ============================================================================
export function renderStyledOutro(rc: OutroRenderContext): void {
  const { ctx, w, h, prog, style, map, diff, settings, stats, bgImage, blurredBgCanvas, playerAvatarImg, skin, onAssetReady, drawScoreSprites, getImageLogicalSize } = rc;
  const s = Math.min(w / 1280, h / 720);
  const ox = (w - 1280 * s) * 0.5;
  const oy = (h - 720 * s) * 0.5;

  const enter = easeOutCubic(prog / 0.18);
  const countT = easeOutQuint(prog / 0.5);
  const gradeT = easeOutBack(Math.max(0, (prog - 0.08) / 0.35), 1.5);
  const gradeTxt = formatGradeLabel(stats.gradeLetter);
  const dateStr = formatDateYMDHMS(stats.timestamp, false);

  const getClientTex = (key: string) =>
    skin.images[key] ?? skin.images[key.toLowerCase()] ?? getBundledClientImage(key, onAssetReady);

  // 1. osu!stable Classic PC Results
  if (style === 'osustable') {
    drawClassicRankingPanel(rc, { showDanserStatsBox: false, showPpBottomRight: false });
    return;
  }

  // 2. danser-go RankingPanel
  if (style === 'danser') {
    drawClassicRankingPanel(rc, { showDanserStatsBox: true, showPpBottomRight: true });
    return;
  }

  // 4. Droid-Render ResultsScreen (1:1 Shenac10/Droid-Render src/engine/resultsScreen.ts)
  if (style === 'droid-render') {
    const PANEL_SCALE = 0.9;
    const cY = 100;
    const markT = Math.min(1, prog * 2.1);
    const rate = diff.speedMultiplier || 1;
    const speedChanged = Math.abs(rate - 1) > 1e-3;

    ctx.fillStyle = '#101018';
    ctx.fillRect(0, 0, w, h);
    if (bgImage && bgImage.naturalWidth > 0) {
      drawCoverImage(ctx, bgImage, 0, 0, w, h, 1);
    }
    ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalAlpha = enter;

    const drawDroidNum = (text: string, vx: number, vy: number, hPx: number, fixed = false) => {
      const dx = ox + vx * s;
      const dy = oy + vy * s;
      const dh = hPx * s;
      if (drawScoreSprites) {
        const res = drawScoreSprites(ctx, text, dx, dy, dh, 'left', fixed);
        if (res.drawn) return;
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.round(dh * 0.9)}px "Nunito", sans-serif`;
      ctx.fillText(text, dx, dy);
    };

    const panelTex = getClientTex('ranking-panel');
    if (panelTex) {
      const { w: pw, h: ph } = getTexSize(panelTex, 'ranking-panel', skin, getImageLogicalSize);
      ctx.drawImage(panelTex, ox, oy + cY * s, pw * PANEL_SCALE * s, ph * PANEL_SCALE * s);
    } else {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
      ctx.fillRect(ox, oy + cY * s, 580 * s, 440 * s);
    }

    drawDroidNum(String(Math.max(0, Math.round(stats.score))).padStart(8, '0'), 220, cY + 18, 42, true);

    const hitRows: Array<[string, string, number, number, number, number, number, string, string]> = [
      ['hit300', 'hit300', 70, 130, stats.count300, 138, 110, '300', '#66CCFF'],
      ['hit100', 'hit100', 70, 222, stats.count100, 138, 195, '100', '#88DA20'],
      ['hit50', 'hit50', 70, 314, stats.count50, 138, 280, '50', '#FFCC22'],
      ['hit300g', 'hit300', 340, 130, stats.countGeki, 400, 110, '300g', '#FFDD55'],
      ['hit100k', 'hit100', 340, 222, stats.countKatu, 400, 195, '100k', '#88DA20'],
      ['hit0', 'hit0', 340, 314, stats.countMiss, 400, 280, 'miss', '#FF5A5A'],
    ];
    for (const [k1, k2, cx720, cy720, val, nx720, ny720, fb, fc] of hitRows) {
      const tex = skin.images[k1] ?? skin.images[k2];
      if (tex) {
        const uk = skin.images[k1] ? k1 : k2;
        const { w: iw, h: ih } = getTexSize(tex, uk, skin, getImageLogicalSize);
        const fit = Math.min(1, 72 / Math.max(1, ih));
        ctx.drawImage(tex, ox + cx720 * s - iw * fit * 0.5 * s, oy + (cY + cy720) * s - ih * fit * 0.5 * s, iw * fit * s, ih * fit * s);
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = fc;
        ctx.font = `700 ${Math.round(30 * s)}px "Nunito", sans-serif`;
        ctx.fillText(fb, ox + cx720 * s, oy + (cY + cy720) * s);
      }
      drawDroidNum(`${val}x`, nx720, cY + ny720, 36, false);
    }

    const comboTex = getClientTex('ranking-maxcombo');
    if (comboTex) {
      const { w: lw, h: lh } = getTexSize(comboTex, 'ranking-maxcombo', skin, getImageLogicalSize);
      ctx.drawImage(comboTex, ox + 20 * s, oy + (cY + 332) * s, lw * s, lh * s);
    }
    drawDroidNum(`${stats.maxCombo}x`, 20, cY + 370, 38, false);

    const accTex = getClientTex('ranking-accuracy');
    if (accTex) {
      const { w: lw, h: lh } = getTexSize(accTex, 'ranking-accuracy', skin, getImageLogicalSize);
      ctx.drawImage(accTex, ox + 260 * s, oy + (cY + 332) * s, lw * s, lh * s);
    }
    drawDroidNum(`${(stats.accuracy * 100).toFixed(2)}%`, 260, cY + 370, 38, false);

    if (stats.isPerfect) {
      const perfTex = getClientTex('ranking-perfect');
      if (perfTex) {
        const { w: lw, h: lh } = getTexSize(perfTex, 'ranking-perfect', skin, getImageLogicalSize);
        ctx.drawImage(perfTex, ox, oy + (cY + 422) * s, lw * s, lh * s);
      }
    }

    ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.fillRect(0, 0, w, oy + 100 * s);
    const titleTex = getClientTex('ranking-title');
    if (titleTex) {
      const { w: lw, h: lh } = getTexSize(titleTex, 'ranking-title', skin, getImageLogicalSize);
      ctx.drawImage(titleTex, ox + ((1280 * 5) / 6 - lw * 0.5) * s, oy, lw * s, lh * s);
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(28 * s)}px "Nunito", "Onest", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title} [${map.metadata.version}]`, ox + 5 * s, oy + 4 * s, 900 * s);
    ctx.font = `400 ${Math.round(20 * s)}px "Nunito", "Onest", sans-serif`;
    drawTruncated(ctx, `Beatmap by ${map.metadata.creator}`, ox + 5 * s, oy + 40 * s, 880 * s);
    drawTruncated(ctx, `Played by ${stats.playerName} on ${dateStr}`, ox + 5 * s, oy + 66 * s, 880 * s);

    const markTex = getClientTex(`ranking-${stats.gradeLetter}`) ?? skin.images[stats.smallGradeKey];
    const markKey = skin.images[`ranking-${stats.gradeLetter}`] ? `ranking-${stats.gradeLetter}` : stats.smallGradeKey;
    const markW = markTex ? getTexSize(markTex, markKey, skin, getImageLogicalSize).w : 200;
    const markH = markTex ? getTexSize(markTex, markKey, skin, getImageLogicalSize).h : 260;
    const markX = (1280 * 5) / 6 - markW * 0.5;
    ctx.save();
    ctx.globalAlpha = enter * markT;
    ctx.translate(ox + (markX + markW * 0.5) * s, oy + (80 + markH * 0.5) * s);
    ctx.scale(2 - markT, 2 - markT);
    if (markTex) {
      ctx.drawImage(markTex, -markW * 0.5 * s, -markH * 0.5 * s, markW * s, markH * s);
    } else {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = getClassicRankColor(stats.gradeLetter);
      ctx.font = `700 ${Math.round(180 * s)}px "Nunito", sans-serif`;
      ctx.fillText(gradeTxt, 0, 0);
    }
    ctx.restore();

    drawModIconsRow(ctx, settings.mods, skin, onAssetReady, ox + (markX + 38) * s, oy + (80 + (markH * 2) / 3) * s, 68 * s, 38 * s, 'right', '#c26a6e', true);

    drawRankingHpGraph(ctx, stats.hpGraph, ox + 20 * s, oy + 550 * s, PANEL_SCALE * s, skin, onAssetReady, getImageLogicalSize);

    // Exact resultsScreen.ts statsLines() including Slider repeats!
    const lines = [
      `Slider ticks: ${stats.sliderTicks[0]}/${stats.sliderTicks[1]}`,
      `Slider repeats: ${stats.sliderRepeats[0]}/${stats.sliderRepeats[1]}`,
      `Slider ends: ${stats.sliderEnds[0]}/${stats.sliderEnds[1]}`,
      'Accuracy:',
      `Error: ${stats.negErr.toFixed(2)}ms - ${stats.posErr.toFixed(2)}ms avg`,
      ...(speedChanged ? [`            (${(stats.negErr / rate).toFixed(2)}ms - ${(stats.posErr / rate).toFixed(2)}ms)`] : []),
      `Unstable Rate: ${stats.ur.toFixed(2)}${speedChanged ? ` (${(stats.ur / rate).toFixed(2)})` : ''}`,
    ];
    ctx.font = `400 ${Math.round(16 * s)}px "Nunito", "Onest", sans-serif`;
    let maxW = 0;
    for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width);
    const boxW = maxW + 16 * s;
    const boxH = lines.length * 20 * s + 12 * s;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.fillRect(ox + 348 * s, oy + 550 * s, boxW, boxH);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = Math.max(1.5, 2 * s);
    ctx.strokeRect(ox + 348 * s, oy + 550 * s, boxW, boxH);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], ox + 356 * s, oy + 556 * s + i * 20 * s);
    }

    const ppLabel = `${stats.pp.toFixed(2)}${stats.ppUnit}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(52 * s)}px "Nunito", "Exo 2", sans-serif`;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.fillText(ppLabel, ox + ((1280 * 5) / 6 + 2) * s, oy + 622 * s);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(ppLabel, ox + ((1280 * 5) / 6) * s, oy + 620 * s);
    ctx.restore();
    return;
  }

  // 5. osu!lazer Argon ScorePanel (1:1 ppy/osu ScorePanel.cs + AccuracyCircle.cs + ExpandedPanelMiddleContent.cs)
  if (style === 'lazer-argon') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.62, true, 1.0);
    ctx.save();
    ctx.globalAlpha = enter;

    // ScorePanel.cs: EXPANDED_WIDTH = 360, expanded_height = 586, EXPANDED_TOP_LAYER_HEIGHT = 53
    const pScale = h / 690;
    const panelW = 360 * pScale;
    const topH = 82 * pScale;
    const midH = 586 * pScale;
    const panelX = (w - panelW) * 0.5;
    const topY = (h - (topH * 0.62 + midH)) * 0.5;
    const midY = topY + topH * 0.62;

    // Top layer (#444 -> #333, CornerRadius = 20)
    roundRectPath(ctx, panelX, topY, panelW, topH + 26 * pScale, 20 * pScale);
    const topGrad = ctx.createLinearGradient(panelX, topY, panelX, topY + topH);
    topGrad.addColorStop(0, '#444444');
    topGrad.addColorStop(1, '#333333');
    ctx.fillStyle = topGrad;
    ctx.fill();

    // ExpandedPanelTopContent: avatar + username
    drawPlayerAvatarBox(ctx, playerAvatarImg, skin, onAssetReady, stats.playerName, panelX + panelW * 0.5 - 22 * pScale, topY + 6 * pScale, 44 * pScale, 12 * pScale);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(13 * pScale)}px "Exo 2", "Onest", sans-serif`;
    drawTruncated(ctx, stats.playerName, w * 0.5, topY + 53 * pScale, panelW - 32 * pScale);

    // Middle layer (#555 -> #333, CornerRadius = 20)
    ctx.save();
    roundRectPath(ctx, panelX, midY, panelW, midH, 20 * pScale);
    const midGrad = ctx.createLinearGradient(panelX, midY, panelX, midY + midH);
    midGrad.addColorStop(0, '#555555');
    midGrad.addColorStop(1, '#333333');
    ctx.fillStyle = midGrad;
    ctx.fill();
    ctx.clip();

    // Subtle cover header fade
    ctx.save();
    ctx.globalAlpha = 0.24;
    drawCoverImage(ctx, bgImage, panelX, midY, panelW, 165 * pScale, 1);
    ctx.restore();
    const fadeCov = ctx.createLinearGradient(panelX, midY, panelX, midY + 165 * pScale);
    fadeCov.addColorStop(0, 'rgba(68,68,68,0.15)');
    fadeCov.addColorStop(1, 'rgba(68,68,68,0)');
    ctx.fillStyle = fadeCov;
    ctx.fillRect(panelX, midY, panelW, 165 * pScale);

    const cx = w * 0.5;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${Math.round(18 * pScale)}px "Exo 2", "Onest", sans-serif`;
    drawTruncated(ctx, map.metadata.title, cx, midY + 12 * pScale, panelW - 24 * pScale);
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.font = `600 ${Math.round(13 * pScale)}px "Onest", sans-serif`;
    drawTruncated(ctx, map.metadata.artist, cx, midY + 34 * pScale, panelW - 24 * pScale);

    // Exact AccuracyCircle.cs (Outer accuracyCircle: #7CF6FF -> #BAFFA9 gradient, Inner 0.8f GradedCircles!)
    const circleY = midY + 168 * pScale;
    const outerR = 92 * pScale;
    const rankColor = getLazerRankColor(stats.gradeLetter);

    // Background circle (Gray(47), Alpha 0.5)
    ctx.strokeStyle = 'rgba(47, 47, 47, 0.5)';
    ctx.lineWidth = 20 * pScale;
    ctx.beginPath();
    ctx.arc(cx, circleY, outerR, 0, Math.PI * 2);
    ctx.stroke();

    // Sweeping accuracy arc (#7CF6FF -> #BAFFA9 vertical gradient, OutPow10)
    const accFillProg = easeOutPow10(Math.max(0, (prog - 0.1) / 0.6));
    const startAng = -Math.PI * 0.5;
    const endAng = startAng + Math.PI * 2 * Math.min(1, stats.accuracy) * accFillProg;
    const accGrad = ctx.createLinearGradient(cx, circleY - outerR, cx, circleY + outerR);
    accGrad.addColorStop(0, '#7CF6FF');
    accGrad.addColorStop(1, '#BAFFA9');
    ctx.strokeStyle = accGrad;
    ctx.lineWidth = 20 * pScale;
    ctx.beginPath();
    ctx.arc(cx, circleY, outerR, startAng, endAng);
    ctx.stroke();

    // Inner GradedCircles at 0.8f radius (AccuracyCircle.cs line 161: Size = new Vector2(0.8f))
    const innerR = outerR * 0.78;
    const segs: Array<[number, number, string]> = [
      [0.0, 0.6, '#ff5a5a'],
      [0.6, 0.7, '#ff8e5d'],
      [0.7, 0.8, '#e3b130'],
      [0.8, 0.9, '#88da20'],
      [0.9, 0.99, '#02b5c3'],
      [0.99, 1.0, '#de31ae'],
    ];
    const ringReveal = easeOutCubic(Math.max(0, (prog - 0.05) / 0.25));
    const gapRad = (2 / 360) * Math.PI * 2;
    ctx.lineWidth = 4.5 * pScale;
    for (const [a0, a1, col] of segs) {
      if (ringReveal <= a0) continue;
      const segEnd = Math.min(a1, ringReveal);
      const sAng = startAng + a0 * Math.PI * 2 + gapRad * 0.5;
      const eAng = startAng + segEnd * Math.PI * 2 - gapRad * 0.5;
      if (eAng <= sAng) continue;
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.arc(cx, circleY, innerR, sAng, eAng);
      ctx.stroke();
    }

    // RankText with OsuColour.ForRank glow
    ctx.save();
    ctx.translate(cx, circleY + 2 * pScale);
    ctx.scale(0.8 + 0.2 * gradeT, 0.8 + 0.2 * gradeT);
    ctx.shadowColor = rankColor;
    ctx.shadowBlur = 16 * pScale;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `800 ${Math.round(52 * pScale)}px "Exo 2", sans-serif`;
    ctx.fillText(gradeTxt, 0, 0);
    ctx.restore();

    // TotalScoreCounter (Torus light, comma-formatted)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `300 ${Math.round(44 * pScale)}px "Exo 2", "Onest", sans-serif`;
    ctx.fillText(Math.round(stats.score * countT).toLocaleString('en-US'), cx, midY + 278 * pScale);

    // StarRatingDisplay pill + ModDisplay centered cleanly within ScorePanel width (360px)
    const srColor = getStarRatingColor(stats.sr);
    const srW = 58 * pScale;
    const srY = midY + 332 * pScale;
    const visibleMods = settings.mods.filter((m) => Boolean(MOD_ICON_MAP[m]) || m.length > 0);
    const modOverlap = visibleMods.length > 3;
    const modIconSz = 24 * pScale;
    const modStep = modOverlap ? Math.max(modIconSz * 0.44, modIconSz - 8 * pScale) : modIconSz + 4 * pScale;
    const modsTotalW =
      visibleMods.length > 0 ? modIconSz + Math.max(0, visibleMods.length - 1) * modStep : 0;
    const totalMetaW = visibleMods.length > 0 ? srW + 8 * pScale + modsTotalW : srW;
    const srX = cx - Math.min(panelW - 24 * pScale, totalMetaW) * 0.5;
    roundRectPath(ctx, srX, srY, srW, 20 * pScale, 10 * pScale);
    ctx.fillStyle = srColor;
    ctx.fill();
    ctx.fillStyle = stats.sr >= 5.3 ? '#FFFFFF' : '#111111';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(11 * pScale)}px "Exo 2", sans-serif`;
    ctx.fillText(`★ ${stats.sr.toFixed(2)}`, srX + srW * 0.5, srY + 10.5 * pScale);
    drawModIconsRow(
      ctx,
      settings.mods,
      skin,
      onAssetReady,
      srX + srW + 8 * pScale,
      srY - 2 * pScale,
      modIconSz,
      modOverlap ? 8 * pScale : 4 * pScale,
      'left',
      '#FF66AB',
      modOverlap,
    );

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${Math.round(15 * pScale)}px "Onest", sans-serif`;
    drawTruncated(ctx, map.metadata.version, cx, midY + 362 * pScale, panelW - 24 * pScale);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = `500 ${Math.round(12 * pScale)}px "Onest", sans-serif`;
    drawTruncated(ctx, `mapped by ${map.metadata.creator}`, cx, midY + 382 * pScale, panelW - 24 * pScale);

    // Top 3 StatisticDisplay columns
    const statW = (panelW - 36 * pScale) / 3;
    const topStats = [
      { h: 'ACCURACY', v: `${(stats.accuracy * 100 * countT).toFixed(2)}%`, sub: '' },
      { h: 'COMBO', v: `${Math.round(stats.maxCombo * countT)}`, sub: `/${stats.maxComboMap}` },
      { h: 'PERFORMANCE', v: `${Math.round(stats.pp * countT)}`, sub: stats.ppUnit },
    ];
    for (let i = 0; i < topStats.length; i++) {
      const sx = panelX + 12 * pScale + i * (statW + 6 * pScale);
      const sy = midY + 414 * pScale;
      roundRectPath(ctx, sx, sy, statW, 13 * pScale, 6.5 * pScale);
      ctx.fillStyle = '#222222';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `600 ${Math.round(9.5 * pScale)}px "Onest", sans-serif`;
      ctx.fillText(topStats[i].h, sx + statW * 0.5, sy + 7 * pScale);

      ctx.textBaseline = 'top';
      ctx.font = `600 ${Math.round(19 * pScale)}px "Exo 2", sans-serif`;
      ctx.fillText(topStats[i].v + topStats[i].sub, sx + statW * 0.5, sy + 18 * pScale);
    }

    // Bottom 4 HitResultStatistic columns
    const hitW = (panelW - 42 * pScale) / 4;
    const hitStats = [
      { h: 'GREAT', v: stats.count300, c: '#66ccff' },
      { h: 'OK', v: stats.count100, c: '#b3d944' },
      { h: 'MEH', v: stats.count50, c: '#ffcc22' },
      { h: 'MISS', v: stats.countMiss, c: '#ed1121' },
    ];
    for (let i = 0; i < hitStats.length; i++) {
      const hx = panelX + 12 * pScale + i * (hitW + 6 * pScale);
      const hy = midY + 474 * pScale;
      roundRectPath(ctx, hx, hy, hitW, 13 * pScale, 6.5 * pScale);
      ctx.fillStyle = '#222222';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = hitStats[i].c;
      ctx.font = `700 ${Math.round(9.5 * pScale)}px "Onest", sans-serif`;
      ctx.fillText(hitStats[i].h, hx + hitW * 0.5, hy + 7 * pScale);

      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `600 ${Math.round(19 * pScale)}px "Exo 2", sans-serif`;
      ctx.fillText(String(hitStats[i].v), hx + hitW * 0.5, hy + 18 * pScale);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = `500 ${Math.round(10.5 * pScale)}px "Onest", sans-serif`;
    ctx.fillText(`Played on ${dateStr} · UR ${stats.ur.toFixed(1)}`, cx, midY + midH - 10 * pScale);
    ctx.restore();
    ctx.restore();
    return;
  }

  // 6. Director Results (1:1 ChingJe/osu-replay-director results.ts + results-left.ts + results-right.ts + DIRECTOR_THEME)
  if (style === 'ord-director') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.82, true, 1.0);
    const s1080 = Math.min(w / 1920, h / 1080);
    const ox1080 = (w - 1920 * s1080) * 0.5;
    const oy1080 = (h - 1080 * s1080) * 0.5;
    const pX = (x: number) => ox1080 + x * s1080;
    const pY = (y: number) => oy1080 + y * s1080;

    ctx.save();
    ctx.globalAlpha = enter;

    // Top-left Title + Artist + Mapper (results.ts: TITLE_X=80, HEAD_TOP=38, TITLE_SIZE=46)
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#ededf0';
    ctx.font = `900 ${Math.round(46 * s1080)}px "Saira Semi Condensed", "Exo 2", sans-serif`;
    drawTruncated(ctx, map.metadata.title.toUpperCase(), pX(80), pY(38), 960 * s1080);
    ctx.fillStyle = '#93939d';
    ctx.font = `700 ${Math.round(26 * s1080)}px "Saira Semi Condensed", sans-serif`;
    drawTruncated(ctx, map.metadata.artist.toUpperCase(), pX(80), pY(94), 860 * s1080);
    drawTruncated(ctx, `[${map.metadata.version.toUpperCase()}]  ·  MAPPED BY ${map.metadata.creator.toUpperCase()}`, pX(80), pY(126), 860 * s1080);

    // Top-right Stars plate (right=1134) + CS/AR/OD/HP bars (x=1190 + i*166, y=54..102)
    const srText = `★ ${stats.sr.toFixed(2)}`;
    ctx.font = `900 ${Math.round(38 * s1080)}px "Saira Semi Condensed", sans-serif`;
    const srW = ctx.measureText(srText).width + 32 * s1080;
    roundRectPath(ctx, pX(1134) - srW, pY(54), srW, 48 * s1080, 4 * s1080);
    ctx.fillStyle = '#8e9aff';
    ctx.fill();
    ctx.fillStyle = '#141416';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(srText, pX(1134) - srW * 0.5, pY(79));

    const ordBars = [
      { n: 'CS', v: diff.cs, c: '#ff7d7d', full: 10 },
      { n: 'AR', v: diff.ar, c: '#7ee07a', full: 11 },
      { n: 'OD', v: diff.od, c: '#b98cff', full: 11 },
      { n: 'HP', v: diff.hp, c: '#6f9bff', full: 10 },
    ];
    for (let i = 0; i < ordBars.length; i++) {
      const bx = pX(1190 + i * 166);
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#93939d';
      ctx.font = `700 ${Math.round(26 * s1080)}px "Saira Semi Condensed", sans-serif`;
      ctx.fillText(ordBars[i].n, bx, pY(54));
      ctx.textAlign = 'right';
      ctx.fillStyle = '#ededf0';
      ctx.fillText(ordBars[i].v.toFixed(1), bx + 146 * s1080, pY(54));
      roundRectPath(ctx, bx, pY(92), 146 * s1080, 10 * s1080, 4 * s1080);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fill();
      roundRectPath(ctx, bx, pY(92), 146 * s1080 * clamp01(ordBars[i].v / ordBars[i].full) * countT, 10 * s1080, 4 * s1080);
      ctx.fillStyle = ordBars[i].c;
      ctx.fill();
    }

    // PlayerRow (x=80, y=236, 84x84 avatar or cursor arrow)
    drawPlayerAvatarBox(ctx, playerAvatarImg, skin, onAssetReady, stats.playerName, pX(80), pY(236), 84 * s1080, 4 * s1080, '#2f2f35');
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#ededf0';
    ctx.font = `900 ${Math.round(44 * s1080)}px "Saira Semi Condensed", sans-serif`;
    drawTruncated(ctx, stats.playerName.toUpperCase(), pX(190), pY(238), 560 * s1080);
    ctx.fillStyle = '#93939d';
    ctx.font = `700 ${Math.round(26 * s1080)}px "Saira Semi Condensed", sans-serif`;
    ctx.fillText(`PLAYED ${dateStr}`, pX(190), pY(288));

    // Left column (results-left.ts): DIFFICULTY + 680x230 chart (x=80, y=446) + 1px rule y=728 + facts y=742
    ctx.fillStyle = '#93939d';
    ctx.font = `700 ${Math.round(20 * s1080)}px "Saira Semi Condensed", sans-serif`;
    ctx.fillText('DIFFICULTY', pX(80), pY(380));
    drawOrdStrainChart(ctx, map.strainPoints, pX(80), pY(446), 680 * s1080, 230 * s1080, '#8e9aff', easeOutCubic(prog / 0.45));

    ctx.fillStyle = 'rgba(147,147,157,0.24)';
    ctx.fillRect(pX(80), pY(728), 680 * s1080, 1 * s1080);

    const leftFacts = [
      { v: stats.ur.toFixed(2), l: 'UR' },
      { v: `${stats.negErr.toFixed(1)}/+${stats.posErr.toFixed(1)}ms`, l: 'ERROR' },
      { v: `${Math.round((map.metadata.bpmMain || 120) * diff.speedMultiplier)}`, l: 'BPM' },
    ];
    for (let i = 0; i < leftFacts.length; i++) {
      const fx = pX(80 + i * 228);
      ctx.fillStyle = '#ededf0';
      ctx.font = `900 ${Math.round(26 * s1080)}px "Saira Semi Condensed", sans-serif`;
      ctx.fillText(leftFacts[i].v, fx, pY(742));
      const vw = ctx.measureText(leftFacts[i].v).width;
      ctx.fillStyle = '#93939d';
      ctx.font = `700 ${Math.round(19 * s1080)}px "Saira Semi Condensed", sans-serif`;
      ctx.fillText(leftFacts[i].l, fx + vw + 8 * s1080, pY(748));
    }

    // Center Grade frame (grade-frame.ts ring style)
    const gcX = pX(1080);
    const gcY = pY(585);
    const gcR = 258 * s1080;
    const gradeColor = getLazerRankColor(stats.gradeLetter);

    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.arc(gcX, gcY + 6 * s1080, gcR + 6 * s1080, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(237, 237, 240, 0.9)';
    ctx.beginPath();
    ctx.arc(gcX, gcY, gcR + 6 * s1080, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(gcX, gcY, gcR, 0, Math.PI * 2);
    ctx.clip();
    drawCoverImage(ctx, bgImage, gcX - gcR, gcY - gcR, gcR * 2, gcR * 2, 1);
    ctx.fillStyle = 'rgba(8, 10, 16, 0.56)';
    ctx.fillRect(gcX - gcR, gcY - gcR, gcR * 2, gcR * 2);
    ctx.restore();

    ctx.save();
    ctx.translate(gcX, gcY);
    ctx.scale(0.8 + 0.2 * gradeT, 0.8 + 0.2 * gradeT);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = gradeColor;
    ctx.font = `900 ${Math.round(gcR * (gradeTxt === 'SS' ? 0.96 : 1.3))}px "Saira Semi Condensed", "Exo 2", sans-serif`;
    ctx.fillText(gradeTxt, 0, 8 * s1080);
    ctx.restore();

    drawModIconsRow(ctx, settings.mods, skin, onAssetReady, gcX, gcY + gcR + 18 * s1080, 44 * s1080, 8 * s1080, 'center', '#8e9aff', false);

    // Right column (results-right.ts: x=1440..1840)
    const rx = pX(1440);
    // EXACT results-right.ts: small "SCORE" tag (#ededf0 fill, #141416 text) + BIG white score digits BELOW at y+40!
    ctx.font = `800 ${Math.round(22 * s1080)}px "Saira Semi Condensed", sans-serif`;
    const tagW = ctx.measureText('SCORE').width + 24 * s1080;
    ctx.fillStyle = '#ededf0';
    ctx.fillRect(rx, pY(310), tagW, 30 * s1080);
    ctx.fillStyle = '#141416';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SCORE', rx + tagW * 0.5, pY(326));

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#ededf0';
    ctx.font = `900 ${Math.round(64 * s1080)}px "Saira Semi Condensed", sans-serif`;
    drawTruncated(ctx, Math.round(stats.score * countT).toLocaleString('en-US'), rx, pY(350), 400 * s1080);

    // Combo at y=444
    ctx.fillStyle = '#ededf0';
    ctx.font = `900 ${Math.round(40 * s1080)}px "Saira Semi Condensed", sans-serif`;
    const cbStr = String(Math.round(stats.maxCombo * countT));
    ctx.fillText(cbStr, rx, pY(444));
    const cbW = ctx.measureText(cbStr).width;
    ctx.fillStyle = '#93939d';
    ctx.fillText(`/ ${stats.maxComboMap}`, rx + cbW + 10 * s1080, pY(444));

    // Accent PP tag (#8e9aff fill, #141416 ink) + FC pp beside it at y=512
    const ppStr = `${Math.round(stats.pp * countT)} ${stats.ppUnit.toUpperCase()}`;
    ctx.font = `900 ${Math.round(46 * s1080)}px "Saira Semi Condensed", sans-serif`;
    const ppW = ctx.measureText(ppStr).width + 32 * s1080;
    ctx.fillStyle = '#8e9aff';
    ctx.fillRect(rx, pY(512), ppW, 64 * s1080);
    ctx.fillStyle = '#141416';
    ctx.textBaseline = 'middle';
    ctx.fillText(ppStr, rx + 16 * s1080, pY(545));

    ctx.fillStyle = '#93939d';
    ctx.font = `700 ${Math.round(28 * s1080)}px "Saira Semi Condensed", sans-serif`;
    ctx.fillText(stats.countMiss === 0 ? 'FC' : `FC ${Math.round(stats.maxPp)}`, rx + ppW + 18 * s1080, pY(545));

    // Accuracy at y=610
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#ededf0';
    ctx.font = `900 ${Math.round(58 * s1080)}px "Saira Semi Condensed", sans-serif`;
    ctx.fillText(`${(stats.accuracy * 100 * countT).toFixed(2)}%`, rx, pY(610));

    // Exact slanted judgementCells (judgements.ts: width=400, height=84, slant=16, gap=8)
    const jItems = [
      { n: 'GREAT', v: stats.count300, c: '#62b8ff' },
      { n: 'OK', v: stats.count100, c: '#7fdc8a' },
      { n: 'MEH', v: stats.count50, c: '#efc659' },
      { n: 'MISS', v: stats.countMiss, c: '#ff6b78' },
    ];
    const slant = 14 * s1080;
    const jGap = 8 * s1080;
    const jCellW = (400 * s1080 - jGap * 3) / 4;
    const jH = 84 * s1080;
    for (let i = 0; i < jItems.length; i++) {
      const jx = rx + i * (jCellW + jGap);
      const jy = pY(708);
      ctx.beginPath();
      ctx.moveTo(jx + slant, jy);
      ctx.lineTo(jx + jCellW, jy);
      ctx.lineTo(jx + jCellW - slant, jy + jH);
      ctx.lineTo(jx, jy + jH);
      ctx.closePath();
      ctx.fillStyle = jItems[i].c;
      ctx.fill();

      ctx.fillStyle = '#141416';
      ctx.textAlign = 'left';
      ctx.font = `800 ${Math.round(17 * s1080)}px "Saira Semi Condensed", sans-serif`;
      ctx.fillText(jItems[i].n, jx + slant + 4 * s1080, jy + 8 * s1080);
      ctx.textAlign = 'right';
      ctx.font = `900 ${Math.round(34 * s1080)}px "Saira Semi Condensed", sans-serif`;
      ctx.fillText(String(jItems[i].v), jx + jCellW - slant - 2 * s1080, jy + 36 * s1080);
    }

    ctx.restore();
    return;
  }

  // 7. Simplistic by jassper0 (1:1 tosuapp/counters: #313131->#161616 bar, #5837EC accent, progress #line, bold 75px Rank, PP + h100/h50/h0 <hr>)
  if (style === 'tosu-glass') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.58, true, 1.0);
    ctx.save();
    ctx.globalAlpha = enter;

    const cs = 1.48 * s;
    const rankBox = 110 * cs;
    const boxW = 540 * cs;
    const boxH = 98 * cs;
    const totalW = rankBox + 14 * cs + boxW;
    const startX = (w - totalW) * 0.5;
    const boxY = (h - boxH) * 0.52;
    const boxX = startX + rankBox + 14 * cs;

    // Beatmap title + player clean header above bar
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(28 * s)}px "Onest", "Exo 2", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title} [${map.metadata.version}]`, w * 0.5, boxY - 92 * s, 960 * s);
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.font = `500 ${Math.round(18 * s)}px "Onest", sans-serif`;
    drawTruncated(ctx, `${stats.playerName}  ·  ${Math.round(stats.score * countT).toLocaleString('en-US')}  ·  ${(stats.accuracy * 100 * countT).toFixed(2)}%  ·  ${Math.round(stats.maxCombo * countT)}x/${stats.maxComboMap}x  ·  UR ${stats.ur.toFixed(1)}`, w * 0.5, boxY - 52 * s, 960 * s);

    // .rank (75px letter)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = getLazerRankColor(stats.gradeLetter);
    ctx.font = `800 ${Math.round(78 * cs * (0.85 + 0.15 * gradeT))}px Arial, Helvetica, sans-serif`;
    ctx.fillText(gradeTxt, startX + rankBox * 0.5, boxY + boxH * 0.5);

    // #line behind .box (Simplistic accent gradient rgb(88, 55, 236) -> rgb(48, 29, 131))
    ctx.save();
    ctx.shadowColor = '#000000';
    ctx.shadowBlur = 20 * s;
    roundRectPath(ctx, boxX, boxY + 4 * cs, boxW, boxH, 10 * cs);
    ctx.fillStyle = '#6B7280';
    ctx.fill();
    ctx.restore();
    roundRectPath(ctx, boxX, boxY + 4 * cs, boxW, boxH, 10 * cs);
    const lineGrad = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY);
    lineGrad.addColorStop(0, 'rgb(88, 55, 236)');
    lineGrad.addColorStop(1, 'rgb(48, 29, 131)');
    ctx.fillStyle = lineGrad;
    ctx.fill();

    // .box (linear-gradient(90deg, #313131, #161616), border-radius: 10px)
    roundRectPath(ctx, boxX, boxY, boxW, boxH, 10 * cs);
    const bGrad = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY);
    bGrad.addColorStop(0, '#313131');
    bGrad.addColorStop(1, '#161616');
    ctx.fillStyle = bGrad;
    ctx.fill();

    // Left PP + accent "pp"
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const ppNum = `${Math.round(stats.pp * countT)}`;
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(44 * cs)}px Arial, Helvetica, sans-serif`;
    ctx.fillText(ppNum, boxX + 26 * cs, boxY + boxH * 0.5);
    const ppW = ctx.measureText(ppNum).width;
    ctx.fillStyle = 'rgb(88, 55, 236)';
    ctx.fillText(stats.ppUnit, boxX + 28 * cs + ppW, boxY + boxH * 0.5);

    // Right h100 / h50 / h0 with <hr> underlines
    const hits = [
      { v: stats.count100, c: '#6EF063' },
      { v: stats.count50, c: '#F0E263' },
      { v: stats.countMiss, c: '#F06363' },
    ];
    for (let i = 0; i < hits.length; i++) {
      const hx = boxX + 260 * cs + i * 92 * cs;
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.font = `700 ${Math.round(30 * cs)}px Arial, Helvetica, sans-serif`;
      ctx.fillText(String(hits[i].v), hx, boxY + boxH * 0.44);
      ctx.fillStyle = hits[i].c;
      ctx.fillRect(hx - 24 * cs, boxY + boxH * 0.68, 48 * cs, 3 * cs);
    }

    drawModIconsRow(ctx, settings.mods, skin, onAssetReady, w * 0.5, boxY + boxH + 34 * s, 42 * s, 8 * s, 'center', '#5837EC', false);
    ctx.restore();
    return;
  }

  // 8. CPOL / DarkAndWhite by cyperdark (1:1 tosuapp/counters: black pill, top white line, PP left, raised white card x100/x50/x0 right)
  if (style === 'cpol') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.58, false, 1.0);
    ctx.save();
    ctx.globalAlpha = enter;

    const cs = 1.38 * s;
    const bw = 720 * cs;
    const bh = 122 * cs;
    const bx = (w - bw) * 0.5;
    const by = (h - bh) * 0.52;

    // Map + score clean header
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(28 * s)}px "Roboto", "Onest", sans-serif`;
    drawTruncated(ctx, `${stats.playerName} | ${map.metadata.artist} - ${map.metadata.title} [${map.metadata.version}]`, w * 0.5, by - 96 * s, 1060 * s);
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.font = `500 ${Math.round(19 * s)}px "Roboto", sans-serif`;
    ctx.fillText(`${gradeTxt}  ·  ${Math.round(stats.score * countT).toLocaleString('en-US')}  ·  ${(stats.accuracy * 100 * countT).toFixed(2)}%  ·  ${Math.round(stats.maxCombo * countT)}x/${stats.maxComboMap}x  ·  UR ${stats.ur.toFixed(1)}`, w * 0.5, by - 52 * s);

    // .main (#000000, border-radius: 6px)
    roundRectPath(ctx, bx, by, bw, bh, 8 * cs);
    ctx.fillStyle = '#000000';
    ctx.fill();

    // .main .line (white progress pill at top)
    roundRectPath(ctx, bx + 18 * cs, by + 8 * cs, bw - 36 * cs, 4 * cs, 2 * cs);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    // Left PP counter (50px Roboto)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `500 ${Math.round(48 * cs)}px "Roboto", sans-serif`;
    ctx.fillText(`${Math.round(stats.pp * countT)}${stats.ppUnit.toUpperCase()}`, bx + 118 * cs, by + bh * 0.54);

    // Right white raised .hits block (box-shadow: 0 6px 0 #ccc, black text: h100 x100, h50 x50, h0 x0)
    const hw = 450 * cs;
    const hh = 70 * cs;
    const hx = bx + bw - hw - 26 * cs;
    const hy = by + 28 * cs;
    roundRectPath(ctx, hx, hy + 6 * cs, hw, hh, 10 * cs);
    ctx.fillStyle = '#CCCCCC';
    ctx.fill();
    roundRectPath(ctx, hx, hy, hw, hh, 10 * cs);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    const hits = [
      { v: stats.count100, suf: 'x100' },
      { v: stats.count50, suf: 'x50' },
      { v: stats.countMiss, suf: 'x0' },
    ];
    for (let i = 0; i < hits.length; i++) {
      const cxHit = hx + hw * ((i + 0.5) / 3);
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#000000';
      ctx.font = `600 ${Math.round(38 * cs)}px "Roboto", sans-serif`;
      const numStr = String(hits[i].v);
      const nw = ctx.measureText(numStr).width;
      ctx.font = `500 ${Math.round(22 * cs)}px "Roboto", sans-serif`;
      const sw = ctx.measureText(hits[i].suf).width;
      const lx = cxHit - (nw + sw) * 0.5;
      ctx.textAlign = 'left';
      ctx.font = `600 ${Math.round(38 * cs)}px "Roboto", sans-serif`;
      ctx.fillText(numStr, lx, hy + hh * 0.52);
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.font = `500 ${Math.round(22 * cs)}px "Roboto", sans-serif`;
      ctx.fillText(hits[i].suf, lx + nw + 2 * cs, hy + hh * 0.57);
    }

    drawModIconsRow(ctx, settings.mods, skin, onAssetReady, w * 0.5, by + bh + 30 * s, 42 * s, 8 * s, 'center', '#FFFFFF', false);
    ctx.restore();
    return;
  }

  // 9. Circle People YouTube End Screen (Distinct authentic Circle People endscreen: Left Credits + Right 2 16:9 slots + Circle People subscribe ring)
  if (style === 'circle-people') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.72, true, 1.0);
    ctx.save();
    ctx.globalAlpha = enter;

    // Top banner: "Thanks for watching!"
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `800 ${Math.round(42 * s)}px "Exo 2", sans-serif`;
    ctx.fillText('Thanks for watching!', ox + 64 * s, oy + 52 * s);
    ctx.fillStyle = '#FF4E88';
    ctx.fillRect(ox + 64 * s, oy + 108 * s, 120 * s, 4 * s);

    // Left column credits (Beatmap / Player / Score / Acc / PP)
    const lx = ox + 64 * s;
    drawPlayerAvatarBox(ctx, playerAvatarImg, skin, onAssetReady, stats.playerName, lx, oy + 148 * s, 82 * s, 41 * s, '#FF4E88');
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(26 * s)}px "Onest", sans-serif`;
    drawTruncated(ctx, stats.playerName, lx + 102 * s, oy + 156 * s, 360 * s);
    ctx.fillStyle = '#FF4E88';
    ctx.font = `600 ${Math.round(20 * s)}px "Onest", sans-serif`;
    ctx.fillText(`${gradeTxt}  ·  ${(stats.pp * countT).toFixed(1)} ${stats.ppUnit}`, lx + 102 * s, oy + 190 * s);

    const rows = [
      { l: 'Beatmap', v: `${map.metadata.artist} - ${map.metadata.title}` },
      { l: 'Difficulty', v: `[${map.metadata.version}] (${stats.sr.toFixed(2)}★)` },
      { l: 'Mapper', v: map.metadata.creator },
      { l: 'Score', v: `${Math.round(stats.score * countT).toLocaleString('en-US')} (${(stats.accuracy * 100 * countT).toFixed(2)}%)` },
      { l: 'Combo / Hits', v: `${stats.maxCombo}x / ${stats.maxComboMap}x · 300:${stats.count300} 100:${stats.count100} 50:${stats.count50} X:${stats.countMiss}` },
    ];
    for (let i = 0; i < rows.length; i++) {
      const ry = oy + 264 * s + i * 62 * s;
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.font = `600 ${Math.round(14 * s)}px "Onest", sans-serif`;
      ctx.fillText(rows[i].l.toUpperCase(), lx, ry);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `600 ${Math.round(20 * s)}px "Onest", sans-serif`;
      drawTruncated(ctx, rows[i].v, lx, ry + 20 * s, 460 * s);
    }
    drawModIconsRow(ctx, settings.mods, skin, onAssetReady, lx, oy + 592 * s, 40 * s, 8 * s, 'left', '#FF4E88', false);

    // Right side: 2 stacked 16:9 YouTube Endscreen boxes + circular white/pink Circle People badge with symmetric gutters
    const vw = 376 * s;
    const vh = 211 * s;
    const vx = ox + 840 * s;
    for (const vy of [oy + 98 * s, oy + 356 * s]) {
      roundRectPath(ctx, vx, vy, vw, vh, 10 * s);
      ctx.fillStyle = 'rgba(15, 16, 22, 0.56)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 2 * s;
      ctx.stroke();
    }
    const subCx = ox + 694 * s;
    const subCy = oy + 410 * s;
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 5 * s;
    ctx.beginPath();
    ctx.arc(subCx, subCy, 70 * s, 0, Math.PI * 1.45);
    ctx.stroke();
    ctx.strokeStyle = '#FF4E88';
    ctx.lineWidth = 4 * s;
    ctx.beginPath();
    ctx.arc(subCx, subCy, 56 * s, Math.PI * 0.5, Math.PI * 1.85);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(14 * s)}px "Onest", sans-serif`;
    ctx.fillText('CIRCLE PEOPLE', subCx, subCy);
    ctx.restore();
    return;
  }

  // 10. BTMC-Overlay by Happy_24 (1:1 tosuapp/counters)
  if (style === 'btmc-stream') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.68, true, 1.0);
    ctx.save();
    ctx.globalAlpha = enter;

    const cs = 1.48 * s;
    const cardW = 570 * cs;
    const cardH = 114 * cs;
    const cardX = (w - cardW) * 0.5;
    const cardY = (h - cardH) * 0.44;
    const leftW = cardW * 0.6;
    const rightX = cardX + leftW;
    const rightW = cardW * 0.4;

    ctx.save();
    ctx.shadowColor = '#F3F589';
    ctx.shadowBlur = 18 * s;
    roundRectPath(ctx, cardX, cardY, cardW, cardH, 18 * s);
    ctx.fillStyle = '#072045';
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRectPath(ctx, cardX, cardY, cardW, cardH, 18 * s);
    ctx.clip();
    const bgG = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
    bgG.addColorStop(0, '#1D3860');
    bgG.addColorStop(1, '#072045');
    ctx.fillStyle = bgG;
    ctx.fillRect(cardX, cardY, cardW, cardH);

    // Left BG
    ctx.save();
    ctx.beginPath();
    ctx.rect(cardX, cardY, leftW, cardH);
    ctx.clip();
    drawCoverImage(ctx, bgImage, cardX, cardY, leftW, cardH, 1.0);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(cardX, cardY, leftW, cardH);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(24 * s)}px "Baloo 2", "Exo 2", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title}`, cardX + 16 * s, cardY + 12 * s, leftW - 32 * s);
    ctx.fillStyle = '#C2C2C2';
    ctx.font = `500 ${Math.round(18 * s)}px "Baloo 2", sans-serif`;
    drawTruncated(ctx, `[${map.metadata.version}]  ·  ${gradeTxt}  ·  ${(stats.accuracy * 100 * countT).toFixed(2)}%`, cardX + 16 * s, cardY + 42 * s, leftW - 32 * s);

    const srX = cardX + 16 * s;
    const srY = cardY + cardH - 42 * s;
    roundRectPath(ctx, srX, srY, 92 * s, 30 * s, 8 * s);
    ctx.fillStyle = '#F06363';
    ctx.fill();
    ctx.fillStyle = '#FFDD55';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(18 * s)}px "Baloo 2", sans-serif`;
    ctx.fillText(`★ ${stats.sr.toFixed(2)}`, srX + 46 * s, srY + 16 * s);

    const cols = [
      { l: 'SCORE', v: Math.round(stats.score * countT).toLocaleString('en-US') },
      { l: 'COMBO', v: `${stats.maxCombo}x` },
      { l: 'UR', v: stats.ur.toFixed(1) },
    ];
    let cxCol = srX + 104 * s;
    const cStep = (leftW - 128 * s) / cols.length;
    ctx.fillStyle = '#FFFFFF';
    for (const c of cols) {
      const mx = cxCol + cStep * 0.5;
      ctx.font = `700 ${Math.round(11 * s)}px "Baloo 2", sans-serif`;
      ctx.fillText(c.l, mx, srY + 4 * s);
      ctx.font = `700 ${Math.round(15 * s)}px "Baloo 2", sans-serif`;
      ctx.fillText(c.v, mx, srY + 21 * s);
      cxCol += cStep;
    }
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = '#254982';
    ctx.lineWidth = Math.max(2, 3.5 * s);
    ctx.setLineDash([7 * s, 5 * s]);
    ctx.beginPath();
    ctx.moveTo(rightX, cardY);
    ctx.lineTo(rightX, cardY + cardH);
    ctx.moveTo(rightX, cardY + cardH * 0.58);
    ctx.lineTo(cardX + cardW, cardY + cardH * 0.58);
    ctx.stroke();
    ctx.restore();

    const bHits = [
      { v: stats.count100, c: '#6EF063' },
      { v: stats.count50, c: '#F0E263' },
      { v: stats.countMiss, c: '#F06363' },
    ];
    for (let i = 0; i < bHits.length; i++) {
      const dx = rightX + rightW * ((i + 0.5) / 3);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.round(24 * s)}px "Baloo 2", sans-serif`;
      ctx.fillText(String(bHits[i].v), dx, cardY + 30 * s);
      roundRectPath(ctx, dx - 18 * s, cardY + 50 * s, 36 * s, 7 * s, 3.5 * s);
      ctx.fillStyle = bHits[i].c;
      ctx.fill();
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(26 * s)}px "Baloo 2", sans-serif`;
    ctx.fillText(`${Math.round(stats.pp * countT)} / ${Math.round(stats.maxPp)}${stats.ppUnit}`, rightX + rightW * 0.5, cardY + cardH * 0.8);
    ctx.restore();

    roundRectPath(ctx, cardX, cardY, cardW, cardH, 18 * s);
    ctx.strokeStyle = '#F3F589';
    ctx.lineWidth = Math.max(2, 4.5 * s);
    ctx.stroke();

    drawOrdStrainChart(ctx, map.strainPoints, cardX + 20 * s, cardY + cardH + 6 * s, cardW - 40 * s, 78 * s, '#F3F589', easeOutCubic(prog / 0.45));
    drawModIconsRow(ctx, settings.mods, skin, onAssetReady, w * 0.5, cardY + cardH + 96 * s, 42 * s, 8 * s, 'center', '#F3F589', false);
    ctx.restore();
    return;
  }

  // 11. OWC / WaveTournament by VictimCrasher (1:1 tosuapp/counters)
  if (style === 'owc-broadcast') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.72, true, 1.0);
    ctx.save();
    ctx.globalAlpha = enter;

    ctx.fillStyle = 'rgba(10, 14, 22, 0.9)';
    ctx.fillRect(0, 0, w, 134 * s);

    roundRectPath(ctx, ox + 100 * s, 37 * s, 390 * s, 54 * s, 25 * s);
    ctx.fillStyle = '#007E93';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(24 * s)}px "Rubik", "Onest", sans-serif`;
    drawTruncated(ctx, stats.playerName, ox + 128 * s, 64 * s, 330 * s);

    roundRectPath(ctx, ox + 790 * s, 37 * s, 390 * s, 54 * s, 25 * s);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = Math.max(1, 1.5 * s);
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'right';
    ctx.fillText(`${gradeTxt} · ${(stats.accuracy * 100 * countT).toFixed(2)}%`, ox + 1152 * s, 64 * s);

    // Center results block
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(74 * s)}px "Rubik", "Exo 2", sans-serif`;
    ctx.fillText(Math.round(stats.score * countT).toLocaleString('en-US'), w * 0.5, oy + 206 * s);

    ctx.fillStyle = '#38BDF8';
    ctx.font = `700 ${Math.round(30 * s)}px "Rubik", sans-serif`;
    ctx.fillText(`${Math.round(stats.maxCombo * countT)}x / ${stats.maxComboMap}x   ·   ${(stats.pp * countT).toFixed(1)} ${stats.ppUnit}   ·   UR ${stats.ur.toFixed(2)}`, w * 0.5, oy + 296 * s);

    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = `600 ${Math.round(22 * s)}px "Rubik", sans-serif`;
    ctx.fillText(`300: ${stats.count300}   ·   100: ${stats.count100}   ·   50: ${stats.count50}   ·   Miss: ${stats.countMiss}`, w * 0.5, oy + 348 * s);

    // Bottom NowPlaying container
    const mw = 680 * s;
    const mh = 136 * s;
    const mx = (w - mw) * 0.5;
    const my = oy + 462 * s;
    ctx.save();
    roundRectPath(ctx, mx, my, mw, mh, 14 * s);
    ctx.clip();
    drawCoverImage(ctx, bgImage, mx, my, mw, mh, 1.0);
    ctx.fillStyle = 'rgba(0,0,0,0.58)';
    ctx.fillRect(mx, my, mw, mh);
    ctx.restore();

    roundRectPath(ctx, w * 0.5 - 120 * s, my - 20 * s, 240 * s, 36 * s, 25 * s);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.fillStyle = '#007E93';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(18 * s)}px "Rubik", sans-serif`;
    ctx.fillText('Now Playing', w * 0.5, my - 2 * s);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(26 * s)}px "Rubik", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title}`, w * 0.5, my + 52 * s, mw - 40 * s);
    ctx.fillStyle = '#E2E8F0';
    ctx.font = `500 ${Math.round(19 * s)}px "Rubik", sans-serif`;
    drawTruncated(ctx, `[${map.metadata.version}] · ${stats.sr.toFixed(2)}★`, w * 0.5, my + 94 * s, mw - 40 * s);

    if (settings.mods.length > 0) {
      drawModIconsRow(ctx, settings.mods, skin, onAssetReady, w * 0.5, my + mh + 22 * s, 38 * s, 8 * s, 'center', '#38BDF8', false);
    }
    ctx.restore();
    return;
  }

  // 12. ANON OVERLAY by ANON TOKYO (#rankingPanel: skewX(5deg) song/player cards, skewX(-5deg) white score/stats, 4 dark judgement cards, 500px italic grade left)
  if (style === 'tokyo-neon') {
    drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.52, false, 1.0);
    ctx.save();
    ctx.globalAlpha = enter;

    const s1080 = Math.min(w / 1920, h / 1080);
    const ox1080 = (w - 1920 * s1080) * 0.5;
    const oy1080 = (h - 1080 * s1080) * 0.5;
    const px = (x: number) => ox1080 + x * s1080;
    const py = (y: number) => oy1080 + y * s1080;

    // Clip to 1920x1080 virtual bounds so right-bleeding ANON OVERLAY cards cleanly flush with frame edge
    ctx.beginPath();
    ctx.rect(ox1080, oy1080, 1920 * s1080, 1080 * s1080);
    ctx.clip();

    const drawSkewCard = (
      x: number,
      y: number,
      cw: number,
      ch: number,
      skewDeg: number,
      fill: string,
      border?: string,
    ) => {
      ctx.save();
      ctx.translate(x + cw * 0.5, y + ch * 0.5);
      ctx.transform(1, 0, Math.tan((skewDeg * Math.PI) / 180), 1, 0, 0);
      roundRectPath(ctx, -cw * 0.5, -ch * 0.5, cw, ch, 20 * s1080);
      ctx.fillStyle = fill;
      ctx.fill();
      if (border) {
        ctx.strokeStyle = border;
        ctx.lineWidth = Math.max(1, 1.5 * s1080);
        ctx.stroke();
      }
      ctx.restore();
    };

    // Giant bottom-left italic grade (text-[500px] italic tracking-tighter drop-shadow-ranking-grade)
    const gradeColors: Record<string, string> = {
      XH: '#ffffff',
      X: '#ffc750',
      SH: '#ffffff',
      S: '#ffd986',
      A: '#42ff81',
      B: '#42cdff',
      C: '#e494ff',
      D: '#ff7e80',
    };
    const gCol = gradeColors[stats.gradeLetter] ?? '#ffffff';
    ctx.save();
    ctx.shadowColor = gCol + '88';
    ctx.shadowBlur = 45 * s1080;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = gCol;
    ctx.font = `italic 800 ${Math.round(460 * s1080 * (0.85 + 0.15 * gradeT))}px "Exo 2", sans-serif`;
    ctx.fillText(gradeTxt, px(430), py(610));
    ctx.restore();

    // Top-right song card (skewX(5deg) bg-black/50 border-white/40)
    drawSkewCard(px(1080), py(40), 870 * s1080, 125 * s1080, 5, 'rgba(0,0,0,0.5)', 'rgba(255,255,255,0.4)');
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(34 * s1080)}px "Onest", sans-serif`;
    drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title}`, px(1124), py(62), 750 * s1080);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = `italic 500 ${Math.round(23 * s1080)}px "Onest", sans-serif`;
    drawTruncated(ctx, `Difficulty: ${map.metadata.version} - Mapped by ${map.metadata.creator}`, px(1124), py(108), 750 * s1080);

    // Player card (skewX(5deg) bg-black/50 border-white/40) - avatar inset cleanly so skew never overlaps border
    drawSkewCard(px(1480), py(182), 470 * s1080, 90 * s1080, 5, 'rgba(0,0,0,0.5)', 'rgba(255,255,255,0.4)');
    drawPlayerAvatarBox(ctx, playerAvatarImg, skin, onAssetReady, stats.playerName, px(1498), py(188), 78 * s1080, 16 * s1080);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(24 * s1080)}px "Onest", sans-serif`;
    drawTruncated(ctx, stats.playerName, px(1594), py(198), 280 * s1080);
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.font = `500 ${Math.round(17 * s1080)}px "Onest", sans-serif`;
    ctx.fillText(`performance  ${(stats.pp * countT).toFixed(0)} ${stats.ppUnit}`, px(1594), py(234));

    // White antiSkewCard mods + score + 3 stats + 4 dark judgement cards
    const accentInk = '#1E293B';
    if (settings.mods.length > 0) {
      drawSkewCard(px(1640), py(415), 310 * s1080, 90 * s1080, -5, 'rgba(255,255,255,0.95)');
      ctx.fillStyle = accentInk;
      ctx.font = `500 ${Math.round(18 * s1080)}px "Onest", sans-serif`;
      ctx.fillText('mods', px(1676), py(428));
      drawModIconsRow(ctx, settings.mods, skin, onAssetReady, px(1676), py(454), 34 * s1080, 6 * s1080, 'left', accentInk, settings.mods.length > 4);
    }

    // Score card
    drawSkewCard(px(995), py(525), 955 * s1080, 200 * s1080, -5, 'rgba(255,255,255,0.95)');
    ctx.fillStyle = accentInk;
    ctx.font = `500 ${Math.round(36 * s1080)}px "Onest", sans-serif`;
    ctx.fillText('score', px(1065), py(548));
    ctx.font = `800 ${Math.round(92 * s1080)}px "Exo 2", sans-serif`;
    drawTruncated(ctx, Math.round(stats.score * countT).toLocaleString('en-US'), px(1065), py(598), 820 * s1080);

    // Accuracy / Combo / Performance white cards
    const midCards = [
      { l: 'accuracy', v: `${(stats.accuracy * 100 * countT).toFixed(2)}%`, x: 1035, w: 250 },
      { l: 'combo', v: `${Math.round(stats.maxCombo * countT)}x`, x: 1300, w: 250 },
      { l: 'performance', v: `${Math.round(stats.pp * countT)}${stats.ppUnit}`, x: 1565, w: 385 },
    ];
    for (const c of midCards) {
      drawSkewCard(px(c.x), py(745), c.w * s1080, 100 * s1080, -5, 'rgba(255,255,255,0.95)');
      ctx.fillStyle = accentInk;
      ctx.font = `500 ${Math.round(18 * s1080)}px "Onest", sans-serif`;
      ctx.fillText(c.l, px(c.x + 32), py(762));
      ctx.font = `700 ${Math.round(38 * s1080)}px "Exo 2", sans-serif`;
      drawTruncated(ctx, c.v, px(c.x + 32), py(788), (c.w - 48) * s1080);
    }

    // Bottom 4 judgement cards (dark bg-black/50 border-white/40)
    const jCards = [
      { l: 'great', v: stats.count300, c: '#8bc7ff', x: 1075, w: 200 },
      { l: 'good', v: stats.count100, c: '#6cff8c', x: 1290, w: 200 },
      { l: 'meh', v: stats.count50, c: '#ffe063', x: 1505, w: 200 },
      { l: 'miss', v: stats.countMiss, c: '#ff638a', x: 1720, w: 230 },
    ];
    for (const j of jCards) {
      drawSkewCard(px(j.x), py(865), j.w * s1080, 100 * s1080, -5, 'rgba(0,0,0,0.5)', 'rgba(255,255,255,0.4)');
      ctx.fillStyle = j.c;
      ctx.font = `600 ${Math.round(18 * s1080)}px "Onest", sans-serif`;
      ctx.fillText(j.l, px(j.x + 32), py(882));
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.round(38 * s1080)}px "Exo 2", sans-serif`;
      ctx.fillText(String(j.v), px(j.x + 32), py(908));
    }
    ctx.restore();
    return;
  }

  // 13. Minimal / Triangles Lazer PP by uwuclxdy (1:1 tosuapp/counters + ppy/osu drifting triangles)
  drawFullBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.72, true, 1.0);
  ctx.save();
  ctx.globalAlpha = enter;
  drawDanserTriangles(ctx, w, h, prog, ['#E0FFFF', '#FFFFFF', '#7CC4FF'], 28);

  const cx = w * 0.5;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = getLazerRankColor(stats.gradeLetter);
  ctx.font = `800 ${Math.round(140 * s * (0.8 + 0.2 * gradeT))}px "Exo 2", sans-serif`;
  ctx.fillText(gradeTxt, cx, oy + 206 * s);

  ctx.textBaseline = 'top';
  ctx.fillStyle = '#E0FFFF';
  ctx.font = `700 ${Math.round(44 * s)}px "Exo 2", sans-serif`;
  ctx.fillText(`${Math.round(stats.score * countT).toLocaleString('en-US')}   ·   ${(stats.accuracy * 100 * countT).toFixed(2)}%`, cx, oy + 314 * s);
  ctx.font = `600 ${Math.round(28 * s)}px "Exo 2", sans-serif`;
  ctx.fillText(`${Math.round(stats.pp * countT)} ${stats.ppUnit.toUpperCase()}   ·   ${Math.round(stats.maxCombo * countT)}x/${stats.maxComboMap}x   ·   UR ${stats.ur.toFixed(1)}`, cx, oy + 378 * s);
  ctx.fillStyle = 'rgba(224,255,255,0.75)';
  ctx.font = `500 ${Math.round(18 * s)}px "Onest", sans-serif`;
  ctx.fillText(`300: ${stats.count300}   100: ${stats.count100}   50: ${stats.count50}   MISS: ${stats.countMiss}`, cx, oy + 436 * s);
  drawTruncated(ctx, `${map.metadata.artist} - ${map.metadata.title} [${map.metadata.version}] · ${stats.playerName}`, cx, oy + 482 * s, 960 * s);
  drawModIconsRow(ctx, settings.mods, skin, onAssetReady, cx, oy + 530 * s, 38 * s, 8 * s, 'center', '#E0FFFF', false);
  ctx.restore();
}
