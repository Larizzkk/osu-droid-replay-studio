import type { OrdRenderContext } from './ordHudRenderers';
import {
  drawLeaderboardAvatar,
  getHudLeaderboardTracker,
} from './leaderboardAnim';

const DR_PINK = '#c26a6e';
const DR_PANEL = '#1c1c1c';
const DR_PANEL_DARK = '#4a2628';
const DR_STAR_ARMS = '#d9b8bc';
const DR_STAR_PANELS = '#e8ff9a';
const DR_GOLD_STAR = '#f5c451';

const CPOL_GRADE_COLORS: Record<string, string> = {
  X: '#f0b45b',
  XH: '#c7d0e0',
  SS: '#f0b45b',
  SSH: '#c7d0e0',
  S: '#f0b45b',
  SH: '#c7d0e0',
  A: '#6ce5b1',
  B: '#69aefc',
  C: '#b48cff',
  D: '#ff7b93',
};

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function spaceNum(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ' ');
}

function drawFivePointStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  color: string,
): void {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = -Math.PI * 0.5 + (i * Math.PI) / 5;
    const px = cx + Math.cos(angle) * r;
    const py = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawRoundedQuad(
  ctx: CanvasRenderingContext2D,
  pts: Array<[number, number]>,
  radius: number,
): void {
  const n = pts.length;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const v1x = prev[0] - curr[0];
    const v1y = prev[1] - curr[1];
    const l1 = Math.hypot(v1x, v1y) || 1;
    const v2x = next[0] - curr[0];
    const v2y = next[1] - curr[1];
    const l2 = Math.hypot(v2x, v2y) || 1;
    const r = Math.min(radius, l1 * 0.45, l2 * 0.45);
    const p1x = curr[0] + (v1x / l1) * r;
    const p1y = curr[1] + (v1y / l1) * r;
    const p2x = curr[0] + (v2x / l2) * r;
    const p2y = curr[1] + (v2y / l2) * r;
    if (i === 0) ctx.moveTo(p1x, p1y);
    else ctx.lineTo(p1x, p1y);
    ctx.quadraticCurveTo(curr[0], curr[1], p2x, p2y);
  }
  ctx.closePath();
}

