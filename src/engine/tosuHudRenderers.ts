import type {
  ActiveGameplayState,
  BeatmapData,
  HudPresetId,
  ModKey,
  RenderSettings,
} from '../types/osu';
import type { ComputedDifficulty } from './osuParser';
import { drawStreamerHud } from './streamerHudRenderers';

export interface TosuJudgementSample {
  time: number;
  judgement: 300 | 100 | 50 | 0;
}

export interface KeyTrailSegment {
  start: number;
  end: number | null;
}

import {
  drawLeaderboardAvatar,
  getHudLeaderboardTracker,
} from './leaderboardAnim';

export interface TosuHudLeaderboardEntry {
  scoreId: string;
  name: string;
  score: number;
  combo: number;
  avatarUrl?: string;
}

export interface TosuHudContext {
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
  playerAvatarImg?: HTMLImageElement | null;
  playerAvatarUrl?: string;
  onAssetReady?: () => void;
  lastJudgIdx: number;
  judgementEvents: TosuJudgementSample[];
  recentHits: Array<{ time: number; offset: number; judgement: 300 | 100 | 50 | 0 }>;
  leaderboardOpponents: TosuHudLeaderboardEntry[];
  k1Segments: KeyTrailSegment[];
  k2Segments: KeyTrailSegment[];
  frameDt: number;
  didSeek: boolean;
  enterEase: number;
  firstObjTime: number;
  lastObjEndTime: number;
  // Smoothed display values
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
  // Animation pulses (0..1)
  hitPulse300: number;
  hitPulse100: number;
  hitPulse50: number;
  hitPulseMiss: number;
  comboPulse: number;
  comboBreakPulse: number;
  displayPpPulse: number;
  rankPopAnim: number;
  simplisticFcPillAnim: number;
  k1PressAnim: number;
  k2PressAnim: number;
  k1CountPulse: number;
  k2CountPulse: number;
  gradeRaw: string;
  gradeText: string;
  smoothRankColor: string;
  // Shared renderer helpers & caches
  drawOdometerText: (
    ctx: CanvasRenderingContext2D,
    reelKey: string,
    text: string,
    x: number,
    y: number,
    fontPx: number,
    align?: 'left' | 'right' | 'center',
    baseline?: 'top' | 'middle' | 'bottom' | 'alphabetic',
    tauMs?: number,
  ) => number;
  traceRoundedRect: (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => void;
  drawTruncatedText: (ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number) => void;
  getModIcon: (modCode: ModKey) => ImageBitmap | HTMLImageElement | undefined;
  getStrainCanvases: (
    key: string,
    gW: number,
    gH: number,
    buildPair: (pts: number[]) => { inactive: HTMLCanvasElement; active: HTMLCanvasElement },
  ) => { inactive: HTMLCanvasElement; active: HTMLCanvasElement } | null;
}

export interface TosuHudBounds {
  topRightY: number;
  bottomRightY: number;
}

function spaceNum(n: number): string {
  return Math.max(0, Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function commaNum(n: number): string {
  return Math.max(0, Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function padScore(n: number): string {
  return String(Math.max(0, Math.round(n))).padStart(8, '0');
}

function drawModsStrip(
  t: TosuHudContext,
  rightX: number,
  topY: number,
  iconSize: number,
  overlapPx: number,
  pillBg = 'rgba(18, 16, 26, 0.85)',
  pillBorder = 'rgba(255, 255, 255, 0.35)',
): number {
  const mods = t.settings.mods;
  if (!mods || mods.length === 0) return 0;
  const { ctx } = t;
  const count = Math.min(mods.length, 6);
  const step = Math.max(iconSize * 0.48, iconSize - overlapPx);
  let curX = rightX - iconSize;
  for (let i = count - 1; i >= 0; i--) {
    const mod = mods[i];
    const img = t.getModIcon(mod);
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = iconSize * 0.14;
    ctx.shadowOffsetX = -iconSize * 0.08;
    ctx.shadowOffsetY = iconSize * 0.08;
    if (img) {
      ctx.drawImage(img, curX, topY, iconSize, iconSize);
    } else {
      const pw = iconSize * 1.1;
      const ph = iconSize * 0.64;
      const py = topY + (iconSize - ph) * 0.5;
      t.traceRoundedRect(ctx, curX, py, pw, ph, ph * 0.25);
      ctx.fillStyle = pillBg;
      ctx.fill();
      ctx.strokeStyle = pillBorder;
      ctx.lineWidth = Math.max(1, iconSize * 0.04);
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.max(9, Math.round(ph * 0.56))}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(mod, curX + pw * 0.5, py + ph * 0.52);
    }
    ctx.restore();
    curX -= step;
  }
  return iconSize;
}

function drawThemedUrBar(
  t: TosuHudContext,
  centerX: number,
  centerY: number,
  totalW: number,
  barH: number,
  scale: number,
  colors: { c50: string; c100: string; c300: string; tickCenter: string; pointer: string; rounded?: boolean },
): void {
  const { ctx, diff, recentHits, state, displayErrorAvgFrac } = t;
  const maxWin = diff.hitWindow50 || 140;
  const w100 = (Math.min(maxWin, diff.hitWindow100 || 90) / maxWin) * totalW;
  const w300 = (Math.min(maxWin, diff.hitWindow300 || 45) / maxWin) * totalW;
  const left = centerX - totalW * 0.5;
  const top = centerY - barH * 0.5;
  const rad = colors.rounded ? barH * 0.5 : 0;

  ctx.save();
  ctx.fillStyle = colors.c50;
  if (rad > 0) {
    t.traceRoundedRect(ctx, left, top, totalW, barH, rad);
    ctx.fill();
  } else {
    ctx.fillRect(left, top, totalW, barH);
  }
  ctx.fillStyle = colors.c100;
  ctx.fillRect(centerX - w100 * 0.5, top, w100, barH);
  ctx.fillStyle = colors.c300;
  ctx.fillRect(centerX - w300 * 0.5, top, w300, barH);

  const indW = Math.max(2, 3.5 * scale);
  const fullTickH = Math.max(barH * 2.1, 22 * scale);

  for (let i = 0; i < recentHits.length; i++) {
    const ev = recentHits[i];
    if (ev.judgement === 0) continue;
    const elapsedMs = Math.max(0, state.time - ev.time);
    const age = 1 - elapsedMs / 3200;
    if (age <= 0.02) continue;
    const enter = elapsedMs < 110 ? 1 - Math.pow(1 - elapsedMs / 110, 3) : 1;
    const frac = Math.max(-1, Math.min(1, ev.offset / maxWin));
    const tx = centerX + frac * (totalW * 0.5);
    const th = fullTickH * (0.45 + 0.55 * enter);
    ctx.globalAlpha = age * 0.85 * (0.4 + 0.6 * enter);
    ctx.fillStyle =
      ev.judgement === 300 ? colors.c300 : ev.judgement === 100 ? colors.c100 : colors.c50;
    ctx.fillRect(tx - indW * 0.5, centerY - th * 0.5, indW, th);
  }
  ctx.globalAlpha = 1;

  // Center white tick
  ctx.fillStyle = colors.tickCenter;
  const cTickH = fullTickH * 1.12;
  if (rad > 0) {
    t.traceRoundedRect(ctx, centerX - indW * 0.6, centerY - cTickH * 0.5, indW * 1.2, cTickH, indW * 0.5);
    ctx.fill();
  } else {
    ctx.fillRect(centerX - indW * 0.6, centerY - cTickH * 0.5, indW * 1.2, cTickH);
  }

  // Average error triangle pointer above
  const ax = centerX + Math.max(-1, Math.min(1, displayErrorAvgFrac)) * (totalW * 0.5);
  const tri = Math.max(4, 5.5 * scale);
  ctx.fillStyle = colors.pointer;
  ctx.beginPath();
  ctx.moveTo(ax, centerY - fullTickH * 0.5 - 2 * scale);
  ctx.lineTo(ax - tri, centerY - fullTickH * 0.5 - tri * 1.25 - 2 * scale);
  ctx.lineTo(ax + tri, centerY - fullTickH * 0.5 - tri * 1.25 - 2 * scale);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawKeySquaresCustom(
  t: TosuHudContext,
  rightEdgeX: number,
  centerY: number,
  boxSize: number,
  gap: number,
  scale: number,
  cfg: {
    radius: number;
    idleBg: string;
    activeBg: string;
    idleBorder: string;
    activeBorder: string;
    idleText: string;
    activeText: string;
    glowColor: string;
    font: string;
    includeMouse?: boolean;
    keyPrefix: string;
  },
): void {
  if (t.settings.showKeyOverlay === false) return;
  const { ctx, state } = t;
  const items = [
    { label: state.k1Count > 0 ? String(state.k1Count) : 'K1', press: t.k1PressAnim, pulse: t.k1CountPulse, id: `${cfg.keyPrefix}-k1` },
    { label: state.k2Count > 0 ? String(state.k2Count) : 'K2', press: t.k2PressAnim, pulse: t.k2CountPulse, id: `${cfg.keyPrefix}-k2` },
  ];
  if (cfg.includeMouse) {
    items.push({ label: 'M1', press: 0, pulse: 0, id: '' });
    items.push({ label: 'M2', press: 0, pulse: 0, id: '' });
  }
  const totalH = items.length * boxSize + (items.length - 1) * gap;
  const startY = centerY - totalH * 0.5;
  const fontPx = Math.max(10, Math.round(boxSize * 0.36));

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const cx = rightEdgeX - boxSize * 0.5;
    const cy = startY + i * (boxSize + gap) + boxSize * 0.5;
    const kScale = 1 - 0.14 * it.press;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(kScale, kScale);
    if (it.press > 0.05) {
      ctx.shadowColor = cfg.glowColor;
      ctx.shadowBlur = 14 * scale * it.press;
    }
    t.traceRoundedRect(ctx, -boxSize * 0.5, -boxSize * 0.5, boxSize, boxSize, cfg.radius);
    ctx.fillStyle = it.press > 0.45 ? cfg.activeBg : cfg.idleBg;
    ctx.fill();
    ctx.strokeStyle = it.press > 0.45 ? cfg.activeBorder : cfg.idleBorder;
    ctx.lineWidth = Math.max(1, 1.5 * scale);
    ctx.stroke();
    ctx.shadowBlur = 0;

    const tScale = 1 + 0.14 * it.pulse;
    ctx.scale(tScale, tScale);
    ctx.fillStyle = it.press > 0.45 ? cfg.activeText : cfg.idleText;
    ctx.font = `700 ${fontPx}px ${cfg.font}`;
    if (it.id) {
      t.drawOdometerText(ctx, it.id, it.label, 0, 1 * scale, fontPx, 'center', 'middle', 72);
    } else {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(it.label, 0, 1 * scale);
    }
    ctx.restore();
  }
}

function drawSlidingKeyOverlay(
  t: TosuHudContext,
  rightEdgeX: number,
  centerY: number,
  scale: number,
  cfg: {
    barW: number;
    barH: number;
    gap: number;
    keyColor: string;
    pressedColor: string;
    tileColor: string;
    pillBg: string;
    showBpmSub?: boolean;
    keyPrefix: string;
  },
): void {
  if (t.settings.showKeyOverlay === false) return;
  const { ctx, state } = t;
  const totalH = cfg.barH * 2 + cfg.gap;
  const topY = centerY - totalH * 0.5;
  const spanMs = 1500;
  const rows = [
    { label: state.k1Count > 0 ? String(state.k1Count) : 'K1', press: t.k1PressAnim, pulse: t.k1CountPulse, segs: t.k1Segments, key: `${cfg.keyPrefix}-k1` },
    { label: state.k2Count > 0 ? String(state.k2Count) : 'K2', press: t.k2PressAnim, pulse: t.k2CountPulse, segs: t.k2Segments, key: `${cfg.keyPrefix}-k2` },
  ];

  const capW = Math.max(26, cfg.barH * 1.12);
  const trackW = cfg.barW;
  const capX = rightEdgeX - capW;
  const trackRight = capX - 6 * scale;
  const trackLeft = trackRight - trackW;

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const ry = topY + r * (cfg.barH + cfg.gap);

    // Falling/sliding tiles fading left
    ctx.save();
    ctx.beginPath();
    ctx.rect(trackLeft, ry, trackW, cfg.barH);
    ctx.clip();

    const grad = ctx.createLinearGradient(trackLeft, ry, trackRight, ry);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.32, cfg.tileColor);
    grad.addColorStop(1, cfg.tileColor);
    ctx.fillStyle = grad;

    for (let i = 0; i < row.segs.length; i++) {
      const seg = row.segs[i];
      const segEnd = seg.end ?? state.time;
      const ageStart = state.time - seg.start;
      const ageEnd = state.time - segEnd;
      if (ageEnd > spanMs) continue;
      const rx1 = trackRight - (Math.max(0, ageEnd) / spanMs) * trackW;
      const rx0 = Math.max(trackLeft, trackRight - (Math.max(0, ageStart) / spanMs) * trackW);
      const rw = rx1 - rx0;
      if (rw <= 1) continue;
      ctx.globalAlpha = 0.78;
      t.traceRoundedRect(ctx, rx0, ry + 3 * scale, rw, cfg.barH - 6 * scale, 4 * scale);
      ctx.fill();
    }
    ctx.restore();

    // Vertical tap indicator stem
    const stemW = Math.max(4, 7 * scale);
    const stemScaleY = 1 - 0.35 * row.press;
    ctx.save();
    ctx.translate(trackRight - stemW * 0.5, ry + cfg.barH * 0.5);
    ctx.scale(1, stemScaleY);
    t.traceRoundedRect(ctx, -stemW * 0.5, -cfg.barH * 0.5, stemW, cfg.barH, stemW * 0.45);
    ctx.fillStyle = row.press > 0.3 ? cfg.pressedColor : cfg.keyColor;
    if (row.press > 0.08) {
      ctx.shadowColor = cfg.pressedColor;
      ctx.shadowBlur = 10 * scale * row.press;
    }
    ctx.fill();
    ctx.restore();

    // Key count capsule
    const kScale = 1 - 0.1 * row.press;
    ctx.save();
    ctx.translate(capX + capW * 0.5, ry + cfg.barH * 0.5);
    ctx.scale(kScale, kScale);
    t.traceRoundedRect(ctx, -capW * 0.5, -cfg.barH * 0.5, capW, cfg.barH, 7 * scale);
    ctx.fillStyle = row.press > 0.4 ? cfg.pressedColor : cfg.pillBg;
    ctx.fill();
    ctx.strokeStyle = row.press > 0.4 ? '#FFFFFF' : cfg.keyColor;
    ctx.lineWidth = Math.max(1, 1.5 * scale);
    ctx.stroke();

    const tScale = 1 + 0.14 * row.pulse;
    ctx.scale(tScale, tScale);
    const fontPx = Math.max(10, Math.round(cfg.barH * 0.42));
    ctx.fillStyle = row.press > 0.45 ? '#10141C' : '#FFFFFF';
    ctx.font = `700 ${fontPx}px "Onest", "Exo 2", sans-serif`;
    t.drawOdometerText(ctx, row.key, row.label, 0, cfg.showBpmSub ? -4 * scale : 1 * scale, fontPx, 'center', 'middle', 72);
    if (cfg.showBpmSub) {
      ctx.fillStyle = row.press > 0.45 ? 'rgba(16,20,28,0.75)' : 'rgba(161, 201, 255, 0.85)';
      ctx.font = `600 ${Math.max(8, Math.round(cfg.barH * 0.23))}px "Nunito", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${Math.round(t.displayBpm)} bpm`, 0, cfg.barH * 0.28);
    }
    ctx.restore();
  }
}

export function drawTosuFullScreenHud(t: TosuHudContext): TosuHudBounds {
  const { ctx, w, h, preset, enterEase } = t;
  const s = Math.min(w / 1920, h / 1080);

  ctx.save();
  ctx.globalAlpha = enterEase;

  let bounds: TosuHudBounds = { topRightY: 140 * s, bottomRightY: h - 140 * s };

  switch (preset) {
    case 'tosu-simple':
      bounds = drawSimpleOverlay(t, s);
      break;
    case 'tosu-compact':
      bounds = drawVictimCrasherOverlay(t, s);
      break;
    case 'tosu-luscent':
      bounds = drawLuscentOverlay(t, s);
      break;
    case 'tosu-anon':
      bounds = drawAnonOverlay(t, s);
      break;
    case 'tosu-souei':
      bounds = drawSoueiOverlay(t, s);
      break;
    case 'tosu-evos':
      bounds = drawEvosOverlay(t, s);
      break;
    case 'tosu-btmc':
      bounds = drawBtmcFullOverlay(t, s);
      break;
    case 'tosu-comfortaa':
      bounds = drawComfortaaFullOverlay(t, s);
      break;
    case 'tosu-modern':
      bounds = drawModernFullOverlay(t, s);
      break;
    case 'tosu-simplistic':
      bounds = drawSimplisticFullOverlay(t, s);
      break;
    case 'tosu-minimal':
      bounds = drawDarkAndWhiteFullOverlay(t, s);
      break;
    case 'tosu-osulike':
      bounds = drawOsuLikeOverlay(t, s);
      break;
    default: {
      const streamerBounds = drawStreamerHud(t, s);
      bounds = streamerBounds ?? drawSimpleOverlay(t, s);
      break;
    }
  }

  ctx.restore();
  return bounds;
}

// ============================================================================
// 1. SimpleOverlay by HosizoraN (1920x1080)
// ============================================================================
function drawSimpleOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w * hpPct, Math.max(2, 15 * s));

  // #score centered top: 20px
  const sScorePx = Math.round(55 * s);
  ctx.font = `700 ${sScorePx}px "Montserrat", "Onest", sans-serif`;
  ctx.fillStyle = '#FFFFFF';
  t.drawOdometerText(ctx, 'simple-score', spaceNum(state.score), w * 0.5, 20 * s, sScorePx, 'center', 'top', 72);

  // #acc top: 90px centered
  const sAccPx = Math.round(35 * s);
  ctx.font = `700 ${sAccPx}px "Montserrat", "Onest", sans-serif`;
  t.drawOdometerText(
    ctx,
    'simple-acc',
    `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`,
    w * 0.5,
    90 * s,
    sAccPx,
    'center',
    'top',
    82,
  );

  // #pp left: 10px, top: 270px
  if (settings.showPpCounter !== false) {
    const sPpPx = Math.round(50 * s);
    ctx.font = `700 ${sPpPx}px "Montserrat", "Onest", sans-serif`;
    t.drawOdometerText(ctx, 'simple-pp', `${Math.round(t.displayPp)}pp`, 10 * s, 270 * s, sPpPx, 'left', 'top', 95);
  }

  // #accInfo left: 10px, top: 345px
  if (settings.showHitCounters !== false) {
    const sInfoPx = Math.round(30 * s);
    ctx.font = `700 ${sInfoPx}px "Montserrat", "Onest", sans-serif`;
    const accInfoVals = [
      { txt: String(state.count100), pulse: t.hitPulse100, tint: '#9DF9AA', key: 'simple-h100' },
      { txt: String(state.count50), pulse: t.hitPulse50, tint: '#F9EB9D', key: 'simple-h50' },
      { txt: String(state.countMiss), pulse: t.hitPulseMiss, tint: '#F99D9D', key: 'simple-h0' },
      { txt: '0', pulse: 0, tint: '#FFFFFF', key: 'simple-hsb' },
    ];
    const infoW = 250 * s;
    const stepX = infoW / (accInfoVals.length - 1);
    for (let i = 0; i < accInfoVals.length; i++) {
      const it = accInfoVals[i];
      const ix = 10 * s + i * stepX;
      const iy = 345 * s;
      const ip = 1 + 0.24 * it.pulse;
      ctx.save();
      ctx.translate(ix, iy);
      ctx.scale(ip, ip);
      ctx.fillStyle = it.pulse > 0.15 ? it.tint : '#FFFFFF';
      const al = i === 0 ? 'left' : i === accInfoVals.length - 1 ? 'right' : 'center';
      t.drawOdometerText(ctx, it.key, it.txt, 0, 0, sInfoPx, al, 'top', 110);
      ctx.restore();
    }
  }

  // #combo bottom: 10px, left: 10px
  const comboS = 1 + 0.12 * t.comboPulse;
  const shakeX = t.comboBreakPulse > 0.02 ? Math.sin(t.comboBreakPulse * 28) * 6 * s * t.comboBreakPulse : 0;
  const sComboPx = Math.round(50 * s);
  ctx.save();
  ctx.translate(10 * s + shakeX, h - 10 * s);
  ctx.scale(comboS, comboS);
  ctx.font = `700 ${sComboPx}px "Montserrat", "Onest", sans-serif`;
  ctx.fillStyle =
    t.comboBreakPulse > 0.15
      ? `rgb(255, ${Math.round(255 - 120 * t.comboBreakPulse)}, ${Math.round(255 - 120 * t.comboBreakPulse)})`
      : '#FFFFFF';
  t.drawOdometerText(ctx, 'simple-combo', `${state.combo}x`, 0, 0, sComboPx, 'left', 'bottom', 80);
  ctx.restore();

  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 62 * s, 360 * s, 8 * s, s, {
      c50: '#F9EB9D',
      c100: '#9DF9AA',
      c300: '#72D5FF',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: true,
    });
  }

  // #ur bottom: 30px centered
  if (settings.showUrCounter !== false) {
    const sUrPx = Math.round(20 * s);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${sUrPx}px "Montserrat", "Onest", sans-serif`;
    t.drawOdometerText(ctx, 'simple-ur', `${Math.round(t.displayUr)}UR`, w * 0.5, h - 30 * s, sUrPx, 'center', 'bottom', 90);
  }

  drawModsStrip(t, w - 18 * s, 28 * s, 54 * s, 16 * s);

  drawKeySquaresCustom(t, w - 15 * s, h * 0.55, 50 * s, 20 * s, s, {
    radius: 0,
    idleBg: '#FFFFFF',
    activeBg: '#FFD256',
    idleBorder: '#FFFFFF',
    activeBorder: '#FFD256',
    idleText: '#000000',
    activeText: '#000000',
    glowColor: 'rgba(255, 210, 86, 0.75)',
    font: '"Montserrat", "Onest", sans-serif',
    includeMouse: true,
    keyPrefix: 'simple',
  });

  return { topRightY: 140 * s, bottomRightY: h - 10 * s };
}

// ============================================================================
// 2. VictimCrasherOverlay by VictimCrasher (1920x1080 full HUD)
// ============================================================================
function drawVictimCrasherOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;

  // Sleek dark top banner (ovup wing framing centered 1300px HP bar)
  const topGrad = ctx.createLinearGradient(0, 0, 0, 140 * s);
  topGrad.addColorStop(0, 'rgba(10, 12, 18, 0.88)');
  topGrad.addColorStop(0.65, 'rgba(10, 12, 18, 0.52)');
  topGrad.addColorStop(1, 'rgba(10, 12, 18, 0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, w, 140 * s);

  // Subtle top angled frame lines matching ovup.png
  ctx.save();
  ctx.strokeStyle = 'rgba(120, 205, 255, 0.25)';
  ctx.lineWidth = Math.max(1.5, 2 * s);
  ctx.beginPath();
  ctx.moveTo(0, 96 * s);
  ctx.lineTo(255 * s, 96 * s);
  ctx.lineTo(290 * s, 52 * s);
  ctx.lineTo(w - 290 * s, 52 * s);
  ctx.lineTo(w - 255 * s, 96 * s);
  ctx.lineTo(w, 96 * s);
  ctx.stroke();
  ctx.restore();

  // #hpbar centered (1300px wide at 1080p)
  const hpW = Math.min(w - 580 * s, 1300 * s);
  const hpH = 16 * s;
  const hpX = (w - hpW) * 0.5;
  const hpY = 20 * s;
  ctx.save();
  t.traceRoundedRect(ctx, hpX, hpY, hpW, hpH, hpH * 0.5);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fill();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    t.traceRoundedRect(ctx, hpX, hpY, hpW * hpPct, hpH, hpH * 0.5);
    const hpG = ctx.createLinearGradient(hpX, hpY, hpX + hpW, hpY);
    hpG.addColorStop(0, '#44B8FF');
    hpG.addColorStop(0.5, '#7DE2FF');
    hpG.addColorStop(1, '#FFFFFF');
    ctx.shadowColor = 'rgba(100, 210, 255, 0.6)';
    ctx.shadowBlur = 12 * s;
    ctx.fillStyle = hpG;
    ctx.fill();
  }
  ctx.restore();

  // #player & #playername top-left (15px, 45px)
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 8 * s;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = 'rgba(190, 210, 235, 0.85)';
  ctx.font = `600 ${Math.round(24 * s)}px "Onest", Helvetica, sans-serif`;
  ctx.fillText('player:', 24 * s, 14 * s);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(44 * s)}px "Onest", Helvetica, sans-serif`;
  t.drawTruncatedText(ctx, t.playerName, 24 * s, 40 * s, 260 * s);
  ctx.restore();

  // VictimCrasherCompact beatmap pill card neatly placed below player name (top-left)
  const cs = 0.72 * s;
  const cardW = 540 * cs;
  const cardH = 112 * cs;
  const cardX = 24 * s;
  const cardY = 112 * s;
  ctx.save();
  t.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, 12 * cs);
  ctx.clip();
  if (t.bgImage && t.bgImage.naturalWidth > 0) {
    const sc = Math.max(cardW / t.bgImage.naturalWidth, cardH / t.bgImage.naturalHeight);
    const sw = t.bgImage.naturalWidth * sc;
    const sh = t.bgImage.naturalHeight * sc;
    ctx.drawImage(t.bgImage, cardX + (cardW - sw) * 0.5, cardY + (cardH - sh) * 0.5, sw, sh);
  } else {
    ctx.fillStyle = 'rgb(71, 83, 109)';
    ctx.fillRect(cardX, cardY, cardW, cardH);
  }
  ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
  ctx.fillRect(cardX, cardY, cardW, cardH);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(22 * cs)}px "Onest", Helvetica, sans-serif`;
  t.drawTruncatedText(ctx, `${t.map.metadata.artist ? t.map.metadata.artist + ' - ' : ''}${t.map.metadata.title}`, cardX + 14 * cs, cardY + 12 * cs, 275 * cs);
  ctx.fillStyle = 'rgba(225, 232, 245, 0.85)';
  ctx.font = `500 ${Math.round(18 * cs)}px "Onest", Helvetica, sans-serif`;
  t.drawTruncatedText(ctx, `[${t.map.metadata.version}]`, cardX + 14 * cs, cardY + 38 * cs, 275 * cs);

  const pills = [
    { lbl: 'CS', val: String(Math.round(t.diff.cs * 10) / 10), bg: '#9C9236' },
    { lbl: 'AR', val: String(Math.round(t.diff.ar * 10) / 10), bg: '#4A9C36' },
    { lbl: 'OD', val: String(Math.round(t.diff.od * 10) / 10), bg: '#36849C' },
    { lbl: 'HP', val: String(Math.round(t.diff.hp * 10) / 10), bg: '#9C365B' },
  ];
  const msX = cardX + cardW - 14 * cs - 224 * cs;
  const pSlot = 224 * cs / 4;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.round(18 * cs)}px "Onest", Helvetica, sans-serif`;
  for (let i = 0; i < 4; i++) {
    const px = msX + i * pSlot + 2 * cs;
    t.traceRoundedRect(ctx, px, cardY + 14 * cs, pSlot - 4 * cs, 50 * cs, 5 * cs);
    ctx.fillStyle = pills[i].bg;
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(pills[i].lbl, px + (pSlot - 4 * cs) * 0.5, cardY + 29 * cs);
    ctx.fillText(pills[i].val, px + (pSlot - 4 * cs) * 0.5, cardY + 50 * cs);
  }
  ctx.fillStyle = '#7DE2FF';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.font = `700 ${Math.round(20 * cs)}px "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'vc-sr', `★ ${t.displaySr.toFixed(2)}  •  ${Math.round(t.displayBpm)} BPM`, cardX + 14 * cs, cardY + cardH - 12 * cs, Math.round(20 * cs), 'left', 'bottom', 95);
  ctx.restore();

  // #score (top: 8px, right: 20px, 60px) & #accuracy (top: 75px, right: 20px, 40px) + #mods below
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 8 * s;
  ctx.fillStyle = '#FFFFFF';
  const vcScorePx = Math.round(60 * s);
  ctx.font = `700 ${vcScorePx}px "Onest", Helvetica, sans-serif`;
  t.drawOdometerText(ctx, 'vc-score', padScore(state.score), w - 24 * s, 8 * s, vcScorePx, 'right', 'top', 72);
  const vcAccPx = Math.round(40 * s);
  ctx.font = `700 ${vcAccPx}px "Onest", Helvetica, sans-serif`;
  t.drawOdometerText(ctx, 'vc-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 24 * s, 74 * s, vcAccPx, 'right', 'top', 82);
  ctx.restore();

  drawModsStrip(t, w - 24 * s, 130 * s, 68 * s, 16 * s);

  // Bottom shadow gradient (ovbot)
  const botGrad = ctx.createLinearGradient(0, h - 220 * s, 0, h);
  botGrad.addColorStop(0, 'rgba(10, 12, 18, 0)');
  botGrad.addColorStop(1, 'rgba(10, 12, 18, 0.90)');
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, h - 220 * s, w, 220 * s);

  // #strainGraph centered at bottom (1400x90)
  const gW = Math.round(Math.min(w - 480 * s, 1320 * s));
  const gH = Math.round(90 * s);
  const gX = Math.round((w - gW) * 0.5);
  const gY = Math.round(h - gH);
  const strain = t.getStrainCanvases(`vc:${gW}x${gH}`, gW, gH, (pts) => {
    const make = (active: boolean) => {
      const c = document.createElement('canvas');
      c.width = gW;
      c.height = gH;
      const g = c.getContext('2d');
      if (!g) return c;
      g.beginPath();
      g.moveTo(0, gH);
      for (let i = 0; i < pts.length; i++) {
        g.lineTo((i / Math.max(1, pts.length - 1)) * gW, gH - Math.max(0.06, pts[i]) * gH * 0.88);
      }
      g.lineTo(gW, gH);
      g.closePath();
      if (active) {
        const gr = g.createLinearGradient(0, 0, 0, gH);
        gr.addColorStop(0, 'rgba(125, 226, 255, 0.72)');
        gr.addColorStop(1, 'rgba(70, 110, 220, 0.16)');
        g.fillStyle = gr;
      } else {
        g.fillStyle = 'rgba(255, 255, 255, 0.14)';
      }
      g.fill();
      g.strokeStyle = active ? '#7DE2FF' : 'rgba(255,255,255,0.28)';
      g.lineWidth = 2;
      g.stroke();
      return c;
    };
    return { inactive: make(false), active: make(true) };
  });
  if (strain) {
    ctx.drawImage(strain.inactive, gX, gY);
    const progW = Math.round(gW * Math.max(0, Math.min(1, t.displaySongProg)));
    if (progW >= 1) {
      ctx.drawImage(strain.active, 0, 0, progW, gH, gX, gY, progW, gH);
    }
  }

  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 108 * s, 380 * s, 9 * s, s, {
      c50: '#DAAD46',
      c100: '#51A347',
      c300: '#32BCE9',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: true,
    });
  }

  // #combo bottom-left (80px)
  const comboPx = Math.round(80 * s);
  const cScale = 1 + 0.12 * t.comboPulse;
  const cShake = t.comboBreakPulse > 0.02 ? Math.sin(t.comboBreakPulse * 28) * 7 * s * t.comboBreakPulse : 0;
  ctx.save();
  ctx.translate(24 * s + cShake, h - 10 * s);
  ctx.scale(cScale, cScale);
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 10 * s;
  ctx.font = `700 ${comboPx}px "Onest", Helvetica, sans-serif`;
  ctx.fillStyle = t.comboBreakPulse > 0.15 ? '#FF6B6B' : '#FFFFFF';
  t.drawOdometerText(ctx, 'vc2-combo', `${state.combo}x`, 0, 0, comboPx, 'left', 'bottom', 80);
  ctx.restore();

  // Bottom-right stacked h100 / h50 / h0 / UR + massive 80px PP
  const statPx = Math.round(34 * s);
  const stackX = w - 24 * s;
  const rows = [
    { key: 'vc-u', lbl: `${Math.round(t.displayUr)} UR`, col: '#FFFFFF', pulse: 0, y: h - 118 * s, show: settings.showUrCounter !== false },
    { key: 'vc-0', lbl: `${state.countMiss} X`, col: '#FF5C5C', pulse: t.hitPulseMiss, y: h - 160 * s, show: settings.showHitCounters !== false },
    { key: 'vc-50', lbl: `${state.count50} 50`, col: '#8B61FF', pulse: t.hitPulse50, y: h - 202 * s, show: settings.showHitCounters !== false },
    { key: 'vc-100', lbl: `${state.count100} 100`, col: '#51A347', pulse: t.hitPulse100, y: h - 244 * s, show: settings.showHitCounters !== false },
  ];
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 8 * s;
  ctx.font = `700 ${statPx}px "Onest", Helvetica, sans-serif`;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r.show) continue;
    ctx.save();
    ctx.translate(stackX, r.y);
    ctx.scale(1 + 0.16 * r.pulse, 1 + 0.16 * r.pulse);
    ctx.fillStyle = r.pulse > 0.2 ? r.col : '#FFFFFF';
    t.drawOdometerText(ctx, r.key, r.lbl, 0, 0, statPx, 'right', 'bottom', 100);
    ctx.restore();
  }
  ctx.restore();

  if (settings.showPpCounter !== false) {
    const ppPx = Math.round(78 * s);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 10 * s;
    ctx.font = `700 ${ppPx}px "Onest", Helvetica, sans-serif`;
    ctx.fillStyle = '#FFFFFF';
    const ppStr = `${Math.round(t.displayPp)}pp`;
    ctx.translate(w - 24 * s, h - 10 * s);
    const pScale = 1 + 0.05 * t.displayPpPulse;
    ctx.scale(pScale, pScale);
    t.drawOdometerText(ctx, 'vc2-pp', ppStr, 0, 0, ppPx, 'right', 'bottom', 90);
    ctx.restore();
  }

  drawKeySquaresCustom(t, w - 20 * s, h * 0.46, 48 * s, 12 * s, s, {
    radius: 10 * s,
    idleBg: 'rgba(12, 16, 26, 0.84)',
    activeBg: '#7DE2FF',
    idleBorder: 'rgba(125, 226, 255, 0.45)',
    activeBorder: '#FFFFFF',
    idleText: '#FFFFFF',
    activeText: '#0A0D14',
    glowColor: 'rgba(125, 226, 255, 0.75)',
    font: '"Onest", sans-serif',
    keyPrefix: 'vc',
  });

  return { topRightY: 205 * s, bottomRightY: h - 295 * s };
}

// ============================================================================
// 3. Luscent Remake by Dartandr (1920x1080 blurred wave + pill PP)
// ============================================================================
function drawLuscentOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;

  // Soft frosted top vignette + thin white luminous HP hairline
  const topVign = ctx.createLinearGradient(0, 0, 0, 120 * s);
  topVign.addColorStop(0, 'rgba(10, 14, 24, 0.58)');
  topVign.addColorStop(1, 'rgba(10, 14, 24, 0)');
  ctx.fillStyle = topVign;
  ctx.fillRect(0, 0, w, 120 * s);

  const hpW = 460 * s;
  const hpX = 28 * s;
  const hpY = 26 * s;
  t.traceRoundedRect(ctx, hpX, hpY, hpW, 6 * s, 3 * s);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.fill();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    ctx.save();
    ctx.shadowColor = 'rgba(205, 230, 255, 0.75)';
    ctx.shadowBlur = 10 * s;
    t.traceRoundedRect(ctx, hpX, hpY, hpW * hpPct, 6 * s, 3 * s);
    ctx.fillStyle = 'rgba(235, 244, 255, 0.94)';
    ctx.fill();
    ctx.restore();
  }

  // Top-right light translucent score & accuracy
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 10 * s;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  const scPx = Math.round(52 * s);
  ctx.font = `600 ${scPx}px "Onest", "Comfortaa", sans-serif`;
  t.drawOdometerText(ctx, 'lus-score', spaceNum(state.score), w - 28 * s, 20 * s, scPx, 'right', 'top', 72);
  const accPx = Math.round(32 * s);
  ctx.fillStyle = 'rgba(218, 234, 255, 0.88)';
  ctx.font = `500 ${accPx}px "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'lus-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 28 * s, 78 * s, accPx, 'right', 'top', 82);
  ctx.restore();

  drawModsStrip(t, w - 28 * s, 124 * s, 52 * s, 14 * s);

  // Full-width bottom blurred wave strain graph (1920x105)
  const gW = Math.round(w);
  const gH = Math.round(108 * s);
  const gY = Math.round(h - gH);
  const strain = t.getStrainCanvases(`lus:${gW}x${gH}`, gW, gH, (pts) => {
    const make = (active: boolean) => {
      const c = document.createElement('canvas');
      c.width = gW;
      c.height = gH;
      const g = c.getContext('2d');
      if (!g) return c;
      g.beginPath();
      g.moveTo(0, gH);
      for (let i = 0; i < pts.length; i++) {
        const x = (i / Math.max(1, pts.length - 1)) * gW;
        const y = gH - Math.max(0.08, pts[i]) * gH * 0.82;
        g.lineTo(x, y);
      }
      g.lineTo(gW, gH);
      g.closePath();
      if (active) {
        const gr = g.createLinearGradient(0, 0, 0, gH);
        gr.addColorStop(0, 'rgba(225, 240, 255, 0.52)');
        gr.addColorStop(1, 'rgba(130, 175, 235, 0.14)');
        g.fillStyle = gr;
      } else {
        g.fillStyle = 'rgba(255, 255, 255, 0.12)';
      }
      g.fill();
      g.strokeStyle = active ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.22)';
      g.lineWidth = 2;
      g.stroke();
      return c;
    };
    return { inactive: make(false), active: make(true) };
  });
  if (strain) {
    ctx.drawImage(strain.inactive, 0, gY);
    const progW = Math.round(gW * Math.max(0, Math.min(1, t.displaySongProg)));
    if (progW >= 1) {
      ctx.drawImage(strain.active, 0, 0, progW, gH, 0, gY, progW, gH);
    }
  }

  // Luscent center pill PP -> ifFC pp (border-radius: 100px)
  if (settings.showPpCounter !== false) {
    const ppFontPx = Math.round(25 * s);
    ctx.font = `600 ${ppFontPx}px "Onest", sans-serif`;
    const curStr = `${Math.round(t.displayPp)}`;
    const fcStr = `${Math.round(t.displayFcPp)} pp`;
    const pillStrW = ctx.measureText(`${curStr}  ->  ${fcStr}`).width;
    const pillW = pillStrW + 52 * s;
    const pillH = 44 * s;
    const pillX = w * 0.5 - pillW * 0.5;
    const pillY = h - 152 * s;

    ctx.save();
    t.traceRoundedRect(ctx, pillX, pillY, pillW, pillH, pillH * 0.5);
    ctx.fillStyle = 'rgba(18, 22, 34, 0.62)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.20)';
    ctx.lineWidth = 1.2 * s;
    ctx.stroke();

    ctx.fillStyle = 'rgba(235, 242, 255, 0.92)';
    const curW = ctx.measureText(curStr).width;
    const arrowW = ctx.measureText('  ->  ').width;
    const startX = w * 0.5 - (curW + arrowW + ctx.measureText(fcStr).width) * 0.5;
    const cy = pillY + pillH * 0.52;
    t.drawOdometerText(ctx, 'lus-pp', curStr, startX, cy, ppFontPx, 'left', 'middle', 90);
    ctx.fillStyle = 'rgba(199, 209, 225, 0.65)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('  ->  ', startX + curW, cy);
    ctx.fillStyle = 'rgba(235, 242, 255, 0.85)';
    t.drawOdometerText(ctx, 'lus-fcpp', fcStr, startX + curW + arrowW, cy, ppFontPx, 'left', 'middle', 95);
    ctx.restore();
  }

  // Scrolling artist - title [diff] inside bottom wave & subtle UR/hits
  const titleText = `${t.map.metadata.artist ? t.map.metadata.artist + ' - ' : ''}${t.map.metadata.title} [${t.map.metadata.version}]`;
  const titleW = 760 * s;
  const titleX = w * 0.5 - titleW * 0.5;
  ctx.save();
  ctx.beginPath();
  ctx.rect(titleX, h - 72 * s, titleW, 44 * s);
  ctx.clip();
  ctx.font = `500 ${Math.round(24 * s)}px "Onest", sans-serif`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const tw = ctx.measureText(titleText).width;
  if (tw <= titleW) {
    ctx.fillText(titleText, w * 0.5 - tw * 0.5, h - 52 * s);
  } else {
    const cycle = (Math.max(0, state.time) % 16000) / 16000;
    const tx = titleX + titleW - cycle * (titleW + tw);
    ctx.fillText(titleText, tx, h - 52 * s);
  }
  ctx.restore();

  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 186 * s, 320 * s, 6 * s, s, {
      c50: 'rgba(249, 235, 157, 0.85)',
      c100: 'rgba(157, 249, 170, 0.85)',
      c300: 'rgba(165, 215, 255, 0.9)',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: true,
    });
  }

  // Bottom-left combo
  const cPx = Math.round(58 * s);
  const cScale = 1 + 0.12 * t.comboPulse;
  ctx.save();
  ctx.translate(28 * s, h - 18 * s);
  ctx.scale(cScale, cScale);
  ctx.font = `600 ${cPx}px "Onest", sans-serif`;
  ctx.fillStyle = t.comboBreakPulse > 0.15 ? 'rgba(255,140,140,0.95)' : 'rgba(255, 255, 255, 0.92)';
  t.drawOdometerText(ctx, 'lus-combo', `${state.combo}x`, 0, 0, cPx, 'left', 'bottom', 80);
  ctx.restore();

  // Bottom-right subtle judgement summary & UR
  if (settings.showHitCounters !== false || settings.showUrCounter !== false) {
    const jPx = Math.round(22 * s);
    ctx.font = `600 ${jPx}px "Onest", sans-serif`;
    ctx.fillStyle = 'rgba(235, 242, 255, 0.85)';
    const sumStr = `${state.count100}·100  ${state.count50}·50  ${state.countMiss}·X   ${Math.round(t.displayUr)} UR`;
    t.drawOdometerText(ctx, 'lus-hits', sumStr, w - 28 * s, h - 22 * s, jPx, 'right', 'bottom', 95);
  }

  drawKeySquaresCustom(t, w - 22 * s, h * 0.52, 46 * s, 12 * s, s, {
    radius: 23 * s,
    idleBg: 'rgba(20, 26, 40, 0.52)',
    activeBg: 'rgba(225, 240, 255, 0.92)',
    idleBorder: 'rgba(255, 255, 255, 0.28)',
    activeBorder: '#FFFFFF',
    idleText: 'rgba(255, 255, 255, 0.9)',
    activeText: '#141A28',
    glowColor: 'rgba(200, 228, 255, 0.7)',
    font: '"Onest", sans-serif',
    keyPrefix: 'lus',
  });

  return { topRightY: 185 * s, bottomRightY: h - 115 * s };
}

