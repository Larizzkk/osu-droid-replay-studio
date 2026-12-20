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
} from '../types/osu';

interface SliderCacheEntry {
  canvas: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

interface TrailPoint {
  x: number;
  y: number;
  time: number;
}

interface RippleEffect {
  x: number;
  y: number;
  time: number;
}

interface JudgementEvent {
  time: number;
  judgement: 300 | 100 | 50 | 0;
  burstKey: 'hit300' | 'hit300g' | 'hit300k' | 'hit100' | 'hit100k' | 'hit50' | 'hit0';
  offset: number;
  score: number;
  combo: number;
  // Precomputed prefix sums for O(log N) state lookup per frame
  count300: number;
  count100: number;
  count50: number;
  countMiss: number;
  maxCombo: number;
  hp: number;
}

const OSU_WIDTH = 512;
const OSU_HEIGHT = 384;

export interface RenderTimeline {
  introMs: number;
  mapDurationMs: number;
  outroMs: number;
  totalMs: number;
}

export function getRenderTimeline(
  map: BeatmapData | null,
  settings: Pick<RenderSettings, 'includeIntro' | 'includeOutro'>,
): RenderTimeline {
  const introMs = settings.includeIntro ? 2800 : 0;
  const mapDurationMs = map ? Math.max(3000, map.metadata.duration) : 0;
  const outroMs = settings.includeOutro ? 4200 : 0;
  return {
    introMs,
    mapDurationMs,
    outroMs,
    totalMs: introMs + mapDurationMs + outroMs,
  };
}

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
  if (!Number.isFinite(num)) return `rgba(244,169,196,${alpha})`;
  return `rgba(${(num >> 16) & 255},${(num >> 8) & 255},${num & 255},${alpha})`;
}

/**
 * High-performance from-scratch osu!droid Canvas 2D renderer.
 * Optimizations:
 * - Pre-baked dimmed background canvas (single blit per frame)
 * - Pre-baked combo-tinted hitcircle & approachcircle sprite caches (zero shadowBlur, zero per-frame gradients)
 * - Offscreen slider body cache (LRU 180) + O(log N) binary-search visible window
 * - Prefix-summed judgement timeline (O(log N) HUD stats & hit bursts per frame)
 * - In-place trail ring trimming (zero per-frame array filter allocations)
 * - Exact osu!/osu!droid Hidden (HD) fade timings, multi-digit skin numbers, HR vertical flip, FL mask
 */
export class OsuReplayRenderer {
  private map: BeatmapData | null = null;
  private replay: ReplayData | null = null;
  private skin: SkinAssets;
  private bgImage: HTMLImageElement | null = null;
  private diff: ComputedDifficulty | null = null;
  private judgementEvents: JudgementEvent[] = [];

  // Offscreen caches
  private bgCache: HTMLCanvasElement | null = null;
  private bgCacheW = 0;
  private bgCacheH = 0;
  private bgCacheDim = -1;
  private bgCacheImg: HTMLImageElement | null = null;

  private sliderCache = new Map<number, SliderCacheEntry>();
  private lastCacheScale = 0;
  private lastCacheHR = false;
  private lastSkinId = '';
  private lastSkinImageCount = -1;
  private maxSliderCacheEntries = 280;

  private circleSpriteCache = new Map<string, HTMLCanvasElement>();
  private sliderEndSpriteCache = new Map<string, HTMLCanvasElement>();
  private approachSpriteCache = new Map<string, HTMLCanvasElement>();
  private sliderBallFrames: Array<ImageBitmap | HTMLImageElement> = [];
  private lastSpriteRadius = 0;

  // Pre-baked static HUD header (artist/title/version/player/mods)
  private hudHeaderCache: HTMLCanvasElement | null = null;
  private hudHeaderKey = '';

  // Reusable scratch buffers to avoid per-frame GC allocations
  private tmpImgs: Array<ImageBitmap | HTMLImageElement | undefined> = [];
  private tmpWidths: number[] = [];
  private tmpRecent: Array<{ time: number; offset: number; judgement: 300 | 100 | 50 | 0 }> = [];

  // Ephemeral trail & ripple state (mutated in-place for zero GC pressure)
  private trails = new Map<number, TrailPoint[]>();
  private ripples: RippleEffect[] = [];
  private cursorScaleByPid = new Map<number, number>();
  private lastRenderTimeMs = -1;
  private k1Count = 0;
  private k2Count = 0;
  private lastTapIndex = -1;

  // Cached playfield geometry & SmoothCamera transform (GameScene.java)
  private pfX = 0;
  private pfY = 0;
  private pfW = 0;
  private pfH = 0;
  private scale = 1;
  private camZoom = 1;
  private camCenterX = 0;
  private camCenterY = 0;
  private lastCacheCsMode: 'droid' | 'standard' = 'droid';
  private playerAvatarImg: HTMLImageElement | null = null;
  private playerAvatarUrl = '';
  public onAssetReady?: () => void;

  constructor(initialSkin: SkinAssets) {
    this.skin = initialSkin;
    this.refreshSliderBallFrames();
  }