function drawAvatarSquare(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  playerName: string,
  x: number,
  y: number,
  size: number,
  missShake: number,
  traceRoundedRect: OrdRenderContext['traceRoundedRect'],
): void {
  ctx.save();
  const shakeX = missShake > 0.05 ? Math.sin(missShake * 38) * 3.5 * missShake : 0;
  ctx.translate(x + shakeX, y);
  traceRoundedRect(ctx, 0, 0, size, size, 8);
  ctx.clip();
  if (img && img.naturalWidth > 0) {
    ctx.drawImage(img, 0, 0, size, size);
  } else {
    ctx.fillStyle = '#26262e';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = DR_PINK;
    ctx.font = `700 ${Math.round(size * 0.48)}px "Nunito", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((playerName[0] || 'P').toUpperCase(), size * 0.5, size * 0.52);
  }
  if (missShake > 0.05) {
    ctx.fillStyle = `rgba(255, 80, 95, ${(missShake * 0.42).toFixed(3)})`;
    ctx.fillRect(0, 0, size, size);
  }
  ctx.restore();
  ctx.save();
  traceRoundedRect(ctx, x + shakeX, y, size, size, 8);
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function drawSourceWatermark(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.font = '600 10px "JetBrains Mono", monospace';
  ctx.fillStyle = 'rgba(255,255,255,0.42)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText('HUD: Shenac10/Droid-Render (1:1)', 12, 712);
  ctx.restore();
}

function drawCpolGraph(c: OrdRenderContext): void {
  const { ctx, map, displaySongProg, recentHits, state } = c;
  const pts = map.strainPoints;
  if (!pts || pts.length < 2) return;

  // Exact Droid-Render VideoOverlay.ts Graph coordinates: X=10, W=199, BASE=242, H=100
  const X = 10;
  const W = 199;
  const BASE = 242;
  const H = 100;
  const prog = clamp01(displaySongProg);

  let maxVal = 0.01;
  for (let i = 0; i < pts.length; i++) {
    const v = Number.isFinite(pts[i]) ? pts[i] : 0;
    if (v > maxVal) maxVal = v;
  }

  // Derive smooth speed, aim, and reading visual layers directly from strainPoints
  const n = pts.length;
  const speedArr: number[] = new Array(n);
  const aimArr: number[] = new Array(n);
  const readArr: number[] = new Array(n);
  let ema = 0;
  for (let i = 0; i < n; i++) {
    const raw = clamp01((Number.isFinite(pts[i]) ? pts[i] : 0) / maxVal);
    ema = ema * 0.72 + raw * 0.28;
    const prev = i > 0 ? clamp01((Number.isFinite(pts[i - 1]) ? pts[i - 1] : 0) / maxVal) : raw;
    const spike = Math.abs(raw - prev);
    speedArr[i] = clamp01(ema * 0.92);
    aimArr[i] = clamp01(raw * 0.85 + spike * 0.25);
    readArr[i] = clamp01((raw * 0.48 + ema * 0.2) * (raw > 0.55 ? 0.78 : 0.42));
  }

  const drawArea = (vals: number[], fillCol: string, fillAlpha: number, strokeCol?: string) => {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(X, BASE);
    for (let i = 0; i < vals.length; i++) {
      const px = X + (i / (vals.length - 1)) * W;
      const py = BASE - vals[i] * H;
      ctx.lineTo(px, py);
    }
    ctx.lineTo(X + W, BASE);
    ctx.closePath();
    ctx.globalAlpha = fillAlpha;
    ctx.fillStyle = fillCol;
    ctx.fill();

    if (strokeCol) {
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      for (let i = 0; i < vals.length; i++) {
        const px = X + (i / (vals.length - 1)) * W;
        const py = BASE - vals[i] * H;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  };

  drawArea(speedArr, '#ffffff', 0.95);
  drawArea(aimArr, '#a8e08a', 0.45, '#6fd24a');
  drawArea(readArr, '#e0645a', 0.5, '#e03030');

  // Unplayed darken overlay
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fillRect(X + W * prog, BASE - H - 2, W * (1 - prog), H + 2);

  // Legend pills: x=[12,70,138], y=250, w=15, h=8, r=3
  const legend: Array<[number, number, string, string]> = [
    [12, 32, '#a8e08a', 'aim'],
    [70, 90, '#ffffff', 'speed'],
    [138, 158, '#ff1010', 'reading'],
  ];
  ctx.save();
  ctx.font = '700 12px "Nunito", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const [px, tx, col, label] of legend) {
    c.traceRoundedRect(ctx, px, 250, 15, 8, 3);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, tx, 254);
  }
  ctx.restore();

  // Hit marks strip: y=266, h=21
  ctx.fillStyle = 'rgba(255,255,255,0.07)';
  ctx.fillRect(X, 266, W, 21);
  const span = Math.max(1, c.lastObjEndTime - c.firstObjTime);
  for (let i = 0; i < recentHits.length; i++) {
    const ev = recentHits[i];
    if (ev.time > state.time) continue;
    const row = ev.judgement === 100 ? 0 : ev.judgement === 0 ? 1 : ev.judgement === 50 ? 2 : -1;
    if (row < 0) continue;
    const mx = X + W * clamp01((ev.time - c.firstObjTime) / span);
    ctx.fillStyle = row === 0 ? '#3fe060' : row === 1 ? '#ff5050' : '#ffffff';
    ctx.fillRect(mx, 266 + row * 7, 1.5, 7);
  }
}

function drawCpolPresses(c: OrdRenderContext): void {
  const { ctx, state, k1Segments, k2Segments, k1PressAnim, k2PressAnim, traceRoundedRect } = c;
  // Exact Droid-Render Presses coordinates: y = 262 + id * 33, h = 26, right = 1239, width = 184
  const lanes = [
    { id: 0, label: 'k1', count: state.k1Count, held: k1PressAnim > 0.35, segs: k1Segments },
    { id: 1, label: 'k2', count: state.k2Count, held: k2PressAnim > 0.35, segs: k2Segments },
  ];
  const right = 1239;
  const width = 184;
  const windowMs = 920; // ~230 slots * 4ms

  for (const lane of lanes) {
    const y = 262 + lane.id * 33;
    const h = 26;

    // Scrolling press segments
    ctx.save();
    for (let i = 0; i < lane.segs.length; i++) {
      const seg = lane.segs[i];
      const endT = seg.end ?? state.time;
      const ageStart = state.time - seg.start;
      const ageEnd = state.time - endT;
      if (ageEnd > windowMs || ageStart < 0) continue;
      const x1 = right - (Math.min(windowMs, ageStart) / windowMs) * width;
      const x2 = right - (Math.max(0, ageEnd) / windowMs) * width;
      const bw = Math.max(2.5, x2 - x1);
      const frac = 1 - Math.max(0, ageEnd) / windowMs;
      traceRoundedRect(ctx, x1, y, bw, h, Math.min(3, bw * 0.5));
      ctx.fillStyle = `rgba(194, 106, 110, ${(0.14 + 0.48 * frac).toFixed(3)})`;
      ctx.fill();
    }
    ctx.restore();

    // Right edge held indicator bar at x=1242, w=5
    ctx.fillStyle = lane.held ? '#f4c8ca' : 'rgba(194, 106, 110, 0.8)';
    ctx.fillRect(1242, y, 5, h);

    // Live BPM estimate for lane from recent segments
    let recentPresses = 0;
    for (let i = lane.segs.length - 1; i >= 0; i--) {
      if (state.time - lane.segs[i].start <= 1000) recentPresses++;
      else break;
    }
    const tapBpm = Math.round(recentPresses * 60);

    ctx.save();
    ctx.font = '700 13px "Nunito", sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.fillText(tapBpm > 0 ? `${tapBpm}bpm` : '0bpm', 1228, y + h * 0.5);

    ctx.textAlign = 'center';
    ctx.font = '700 13px "Nunito", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(lane.count), 1263, y + 8);

    ctx.font = '500 11px "Nunito", sans-serif';
    ctx.fillStyle = '#bbbbbb';
    ctx.fillText(lane.label, 1263, y + 20);
    ctx.restore();
  }
}

function drawCpolLeaderboard(c: OrdRenderContext): void {
  const { ctx, leaderboardOpponents, playerName, state, displayAcc, displayScore, displayPp, gradeText, traceRoundedRect, frameDt, didSeek } = c;
  if (leaderboardOpponents.length === 0) return;

  const startY = 356;
  const pitch = 46;
  const left = 1018;
  const rowW = 248;
  const tracker = getHudLeaderboardTracker('dr-cpol');
  const { rows } = tracker.update(
    `dr-cpol:${leaderboardOpponents.length}`,
    leaderboardOpponents,
    {
      name: playerName,
      score: Math.round(displayScore),
      combo: Math.round(state.combo),
      avatarUrl: c.playerAvatarUrl,
    },
    5,
    pitch,
    state.time,
    frameDt,
    didSeek,
  );

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const drawH = 42 * r.scale;
    const drawW = rowW * r.scale;
    const y = startY + r.y;
    const rx = left - (drawW - rowW);

    ctx.save();
    ctx.globalAlpha = r.alpha;
    traceRoundedRect(ctx, rx, y - drawH * 0.5, drawW, drawH, 8);
    if (r.isSelf) {
      ctx.fillStyle = 'rgba(38, 38, 38, 0.88)';
      ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(20, 20, 24, 0.48)';
      ctx.fill();
    }
    if (r.climbFlash > 0.03 || r.dropFlash > 0.03) {
      const up = r.climbFlash >= r.dropFlash;
      const g = Math.max(r.climbFlash, r.dropFlash);
      traceRoundedRect(ctx, rx, y - drawH * 0.5, drawW, drawH, 8);
      ctx.fillStyle = up
        ? `rgba(74, 222, 128, ${(g * 0.28).toFixed(3)})`
        : `rgba(248, 113, 113, ${(g * 0.28).toFixed(3)})`;
      ctx.fill();
    }
    if (r.isSelf || r.climbFlash > 0.05 || r.dropFlash > 0.05) {
      traceRoundedRect(ctx, rx + 5, y - 11, 3.5, 22, 2);
      ctx.fillStyle =
        r.climbFlash > 0.1 ? '#4ADE80' : r.dropFlash > 0.1 ? '#F87171' : '#ffffff';
      ctx.fill();
    }

    // Player avatar
    drawLeaderboardAvatar(
      ctx,
      r.avatarUrl,
      r.isSelf ? c.playerAvatarImg : null,
      r.name,
      rx + 12,
      y - 13,
      26,
      5,
      r.isSelf ? '#F4A9C4' : '#94A3B8',
      traceRoundedRect,
      c.onAssetReady,
    );

    ctx.font = '700 12px "Nunito", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    c.drawTruncatedText(ctx, r.name, rx + 44, y - 7, 112);

    ctx.font = '500 10px "Nunito", sans-serif';
    ctx.fillStyle = '#c8c8c8';
    ctx.fillText(`#${r.rank} · ${r.combo}x`, rx + 44, y + 8);

    ctx.textAlign = 'right';
    ctx.font = '700 12px "Nunito", sans-serif';
    ctx.fillStyle = r.climbFlash > 0.1 ? '#4ADE80' : r.dropFlash > 0.1 ? '#F87171' : '#ffffff';
    ctx.fillText(spaceNum(r.score), rx + drawW - 10, y - 7);

    if (r.isSelf) {
      ctx.font = '500 10px "Nunito", sans-serif';
      ctx.fillStyle = CPOL_GRADE_COLORS[gradeText] ?? '#ffffff';
      ctx.fillText(`${(displayAcc * 100).toFixed(2)}% · ${Math.round(displayPp)}pp`, rx + drawW - 10, y + 8);
    }
    ctx.restore();
  }
}

