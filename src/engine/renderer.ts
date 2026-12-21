import { getSliderBallPosition, sampleSliderPath } from './curveMath';
import {
  applyBeatmapModsToObjects,
  calculateEffectiveTrackRate,
  computeDifficulty,
  getClosestBeatDivisor,
  type ComputedDifficulty,
} from './osuParser';
import {
  buildReplayTimelineStats,
  getReplayTapStatsAt,
  precomputeSpinnerSamples,
  sampleAutoCursor,
  sampleReplayPointers,
  sampleReplayTrailStrokes,
  type SampledReplayPointer,
  type SpinnerSampleTrack,
} from './replayParser';
import type {
  ActiveGameplayState,
  ApproachDifferentStyle,
  AutoPlayStyle,
  BeatmapData,
  HitObject,
  HudElementLayoutConfig,
  OsuDroidApiScore,
  RenderSettings,
  ReplayData,
  SkinAssets,
} from '../types/osu';

interface PointerMotionState {
  lastX: number;
  lastY: number;
  lastTime: number;
  vx: number;
  vy: number;
  stretch: number;
  angle: number;
  history: Array<{ x: number; y: number; time: number }>;
}

interface TriangleSeed {
  xFrac: number;
  yOffset: number;
  size: number;
  speed: number;
  colorIdx: number;
  alpha: number;
  depth: number;
}

interface SliderCacheEntry {
  canvas: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  byteSize: number;
}

interface TrailPoint {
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
  comboIndex: number;
  aimDx: number;
  aimDy: number;
  // Precomputed prefix sums & Welford stats for O(1) HUD lookup per frame
  count300: number;
  count100: number;
  count50: number;
  countMiss: number;
  maxCombo: number;
  hp: number;
  hitCount: number;
  offsetMean: number;
  offsetM2: number;
}

const OSU_WIDTH = 512;
const OSU_HEIGHT = 384;