  public setPlayerAvatarUrl(url?: string): void {
    const clean = url?.trim() ?? '';
    if (clean === this.playerAvatarUrl) return;
    this.playerAvatarUrl = clean;
    this.playerAvatarImg = null;
    if (!clean) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this.playerAvatarUrl === clean) {
        this.playerAvatarImg = img;
        this.onAssetReady?.();
      }
    };
    img.src = clean;
  }

  private refreshSliderBallFrames(): void {
    const frames: Array<ImageBitmap | HTMLImageElement> = [];
    for (let i = 0; i < 10; i++) {
      const img = this.skin.images[`sliderb${i}`];
      if (img) frames.push(img);
    }
    this.sliderBallFrames = frames;
  }

  public setSkin(skin: SkinAssets): void {
    this.skin = skin;
    this.refreshSliderBallFrames();
    if (this.lastSkinId !== skin.id || this.lastSkinImageCount !== skin.loadedImageCount) {
      this.sliderCache.clear();
      this.circleSpriteCache.clear();
      this.sliderEndSpriteCache.clear();
      this.approachSpriteCache.clear();
      this.lastSkinId = skin.id;
      this.lastSkinImageCount = skin.loadedImageCount;
      this.onAssetReady?.();
    }
  }

  private getImageSize(img: ImageBitmap | HTMLImageElement): { w: number; h: number } {
    return img instanceof HTMLImageElement
      ? { w: img.naturalWidth || 1, h: img.naturalHeight || 1 }
      : { w: img.width || 1, h: img.height || 1 };
  }

  public setBeatmap(map: BeatmapData | null, settings: RenderSettings): void {
    this.map = map;
    this.sliderCache.clear();
    this.bgImage = null;
    this.bgCache = null;
    this.bgCacheDim = -1;
    this.resetEphemeral();

    if (map?.backgroundUrl) {
      const img = new Image();
      img.onload = () => {
        if (this.map === map) {
          this.bgImage = img;
          this.bgCacheDim = -1; // invalidate background cache
          this.onAssetReady?.();
        }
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
    const csMode = settings.circleSizeMode ?? 'droid';
    this.lastCacheCsMode = csMode;
    this.diff = computeDifficulty(this.map.metadata, mods, csMode);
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

    // Precompute prefix sums + authentic Geki/Katsu combo-end judgements for O(log N) per-frame HUD stats
    let c300 = 0;
    let c100 = 0;
    let c50 = 0;
    let cMiss = 0;
    let maxCombo = 0;
    let hp = 1.0;
    let comboHas100 = false;
    let comboHas50OrMiss = false;
    const hitObjs = this.map.hitObjects;

    this.judgementEvents = built.events.map((ev, idx) => {
      if (ev.combo > maxCombo) maxCombo = ev.combo;
      if (ev.judgement === 300) {
        c300++;
        hp = Math.min(1, hp + 0.04);
      } else if (ev.judgement === 100) {
        c100++;
        comboHas100 = true;
        hp = Math.min(1, hp + 0.015);
      } else if (ev.judgement === 50) {
        c50++;
        comboHas50OrMiss = true;
        hp = Math.max(0.05, hp - 0.02);
      } else {
        cMiss++;
        comboHas50OrMiss = true;
        hp = Math.max(0, hp - 0.09);
      }

      const nextObj = hitObjs[idx + 1];
      const isComboEnd = !nextObj || nextObj.newCombo;
      let burstKey: JudgementEvent['burstKey'] =
        ev.judgement === 300
          ? 'hit300'
          : ev.judgement === 100
            ? 'hit100'
            : ev.judgement === 50
              ? 'hit50'
              : 'hit0';

      if (isComboEnd && ev.judgement !== 0 && ev.judgement !== 50) {
        if (!comboHas50OrMiss) {
          if (ev.judgement === 300 && !comboHas100) burstKey = 'hit300g';
          else if (ev.judgement === 300 && comboHas100) burstKey = 'hit300k';
          else if (ev.judgement === 100) burstKey = 'hit100k';
        }
      }
      if (isComboEnd) {
        comboHas100 = false;
        comboHas50OrMiss = false;
      }

      return {
        ...ev,
        burstKey,
        count300: c300,
        count100: c100,
        count50: c50,
        countMiss: cMiss,
        maxCombo,
        hp,
      };
    });

    this.sliderCache.clear();
    this.circleSpriteCache.clear();
    this.sliderEndSpriteCache.clear();
    this.approachSpriteCache.clear();
    this.hudHeaderKey = '';
  }

  public resetEphemeral(): void {
    this.trails.clear();
    this.ripples.length = 0;
    this.cursorScaleByPid.clear();
    this.lastRenderTimeMs = -1;
    this.k1Count = 0;
    this.k2Count = 0;
    this.lastTapIndex = -1;
  }

  private getComboColors(): string[] {
    const skinColors = this.skin.config.comboColors;
    // Respect osu!droid skin.json ComboColor.forceOverride vs beatmap combo colors
    if (this.skin.config.forceOverrideComboColor && skinColors && skinColors.length > 0) {
      return skinColors;
    }
    if (this.map && this.map.comboColors && this.map.comboColors.length > 0 && this.skin.config.forceOverrideComboColor === false) {
      return this.map.comboColors;
    }
    if (skinColors && skinColors.length > 0) {
      return skinColors;
    }
    return this.map?.comboColors ?? ['#F4A9C4', '#8FD3E8', '#F2D69B', '#B8B5F5'];
  }

  private isKiaiActive(timeMs: number): boolean {
    if (!this.map || this.skin.config.disableKiai) return false;
    const tps = this.map.timingPoints;
    if (!tps || tps.length === 0) return false;
    let active = false;
    for (let i = 0; i < tps.length; i++) {
      if (tps[i].time <= timeMs) {
        active = (tps[i].effects & 1) === 1;
      } else {
        break;
      }
    }
    return active;
  }

  private updatePlayfieldGeometry(canvasW: number, canvasH: number, settings: RenderSettings): void {
    // Exact osu!droid Constants.java + Utils.trackToRealCoords + GameScene.applyPlayfieldSizeScale()
    this.scale = Math.min(canvasW / 640, canvasH / 480);
    this.pfW = OSU_WIDTH * this.scale;
    this.pfH = OSU_HEIGHT * this.scale;
    this.pfX = (canvasW - this.pfW) * 0.5;
    this.pfY = (canvasH - this.pfH) * 0.5;

    const pfSize = Math.max(0.5, Math.min(1.0, settings.playfieldSize ?? 0.88));
    const hPos = 0.5;
    const vPos = Math.max(0, Math.min(1, settings.playfieldVerticalPos ?? 0.52));
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    this.camZoom = pfSize;
    this.camCenterX = canvasW * lerp(lerp(0, 0.5, pfSize), lerp(1, 0.5, pfSize), 1 - hPos);
    this.camCenterY = canvasH * lerp(lerp(0, 0.5, pfSize), lerp(1, 0.5, pfSize), 1 - vPos);
  }

  private osuToCanvasX(ox: number): number {
    return this.pfX + ox * this.scale;
  }

  private osuToCanvasY(oy: number): number {
    return this.pfY + oy * this.scale;
  }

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

  private findLastJudgementIndex(timeMs: number): number {
    const arr = this.judgementEvents;
    let lo = 0;
    let hi = arr.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].time <= timeMs) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  /**
   * Pre-bakes the dimmed background onto a single offscreen canvas so every frame is a fast blit.
   */
  private ensureBackgroundCache(w: number, h: number, dim: number): HTMLCanvasElement {
    const clampedDim = Math.max(0, Math.min(0.98, dim));
    if (
      this.bgCache &&
      this.bgCacheW === w &&
      this.bgCacheH === h &&
      Math.abs(this.bgCacheDim - clampedDim) < 0.005 &&
      this.bgCacheImg === this.bgImage
    ) {
      return this.bgCache;
    }

    if (!this.bgCache) this.bgCache = document.createElement('canvas');
    this.bgCache.width = w;
    this.bgCache.height = h;
    const bctx = this.bgCache.getContext('2d', { alpha: false });
    if (bctx) {
      bctx.fillStyle = '#000000';
      bctx.fillRect(0, 0, w, h);

      if (this.bgImage && this.bgImage.naturalWidth > 0) {
        const iw = this.bgImage.naturalWidth;
        const ih = this.bgImage.naturalHeight;
        const ratio = Math.max(w / iw, h / ih);
        const dw = iw * ratio;
        const dh = ih * ratio;
        bctx.drawImage(this.bgImage, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
      } else {
        const grad = bctx.createRadialGradient(
          w * 0.5,
          h * 0.45,
          20,
          w * 0.5,
          h * 0.5,
          Math.max(w, h) * 0.65,
        );
        grad.addColorStop(0, '#160D12');
        grad.addColorStop(0.6, '#090508');
        grad.addColorStop(1, '#000000');
        bctx.fillStyle = grad;
        bctx.fillRect(0, 0, w, h);
      }

      bctx.fillStyle = `rgba(0, 0, 0, ${clampedDim})`;
      bctx.fillRect(0, 0, w, h);
    }

    this.bgCacheW = w;
    this.bgCacheH = h;
    this.bgCacheDim = clampedDim;
    this.bgCacheImg = this.bgImage;
    return this.bgCache;
  }

  /**
   * Pre-bakes a combo-tinted hitcircle (or sliderstart/sliderend) sprite onto an offscreen canvas.
   */
  private getCircleSprite(
    color: string,
    rPx: number,
    variant: 'circle' | 'sliderstart' | 'sliderend' = 'circle',
  ): HTMLCanvasElement {
    const bucketR = Math.max(8, Math.round(rPx));
    if (Math.abs(this.lastSpriteRadius - bucketR) > 3) {
      this.circleSpriteCache.clear();
      this.sliderEndSpriteCache.clear();
      this.approachSpriteCache.clear();
      this.lastSpriteRadius = bucketR;
    }

    const cacheMap = variant === 'sliderend' ? this.sliderEndSpriteCache : this.circleSpriteCache;
    const key = `${variant}:${color}`;
    const cached = cacheMap.get(key);
    if (cached) return cached;

    // Exact osu!droid NumberedCirclePiece: 128x128 sprite scaled by screenSpaceGameplayScale (radius = 64 * scale)
    const drawR = bucketR;
    const size = Math.ceil(drawR * 2.04);
    const half = size * 0.5;
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d')!;

    const baseImg =
      variant === 'sliderend'
        ? this.skin.images['sliderendcircle'] ?? this.skin.images['hitcircle']
        : variant === 'sliderstart'
          ? this.skin.images['sliderstartcircle'] ?? this.skin.images['hitcircle']
          : this.skin.images['hitcircle'];
    const overlayImg =
      variant === 'sliderend'
        ? this.skin.images['sliderendcircleoverlay'] ?? this.skin.images['hitcircleoverlay']
        : variant === 'sliderstart'
          ? this.skin.images['sliderstartcircleoverlay'] ?? this.skin.images['hitcircleoverlay']
          : this.skin.images['hitcircleoverlay'];

    if (baseImg) {
      const tint = document.createElement('canvas');
      tint.width = size;
      tint.height = size;
      const tctx = tint.getContext('2d')!;
      tctx.drawImage(baseImg, half - drawR, half - drawR, drawR * 2, drawR * 2);
      tctx.globalCompositeOperation = 'multiply';
      tctx.fillStyle = color;
      tctx.fillRect(0, 0, size, size);
      tctx.globalCompositeOperation = 'destination-in';
      tctx.drawImage(baseImg, half - drawR, half - drawR, drawR * 2, drawR * 2);
      octx.drawImage(tint, 0, 0);

      if (overlayImg) {
        octx.drawImage(overlayImg, half - drawR, half - drawR, drawR * 2, drawR * 2);
      }
    } else if (variant === 'sliderend') {
      // Subtle slider end cap when no skin sprite is loaded
      octx.beginPath();
      octx.arc(half, half, bucketR * 0.88, 0, Math.PI * 2);
      octx.strokeStyle = 'rgba(255,255,255,0.65)';
      octx.lineWidth = Math.max(1.5, bucketR * 0.09);
      octx.stroke();
    } else {
      octx.beginPath();
      octx.arc(half, half, bucketR * 0.96, 0, Math.PI * 2);
      octx.fillStyle = 'rgba(8,10,14,0.82)';
      octx.fill();

      octx.beginPath();
      octx.arc(half, half, bucketR * 0.86, 0, Math.PI * 2);
      const grad = octx.createRadialGradient(
        half,
        half - bucketR * 0.28,
        bucketR * 0.06,
        half,
        half,
        bucketR * 0.9,
      );
      grad.addColorStop(0, hexToRgba(color, 0.98));
      grad.addColorStop(1, hexToRgba(color, 0.62));
      octx.fillStyle = grad;
      octx.fill();

      octx.beginPath();
      octx.arc(half, half, bucketR * 0.91, 0, Math.PI * 2);
      octx.strokeStyle = 'rgba(255,255,255,0.95)';
      octx.lineWidth = Math.max(2, bucketR * 0.12);
      octx.stroke();
    }

    cacheMap.set(key, off);
    return off;
  }

  /**
   * Pre-bakes a combo-tinted approachcircle sprite (matches real osu!/osu!droid!).
   */
  private getApproachSprite(color: string, rPx: number): HTMLCanvasElement | null {
    const img = this.skin.images['approachcircle'];
    if (!img) return null;
    const cached = this.approachSpriteCache.get(color);
    if (cached) return cached;

    const size = Math.max(64, Math.min(256, Math.ceil(rPx * 3.4)));
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d')!;
    octx.drawImage(img, 0, 0, size, size);
    octx.globalCompositeOperation = 'source-in';
    octx.fillStyle = color;
    octx.fillRect(0, 0, size, size);
    this.approachSpriteCache.set(color, off);
    return off;
  }

  private getOrBakeSlider(
    obj: HitObject,
    radius: number,
    comboColor: string,
    hardRock: boolean,
  ): SliderCacheEntry | null {
    if (!obj.path || obj.path.length < 2) return null;

    if (
      Math.abs(this.lastCacheScale - this.scale) > 0.015 ||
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
    for (let i = 0; i < obj.path.length; i++) {
      const p = obj.path[i];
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
    // Cap offscreen texture size for marathon sliders to protect GPU memory
    const downscale = Math.min(1, 1400 / Math.max(width, height));
    off.width = Math.max(8, Math.ceil(width * downscale));
    off.height = Math.max(8, Math.ceil(height * downscale));
    const octx = off.getContext('2d');
    if (!octx) return null;

    octx.save();
    octx.scale(downscale, downscale);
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

    // Exact osu!/osu!droid slider body respecting skin.json Slider.* settings
    const cfg = this.skin.config;
    const bodyBaseAlpha = cfg.sliderBodyBaseAlpha ?? 0.72;
    const followCombo = cfg.sliderFollowComboColor !== false;
    const trackColor = followCombo
      ? comboColor
      : cfg.sliderBodyColor || cfg.sliderTrackOverride || comboColor;

    // Exact osu!/osu!droid slider body ratios (outer diameter = 2.0 * rPx, border = 0.128 * rPx each side)
    octx.strokeStyle = 'rgba(0,0,0,0.42)';
    octx.lineWidth = rPx * 2.04;
    octx.stroke();

    octx.strokeStyle = cfg.sliderBorderColor || 'rgba(255,255,255,0.92)';
    octx.lineWidth = rPx * 1.98;
    octx.stroke();

    octx.strokeStyle = `rgba(12, 10, 12, ${bodyBaseAlpha})`;
    octx.lineWidth = rPx * 1.744;
    octx.stroke();

    octx.strokeStyle = hexToRgba(
      trackColor,
      followCombo ? Math.min(0.45, bodyBaseAlpha * 0.44) : Math.min(0.75, bodyBaseAlpha * 0.8),
    );
    octx.lineWidth = rPx * 1.7;
    octx.stroke();

    // Official osu!droid skin.json sliderHint line for long sliders
    const sliderLen = obj.totalPathLength ?? 0;
    const hintMinLen = cfg.sliderHintShowMinLength ?? 300;
    if (cfg.sliderHintEnable && sliderLen >= hintMinLen) {
      octx.strokeStyle = `rgba(255,255,255,${cfg.sliderHintAlpha ?? 0.25})`;
      octx.lineWidth = Math.max(1, (cfg.sliderHintWidth ?? 2.5) * this.scale);
      octx.stroke();
    }

    octx.restore();

    if (this.sliderCache.size >= this.maxSliderCacheEntries) {
      const oldest = this.sliderCache.keys().next().value;
      if (oldest !== undefined) this.sliderCache.delete(oldest);
    }
    const entry: SliderCacheEntry = { canvas: off, offsetX, offsetY, width, height };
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
    const safeW = Math.max(64, Math.floor(Number.isFinite(canvasW) ? canvasW : 960));
    const safeH = Math.max(64, Math.floor(Number.isFinite(canvasH) ? canvasH : 540));
    const safeTimeMs = Number.isFinite(timeMs) ? timeMs : 0;
    const wantCsMode = settings.circleSizeMode ?? 'droid';
    if (this.map && this.lastCacheCsMode !== wantCsMode) {
      this.recomputeModState(settings);
    }
    this.updatePlayfieldGeometry(safeW, safeH, settings);
    canvasW = safeW;
    canvasH = safeH;
    timeMs = safeTimeMs;

    // Handle seek jump cleanly
    if (
      this.lastRenderTimeMs === -1 ||
      timeMs < this.lastRenderTimeMs - 120 ||
      timeMs > this.lastRenderTimeMs + 500
    ) {
      this.trails.clear();
      this.ripples.length = 0;
    }
    this.lastRenderTimeMs = timeMs;

    // 1. Single-blit cached background
    const bgCanvas = this.ensureBackgroundCache(canvasW, canvasH, settings.backgroundDim);
    ctx.drawImage(bgCanvas, 0, 0);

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

    const timeline = getRenderTimeline(this.map, settings);
    const useRealReplay =
      settings.useReplay && this.replay !== null && this.replay.frames.length > 0;

    // Optional Intro scene (timeMs < 0)
    if (settings.includeIntro && timeMs < 0) {
      const introProg = Math.max(0, Math.min(1, (timeMs + timeline.introMs) / Math.max(1, timeline.introMs)));
      this.renderIntroScene(ctx, canvasW, canvasH, introProg, settings, useRealReplay);
      return emptyState;
    }

    // Optional Outro ranking scene (timeMs > mapDurationMs)
    if (settings.includeOutro && timeMs >= timeline.mapDurationMs) {
      const finalIdx = this.judgementEvents.length - 1;
      const finalState = this.buildGameplayState(timeline.mapDurationMs, finalIdx);
      const outroMs = Math.max(1, timeMs - timeline.mapDurationMs);
      const outroProg = Math.max(0, Math.min(1, outroMs / Math.max(1, timeline.outroMs)));
      this.renderOutroScene(ctx, canvasW, canvasH, outroProg, finalState, settings, useRealReplay);
      return finalState;
    }

    const hardRock = settings.mods.includes('HR');
    const hidden = settings.mods.includes('HD');
    const flashlight = settings.mods.includes('FL');
    const { preempt, fadeIn, circleRadius } = this.diff;
    const hitObjects = this.map.hitObjects;
    const comboColors = this.getComboColors();

    // 2. O(log N + K) visible window
    const startIdx = this.findVisibleStartIndex(hitObjects, timeMs - 260);
    let endIdx = startIdx;
    while (endIdx < hitObjects.length && hitObjects[endIdx].time - preempt <= timeMs) {
      endIdx++;
    }

    // 3. O(log N) gameplay state via prefix sums
    const lastJudgIdx = this.findLastJudgementIndex(timeMs);
    const state = this.buildGameplayState(timeMs, lastJudgIdx);

    // 4. Sample active pointers / Auto cursor
    let pointers: Array<{ id: number; x: number; y: number; down: boolean }>;
    if (useRealReplay && this.replay) {
      pointers = sampleReplayPointers(this.replay, timeMs, hardRock, this.map);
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

    // 5. Gameplay Camera Transform (GameScene.applyPlayfieldSizeScale: scales playfield, objects, bursts, cursors ONLY!)
    ctx.save();
    ctx.translate(canvasW * 0.5, canvasH * 0.5);
    ctx.scale(this.camZoom, this.camZoom);
    ctx.translate(-this.camCenterX, -this.camCenterY);

    // GameScene.java sceneBorder & 512x384 gameplay playfield frame
    if (settings.showPlayfieldBorder) {
      this.drawPlayfieldBounds(ctx, canvasW, canvasH, settings.backgroundDim);
    }

    // Follow points (exact osu!droid FollowPoints.kt: SPACING=32, PREEMPT=800)
    if (settings.showFollowPoints && endIdx - startIdx >= 2) {
      this.drawFollowPoints(ctx, hitObjects, startIdx, endIdx, timeMs, hardRock);
    }

    // Hit objects in reverse order (oldest on top)
    for (let i = endIdx - 1; i >= startIdx; i--) {
      const obj = hitObjects[i];
      const color = comboColors[obj.comboIndex % comboColors.length];
      if (obj.type === 'spinner') {
        this.drawSpinner(ctx, obj, timeMs, canvasW, canvasH);
      } else if (obj.type === 'slider') {
        this.drawSlider(
          ctx,
          obj,
          timeMs,
          preempt,
          fadeIn,
          circleRadius,
          color,
          hardRock,
          hidden,
          settings.snakingSliders,
          settings.showSliderEndCircles !== false,
          settings.showComboNumbers !== false,
        );
      } else {
        this.drawHitCircle(
          ctx,
          obj,
          timeMs,
          preempt,
          fadeIn,
          circleRadius,
          color,
          hardRock,
          hidden,
          settings.showComboNumbers !== false,
        );
      }
    }

    // Hit bursts (300 / 100 / 50 / X)
    if (settings.showHitBursts && lastJudgIdx >= 0) {
      this.drawHitBursts(ctx, timeMs, hardRock, lastJudgIdx);
    }

    // Ripples, trails & cursors inside playfield camera
    this.drawPointers(ctx, pointers, timeMs, settings);

    ctx.restore();

    // Subtle Kiai time pulse tint
    if (this.isKiaiActive(timeMs)) {
      const beatMs = Math.max(250, 60000 / Math.max(60, this.map.metadata.bpmMain || 120));
      const kiaiPhase = (timeMs % beatMs) / beatMs;
      const kiaiAlpha = Math.max(0, 1 - kiaiPhase * 1.8) * 0.065;
      if (kiaiAlpha > 0.004) {
        ctx.fillStyle = `rgba(244, 169, 196, ${kiaiAlpha})`;
        ctx.fillRect(0, 0, canvasW, canvasH);
      }
    }

    // Flashlight mask mapped to screen cursor coordinates
    if (flashlight && pointers.length > 0) {
      const fx = canvasW * 0.5 + (this.osuToCanvasX(pointers[0].x) - this.camCenterX) * this.camZoom;
      const fy = canvasH * 0.5 + (this.osuToCanvasY(pointers[0].y) - this.camCenterY) * this.camZoom;
      this.drawFlashlightMask(ctx, canvasW, canvasH, fx, fy);
    }

    // Unzoomed fgScene / HUD elements (matches GameScene.java fgScene & hud!)
    this.drawCountdownAndWarnings(ctx, hitObjects, canvasW, canvasH, timeMs);
    this.drawComboBurst(ctx, canvasW, canvasH, state, lastJudgIdx, timeMs);

    if (settings.showHud) {
      this.drawHud(ctx, canvasW, canvasH, state, settings, useRealReplay);
    }
    if (settings.showKeyOverlay) {
      this.drawKeyOverlay(ctx, canvasW, canvasH, state);
    }
    if (settings.showHitErrorBar) {
      this.drawHitErrorBar(ctx, canvasW, canvasH, state.recentHitOffsets, timeMs);
    }

    return state;
  }

  private drawPlayfieldBounds(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    backgroundDim: number,
  ): void {
    // 1. Subtle 512x384 gameplay playfield zone & crisp frame inside RES_WIDTH x RES_HEIGHT
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    ctx.fillRect(this.pfX, this.pfY, this.pfW, this.pfH);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = Math.max(1, 1.4 * this.scale);
    ctx.strokeRect(this.pfX, this.pfY, this.pfW, this.pfH);

    // Corner brackets for crystal-clear playfield boundaries
    const tick = Math.max(10, 18 * this.scale);
    ctx.strokeStyle = 'rgba(244, 169, 196, 0.55)';
    ctx.lineWidth = Math.max(1.5, 2 * this.scale);
    ctx.beginPath();
    // Top-left
    ctx.moveTo(this.pfX, this.pfY + tick);
    ctx.lineTo(this.pfX, this.pfY);
    ctx.lineTo(this.pfX + tick, this.pfY);
    // Top-right
    ctx.moveTo(this.pfX + this.pfW - tick, this.pfY);
    ctx.lineTo(this.pfX + this.pfW, this.pfY);
    ctx.lineTo(this.pfX + this.pfW, this.pfY + tick);
    // Bottom-left
    ctx.moveTo(this.pfX, this.pfY + this.pfH - tick);
    ctx.lineTo(this.pfX, this.pfY + this.pfH);
    ctx.lineTo(this.pfX + tick, this.pfY + this.pfH);
    // Bottom-right
    ctx.moveTo(this.pfX + this.pfW - tick, this.pfY + this.pfH);
    ctx.lineTo(this.pfX + this.pfW, this.pfY + this.pfH);
    ctx.lineTo(this.pfX + this.pfW, this.pfY + this.pfH - tick);
    ctx.stroke();

    // 2. GameScene.java sceneBorder around zoomed camera viewport when playfieldSize < 1.0
    if (this.camZoom < 0.995) {
      const brightness = Math.max(0, Math.min(1, 1 - backgroundDim));
      const borderAlpha = 0.2 + (0.8 - 0.2) * brightness;
      ctx.strokeStyle = `rgba(255, 255, 255, ${borderAlpha.toFixed(3)})`;
      ctx.lineWidth = Math.max(1.5, 2.5 * this.scale);
      ctx.strokeRect(0, 0, canvasW, canvasH);
    }
  }

  private drawComboBurst(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: ActiveGameplayState,
    lastJudgIdx: number,
    timeMs: number,
  ): void {
    const img = this.skin.images['comboburst'];
    if (!img || lastJudgIdx < 0 || state.combo < 50) return;
    // Trigger burst when passing a multiple of 50 combo
    for (let i = lastJudgIdx; i >= Math.max(0, lastJudgIdx - 12); i--) {
      const ev = this.judgementEvents[i];
      const dt = timeMs - ev.time;
      if (dt > 900) break;
      if (ev.combo > 0 && ev.combo % 50 === 0) {
        const p = Math.max(0, Math.min(1, dt / 900));
        const slide = p < 0.2 ? p / 0.2 : p > 0.72 ? (1 - p) / 0.28 : 1;
        const { w: iw, h: ih } = this.getImageSize(img);
        const drawH = h * 0.62;
        const drawW = drawH * (iw / Math.max(1, ih));
        const fromRight = (Math.floor(ev.combo / 50) % 2) === 0;
        ctx.globalAlpha = slide * 0.78;
        if (fromRight) {
          ctx.drawImage(img, w - drawW * slide, h - drawH, drawW, drawH);
        } else {
          ctx.save();
          ctx.translate(drawW * slide, h - drawH);
          ctx.scale(-1, 1);
          ctx.drawImage(img, 0, 0, drawW, drawH);
          ctx.restore();
        }
        ctx.globalAlpha = 1;
        break;
      }
    }
  }

  private drawCountdownAndWarnings(
    ctx: CanvasRenderingContext2D,
    hitObjects: HitObject[],
    w: number,
    h: number,
    timeMs: number,
  ): void {
    if (hitObjects.length === 0) return;
    const firstTime = hitObjects[0].time;
    const beatMs = Math.max(250, Math.min(800, 60000 / Math.max(60, this.map?.metadata.bpmMain || 120)));

    // Intro countdown when map has comfortable lead-in (>= 4.5 beats)
    if (firstTime > beatMs * 4.5 && timeMs < firstTime + 350) {
      const steps: Array<{ key: string; at: number; dur: number }> = [
        { key: 'ready', at: firstTime - beatMs * 4.2, dur: beatMs * 1.1 },
        { key: 'count3', at: firstTime - beatMs * 3, dur: beatMs * 0.9 },
        { key: 'count2', at: firstTime - beatMs * 2, dur: beatMs * 0.9 },
        { key: 'count1', at: firstTime - beatMs, dur: beatMs * 0.9 },
        { key: 'go', at: firstTime - beatMs * 0.1, dur: Math.min(450, beatMs * 0.8) },
      ];
      for (const s of steps) {
        if (timeMs >= s.at && timeMs <= s.at + s.dur) {
          const img = this.skin.images[s.key];
          if (!img) continue;
          const p = (timeMs - s.at) / Math.max(1, s.dur);
          const alpha = p < 0.14 ? p / 0.14 : p > 0.72 ? (1 - p) / 0.28 : 1;
          const ease = 1 - Math.pow(1 - Math.min(1, p * 2.8), 3);
          const scale = 1.32 - 0.32 * ease;
          const { w: iw, h: ih } = this.getImageSize(img);
          const dh = Math.min(h * 0.24, 150) * scale;
          const dw = dh * (iw / Math.max(1, ih));
          ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
          ctx.drawImage(img, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
          ctx.globalAlpha = 1;
        }
      }
    }

    // Break warning arrows before an upcoming object after a >= 4s pause
    const warnImg = this.skin.images['play-warningarrow'];
    if (warnImg) {
      const nextIdx = this.findVisibleStartIndex(hitObjects, timeMs);
      const next = hitObjects[nextIdx];
      const prev = nextIdx > 0 ? hitObjects[nextIdx - 1] : null;
      if (prev && next && next.time - prev.endTime >= 4000) {
        const dt = next.time - timeMs;
        if (dt > 200 && dt < 1600) {
          const blink = Math.floor(dt / 260) % 2 === 0;
          if (blink) {
            const { w: iw, h: ih } = this.getImageSize(warnImg);
            const ah = Math.min(h * 0.12, 68);
            const aw = ah * (iw / ih);
            const pad = Math.max(24, w * 0.05);
            ctx.globalAlpha = 0.85;
            ctx.drawImage(warnImg, pad, h * 0.22, aw, ah);
            ctx.drawImage(warnImg, pad, h * 0.66, aw, ah);
            ctx.save();
            ctx.translate(w - pad, h * 0.22 + ah * 0.5);
            ctx.scale(-1, 1);
            ctx.drawImage(warnImg, -aw * 0.5, -ah * 0.5, aw, ah);
            ctx.restore();
            ctx.save();
            ctx.translate(w - pad, h * 0.66 + ah * 0.5);
            ctx.scale(-1, 1);
            ctx.drawImage(warnImg, -aw * 0.5, -ah * 0.5, aw, ah);
            ctx.restore();
            ctx.globalAlpha = 1;
          }
        }
      }
    }

    // Authentic GameScene.java play-skip button during long intro (> 4.5s before first object)
    if (firstTime > 4500 && timeMs < firstTime - 2500) {
      const skipImg = this.skin.images['play-skip'];
      const pulse = 0.8 + 0.2 * Math.sin(timeMs * 0.008);
      if (skipImg) {
        const { w: iw, h: ih } = this.getImageSize(skipImg);
        const sh = Math.min(h * 0.12, 64);
        const sw = sh * (iw / Math.max(1, ih));
        ctx.globalAlpha = pulse;
        ctx.drawImage(skipImg, w - sw - 20, h - sh - 20, sw, sh);
        ctx.globalAlpha = 1;
      }
    }
  }

  private drawEmptyStage(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    ctx.strokeStyle = 'rgba(255,255,255,0.03)';
    ctx.lineWidth = 1;
    const step = Math.max(40, Math.round(w / 22));
    ctx.beginPath();
    for (let x = step; x < w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = step; y < h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
  }

  private drawFollowPoints(
    ctx: CanvasRenderingContext2D,
    hitObjects: HitObject[],
    startIdx: number,
    endIdx: number,
    timeMs: number,
    hardRock: boolean,
  ): void {
    // Exact osudroid/osu-droid FollowPoints.kt constants
    const spacing = 32;
    const fpPreempt = 800;
    const fpImg = this.skin.images['followpoint'];
    const dotR = Math.max(1.8, 2.8 * this.scale);
    ctx.fillStyle = 'rgba(240,244,255,0.68)';

    for (let i = startIdx; i < endIdx - 1; i++) {
      const a = hitObjects[i];
      const b = hitObjects[i + 1];
      if (a.type === 'spinner' || b.type === 'spinner' || b.newCombo) continue;

      const startPos =
        a.type === 'slider'
          ? getSliderBallPosition(a, a.endTime, hardRock)
          : { x: a.stackedX, y: hardRock ? OSU_HEIGHT - a.stackedY : a.stackedY };
      const endX = b.stackedX;
      const endY = hardRock ? OSU_HEIGHT - b.stackedY : b.stackedY;
      const dx = endX - startPos.x;
      const dy = endY - startPos.y;
      const len = Math.hypot(dx, dy);
      if (len < spacing * 2) continue;

      const angle = Math.atan2(dy, dx);
      const duration = Math.max(1, b.time - a.endTime);

      for (let d = spacing * 1.5; d < len - spacing; d += spacing) {
        const frac = d / len;
        const fadeInTime = a.endTime + frac * duration - fpPreempt;
        const fadeOutTime = a.endTime + frac * duration;
        if (timeMs < fadeInTime || timeMs > fadeOutTime + 120) continue;

        const fadeInDur = Math.min(400, fpPreempt * 0.5);
        const alphaIn = Math.max(0, Math.min(1, (timeMs - fadeInTime) / fadeInDur));
        const alphaOut =
          timeMs <= fadeOutTime ? 1 : Math.max(0, 1 - (timeMs - fadeOutTime) / 120);
        const alpha = alphaIn * alphaOut;
        if (alpha <= 0.03) continue;

        const cx = this.osuToCanvasX(startPos.x + dx * frac);
        const cy = this.osuToCanvasY(startPos.y + dy * frac);
        ctx.globalAlpha = alpha * 0.72;

        if (fpImg) {
          const { w: iw, h: ih } = this.getImageSize(fpImg);
          const fh = 16 * this.scale * (0.78 + 0.22 * alphaIn);
          const fw = fh * (iw / Math.max(1, ih));
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.drawImage(fpImg, -fw * 0.5, -fh * 0.5, fw, fh);
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(cx, cy, dotR * (0.7 + 0.3 * alphaIn), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;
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
    showComboNumbers: boolean,
  ): void {
    const dt = obj.time - timeMs;
    const judg = this.judgementEvents[obj.index];
    const hitTime = judg && judg.judgement !== 0 ? judg.time : obj.time;
    const isMiss = Boolean(judg && judg.judgement === 0);
    if (dt > preempt || timeMs > hitTime + 240) return;

    let alpha = 1;
    let expand = 1;
    let missDrop = 0;
    if (timeMs < hitTime && dt > 0) {
      // Exact GameplayHitCircle.java HD fade-in = 0.4 * preempt, fade-out over 0.3 * preempt
      const effectiveFadeIn = hidden ? preempt * 0.4 : fadeIn;
      alpha = Math.min(1, (preempt - dt) / Math.max(1, effectiveFadeIn));
      if (hidden) {
        const hdStart = preempt * 0.6;
        const hdDur = preempt * 0.3;
        if (dt < hdStart) {
          alpha *= Math.max(0, (dt - (hdStart - hdDur)) / Math.max(1, hdDur));
        }
      }
    } else if (timeMs >= hitTime) {
      if (hidden) return;
      const since = Math.max(0, timeMs - hitTime);
      if (isMiss) {
        // Missed circles fade quickly with a subtle downward slip instead of expanding
        alpha = Math.max(0, 1 - since / 180);
        missDrop = (since / 180) * 6 * this.scale;
      } else {
        const p = Math.min(1, since / 240);
        const ease = 1 - Math.pow(1 - p, 2);
        alpha = Math.max(0, 1 - p);
        expand = 1 + ease * 0.4;
      }
    }

    if (alpha <= 0.01) return;

    const cx = this.osuToCanvasX(obj.stackedX);
    const cy = this.osuToCanvasY(hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY) + missDrop;
    const rPx = radius * this.scale * expand;

    ctx.globalAlpha = alpha;
    this.drawCircleBody(ctx, cx, cy, rPx, color, obj.comboNumber, 'circle', showComboNumbers);

    // Exact GameplayHitCircle.java approach circle: 3.0x -> 1.0x, alpha -> 0.9 over min(fadeIn*2, preempt)
    if (dt > 0 && timeMs < hitTime && (!hidden || obj.index === 0)) {
      const frac = dt / Math.max(1, preempt);
      const arPx = radius * this.scale * (1 + frac * 2.0);
      const arAlpha =
        0.9 * Math.min(1, (preempt - dt) / Math.max(1, Math.min(fadeIn * 2, preempt)));
      ctx.globalAlpha = arAlpha;
      const approachSprite = this.getApproachSprite(color, radius * this.scale);
      if (approachSprite) {
        ctx.drawImage(approachSprite, cx - arPx, cy - arPx, arPx * 2, arPx * 2);
      } else {
        ctx.beginPath();
        ctx.arc(cx, cy, arPx, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.8, 3.0 * this.scale);
        ctx.stroke();
      }
    }

    ctx.globalAlpha = 1;
  }

  private drawCircleBody(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rPx: number,
    color: string,
    comboNumber: number,
    variant: 'circle' | 'sliderstart' | 'sliderend' = 'circle',
    showComboNumbers = true,
  ): void {
    const sprite = this.getCircleSprite(color, rPx, variant);
    const scaleRatio = rPx / Math.max(8, this.lastSpriteRadius);
    const drawSize = sprite.width * scaleRatio;
    ctx.drawImage(sprite, cx - drawSize * 0.5, cy - drawSize * 0.5, drawSize, drawSize);

    if (variant === 'sliderend' || !showComboNumbers) return;

    // Combo number (respects GameplayHitCircle.java comboNum %= 10 when limitComboTextLength)
    const effectiveNum = this.skin.config.limitComboTextLength ? comboNumber % 10 : comboNumber;
    const numStr = String(effectiveNum);
    const len = numStr.length;
    let hasAllDigits = true;
    for (let i = 0; i < len; i++) {
      const dImg = this.skin.images[`default-${numStr[i]}`];
      if (!dImg) {
        hasAllDigits = false;
        break;
      }
      this.tmpImgs[i] = dImg;
    }
    if (hasAllDigits) {
      const dh = rPx * 0.88;
      // Scale overlap proportionally to the 128x128 hitcircle sprite size
      const overlap = (this.skin.config.hitCircleOverlap ?? 2) * (rPx / 64);
      let totalW = 0;
      for (let i = 0; i < len; i++) {
        const dImg = this.tmpImgs[i]!;
        const iw = dImg instanceof HTMLImageElement ? dImg.naturalWidth : dImg.width;
        const ih = dImg instanceof HTMLImageElement ? dImg.naturalHeight : dImg.height;
        const w = dh * (iw / Math.max(1, ih));
        this.tmpWidths[i] = w;
        totalW += w - (i > 0 ? overlap : 0);
      }
      let curX = cx - totalW * 0.5;
      for (let i = 0; i < len; i++) {
        const w = this.tmpWidths[i];
        ctx.drawImage(this.tmpImgs[i]!, curX, cy - dh * 0.5, w, dh);
        curX += w - overlap;
      }
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.max(11, Math.round(rPx * (len > 1 ? 0.68 : 0.82)))}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(numStr, cx, cy + rPx * 0.04);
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
    showSliderEndCircles: boolean,
    showComboNumbers: boolean,
  ): void {
    const dt = obj.time - timeMs;
    if (dt > preempt || timeMs > obj.endTime + 240) return;

    // Exact GameplaySlider.java HD & normal fade-in/out timings
    const effectiveFadeIn = hidden ? preempt * 0.4 : fadeIn;
    let alpha = 1;
    if (dt > 0) {
      alpha = Math.min(1, (preempt - dt) / Math.max(1, effectiveFadeIn));
    } else if (timeMs > obj.endTime) {
      alpha = Math.max(0, 1 - (timeMs - obj.endTime) / 240);
    }
    if (hidden) {
      const fadeOutStart = obj.time - preempt * 0.6;
      if (timeMs > fadeOutStart) {
        const fadeOutDur = Math.max(1, obj.endTime - fadeOutStart);
        alpha *= Math.max(0, 1 - (timeMs - fadeOutStart) / fadeOutDur);
      }
    }

    if (alpha <= 0.01) return;
    ctx.globalAlpha = alpha;

    const rPx = radius * this.scale;
    const ox = obj.stackedX - obj.x;
    const oy = obj.stackedY - obj.y;

    // 1. Pre-baked slider body (snakes in over preempt / 3 per GameplaySlider.java)
    const snakeProgress =
      snaking && dt > 0 ? Math.min(1, (preempt - dt) / Math.max(1, preempt / 3)) : 1;

    if (snakeProgress >= 0.94 || !obj.path) {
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
      // Fast 2-pass decimated snaking stroke (cuts preview rasterization ~3.5x vs 4-pass full path!)
      const maxIdx = Math.max(1, Math.floor((obj.path.length - 1) * snakeProgress));
      const step = obj.path.length > 36 ? 2 : 1;

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let lastX = -1e9;
      let lastY = -1e9;
      for (let i = 0; i <= maxIdx; i += step) {
        const p = obj.path[i];
        const px = this.osuToCanvasX(p.x + ox);
        const py = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (p.y + oy) : p.y + oy);
        if (i === 0) {
          ctx.moveTo(px, py);
          lastX = px;
          lastY = py;
        } else {
          const dx = px - lastX;
          const dy = py - lastY;
          if (dx * dx + dy * dy >= 4 || i + step > maxIdx) {
            ctx.lineTo(px, py);
            lastX = px;
            lastY = py;
          }
        }
      }
      if (maxIdx % step !== 0) {
        const p = obj.path[maxIdx];
        ctx.lineTo(
          this.osuToCanvasX(p.x + ox),
          this.osuToCanvasY(hardRock ? OSU_HEIGHT - (p.y + oy) : p.y + oy),
        );
      }
      const cfg = this.skin.config;
      const bodyBaseAlpha = cfg.sliderBodyBaseAlpha ?? 0.72;
      const followCombo = cfg.sliderFollowComboColor !== false;
      const trackBase = followCombo
        ? color
        : cfg.sliderBodyColor || cfg.sliderTrackOverride || color;

      ctx.strokeStyle = cfg.sliderBorderColor || 'rgba(255,255,255,0.92)';
      ctx.lineWidth = rPx * 1.98;
      ctx.stroke();

      ctx.strokeStyle = hexToRgba(
        trackBase,
        followCombo ? Math.min(0.45, bodyBaseAlpha * 0.44) : Math.min(0.75, bodyBaseAlpha * 0.8),
      );
      ctx.lineWidth = rPx * 1.72;
      ctx.stroke();
    }

    // 2. Slider ticks (official sliderscorepoint.png scaled to CS radius with hit pop animation)
    if (obj.ticks && timeMs <= obj.endTime + 110) {
      const tickImg = this.skin.images['sliderscorepoint'];
      const tickDrawSize = rPx * 0.36;
      const tickR = Math.max(2.2, tickDrawSize * 0.34);
      const slideDur = obj.slideDuration ?? 1000;
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      for (let i = 0; i < obj.ticks.length; i++) {
        const tick = obj.ticks[i];
        const tdt = timeMs - tick.time;
        if (tdt > 110) continue;
        if (tick.time - timeMs > slideDur * 1.05) continue;
        let tScale = 1;
        let tAlpha = alpha;
        if (tdt >= 0) {
          const tp = tdt / 110;
          tScale = 1 + 0.4 * tp;
          tAlpha = alpha * (1 - tp);
        }
        const tx = this.osuToCanvasX(tick.x + ox);
        const ty = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (tick.y + oy) : tick.y + oy);
        ctx.globalAlpha = tAlpha;
        if (tickImg) {
          const ds = tickDrawSize * tScale;
          ctx.drawImage(tickImg, tx - ds * 0.5, ty - ds * 0.5, ds, ds);
        } else {
          ctx.beginPath();
          ctx.arc(tx, ty, tickR * tScale, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = alpha;
    }

    // 3. Slider end circle (toggleable via showSliderEndCircles)
    if (
      showSliderEndCircles &&
      obj.path &&
      obj.path.length >= 2 &&
      obj.pathLengths &&
      obj.totalPathLength &&
      timeMs <= obj.endTime
    ) {
      const endFrac = (obj.slides ?? 1) % 2 === 1 ? 1 : 0;
      const tailPt = sampleSliderPath(
        obj.path,
        obj.pathLengths,
        obj.totalPathLength,
        Math.min(endFrac, snakeProgress >= 0.98 ? endFrac : snakeProgress),
      );
      const tx = this.osuToCanvasX(tailPt.x + ox);
      const ty = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (tailPt.y + oy) : tailPt.y + oy);
      if (this.skin.images['sliderendcircle'] || this.skin.images['sliderendcircleoverlay']) {
        this.drawCircleBody(ctx, tx, ty, rPx, color, obj.comboNumber, 'sliderend', false);
      }
    }

    // 4. Reverse arrows (exact 2.0 * rPx sprite size with beat pulse & bounce)
    const slides = obj.slides ?? 1;
    if (slides > 1 && obj.path && obj.pathLengths && obj.totalPathLength && timeMs <= obj.endTime) {
      const slideDur = obj.slideDuration ?? (obj.endTime - obj.time) / slides;
      const curSpan = Math.max(0, Math.floor((timeMs - obj.time) / Math.max(1, slideDur)));
      if (curSpan < slides - 1) {
        const atEnd = curSpan % 2 === 0;
        const pt = sampleSliderPath(obj.path, obj.pathLengths, obj.totalPathLength, atEnd ? 1 : 0);
        const prev = sampleSliderPath(
          obj.path,
          obj.pathLengths,
          obj.totalPathLength,
          atEnd ? 0.94 : 0.06,
        );
        const cx = this.osuToCanvasX(pt.x + ox);
        const cy = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (pt.y + oy) : pt.y + oy);
        const prx = this.osuToCanvasX(prev.x + ox);
        const pry = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (prev.y + oy) : prev.y + oy);
        const angle = Math.atan2(pry - cy, prx - cx);
        const beatMs = Math.max(220, 60000 / Math.max(60, this.map?.metadata.bpmMain || 120));
        const beatPhase = (timeMs % beatMs) / beatMs;
        const pulse = 1 + 0.14 * Math.pow(1 - beatPhase, 2);
        const arrowImg = this.skin.images['reversearrow'];

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        if (arrowImg) {
          const sz = rPx * 2.0 * pulse;
          ctx.drawImage(arrowImg, -sz * 0.5, -sz * 0.5, sz, sz);
        } else {
          const sz = rPx * 0.56 * pulse;
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = Math.max(2, sz * 0.2);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(-sz * 0.4, -sz * 0.6);
          ctx.lineTo(sz * 0.45, 0);
          ctx.lineTo(-sz * 0.4, sz * 0.6);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 5. Slider head circle + exact approach ring
    if (dt >= -10) {
      const hx = this.osuToCanvasX(obj.stackedX);
      const hy = this.osuToCanvasY(hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY);
      this.drawCircleBody(ctx, hx, hy, rPx, color, obj.comboNumber, 'sliderstart', showComboNumbers);
      if (dt > 0 && (!hidden || obj.index === 0)) {
        const frac = dt / Math.max(1, preempt);
        const arPx = rPx * (1 + frac * 2.0);
        const arAlpha =
          0.9 * Math.min(1, (preempt - dt) / Math.max(1, Math.min(fadeIn * 2, preempt)));
        ctx.globalAlpha = arAlpha;
        const approachSprite = this.getApproachSprite(color, rPx);
        if (approachSprite) {
          ctx.drawImage(approachSprite, hx - arPx, hy - arPx, arPx * 2, arPx * 2);
        } else {
          ctx.beginPath();
          ctx.arc(hx, hy, arPx, 0, Math.PI * 2);
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(1.8, 3.0 * this.scale);
          ctx.stroke();
        }
        ctx.globalAlpha = alpha;
      }
    }

    // 6. Active slider ball (animated sliderb0..9 rotated along tangent + reverse flip) + sliderfollowcircle
    if (timeMs >= obj.time && timeMs <= obj.endTime + 160) {
      const sampleT = Math.min(timeMs, obj.endTime);
      const ballOsu = getSliderBallPosition(obj, sampleT, hardRock);
      const bx = this.osuToCanvasX(ballOsu.x);
      const by = this.osuToCanvasY(ballOsu.y);

      let followScale = 1;
      let followAlpha = 1;
      if (timeMs <= obj.endTime) {
        const sinceStart = timeMs - obj.time;
        const ep = Math.min(1, sinceStart / 180);
        followScale = 0.5 + 0.5 * (1 - Math.pow(1 - ep, 3));
        followAlpha = Math.min(1, sinceStart / 100);
      } else {
        const sinceEnd = timeMs - obj.endTime;
        const p = Math.min(1, sinceEnd / 160);
        followScale = 1 - 0.2 * p;
        followAlpha = Math.max(0, 1 - p);
      }

      const followImg = this.skin.images['sliderfollowcircle'];
      ctx.globalAlpha = followAlpha;
      if (followImg) {
        const fSz = rPx * 4.4 * followScale;
        ctx.drawImage(followImg, bx - fSz * 0.5, by - fSz * 0.5, fSz, fSz);
      } else {
        ctx.beginPath();
        ctx.arc(bx, by, rPx * 2.0 * followScale, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.68)';
        ctx.lineWidth = Math.max(1.8, 2.5 * this.scale);
        ctx.stroke();
      }

      if (timeMs <= obj.endTime) {
        ctx.globalAlpha = 1;
        const aheadOsu = getSliderBallPosition(obj, Math.min(obj.endTime, sampleT + 8), hardRock);
        const tangent = Math.atan2(aheadOsu.y - ballOsu.y, aheadOsu.x - ballOsu.x);
        const slideDur = obj.slideDuration ?? (obj.endTime - obj.time) / Math.max(1, slides);
        const spanIdx = Math.floor((sampleT - obj.time) / Math.max(1, slideDur));
        const flipBall = spanIdx % 2 === 1;

        if (this.sliderBallFrames.length > 0) {
          const fps = this.skin.config.animationFramerate || 60;
          const frameIdx =
            Math.floor(((timeMs - obj.time) / 1000) * fps) % this.sliderBallFrames.length;
          const ballImg = this.sliderBallFrames[Math.max(0, frameIdx)];
          const bSz = rPx * 2.0;
          ctx.save();
          ctx.translate(bx, by);
          ctx.rotate(tangent);
          if (flipBall) ctx.scale(1, -1);
          ctx.drawImage(ballImg, -bSz * 0.5, -bSz * 0.5, bSz, bSz);
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(bx, by, rPx * 0.9, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = Math.max(2, 3 * this.scale);
          ctx.stroke();
        }
      }
    }

    ctx.globalAlpha = 1;
  }

  private drawSpinner(
    ctx: CanvasRenderingContext2D,
    obj: HitObject,
    timeMs: number,
    canvasW: number,
    canvasH: number,
  ): void {
    if (timeMs < obj.time - 300 || timeMs > obj.endTime + 240) return;
    const dur = Math.max(1, obj.endTime - obj.time);
    const prog = Math.max(0, Math.min(1, (timeMs - obj.time) / dur));
    const alpha =
      timeMs < obj.time
        ? Math.min(1, (timeMs - (obj.time - 300)) / 300)
        : timeMs > obj.endTime
          ? Math.max(0, 1 - (timeMs - obj.endTime) / 240)
          : 1;

    const cx = canvasW * 0.5;
    const cy = canvasH * 0.5;
    const outerR = Math.min(canvasW, canvasH) * 0.36;
    const innerScale = Math.max(0, 1 - prog);
    // Smooth spin acceleration over the spinner duration
    const angle = (timeMs - obj.time) * (0.012 + prog * 0.022);

    const spBg = this.skin.images['spinner-background'];
    const spBottom = this.skin.images['spinner-bottom'];
    const spGlow = this.skin.images['spinner-glow'];
    const spCircle = this.skin.images['spinner-circle'];
    const spApproach = this.skin.images['spinner-approachcircle'];
    const spTop = this.skin.images['spinner-top'];
    const spMiddle = this.skin.images['spinner-middle'];
    const spMiddle2 = this.skin.images['spinner-middle2'];
    const spMetre = this.skin.images['spinner-metre'];
    const spOsu = this.skin.images['spinner-osu'];
    const spSpin = this.skin.images['spinner-spin'];
    const spClear = this.skin.images['spinner-clear'];

    ctx.globalAlpha = alpha;

    if (spCircle || spApproach) {
      if (spBg) {
        ctx.globalAlpha = alpha * 0.55;
        ctx.drawImage(spBg, 0, 0, canvasW, canvasH);
        ctx.globalAlpha = alpha;
      }
      if (spMetre) {
        const { w: mw, h: mh } = this.getImageSize(spMetre);
        const drawH = canvasH;
        const drawW = drawH * (mw / mh);
        const clipTop = drawH * (1 - prog);
        ctx.save();
        ctx.beginPath();
        ctx.rect((canvasW - drawW) * 0.5, clipTop, drawW, drawH - clipTop);
        ctx.clip();
        ctx.globalAlpha = alpha * 0.8;
        ctx.drawImage(spMetre, (canvasW - drawW) * 0.5, 0, drawW, drawH);
        ctx.restore();
        ctx.globalAlpha = alpha;
      }
      const d = outerR * 2;
      if (spGlow && prog > 0.35) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = alpha * Math.min(0.6, (prog - 0.35) * 0.9);
        const gSize = outerR * 2.35;
        ctx.drawImage(spGlow, cx - gSize * 0.5, cy - gSize * 0.5, gSize, gSize);
        ctx.restore();
      }
      if (spBottom) ctx.drawImage(spBottom, cx - outerR, cy - outerR, d, d);
      if (spCircle) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.drawImage(spCircle, -outerR * 0.92, -outerR * 0.92, outerR * 1.84, outerR * 1.84);
        ctx.restore();
      }
      if (spTop) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle * 0.6);
        ctx.drawImage(spTop, -outerR * 0.92, -outerR * 0.92, outerR * 1.84, outerR * 1.84);
        ctx.restore();
      }
      if (spMiddle) {
        ctx.drawImage(spMiddle, cx - outerR * 0.92, cy - outerR * 0.92, outerR * 1.84, outerR * 1.84);
      }
      if (spMiddle2) {
        const m2 = Math.max(10, outerR * 0.055);
        ctx.drawImage(spMiddle2, cx - m2, cy - m2, m2 * 2, m2 * 2);
      }
      if (spApproach) {
        const { w: aw, h: ah } = this.getImageSize(spApproach);
        const aH = outerR * 2 * innerScale;
        const aW = aH * (aw / ah);
        ctx.drawImage(spApproach, cx - aW * 0.5, cy - aH * 0.5, aW, aH);
      }
      if (spOsu) {
        const { w: ow, h: oh } = this.getImageSize(spOsu);
        const ohDraw = outerR * 0.2;
        const owDraw = ohDraw * (ow / oh);
        ctx.drawImage(spOsu, cx - owDraw * 0.5, cy - outerR * 0.58, owDraw, ohDraw);
      }
      if (prog < 0.72 && spSpin) {
        const { w: sw0, h: sh0 } = this.getImageSize(spSpin);
        const sh = outerR * 0.26;
        const sw = sh * (sw0 / sh0);
        ctx.drawImage(spSpin, cx - sw * 0.5, cy + outerR * 0.36, sw, sh);
      } else if (prog >= 0.72 && spClear) {
        const { w: cw0, h: ch0 } = this.getImageSize(spClear);
        const clearDt = Math.max(0, prog - 0.72) / 0.12;
        const cPop =
          clearDt < 0.6 ? 0.5 + 0.7 * (clearDt / 0.6) : clearDt < 1 ? 1.2 - 0.2 * ((clearDt - 0.6) / 0.4) : 1;
        const ch = outerR * 0.28 * cPop;
        const cw = ch * (cw0 / Math.max(1, ch0));
        ctx.drawImage(spClear, cx - cw * 0.5, cy - outerR * 0.52 - ch * 0.5, cw, ch);
      }
      ctx.globalAlpha = 1;
      return;
    }

    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, outerR * innerScale, 0, Math.PI * 2);
    ctx.strokeStyle = '#F4A9C4';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.strokeStyle = 'rgba(230,235,245,0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = i * (Math.PI / 2);
      ctx.moveTo(Math.cos(a) * 16, Math.sin(a) * 16);
      ctx.lineTo(Math.cos(a) * outerR * 0.52, Math.sin(a) * outerR * 0.52);
    }
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${Math.max(12, Math.round(outerR * 0.14))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(prog >= 0.75 ? 'CLEAR' : 'SPIN', cx, cy + outerR * 0.65);
    ctx.globalAlpha = 1;
  }

  private drawHitBursts(
    ctx: CanvasRenderingContext2D,
    timeMs: number,
    hardRock: boolean,
    lastJudgIdx: number,
  ): void {
    if (!this.map) return;
    const windowMs = 520;
    const objs = this.map.hitObjects;
    const lightingImg = this.skin.images['lighting'];

    for (let i = lastJudgIdx; i >= 0; i--) {
      const ev = this.judgementEvents[i];
      const dt = timeMs - ev.time;
      if (dt > windowMs) break;
      const dur =
        ev.burstKey === 'hit300'
          ? 280
          : ev.burstKey === 'hit300g' || ev.burstKey === 'hit300k'
            ? 440
            : windowMs;
      if (dt > dur) continue;

      const obj = objs[i];
      if (!obj) continue;
      const pos =
        obj.type === 'slider'
          ? getSliderBallPosition(obj, obj.endTime, hardRock)
          : { x: obj.stackedX, y: hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY };
      const px = this.osuToCanvasX(pos.x);
      const py = this.osuToCanvasY(pos.y);

      const prog = Math.max(0, Math.min(1, dt / dur));
      const alpha = prog < 0.6 ? 1 : 1 - (prog - 0.6) / 0.4;

      // Subtle official lighting.png glow behind hit judgements
      if (lightingImg && ev.judgement !== 0 && dt < 240) {
        const lProg = dt / 240;
        const lSize = 68 * this.scale * (0.85 + lProg * 0.45);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = (1 - lProg) * 0.42;
        ctx.drawImage(lightingImg, px - lSize, py - lSize, lSize * 2, lSize * 2);
        ctx.restore();
      }

      const img = this.skin.images[ev.burstKey] ?? this.skin.images[`hit${ev.judgement}`];

      // Authentic osu!/osu!droid pop curve (0.6 -> 1.12 -> 0.96 -> 1.0) and hit0 slam/tilt/drop
      let popScale = 1;
      let yOffset = 0;
      let tilt = 0;
      if (ev.judgement === 0) {
        popScale = dt < 100 ? 1.55 - 0.55 * (dt / 100) : 1;
        yOffset = prog * prog * 34 * this.scale;
        tilt = (i % 2 === 0 ? 1 : -1) * 0.18 * prog;
      } else {
        if (dt < 60) popScale = 0.6 + 0.52 * (dt / 60);
        else if (dt < 105) popScale = 1.12 - 0.16 * ((dt - 60) / 45);
        else if (dt < 145) popScale = 0.96 + 0.04 * ((dt - 105) / 40);
        else popScale = 1.0;
      }

      ctx.globalAlpha = alpha;
      if (img) {
        const { w: iw, h: ih } = this.getImageSize(img);
        const drawH = (ev.judgement === 0 ? 44 : 40) * this.scale * popScale;
        const drawW = drawH * (iw / Math.max(1, ih));
        ctx.save();
        ctx.translate(px, py + yOffset);
        if (tilt) ctx.rotate(tilt);
        ctx.drawImage(img, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
        ctx.restore();
      } else {
        ctx.fillStyle =
          ev.judgement === 300
            ? '#56B6C2'
            : ev.judgement === 100
              ? '#4ADE80'
              : ev.judgement === 50
                ? '#FBBF24'
                : '#F43F5E';
        ctx.font = `700 ${Math.max(12, Math.round(18 * this.scale * popScale))}px "JetBrains Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(ev.judgement === 0 ? 'X' : String(ev.judgement), px, py + yOffset - dt * 0.02);
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawFlashlightMask(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    fx: number,
    fy: number,
  ): void {
    const flLayer = this.skin.images['flashlight_dim_layer'];
    const flCursor = this.skin.images['flashlight_cursor'];
    if (flCursor || flLayer) {
      if (flLayer) {
        ctx.globalAlpha = 0.92;
        ctx.drawImage(flLayer, 0, 0, w, h);
      }
      if (flCursor) {
        const { w: iw, h: ih } = this.getImageSize(flCursor);
        const drawW = Math.max(w, h * (iw / ih)) * 1.4;
        const drawH = drawW * (ih / iw);
        ctx.globalAlpha = 1;
        ctx.drawImage(flCursor, fx - drawW * 0.5, fy - drawH * 0.5, drawW, drawH);
      }
      ctx.globalAlpha = 1;
      return;
    }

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
    const trailDurationMs = 110 + maxTrail * 6.5;

    for (let i = 0; i < pointers.length; i++) {
      const p = pointers[i];
      const cx = this.osuToCanvasX(p.x);
      const cy = this.osuToCanvasY(p.y);
      let list = this.trails.get(p.id);
      if (!list) {
        list = [];
        this.trails.set(p.id, list);
      }
      const prev = list[list.length - 1];
      let dSq = 1e9;
      if (prev) {
        const dx = cx - prev.x;
        const dy = cy - prev.y;
        dSq = dx * dx + dy * dy;
      }
      if (!prev || dSq > 16 || timeMs - prev.time > 18) {
        list.push({ x: cx, y: cy, time: timeMs });
      }
      if (p.down && settings.showTouchRipples && (!prev || dSq > 100)) {
        this.ripples.push({ x: cx, y: cy, time: timeMs });
      }
    }

    // In-place prune (zero array allocations)
    for (const [pid, list] of this.trails.entries()) {
      let dropCount = 0;
      while (dropCount < list.length && timeMs - list[dropCount].time > trailDurationMs) {
        dropCount++;
      }
      if (dropCount > 0) list.splice(0, dropCount);
      if (list.length === 0) this.trails.delete(pid);
    }

    let rDrop = 0;
    while (rDrop < this.ripples.length && timeMs - this.ripples[rDrop].time > 260) {
      rDrop++;
    }
    if (rDrop > 0) this.ripples.splice(0, rDrop);

    // Draw touch ripples (soft pink AMOLED accent)
    ctx.strokeStyle = '#F4A9C4';
    ctx.lineWidth = 2;
    for (let i = 0; i < this.ripples.length; i++) {
      const r = this.ripples[i];
      const frac = (timeMs - r.time) / 260;
      ctx.globalAlpha = (1 - frac) * 0.36;
      ctx.beginPath();
      ctx.arc(r.x, r.y, (10 + frac * 30) * this.scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Draw tapered trails (or official cursortrail.png stamps!)
    const trailImg = this.skin.images['cursortrail'];
    if (maxTrail > 0) {
      if (trailImg) {
        const tSzBase = 22 * settings.cursorSize * this.scale;
        for (const list of this.trails.values()) {
          for (let i = 0; i < list.length; i++) {
            const pt = list[i];
            const age = 1 - (timeMs - pt.time) / trailDurationMs;
            if (age <= 0.05) continue;
            const sz = tSzBase * (0.45 + 0.55 * age);
            ctx.globalAlpha = age * 0.68;
            ctx.drawImage(trailImg, pt.x - sz * 0.5, pt.y - sz * 0.5, sz, sz);
          }
        }
        ctx.globalAlpha = 1;
      } else {
        ctx.lineCap = 'round';
        for (const [pid, list] of this.trails.entries()) {
          if (list.length < 2) continue;
          const baseColor = pid === 0 ? '#F4A9C4' : pid === 1 ? '#8FD3E8' : '#F2D69B';
          ctx.strokeStyle = baseColor;
          const wBase = 8.5 * settings.cursorSize * this.scale;
          for (let i = 1; i < list.length; i++) {
            const a = list[i - 1];
            const b = list[i];
            const age = 1 - (timeMs - b.time) / trailDurationMs;
            if (age <= 0.03) continue;
            ctx.globalAlpha = age * 0.52;
            ctx.lineWidth = Math.max(1, age * wBase);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;
      }
    }

    // Active cursors (exact scale + smooth lerped CursorExpand + CursorRotate)
    const cursorImg = this.skin.images['cursor'];
    const cursorMidImg = this.skin.images['cursormiddle'];
    const expandCursor = this.skin.config.cursorExpand !== false;
    const rotateCursor = Boolean(this.skin.config.cursorRotate);
    const rotAngle = rotateCursor ? (timeMs * 0.0012) % (Math.PI * 2) : 0;

    for (let i = 0; i < pointers.length; i++) {
      const p = pointers[i];
      const cx = this.osuToCanvasX(p.x);
      const cy = this.osuToCanvasY(p.y);
      const targetScale = p.down && expandCursor ? 1.24 : 1.0;
      const curScale = this.cursorScaleByPid.get(p.id) ?? 1.0;
      const smoothScale = curScale + (targetScale - curScale) * 0.35;
      this.cursorScaleByPid.set(p.id, smoothScale);

      const sz =
        19 *
        settings.cursorSize *
        (this.skin.config.cursorSize ?? 1) *
        this.scale *
        smoothScale;

      if (cursorImg) {
        ctx.globalAlpha = p.id === 0 ? 1 : 0.85;
        if (rotateCursor) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(rotAngle);
          ctx.drawImage(cursorImg, -sz, -sz, sz * 2, sz * 2);
          ctx.restore();
        } else {
          ctx.drawImage(cursorImg, cx - sz, cy - sz, sz * 2, sz * 2);
        }
        if (cursorMidImg) {
          ctx.drawImage(cursorMidImg, cx - sz, cy - sz, sz * 2, sz * 2);
        }
        ctx.globalAlpha = 1;
      } else {
        const ringColor = p.id === 0 ? '#F4A9C4' : pidColor(p.id);
        ctx.beginPath();
        ctx.arc(cx, cy, sz * 0.62, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fill();
        ctx.lineWidth = Math.max(2, sz * 0.18);
        ctx.strokeStyle = ringColor;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, sz * 0.18, 0, Math.PI * 2);
        ctx.fillStyle = ringColor;
        ctx.fill();
      }
    }
  }

  private buildGameplayState(timeMs: number, lastJudgIdx: number): ActiveGameplayState {
    if (lastJudgIdx < 0) {
      return {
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
    }

    const cur = this.judgementEvents[lastJudgIdx];
    const total = cur.count300 + cur.count100 + cur.count50 + cur.countMiss;
    const accuracy =
      total > 0
        ? (cur.count300 * 300 + cur.count100 * 100 + cur.count50 * 50) / (total * 300)
        : 1;

    this.tmpRecent.length = 0;
    for (let i = lastJudgIdx; i >= 0; i--) {
      const ev = this.judgementEvents[i];
      if (timeMs - ev.time > 4000) break;
      this.tmpRecent.push({ time: ev.time, offset: ev.offset, judgement: ev.judgement });
    }

    return {
      time: timeMs,
      score: cur.score,
      combo: cur.combo,
      maxCombo: cur.maxCombo,
      accuracy,
      count300: cur.count300,
      count100: cur.count100,
      count50: cur.count50,
      countMiss: cur.countMiss,
      hp: cur.hp,
      recentHitOffsets: this.tmpRecent,
      activePointers: [],
      k1Pressed: false,
      k2Pressed: false,
      k1Count: 0,
      k2Count: 0,
    };
  }

  private drawScoreSpriteText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    height: number,
    align: 'left' | 'right',
    prefix: 'score' | 'combo' = 'score',
  ): boolean {
    const len = text.length;
    for (let i = 0; i < len; i++) {
      const ch = text[i];
      let im: ImageBitmap | HTMLImageElement | undefined;
      if (ch === '.') im = this.skin.images[`${prefix}-dot`] ?? this.skin.images['score-dot'];
      else if (ch === ',') im = this.skin.images[`${prefix}-comma`] ?? this.skin.images['score-comma'];
      else if (ch === '%') im = this.skin.images[`${prefix}-percent`] ?? this.skin.images['score-percent'];
      else if (ch === 'x' || ch === 'X') im = this.skin.images[`${prefix}-x`] ?? this.skin.images['score-x'];
      else if (ch >= '0' && ch <= '9') im = this.skin.images[`${prefix}-${ch}`] ?? this.skin.images[`score-${ch}`];
      if (!im) return false;
      this.tmpImgs[i] = im;
    }

    const rawOverlap =
      prefix === 'combo'
        ? this.skin.config.comboOverlap ?? this.skin.config.scoreOverlap ?? 0
        : this.skin.config.scoreOverlap ?? 0;
    const overlap = rawOverlap * (height / 36);
    let totalW = 0;
    for (let i = 0; i < len; i++) {
      const im = this.tmpImgs[i]!;
      const iw = im instanceof HTMLImageElement ? im.naturalWidth : im.width;
      const ih = im instanceof HTMLImageElement ? im.naturalHeight : im.height;
      const w = height * (iw / Math.max(1, ih));
      this.tmpWidths[i] = w;
      totalW += w - (i > 0 ? overlap : 0);
    }

    let curX = align === 'right' ? x - totalW : x;
    for (let i = 0; i < len; i++) {
      const w = this.tmpWidths[i];
      ctx.drawImage(this.tmpImgs[i]!, curX, y, w, height);
      curX += w - overlap;
    }
    return true;
  }

  private computeGradeKey(state: ActiveGameplayState, mods: string[]): string {
    const total = state.count300 + state.count100 + state.count50 + state.countMiss;
    const silver = mods.includes('HD') || mods.includes('FL');
    if (total === 0) return silver ? 'ranking-xh-small' : 'ranking-x-small';
    if (state.count100 === 0 && state.count50 === 0 && state.countMiss === 0) {
      return silver ? 'ranking-xh-small' : 'ranking-x-small';
    }
    const r300 = state.count300 / total;
    const r50 = state.count50 / total;
    if (r300 > 0.9 && r50 <= 0.01 && state.countMiss === 0) {
      return silver ? 'ranking-sh-small' : 'ranking-s-small';
    }
    if ((r300 > 0.8 && state.countMiss === 0) || r300 > 0.9) return 'ranking-a-small';
    if ((r300 > 0.7 && state.countMiss === 0) || r300 > 0.8) return 'ranking-b-small';
    if (r300 > 0.6) return 'ranking-c-small';
    return 'ranking-d-small';
  }

  private drawHud(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: ActiveGameplayState,
    settings: RenderSettings,
    useRealReplay: boolean,
  ): void {
    const pad = Math.round(Math.max(14, w * 0.02));
    const baseFont = Math.max(11, Math.round(h * 0.026));

    // Top-left HP bar (1-to-1 GameScene.java scorebar-bg / colour / ki / kidanger / kidanger2 / marker)
    const hpW = Math.min(290, w * 0.29);
    const sbBg = this.skin.images['scorebar-bg'];
    const sbCol = this.skin.images['scorebar-colour'];
    const sbKi = this.skin.images['scorebar-ki'];
    const sbDanger = this.skin.images['scorebar-kidanger'];
    const sbDanger2 = this.skin.images['scorebar-kidanger2'];
    const sbMarker = this.skin.images['scorebar-marker'];
    let infoY = pad + 12;

    if (sbBg && sbCol) {
      const { w: bgW, h: bgH } = this.getImageSize(sbBg);
      const { w: colNatW, h: colNatH } = this.getImageSize(sbCol);
      const drawH = hpW * (bgH / Math.max(1, bgW));
      ctx.drawImage(sbBg, pad, pad, hpW, drawH);

      const colScale = hpW / Math.max(1, bgW);
      const colW = colNatW * colScale;
      const colH = Math.max(4, colNatH * colScale);
      const colX = pad + hpW * 0.018;
      const colY = pad + (drawH - colH) * 0.5;
      const fillW = Math.max(0, colW * state.hp);
      if (fillW > 1) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(colX, colY, fillW, colH);
        ctx.clip();
        ctx.drawImage(sbCol, colX, colY, colW, colH);
        ctx.restore();
      }
      const tipSprite =
        state.hp < 0.2
          ? sbDanger2 ?? sbDanger ?? sbMarker ?? sbKi
          : state.hp < 0.45
            ? sbDanger ?? sbMarker ?? sbKi
            : sbKi ?? sbMarker;
      if (tipSprite) {
        const ms = Math.max(12, drawH * 0.78);
        ctx.drawImage(tipSprite, colX + fillW - ms * 0.5, pad + drawH * 0.5 - ms * 0.5, ms, ms);
      }
      infoY = pad + drawH + 6;
    } else {
      const hpH = 5;
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(pad, pad, hpW, hpH);
      ctx.fillStyle = state.hp > 0.35 ? '#F4A9C4' : '#F28B9E';
      ctx.fillRect(pad, pad, hpW * state.hp, hpH);
    }

    if (this.map) {
      const playerLabel =
        useRealReplay && this.replay ? `Replay: ${this.replay.playerName}` : 'Auto';
      const line1 = `${this.map.metadata.artist} — ${this.map.metadata.title}`;
      const line2 = `[${this.map.metadata.version}] · ${playerLabel}${settings.mods.length ? ` · +${settings.mods.join('')}` : ''}`;
      const key = `${w}|${baseFont}|${line1}|${line2}`;
      if (this.hudHeaderKey !== key || !this.hudHeaderCache) {
        if (!this.hudHeaderCache) this.hudHeaderCache = document.createElement('canvas');
        this.hudHeaderCache.width = Math.max(120, Math.min(Math.round(w * 0.62), 680));
        this.hudHeaderCache.height = Math.round(baseFont * 2.1);
        const hctx = this.hudHeaderCache.getContext('2d');
        if (hctx) {
          hctx.clearRect(0, 0, this.hudHeaderCache.width, this.hudHeaderCache.height);
          hctx.fillStyle = 'rgba(250,244,247,0.92)';
          hctx.font = `600 ${Math.max(11, Math.round(baseFont * 0.72))}px "Plus Jakarta Sans", sans-serif`;
          hctx.textAlign = 'left';
          hctx.textBaseline = 'top';
          hctx.fillText(line1, 0, 0);
          hctx.fillStyle = 'rgba(182,163,173,0.88)';
          hctx.font = `500 ${Math.max(10, Math.round(baseFont * 0.58))}px "JetBrains Mono", monospace`;
          hctx.fillText(line2, 0, Math.round(baseFont * 0.9));
        }
        this.hudHeaderKey = key;
      }
      ctx.drawImage(this.hudHeaderCache, pad, infoY);
    }

    // Score & Accuracy (uses official score-* sprites when loaded!)
    const scoreStr = String(state.score).padStart(8, '0');
    const scoreH = Math.round(baseFont * 1.38);
    if (!this.drawScoreSpriteText(ctx, scoreStr, w - pad, pad - 2, scoreH, 'right', 'score')) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `600 ${Math.round(baseFont * 1.45)}px "JetBrains Mono", monospace`;
      ctx.fillText(scoreStr, w - pad, pad - 2);
    }

    const accStr = `${(state.accuracy * 100).toFixed(2)}%`;
    const accH = Math.round(baseFont * 0.85);
    if (!this.drawScoreSpriteText(ctx, accStr, w - pad, pad + scoreH + 4, accH, 'right', 'score')) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(250,244,247,0.92)';
      ctx.font = `500 ${Math.round(baseFont * 0.85)}px "JetBrains Mono", monospace`;
      ctx.fillText(accStr, w - pad, pad + Math.round(baseFont * 1.58));
    }

    // Live Grade badge (ranking-*-small) + authentic osu!droid mod icons beneath accuracy
    const modRowY = pad + scoreH + accH + 10;
    const gradeKey = this.computeGradeKey(state, settings.mods);
    const gradeImg = this.skin.images[gradeKey];
    let rightCursor = w - pad;
    if (gradeImg) {
      const { w: gw, h: gh } = this.getImageSize(gradeImg);
      const ghDraw = Math.max(22, Math.round(baseFont * 1.25));
      const gwDraw = ghDraw * (gw / Math.max(1, gh));
      rightCursor -= gwDraw;
      ctx.drawImage(gradeImg, rightCursor, modRowY, gwDraw, ghDraw);
      rightCursor -= 8;
    }

    if (settings.mods.length > 0) {
      const modAssetMap: Record<string, string> = {
        HD: 'selection-mod-hidden',
        HR: 'selection-mod-hardrock',
        DT: 'selection-mod-doubletime',
        NC: 'selection-mod-nightcore',
        EZ: 'selection-mod-easy',
        HT: 'selection-mod-halftime',
        FL: 'selection-mod-flashlight',
        NF: 'selection-mod-nofail',
      };
      const iconSize = Math.max(20, Math.round(baseFont * 1.15));
      for (let i = settings.mods.length - 1; i >= 0; i--) {
        const modImg = this.skin.images[modAssetMap[settings.mods[i]] ?? ''];
        if (!modImg) continue;
        const { w: iw, h: ih } = this.getImageSize(modImg);
        const iwDraw = iconSize * (iw / ih);
        rightCursor -= iwDraw;
        ctx.drawImage(modImg, rightCursor, modRowY, iwDraw, iconSize);
        rightCursor -= 4;
      }
    }

    // Authentic two-layer osu!/osu!droid combo bump (ghost echo + crisp pop)
    const comboStr = `${state.combo}x`;
    let comboPop = 1;
    let echoPop = 0;
    let echoAlpha = 0;
    if (state.recentHitOffsets.length > 0 && state.combo > 0) {
      const sinceLast = state.time - state.recentHitOffsets[0].time;
      if (sinceLast >= 0 && sinceLast < 300) {
        if (sinceLast < 140) {
          comboPop = 1 + 0.14 * (1 - sinceLast / 140);
        }
        const ep = sinceLast / 300;
        echoPop = 1.45 - 0.45 * ep;
        echoAlpha = 0.34 * (1 - ep);
      }
    }
    if (echoAlpha > 0.02) {
      const echoH = Math.round(baseFont * 1.75 * echoPop);
      ctx.globalAlpha = echoAlpha;
      if (!this.drawScoreSpriteText(ctx, comboStr, pad, h - pad - echoH, echoH, 'left', 'combo')) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `700 ${Math.round(baseFont * 1.85 * echoPop)}px "JetBrains Mono", monospace`;
        ctx.fillText(comboStr, pad, h - pad);
      }
      ctx.globalAlpha = 1;
    }
    const comboH = Math.round(baseFont * 1.75 * comboPop);
    if (!this.drawScoreSpriteText(ctx, comboStr, pad, h - pad - comboH, comboH, 'left', 'combo')) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.round(baseFont * 1.85 * comboPop)}px "JetBrains Mono", monospace`;
      ctx.fillText(comboStr, pad, h - pad);
    }

    // Live song progress hairline (soft pink)
    if (this.map) {
      const p = Math.max(0, Math.min(1, state.time / Math.max(1, this.map.metadata.duration)));
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(0, 0, w, 3);
      ctx.fillStyle = '#F4A9C4';
      ctx.fillRect(0, 0, w * p, 3);

      // GameScene.java:1362 scrolling replay marquee + play-unranked badge
      const playerName = useRealReplay && this.replay ? this.replay.playerName : 'osu!';
      const marqueeText = `Watching ${playerName} play ${this.map.metadata.artist} - ${this.map.metadata.title} [${this.map.metadata.version}]`;
      const cycle = 22_000;
      const mp = (state.time % cycle) / cycle;
      const marqueeX = w + 20 - mp * (w + marqueeText.length * baseFont * 0.55 + 60);
      ctx.save();
      ctx.globalAlpha = 0.65;
      ctx.fillStyle = '#FAF4F7';
      ctx.font = `500 ${Math.max(11, Math.round(baseFont * 0.72))}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(marqueeText, marqueeX, Math.round(h * 0.145));
      ctx.restore();

      const hasUnranked = settings.mods.includes('AT') || !useRealReplay;
      const unrankedImg = this.skin.images['play-unranked'];
      if (hasUnranked && unrankedImg && state.time < 2400) {
        const ua = state.time < 1500 ? 0.9 : Math.max(0, 0.9 * (1 - (state.time - 1500) / 900));
        if (ua > 0.02) {
          const { w: uw, h: uh } = this.getImageSize(unrankedImg);
          const dh = Math.min(h * 0.075, 42);
          const dw = dh * (uw / Math.max(1, uh));
          ctx.globalAlpha = ua;
          ctx.drawImage(unrankedImg, (w - dw) * 0.5, Math.round(h * 0.06), dw, dh);
          ctx.globalAlpha = 1;
        }
      }
    }
  }

  private renderIntroScene(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    prog: number,
    settings: RenderSettings,
    useRealReplay: boolean,
  ): void {
    if (!this.map || !this.diff) return;
    const fadeIn = Math.min(1, prog / 0.16);
    const fadeOut = prog > 0.84 ? Math.max(0, (1 - prog) / 0.16) : 1;
    const alpha = Math.min(fadeIn, fadeOut);
    const slideY = (1 - Math.min(1, prog / 0.22)) * 18;

    ctx.save();
    ctx.globalAlpha = alpha;

    // AMOLED framed card
    const cardW = Math.min(w * 0.82, 740);
    const cardH = Math.min(h * 0.62, 340);
    const cardX = (w - cardW) * 0.5;
    const cardY = (h - cardH) * 0.5 + slideY;

    ctx.fillStyle = 'rgba(8, 6, 8, 0.92)';
    ctx.fillRect(cardX, cardY, cardW, cardH);
    ctx.strokeStyle = 'rgba(244, 169, 196, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(cardX, cardY, cardW, cardH);

    // Top pink accent line
    ctx.fillStyle = '#F4A9C4';
    ctx.fillRect(cardX, cardY, cardW, 3);

    const pad = Math.round(cardW * 0.055);
    let textX = cardX + pad;

    // Beatmap cover/background preview inside card on the left
    const thumbSize = Math.min(cardH - pad * 2, Math.round(cardW * 0.3));
    if (this.bgImage && this.bgImage.naturalWidth > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(cardX + pad, cardY + pad, thumbSize, thumbSize);
      ctx.clip();
      const iw = this.bgImage.naturalWidth;
      const ih = this.bgImage.naturalHeight;
      const ratio = Math.max(thumbSize / iw, thumbSize / ih);
      const dw = iw * ratio;
      const dh = ih * ratio;
      ctx.drawImage(
        this.bgImage,
        cardX + pad + (thumbSize - dw) * 0.5,
        cardY + pad + (thumbSize - dh) * 0.5,
        dw,
        dh,
      );
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1;
      ctx.strokeRect(cardX + pad, cardY + pad, thumbSize, thumbSize);
      textX = cardX + pad + thumbSize + Math.round(pad * 0.8);
    }

    const availW = cardX + cardW - pad - textX;
    const titlePx = Math.max(18, Math.round(cardH * 0.088));
    const subPx = Math.max(13, Math.round(cardH * 0.054));
    const monoPx = Math.max(11, Math.round(cardH * 0.044));

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#F4A9C4';
    ctx.font = `600 ${monoPx}px "JetBrains Mono", monospace`;
    ctx.fillText(this.map.metadata.artist.toUpperCase(), textX, cardY + pad, availW);

    ctx.fillStyle = '#FAF4F7';
    ctx.font = `700 ${titlePx}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(this.map.metadata.title, textX, cardY + pad + monoPx + 8, availW);

    ctx.fillStyle = '#B6A3AD';
    ctx.font = `500 ${subPx}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(
      `[${this.map.metadata.version}] · Mapped by ${this.map.metadata.creator}`,
      textX,
      cardY + pad + monoPx + titlePx + 18,
      availW,
    );

    const statsY = cardY + pad + monoPx + titlePx + subPx + 36;
    ctx.fillStyle = '#FAF4F7';
    ctx.font = `600 ${monoPx}px "JetBrains Mono", monospace`;
    const bpm = Math.round(this.map.metadata.bpmMain * this.diff.speedMultiplier);
    ctx.fillText(
      `AR ${this.diff.ar.toFixed(1)}   CS ${this.diff.cs.toFixed(1)}   OD ${this.diff.od.toFixed(1)}   HP ${this.diff.hp.toFixed(1)}   ${bpm} BPM`,
      textX,
      statsY,
      availW,
    );

    // Player & Mods footer row inside Intro card
    const footerY = cardY + cardH - pad - Math.max(36, Math.round(cardH * 0.14));
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(textX, footerY - 12, availW, 1);

    let playerTextX = textX;
    const avatarSz = Math.max(28, Math.round(cardH * 0.12));
    if (this.playerAvatarImg && this.playerAvatarImg.naturalWidth > 0) {
      ctx.drawImage(this.playerAvatarImg, textX, footerY, avatarSz, avatarSz);
      ctx.strokeStyle = 'rgba(244,169,196,0.5)';
      ctx.strokeRect(textX, footerY, avatarSz, avatarSz);
      playerTextX += avatarSz + 10;
    }

    const playerLabel = useRealReplay && this.replay ? this.replay.playerName : 'Autoplay';
    ctx.fillStyle = '#FAF4F7';
    ctx.font = `600 ${subPx}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(playerLabel, playerTextX, footerY + 2, availW);

    ctx.fillStyle = '#7A6771';
    ctx.font = `500 ${monoPx}px "JetBrains Mono", monospace`;
    const modsText = settings.mods.length > 0 ? `+${settings.mods.join('')}` : 'NoMod';
    ctx.fillText(
      `${modsText} · ${settings.circleSizeMode === 'droid' ? 'osu!droid CS' : 'osu!std CS'}`,
      playerTextX,
      footerY + subPx + 6,
      availW,
    );

    ctx.restore();
  }

  private renderOutroScene(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    prog: number,
    state: ActiveGameplayState,
    settings: RenderSettings,
    useRealReplay: boolean,
  ): void {
    if (!this.map) return;
    const fadeIn = Math.min(1, prog / 0.14);
    const fadeOut = prog > 0.9 ? Math.max(0, (1 - prog) / 0.1) : 1;
    const alpha = Math.min(fadeIn, fadeOut);

    // Use authentic replay statistics when available for the outro results screen
    const rStats = useRealReplay && this.replay ? this.replay.stats : null;
    const finalScore = rStats && rStats.score > 0 ? rStats.score : state.score;
    const finalCombo = rStats && rStats.maxCombo > 0 ? rStats.maxCombo : state.maxCombo;
    const finalC300 = rStats && (rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss) > 0
      ? rStats.count300
      : state.count300;
    const finalC100 = rStats && (rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss) > 0
      ? rStats.count100
      : state.count100;
    const finalC50 = rStats && (rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss) > 0
      ? rStats.count50
      : state.count50;
    const finalMiss = rStats && (rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss) > 0
      ? rStats.countMiss
      : state.countMiss;
    const finalAcc = rStats ? rStats.accuracy : state.accuracy;
    const finalUr = rStats?.unstableRate ?? 0;

    const outroState: ActiveGameplayState = {
      ...state,
      score: finalScore,
      maxCombo: finalCombo,
      accuracy: finalAcc,
      count300: finalC300,
      count100: finalC100,
      count50: finalC50,
      countMiss: finalMiss,
    };

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(0, 0, w, h);

    const cardW = Math.min(w * 0.86, 820);
    const cardH = Math.min(h * 0.72, 430);
    const cardX = (w - cardW) * 0.5;
    const cardY = (h - cardH) * 0.5;

    ctx.fillStyle = 'rgba(10, 8, 10, 0.94)';
    ctx.fillRect(cardX, cardY, cardW, cardH);
    ctx.strokeStyle = 'rgba(244, 169, 196, 0.36)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(cardX, cardY, cardW, cardH);
    ctx.fillStyle = '#F4A9C4';
    ctx.fillRect(cardX, cardY, cardW, 3);

    const pad = Math.round(cardW * 0.045);
    const headerPx = Math.max(15, Math.round(cardH * 0.062));
    const subPx = Math.max(11, Math.round(cardH * 0.04));

    // Top map & player bar
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FAF4F7';
    ctx.font = `700 ${headerPx}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(
      `${this.map.metadata.artist} — ${this.map.metadata.title} [${this.map.metadata.version}]`,
      cardX + pad,
      cardY + pad,
      cardW - pad * 2,
    );

    const playerName = useRealReplay && this.replay ? this.replay.playerName : 'Autoplay';
    ctx.fillStyle = '#B6A3AD';
    ctx.font = `500 ${subPx}px "JetBrains Mono", monospace`;
    ctx.fillText(
      `Played by ${playerName}${settings.mods.length ? ` · +${settings.mods.join('')}` : ''}`,
      cardX + pad,
      cardY + pad + headerPx + 6,
      cardW - pad * 2,
    );

    // Big Grade on the right (official ranking-x/s/a/b/c/d or fallback)
    const smallGrade = this.computeGradeKey(outroState, settings.mods);
    const fullGradeKey = smallGrade.replace('-small', '');
    const gradeImg = this.skin.images[fullGradeKey] ?? this.skin.images[smallGrade];
    const gradeAreaW = cardW * 0.34;
    const gradeCenterX = cardX + cardW - pad - gradeAreaW * 0.5;
    const gradeCenterY = cardY + cardH * 0.54;
    const popScale = prog < 0.25 ? 1.35 - 0.35 * (prog / 0.25) : 1;

    if (gradeImg) {
      const { w: gw, h: gh } = this.getImageSize(gradeImg);
      const drawH = Math.min(cardH * 0.46, 200) * popScale;
      const drawW = drawH * (gw / Math.max(1, gh));
      ctx.drawImage(gradeImg, gradeCenterX - drawW * 0.5, gradeCenterY - drawH * 0.5, drawW, drawH);
    } else {
      const letter = fullGradeKey.replace('ranking-', '').toUpperCase();
      ctx.fillStyle = letter.startsWith('X') || letter.startsWith('S') ? '#F4A9C4' : '#FAF4F7';
      ctx.font = `700 ${Math.round(cardH * 0.34 * popScale)}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(letter, gradeCenterX, gradeCenterY);
    }

    // Score, Accuracy, Combo, Hit Breakdown on left
    const leftX = cardX + pad;
    const scoreY = cardY + pad + headerPx + subPx + 24;
    const scoreH = Math.round(cardH * 0.12);
    const scoreStr = String(finalScore).padStart(8, '0');
    if (!this.drawScoreSpriteText(ctx, scoreStr, leftX, scoreY, scoreH, 'left', 'score')) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.round(cardH * 0.115)}px "JetBrains Mono", monospace`;
      ctx.fillText(scoreStr, leftX, scoreY);
    }

    const rowY = scoreY + scoreH + 18;
    const valPx = Math.max(14, Math.round(cardH * 0.068));
    const lblPx = Math.max(10, Math.round(cardH * 0.036));
    const cols = [
      { label: 'ACCURACY', value: `${(finalAcc * 100).toFixed(2)}%`, color: '#F4A9C4' },
      { label: 'MAX COMBO', value: `${finalCombo}x`, color: '#FAF4F7' },
      ...(finalUr > 0 ? [{ label: 'UR', value: finalUr.toFixed(1), color: '#8FD3E8' }] : []),
    ];
    cols.forEach((c, idx) => {
      const cx = leftX + idx * Math.round(cardW * 0.19);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#7A6771';
      ctx.font = `600 ${lblPx}px "JetBrains Mono", monospace`;
      ctx.fillText(c.label, cx, rowY);
      ctx.fillStyle = c.color;
      ctx.font = `700 ${valPx}px "JetBrains Mono", monospace`;
      ctx.fillText(c.value, cx, rowY + lblPx + 4);
    });

    const hitsY = rowY + lblPx + valPx + 24;
    const hits = [
      { label: '300', value: finalC300, color: '#8FD3E8' },
      { label: '100', value: finalC100, color: '#9EE2BD' },
      { label: '50', value: finalC50, color: '#F2D69B' },
      { label: 'MISS', value: finalMiss, color: '#F28B9E' },
    ];
    hits.forEach((item, idx) => {
      const hx = leftX + idx * Math.round(cardW * 0.145);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = item.color;
      ctx.font = `700 ${lblPx}px "JetBrains Mono", monospace`;
      ctx.fillText(item.label, hx, hitsY);
      ctx.fillStyle = '#FAF4F7';
      ctx.font = `700 ${valPx}px "JetBrains Mono", monospace`;
      ctx.fillText(String(item.value), hx, hitsY + lblPx + 4);
    });

    ctx.restore();
  }

  private drawKeyOverlay(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: ActiveGameplayState,
  ): void {
    const pad = Math.round(Math.max(14, w * 0.02));
    const box = Math.max(28, Math.round(h * 0.056));
    const gap = 6;
    const x = w - pad - box;
    const yBase = h * 0.5 - box - gap * 0.5;

    const drawKey = (label: string, y: number, active: boolean, count: number) => {
      ctx.fillStyle = active ? 'rgba(244,169,196,0.92)' : 'rgba(10,8,10,0.78)';
      ctx.strokeStyle = active ? '#F4A9C4' : 'rgba(244,169,196,0.22)';
      ctx.lineWidth = 1;
      ctx.fillRect(x, y, box, box);
      ctx.strokeRect(x, y, box, box);

      ctx.fillStyle = active ? '#14090E' : '#FAF4F7';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${Math.max(10, Math.round(box * 0.34))}px "JetBrains Mono", monospace`;
      ctx.fillText(count > 0 ? String(count) : label, x + box * 0.5, y + box * 0.5);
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
    const barW = Math.min(260, w * 0.3);
    const barH = 4;
    const x = (w - barW) * 0.5;
    const y = h - Math.max(18, h * 0.034);
    const maxWindow = this.diff?.hitWindow50 ?? 140;

    ctx.fillStyle = 'rgba(242,214,155,0.38)';
    ctx.fillRect(x, y, barW, barH);
    const w100 = ((this.diff?.hitWindow100 ?? 90) / maxWindow) * barW;
    ctx.fillStyle = 'rgba(158,226,189,0.48)';
    ctx.fillRect((w - w100) * 0.5, y, w100, barH);
    const w300 = ((this.diff?.hitWindow300 ?? 45) / maxWindow) * barW;
    ctx.fillStyle = 'rgba(143,211,232,0.88)';
    ctx.fillRect((w - w300) * 0.5, y, w300, barH);

    // Center tick
    ctx.fillStyle = '#FAF4F7';
    ctx.fillRect(w * 0.5 - 1, y - 5, 2, barH + 10);

    let weightedSum = 0;
    let weightTotal = 0;
    for (let i = 0; i < recent.length; i++) {
      const ev = recent[i];
      const age = 1 - (timeMs - ev.time) / 4000;
      if (age <= 0.02) continue;
      const frac = Math.max(-1, Math.min(1, ev.offset / maxWindow));
      const tx = w * 0.5 + frac * barW * 0.5;
      weightedSum += frac * age;
      weightTotal += age;
      ctx.globalAlpha = age;
      ctx.fillStyle =
        ev.judgement === 300 ? '#8FD3E8' : ev.judgement === 100 ? '#9EE2BD' : '#F2D69B';
      ctx.fillRect(tx - 1, y - 6, 2, barH + 12);
    }
    ctx.globalAlpha = 1;

    // Average error triangular marker (matches GameScene.java HitErrorMeter)
    if (weightTotal > 0.1) {
      const avgFrac = weightedSum / weightTotal;
      const ax = w * 0.5 + avgFrac * barW * 0.5;
      ctx.fillStyle = '#F4A9C4';
      ctx.beginPath();
      ctx.moveTo(ax, y - 4);
      ctx.lineTo(ax - 5, y - 11);
      ctx.lineTo(ax + 5, y - 11);
      ctx.closePath();
      ctx.fill();
    }
  }
}

function pidColor(pid: number): string {
  return pid === 1 ? '#8FD3E8' : pid === 2 ? '#F2D69B' : '#B8B5F5';
}