// ============================================================================
// 4. ANON OVERLAY by ANON TOKYO (1920x1080 esports HUD)
// ============================================================================
function drawAnonOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;

  // Top-left player card + thin HP bar
  const pCardW = 280 * s;
  const pCardH = 56 * s;
  ctx.save();
  t.traceRoundedRect(ctx, 20 * s, 20 * s, pCardW, pCardH, 10 * s);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 1.2 * s;
  ctx.stroke();

  // Avatar square initial badge
  t.traceRoundedRect(ctx, 28 * s, 28 * s, 40 * s, 40 * s, 7 * s);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(18 * s)}px "Exo 2", "Onest", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText((t.playerName[0] || 'P').toUpperCase(), 48 * s, 49 * s);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(19 * s)}px "Onest", sans-serif`;
  t.drawTruncatedText(ctx, t.playerName, 78 * s, 27 * s, 188 * s);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.font = `600 ${Math.round(13 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText(`★ ${t.displaySr.toFixed(2)}  •  ${Math.round(t.displayBpm)} BPM`, 78 * s, 50 * s);

  // HP bar directly under player card
  const hpY = 82 * s;
  t.traceRoundedRect(ctx, 20 * s, hpY, pCardW, 6 * s, 3 * s);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fill();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    t.traceRoundedRect(ctx, 20 * s, hpY, pCardW * hpPct, 6 * s, 3 * s);
    ctx.fillStyle = hpPct > 0.35 ? '#FFFFFF' : '#FF3064';
    ctx.fill();
  }
  ctx.restore();

  // Top-center score + accuracy
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 10 * s;
  ctx.fillStyle = '#FFFFFF';
  const aScPx = Math.round(48 * s);
  ctx.font = `700 ${aScPx}px "Onest", "Exo 2", sans-serif`;
  t.drawOdometerText(ctx, 'anon-score', commaNum(state.score), w * 0.5, 20 * s, aScPx, 'center', 'top', 72);
  const aAcPx = Math.round(32 * s);
  ctx.font = `500 ${aAcPx}px "Onest", sans-serif`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  t.drawOdometerText(ctx, 'anon-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w * 0.5, 76 * s, aAcPx, 'center', 'top', 82);
  ctx.restore();

  // Top-right performance + glowing italic grade (SS=#ffc750, S=#ffd986, A=#42ff81, B=#42cdff, C=#e494ff, D=#ff7e80)
  const isHd = t.settings.mods.includes('HD') || t.settings.mods.includes('FL');
  const anonGradeCol =
    (t.gradeRaw === 'XH' || t.gradeRaw === 'SH' || isHd) && (t.gradeRaw === 'X' || t.gradeRaw === 'S' || t.gradeRaw === 'XH' || t.gradeRaw === 'SH')
      ? '#FFFFFF'
      : t.gradeRaw === 'X' ? '#FFC750'
      : t.gradeRaw === 'S' ? '#FFD986'
      : t.gradeRaw === 'A' ? '#42FF81'
      : t.gradeRaw === 'B' ? '#42CDFF'
      : t.gradeRaw === 'C' ? '#E494FF'
      : '#FF7E80';

  const gradePop = 1 + 0.18 * t.rankPopAnim;
  ctx.save();
  ctx.translate(w - 46 * s, 48 * s);
  ctx.scale(gradePop, gradePop);
  ctx.shadowColor = anonGradeCol;
  ctx.shadowBlur = 14 * s;
  ctx.fillStyle = anonGradeCol;
  ctx.font = `italic 700 ${Math.round(52 * s)}px "Exo 2", "Onest", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(t.gradeText, 0, 0);
  ctx.restore();

  if (settings.showPpCounter !== false) {
    ctx.save();
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.font = `500 ${Math.round(18 * s)}px "Onest", sans-serif`;
    ctx.fillText('performance', w - 96 * s, 18 * s);
    ctx.fillStyle = '#FFFFFF';
    const aPpPx = Math.round(32 * s);
    ctx.font = `700 ${aPpPx}px "Onest", sans-serif`;
    t.drawOdometerText(ctx, 'anon-pp', `${Math.round(t.displayPp)}pp`, w - 96 * s, 42 * s, aPpPx, 'right', 'top', 90);
    ctx.restore();
  }

  drawModsStrip(t, w - 20 * s, 88 * s, 44 * s, 10 * s);

  // Middle-left compact animated leaderboard (when enabled & opponents exist)
  if (settings.showLeaderboard !== false && t.leaderboardOpponents.length > 0) {
    const rowH = 48 * s;
    const rowStep = 54 * s;
    const rowW = 248 * s;
    const tracker = getHudLeaderboardTracker('tosu-anon');
    const { rows } = tracker.update(
      `tosu-anon:${t.leaderboardOpponents.length}:${Math.round(rowStep)}`,
      t.leaderboardOpponents,
      {
        name: t.playerName,
        score: Math.round(state.score),
        combo: state.combo,
        avatarUrl: t.playerAvatarUrl,
      },
      5,
      rowStep,
      state.time,
      t.frameDt,
      t.didSeek,
    );
    const baseY = 272 * s;
    for (let i = 0; i < rows.length; i++) {
      const e = rows[i];
      const dh = rowH * e.scale;
      const dw = rowW * e.scale;
      const ly = baseY + e.y - (dh - rowH) * 0.5;
      ctx.save();
      ctx.globalAlpha = e.alpha;
      t.traceRoundedRect(ctx, 20 * s, ly, dw, dh, 10 * s);
      ctx.fillStyle = e.isSelf ? 'rgba(255, 255, 255, 0.2)' : 'rgba(0, 0, 0, 0.48)';
      ctx.fill();
      if (e.climbFlash > 0.03 || e.dropFlash > 0.03) {
        const up = e.climbFlash >= e.dropFlash;
        const g = Math.max(e.climbFlash, e.dropFlash);
        t.traceRoundedRect(ctx, 20 * s, ly, dw, dh, 10 * s);
        ctx.fillStyle = up
          ? `rgba(74, 222, 128, ${(g * 0.28).toFixed(3)})`
          : `rgba(248, 113, 113, ${(g * 0.28).toFixed(3)})`;
        ctx.fill();
      }
      if (e.isSelf || e.climbFlash > 0.05 || e.dropFlash > 0.05) {
        t.traceRoundedRect(ctx, 20 * s, ly, dw, dh, 10 * s);
        ctx.strokeStyle =
          e.climbFlash > 0.1
            ? 'rgba(74, 222, 128, 0.85)'
            : e.dropFlash > 0.1
              ? 'rgba(248, 113, 113, 0.85)'
              : 'rgba(255, 255, 255, 0.52)';
        ctx.lineWidth = 1.2 * s;
        ctx.stroke();
      }

      const avSize = 32 * s;
      drawLeaderboardAvatar(
        ctx,
        e.avatarUrl,
        e.isSelf ? t.playerAvatarImg : null,
        e.name,
        28 * s,
        ly + (dh - avSize) * 0.5,
        avSize,
        7 * s,
        e.isSelf ? '#FFFFFF' : '#94A3B8',
        t.traceRoundedRect,
        t.onAssetReady,
      );

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.round(14 * s)}px "Onest", sans-serif`;
      t.drawTruncatedText(ctx, e.name, 68 * s, ly + dh * 0.35, dw - 108 * s);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.font = `500 ${Math.round(11 * s)}px "JetBrains Mono", monospace`;
      ctx.fillText(commaNum(e.score), 68 * s, ly + dh * 0.71);

      ctx.textAlign = 'right';
      ctx.fillStyle =
        e.climbFlash > 0.1 ? '#4ADE80' : e.dropFlash > 0.1 ? '#F87171' : e.isSelf ? '#FFFFFF' : 'rgba(255, 255, 255, 0.65)';
      ctx.font = `700 ${Math.round(15 * s)}px "Onest", sans-serif`;
      ctx.fillText(`#${e.rank}`, 20 * s + dw - 10 * s, ly + dh * 0.5);
      ctx.restore();
    }
  }

  // Bottom-center judgements (#42ff81 good / #ffda42 meh / #ff3064 miss) + UR bar
  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 98 * s, 360 * s, 8 * s, s, {
      c50: '#FFDA42',
      c100: '#42FF81',
      c300: '#42CDFF',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: true,
    });
  }
  if (settings.showHitCounters !== false) {
    const jItems = [
      { lbl: 'good', val: String(state.count100), col: '#42FF81', pulse: t.hitPulse100, key: 'an-100' },
      { lbl: 'meh', val: String(state.count50), col: '#FFDA42', pulse: t.hitPulse50, key: 'an-50' },
      { lbl: 'miss', val: String(state.countMiss), col: '#FF3064', pulse: t.hitPulseMiss, key: 'an-0' },
    ];
    const span = 240 * s;
    const jx0 = w * 0.5 - span * 0.5;
    for (let i = 0; i < 3; i++) {
      const it = jItems[i];
      const cx = jx0 + (i + 0.5) * (span / 3);
      ctx.save();
      ctx.translate(cx, h - 48 * s);
      ctx.scale(1 + 0.2 * it.pulse, 1 + 0.2 * it.pulse);
      ctx.shadowColor = it.col;
      ctx.shadowBlur = (6 + 10 * it.pulse) * s;
      ctx.fillStyle = '#FFFFFF';
      const vPx = Math.round(22 * s);
      ctx.font = `700 ${vPx}px "Onest", sans-serif`;
      t.drawOdometerText(ctx, it.key, it.val, 0, 0, vPx, 'center', 'bottom', 100);
      ctx.shadowBlur = 0;
      ctx.fillStyle = it.col;
      ctx.font = `700 ${Math.round(12 * s)}px "Onest", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(it.lbl, 0, 2 * s);
      ctx.restore();
    }
  }
  if (settings.showUrCounter !== false) {
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.font = `600 ${Math.round(14 * s)}px "JetBrains Mono", monospace`;
    t.drawOdometerText(ctx, 'an-ur', `${Math.round(t.displayUr)} UR`, w * 0.5, h - 14 * s, Math.round(14 * s), 'center', 'bottom', 90);
  }

  // Bottom-left combo
  const cPx = Math.round(62 * s);
  const cS = 1 + 0.12 * t.comboPulse;
  ctx.save();
  ctx.translate(22 * s, h - 20 * s);
  ctx.scale(cS, cS);
  ctx.fillStyle = t.comboBreakPulse > 0.15 ? '#FF3064' : '#FFFFFF';
  ctx.font = `700 ${cPx}px "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'anon-combo', `${state.combo}x`, 0, 0, cPx, 'left', 'bottom', 80);
  ctx.restore();

  // Middle-right: ANON key-graph (100x45) + two horizontal translucent K1/K2 bars
  if (settings.showKeyOverlay !== false) {
    const rightX = w - 20 * s;
    const midY = h * 0.5;
    const pillW = 54 * s;
    const pillH = 22 * s;
    const pillGap = 6 * s;
    const graphW = 110 * s;
    const graphH = pillH * 2 + pillGap;
    const graphX = rightX - pillW - 8 * s - graphW;
    const graphY = midY - graphH * 0.5;

    // Key press bar graph (K1 top half white, K2 bottom half cyan/white)
    ctx.save();
    t.traceRoundedRect(ctx, graphX, graphY, graphW, graphH, 6 * s);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fill();
    ctx.clip();
    const spanMs = 1500;
    const drawSegs = (segs: KeyTrailSegment[], sy: number, sh: number, col: string) => {
      ctx.fillStyle = col;
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        const segEnd = seg.end ?? state.time;
        const ageStart = state.time - seg.start;
        const ageEnd = state.time - segEnd;
        if (ageEnd > spanMs) continue;
        const x1 = graphX + graphW - (Math.max(0, ageEnd) / spanMs) * graphW;
        const x0 = Math.max(graphX, graphX + graphW - (Math.max(0, ageStart) / spanMs) * graphW);
        if (x1 - x0 > 1) ctx.fillRect(x0, sy, x1 - x0, sh);
      }
    };
    drawSegs(t.k1Segments, graphY + 4 * s, pillH - 6 * s, 'rgba(255, 255, 255, 0.72)');
    drawSegs(t.k2Segments, graphY + pillH + pillGap + 2 * s, pillH - 6 * s, 'rgba(66, 205, 255, 0.75)');
    ctx.restore();

    const kRows = [
      { lbl: state.k1Count > 0 ? String(state.k1Count) : 'K1', press: t.k1PressAnim, key: 'an-k1', y: graphY },
      { lbl: state.k2Count > 0 ? String(state.k2Count) : 'K2', press: t.k2PressAnim, key: 'an-k2', y: graphY + pillH + pillGap },
    ];
    for (let i = 0; i < 2; i++) {
      const kr = kRows[i];
      ctx.save();
      t.traceRoundedRect(ctx, rightX - pillW, kr.y, pillW, pillH, 5 * s);
      ctx.fillStyle = `rgba(255, 255, 255, ${(0.12 + 0.72 * kr.press).toFixed(2)})`;
      ctx.fill();
      ctx.fillStyle = kr.press > 0.45 ? '#0B0E14' : '#FFFFFF';
      const kFont = Math.round(13 * s);
      ctx.font = `700 ${kFont}px "Onest", sans-serif`;
      t.drawOdometerText(ctx, kr.key, kr.lbl, rightX - pillW * 0.5, kr.y + pillH * 0.52, kFont, 'center', 'middle', 72);
      ctx.restore();
    }
  }

  return { topRightY: 145 * s, bottomRightY: h - 40 * s };
}

