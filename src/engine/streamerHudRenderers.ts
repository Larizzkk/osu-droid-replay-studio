import type { TosuHudBounds, TosuHudContext } from './tosuHudRenderers';
import {
  drawLeaderboardAvatar,
  getHudLeaderboardTracker,
} from './leaderboardAnim';

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function spaceNum(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ' ');
}

function drawHitErrorStrip(
  t: TosuHudContext,
  cx: number,
  cy: number,
  barW: number,
  barH: number,
  s: number,
  accentColor: string,
  showUrLabel = true,
): void {
  const { ctx, diff, state, recentHits, displayErrorAvgFrac, displayUr } = t;
  const win50 = Math.max(1, diff.hitWindow50 || 140);
  const win100 = Math.max(1, diff.hitWindow100 || 90);
  const win300 = Math.max(1, diff.hitWindow300 || 50);

  const left = cx - barW * 0.5;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
  t.traceRoundedRect(ctx, left, cy, barW, barH, barH * 0.5);
  ctx.fill();

  const innerH = Math.max(2, barH * 0.55);
  const iy = cy + (barH - innerH) * 0.5;

  ctx.fillStyle = '#E5A93C';
  ctx.fillRect(left + 2 * s, iy, Math.max(2, barW - 4 * s), innerH);
  const w100 = barW * Math.min(1, win100 / win50);
  ctx.fillStyle = '#5CD66C';
  ctx.fillRect(cx - w100 * 0.5, iy, w100, innerH);
  const w300 = barW * Math.min(1, win300 / win50);
  ctx.fillStyle = '#38BDF8';
  ctx.fillRect(cx - w300 * 0.5, iy, w300, innerH);

  // Center line
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillRect(cx - 1 * s, cy - 3 * s, Math.max(1.5, 2 * s), barH + 6 * s);

  // Hit ticks
  for (let i = Math.max(0, recentHits.length - 40); i < recentHits.length; i++) {
    const ev = recentHits[i];
    const age = (state.time - ev.time) / 3000;
    if (age < 0 || age > 1) continue;
    const mx = cx + Math.max(-1, Math.min(1, ev.offset / win50)) * (barW * 0.5);
    ctx.fillStyle =
      ev.judgement === 300
        ? `rgba(120, 225, 255, ${((1 - age) * 0.85).toFixed(3)})`
        : ev.judgement === 100
          ? `rgba(120, 235, 130, ${((1 - age) * 0.85).toFixed(3)})`
          : `rgba(255, 200, 100, ${((1 - age) * 0.85).toFixed(3)})`;
    ctx.fillRect(mx - 1.2 * s, cy - 5 * s, Math.max(1.5, 2.4 * s), barH + 10 * s);
  }

  // Avg error triangle
  const avgX = cx + Math.max(-1, Math.min(1, displayErrorAvgFrac)) * (barW * 0.5);
  ctx.fillStyle = accentColor;
  ctx.beginPath();
  ctx.moveTo(avgX - 5 * s, cy - 10 * s);
  ctx.lineTo(avgX + 5 * s, cy - 10 * s);
  ctx.lineTo(avgX, cy - 3 * s);
  ctx.closePath();
  ctx.fill();

  if (showUrLabel) {
    ctx.font = `700 ${Math.round(14 * s)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(`UR ${displayUr > 0.1 ? displayUr.toFixed(1) : '-'}`, cx, cy + barH + 7 * s);
  }
}

function drawScrollingKeys(
  t: TosuHudContext,
  rightX: number,
  topY: number,
  laneW: number,
  laneH: number,
  gap: number,
  accentA: string,
  accentB: string,
  s: number,
): void {
  const { ctx, state, k1Segments, k2Segments, k1PressAnim, k2PressAnim } = t;
  const windowMs = 1100;
  const lanes = [
    { label: 'K1', count: state.k1Count, press: k1PressAnim, segs: k1Segments, color: accentA },
    { label: 'K2', count: state.k2Count, press: k2PressAnim, segs: k2Segments, color: accentB },
  ];

  for (let li = 0; li < lanes.length; li++) {
    const lane = lanes[li];
    const y = topY + li * (laneH + gap);

    // Track fade background
    ctx.fillStyle = 'rgba(10, 10, 16, 0.34)';
    t.traceRoundedRect(ctx, rightX - laneW, y, laneW, laneH, 6 * s);
    ctx.fill();

    // Active scrolling press bars
    ctx.save();
    t.traceRoundedRect(ctx, rightX - laneW, y, laneW, laneH, 6 * s);
    ctx.clip();
    for (let i = 0; i < lane.segs.length; i++) {
      const seg = lane.segs[i];
      const endT = seg.end ?? state.time;
      const ageStart = state.time - seg.start;
      const ageEnd = state.time - endT;
      if (ageEnd > windowMs || ageStart < 0) continue;
      const x1 = rightX - 54 * s - (Math.min(windowMs, ageStart) / windowMs) * (laneW - 58 * s);
      const x2 = rightX - 54 * s - (Math.max(0, ageEnd) / windowMs) * (laneW - 58 * s);
      const bw = Math.max(3 * s, x2 - x1);
      const alpha = 0.2 + 0.72 * (1 - Math.max(0, ageEnd) / windowMs);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = lane.color;
      t.traceRoundedRect(ctx, x1, y + 4 * s, bw, laneH - 8 * s, 4 * s);
      ctx.fill();
    }
    ctx.restore();

    // Key cap box
    const capW = 48 * s;
    const capX = rightX - capW;
    const scale = 1 + lane.press * 0.08;
    ctx.save();
    ctx.translate(capX + capW * 0.5, y + laneH * 0.5);
    ctx.scale(scale, scale);
    t.traceRoundedRect(ctx, -capW * 0.5, -laneH * 0.5, capW, laneH, 7 * s);
    ctx.fillStyle = lane.press > 0.25 ? lane.color : 'rgba(18, 18, 26, 0.78)';
    ctx.fill();
    ctx.strokeStyle = lane.press > 0.25 ? '#FFFFFF' : lane.color;
    ctx.lineWidth = Math.max(1.2, 1.8 * s);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = lane.press > 0.25 ? '#0D0B12' : '#FFFFFF';
    ctx.font = `800 ${Math.round(13 * s)}px "JetBrains Mono", monospace`;
    ctx.fillText(String(lane.count), 0, -5 * s);
    ctx.font = `700 ${Math.round(10 * s)}px "Inter", sans-serif`;
    ctx.globalAlpha = 0.75;
    ctx.fillText(lane.label, 0, 9 * s);
    ctx.restore();
  }
}

// ============================================================================
// 1. Nekomimi - Kawaii Pastel Streamer HUD (tosu! Streamer Pack)
// ============================================================================
function drawNekomimiOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, map, state, settings } = t;
  const beatMs = 60000 / Math.max(60, t.displayBpm || 120);
  const beatPhase = (state.time % beatMs) / beatMs;
  const pulse = Math.pow(1 - beatPhase, 3);

  // Top HP soft gradient bar
  const hpW = w * clamp01(t.displayHp);
  const hpGrad = ctx.createLinearGradient(0, 0, w, 0);
  hpGrad.addColorStop(0, '#FF9EC7');
  hpGrad.addColorStop(1, '#C8A8FF');
  ctx.fillStyle = 'rgba(255, 158, 199, 0.16)';
  ctx.fillRect(0, 0, w, Math.max(3, 6 * s));
  ctx.fillStyle = hpGrad;
  ctx.fillRect(0, 0, hpW, Math.max(3, 6 * s));

  // Top-left frosted pastel song pill
  const pillX = 24 * s;
  const pillY = 22 * s;
  const pillW = 390 * s;
  const pillH = 68 * s;
  t.traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 22 * s);
  ctx.fillStyle = 'rgba(22, 14, 24, 0.68)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 158, 199, 0.45)';
  ctx.lineWidth = Math.max(1.2, 1.8 * s);
  ctx.stroke();

  // Mini circular cover / BPM pulse dot
  const avR = 22 * s;
  const avCx = pillX + 34 * s;
  const avCy = pillY + pillH * 0.5;
  ctx.save();
  ctx.beginPath();
  ctx.arc(avCx, avCy, avR + pulse * 3 * s, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(255, 158, 199, ${(0.25 + pulse * 0.35).toFixed(3)})`;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(avCx, avCy, avR, 0, Math.PI * 2);
  ctx.clip();
  if (t.bgImage && t.bgImage.naturalWidth > 0) {
    ctx.drawImage(t.bgImage, avCx - avR, avCy - avR, avR * 2, avR * 2);
  } else {
    ctx.fillStyle = '#FF9EC7';
    ctx.fillRect(avCx - avR, avCy - avR, avR * 2, avR * 2);
  }
  ctx.restore();

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFF5FA';
  ctx.font = `800 ${Math.round(16 * s)}px "Nunito", "Inter", sans-serif`;
  t.drawTruncatedText(ctx, map.metadata.title, pillX + 68 * s, pillY + 23 * s, pillW - 88 * s);
  ctx.fillStyle = '#E5B8CE';
  ctx.font = `600 ${Math.round(12 * s)}px "Nunito", sans-serif`;
  t.drawTruncatedText(
    ctx,
    `${t.displaySr.toFixed(2)}★  ·  ${Math.round(t.displayBpm)} BPM  ·  ${settings.mods.join('') || 'NM'}`,
    pillX + 68 * s,
    pillY + 45 * s,
    pillW - 88 * s,
  );
  ctx.restore();

  // Progress bar inside bottom edge of song pill
  t.traceRoundedRect(ctx, pillX + 68 * s, pillY + 56 * s, (pillW - 88 * s) * clamp01(t.displaySongProg), 4 * s, 2 * s);
  ctx.fillStyle = '#FF9EC7';
  ctx.fill();

  // Top-right Score / Acc / Grade pill
  const rX = w - 24 * s;
  t.traceRoundedRect(ctx, rX - 270 * s, 22 * s, 270 * s, 68 * s, 22 * s);
  ctx.fillStyle = 'rgba(22, 14, 24, 0.68)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 168, 255, 0.42)';
  ctx.lineWidth = Math.max(1.2, 1.8 * s);
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `800 ${Math.round(28 * s)}px "Nunito", sans-serif`;
  t.drawOdometerText(ctx, 'neko-score', spaceNum(t.displayScore), rX - 66 * s, 44 * s, Math.round(28 * s), 'right', 'middle', 70);
  ctx.font = `700 ${Math.round(14 * s)}px "Nunito", sans-serif`;
  ctx.fillStyle = '#FFD6EA';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${(t.displayAcc * 100).toFixed(2)}%`, rX - 66 * s, 70 * s);

  // Rank bubble
  ctx.save();
  ctx.translate(rX - 34 * s, 56 * s);
  const rScale = 1 + t.rankPopAnim * 0.16;
  ctx.scale(rScale, rScale);
  ctx.beginPath();
  ctx.arc(0, 0, 22 * s, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 158, 199, 0.18)';
  ctx.fill();
  ctx.font = `900 ${Math.round(22 * s)}px "Nunito", sans-serif`;
  ctx.fillStyle = t.smoothRankColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(t.gradeText, 0, 1 * s);
  ctx.restore();

  // Bottom-left cat-ear Combo badge
  const cbX = 28 * s;
  const cbY = h - 92 * s;
  const cbW = 160 * s;
  const cbH = 62 * s;
  ctx.save();
  // Cute ears
  ctx.fillStyle = 'rgba(255, 158, 199, 0.72)';
  ctx.beginPath();
  ctx.moveTo(cbX + 18 * s, cbY + 4 * s);
  ctx.lineTo(cbX + 30 * s, cbY - 14 * s);
  ctx.lineTo(cbX + 46 * s, cbY + 2 * s);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cbX + cbW - 46 * s, cbY + 2 * s);
  ctx.lineTo(cbX + cbW - 30 * s, cbY - 14 * s);
  ctx.lineTo(cbX + cbW - 18 * s, cbY + 4 * s);
  ctx.closePath();
  ctx.fill();

  t.traceRoundedRect(ctx, cbX, cbY, cbW, cbH, 20 * s);
  ctx.fillStyle = 'rgba(22, 14, 24, 0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 158, 199, 0.52)';
  ctx.lineWidth = Math.max(1.2, 1.8 * s);
  ctx.stroke();

  const cScale = 1 + t.comboPulse * 0.12;
  ctx.translate(cbX + cbW * 0.5, cbY + cbH * 0.5);
  ctx.scale(cScale, cScale);
  ctx.fillStyle = t.comboBreakPulse > 0.1 ? '#FF758F' : '#FFFFFF';
  ctx.font = `900 ${Math.round(32 * s)}px "Nunito", sans-serif`;
  t.drawOdometerText(ctx, 'neko-combo', `${Math.round(state.combo)}x`, 0, 1 * s, Math.round(32 * s), 'center', 'middle', 68);
  ctx.restore();

  // Bottom-right PP/FC + hit counts pill
  const ppW = 224 * s;
  const ppX = w - 28 * s - ppW;
  const ppY = h - 92 * s;
  t.traceRoundedRect(ctx, ppX, ppY, ppW, 62 * s, 20 * s);
  ctx.fillStyle = 'rgba(22, 14, 24, 0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 168, 255, 0.5)';
  ctx.lineWidth = Math.max(1.2, 1.8 * s);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FF9EC7';
  ctx.font = `900 ${Math.round(24 * s)}px "Nunito", sans-serif`;
  ctx.fillText(
    t.displayFcPp > 1 ? `${Math.round(t.displayPp)} / ${Math.round(t.displayFcPp)} pp` : `${Math.round(t.displayPp)} pp`,
    ppX + ppW * 0.5,
    ppY + 24 * s,
  );
  ctx.font = `700 ${Math.round(12 * s)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#8CF09E';
  ctx.fillText(`100:${state.count100}`, ppX + 46 * s, ppY + 46 * s);
  ctx.fillStyle = '#FFD27A';
  ctx.fillText(`50:${state.count50}`, ppX + 114 * s, ppY + 46 * s);
  ctx.fillStyle = '#FF7B93';
  ctx.fillText(`X:${state.countMiss}`, ppX + 176 * s, ppY + 46 * s);

  drawHitErrorStrip(t, w * 0.5, h - 46 * s, 320 * s, 10 * s, s, '#FF9EC7', true);
  drawScrollingKeys(t, w - 24 * s, h * 0.42, 200 * s, 38 * s, 10 * s, '#FF9EC7', '#C8A8FF', s);

  return { topRightY: 112 * s, bottomRightY: h - 116 * s };
}

// ============================================================================
// 2. Broadcast - Esports Tournament Ticker HUD
// ============================================================================
function drawBroadcastOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, map, state, settings } = t;

  // Full-width top esports ticker band
  const bandH = 62 * s;
  ctx.fillStyle = 'rgba(10, 14, 22, 0.84)';
  ctx.fillRect(0, 0, w, bandH);
  ctx.fillStyle = '#38BDF8';
  ctx.fillRect(0, bandH - 2 * s, w * clamp01(t.displaySongProg), Math.max(2, 2.5 * s));
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(0, bandH, w, 1);

  // Left: map title + stats
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFB020';
  ctx.font = `800 ${Math.round(13 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText('LIVE', 22 * s, 21 * s);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(16 * s)}px "Inter", sans-serif`;
  t.drawTruncatedText(ctx, `${map.metadata.artist} - ${map.metadata.title} [${map.metadata.version}]`, 68 * s, 21 * s, 560 * s);

  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 ${Math.round(12 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText(
    `SR ${t.displaySr.toFixed(2)}★  ·  BPM ${Math.round(t.displayBpm)}  ·  CS ${t.diff.cs.toFixed(1)}  AR ${t.diff.ar.toFixed(1)}  OD ${t.diff.od.toFixed(1)}  HP ${t.diff.hp.toFixed(1)}  ·  ${settings.mods.join('') || 'NM'}`,
    22 * s,
    43 * s,
  );
  ctx.restore();

  // Center-right: live HP pill
  const hpW = 240 * s;
  const hpX = w * 0.56;
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(hpX, 24 * s, hpW, 12 * s);
  ctx.fillStyle = t.displayHp < 0.25 ? '#EF4444' : '#38BDF8';
  ctx.fillRect(hpX, 24 * s, hpW * clamp01(t.displayHp), 12 * s);
  ctx.fillStyle = '#CBD5E1';
  ctx.font = `700 ${Math.round(10 * s)}px "JetBrains Mono", monospace`;
  ctx.textAlign = 'left';
  ctx.fillText(`HP ${Math.round(clamp01(t.displayHp) * 100)}%`, hpX, 15 * s);

  // Right: score / acc / grade
  ctx.fillStyle = '#FFFFFF';
  t.drawOdometerText(ctx, 'bc-score', spaceNum(t.displayScore), w - 190 * s, 31 * s, Math.round(28 * s), 'right', 'middle', 65);
  ctx.font = `700 ${Math.round(18 * s)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#38BDF8';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${(t.displayAcc * 100).toFixed(2)}%`, w - 76 * s, 31 * s);
  ctx.font = `900 ${Math.round(28 * s)}px "Saira Semi Condensed", sans-serif`;
  ctx.fillStyle = t.smoothRankColor;
  ctx.fillText(t.gradeText, w - 24 * s, 31 * s);

  // Left animated broadcast mini-leaderboard
  if (t.leaderboardOpponents.length > 0) {
    const rowStep = 38 * s;
    const lx = 18 * s;
    const ly = 96 * s;
    const lw = 276 * s;
    const tracker = getHudLeaderboardTracker('streamer-broadcast');
    const { rows } = tracker.update(
      `bc:${t.leaderboardOpponents.length}:${Math.round(rowStep)}`,
      t.leaderboardOpponents,
      {
        name: t.playerName,
        score: Math.round(t.displayScore),
        combo: Math.round(state.combo),
        avatarUrl: t.playerAvatarUrl,
      },
      5,
      rowStep,
      state.time,
      t.frameDt,
      t.didSeek,
    );

    const panelH = Math.min(5, Math.max(1, rows.length)) * rowStep + 10 * s;
    ctx.fillStyle = 'rgba(10, 14, 22, 0.78)';
    ctx.fillRect(lx, ly, lw, panelH);
    ctx.fillStyle = '#38BDF8';
    ctx.fillRect(lx, ly, 3 * s, panelH);

    rows.forEach((r) => {
      const ry = ly + 24 * s + r.y;
      ctx.save();
      ctx.globalAlpha = r.alpha;
      if (r.isSelf) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.2)';
        ctx.fillRect(lx + 3 * s, ry - 16 * s, lw - 6 * s, 32 * s);
      }
      if (r.climbFlash > 0.03 || r.dropFlash > 0.03) {
        const up = r.climbFlash >= r.dropFlash;
        const g = Math.max(r.climbFlash, r.dropFlash);
        ctx.fillStyle = up
          ? `rgba(74, 222, 128, ${(g * 0.28).toFixed(3)})`
          : `rgba(248, 113, 113, ${(g * 0.28).toFixed(3)})`;
        ctx.fillRect(lx + 3 * s, ry - 16 * s, lw - 6 * s, 32 * s);
      }
      drawLeaderboardAvatar(
        ctx,
        r.avatarUrl,
        r.isSelf ? t.playerAvatarImg : null,
        r.name,
        lx + 10 * s,
        ry - 11 * s,
        22 * s,
        4 * s,
        r.isSelf ? '#38BDF8' : '#94A3B8',
        t.traceRoundedRect,
        t.onAssetReady,
      );
      ctx.font = `700 ${Math.round(11 * s)}px "JetBrains Mono", monospace`;
      ctx.fillStyle = r.climbFlash > 0.1 ? '#4ADE80' : r.dropFlash > 0.1 ? '#F87171' : r.isSelf ? '#38BDF8' : '#94A3B8';
      ctx.textAlign = 'left';
      ctx.fillText(`#${r.rank}`, lx + 38 * s, ry);
      ctx.fillStyle = '#FFFFFF';
      t.drawTruncatedText(ctx, r.name, lx + 62 * s, ry, 112 * s);
      ctx.textAlign = 'right';
      ctx.fillText(spaceNum(r.score), lx + lw - 10 * s, ry);
      ctx.restore();
    });
  }

  // Bottom broadcast bar
  const bW = 660 * s;
  const bX = w * 0.5 - bW * 0.5;
  const bY = h - 78 * s;
  ctx.fillStyle = 'rgba(10, 14, 22, 0.82)';
  ctx.fillRect(bX, bY, bW, 56 * s);
  ctx.fillStyle = '#FFB020';
  ctx.fillRect(bX, bY, bW, 2 * s);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#94A3B8';
  ctx.font = `700 ${Math.round(11 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText('COMBO', bX + 18 * s, bY + 18 * s);
  ctx.fillStyle = '#FFFFFF';
  t.drawOdometerText(ctx, 'bc-combo', `${Math.round(state.combo)}x`, bX + 18 * s, bY + 38 * s, Math.round(24 * s), 'left', 'middle', 65);

  drawHitErrorStrip(t, w * 0.5, bY + 18 * s, 280 * s, 10 * s, s, '#FFB020', true);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#94A3B8';
  ctx.font = `700 ${Math.round(11 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText('PERFORMANCE', bX + bW - 18 * s, bY + 18 * s);
  ctx.fillStyle = '#FFB020';
  ctx.font = `800 ${Math.round(24 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText(`${Math.round(t.displayPp)}pp`, bX + bW - 18 * s, bY + 38 * s);

  drawScrollingKeys(t, w - 20 * s, h * 0.42, 196 * s, 36 * s, 10 * s, '#38BDF8', '#FFB020', s);

  return { topRightY: 84 * s, bottomRightY: h - 98 * s };
}

// ============================================================================
// 3. Glass - Minimal Frosted Glass Streamer HUD
// ============================================================================
function drawGlassOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, map, state } = t;

  // Top-left minimal glass title chip
  const tlW = 360 * s;
  t.traceRoundedRect(ctx, 26 * s, 26 * s, tlW, 56 * s, 16 * s);
  ctx.fillStyle = 'rgba(18, 20, 28, 0.52)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `600 ${Math.round(15 * s)}px "Inter", sans-serif`;
  t.drawTruncatedText(ctx, map.metadata.title, 44 * s, 46 * s, tlW - 36 * s);
  ctx.fillStyle = 'rgba(255,255,255,0.58)';
  ctx.font = `500 ${Math.round(11 * s)}px "Inter", sans-serif`;
  t.drawTruncatedText(ctx, `${map.metadata.artist} · ${t.displaySr.toFixed(2)}★`, 44 * s, 66 * s, tlW - 36 * s);

  // Top-right radial progress ring around grade + Score/Acc
  const ringCx = w - 58 * s;
  const ringCy = 56 * s;
  const ringR = 26 * s;
  ctx.beginPath();
  ctx.arc(ringCx, ringCy, ringR, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(18, 20, 28, 0.54)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 3 * s;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(ringCx, ringCy, ringR, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * clamp01(t.displaySongProg));
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 3 * s;
  ctx.lineCap = 'round';
  ctx.stroke();

  ctx.fillStyle = t.smoothRankColor;
  ctx.font = `800 ${Math.round(20 * s)}px "Inter", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(t.gradeText, ringCx, ringCy + 1 * s);

  t.drawOdometerText(ctx, 'gl-score', spaceNum(t.displayScore), w - 98 * s, 44 * s, Math.round(28 * s), 'right', 'middle', 72);
  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.font = `600 ${Math.round(14 * s)}px "JetBrains Mono", monospace`;
  ctx.textAlign = 'right';
  ctx.fillText(`${(t.displayAcc * 100).toFixed(2)}%`, w - 98 * s, 70 * s);

  // Subtle HP line bottom of top edge
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(0, 0, w, Math.max(2, 4 * s));
  ctx.fillStyle = t.displayHp < 0.25 ? '#FF6B6B' : 'rgba(255,255,255,0.88)';
  ctx.fillRect(0, 0, w * clamp01(t.displayHp), Math.max(2, 4 * s));

  // Bottom-left Combo glass card
  t.traceRoundedRect(ctx, 26 * s, h - 82 * s, 146 * s, 56 * s, 16 * s);
  ctx.fillStyle = 'rgba(18, 20, 28, 0.52)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 1;
  ctx.stroke();
  t.drawOdometerText(ctx, 'gl-combo', `${Math.round(state.combo)}x`, 99 * s, h - 54 * s, Math.round(28 * s), 'center', 'middle', 68);

  // Bottom-right PP/FC glass card
  t.traceRoundedRect(ctx, w - 210 * s, h - 82 * s, 184 * s, 56 * s, 16 * s);
  ctx.fillStyle = 'rgba(18, 20, 28, 0.52)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(22 * s)}px "JetBrains Mono", monospace`;
  ctx.textAlign = 'center';
  ctx.fillText(
    t.displayFcPp > 1 ? `${Math.round(t.displayPp)} / ${Math.round(t.displayFcPp)}pp` : `${Math.round(t.displayPp)}pp`,
    w - 118 * s,
    h - 54 * s,
  );

  // Bottom-center UR capsule
  drawHitErrorStrip(t, w * 0.5, h - 42 * s, 260 * s, 8 * s, s, '#FFFFFF', true);

  return { topRightY: 102 * s, bottomRightY: h - 102 * s };
}

// ============================================================================
// 4. Tokyo Neon - Cyberpunk Magenta/Cyan Streamer HUD
// ============================================================================
function drawTokyoOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, map, state } = t;
  const beatMs = 60000 / Math.max(60, t.displayBpm || 120);
  const pulse = Math.pow(1 - (state.time % beatMs) / beatMs, 2.5);

  // Top neon HP bar
  const hpGrad = ctx.createLinearGradient(0, 0, w, 0);
  hpGrad.addColorStop(0, '#FF2E93');
  hpGrad.addColorStop(1, '#00E5FF');
  ctx.fillStyle = 'rgba(11, 13, 26, 0.8)';
  ctx.fillRect(0, 0, w, 8 * s);
  ctx.fillStyle = hpGrad;
  ctx.fillRect(0, 0, w * clamp01(t.displayHp), 8 * s);

  // Top-left slanted neon tag
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(20 * s, 24 * s);
  ctx.lineTo(390 * s, 24 * s);
  ctx.lineTo(372 * s, 80 * s);
  ctx.lineTo(20 * s, 80 * s);
  ctx.closePath();
  ctx.fillStyle = 'rgba(11, 13, 26, 0.84)';
  ctx.fill();
  ctx.strokeStyle = '#FF2E93';
  ctx.lineWidth = Math.max(1.5, (2 + pulse * 1.2) * s);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#00E5FF';
  ctx.font = `italic 800 ${Math.round(11 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText(`TOKYO // ${t.displaySr.toFixed(2)}★ // ${Math.round(t.displayBpm)} BPM`, 34 * s, 40 * s);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `italic 700 ${Math.round(17 * s)}px "Saira Semi Condensed", sans-serif`;
  t.drawTruncatedText(ctx, map.metadata.title, 34 * s, 62 * s, 326 * s);
  ctx.restore();

  // Top-right score/acc skewed panel
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(w - 300 * s, 24 * s);
  ctx.lineTo(w - 20 * s, 24 * s);
  ctx.lineTo(w - 20 * s, 82 * s);
  ctx.lineTo(w - 318 * s, 82 * s);
  ctx.closePath();
  ctx.fillStyle = 'rgba(11, 13, 26, 0.84)';
  ctx.fill();
  ctx.strokeStyle = '#00E5FF';
  ctx.lineWidth = Math.max(1.5, 2 * s);
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  t.drawOdometerText(ctx, 'tk-score', spaceNum(t.displayScore), w - 82 * s, 44 * s, Math.round(30 * s), 'right', 'middle', 64);
  ctx.fillStyle = '#FF2E93';
  ctx.font = `italic 700 ${Math.round(15 * s)}px "JetBrains Mono", monospace`;
  ctx.textAlign = 'right';
  ctx.fillText(`${(t.displayAcc * 100).toFixed(2)}%`, w - 82 * s, 68 * s);
  ctx.fillStyle = t.smoothRankColor;
  ctx.font = `italic 900 ${Math.round(32 * s)}px "Saira Semi Condensed", sans-serif`;
  ctx.fillText(t.gradeText, w - 34 * s, 54 * s);
  ctx.restore();

  // Bottom-left Combo
  ctx.save();
  ctx.fillStyle = '#FF2E93';
  ctx.font = `italic 900 ${Math.round(52 * s)}px "Saira Semi Condensed", sans-serif`;
  t.drawOdometerText(ctx, 'tk-combo', `${Math.round(state.combo)}x`, 28 * s, h - 48 * s, Math.round(52 * s), 'left', 'middle', 64);
  ctx.restore();

  // Bottom-right PP/FC
  ctx.save();
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#00E5FF';
  ctx.font = `italic 900 ${Math.round(34 * s)}px "Saira Semi Condensed", sans-serif`;
  ctx.fillText(`${Math.round(t.displayPp)}pp`, w - 28 * s, h - 62 * s);
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.font = `600 ${Math.round(13 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText(`100:${state.count100}  50:${state.count50}  X:${state.countMiss}`, w - 28 * s, h - 32 * s);
  ctx.restore();

  drawHitErrorStrip(t, w * 0.5, h - 48 * s, 320 * s, 10 * s, s, '#00E5FF', true);
  drawScrollingKeys(t, w - 22 * s, h * 0.4, 210 * s, 38 * s, 12 * s, '#FF2E93', '#00E5FF', s);

  return { topRightY: 102 * s, bottomRightY: h - 102 * s };
}

// ============================================================================
// 5. Kuro - High-FPS Minimal Streamer HUD (mrekk-inspired)
// ============================================================================
function drawKuroOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, state } = t;

  // Razor-thin top HP bar
  ctx.fillStyle = 'rgba(255,255,255,0.1)';
  ctx.fillRect(0, 0, w, Math.max(2, 3 * s));
  ctx.fillStyle = t.displayHp < 0.25 ? '#FF4D4F' : '#FFFFFF';
  ctx.fillRect(0, 0, w * clamp01(t.displayHp), Math.max(2, 3 * s));

  // Minimalist top-right Score & Acc (no boxes)
  ctx.fillStyle = '#FFFFFF';
  t.drawOdometerText(ctx, 'kr-score', spaceNum(t.displayScore), w - 26 * s, 38 * s, Math.round(36 * s), 'right', 'middle', 62);
  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  ctx.font = `600 ${Math.round(18 * s)}px "JetBrains Mono", monospace`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${(t.displayAcc * 100).toFixed(2)}%`, w - 68 * s, 72 * s);
  ctx.fillStyle = t.smoothRankColor;
  ctx.font = `800 ${Math.round(22 * s)}px "Inter", sans-serif`;
  ctx.fillText(t.gradeText, w - 26 * s, 72 * s);

  // Minimalist bottom-left Combo
  ctx.fillStyle = t.comboBreakPulse > 0.15 ? '#FF4D4F' : '#FFFFFF';
  t.drawOdometerText(ctx, 'kr-combo', `${Math.round(state.combo)}x`, 28 * s, h - 46 * s, Math.round(44 * s), 'left', 'middle', 62);

  // Minimalist bottom-right PP + 100/50/X dots
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(28 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText(
    t.displayFcPp > 1 ? `${Math.round(t.displayPp)}/${Math.round(t.displayFcPp)}pp` : `${Math.round(t.displayPp)}pp`,
    w - 26 * s,
    h - 62 * s,
  );
  ctx.font = `600 ${Math.round(13 * s)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#7EE787';
  ctx.fillText(`${state.count100}`, w - 116 * s, h - 32 * s);
  ctx.fillStyle = '#F2CC60';
  ctx.fillText(`${state.count50}`, w - 72 * s, h - 32 * s);
  ctx.fillStyle = '#FF7B72';
  ctx.fillText(`${state.countMiss}`, w - 26 * s, h - 32 * s);

  drawHitErrorStrip(t, w * 0.5, h - 34 * s, 240 * s, 6 * s, s, '#FFFFFF', true);
  drawScrollingKeys(t, w - 22 * s, h * 0.43, 180 * s, 32 * s, 8 * s, '#FFFFFF', '#A1A1AA', s);

  return { topRightY: 96 * s, bottomRightY: h - 96 * s };
}

// ============================================================================
// 6. Paradox - Structured Tournament Corner Frame HUD
// ============================================================================
function drawParadoxOverlay(t: TosuHudContext, s: number): TosuHudBounds {
  const { ctx, w, h, map, state } = t;

  // Top-left card with beatmap cover
  const cX = 20 * s;
  const cY = 20 * s;
  const cW = 370 * s;
  const cH = 74 * s;
  t.traceRoundedRect(ctx, cX, cY, cW, cH, 10 * s);
  ctx.fillStyle = 'rgba(14, 15, 20, 0.84)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.save();
  t.traceRoundedRect(ctx, cX + 8 * s, cY + 8 * s, 58 * s, 58 * s, 6 * s);
  ctx.clip();
  if (t.bgImage && t.bgImage.naturalWidth > 0) {
    ctx.drawImage(t.bgImage, cX + 8 * s, cY + 8 * s, 58 * s, 58 * s);
  } else {
    ctx.fillStyle = '#252836';
    ctx.fillRect(cX + 8 * s, cY + 8 * s, 58 * s, 58 * s);
  }
  ctx.restore();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(15 * s)}px "Inter", sans-serif`;
  t.drawTruncatedText(ctx, map.metadata.title, cX + 78 * s, cY + 24 * s, cW - 92 * s);
  ctx.fillStyle = '#9CA3AF';
  ctx.font = `500 ${Math.round(12 * s)}px "Inter", sans-serif`;
  t.drawTruncatedText(ctx, `${map.metadata.artist} [${map.metadata.version}]`, cX + 78 * s, cY + 43 * s, cW - 92 * s);

  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fillRect(cX + 78 * s, cY + 58 * s, cW - 92 * s, 4 * s);
  ctx.fillStyle = '#F59E0B';
  ctx.fillRect(cX + 78 * s, cY + 58 * s, (cW - 92 * s) * clamp01(t.displaySongProg), 4 * s);

  // Top-right framed Score/Acc/Rank badge
  const trW = 264 * s;
  const trX = w - 20 * s - trW;
  t.traceRoundedRect(ctx, trX, 20 * s, trW, 74 * s, 10 * s);
  ctx.fillStyle = 'rgba(14, 15, 20, 0.84)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  t.drawOdometerText(ctx, 'px-score', spaceNum(t.displayScore), trX + trW - 70 * s, 44 * s, Math.round(28 * s), 'right', 'middle', 66);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#F59E0B';
  ctx.font = `700 ${Math.round(14 * s)}px "JetBrains Mono", monospace`;
  ctx.fillText(`${(t.displayAcc * 100).toFixed(2)}%`, trX + trW - 70 * s, 72 * s);
  ctx.fillStyle = t.smoothRankColor;
  ctx.font = `900 ${Math.round(30 * s)}px "Saira Semi Condensed", sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(t.gradeText, trX + trW - 34 * s, 57 * s);

  // HP bar directly under top cards
  ctx.fillStyle = 'rgba(14, 15, 20, 0.65)';
  ctx.fillRect(w * 0.5 - 240 * s, 26 * s, 480 * s, 10 * s);
  ctx.fillStyle = t.displayHp < 0.25 ? '#EF4444' : '#F59E0B';
  ctx.fillRect(w * 0.5 - 240 * s, 26 * s, 480 * s * clamp01(t.displayHp), 10 * s);

  // Bottom-left hits + combo frame
  t.traceRoundedRect(ctx, 20 * s, h - 84 * s, 310 * s, 64 * s, 10 * s);
  ctx.fillStyle = 'rgba(14, 15, 20, 0.84)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.stroke();

  t.drawOdometerText(ctx, 'px-combo', `${Math.round(state.combo)}x`, 40 * s, h - 52 * s, Math.round(30 * s), 'left', 'middle', 66);
  const hits: Array<[string, number, string]> = [
    ['300', state.count300, '#38BDF8'],
    ['100', state.count100, '#4ADE80'],
    ['50', state.count50, '#FACC15'],
    ['X', state.countMiss, '#F87171'],
  ];
  hits.forEach(([lbl, val, col], idx) => {
    const hx = 148 * s + idx * 44 * s;
    ctx.textAlign = 'center';
    ctx.font = `700 ${Math.round(10 * s)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = col;
    ctx.fillText(lbl, hx, h - 64 * s);
    ctx.font = `700 ${Math.round(16 * s)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(String(val), hx, h - 42 * s);
  });

  // Bottom-right PP + UR telemetry card
  const brW = 280 * s;
  const brX = w - 20 * s - brW;
  t.traceRoundedRect(ctx, brX, h - 84 * s, brW, 64 * s, 10 * s);
  ctx.fillStyle = 'rgba(14, 15, 20, 0.84)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.font = `700 ${Math.round(11 * s)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#9CA3AF';
  ctx.fillText('PP / FC', brX + 16 * s, h - 64 * s);
  ctx.font = `800 ${Math.round(22 * s)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#F59E0B';
  ctx.fillText(`${Math.round(t.displayPp)} / ${Math.round(t.displayFcPp)}`, brX + 16 * s, h - 40 * s);

  ctx.textAlign = 'right';
  ctx.font = `700 ${Math.round(11 * s)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#9CA3AF';
  ctx.fillText('UR', brX + brW - 16 * s, h - 64 * s);
  ctx.font = `800 ${Math.round(22 * s)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(t.displayUr > 0.1 ? t.displayUr.toFixed(1) : '-', brX + brW - 16 * s, h - 40 * s);

  drawHitErrorStrip(t, w * 0.5, h - 44 * s, 280 * s, 9 * s, s, '#F59E0B', false);

  return { topRightY: 112 * s, bottomRightY: h - 102 * s };
}

export function drawStreamerHud(t: TosuHudContext, s: number): TosuHudBounds | null {
  switch (t.preset) {
    case 'tosu-nekomimi':
      return drawNekomimiOverlay(t, s);
    case 'tosu-broadcast':
      return drawBroadcastOverlay(t, s);
    case 'tosu-glass':
      return drawGlassOverlay(t, s);
    case 'tosu-tokyo':
      return drawTokyoOverlay(t, s);
    case 'tosu-kuro':
      return drawKuroOverlay(t, s);
    case 'tosu-paradox':
      return drawParadoxOverlay(t, s);
    default:
      return null;
  }
}