const DEFAULT_HUD_LAYOUT: HudElementLayoutConfig[] = [
  { type: 'accuracy_counter', anchor: 'TopRight', origin: 'TopRight', scale: 0.6 * 0.96, x: -17, y: 9 },
  { type: 'combo_counter', anchor: 'BottomLeft', origin: 'BottomLeft', scale: 1.28, x: 10, y: -10 },
  { type: 'pie_song_progress', anchor: 'TopRight', origin: 'CenterRight', scale: 1, x: 0, y: 0 },
  { type: 'health_bar', anchor: 'TopLeft', origin: 'TopLeft', scale: 1, x: 0, y: 0 },
  { type: 'score_counter', anchor: 'TopRight', origin: 'TopRight', scale: 0.96, x: -10, y: 0 },
  { type: 'hit_error_meter', anchor: 'BottomCenter', origin: 'BottomCenter', scale: 1, x: 0, y: 0 },
  { type: 'ur_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -10, y: -32 },
  { type: 'avg_offset_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -10, y: -59 },
];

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
 * High-performance osu!droid Canvas 2D renderer aligned 1:1 with GameScene.java,
 * CursorEntity/CursorSprite/CursorTrail, GameplayHUD, GameplayHitCircle,
 * GameplaySlider, and GameplayModernSpinner.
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
  private bgCacheBlur = false;
  private bgCacheImg: HTMLImageElement | null = null;
  private bgPalette: string[] = ['#F4A9C4', '#8FD3E8', '#B8B5F5', '#F2D69B'];
  private bgPaletteImg: HTMLImageElement | null = null;
  private bloomCanvas: HTMLCanvasElement | null = null;
  private triangleSeeds: TriangleSeed[] = [];

  private sliderCache = new Map<number, SliderCacheEntry>();
  private sliderCacheBytes = 0;
  private lastCacheScale = 0;
  private lastCacheHR = false;
  private lastCacheTraceable = false;
  private lastSkinId = '';
  private lastSkinImageCount = -1;
  private maxSliderCacheEntries = 280;
  private maxSliderCacheBytes = 48 * 1024 * 1024; // 48 MB RAM cap for 1 GB VMs

  private circleSpriteCache = new Map<string, HTMLCanvasElement>();
  private sliderEndSpriteCache = new Map<string, HTMLCanvasElement>();
  private approachSpriteCache = new Map<string, HTMLCanvasElement>();
  private lightingSpriteCache = new Map<string, HTMLCanvasElement>();
  private spinnerGlowCache: { img: ImageBitmap | HTMLImageElement; size: number; canvas: HTMLCanvasElement } | null = null;
  private spinnerMiddleCache = new Map<string, HTMLCanvasElement>();
  private strainGraphInactiveCache: HTMLCanvasElement | null = null;
  private strainGraphActiveCache: HTMLCanvasElement | null = null;
  private strainGraphCacheKey = '';
  private leaderboardSortedOpponents: Array<{ scoreId: string; name: string; score: number; combo: number; scoreLabel: string }> = [];
  private leaderboardCacheKey = '';
  private sliderBallFrames: Array<ImageBitmap | HTMLImageElement> = [];
  private spinnerTrackCache = new Map<number, SpinnerSampleTrack>();
  private aimMeterBgCache: HTMLCanvasElement | null = null;
  private aimMeterBgSize = 0;
  private lastSpriteRadius = 0;

  // Reusable scratch buffers to avoid per-frame GC allocations
  private tintScratchCanvas: HTMLCanvasElement | null = null;
  private paletteScratchCanvas: HTMLCanvasElement | null = null;
  private tmpImgs: Array<ImageBitmap | HTMLImageElement | undefined> = [];
  private tmpWidths: number[] = [];
  private tmpRecent: Array<{ time: number; offset: number; judgement: 300 | 100 | 50 | 0; aimDx: number; aimDy: number }> = [];

  // Ephemeral state (Auto trail + deterministic rolling HUD smoothing + osu!droid+ cursor & UI animations)
  private autoTrail: TrailPoint[] = [];
  private autoTapTimestamps: number[] = [];
  private lastRenderTimeMs = -1;
  private k1Count = 0;
  private k2Count = 0;
  private lastTapIndex = -1;
  private tapsPerSec = 0;
  private spinnerAngleRad = 0;
  private lastSpinnerObjIdx = -1;
  private displayScore = 0;
  private displayAcc = 1;
  private displayHp = 1;
  private displayPp = 0;
  private parallaxX = 0;
  private parallaxY = 0;
  private flX = OSU_WIDTH * 0.5;
  private flY = OSU_HEIGHT * 0.5;
  private flCurScale = 1;
  private flDimAlpha = 0;
  private firstAdjustableObjIndex = 0;
  private pointerMotionMap = new Map<number, PointerMotionState>();
  private prevSelfRank = -1;
  private rankClimbAnimStartMs = -1e9;

  // Cached playfield geometry & SmoothCamera transform (GameScene.java)
  private pfX = 0;
  private pfY = 0;
  private pfW = 0;
  private pfH = 0;
  private scale = 1;
  private camZoom = 1;
  private camCenterX = 0;
  private camCenterY = 0;
  private lastModSignature = '';
  private playerAvatarImg: HTMLImageElement | null = null;
  private playerAvatarUrl = '';
  private leaderboardScores: OsuDroidApiScore[] = [];
  public onAssetReady?: () => void;

  constructor(initialSkin: SkinAssets) {
    this.skin = initialSkin;
    this.refreshSliderBallFrames();
    this.initTriangleSeeds();
  }

  private initTriangleSeeds(): void {
    const out: TriangleSeed[] = [];
    let s = 133791;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 120; i++) {
      const depth = 0.35 + rand() * 0.65;
      out.push({
        xFrac: rand(),
        yOffset: rand() * 1.4,
        size: 0.45 + depth * 1.05,
        speed: 0.55 + depth * 0.85,
        colorIdx: i % 4,
        alpha: 0.08 + depth * 0.14,
        depth,
      });
    }
    this.triangleSeeds = out;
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

  public setLeaderboard(scores: OsuDroidApiScore[]): void {
    this.leaderboardScores = Array.isArray(scores) ? scores : [];
    this.leaderboardCacheKey = '';
  }

  private clearSliderCache(): void {
    for (const entry of this.sliderCache.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    this.sliderCache.clear();
    this.sliderCacheBytes = 0;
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
      this.clearSliderCache();
      this.circleSpriteCache.clear();
      this.sliderEndSpriteCache.clear();
      this.approachSpriteCache.clear();
      this.lightingSpriteCache.clear();
      this.spinnerGlowCache = null;
      this.spinnerMiddleCache.clear();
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

  /** Logical @1x 720p dimensions matching osu!droid ResourceManager (@2x divided by 2) */
  private getImageLogicalSize(key: string, img: ImageBitmap | HTMLImageElement): { w: number; h: number } {
    const { w, h } = this.getImageSize(img);
    const scale = this.skin.imageScales?.[key] ?? 1;
    return { w: w / scale, h: h / scale };
  }

  public setBeatmap(map: BeatmapData | null, settings: RenderSettings): void {
    this.map = map;
    this.clearSliderCache();
    this.strainGraphCacheKey = '';
    this.bgImage = null;
    this.bgCache = null;
    this.bgCacheDim = -1;
    this.resetEphemeral();

    if (map?.backgroundUrl) {
      const img = new Image();
      img.onload = () => {
        if (this.map === map) {
          this.bgImage = img;
          this.bgCacheDim = -1;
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
    this.leaderboardCacheKey = '';
    this.resetEphemeral();
    if (this.map) {
      this.recomputeModState(settings);
    }
  }

  private computeModSignature(settings: RenderSettings): string {
    const ms = settings.modSettings;
    const msKey = ms
      ? `${ms.customSpeed ?? ''},${ms.daCS ?? ''},${ms.daAR ?? ''},${ms.daOD ?? ''},${ms.daHP ?? ''},${ms.mirrorMode ?? ''},${ms.hdOnlyFadeApproach ? 1 : 0},${ms.showFirstApproachCircle === false ? 0 : 1},${ms.flFollowDelay ?? ''},${ms.flSizeMultiplier ?? ''},${ms.flComboBasedSize === false ? 0 : 1},${ms.adScale ?? ''},${ms.adStyle ?? ''},${ms.wuInitialRate ?? ''},${ms.wuFinalRate ?? ''},${ms.wdInitialRate ?? ''},${ms.wdFinalRate ?? ''},${ms.mutedInverse ? 1 : 0},${ms.mutedComboCount ?? ''},${ms.mutedAffectsHitSounds ? 1 : 0},${ms.randomSeed ?? ''},${ms.randomAngleSharpness ?? ''},${ms.brSpinSpeed ?? ''},${ms.brDirection ?? ''}`
      : '';
    return `${settings.mods.join(',')}|${settings.circleSizeMode ?? 'droid'}|${settings.useReplay ? 1 : 0}|${msKey}`;
  }

  public recomputeModState(settings: RenderSettings): void {
    if (!this.map) return;
    const mods = settings.mods;
    const modSettings = settings.modSettings;
    const csMode = settings.circleSizeMode ?? 'droid';
    this.lastModSignature = this.computeModSignature(settings);
    this.diff = computeDifficulty(this.map.metadata, mods, csMode, modSettings);
    applyBeatmapModsToObjects(
      this.map.hitObjects,
      this.map.timingPoints,
      this.map.metadata.stackLeniency,
      this.diff,
      mods,
      modSettings,
      csMode,
    );
    const firstNonSpinner = this.map.hitObjects.findIndex((o) => o.type !== 'spinner');
    this.firstAdjustableObjIndex = firstNonSpinner >= 0 ? firstNonSpinner : 0;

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
      mods,
      modSettings,
    );

    // Precompute spinner rotation tracks once for O(log M) drawSpinner lookup
    this.spinnerTrackCache.clear();
    const useRealReplay = settings.useReplay && this.replay !== null && this.replay.frames.length > 0;
    if (useRealReplay && this.replay) {
      for (let i = 0; i < this.map.hitObjects.length; i++) {
        const obj = this.map.hitObjects[i];
        if (obj.type === 'spinner') {
          this.spinnerTrackCache.set(
            obj.index,
            precomputeSpinnerSamples(this.replay, obj.time, obj.endTime, false, this.map),
          );
        }
      }
    }

    // Precompute prefix sums + Welford UR/AvgOffset + authentic Geki/Katsu + GameScene.java HP drain/gain simulation
    let c300 = 0;
    let c100 = 0;
    let c50 = 0;
    let cMiss = 0;
    let maxCombo = 0;
    let hp = 1.0;
    let comboHas100 = false;
    let comboHas50OrMiss = false;
    let hitCount = 0;
    let offsetMean = 0;
    let offsetM2 = 0;
    const hitObjs = this.map.hitObjects;
    const hpDiff = Math.max(0, this.diff.hp);
    const drainScale = (0.008 + hpDiff * 0.004) / 1000;

    this.judgementEvents = built.events.map((ev, idx) => {
      const prevTime = idx > 0 ? built.events[idx - 1].time : (hitObjs[0]?.time ?? 0);
      const gapMs = Math.max(0, ev.time - prevTime);
      // Skip passive drain across long breaks (>= 3.5s) matching BreakAnimator
      if (gapMs < 3500) {
        hp = Math.max(0.02, hp - gapMs * drainScale);
      }

      if (ev.combo > maxCombo) maxCombo = ev.combo;
      if (ev.judgement !== 0) {
        hitCount++;
        const delta = ev.offset - offsetMean;
        offsetMean += delta / hitCount;
        offsetM2 += delta * (ev.offset - offsetMean);
      }

      if (ev.judgement === 300) {
        c300++;
        hp = Math.min(1, hp + 0.055);
      } else if (ev.judgement === 100) {
        c100++;
        comboHas100 = true;
        hp = Math.min(1, hp + 0.022);
      } else if (ev.judgement === 50) {
        c50++;
        comboHas50OrMiss = true;
        hp = Math.max(0.04, hp - (0.02 + hpDiff * 0.004));
      } else {
        cMiss++;
        comboHas50OrMiss = true;
        hp = Math.max(0.02, hp - (0.075 + hpDiff * 0.008));
      }

      const obj = hitObjs[idx];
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
        comboIndex: obj?.comboIndex ?? 0,
        burstKey,
        count300: c300,
        count100: c100,
        count50: c50,
        countMiss: cMiss,
        maxCombo,
        hp,
        hitCount,
        offsetMean,
        offsetM2,
      };
    });

    this.clearSliderCache();
    this.circleSpriteCache.clear();
    this.sliderEndSpriteCache.clear();
    this.approachSpriteCache.clear();
    this.lightingSpriteCache.clear();
  }

  public resetEphemeral(): void {
    this.autoTrail.length = 0;
    this.autoTapTimestamps.length = 0;
    this.lastRenderTimeMs = -1;
    this.k1Count = 0;
    this.k2Count = 0;
    this.lastTapIndex = -1;
    this.tapsPerSec = 0;
    this.spinnerAngleRad = 0;
    this.lastSpinnerObjIdx = -1;
    this.displayScore = 0;
    this.displayAcc = 1;
    this.displayHp = 1;
    this.displayPp = 0;
    this.parallaxX = 0;
    this.parallaxY = 0;
    this.flX = OSU_WIDTH * 0.5;
    this.flY = OSU_HEIGHT * 0.5;
    this.flCurScale = 1;
    this.flDimAlpha = 0;
    this.pointerMotionMap.clear();
    this.prevSelfRank = -1;
    this.rankClimbAnimStartMs = -1e9;
  }

  /** Frees all offscreen canvas backing stores immediately (critical on 1 GB RAM VMs). */
  public dispose(): void {
    this.clearSliderCache();
    for (const c of this.circleSpriteCache.values()) { c.width = 0; c.height = 0; }
    this.circleSpriteCache.clear();
    for (const c of this.sliderEndSpriteCache.values()) { c.width = 0; c.height = 0; }
    this.sliderEndSpriteCache.clear();
    for (const c of this.approachSpriteCache.values()) { c.width = 0; c.height = 0; }
    this.approachSpriteCache.clear();
    for (const c of this.lightingSpriteCache.values()) { c.width = 0; c.height = 0; }
    this.lightingSpriteCache.clear();
    if (this.spinnerGlowCache) {
      this.spinnerGlowCache.canvas.width = 0;
      this.spinnerGlowCache.canvas.height = 0;
      this.spinnerGlowCache = null;
    }
    for (const c of this.spinnerMiddleCache.values()) { c.width = 0; c.height = 0; }
    this.spinnerMiddleCache.clear();
    const zeroCanvas = (c: HTMLCanvasElement | null) => {
      if (c) { c.width = 0; c.height = 0; }
    };
    zeroCanvas(this.bgCache);
    this.bgCache = null;
    zeroCanvas(this.bloomCanvas);
    this.bloomCanvas = null;
    zeroCanvas(this.tintScratchCanvas);
    this.tintScratchCanvas = null;
    zeroCanvas(this.paletteScratchCanvas);
    this.paletteScratchCanvas = null;
    zeroCanvas(this.aimMeterBgCache);
    this.aimMeterBgCache = null;
    zeroCanvas(this.strainGraphInactiveCache);
    this.strainGraphInactiveCache = null;
    zeroCanvas(this.strainGraphActiveCache);
    this.strainGraphActiveCache = null;
    this.strainGraphCacheKey = '';
    this.spinnerTrackCache.clear();
    this.pointerMotionMap.clear();
    this.leaderboardSortedOpponents = [];
    this.leaderboardCacheKey = '';
  }

  public getMutedAudioCurve(
    settings: RenderSettings,
  ): Array<{ timeMs: number; musicScale: number; sfxScale: number }> | undefined {
    if (!settings.mods.includes('MU') || this.judgementEvents.length === 0) return undefined;
    const inverse = Boolean(settings.modSettings?.mutedInverse);
    const count = Math.max(1, settings.modSettings?.mutedComboCount ?? 100);
    const affectsSfx = Boolean(settings.modSettings?.mutedAffectsHitSounds);
    const curve: Array<{ timeMs: number; musicScale: number; sfxScale: number }> = [];
    const initFrac = 0;
    const initVol = inverse ? initFrac : 1 - initFrac;
    curve.push({ timeMs: 0, musicScale: initVol, sfxScale: affectsSfx ? initVol : 1 });

    let prevVol = initVol;
    for (let i = 0; i < this.judgementEvents.length; i++) {
      const ev = this.judgementEvents[i];
      const frac = Math.max(0, Math.min(1, ev.combo / count));
      const vol = inverse ? frac : 1 - frac;
      if (Math.abs(vol - prevVol) > 0.005) {
        curve.push({ timeMs: ev.time, musicScale: vol, sfxScale: affectsSfx ? vol : 1 });
        prevVol = vol;
      }
    }
    return curve;
  }

  private getComboColors(): string[] {
    const skinColors = this.skin.config.comboColors;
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

  private getKiaiState(timeMs: number): {
    active: boolean;
    kiaiStartMs: number;
    beatLength: number;
    lastUninheritedTime: number;
    beatPhase: number;
    beatFactor: number;
  } {
    const fallbackBeat = 60000 / Math.max(40, this.map?.metadata.bpmMain || 120);
    if (!this.map || this.skin.config.disableKiai) {
      return {
        active: false,
        kiaiStartMs: -1e9,
        beatLength: fallbackBeat,
        lastUninheritedTime: 0,
        beatPhase: 0,
        beatFactor: 0,
      };
    }
    const tps = this.map.timingPoints;
    let active = false;
    let kiaiStartMs = -1e9;
    let beatLength = fallbackBeat;
    let lastUninheritedTime = tps?.[0]?.time ?? 0;

    if (tps && tps.length > 0) {
      for (let i = 0; i < tps.length; i++) {
        const tp = tps[i];
        if (tp.time <= timeMs) {
          if (tp.uninherited && tp.beatLength > 0) {
            beatLength = tp.beatLength;
            lastUninheritedTime = tp.time;
          }
          const nextKiai = (tp.effects & 1) === 1;
          if (nextKiai && !active) {
            kiaiStartMs = tp.time;
          }
          active = nextKiai;
        } else {
          break;
        }
      }
    }

    const effBeatLen = Math.max(120, beatLength);
    const beatPhase = (((timeMs - lastUninheritedTime) % effBeatLen) + effBeatLen) % effBeatLen / effBeatLen;
    const beatFactor = active ? Math.max(0, 1 - beatPhase * 1.45) : 0;
    return { active, kiaiStartMs, beatLength: effBeatLen, lastUninheritedTime, beatPhase, beatFactor };
  }

  private getSynesthesiaColor(timeMs: number): string {
    if (!this.map || this.map.timingPoints.length === 0) return '#FFFFFF';
    const div = getClosestBeatDivisor(this.map.timingPoints, timeMs);
    switch (div) {
      case 1:
        return '#FFFFFF';
      case 2:
        return '#ED1121';
      case 3:
        return '#8866EE';
      case 4:
        return '#66CCFF';
      case 6:
        return '#EEAA00';
      case 8:
        return '#FFCC22';
      case 12:
        return '#CC6600';
      case 16:
        return '#441188';
      default:
        return '#FF0000';
    }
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

  private ensureBgPalette(): string[] {
    if (this.bgPaletteImg === this.bgImage) return this.bgPalette;
    this.bgPaletteImg = this.bgImage;
    const defaults = ['#F4A9C4', '#8FD3E8', '#B8B5F5', '#F2D69B'];
    if (!this.bgImage || this.bgImage.naturalWidth <= 0) {
      this.bgPalette = defaults;
      return this.bgPalette;
    }
    try {
      if (!this.paletteScratchCanvas) {
        this.paletteScratchCanvas = document.createElement('canvas');
        this.paletteScratchCanvas.width = 16;
        this.paletteScratchCanvas.height = 16;
      }
      const pctx = this.paletteScratchCanvas.getContext('2d');
      if (!pctx) return defaults;
      pctx.drawImage(this.bgImage, 0, 0, 16, 16);
      const data = pctx.getImageData(0, 0, 16, 16).data;
      const samples: Array<{ r: number; g: number; b: number; sat: number }> = [];
      for (let i = 0; i < data.length; i += 16) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
        if (lum >= 0.16 && lum <= 0.88) {
          samples.push({ r, g, b, sat: max - min });
        }
      }
      if (samples.length < 4) {
        this.bgPalette = defaults;
        return this.bgPalette;
      }
      samples.sort((a, b) => b.sat - a.sat);
      const picked: string[] = [];
      for (let i = 0; i < samples.length && picked.length < 4; i += Math.max(1, Math.floor(samples.length / 6))) {
        const c = samples[i];
        const hex = `#${c.r.toString(16).padStart(2, '0')}${c.g.toString(16).padStart(2, '0')}${c.b.toString(16).padStart(2, '0')}`;
        if (!picked.includes(hex)) picked.push(hex);
      }
      while (picked.length < 4) picked.push(defaults[picked.length]);
      this.bgPalette = picked;
    } catch {
      this.bgPalette = defaults;
    }
    return this.bgPalette;
  }

  /**
   * Pre-bakes the dimmed (and optionally blurred / overscanned for parallax) background onto a single offscreen canvas.
   */
  private ensureBackgroundCache(
    w: number,
    h: number,
    dim: number,
    blur = false,
    overscan = 1,
  ): HTMLCanvasElement {
    const clampedDim = Math.max(0, Math.min(0.98, dim));
    const cw = Math.max(64, Math.round(w * overscan));
    const ch = Math.max(64, Math.round(h * overscan));
    if (
      this.bgCache &&
      this.bgCacheW === cw &&
      this.bgCacheH === ch &&
      Math.abs(this.bgCacheDim - clampedDim) < 0.005 &&
      this.bgCacheBlur === blur &&
      this.bgCacheImg === this.bgImage
    ) {
      return this.bgCache;
    }

    if (!this.bgCache) this.bgCache = document.createElement('canvas');
    this.bgCache.width = cw;
    this.bgCache.height = ch;
    const bctx = this.bgCache.getContext('2d', { alpha: false });
    if (bctx) {
      bctx.imageSmoothingEnabled = true;
      bctx.imageSmoothingQuality = 'high';
      bctx.fillStyle = '#000000';
      bctx.fillRect(0, 0, cw, ch);

      if (this.bgImage && this.bgImage.naturalWidth > 0) {
        const iw = this.bgImage.naturalWidth;
        const ih = this.bgImage.naturalHeight;
        const blurPad = blur ? 1.05 : 1.0;
        const ratio = Math.max(cw / iw, ch / ih) * blurPad;
        const dw = iw * ratio;
        const dh = ih * ratio;
        if (blur) {
          bctx.save();
          bctx.filter = `blur(${Math.max(6, Math.round(Math.min(cw, ch) * 0.018))}px)`;
          bctx.drawImage(this.bgImage, (cw - dw) * 0.5, (ch - dh) * 0.5, dw, dh);
          bctx.restore();
        } else {
          bctx.drawImage(this.bgImage, (cw - dw) * 0.5, (ch - dh) * 0.5, dw, dh);
        }
      } else {
        const grad = bctx.createRadialGradient(
          cw * 0.5,
          ch * 0.45,
          20,
          cw * 0.5,
          ch * 0.5,
          Math.max(cw, ch) * 0.65,
        );
        grad.addColorStop(0, '#160D12');
        grad.addColorStop(0.6, '#090508');
        grad.addColorStop(1, '#000000');
        bctx.fillStyle = grad;
        bctx.fillRect(0, 0, cw, ch);
      }

      bctx.fillStyle = `rgba(0, 0, 0, ${clampedDim})`;
      bctx.fillRect(0, 0, cw, ch);
    }

    this.bgCacheW = cw;
    this.bgCacheH = ch;
    this.bgCacheDim = clampedDim;
    this.bgCacheBlur = blur;
    this.bgCacheImg = this.bgImage;
    return this.bgCache;
  }

  /**
   * Pre-bakes a combo-tinted hitcircle (or sliderstart/sliderend) sprite onto an offscreen canvas
   * strictly keyed to base unexpanded circle radius so explode scaling never thrashes the cache.
   */
  private getCircleSprite(
    color: string,
    baseRPx: number,
    variant: 'circle' | 'sliderstart' | 'sliderend' = 'circle',
  ): HTMLCanvasElement {
    const bucketR = Math.max(8, Math.round(baseRPx));
    if (Math.abs(this.lastSpriteRadius - bucketR) > 1.5) {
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
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';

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
      if (!this.tintScratchCanvas) {
        this.tintScratchCanvas = document.createElement('canvas');
      }
      const tint = this.tintScratchCanvas;
      tint.width = size;
      tint.height = size;
      const tctx = tint.getContext('2d')!;
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      tctx.globalCompositeOperation = 'source-over';
      tctx.clearRect(0, 0, size, size);
      tctx.drawImage(baseImg, half - drawR, half - drawR, drawR * 2, drawR * 2);
      tctx.globalCompositeOperation = 'multiply';
      tctx.fillStyle = color;
      tctx.fillRect(0, 0, size, size);
      tctx.globalCompositeOperation = 'destination-in';
      tctx.drawImage(baseImg, half - drawR, half - drawR, drawR * 2, drawR * 2);
      tctx.globalCompositeOperation = 'source-over';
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
   * Supports Traceable (`defaultapproachcircle`) texture when available.
   */
  private getApproachSprite(color: string, rPx: number, traceable = false): HTMLCanvasElement | null {
    const texKey =
      traceable && this.skin.images['defaultapproachcircle']
        ? 'defaultapproachcircle'
        : 'approachcircle';
    const img = this.skin.images[texKey];
    if (!img) return null;
    const cacheKey = `${texKey}:${color}`;
    const cached = this.approachSpriteCache.get(cacheKey);
    if (cached) return cached;

    const size = Math.max(64, Math.min(384, Math.ceil(rPx * 3.4)));
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d')!;
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(img, 0, 0, size, size);
    octx.globalCompositeOperation = 'source-in';
    octx.fillStyle = color;
    octx.fillRect(0, 0, size, size);
    this.approachSpriteCache.set(cacheKey, off);
    return off;
  }

  /**
   * Pre-bakes a combo-tinted hit lighting sprite (GameScene.java lighting.png additive glow).
   */
  private getLightingSprite(color: string): HTMLCanvasElement | null {
    const img = this.skin.images['lighting'];
    if (!img) return null;
    const cached = this.lightingSpriteCache.get(color);
    if (cached) return cached;

    const { w, h } = this.getImageLogicalSize('lighting', img);
    const size = Math.max(64, Math.min(384, Math.round(Math.max(w, h))));
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d')!;
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(img, 0, 0, size, size);
    octx.globalCompositeOperation = 'multiply';
    octx.fillStyle = color;
    octx.fillRect(0, 0, size, size);
    octx.globalCompositeOperation = 'destination-in';
    octx.drawImage(img, 0, 0, size, size);
    this.lightingSpriteCache.set(color, off);
    return off;
  }

  private getOrBakeSlider(
    obj: HitObject,
    radius: number,
    comboColor: string,
    hardRock: boolean,
    traceable = false,
  ): SliderCacheEntry | null {
    if (!obj.path || obj.path.length < 2) return null;

    if (
      Math.abs(this.lastCacheScale - this.scale) > 0.015 ||
      this.lastCacheHR !== hardRock ||
      this.lastCacheTraceable !== traceable
    ) {
      this.clearSliderCache();
      this.lastCacheScale = this.scale;
      this.lastCacheHR = hardRock;
      this.lastCacheTraceable = traceable;
    }

    const existing = this.sliderCache.get(obj.index);
    if (existing) {
      // Promote to MRU order for effective LRU eviction under tight RAM budgets
      this.sliderCache.delete(obj.index);
      this.sliderCache.set(obj.index, existing);
      return existing;
    }

    const cfg = this.skin.config;
    const rPx = radius * this.scale;
    // Exact OsuSkin.java + SliderBody.java half-widths (61 * scale, border 5.2 * scale, hint 3 * scale)
    const bodyHalfR = ((cfg.sliderBodyWidth ?? 61) / 64) * rPx;
    const borderThick = Math.max(1, ((cfg.sliderBorderWidth ?? 5.2) / 64) * rPx);
    const innerHalfR = Math.max(rPx * 0.45, bodyHalfR - borderThick);

    const pad = Math.ceil(bodyHalfR + 6);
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
    // Cap offscreen texture size relative to playfield (max 1920px) so marathon sliders stay crisp without blowing VM RAM
    const maxDimCap = Math.min(1920, Math.max(256, Math.ceil(Math.max(this.pfW, this.pfH) * 1.15)));
    const downscale = Math.min(1, maxDimCap / Math.max(width, height));
    off.width = Math.max(8, Math.ceil(width * downscale));
    off.height = Math.max(8, Math.ceil(height * downscale));
    const octx = off.getContext('2d');
    if (!octx) return null;

    octx.save();
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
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

    const bodyBaseAlpha = cfg.sliderBodyBaseAlpha ?? 0.72;
    const followCombo = cfg.sliderFollowComboColor !== false;
    const trackColor = followCombo
      ? comboColor
      : cfg.sliderBodyColor || cfg.sliderTrackOverride || comboColor;

    if (traceable) {
      // Traceable (GameplaySlider.java): only outer border + optional hint (transparent body fill)
      octx.strokeStyle = cfg.sliderBorderColor || 'rgba(255,255,255,0.92)';
      octx.lineWidth = bodyHalfR * 2;
      octx.stroke();

      octx.globalCompositeOperation = 'destination-out';
      octx.strokeStyle = 'rgba(0,0,0,1)';
      octx.lineWidth = innerHalfR * 2;
      octx.stroke();
      octx.globalCompositeOperation = 'source-over';
    } else {
      // Outer subtle edge + SliderBorder + inner SliderBody matching SliderBody.java
      octx.strokeStyle = 'rgba(0,0,0,0.45)';
      octx.lineWidth = bodyHalfR * 2 + Math.max(1.5, 2.5 * this.scale);
      octx.stroke();

      octx.strokeStyle = cfg.sliderBorderColor || 'rgba(255,255,255,0.92)';
      octx.lineWidth = bodyHalfR * 2;
      octx.stroke();

      octx.strokeStyle = `rgba(12, 10, 12, ${bodyBaseAlpha})`;
      octx.lineWidth = innerHalfR * 2;
      octx.stroke();

      octx.strokeStyle = hexToRgba(
        trackColor,
        followCombo ? Math.min(0.45, bodyBaseAlpha * 0.44) : Math.min(0.75, bodyBaseAlpha * 0.8),
      );
      octx.lineWidth = innerHalfR * 1.96;
      octx.stroke();
    }

    // Official osu!droid skin.json sliderHint line for long sliders
    const sliderLen = obj.totalPathLength ?? 0;
    const hintMinLen = cfg.sliderHintShowMinLength ?? 300;
    if (cfg.sliderHintEnable && sliderLen >= hintMinLen) {
      octx.strokeStyle = hexToRgba(cfg.sliderHintColor || '#FFFFFF', cfg.sliderHintAlpha ?? 0.25);
      octx.lineWidth = Math.max(1, ((cfg.sliderHintWidth ?? 3) / 64) * rPx * 2);
      octx.stroke();
    }

    octx.restore();

    const byteSize = off.width * off.height * 4;
    while (
      this.sliderCache.size > 0 &&
      (this.sliderCache.size >= this.maxSliderCacheEntries ||
        this.sliderCacheBytes + byteSize > this.maxSliderCacheBytes)
    ) {
      const oldestKey = this.sliderCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestEntry = this.sliderCache.get(oldestKey);
      if (oldestEntry) {
        this.sliderCacheBytes = Math.max(0, this.sliderCacheBytes - oldestEntry.byteSize);
        oldestEntry.canvas.width = 0;
        oldestEntry.canvas.height = 0;
      }
      this.sliderCache.delete(oldestKey);
    }
    const entry: SliderCacheEntry = { canvas: off, offsetX, offsetY, width, height, byteSize };
    this.sliderCache.set(obj.index, entry);
    this.sliderCacheBytes += byteSize;
    return entry;
  }

  private getActiveBreak(timeMs: number): { start: number; end: number; length: number } | null {
    if (!this.map || !this.map.breaks || this.map.breaks.length === 0) return null;
    for (let i = 0; i < this.map.breaks.length; i++) {
      const b = this.map.breaks[i];
      if (timeMs >= b.start && timeMs <= b.end) {
        return { start: b.start, end: b.end, length: b.end - b.start };
      }
    }
    return null;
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
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    const modSig = this.computeModSignature(settings);
    if (this.map && this.lastModSignature !== modSig) {
      this.recomputeModState(settings);
    }
    this.updatePlayfieldGeometry(safeW, safeH, settings);
    canvasW = safeW;
    canvasH = safeH;
    timeMs = safeTimeMs;

    // Handle seek jump cleanly
    const didSeek =
      this.lastRenderTimeMs === -1 ||
      timeMs < this.lastRenderTimeMs - 120 ||
      timeMs > this.lastRenderTimeMs + 500;
    if (didSeek) {
      this.autoTrail.length = 0;
      this.autoTapTimestamps.length = 0;
      this.lastTapIndex = -1;
      this.spinnerAngleRad = 0;
      this.lastSpinnerObjIdx = -1;
      this.pointerMotionMap.clear();
      this.parallaxX = 0;
      this.parallaxY = 0;
    }
    const prevRenderTimeMs = this.lastRenderTimeMs;
    this.lastRenderTimeMs = timeMs;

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

    const parallaxOn = settings.parallaxEnabled !== false;
    const parallaxStrength = parallaxOn ? Math.max(0.02, Math.min(1, settings.parallaxStrength ?? 0.35)) : 0;
    const bgOverscan = parallaxStrength > 0 ? 1 + 0.08 * parallaxStrength : 1;
    const bgBlur = Boolean(settings.backgroundBlur);

    const activeBreak = this.getActiveBreak(timeMs);
    const hasBreakBrighten = Boolean(
      activeBreak &&
        activeBreak.length > 1000 &&
        this.bgImage &&
        this.bgImage.naturalWidth > 0 &&
        settings.backgroundDim > 0.05,
    );

    if (!this.map || !this.diff) {
      const bgCanvas = this.ensureBackgroundCache(canvasW, canvasH, settings.backgroundDim, bgBlur, 1);
      ctx.drawImage(bgCanvas, 0, 0);
      this.drawEmptyStage(ctx, canvasW, canvasH);
      return emptyState;
    }

    const timeline = getRenderTimeline(this.map, settings);
    const useRealReplay =
      settings.useReplay && this.replay !== null && this.replay.frames.length > 0;

    // Optional Intro scene (timeMs < 0)
    if (settings.includeIntro && timeMs < 0) {
      const bgCanvas = this.ensureBackgroundCache(canvasW, canvasH, settings.backgroundDim, bgBlur, 1);
      ctx.drawImage(bgCanvas, 0, 0);
      const introProg = Math.max(0, Math.min(1, (timeMs + timeline.introMs) / Math.max(1, timeline.introMs)));
      this.renderIntroScene(ctx, canvasW, canvasH, introProg, settings, useRealReplay);
      return emptyState;
    }

    // Optional Outro ranking scene (timeMs >= mapDurationMs)
    if (settings.includeOutro && timeMs >= timeline.mapDurationMs) {
      const bgCanvas = this.ensureBackgroundCache(canvasW, canvasH, settings.backgroundDim, bgBlur, 1);
      ctx.drawImage(bgCanvas, 0, 0);
      const finalIdx = this.judgementEvents.length - 1;
      const finalState = this.buildGameplayState(timeline.mapDurationMs, finalIdx);
      const outroMs = Math.max(1, timeMs - timeline.mapDurationMs);
      const outroProg = Math.max(0, Math.min(1, outroMs / Math.max(1, timeline.outroMs)));
      this.renderOutroScene(ctx, canvasW, canvasH, outroProg, finalState, settings, useRealReplay);
      return finalState;
    }

    const hardRock = settings.mods.includes('HR');
    const hidden = settings.mods.includes('HD');
    const hdOnlyFadeApproach = Boolean(settings.modSettings?.hdOnlyFadeApproach);
    const hdFadeBody = hidden && !hdOnlyFadeApproach;
    const flashlight = settings.mods.includes('FL');
    const barrelRoll = settings.mods.includes('BR');
    const synesthesia = settings.mods.includes('SY');
    const traceable = settings.mods.includes('TC') && !hidden;
    const approachDifferent = settings.mods.includes('AD') && !hidden && !settings.mods.includes('FR');
    const adStyle = settings.modSettings?.adStyle ?? 'Gravity';
    const adScale = settings.modSettings?.adScale ?? 3.0;

    const { preempt, circleRadius } = this.diff;
    const hitObjects = this.map.hitObjects;
    const comboColors = this.getComboColors();
    const kiai = this.getKiaiState(timeMs);

    // 2. O(log N + K) visible window (respects Freeze Frame per-object preempt overrides)
    const startIdx = this.findVisibleStartIndex(hitObjects, timeMs - 260);
    let endIdx = startIdx;
    while (
      endIdx < hitObjects.length &&
      hitObjects[endIdx].time - (hitObjects[endIdx].timePreemptOverride ?? preempt) <= timeMs
    ) {
      endIdx++;
    }

    // 3. O(log N) gameplay state via prefix sums + deterministic rolling HUD smoothing
    const lastJudgIdx = this.findLastJudgementIndex(timeMs);
    const state = this.buildGameplayState(timeMs, lastJudgIdx);
    const frameDt = didSeek || prevRenderTimeMs < 0 ? 16 : Math.max(1, Math.min(100, timeMs - prevRenderTimeMs));
    if (didSeek) {
      this.displayScore = state.score;
      this.displayAcc = state.accuracy;
      this.displayHp = state.hp;
    } else {
      const lerpScore = 1 - Math.exp(-frameDt / 120);
      const lerpHp = 1 - Math.exp(-frameDt / 90);
      this.displayScore += (state.score - this.displayScore) * lerpScore;
      this.displayAcc += (state.accuracy - this.displayAcc) * lerpScore;
      this.displayHp += (state.hp - this.displayHp) * lerpHp;
      if (Math.abs(state.score - this.displayScore) < 1) this.displayScore = state.score;
    }

    // 4. Sample active pointers / Auto cursor (supporting Danser dance movers!) + tap stats
    const speedMult = this.diff.speedMultiplier || 1;
    let pointers: SampledReplayPointer[];
    if (useRealReplay && this.replay) {
      pointers = sampleReplayPointers(this.replay, timeMs, hardRock, this.map);
      const tapStats = getReplayTapStatsAt(this.replay, timeMs, 1000 * speedMult);
      this.k1Count = tapStats.k1Count;
      this.k2Count = tapStats.k2Count;
      this.tapsPerSec = tapStats.tapsInWindow;
      state.k1Pressed = pointers.some((p) => p.down && p.id % 2 === 0);
      state.k2Pressed = pointers.some((p) => p.down && p.id % 2 === 1);
    } else {
      const danceStyle: AutoPlayStyle = settings.autoPlayStyle ?? 'linear';
      const auto = sampleAutoCursor(hitObjects, timeMs, hardRock, danceStyle);
      pointers = [
        {
          id: 0,
          x: auto.x,
          y: auto.y,
          down: auto.down,
          lastDownTime: auto.down ? timeMs : -1e9,
          releaseAgeMs: 0,
        },
      ];
      state.k1Pressed = auto.k1;
      state.k2Pressed = auto.k2;
      if (auto.tapIndex !== this.lastTapIndex && auto.down) {
        if (auto.k1) this.k1Count++;
        if (auto.k2) this.k2Count++;
        this.lastTapIndex = auto.tapIndex;
        this.autoTapTimestamps.push(timeMs);
      }
      const cutoff = timeMs - 1000 * speedMult;
      while (this.autoTapTimestamps.length > 0 && this.autoTapTimestamps[0] < cutoff) {
        this.autoTapTimestamps.shift();
      }
      this.tapsPerSec = this.autoTapTimestamps.length;
    }
    state.activePointers = pointers;
    state.k1Count = this.k1Count;
    state.k2Count = this.k2Count;

    // Update smooth osu!droid+ cursor-driven background parallax
    if (parallaxStrength > 0 && pointers.length > 0) {
      const mainPtr = pointers.find((p) => p.down) ?? pointers[0];
      const normX = Math.max(-1, Math.min(1, mainPtr.x / OSU_WIDTH - 0.5) * 2);
      const normY = Math.max(-1, Math.min(1, mainPtr.y / OSU_HEIGHT - 0.5) * 2);
      const pLerp = didSeek ? 1 : 1 - Math.exp(-frameDt / 90);
      this.parallaxX += (normX - this.parallaxX) * pLerp;
      this.parallaxY += (normY - this.parallaxY) * pLerp;
    } else {
      this.parallaxX = 0;
      this.parallaxY = 0;
    }

    const maxShiftX = (bgOverscan - 1) * canvasW * 0.5;
    const maxShiftY = (bgOverscan - 1) * canvasH * 0.5;
    const shiftX = -this.parallaxX * maxShiftX;
    const shiftY = -this.parallaxY * maxShiftY;

    // 1. Background draw (with baked blur + overscan parallax + break brighten)
    if (settings.backgroundDim >= 0.995 && !hasBreakBrighten) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, canvasW, canvasH);
    } else {
      const bgCanvas = this.ensureBackgroundCache(canvasW, canvasH, settings.backgroundDim, bgBlur, bgOverscan);
      ctx.drawImage(
        bgCanvas,
        (canvasW - bgCanvas.width) * 0.5 + shiftX,
        (canvasH - bgCanvas.height) * 0.5 + shiftY,
      );
    }

    if (hasBreakBrighten && activeBreak && this.bgImage) {
      const fadeInBreak = Math.min(1, (timeMs - activeBreak.start) / 500);
      const fadeOutBreak = Math.min(1, (activeBreak.end - timeMs) / 500);
      const breakVis = Math.max(0, Math.min(fadeInBreak, fadeOutBreak));
      if (breakVis > 0.01) {
        const iw = this.bgImage.naturalWidth;
        const ih = this.bgImage.naturalHeight;
        const ratio = Math.max(canvasW / iw, canvasH / ih) * bgOverscan;
        const dw = iw * ratio;
        const dh = ih * ratio;
        ctx.globalAlpha = breakVis * Math.min(0.45, settings.backgroundDim * 0.55);
        ctx.drawImage(
          this.bgImage,
          (canvasW - dw) * 0.5 + shiftX,
          (canvasH - dh) * 0.5 + shiftY,
          dw,
          dh,
        );
        ctx.globalAlpha = 1;
      }
    }

    // Danser Triangle Background (osu!droid+ DanserTriangleBackground)
    if (settings.trianglesEnabled !== false) {
      this.drawDanserTriangles(ctx, canvasW, canvasH, timeMs, kiai, settings, this.parallaxX, this.parallaxY);
    }

    // Kiai Flash & Side Star Spouts (osu!droid+ GameScene.java kiaiFlashOverlay / kiaiParticles)
    if (kiai.active) {
      if (settings.kiaiFlash !== false) {
        const sinceKiai = timeMs - kiai.kiaiStartMs;
        if (sinceKiai >= 0 && sinceKiai < 550) {
          const env = sinceKiai < 140 ? sinceKiai / 140 : 1 - (sinceKiai - 140) / 410;
          const flashAlpha = Math.max(0, env) * Math.max(0.02, Math.min(0.6, settings.kiaiFlashBrightness ?? 0.2));
          if (flashAlpha > 0.004) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = `rgba(255, 255, 255, ${flashAlpha.toFixed(4)})`;
            ctx.fillRect(0, 0, canvasW, canvasH);
            ctx.restore();
          }
        }
      }
      if (settings.kiaiParticles !== false) {
        this.drawKiaiParticles(ctx, canvasW, canvasH, timeMs, kiai.kiaiStartMs);
      }
    }

    const hitCirclePulseFactor =
      kiai.active && settings.hitCirclePulse !== false ? 1 + kiai.beatFactor * 0.14 : 1;

    // 5. Gameplay Camera Transform (with optional BR BarrelRoll + Mandala rotational mirroring)
    ctx.save();
    ctx.translate(canvasW * 0.5, canvasH * 0.5);
    ctx.scale(this.camZoom, this.camZoom);
    ctx.translate(-this.camCenterX, -this.camCenterY);

    // bgScene: sceneBorder -> Spinners -> FollowPoints
    if (settings.showPlayfieldBorder) {
      this.drawPlayfieldBounds(ctx, canvasW, canvasH, settings.backgroundDim);
    }

    for (let i = endIdx - 1; i >= startIdx; i--) {
      const obj = hitObjects[i];
      if (obj.type === 'spinner') {
        this.drawSpinner(
          ctx,
          obj,
          timeMs,
          canvasW,
          canvasH,
          pointers,
          useRealReplay,
          frameDt,
          hidden,
          settings.spinnerStyle ?? 'modern',
        );
      }
    }

    const mirrorCountRaw = Math.round(settings.mandalaMirrors ?? 0);
    const mirrorPasses = mirrorCountRaw >= 2 && mirrorCountRaw <= 8 ? mirrorCountRaw : 1;
    const brRpm = Math.max(0.1, Math.min(4.0, settings.modSettings?.brSpinSpeed ?? 0.5));
    const brSign = settings.modSettings?.brDirection === 'ccw' ? -1 : 1;
    const barrelAngle = barrelRoll ? ((timeMs / 60000) * brRpm * brSign * Math.PI * 2) : 0;
    const pfCenterX = this.osuToCanvasX(OSU_WIDTH * 0.5);
    const pfCenterY = this.osuToCanvasY(OSU_HEIGHT * 0.5);

    for (let mirrorIdx = 0; mirrorIdx < mirrorPasses; mirrorIdx++) {
      const mirrorAngle = mirrorPasses > 1 ? (-2 * Math.PI * mirrorIdx) / mirrorPasses : 0;
      const playfieldAngle = barrelAngle + mirrorAngle;

      ctx.save();
      if (playfieldAngle !== 0) {
        ctx.translate(pfCenterX, pfCenterY);
        ctx.rotate(playfieldAngle);
        ctx.translate(-pfCenterX, -pfCenterY);
      }

      if (settings.showFollowPoints && endIdx - startIdx >= 2) {
        this.drawFollowPoints(ctx, hitObjects, startIdx, endIdx, timeMs, hardRock);
      }

      // Hidden mod disables hit lighting / burst glow on hit (GameScene.java:3180)
      if (settings.showHitBursts && !hdFadeBody && lastJudgIdx >= 0) {
        this.drawHitLighting(ctx, timeMs, hardRock, lastJudgIdx, comboColors, synesthesia);
      }

      // mgScene Pass 1: Sliders & HitCircle bodies (oldest on top)
      for (let i = endIdx - 1; i >= startIdx; i--) {
        const obj = hitObjects[i];
        if (obj.type === 'spinner') continue;
        const color = synesthesia
          ? this.getSynesthesiaColor(obj.time)
          : comboColors[obj.comboIndex % comboColors.length];
        const objPreempt = obj.timePreemptOverride ?? preempt;
        const objFadeIn = 400 * Math.min(1, objPreempt / 450);
        const isFirstAdj = obj.index === this.firstAdjustableObjIndex;
        if (obj.type === 'slider') {
          this.drawSlider(
            ctx,
            obj,
            timeMs,
            objPreempt,
            objFadeIn,
            circleRadius,
            color,
            hardRock,
            hdFadeBody,
            settings.snakingSliders,
            settings.showSliderEndCircles !== false,
            settings.showComboNumbers !== false,
            pointers,
            useRealReplay,
            traceable,
            hitCirclePulseFactor,
            -playfieldAngle,
            isFirstAdj,
            synesthesia,
          );
        } else {
          this.drawHitCircle(
            ctx,
            obj,
            timeMs,
            objPreempt,
            objFadeIn,
            circleRadius,
            color,
            hardRock,
            hdFadeBody,
            settings.showComboNumbers !== false,
            traceable,
            hitCirclePulseFactor,
            -playfieldAngle,
            isFirstAdj,
          );
        }
      }

      // mgScene Pass 2: Dedicated TOP Approach Circles layer (supports HD first-obj toggle, FR ratio, AD 13 easings, TC texture)
      const showFirstApproach = settings.modSettings?.showFirstApproachCircle !== false;
      for (let i = endIdx - 1; i >= startIdx; i--) {
        const obj = hitObjects[i];
        if (obj.type === 'spinner') continue;
        const color = synesthesia
          ? this.getSynesthesiaColor(obj.time)
          : comboColors[obj.comboIndex % comboColors.length];
        const objPreempt = obj.timePreemptOverride ?? preempt;
        const objFadeIn = 400 * Math.min(1, objPreempt / 450);
        const isFirstAdj = obj.index === this.firstAdjustableObjIndex;
        const frRatio = objPreempt / Math.max(1, preempt);
        if (obj.type === 'slider') {
          this.drawSliderApproach(
            ctx,
            obj,
            timeMs,
            objPreempt,
            objFadeIn,
            circleRadius,
            color,
            hardRock,
            hidden,
            approachDifferent,
            adStyle,
            adScale,
            frRatio,
            traceable,
            isFirstAdj,
            showFirstApproach,
          );
        } else {
          this.drawHitCircleApproach(
            ctx,
            obj,
            timeMs,
            objPreempt,
            objFadeIn,
            circleRadius,
            color,
            hardRock,
            hidden,
            approachDifferent,
            adStyle,
            adScale,
            frRatio,
            traceable,
            isFirstAdj,
            showFirstApproach,
          );
        }
      }

      // Hit bursts (only primary mirror or upright across passes)
      if (mirrorIdx === 0 && settings.showHitBursts && lastJudgIdx >= 0) {
        this.drawHitBursts(ctx, timeMs, hardRock, lastJudgIdx, startIdx, endIdx, useRealReplay, -playfieldAngle);
      }

      // fgScene inside playfield camera: CursorTrail & Multi-touch Cursors (with osu!droid+ Squash/Blur/Ripple)
      this.drawPointers(
        ctx,
        pointers,
        timeMs,
        frameDt,
        didSeek || mirrorIdx > 0,
        settings,
        useRealReplay,
        hitObjects,
        startIdx,
        endIdx,
        mirrorIdx === 0,
      );

      ctx.restore();
    }

    ctx.restore();

    // Optional osu!droid+ additive Bloom shader post-processing over gameplay scene (BloomEffect.java)
    if (settings.shaderEffects) {
      this.applyBloomPostEffect(ctx, canvasW, canvasH, settings.bloomIntensity ?? 0.12);
    }

    // Subtle Kiai beat pulse wash (only when Kiai Flash is enabled)
    if (kiai.active && settings.kiaiFlash !== false) {
      const kiaiAlpha = Math.max(0, 1 - kiai.beatPhase * 1.8) * 0.045;
      if (kiaiAlpha > 0.004) {
        ctx.fillStyle = `rgba(255, 255, 255, ${(kiaiAlpha * 0.65).toFixed(4)})`;
        ctx.fillRect(0, 0, canvasW, canvasH);
      }
    }

    // Flashlight mask mapped to main cursor with FlashLightEntity followDelay, combo shrink, break expansion & slider dim
    if (flashlight && pointers.length > 0) {
      const mainPtr = pointers.find((p) => p.down) ?? pointers[0];
      const followDelay = Math.max(0, Math.min(1.2, settings.modSettings?.flFollowDelay ?? 0.12));
      const sizeMult = Math.max(0.5, Math.min(2.0, settings.modSettings?.flSizeMultiplier ?? 1.0));
      const comboBased = settings.modSettings?.flComboBasedSize !== false;
      const comboScale = comboBased ? (state.combo >= 200 ? 0.8 : state.combo >= 100 ? 0.9 : 1.0) : 1.0;
      const breakScale = activeBreak ? 1.5 : 1.0;
      const targetScale = sizeMult * comboScale * breakScale;
      const trackingSlider = pointers.some((p) =>
        this.isCursorHoldingSlider(p, hitObjects, startIdx, endIdx, timeMs, hardRock, circleRadius, useRealReplay),
      );
      const targetDim = trackingSlider ? 0.8 : 0;

      if (didSeek) {
        this.flX = mainPtr.x;
        this.flY = mainPtr.y;
        this.flCurScale = targetScale;
        this.flDimAlpha = targetDim;
      } else {
        const moveAlpha = followDelay <= 0.001 ? 1 : 1 - Math.exp(-frameDt / (followDelay * 1000));
        this.flX += (mainPtr.x - this.flX) * moveAlpha;
        this.flY += (mainPtr.y - this.flY) * moveAlpha;
        const scaleAlpha = 1 - Math.exp(-frameDt / 250);
        this.flCurScale += (targetScale - this.flCurScale) * scaleAlpha;
        const dimStep = frameDt / 50;
        if (targetDim > this.flDimAlpha) this.flDimAlpha = Math.min(targetDim, this.flDimAlpha + dimStep);
        else this.flDimAlpha = Math.max(targetDim, this.flDimAlpha - dimStep);
      }

      const ptLocalX = this.osuToCanvasX(this.flX);
      const ptLocalY = this.osuToCanvasY(this.flY);
      let rx = ptLocalX;
      let ry = ptLocalY;
      if (barrelAngle !== 0) {
        const dx = ptLocalX - pfCenterX;
        const dy = ptLocalY - pfCenterY;
        const c = Math.cos(barrelAngle);
        const s = Math.sin(barrelAngle);
        rx = pfCenterX + dx * c - dy * s;
        ry = pfCenterY + dx * s + dy * c;
      }
      const fx = canvasW * 0.5 + (rx - this.camCenterX) * this.camZoom;
      const fy = canvasH * 0.5 + (ry - this.camCenterY) * this.camZoom;
      this.drawFlashlightMask(ctx, canvasW, canvasH, fx, fy, this.flCurScale, this.flDimAlpha);
    }

    // Unzoomed 1280x720 fgScene / HUD elements (matches GameScene.java & GameplayHUD.kt & osu!droid+)
    this.drawCountdownAndWarnings(ctx, hitObjects, canvasW, canvasH, timeMs, state, settings.mods, activeBreak, settings);
    this.drawComboBurst(ctx, canvasW, canvasH, state, lastJudgIdx, timeMs);

    if (settings.showHud) {
      this.drawHud(ctx, canvasW, canvasH, state, lastJudgIdx, settings, useRealReplay, activeBreak, startIdx, endIdx, timeMs);
    } else if (settings.showHitErrorBar) {
      const hudScale = Math.min(canvasW / 1280, canvasH / 720);
      this.drawHitErrorBar(ctx, canvasW, canvasH, hudScale, canvasW * 0.5, canvasH, 'BottomCenter', state.recentHitOffsets, timeMs);
    }
    if (settings.showKeyOverlay) {
      this.drawKeyOverlay(ctx, canvasW, canvasH, state);
    }

    return state;
  }

  private drawDanserTriangles(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    timeMs: number,
    kiai: { active: boolean; beatFactor: number },
    settings: RenderSettings,
    parallaxX: number,
    parallaxY: number,
  ): void {
    const palette = this.ensureBgPalette();
    const density = Math.max(0.25, Math.min(2.5, settings.triangleDensity ?? 1.0));
    const scaleMult = Math.max(0.4, Math.min(2.2, settings.triangleScale ?? 1.0));
    const speedMult = Math.max(0.3, Math.min(2.5, settings.triangleSpeed ?? 1.0));
    const count = Math.min(this.triangleSeeds.length, Math.max(12, Math.round(52 * density)));
    const baseSize = Math.min(w, h) * 0.085 * scaleMult;
    const scrollSec = (timeMs / 1000) * speedMult * (kiai.active ? 1.25 : 1.0);
    const kiaiGlow = kiai.active ? 1 + kiai.beatFactor * 0.42 : 1;
    const cos60 = 0.8660254;

    ctx.save();
    for (let i = 0; i < count; i++) {
      const t = this.triangleSeeds[i];
      const sz = baseSize * t.size;
      const travelSpan = h + sz * 2.6;
      const rawY = ((t.yOffset - (scrollSec * t.speed * 0.14)) % 1.4 + 1.4) % 1.4;
      const py = rawY / 1.4 * travelSpan - sz * 1.3 - parallaxY * (14 * t.depth);
      const px = t.xFrac * w - parallaxX * (18 * t.depth);
      const color = palette[t.colorIdx % palette.length];
      const alpha = Math.min(0.42, t.alpha * kiaiGlow);

      // Subtle dark base shadow for depth separation
      ctx.globalAlpha = alpha * 0.45;
      ctx.fillStyle = '#000000';
      ctx.beginPath();
      ctx.moveTo(px + 2, py - sz * 0.58 + 3);
      ctx.lineTo(px + sz * 0.5 + 2, py + sz * cos60 * 0.42 + 3);
      ctx.lineTo(px - sz * 0.5 + 2, py + sz * cos60 * 0.42 + 3);
      ctx.closePath();
      ctx.fill();

      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(px, py - sz * 0.58);
      ctx.lineTo(px + sz * 0.5, py + sz * cos60 * 0.42);
      ctx.lineTo(px - sz * 0.5, py + sz * cos60 * 0.42);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  private drawKiaiParticles(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    timeMs: number,
    kiaiStartMs: number,
  ): void {
    const dt = (timeMs - kiaiStartMs) / 1000;
    if (dt < 0 || dt > 1.45) return;
    const palette = this.ensureBgPalette();
    const fade = dt < 0.12 ? dt / 0.12 : Math.max(0, 1 - (dt - 0.12) / 1.33);
    if (fade <= 0.01) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const scaleUnit = Math.min(w, h) / 720;
    const particlesPerSide = 18;
    for (let side = 0; side < 2; side++) {
      const originX = side === 0 ? -12 * scaleUnit : w + 12 * scaleUnit;
      const originY = h * 0.52;
      const dir = side === 0 ? 1 : -1;
      for (let i = 0; i < particlesPerSide; i++) {
        const seed1 = ((i * 73 + side * 41) % 97) / 97;
        const seed2 = ((i * 139 + side * 29) % 101) / 101;
        const vx = dir * (220 + seed1 * 420) * scaleUnit;
        const vy = (-280 + seed2 * 380) * scaleUnit;
        const grav = 380 * scaleUnit;
        const x = originX + vx * dt;
        const y = originY + vy * dt + 0.5 * grav * dt * dt;
        const r = (4 + (i % 4) * 2.2) * scaleUnit * (1 - dt * 0.35);
        const rot = dt * (2.5 + seed2 * 4) * (i % 2 === 0 ? 1 : -1);

        ctx.globalAlpha = fade * (0.45 + 0.4 * seed1);
        ctx.fillStyle = i % 3 === 0 ? '#FFFFFF' : palette[i % palette.length];
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        const outer = r * 1.4;
        const inner = r * 0.38;
        ctx.beginPath();
        ctx.moveTo(x + sin * outer, y - cos * outer);
        ctx.lineTo(x + cos * inner + sin * inner, y + sin * inner - cos * inner);
        ctx.lineTo(x + cos * outer, y + sin * outer);
        ctx.lineTo(x + cos * inner - sin * inner, y + sin * inner + cos * inner);
        ctx.lineTo(x - sin * outer, y + cos * outer);
        ctx.lineTo(x - cos * inner - sin * inner, y - sin * inner + cos * inner);
        ctx.lineTo(x - cos * outer, y - sin * outer);
        ctx.lineTo(x - cos * inner + sin * inner, y - sin * inner - cos * inner);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private applyBloomPostEffect(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    intensity: number,
  ): void {
    const bw = Math.max(160, Math.round(w * 0.25));
    const bh = Math.max(90, Math.round(h * 0.25));
    if (!this.bloomCanvas) this.bloomCanvas = document.createElement('canvas');
    if (this.bloomCanvas.width !== bw) this.bloomCanvas.width = bw;
    if (this.bloomCanvas.height !== bh) this.bloomCanvas.height = bh;
    const bctx = this.bloomCanvas.getContext('2d');
    if (!bctx) return;

    bctx.imageSmoothingEnabled = true;
    bctx.imageSmoothingQuality = 'low';
    bctx.clearRect(0, 0, bw, bh);
    bctx.drawImage(ctx.canvas, 0, 0, w, h, 0, 0, bw, bh);

    const alpha = Math.max(0.02, Math.min(0.4, intensity));
    const ox = Math.max(2, w * 0.004);
    const oy = Math.max(2, h * 0.004);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = alpha * 0.55;
    ctx.drawImage(this.bloomCanvas, 0, 0, bw, bh, -ox, -oy, w, h);
    ctx.drawImage(this.bloomCanvas, 0, 0, bw, bh, ox, -oy, w, h);
    ctx.drawImage(this.bloomCanvas, 0, 0, bw, bh, -ox, oy, w, h);
    ctx.drawImage(this.bloomCanvas, 0, 0, bw, bh, ox, oy, w, h);
    ctx.restore();
  }

  private drawPlayfieldBounds(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    backgroundDim: number,
  ): void {
    // GameScene.java sceneBorder around zoomed camera viewport when playfieldSize < 1.0 (no extra 512x384 inner box!)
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
    // Official ComboBurst.java triggers at 30, 60, and multiples of 100 (100, 200, 300...)
    if (lastJudgIdx < 0 || state.combo < 30) return;

    const frames: Array<ImageBitmap | HTMLImageElement> = [];
    if (this.skin.images['comboburst']) frames.push(this.skin.images['comboburst']!);
    for (let k = 0; k < 10; k++) {
      const im = this.skin.images[`comboburst-${k}`];
      if (im) frames.push(im);
    }
    if (frames.length === 0) return;

    for (let i = lastJudgIdx; i >= Math.max(0, lastJudgIdx - 18); i--) {
      const ev = this.judgementEvents[i];
      const dt = timeMs - ev.time;
      if (dt > 2000) break;
      const isMilestone = ev.combo === 30 || ev.combo === 60 || (ev.combo >= 100 && ev.combo % 100 === 0);
      if (!isMilestone) continue;

      // Exact ComboBurst.java: 0.5s slide in (EaseSineOut) -> 1.0s hold -> 0.5s slide out
      let slide = 1;
      if (dt < 500) {
        slide = Math.sin((dt / 500) * (Math.PI * 0.5));
      } else if (dt > 1500) {
        const outP = (dt - 1500) / 500;
        slide = 1 - Math.sin(outP * (Math.PI * 0.5));
      }
      const milestoneIdx = ev.combo === 30 ? 0 : ev.combo === 60 ? 1 : 1 + Math.floor(ev.combo / 100);
      const img = frames[milestoneIdx % frames.length];
      const { w: iw, h: ih } = this.getImageLogicalSize('comboburst', img);
      const hudScale = Math.min(w / 1280, h / 720);
      const drawH = ih * hudScale;
      const drawW = iw * hudScale;
      const fromRight = milestoneIdx % 2 === 1;

      ctx.globalAlpha = Math.max(0, Math.min(1, slide * 0.9));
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

  private drawCountdownAndWarnings(
    ctx: CanvasRenderingContext2D,
    hitObjects: HitObject[],
    w: number,
    h: number,
    timeMs: number,
    state: ActiveGameplayState,
    mods: string[],
    activeBreak: { start: number; end: number; length: number } | null,
    settings: RenderSettings,
  ): void {
    if (hitObjects.length === 0) return;
    const hudScale = Math.min(w / 1280, h / 720);
    const firstTime = hitObjects[0].time;
    const beatMs = Math.max(200, Math.min(900, 60000 / Math.max(60, this.map?.metadata.bpmMain || 120)));

    // Exact Countdown.java: activates only if lead-in >= 6 * beatMs (COUNTDOWN_LENGTH = 6)
    if (firstTime > beatMs * 6 && timeMs < firstTime + 350) {
      const steps: Array<{ key: string; at: number; dur: number }> = [
        { key: 'ready', at: firstTime - beatMs * 5.2, dur: beatMs * 1.4 },
        { key: 'count3', at: firstTime - beatMs * 3, dur: beatMs * 0.95 },
        { key: 'count2', at: firstTime - beatMs * 2, dur: beatMs * 0.95 },
        { key: 'count1', at: firstTime - beatMs, dur: beatMs * 0.95 },
        { key: 'go', at: firstTime - beatMs * 0.05, dur: Math.min(480, beatMs * 0.9) },
      ];
      for (const s of steps) {
        if (timeMs >= s.at && timeMs <= s.at + s.dur) {
          const img = this.skin.images[s.key];
          if (!img) continue;
          const p = (timeMs - s.at) / Math.max(1, s.dur);
          const alpha = p < 0.14 ? p / 0.14 : p > 0.72 ? (1 - p) / 0.28 : 1;
          const ease = 1 - Math.pow(1 - Math.min(1, p * 2.8), 3);
          const scale = 1.32 - 0.32 * ease;
          const { w: iw, h: ih } = this.getImageLogicalSize(s.key, img);
          const dw = iw * hudScale * scale;
          const dh = ih * hudScale * scale;
          ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
          ctx.drawImage(img, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
          ctx.globalAlpha = 1;
        }
      }
    }

    // Break screen: osu!lazer/droid+ BreakOverlayView OR classic BreakAnimator
    if (activeBreak && activeBreak.length > 1500) {
      const breakStyle = settings.breakOverlayStyle ?? 'lazer';
      const gradeKey = this.computeGradeKey(state, mods);

      if (breakStyle === 'lazer') {
        // Letterbox bars (86.4px at 720p) + BreakOverlayView centered remaining timer, progress bar & rank
        const fadeInB = Math.min(1, (timeMs - activeBreak.start) / 420);
        const fadeOutB = Math.min(1, (activeBreak.end - timeMs) / 420);
        const ovAlpha = Math.max(0, Math.min(fadeInB, fadeOutB));
        if (ovAlpha > 0.01) {
          const barH = 86.4 * hudScale;
          ctx.save();
          ctx.globalAlpha = ovAlpha * 0.86;
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, w, barH);
          ctx.fillRect(0, h - barH, w, barH);

          // Center progress bar + chevrons + remaining seconds + accuracy/grade
          const remMs = Math.max(0, activeBreak.end - timeMs);
          const remFrac = Math.max(0, Math.min(1, remMs / Math.max(1, activeBreak.length)));
          const progW = 360 * hudScale;
          const progH = Math.max(5, 7 * hudScale);
          const cx = w * 0.5;
          const cy = h * 0.5;

          ctx.globalAlpha = ovAlpha;
          // Countdown seconds
          const remSec = Math.ceil(remMs / 1000);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `700 ${Math.max(16, Math.round(28 * hudScale))}px "Exo 2", "JetBrains Mono", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillText(String(remSec), cx, cy - 14 * hudScale);

          // Pill track & shrinking bar
          this.traceRoundedRect(ctx, cx - progW * 0.5, cy - progH * 0.5, progW, progH, progH * 0.5);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
          ctx.fill();

          const activeW = progW * remFrac;
          if (activeW > 2) {
            this.traceRoundedRect(ctx, cx - activeW * 0.5, cy - progH * 0.5, activeW, progH, progH * 0.5);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();
          }

          // Sky-blue chevrons flanking the bar (osu!lazer style)
          ctx.strokeStyle = '#8FD3E8';
          ctx.lineWidth = Math.max(1.8, 2.6 * hudScale);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          for (let c = 0; c < 2; c++) {
            const dx = (progW * 0.5 + 22 * hudScale + c * 10 * hudScale);
            const sz = 7 * hudScale;
            ctx.globalAlpha = ovAlpha * (0.9 - c * 0.3);
            ctx.beginPath();
            ctx.moveTo(cx - dx + sz * 0.5, cy - sz);
            ctx.lineTo(cx - dx - sz * 0.3, cy);
            ctx.lineTo(cx - dx + sz * 0.5, cy + sz);
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(cx + dx - sz * 0.5, cy - sz);
            ctx.lineTo(cx + dx + sz * 0.3, cy);
            ctx.lineTo(cx + dx - sz * 0.5, cy + sz);
            ctx.stroke();
          }

          ctx.globalAlpha = ovAlpha;
          ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
          ctx.font = `700 ${Math.max(10, Math.round(12 * hudScale))}px "Exo 2", sans-serif`;
          ctx.textBaseline = 'top';
          ctx.fillText('CURRENT PROGRESS', cx, cy + 16 * hudScale);

          const gradeDisplay = gradeKey.replace('ranking-', '').replace('-small', '').replace('xh', 'SS').replace('x', 'SS').replace('sh', 'S').toUpperCase();
          ctx.fillStyle = '#F2D69B';
          ctx.font = `700 ${Math.max(12, Math.round(17 * hudScale))}px "JetBrains Mono", monospace`;
          ctx.fillText(
            `Accuracy ${(state.accuracy * 100).toFixed(2)}%   ·   Rank ${gradeDisplay}`,
            cx,
            cy + 34 * hudScale,
          );
          ctx.restore();
        }
      } else if (activeBreak.length > 3000) {
        const midTime = activeBreak.start + activeBreak.length * 0.5;
        const sinceMid = timeMs - midTime;
        if (sinceMid >= 0 && sinceMid <= 1050) {
          const isPass = state.hp >= 0.5;
          const secKey = isPass ? 'section-pass' : 'section-fail';
          const secImg = this.skin.images[secKey];
          if (secImg) {
            let sa = 1;
            if (sinceMid > 250 && sinceMid < 275) sa = 0;
            else if (sinceMid > 972.5) sa = Math.max(0, 1 - (sinceMid - 972.5) / 300);
            if (sa > 0.01) {
              const { w: sw, h: sh } = this.getImageLogicalSize(secKey, secImg);
              const dw = sw * hudScale;
              const dh = sh * hudScale;
              ctx.globalAlpha = sa;
              ctx.drawImage(secImg, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
              ctx.globalAlpha = 1;
            }
          }
        }
      }

      // Break-only ranking grade badge at (RES_WIDTH - zeroW * 11, 5), scale 1.2 (BreakAnimator.java:104)
      if (activeBreak.length > 3000) {
        const gradeImg = this.skin.images[gradeKey];
        if (gradeImg) {
          const zeroImg = this.skin.images['score-0'];
          const zeroW = zeroImg ? this.getImageLogicalSize('score-0', zeroImg).w : 33;
          const { w: gw, h: gh } = this.getImageLogicalSize(gradeKey, gradeImg);
          const gx = w - zeroW * 11 * hudScale;
          const gy = 5 * hudScale;
          ctx.drawImage(gradeImg, gx, gy, gw * hudScale * 1.2, gh * hudScale * 1.2);
        }
      }

      // Warning arrows during the final 1.0s before break ends
      const dtEnd = activeBreak.end - timeMs;
      const warnImg = this.skin.images['play-warningarrow'];
      if (warnImg && dtEnd > 0 && dtEnd <= 1000) {
        const blink = Math.floor(dtEnd / 200) % 2 === 0;
        if (blink) {
          const { w: iw, h: ih } = this.getImageLogicalSize('play-warningarrow', warnImg);
          const aw = iw * hudScale;
          const ah = ih * hudScale;
          const xPad = 56 * hudScale;
          ctx.globalAlpha = 0.88;
          ctx.drawImage(warnImg, xPad, 160 * hudScale, aw, ah);
          ctx.drawImage(warnImg, xPad, h - 160 * hudScale - ah, aw, ah);
          ctx.save();
          ctx.translate(w - xPad, 160 * hudScale + ah * 0.5);
          ctx.scale(-1, 1);
          ctx.drawImage(warnImg, -aw * 0.5, -ah * 0.5, aw, ah);
          ctx.restore();
          ctx.save();
          ctx.translate(w - xPad, h - 160 * hudScale - ah * 0.5);
          ctx.scale(-1, 1);
          ctx.drawImage(warnImg, -aw * 0.5, -ah * 0.5, aw, ah);
          ctx.restore();
          ctx.globalAlpha = 1;
        }
      }
    }

    // Authentic GameScene.java play-skip button during long intro (> 4.5s before first object)
    if (firstTime > 4500 && timeMs < firstTime - 2500) {
      const skipImg = this.skin.images['play-skip'];
      const pulse = 0.8 + 0.2 * Math.sin(timeMs * 0.008);
      if (skipImg) {
        const { w: iw, h: ih } = this.getImageLogicalSize('play-skip', skipImg);
        const sw = iw * hudScale;
        const sh = ih * hudScale;
        ctx.globalAlpha = pulse;
        ctx.drawImage(skipImg, w - sw, h - sh, sw, sh);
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

  private easeBounceOut(t: number): number {
    if (t < 1 / 2.75) return 7.5625 * t * t;
    if (t < 2 / 2.75) {
      const x = t - 1.5 / 2.75;
      return 7.5625 * x * x + 0.75;
    }
    if (t < 2.5 / 2.75) {
      const x = t - 2.25 / 2.75;
      return 7.5625 * x * x + 0.9375;
    }
    const x = t - 2.625 / 2.75;
    return 7.5625 * x * x + 0.984375;
  }

  private evalApproachEasing(t: number, style: ApproachDifferentStyle): number {
    const x = Math.max(0, Math.min(1, t));
    switch (style) {
      case 'Linear':
        return x;
      case 'Gravity': {
        const c1 = 1.70158;
        return (c1 + 1) * x * x * x - c1 * x * x;
      }
      case 'InOut1':
        return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
      case 'InOut2':
        return x < 0.5 ? 16 * x * x * x * x * x : 1 - Math.pow(-2 * x + 2, 5) / 2;
      case 'Accelerate1':
        return x * x;
      case 'Accelerate2':
        return x * x * x;
      case 'Accelerate3':
        return x * x * x * x;
      case 'Decelerate1':
        return 1 - (1 - x) * (1 - x);
      case 'Decelerate2':
        return 1 - Math.pow(1 - x, 3);
      case 'Decelerate3':
        return 1 - Math.pow(1 - x, 4);
      case 'BounceIn':
        return 1 - this.easeBounceOut(1 - x);
      case 'BounceOut':
        return this.easeBounceOut(x);
      case 'BounceInOut':
        return x < 0.5
          ? (1 - this.easeBounceOut(1 - 2 * x)) * 0.5
          : (1 + this.easeBounceOut(2 * x - 1)) * 0.5;
      default:
        return x;
    }
  }

  private computeApproachScaleFrac(
    frac: number,
    approachDifferent: boolean,
    adStyle: ApproachDifferentStyle = 'Gravity',
    adScale = 3.0,
    frRatio = 1.0,
  ): number {
    if (!approachDifferent) {
      return 1 + frac * 2.0 * frRatio;
    }
    const t = Math.max(0, Math.min(1, 1 - frac));
    const eased = this.evalApproachEasing(t, adStyle);
    return Math.max(0.65, 1 + (adScale - 1) * (1 - eased) * frRatio);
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
    traceable = false,
    pulseFactor = 1,
    counterRotAngle = 0,
    isFirstAdj = false,
  ): void {
    if (traceable && !isFirstAdj) return;
    const dt = obj.time - timeMs;
    const judg = this.judgementEvents[obj.index];
    const hitTime = judg && judg.judgement !== 0 ? judg.time : obj.time;
    const isMiss = Boolean(judg && judg.judgement === 0);
    if (dt > preempt || timeMs > hitTime + 240) return;

    let alpha = 1;
    let expand = 1;
    let missDrop = 0;
    if (timeMs < hitTime) {
      if (hidden) {
        const hdStart = preempt * 0.6;
        const hdEnd = preempt * 0.3;
        if (dt <= hdEnd) return;
        alpha = Math.min(1, (preempt - dt) / Math.max(1, preempt * 0.4));
        if (dt < hdStart) {
          alpha *= Math.max(0, (dt - hdEnd) / Math.max(1, hdStart - hdEnd));
        }
      } else {
        alpha = Math.min(1, (preempt - dt) / Math.max(1, fadeIn));
        expand *= pulseFactor;
      }
    } else {
      // Exact osudroid/osu-droid ModHidden: hit/press explode and miss-drop animations are disabled on Hidden circles
      if (hidden) return;
      const since = Math.max(0, timeMs - hitTime);
      if (isMiss) {
        alpha = Math.max(0, 1 - since / 100);
        missDrop = (since / 100) * 5 * this.scale;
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
    const baseRPx = radius * this.scale;

    ctx.globalAlpha = alpha;
    this.drawCircleBody(
      ctx,
      cx,
      cy,
      baseRPx,
      expand,
      color,
      obj.comboNumber,
      'circle',
      showComboNumbers,
      counterRotAngle,
    );
    ctx.globalAlpha = 1;
  }

  private drawHitCircleApproach(
    ctx: CanvasRenderingContext2D,
    obj: HitObject,
    timeMs: number,
    preempt: number,
    fadeIn: number,
    radius: number,
    color: string,
    hardRock: boolean,
    hidden: boolean,
    approachDifferent = false,
    adStyle: ApproachDifferentStyle = 'Gravity',
    adScale = 3.0,
    frRatio = 1.0,
    traceable = false,
    isFirstAdj = false,
    showFirstApproach = true,
  ): void {
    if (hidden && !(isFirstAdj && showFirstApproach)) return;
    const dt = obj.time - timeMs;
    const judg = this.judgementEvents[obj.index];
    const hitTime = judg && judg.judgement !== 0 ? judg.time : obj.time;
    if (dt > preempt || timeMs > obj.time + 50 || timeMs >= hitTime) return;

    const frac = Math.max(0, dt / Math.max(1, preempt));
    const arPx =
      radius *
      this.scale *
      this.computeApproachScaleFrac(frac, approachDifferent, adStyle, adScale, frRatio);
    let arAlpha = 0.9 * Math.min(1, (preempt - dt) / Math.max(1, Math.min(fadeIn * 2, preempt)));
    if (timeMs > obj.time) {
      arAlpha *= Math.max(0, 1 - (timeMs - obj.time) / 50);
    }
    if (arAlpha <= 0.01) return;

    const cx = this.osuToCanvasX(obj.stackedX);
    const cy = this.osuToCanvasY(hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY);
    ctx.globalAlpha = arAlpha;
    const approachSprite = this.getApproachSprite(color, radius * this.scale, traceable);
    if (approachSprite) {
      ctx.drawImage(approachSprite, cx - arPx, cy - arPx, arPx * 2, arPx * 2);
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy, arPx, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.8, 3.0 * this.scale);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private drawCircleBody(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    baseRPx: number,
    expand: number,
    color: string,
    comboNumber: number,
    variant: 'circle' | 'sliderstart' | 'sliderend' = 'circle',
    showComboNumbers = true,
    counterRotAngle = 0,
  ): void {
    const sprite = this.getCircleSprite(color, baseRPx, variant);
    const scaleRatio = (baseRPx * expand) / Math.max(8, this.lastSpriteRadius);
    const drawSize = sprite.width * scaleRatio;
    ctx.drawImage(sprite, cx - drawSize * 0.5, cy - drawSize * 0.5, drawSize, drawSize);

    if (variant === 'sliderend' || !showComboNumbers) return;
    const rPx = baseRPx * expand;

    if (counterRotAngle !== 0) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(counterRotAngle);
      ctx.translate(-cx, -cy);
    }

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
      const overlap = (this.skin.config.hitCircleOverlap ?? 2) * (rPx / 64);
      let totalW = 0;
      for (let i = 0; i < len; i++) {
        const dImg = this.tmpImgs[i]!;
        const { w: iw, h: ih } = this.getImageLogicalSize(`default-${numStr[i]}`, dImg);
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
      ctx.font = `700 ${Math.max(11, Math.round(rPx * (len > 1 ? 0.68 : 0.82)))}px "Exo 2", "Onest", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(numStr, cx, cy + rPx * 0.04);
    }

    if (counterRotAngle !== 0) {
      ctx.restore();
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
    pointers: SampledReplayPointer[],
    useRealReplay: boolean,
    traceable = false,
    pulseFactor = 1,
    counterRotAngle = 0,
    isFirstAdj = false,
    synesthesia = false,
  ): void {
    const dt = obj.time - timeMs;
    if (dt > preempt || timeMs > obj.endTime + 240) return;

    // osu!droid Slider Hidden timing:
    // Slider body fades in over `fadeIn`, then fades out linearly to 0 at `obj.endTime`.
    // Head circle fades separately (preempt * 0.4 in, 0.6 -> 0.3 preempt out) and ball/follow circle stay opaque.
    let alpha = 1;
    if (hidden) {
      const spawnTime = obj.time - preempt;
      if (timeMs < spawnTime + fadeIn) {
        alpha = Math.max(0, Math.min(1, (timeMs - spawnTime) / Math.max(1, fadeIn)));
      } else if (timeMs <= obj.endTime) {
        const fadeOutStart = spawnTime + fadeIn;
        const fadeOutDur = Math.max(1, obj.endTime - fadeOutStart);
        const t = Math.max(0, Math.min(1, (timeMs - fadeOutStart) / fadeOutDur));
        alpha = 1 - t;
      } else {
        alpha = 0;
      }
    } else if (dt > 0) {
      alpha = Math.min(1, (preempt - dt) / Math.max(1, fadeIn));
    } else if (timeMs > obj.endTime) {
      alpha = Math.max(0, 1 - (timeMs - obj.endTime) / 240);
    }

    const hasActiveBall = timeMs >= obj.time && timeMs <= obj.endTime + 200;
    const showBodyLayer = alpha > 0.01;
    if (!showBodyLayer && !hasActiveBall && !(hidden && dt >= preempt * 0.3)) return;

    const cfg = this.skin.config;
    const rPx = radius * this.scale;
    const ox = obj.stackedX - obj.x;
    const oy = obj.stackedY - obj.y;
    const slides = obj.slides ?? 1;

    if (showBodyLayer) {
      ctx.globalAlpha = alpha;

    // 1. Pre-baked slider body (snakes in over preempt / 3 per GameplaySlider.java)
    const snakeProgress =
      snaking && dt > 0 ? Math.min(1, (preempt - dt) / Math.max(1, preempt / 3)) : 1;

    if (snakeProgress >= 0.94 || !obj.path) {
      const cached = this.getOrBakeSlider(obj, radius, color, hardRock, traceable);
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
      const bodyHalfR = ((cfg.sliderBodyWidth ?? 61) / 64) * rPx;
      const borderThick = Math.max(1, ((cfg.sliderBorderWidth ?? 5.2) / 64) * rPx);
      const innerHalfR = Math.max(rPx * 0.45, bodyHalfR - borderThick);
      const bodyBaseAlpha = cfg.sliderBodyBaseAlpha ?? 0.72;
      const followCombo = cfg.sliderFollowComboColor !== false;
      const trackBase = followCombo
        ? color
        : cfg.sliderBodyColor || cfg.sliderTrackOverride || color;

      ctx.strokeStyle = cfg.sliderBorderColor || 'rgba(255,255,255,0.92)';
      ctx.lineWidth = bodyHalfR * 2;
      ctx.stroke();

      if (!traceable) {
        ctx.strokeStyle = hexToRgba(
          trackBase,
          followCombo ? Math.min(0.45, bodyBaseAlpha * 0.44) : Math.min(0.75, bodyBaseAlpha * 0.8),
        );
        ctx.lineWidth = innerHalfR * 1.96;
        ctx.stroke();
      }
    }

    // 2. Slider ticks (official sliderscorepoint.png + ModSynesthesia tinting)
    if (obj.ticks && timeMs <= obj.endTime + 110) {
      const tickImg = this.skin.images['sliderscorepoint'];
      const tickDrawSize = rPx * 0.36;
      const tickR = Math.max(2.2, tickDrawSize * 0.34);
      const slideDur = obj.slideDuration ?? 1000;
      for (let i = 0; i < obj.ticks.length; i++) {
        const tick = obj.ticks[i];
        const tdt = timeMs - tick.time;
        if (tdt > 110) continue;
        if (tick.time - timeMs > slideDur * 1.05) continue;
        let tScale = 1;
        let tAlpha = alpha;
        if (tdt >= 0) {
          const tp = tdt / 110;
          tScale = hidden ? 1 : 1 + 0.4 * tp;
          tAlpha = alpha * (1 - tp);
        }
        const tx = this.osuToCanvasX(tick.x + ox);
        const ty = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (tick.y + oy) : tick.y + oy);
        const tickColor = synesthesia ? this.getSynesthesiaColor(tick.time) : null;
        ctx.globalAlpha = tAlpha;
        if (tickImg) {
          const ds = tickDrawSize * tScale;
          if (tickColor) {
            this.drawTintedImage(ctx, tickImg, tx - ds * 0.5, ty - ds * 0.5, ds, ds, tickColor);
          } else {
            ctx.drawImage(tickImg, tx - ds * 0.5, ty - ds * 0.5, ds, ds);
          }
        } else {
          ctx.fillStyle = tickColor ?? 'rgba(255,255,255,0.88)';
          ctx.beginPath();
          ctx.arc(tx, ty, tickR * tScale, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = alpha;
    }

    // 3. Slider end circle (GameplaySlider.java tail fade with HD + hidden on Traceable + Synesthesia color)
    if (
      showSliderEndCircles &&
      !(traceable && !isFirstAdj) &&
      snakeProgress >= 0.95 &&
      obj.path &&
      obj.path.length >= 2 &&
      obj.pathLengths &&
      obj.totalPathLength &&
      timeMs <= obj.endTime
    ) {
      // Under Hidden, slider end circle fades in sync with the slider body (matching osu!droid client)
      const tailAlpha = alpha;
      if (tailAlpha > 0.01) {
        const endFrac = (obj.slides ?? 1) % 2 === 1 ? 1 : 0;
        const tailPt = sampleSliderPath(
          obj.path,
          obj.pathLengths,
          obj.totalPathLength,
          endFrac,
        );
        const tx = this.osuToCanvasX(tailPt.x + ox);
        const ty = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (tailPt.y + oy) : tailPt.y + oy);
        const endColor = synesthesia ? this.getSynesthesiaColor(obj.endTime) : color;
        if (this.skin.images['sliderendcircle'] || this.skin.images['sliderendcircleoverlay']) {
          ctx.globalAlpha = tailAlpha;
          this.drawCircleBody(ctx, tx, ty, rPx, 1, endColor, obj.comboNumber, 'sliderend', false);
          ctx.globalAlpha = alpha;
        }
      }
    }

    // 4. Reverse arrows (GameplaySlider.java + ModSynesthesia repeat arrow coloring)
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
        const beatPhaseMs = (((timeMs - obj.time) % 300) + 300) % 300;
        const pulse =
          beatPhaseMs < 35
            ? 1 + 0.3 * (beatPhaseMs / 35)
            : beatPhaseMs < 285
              ? 1.3 - 0.3 * ((beatPhaseMs - 35) / 250)
              : 1;
        const arrowImg = this.skin.images['reversearrow'];
        const repColor = synesthesia
          ? this.getSynesthesiaColor(obj.time + (curSpan + 1) * slideDur)
          : null;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        if (arrowImg) {
          const sz = rPx * 2.0 * pulse;
          if (repColor) {
            this.drawTintedImage(ctx, arrowImg, -sz * 0.5, -sz * 0.5, sz, sz, repColor);
          } else {
            ctx.drawImage(arrowImg, -sz * 0.5, -sz * 0.5, sz, sz);
          }
        } else {
          const sz = rPx * 0.56 * pulse;
          ctx.strokeStyle = repColor ?? '#FFFFFF';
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
    } // end showBodyLayer

    // 5. Slider head circle (fades out cleanly before hit when Hidden is active; hidden on Traceable)
    if (!(traceable && !isFirstAdj) && dt >= (hidden ? preempt * 0.3 : -10)) {
      let headAlpha = hidden
        ? Math.min(1, (preempt - dt) / Math.max(1, preempt * 0.4))
        : alpha;
      if (hidden) {
        const hdStart = preempt * 0.6;
        const hdEnd = preempt * 0.3;
        if (dt < hdStart) {
          headAlpha *= Math.max(0, (dt - hdEnd) / Math.max(1, hdStart - hdEnd));
        }
      }
      if (headAlpha > 0.01) {
        const hx = this.osuToCanvasX(obj.stackedX);
        const hy = this.osuToCanvasY(hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY);
        ctx.globalAlpha = headAlpha;
        this.drawCircleBody(
          ctx,
          hx,
          hy,
          rPx,
          !hidden && dt > 0 ? pulseFactor : 1,
          color,
          obj.comboNumber,
          'sliderstart',
          showComboNumbers,
          counterRotAngle,
        );
        ctx.globalAlpha = 1;
      }
    }

    // 6. Active slider ball & tracking follow circle (always opaque under Hidden, matching osu!droid client)
    if (hasActiveBall) {
      const sampleT = Math.min(timeMs, obj.endTime);
      const ballOsu = getSliderBallPosition(obj, sampleT, hardRock);
      const bx = this.osuToCanvasX(ballOsu.x);
      const by = this.osuToCanvasY(ballOsu.y);

      const followRadius = radius * 2.4;
      const isTracking =
        !useRealReplay ||
        pointers.some((p) => p.down && Math.hypot(p.x - ballOsu.x, p.y - ballOsu.y) <= followRadius);

      let followScale = 1;
      let followAlpha = isTracking ? 1 : 0;
      if (timeMs <= obj.endTime) {
        if (isTracking) {
          const sinceStart = timeMs - obj.time;
          const ep = Math.min(1, sinceStart / 180);
          followScale = 0.5 + 0.5 * (1 - Math.pow(1 - ep, 3));
          followAlpha = Math.min(1, sinceStart / 60);
          // Subtle tick bounce (1.1 -> 1.0 over 200ms) matching GameplaySlider.java
          if (obj.ticks) {
            for (let t = obj.ticks.length - 1; t >= 0; t--) {
              const tdt = timeMs - obj.ticks[t].time;
              if (tdt >= 0 && tdt < 200) {
                followScale *= 1.1 - 0.1 * (tdt / 200);
                break;
              }
            }
          }
        }
      } else {
        const sinceEnd = timeMs - obj.endTime;
        const p = Math.min(1, sinceEnd / 200);
        followScale = 1 - 0.2 * p;
        followAlpha = Math.max(0, 1 - p);
      }

      if (followAlpha > 0.01) {
        const followImg = this.skin.images['sliderfollowcircle'];
        ctx.globalAlpha = followAlpha;
        if (followImg) {
          const fSz = rPx * 4.0 * followScale;
          ctx.drawImage(followImg, bx - fSz * 0.5, by - fSz * 0.5, fSz, fSz);
        } else {
          ctx.beginPath();
          ctx.arc(bx, by, rPx * 2.0 * followScale, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,255,255,0.68)';
          ctx.lineWidth = Math.max(1.8, 2.5 * this.scale);
          ctx.stroke();
        }
      }

      if (timeMs <= obj.endTime) {
        ctx.globalAlpha = 1;
        const aheadOsu = getSliderBallPosition(obj, Math.min(obj.endTime, sampleT + 8), hardRock);
        const tangent = Math.atan2(aheadOsu.y - ballOsu.y, aheadOsu.x - ballOsu.x);
        const slideDur = obj.slideDuration ?? (obj.endTime - obj.time) / Math.max(1, slides);
        const spanIdx = Math.floor((sampleT - obj.time) / Math.max(1, slideDur));
        const flipBall = cfg.sliderBallFlip !== false && spanIdx % 2 === 1;

        if (this.sliderBallFrames.length > 0) {
          const fps = cfg.animationFramerate || 60;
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

  private drawSliderApproach(
    ctx: CanvasRenderingContext2D,
    obj: HitObject,
    timeMs: number,
    preempt: number,
    fadeIn: number,
    radius: number,
    color: string,
    hardRock: boolean,
    hidden: boolean,
    approachDifferent = false,
    adStyle: ApproachDifferentStyle = 'Gravity',
    adScale = 3.0,
    frRatio = 1.0,
    traceable = false,
    isFirstAdj = false,
    showFirstApproach = true,
  ): void {
    if (hidden && !(isFirstAdj && showFirstApproach)) return;
    const dt = obj.time - timeMs;
    if (dt > preempt || dt <= -50) return;
    const frac = Math.max(0, dt / Math.max(1, preempt));
    const rPx = radius * this.scale;
    const arPx =
      rPx * this.computeApproachScaleFrac(frac, approachDifferent, adStyle, adScale, frRatio);
    let arAlpha = 0.9 * Math.min(1, (preempt - dt) / Math.max(1, Math.min(fadeIn * 2, preempt)));
    if (dt < 0) arAlpha *= Math.max(0, 1 + dt / 50);
    if (arAlpha <= 0.01) return;

    const hx = this.osuToCanvasX(obj.stackedX);
    const hy = this.osuToCanvasY(hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY);
    ctx.globalAlpha = arAlpha;
    const approachSprite = this.getApproachSprite(color, rPx, traceable);
    if (approachSprite) {
      ctx.drawImage(approachSprite, hx - arPx, hy - arPx, arPx * 2, arPx * 2);
    } else {
      ctx.beginPath();
      ctx.arc(hx, hy, arPx, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.8, 3.0 * this.scale);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private sampleSpinnerTrackAt(track: SpinnerSampleTrack, timeMs: number): { rotations: number; angle: number } {
    const times = track.times;
    if (times.length === 0) return { rotations: 0, angle: 0 };
    if (timeMs <= times[0]) return { rotations: track.rotations[0], angle: track.angles[0] };
    const last = times.length - 1;
    if (timeMs >= times[last]) return { rotations: track.rotations[last], angle: track.angles[last] };

    let lo = 0;
    let hi = last - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= timeMs) lo = mid + 1;
      else hi = mid - 1;
    }
    const idx = Math.max(0, Math.min(last - 1, hi));
    const span = Math.max(1e-6, times[idx + 1] - times[idx]);
    const frac = Math.max(0, Math.min(1, (timeMs - times[idx]) / span));
    const rot = track.rotations[idx] + (track.rotations[idx + 1] - track.rotations[idx]) * frac;
    let da = track.angles[idx + 1] - track.angles[idx];
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    return { rotations: rot, angle: track.angles[idx] + da * frac };
  }

  private drawTintedImage(
    ctx: CanvasRenderingContext2D,
    img: ImageBitmap | HTMLImageElement,
    x: number,
    y: number,
    w: number,
    h: number,
    tintCss: string,
  ): void {
    const tw = Math.max(8, Math.round(w));
    const th = Math.max(8, Math.round(h));
    if (!this.tintScratchCanvas) {
      this.tintScratchCanvas = document.createElement('canvas');
    }
    const scratch = this.tintScratchCanvas;
    // Grow-only scratch canvas prevents per-frame backing store reallocation on CPU rasterizers
    if (scratch.width < tw) scratch.width = Math.max(tw, Math.ceil(tw * 1.25));
    if (scratch.height < th) scratch.height = Math.max(th, Math.ceil(th * 1.25));
    const tctx = scratch.getContext('2d');
    if (!tctx) {
      ctx.drawImage(img, x, y, w, h);
      return;
    }
    tctx.globalCompositeOperation = 'source-over';
    tctx.clearRect(0, 0, tw, th);
    tctx.drawImage(img, 0, 0, tw, th);
    tctx.globalCompositeOperation = 'multiply';
    tctx.fillStyle = tintCss;
    tctx.fillRect(0, 0, tw, th);
    tctx.globalCompositeOperation = 'destination-in';
    tctx.drawImage(img, 0, 0, tw, th);
    tctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(scratch, 0, 0, tw, th, x, y, w, h);
  }

  private drawSpinner(
    ctx: CanvasRenderingContext2D,
    obj: HitObject,
    timeMs: number,
    canvasW: number,
    canvasH: number,
    pointers: SampledReplayPointer[],
    useRealReplay: boolean,
    frameDt: number,
    hidden: boolean,
    spinnerStyle: 'modern' | 'classic',
  ): void {
    if (timeMs < obj.time - 300 || timeMs > obj.endTime + 240) return;
    const dur = Math.max(1, obj.endTime - obj.time);
    const timeFrac = Math.max(0, Math.min(1, (timeMs - obj.time) / dur));
    const alpha =
      timeMs < obj.time
        ? Math.min(1, (timeMs - (obj.time - 300)) / 300)
        : timeMs > obj.endTime
          ? Math.max(0, 1 - (timeMs - obj.endTime) / 240)
          : 1;

    if (this.lastSpinnerObjIdx !== obj.index) {
      this.lastSpinnerObjIdx = obj.index;
      this.spinnerAngleRad = 0;
    }

    const od = this.diff?.od ?? 7;
    const needRotations = Math.max(1, (2 + (2 * od) / 10) * (dur / 1000));
    let rotations = 0;
    if (useRealReplay && this.replay && timeMs >= obj.time) {
      const track = this.spinnerTrackCache.get(obj.index);
      if (track) {
        const sampled = this.sampleSpinnerTrackAt(track, Math.min(timeMs, obj.endTime));
        rotations = sampled.rotations;
        const livePtr = pointers.find((p) => p.down);
        this.spinnerAngleRad = livePtr ? Math.atan2(livePtr.y - 192, livePtr.x - 256) : sampled.angle;
      } else {
        this.spinnerAngleRad += frameDt * 0.004;
        rotations = timeFrac * needRotations;
      }
    } else {
      this.spinnerAngleRad = (timeMs - obj.time) * (0.014 + timeFrac * 0.022);
      rotations = timeFrac * needRotations * 1.45;
    }
    const percent = Math.max(0, Math.min(1, rotations / needRotations));
    const bonusCount = Math.max(0, Math.floor(rotations - needRotations));
    const bonusScore = bonusCount * 1000;

    const cx = canvasW * 0.5;
    const cy = canvasH * 0.5;
    const baseSize = 720 * this.scale;
    const outerR = baseSize * 0.36;
    const angle = this.spinnerAngleRad;

    ctx.globalAlpha = alpha;

    if (spinnerStyle === 'modern') {
      // GameplayModernSpinner.java exact layers: glow (cyan 0,204,255), bottom (angle/2), top (angle), middle (1, 1-p, 1-p), middle2
      const spBottom = this.skin.images['spinner-bottom'];
      const spGlow = this.skin.images['spinner-glow'];
      const spTop = this.skin.images['spinner-top'];
      const spMiddle = this.skin.images['spinner-middle'];
      const spMiddle2 = this.skin.images['spinner-middle2'];

      if (spBottom || spTop || spMiddle || spMiddle2) {
        const scaleMod = 0.9 + percent * 0.1;
        const d = outerR * 2 * scaleMod;

        if (spGlow && percent > 0.02) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = alpha * percent * 0.8;
          const gSize = d * 1.15;
          const glowBakeSize = Math.min(512, Math.max(128, Math.round(outerR * 2.3)));
          if (
            !this.spinnerGlowCache ||
            this.spinnerGlowCache.img !== spGlow ||
            Math.abs(this.spinnerGlowCache.size - glowBakeSize) > 32
          ) {
            const off = document.createElement('canvas');
            off.width = glowBakeSize;
            off.height = glowBakeSize;
            const octx = off.getContext('2d');
            if (octx) {
              octx.drawImage(spGlow, 0, 0, glowBakeSize, glowBakeSize);
              octx.globalCompositeOperation = 'multiply';
              octx.fillStyle = 'rgb(0, 204, 255)';
              octx.fillRect(0, 0, glowBakeSize, glowBakeSize);
              octx.globalCompositeOperation = 'destination-in';
              octx.drawImage(spGlow, 0, 0, glowBakeSize, glowBakeSize);
            }
            this.spinnerGlowCache = { img: spGlow, size: glowBakeSize, canvas: off };
          }
          ctx.drawImage(this.spinnerGlowCache.canvas, cx - gSize * 0.5, cy - gSize * 0.5, gSize, gSize);
          ctx.restore();
        }
        ctx.globalAlpha = alpha;
        if (spBottom) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(angle * 0.5);
          ctx.drawImage(spBottom, -d * 0.5, -d * 0.5, d, d);
          ctx.restore();
        }
        if (spTop) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.drawImage(spTop, -d * 0.5, -d * 0.5, d, d);
          ctx.restore();
        }
        if (spMiddle) {
          const gbQuant = Math.max(0, Math.min(255, Math.round((255 * (1 - percent)) / 4) * 4));
          const midSize = Math.min(512, Math.max(128, Math.round(outerR * 2)));
          const midKey = `${midSize}:${gbQuant}`;
          let midSprite = this.spinnerMiddleCache.get(midKey);
          if (!midSprite) {
            if (this.spinnerMiddleCache.size > 24) {
              const oldest = this.spinnerMiddleCache.keys().next().value;
              if (oldest !== undefined) {
                const oldC = this.spinnerMiddleCache.get(oldest);
                if (oldC) { oldC.width = 0; oldC.height = 0; }
                this.spinnerMiddleCache.delete(oldest);
              }
            }
            midSprite = document.createElement('canvas');
            midSprite.width = midSize;
            midSprite.height = midSize;
            const mctx = midSprite.getContext('2d');
            if (mctx) {
              mctx.drawImage(spMiddle, 0, 0, midSize, midSize);
              mctx.globalCompositeOperation = 'multiply';
              mctx.fillStyle = `rgb(255, ${gbQuant}, ${gbQuant})`;
              mctx.fillRect(0, 0, midSize, midSize);
              mctx.globalCompositeOperation = 'destination-in';
              mctx.drawImage(spMiddle, 0, 0, midSize, midSize);
            }
            this.spinnerMiddleCache.set(midKey, midSprite);
          }
          ctx.drawImage(midSprite, cx - d * 0.5, cy - d * 0.5, d, d);
        }
        if (spMiddle2) {
          const { w: m2w, h: m2h } = this.getImageLogicalSize('spinner-middle2', spMiddle2);
          const dw = m2w * this.scale * scaleMod;
          const dh = m2h * this.scale * scaleMod;
          ctx.drawImage(spMiddle2, cx - dw * 0.5, cy - dh * 0.5, dw, dh);
        }
        if (bonusScore > 0) {
          const scoreRes = this.drawScoreSpriteText(
            ctx,
            String(bonusScore),
            cx,
            cy + 100 * this.scale,
            34 * this.scale,
            'center',
            'score',
            false,
          );
          if (!scoreRes.drawn) {
            ctx.fillStyle = '#FFFFFF';
            ctx.font = `700 ${Math.max(14, Math.round(24 * this.scale))}px "JetBrains Mono", monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText(String(bonusScore), cx, cy + 100 * this.scale);
          }
        }
        ctx.globalAlpha = 1;
        return;
      }
    } else {
      // Classic GameplaySpinner.java exact layers: background, metre, circle, approachcircle (!hidden), spin, clear
      const spBg = this.skin.images['spinner-background'];
      const spCircle = this.skin.images['spinner-circle'];
      const spApproach = this.skin.images['spinner-approachcircle'];
      const spMetre = this.skin.images['spinner-metre'];
      const spSpin = this.skin.images['spinner-spin'];
      const spClear = this.skin.images['spinner-clear'];

      if (spCircle || spApproach || spBg || spMetre) {
        if (spBg) {
          ctx.globalAlpha = alpha * 0.55;
          ctx.drawImage(spBg, 0, 0, canvasW, canvasH);
          ctx.globalAlpha = alpha;
        }
        if (spMetre) {
          const { w: mw, h: mh } = this.getImageLogicalSize('spinner-metre', spMetre);
          const drawH = canvasH;
          const drawW = drawH * (mw / Math.max(1, mh));
          const clipTop = drawH * (1 - percent);
          ctx.save();
          ctx.beginPath();
          ctx.rect((canvasW - drawW) * 0.5, clipTop, drawW, drawH - clipTop);
          ctx.clip();
          ctx.globalAlpha = alpha * 0.85;
          ctx.drawImage(spMetre, (canvasW - drawW) * 0.5, 0, drawW, drawH);
          ctx.restore();
          ctx.globalAlpha = alpha;
        }
        if (spCircle) {
          const { w: cw, h: ch } = this.getImageLogicalSize('spinner-circle', spCircle);
          const dh = Math.min(canvasH, ch * this.scale * 1.15);
          const dw = dh * (cw / Math.max(1, ch));
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.drawImage(spCircle, -dw * 0.5, -dh * 0.5, dw, dh);
          ctx.restore();
        }
        // GameplaySpinner.java:104: approachCircle only added when !GameHelper.isHidden()
        if (spApproach && !hidden) {
          const { w: aw, h: ah } = this.getImageLogicalSize('spinner-approachcircle', spApproach);
          const apScale = Math.max(0, 1 - timeFrac);
          const aH = outerR * 2 * apScale;
          const aW = aH * (aw / Math.max(1, ah));
          ctx.globalAlpha = alpha * (0.75 + 0.25 * timeFrac);
          ctx.drawImage(spApproach, cx - aW * 0.5, cy - aH * 0.5, aW, aH);
          ctx.globalAlpha = alpha;
        }
        if (percent < 1 && spSpin) {
          const { w: sw0, h: sh0 } = this.getImageLogicalSize('spinner-spin', spSpin);
          const sh = Math.min(outerR * 0.26, sh0 * this.scale);
          const sw = sh * (sw0 / Math.max(1, sh0));
          ctx.drawImage(spSpin, cx - sw * 0.5, canvasH * 0.72 - sh * 0.5, sw, sh);
        } else if (percent >= 1 && spClear) {
          const { w: cw0, h: ch0 } = this.getImageLogicalSize('spinner-clear', spClear);
          const ch = Math.min(outerR * 0.28, ch0 * this.scale);
          const cw = ch * (cw0 / Math.max(1, ch0));
          ctx.drawImage(spClear, cx - cw * 0.5, canvasH * 0.25 - ch * 0.5, cw, ch);
        }
        if (bonusScore > 0) {
          const scoreRes = this.drawScoreSpriteText(
            ctx,
            String(bonusScore),
            cx,
            cy + 100 * this.scale,
            34 * this.scale,
            'center',
            'score',
            false,
          );
          if (!scoreRes.drawn) {
            ctx.fillStyle = '#FFFFFF';
            ctx.font = `700 ${Math.max(14, Math.round(24 * this.scale))}px "JetBrains Mono", monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText(String(bonusScore), cx, cy + 100 * this.scale);
          }
        }
        ctx.globalAlpha = 1;
        return;
      }
    }

    // Minimal geometric fallback when procedural skin has no spinner textures
    const scaleMod = 0.9 + percent * 0.1;
    const innerScale = Math.max(0, 1 - timeFrac);
    ctx.beginPath();
    ctx.arc(cx, cy, outerR * scaleMod, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 3;
    ctx.stroke();

    if (!(spinnerStyle === 'classic' && hidden)) {
      ctx.beginPath();
      ctx.arc(cx, cy, outerR * innerScale, 0, Math.PI * 2);
      ctx.strokeStyle = '#F4A9C4';
      ctx.lineWidth = 3.5;
      ctx.stroke();
    }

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
    ctx.fillText(bonusScore > 0 ? `+${bonusScore}` : percent >= 1 ? 'CLEAR' : 'SPIN', cx, cy + outerR * 0.65);
    ctx.globalAlpha = 1;
  }

  private drawHitLighting(
    ctx: CanvasRenderingContext2D,
    timeMs: number,
    hardRock: boolean,
    lastJudgIdx: number,
    comboColors: string[],
    synesthesia = false,
  ): void {
    if (!this.map || !this.skin.images['lighting']) return;
    const objs = this.map.hitObjects;
    for (let i = lastJudgIdx; i >= 0; i--) {
      const ev = this.judgementEvents[i];
      const dt = timeMs - ev.time;
      if (dt > 1200) break;
      if (dt < 0 || ev.judgement === 0) continue;

      const obj = objs[i];
      if (!obj) continue;
      const color = synesthesia
        ? this.getSynesthesiaColor(obj.time)
        : comboColors[ev.comboIndex % comboColors.length];
      const sprite = this.getLightingSprite(color);
      if (!sprite) continue;

      const pos =
        obj.type === 'slider'
          ? getSliderBallPosition(obj, obj.endTime, hardRock)
          : { x: obj.stackedX, y: hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY };
      const px = this.osuToCanvasX(pos.x);
      const py = this.osuToCanvasY(pos.y);

      // GameScene.java hit lighting: 0.8 -> 1.2 OutQuad over 600ms, fadeIn 200ms -> fadeOut 1000ms
      const scP = Math.min(1, dt / 600);
      const scEase = 1 - Math.pow(1 - scP, 2);
      const lScale = 0.8 + 0.4 * scEase;
      const lAlpha = dt < 200 ? dt / 200 : Math.max(0, 1 - (dt - 200) / 1000);
      if (lAlpha <= 0.01) continue;

      const lSize = 86 * this.scale * lScale;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = lAlpha * 0.48;
      ctx.drawImage(sprite, px - lSize, py - lSize, lSize * 2, lSize * 2);
      ctx.restore();
    }
  }

  private drawHitBursts(
    ctx: CanvasRenderingContext2D,
    timeMs: number,
    hardRock: boolean,
    lastJudgIdx: number,
    startIdx: number,
    endIdx: number,
    useRealReplay: boolean,
    counterRotAngle = 0,
  ): void {
    if (!this.map) return;
    const windowMs = 520;
    const objs = this.map.hitObjects;

    // 1. Slider head (sliderpoint30) & intermediate repeat/tick bursts (sliderpoint10 / sliderpoint30)
    const pt30Img = this.skin.images['sliderpoint30'];
    const pt10Img = this.skin.images['sliderpoint10'];
    if (pt30Img || pt10Img) {
      for (let i = startIdx; i < endIdx; i++) {
        const obj = objs[i];
        if (obj.type !== 'slider') continue;
        const ox = obj.stackedX - obj.x;
        const oy = obj.stackedY - obj.y;

        if (pt30Img) {
          const dtHead = timeMs - obj.time;
          if (dtHead >= 0 && dtHead <= 320 && (!useRealReplay || this.judgementEvents[i]?.judgement !== 0)) {
            const p = dtHead / 320;
            const { w: iw, h: ih } = this.getImageLogicalSize('sliderpoint30', pt30Img);
            const dh = 22 * this.scale;
            const dw = dh * (iw / Math.max(1, ih));
            const sx = this.osuToCanvasX(obj.stackedX);
            const sy = this.osuToCanvasY(hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY) - p * 14 * this.scale;
            ctx.globalAlpha = 1 - p;
            ctx.drawImage(pt30Img, sx - dw * 0.5, sy - dh * 0.5, dw, dh);
          }
        }
        if (pt10Img && obj.ticks) {
          for (let t = 0; t < obj.ticks.length; t++) {
            const tick = obj.ticks[t];
            const tdt = timeMs - tick.time;
            if (tdt >= 0 && tdt <= 280) {
              const p = tdt / 280;
              const { w: iw, h: ih } = this.getImageLogicalSize('sliderpoint10', pt10Img);
              const dh = 20 * this.scale;
              const dw = dh * (iw / Math.max(1, ih));
              const tx = this.osuToCanvasX(tick.x + ox);
              const ty = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (tick.y + oy) : tick.y + oy) - p * 12 * this.scale;
              ctx.globalAlpha = 1 - p;
              ctx.drawImage(pt10Img, tx - dw * 0.5, ty - dh * 0.5, dw, dh);
            }
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    // 2. Main object judgement bursts (hit300 / hit300g / hit300k / hit100 / hit100k / hit50 / hit0)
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

      const img = this.skin.images[ev.burstKey] ?? this.skin.images[`hit${ev.judgement}`];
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
        const key = this.skin.images[ev.burstKey] ? ev.burstKey : `hit${ev.judgement}`;
        const { w: iw, h: ih } = this.getImageLogicalSize(key, img);
        const drawH = (ev.judgement === 0 ? 44 : 40) * this.scale * popScale;
        const drawW = drawH * (iw / Math.max(1, ih));
        ctx.save();
        ctx.translate(px, py + yOffset);
        if (tilt + counterRotAngle !== 0) ctx.rotate(tilt + counterRotAngle);
        ctx.drawImage(img, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
        ctx.restore();
      } else {
        ctx.save();
        ctx.translate(px, py + yOffset - dt * 0.02);
        if (counterRotAngle !== 0) ctx.rotate(counterRotAngle);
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
        ctx.fillText(ev.judgement === 0 ? 'X' : String(ev.judgement), 0, 0);
        ctx.restore();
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
    scaleMult = 1.0,
    sliderDimAlpha = 0,
  ): void {
    // FlashLightDimLayerSprite.java slider tracking dark overlay
    if (sliderDimAlpha > 0.01) {
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.85, sliderDimAlpha).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }

    const flLayer = this.skin.images['flashlight_dim_layer'];
    const flCursor = this.skin.images['flashlight_cursor'];
    if (flCursor || flLayer) {
      if (flLayer) {
        ctx.globalAlpha = 0.92;
        ctx.drawImage(flLayer, 0, 0, w, h);
      }
      if (flCursor) {
        const { w: iw, h: ih } = this.getImageSize(flCursor);
        const drawW = Math.max(w, h * (iw / ih)) * 1.4 * scaleMult;
        const drawH = drawW * (ih / iw);
        ctx.globalAlpha = 1;
        ctx.drawImage(flCursor, fx - drawW * 0.5, fy - drawH * 0.5, drawW, drawH);
      }
      ctx.globalAlpha = 1;
      return;
    }

    const r = Math.min(w, h) * 0.22 * scaleMult;
    const g = ctx.createRadialGradient(fx, fy, r * 0.5, fx, fy, r * 1.4);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.7, 'rgba(0,0,0,0.82)');
    g.addColorStop(1, 'rgba(0,0,0,0.98)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  private isCursorHoldingSlider(
    pointer: SampledReplayPointer,
    hitObjects: HitObject[],
    startIdx: number,
    endIdx: number,
    timeMs: number,
    hardRock: boolean,
    radius: number,
    useRealReplay: boolean,
  ): boolean {
    if (!pointer.down) return false;
    const followR = radius * 2.4;
    for (let i = startIdx; i < endIdx; i++) {
      const obj = hitObjects[i];
      if (obj.type !== 'slider' || timeMs < obj.time || timeMs > obj.endTime) continue;
      if (!useRealReplay) return true;
      const ball = getSliderBallPosition(obj, timeMs, hardRock);
      if (Math.hypot(pointer.x - ball.x, pointer.y - ball.y) <= followR) {
        return true;
      }
    }
    return false;
  }

  private drawPointers(
    ctx: CanvasRenderingContext2D,
    pointers: SampledReplayPointer[],
    timeMs: number,
    frameDt: number,
    skipMotionUpdate: boolean,
    settings: RenderSettings,
    useRealReplay: boolean,
    hitObjects: HitObject[],
    startIdx: number,
    endIdx: number,
    updateAutoTrail = true,
  ): void {
    const maxTrail = Math.max(0, settings.cursorTrailLength);
    const trailDurationMs =
      maxTrail <= 0 ? 0 : 100 + Math.max(0, maxTrail - 18) * 6;
    const circleRadius = this.diff?.circleRadius ?? 32;
    const autoCursorMult = settings.automaticCursorSizing
      ? Math.max(0.45, Math.min(1.5, circleRadius / 32))
      : 1.0;

    // 1. Multi-touch CursorTrails
    const trailImg = this.skin.images['cursortrail'];
    const rotateCursor = Boolean(this.skin.config.cursorRotate);
    const rotAngle = rotateCursor ? ((timeMs / 14000) * Math.PI * 2) % (Math.PI * 2) : 0;
    const rotateTrail = Boolean(this.skin.config.rotateCursorTrail);
    const hardRock = settings.mods.includes('HR');

    if (trailDurationMs > 0) {
      if (useRealReplay && this.replay) {
        const strokes = sampleReplayTrailStrokes(
          this.replay,
          timeMs,
          trailDurationMs,
          hardRock,
          this.map,
        );

        if (trailImg) {
          const { w: tw, h: th } = this.getImageLogicalSize('cursortrail', trailImg);
          const tScale = settings.cursorSize * autoCursorMult * (this.skin.config.cursorSize ?? 1) * this.scale * 1.45;
          const drawW = tw * tScale;
          const drawH = th * tScale;
          const stepPx = Math.max(5.5, Math.min(drawW, drawH) * 0.34);

          for (let s = 0; s < strokes.length; s++) {
            const pts = strokes[s].points;
            if (pts.length === 0) continue;
            for (let i = 0; i < pts.length; i++) {
              const b = pts[i];
              const bx = this.osuToCanvasX(b.x);
              const by = this.osuToCanvasY(b.y);
              if (i === 0) {
                const age = Math.max(0, Math.min(1, 1 - (timeMs - b.time) / trailDurationMs));
                if (age > 0.03) {
                  ctx.globalAlpha = age * 0.72;
                  if (rotateTrail && rotAngle !== 0) {
                    ctx.save();
                    ctx.translate(bx, by);
                    ctx.rotate(rotAngle);
                    ctx.drawImage(trailImg, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
                    ctx.restore();
                  } else {
                    ctx.drawImage(trailImg, bx - drawW * 0.5, by - drawH * 0.5, drawW, drawH);
                  }
                }
                continue;
              }
              const a = pts[i - 1];
              if (timeMs - a.time > trailDurationMs && timeMs - b.time > trailDurationMs) {
                continue;
              }
              const ax = this.osuToCanvasX(a.x);
              const ay = this.osuToCanvasY(a.y);
              const segLen = Math.hypot(bx - ax, by - ay);
              const steps = Math.max(1, Math.min(28, Math.ceil(segLen / stepPx)));
              for (let k = 1; k <= steps; k++) {
                const t = k / steps;
                const px = ax + (bx - ax) * t;
                const py = ay + (by - ay) * t;
                const ptTime = a.time + (b.time - a.time) * t;
                const age = Math.max(0, Math.min(1, 1 - (timeMs - ptTime) / trailDurationMs));
                if (age <= 0.03) continue;
                ctx.globalAlpha = age * 0.72;
                if (rotateTrail && rotAngle !== 0) {
                  ctx.save();
                  ctx.translate(px, py);
                  ctx.rotate(rotAngle);
                  ctx.drawImage(trailImg, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
                  ctx.restore();
                } else {
                  ctx.drawImage(trailImg, px - drawW * 0.5, py - drawH * 0.5, drawW, drawH);
                }
              }
            }
          }
          ctx.globalAlpha = 1;
        } else {
          ctx.lineCap = 'round';
          const wBase = 8.5 * settings.cursorSize * autoCursorMult * this.scale;
          for (let s = 0; s < strokes.length; s++) {
            const st = strokes[s];
            if (st.points.length < 2) continue;
            ctx.strokeStyle = st.pointerId === 0 ? '#F4A9C4' : pidColor(st.pointerId);
            for (let i = 1; i < st.points.length; i++) {
              const a = st.points[i - 1];
              const b = st.points[i];
              const age = 1 - (timeMs - b.time) / trailDurationMs;
              if (age <= 0.03) continue;
              ctx.globalAlpha = age * 0.54;
              ctx.lineWidth = Math.max(1, age * wBase);
              ctx.beginPath();
              ctx.moveTo(this.osuToCanvasX(a.x), this.osuToCanvasY(a.y));
              ctx.lineTo(this.osuToCanvasX(b.x), this.osuToCanvasY(b.y));
              ctx.stroke();
            }
          }
          ctx.globalAlpha = 1;
        }
      } else if (pointers.length > 0) {
        const p = pointers[0];
        const cx = this.osuToCanvasX(p.x);
        const cy = this.osuToCanvasY(p.y);
        if (updateAutoTrail) {
          const prev = this.autoTrail[this.autoTrail.length - 1];
          if (!prev || Math.hypot(cx - prev.x, cy - prev.y) > 3 || timeMs - prev.time > 14) {
            this.autoTrail.push({ x: cx, y: cy, time: timeMs });
          }
          let dropCount = 0;
          while (dropCount < this.autoTrail.length && timeMs - this.autoTrail[dropCount].time > trailDurationMs) {
            dropCount++;
          }
          if (dropCount > 0) this.autoTrail.splice(0, dropCount);
        }

        if (trailImg) {
          const { w: tw, h: th } = this.getImageLogicalSize('cursortrail', trailImg);
          const tScale = settings.cursorSize * autoCursorMult * (this.skin.config.cursorSize ?? 1) * this.scale * 1.45;
          const drawW = tw * tScale;
          const drawH = th * tScale;
          for (let i = 0; i < this.autoTrail.length; i++) {
            const pt = this.autoTrail[i];
            const age = 1 - (timeMs - pt.time) / trailDurationMs;
            if (age <= 0.04) continue;
            ctx.globalAlpha = age * 0.7;
            ctx.drawImage(trailImg, pt.x - drawW * 0.5, pt.y - drawH * 0.5, drawW, drawH);
          }
          ctx.globalAlpha = 1;
        } else if (this.autoTrail.length >= 2) {
          ctx.lineCap = 'round';
          ctx.strokeStyle = '#F4A9C4';
          const wBase = 8.5 * settings.cursorSize * autoCursorMult * this.scale;
          for (let i = 1; i < this.autoTrail.length; i++) {
            const a = this.autoTrail[i - 1];
            const b = this.autoTrail[i];
            const age = 1 - (timeMs - b.time) / trailDurationMs;
            if (age <= 0.03) continue;
            ctx.globalAlpha = age * 0.52;
            ctx.lineWidth = Math.max(1, age * wBase);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }
      }
    }

    // 3. Active multi-touch cursors (with osu!droid+ Squash/Stretch, 120Hz Motion Blur, Click Ripple, Auto Cursor Sizing)
    const cursorImg = this.skin.images['cursor'];
    const cursorMidImg = this.skin.images['cursormiddle'];
    const rippleRingImg = this.skin.images['hitcircleoverlay'];
    const expandCursor = this.skin.config.cursorExpand !== false;
    const useSquashStretch = settings.cursorSquashStretch !== false;
    const useMotionBlur = Boolean(settings.cursorDirectionalBlur);
    const useRipple = Boolean(settings.cursorRipple);

    for (let i = 0; i < pointers.length; i++) {
      const p = pointers[i];
      const cx = this.osuToCanvasX(p.x);
      const cy = this.osuToCanvasY(p.y);

      let mot = this.pointerMotionMap.get(p.id);
      if (!mot) {
        mot = {
          lastX: cx,
          lastY: cy,
          lastTime: timeMs,
          vx: 0,
          vy: 0,
          stretch: 0,
          angle: 0,
          history: [],
        };
        this.pointerMotionMap.set(p.id, mot);
      } else if (!skipMotionUpdate) {
        const dtMs = timeMs - mot.lastTime;
        const jumpDist = Math.hypot(cx - mot.lastX, cy - mot.lastY);
        if (dtMs <= 0 || dtMs > 120 || jumpDist > 260 * this.scale) {
          mot.vx = 0;
          mot.vy = 0;
          mot.stretch = 0;
          mot.history.length = 0;
        } else {
          const instVx = (cx - mot.lastX) / dtMs;
          const instVy = (cy - mot.lastY) / dtMs;
          const vLerp = 1 - Math.exp(-frameDt / 22);
          mot.vx += (instVx - mot.vx) * vLerp;
          mot.vy += (instVy - mot.vy) * vLerp;
          const speed = Math.hypot(mot.vx, mot.vy) / Math.max(0.4, this.scale);
          const targetStretch = Math.min(0.36, speed * 0.13);
          const sLerp = 1 - Math.exp(-frameDt / 28);
          mot.stretch += (targetStretch - mot.stretch) * sLerp;
          if (speed > 0.08) {
            mot.angle = Math.atan2(mot.vy, mot.vx);
          }
          mot.history.push({ x: cx, y: cy, time: timeMs });
          while (mot.history.length > 0 && (mot.history.length > 6 || timeMs - mot.history[0].time > 34)) {
            mot.history.shift();
          }
        }
        mot.lastX = cx;
        mot.lastY = cy;
        mot.lastTime = timeMs;
      }

      let pulseScale = 1.0;
      if (expandCursor) {
        if (this.isCursorHoldingSlider(p, hitObjects, startIdx, endIdx, timeMs, hardRock, circleRadius, useRealReplay)) {
          pulseScale = 1.25;
        } else {
          const dtDown = timeMs - p.lastDownTime;
          if (dtDown >= 0 && dtDown < 250) {
            pulseScale = 1.0 + 0.25 * (dtDown / 250);
          } else if (dtDown >= 250 && dtDown < 500) {
            pulseScale = 1.25 - 0.25 * ((dtDown - 250) / 250);
          }
        }
      }

      const logicalC = cursorImg ? this.getImageLogicalSize('cursor', cursorImg) : { w: 76, h: 76 };
      const mult =
        settings.cursorSize *
        autoCursorMult *
        (this.skin.config.cursorSize ?? 1) *
        (2 / 3) *
        this.scale *
        pulseScale;
      const drawW = logicalC.w * mult;
      const drawH = logicalC.h * mult;

      const visAlpha =
        p.releaseAgeMs > 0 ? Math.max(0.15, 1 - p.releaseAgeMs / 24) : p.id === 0 ? 1 : 0.9;

      // Optional osu!droid+ Cursor Ripple (strictly authentic white/hitcircleoverlay ring, OFF by default)
      if (useRipple) {
        const dtDown = timeMs - p.lastDownTime;
        if (dtDown >= 0 && dtDown < 650) {
          const rp = dtDown / 650;
          const rEase = 1 - Math.pow(1 - rp, 2.5);
          const rSize = drawW * (0.28 + 1.38 * rEase);
          ctx.globalAlpha = visAlpha * 0.58 * (1 - rp);
          if (rippleRingImg) {
            ctx.drawImage(rippleRingImg, cx - rSize * 0.5, cy - rSize * 0.5, rSize, rSize);
          } else {
            ctx.beginPath();
            ctx.arc(cx, cy, rSize * 0.44, 0, Math.PI * 2);
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = Math.max(1.5, 2.2 * this.scale);
            ctx.stroke();
          }
        }
      }

      // Optional osu!droid+ Cursor Motion Blur (interpolated directional echoes)
      if (useMotionBlur && cursorImg && mot.history.length >= 2) {
        const blurSamples = 5;
        const speedPx = Math.hypot(mot.vx * 18, mot.vy * 18);
        if (speedPx > 3 * this.scale) {
          const backX = -mot.vx * 22;
          const backY = -mot.vy * 22;
          for (let b = blurSamples; b >= 1; b--) {
            const frac = b / (blurSamples + 1);
            const bx = cx + backX * frac;
            const by = cy + backY * frac;
            ctx.globalAlpha = visAlpha * (1 - frac) * 0.24;
            ctx.drawImage(cursorImg, bx - drawW * 0.5, by - drawH * 0.5, drawW, drawH);
          }
        }
      }

      const stretchAmt = useSquashStretch && mot.stretch > 0.015 ? mot.stretch : 0;
      const sx = 1 + stretchAmt;
      const sy = Math.max(0.72, 1 - stretchAmt * 0.55);

      if (cursorImg) {
        ctx.globalAlpha = visAlpha;
        if (rotateCursor || stretchAmt > 0) {
          ctx.save();
          ctx.translate(cx, cy);
          if (stretchAmt > 0) {
            ctx.rotate(mot.angle);
            ctx.scale(sx, sy);
            ctx.rotate(-mot.angle);
          }
          if (rotAngle !== 0) ctx.rotate(rotAngle);
          ctx.drawImage(cursorImg, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
          ctx.restore();
        } else {
          ctx.drawImage(cursorImg, cx - drawW * 0.5, cy - drawH * 0.5, drawW, drawH);
        }
        if (cursorMidImg) {
          const logicalM = this.getImageLogicalSize('cursormiddle', cursorMidImg);
          const mw = logicalM.w * mult;
          const mh = logicalM.h * mult;
          ctx.drawImage(cursorMidImg, cx - mw * 0.5, cy - mh * 0.5, mw, mh);
        }
        ctx.globalAlpha = 1;
      } else {
        const ringColor = p.id === 0 ? '#F4A9C4' : pidColor(p.id);
        const r = Math.max(8, drawW * 0.34);
        ctx.save();
        ctx.globalAlpha = visAlpha;
        ctx.translate(cx, cy);
        if (stretchAmt > 0) {
          ctx.rotate(mot.angle);
          ctx.scale(sx, sy);
        }
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fill();
        ctx.lineWidth = Math.max(2, r * 0.24);
        ctx.strokeStyle = ringColor;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, r * 0.28, 0, Math.PI * 2);
        ctx.fillStyle = ringColor;
        ctx.fill();
        ctx.restore();
        ctx.globalAlpha = 1;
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
      if (timeMs - ev.time > 5000) break;
      this.tmpRecent.push({
        time: ev.time,
        offset: ev.offset,
        judgement: ev.judgement,
        aimDx: ev.aimDx,
        aimDy: ev.aimDy,
      });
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

  /**
   * Draws skin score/combo sprites with optional fixed-width digit cells matching
   * SpriteFont (HUDScoreCounter.kt / HUDAccuracyCounter.kt fixed-width monospace alignment).
   */
  private measureScoreSpriteText(
    text: string,
    height: number,
    prefix: 'score' | 'combo',
    fixedDigitCell: boolean,
  ): { ok: boolean; width: number; maxDigitW: number } {
    const len = text.length;
    let maxDigitW = 0;
    if (fixedDigitCell) {
      for (let d = 0; d <= 9; d++) {
        const key = this.skin.images[`${prefix}-${d}`] ? `${prefix}-${d}` : `score-${d}`;
        const dim = this.skin.images[key];
        if (!dim) continue;
        const { w: iw, h: ih } = this.getImageLogicalSize(key, dim);
        const dw = height * (iw / Math.max(1, ih));
        if (dw > maxDigitW) maxDigitW = dw;
      }
    }

    for (let i = 0; i < len; i++) {
      const ch = text[i];
      let key = '';
      if (ch === '.') key = this.skin.images[`${prefix}-dot`] ? `${prefix}-dot` : 'score-dot';
      else if (ch === ',') key = this.skin.images[`${prefix}-comma`] ? `${prefix}-comma` : 'score-comma';
      else if (ch === '%') key = this.skin.images[`${prefix}-percent`] ? `${prefix}-percent` : 'score-percent';
      else if (ch === 'x' || ch === 'X') key = this.skin.images[`${prefix}-x`] ? `${prefix}-x` : 'score-x';
      else if (ch >= '0' && ch <= '9') key = this.skin.images[`${prefix}-${ch}`] ? `${prefix}-${ch}` : `score-${ch}`;
      const im = key ? this.skin.images[key] : undefined;
      if (!im) return { ok: false, width: 0, maxDigitW: 0 };
      this.tmpImgs[i] = im;
      const { w: iw, h: ih } = this.getImageLogicalSize(key, im);
      const naturalW = height * (iw / Math.max(1, ih));
      this.tmpWidths[i] = ch >= '0' && ch <= '9' && maxDigitW > 0 ? maxDigitW : naturalW;
    }

    const rawOverlap =
      prefix === 'combo'
        ? this.skin.config.comboOverlap ?? this.skin.config.scoreOverlap ?? 0
        : this.skin.config.scoreOverlap ?? 0;
    const overlap = rawOverlap * (height / 46);
    let totalW = 0;
    for (let i = 0; i < len; i++) {
      totalW += this.tmpWidths[i] - (i > 0 ? overlap : 0);
    }
    return { ok: true, width: totalW, maxDigitW };
  }

  private drawScoreSpriteText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    height: number,
    align: 'left' | 'right' | 'center',
    prefix: 'score' | 'combo' = 'score',
    fixedDigitCell = false,
  ): { drawn: boolean; left: number; width: number } {
    const measured = this.measureScoreSpriteText(text, height, prefix, fixedDigitCell);
    if (!measured.ok) return { drawn: false, left: x, width: 0 };

    const rawOverlap =
      prefix === 'combo'
        ? this.skin.config.comboOverlap ?? this.skin.config.scoreOverlap ?? 0
        : this.skin.config.scoreOverlap ?? 0;
    const overlap = rawOverlap * (height / 46);
    let curX = align === 'right' ? x - measured.width : align === 'center' ? x - measured.width * 0.5 : x;
    const startLeft = curX;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const cellW = this.tmpWidths[i];
      const im = this.tmpImgs[i]!;
      const { w: iw, h: ih } = this.getImageLogicalSize(
        ch >= '0' && ch <= '9' ? `${prefix}-${ch}` : 'score-dot',
        im,
      );
      const naturalW = height * (iw / Math.max(1, ih));
      const drawX = curX + (cellW - naturalW) * 0.5;
      ctx.drawImage(im, drawX, y, naturalW, height);
      curX += cellW - overlap;
    }
    return { drawn: true, left: startLeft, width: measured.width };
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

  private resolveAnchorPoint(anchor: string, w: number, h: number): { x: number; y: number } {
    const a = (anchor || 'TopLeft').toLowerCase();
    const x = a.includes('right') ? w : a.includes('left') ? 0 : w * 0.5;
    const y = a.includes('bottom') ? h : a.includes('top') ? 0 : h * 0.5;
    return { x, y };
  }

  private originOffset(origin: string, elW: number, elH: number): { ox: number; oy: number } {
    const o = (origin || 'TopLeft').toLowerCase();
    const ox = o.includes('right') ? elW : o.includes('left') ? 0 : elW * 0.5;
    const oy = o.includes('bottom') ? elH : o.includes('top') ? 0 : elH * 0.5;
    return { ox, oy };
  }

  private estimateLivePp(
    lastJudgIdx: number,
    state: ActiveGameplayState,
    settings: RenderSettings,
    useRealReplay: boolean,
  ): number {
    if (!this.map || !this.diff) return 0;
    const totalObjs = Math.max(1, this.map.hitObjects.length);
    const doneObjs = Math.max(0, lastJudgIdx + 1);
    if (doneObjs === 0) return 0;

    // Estimate target full-map PP from beatmap complexity, OD, AR, and speed/mods
    const drainSec = Math.max(
      10,
      ((this.map.hitObjects[totalObjs - 1]?.endTime ?? this.map.metadata.duration) -
        (this.map.hitObjects[0]?.time ?? 0)) /
        1000 /
        this.diff.speedMultiplier,
    );
    const nps = totalObjs / drainSec;
    const estimatedSr = Math.max(
      1.2,
      Math.min(11.5, 1.45 * Math.pow(nps, 0.56) * (0.88 + this.diff.cs * 0.03) * (0.9 + this.diff.od * 0.02)),
    );
    const baseMaxPp = Math.pow(Math.max(0.5, 5 * Math.max(1, estimatedSr / 0.0675) - 4), 2.2) / 10000;
    const modBonus =
      (settings.mods.includes('HD') ? 1.06 : 1) *
      (settings.mods.includes('HR') ? 1.04 : 1) *
      (settings.mods.includes('FL') ? 1.12 : 1);
    const accFactor = Math.pow(Math.max(0.1, state.accuracy), 4.2);
    const missPenalty = Math.pow(0.97, state.countMiss);
    const comboFactor = Math.min(1, Math.pow(Math.max(1, state.maxCombo) / Math.max(1, doneObjs), 0.35));
    const progressFactor = Math.pow(doneObjs / totalObjs, 0.85);

    const replayTargetPp =
      useRealReplay && this.replay && this.replay.scoreId
        ? this.leaderboardScores.find((s) => s.scoreId === this.replay?.scoreId)?.pp
        : undefined;
    if (replayTargetPp && replayTargetPp > 0) {
      return replayTargetPp * progressFactor * (accFactor / Math.max(0.25, Math.pow(state.accuracy, 4.2)));
    }
    return Math.max(0, baseMaxPp * modBonus * accFactor * missPenalty * comboFactor * progressFactor);
  }

  private ensureAimMeterBgCache(sizePx: number): HTMLCanvasElement {
    const sz = Math.max(64, Math.min(360, Math.round(sizePx)));
    if (this.aimMeterBgCache && this.aimMeterBgSize === sz) return this.aimMeterBgCache;
    if (!this.aimMeterBgCache) this.aimMeterBgCache = document.createElement('canvas');
    this.aimMeterBgCache.width = sz;
    this.aimMeterBgCache.height = sz;
    this.aimMeterBgSize = sz;
    const actx = this.aimMeterBgCache.getContext('2d');
    if (actx) {
      actx.imageSmoothingEnabled = true;
      actx.imageSmoothingQuality = 'high';
      const r = sz * 0.5;
      actx.clearRect(0, 0, sz, sz);
      // HUDAimErrorMeter.kt dark background circle
      actx.beginPath();
      actx.arc(r, r, r - 2, 0, Math.PI * 2);
      actx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      actx.fill();
      actx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      actx.lineWidth = Math.max(1.2, sz * 0.016);
      actx.stroke();
      // Subtle horizontal & vertical reticle lines
      actx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      actx.lineWidth = Math.max(1, sz * 0.012);
      actx.beginPath();
      actx.moveTo(4, r);
      actx.lineTo(sz - 4, r);
      actx.moveTo(r, 4);
      actx.lineTo(r, sz - 4);
      actx.stroke();
      // Center dot
      actx.beginPath();
      actx.arc(r, r, Math.max(1.5, sz * 0.025), 0, Math.PI * 2);
      actx.fillStyle = 'rgba(255, 255, 255, 0.7)';
      actx.fill();
    }
    return this.aimMeterBgCache;
  }

  private drawHud(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: ActiveGameplayState,
    lastJudgIdx: number,
    settings: RenderSettings,
    useRealReplay: boolean,
    activeBreak: { start: number; end: number; length: number } | null,
    startIdx: number,
    endIdx: number,
    timeMs: number,
  ): void {
    // Authentic 1280x720 virtual coordinate system (Config.RES_HEIGHT = 720, GameplayHUD.kt)
    const hudScale = Math.min(w / 1280, h / 720);
    const skinLayout =
      this.skin.config.hudLayout && this.skin.config.hudLayout.length > 0
        ? this.skin.config.hudLayout.filter((el) => el.type !== 'back_button')
        : DEFAULT_HUD_LAYOUT;

    // Build active layout list cleanly combining skin.json HUD + enabled client & osu!droid+ HUD settings
    const layout: HudElementLayoutConfig[] = [...skinLayout];
    const hasType = (t: string) => layout.some((el) => el.type === t);

    if (settings.showUrCounter !== false) {
      if (!hasType('ur_counter')) layout.push({ type: 'ur_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -10, y: -32 });
      if (!hasType('avg_offset_counter')) layout.push({ type: 'avg_offset_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -10, y: -59 });
    }
    if (settings.showPpCounter && !hasType('pp_counter')) {
      layout.push({ type: 'pp_counter', anchor: 'TopRight', origin: 'TopRight', scale: 0.72, x: -10, y: 120 });
    }
    if (settings.showHitCounters) {
      if (!hasType('great_counter')) layout.push({ type: 'great_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -12, y: -164 });
      if (!hasType('ok_counter')) layout.push({ type: 'ok_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -12, y: -140 });
      if (!hasType('meh_counter')) layout.push({ type: 'meh_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -12, y: -116 });
      if (!hasType('miss_counter')) layout.push({ type: 'miss_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -12, y: -92 });
    }
    if (settings.showSpeedCounters) {
      if (!hasType('bpm_counter')) layout.push({ type: 'bpm_counter', anchor: 'TopLeft', origin: 'TopLeft', scale: 1, x: 14, y: 78 });
      if (!hasType('notes_per_second_counter')) layout.push({ type: 'notes_per_second_counter', anchor: 'TopLeft', origin: 'TopLeft', scale: 1, x: 14, y: 98 });
      if (!hasType('taps_per_second_counter')) layout.push({ type: 'taps_per_second_counter', anchor: 'TopLeft', origin: 'TopLeft', scale: 1, x: 14, y: 118 });
    }
    if (settings.showColorHitErrorMeter && !hasType('color_hit_error_meter')) {
      layout.push({ type: 'color_hit_error_meter', anchor: 'BottomCenter', origin: 'BottomCenter', scale: 1, x: 0, y: -30 });
    }
    if (settings.showAimErrorMeter && !hasType('aim_error_meter')) {
      layout.push({ type: 'aim_error_meter', anchor: 'BottomLeft', origin: 'BottomLeft', scale: 1, x: 14, y: -88 });
    }
    if (settings.showStrainOverlay && !hasType('strain_graph')) {
      layout.push({
        type: 'strain_graph',
        anchor: 'BottomLeft',
        origin: 'BottomLeft',
        scale: 1,
        x: 14,
        y: settings.showAimErrorMeter ? -224 : -82,
      });
    }
    if (settings.showLinearProgress && !hasType('linear_song_progress')) {
      layout.push({ type: 'linear_song_progress', anchor: 'BottomLeft', origin: 'BottomLeft', scale: 1, x: 0, y: 0 });
    }
    if (settings.showLeaderboard && !hasType('leaderboard')) {
      layout.push({ type: 'leaderboard', anchor: 'TopLeft', origin: 'TopLeft', scale: 1, x: 0, y: 83 });
    }

    const firstObjTime = this.map?.hitObjects[0]?.time ?? 0;
    const lastObjEndTime = this.map?.hitObjects[this.map.hitObjects.length - 1]?.endTime ?? this.map?.metadata.duration ?? 1;

    // Precompute score height & accuracy left/center so pie_song_progress can dock to accuracy
    const scoreCfg = layout.find((e) => e.type === 'score_counter');
    const scoreScale = scoreCfg?.scale ?? 0.96;
    const scoreZero = this.skin.images['score-0'];
    const baseScoreH = scoreZero ? this.getImageLogicalSize('score-0', scoreZero).h : 46;
    const scoreDrawH = baseScoreH * hudScale * scoreScale;
    const scoreAnchor = this.resolveAnchorPoint(scoreCfg?.anchor ?? 'TopRight', w, h);
    const scoreBottomY = scoreAnchor.y + (scoreCfg?.y ?? 0) * hudScale + scoreDrawH;

    let accLeftX = w - 140 * hudScale;
    let accCenterY = scoreBottomY + 24 * hudScale;
    const judgEv = lastJudgIdx >= 0 ? this.judgementEvents[lastJudgIdx] : null;

    for (let idx = 0; idx < layout.length; idx++) {
      const el = layout[idx];
      const anchorPt = this.resolveAnchorPoint(el.anchor, w, h);
      const ex = anchorPt.x + el.x * hudScale;
      const ey = anchorPt.y + el.y * hudScale;
      const elScale = el.scale || 1;

      if (el.type === 'health_bar') {
        // HUDHealthBar.kt: hidden during long breaks
        if (activeBreak && activeBreak.length > 1500) continue;

        const sbBg = this.skin.images['scorebar-bg'];
        const sbCol = this.skin.images['scorebar-colour'];
        const sbKi = this.skin.images['scorebar-ki'];
        const sbDanger = this.skin.images['scorebar-kidanger'];
        const sbDanger2 = this.skin.images['scorebar-kidanger2'];
        const sbMarker = this.skin.images['scorebar-marker'];
        const hpVal = Math.max(0, Math.min(1, this.displayHp));

        if (sbBg && sbCol) {
          const { w: bgW, h: bgH } = this.getImageLogicalSize('scorebar-bg', sbBg);
          const { w: colW, h: colH } = this.getImageLogicalSize('scorebar-colour', sbCol);
          const drawW = bgW * hudScale * elScale;
          const drawH = bgH * hudScale * elScale;
          const { ox, oy } = this.originOffset(el.origin, drawW, drawH);
          const bx = ex - ox;
          const by = ey - oy;

          ctx.drawImage(sbBg, bx, by, drawW, drawH);

          // HUDHealthBar.kt: new style (scorebar-marker) offset (12, 12.48) vs legacy offset (4.8, 16)
          const isNewStyle = Boolean(sbMarker);
          const offX = (isNewStyle ? 12 : 4.8) * hudScale * elScale;
          const offY = (isNewStyle ? 12.48 : 16) * hudScale * elScale;
          const fillTotalW = colW * hudScale * elScale;
          const fillTotalH = Math.max(4, colH * hudScale * elScale);
          const fillW = Math.max(0, fillTotalW * hpVal);

          if (fillW > 1) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(bx + offX, by + offY, fillW, fillTotalH);
            ctx.clip();
            ctx.drawImage(sbCol, bx + offX, by + offY, fillTotalW, fillTotalH);
            ctx.restore();
          }

          // Bulge/explode animation on recent non-miss judgement (HUDHealthBar.kt: bulge 1.4->1.0 over 0.2s)
          let bulgeScale = 1;
          if (state.recentHitOffsets.length > 0 && state.recentHitOffsets[0].judgement !== 0) {
            const since = state.time - state.recentHitOffsets[0].time;
            if (since >= 0 && since < 200) {
              bulgeScale = 1 + 0.4 * (1 - since / 200);
            }
          }

          const tipKey =
            sbMarker
              ? 'scorebar-marker'
              : hpVal < 0.25 && sbDanger2
                ? 'scorebar-kidanger2'
                : hpVal < 0.5 && sbDanger
                  ? 'scorebar-kidanger'
                  : 'scorebar-ki';
          const tipImg = this.skin.images[tipKey] ?? sbKi ?? sbMarker;
          if (tipImg) {
            const { w: tw, h: th } = this.getImageLogicalSize(tipKey, tipImg);
            const dw = tw * hudScale * elScale * bulgeScale;
            const dh = th * hudScale * elScale * bulgeScale;
            const tipX = bx + offX + fillW;
            const tipY = isNewStyle ? by + offY + fillTotalH * 0.5 : by + offY;
            if (isNewStyle) {
              ctx.save();
              ctx.globalCompositeOperation = 'lighter';
              ctx.drawImage(tipImg, tipX - dw * 0.5, tipY - dh * 0.5, dw, dh);
              ctx.restore();
            } else {
              ctx.drawImage(tipImg, tipX - dw * 0.5, tipY - dh * 0.5, dw, dh);
            }
          }
        } else {
          const drawW = 280 * hudScale * elScale;
          const drawH = 8 * hudScale * elScale;
          const { ox, oy } = this.originOffset(el.origin, drawW, drawH);
          const bx = ex - ox + 12 * hudScale;
          const by = ey - oy + 12 * hudScale;
          ctx.fillStyle = 'rgba(255,255,255,0.14)';
          ctx.fillRect(bx, by, drawW, drawH);
          ctx.fillStyle = hpVal > 0.35 ? '#F4A9C4' : '#F28B9E';
          ctx.fillRect(bx, by, drawW * hpVal, drawH);
        }
      } else if (el.type === 'score_counter') {
        const scoreStr = String(Math.max(0, Math.round(this.displayScore))).padStart(8, '0');
        const hPx = baseScoreH * hudScale * elScale;
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        const res = this.drawScoreSpriteText(ctx, scoreStr, ex, ey, hPx, align, 'score', true);
        if (!res.drawn) {
          ctx.textAlign = align;
          ctx.textBaseline = 'top';
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `600 ${Math.round(hPx * 0.9)}px "JetBrains Mono", monospace`;
          ctx.fillText(scoreStr, ex, ey);
        }
      } else if (el.type === 'accuracy_counter') {
        const accStr = `${(Math.max(0, Math.min(1, this.displayAcc)) * 100).toFixed(2)}%`;
        const hPx = baseScoreH * hudScale * elScale;
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        const isDefaultStack = el.anchor === 'TopRight' && el.y >= 0 && el.y <= 15;
        const accY = isDefaultStack ? scoreBottomY + el.y * hudScale : ey;
        const res = this.drawScoreSpriteText(ctx, accStr, ex, accY, hPx, align, 'score', true);
        if (res.drawn) {
          accLeftX = res.left;
          accCenterY = accY + hPx * 0.5;
        } else {
          ctx.textAlign = align;
          ctx.textBaseline = 'top';
          ctx.fillStyle = 'rgba(250,244,247,0.94)';
          ctx.font = `500 ${Math.round(hPx * 0.9)}px "JetBrains Mono", monospace`;
          ctx.fillText(accStr, ex, accY);
          const tw = ctx.measureText(accStr).width;
          accLeftX = align === 'right' ? ex - tw : ex;
          accCenterY = accY + hPx * 0.5;
        }
      } else if (el.type === 'pie_song_progress') {
        // HUDPieSongProgress.kt: 33px ring, 30px pie, 4px dot beside accuracy
        const size = 33 * hudScale * elScale;
        const r = size * 0.5;
        const isDefaultDocked = el.anchor === 'TopRight' && el.x === 0 && el.y === 0;
        const cx = isDefaultDocked ? accLeftX - 18 * hudScale - r : ex - r;
        const cy = isDefaultDocked ? accCenterY : ey;

        let prog = 0;
        let inIntroLead = false;
        if (state.time < firstObjTime && firstObjTime > 0) {
          inIntroLead = true;
          prog = Math.max(0, Math.min(1, 1 - state.time / firstObjTime));
        } else {
          prog = Math.max(0, Math.min(1, (state.time - firstObjTime) / Math.max(1, lastObjEndTime - firstObjTime)));
        }

        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.92, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.92, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = Math.max(1.2, 2.2 * hudScale * elScale);
        ctx.stroke();

        if (prog > 0.005) {
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          const startAng = -Math.PI * 0.5;
          const endAng = inIntroLead
            ? startAng - prog * Math.PI * 2
            : startAng + prog * Math.PI * 2;
          ctx.arc(cx, cy, r * 0.84, startAng, endAng, inIntroLead);
          ctx.closePath();
          ctx.fillStyle = inIntroLead ? 'rgba(199, 255, 47, 0.85)' : 'rgba(255, 255, 255, 0.6)';
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1.5, 2 * hudScale * elScale), 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
      } else if (el.type === 'linear_song_progress') {
        // HUDSongProgress.kt: full-width 7px bottom bar (green rgb(153,204,51) during lead-in, yellow rgb(255,255,150) during song)
        const barH = Math.max(3, 7 * hudScale * elScale);
        const inLead = state.time < firstObjTime && firstObjTime > 0;
        const prog = inLead
          ? Math.max(0, Math.min(1, state.time / Math.max(1, firstObjTime)))
          : Math.max(0, Math.min(1, (state.time - firstObjTime) / Math.max(1, lastObjEndTime - firstObjTime)));
        ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
        ctx.fillRect(0, h - barH, w, barH);
        ctx.fillStyle = inLead ? 'rgb(153, 204, 51)' : 'rgb(255, 255, 150)';
        ctx.fillRect(0, h - barH, w * prog, barH);
      } else if (el.type === 'combo_counter') {
        // HUDComboCounter.kt: scale 1.28 * comboTextScale, 0.3s 1.56->1.0 ghost echo + 0.1s 1.0->1.1->1.0 pop
        const comboStr = `${state.combo}x`;
        const comboZero = this.skin.images['combo-0'] ?? this.skin.images['score-0'];
        const baseComboH = comboZero ? this.getImageLogicalSize(this.skin.images['combo-0'] ? 'combo-0' : 'score-0', comboZero).h : 46;
        const cScale = elScale * (this.skin.config.comboTextScale ?? 1);

        let comboPop = 1;
        let echoPop = 0;
        let echoAlpha = 0;
        if (state.recentHitOffsets.length > 0 && state.combo > 0) {
          const sinceLast = state.time - state.recentHitOffsets[0].time;
          if (sinceLast >= 0 && sinceLast < 300) {
            if (sinceLast < 100) {
              const p = sinceLast / 100;
              comboPop = p < 0.5 ? 1 + 0.1 * (p / 0.5) : 1.1 - 0.1 * ((p - 0.5) / 0.5);
            }
            const ep = sinceLast / 300;
            echoPop = 1.56 - 0.56 * ep;
            echoAlpha = 0.6 * (1 - ep);
          }
        }

        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';

        if (echoAlpha > 0.02) {
          const echoH = baseComboH * hudScale * cScale * echoPop;
          ctx.globalAlpha = echoAlpha;
          const resE = this.drawScoreSpriteText(ctx, comboStr, ex, ey - echoH, echoH, align, 'combo', false);
          if (!resE.drawn) {
            ctx.textAlign = align;
            ctx.textBaseline = 'bottom';
            ctx.fillStyle = '#FFFFFF';
            ctx.font = `700 ${Math.round(echoH)}px "JetBrains Mono", monospace`;
            ctx.fillText(comboStr, ex, ey);
          }
          ctx.globalAlpha = 1;
        }

        const comboH = baseComboH * hudScale * cScale * comboPop;
        const resC = this.drawScoreSpriteText(ctx, comboStr, ex, ey - comboH, comboH, align, 'combo', false);
        if (!resC.drawn) {
          ctx.textAlign = align;
          ctx.textBaseline = 'bottom';
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `700 ${Math.round(comboH)}px "JetBrains Mono", monospace`;
          ctx.fillText(comboStr, ex, ey);
        }
      } else if (el.type === 'hit_error_meter' && settings.showHitErrorBar) {
        this.drawHitErrorBar(ctx, w, h, hudScale * elScale, ex, ey, el.origin, state.recentHitOffsets, state.time);
      } else if (el.type === 'color_hit_error_meter') {
        // HUDColorHitErrorMeter.kt: 20 squares over 0.6 alpha black strip fading by 0.05 per hit
        const maxBars = 20;
        const sq = Math.max(6, Math.round(10 * hudScale * elScale));
        const gap = Math.max(2, Math.round(3 * hudScale * elScale));
        const stripW = maxBars * sq + (maxBars - 1) * gap + gap * 2;
        const stripH = sq + gap * 2;
        const { ox, oy } = this.originOffset(el.origin, stripW, stripH);
        const bx = ex - ox;
        const by = ey - oy;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.fillRect(bx, by, stripW, stripH);

        const count = Math.min(maxBars, state.recentHitOffsets.length);
        for (let b = 0; b < count; b++) {
          const ev = state.recentHitOffsets[b];
          const slot = maxBars - 1 - b;
          const barAlpha = Math.max(0.05, 1 - b * 0.05);
          ctx.globalAlpha = barAlpha;
          ctx.fillStyle =
            ev.judgement === 300
              ? 'rgb(70, 180, 220)'
              : ev.judgement === 100
                ? 'rgb(100, 220, 40)'
                : ev.judgement === 50
                  ? 'rgb(200, 180, 110)'
                  : 'rgb(255, 0, 0)';
          ctx.fillRect(bx + gap + slot * (sq + gap), by + gap, sq, sq);
        }
        ctx.globalAlpha = 1;
      } else if (el.type === 'aim_error_meter') {
        // HUDAimErrorMeter.kt: 125x125 radar plotting cursor-to-object error markers & exponential moving average
        const size = Math.max(68, Math.round(125 * hudScale * elScale));
        const { ox, oy } = this.originOffset(el.origin, size, size);
        const bx = ex - ox;
        const by = ey - oy;
        const cx = bx + size * 0.5;
        const cy = by + size * 0.5;
        const bgCanvas = this.ensureAimMeterBgCache(size);
        ctx.drawImage(bgCanvas, bx, by, size, size);

        const cr = Math.max(12, this.diff?.circleRadius ?? 32);
        const radarScale = (size * 0.44) / cr;
        let emaX = 0;
        let emaY = 0;
        let hasEma = false;

        for (let i = state.recentHitOffsets.length - 1; i >= 0; i--) {
          const ev = state.recentHitOffsets[i];
          const age = 1 - (state.time - ev.time) / 5000;
          if (age <= 0.02) continue;
          const adx = ev.aimDx ?? 0;
          const ady = ev.aimDy ?? 0;
          const rx = Math.max(-size * 0.44, Math.min(size * 0.44, adx * radarScale));
          const ry = Math.max(-size * 0.44, Math.min(size * 0.44, ady * radarScale));
          if (!hasEma) {
            emaX = rx;
            emaY = ry;
            hasEma = true;
          } else {
            emaX = 0.1 * rx + 0.9 * emaX;
            emaY = 0.1 * ry + 0.9 * emaY;
          }
          const normDist = Math.hypot(adx, ady) / cr;
          const col =
            ev.judgement === 0 || normDist >= 0.425
              ? 'rgb(255, 0, 0)'
              : normDist >= 0.2975
                ? 'rgb(200, 180, 110)'
                : normDist >= 0.17
                  ? 'rgb(100, 220, 40)'
                  : 'rgb(70, 180, 220)';
          const mx = cx + rx;
          const my = cy + ry;
          const arm = Math.max(2.2, size * 0.026);
          ctx.globalAlpha = age * 0.9;
          ctx.strokeStyle = col;
          ctx.lineWidth = Math.max(1.2, size * 0.015);
          ctx.beginPath();
          ctx.moveTo(mx - arm, my - arm);
          ctx.lineTo(mx + arm, my + arm);
          ctx.moveTo(mx - arm, my + arm);
          ctx.lineTo(mx + arm, my - arm);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        if (hasEma) {
          const arm = Math.max(3, size * 0.036);
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = Math.max(1.5, size * 0.018);
          ctx.beginPath();
          ctx.moveTo(cx + emaX - arm, cy + emaY);
          ctx.lineTo(cx + emaX + arm, cy + emaY);
          ctx.moveTo(cx + emaX, cy + emaY - arm);
          ctx.lineTo(cx + emaX, cy + emaY + arm);
          ctx.stroke();
        }
      } else if (el.type === 'ur_counter' || el.type === 'avg_offset_counter') {
        if (settings.showUrCounter === false && !this.skin.config.hudLayout?.length) continue;
        const n = judgEv?.hitCount ?? 0;
        const mean = judgEv?.offsetMean ?? 0;
        const variance = n > 1 ? (judgEv?.offsetM2 ?? 0) / n : 0;
        const ur = Math.sqrt(Math.max(0, variance)) * 10;
        const label =
          el.type === 'avg_offset_counter'
            ? `${mean >= 0 ? '+' : ''}${mean.toFixed(1)}ms`
            : `UR ${ur.toFixed(1)}`;
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        ctx.save();
        ctx.fillStyle = 'rgba(250, 244, 247, 0.88)';
        ctx.font = `600 ${Math.max(11, Math.round(18 * hudScale * elScale))}px "JetBrains Mono", monospace`;
        ctx.textAlign = align;
        ctx.textBaseline = el.origin.toLowerCase().includes('bottom') ? 'bottom' : 'middle';
        ctx.fillText(label, ex, ey);
        ctx.restore();
      } else if (el.type === 'pp_counter') {
        const targetPp = this.estimateLivePp(lastJudgIdx, state, settings, useRealReplay);
        this.displayPp += (targetPp - this.displayPp) * 0.22;
        const suffix = settings.circleSizeMode === 'standard' ? 'pp' : 'dpp';
        const ppText = `${Math.round(this.displayPp)}${suffix}`;
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        ctx.save();
        ctx.fillStyle = '#FAF4F7';
        ctx.font = `700 ${Math.max(12, Math.round(24 * hudScale * elScale))}px "JetBrains Mono", monospace`;
        ctx.textAlign = align;
        ctx.textBaseline = 'top';
        ctx.fillText(ppText, ex, ey);
        ctx.restore();
      } else if (
        el.type === 'great_counter' ||
        el.type === 'ok_counter' ||
        el.type === 'meh_counter' ||
        el.type === 'miss_counter'
      ) {
        const meta =
          el.type === 'great_counter'
            ? { label: 'Great', val: state.count300, color: '#46B4DC' }
            : el.type === 'ok_counter'
              ? { label: 'Ok', val: state.count100, color: '#64DC28' }
              : el.type === 'meh_counter'
                ? { label: 'Meh', val: state.count50, color: '#C8B46E' }
                : { label: 'Miss', val: state.countMiss, color: '#FF4D6A' };
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        ctx.save();
        ctx.font = `600 ${Math.max(10, Math.round(14 * hudScale * elScale))}px "JetBrains Mono", monospace`;
        ctx.textAlign = align;
        ctx.textBaseline = el.origin.toLowerCase().includes('bottom') ? 'bottom' : 'top';
        ctx.fillStyle = meta.color;
        ctx.fillText(`${meta.label} ${meta.val}`, ex, ey);
        ctx.restore();
      } else if (el.type === 'bpm_counter' || el.type === 'notes_per_second_counter' || el.type === 'taps_per_second_counter') {
        const effTrackRate = calculateEffectiveTrackRate(
          settings.mods,
          settings.modSettings,
          state.time,
          firstObjTime,
          lastObjEndTime,
        );
        let label = '';
        if (el.type === 'bpm_counter') {
          let beatLen = 60000 / Math.max(40, this.map?.metadata.bpmMain || 120);
          const tps = this.map?.timingPoints;
          if (tps) {
            for (let t = 0; t < tps.length; t++) {
              if (tps[t].time <= state.time && tps[t].uninherited && tps[t].beatLength > 0) {
                beatLen = tps[t].beatLength;
              } else if (tps[t].time > state.time) {
                break;
              }
            }
          }
          const bpm = Math.round((60000 / Math.max(1, beatLen)) * effTrackRate);
          label = `${bpm} BPM`;
        } else if (el.type === 'notes_per_second_counter') {
          const hitObjects = this.map?.hitObjects ?? [];
          const win = 1000 * effTrackRate;
          const minT = state.time - win;
          let count = 0;
          for (let i = startIdx; i < endIdx; i++) {
            const o = hitObjects[i];
            if (o.time >= minT && o.time <= state.time) count++;
          }
          label = `${count.toFixed(0)} NPS`;
        } else {
          label = `${this.tapsPerSec.toFixed(0)} TPS`;
        }
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        ctx.save();
        ctx.fillStyle = 'rgba(250, 244, 247, 0.85)';
        ctx.font = `600 ${Math.max(10, Math.round(14 * hudScale * elScale))}px "JetBrains Mono", monospace`;
        ctx.textAlign = align;
        ctx.textBaseline = 'top';
        ctx.fillText(label, ex, ey);
        ctx.restore();
      } else if (el.type === 'leaderboard') {
        // HUDLeaderboard.kt: cached opponent ordering + formatted scores (zero per-frame sort/toLocaleString churn)
        const rowW = Math.round(212 * hudScale * elScale);
        const rowH = Math.round(26 * hudScale * elScale);
        const gap = Math.round(4 * hudScale * elScale);
        const playerName = useRealReplay && this.replay ? this.replay.playerName : 'Autoplay';
        const liveScoreId = this.replay?.scoreId ?? '';

        const lbKey = `${this.leaderboardScores.length}:${liveScoreId}`;
        if (this.leaderboardCacheKey !== lbKey) {
          this.leaderboardCacheKey = lbKey;
          const opp: Array<{ scoreId: string; name: string; score: number; combo: number; scoreLabel: string }> = [];
          for (let s = 0; s < this.leaderboardScores.length; s++) {
            const sc = this.leaderboardScores[s];
            if (liveScoreId && sc.scoreId === liveScoreId) continue;
            opp.push({
              scoreId: sc.scoreId,
              name: sc.username,
              score: sc.score,
              combo: sc.combo,
              scoreLabel: sc.score.toLocaleString('en-US'),
            });
          }
          opp.sort((a, b) => b.score - a.score);
          this.leaderboardSortedOpponents = opp;
        }

        const selfScore = Math.round(state.score);
        const opp = this.leaderboardSortedOpponents;
        let selfIdx = 0;
        while (selfIdx < opp.length && opp[selfIdx].score >= selfScore) selfIdx++;
        const selfRank = selfIdx + 1;
        if (this.prevSelfRank > 0 && selfRank < this.prevSelfRank) {
          this.rankClimbAnimStartMs = timeMs;
        }
        this.prevSelfRank = selfRank;
        const climbProg = (timeMs - this.rankClimbAnimStartMs) / 750;
        const climbFlash = climbProg >= 0 && climbProg < 1 ? 1 - climbProg : 0;

        const totalEntries = opp.length + 1;
        const maxShow = Math.min(5, totalEntries);
        const selfLabel = selfScore.toLocaleString('en-US');

        ctx.save();
        const fontPx = Math.max(9, Math.round(11 * hudScale * elScale));
        ctx.font = `600 ${fontPx}px "JetBrains Mono", monospace`;
        ctx.textBaseline = 'middle';
        for (let i = 0; i < maxShow; i++) {
          let rank: number;
          let name: string;
          let scoreLabel: string;
          let isSelf: boolean;
          if (selfIdx >= maxShow && i === maxShow - 1) {
            rank = selfRank;
            name = playerName;
            scoreLabel = selfLabel;
            isSelf = true;
          } else if (i === selfIdx) {
            rank = selfRank;
            name = playerName;
            scoreLabel = selfLabel;
            isSelf = true;
          } else {
            const oIdx = i < selfIdx ? i : i - 1;
            const o = opp[oIdx];
            rank = i + 1;
            name = o.name;
            scoreLabel = o.scoreLabel;
            isSelf = false;
          }

          const ry = ey + i * (rowH + gap);
          if (isSelf && climbFlash > 0.02) {
            ctx.fillStyle = `rgba(61, 219, 150, ${(0.24 + 0.34 * climbFlash).toFixed(3)})`;
          } else {
            ctx.fillStyle = isSelf ? 'rgba(244, 169, 196, 0.24)' : 'rgba(10, 8, 12, 0.58)';
          }
          ctx.fillRect(ex, ry, rowW, rowH);
          ctx.fillStyle =
            isSelf && climbFlash > 0.02
              ? '#3DDB96'
              : isSelf
                ? '#F4A9C4'
                : 'rgba(255,255,255,0.22)';
          ctx.fillRect(ex, ry, 2.5 * hudScale, rowH);

          ctx.textAlign = 'left';
          ctx.fillStyle = isSelf ? '#FAF4F7' : '#C8B8C1';
          this.drawTruncatedText(ctx, `#${rank} ${name}`, ex + 7 * hudScale, ry + rowH * 0.5, rowW * 0.56);
          ctx.textAlign = 'right';
          ctx.fillStyle = isSelf && climbFlash > 0.02 ? '#3DDB96' : isSelf ? '#F4A9C4' : '#FAF4F7';
          ctx.fillText(scoreLabel, ex + rowW - 6 * hudScale, ry + rowH * 0.5);
        }
        ctx.restore();
      } else if (el.type === 'strain_graph') {
        // HUDStrainGraph.kt: pre-baked inactive/active canvases blitted cleanly with zero per-frame clipping/gradients
        const pts = this.map?.strainPoints;
        if (!pts || pts.length < 2) continue;
        const graphW = Math.round(146 * hudScale * elScale);
        const graphH = Math.round(52 * hudScale * elScale);
        const { ox, oy } = this.originOffset(el.origin, graphW, graphH);
        const gx = ex - ox;
        const gy = ey - oy;
        const prog = Math.max(
          0,
          Math.min(1, (state.time - firstObjTime) / Math.max(1, lastObjEndTime - firstObjTime)),
        );

        const sKey = `${graphW}x${graphH}:${pts.length}:${this.map?.metadata.md5 ?? ''}`;
        if (this.strainGraphCacheKey !== sKey || !this.strainGraphInactiveCache || !this.strainGraphActiveCache) {
          this.strainGraphCacheKey = sKey;
          const makeGraphCanvas = (active: boolean) => {
            const c = document.createElement('canvas');
            c.width = graphW;
            c.height = graphH;
            const gctx = c.getContext('2d');
            if (!gctx) return c;
            this.traceRoundedRect(gctx, 0, 0, graphW, graphH, 6 * hudScale);
            if (!active) {
              gctx.fillStyle = 'rgba(18, 14, 20, 0.72)';
              gctx.fill();
              gctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
              gctx.lineWidth = 1;
              gctx.stroke();
            }
            gctx.save();
            this.traceRoundedRect(gctx, 0, 0, graphW, graphH, 6 * hudScale);
            gctx.clip();
            gctx.beginPath();
            gctx.moveTo(0, graphH);
            for (let s = 0; s < pts.length; s++) {
              const sx = (s / (pts.length - 1)) * graphW;
              const sy = graphH - Math.max(0.05, Math.min(1, pts[s])) * (graphH * 0.86);
              gctx.lineTo(sx, sy);
            }
            gctx.lineTo(graphW, graphH);
            gctx.closePath();
            if (active) {
              const grad = gctx.createLinearGradient(0, 0, 0, graphH);
              grad.addColorStop(0, 'rgba(244, 169, 196, 0.88)');
              grad.addColorStop(1, 'rgba(228, 94, 235, 0.35)');
              gctx.fillStyle = grad;
            } else {
              gctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
            }
            gctx.fill();
            gctx.restore();
            return c;
          };
          this.strainGraphInactiveCache = makeGraphCanvas(false);
          this.strainGraphActiveCache = makeGraphCanvas(true);
        }

        ctx.drawImage(this.strainGraphInactiveCache, gx, gy);
        const progW = Math.round(graphW * prog);
        if (progW >= 1) {
          ctx.drawImage(this.strainGraphActiveCache, 0, 0, progW, graphH, gx, gy, progW, graphH);
        }
      }
    }

    // Authentic GameScene.java ModIcon intro (enters at RES_W - 130 - i*25, y=130, 68x66, holds ~2s then scales 1.5x & fades)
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
        AT: 'selection-mod-autoplay',
        PR: 'selection-mod-precise',
        SD: 'selection-mod-suddendeath',
        PF: 'selection-mod-perfect',
        RX: 'selection-mod-relax',
        AP: 'selection-mod-relax2',
        SC: 'selection-mod-smallcircle',
        RE: 'selection-mod-reallyeasy',
        DA: 'selection-mod-difficultyadjust',
        CS: 'selection-mod-customspeed',
        MR: 'selection-mod-mirror',
        V2: 'selection-mod-scorev2',
        FR: 'selection-mod-freezeframe',
        RN: 'selection-mod-random',
        MU: 'selection-mod-muted',
        WU: 'selection-mod-windup',
        WD: 'selection-mod-winddown',
        SY: 'selection-mod-synesthesia',
        TC: 'selection-mod-traceable',
        AD: 'selection-mod-approachdifferent',
      };
      const elapsedFromFirst = state.time - firstObjTime;
      for (let i = 0; i < settings.mods.length; i++) {
        const modKey = settings.mods[i];
        const imgKey = modAssetMap[modKey] ?? '';
        const modImg = imgKey ? this.skin.images[imgKey] : undefined;
        const holdEnd = Math.max(400, 2000 - i * 250);
        if (elapsedFromFirst > holdEnd + 500) continue;

        let mScale = 1;
        let mAlpha = 1;
        if (state.time >= 0 && state.time < 250) {
          mScale = 1.2 - 0.2 * (state.time / 250);
        } else if (elapsedFromFirst > holdEnd) {
          const p = Math.max(0, Math.min(1, (elapsedFromFirst - holdEnd) / 500));
          mScale = 1 + 0.5 * p;
          mAlpha = 1 - p;
        }
        if (mAlpha <= 0.01) continue;

        const mw = 68 * hudScale * mScale;
        const mh = 66 * hudScale * mScale;
        const mx = w - (130 + i * 25) * hudScale;
        const my = 130 * hudScale;
        ctx.globalAlpha = mAlpha;
        if (modImg) {
          ctx.drawImage(modImg, mx - mw * 0.5, my - mh * 0.5, mw, mh);
        } else {
          const bw = 48 * hudScale * mScale;
          const bh = 28 * hudScale * mScale;
          this.traceRoundedRect(ctx, mx - bw * 0.5, my - bh * 0.5, bw, bh, 6 * hudScale);
          ctx.fillStyle = 'rgba(18, 14, 22, 0.85)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(244, 169, 196, 0.75)';
          ctx.lineWidth = Math.max(1, 1.5 * hudScale);
          ctx.stroke();
          ctx.fillStyle = '#FAF4F7';
          ctx.font = `700 ${Math.max(9, Math.round(12 * hudScale * mScale))}px "JetBrains Mono", monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(modKey, mx, my);
        }
      }
      ctx.globalAlpha = 1;
    }

    // Authentic GameScene.java:1276,1912 play-unranked badge at TopCenter y=80 (fades 1.5s after first object)
    const hasUnranked = settings.mods.includes('AT') || settings.mods.includes('RX') || settings.mods.includes('AP') || !useRealReplay;
    const unrankedImg = this.skin.images['play-unranked'];
    if (hasUnranked && unrankedImg) {
      const fadeStart = firstObjTime + 1500;
      if (state.time <= fadeStart + 500) {
        let uScale = 1;
        let uAlpha = 1;
        if (state.time > fadeStart) {
          const p = Math.max(0, Math.min(1, (state.time - fadeStart) / 500));
          uScale = 1 + 0.5 * p;
          uAlpha = 1 - p;
        }
        if (uAlpha > 0.01) {
          const { w: uw, h: uh } = this.getImageLogicalSize('play-unranked', unrankedImg);
          const dw = uw * hudScale * uScale;
          const dh = uh * hudScale * uScale;
          ctx.globalAlpha = uAlpha;
          ctx.drawImage(unrankedImg, (w - dw) * 0.5, 80 * hudScale - dh * 0.5, dw, dh);
          ctx.globalAlpha = 1;
        }
      }
    }

    // Authentic GameScene.java:1362 scrolling replay marquee (y=140 at 720p, alpha=0.7, 40s cycle)
    if (this.map && useRealReplay && this.replay) {
      const marqueeText = `Watching ${this.replay.playerName} play ${this.map.metadata.artist} - ${this.map.metadata.title} [${this.map.metadata.version}]`;
      const cycle = 40_000;
      const fontSize = Math.max(11, Math.round(20 * hudScale));
      ctx.save();
      ctx.font = `600 ${fontSize}px "Onest", "Exo 2", sans-serif`;
      const tw = ctx.measureText(marqueeText).width;
      const mp = ((state.time % cycle) + cycle) % cycle / cycle;
      const marqueeX = w - mp * (w + tw);
      ctx.globalAlpha = 0.7;
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(marqueeText, marqueeX, 140 * hudScale);
      ctx.restore();
    }
  }

  private traceRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, rad);
    } else {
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
  }

  private drawTruncatedText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    maxW: number,
  ): void {
    if (maxW <= 8) return;
    if (ctx.measureText(text).width <= maxW) {
      ctx.fillText(text, x, y);
      return;
    }
    const ellipsis = '…';
    const ellipsisW = ctx.measureText(ellipsis).width;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxW) lo = mid;
      else hi = mid - 1;
    }
    ctx.fillText(text.slice(0, Math.max(1, lo)) + ellipsis, x, y);
  }

  private formatMmSs(ms: number): string {
    const sec = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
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
    const easeOut = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
    const fadeIn = easeOut(prog / 0.18);
    const fadeOut = prog > 0.84 ? Math.max(0, (1 - prog) / 0.16) : 1;
    const alpha = Math.min(fadeIn, fadeOut);
    const enterT = easeOut(prog / 0.26);
    const scale = 0.965 + 0.035 * enterT;
    const slideY = (1 - enterT) * 16;

    ctx.save();
    ctx.globalAlpha = alpha;

    // Subtle atmospheric radial spotlight
    const bgGlow = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.65);
    bgGlow.addColorStop(0, 'rgba(244, 169, 196, 0.11)');
    bgGlow.addColorStop(0.5, 'rgba(0, 0, 0, 0.45)');
    bgGlow.addColorStop(1, 'rgba(0, 0, 0, 0.82)');
    ctx.fillStyle = bgGlow;
    ctx.fillRect(0, 0, w, h);

    const cardW = Math.min(w * 0.84, 820);
    const cardH = Math.min(h * 0.64, 372);
    const cardR = Math.max(12, Math.round(cardH * 0.05));
    const cardX = (w - cardW) * 0.5;
    const cardY = (h - cardH) * 0.5 + slideY;

    ctx.save();
    ctx.translate(w * 0.5, cardY + cardH * 0.5);
    ctx.scale(scale, scale);
    ctx.translate(-w * 0.5, -(cardY + cardH * 0.5));

    // Zero-blur layered drop shadow (avoids expensive CPU shadowBlur on Oracle Free Tier VMs)
    const drawSoftShadow = (x: number, y: number, sw: number, sh: number, r: number, yOff: number) => {
      for (let s = 3; s >= 1; s--) {
        const padS = s * 6;
        this.traceRoundedRect(ctx, x - padS, y - padS * 0.4 + yOff, sw + padS * 2, sh + padS * 1.4, r + padS * 0.5);
        ctx.fillStyle = s === 3 ? 'rgba(0, 0, 0, 0.14)' : s === 2 ? 'rgba(0, 0, 0, 0.20)' : 'rgba(0, 0, 0, 0.28)';
        ctx.fill();
      }
    };

    drawSoftShadow(cardX, cardY, cardW, cardH, cardR, 12);
    this.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, cardR);
    ctx.fillStyle = 'rgba(9, 7, 10, 0.90)';
    ctx.fill();

    // Clipped internal card layers (artwork wash + diagonal sheen + top accent line)
    ctx.save();
    this.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, cardR);
    ctx.clip();

    if (this.bgImage && this.bgImage.naturalWidth > 0) {
      const iw = this.bgImage.naturalWidth;
      const ih = this.bgImage.naturalHeight;
      const ratio = Math.max(cardW / iw, cardH / ih) * 1.05;
      const dw = iw * ratio;
      const dh = ih * ratio;
      ctx.save();
      ctx.globalAlpha = alpha * 0.16;
      ctx.drawImage(this.bgImage, cardX + (cardW - dw) * 0.5, cardY + (cardH - dh) * 0.5, dw, dh);
      ctx.restore();

      const mask = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
      mask.addColorStop(0, 'rgba(9, 7, 10, 0.76)');
      mask.addColorStop(0.55, 'rgba(9, 7, 10, 0.88)');
      mask.addColorStop(1, 'rgba(6, 5, 8, 0.96)');
      ctx.fillStyle = mask;
      ctx.fillRect(cardX, cardY, cardW, cardH);
    }

    // Diagonal light sweep across card
    const sweepPos = -0.35 + prog * 1.7;
    const sweepGrad = ctx.createLinearGradient(
      cardX + cardW * (sweepPos - 0.18),
      cardY,
      cardX + cardW * (sweepPos + 0.18),
      cardY + cardH,
    );
    sweepGrad.addColorStop(0, 'rgba(244, 169, 196, 0)');
    sweepGrad.addColorStop(0.5, 'rgba(244, 169, 196, 0.065)');
    sweepGrad.addColorStop(1, 'rgba(244, 169, 196, 0)');
    ctx.fillStyle = sweepGrad;
    ctx.fillRect(cardX, cardY, cardW, cardH);

    // Animated pink top progress bar
    const barGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY);
    barGrad.addColorStop(0, '#F4A9C4');
    barGrad.addColorStop(0.6, '#F9C1D5');
    barGrad.addColorStop(1, 'rgba(244, 169, 196, 0.4)');
    ctx.fillStyle = 'rgba(244, 169, 196, 0.12)';
    ctx.fillRect(cardX, cardY, cardW, 3);
    ctx.fillStyle = barGrad;
    ctx.fillRect(cardX, cardY, cardW * Math.min(1, prog / 0.88), 3);
    ctx.restore();

    // Gradient hairline border
    const borderGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    borderGrad.addColorStop(0, 'rgba(244, 169, 196, 0.52)');
    borderGrad.addColorStop(0.5, 'rgba(244, 169, 196, 0.18)');
    borderGrad.addColorStop(1, 'rgba(255, 255, 255, 0.10)');
    this.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, cardR);
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const pad = Math.round(cardW * 0.048);
    const thumbSize = Math.min(cardH - pad * 2, Math.round(cardW * 0.31));
    const thumbR = Math.max(8, Math.round(thumbSize * 0.065));
    const thumbX = cardX + pad;
    const thumbY = cardY + (cardH - thumbSize) * 0.5;

    // Beatmap thumbnail (soft layered shadow, zero shadowBlur)
    drawSoftShadow(thumbX, thumbY, thumbSize, thumbSize, thumbR, 6);
    this.traceRoundedRect(ctx, thumbX, thumbY, thumbSize, thumbSize, thumbR);
    ctx.fillStyle = '#120D12';
    ctx.fill();

    ctx.save();
    this.traceRoundedRect(ctx, thumbX, thumbY, thumbSize, thumbSize, thumbR);
    ctx.clip();
    if (this.bgImage && this.bgImage.naturalWidth > 0) {
      const iw = this.bgImage.naturalWidth;
      const ih = this.bgImage.naturalHeight;
      const kenBurns = 1.07 - 0.07 * Math.min(1, prog / 0.85);
      const ratio = Math.max(thumbSize / iw, thumbSize / ih) * kenBurns;
      const dw = iw * ratio;
      const dh = ih * ratio;
      ctx.drawImage(this.bgImage, thumbX + (thumbSize - dw) * 0.5, thumbY + (thumbSize - dh) * 0.5, dw, dh);
    } else {
      const cx = thumbX + thumbSize * 0.5;
      const cy = thumbY + thumbSize * 0.5;
      const discGrad = ctx.createRadialGradient(cx, cy, thumbSize * 0.06, cx, cy, thumbSize * 0.45);
      discGrad.addColorStop(0, 'rgba(244, 169, 196, 0.25)');
      discGrad.addColorStop(1, 'rgba(20, 14, 18, 0.95)');
      ctx.fillStyle = discGrad;
      ctx.fillRect(thumbX, thumbY, thumbSize, thumbSize);
      ctx.strokeStyle = 'rgba(244, 169, 196, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, thumbSize * 0.28, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, thumbSize * 0.11, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    this.traceRoundedRect(ctx, thumbX, thumbY, thumbSize, thumbSize, thumbR);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const textX = thumbX + thumbSize + Math.round(pad * 0.78);
    const availW = cardX + cardW - pad - textX;
    const kickerPx = Math.max(11, Math.round(cardH * 0.038));
    const titlePx = Math.max(19, Math.round(cardH * 0.082));
    const subPx = Math.max(12, Math.round(cardH * 0.046));
    const statLblPx = Math.max(9, Math.round(cardH * 0.029));
    const statValPx = Math.max(12, Math.round(cardH * 0.046));

    const tArtist = easeOut((prog - 0.03) / 0.22);
    const tTitle = easeOut((prog - 0.06) / 0.24);
    const tStats = easeOut((prog - 0.10) / 0.24);
    const tFoot = easeOut((prog - 0.14) / 0.24);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    // Artist kicker
    ctx.save();
    ctx.globalAlpha = alpha * tArtist;
    const artistY = cardY + pad + (1 - tArtist) * 8;
    ctx.fillStyle = '#F4A9C4';
    ctx.font = `700 ${kickerPx}px "Exo 2", "Onest", sans-serif`;
    this.drawTruncatedText(ctx, this.map.metadata.artist.toUpperCase(), textX, artistY, availW);
    ctx.restore();

    // Title
    ctx.save();
    ctx.globalAlpha = alpha * tTitle;
    const titleY = cardY + pad + kickerPx + 7 + (1 - tTitle) * 10;
    ctx.fillStyle = '#FAF4F7';
    ctx.font = `800 ${titlePx}px "Exo 2", "Onest", sans-serif`;
    this.drawTruncatedText(ctx, this.map.metadata.title, textX, titleY, availW);

    // Difficulty & Mapper
    ctx.fillStyle = '#C9B7C1';
    ctx.font = `500 ${subPx}px "Onest", "Exo 2", sans-serif`;
    this.drawTruncatedText(
      ctx,
      `[${this.map.metadata.version}]  ·  Mapped by ${this.map.metadata.creator}`,
      textX,
      titleY + titlePx + 7,
      availW,
    );
    ctx.restore();

    // Telemetry strip (AR / CS / OD / HP / BPM / LENGTH)
    ctx.save();
    ctx.globalAlpha = alpha * tStats;
    const statsY = cardY + pad + kickerPx + titlePx + subPx + 34 + (1 - tStats) * 8;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(textX, statsY - 12, availW, 1);

    const bpm = Math.round(this.map.metadata.bpmMain * this.diff.speedMultiplier);
    const statItems = [
      { l: 'AR', v: this.diff.ar.toFixed(1), accent: false },
      { l: 'CS', v: this.diff.cs.toFixed(1), accent: false },
      { l: 'OD', v: this.diff.od.toFixed(1), accent: false },
      { l: 'HP', v: this.diff.hp.toFixed(1), accent: false },
      { l: 'BPM', v: String(bpm), accent: true },
      { l: 'LEN', v: this.formatMmSs(this.map.metadata.duration / this.diff.speedMultiplier), accent: false },
    ];
    const colStep = availW / statItems.length;
    for (let i = 0; i < statItems.length; i++) {
      const sx = textX + i * colStep;
      const item = statItems[i];
      ctx.fillStyle = '#9A8590';
      ctx.font = `600 ${statLblPx}px "JetBrains Mono", monospace`;
      ctx.fillText(item.l, sx, statsY);
      ctx.fillStyle = item.accent ? '#F4A9C4' : '#FAF4F7';
      ctx.font = `700 ${statValPx}px "JetBrains Mono", monospace`;
      ctx.fillText(item.v, sx, statsY + statLblPx + 4);
    }
    ctx.restore();

    // Player & Mods footer
    ctx.save();
    ctx.globalAlpha = alpha * tFoot;
    const avatarSz = Math.max(32, Math.round(cardH * 0.125));
    const footerY = cardY + cardH - pad - avatarSz + (1 - tFoot) * 8;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(textX, footerY - 13, availW, 1);

    let playerTextX = textX;
    if (this.playerAvatarImg && this.playerAvatarImg.naturalWidth > 0) {
      ctx.save();
      this.traceRoundedRect(ctx, textX, footerY, avatarSz, avatarSz, avatarSz * 0.24);
      ctx.clip();
      ctx.drawImage(this.playerAvatarImg, textX, footerY, avatarSz, avatarSz);
      ctx.restore();
      this.traceRoundedRect(ctx, textX, footerY, avatarSz, avatarSz, avatarSz * 0.24);
      ctx.strokeStyle = 'rgba(244, 169, 196, 0.55)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
      playerTextX += avatarSz + 12;
    }

    const playerLabel = useRealReplay && this.replay ? this.replay.playerName : 'Autoplay';
    ctx.fillStyle = '#9A8590';
    ctx.font = `600 ${statLblPx}px "JetBrains Mono", monospace`;
    ctx.fillText('PLAYED BY', playerTextX, footerY + 1);

    const modsText = settings.mods.length > 0 ? `+${settings.mods.join('')}` : 'NoMod';
    const csModeLabel = settings.circleSizeMode === 'droid' ? 'osu!droid CS' : 'osu!std CS';

    ctx.font = `600 ${statLblPx + 1}px "JetBrains Mono", monospace`;
    const metaRight = `${modsText} · ${csModeLabel}`;
    const metaRightW = ctx.measureText(metaRight).width;

    ctx.fillStyle = '#FAF4F7';
    ctx.font = `700 ${subPx + 2}px "Exo 2", "Onest", sans-serif`;
    this.drawTruncatedText(ctx, playerLabel, playerTextX, footerY + statLblPx + 4, Math.max(60, cardX + cardW - pad - playerTextX - metaRightW - 14));

    ctx.textAlign = 'right';
    ctx.fillStyle = settings.mods.length > 0 ? '#F4A9C4' : '#B6A3AD';
    ctx.font = `600 ${statLblPx + 1}px "JetBrains Mono", monospace`;
    ctx.fillText(metaRight, cardX + cardW - pad, footerY + avatarSz * 0.5 - statLblPx * 0.5);
    ctx.restore();

    ctx.restore();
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
    const easeOut = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
    const fadeIn = easeOut(prog / 0.14);
    const fadeOut = prog > 0.9 ? Math.max(0, (1 - prog) / 0.1) : 1;
    const alpha = Math.min(fadeIn, fadeOut);
    const enterT = easeOut(prog / 0.22);
    const cardScale = 0.965 + 0.035 * enterT;
    const slideY = (1 - enterT) * 14;

    const rStats = useRealReplay && this.replay ? this.replay.stats : null;
    const hasReplayHits = Boolean(rStats && (rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss) > 0);
    const finalScore = rStats && rStats.score > 0 ? rStats.score : state.score;
    const finalCombo = rStats && rStats.maxCombo > 0 ? rStats.maxCombo : state.maxCombo;
    const finalC300 = hasReplayHits && rStats ? rStats.count300 : state.count300;
    const finalC100 = hasReplayHits && rStats ? rStats.count100 : state.count100;
    const finalC50 = hasReplayHits && rStats ? rStats.count50 : state.count50;
    const finalMiss = hasReplayHits && rStats ? rStats.countMiss : state.countMiss;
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

    const smallGrade = this.computeGradeKey(outroState, settings.mods);
    const fullGradeKey = smallGrade.replace('-small', '');
    const gradeLetter = fullGradeKey.replace('ranking-', '').toUpperCase();
    const gradeGlowColor =
      gradeLetter.startsWith('X') || gradeLetter.startsWith('S')
        ? '#F4A9C4'
        : gradeLetter === 'A'
          ? '#9EE2BD'
          : gradeLetter === 'B'
            ? '#8FD3E8'
            : '#F2D69B';

    // Animated telemetry count-up during initial 38% of outro
    const countT = easeOut(prog / 0.36);
    const dispScore = Math.round(finalScore * countT);
    const dispAcc = finalAcc * countT;
    const dispCombo = Math.round(finalCombo * countT);
    const disp300 = Math.round(finalC300 * countT);
    const disp100 = Math.round(finalC100 * countT);
    const disp50 = Math.round(finalC50 * countT);
    const dispMiss = Math.round(finalMiss * countT);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
    ctx.fillRect(0, 0, w, h);

    const cardW = Math.min(w * 0.88, 860);
    const cardH = Math.min(h * 0.74, 448);
    const cardR = Math.max(14, Math.round(cardH * 0.045));
    const cardX = (w - cardW) * 0.5;
    const cardY = (h - cardH) * 0.5 + slideY;

    ctx.save();
    ctx.translate(w * 0.5, cardY + cardH * 0.5);
    ctx.scale(cardScale, cardScale);
    ctx.translate(-w * 0.5, -(cardY + cardH * 0.5));

    // Zero-blur layered card shadow (fast on software renderers)
    for (let s = 3; s >= 1; s--) {
      const padS = s * 6;
      this.traceRoundedRect(ctx, cardX - padS, cardY - padS * 0.4 + 14, cardW + padS * 2, cardH + padS * 1.4, cardR + padS * 0.5);
      ctx.fillStyle = s === 3 ? 'rgba(0, 0, 0, 0.14)' : s === 2 ? 'rgba(0, 0, 0, 0.22)' : 'rgba(0, 0, 0, 0.30)';
      ctx.fill();
    }
    this.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, cardR);
    ctx.fillStyle = 'rgba(9, 7, 10, 0.93)';
    ctx.fill();

    // Clipped internal washes & radial rank ambient aura
    ctx.save();
    this.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, cardR);
    ctx.clip();

    if (this.bgImage && this.bgImage.naturalWidth > 0) {
      const iw = this.bgImage.naturalWidth;
      const ih = this.bgImage.naturalHeight;
      const ratio = Math.max(cardW / iw, cardH / ih);
      const dw = iw * ratio;
      const dh = ih * ratio;
      ctx.save();
      ctx.globalAlpha = alpha * 0.14;
      ctx.drawImage(this.bgImage, cardX + (cardW - dw) * 0.5, cardY + (cardH - dh) * 0.5, dw, dh);
      ctx.restore();
      const mask = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
      mask.addColorStop(0, 'rgba(9, 7, 10, 0.94)');
      mask.addColorStop(1, 'rgba(7, 5, 8, 0.86)');
      ctx.fillStyle = mask;
      ctx.fillRect(cardX, cardY, cardW, cardH);
    }

    const gradeAreaW = cardW * 0.34;
    const gradeCenterX = cardX + cardW - Math.round(cardW * 0.045) - gradeAreaW * 0.5;
    const gradeCenterY = cardY + cardH * 0.56;
    const aura = ctx.createRadialGradient(
      gradeCenterX,
      gradeCenterY,
      0,
      gradeCenterX,
      gradeCenterY,
      gradeAreaW * 0.85,
    );
    aura.addColorStop(0, hexToRgba(gradeGlowColor, 0.22));
    aura.addColorStop(0.55, hexToRgba(gradeGlowColor, 0.05));
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = aura;
    ctx.fillRect(cardX, cardY, cardW, cardH);

    // Top accent rule
    ctx.fillStyle = gradeGlowColor;
    ctx.fillRect(cardX, cardY, cardW, 3);
    ctx.restore();

    // Gradient hairline border
    const borderGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    borderGrad.addColorStop(0, hexToRgba(gradeGlowColor, 0.45));
    borderGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.12)');
    borderGrad.addColorStop(1, hexToRgba(gradeGlowColor, 0.25));
    this.traceRoundedRect(ctx, cardX, cardY, cardW, cardH, cardR);
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const pad = Math.round(cardW * 0.045);
    const headerPx = Math.max(15, Math.round(cardH * 0.056));
    const subPx = Math.max(11, Math.round(cardH * 0.036));
    const miniThumb = Math.round(headerPx + subPx + 10);

    let headX = cardX + pad;
    if (this.bgImage && this.bgImage.naturalWidth > 0) {
      ctx.save();
      this.traceRoundedRect(ctx, headX, cardY + pad, miniThumb, miniThumb, 8);
      ctx.clip();
      const iw = this.bgImage.naturalWidth;
      const ih = this.bgImage.naturalHeight;
      const ratio = Math.max(miniThumb / iw, miniThumb / ih);
      const dw = iw * ratio;
      const dh = ih * ratio;
      ctx.drawImage(this.bgImage, headX + (miniThumb - dw) * 0.5, cardY + pad + (miniThumb - dh) * 0.5, dw, dh);
      ctx.restore();
      this.traceRoundedRect(ctx, headX, cardY + pad, miniThumb, miniThumb, 8);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = 1;
      ctx.stroke();
      headX += miniThumb + 14;
    }

    const headAvailW = cardX + cardW - pad - headX;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FAF4F7';
    ctx.font = `800 ${headerPx}px "Exo 2", "Onest", sans-serif`;
    this.drawTruncatedText(
      ctx,
      `${this.map.metadata.artist} — ${this.map.metadata.title}`,
      headX,
      cardY + pad,
      headAvailW,
    );

    const playerName = useRealReplay && this.replay ? this.replay.playerName : 'Autoplay';
    const modsText = settings.mods.length ? ` · +${settings.mods.join('')}` : '';
    const fcTag = finalMiss === 0 ? ' · FULL COMBO' : '';
    ctx.fillStyle = '#B6A3AD';
    ctx.font = `500 ${subPx}px "Onest", "Exo 2", sans-serif`;
    this.drawTruncatedText(
      ctx,
      `[${this.map.metadata.version}]  ·  Played by ${playerName}${modsText}${fcTag}`,
      headX,
      cardY + pad + headerPx + 5,
      headAvailW,
    );

    const dividerY = cardY + pad + miniThumb + 16;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(cardX + pad, dividerY, cardW - pad * 2, 1);

    // Right column: Rank grade showcase with subtle concentric ring & elastic settle
    const gradeImg = this.skin.images[fullGradeKey] ?? this.skin.images[smallGrade];
    const ringRadius = Math.min(cardH * 0.25, gradeAreaW * 0.42);
    const ringExpand = easeOut(prog / 0.35);
    ctx.save();
    ctx.strokeStyle = hexToRgba(gradeGlowColor, 0.22 * ringExpand);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(gradeCenterX, gradeCenterY, ringRadius * (0.85 + 0.15 * ringExpand), 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = hexToRgba(gradeGlowColor, 0.1);
    ctx.beginPath();
    ctx.arc(gradeCenterX, gradeCenterY, ringRadius * 1.18 * (0.9 + 0.1 * ringExpand), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const stampT = Math.min(1, prog / 0.28);
    const popScale =
      stampT < 0.72
        ? 1.42 - 0.46 * easeOut(stampT / 0.72)
        : 0.96 + 0.04 * easeOut((stampT - 0.72) / 0.28);

    if (gradeImg) {
      const gKey = this.skin.images[fullGradeKey] ? fullGradeKey : smallGrade;
      const { w: gw, h: gh } = this.getImageLogicalSize(gKey, gradeImg);
      const drawH = Math.min(cardH * 0.44, 196) * popScale;
      const drawW = drawH * (gw / Math.max(1, gh));
      ctx.drawImage(gradeImg, gradeCenterX - drawW * 0.5, gradeCenterY - drawH * 0.5, drawW, drawH);
    } else {
      ctx.fillStyle = gradeGlowColor;
      ctx.font = `800 ${Math.round(cardH * 0.34 * popScale)}px "Exo 2", "Onest", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(gradeLetter, gradeCenterX, gradeCenterY);
    }

    // Left column: Score, Primary Telemetry, Hit Distribution Bar & Counts
    const leftX = cardX + pad;
    const leftW = cardW - pad * 2 - gradeAreaW - 18;
    const scoreY = dividerY + 20;
    const scoreH = Math.round(cardH * 0.115);
    const scoreStr = String(dispScore).padStart(8, '0');
    const scoreRes = this.drawScoreSpriteText(ctx, scoreStr, leftX, scoreY, scoreH, 'left', 'score', true);
    if (!scoreRes.drawn) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FAF4F7';
      ctx.font = `700 ${Math.round(cardH * 0.11)}px "JetBrains Mono", monospace`;
      ctx.fillText(scoreStr, leftX, scoreY);
    }

    const rowY = scoreY + scoreH + 20;
    const valPx = Math.max(14, Math.round(cardH * 0.064));
    const lblPx = Math.max(10, Math.round(cardH * 0.031));
    const cols = [
      { label: 'ACCURACY', value: `${(dispAcc * 100).toFixed(2)}%`, color: '#F4A9C4' },
      { label: 'MAX COMBO', value: `${dispCombo}x`, color: '#FAF4F7' },
      ...(finalUr > 0 ? [{ label: 'UNSTABLE RATE', value: (finalUr * countT).toFixed(1), color: '#8FD3E8' }] : []),
    ];
    const colGap = Math.round(leftW / Math.max(3, cols.length));
    cols.forEach((c, idx) => {
      const cx = leftX + idx * colGap;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#9A8590';
      ctx.font = `600 ${lblPx}px "JetBrains Mono", monospace`;
      ctx.fillText(c.label, cx, rowY);
      ctx.fillStyle = c.color;
      ctx.font = `700 ${valPx}px "JetBrains Mono", monospace`;
      ctx.fillText(c.value, cx, rowY + lblPx + 5);
    });

    // Hit distribution bar
    const barY = rowY + lblPx + valPx + 22;
    const barH = 4;
    const totalHits = Math.max(1, finalC300 + finalC100 + finalC50 + finalMiss);
    const barSegments = [
      { count: finalC300, color: '#8FD3E8' },
      { count: finalC100, color: '#9EE2BD' },
      { count: finalC50, color: '#F2D69B' },
      { count: finalMiss, color: '#F28B9E' },
    ];
    ctx.save();
    this.traceRoundedRect(ctx, leftX, barY, leftW, barH, 2);
    ctx.clip();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(leftX, barY, leftW, barH);
    let segX = leftX;
    for (const seg of barSegments) {
      if (seg.count <= 0) continue;
      const segW = leftW * (seg.count / totalHits) * countT;
      ctx.fillStyle = seg.color;
      ctx.fillRect(segX, barY, segW, barH);
      segX += segW;
    }
    ctx.restore();

    const hitsY = barY + barH + 16;
    const hits = [
      { label: '300', value: disp300, color: '#8FD3E8' },
      { label: '100', value: disp100, color: '#9EE2BD' },
      { label: '50', value: disp50, color: '#F2D69B' },
      { label: 'MISS', value: dispMiss, color: '#F28B9E' },
    ];
    const hitStep = Math.round(leftW / 4);
    hits.forEach((item, idx) => {
      const hx = leftX + idx * hitStep;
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
    ctx.restore();
  }

  private drawKeyOverlay(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: ActiveGameplayState,
  ): void {
    const hudScale = Math.min(w / 1280, h / 720);
    const box = Math.max(26, Math.round(44 * hudScale));
    const gap = Math.max(4, Math.round(6 * hudScale));
    const pad = Math.round(14 * hudScale);
    const x = w - pad - box;
    const yBase = h * 0.5 - box - gap * 0.5;

    const drawKey = (label: string, y: number, active: boolean, count: number) => {
      const kScale = active ? 0.88 : 1.0;
      const cx = x + box * 0.5;
      const cy = y + box * 0.5;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(kScale, kScale);
      ctx.fillStyle = active ? 'rgba(244,169,196,0.92)' : 'rgba(10,8,10,0.78)';
      ctx.strokeStyle = active ? '#F4A9C4' : 'rgba(244,169,196,0.22)';
      ctx.lineWidth = 1.2;
      ctx.fillRect(-box * 0.5, -box * 0.5, box, box);
      ctx.strokeRect(-box * 0.5, -box * 0.5, box, box);

      ctx.fillStyle = active ? '#14090E' : '#FAF4F7';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${Math.max(10, Math.round(box * 0.34))}px "JetBrains Mono", monospace`;
      ctx.fillText(count > 0 ? String(count) : label, 0, 0);
      ctx.restore();
    };

    drawKey('K1', yBase, state.k1Pressed, state.k1Count);
    drawKey('K2', yBase + box + gap, state.k2Pressed, state.k2Count);
  }

  private drawHitErrorBar(
    ctx: CanvasRenderingContext2D,
    _w: number,
    _h: number,
    meterScale: number,
    anchorX: number,
    anchorY: number,
    origin: string,
    recent: Array<{ time: number; offset: number; judgement: 300 | 100 | 50 | 0 }>,
    timeMs: number,
  ): void {
    // Exact HUDBarHitErrorMeter.kt dimensions at 720p: 400x24 total, BAR_HEIGHT=10, INDICATOR_WIDTH=4
    const totalW = 400 * meterScale;
    const totalH = 24 * meterScale;
    const { ox, oy } = this.originOffset(origin, totalW, totalH);
    const left = anchorX - ox;
    const top = anchorY - oy;
    const centerX = left + totalW * 0.5;
    const centerY = top + totalH * 0.5;

    const barH = Math.max(4, 10 * meterScale);
    const barY = centerY - barH * 0.5;
    const indW = Math.max(2, 4 * meterScale);
    const maxWindow = this.diff?.hitWindow50 ?? 140;

    // 50 (meh), 100 (ok), 300 (great) bands at exact alpha 0.6
    ctx.fillStyle = 'rgba(200, 180, 110, 0.6)';
    ctx.fillRect(left, barY, totalW, barH);

    const w100 = ((this.diff?.hitWindow100 ?? 90) / maxWindow) * totalW;
    ctx.fillStyle = 'rgba(100, 220, 40, 0.6)';
    ctx.fillRect(centerX - w100 * 0.5, barY, w100, barH);

    const w300 = ((this.diff?.hitWindow300 ?? 45) / maxWindow) * totalW;
    ctx.fillStyle = 'rgba(70, 180, 220, 0.6)';
    ctx.fillRect(centerX - w300 * 0.5, barY, w300, barH);

    // Center tick
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(centerX - indW * 0.5, top, indW, totalH);

    let weightedSum = 0;
    let weightTotal = 0;
    for (let i = 0; i < recent.length; i++) {
      const ev = recent[i];
      if (ev.judgement === 0) continue;
      const age = 1 - (timeMs - ev.time) / 3333;
      if (age <= 0.02) continue;
      const frac = Math.max(-1, Math.min(1, ev.offset / maxWindow));
      const tx = centerX + frac * (totalW * 0.5);
      weightedSum += frac * age;
      weightTotal += age;
      ctx.globalAlpha = age * 0.85;
      ctx.fillStyle =
        ev.judgement === 300
          ? 'rgb(70, 180, 220)'
          : ev.judgement === 100
            ? 'rgb(100, 220, 40)'
            : 'rgb(200, 180, 110)';
      ctx.fillRect(tx - indW * 0.5, top, indW, totalH);
    }
    ctx.globalAlpha = 1;

    // Average error triangle marker above meter
    if (weightTotal > 0.1) {
      const avgFrac = weightedSum / weightTotal;
      const ax = centerX + avgFrac * (totalW * 0.5);
      const triSize = 6 * meterScale;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(ax, top);
      ctx.lineTo(ax - triSize, top - triSize * 1.1);
      ctx.lineTo(ax + triSize, top - triSize * 1.1);
      ctx.closePath();
      ctx.fill();
    }
  }
}

function pidColor(pid: number): string {
  return pid === 1 ? '#8FD3E8' : pid === 2 ? '#F2D69B' : '#B8B5F5';
}