// ============================================================================
// 5. Souei-Overlay by -Souei (1920x1080 skewed wing cards + key tiles)
// ============================================================================
function drawSoueiOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;
  const accent = '#4A86FF';
  const cardBg = '#161616';

  // Top dark player/HP wing left & score/acc wing right
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.65)';
  ctx.shadowBlur = 12 * s;
  ctx.fillStyle = cardBg;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(440 * s, 0);
  ctx.lineTo(410 * s, 68 * s);
  ctx.lineTo(0, 68 * s);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#252834';
  t.traceRoundedRect(ctx, 20 * s, 44 * s, 360 * s, 10 * s, 5 * s);
  ctx.fill();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    t.traceRoundedRect(ctx, 20 * s, 44 * s, 360 * s * hpPct, 10 * s, 5 * s);
    ctx.fillStyle = accent;
    ctx.fill();
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(20 * s)}px "Onest", sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  t.drawTruncatedText(ctx, `${t.playerName}  •  ★ ${t.displaySr.toFixed(2)}`, 20 * s, 14 * s, 370 * s);

  // Top-right score & acc dark polygon
  ctx.fillStyle = cardBg;
  ctx.beginPath();
  ctx.moveTo(w - 410 * s, 0);
  ctx.lineTo(w, 0);
  ctx.lineTo(w, 92 * s);
  ctx.lineTo(w - 375 * s, 92 * s);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;

  const sScPx = Math.round(40 * s);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${sScPx}px "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'sou-score', spaceNum(state.score), w - 22 * s, 10 * s, sScPx, 'right', 'top', 72);
  const sAcPx = Math.round(26 * s);
  ctx.fillStyle = accent;
  ctx.font = `700 ${sAcPx}px "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'sou-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 22 * s, 54 * s, sAcPx, 'right', 'top', 82);
  ctx.restore();

  drawModsStrip(t, w - 22 * s, 106 * s, 48 * s, 12 * s);

  // Bottom-left #hit_counter_container (240x54, #161616, 4px top bars #0fff50 / #fff01f / #f72119 / #808080)
  if (settings.showHitCounters !== false) {
    const hcW = 246 * s;
    const hcH = 56 * s;
    const hcX = 16 * s;
    const hcY = h - 76 * s;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.7)';
    ctx.shadowBlur = 10 * s;
    t.traceRoundedRect(ctx, hcX, hcY, hcW, hcH, 10 * s);
    ctx.fillStyle = cardBg;
    ctx.fill();
    ctx.restore();

    const hits = [
      { val: String(state.count100), col: '#0FFF50', pulse: t.hitPulse100, key: 'sou-h100' },
      { val: String(state.count50), col: '#FFF01F', pulse: t.hitPulse50, key: 'sou-h50' },
      { val: String(state.countMiss), col: '#F72119', pulse: t.hitPulseMiss, key: 'sou-h0' },
      { val: '0', col: '#808080', pulse: 0, key: 'sou-hsb' },
    ];
    const colW = hcW / 4;
    const hPx = Math.round(24 * s);
    ctx.font = `700 ${hPx}px "Onest", sans-serif`;
    for (let i = 0; i < 4; i++) {
      const cx = hcX + (i + 0.5) * colW;
      ctx.fillStyle = hits[i].col;
      ctx.fillRect(cx - 15 * s, hcY + 7 * s, 30 * s, 4 * s);
      ctx.save();
      ctx.translate(cx, hcY + 35 * s);
      ctx.scale(1 + 0.2 * hits[i].pulse, 1 + 0.2 * hits[i].pulse);
      ctx.fillStyle = '#FFFFFF';
      t.drawOdometerText(ctx, hits[i].key, hits[i].val, 0, 0, hPx, 'center', 'middle', 100);
      ctx.restore();
    }
  }

  // Iconic Souei bottom-center UR bar flanked by skewed -20deg combo & +20deg pp/max pp cards!
  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 28 * s, 280 * s, 8 * s, s, {
      c50: '#FFF01F',
      c100: '#0FFF50',
      c300: '#4A86FF',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: true,
    });
  }

  const wingW = 165 * s;
  const wingH = 42 * s;
  const wingY = h - 54 * s;
  const urHalfGap = 165 * s;

  // Left skewed(-20deg) combo container
  const drawSkewCard = (cx: number, cy: number, cw: number, ch: number, skewRad: number, drawBody: () => void) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.transform(1, 0, Math.tan(skewRad), 1, 0, 0);
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 10 * s;
    ctx.shadowOffsetY = 4 * s;
    t.traceRoundedRect(ctx, -cw * 0.5, -ch * 0.5, cw, ch, 10 * s);
    ctx.fillStyle = cardBg;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.transform(1, 0, -Math.tan(skewRad), 1, 0, 0);
    drawBody();
    ctx.restore();
  };

  drawSkewCard(w * 0.5 - urHalfGap - wingW * 0.5, wingY + wingH * 0.5, wingW, wingH, (-20 * Math.PI) / 180, () => {
    const cPx = Math.round(25 * s);
    ctx.scale(1 + 0.12 * t.comboPulse, 1 + 0.12 * t.comboPulse);
    ctx.fillStyle = t.comboBreakPulse > 0.15 ? '#F72119' : '#FFFFFF';
    ctx.font = `800 ${cPx}px "Onest", sans-serif`;
    t.drawOdometerText(ctx, 'sou-combo', `${state.combo}x`, 0, 1 * s, cPx, 'center', 'middle', 80);
  });

  if (settings.showPpCounter !== false) {
    drawSkewCard(w * 0.5 + urHalfGap + wingW * 0.5, wingY + wingH * 0.5, wingW * 1.18, wingH, (20 * Math.PI) / 180, () => {
      const pPx = Math.round(23 * s);
      ctx.font = `800 ${pPx}px "Onest", sans-serif`;
      const curStr = `${Math.round(t.displayPp)}`;
      const sepStr = '/';
      const fcStr = `${Math.round(t.displayFcPp)}`;
      const sufStr = 'pp';
      const w1 = ctx.measureText(curStr).width;
      const w2 = ctx.measureText(sepStr).width;
      const w3 = ctx.measureText(fcStr).width;
      const w4 = ctx.measureText(sufStr).width;
      let sx = -(w1 + w2 + w3 + w4) * 0.5;
      ctx.fillStyle = '#FFFFFF';
      t.drawOdometerText(ctx, 'sou-pp', curStr, sx, 1 * s, pPx, 'left', 'middle', 90);
      sx += w1;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.fillText(sepStr, sx, 1 * s);
      sx += w2;
      ctx.fillStyle = '#FFFFFF';
      t.drawOdometerText(ctx, 'sou-fcpp', fcStr, sx, 1 * s, pPx, 'left', 'middle', 95);
      sx += w3;
      ctx.fillStyle = accent;
      ctx.fillText(sufStr, sx, 1 * s);
    });
  }

  // Sliding #537fd6 key tiles overlay on right
  drawSlidingKeyOverlay(t, w - 18 * s, h * 0.48, s, {
    barW: 165 * s,
    barH: 40 * s,
    gap: 14 * s,
    keyColor: '#537FD6',
    pressedColor: '#839FD8',
    tileColor: '#537FD6',
    pillBg: cardBg,
    keyPrefix: 'sou',
  });

  return { topRightY: 160 * s, bottomRightY: h - 70 * s };
}

// ============================================================================
// 6. EvosOverlay by Paraliyzed_evo (2560x1440 scaled wide tournament HUD)
// ============================================================================
function drawEvosOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;

  // Top wide centered sleek HP bar (1491/2560 ratio ~ 58% screen width) + flanking username & playerPP
  const hpW = Math.min(w - 640 * s, 1118 * s);
  const hpH = 14 * s;
  const hpX = (w - hpW) * 0.5;
  const hpY = 20 * s;

  ctx.save();
  t.traceRoundedRect(ctx, hpX, hpY, hpW, hpH, hpH * 0.5);
  ctx.fillStyle = 'rgba(22, 22, 22, 0.7)';
  ctx.fill();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    t.traceRoundedRect(ctx, hpX, hpY, hpW * hpPct, hpH, hpH * 0.5);
    const hg = ctx.createLinearGradient(hpX, hpY, hpX + hpW, hpY);
    hg.addColorStop(0, '#5E8EFF');
    hg.addColorStop(1, '#A1C9FF');
    ctx.fillStyle = hg;
    ctx.fill();
  }

  // Stars & BPM badge centered beneath HP bar
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `600 ${Math.round(20 * s)}px "Nunito", "Onest", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.shadowColor = '#161616';
  ctx.shadowBlur = 5 * s;
  t.drawOdometerText(
    ctx,
    'evos-top-meta',
    `★ ${t.displaySr.toFixed(2)}   •   ${Math.round(t.displayBpm)} BPM`,
    w * 0.5,
    42 * s,
    Math.round(20 * s),
    'center',
    'top',
    95,
  );

  // Flanking username left & player rating right
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(28 * s)}px "Nunito", "Onest", sans-serif`;
  t.drawTruncatedText(ctx, t.playerName, 20 * s, 16 * s, 260 * s);
  ctx.fillStyle = '#A1C9FF';
  ctx.font = `600 ${Math.round(16 * s)}px "Nunito", "Onest", sans-serif`;
  t.drawTruncatedText(ctx, `${t.map.metadata.artist} - ${t.map.metadata.title}`, 20 * s, 50 * s, 280 * s);

  // Top-right score + acc + mods
  const eScPx = Math.round(44 * s);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${eScPx}px "Nunito", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'evos-score', padScore(state.score), w - 20 * s, 12 * s, eScPx, 'right', 'top', 72);
  const eAcPx = Math.round(26 * s);
  ctx.fillStyle = '#A1C9FF';
  ctx.font = `600 ${eAcPx}px "Nunito", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'evos-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 20 * s, 60 * s, eAcPx, 'right', 'top', 82);
  ctx.restore();

  drawModsStrip(t, w - 20 * s, 96 * s, 46 * s, 12 * s);

  // Bottom-left: accInfo 4 glowing bars + 4-band judgement tick strips + 380x160 strain graph
  const graphW = 310 * s;
  const graphH = 110 * s;
  const gx = 16 * s;
  const gy = h - 42 * s - graphH;

  if (settings.showHitCounters !== false) {
    const segW = graphW / 4;
    const evHits = [
      { val: String(state.count100), col: '#27B641', pulse: t.hitPulse100, key: 'ev-h100', radL: true, radR: false },
      { val: String(state.count50), col: '#B87F34', pulse: t.hitPulse50, key: 'ev-h50', radL: false, radR: false },
      { val: String(state.countMiss), col: '#B83133', pulse: t.hitPulseMiss, key: 'ev-h0', radL: false, radR: false },
      { val: '0', col: '#B8B8B8', pulse: 0, key: 'ev-hsb', radL: false, radR: true },
    ];
    const barY = gy - 42 * s;
    const numPx = Math.round(26 * s);
    ctx.font = `700 ${numPx}px "Nunito", "Onest", sans-serif`;
    for (let i = 0; i < 4; i++) {
      const eh = evHits[i];
      const bx = gx + i * segW;
      ctx.save();
      ctx.shadowColor = eh.col;
      ctx.shadowBlur = (10 + 10 * eh.pulse) * s;
      ctx.fillStyle = eh.col;
      t.traceRoundedRect(ctx, bx + 1 * s, barY, segW - 2 * s, 7 * s, 3 * s);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(bx + segW * 0.5, barY - 6 * s);
      ctx.scale(1 + 0.18 * eh.pulse, 1 + 0.18 * eh.pulse);
      ctx.fillStyle = '#FFFFFF';
      t.drawOdometerText(ctx, eh.key, eh.val, 0, 0, numPx, 'center', 'bottom', 100);
      ctx.restore();
    }

    // 4-band judgement tick strips (#graph100/50/0/SB)
    const stripBgs = ['rgba(0, 30, 0, 0.78)', 'rgba(30, 15, 0, 0.78)', 'rgba(30, 0, 0, 0.78)', 'rgba(39, 39, 39, 0.78)'];
    const tickCols = ['#AAFF81', '#FFE97F', '#FD7E7E', '#FFFFFF'];
    const stripTop = barY + 12 * s;
    const stripH = 6.5 * s;
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = stripBgs[i];
      ctx.fillRect(gx, stripTop + i * stripH, graphW, stripH);
    }
    const dur = Math.max(1, t.lastObjEndTime);
    for (let j = 0; j <= t.lastJudgIdx && j < t.judgementEvents.length; j++) {
      const ev = t.judgementEvents[j];
      if (ev.judgement === 300) continue;
      const band = ev.judgement === 100 ? 0 : ev.judgement === 50 ? 1 : 2;
      const tx = gx + Math.max(0, Math.min(1, ev.time / dur)) * graphW;
      ctx.fillStyle = tickCols[band];
      ctx.fillRect(tx, stripTop + band * stripH, Math.max(1.5, 2 * s), stripH);
    }
  }

  // Strain graph below ticks
  const strain = t.getStrainCanvases(`evos:${Math.round(graphW)}x${Math.round(graphH)}`, Math.round(graphW), Math.round(graphH), (pts) => {
    const make = (active: boolean) => {
      const c = document.createElement('canvas');
      c.width = Math.round(graphW);
      c.height = Math.round(graphH);
      const g = c.getContext('2d');
      if (!g) return c;
      g.beginPath();
      g.moveTo(0, c.height);
      for (let i = 0; i < pts.length; i++) {
        g.lineTo((i / Math.max(1, pts.length - 1)) * c.width, c.height - Math.max(0.06, pts[i]) * c.height * 0.88);
      }
      g.lineTo(c.width, c.height);
      g.closePath();
      g.fillStyle = active ? 'rgba(161, 201, 255, 0.56)' : 'rgba(255, 255, 255, 0.16)';
      g.fill();
      return c;
    };
    return { inactive: make(false), active: make(true) };
  });
  if (strain) {
    ctx.drawImage(strain.inactive, gx, gy);
    const pw = Math.round(graphW * Math.max(0, Math.min(1, t.displaySongProg)));
    if (pw >= 1) ctx.drawImage(strain.active, 0, 0, pw, strain.active.height, gx, gy, pw, graphH);
  }

  // Bottom-center UR + #l50/#l100/#l300 + flanking #161616 combo & pp capsules
  if (settings.showUrCounter !== false) {
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(28 * s)}px "Nunito", "Onest", sans-serif`;
    t.drawOdometerText(ctx, 'ev-ur', `${Math.round(t.displayUr)}`, w * 0.5, h - 62 * s, Math.round(28 * s), 'center', 'bottom', 90);
    ctx.fillStyle = '#9C9C9C';
    ctx.font = `400 ${Math.round(14 * s)}px "Nunito", "Onest", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('unstable rate', w * 0.5, h - 44 * s);
  }
  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 24 * s, 320 * s, 11 * s, s, {
      c50: '#DAAE46',
      c100: '#57E313',
      c300: '#32BCE9',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: true,
    });
  }

  // Dark #161616 combo pill (left of UR) & pp pill (right of UR)
  const capW = 138 * s;
  const capH = 48 * s;
  const capY = h - 68 * s;
  ctx.save();
  t.traceRoundedRect(ctx, w * 0.5 - 190 * s - capW, capY, capW, capH, 12 * s);
  ctx.fillStyle = '#161616';
  ctx.fill();
  ctx.translate(w * 0.5 - 190 * s - capW * 0.5, capY + capH * 0.52);
  ctx.scale(1 + 0.12 * t.comboPulse, 1 + 0.12 * t.comboPulse);
  ctx.fillStyle = t.comboBreakPulse > 0.15 ? '#FD7E7E' : '#FFFFFF';
  ctx.font = `700 ${Math.round(28 * s)}px "Nunito", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'ev-combo', `${state.combo}x`, 0, 0, Math.round(28 * s), 'center', 'middle', 80);
  ctx.restore();

  if (settings.showPpCounter !== false) {
    ctx.save();
    t.traceRoundedRect(ctx, w * 0.5 + 190 * s, capY, capW, capH, 12 * s);
    ctx.fillStyle = '#161616';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(28 * s)}px "Nunito", "Onest", sans-serif`;
    t.drawOdometerText(ctx, 'ev-pp', `${Math.round(t.displayPp)}pp`, w * 0.5 + 190 * s + capW * 0.5, capY + capH * 0.52, Math.round(28 * s), 'center', 'middle', 90);
    ctx.restore();
  }

  // Bottom-right #recorderContainer (#050819 with #a1c9ff text)
  ctx.save();
  t.traceRoundedRect(ctx, w - 250 * s, h - 68 * s, 232 * s, 52 * s, 10 * s);
  ctx.fillStyle = '#050819';
  ctx.fill();
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#A1C9FF';
  ctx.font = `600 ${Math.round(14 * s)}px "Nunito", sans-serif`;
  ctx.fillText(`FC: ${Math.round(t.displayFcPp)}pp`, w - 26 * s, h - 59 * s);
  ctx.font = `700 ${Math.round(20 * s)}px "Nunito", sans-serif`;
  t.drawTruncatedText(ctx, `[${t.map.metadata.version}]`, w - 26 * s, h - 41 * s, 204 * s);
  ctx.restore();

  drawSlidingKeyOverlay(t, w - 18 * s, h * 0.45, s, {
    barW: 165 * s,
    barH: 44 * s,
    gap: 14 * s,
    keyColor: '#5B6275',
    pressedColor: '#FFFFFF',
    tileColor: '#A1C9FF',
    pillBg: '#161616',
    showBpmSub: true,
    keyPrefix: 'ev',
  });

  return { topRightY: 155 * s, bottomRightY: h - 85 * s };
}