function drawCpolBottomBar(c: OrdRenderContext): void {
  const { ctx, state, displayPp, displayFcPp, displayUr, displayErrorAvgFrac, diff, recentHits, traceRoundedRect } = c;

  // Combo pill: right-aligned at x=497, y=680, h=32, r=7, PINK alpha 0.55
  const broke = state.maxCombo > state.combo && state.combo < state.maxCombo;
  const comboStr = broke ? `${Math.round(state.combo)} / ${Math.round(state.maxCombo)}x` : `${Math.round(state.combo)}x`;
  ctx.save();
  ctx.font = '700 18px "Nunito", sans-serif';
  const comboW = ctx.measureText(comboStr).width;
  const comboPop = 1 + c.comboPulse * 0.09;
  traceRoundedRect(ctx, 497 - comboW - 16, 675, comboW + 30, 32, 7);
  ctx.fillStyle = 'rgba(194, 106, 110, 0.55)';
  ctx.fill();
  ctx.translate(497, 691);
  ctx.scale(comboPop, comboPop);
  ctx.fillStyle = c.comboBreakPulse > 0.15 ? '#ffb0b6' : '#ffffff';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(comboStr, 0, 0);
  ctx.restore();

  // PP pill: left-aligned at x=787, y=680, h=32, r=7, PINK alpha 0.55
  const ppStr =
    displayFcPp > 1
      ? `${spaceNum(displayPp)} / ${Math.round(displayFcPp)}pp`
      : `${spaceNum(displayPp)}pp`;
  ctx.save();
  ctx.font = '700 18px "Nunito", sans-serif';
  const ppW = ctx.measureText(ppStr).width;
  const ppPop = 1 + c.displayPpPulse * 0.07;
  traceRoundedRect(ctx, 773, 675, ppW + 30, 32, 7);
  ctx.fillStyle = 'rgba(194, 106, 110, 0.55)';
  ctx.fill();
  ctx.translate(787, 691);
  ctx.scale(ppPop, ppPop);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(ppStr, 0, 0);
  ctx.restore();

  // ResultCounts: exact x = [549, 596, 640, 687, 733], title y=657, value y=669
  const cols: Array<{ title: string; value: number; x: number; color: string; always?: boolean }> = [
    { title: 'SB', value: 0, x: 549, color: '#d8d8e0' },
    { title: 'Miss', value: state.countMiss, x: 596, color: '#ff6b7d' },
    { title: 'UR', value: Math.round(displayUr), x: 640, color: '#ffffff', always: true },
    { title: 'Ok', value: state.count100, x: 687, color: '#7be08a' },
    { title: 'Meh', value: state.count50, x: 733, color: '#f0c878' },
  ];
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const col of cols) {
    if (!col.always && col.value <= 0) continue;
    ctx.font = '700 11px "Nunito", sans-serif';
    ctx.fillStyle = col.color;
    ctx.fillText(col.title, col.x, 656);
    ctx.font = '700 19px "Nunito", sans-serif';
    ctx.fillText(String(col.value), col.x, 673);
  }
  ctx.restore();

  // Compact Hit Error bar centered at x=640, y=696
  const barW = 220;
  const barX = 640 - barW * 0.5;
  const barY = 696;
  const win50 = Math.max(1, diff.hitWindow50 || 140);
  const win100 = Math.max(1, diff.hitWindow100 || 90);
  const win300 = Math.max(1, diff.hitWindow300 || 50);

  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(barX, barY, barW, 6);
  ctx.fillStyle = '#e5a93c';
  ctx.fillRect(barX, barY + 1, barW, 4);
  const w100 = barW * Math.min(1, win100 / win50);
  ctx.fillStyle = '#5cd66c';
  ctx.fillRect(640 - w100 * 0.5, barY + 1, w100, 4);
  const w300 = barW * Math.min(1, win300 / win50);
  ctx.fillStyle = '#32bcee';
  ctx.fillRect(640 - w300 * 0.5, barY + 1, w300, 4);

  for (let i = Math.max(0, recentHits.length - 36); i < recentHits.length; i++) {
    const ev = recentHits[i];
    const age = (state.time - ev.time) / 3000;
    if (age < 0 || age > 1) continue;
    const mx = 640 + Math.max(-1, Math.min(1, ev.offset / win50)) * (barW * 0.5);
    ctx.fillStyle = `rgba(255,255,255,${((1 - age) * 0.72).toFixed(3)})`;
    ctx.fillRect(mx - 1, barY - 4, 2, 14);
  }
  const avgX = 640 + Math.max(-1, Math.min(1, displayErrorAvgFrac)) * (barW * 0.5);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(avgX - 4, barY - 6);
  ctx.lineTo(avgX + 4, barY - 6);
  ctx.lineTo(avgX, barY - 1);
  ctx.closePath();
  ctx.fill();
}

