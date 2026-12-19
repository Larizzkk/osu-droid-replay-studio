import { getSliderBallPosition, sampleSliderPath } from './curveMath';
import { applyStackOffsets, computeDifficulty, type ComputedDifficulty } from './osuParser';
import {
  buildReplayTimelineStats,
  sampleAutoCursor,
  sampleReplayPointers,
} from './replayParser';
import type {
  ActiveGameplayState,
  BeatmapData,
  HitObject,
  RenderSettings,
  ReplayData,
  SkinAssets,
  Vec2,
} from '../types/osu';

interface SliderCacheEntry {
  canvas: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  scale: number;
  hardRock: boolean;
}

interface TrailPoint {
  x: number;
  y: number;
  time: number;
  pointerId: number;
}

interface RippleEffect {
  x: number;
  y: number;
  time: number;
}

interface JudgementEvent {
  time: number;
  judgement: 300 | 100 | 50 | 0;
  offset: number;
  score: number;
  combo: number;
}

const OSU_WIDTH = 512;
const OSU_HEIGHT = 384;

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  if (!Number.isFinite(num)) return `rgba(232,74,127,${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

/**
 * Optimized from-scratch osu!droid Canvas 2D renderer.
 * Features:
 * - Offscreen slider body baking (LRU capped) — avoids expensive stroke tessellation per frame
 * - Binary-search active object window — O(log N + K) rendering even on marathon maps
 * - Multi-touch pointer tracks + smooth tapered trails
 * - Full mod visuals: HD fade-out, HR vertical flip, FL flashlight vignette, EZ/DT/HT/NC timings
 * - Crisp studio HUD: Score, Combo, Accuracy, HP bar, UR Hit-Error bar, Key Overlay
 */
export class OsuReplayRenderer {
  private map: BeatmapData | null = null;
  private replay: ReplayData | null = null;
  private skin: SkinAssets;
  private bgImage: HTMLImageElement | null = null;
  private diff: ComputedDifficulty | null = null;
  private judgementEvents: JudgementEvent[] = [];

  private sliderCache = new Map<number, SliderCacheEntry>();
  private lastCacheScale = 0;
  private lastCacheHR = false;
  private lastSkinId = '';
  private maxSliderCacheEntries = 64;

  // Ephemeral visual trail state (reset on seek)
  private trails = new Map<number, TrailPoint[]>();
  private ripples: RippleEffect[] = [];
  private lastRenderTimeMs = -1;
  private k1Count = 0;
  private k2Count = 0;
  private lastTapIndex = -1;

  // Cached playfield transform
  private pfX = 0;
  private pfY = 0;
  private pfW = 0;
  private pfH = 0;
  private scale = 1;

  constructor(initialSkin: SkinAssets) {
    this.skin = initialSkin;
  }

  public setSkin(skin: SkinAssets): void {
    this.skin = skin;
    if (this.lastSkinId !== skin.id) {
      this.sliderCache.clear();
      this.lastSkinId = skin.id;
    }
  }

  public setBeatmap(map: BeatmapData | null, settings: RenderSettings): void {
    this.map = map;
    this.sliderCache.clear();
    this.bgImage = null;
    this.resetEphemeral();

    if (map?.backgroundUrl) {
      const img = new Image();
      img.onload = () => {
        if (this.map === map) this.bgImage = img;
      };
      img.src = map.backgroundUrl;
    }

    if (map) {
      this.recomputeModState(settings);
    }
  }

  public setReplay(replay: ReplayData | null, settings: RenderSettings): void {
    this.replay = replay;
    this.resetEphemeral();
    if (this.map) {
      this.recomputeModState(settings);
    }
  }

  public recomputeModState(settings: RenderSettings): void {
    if (!this.map) return;
    const mods = settings.mods;
    this.diff = computeDifficulty(this.map.metadata, mods);
    applyStackOffsets(
      this.map.hitObjects,
      this.map.metadata.stackLeniency,
      this.diff.preempt,
      this.diff.stackOffset,
    );
    const hr = mods.includes('HR');
    const built = buildReplayTimelineStats(
      this.map,
      this.replay,
      settings.useReplay,
      hr,
      this.diff.hitWindow300,
      this.diff.hitWindow100,
      this.diff.hitWindow50,
      this.diff.circleRadius,
    );
    this.judgementEvents = built.events;
    this.sliderCache.clear();
  }

  public resetEphemeral(): void {
    this.trails.clear();
    this.ripples = [];
    this.lastRenderTimeMs = -1;
    this.k1Count = 0;
    this.k2Count = 0;
    this.lastTapIndex = -1;
  }

  private getComboColors(): string[] {
    if (this.skin.config.comboColors && this.skin.config.comboColors.length > 0) {
      return this.skin.config.comboColors;
    }
    return this.map?.comboColors ?? ['#E84A7F', '#56B6C2', '#E5C07B', '#7AA2F7'];
  }

  private updatePlayfieldGeometry(canvasW: number, canvasH: number): void {
    const padRatio = 0.82;
    const availW = canvasW * padRatio;
    const availH = canvasH * padRatio;
    this.scale = Math.min(availW / OSU_WIDTH, availH / OSU_HEIGHT);
    this.pfW = OSU_WIDTH * this.scale;
    this.pfH = OSU_HEIGHT * this.scale;
    this.pfX = (canvasW - this.pfW) * 0.5;
    this.pfY = (canvasH - this.pfH) * 0.5;
  }

  private osuToCanvas(ox: number, oy: number): Vec2 {
    return {
      x: this.pfX + ox * this.scale,
      y: this.pfY + oy * this.scale,
    };
  }

  private getObjectRenderPos(obj: HitObject, hardRock: boolean): Vec2 {
    return {
      x: obj.stackedX,
      y: hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY,
    };
  }

  /**
   * Binary search returning first index whose endTime >= minEndTime.
   */
  private findVisibleStartIndex(hitObjects: HitObject[], minEndTime: number): number {
    let lo = 0;
    let hi = hitObjects.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (hitObjects[mid].endTime < minEndTime) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Offscreen pre-baked slider body cache (avoids recomputing heavy rounded strokes every frame).
   */
  private getOrBakeSlider(
    obj: HitObject,
    radius: number,
    comboColor: string,
    hardRock: boolean,
  ): SliderCacheEntry | null {
    if (!obj.path || obj.path.length < 2) return null;

    if (
      Math.abs(this.lastCacheScale - this.scale) > 0.01 ||
      this.lastCacheHR !== hardRock
    ) {
      this.sliderCache.clear();
      this.lastCacheScale = this.scale;
      this.lastCacheHR = hardRock;
    }

    const existing = this.sliderCache.get(obj.index);
    if (existing) return existing;

    const rPx = radius * this.scale;
    const pad = Math.ceil(rPx + 6);
    const ox = obj.stackedX - obj.x;
    const oy = obj.stackedY - obj.y;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of obj.path) {
      const px = (p.x + ox) * this.scale;
      const py = (hardRock ? OSU_HEIGHT - (p.y + oy) : p.y + oy) * this.scale;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }

    const width = Math.max(8, Math.ceil(maxX - minX + pad * 2));
    const height = Math.max(8, Math.ceil(maxY - minY + pad * 2));
    const offsetX = minX - pad;
    const offsetY = minY - pad;

    const off = document.createElement('canvas');
    off.width = Math.min(2048, width);
    off.height = Math.min(2048, height);
    const octx = off.getContext('2d');
    if (!octx) return null;

    const sx = off.width / width;
    const sy = off.height / height;
    octx.save();
    octx.scale(sx, sy);
    octx.lineCap = 'round';
    octx.lineJoin = 'round';

    octx.beginPath();
    for (let i = 0; i < obj.path.length; i++) {
      const p = obj.path[i];
      const px = (p.x + ox) * this.scale - offsetX;
      const py = (hardRock ? OSU_HEIGHT - (p.y + oy) : p.y + oy) * this.scale - offsetY;
      if (i === 0) octx.moveTo(px, py);
      else octx.lineTo(px, py);
    }

    // Outer subtle dark halo for crisp contrast
    octx.strokeStyle = 'rgba(0,0,0,0.45)';
    octx.lineWidth = rPx * 2.02;
    octx.stroke();

    // Slider border
    octx.strokeStyle = this.skin.config.sliderBorderColor || 'rgba(255,255,255,0.86)';
    octx.lineWidth = rPx * 1.88;
    octx.stroke();

    // Slider inner track fill
    const trackBase = this.skin.config.sliderTrackOverride || comboColor;
    octx.strokeStyle = hexToRgba(trackBase, 0.42);
    octx.lineWidth = rPx * 1.62;
    octx.stroke();

    // Inner depth sheen
    octx.strokeStyle = 'rgba(10, 14, 22, 0.46)';
    octx.lineWidth = rPx * 1.52;
    octx.stroke();

    octx.restore();

    if (this.sliderCache.size >= this.maxSliderCacheEntries) {
      const oldest = this.sliderCache.keys().next().value;
      if (oldest !== undefined) this.sliderCache.delete(oldest);
    }
    const entry: SliderCacheEntry = {
      canvas: off,
      offsetX,
      offsetY,
      width,
      height,
      scale: this.scale,
      hardRock,
    };
    this.sliderCache.set(obj.index, entry);
    return entry;
  }

  public renderFrame(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    timeMs: number,
    settings: RenderSettings,
  ): ActiveGameplayState {
    this.updatePlayfieldGeometry(canvasW, canvasH);

    // Handle seek jump cleanly
    if (this.lastRenderTimeMs < 0 || timeMs < this.lastRenderTimeMs - 120 || timeMs > this.lastRenderTimeMs + 500) {
      this.trails.clear();
      this.ripples = [];
    }
    this.lastRenderTimeMs = timeMs;

    // 1. Background layer
    this.drawBackground(ctx, canvasW, canvasH, settings.backgroundDim);

    const emptyState: ActiveGameplayState = {
      time: timeMs,
      score: 0,
      combo: 0,
      maxCombo: 0,
      accuracy: 1,
      count300: 0,
      count100: 0,
      count50: 0,
      countMiss: 0,
      hp: 1,
      recentHitOffsets: [],
      activePointers: [],
      k1Pressed: false,
      k2Pressed: false,
      k1Count: 0,
      k2Count: 0,
    };

    if (!this.map || !this.diff) {
      this.drawEmptyStage(ctx, canvasW, canvasH);
      return emptyState;
    }

    const hardRock = settings.mods.includes('HR');
    const hidden = settings.mods.includes('HD');
    const flashlight = settings.mods.includes('FL');
    const { preempt, fadeIn, circleRadius } = this.diff;
    const hitObjects = this.map.hitObjects;
    const comboColors = this.getComboColors();
    const useRealReplay =
      settings.useReplay && this.replay !== null && this.replay.frames.length > 0;

    // 2. Subtle playfield boundary guide (studio minimal framing)
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.04)';
    ctx.lineWidth = 1;
    ctx.strokeRect(this.pfX, this.pfY, this.pfW, this.pfH);
    ctx.restore();

    // 3. Collect active objects via binary search
    const fadeOutTail = 280;
    const startIdx = this.findVisibleStartIndex(hitObjects, timeMs - fadeOutTail);
    const visibleObjects: HitObject[] = [];
    for (let i = startIdx; i < hitObjects.length; i++) {
      const obj = hitObjects[i];
      if (obj.time - preempt > timeMs) break;
      visibleObjects.push(obj);
    }

    // 4. Follow points between consecutive visible objects
    if (settings.showFollowPoints) {
      this.drawFollowPoints(ctx, visibleObjects, timeMs, preempt, hardRock);
    }

    // 5. Render visible objects in reverse chronological order (oldest on top)
    for (let i = visibleObjects.length - 1; i >= 0; i--) {
      const obj = visibleObjects[i];
      const color = comboColors[obj.comboIndex % comboColors.length];
      if (obj.type === 'spinner') {
        this.drawSpinner(ctx, obj, timeMs, canvasW, canvasH);
      } else if (obj.type === 'slider') {
        this.drawSlider(ctx, obj, timeMs, preempt, fadeIn, circleRadius, color, hardRock, hidden, settings.snakingSliders);
      } else {
        this.drawHitCircle(ctx, obj, timeMs, preempt, fadeIn, circleRadius, color, hardRock, hidden);
      }
    }

    // 6. Compute active gameplay stats (score, combo, acc, HP, UR bars)
    const state = this.computeGameplayState(timeMs);

    // 7. Hit bursts (300/100/50/Miss)
    if (settings.showHitBursts) {
      this.drawHitBursts(ctx, timeMs, hardRock);
    }

    // 8. Cursor(s) & Trails (real multi-touch replay OR Auto bot)
    let pointers: Array<{ id: number; x: number; y: number; down: boolean }> = [];
    if (useRealReplay && this.replay) {
      pointers = sampleReplayPointers(this.replay, timeMs, hardRock);
      state.k1Pressed = pointers.some((p) => p.down && p.id % 2 === 0);
      state.k2Pressed = pointers.some((p) => p.down && p.id % 2 === 1);
    } else {
      const auto = sampleAutoCursor(hitObjects, timeMs, hardRock);
      pointers = [{ id: 0, x: auto.x, y: auto.y, down: auto.down }];
      state.k1Pressed = auto.k1;
      state.k2Pressed = auto.k2;
      if (auto.tapIndex !== this.lastTapIndex && auto.down) {
        if (auto.k1) this.k1Count++;
        if (auto.k2) this.k2Count++;
        this.lastTapIndex = auto.tapIndex;
      }
    }
    state.activePointers = pointers;
    state.k1Count = this.k1Count;
    state.k2Count = this.k2Count;

    // 9. Flashlight mod overlay (if enabled)
    if (flashlight && pointers.length > 0) {
      const focus = this.osuToCanvas(pointers[0].x, pointers[0].y);
      this.drawFlashlightMask(ctx, canvasW, canvasH, focus.x, focus.y);
    }

    // 10. Touch ripples & multi-touch cursors with smooth trails
    this.drawPointers(ctx, pointers, timeMs, settings);

    // 11. Studio Gameplay HUD
    if (settings.showHud) {
      this.drawHud(ctx, canvasW, canvasH, state, settings, useRealReplay);
    }

    // 12. Key Overlay
    if (settings.showKeyOverlay) {
      this.drawKeyOverlay(ctx, canvasW, canvasH, state);
    }

    // 13. Hit Error Bar (UR)
    if (settings.showHitErrorBar) {
      this.drawHitErrorBar(ctx, canvasW, canvasH, state.recentHitOffsets, timeMs);
    }

    return state;
  }

  private drawBackground(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    dim: number,
  ): void {
    ctx.fillStyle = '#080B10';
    ctx.fillRect(0, 0, w, h);

    if (this.bgImage && this.bgImage.naturalWidth > 0) {
      const iw = this.bgImage.naturalWidth;
      const ih = this.bgImage.naturalHeight;
      const ratio = Math.max(w / iw, h / ih);
      const dw = iw * ratio;
      const dh = ih * ratio;
      ctx.drawImage(this.bgImage, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
    } else {
      // Subtle studio radial atmosphere when beatmap has no background
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.65);
      grad.addColorStop(0, '#182032');
      grad.addColorStop(0.6, '#0E131D');
      grad.addColorStop(1, '#080B10');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // Apply user background dim
    const clampedDim = Math.max(0, Math.min(0.98, dim));
    ctx.fillStyle = `rgba(8, 11, 16, ${clampedDim})`;
    ctx.fillRect(0, 0, w, h);
  }

  private drawEmptyStage(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    // Crisp architectural grid crosshair
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.03)';
    ctx.lineWidth = 1;
    const step = Math.max(36, Math.round(w / 24));
    for (let x = step; x < w; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = step; y < h; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawFollowPoints(
    ctx: CanvasRenderingContext2D,
    visible: HitObject[],
    timeMs: number,
    preempt: number,
    hardRock: boolean,
  ): void {
    if (!this.map || visible.length < 2) return;
    ctx.save();
    for (let i = 0; i < visible.length - 1; i++) {
      const a = visible[i];
      const b = visible[i + 1];
      if (a.type === 'spinner' || b.type === 'spinner' || b.newCombo) continue;
      const startPos =
        a.type === 'slider' ? getSliderBallPosition(a, a.endTime, hardRock) : this.getObjectRenderPos(a, hardRock);
      const endPos = this.getObjectRenderPos(b, hardRock);
      const dx = endPos.x - startPos.x;
      const dy = endPos.y - startPos.y;
      const len = Math.hypot(dx, dy);
      if (len < 36) continue;

      const dotStep = 32;
      const numDots = Math.floor((len - 32) / dotStep);
      for (let d = 1; d <= numDots; d++) {
        const frac = (d * dotStep) / len;
        const px = startPos.x + dx * frac;
        const py = startPos.y + dy * frac;
        const fadeStart = a.endTime + (b.time - a.endTime) * frac - preempt * 0.65;
        if (timeMs < fadeStart || timeMs > b.time) continue;
        const alpha = Math.min(0.45, Math.max(0, (timeMs - fadeStart) / 220)) * Math.min(1, (b.time - timeMs) / 140);
        if (alpha <= 0.01) continue;
        const c = this.osuToCanvas(px, py);
        ctx.fillStyle = `rgba(230,235,245,${alpha})`;
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.max(1.8, 2.8 * this.scale), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawHitCircle(
    ctx: CanvasRenderingContext2D,
    obj: HitObject,
    timeMs: number,
    preempt: number,
    fadeIn: number,
    radius: number,
    color: string,
    hardRock: boolean,
    hidden: boolean,
  ): void {
    const dt = obj.time - timeMs;
    if (dt > preempt || dt < -260) return;

    let alpha = 1;
    let expand = 1;
    if (dt > 0) {
      alpha = Math.min(1, (preempt - dt) / Math.max(1, fadeIn));
      if (hidden) {
        const hdStart = preempt * 0.6;
        const hdDur = preempt * 0.3;
        if (dt < hdStart) {
          alpha *= Math.max(0, (dt - (hdStart - hdDur)) / Math.max(1, hdDur));
        }
      }
    } else {
      const since = -dt;
      alpha = Math.max(0, 1 - since / 220);
      expand = 1 + (since / 220) * 0.42;
    }

    if (alpha <= 0.005) return;

    const pos = this.osuToCanvas(obj.stackedX, hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY);
    const rPx = radius * this.scale * expand;

    ctx.save();
    ctx.globalAlpha = alpha;

    this.drawCircleBody(ctx, pos.x, pos.y, rPx, color, obj.comboNumber);

    // Approach circle (hidden in HD after fade-in)
    if (dt > 0 && !hidden) {
      const frac = dt / Math.max(1, preempt);
      const approachScale = 1 + frac * 2.3;
      const arPx = radius * this.scale * approachScale;
      const approachImg = this.skin.images['approachcircle'];
      if (approachImg) {
        ctx.save();
        // Slight tint via ring overlay
        ctx.drawImage(approachImg, pos.x - arPx, pos.y - arPx, arPx * 2, arPx * 2);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, arPx, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.8, 3.2 * this.scale);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  private drawCircleBody(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rPx: number,
    color: string,
    comboNumber: number,
  ): void {
    const baseImg = this.skin.images['hitcircle'];
    const overlayImg = this.skin.images['hitcircleoverlay'];

    if (baseImg) {
      ctx.save();
      ctx.drawImage(baseImg, cx - rPx, cy - rPx, rPx * 2, rPx * 2);
      // Soft combo tint ring inside circle
      ctx.beginPath();
      ctx.arc(cx, cy, rPx * 0.88, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(color, 0.42);
      ctx.fill();
      if (overlayImg) {
        ctx.drawImage(overlayImg, cx - rPx, cy - rPx, rPx * 2, rPx * 2);
      }
      ctx.restore();
    } else {
      // Studio crisp layered vector hitcircle
      ctx.beginPath();
      ctx.arc(cx, cy, rPx * 0.96, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(10,14,22,0.72)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, rPx * 0.86, 0, Math.PI * 2);
      const grad = ctx.createRadialGradient(cx, cy - rPx * 0.25, rPx * 0.1, cx, cy, rPx * 0.9);
      grad.addColorStop(0, hexToRgba(color, 0.95));
      grad.addColorStop(1, hexToRgba(color, 0.62));
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, rPx * 0.92, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = Math.max(2, rPx * 0.11);
      ctx.stroke();
    }

    // Combo number (skin digits or crisp geometric typography)
    const numStr = String(comboNumber);
    const digitImg = numStr.length === 1 ? this.skin.images[`default-${numStr}`] : undefined;
    if (digitImg && numStr.length === 1) {
      const dh = rPx * 0.92;
      const aspect =
        digitImg instanceof HTMLImageElement
          ? digitImg.naturalWidth / Math.max(1, digitImg.naturalHeight)
          : digitImg.width / Math.max(1, digitImg.height);
      const dw = dh * aspect;
      ctx.drawImage(digitImg, cx - dw * 0.5, cy - dh * 0.5, dw, dh);
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.max(11, Math.round(rPx * 0.82))}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 4;
      ctx.fillText(numStr, cx, cy + rPx * 0.04);
      ctx.shadowBlur = 0;
    }
  }

  private drawSlider(
    ctx: CanvasRenderingContext2D,
    obj: HitObject,
    timeMs: number,
    preempt: number,
    fadeIn: number,
    radius: number,
    color: string,
    hardRock: boolean,
    hidden: boolean,
    snaking: boolean,
  ): void {
    const dt = obj.time - timeMs;
    if (dt > preempt || timeMs > obj.endTime + 260) return;

    let alpha = 1;
    if (dt > 0) {
      alpha = Math.min(1, (preempt - dt) / Math.max(1, fadeIn));
      if (hidden) {
        const hdStart = preempt * 0.55;
        if (dt < hdStart) alpha = Math.max(0.28, alpha * (0.28 + 0.72 * (dt / Math.max(1, hdStart))));
      }
    } else if (timeMs > obj.endTime) {
      alpha = Math.max(0, 1 - (timeMs - obj.endTime) / 240);
    } else if (hidden) {
      const span = Math.max(1, obj.endTime - obj.time);
      alpha = Math.max(0.08, 1 - (timeMs - obj.time) / span);
    }

    if (alpha <= 0.005) return;

    ctx.save();
    ctx.globalAlpha = alpha;

    // 1. Slider body (pre-baked offscreen canvas when fully snaked, dynamic clip/stroke while snaking)
    const snakeProgress =
      snaking && dt > 0 ? Math.min(1, (preempt - dt) / Math.max(1, fadeIn * 0.85)) : 1;

    if (snakeProgress >= 0.99 || !obj.path) {
      const cached = this.getOrBakeSlider(obj, radius, color, hardRock);
      if (cached) {
        ctx.drawImage(
          cached.canvas,
          this.pfX + cached.offsetX,
          this.pfY + cached.offsetY,
          cached.width,
          cached.height,
        );
      }
    } else if (obj.path.length >= 2) {
      const rPx = radius * this.scale;
      const ox = obj.stackedX - obj.x;
      const oy = obj.stackedY - obj.y;
      const maxIdx = Math.max(1, Math.floor((obj.path.length - 1) * snakeProgress));

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i <= maxIdx; i++) {
        const p = obj.path[i];
        const cp = this.osuToCanvas(p.x + ox, hardRock ? OSU_HEIGHT - (p.y + oy) : p.y + oy);
        if (i === 0) ctx.moveTo(cp.x, cp.y);
        else ctx.lineTo(cp.x, cp.y);
      }
      ctx.strokeStyle = this.skin.config.sliderBorderColor || 'rgba(255,255,255,0.84)';
      ctx.lineWidth = rPx * 1.88;
      ctx.stroke();

      ctx.strokeStyle = hexToRgba(color, 0.42);
      ctx.lineWidth = rPx * 1.62;
      ctx.stroke();

      ctx.strokeStyle = 'rgba(10, 14, 22, 0.46)';
      ctx.lineWidth = rPx * 1.52;
      ctx.stroke();
    }

    // 2. Slider ticks
    if (obj.ticks && timeMs <= obj.endTime) {
      const ox = obj.stackedX - obj.x;
      const oy = obj.stackedY - obj.y;
      for (const tick of obj.ticks) {
        if (tick.time < timeMs) continue;
        if (tick.time - timeMs > (obj.slideDuration ?? 1000) * 1.1) continue;
        const tp = this.osuToCanvas(tick.x + ox, hardRock ? OSU_HEIGHT - (tick.y + oy) : tick.y + oy);
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        ctx.arc(tp.x, tp.y, Math.max(2.2, 3.6 * this.scale), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3. Repeat arrows (reverse arrows)
    const slides = obj.slides ?? 1;
    if (slides > 1 && obj.path && obj.pathLengths && obj.totalPathLength && timeMs <= obj.endTime) {
      const slideDur = obj.slideDuration ?? (obj.endTime - obj.time) / slides;
      const curSpan = Math.max(0, Math.floor((timeMs - obj.time) / Math.max(1, slideDur)));
      const ox = obj.stackedX - obj.x;
      const oy = obj.stackedY - obj.y;

      const drawReverse = (atEnd: boolean) => {
        const pt = sampleSliderPath(obj.path!, obj.pathLengths!, obj.totalPathLength!, atEnd ? 1 : 0);
        const prev = sampleSliderPath(
          obj.path!,
          obj.pathLengths!,
          obj.totalPathLength!,
          atEnd ? 0.94 : 0.06,
        );
        const cp = this.osuToCanvas(pt.x + ox, hardRock ? OSU_HEIGHT - (pt.y + oy) : pt.y + oy);
        const pr = this.osuToCanvas(prev.x + ox, hardRock ? OSU_HEIGHT - (prev.y + oy) : prev.y + oy);
        const angle = Math.atan2(pr.y - cp.y, pr.x - cp.x);
        const pulse = 1 + 0.08 * Math.sin(timeMs * 0.015);
        const sz = radius * this.scale * 0.48 * pulse;

        ctx.save();
        ctx.translate(cp.x, cp.y);
        ctx.rotate(angle);
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = Math.max(2, sz * 0.22);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(-sz * 0.4, -sz * 0.6);
        ctx.lineTo(sz * 0.45, 0);
        ctx.lineTo(-sz * 0.4, sz * 0.6);
        ctx.stroke();
        ctx.restore();
      };

      if (curSpan < slides - 1) drawReverse(curSpan % 2 === 0);
    }

    // 4. Slider head circle & approach circle (before slider starts)
    if (dt >= -10) {
      const head = this.osuToCanvas(obj.stackedX, hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY);
      const rPx = radius * this.scale;
      this.drawCircleBody(ctx, head.x, head.y, rPx, color, obj.comboNumber);
      if (dt > 0 && !hidden) {
        const approachScale = 1 + (dt / Math.max(1, preempt)) * 2.3;
        ctx.beginPath();
        ctx.arc(head.x, head.y, rPx * approachScale, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.8, 3.2 * this.scale);
        ctx.stroke();
      }
    }

    // 5. Active slider ball + follow circle
    if (timeMs >= obj.time && timeMs <= obj.endTime) {
      const ballOsu = getSliderBallPosition(obj, timeMs, hardRock);
      const ball = this.osuToCanvas(ballOsu.x, ballOsu.y);
      const rPx = radius * this.scale;

      // Follow circle
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, rPx * 1.95, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = Math.max(1.6, 2.4 * this.scale);
      ctx.stroke();

      const ballImg = this.skin.images['sliderb0'];
      if (ballImg) {
        ctx.drawImage(ballImg, ball.x - rPx * 0.9, ball.y - rPx * 0.9, rPx * 1.8, rPx * 1.8);
      } else {
        ctx.beginPath();
        ctx.arc(ball.x, ball.y, rPx * 0.85, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = Math.max(2, 3 * this.scale);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  private drawSpinner(
    ctx: CanvasRenderingContext2D,
    obj: HitObject,
    timeMs: number,
    canvasW: number,
    canvasH: number,
  ): void {
    if (timeMs < obj.time - 300 || timeMs > obj.endTime + 250) return;
    const dur = Math.max(1, obj.endTime - obj.time);
    const prog = Math.max(0, Math.min(1, (timeMs - obj.time) / dur));
    const alpha =
      timeMs < obj.time
        ? Math.min(1, (timeMs - (obj.time - 300)) / 300)
        : timeMs > obj.endTime
          ? Math.max(0, 1 - (timeMs - obj.endTime) / 250)
          : 1;

    const cx = canvasW * 0.5;
    const cy = canvasH * 0.5;
    const outerR = Math.min(canvasW, canvasH) * 0.34;
    const innerR = outerR * (1 - prog * 0.88);

    ctx.save();
    ctx.globalAlpha = alpha;

    // Outer frame ring
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Closing approach ring
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.strokeStyle = '#E84A7F';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // Spinning rotor spokes
    const angle = (timeMs - obj.time) * 0.018;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    for (let i = 0; i < 4; i++) {
      ctx.rotate(Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(16, 0);
      ctx.lineTo(outerR * 0.52, 0);
      ctx.strokeStyle = 'rgba(230,235,245,0.45)';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${Math.max(12, Math.round(outerR * 0.14))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SPIN', cx, cy + outerR * 0.65);

    ctx.restore();
  }

  private drawHitBursts(
    ctx: CanvasRenderingContext2D,
    timeMs: number,
    hardRock: boolean,
  ): void {
    if (!this.map) return;
    const windowMs = 420;
    const objs = this.map.hitObjects;

    for (let i = 0; i < this.judgementEvents.length; i++) {
      const ev = this.judgementEvents[i];
      const dt = timeMs - ev.time;
      if (dt < 0 || dt > windowMs) continue;
      if (ev.judgement === 300 && dt > 240) continue; // Keep studio view super clean on 300s

      const obj = objs[i];
      if (!obj) continue;
      const pos =
        obj.type === 'slider'
          ? this.osuToCanvas(
              getSliderBallPosition(obj, obj.endTime, hardRock).x,
              getSliderBallPosition(obj, obj.endTime, hardRock).y,
            )
          : this.osuToCanvas(obj.stackedX, hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY);

      const alpha = Math.max(0, 1 - dt / (ev.judgement === 300 ? 240 : windowMs));
      const scalePop = 0.85 + Math.sin(Math.min(1, dt / 120) * Math.PI * 0.5) * 0.25;
      const skinKey = `hit${ev.judgement}`;
      const img = this.skin.images[skinKey];

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(pos.x, pos.y);
      ctx.scale(scalePop, scalePop);

      if (img) {
        const s = 42 * this.scale;
        ctx.drawImage(img, -s, -s, s * 2, s * 2);
      } else {
        const color =
          ev.judgement === 300
            ? '#56B6C2'
            : ev.judgement === 100
              ? '#4ADE80'
              : ev.judgement === 50
                ? '#FBBF24'
                : '#F43F5E';
        const label = ev.judgement === 0 ? 'X' : String(ev.judgement);
        ctx.font = `700 ${Math.max(12, Math.round(20 * this.scale))}px "JetBrains Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = color;
        ctx.fillText(label, 0, -dt * 0.03);
      }
      ctx.restore();
    }
  }

  private drawFlashlightMask(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    fx: number,
    fy: number,
  ): void {
    const r = Math.min(w, h) * 0.22;
    const g = ctx.createRadialGradient(fx, fy, r * 0.5, fx, fy, r * 1.4);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.7, 'rgba(0,0,0,0.82)');
    g.addColorStop(1, 'rgba(0,0,0,0.98)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  private drawPointers(
    ctx: CanvasRenderingContext2D,
    pointers: Array<{ id: number; x: number; y: number; down: boolean }>,
    timeMs: number,
    settings: RenderSettings,
  ): void {
    const maxTrail = Math.max(0, settings.cursorTrailLength);
    const trailDurationMs = 120 + maxTrail * 7;

    // Record current points
    for (const p of pointers) {
      const cp = this.osuToCanvas(p.x, p.y);
      let list = this.trails.get(p.id);
      if (!list) {
        list = [];
        this.trails.set(p.id, list);
      }
      const prev = list[list.length - 1];
      if (!prev || Math.hypot(cp.x - prev.x, cp.y - prev.y) > 1.5 || timeMs - prev.time > 14) {
        list.push({ x: cp.x, y: cp.y, time: timeMs, pointerId: p.id });
      }
      if (p.down && settings.showTouchRipples && (!prev || Math.hypot(cp.x - prev.x, cp.y - prev.y) > 6)) {
        this.ripples.push({ x: cp.x, y: cp.y, time: timeMs });
      }
    }

    // Prune stale trail points
    for (const [pid, list] of this.trails.entries()) {
      const pruned = list.filter((pt) => timeMs - pt.time <= trailDurationMs && timeMs >= pt.time);
      if (pruned.length === 0) this.trails.delete(pid);
      else this.trails.set(pid, pruned);
    }

    // Prune & draw touch ripples
    this.ripples = this.ripples.filter((r) => timeMs - r.time < 280 && timeMs >= r.time);
    for (const r of this.ripples) {
      const frac = (timeMs - r.time) / 280;
      ctx.save();
      ctx.globalAlpha = (1 - frac) * 0.35;
      ctx.beginPath();
      ctx.arc(r.x, r.y, (10 + frac * 34) * this.scale, 0, Math.PI * 2);
      ctx.strokeStyle = '#E84A7F';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // Draw smooth tapered cursor trails
    if (maxTrail > 0) {
      for (const [pid, list] of this.trails.entries()) {
        if (list.length < 2) continue;
        const trailColor = pid === 0 ? '#E84A7F' : pid === 1 ? '#56B6C2' : '#E5C07B';
        for (let i = 1; i < list.length; i++) {
          const a = list[i - 1];
          const b = list[i];
          const age = 1 - (timeMs - b.time) / trailDurationMs;
          if (age <= 0) continue;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = hexToRgba(trailColor, age * 0.55);
          ctx.lineWidth = Math.max(1, age * 11 * settings.cursorSize * this.scale * 0.75);
          ctx.lineCap = 'round';
          ctx.stroke();
        }
      }
    }

    // Draw active cursors
    const cursorImg = this.skin.images['cursor'];
    for (const p of pointers) {
      const cp = this.osuToCanvas(p.x, p.y);
      const sz = 22 * settings.cursorSize * Math.max(0.75, this.scale * 0.85) * (p.down ? 1.15 : 1);

      ctx.save();
      ctx.translate(cp.x, cp.y);
      if (cursorImg && p.id === 0) {
        ctx.drawImage(cursorImg, -sz, -sz, sz * 2, sz * 2);
      } else {
        const ringColor = p.id === 0 ? '#E84A7F' : p.id === 1 ? '#56B6C2' : '#E5C07B';
        ctx.beginPath();
        ctx.arc(0, 0, sz * 0.62, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fill();
        ctx.lineWidth = Math.max(2, sz * 0.18);
        ctx.strokeStyle = ringColor;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, sz * 0.18, 0, Math.PI * 2);
        ctx.fillStyle = ringColor;
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private computeGameplayState(timeMs: number): ActiveGameplayState {
    let score = 0;
    let combo = 0;
    let maxCombo = 0;
    let count300 = 0;
    let count100 = 0;
    let count50 = 0;
    let countMiss = 0;
    let hp = 1.0;
    const recent: Array<{ time: number; offset: number; judgement: 300 | 100 | 50 | 0 }> = [];

    for (let i = 0; i < this.judgementEvents.length; i++) {
      const ev = this.judgementEvents[i];
      if (ev.time > timeMs) break;
      score = ev.score;
      combo = ev.combo;
      if (combo > maxCombo) maxCombo = combo;
      if (ev.judgement === 300) {
        count300++;
        hp = Math.min(1, hp + 0.04);
      } else if (ev.judgement === 100) {
        count100++;
        hp = Math.min(1, hp + 0.015);
      } else if (ev.judgement === 50) {
        count50++;
        hp = Math.max(0.05, hp - 0.02);
      } else {
        countMiss++;
        hp = Math.max(0, hp - 0.09);
      }
      if (timeMs - ev.time < 4200) {
        recent.push({ time: ev.time, offset: ev.offset, judgement: ev.judgement });
      }
    }

    const total = count300 + count100 + count50 + countMiss;
    const accuracy =
      total > 0 ? (count300 * 300 + count100 * 100 + count50 * 50) / (total * 300) : 1;

    return {
      time: timeMs,
      score,
      combo,
      maxCombo,
      accuracy,
      count300,
      count100,
      count50,
      countMiss,
      hp,
      recentHitOffsets: recent,
      activePointers: [],
      k1Pressed: false,
      k2Pressed: false,
      k1Count: 0,
      k2Count: 0,
    };
  }

  private drawHud(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: ActiveGameplayState,
    settings: RenderSettings,
    useRealReplay: boolean,
  ): void {
    const pad = Math.round(Math.max(16, w * 0.022));
    const baseFont = Math.max(12, Math.round(h * 0.026));

    // Top-left HP bar (slim minimalist bar)
    const hpW = Math.min(280, w * 0.24);
    const hpH = 6;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(pad, pad, hpW, hpH);
    ctx.fillStyle = state.hp > 0.35 ? '#E6EBF5' : '#F43F5E';
    ctx.fillRect(pad, pad, hpW * state.hp, hpH);

    // Subtle map title & player line under HP bar
    if (this.map) {
      ctx.fillStyle = 'rgba(230,235,245,0.88)';
      ctx.font = `600 ${Math.max(11, Math.round(baseFont * 0.72))}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`${this.map.metadata.artist} — ${this.map.metadata.title}`, pad, pad + 14);

      const playerLabel =
        useRealReplay && this.replay ? `Replay: ${this.replay.playerName}` : 'Auto';
      ctx.fillStyle = 'rgba(142,155,178,0.85)';
      ctx.font = `500 ${Math.max(10, Math.round(baseFont * 0.58))}px "JetBrains Mono", monospace`;
      ctx.fillText(
        `[${this.map.metadata.version}] · ${playerLabel}${settings.mods.length ? ` · +${settings.mods.join('')}` : ''}`,
        pad,
        pad + 14 + Math.round(baseFont * 0.92),
      );
    }

    // Top-right Score & Accuracy
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${Math.round(baseFont * 1.48)}px "JetBrains Mono", monospace`;
    ctx.fillText(String(state.score).padStart(8, '0'), w - pad, pad - 2);

    ctx.fillStyle = 'rgba(230,235,245,0.9)';
    ctx.font = `500 ${Math.round(baseFont * 0.85)}px "JetBrains Mono", monospace`;
    ctx.fillText(`${(state.accuracy * 100).toFixed(2)}%`, w - pad, pad + Math.round(baseFont * 1.62));

    // Bottom-left Combo
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(baseFont * 1.9)}px "JetBrains Mono", monospace`;
    ctx.fillText(`${state.combo}x`, pad, h - pad);

    // Song progress hairline along very top edge
    if (this.map) {
      const p = Math.max(0, Math.min(1, state.time / Math.max(1, this.map.metadata.duration)));
      ctx.fillStyle = 'rgba(255,255,255,0.1)';
      ctx.fillRect(0, 0, w, 3);
      ctx.fillStyle = '#E84A7F';
      ctx.fillRect(0, 0, w * p, 3);
    }
  }

  private drawKeyOverlay(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: ActiveGameplayState,
  ): void {
    const pad = Math.round(Math.max(16, w * 0.022));
    const box = Math.max(30, Math.round(h * 0.056));
    const gap = 6;
    const x = w - pad - box;
    const yBase = h * 0.5 - box - gap * 0.5;

    const drawKey = (label: string, y: number, active: boolean, count: number) => {
      ctx.save();
      ctx.fillStyle = active ? 'rgba(232,74,127,0.88)' : 'rgba(18,23,33,0.72)';
      ctx.strokeStyle = active ? '#E84A7F' : 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x, y, box, box, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${Math.max(10, Math.round(box * 0.34))}px "JetBrains Mono", monospace`;
      ctx.fillText(count > 0 ? String(count) : label, x + box * 0.5, y + box * 0.5);
      ctx.restore();
    };

    drawKey('K1', yBase, state.k1Pressed, state.k1Count);
    drawKey('K2', yBase + box + gap, state.k2Pressed, state.k2Count);
  }

  private drawHitErrorBar(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    recent: Array<{ time: number; offset: number; judgement: 300 | 100 | 50 | 0 }>,
    timeMs: number,
  ): void {
    const barW = Math.min(240, w * 0.28);
    const barH = 4;
    const x = (w - barW) * 0.5;
    const y = h - Math.max(18, h * 0.035);
    const maxWindow = this.diff?.hitWindow50 ?? 140;

    ctx.save();
    ctx.fillStyle = 'rgba(251,191,36,0.35)';
    ctx.fillRect(x, y, barW, barH);
    const w100 = ((this.diff?.hitWindow100 ?? 90) / maxWindow) * barW;
    ctx.fillStyle = 'rgba(74,222,128,0.45)';
    ctx.fillRect((w - w100) * 0.5, y, w100, barH);
    const w300 = ((this.diff?.hitWindow300 ?? 45) / maxWindow) * barW;
    ctx.fillStyle = 'rgba(86,182,194,0.85)';
    ctx.fillRect((w - w300) * 0.5, y, w300, barH);

    // Center tick
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(w * 0.5 - 1, y - 4, 2, barH + 8);

    // Hit error ticks
    for (const ev of recent) {
      const age = 1 - (timeMs - ev.time) / 4200;
      if (age <= 0) continue;
      const frac = Math.max(-1, Math.min(1, ev.offset / maxWindow));
      const tx = w * 0.5 + frac * barW * 0.5;
      ctx.fillStyle =
        ev.judgement === 300
          ? `rgba(86,182,194,${age})`
          : ev.judgement === 100
            ? `rgba(74,222,128,${age})`
            : `rgba(251,191,36,${age})`;
      ctx.fillRect(tx - 1, y - 6, 2, barH + 12);
    }
    ctx.restore();
  }
}