// ============================================================================
// 7. BTMC Full HUD (BTMC-Overlay card + cohesive #F3F589 stream HUD)
// ============================================================================
function drawBtmcFullOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;
  const outlineColor = '#F3F589';
  const dashedColor = '#254982';

  // Top-left: authentic BTMC card (570x92 * 0.85) + miss-marked strain graph below
  const cs = 0.86 * s;
  const cardW = 570 * cs;
  const cardH = 92 * cs;
  const cardX = 20 * s;
  const cardY = 20 * s;
  const leftW = cardW * 0.6;
  const rightX = cardX + leftW;
  const rightW = cardW * 0.4;

  const beatMs = Math.max(120, 60000 / Math.max(40, t.displayBpm));
  const beatPhase = (Math.max(0, state.time) % beatMs) / beatMs;
  const glowBlur = beatPhase < 0.25 ? 20 - 5 * (beatPhase / 0.25) : beatPhase < 0.75 ? 15 * (1 - (beatPhase - 0.25) / 0.5) : 5 * ((beatPhase - 0.75) / 0.25);

  ctx.save();
  ctx.shadowColor = outlineColor;
  ctx.shadowBlur = glowBlur * cs;
  t.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, 15 * cs);
  ctx.fillStyle = '#072045';
  ctx.fill();
  ctx.restore();

  ctx.save();
  t.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, 15 * cs);
  ctx.clip();
  const baseG = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
  baseG.addColorStop(0, '#1D3860');
  baseG.addColorStop(1, '#072045');
  ctx.fillStyle = baseG;
  ctx.fillRect(cardX, cardY, cardW, cardH);

  ctx.save();
  ctx.beginPath();
  ctx.rect(cardX, cardY, leftW, cardH);
  ctx.clip();
  if (t.bgImage && t.bgImage.naturalWidth > 0) {
    const sc = Math.max(leftW / t.bgImage.naturalWidth, cardH / t.bgImage.naturalHeight);
    ctx.drawImage(
      t.bgImage,
      cardX + (leftW - t.bgImage.naturalWidth * sc) * 0.5,
      cardY + (cardH - t.bgImage.naturalHeight * sc) * 0.5,
      t.bgImage.naturalWidth * sc,
      t.bgImage.naturalHeight * sc,
    );
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(cardX, cardY, leftW, cardH);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = `700 ${Math.round(19 * cs)}px "Baloo 2", "Onest", sans-serif`;
  ctx.fillStyle = '#FFFFFF';
  t.drawTruncatedText(ctx, `${t.map.metadata.artist ? t.map.metadata.artist + ' - ' : ''}${t.map.metadata.title}`, cardX + 10 * cs, cardY + 7 * cs, leftW - 20 * cs);
  ctx.font = `500 ${Math.round(14 * cs)}px "Baloo 2", "Onest", sans-serif`;
  ctx.fillStyle = '#C2C2C2';
  t.drawTruncatedText(ctx, t.map.metadata.version || 'Normal', cardX + 10 * cs, cardY + 27 * cs, leftW - 20 * cs);

  const srW = 72 * cs;
  const srH = 26 * cs;
  const srX = cardX + 10 * cs;
  const srY = cardY + cardH - srH - 9 * cs;
  t.traceRoundedRect(ctx, srX, srY, srW, srH, 6 * cs);
  ctx.fillStyle = '#F06363';
  ctx.fill();
  ctx.fillStyle = '#FFDD55';
  ctx.font = `700 ${Math.round(16 * cs)}px "Baloo 2", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'btmc-sr', `★ ${t.displaySr.toFixed(1)}`, srX + srW * 0.5, srY + srH * 0.54, Math.round(16 * cs), 'center', 'middle', 110);

  const cols = [
    { lbl: 'BPM', val: String(Math.round(t.displayBpm)) },
    { lbl: 'CS', val: String(Math.round(t.diff.cs * 10) / 10) },
    { lbl: 'AR', val: String(Math.round(t.diff.ar * 10) / 10) },
    { lbl: 'OD', val: String(Math.round(t.diff.od * 10) / 10) },
    { lbl: 'HP', val: String(Math.round(t.diff.hp * 10) / 10) },
  ];
  const stLeft = srX + srW + 10 * cs;
  const colStep = (leftW - (srW + 28 * cs)) / cols.length;
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  for (let i = 0; i < cols.length; i++) {
    const cx = stLeft + colStep * (i + 0.5);
    ctx.font = `700 ${Math.round(11.5 * cs)}px "Baloo 2", "Onest", sans-serif`;
    ctx.fillText(cols[i].lbl, cx, cardY + cardH - 35 * cs);
    ctx.font = `700 ${Math.round(14 * cs)}px "Baloo 2", "Onest", sans-serif`;
    if (i === 0) t.drawOdometerText(ctx, 'btmc-bpm', cols[i].val, cx, cardY + cardH - 13 * cs, Math.round(14 * cs), 'center', 'middle', 100);
    else ctx.fillText(cols[i].val, cx, cardY + cardH - 13 * cs);
  }
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = dashedColor;
  ctx.lineWidth = Math.max(1.5, 3 * cs);
  ctx.setLineDash([6 * cs, 5 * cs]);
  ctx.beginPath();
  ctx.moveTo(rightX, cardY);
  ctx.lineTo(rightX, cardY + cardH);
  const divY = cardY + cardH * 0.58;
  ctx.moveTo(rightX, divY);
  ctx.lineTo(cardX + cardW, divY);
  ctx.stroke();
  ctx.restore();

  const bHits = [
    { val: String(state.count100), color: '#6EF063', pulse: t.hitPulse100, key: 'btmc-h100' },
    { val: String(state.count50), color: '#F0E263', pulse: t.hitPulse50, key: 'btmc-h50' },
    { val: String(state.countMiss), color: '#F06363', pulse: t.hitPulseMiss, key: 'btmc-h0' },
  ];
  const hw = rightW / 3;
  ctx.font = `700 ${Math.round(22 * cs)}px "Baloo 2", "Onest", sans-serif`;
  for (let i = 0; i < 3; i++) {
    const cx = rightX + hw * (i + 0.5);
    const hp = bHits[i].pulse;
    ctx.save();
    ctx.translate(cx, cardY + 21 * cs);
    ctx.scale(1 + 0.22 * hp, 1 + 0.22 * hp);
    ctx.fillStyle = hp > 0.2 ? bHits[i].color : '#FFFFFF';
    t.drawOdometerText(ctx, bHits[i].key, bHits[i].val, 0, 0, Math.round(22 * cs), 'center', 'middle', 105);
    ctx.restore();
    const bw = (32 + 10 * hp) * cs;
    t.traceRoundedRect(ctx, cx - bw * 0.5, cardY + 37 * cs, bw, 7 * cs, 3.5 * cs);
    ctx.fillStyle = bHits[i].color;
    ctx.fill();
  }

  const ppPx = Math.round(18 * cs);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${ppPx}px "Baloo 2", "Onest", sans-serif`;
  const ppCenterY = divY + (cardH - (divY - cardY)) * 0.53;
  t.drawOdometerText(ctx, 'btmc-pp', `${Math.round(t.displayPp)} / ${Math.round(t.displayFcPp)}pp`, rightX + rightW * 0.5, ppCenterY, ppPx, 'center', 'middle', 90);
  ctx.restore();

  t.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, 15 * cs);
  ctx.strokeStyle = outlineColor;
  ctx.lineWidth = Math.max(2, 4.5 * cs);
  ctx.stroke();

  // Difficulty graph directly below BTMC card
  const gW = Math.round(549 * cs);
  const gH = Math.round(62 * cs);
  const gX = cardX + (cardW - gW) * 0.5;
  const gY = cardY + cardH + 5 * cs;
  const strain = t.getStrainCanvases(`btmc:${gW}x${gH}`, gW, gH, (pts) => {
    const make = (active: boolean) => {
      const c = document.createElement('canvas');
      c.width = gW;
      c.height = gH;
      const g = c.getContext('2d');
      if (!g) return c;
      g.beginPath();
      g.moveTo(0, gH);
      for (let i = 0; i < pts.length; i++) g.lineTo((i / Math.max(1, pts.length - 1)) * gW, gH - Math.max(0.06, pts[i]) * gH * 0.88);
      g.lineTo(gW, gH);
      g.closePath();
      if (active) {
        const gr = g.createLinearGradient(0, 0, 0, gH);
        gr.addColorStop(0, 'rgba(243, 245, 137, 0.72)');
        gr.addColorStop(1, 'rgba(243, 245, 137, 0.14)');
        g.fillStyle = gr;
      } else {
        g.fillStyle = 'rgba(29, 56, 96, 0.45)';
      }
      g.fill();
      g.strokeStyle = active ? 'rgba(243, 245, 137, 0.92)' : 'rgba(255, 255, 255, 0.22)';
      g.lineWidth = 1.5;
      g.stroke();
      return c;
    };
    return { inactive: make(false), active: make(true) };
  });
  if (strain) {
    ctx.drawImage(strain.inactive, gX, gY);
    const pw = Math.round(gW * Math.max(0, Math.min(1, t.displaySongProg)));
    if (pw >= 1) ctx.drawImage(strain.active, 0, 0, pw, gH, gX, gY, pw, gH);
    const dur = Math.max(1, t.lastObjEndTime);
    for (let j = 0; j <= t.lastJudgIdx && j < t.judgementEvents.length; j++) {
      const ev = t.judgementEvents[j];
      if (ev.judgement === 300) continue;
      const jx = gX + Math.max(0, Math.min(1, ev.time / dur)) * gW;
      const jy = gY + gH - (ev.judgement === 0 ? gH * 0.78 : ev.judgement === 50 ? gH * 0.5 : gH * 0.28);
      ctx.beginPath();
      ctx.arc(jx, jy, Math.max(2.5, 3.2 * cs), 0, Math.PI * 2);
      ctx.fillStyle = ev.judgement === 0 ? '#F06363' : ev.judgement === 50 ? '#F0E263' : '#6EF063';
      ctx.fill();
    }
  }

  // Top-right matching BTMC HP bar + Baloo 2 outlined score + acc + mods
  const hpW = 420 * s;
  const hpH = 14 * s;
  const hpX = w - 24 * s - hpW;
  const hpY = 20 * s;
  t.traceRoundedRect(ctx, hpX, hpY, hpW, hpH, 7 * s);
  ctx.fillStyle = '#072045';
  ctx.fill();
  ctx.strokeStyle = outlineColor;
  ctx.lineWidth = 2 * s;
  ctx.stroke();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.01) {
    t.traceRoundedRect(ctx, hpX + 2 * s, hpY + 2 * s, (hpW - 4 * s) * hpPct, hpH - 4 * s, 5 * s);
    ctx.fillStyle = outlineColor;
    ctx.fill();
  }

  ctx.save();
  ctx.shadowColor = 'rgba(7, 32, 69, 0.9)';
  ctx.shadowBlur = 10 * s;
  ctx.fillStyle = '#FFFFFF';
  const scPx = Math.round(52 * s);
  ctx.font = `800 ${scPx}px "Baloo 2", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'btmc-score', padScore(state.score), w - 24 * s, 42 * s, scPx, 'right', 'top', 72);
  const acPx = Math.round(30 * s);
  ctx.fillStyle = outlineColor;
  ctx.font = `700 ${acPx}px "Baloo 2", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'btmc-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 24 * s, 96 * s, acPx, 'right', 'top', 82);
  ctx.restore();

  drawModsStrip(t, w - 24 * s, 134 * s, 52 * s, 14 * s, '#072045', outlineColor);

  // Bottom-left combo
  const cPx = Math.round(68 * s);
  ctx.save();
  ctx.translate(24 * s, h - 18 * s);
  ctx.scale(1 + 0.12 * t.comboPulse, 1 + 0.12 * t.comboPulse);
  ctx.shadowColor = 'rgba(7, 32, 69, 0.9)';
  ctx.shadowBlur = 10 * s;
  ctx.fillStyle = t.comboBreakPulse > 0.15 ? '#F06363' : '#FFFFFF';
  ctx.font = `800 ${cPx}px "Baloo 2", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'btmc-combo', `${state.combo}x`, 0, 0, cPx, 'left', 'bottom', 80);
  ctx.restore();

  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 54 * s, 360 * s, 9 * s, s, {
      c50: '#F0E263',
      c100: '#6EF063',
      c300: '#72D5FF',
      tickCenter: outlineColor,
      pointer: outlineColor,
      rounded: true,
    });
  }
  if (settings.showUrCounter !== false) {
    ctx.fillStyle = outlineColor;
    ctx.font = `700 ${Math.round(20 * s)}px "Baloo 2", "Onest", sans-serif`;
    t.drawOdometerText(ctx, 'btmc-ur', `${Math.round(t.displayUr)} UR`, w * 0.5, h - 18 * s, Math.round(20 * s), 'center', 'bottom', 90);
  }

  drawKeySquaresCustom(t, w - 20 * s, h * 0.52, 50 * s, 12 * s, s, {
    radius: 10 * s,
    idleBg: '#072045',
    activeBg: outlineColor,
    idleBorder: outlineColor,
    activeBorder: '#FFFFFF',
    idleText: '#FFFFFF',
    activeText: '#072045',
    glowColor: 'rgba(243, 245, 137, 0.8)',
    font: '"Baloo 2", "Onest", sans-serif',
    keyPrefix: 'btmc',
  });

  return { topRightY: 190 * s, bottomRightY: h - 30 * s };
}

// ============================================================================
// 8. reComfortaa Full HUD (Dartandr pastel rounded HUD)
// ============================================================================
function drawComfortaaFullOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;

  // Top-left frosted pastel HP bar + song title
  const hpW = 420 * s;
  const hpH = 14 * s;
  ctx.save();
  t.traceRoundedRect(ctx, 22 * s, 22 * s, hpW, hpH, 7 * s);
  ctx.fillStyle = 'rgba(20, 18, 28, 0.65)';
  ctx.fill();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    t.traceRoundedRect(ctx, 22 * s, 22 * s, hpW * hpPct, hpH, 7 * s);
    const hg = ctx.createLinearGradient(22 * s, 0, 22 * s + hpW, 0);
    hg.addColorStop(0, '#537FD6');
    hg.addColorStop(1, '#9DF9AA');
    ctx.fillStyle = hg;
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = `700 ${Math.round(18 * s)}px "Comfortaa", "Onest", sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  t.drawTruncatedText(ctx, `${t.playerName}  ·  ${Math.round(t.displayBpm)} BPM`, 24 * s, 44 * s, hpW);
  ctx.restore();

  // Top-right Comfortaa score & accuracy + mods
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 10 * s;
  ctx.fillStyle = '#FFFFFF';
  const scPx = Math.round(50 * s);
  ctx.font = `700 ${scPx}px "Comfortaa", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'rc-score', padScore(state.score), w - 24 * s, 18 * s, scPx, 'right', 'top', 72);
  ctx.fillStyle = '#9DF9AA';
  const acPx = Math.round(30 * s);
  ctx.font = `700 ${acPx}px "Comfortaa", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'rc-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 24 * s, 74 * s, acPx, 'right', 'top', 82);
  ctx.restore();
  drawModsStrip(t, w - 24 * s, 114 * s, 48 * s, 12 * s);

  // Bottom-left Comfortaa combo
  const cPx = Math.round(64 * s);
  ctx.save();
  ctx.translate(24 * s, h - 22 * s);
  ctx.scale(1 + 0.12 * t.comboPulse, 1 + 0.12 * t.comboPulse);
  ctx.fillStyle = t.comboBreakPulse > 0.15 ? '#F99D9D' : '#FFFFFF';
  ctx.font = `700 ${cPx}px "Comfortaa", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'rc-combo', `${state.combo}x`, 0, 0, cPx, 'left', 'bottom', 80);
  ctx.restore();

  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 54 * s, 320 * s, 8 * s, s, {
      c50: '#F9EB9D',
      c100: '#9DF9AA',
      c300: '#537FD6',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: true,
    });
  }
  if (settings.showUrCounter !== false) {
    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    ctx.font = `700 ${Math.round(18 * s)}px "Comfortaa", "Onest", sans-serif`;
    t.drawOdometerText(ctx, 'rc-ur', `${Math.round(t.displayUr)} UR`, w * 0.5, h - 20 * s, Math.round(18 * s), 'center', 'bottom', 90);
  }

  // Bottom-right signature reComfortaa pill card (1152x243 scaled)
  const cs = 0.52 * s;
  const cardW = 1152 * cs;
  const cardH = 243 * cs;
  const cardX = w - 22 * s - cardW;
  const cardY = h - 22 * s - cardH;

  ctx.save();
  t.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, 64 * cs);
  ctx.clip();
  if (t.bgImage && t.bgImage.naturalWidth > 0) {
    const sc = Math.max(cardW / t.bgImage.naturalWidth, cardH / t.bgImage.naturalHeight) * 1.08;
    ctx.drawImage(t.bgImage, cardX + (cardW - t.bgImage.naturalWidth * sc) * 0.5, cardY + (cardH - t.bgImage.naturalHeight * sc) * 0.5, t.bgImage.naturalWidth * sc, t.bgImage.naturalHeight * sc);
  } else {
    ctx.fillStyle = '#18141C';
    ctx.fillRect(cardX, cardY, cardW, cardH);
  }
  ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
  ctx.fillRect(cardX, cardY, cardW, cardH);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `700 ${Math.round(30 * cs)}px "Comfortaa", "Onest", sans-serif`;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  t.drawTruncatedText(ctx, `${t.map.metadata.title}${t.map.metadata.artist ? ' - ' + t.map.metadata.artist : ''}`, cardX + cardW * 0.5, cardY + 26 * cs, cardW - 110 * cs);

  const rowY = cardY + 148 * cs;
  if (settings.showPpCounter !== false) {
    const ppNum = String(Math.round(t.displayPp));
    const rcPpPx = Math.round(64 * cs);
    ctx.font = `700 ${rcPpPx}px "Comfortaa", "Onest", sans-serif`;
    const pW = ctx.measureText('0'.repeat(ppNum.length)).width;
    ctx.font = `700 ${Math.round(50 * cs)}px "Comfortaa", "Onest", sans-serif`;
    const sW = ctx.measureText('pp').width;
    const ppX = cardX + (cardW * 0.30 - (pW + sW)) * 0.5 + 16 * cs;
    ctx.font = `700 ${rcPpPx}px "Comfortaa", "Onest", sans-serif`;
    ctx.fillStyle = '#FFFFFF';
    t.drawOdometerText(ctx, 'rc-pp', ppNum, ppX, rowY, rcPpPx, 'left', 'middle', 90);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(50 * cs)}px "Comfortaa", "Onest", sans-serif`;
    ctx.fillStyle = '#537FD6';
    ctx.fillText('pp', ppX + pW + 2 * cs, rowY + 4 * cs);
  }

  if (settings.showHitCounters !== false) {
    const rcHits = [
      { val: String(state.count100), color: '#9DF9AA', pulse: t.hitPulse100, key: 'rc-h100' },
      { val: String(state.count50), color: '#F9EB9D', pulse: t.hitPulse50, key: 'rc-h50' },
      { val: String(state.countMiss), color: '#F99D9D', pulse: t.hitPulseMiss, key: 'rc-h0' },
    ];
    const hLeft = cardX + cardW * 0.32;
    const hSlot = (cardW * 0.40) / 3;
    const rcHitPx = Math.round(50 * cs);
    ctx.font = `600 ${rcHitPx}px "Comfortaa", "Onest", sans-serif`;
    for (let i = 0; i < 3; i++) {
      const cx = hLeft + hSlot * (i + 0.5);
      const hp = rcHits[i].pulse;
      ctx.save();
      ctx.translate(cx, rowY - 4 * cs);
      ctx.scale(1 + 0.22 * hp, 1 + 0.22 * hp);
      ctx.fillStyle = hp > 0.2 ? rcHits[i].color : '#FFFFFF';
      t.drawOdometerText(ctx, rcHits[i].key, rcHits[i].val, 0, 0, rcHitPx, 'center', 'middle', 105);
      ctx.restore();
      const pillW = (36 + 16 * hp) * cs;
      t.traceRoundedRect(ctx, cx - pillW * 0.5, rowY + 30 * cs, pillW, 10 * cs, 5 * cs);
      ctx.fillStyle = rcHits[i].color;
      ctx.fill();
    }
  }

  const rkScale = 1 + 0.2 * t.rankPopAnim;
  ctx.save();
  ctx.translate(cardX + cardW * 0.85, cardY + cardH * 0.60);
  ctx.scale(rkScale, rkScale);
  ctx.fillStyle = t.smoothRankColor;
  ctx.font = `700 ${Math.round(92 * cs)}px "Comfortaa", "Onest", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(t.gradeText, 0, 0);
  ctx.restore();
  ctx.restore();

  drawKeySquaresCustom(t, w - 20 * s, h * 0.48, 50 * s, 12 * s, s, {
    radius: 25 * s,
    idleBg: 'rgba(24, 20, 28, 0.78)',
    activeBg: '#537FD6',
    idleBorder: 'rgba(255, 255, 255, 0.25)',
    activeBorder: '#9DF9AA',
    idleText: '#FFFFFF',
    activeText: '#FFFFFF',
    glowColor: 'rgba(83, 127, 214, 0.75)',
    font: '"Comfortaa", "Onest", sans-serif',
    keyPrefix: 'rc',
  });

  return { topRightY: 165 * s, bottomRightY: cardY - 12 * s };
}

// ============================================================================
// 9. Modern Full HUD (iSweat #2C2C2C + #9532FF Poppins)
// ============================================================================
function drawModernFullOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;
  const purple = '#9532FF';
  const dark = '#2C2C2C';

  // Top-left dark #2C2C2C bar with #9532FF HP fill
  const hpW = 400 * s;
  const hpH = 12 * s;
  t.traceRoundedRect(ctx, 22 * s, 22 * s, hpW, hpH, 6 * s);
  ctx.fillStyle = dark;
  ctx.fill();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    ctx.save();
    ctx.shadowColor = purple;
    ctx.shadowBlur = 10 * s;
    t.traceRoundedRect(ctx, 22 * s, 22 * s, hpW * hpPct, hpH, 6 * s);
    ctx.fillStyle = purple;
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = '#EDEDED';
  ctx.font = `700 ${Math.round(16 * s)}px "Poppins", "Onest", sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  t.drawTruncatedText(ctx, `${t.map.metadata.title} [${t.map.metadata.version}]`, 22 * s, 42 * s, hpW);

  // Top-right Poppins #EDEDED score + #9532FF acc
  ctx.fillStyle = '#EDEDED';
  const mScPx = Math.round(52 * s);
  ctx.font = `700 ${mScPx}px "Poppins", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'mod-score', padScore(state.score), w - 24 * s, 16 * s, mScPx, 'right', 'top', 72);
  ctx.fillStyle = purple;
  const mAcPx = Math.round(30 * s);
  ctx.font = `700 ${mAcPx}px "Poppins", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'mod-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 24 * s, 72 * s, mAcPx, 'right', 'top', 82);
  drawModsStrip(t, w - 24 * s, 112 * s, 48 * s, 12 * s, dark, purple);

  // Bottom-left combo
  const cPx = Math.round(64 * s);
  ctx.save();
  ctx.translate(24 * s, h - 18 * s);
  ctx.scale(1 + 0.12 * t.comboPulse, 1 + 0.12 * t.comboPulse);
  ctx.fillStyle = t.comboBreakPulse > 0.15 ? '#FF5252' : '#EDEDED';
  ctx.font = `700 ${cPx}px "Poppins", "Onest", sans-serif`;
  t.drawOdometerText(ctx, 'mod-combo', `${state.combo}x`, 0, 0, cPx, 'left', 'bottom', 80);
  ctx.restore();

  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 54 * s, 320 * s, 8 * s, s, {
      c50: '#EFC92F',
      c100: '#74FF33',
      c300: '#9532FF',
      tickCenter: '#EDEDED',
      pointer: purple,
      rounded: true,
    });
  }
  if (settings.showUrCounter !== false) {
    ctx.fillStyle = '#EDEDED';
    ctx.font = `700 ${Math.round(18 * s)}px "Poppins", "Onest", sans-serif`;
    t.drawOdometerText(ctx, 'mod-ur', `${Math.round(t.displayUr)} UR`, w * 0.5, h - 20 * s, Math.round(18 * s), 'center', 'bottom', 90);
  }

  // Bottom-right signature Modern card (870x150 scaled) + protruding #9532FF progressBar
  const cs = 0.58 * s;
  const cardW = 870 * cs;
  const cardH = 150 * cs;
  const cardX = w - 22 * s - cardW;
  const cardY = h - 32 * s - cardH;
  const pbH = 44 * cs;
  const pbY = cardY + cardH - 30 * cs;

  t.traceRoundedRect(ctx, cardX, pbY, cardW, pbH, 10 * cs);
  ctx.fillStyle = '#656565';
  ctx.fill();
  const prog = Math.max(0, Math.min(1, t.displaySongProg));
  if (prog > 0.005) {
    ctx.save();
    t.traceRoundedRect(ctx, cardX, pbY, cardW, pbH, 10 * cs);
    ctx.clip();
    t.traceRoundedRect(ctx, cardX, pbY, Math.max(10 * cs, cardW * prog), pbH, 10 * cs);
    ctx.fillStyle = purple;
    ctx.fill();
    ctx.restore();
  }

  t.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, 12 * cs);
  ctx.fillStyle = dark;
  ctx.fill();

  if (settings.showPpCounter !== false) {
    const ppText = String(Math.round(t.displayPp));
    const modPpPx = Math.round(64 * cs);
    ctx.font = `700 ${modPpPx}px "Poppins", "Onest", sans-serif`;
    const ppNumW = ctx.measureText('0'.repeat(ppText.length)).width;
    ctx.save();
    ctx.translate(cardX + 26 * cs + ppNumW * 0.5, cardY + 76 * cs);
    ctx.scale(1 + 0.055 * t.displayPpPulse, 1 + 0.055 * t.displayPpPulse);
    ctx.fillStyle = '#EDEDED';
    t.drawOdometerText(ctx, 'mod-pp', ppText, -ppNumW * 0.5, 22 * cs, modPpPx, 'left', 'alphabetic', 90);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = `700 ${Math.round(48 * cs)}px "Poppins", "Onest", sans-serif`;
    ctx.fillStyle = purple;
    ctx.fillText('pp', -ppNumW * 0.5 + ppNumW + 4 * cs, 22 * cs);
    ctx.restore();
  }

  if (settings.showHitCounters !== false) {
    const modHits = [
      { val: String(state.count100), color: '#74FF33', pulse: t.hitPulse100, key: 'mod-h100' },
      { val: String(state.count50), color: '#EFC92F', pulse: t.hitPulse50, key: 'mod-h50' },
      { val: String(state.countMiss), color: '#FF5252', pulse: t.hitPulseMiss, key: 'mod-h0' },
    ];
    const barW = 130 * cs;
    const barGap = 36 * cs;
    const hitsRight = cardX + cardW - 24 * cs;
    const modHitPx = Math.round(60 * cs);
    ctx.font = `700 ${modHitPx}px "Poppins", "Onest", sans-serif`;
    for (let i = 0; i < 3; i++) {
      const revIdx = 2 - i;
      const bx = hitsRight - (revIdx + 1) * barW - revIdx * barGap;
      const hp = modHits[i].pulse;
      ctx.save();
      ctx.translate(bx + barW * 0.5, cardY + 106 * cs);
      ctx.scale(1 + 0.18 * hp, 1 + 0.18 * hp);
      ctx.fillStyle = hp > 0.2 ? modHits[i].color : '#EDEDED';
      t.drawOdometerText(ctx, modHits[i].key, modHits[i].val, 0, 0, modHitPx, 'center', 'bottom', 105);
      ctx.restore();
      const bh = (11 + 4 * hp) * cs;
      t.traceRoundedRect(ctx, bx, cardY + 112 * cs - (bh - 11 * cs) * 0.5, barW, bh, bh * 0.5);
      ctx.fillStyle = modHits[i].color;
      ctx.fill();
    }
  }

  drawKeySquaresCustom(t, w - 20 * s, h * 0.48, 48 * s, 10 * s, s, {
    radius: 10 * s,
    idleBg: dark,
    activeBg: purple,
    idleBorder: 'rgba(149, 50, 255, 0.45)',
    activeBorder: '#EDEDED',
    idleText: '#EDEDED',
    activeText: '#FFFFFF',
    glowColor: 'rgba(149, 50, 255, 0.85)',
    font: '"Poppins", "Onest", sans-serif',
    keyPrefix: 'mod',
  });

  return { topRightY: 165 * s, bottomRightY: cardY - 12 * s };
}