function drawCpolHud(c: OrdRenderContext, style: 'arms' | 'panels'): void {
  const { ctx, displayHp, displaySr, displayBpm, displayScore, displayAcc, gradeRaw, gradeText, playerName } = c;
  const hp = clamp01(displayHp);

  ctx.save();
  if (style === 'arms') {
    // Curved HP arms from VideoOverlay.ts HealthArms ('arms')
    const drawArm = (dir: 1 | -1, to: number, width: number, color: string) => {
      const end = 32 + 292 * to;
      const dists = [32, 54, 58, 63, 67, 71, 76, 80, 84, 89, 93, 97, 102, 106].filter((d) => d < end);
      dists.push(end);
      ctx.beginPath();
      for (let i = 0; i < dists.length; i++) {
        const d = dists[i];
        const px = 640 + dir * d;
        const py = 45 - 13 * (1 - Math.cos(Math.PI * clamp01((d - 54) / 52)));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
    };
    drawArm(1, 1, 8, DR_PANEL_DARK);
    drawArm(-1, 1, 8, DR_PANEL_DARK);
    if (hp > 0) {
      drawArm(1, hp, 5, DR_PINK);
      drawArm(-1, hp, 5, DR_PINK);
    }

    // Center avatar 50x50 at (615, 10)
    drawAvatarSquare(ctx, c.playerAvatarImg ?? c.bgImage, playerName, 615, 10, 50, c.hitPulseMiss, c.traceRoundedRect);
    ctx.font = '700 17px "Nunito", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    c.drawTruncatedText(ctx, playerName, 640, 82, 190);

    // Stars at (333, 42)
    drawFivePointStar(ctx, 333, 42, 8, 3.84, DR_STAR_ARMS);
    ctx.textAlign = 'left';
    ctx.font = '700 17px "Nunito", sans-serif';
    ctx.fillText(displaySr.toFixed(1), 346, 42);

    // BPM centered at (494, 42)
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(displayBpm)}bpm`, 494, 42);

    // Score centered at (817, 42)
    c.drawOdometerText(ctx, 'dr-score', spaceNum(displayScore), 817, 42, 17, 'center', 'middle', 65);

    // Accuracy right-aligned at (941, 42) + grade at (947, 42)
    ctx.textAlign = 'right';
    ctx.fillText(`${(displayAcc * 100).toFixed(2)}%`, 941, 42);
    ctx.textAlign = 'left';
    ctx.font = `700 ${Math.round(18 + c.rankPopAnim * 4)}px "Nunito", sans-serif`;
    ctx.fillStyle = CPOL_GRADE_COLORS[gradeRaw] ?? CPOL_GRADE_COLORS[gradeText] ?? '#7be08a';
    ctx.fillText(gradeText, 947, 42);
  } else {
    // Slanted HP panels from VideoOverlay.ts HealthArms ('panels')
    const wings: Array<[number, number, number, number]> = [
      [581, 567, 353, 367],
      [699, 715, 927, 913],
    ];
    for (const [it, ib, ot, ob] of wings) {
      drawRoundedQuad(
        ctx,
        [
          [it, 16],
          [ot, 16],
          [ob, 61],
          [ib, 61],
        ],
        14,
      );
      ctx.fillStyle = `rgba(28, 28, 28, ${hp < 1 ? '0.35' : '0.85'})`;
      ctx.fill();
      if (hp > 0 && hp < 1) {
        drawRoundedQuad(
          ctx,
          [
            [it, 16],
            [it + (ot - it) * hp, 16],
            [ib + (ob - ib) * hp, 61],
            [ib, 61],
          ],
          Math.min(14, 100 * hp),
        );
        ctx.fillStyle = 'rgba(28, 28, 28, 0.85)';
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(194, 106, 110, 0.5)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // Center avatar 58x58 at (611, 11)
    drawAvatarSquare(ctx, c.playerAvatarImg ?? c.bgImage, playerName, 611, 11, 58, c.hitPulseMiss, c.traceRoundedRect);
    ctx.font = '700 17px "Nunito", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    c.drawTruncatedText(ctx, playerName, 640, 81, 190);

    // Stars at (374, 38)
    drawFivePointStar(ctx, 374, 38, 8, 3.84, DR_STAR_PANELS);
    ctx.textAlign = 'left';
    ctx.font = '700 17px "Nunito", sans-serif';
    ctx.fillText(displaySr.toFixed(1), 388, 38);

    // Metronome icon & BPM at (506..527, 38)
    ctx.beginPath();
    ctx.moveTo(506, 46);
    ctx.lineTo(511, 30);
    ctx.lineTo(517, 30);
    ctx.lineTo(521, 46);
    ctx.closePath();
    ctx.strokeStyle = DR_STAR_PANELS;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(513, 41);
    ctx.lineTo(522, 30);
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(Math.round(displayBpm)), 527, 38);

    // Score comma-formatted left at (730, 38)
    const commaScore = Math.round(displayScore).toLocaleString('en-US');
    c.drawOdometerText(ctx, 'dr-panel-score', commaScore, 730, 38, 15, 'left', 'middle', 65);

    // Accuracy right at (885, 38) + Grade at (895, 38)
    ctx.font = '700 15px "Nunito", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(`${(displayAcc * 100).toFixed(2)}%`, 885, 38);
    ctx.textAlign = 'left';
    ctx.font = `700 ${Math.round(22 + c.rankPopAnim * 4)}px "Nunito", sans-serif`;
    ctx.fillStyle = CPOL_GRADE_COLORS[gradeRaw] ?? CPOL_GRADE_COLORS[gradeText] ?? '#7be08a';
    ctx.fillText(gradeText, 895, 38);
  }
  ctx.restore();

  drawCpolGraph(c);
  drawCpolPresses(c);
  drawCpolLeaderboard(c);
  drawCpolBottomBar(c);

  // Subtle EndBar difficulty strip right after the last hit object
  if (c.state.time >= c.lastObjEndTime - 300) {
    const enter = clamp01((c.state.time - (c.lastObjEndTime - 300)) / 420);
    const barY = -62 * (1 - Math.pow(1 - enter, 3));
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.52)';
    ctx.fillRect(0, barY, 1280, 62);
    const stats: Array<[string, number, string, number]> = [
      ['CS', c.diff.cs, '#d95a5f', 340],
      ['AR', c.diff.ar, '#7fc75a', 458],
      ['OD', c.diff.od, '#a15fd6', 722],
      ['HP', c.diff.hp, '#5f72d6', 840],
    ];
    for (const [name, val, col, sx] of stats) {
      c.traceRoundedRect(ctx, sx, barY + 8, 100, 5, 2.5);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fill();
      c.traceRoundedRect(ctx, sx, barY + 8, 100 * clamp01(val / 11), 5, 2.5);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.font = '700 13px "Nunito", sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${name}:`, sx, barY + 26);
      ctx.textAlign = 'right';
      ctx.fillText(val.toFixed(2), sx + 100, barY + 26);
    }
    drawFivePointStar(ctx, 640, barY + 15, 12, 5.76, DR_GOLD_STAR);
    ctx.font = '700 24px "Nunito", sans-serif';
    ctx.fillStyle = DR_GOLD_STAR;
    ctx.textAlign = 'center';
    ctx.fillText(displaySr.toFixed(2), 640, barY + 42);
    ctx.restore();
  }

  drawSourceWatermark(ctx);
}