// ============================================================================
// 10. Simplistic Full HUD (jassper0 violet gradient)
// ============================================================================
function drawSimplisticFullOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;
  const accent1 = 'rgb(88, 55, 236)';
  const accent2 = 'rgb(48, 29, 131)';

  // Top-left violet HP bar + score
  const hpW = 400 * s;
  const hpH = 12 * s;
  t.traceRoundedRect(ctx, 22 * s, 22 * s, hpW, hpH, 6 * s);
  ctx.fillStyle = '#313131';
  ctx.fill();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    const hg = ctx.createLinearGradient(22 * s, 0, 22 * s + hpW, 0);
    hg.addColorStop(0, accent2);
    hg.addColorStop(1, accent1);
    t.traceRoundedRect(ctx, 22 * s, 22 * s, hpW * hpPct, hpH, 6 * s);
    ctx.fillStyle = hg;
    ctx.fill();
  }
  ctx.fillStyle = '#FFFFFF';
  const scPx = Math.round(48 * s);
  ctx.font = `700 ${scPx}px Arial, Helvetica, sans-serif`;
  t.drawOdometerText(ctx, 'sim-score', padScore(state.score), w - 24 * s, 18 * s, scPx, 'right', 'top', 72);
  ctx.fillStyle = '#C9BAFF';
  const acPx = Math.round(28 * s);
  ctx.font = `700 ${acPx}px Arial, Helvetica, sans-serif`;
  t.drawOdometerText(ctx, 'sim-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 24 * s, 72 * s, acPx, 'right', 'top', 82);
  drawModsStrip(t, w - 24 * s, 110 * s, 46 * s, 12 * s, '#161616', accent1);

  // Bottom-left combo
  const cPx = Math.round(62 * s);
  ctx.save();
  ctx.translate(22 * s, h - 18 * s);
  ctx.scale(1 + 0.12 * t.comboPulse, 1 + 0.12 * t.comboPulse);
  ctx.fillStyle = t.comboBreakPulse > 0.15 ? '#FF0000' : '#FFFFFF';
  ctx.font = `700 ${cPx}px Arial, Helvetica, sans-serif`;
  t.drawOdometerText(ctx, 'sim-combo', `${state.combo}x`, 0, 0, cPx, 'left', 'bottom', 80);
  ctx.restore();

  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 54 * s, 320 * s, 8 * s, s, {
      c50: '#8A2BE2',
      c100: '#ADFF2F',
      c300: '#5837EC',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: true,
    });
  }
  if (settings.showUrCounter !== false) {
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(18 * s)}px Arial, Helvetica, sans-serif`;
    t.drawOdometerText(ctx, 'sim-ur', `${Math.round(t.displayUr)} UR`, w * 0.5, h - 20 * s, Math.round(18 * s), 'center', 'bottom', 90);
  }

  // Bottom-right signature Simplistic card (610x100 scaled)
  const cs = 0.78 * s;
  const totalW = 610 * cs;
  const boxW = 500 * cs;
  const boxH = 90 * cs;
  const originX = w - 22 * s - totalW;
  const originY = h - 22 * s - 100 * cs;
  const boxX = originX + 110 * cs;
  const boxY = originY + 5 * cs;

  const rkScale = 1 + 0.22 * t.rankPopAnim;
  ctx.save();
  ctx.translate(originX + 50 * cs, originY + 52 * cs);
  ctx.scale(rkScale, rkScale);
  ctx.font = `700 ${Math.round(75 * cs)}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = t.smoothRankColor;
  ctx.shadowColor = t.smoothRankColor;
  ctx.shadowBlur = 10 * cs;
  ctx.fillText(t.gradeText, 0, 0);
  ctx.restore();

  const lineY = boxY + 5 * cs;
  t.traceRoundedRect(ctx, boxX, lineY, boxW, boxH, 10 * cs);
  ctx.fillStyle = '#808080';
  ctx.fill();
  const prog = Math.max(0, Math.min(1, t.displaySongProg));
  if (prog > 0.002) {
    ctx.save();
    t.traceRoundedRect(ctx, boxX, lineY, boxW, boxH, 10 * cs);
    ctx.clip();
    const lg = ctx.createLinearGradient(boxX, lineY + boxH, boxX + boxW, lineY);
    lg.addColorStop(0, accent2);
    lg.addColorStop(1, accent1);
    ctx.fillStyle = lg;
    ctx.fillRect(boxX, lineY, boxW * prog, boxH);
    ctx.restore();
  }

  const boxG = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY);
  boxG.addColorStop(0, '#313131');
  boxG.addColorStop(1, '#161616');
  t.traceRoundedRect(ctx, boxX, boxY, boxW, boxH, 10 * cs);
  ctx.fillStyle = boxG;
  ctx.fill();

  if (t.simplisticFcPillAnim > 0.02) {
    const fcStr = `${Math.round(t.displayFcPp)}pp`;
    ctx.font = `400 ${Math.round(20 * cs)}px Arial, Helvetica, sans-serif`;
    const pillW = Math.ceil(ctx.measureText(fcStr).width + 20 * cs);
    const pillH = 25 * cs;
    const pillX = boxX + 70 * cs;
    const pillY = boxY - 15 * cs + (1 - t.simplisticFcPillAnim) * 14 * cs;
    ctx.save();
    ctx.globalAlpha = t.enterEase * t.simplisticFcPillAnim;
    const pg = ctx.createLinearGradient(pillX, pillY, pillX + pillW, pillY);
    pg.addColorStop(0, accent1);
    pg.addColorStop(1, accent2);
    t.traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 10 * cs);
    ctx.fillStyle = pg;
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    t.drawOdometerText(ctx, 'sim-fcpp', fcStr, pillX + pillW * 0.5, pillY + pillH * 0.53, Math.round(20 * cs), 'center', 'middle', 95);
    ctx.restore();
  }

  if (settings.showPpCounter !== false) {
    const ppStr = String(Math.round(t.displayPp));
    const ppFontPx = Math.round(44 * cs);
    ctx.font = `400 ${ppFontPx}px Arial, Helvetica, sans-serif`;
    const ppW = ctx.measureText('0'.repeat(ppStr.length)).width;
    ctx.font = `700 ${ppFontPx}px Arial, Helvetica, sans-serif`;
    const sufW = ctx.measureText('pp').width;
    const ppStartX = boxX + 20 * cs + (200 * cs - (ppW + sufW)) * 0.5;
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `400 ${ppFontPx}px Arial, Helvetica, sans-serif`;
    t.drawOdometerText(ctx, 'sim-pp', ppStr, ppStartX, boxY + boxH * 0.52, ppFontPx, 'left', 'middle', 90);
    ctx.fillStyle = accent1;
    ctx.font = `700 ${ppFontPx}px Arial, Helvetica, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('pp', ppStartX + ppW, boxY + boxH * 0.52);
  }

  if (settings.showHitCounters !== false) {
    const hits = [
      { val: String(state.count100), color: '#ADFF2F', pulse: t.hitPulse100, key: 'sim-h100' },
      { val: String(state.count50), color: '#8A2BE2', pulse: t.hitPulse50, key: 'sim-h50' },
      { val: String(state.countMiss), color: '#FF0000', pulse: t.hitPulseMiss, key: 'sim-h0' },
    ];
    const hitsX = boxX + 200 * cs;
    const hitsColW = (300 * cs) / 3;
    const simHitPx = Math.round(36 * cs);
    ctx.font = `400 ${simHitPx}px Arial, Helvetica, sans-serif`;
    for (let i = 0; i < 3; i++) {
      const cx = hitsX + hitsColW * (i + 0.5);
      const hp = hits[i].pulse;
      ctx.save();
      ctx.translate(cx, boxY + 38 * cs);
      ctx.scale(1 + 0.22 * hp, 1 + 0.22 * hp);
      ctx.fillStyle = hp > 0.2 ? hits[i].color : '#FFFFFF';
      t.drawOdometerText(ctx, hits[i].key, hits[i].val, 0, 0, simHitPx, 'center', 'middle', 105);
      ctx.restore();
      const bw = (10 + 18 * hp) * cs;
      t.traceRoundedRect(ctx, cx - bw * 0.5, boxY + 62 * cs, bw, 5 * cs, 2.5 * cs);
      ctx.fillStyle = hits[i].color;
      ctx.fill();
    }
  }

  drawKeySquaresCustom(t, w - 20 * s, h * 0.48, 48 * s, 10 * s, s, {
    radius: 10 * s,
    idleBg: '#161616',
    activeBg: accent1,
    idleBorder: 'rgba(88, 55, 236, 0.55)',
    activeBorder: '#FFFFFF',
    idleText: '#FFFFFF',
    activeText: '#FFFFFF',
    glowColor: accent1,
    font: 'Arial, Helvetica, sans-serif',
    keyPrefix: 'sim',
  });

  return { topRightY: 165 * s, bottomRightY: originY - 12 * s };
}

// ============================================================================
// 11. DarkAndWhite Full HUD (cyperdark monochrome black & white Roboto)
// ============================================================================
function drawDarkAndWhiteFullOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;

  // Top-left black capsule HP bar
  const hpW = 360 * s;
  const hpH = 26 * s;
  t.traceRoundedRect(ctx, 20 * s, 20 * s, hpW, hpH, 6 * s);
  ctx.fillStyle = '#000000';
  ctx.fill();
  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    t.traceRoundedRect(ctx, 26 * s, 26 * s, (hpW - 12 * s) * hpPct, hpH - 12 * s, 3 * s);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
  }

  // Top-right crisp black score + white acc badge
  const scW = 280 * s;
  t.traceRoundedRect(ctx, w - 20 * s - scW, 20 * s, scW, 86 * s, 8 * s);
  ctx.fillStyle = '#000000';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  const dwScPx = Math.round(38 * s);
  ctx.font = `700 ${dwScPx}px "Roboto", sans-serif`;
  t.drawOdometerText(ctx, 'dw-score', padScore(state.score), w - 34 * s, 26 * s, dwScPx, 'right', 'top', 72);

  t.traceRoundedRect(ctx, w - 20 * s - 134 * s, 68 * s, 122 * s, 30 * s, 6 * s);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.fillStyle = '#000000';
  const dwAcPx = Math.round(21 * s);
  ctx.font = `700 ${dwAcPx}px "Roboto", sans-serif`;
  t.drawOdometerText(ctx, 'dw-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 81 * s, 83 * s, dwAcPx, 'center', 'middle', 82);
  drawModsStrip(t, w - 20 * s, 116 * s, 44 * s, 10 * s, '#000000', '#FFFFFF');

  // Bottom-left black combo pill
  t.traceRoundedRect(ctx, 20 * s, h - 78 * s, 160 * s, 58 * s, 8 * s);
  ctx.fillStyle = '#000000';
  ctx.fill();
  ctx.save();
  ctx.translate(100 * s, h - 49 * s);
  ctx.scale(1 + 0.12 * t.comboPulse, 1 + 0.12 * t.comboPulse);
  ctx.fillStyle = '#FFFFFF';
  const cPx = Math.round(38 * s);
  ctx.font = `700 ${cPx}px "Roboto", sans-serif`;
  t.drawOdometerText(ctx, 'dw-combo', `${state.combo}x`, 0, 1 * s, cPx, 'center', 'middle', 80);
  ctx.restore();

  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 54 * s, 300 * s, 7 * s, s, {
      c50: '#666666',
      c100: '#B8B8B8',
      c300: '#FFFFFF',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: true,
    });
  }
  if (settings.showUrCounter !== false) {
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(16 * s)}px "Roboto", sans-serif`;
    t.drawOdometerText(ctx, 'dw-ur', `${Math.round(t.displayUr)} UR`, w * 0.5, h - 22 * s, Math.round(16 * s), 'center', 'bottom', 90);
  }

  // Bottom-right signature DarkAndWhite card (780x104 scaled)
  const cs = 0.64 * s;
  const mainW = 780 * cs;
  const mainH = 104 * cs;
  const mainX = w - 20 * s - mainW;
  const mainY = h - 20 * s - mainH;

  t.traceRoundedRect(ctx, mainX, mainY, mainW, mainH, 6 * cs);
  ctx.fillStyle = '#000000';
  ctx.fill();

  const lx = mainX + 15 * cs;
  const ly = mainY + 5 * cs;
  const lw = mainW - 30 * cs;
  const lh = Math.max(2, 4 * cs);
  t.traceRoundedRect(ctx, lx, ly, lw, lh, 100 * cs);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
  ctx.fill();
  const prog = Math.max(0, Math.min(1, t.displaySongProg));
  if (prog > 0.002) {
    t.traceRoundedRect(ctx, lx, ly, lw * prog, lh, 100 * cs);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
  }

  if (settings.showPpCounter !== false) {
    const dwPpPx = Math.round(50 * cs);
    ctx.font = `500 ${dwPpPx}px "Roboto", sans-serif`;
    ctx.fillStyle = '#FFFFFF';
    t.drawOdometerText(ctx, 'dw-pp', `${Math.round(t.displayPp)}PP`, mainX + 130 * cs, mainY + mainH * 0.54, dwPpPx, 'center', 'middle', 90);
  }

  if (settings.showHitCounters !== false) {
    const hx = mainX + 260 * cs;
    const hy = mainY + 20 * cs;
    const hw = 480 * cs;
    const hh = 60 * cs;
    ctx.fillStyle = '#CCCCCC';
    t.traceRoundedRect(ctx, hx, hy + 6 * cs, hw, hh, 10 * cs);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    t.traceRoundedRect(ctx, hx, hy, hw, hh, 10 * cs);
    ctx.fill();

    const dwItems = [
      { val: String(state.count100), suf: 'x100', pulse: t.hitPulse100, key: 'dw-h100' },
      { val: String(state.count50), suf: 'x50', pulse: t.hitPulse50, key: 'dw-h50' },
      { val: String(state.countMiss), suf: 'x0', pulse: t.hitPulseMiss, key: 'dw-h0' },
    ];
    const slotW = hw / 3;
    const dwValPx = Math.round(45 * cs);
    const dwSufPx = Math.round(30 * cs);
    for (let i = 0; i < 3; i++) {
      ctx.font = `500 ${dwValPx}px "Roboto", sans-serif`;
      const vw = ctx.measureText('0'.repeat(dwItems[i].val.length)).width;
      ctx.font = `500 ${dwSufPx}px "Roboto", sans-serif`;
      const sw = ctx.measureText(dwItems[i].suf).width;
      const slotCx = hx + i * slotW + slotW * 0.5;
      const baseY = hy + hh * 0.78;
      const hp = dwItems[i].pulse;
      ctx.save();
      ctx.translate(slotCx, baseY - 12 * cs);
      ctx.scale(1 + 0.16 * hp, 1 + 0.16 * hp);
      const ox = -(vw + sw) * 0.5;
      ctx.font = `500 ${dwValPx}px "Roboto", sans-serif`;
      ctx.fillStyle = '#000000';
      t.drawOdometerText(ctx, dwItems[i].key, dwItems[i].val, ox, 12 * cs, dwValPx, 'left', 'alphabetic', 105);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.font = `500 ${dwSufPx}px "Roboto", sans-serif`;
      ctx.fillStyle = `rgba(0, 0, 0, ${(0.5 + 0.3 * hp).toFixed(3)})`;
      ctx.fillText(dwItems[i].suf, ox + vw, 12 * cs);
      ctx.restore();
    }
  }

  drawKeySquaresCustom(t, w - 20 * s, h * 0.48, 48 * s, 10 * s, s, {
    radius: 6 * s,
    idleBg: '#000000',
    activeBg: '#FFFFFF',
    idleBorder: '#FFFFFF',
    activeBorder: '#FFFFFF',
    idleText: '#FFFFFF',
    activeText: '#000000',
    glowColor: 'rgba(255, 255, 255, 0.7)',
    font: '"Roboto", sans-serif',
    keyPrefix: 'dw',
  });

  return { topRightY: 165 * s, bottomRightY: mainY - 12 * s };
}

// ============================================================================
// 12. osuLike Overlay by Dartandr (1920x1080 clean outlined stream HUD)
// ============================================================================
function drawOsuLikeOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state, settings } = t;

  // Classic osu! glossy scorebar top-left (645px at 1080p)
  const barW = 580 * s;
  const barH = 18 * s;
  const barX = 16 * s;
  const barY = 16 * s;
  ctx.save();
  t.traceRoundedRect(ctx, barX, barY, barW, barH, barH * 0.5);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
  ctx.fill();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = Math.max(1.5, 2 * s);
  ctx.stroke();

  const hpPct = Math.max(0, Math.min(1, t.displayHp));
  if (hpPct > 0.005) {
    const fillW = Math.max(barH, (barW - 6 * s) * hpPct);
    const hg = ctx.createLinearGradient(barX, barY, barX + fillW, barY);
    hg.addColorStop(0, '#5AD2F4');
    hg.addColorStop(1, '#FFFFFF');
    t.traceRoundedRect(ctx, barX + 3 * s, barY + 3 * s, fillW, barH - 6 * s, (barH - 6 * s) * 0.5);
    ctx.fillStyle = hg;
    ctx.fill();
  }

  // Huge white score & acc top-right with crisp black 2px shadow outline
  const drawOutlinedOdo = (key: string, txt: string, x: number, y: number, px: number, align: 'left' | 'right' | 'center', base: 'top' | 'bottom') => {
    ctx.save();
    ctx.font = `700 ${px}px "Roboto", "Onest", sans-serif`;
    ctx.shadowColor = '#000000';
    ctx.shadowBlur = 2 * s;
    ctx.lineWidth = Math.max(2, 4 * s);
    ctx.strokeStyle = '#000000';
    ctx.fillStyle = '#FFFFFF';
    // Crisp dark halo + rolling odometer
    for (const [dx, dy] of [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]]) {
      ctx.fillStyle = 'rgba(0,0,0,0.85)';
      ctx.textAlign = align;
      ctx.textBaseline = base;
      ctx.fillText(txt, x + dx * s, y + dy * s);
    }
    ctx.fillStyle = '#FFFFFF';
    t.drawOdometerText(ctx, key, txt, x, y, px, align, base, 76);
    ctx.restore();
  };

  drawOutlinedOdo('ol-score', padScore(state.score), w - 16 * s, 8 * s, Math.round(74 * s), 'right', 'top');
  drawOutlinedOdo('ol-acc', `${(Math.max(0, Math.min(1, t.displayAcc)) * 100).toFixed(2)}%`, w - 16 * s, 88 * s, Math.round(46 * s), 'right', 'top');
  drawModsStrip(t, w - 16 * s, 142 * s, 54 * s, 14 * s);

  const cScale = 1 + 0.12 * t.comboPulse;
  ctx.save();
  ctx.translate(18 * s, h - 14 * s);
  ctx.scale(cScale, cScale);
  drawOutlinedOdo('ol-combo', `${state.combo}x`, 0, 0, Math.round(78 * s), 'left', 'bottom');
  ctx.restore();

  if (settings.showHitErrorBar) {
    drawThemedUrBar(t, w * 0.5, h - 24 * s, 320 * s, 8 * s, s, {
      c50: '#DAAD46',
      c100: '#57E313',
      c300: '#32BCE9',
      tickCenter: '#FFFFFF',
      pointer: '#FFFFFF',
      rounded: false,
    });
  }
  ctx.restore();

  return { topRightY: 165 * s, bottomRightY: h - 30 * s };
}