function drawExtraHud(c: OrdRenderContext): void {
  const { ctx, state, displayHp, displayScore, displayAcc, settings, traceRoundedRect } = c;

  // Classic slim HP bar top-left
  ctx.save();
  traceRoundedRect(ctx, 18, 16, 420, 14, 7);
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fill();
  if (displayHp > 0.01) {
    traceRoundedRect(ctx, 18, 16, 420 * clamp01(displayHp), 14, 7);
    ctx.fillStyle = displayHp < 0.25 ? '#ff5a5a' : '#38a9ff';
    ctx.fill();
  }

  // Score & acc top-right
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.font = '700 32px "Nunito", sans-serif';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(0,0,0,0.85)';
  const scoreStr = Math.round(displayScore).toLocaleString('en-US').padStart(8, '0');
  ctx.strokeText(scoreStr, 1264, 14);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(scoreStr, 1264, 14);

  ctx.font = '700 20px "Nunito", sans-serif';
  const accStr = `${(displayAcc * 100).toFixed(2)}%`;
  ctx.strokeText(accStr, 1264, 52);
  ctx.fillText(accStr, 1264, 52);

  // Combo bottom-left
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.font = '700 40px "Nunito", sans-serif';
  const comboStr = `${Math.round(state.combo)}x`;
  ctx.strokeText(comboStr, 20, 692);
  ctx.fillText(comboStr, 20, 692);
  ctx.restore();

  // Exact Shenac10/Droid-Render ExtraHud hit counters: x=16, y=290 + i*40
  const hits: Array<[string, number, string]> = [
    ['100', state.count100, '#88e070'],
    ['50', state.count50, '#f0c040'],
    ['X', state.countMiss, '#ff5a5a'],
  ];
  ctx.save();
  ctx.font = '700 30px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#000000';
  hits.forEach(([label, val, col], i) => {
    const txt = `${label}: ${val}`;
    ctx.strokeText(txt, 16, 290 + i * 40);
    ctx.fillStyle = col;
    ctx.fillText(txt, 16, 290 + i * 40);
  });
  ctx.restore();

  // Exact ExtraHud key boxes: x=1222, y=270 + i*52, 46x46, r=8
  const keys = [
    { count: state.k1Count, down: c.k1PressAnim > 0.35 },
    { count: state.k2Count, down: c.k2PressAnim > 0.35 },
  ];
  ctx.save();
  keys.forEach((k, id) => {
    const y = 270 + id * 52;
    traceRoundedRect(ctx, 1222, y, 46, 46, 8);
    ctx.fillStyle = k.down ? 'rgba(56, 169, 255, 0.9)' : 'rgba(0, 0, 0, 0.55)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.font = '700 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000000';
    ctx.strokeText(String(k.count), 1245, y + 23);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(k.count), 1245, y + 23);
  });
  ctx.restore();

  // Exact ExtraHud mods row: right-aligned at x=1268, y=130
  if (settings.mods.length > 0) {
    let mx = 1268;
    for (let i = settings.mods.length - 1; i >= 0; i--) {
      const m = settings.mods[i];
      const icon = c.getModIcon(m);
      const iw = icon ? (icon instanceof HTMLImageElement ? icon.naturalWidth : icon.width) : 0;
      const ih = icon ? (icon instanceof HTMLImageElement ? icon.naturalHeight : icon.height) : 0;
      if (icon && iw > 0 && ih > 0) {
        const drawH = 36;
        const drawW = Math.round((iw / ih) * drawH);
        mx -= drawW + 4;
        ctx.drawImage(icon, mx + 4, 130, drawW, drawH);
      } else {
        ctx.save();
        ctx.font = '700 22px sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#000000';
        ctx.strokeText(m, mx, 136);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(m, mx, 136);
        mx -= ctx.measureText(m).width + 10;
        ctx.restore();
      }
    }
  }

  drawSourceWatermark(ctx);
}

export function drawDroidRenderPresetHud(c: OrdRenderContext): void {
  const { ctx, w, h, preset } = c;
  // Exact 1280x720 coordinate system from Shenac10/Droid-Render
  const refW = 1280;
  const refH = 720;
  const scale = Math.min(w / refW, h / refH);
  const ox = (w - refW * scale) * 0.5;
  const oy = (h - refH * scale) * 0.5;

  ctx.save();
  ctx.globalAlpha = c.enterEase;
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);

  if (preset === 'dr-cpol-panels') {
    drawCpolHud(c, 'panels');
  } else if (preset === 'dr-extra') {
    drawExtraHud(c);
  } else {
    drawCpolHud(c, 'arms');
  }

  ctx.restore();
}
