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
import { MOD_ICON_MAP, getBundledModIconImage } from './modIcons';
import { getBundledClientImage } from './clientAssets';
import { DanserBattleEngine } from './battleEngine';
import { isTosuFullHudPreset, resolveHudPreset } from './hudPresets';
import { drawTosuFullScreenHud, type KeyTrailSegment } from './tosuHudRenderers';
import { drawOrdPresetHud } from './ordHudRenderers';
import { drawDroidRenderPresetHud } from './droidRenderHud';
import { drawLeaderboardAvatar } from './leaderboardAnim';
import {
  getIntroDurationMs,
  getOutroDurationMs,
  resolveIntroStyle,
  resolveOutroStyle,
} from './introOutroPresets';
import {
  renderStyledIntro,
  renderStyledOutro,
  type OutroComputedStats,
} from './introOutroRenderers';
import {
  getThumbnailDurationMs,
  resolveThumbnailStyle,
} from './playThumbnailPresets';
import {
  exportPlayThumbnailPngDataUrl,
  renderPlayThumbnail,
  type PlayThumbnailStats,
} from './playThumbnailRenderers';
import type {
  ActiveGameplayState,
  ApproachDifferentStyle,
  AutoPlayStyle,
  BattlePlayerEntry,
  BattleSettings,
  BeatmapData,
  HitObject,
  HudElementLayoutConfig,
  ModKey,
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
  hasVel: boolean;
  stretch: number;
  angle: number;
  hasAngle: boolean;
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
  flipped: boolean;
  shade: number;
}

interface SliderCacheEntry {
  canvas: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  byteSize: number;
  color: string;
  radius: number;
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
  thumbnailMs: number;
  introStartMs: number;
  introMs: number;
  gameplayStartMs: number;
  mapDurationMs: number;
  outroMs: number;
  minTimeMs: number;
  maxTimeMs: number;
  totalMs: number;
}

export function getMapFirstObjectTimeMs(map: BeatmapData | null): number {
  if (!map || map.hitObjects.length === 0) return 0;
  let minT = map.hitObjects[0].time;
  for (let i = 1; i < map.hitObjects.length; i++) {
    if (map.hitObjects[i].time < minT) minT = map.hitObjects[i].time;
  }
  return Math.max(0, minT);
}

export function getMapSkipTargetMs(map: BeatmapData | null): number {
  const firstTime = getMapFirstObjectTimeMs(map);
  if (firstTime <= 4500) return 0;
  return Math.max(0, Math.round(firstTime - 2500));
}

/** Enforces that manual mods apply only in Autoplay; loaded replays always use their own mods. */
export function resolveEffectiveRenderSettings(
  settings: RenderSettings,
  replay: ReplayData | null,
): RenderSettings {
  const useRealReplay =
    settings.useReplay && replay !== null && Array.isArray(replay.frames) && replay.frames.length > 0;
  if (!useRealReplay) return settings;
  return {
    ...settings,
    mods: Array.isArray(replay.mods) ? replay.mods : [],
    modSettings: replay.modSettings ? { ...replay.modSettings } : {},
  };
}

export function getRenderTimeline(
  map: BeatmapData | null,
  settings: Pick<
    RenderSettings,
    | 'includeThumbnail'
    | 'thumbnailDurationMs'
    | 'includeIntro'
    | 'includeOutro'
    | 'skipIntro'
    | 'introStyle'
    | 'outroStyle'
  >,
): RenderTimeline {
  const introStyle = resolveIntroStyle(settings);
  const outroStyle = resolveOutroStyle(settings);
  const thumbnailMs = getThumbnailDurationMs(settings);
  const introMs = settings.includeIntro ? getIntroDurationMs(introStyle) : 0;
  const gameplayStartMs = settings.skipIntro !== false ? getMapSkipTargetMs(map) : 0;
  // Exact danser-go player.go end timing: end shortly after the last hit object finishes
  let lastObjEnd = 0;
  if (map && map.hitObjects.length > 0) {
    for (let i = 0; i < map.hitObjects.length; i++) {
      const e = map.hitObjects[i].endTime;
      if (e > lastObjEnd) lastObjEnd = e;
    }
  } else if (map) {
    lastObjEnd = map.metadata.duration;
  }
  const tailMs = settings.includeOutro ? 1250 : 950;
  const mapDurationMs = map ? Math.max(gameplayStartMs + 1000, lastObjEnd + tailMs) : 0;
  const outroMs = settings.includeOutro ? getOutroDurationMs(outroStyle) : 0;
  const introStartMs = gameplayStartMs - introMs;
  const minTimeMs = introStartMs - thumbnailMs;
  const maxTimeMs = mapDurationMs + outroMs;
  return {
    thumbnailMs,
    introStartMs,
    introMs,
    gameplayStartMs,
    mapDurationMs,
    outroMs,
    minTimeMs,
    maxTimeMs,
    totalMs: Math.max(0, maxTimeMs - minTimeMs),
  };
}

const HEX_RGBA_CACHE = new Map<string, string>();

function hexToRgba(hex: string, alpha: number): string {
  const key = `${hex}|${alpha}`;
  const cached = HEX_RGBA_CACHE.get(key);
  if (cached !== undefined) return cached;
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.length >= 6
        ? clean.slice(0, 6)
        : clean;
  const hexAlpha =
    clean.length === 8 ? Math.max(0, Math.min(1, parseInt(clean.slice(6, 8), 16) / 255)) : 1;
  const effAlpha = Math.max(0, Math.min(1, alpha * (Number.isFinite(hexAlpha) ? hexAlpha : 1)));
  const num = parseInt(full, 16);
  const out = !Number.isFinite(num)
    ? `rgba(244,169,196,${effAlpha})`
    : `rgba(${(num >> 16) & 255},${(num >> 8) & 255},${num & 255},${effAlpha})`;
  if (HEX_RGBA_CACHE.size < 512) HEX_RGBA_CACHE.set(key, out);
  return out;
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
  private battleEngine = new DanserBattleEngine();
  private battlePlayers: BattlePlayerEntry[] = [];
  private battleConfigSig = '';

  // Offscreen caches
  private bgCache: HTMLCanvasElement | null = null;
  private bgCacheW = 0;
  private bgCacheH = 0;
  private bgCacheDim = -1;
  private bgCacheBlur = false;
  private bgCacheImg: HTMLImageElement | null = null;
  private bgPalette: string[] = ['#F4A9C4', '#8FD3E8', '#B8B5F5', '#F2D69B'];
  private bgPaletteRgb: Uint8Array = new Uint8Array(0);
  private bgPaletteImg: HTMLImageElement | null = null;
  private triangleSpriteCache = new Map<string, HTMLCanvasElement>();
  private triangleCacheKey = '';
  private kiaiParticleVx = new Float32Array(2 * 80);
  private kiaiParticleVy = new Float32Array(2 * 80);
  private kiaiParticleAx = new Float32Array(2 * 80);
  private kiaiParticleRot = new Float32Array(2 * 80);
  private kiaiStarCache: HTMLCanvasElement | null = null;
  private bloomCanvas: HTMLCanvasElement | null = null;
  private bloomAccumCanvas: HTMLCanvasElement | null = null;
  private flMaskCache: HTMLCanvasElement | null = null;
  private flMaskRadius = 0;
  private stageBlendCanvas: HTMLCanvasElement | null = null;
  private hudLayoutCache: HudElementLayoutConfig[] | null = null;
  private hudLayoutCacheKey = '';
  private tintedImageCache = new WeakMap<ImageBitmap | HTMLImageElement, Map<string, HTMLCanvasElement>>();
  private triangleSeeds: TriangleSeed[] = [];
  private trianglePosX = new Float32Array(200);
  private trianglePosY = new Float32Array(200);
  private triangleLastTimeMs = -1;
  private triangleVelocity = 0;
  private triangleRespawnCounter = 1;
  private longTrailFallbackCanvas: HTMLCanvasElement | null = null;

  private sliderCache = new Map<number, SliderCacheEntry>();
  private sliderCacheBytes = 0;
  private lastCacheScale = 0;
  private lastCacheRadius = 0;
  private lastCacheHR = false;
  private lastCacheTraceable = false;
  private lastSkinId = '';
  private lastSkinImageCount = -1;
  private lastSkinConfigSig = '';
  private maxSliderCacheEntries = 280;
  private maxSliderCacheBytes = 48 * 1024 * 1024; // 48 MB RAM cap for 1 GB VMs

  private circleSpriteCache = new Map<string, HTMLCanvasElement>();
  private sliderEndSpriteCache = new Map<string, HTMLCanvasElement>();
  private approachSpriteCache = new Map<string, { canvas: HTMLCanvasElement; ratioW: number; ratioH: number }>();
  private lightingSpriteCache = new Map<string, HTMLCanvasElement>();
  private spinnerGlowCache: { img: ImageBitmap | HTMLImageElement; size: number; canvas: HTMLCanvasElement } | null = null;
  private spinnerMiddleCache = new Map<string, HTMLCanvasElement>();
  private strainGraphInactiveCache: HTMLCanvasElement | null = null;
  private strainGraphActiveCache: HTMLCanvasElement | null = null;
  private strainGraphCacheKey = '';
  private leaderboardSortedOpponents: Array<{ scoreId: string; name: string; score: number; combo: number; scoreLabel: string; avatarUrl?: string }> = [];
  private leaderboardCacheKey = '';
  private sliderBallFrames: Array<{ key: string; img: ImageBitmap | HTMLImageElement }> = [];
  private sliderFollowFrames: Array<{ key: string; img: ImageBitmap | HTMLImageElement }> = [];
  private sliderScratchCanvas: HTMLCanvasElement | null = null;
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
  private lastRenderTimeMs = Number.NaN;
  private skipButtonRect: { x: number; y: number; w: number; h: number; targetMs: number } | null = null;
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
  private displayFcPp = 0;
  private displaySongProg = 0;
  private displayLinearProg = 0;
  private displayUr = 0;
  private displayAvgOffset = 0;
  private displayBpm = 120;
  private displaySr = 0;
  private displayNps = 0;
  private displayTps = 0;
  private displayErrorAvgFrac = 0;
  private hasErrorAvgInit = false;
  private displayPpPulse = 0;
  private prevRoundedPp = 0;
  private prevCount300 = 0;
  private prevCount100 = 0;
  private prevCount50 = 0;
  private prevCountMiss = 0;
  private prevComboVal = 0;
  private hitPulse300 = 0;
  private hitPulse100 = 0;
  private hitPulse50 = 0;
  private hitPulseMiss = 0;
  private comboPulse = 0;
  private comboBreakPulse = 0;
  private k1PressAnim = 0;
  private k2PressAnim = 0;
  private k1CountPulse = 0;
  private k2CountPulse = 0;
  private prevK1CountVal = 0;
  private prevK2CountVal = 0;
  private k1Segments: KeyTrailSegment[] = [];
  private k2Segments: KeyTrailSegment[] = [];
  private prevK1SegDown = false;
  private prevK2SegDown = false;
  private prevGradeRaw = '';
  private rankPopAnim = 0;
  private displayRankR = 255;
  private displayRankG = 251;
  private displayRankB = 139;
  private simplisticFcPillAnim = 0;
  private lastHudPresetSeen = '';
  private hudEnterAnim = 1;
  private hudEnterLastWallMs = 0;
  private odometerReels = new Map<string, { vals: number[]; initialized: boolean }>();
  private tmpOdoDigits: number[] = [];
  private odoFrameDt = 16;
  private odoDidSeek = false;
  private lastHudTopRightY = 120;
  private lastHudBottomRightY = 640;
  private parallaxX = 0;
  private parallaxY = 0;
  private flX = OSU_WIDTH * 0.5;
  private flY = OSU_HEIGHT * 0.5;
  private flCurScale = 1;
  private flDimAlpha = 0;
  private firstAdjustableObjIndex = 0;
  private pointerMotionMap = new Map<number, PointerMotionState>();
  private cursorBlurCanvas: HTMLCanvasElement | null = null;
  private cursorBlurCtx: CanvasRenderingContext2D | null = null;
  private danserBlurWeights16: number[] | null = null;
  private prevSelfRank = -1;
  private rankClimbAnimStartMs = -1e9;
  private leaderboardAnimMap = new Map<
    string,
    {
      y: number;
      alpha: number;
      r: number;
      g: number;
      b: number;
      a: number;
      rank: number;
      rankDelta: number;
      deltaStartMs: number;
      climbStartMs: number;
      dropStartMs: number;
      initialized: boolean;
    }
  >();
  private leaderboardAnimContextKey = '';
  private leaderboardScratchVisible: Array<{
    key: string;
    rank: number;
    name: string;
    scoreLabel: string;
    comboLabel: string;
    avatarUrl?: string;
    isSelf: boolean;
    isOwnScore: boolean;
    y: number;
    alpha: number;
    r: number;
    g: number;
    b: number;
    a: number;
    flash: number;
    climbFlash: number;
    dropFlash: number;
    rankDelta: number;
    deltaAlpha: number;
    scale: number;
  }> = [];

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
    this.initKiaiParticleSeeds();
  }

  private initKiaiParticleSeeds(): void {
    // Precompute deterministic GameScene.java:3777-3873 particle velocities/rotations into flat typed arrays
    for (let side = 0; side < 2; side++) {
      const sign = side === 0 ? 1 : -1;
      for (let i = 0; i < 80; i++) {
        const idx = side * 80 + i;
        const h1 = Math.abs(Math.sin((i + 1) * 12.9898 + side * 78.233) * 43758.5453) % 1;
        const h2 = Math.abs(Math.sin((i + 1) * 39.3468 + side * 11.135) * 24634.6345) % 1;
        const h3 = Math.abs(Math.sin((i + 1) * 93.9898 + side * 67.345) * 19283.4712) % 1;
        this.kiaiParticleVx[idx] = sign * (150 + h1 * 280);
        this.kiaiParticleVy[idx] = -(480 + h2 * 40);
        this.kiaiParticleAx[idx] = sign * 10;
        this.kiaiParticleRot[idx] = h3 * Math.PI * 2;
      }
    }
  }

  private initTriangleSeeds(): void {
    const out: TriangleSeed[] = [];
    let s = 133791;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 200; i++) {
      // Exact DanserTriangleBackground.java: MIN_SIZE=60, MAX_SIZE=200, flipped 50%, shade=0..0.2
      const norm = rand();
      const depth = 0.2 + norm * 0.8;
      out.push({
        xFrac: rand(),
        yOffset: rand(),
        size: 60 + norm * 140,
        speed: 0.2 + (1 - norm * 0.8) * 1.4,
        colorIdx: Math.floor(rand() * 10000),
        alpha: 1,
        depth,
        flipped: rand() >= 0.5,
        shade: rand() * 0.2,
      });
    }
    // Exact danser-go depth ordering: -size (larger triangles behind smaller ones)
    out.sort((a, b) => b.size - a.size);
    this.triangleSeeds = out;
    for (let i = 0; i < out.length; i++) {
      this.trianglePosX[i] = out[i].xFrac;
      this.trianglePosY[i] = out[i].yOffset;
    }
    this.triangleLastTimeMs = -1;
    this.triangleVelocity = 0;
    this.triangleRespawnCounter = 1;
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
    this.leaderboardAnimMap.clear();
    this.leaderboardAnimContextKey = '';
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
    const frames: Array<{ key: string; img: ImageBitmap | HTMLImageElement }> = [];
    for (let i = 0; i < 64; i++) {
      const key = `sliderb${i}`;
      const img = this.skin.images[key];
      if (img) frames.push({ key, img });
      else if (i > 9) break;
    }
    if (frames.length === 0 && this.skin.images['sliderb']) {
      frames.push({ key: 'sliderb', img: this.skin.images['sliderb'] });
    }
    this.sliderBallFrames = frames;

    const followFrames: Array<{ key: string; img: ImageBitmap | HTMLImageElement }> = [];
    for (let i = 0; i < 64; i++) {
      const dashKey = `sliderfollowcircle-${i}`;
      const plainKey = `sliderfollowcircle${i}`;
      if (this.skin.images[dashKey]) followFrames.push({ key: dashKey, img: this.skin.images[dashKey] });
      else if (this.skin.images[plainKey]) followFrames.push({ key: plainKey, img: this.skin.images[plainKey] });
      else if (i > 9) break;
    }
    if (followFrames.length === 0 && this.skin.images['sliderfollowcircle']) {
      followFrames.push({ key: 'sliderfollowcircle', img: this.skin.images['sliderfollowcircle'] });
    }
    this.sliderFollowFrames = followFrames;
  }

  private computeSkinConfigSig(skin: SkinAssets): string {
    const c = skin.config;
    return [
      c.comboColors?.join(',') ?? '',
      c.forceOverrideComboColor === undefined ? '' : c.forceOverrideComboColor ? 1 : 0,
      c.sliderFollowComboColor === undefined ? '' : c.sliderFollowComboColor ? 1 : 0,
      c.sliderBorderColor ?? '',
      c.sliderBorderWidth ?? '',
      c.sliderTrackOverride ?? '',
      c.sliderBodyColor ?? '',
      c.sliderBodyBaseAlpha ?? '',
      c.sliderBodyWidth ?? '',
      c.sliderHintEnable ? 1 : 0,
      c.sliderHintAlpha ?? '',
      c.sliderHintWidth ?? '',
      c.sliderHintShowMinLength ?? '',
      c.sliderHintColor ?? '',
      c.sliderBallFlip === undefined ? '' : c.sliderBallFlip ? 1 : 0,
      c.sliderBallTint ? 1 : 0,
      c.sliderBallColor ?? '',
      c.animationFramerate ?? '',
      c.hitCircleOverlap ?? '',
      c.limitComboTextLength ? 1 : 0,
    ].join('|');
  }

  public setSkin(skin: SkinAssets): void {
    this.skin = skin;
    this.refreshSliderBallFrames();
    const cfgSig = this.computeSkinConfigSig(skin);
    if (
      this.lastSkinId !== skin.id ||
      this.lastSkinImageCount !== skin.loadedImageCount ||
      this.lastSkinConfigSig !== cfgSig
    ) {
      this.clearSliderCache();
      this.circleSpriteCache.clear();
      this.sliderEndSpriteCache.clear();
      this.approachSpriteCache.clear();
      this.lightingSpriteCache.clear();
      this.spinnerGlowCache = null;
      this.spinnerMiddleCache.clear();
      this.tintedImageCache = new WeakMap();
      this.hudLayoutCache = null;
      this.hudLayoutCacheKey = '';
      this.lastSkinId = skin.id;
      this.lastSkinImageCount = skin.loadedImageCount;
      this.lastSkinConfigSig = cfgSig;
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

  private getSkinRefUnit(): number {
    const hc = this.skin.images['hitcircle'];
    if (hc) {
      const { w } = this.getImageLogicalSize('hitcircle', hc);
      // Support untagged HD skins (e.g. 256px hitcircle without @2x filename) while ignoring 1x1 blank overrides
      if ((this.skin.imageScales?.['hitcircle'] ?? 1) === 1 && w >= 200) {
        return w;
      }
    }
    return 128;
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
    this.leaderboardAnimMap.clear();
    this.leaderboardAnimContextKey = '';
    this.resetEphemeral();
    if (this.map) {
      this.recomputeModState(settings);
    }
  }

  public setBattlePlayers(players: BattlePlayerEntry[], battle: BattleSettings | undefined, settings: RenderSettings): void {
    const eff = resolveEffectiveRenderSettings(settings, this.replay);
    this.battlePlayers = players;
    this.battleConfigSig = '';
    if (this.map && this.diff && battle?.enabled) {
      this.battleEngine.configure(this.map, this.diff, players, battle, eff.mods.includes('HR'));
      this.battleConfigSig = this.computeBattleSignature(battle, eff.mods.includes('HR'));
    }
  }

  private computeBattleSignature(battle: BattleSettings, hardRock: boolean): string {
    const ids = this.battlePlayers.map((p) => `${p.id}:${p.status}:${p.mods.join(',')}`).join('|');
    return `${battle.enabled ? 1 : 0}|${battle.mode}|${battle.sortBy}|${battle.liveSort ? 1 : 0}|${battle.graceEndTimeSec}|${battle.minPlayers}|${battle.bubbleMinimumCombo}|${battle.revivePlayersAtEnd ? 1 : 0}|${battle.addDanser ? 1 : 0}|${hardRock ? 1 : 0}|${ids}`;
  }

  private computeModSignature(settings: RenderSettings): string {
    const eff = resolveEffectiveRenderSettings(settings, this.replay);
    const ms = eff.modSettings;
    const msKey = ms
      ? `${ms.customSpeed ?? ''},${ms.daCS ?? ''},${ms.daAR ?? ''},${ms.daOD ?? ''},${ms.daHP ?? ''},${ms.mirrorMode ?? ''},${ms.hdOnlyFadeApproach ? 1 : 0},${ms.showFirstApproachCircle === false ? 0 : 1},${ms.flFollowDelay ?? ''},${ms.flSizeMultiplier ?? ''},${ms.flComboBasedSize === false ? 0 : 1},${ms.adScale ?? ''},${ms.adStyle ?? ''},${ms.wuInitialRate ?? ''},${ms.wuFinalRate ?? ''},${ms.wdInitialRate ?? ''},${ms.wdFinalRate ?? ''},${ms.mutedInverse ? 1 : 0},${ms.mutedComboCount ?? ''},${ms.mutedAffectsHitSounds ? 1 : 0},${ms.randomSeed ?? ''},${ms.randomAngleSharpness ?? ''},${ms.brSpinSpeed ?? ''},${ms.brDirection ?? ''}`
      : '';
    return `${eff.mods.join(',')}|${eff.circleSizeMode ?? 'droid'}|${eff.useReplay && this.replay ? 1 : 0}|${msKey}`;
  }

  public recomputeModState(settings: RenderSettings): void {
    if (!this.map) return;
    const eff = resolveEffectiveRenderSettings(settings, this.replay);
    const mods = eff.mods;
    const modSettings = eff.modSettings;
    const csMode = eff.circleSizeMode ?? 'droid';
    this.lastModSignature = this.computeModSignature(eff);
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
    this.clearSliderCache();
    this.autoTrail.length = 0;
    this.pointerMotionMap.clear();
    const firstNonSpinner = this.map.hitObjects.findIndex((o) => o.type !== 'spinner');
    this.firstAdjustableObjIndex = firstNonSpinner >= 0 ? firstNonSpinner : 0;

    const hr = mods.includes('HR');
    const built = buildReplayTimelineStats(
      this.map,
      this.replay,
      eff.useReplay,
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
    const useRealReplay = eff.useReplay && this.replay !== null && this.replay.frames.length > 0;
    if (useRealReplay && this.replay) {
      for (let i = 0; i < this.map.hitObjects.length; i++) {
        const obj = this.map.hitObjects[i];
        if (obj.type === 'spinner') {
          this.spinnerTrackCache.set(
            obj.index,
            precomputeSpinnerSamples(this.replay, obj.time, obj.endTime, hr, this.map),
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
    const hasSD = mods.includes('SD');
    const hasPF = mods.includes('PF');
    let sdFailed = false;
    const hitObjs = this.map.hitObjects;
    const hpDiff = Math.max(0, this.diff.hp);
    const drainScale = (0.008 + hpDiff * 0.004) / 1000;

    this.judgementEvents = built.events.map((ev, idx) => {
      const prevTime = idx > 0 ? built.events[idx - 1].time : (hitObjs[0]?.time ?? 0);
      const gapMs = Math.max(0, ev.time - prevTime);
      // Skip passive drain across long breaks (>= 3.5s) matching BreakAnimator
      if (!sdFailed && gapMs < 3500) {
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
        if (!sdFailed) hp = Math.min(1, hp + 0.055);
      } else if (ev.judgement === 100) {
        c100++;
        comboHas100 = true;
        if (hasPF) {
          sdFailed = true;
          hp = 0;
        } else if (!sdFailed) {
          hp = Math.min(1, hp + 0.022);
        }
      } else if (ev.judgement === 50) {
        c50++;
        comboHas50OrMiss = true;
        if (hasPF) {
          sdFailed = true;
          hp = 0;
        } else if (!sdFailed) {
          hp = Math.max(0.04, hp - (0.02 + hpDiff * 0.004));
        }
      } else {
        cMiss++;
        comboHas50OrMiss = true;
        if (hasSD || hasPF) {
          sdFailed = true;
          hp = 0;
        } else if (!sdFailed) {
          hp = Math.max(0.02, hp - (0.075 + hpDiff * 0.008));
        }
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
    this.lastRenderTimeMs = Number.NaN;
    this.skipButtonRect = null;
    this.triangleLastTimeMs = -1;
    this.triangleVelocity = 0;
    for (let i = 0; i < this.triangleSeeds.length; i++) {
      this.trianglePosX[i] = this.triangleSeeds[i].xFrac;
      this.trianglePosY[i] = this.triangleSeeds[i].yOffset;
    }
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
    this.displayFcPp = 0;
    this.displaySongProg = 0;
    this.displayLinearProg = 0;
    this.displayUr = 0;
    this.displayAvgOffset = 0;
    this.displayBpm = 120;
    this.displaySr = 0;
    this.displayNps = 0;
    this.displayTps = 0;
    this.displayErrorAvgFrac = 0;
    this.hasErrorAvgInit = false;
    this.displayPpPulse = 0;
    this.prevRoundedPp = 0;
    this.prevCount300 = 0;
    this.prevCount100 = 0;
    this.prevCount50 = 0;
    this.prevCountMiss = 0;
    this.prevComboVal = 0;
    this.hitPulse300 = 0;
    this.hitPulse100 = 0;
    this.hitPulse50 = 0;
    this.hitPulseMiss = 0;
    this.comboPulse = 0;
    this.comboBreakPulse = 0;
    this.k1PressAnim = 0;
    this.k2PressAnim = 0;
    this.k1CountPulse = 0;
    this.k2CountPulse = 0;
    this.prevK1CountVal = 0;
    this.prevK2CountVal = 0;
    this.prevGradeRaw = '';
    this.rankPopAnim = 0;
    this.simplisticFcPillAnim = 0;
    this.lastHudPresetSeen = '';
    this.hudEnterAnim = 1;
    this.odometerReels.clear();
    this.parallaxX = 0;
    this.parallaxY = 0;
    this.flX = OSU_WIDTH * 0.5;
    this.flY = OSU_HEIGHT * 0.5;
    this.flCurScale = 1;
    this.flDimAlpha = 0;
    this.pointerMotionMap.clear();
    this.prevSelfRank = -1;
    this.rankClimbAnimStartMs = -1e9;
    this.leaderboardAnimMap.clear();
    this.leaderboardAnimContextKey = '';
  }

  /** Frees all offscreen canvas backing stores immediately (critical on 1 GB RAM VMs). */
  public dispose(): void {
    this.clearSliderCache();
    for (const c of this.circleSpriteCache.values()) { c.width = 0; c.height = 0; }
    this.circleSpriteCache.clear();
    for (const c of this.sliderEndSpriteCache.values()) { c.width = 0; c.height = 0; }
    this.sliderEndSpriteCache.clear();
    for (const c of this.approachSpriteCache.values()) { c.canvas.width = 0; c.canvas.height = 0; }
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
    zeroCanvas(this.bloomAccumCanvas);
    this.bloomAccumCanvas = null;
    zeroCanvas(this.flMaskCache);
    this.flMaskCache = null;
    this.flMaskRadius = 0;
    zeroCanvas(this.stageBlendCanvas);
    this.stageBlendCanvas = null;
    zeroCanvas(this.kiaiStarCache);
    this.kiaiStarCache = null;
    for (const c of this.triangleSpriteCache.values()) zeroCanvas(c);
    this.triangleSpriteCache.clear();
    this.triangleCacheKey = '';
    zeroCanvas(this.longTrailFallbackCanvas);
    this.longTrailFallbackCanvas = null;
    this.hudLayoutCache = null;
    this.hudLayoutCacheKey = '';
    this.tintedImageCache = new WeakMap();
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
    this.leaderboardAnimMap.clear();
    this.leaderboardAnimContextKey = '';
    this.leaderboardScratchVisible.length = 0;
  }

  public getMutedAudioCurve(
    settings: RenderSettings,
  ): Array<{ timeMs: number; musicScale: number; sfxScale: number }> | undefined {
    const eff = resolveEffectiveRenderSettings(settings, this.replay);
    if (!eff.mods.includes('MU') || this.judgementEvents.length === 0) return undefined;
    const inverse = Boolean(eff.modSettings?.mutedInverse);
    const count = Math.max(1, eff.modSettings?.mutedComboCount ?? 100);
    const affectsSfx = Boolean(eff.modSettings?.mutedAffectsHitSounds);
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
    this.triangleSpriteCache.clear();
    this.triangleCacheKey = '';
    if (!this.bgImage || this.bgImage.naturalWidth <= 0) {
      this.bgPalette = [];
      this.bgPaletteRgb = new Uint8Array(0);
      return this.bgPalette;
    }
    try {
      // Exact DanserTriangleBackground.java extractPalette():
      // 3-bit RGB quantization, skip transparent/black, top-10 distinct colors (dr^2+dg^2+db^2 >= 900).
      if (!this.paletteScratchCanvas) {
        this.paletteScratchCanvas = document.createElement('canvas');
        this.paletteScratchCanvas.width = 64;
        this.paletteScratchCanvas.height = 64;
      }
      const pctx = this.paletteScratchCanvas.getContext('2d');
      if (!pctx) {
        this.bgPalette = [];
        this.bgPaletteRgb = new Uint8Array(0);
        return this.bgPalette;
      }
      pctx.clearRect(0, 0, 64, 64);
      pctx.drawImage(this.bgImage, 0, 0, 64, 64);
      const data = pctx.getImageData(0, 0, 64, 64).data;
      const buckets = new Map<number, [number, number, number, number]>();
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (r + g + b === 0) continue;
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        const bucket = buckets.get(key);
        if (bucket) {
          bucket[0] += r;
          bucket[1] += g;
          bucket[2] += b;
          bucket[3]++;
        } else {
          buckets.set(key, [r, g, b, 1]);
        }
      }
      const sorted = Array.from(buckets.values()).sort((a, b) => b[3] - a[3]);
      const rgb: Array<[number, number, number]> = [];
      for (let i = 0; i < sorted.length && rgb.length < 10; i++) {
        const [sr, sg, sb, n] = sorted[i];
        const r = Math.round(sr / n);
        const g = Math.round(sg / n);
        const b = Math.round(sb / n);
        let tooClose = false;
        for (let j = 0; j < rgb.length; j++) {
          const dr = r - rgb[j][0];
          const dg = g - rgb[j][1];
          const db = b - rgb[j][2];
          if (dr * dr + dg * dg + db * db < 900) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) rgb.push([r, g, b]);
      }
      this.bgPalette = rgb.map(([r, g, b]) => `${r},${g},${b}`);
      const flat = new Uint8Array(rgb.length * 3);
      for (let i = 0; i < rgb.length; i++) {
        flat[i * 3] = rgb[i][0];
        flat[i * 3 + 1] = rgb[i][1];
        flat[i * 3 + 2] = rgb[i][2];
      }
      this.bgPaletteRgb = flat;
    } catch {
      this.bgPalette = [];
      this.bgPaletteRgb = new Uint8Array(0);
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

    // Exact osu! / osu!droid fallback rule:
    // If sliderstartcircle / sliderendcircle exists, do NOT fall back to hitcircleoverlay (1x1 transparent hides it cleanly!).
    const hasStartBase = Boolean(this.skin.images['sliderstartcircle']);
    const hasEndBase = Boolean(this.skin.images['sliderendcircle']);

    const baseKey =
      variant === 'sliderend'
        ? hasEndBase
          ? 'sliderendcircle'
          : 'hitcircle'
        : variant === 'sliderstart'
          ? hasStartBase
            ? 'sliderstartcircle'
            : 'hitcircle'
          : 'hitcircle';
    const overlayKey =
      variant === 'sliderend'
        ? hasEndBase
          ? 'sliderendcircleoverlay'
          : this.skin.images['sliderendcircleoverlay']
            ? 'sliderendcircleoverlay'
            : 'hitcircleoverlay'
        : variant === 'sliderstart'
          ? hasStartBase
            ? 'sliderstartcircleoverlay'
            : this.skin.images['sliderstartcircleoverlay']
              ? 'sliderstartcircleoverlay'
              : 'hitcircleoverlay'
          : 'hitcircleoverlay';

    const baseImg = this.skin.images[baseKey];
    const overlayImg = this.skin.images[overlayKey];

    const refUnit = this.getSkinRefUnit();
    const baseLog = baseImg ? this.getImageLogicalSize(baseKey, baseImg) : null;
    const ovLog = overlayImg ? this.getImageLogicalSize(overlayKey, overlayImg) : null;
    const baseTiny = Boolean(baseLog && baseLog.w <= 2 && baseLog.h <= 2);
    const ovTiny = Boolean(ovLog && ovLog.w <= 2 && ovLog.h <= 2);

    const baseRatioW = baseLog && !baseTiny ? Math.max(0.2, Math.min(2.5, baseLog.w / refUnit)) : 1;
    const baseRatioH = baseLog && !baseTiny ? Math.max(0.2, Math.min(2.5, baseLog.h / refUnit)) : 1;
    const ovRatioW = ovLog && !ovTiny ? Math.max(0.2, Math.min(2.5, ovLog.w / refUnit)) : 1;
    const ovRatioH = ovLog && !ovTiny ? Math.max(0.2, Math.min(2.5, ovLog.h / refUnit)) : 1;
    const maxRatio = Math.max(
      1,
      baseImg && !baseTiny ? Math.max(baseRatioW, baseRatioH) : 1,
      overlayImg && !ovTiny ? Math.max(ovRatioW, ovRatioH) : 1,
    );

    const drawR = bucketR;
    const size = Math.ceil(drawR * 2.04 * maxRatio);
    const half = size * 0.5;
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d')!;
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';

    if (baseImg || overlayImg) {
      if (baseImg && !baseTiny) {
        const bw = drawR * 2 * baseRatioW;
        const bh = drawR * 2 * baseRatioH;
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
        tctx.drawImage(baseImg, half - bw * 0.5, half - bh * 0.5, bw, bh);
        tctx.globalCompositeOperation = 'multiply';
        tctx.fillStyle = color;
        tctx.fillRect(0, 0, size, size);
        tctx.globalCompositeOperation = 'destination-in';
        tctx.drawImage(baseImg, half - bw * 0.5, half - bh * 0.5, bw, bh);
        tctx.globalCompositeOperation = 'source-over';
        octx.drawImage(tint, 0, 0);
      }

      if (overlayImg && !ovTiny) {
        const ow = drawR * 2 * ovRatioW;
        const oh = drawR * 2 * ovRatioH;
        octx.drawImage(overlayImg, half - ow * 0.5, half - oh * 0.5, ow, oh);
      }
    } else if (variant === 'sliderend') {
      // Subtle slider end cap when pure procedural skin has no textures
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
  private getApproachSprite(
    color: string,
    rPx: number,
    traceable = false,
  ): { canvas: HTMLCanvasElement; ratioW: number; ratioH: number } | null {
    const texKey =
      traceable && this.skin.images['defaultapproachcircle']
        ? 'defaultapproachcircle'
        : 'approachcircle';
    const img = this.skin.images[texKey];
    if (!img) return null;
    const { w: lw, h: lh } = this.getImageLogicalSize(texKey, img);
    if (lw <= 2 && lh <= 2) return null;

    const cacheKey = `${texKey}:${color}`;
    const cached = this.approachSpriteCache.get(cacheKey);
    if (cached) return cached;

    const refUnit = this.getSkinRefUnit();
    const ratioW = Math.max(0.25, Math.min(2.5, lw / refUnit));
    const ratioH = Math.max(0.25, Math.min(2.5, lh / refUnit));
    const baseSize = Math.max(64, Math.min(384, Math.ceil(rPx * 3.4)));
    const cw = Math.max(32, Math.ceil(baseSize * ratioW));
    const ch = Math.max(32, Math.ceil(baseSize * ratioH));
    const off = document.createElement('canvas');
    off.width = cw;
    off.height = ch;
    const octx = off.getContext('2d')!;
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(img, 0, 0, cw, ch);
    octx.globalCompositeOperation = 'multiply';
    octx.fillStyle = color;
    octx.fillRect(0, 0, cw, ch);
    octx.globalCompositeOperation = 'destination-in';
    octx.drawImage(img, 0, 0, cw, ch);
    octx.globalCompositeOperation = 'source-over';
    const entry = { canvas: off, ratioW, ratioH };
    this.approachSpriteCache.set(cacheKey, entry);
    return entry;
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

  /**
   * Strokes a slider path onto an offscreen canvas using exact skin SliderBorder, SliderTrackOverride /
   * SliderBodyColor, sliderFollowComboColor, sliderBodyBaseAlpha, and sliderHint settings.
   * Uses destination-out + destination-over so the border never bleeds opaque white underneath the translucent track.
   */
  private paintSliderPathToCtx(
    octx: CanvasRenderingContext2D,
    rPx: number,
    comboColor: string,
    sliderLen: number,
    traceable: boolean,
  ): void {
    const cfg = this.skin.config;
    const bodyHalfR = ((cfg.sliderBodyWidth ?? 61) / 64) * rPx;
    const borderThick = Math.max(1, ((cfg.sliderBorderWidth ?? 5.2) / 64) * rPx);
    const innerHalfR = Math.max(rPx * 0.45, bodyHalfR - borderThick);

    const bodyBaseAlpha = cfg.sliderBodyBaseAlpha ?? 0.72;
    const hasTrackOverride = Boolean(cfg.sliderBodyColor || cfg.sliderTrackOverride);
    const followCombo =
      cfg.sliderFollowComboColor !== undefined
        ? cfg.sliderFollowComboColor
        : !hasTrackOverride;
    const trackColor = followCombo
      ? comboColor
      : cfg.sliderBodyColor || cfg.sliderTrackOverride || comboColor;

    if (traceable) {
      octx.strokeStyle = cfg.sliderBorderColor || 'rgba(255,255,255,0.92)';
      octx.lineWidth = Math.max(1, bodyHalfR * 2);
      octx.stroke();

      octx.globalCompositeOperation = 'destination-out';
      octx.strokeStyle = 'rgba(0,0,0,1)';
      octx.lineWidth = Math.max(1, innerHalfR * 2);
      octx.stroke();
      octx.globalCompositeOperation = 'source-over';
    } else {
      // Subtle outer shadow AA edge
      octx.strokeStyle = 'rgba(0,0,0,0.45)';
      octx.lineWidth = Math.max(1, bodyHalfR * 2 + Math.max(1.5, 2.5 * this.scale));
      octx.stroke();

      // Solid outer border stroke, then punch out interior so border never bleeds behind translucent body
      octx.strokeStyle = cfg.sliderBorderColor || 'rgba(255,255,255,0.92)';
      octx.lineWidth = Math.max(1, bodyHalfR * 2);
      octx.stroke();

      octx.globalCompositeOperation = 'destination-out';
      octx.strokeStyle = 'rgba(0,0,0,1)';
      octx.lineWidth = Math.max(1, innerHalfR * 2);
      octx.stroke();

      // Paint translucent body track behind the hollow border rim
      octx.globalCompositeOperation = 'destination-over';
      octx.strokeStyle = hexToRgba(trackColor, bodyBaseAlpha);
      octx.lineWidth = Math.max(1, innerHalfR * 2 + Math.min(1.5, borderThick * 0.35));
      octx.stroke();
      octx.globalCompositeOperation = 'source-over';
    }

    // Official osu!droid skin.json sliderHint line for long sliders
    const hintMinLen = cfg.sliderHintShowMinLength ?? 300;
    if (cfg.sliderHintEnable && sliderLen >= hintMinLen) {
      octx.strokeStyle = hexToRgba(cfg.sliderHintColor || '#FFFFFF', cfg.sliderHintAlpha ?? 0.25);
      octx.lineWidth = Math.max(1, ((cfg.sliderHintWidth ?? 3) / 64) * rPx * 2);
      octx.stroke();
    }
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
      Math.abs(this.lastCacheRadius - radius) > 0.05 ||
      this.lastCacheHR !== hardRock ||
      this.lastCacheTraceable !== traceable
    ) {
      this.clearSliderCache();
      this.lastCacheScale = this.scale;
      this.lastCacheRadius = radius;
      this.lastCacheHR = hardRock;
      this.lastCacheTraceable = traceable;
    }

    const existing = this.sliderCache.get(obj.index);
    if (existing && existing.color === comboColor && Math.abs(existing.radius - radius) <= 0.05) {
      // Promote to MRU order for effective LRU eviction under tight RAM budgets
      this.sliderCache.delete(obj.index);
      this.sliderCache.set(obj.index, existing);
      return existing;
    } else if (existing) {
      this.sliderCacheBytes = Math.max(0, this.sliderCacheBytes - existing.byteSize);
      existing.canvas.width = 0;
      existing.canvas.height = 0;
      this.sliderCache.delete(obj.index);
    }

    const cfg = this.skin.config;
    const rPx = radius * this.scale;
    const bodyHalfR = ((cfg.sliderBodyWidth ?? 61) / 64) * rPx;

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

    this.paintSliderPathToCtx(octx, rPx, comboColor, obj.totalPathLength ?? 0, traceable);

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
    const entry: SliderCacheEntry = {
      canvas: off,
      offsetX,
      offsetY,
      width,
      height,
      byteSize,
      color: comboColor,
      radius,
    };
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

  private getStageBlendCtx(w: number, h: number): CanvasRenderingContext2D | null {
    if (typeof document === 'undefined') return null;
    if (!this.stageBlendCanvas) {
      this.stageBlendCanvas = document.createElement('canvas');
    }
    if (this.stageBlendCanvas.width !== w || this.stageBlendCanvas.height !== h) {
      this.stageBlendCanvas.width = w;
      this.stageBlendCanvas.height = h;
    }
    const bctx = this.stageBlendCanvas.getContext('2d');
    if (bctx) {
      bctx.setTransform(1, 0, 0, 1, 0, 0);
      bctx.clearRect(0, 0, w, h);
    }
    return bctx;
  }

  private compositeOutgoingStage(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    elapsedInStageMs: number,
    transitionMs = 420,
  ): void {
    if (!this.stageBlendCanvas) return;
    const t = Math.max(0, Math.min(1, elapsedInStageMs / transitionMs));
    const smooth = 0.5 - 0.5 * Math.cos(Math.PI * t);
    const outAlpha = 1 - smooth;
    if (outAlpha <= 0.005) return;
    const outScale = 1 + 0.025 * smooth;
    ctx.save();
    ctx.globalAlpha = outAlpha;
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(outScale, outScale);
    ctx.translate(-w * 0.5, -h * 0.5);
    ctx.drawImage(this.stageBlendCanvas, 0, 0, w, h);
    ctx.restore();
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
    const effSettings = resolveEffectiveRenderSettings(settings, this.replay);
    const state = this.renderFrameCore(ctx, safeW, safeH, safeTimeMs, effSettings, false);

    if (this.map && this.diff) {
      const timeline = getRenderTimeline(this.map, effSettings);
      const useRealReplay =
        effSettings.useReplay && this.replay !== null && this.replay.frames.length > 0;
      const BLEND_MS = 420;

      // Crossfade Cover -> Intro
      if (
        timeline.thumbnailMs > 0 &&
        timeline.introMs > 0 &&
        safeTimeMs >= timeline.introStartMs &&
        safeTimeMs < timeline.introStartMs + BLEND_MS
      ) {
        const bctx = this.getStageBlendCtx(safeW, safeH);
        if (bctx) {
          this.renderThumbnailScene(bctx, safeW, safeH, 1, effSettings, useRealReplay);
          this.compositeOutgoingStage(ctx, safeW, safeH, safeTimeMs - timeline.introStartMs, BLEND_MS);
        }
      }

      // Crossfade Cover/Intro -> Gameplay
      if (
        (timeline.introMs > 0 || timeline.thumbnailMs > 0) &&
        safeTimeMs >= timeline.gameplayStartMs &&
        safeTimeMs < timeline.gameplayStartMs + BLEND_MS
      ) {
        const bctx = this.getStageBlendCtx(safeW, safeH);
        if (bctx) {
          if (timeline.introMs > 0) {
            this.renderIntroScene(bctx, safeW, safeH, 1, effSettings, useRealReplay);
          } else {
            this.renderThumbnailScene(bctx, safeW, safeH, 1, effSettings, useRealReplay);
          }
          this.compositeOutgoingStage(ctx, safeW, safeH, safeTimeMs - timeline.gameplayStartMs, BLEND_MS);
        }
      }

      // Crossfade Gameplay -> Outro
      if (
        timeline.outroMs > 0 &&
        safeTimeMs >= timeline.mapDurationMs &&
        safeTimeMs < timeline.mapDurationMs + BLEND_MS
      ) {
        const bctx = this.getStageBlendCtx(safeW, safeH);
        if (bctx) {
          this.renderFrameCore(
            bctx,
            safeW,
            safeH,
            Math.max(timeline.gameplayStartMs, timeline.mapDurationMs - 1),
            effSettings,
            true,
          );
          this.compositeOutgoingStage(ctx, safeW, safeH, safeTimeMs - timeline.mapDurationMs, BLEND_MS);
        }
      }

      this.drawBlackTransition(ctx, safeW, safeH, safeTimeMs, timeline, effSettings);
    }

    return state;
  }

  private renderFrameCore(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    timeMs: number,
    settings: RenderSettings,
    skipSceneSwitch: boolean,
  ): ActiveGameplayState {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    const modSig = this.computeModSignature(settings);
    if (this.map && this.lastModSignature !== modSig) {
      this.recomputeModState(settings);
    }
    this.updatePlayfieldGeometry(canvasW, canvasH, settings);

    this.skipButtonRect = null;

    // Reset transient state when the playhead jumps (seek or first frame)
    const didSeek =
      !skipSceneSwitch &&
      (Number.isNaN(this.lastRenderTimeMs) ||
        timeMs < this.lastRenderTimeMs - 120 ||
        timeMs > this.lastRenderTimeMs + 500);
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
    if (!skipSceneSwitch) {
      this.lastRenderTimeMs = timeMs;
    }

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

    if (!skipSceneSwitch) {
      // Optional Play Cover scene at the very beginning
      if (timeline.thumbnailMs > 0 && timeMs < timeline.introStartMs) {
        const thumbElapsed = Math.max(0, timeMs - timeline.minTimeMs);
        const thumbProg = Math.max(0, Math.min(1, thumbElapsed / timeline.thumbnailMs));
        this.renderThumbnailScene(ctx, canvasW, canvasH, thumbProg, settings, useRealReplay);
        return emptyState;
      }

      // Optional Intro scene (introStartMs <= timeMs < gameplayStartMs)
      if (settings.includeIntro && timeline.introMs > 0 && timeMs < timeline.gameplayStartMs) {
        const introElapsed = Math.max(0, timeMs - timeline.introStartMs);
        const introProg = Math.max(0, Math.min(1, introElapsed / timeline.introMs));
        this.renderIntroScene(ctx, canvasW, canvasH, introProg, settings, useRealReplay);
        return emptyState;
      }

      // Hard skip: never render frames before gameplayStartMs when intro is disabled
      if (settings.skipIntro !== false && timeMs < timeline.gameplayStartMs) {
        timeMs = timeline.gameplayStartMs;
      }

      // Optional Outro ranking scene (timeMs >= mapDurationMs)
      if (settings.includeOutro && timeMs >= timeline.mapDurationMs) {
        const finalIdx = this.judgementEvents.length - 1;
        const finalState = this.buildGameplayState(timeline.mapDurationMs, finalIdx);
        const outroMs = Math.max(1, timeMs - timeline.mapDurationMs);
        const outroProg = Math.max(0, Math.min(1, outroMs / Math.max(1, timeline.outroMs)));
        this.renderOutroScene(ctx, canvasW, canvasH, outroProg, finalState, settings, useRealReplay);
        return finalState;
      }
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
    const frameDt =
      didSeek || Number.isNaN(prevRenderTimeMs) || prevRenderTimeMs < timeline.gameplayStartMs
        ? 16
        : Math.max(1, Math.min(100, timeMs - prevRenderTimeMs));
    if (didSeek) {
      this.displayScore = state.score;
      this.displayAcc = state.accuracy;
      this.displayHp = state.hp;
      this.prevCount300 = state.count300;
      this.prevCount100 = state.count100;
      this.prevCount50 = state.count50;
      this.prevCountMiss = state.countMiss;
      this.prevComboVal = state.combo;
      this.hitPulse300 = 0;
      this.hitPulse100 = 0;
      this.hitPulse50 = 0;
      this.hitPulseMiss = 0;
      this.comboPulse = 0;
      this.comboBreakPulse = 0;
      this.hasErrorAvgInit = false;
      this.prevK1CountVal = state.k1Count;
      this.prevK2CountVal = state.k2Count;
      this.k1CountPulse = 0;
      this.k2CountPulse = 0;
      this.displayPpPulse = 0;
    } else {
      const lerpScore = 1 - Math.exp(-frameDt / 115);
      const lerpHp = 1 - Math.exp(-frameDt / 85);
      this.displayScore += (state.score - this.displayScore) * lerpScore;
      this.displayAcc += (state.accuracy - this.displayAcc) * lerpScore;
      this.displayHp += (state.hp - this.displayHp) * lerpHp;
      if (Math.abs(state.score - this.displayScore) < 1) this.displayScore = state.score;

      const decayFast = Math.exp(-frameDt / 135);
      const decayMed = Math.exp(-frameDt / 185);
      this.hitPulse300 *= decayFast;
      this.hitPulse100 *= decayMed;
      this.hitPulse50 *= decayMed;
      this.hitPulseMiss *= Math.exp(-frameDt / 220);
      this.comboPulse *= decayFast;
      this.comboBreakPulse *= Math.exp(-frameDt / 240);
      this.displayPpPulse *= decayMed;
      this.rankPopAnim *= Math.exp(-frameDt / 210);

      if (state.count300 > this.prevCount300) this.hitPulse300 = 1;
      if (state.count100 > this.prevCount100) this.hitPulse100 = 1;
      if (state.count50 > this.prevCount50) this.hitPulse50 = 1;
      if (state.countMiss > this.prevCountMiss) this.hitPulseMiss = 1;
      if (state.combo > this.prevComboVal) this.comboPulse = 1;
      else if (state.combo === 0 && this.prevComboVal >= 5) this.comboBreakPulse = 1;
      this.prevCount300 = state.count300;
      this.prevCount100 = state.count100;
      this.prevCount50 = state.count50;
      this.prevCountMiss = state.countMiss;
      this.prevComboVal = state.combo;
    }

    // 4. Sample active pointers / Auto cursor (including Danser dance movers) + tap stats
    const speedMult = this.diff.speedMultiplier || 1;
    let pointers: SampledReplayPointer[];
    const isRelaxReplay = Boolean(
      useRealReplay &&
        this.replay &&
        (settings.mods.includes('RX') || this.replay.mods.includes('RX')),
    );
    if (useRealReplay && this.replay) {
      pointers = sampleReplayPointers(this.replay, timeMs, hardRock, this.map);
      if (isRelaxReplay) {
        // For Relax (RX) replays, synthesize clean alternating K1/K2 auto-taps
        // synced to beatmap objects instead of showing raw screen holds.
        let k1c = 0;
        let k2c = 0;
        let k1Down = false;
        let k2Down = false;
        let tapsRecent = 0;
        const tpsCutoff = timeMs - 1000 * speedMult;
        let nextAlt = 0; // 0 = K1, 1 = K2
        for (let oi = 0; oi < hitObjects.length; oi++) {
          const obj = hitObjects[oi];
          if (obj.time > timeMs) break;
          // Skip completely missed objects: Relax does not tap when cursor never aimed the object
          if (this.judgementEvents[oi]?.judgement === 0) continue;
          const useKey = obj.type === 'spinner' ? 0 : nextAlt;
          if (obj.type !== 'spinner') nextAlt = nextAlt === 0 ? 1 : 0;
          if (useKey === 0) k1c++;
          else k2c++;
          if (obj.time >= tpsCutoff) tapsRecent++;
          const nextObj = hitObjects[oi + 1];
          const holdEnd =
            obj.type === 'circle'
              ? obj.time +
                Math.max(
                  32 * speedMult,
                  Math.min(
                    95 * speedMult,
                    nextObj ? (nextObj.time - obj.time) * 0.48 : 80 * speedMult,
                  ),
                )
              : Math.max(obj.time + 40 * speedMult, obj.endTime);
          if (timeMs >= obj.time && timeMs <= holdEnd) {
            if (useKey === 0) k1Down = true;
            else k2Down = true;
          }
        }
        this.k1Count = k1c;
        this.k2Count = k2c;
        this.tapsPerSec = tapsRecent;
        state.k1Pressed = k1Down;
        state.k2Pressed = k2Down;
      } else {
        const tapStats = getReplayTapStatsAt(this.replay, timeMs, 1000 * speedMult);
        this.k1Count = tapStats.k1Count;
        this.k2Count = tapStats.k2Count;
        this.tapsPerSec = tapStats.tapsInWindow;
        state.k1Pressed = pointers.some((p) => p.down && p.id % 2 === 0);
        state.k2Pressed = pointers.some((p) => p.down && p.id % 2 === 1);
      }
    } else {
      const danceStyle: AutoPlayStyle = settings.autoPlayStyle ?? 'spline';
      const auto = sampleAutoCursor(hitObjects, timeMs, hardRock, danceStyle, {
        preempt,
        speed: speedMult,
        circleRadius,
        breaks: this.map.breaks,
        sliderDanceMode: settings.autoSliderDance ?? 'off',
        spinnerMover: settings.autoSpinnerMover ?? 'circle',
        spinnerRadius: settings.autoSpinnerRadius ?? 100,
        breakStyle: settings.autoBreakStyle ?? 'center',
        linearChoppyLongObjects: Boolean(settings.linearChoppyLongObjects),
        resolve2B: settings.resolve2BObjects !== false,
      });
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

    if (didSeek) {
      this.k1Segments.length = 0;
      this.k2Segments.length = 0;
      this.prevK1SegDown = state.k1Pressed;
      this.prevK2SegDown = state.k2Pressed;
      if (state.k1Pressed) this.k1Segments.push({ start: timeMs, end: null });
      if (state.k2Pressed) this.k2Segments.push({ start: timeMs, end: null });
    } else {
      if (state.k1Pressed && !this.prevK1SegDown) {
        this.k1Segments.push({ start: timeMs, end: null });
      } else if (!state.k1Pressed && this.prevK1SegDown && this.k1Segments.length > 0) {
        this.k1Segments[this.k1Segments.length - 1].end = timeMs;
      }
      if (state.k2Pressed && !this.prevK2SegDown) {
        this.k2Segments.push({ start: timeMs, end: null });
      } else if (!state.k2Pressed && this.prevK2SegDown && this.k2Segments.length > 0) {
        this.k2Segments[this.k2Segments.length - 1].end = timeMs;
      }
      this.prevK1SegDown = state.k1Pressed;
      this.prevK2SegDown = state.k2Pressed;
      while (this.k1Segments.length > 24 || (this.k1Segments.length > 0 && this.k1Segments[0].end !== null && timeMs - this.k1Segments[0].end > 2500)) {
        this.k1Segments.shift();
      }
      while (this.k2Segments.length > 24 || (this.k2Segments.length > 0 && this.k2Segments[0].end !== null && timeMs - this.k2Segments[0].end > 2500)) {
        this.k2Segments.shift();
      }
    }

    // Update smooth osu!droid+ cursor-driven background parallax
    // Keep last parallax position when finger lifts between taps (never snap back to 0,0)
    if (parallaxStrength <= 0) {
      this.parallaxX = 0;
      this.parallaxY = 0;
    } else if (pointers.length > 0) {
      const mainPtr = pointers.find((p) => p.down) ?? pointers[0];
      const normX = Math.max(-1, Math.min(1, (mainPtr.x / OSU_WIDTH - 0.5) * 2));
      const normY = Math.max(-1, Math.min(1, (mainPtr.y / OSU_HEIGHT - 0.5) * 2));
      const pLerp = didSeek ? 1 : 1 - Math.exp(-frameDt / 90);
      this.parallaxX += (normX - this.parallaxX) * pLerp;
      this.parallaxY += (normY - this.parallaxY) * pLerp;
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

    // Kiai Flash & Side Star Spouts (exact osu!droid+ GameScene.java:3777-3949)
    if (kiai.active) {
      if (settings.kiaiFlash !== false) {
        const sinceKiai = (timeMs - kiai.kiaiStartMs) / 1000;
        if (sinceKiai >= 0 && sinceKiai < 0.55) {
          const env = sinceKiai < 0.15 ? sinceKiai / 0.15 : 1 - (sinceKiai - 0.15) / 0.4;
          const maxAlpha = Math.max(0.01, Math.min(0.6, settings.kiaiFlashBrightness ?? 0.2));
          const flashAlpha = Math.max(0, env) * maxAlpha;
          if (flashAlpha > 0.002) {
            ctx.fillStyle = `rgba(255, 255, 255, ${flashAlpha.toFixed(4)})`;
            ctx.fillRect(0, 0, canvasW, canvasH);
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
    const brRpm = Math.max(0.02, Math.min(12.0, settings.modSettings?.brSpinSpeed ?? 0.5));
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

      // GameScene.java:3159-3173 renders combo hit lighting even under Hidden (only circle/slider burst effects are suppressed)
      if (settings.showHitBursts && lastJudgIdx >= 0) {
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

      const battleActive = Boolean(settings.battle?.enabled && (this.battlePlayers.some((p) => p.status === 'ready') || settings.battle?.addDanser));
      if (battleActive && settings.battle) {
        if (mirrorIdx === 0) {
          const bSig = this.computeBattleSignature(settings.battle, hardRock);
          if (this.battleConfigSig !== bSig && this.diff) {
            this.battleEngine.configure(this.map, this.diff, this.battlePlayers, settings.battle, hardRock);
            this.battleConfigSig = bSig;
          }
          this.battleEngine.setTrailOptions(
            this.skin,
            settings.cursorTrailLength,
            settings.longTrailEnabled,
            settings.longTrailLength,
            settings.longTrailDensity,
          );
          this.battleEngine.update(timeMs, frameDt, hardRock, activeBreak, didSeek, settings.autoPlayStyle ?? 'spline', {
            sliderDanceMode: settings.autoSliderDance ?? 'off',
            spinnerMover: settings.autoSpinnerMover ?? 'circle',
            spinnerRadius: settings.autoSpinnerRadius ?? 100,
            breakStyle: settings.autoBreakStyle ?? 'center',
            linearChoppyLongObjects: Boolean(settings.linearChoppyLongObjects),
            resolve2B: settings.resolve2BObjects !== false,
          });
          this.battleEngine.drawPlayfieldLayer(
            ctx,
            timeMs,
            (x) => this.osuToCanvasX(x),
            (y) => this.osuToCanvasY(y),
            this.scale,
            settings.cursorSize,
            this.skin,
          );
        }
      } else {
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
      }

      ctx.restore();
    }

    ctx.restore();

    // Optional osu!droid+ 4-tap additive Bloom post-effect (exact BloomEffect.java)
    if (settings.shaderEffects) {
      this.applyBloomPostEffect(ctx, canvasW, canvasH, settings.bloomIntensity ?? 0.08);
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

    const hudPreset = resolveHudPreset(settings);
    const isBattleHud = Boolean(settings.battle?.enabled && this.battleEngine.getPlayerCount() > 0);
    if (isBattleHud) {
      this.battleEngine.drawHud(ctx, canvasW, canvasH, timeMs, this.skin);
    } else if (hudPreset !== 'off') {
      this.drawHud(ctx, canvasW, canvasH, state, lastJudgIdx, settings, useRealReplay, activeBreak, startIdx, endIdx, timeMs, frameDt, didSeek);
    } else {
      const hudScale = Math.min(canvasW / 1280, canvasH / 720);
      this.lastHudTopRightY = 12 * hudScale;
      this.lastHudBottomRightY = canvasH - 12 * hudScale;
    }
    const presetShowsKeys = hudPreset === 'osudroid' || hudPreset === 'osudroid-full';
    if (!isBattleHud && hudPreset !== 'off' && (presetShowsKeys && settings.showKeyOverlay !== false)) {
      this.drawKeyOverlay(ctx, canvasW, canvasH, state, frameDt, didSeek);
    }

    return state;
  }

  public hitTestSkipButton(canvasX: number, canvasY: number): number | null {
    const r = this.skipButtonRect;
    if (!r) return null;
    if (canvasX >= r.x && canvasX <= r.x + r.w && canvasY >= r.y && canvasY <= r.y + r.h) {
      return r.targetMs;
    }
    return null;
  }

  private drawBlackTransition(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    timeMs: number,
    timeline: RenderTimeline,
    settings: RenderSettings,
  ): void {
    if (settings.fadeInOut === false || !this.map) return;
    const totalSpan = Math.max(1, timeline.maxTimeMs - timeline.minTimeMs);
    const firstObj = getMapFirstObjectTimeMs(this.map);
    const leadAvailable = Math.max(0, firstObj - timeline.minTimeMs);
    const maxSafeStart =
      leadAvailable > 250
        ? Math.min(950, Math.max(420, leadAvailable * 0.52))
        : 650;
    const fadeInDurMs = Math.min(maxSafeStart, totalSpan * 0.35);
    const fadeOutDurMs = Math.min(settings.includeOutro ? 900 : 1150, totalSpan * 0.35);

    const smooth01 = (t: number) => {
      const c = Math.max(0, Math.min(1, t));
      return 0.5 - 0.5 * Math.cos(Math.PI * c);
    };

    let blackAlpha = 0;
    const elapsedFromStart = timeMs - timeline.minTimeMs;
    if (elapsedFromStart >= 0 && elapsedFromStart < fadeInDurMs) {
      blackAlpha = Math.max(blackAlpha, 1 - smooth01(elapsedFromStart / Math.max(1, fadeInDurMs)));
    }
    const remToEnd = timeline.maxTimeMs - timeMs;
    if (remToEnd <= fadeOutDurMs) {
      blackAlpha = Math.max(blackAlpha, 1 - smooth01(remToEnd / Math.max(1, fadeOutDurMs)));
    }

    if (blackAlpha > 0.002) {
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, blackAlpha).toFixed(4)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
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
    // Exact port of Wieku/danser-go app/graphics/gui/drawables/triangles.go
    // Uses delta-integrated position and smoothly decaying velocity (no timeMs * beat teleporting).
    this.ensureBgPalette();
    const brightness = Math.max(0, Math.min(1, 1 - settings.backgroundDim));
    if (brightness <= 0.002) return;

    const density = Math.max(0.0, Math.min(5.0, settings.triangleDensity ?? 1.0));
    const scaleMult = Math.max(0.1, Math.min(2.5, settings.triangleScale ?? 1.0));
    const speedMult = Math.max(0.1, Math.min(3.0, settings.triangleSpeed ?? 1.0));
    const count = Math.min(this.triangleSeeds.length, Math.max(0, Math.round(40 * density)));
    if (count === 0) return;

    // Smooth delta-time integration (ignores seek jumps so triangles never snap/teleport)
    let dt = 0;
    if (this.triangleLastTimeMs >= 0) {
      const rawDt = timeMs - this.triangleLastTimeMs;
      if (rawDt > 0 && rawDt < 250) {
        dt = rawDt;
      }
    }
    this.triangleLastTimeMs = timeMs;

    if (dt > 0) {
      const targetBoost = kiai.active ? Math.min(2.4, kiai.beatFactor * 1.9) : 0;
      if (targetBoost > this.triangleVelocity) {
        const attack = 1 - Math.exp(-dt / 95);
        this.triangleVelocity += (targetBoost - this.triangleVelocity) * attack;
      }
      // Exact danser-go decay: 1.0 - 0.05 * delta / 16 (framerate-independent exponential form)
      this.triangleVelocity *= Math.pow(0.95, dt / 16);
      if (this.triangleVelocity < 0.001) this.triangleVelocity = 0;
    }

    const heightScale = h / 768;
    const effVel = (this.triangleVelocity + 0.5) * speedMult;
    const SEPARATION = 1.4;
    const MAX_SIZE = 200.0;
    const pBase = Math.max(0, Math.min(1, settings.parallaxStrength ?? 0.35)) * 0.5;
    const pShiftX = -parallaxX * w * 0.025 * pBase;
    const pShiftY = -parallaxY * h * 0.025 * pBase;
    const aspectTri = 1.1547005; // equilateral width / height (2 / sqrt(3))

    const brightQ = Math.round(brightness * 200);
    const palCount = Math.floor(this.bgPaletteRgb.length / 3);
    const spriteKeyPrefix = `${brightQ}|${palCount}|s1`;
    if (this.triangleCacheKey !== spriteKeyPrefix) {
      for (const c of this.triangleSpriteCache.values()) { c.width = 0; c.height = 0; }
      this.triangleSpriteCache.clear();
      this.triangleCacheKey = spriteKeyPrefix;
    }

    // Soft shadowed sprite (matching danser-go Shadowed=true default) baked once per palette color
    const SPRITE_H = 192;
    const SPRITE_PAD = 16;
    const SPRITE_W = Math.ceil(SPRITE_H * aspectTri);
    const bakeTri = (key: string, r: number, g: number, b: number, flipped: boolean): HTMLCanvasElement => {
      const existing = this.triangleSpriteCache.get(key);
      if (existing) return existing;
      const c = document.createElement('canvas');
      c.width = SPRITE_W + SPRITE_PAD * 2;
      c.height = SPRITE_H + SPRITE_PAD * 2;
      const tctx = c.getContext('2d');
      if (tctx) {
        tctx.save();
        tctx.translate(SPRITE_PAD, SPRITE_PAD);
        tctx.shadowColor = `rgba(0,0,0,${(0.32 * brightness).toFixed(3)})`;
        tctx.shadowBlur = 10;
        tctx.shadowOffsetY = 2;
        tctx.beginPath();
        if (flipped) {
          tctx.moveTo(SPRITE_W * 0.5, SPRITE_H);
          tctx.lineTo(SPRITE_W, 0);
          tctx.lineTo(0, 0);
        } else {
          tctx.moveTo(SPRITE_W * 0.5, 0);
          tctx.lineTo(SPRITE_W, SPRITE_H);
          tctx.lineTo(0, SPRITE_H);
        }
        tctx.closePath();
        const grad = flipped
          ? tctx.createLinearGradient(0, SPRITE_H, 0, 0)
          : tctx.createLinearGradient(0, 0, 0, SPRITE_H);
        grad.addColorStop(0, `rgb(${r},${g},${b})`);
        grad.addColorStop(1, `rgb(${Math.round(r * 0.78)},${Math.round(g * 0.78)},${Math.round(b * 0.78)})`);
        tctx.fillStyle = grad;
        tctx.fill();
        tctx.restore();
      }
      this.triangleSpriteCache.set(key, c);
      return c;
    };

    const padFracX = SPRITE_PAD / SPRITE_W;
    const padFracY = SPRITE_PAD / SPRITE_H;

    for (let i = 0; i < count; i++) {
      const t = this.triangleSeeds[i];
      const triH = t.size * heightScale * scaleMult;
      const triW = triH * aspectTri;
      const travelSpan = h + triH * 2;
      const relScale = t.size / MAX_SIZE;

      if (dt > 0) {
        // Exact danser-go speed curve: 0.2 + (1.0 - scale * 0.8) * separation
        const stepPx = (dt / 16) * effVel * (0.2 + (1.0 - relScale * 0.8) * SEPARATION) * heightScale;
        let nextY = this.trianglePosY[i] - stepPx / Math.max(1, travelSpan);
        if (nextY < 0) {
          nextY = 1 + (nextY % 1);
          // Deterministic pseudo-random respawn X so wrapped triangles never repeat columns
          const hVal = Math.sin((i + 1) * 12.9898 + this.triangleRespawnCounter * 78.233) * 43758.5453;
          this.triangleRespawnCounter++;
          this.trianglePosX[i] = hVal - Math.floor(hVal);
        }
        this.trianglePosY[i] = nextY;
      }

      const depthP = 0.65 + (1 - relScale) * 0.7;
      const cy = this.trianglePosY[i] * travelSpan - triH + pShiftY * depthP;
      const cx = this.trianglePosX[i] * w + pShiftX * depthP;

      let sprite: HTMLCanvasElement;
      if (palCount > 0) {
        const pIdx = t.colorIdx % palCount;
        const r = Math.round(this.bgPaletteRgb[pIdx * 3] * brightness);
        const g = Math.round(this.bgPaletteRgb[pIdx * 3 + 1] * brightness);
        const b = Math.round(this.bgPaletteRgb[pIdx * 3 + 2] * brightness);
        sprite = bakeTri(`p${pIdx}:${t.flipped ? 1 : 0}`, r, g, b, t.flipped);
      } else {
        const v = Math.round(t.shade * brightness * 255);
        sprite = bakeTri(`m${v}:${t.flipped ? 1 : 0}`, v, v, v, t.flipped);
      }

      const drawW = triW * (1 + padFracX * 2);
      const drawH = triH * (1 + padFracY * 2);
      ctx.drawImage(sprite, cx - drawW * 0.5, cy - drawH * 0.5, drawW, drawH);
    }
  }

  private drawKiaiParticles(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    timeMs: number,
    kiaiStartMs: number,
  ): void {
    // Exact port of osu!droid+ GameScene.java initializeKiaiParticles() (lines 3777-3873):
    // Optimized: precomputed Float32Array seeds, cached 5-point star sprite, and live-index windowing.
    const elapsedSec = (timeMs - kiaiStartMs) / 1000;
    if (elapsedSec < 0 || elapsedSec > 3.0) return;

    const scaleX = w / 1280;
    const scaleY = h / 720;
    const scaleUnit = Math.min(scaleX, scaleY);
    let starImg: ImageBitmap | HTMLImageElement | HTMLCanvasElement | undefined = this.skin.images['sliderscorepoint'];
    const baseStarSize = starImg
      ? this.getImageLogicalSize('sliderscorepoint', starImg as ImageBitmap | HTMLImageElement).w * scaleUnit * 0.65
      : 18 * scaleUnit;
    if (!starImg) {
      if (!this.kiaiStarCache) {
        const sc = document.createElement('canvas');
        sc.width = 48;
        sc.height = 48;
        const sctx = sc.getContext('2d');
        if (sctx) {
          const outer = 21.6;
          const inner = outer * 0.42;
          sctx.fillStyle = '#FFFFFF';
          sctx.beginPath();
          for (let p = 0; p < 10; p++) {
            const ang = (p * Math.PI) / 5 - Math.PI * 0.5;
            const rad = p % 2 === 0 ? outer : inner;
            const px = 24 + Math.cos(ang) * rad;
            const py = 24 + Math.sin(ang) * rad;
            if (p === 0) sctx.moveTo(px, py);
            else sctx.lineTo(px, py);
          }
          sctx.closePath();
          sctx.fill();
        }
        this.kiaiStarCache = sc;
      }
      starImg = this.kiaiStarCache;
    }

    const totalSpawned = Math.min(80, Math.floor(Math.min(2.0, elapsedSec) * 40));
    const startI = Math.max(0, Math.floor((elapsedSec - 1.0) * 40));
    if (startI >= totalSpawned) return;

    const ay = 30 * scaleY;
    for (let side = 0; side < 2; side++) {
      const originX = side === 0 ? -40 * scaleX : w;
      const originY = h * 0.75;
      const baseIdx = side * 80;

      for (let i = startI; i < totalSpawned; i++) {
        const age = elapsedSec - i / 40;
        if (age < 0 || age >= 1.0) continue;

        const idx = baseIdx + i;
        const vx = this.kiaiParticleVx[idx] * scaleX;
        const vy = this.kiaiParticleVy[idx] * scaleY;
        const ax = this.kiaiParticleAx[idx] * scaleX;
        const rotRad = this.kiaiParticleRot[idx];

        const x = originX + vx * age + 0.5 * ax * age * age;
        const y = originY + vy * age + 0.5 * ay * age * age;
        const sz = baseStarSize * (0.5 + 1.5 * age);
        ctx.globalAlpha = 1 - age;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rotRad);
        ctx.drawImage(starImg, -sz * 0.5, -sz * 0.5, sz, sz);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
  }

  private applyBloomPostEffect(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    intensity: number,
  ): void {
    // Exact port of osu!droid+ BloomEffect.java:
    // Accumulates the 4 diagonal additive taps at half-res (4x less CPU memory bandwidth)
    // and composites onto the finished frame in a single 'lighter' pass.
    const bw = Math.max(320, Math.round(w * 0.5));
    const bh = Math.max(180, Math.round(h * 0.5));
    if (!this.bloomCanvas) this.bloomCanvas = document.createElement('canvas');
    if (this.bloomCanvas.width !== bw) this.bloomCanvas.width = bw;
    if (this.bloomCanvas.height !== bh) this.bloomCanvas.height = bh;
    if (!this.bloomAccumCanvas) this.bloomAccumCanvas = document.createElement('canvas');
    if (this.bloomAccumCanvas.width !== bw) this.bloomAccumCanvas.width = bw;
    if (this.bloomAccumCanvas.height !== bh) this.bloomAccumCanvas.height = bh;
    const bctx = this.bloomCanvas.getContext('2d');
    const actx = this.bloomAccumCanvas.getContext('2d');
    if (!bctx || !actx) return;

    bctx.imageSmoothingEnabled = true;
    bctx.imageSmoothingQuality = 'medium';
    bctx.clearRect(0, 0, bw, bh);
    bctx.drawImage(ctx.canvas, 0, 0, w, h, 0, 0, bw, bh);

    const tapAlpha = Math.max(0.01, Math.min(0.25, intensity));
    const ox = bw * 0.004;
    const oy = bh * 0.004;
    actx.globalCompositeOperation = 'source-over';
    actx.clearRect(0, 0, bw, bh);
    actx.globalCompositeOperation = 'lighter';
    actx.globalAlpha = tapAlpha;
    actx.drawImage(this.bloomCanvas, ox, oy);
    actx.drawImage(this.bloomCanvas, -ox, oy);
    actx.drawImage(this.bloomCanvas, -ox, -oy);
    actx.drawImage(this.bloomCanvas, ox, -oy);
    actx.globalAlpha = 1;
    actx.globalCompositeOperation = 'source-over';

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(this.bloomAccumCanvas, 0, 0, bw, bh, 0, 0, w, h);
    ctx.restore();
  }

  private drawPlayfieldBounds(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    backgroundDim: number,
  ): void {
    // GameScene.java sceneBorder around zoomed camera viewport when playfieldSize < 1.0 (no extra 512x384 inner box)
    if (this.camZoom < 0.995) {
      const brightness = Math.max(0, Math.min(1, 1 - backgroundDim));
      const borderAlpha = 0.08 + 0.18 * brightness;
      ctx.strokeStyle = `rgba(255, 255, 255, ${borderAlpha.toFixed(3)})`;
      ctx.lineWidth = Math.max(1, 1.4 * this.scale);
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
        // Exact osu!droid+ GameScene.java updateLetterbox (0.4 alpha for >= 4s breaks)
        // + BreakOverlayView.kt (325ms fade, OutQuint slide, 30% max bar, Silver SS/S, floored acc)
        const elapsedMs = Math.max(0, timeMs - activeBreak.start);
        const remMs = Math.max(0, activeBreak.end - timeMs);
        const fadeMs = 325;
        const periodDurMs = Math.max(1, activeBreak.length - fadeMs);
        let ovAlpha = 1;
        if (elapsedMs < fadeMs) ovAlpha = elapsedMs / fadeMs;
        if (elapsedMs > periodDurMs) ovAlpha = 1 - (elapsedMs - periodDurMs) / fadeMs;
        ovAlpha = Math.max(0, Math.min(1, ovAlpha));

        if (activeBreak.length >= 4000) {
          const lbAlpha = 0.4 * Math.min(Math.min(500, elapsedMs), Math.min(500, remMs)) / 500;
          if (lbAlpha > 0.002) {
            const barH = (86.4 * h) / 768;
            ctx.fillStyle = `rgba(0, 0, 0, ${lbAlpha.toFixed(4)})`;
            ctx.fillRect(0, 0, w, barH);
            ctx.fillRect(0, h - barH, w, barH);
          }
        }

        if (ovAlpha > 0.01) {
          const easeOutQuint = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 5);
          const showT = easeOutQuint(elapsedMs / fadeMs);
          const hideT = elapsedMs >= periodDurMs ? easeOutQuint((elapsedMs - periodDurMs) / fadeMs) : 0;
          const slide = 50 * hudScale * (1 - showT);
          const adjust = elapsedMs >= periodDurMs ? 0 : showT;
          const remProg = Math.max(0, Math.min(1, (periodDurMs - elapsedMs - fadeMs) / periodDurMs));
          const progW = w * 0.3 * adjust * remProg;
          const progH = Math.min(8 * hudScale, Math.max(0, progW));
          const cx = w * 0.5;
          const cy = h * 0.5;

          ctx.save();
          ctx.globalAlpha = ovAlpha;

          // Countdown seconds (slides from -50)
          const remSec = Math.ceil(remMs / 1000);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `700 ${Math.max(16, Math.round(33 * hudScale))}px "Exo 2", "JetBrains Mono", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillText(String(remSec), cx - slide, cy - 15 * hudScale);

          // Shrinking rounded bar (max 30% of screen width)
          if (progW > 1 && progH > 1) {
            this.traceRoundedRect(ctx, cx - progW * 0.5, cy - progH * 0.5, progW, progH, progH * 0.5);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();
          }

          // BreakArrows: two glowing (0.22->0.60) + two blurred larger chevrons (0.38->0.70)
          ctx.strokeStyle = '#DDFFFF';
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          const drawChevron = (px: number, dir: -1 | 1, size: number, alpha: number) => {
            ctx.globalAlpha = ovAlpha * alpha;
            ctx.lineWidth = Math.max(2, size * 0.16);
            ctx.beginPath();
            ctx.moveTo(px - dir * size * 0.25, cy - size * 0.42);
            ctx.lineTo(px + dir * size * 0.25, cy);
            ctx.lineTo(px - dir * size * 0.25, cy + size * 0.42);
            ctx.stroke();
          };
          const glowOffset = (0.22 + (0.6 - 0.22) * (hideT + (1 - showT))) * w;
          const blurOffset = (0.38 + (0.7 - 0.38) * (hideT + (1 - showT))) * w;
          drawChevron(cx - glowOffset, 1, 52 * hudScale, 0.72);
          drawChevron(cx + glowOffset, -1, 52 * hudScale, 0.72);
          drawChevron(cx - blurOffset, 1, 92 * hudScale, 0.24);
          drawChevron(cx + blurOffset, -1, 92 * hudScale, 0.24);

          // BreakInfo (slides from +50, yellow #FFCC22 / #FFDD55, floored 2-dec acc, Silver SS/S)
          ctx.globalAlpha = ovAlpha;
          ctx.textBaseline = 'top';
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `700 ${Math.max(10, Math.round(15 * hudScale))}px "Exo 2", sans-serif`;
          ctx.fillText('CURRENT PROGRESS', cx + slide, cy + 15 * hudScale);

          const rawMark = gradeKey.replace('ranking-', '').replace('-small', '').toUpperCase();
          const gradeDisplay =
            rawMark === 'X' ? 'SS' : rawMark === 'XH' ? 'Silver SS' : rawMark === 'SH' ? 'Silver S' : rawMark || '-';
          const flooredAcc = (Math.floor(state.accuracy * 10000) / 100).toFixed(2);
          const line1Y = cy + 36 * hudScale;
          const line2Y = cy + 56 * hudScale;
          ctx.font = `600 ${Math.max(11, Math.round(16 * hudScale))}px "Onest", sans-serif`;
          ctx.textAlign = 'right';
          ctx.fillStyle = '#FFCC22';
          ctx.fillText('Accuracy', cx - 4 * hudScale + slide, line1Y);
          ctx.fillText('Grade', cx - 4 * hudScale + slide, line2Y);
          ctx.font = `700 ${Math.max(11, Math.round(16 * hudScale))}px "JetBrains Mono", monospace`;
          ctx.textAlign = 'left';
          ctx.fillStyle = '#FFDD55';
          ctx.fillText(`${flooredAcc}%`, cx + 4 * hudScale + slide, line1Y);
          ctx.fillText(gradeDisplay, cx + 4 * hudScale + slide, line2Y);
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
    const fpImg = this.skin.images['followpoint'] ?? this.skin.images['followpoint-0'];
    const fpKey = this.skin.images['followpoint'] ? 'followpoint' : 'followpoint-0';
    const fpLog = fpImg ? this.getImageLogicalSize(fpKey, fpImg) : null;
    const fpTiny = Boolean(fpLog && fpLog.w <= 2 && fpLog.h <= 2);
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
          if (fpTiny || !fpLog) continue;
          const mult = this.scale * (0.78 + 0.22 * alphaIn);
          const fh = Math.max(2, Math.min(48 * this.scale, fpLog.h * mult));
          const fw = fh * (fpLog.w / Math.max(1, fpLog.h));
          if (Math.abs(angle) > 0.005) {
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(angle);
            ctx.drawImage(fpImg, -fw * 0.5, -fh * 0.5, fw, fh);
            ctx.restore();
          } else {
            ctx.drawImage(fpImg, cx - fw * 0.5, cy - fh * 0.5, fw, fh);
          }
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
      const aw = arPx * 2 * approachSprite.ratioW;
      const ah = arPx * 2 * approachSprite.ratioH;
      ctx.drawImage(approachSprite.canvas, cx - aw * 0.5, cy - ah * 0.5, aw, ah);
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

    // Exact osudroid/osu-droid GameplaySlider.java:438-448:
    // Slider body fades in over `fadeIn`, then fades out with Easing.Out ((1 - t)^2) to 0 at `obj.endTime`.
    let alpha = 1;
    if (hidden) {
      const spawnTime = obj.time - preempt;
      if (timeMs < spawnTime + fadeIn) {
        alpha = Math.max(0, Math.min(1, (timeMs - spawnTime) / Math.max(1, fadeIn)));
      } else if (timeMs <= obj.endTime) {
        const fadeOutStart = spawnTime + fadeIn;
        const fadeOutDur = Math.max(1, obj.endTime - fadeOutStart);
        const t = Math.max(0, Math.min(1, (timeMs - fadeOutStart) / fadeOutDur));
        // Easing.Out (quad): fadeOut progress = t * (2 - t) => remaining alpha = (1 - t)^2
        alpha = (1 - t) * (1 - t);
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
    const rPx = Math.max(0.5, radius * this.scale);
    const ox = obj.stackedX - obj.x;
    const oy = obj.stackedY - obj.y;
    const slides = Math.max(1, obj.slides ?? 1);
    const refUnit = this.getSkinRefUnit();

    if (showBodyLayer) {
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

    // 1. Pre-baked slider body (snakes in smoothly over preempt / 3 with identical offscreen border + hollow track)
    const snakeProgress =
      snaking && dt > 0
        ? Math.max(0, Math.min(1, (preempt - dt) / Math.max(1, preempt / 3)))
        : 1;

    if (snakeProgress >= 0.99 || !obj.path || obj.path.length < 2) {
      const cached = this.getOrBakeSlider(obj, radius, color, hardRock, traceable);
      if (cached && cached.width > 0 && cached.height > 0) {
        ctx.drawImage(
          cached.canvas,
          this.pfX + cached.offsetX,
          this.pfY + cached.offsetY,
          cached.width,
          cached.height,
        );
      }
    } else if (obj.path.length >= 2) {
      const exactIdx = (obj.path.length - 1) * snakeProgress;
      const baseIdx = Math.max(0, Math.min(obj.path.length - 2, Math.floor(exactIdx)));
      const subT = Math.max(0, Math.min(1, exactIdx - baseIdx));
      const step = obj.path.length > 48 ? 2 : 1;

      const bodyHalfR = ((cfg.sliderBodyWidth ?? 61) / 64) * rPx;
      const pad = Math.ceil(bodyHalfR + 6);
      const ptsX: number[] = [];
      const ptsY: number[] = [];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let lastX = -1e9;
      let lastY = -1e9;

      for (let i = 0; i <= baseIdx; i += step) {
        const p = obj.path[i];
        const px = (p.x + ox) * this.scale;
        const py = (hardRock ? OSU_HEIGHT - (p.y + oy) : p.y + oy) * this.scale;
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
        if (lastX < -1e8 || (px - lastX) * (px - lastX) + (py - lastY) * (py - lastY) >= 3 || i + step > baseIdx) {
          ptsX.push(px);
          ptsY.push(py);
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          lastX = px;
          lastY = py;
        }
      }
      const pA = obj.path[baseIdx];
      const pB = obj.path[baseIdx + 1];
      const headX = (pA.x + (pB.x - pA.x) * subT + ox) * this.scale;
      const headY = (hardRock
        ? OSU_HEIGHT - (pA.y + (pB.y - pA.y) * subT + oy)
        : pA.y + (pB.y - pA.y) * subT + oy) * this.scale;
      if (Number.isFinite(headX) && Number.isFinite(headY)) {
        ptsX.push(headX);
        ptsY.push(headY);
        if (headX < minX) minX = headX;
        if (headX > maxX) maxX = headX;
        if (headY < minY) minY = headY;
        if (headY > maxY) maxY = headY;
      }

      if (ptsX.length >= 2 && Number.isFinite(minX)) {
        const width = Math.max(8, Math.ceil(maxX - minX + pad * 2));
        const height = Math.max(8, Math.ceil(maxY - minY + pad * 2));
        const offsetX = minX - pad;
        const offsetY = minY - pad;
        const maxDimCap = Math.min(1920, Math.max(256, Math.ceil(Math.max(this.pfW, this.pfH) * 1.15)));
        const downscale = Math.min(1, maxDimCap / Math.max(width, height));
        const cw = Math.max(8, Math.ceil(width * downscale));
        const ch = Math.max(8, Math.ceil(height * downscale));

        if (!this.sliderScratchCanvas) {
          this.sliderScratchCanvas = document.createElement('canvas');
        }
        const sc = this.sliderScratchCanvas;
        if (sc.width < cw || sc.height < ch) {
          sc.width = Math.max(sc.width, cw);
          sc.height = Math.max(sc.height, ch);
        }
        const sctx = sc.getContext('2d');
        if (sctx) {
          sctx.save();
          sctx.setTransform(1, 0, 0, 1, 0, 0);
          sctx.clearRect(0, 0, cw, ch);
          sctx.imageSmoothingEnabled = true;
          sctx.imageSmoothingQuality = 'high';
          sctx.scale(downscale, downscale);
          sctx.lineCap = 'round';
          sctx.lineJoin = 'round';
          sctx.beginPath();
          for (let i = 0; i < ptsX.length; i++) {
            const lx = ptsX[i] - offsetX;
            const ly = ptsY[i] - offsetY;
            if (i === 0) sctx.moveTo(lx, ly);
            else sctx.lineTo(lx, ly);
          }
          this.paintSliderPathToCtx(
            sctx,
            rPx,
            color,
            (obj.totalPathLength ?? 0) * snakeProgress,
            traceable,
          );
          sctx.restore();
          ctx.drawImage(
            sc,
            0,
            0,
            cw,
            ch,
            this.pfX + offsetX,
            this.pfY + offsetY,
            width,
            height,
          );
        }
      }
    }

    // 2. Slider ticks (official sliderscorepoint.png + ModSynesthesia tinting + skin proportional scale)
    if (obj.ticks && timeMs <= obj.endTime + 110) {
      const tickImg = this.skin.images['sliderscorepoint'];
      const tickLog = tickImg ? this.getImageLogicalSize('sliderscorepoint', tickImg) : null;
      const tickTiny = Boolean(tickLog && tickLog.w <= 2 && tickLog.h <= 2);
      const tickBaseW = tickLog ? (tickLog.w / refUnit) * 2 * rPx : rPx * 0.36;
      const tickBaseH = tickLog ? (tickLog.h / refUnit) * 2 * rPx : rPx * 0.36;
      const tickR = Math.max(2.2, rPx * 0.36 * 0.34);
      const slideDur = obj.slideDuration ?? 1000;
      for (let i = 0; i < obj.ticks.length; i++) {
        const tick = obj.ticks[i];
        const tdt = timeMs - tick.time;
        if (tdt > 110) continue;
        if (tick.time - timeMs > slideDur * 1.05) continue;
        let tScale = 1;
        let tAlpha = alpha;
        const tp = Math.max(0, Math.min(1, tdt / 110));
        if (tdt >= 0) {
          tScale = hidden ? 1 : 1 + 0.4 * tp;
          tAlpha = Math.max(0, Math.min(1, alpha * (1 - tp)));
        }
        const tx = this.osuToCanvasX(tick.x + ox);
        const ty = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (tick.y + oy) : tick.y + oy);
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
        const tickColor = synesthesia ? this.getSynesthesiaColor(tick.time) : null;
        ctx.globalAlpha = Math.max(0, Math.min(1, tAlpha));
        if (tickImg) {
          if (tickTiny) continue;
          const dw = tickBaseW * tScale;
          const dh = tickBaseH * tScale;
          if (tickColor) {
            this.drawTintedImage(ctx, tickImg, tx - dw * 0.5, ty - dh * 0.5, dw, dh, tickColor);
          } else {
            ctx.drawImage(tickImg, tx - dw * 0.5, ty - dh * 0.5, dw, dh);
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

    // 3. Slider end circle (GameplaySlider.java tail fade with HD + fallback to hitcircle unless sliderendcircle.png overrides)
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
      let tailAlpha = alpha;
      if (hidden) {
        const fadeInDelay = snaking ? preempt / 3 : 0;
        const headFadeIn = Math.max(1, fadeIn);
        const elapsedSinceSpawn = preempt - dt;
        const fadeOutDur = Math.max(1, preempt * 0.3);
        const finalTailAlpha = Math.max(0, (headFadeIn - fadeInDelay) / headFadeIn);
        if (elapsedSinceSpawn <= fadeInDelay) {
          tailAlpha = 0;
        } else if (elapsedSinceSpawn < headFadeIn) {
          tailAlpha =
            finalTailAlpha *
            ((elapsedSinceSpawn - fadeInDelay) / Math.max(1, headFadeIn - fadeInDelay));
        } else {
          const outElapsed = elapsedSinceSpawn - headFadeIn;
          tailAlpha = finalTailAlpha * Math.max(0, 1 - outElapsed / fadeOutDur);
        }
      }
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
        ctx.globalAlpha = tailAlpha;
        this.drawCircleBody(ctx, tx, ty, rPx, 1, endColor, obj.comboNumber, 'sliderend', false);
        ctx.globalAlpha = alpha;
      }
    }

    // 4. Reverse arrows (GameplaySlider.java + ModSynesthesia repeat arrow coloring)
    if (slides > 1 && obj.path && obj.pathLengths && obj.totalPathLength && timeMs <= obj.endTime) {
      const slideDur = Math.max(1, obj.slideDuration ?? (obj.endTime - obj.time) / slides);
      const curSpan = Math.max(0, Math.floor((timeMs - obj.time) / slideDur));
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
        let prx = this.osuToCanvasX(prev.x + ox);
        let pry = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (prev.y + oy) : prev.y + oy);
        if (Math.hypot(prx - cx, pry - cy) < 0.1 && obj.path.length >= 2) {
          const fallbackPt = atEnd ? obj.path[obj.path.length - 2] : obj.path[1];
          prx = this.osuToCanvasX(fallbackPt.x + ox);
          pry = this.osuToCanvasY(hardRock ? OSU_HEIGHT - (fallbackPt.y + oy) : fallbackPt.y + oy);
        }
        const rawAngle = Math.atan2(pry - cy, prx - cx);
        const angle = Number.isFinite(rawAngle) ? rawAngle : 0;
        const beatPhaseMs = (((timeMs - obj.time) % 300) + 300) % 300;
        const pulse =
          beatPhaseMs < 35
            ? 1 + 0.3 * (beatPhaseMs / 35)
            : beatPhaseMs < 285
              ? 1.3 - 0.3 * ((beatPhaseMs - 35) / 250)
              : 1;
        const arrowEnter = snaking && atEnd ? Math.max(0, Math.min(1, (snakeProgress - 0.72) / 0.28)) : 1;
        if (arrowEnter > 0.02 && Number.isFinite(cx) && Number.isFinite(cy)) {
          const arrowImg = this.skin.images['reversearrow'];
          const repColor = synesthesia
            ? this.getSynesthesiaColor(obj.time + (curSpan + 1) * slideDur)
            : null;

          ctx.save();
          ctx.globalAlpha = Math.max(0, Math.min(1, alpha * arrowEnter));
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          if (arrowImg) {
            const { w: lw, h: lh } = this.getImageLogicalSize('reversearrow', arrowImg);
            if (lw > 2 || lh > 2) {
              const mult = (rPx * 2.0 / refUnit) * pulse * (0.85 + 0.15 * arrowEnter);
              const aw = lw * mult;
              const ah = lh * mult;
              if (repColor) {
                this.drawTintedImage(ctx, arrowImg, -aw * 0.5, -ah * 0.5, aw, ah, repColor);
              } else {
                ctx.drawImage(arrowImg, -aw * 0.5, -ah * 0.5, aw, ah);
              }
            }
          } else {
            const sz = rPx * 0.56 * pulse * (0.85 + 0.15 * arrowEnter);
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
    }
    } // end showBodyLayer

    // 5. Slider head circle (fades out before hit when Hidden is active; hidden on Traceable)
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
      let followAlpha = isTracking ? 1 : 0.25;
      if (timeMs <= obj.endTime) {
        if (isTracking) {
          const sinceStart = Math.max(0, timeMs - obj.time);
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
        } else {
          followScale = 0.72;
          followAlpha = 0.16;
        }
      } else {
        const sinceEnd = Math.max(0, timeMs - obj.endTime);
        const p = Math.min(1, sinceEnd / 200);
        followScale = 1 - 0.2 * p;
        followAlpha = Math.max(0, 1 - p);
      }

      if (followAlpha > 0.01 && Number.isFinite(bx) && Number.isFinite(by)) {
        ctx.globalAlpha = Math.max(0, Math.min(1, followAlpha));
        if (this.sliderFollowFrames.length > 0) {
          const fps = Math.max(1, cfg.animationFramerate || this.sliderFollowFrames.length);
          const fIdx =
            this.sliderFollowFrames.length === 1
              ? 0
              : Math.abs(Math.floor((Math.max(0, timeMs - obj.time) / 1000) * fps)) %
                this.sliderFollowFrames.length;
          const followEntry = this.sliderFollowFrames[fIdx];
          const { w: lw, h: lh } = this.getImageLogicalSize(followEntry.key, followEntry.img);
          if (lw > 2 || lh > 2) {
            const mult = (rPx * 2.0 / refUnit) * followScale;
            const fw = lw * mult;
            const fh = lh * mult;
            ctx.drawImage(followEntry.img, bx - fw * 0.5, by - fh * 0.5, fw, fh);
          }
        } else {
          ctx.beginPath();
          ctx.arc(bx, by, Math.max(1, rPx * 2.0 * followScale), 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,255,255,0.68)';
          ctx.lineWidth = Math.max(1.8, 2.5 * this.scale);
          ctx.stroke();
        }
      }

      if (timeMs <= obj.endTime && Number.isFinite(bx) && Number.isFinite(by)) {
        ctx.globalAlpha = 1;
        // Sample backward near endTime to prevent tangent snapping to 0deg on last 8ms
        const useBackSample = sampleT + 8 > obj.endTime && sampleT - obj.time > 8;
        const p1 = useBackSample
          ? getSliderBallPosition(obj, Math.max(obj.time, sampleT - 8), hardRock)
          : ballOsu;
        const p2 = useBackSample
          ? ballOsu
          : getSliderBallPosition(obj, Math.min(obj.endTime, sampleT + 8), hardRock);
        const rawTangent = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const tangent = Number.isFinite(rawTangent) ? rawTangent : 0;
        const slideDur = Math.max(1, obj.slideDuration ?? (obj.endTime - obj.time) / slides);
        const spanIdx = Math.max(0, Math.floor((sampleT - obj.time) / slideDur));
        const flipBall = cfg.sliderBallFlip !== false && spanIdx % 2 === 1;

        if (this.sliderBallFrames.length > 0) {
          const ndImg = this.skin.images['sliderb-nd'];
          if (ndImg) {
            const { w: ndW0, h: ndH0 } = this.getImageLogicalSize('sliderb-nd', ndImg);
            if (ndW0 > 2 || ndH0 > 2) {
              const ndW = (rPx * 2.0 / refUnit) * ndW0;
              const ndH = (rPx * 2.0 / refUnit) * ndH0;
              ctx.drawImage(ndImg, bx - ndW * 0.5, by - ndH * 0.5, ndW, ndH);
            }
          }

          const fps = Math.max(1, cfg.animationFramerate || 60);
          const rawFrame = Math.floor((Math.max(0, timeMs - obj.time) / 1000) * fps);
          const frameIdx = Math.abs(rawFrame) % this.sliderBallFrames.length;
          const ballEntry = this.sliderBallFrames[frameIdx];
          const { w: bw0, h: bh0 } = this.getImageLogicalSize(ballEntry.key, ballEntry.img);
          if (bw0 > 2 || bh0 > 2) {
            const bw = (rPx * 2.0 / refUnit) * bw0;
            const bh = (rPx * 2.0 / refUnit) * bh0;
            const ballTint = cfg.sliderBallTint ? (cfg.sliderBallColor || color) : null;
            ctx.save();
            ctx.translate(bx, by);
            ctx.rotate(tangent);
            if (flipBall) ctx.scale(1, -1);
            if (ballTint) {
              this.drawTintedImage(ctx, ballEntry.img, -bw * 0.5, -bh * 0.5, bw, bh, ballTint);
            } else {
              ctx.drawImage(ballEntry.img, -bw * 0.5, -bh * 0.5, bw, bh);
            }
            ctx.restore();
          }

          const specImg = this.skin.images['sliderb-spec'];
          if (specImg) {
            const { w: spW0, h: spH0 } = this.getImageLogicalSize('sliderb-spec', specImg);
            if (spW0 > 2 || spH0 > 2) {
              const spW = (rPx * 2.0 / refUnit) * spW0;
              const spH = (rPx * 2.0 / refUnit) * spH0;
              ctx.save();
              ctx.globalCompositeOperation = 'lighter';
              ctx.drawImage(specImg, bx - spW * 0.5, by - spH * 0.5, spW, spH);
              ctx.restore();
            }
          }
        } else {
          ctx.beginPath();
          ctx.arc(bx, by, Math.max(1, rPx * 0.9), 0, Math.PI * 2);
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
      const aw = arPx * 2 * approachSprite.ratioW;
      const ah = arPx * 2 * approachSprite.ratioH;
      ctx.drawImage(approachSprite.canvas, hx - aw * 0.5, hy - ah * 0.5, aw, ah);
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
    // Cache tinted offscreen sprites (e.g. Synesthesia 8 colors) to avoid 4-pass CPU compositing every frame
    let byTint = this.tintedImageCache.get(img);
    if (!byTint) {
      byTint = new Map();
      this.tintedImageCache.set(img, byTint);
    }
    const cacheKey = `${tintCss}|${tw}x${th}`;
    let cached = byTint.get(cacheKey);
    if (!cached) {
      cached = document.createElement('canvas');
      cached.width = tw;
      cached.height = th;
      const tctx = cached.getContext('2d');
      if (!tctx) {
        ctx.drawImage(img, x, y, w, h);
        return;
      }
      tctx.globalCompositeOperation = 'source-over';
      tctx.drawImage(img, 0, 0, tw, th);
      tctx.globalCompositeOperation = 'multiply';
      tctx.fillStyle = tintCss;
      tctx.fillRect(0, 0, tw, th);
      tctx.globalCompositeOperation = 'destination-in';
      tctx.drawImage(img, 0, 0, tw, th);
      tctx.globalCompositeOperation = 'source-over';
      if (byTint.size >= 32) {
        const oldest = byTint.keys().next().value;
        if (oldest !== undefined) byTint.delete(oldest);
      }
      byTint.set(cacheKey, cached);
    }
    ctx.drawImage(cached, x, y, w, h);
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

      // GameScene.java:3167 hit lighting scales with beatmap circle scale (0.8 -> 1.2 OutQuad over 600ms, fadeIn 200ms -> fadeOut 1000ms)
      const csScale = Math.max(0.5, Math.min(1.6, (this.diff?.circleRadius ?? 32) / 36));
      const scP = Math.min(1, dt / 600);
      const scEase = 1 - Math.pow(1 - scP, 2);
      const lScale = 0.8 + 0.4 * scEase;
      const lAlpha = dt < 200 ? dt / 200 : Math.max(0, 1 - (dt - 200) / 1000);
      if (lAlpha <= 0.01) continue;

      const lSize = 96 * csScale * this.scale * lScale;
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
    // Exact GameScene.java:3102-3104 judgement fade constants
    const fadeInMs = 120;
    const fadeOutDelayMs = 500;
    const fadeOutMs = 600;
    const totalWindowMs = fadeInMs + fadeOutDelayMs + fadeOutMs; // 1220ms
    const csScale = Math.max(0.55, Math.min(1.55, (this.diff?.circleRadius ?? 32) / 36));
    const objs = this.map.hitObjects;

    // 1. Slider head (sliderpoint30) & intermediate repeat/tick bursts (sliderpoint10)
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
            const dh = 24 * csScale * this.scale;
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
              const dh = 22 * csScale * this.scale;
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
    // Suppress judgement score sprites on slider ends (keeps sliderpoint head/ticks + score/HUD accounting intact).
    for (let i = lastJudgIdx; i >= 0; i--) {
      const ev = this.judgementEvents[i];
      const dt = timeMs - ev.time;
      if (dt > totalWindowMs) break;
      if (dt < 0) continue;

      const obj = objs[i];
      if (!obj || obj.type === 'slider') continue;

      const px = this.osuToCanvasX(obj.stackedX);
      const py = this.osuToCanvasY(hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY);

      // Exact GameScene.java opacity curve: fadeIn(120ms) -> hold(500ms) -> fadeOut(600ms)
      const alpha =
        dt < fadeInMs
          ? dt / fadeInMs
          : dt < fadeInMs + fadeOutDelayMs
            ? 1
            : Math.max(0, 1 - (dt - fadeInMs - fadeOutDelayMs) / fadeOutMs);
      if (alpha <= 0.01) continue;

      const burstExact = this.skin.images[ev.burstKey];
      const burstAnim0 = this.skin.images[`${ev.burstKey}-0`];
      const baseJudg = this.skin.images[`hit${ev.judgement}`];
      const baseJudg0 = this.skin.images[`hit${ev.judgement}-0`];
      const img = burstExact ?? burstAnim0 ?? baseJudg ?? baseJudg0;
      const resolvedKey = burstExact
        ? ev.burstKey
        : burstAnim0
          ? `${ev.burstKey}-0`
          : baseJudg
            ? `hit${ev.judgement}`
            : `hit${ev.judgement}-0`;
      let popScale = 1;
      let yOffset = 0;
      let tilt = 0;
      if (ev.judgement === 0) {
        // Exact GameScene.java:3136-3153 hit0 transform
        if (dt < 100) {
          const p = dt / 100;
          popScale = 1.6 - 0.6 * (p * p); // InQuad
        } else {
          popScale = 1.0;
        }
        const dropP = Math.min(1, dt / (fadeOutDelayMs + fadeOutMs));
        yOffset = (-5 + 85 * (dropP * dropP)) * this.scale;
        const hash = Math.sin(i * 127.1 + ev.time * 0.013);
        const maxRotRad = (hash * 8.6 * Math.PI) / 180;
        if (dt < fadeInMs) {
          tilt = maxRotRad * (dt / fadeInMs);
        } else {
          const rp = Math.min(1, (dt - fadeInMs) / (fadeOutDelayMs + fadeOutMs - fadeInMs));
          tilt = maxRotRad + maxRotRad * (rp * rp);
        }
      } else {
        // Exact GameScene.java:3185-3199 non-miss transform
        const t1 = fadeInMs * 0.8; // 96ms
        const t2 = fadeInMs; // 120ms
        const t3 = fadeInMs * 1.2; // 144ms
        const t4 = fadeInMs * 1.4; // 168ms
        if (dt < t1) popScale = 0.6 + 0.5 * (dt / t1);
        else if (dt < t2) popScale = 1.1;
        else if (dt < t3) popScale = 1.1 - 0.2 * ((dt - t2) / (t3 - t2));
        else if (dt < t4) popScale = 0.95 + 0.05 * ((dt - t3) / (t4 - t3));
        else popScale = 1.0;
      }

      ctx.globalAlpha = alpha;
      if (img) {
        const { w: iw, h: ih } = this.getImageLogicalSize(resolvedKey, img);
        if (iw > 2 || ih > 2) {
          const drawH = (ev.judgement === 0 ? 54 : 46) * csScale * this.scale * popScale;
          const drawW = drawH * (iw / Math.max(1, ih));
          const rot = tilt + counterRotAngle;
          if (rot !== 0) {
            ctx.save();
            ctx.translate(px, py + yOffset);
            ctx.rotate(rot);
            ctx.drawImage(img, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
            ctx.restore();
          } else {
            ctx.drawImage(img, px - drawW * 0.5, py + yOffset - drawH * 0.5, drawW, drawH);
          }
        }
      } else {
        ctx.save();
        ctx.translate(px, py + yOffset);
        if (tilt + counterRotAngle !== 0) ctx.rotate(tilt + counterRotAngle);
        ctx.fillStyle =
          ev.judgement === 300
            ? '#56B6C2'
            : ev.judgement === 100
              ? '#4ADE80'
              : ev.judgement === 50
                ? '#FBBF24'
                : '#F43F5E';
        ctx.font = `700 ${Math.max(12, Math.round(20 * csScale * this.scale * popScale))}px "JetBrains Mono", monospace`;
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

    // Optimized: pre-baked radial mask canvas + 4 solid edge rects eliminate full-screen CPU radial gradient every frame.
    const r = Math.max(24, Math.round((Math.min(w, h) * 0.22 * scaleMult) / 2) * 2);
    const outerR = Math.ceil(r * 1.42);
    const maskSz = outerR * 2;
    if (!this.flMaskCache || Math.abs(this.flMaskRadius - r) >= 4) {
      if (!this.flMaskCache) this.flMaskCache = document.createElement('canvas');
      this.flMaskCache.width = maskSz;
      this.flMaskCache.height = maskSz;
      this.flMaskRadius = r;
      const mctx = this.flMaskCache.getContext('2d');
      if (mctx) {
        mctx.clearRect(0, 0, maskSz, maskSz);
        const g = mctx.createRadialGradient(outerR, outerR, r * 0.5, outerR, outerR, r * 1.4);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(0.7, 'rgba(0,0,0,0.82)');
        g.addColorStop(1, 'rgba(0,0,0,0.98)');
        mctx.fillStyle = g;
        mctx.fillRect(0, 0, maskSz, maskSz);
      }
    }
    const lx = fx - outerR;
    const ly = fy - outerR;
    ctx.drawImage(this.flMaskCache, lx, ly);
    ctx.fillStyle = 'rgba(0,0,0,0.98)';
    if (ly > 0) ctx.fillRect(0, 0, w, ly);
    const by = ly + maskSz;
    if (by < h) ctx.fillRect(0, by, w, h - by);
    const topY = Math.max(0, ly);
    const midH = Math.min(h, by) - topY;
    if (midH > 0) {
      if (lx > 0) ctx.fillRect(0, topY, lx, midH);
      const rx = lx + maskSz;
      if (rx < w) ctx.fillRect(rx, topY, w - rx, midH);
    }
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
    const useLongTrail = Boolean(settings.longTrailEnabled);
    const longTrailLen = Math.max(256, Math.min(8192, settings.longTrailLength ?? 2048));
    const longTrailDensity = Math.max(0.2, Math.min(3.0, settings.longTrailDensity ?? 1.0));
    const maxTrail = Math.max(0, settings.cursorTrailLength);
    // Exact danser-go osucursor.go fadeTime: 300ms * (1 + (LongTrailLength - 2048) / 4096)
    const trailDurationMs = useLongTrail
      ? Math.max(50, 300 * (1 + (longTrailLen - 2048) / 4096))
      : maxTrail <= 0
        ? 0
        : 100 + Math.max(0, maxTrail - 18) * 6;
    // Exact osu!droid+ GameScene.java:3610-3616 getAutomaticCursorScale():
    const circleRadius = this.diff?.circleRadius ?? 32;
    const effCs = Math.max(1.3, this.diff?.cs ?? 4);
    const autoCursorMult = settings.automaticCursorSizing
      ? Math.max(0.15, 1 - (0.7 * (effCs - 4)) / 5)
      : 1.0;

    // 1. Multi-touch CursorTrails (with exact danser-go Long Trail support)
    let trailImg: ImageBitmap | HTMLImageElement | HTMLCanvasElement | undefined = this.skin.images['cursortrail'];
    if (useLongTrail && !trailImg) {
      if (!this.longTrailFallbackCanvas) {
        const c = document.createElement('canvas');
        c.width = 64;
        c.height = 64;
        const gctx = c.getContext('2d');
        if (gctx) {
          const grad = gctx.createRadialGradient(32, 32, 0, 32, 32, 32);
          grad.addColorStop(0, 'rgba(255,255,255,0.92)');
          grad.addColorStop(0.35, 'rgba(244,169,196,0.58)');
          grad.addColorStop(1, 'rgba(244,169,196,0)');
          gctx.fillStyle = grad;
          gctx.fillRect(0, 0, 64, 64);
        }
        this.longTrailFallbackCanvas = c;
      }
      trailImg = this.longTrailFallbackCanvas;
    }
    const rotateCursor = Boolean(this.skin.config.cursorRotate);
    const rotAngle = rotateCursor ? ((timeMs / 14000) * Math.PI * 2) % (Math.PI * 2) : 0;
    const rotateTrail = Boolean(this.skin.config.rotateCursorTrail);
    const hardRock = settings.mods.includes('HR');

    if (trailDurationMs > 0) {
      const getTrailAlpha = (ageMs: number): number => {
        if (useLongTrail) {
          // Exact osutrail.vsh: clamp((fadeTime - clock) / 3, 0, 1) where clock = 100ms units
          return Math.max(0, Math.min(1, (trailDurationMs - ageMs) / 300));
        }
        return Math.max(0, Math.min(1, 1 - ageMs / trailDurationMs));
      };

      const getTrailLogical = (): { w: number; h: number } => {
        if (this.skin.images['cursortrail']) {
          return this.getImageLogicalSize('cursortrail', this.skin.images['cursortrail']);
        }
        return { w: 32, h: 32 };
      };

      // Exact danser-go spacing in osu!px: width / 2.5 * 0.625 / LongTrailDensity
      const { w: logicalTW, h: logicalTH } = getTrailLogical();
      const longStepOsu = Math.max(1.8, (logicalTW / 2.5) * 0.625 / longTrailDensity);
      const tScale = settings.cursorSize * autoCursorMult * (this.skin.config.cursorSize ?? 1) * this.scale * 1.45;
      const drawW = logicalTW * tScale;
      const drawH = logicalTH * tScale;

      if (useRealReplay && this.replay) {
        const strokes = sampleReplayTrailStrokes(
          this.replay,
          timeMs,
          trailDurationMs,
          hardRock,
          this.map,
        );

        if (trailImg) {
          const stepPx = useLongTrail
            ? longStepOsu * this.scale
            : Math.max(5.5, Math.min(drawW, drawH) * 0.34);
          const alphaGain = useLongTrail ? 0.62 : 0.72;
          const maxStamps = useLongTrail ? Math.min(2048, longTrailLen) : 1200;
          let stampCount = 0;

          if (useLongTrail) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
          }

          for (let s = 0; s < strokes.length && stampCount < maxStamps; s++) {
            const pts = strokes[s].points;
            if (pts.length === 0) continue;
            for (let i = 0; i < pts.length && stampCount < maxStamps; i++) {
              const b = pts[i];
              const bx = this.osuToCanvasX(b.x);
              const by = this.osuToCanvasY(b.y);
              if (i === 0) {
                const age = getTrailAlpha(timeMs - b.time);
                if (age > 0.025) {
                  ctx.globalAlpha = age * alphaGain;
                  if (rotateTrail && rotAngle !== 0) {
                    ctx.save();
                    ctx.translate(bx, by);
                    ctx.rotate(rotAngle);
                    ctx.drawImage(trailImg, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
                    ctx.restore();
                  } else {
                    ctx.drawImage(trailImg, bx - drawW * 0.5, by - drawH * 0.5, drawW, drawH);
                  }
                  stampCount++;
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
              const steps = Math.max(1, Math.min(useLongTrail ? 64 : 28, Math.ceil(segLen / Math.max(1.5, stepPx))));
              for (let k = 1; k <= steps && stampCount < maxStamps; k++) {
                const t = k / steps;
                const px = ax + (bx - ax) * t;
                const py = ay + (by - ay) * t;
                const ptTime = a.time + (b.time - a.time) * t;
                const age = getTrailAlpha(timeMs - ptTime);
                if (age <= 0.025) continue;
                ctx.globalAlpha = age * alphaGain;
                if (rotateTrail && rotAngle !== 0) {
                  ctx.save();
                  ctx.translate(px, py);
                  ctx.rotate(rotAngle);
                  ctx.drawImage(trailImg, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
                  ctx.restore();
                } else {
                  ctx.drawImage(trailImg, px - drawW * 0.5, py - drawH * 0.5, drawW, drawH);
                }
                stampCount++;
              }
            }
          }

          if (useLongTrail) {
            ctx.restore();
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
              const age = getTrailAlpha(timeMs - b.time);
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
        if (updateAutoTrail) {
          const prev = this.autoTrail[this.autoTrail.length - 1];
          if (!prev || timeMs < prev.time || timeMs - prev.time > 200) {
            this.autoTrail.length = 0;
            this.autoTrail.push({ x: p.x, y: p.y, time: timeMs });
          } else {
            const dx = p.x - prev.x;
            const dy = p.y - prev.y;
            const distOsu = Math.hypot(dx, dy);
            if (useLongTrail) {
              // Exact danser-go osucursor.go dense distance-stepped interpolation
              if (distOsu >= longStepOsu) {
                const count = Math.min(80, Math.floor(distOsu / longStepOsu));
                for (let k = 1; k <= count; k++) {
                  const frac = (k * longStepOsu) / distOsu;
                  this.autoTrail.push({
                    x: prev.x + dx * frac,
                    y: prev.y + dy * frac,
                    time: prev.time + (timeMs - prev.time) * frac,
                  });
                }
              }
            } else if (distOsu > 1.5 || timeMs - prev.time > 14) {
              this.autoTrail.push({ x: p.x, y: p.y, time: timeMs });
            }
          }
          const maxPts = useLongTrail ? Math.min(2048, longTrailLen) : 600;
          let dropCount = 0;
          while (dropCount < this.autoTrail.length && timeMs - this.autoTrail[dropCount].time > trailDurationMs) {
            dropCount++;
          }
          if (this.autoTrail.length - dropCount > maxPts) {
            dropCount = this.autoTrail.length - maxPts;
          }
          if (dropCount > 0) this.autoTrail.splice(0, dropCount);
        }

        if (trailImg) {
          const alphaGain = useLongTrail ? 0.62 : 0.7;
          if (useLongTrail) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
          }
          for (let i = 0; i < this.autoTrail.length; i++) {
            const pt = this.autoTrail[i];
            const age = getTrailAlpha(timeMs - pt.time);
            if (age <= 0.025) continue;
            const sx = this.osuToCanvasX(pt.x);
            const sy = this.osuToCanvasY(pt.y);
            ctx.globalAlpha = age * alphaGain;
            if (rotateTrail && rotAngle !== 0) {
              ctx.save();
              ctx.translate(sx, sy);
              ctx.rotate(rotAngle);
              ctx.drawImage(trailImg, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
              ctx.restore();
            } else {
              ctx.drawImage(trailImg, sx - drawW * 0.5, sy - drawH * 0.5, drawW, drawH);
            }
          }
          if (useLongTrail) {
            ctx.restore();
          }
          ctx.globalAlpha = 1;
        } else if (this.autoTrail.length >= 2) {
          ctx.lineCap = 'round';
          ctx.strokeStyle = '#F4A9C4';
          const wBase = 8.5 * settings.cursorSize * autoCursorMult * this.scale;
          for (let i = 1; i < this.autoTrail.length; i++) {
            const a = this.autoTrail[i - 1];
            const b = this.autoTrail[i];
            const age = getTrailAlpha(timeMs - b.time);
            if (age <= 0.03) continue;
            ctx.globalAlpha = age * 0.52;
            ctx.lineWidth = Math.max(1, age * wBase);
            ctx.beginPath();
            ctx.moveTo(this.osuToCanvasX(a.x), this.osuToCanvasY(a.y));
            ctx.lineTo(this.osuToCanvasX(b.x), this.osuToCanvasY(b.y));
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
          hasVel: false,
          stretch: 0,
          angle: 0,
          hasAngle: false,
          history: [],
        };
        this.pointerMotionMap.set(p.id, mot);
      } else if (!skipMotionUpdate) {
        // Exact osu!droid+ CursorEntity.java:516-594 updateCursorDeformation()
        const dtMs = timeMs - mot.lastTime;
        const dtSec = dtMs / 1000;
        const jumpDist = Math.hypot(cx - mot.lastX, cy - mot.lastY);
        const refW = Math.max(1, ctx.canvas.width || 1280);
        if (dtSec <= 0 || dtSec > 0.5 || jumpDist > refW * 0.45) {
          mot.vx = 0;
          mot.vy = 0;
          mot.hasVel = false;
          mot.stretch = 0;
          mot.hasAngle = false;
          mot.history.length = 0;
        } else {
          const vx = (cx - mot.lastX) / dtSec;
          const vy = (cy - mot.lastY) / dtSec;
          const speed = Math.hypot(vx, vy);
          if (!Number.isFinite(speed) || speed > refW * 40) {
            mot.vx = 0;
            mot.vy = 0;
            mot.hasVel = false;
            mot.stretch = 0;
            mot.hasAngle = false;
          } else {
            const normSpeed = speed / refW;
            let targetStretch = Math.min(1, Math.max(0, (normSpeed - 0.12) / 3.2)) * 0.34;
            if (mot.hasVel && speed > 1) {
              const ax = (vx - mot.vx) / dtSec;
              const ay = (vy - mot.vy) / dtSec;
              const along = (ax * vx + ay * vy) / speed;
              const normAccel = along / (refW * 12);
              if (normAccel >= 0) {
                targetStretch += Math.min(1, normAccel) * 0.14;
              } else {
                targetStretch -= Math.min(1, -normAccel) * 0.24;
              }
            }
            if (speed > 1) {
              const angle = Math.atan2(vy, vx);
              if (!mot.hasAngle) {
                mot.angle = angle;
                mot.hasAngle = true;
              } else {
                let delta = angle - mot.angle;
                while (delta > Math.PI) delta -= Math.PI * 2;
                while (delta < -Math.PI) delta += Math.PI * 2;
                mot.angle += delta * (1 - Math.exp(-dtSec * 24));
              }
              mot.vx = vx;
              mot.vy = vy;
              mot.hasVel = true;
            } else {
              mot.hasVel = false;
            }
            targetStretch = Math.max(-0.26, Math.min(0.38, targetStretch));
            mot.stretch += (targetStretch - mot.stretch) * (1 - Math.exp(-dtSec * 22));
            if (Math.abs(mot.stretch) < 0.001) mot.stretch = 0;
          }
          mot.history.push({ x: cx, y: cy, time: timeMs });
          while (mot.history.length > 0 && (mot.history.length > 32 || timeMs - mot.history[0].time > 45)) {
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

      // Exact osu!droid+ CursorEntity.java:53-56, 448-493 Cursor Ripple:
      // 700ms duration, linear scale 0.2 -> 1.6, linear alpha 0.7 -> 0, uses hitcircleoverlay
      if (useRipple) {
        const dtDown = timeMs - p.lastDownTime;
        if (dtDown >= 0 && dtDown < 700) {
          const rp = dtDown / 700;
          const rSize = drawW * (0.2 + 1.4 * rp);
          ctx.globalAlpha = visAlpha * 0.7 * (1 - rp);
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

      // Exact Wieku/danser-go Cursor Motion Blur (app/ffmpeg/weights.go + assets/shaders/blend.fsh):
      // BlendFrames = 16 across recommended 1.5x shutter (25ms), gauss(t) = exp(-(2*(t-1))^2),
      // w_i = 1.0 + ease(t_i) * 100 normalized to sum=1, accumulated additively on scratch buffer.
      let drewMotionBlurredCursor = false;
      const cursorImgReady = Boolean(
        cursorImg &&
          (cursorImg instanceof HTMLImageElement
            ? cursorImg.complete && cursorImg.naturalWidth > 0 && cursorImg.naturalHeight > 0
            : cursorImg.width > 0 && cursorImg.height > 0),
      );
      if (
        useMotionBlur &&
        cursorImg &&
        cursorImgReady &&
        Number.isFinite(cx) &&
        Number.isFinite(cy) &&
        Number.isFinite(drawW) &&
        Number.isFinite(drawH) &&
        drawW > 1 &&
        drawH > 1
      ) {
        const blurSamples = 16;
        const shutterMs = 25; // 16.6667ms * 1.5 recommended ratio from danser-go recording.go
        const estTravel = Math.hypot(mot.vx * (shutterMs / 1000), mot.vy * (shutterMs / 1000));
        if (Number.isFinite(estTravel) && estTravel > Math.max(2, 2.5 * this.scale)) {
          if (!this.danserBlurWeights16) {
            const raw: number[] = [];
            let wSum = 0;
            const gaussMult = 2.0;
            for (let sIdx = 0; sIdx < blurSamples; sIdx++) {
              const t = sIdx / (blurSamples - 1);
              const g = Math.exp(-Math.pow(gaussMult * (t - 1), 2));
              const w = 1.0 + g * 100;
              raw.push(w);
              wSum += w;
            }
            this.danserBlurWeights16 = raw.map((w) => w / wSum);
          }
          const weights = this.danserBlurWeights16;

          // Sample curved path across [timeMs - shutterMs, timeMs]
          const samplePts: Array<{ x: number; y: number }> = [];
          let minX = cx;
          let maxX = cx;
          let minY = cy;
          let maxY = cy;
          const hist = mot.history;
          for (let sIdx = 0; sIdx < blurSamples; sIdx++) {
            const tFrac = sIdx / (blurSamples - 1);
            const targetT = timeMs - shutterMs * (1 - tFrac);
            let sxPt = cx;
            let syPt = cy;
            if (hist.length >= 2 && targetT >= hist[0].time) {
              let found = false;
              for (let hIdx = hist.length - 1; hIdx >= 1; hIdx--) {
                const a = hist[hIdx - 1];
                const b = hist[hIdx];
                if (targetT >= a.time && targetT <= b.time) {
                  const span = Math.max(0.001, b.time - a.time);
                  const u = Math.max(0, Math.min(1, (targetT - a.time) / span));
                  sxPt = a.x + (b.x - a.x) * u;
                  syPt = a.y + (b.y - a.y) * u;
                  found = true;
                  break;
                }
              }
              if (!found) {
                const last = hist[hist.length - 1];
                sxPt = last.x;
                syPt = last.y;
              }
            } else {
              const dtBack = (timeMs - targetT) / 1000;
              sxPt = cx - mot.vx * dtBack;
              syPt = cy - mot.vy * dtBack;
            }
            if (!Number.isFinite(sxPt) || !Number.isFinite(syPt)) {
              sxPt = cx;
              syPt = cy;
            }
            samplePts.push({ x: sxPt, y: syPt });
            if (sxPt < minX) minX = sxPt;
            if (sxPt > maxX) maxX = sxPt;
            if (syPt < minY) minY = syPt;
            if (syPt > maxY) maxY = syPt;
          }

          const pad = Math.ceil(Math.max(drawW, drawH) * 0.72) + 4;
          const bw = Math.min(1024, Math.max(16, Math.ceil(maxX - minX + pad * 2)));
          const bh = Math.min(1024, Math.max(16, Math.ceil(maxY - minY + pad * 2)));
          const ox = minX - pad;
          const oy = minY - pad;
          if (
            typeof document !== 'undefined' &&
            bw < 1024 &&
            bh < 1024 &&
            Number.isFinite(ox) &&
            Number.isFinite(oy)
          ) {
            if (!this.cursorBlurCanvas) {
              this.cursorBlurCanvas = document.createElement('canvas');
              this.cursorBlurCtx = this.cursorBlurCanvas.getContext('2d');
            }
            const bc = this.cursorBlurCanvas;
            const bctx = this.cursorBlurCtx;
            if (bctx) {
              if (bc.width < bw || bc.height < bh) {
                bc.width = Math.max(bc.width, bw);
                bc.height = Math.max(bc.height, bh);
              }
              bctx.save();
              bctx.setTransform(1, 0, 0, 1, 0, 0);
              bctx.clearRect(0, 0, bw, bh);
              bctx.globalCompositeOperation = 'lighter';
              for (let sIdx = 0; sIdx < blurSamples; sIdx++) {
                const sp = samplePts[sIdx];
                bctx.globalAlpha = Math.max(0, Math.min(1, weights[sIdx]));
                const lx = sp.x - ox;
                const ly = sp.y - oy;
                if (rotateCursor && rotAngle !== 0) {
                  bctx.save();
                  bctx.translate(lx, ly);
                  bctx.rotate(rotAngle);
                  bctx.drawImage(cursorImg, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
                  bctx.restore();
                } else {
                  bctx.drawImage(cursorImg, lx - drawW * 0.5, ly - drawH * 0.5, drawW, drawH);
                }
              }
              bctx.restore();
              ctx.globalAlpha = Math.max(0, Math.min(1, visAlpha));
              ctx.drawImage(bc, 0, 0, bw, bh, ox, oy, bw, bh);
              drewMotionBlurredCursor = true;
            }
          }
        }
      }

      const stretchAmt = useSquashStretch && Math.abs(mot.stretch) > 0.001 ? mot.stretch : 0;
      const sx = 1 + stretchAmt;
      const sy = Math.max(0.55, 1 - stretchAmt * 0.55);

      if (cursorImg && cursorImgReady) {
        if (!drewMotionBlurredCursor) {
          ctx.globalAlpha = Math.max(0, Math.min(1, visAlpha));
          if (rotateCursor || stretchAmt !== 0) {
            ctx.save();
            ctx.translate(cx, cy);
            if (stretchAmt !== 0) {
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
        }
        const cursorMidReady = Boolean(
          cursorMidImg &&
            (cursorMidImg instanceof HTMLImageElement
              ? cursorMidImg.complete && cursorMidImg.naturalWidth > 0 && cursorMidImg.naturalHeight > 0
              : cursorMidImg.width > 0 && cursorMidImg.height > 0),
        );
        if (cursorMidImg && cursorMidReady) {
          ctx.globalAlpha = Math.max(0, Math.min(1, visAlpha));
          const logicalM = this.getImageLogicalSize('cursormiddle', cursorMidImg);
          const mw = logicalM.w * mult;
          const mh = logicalM.h * mult;
          if (Number.isFinite(mw) && Number.isFinite(mh) && mw > 0 && mh > 0) {
            ctx.drawImage(cursorMidImg, cx - mw * 0.5, cy - mh * 0.5, mw, mh);
          }
        }
        ctx.globalAlpha = 1;
      } else {
        const ringColor = p.id === 0 ? '#F4A9C4' : pidColor(p.id);
        const r = Math.max(8, drawW * 0.34);
        ctx.save();
        ctx.globalAlpha = visAlpha;
        ctx.translate(cx, cy);
        if (stretchAmt !== 0) {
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
      else if (ch === 'd' || ch === 'D') key = 'score-d';
      else if (ch === 'p' || ch === 'P') key = 'score-p';
      else if (ch >= '0' && ch <= '9') key = this.skin.images[`${prefix}-${ch}`] ? `${prefix}-${ch}` : `score-${ch}`;
      const im = key
        ? this.skin.images[key] ?? (key === 'score-d' || key === 'score-p' ? getBundledClientImage(key, this.onAssetReady) : undefined)
        : undefined;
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

  private stepOdometerSlot(
    key: string,
    slotFromRight: number,
    targetDigit: number,
    tauMs = 88,
  ): number {
    let entry = this.odometerReels.get(key);
    if (!entry) {
      entry = { vals: [], initialized: false };
      this.odometerReels.set(key, entry);
    }
    while (entry.vals.length <= slotFromRight) entry.vals.push(targetDigit);
    if (this.odoDidSeek || !entry.initialized) {
      entry.vals[slotFromRight] = targetDigit;
      return targetDigit;
    }
    const baseCurr = ((entry.vals[slotFromRight] % 10) + 10) % 10;
    let diff = targetDigit - baseCurr;
    if (diff > 5) diff -= 10;
    else if (diff < -5) diff += 10;
    if (Math.abs(diff) < 0.004) {
      entry.vals[slotFromRight] = targetDigit;
      return targetDigit;
    }
    const next = baseCurr + diff * (1 - Math.exp(-this.odoFrameDt / tauMs));
    const wrapped = ((next % 10) + 10) % 10;
    entry.vals[slotFromRight] = wrapped;
    return wrapped;
  }

  /**
   * Draws a string with true tosu/odometer.js vertical rolling reels for every digit 0-9.
   * Non-digit characters (spaces, '.', ',', '%', 'x', 'pp', 'UR', 'ms') remain rock-steady.
   * Idle digits skip clipping completely for sharpness & low CPU overhead.
   */
  private drawOdometerText(
    ctx: CanvasRenderingContext2D,
    reelKey: string,
    text: string,
    x: number,
    y: number,
    fontPx: number,
    align: 'left' | 'right' | 'center' = 'left',
    baseline: 'top' | 'middle' | 'bottom' | 'alphabetic' = 'alphabetic',
    tauMs = 88,
  ): number {
    const n = text.length;
    if (n === 0) return 0;

    // Assign right-to-left digit indices & compute fixed tabular advance widths
    const digitW = ctx.measureText('0').width;
    let totalW = 0;
    let digitSlot = 0;
    for (let i = n - 1; i >= 0; i--) {
      const code = text.charCodeAt(i);
      if (code >= 48 && code <= 57) {
        this.tmpOdoDigits[i] = digitSlot++;
        totalW += digitW;
      } else {
        this.tmpOdoDigits[i] = -1;
        totalW += ctx.measureText(text[i]).width;
      }
    }

    const startX = align === 'right' ? x - totalW : align === 'center' ? x - totalW * 0.5 : x;
    const clipH = Math.max(8, fontPx * 1.18);
    // Compute vertical top of the digit reel box based on baseline
    let slotTop = y;
    let drawBaseY = y;
    if (baseline === 'middle') {
      slotTop = y - clipH * 0.5;
      drawBaseY = y;
    } else if (baseline === 'bottom') {
      slotTop = y - clipH;
      drawBaseY = y;
    } else if (baseline === 'alphabetic') {
      slotTop = y - fontPx * 0.88;
      drawBaseY = y;
    } else {
      // 'top'
      slotTop = y - fontPx * 0.08;
      drawBaseY = y;
    }

    const prevAlign = ctx.textAlign;
    const prevBaseline = ctx.textBaseline;
    const baseAlpha = ctx.globalAlpha;
    ctx.textAlign = 'center';
    ctx.textBaseline = baseline;

    let curX = startX;
    for (let i = 0; i < n; i++) {
      const ch = text[i];
      const slotIdx = this.tmpOdoDigits[i];
      if (slotIdx < 0) {
        const w = ctx.measureText(ch).width;
        ctx.fillText(ch, curX + w * 0.5, drawBaseY);
        curX += w;
        continue;
      }

      const targetDigit = text.charCodeAt(i) - 48;
      const reelVal = this.stepOdometerSlot(reelKey, slotIdx, targetDigit, tauMs);
      const val = ((reelVal % 10) + 10) % 10;
      const d0 = Math.floor(val) % 10;
      const d1 = (d0 + 1) % 10;
      const frac = val - Math.floor(val);
      const cx = curX + digitW * 0.5;

      if (frac <= 0.01 || frac >= 0.99) {
        ctx.fillText(String(frac >= 0.99 ? d1 : d0), cx, drawBaseY);
      } else {
        ctx.save();
        ctx.beginPath();
        ctx.rect(curX - 1, slotTop, digitW + 2, clipH);
        ctx.clip();
        ctx.globalAlpha = baseAlpha * Math.max(0, Math.pow(1 - frac, 1.45));
        ctx.fillText(String(d0), cx, drawBaseY - frac * clipH);
        ctx.globalAlpha = baseAlpha * Math.min(1, Math.pow(frac, 1.45));
        ctx.fillText(String(d1), cx, drawBaseY + (1 - frac) * clipH);
        ctx.restore();
      }
      curX += digitW;
    }

    const entry = this.odometerReels.get(reelKey);
    if (entry) entry.initialized = true;

    ctx.globalAlpha = baseAlpha;
    ctx.textAlign = prevAlign;
    ctx.textBaseline = prevBaseline;
    return totalW;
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
    tintCss?: string,
    reelKey?: string,
    reelTauMs = 82,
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

    if (reelKey) {
      let digitSlot = 0;
      for (let i = text.length - 1; i >= 0; i--) {
        const code = text.charCodeAt(i);
        this.tmpOdoDigits[i] = code >= 48 && code <= 57 ? digitSlot++ : -1;
      }
    }

    const baseAlpha = ctx.globalAlpha;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const cellW = this.tmpWidths[i];
      const im = this.tmpImgs[i]!;
      const glyphKey =
        ch === '.'
          ? this.skin.images[`${prefix}-dot`] ? `${prefix}-dot` : 'score-dot'
          : ch === ','
            ? this.skin.images[`${prefix}-comma`] ? `${prefix}-comma` : 'score-comma'
            : ch === '%'
              ? this.skin.images[`${prefix}-percent`] ? `${prefix}-percent` : 'score-percent'
              : ch === 'x' || ch === 'X'
                ? this.skin.images[`${prefix}-x`] ? `${prefix}-x` : 'score-x'
                : ch === 'd' || ch === 'D'
                  ? 'score-d'
                  : ch === 'p' || ch === 'P'
                    ? 'score-p'
                    : this.skin.images[`${prefix}-${ch}`] ? `${prefix}-${ch}` : `score-${ch}`;

      const drawGlyph = (img: ImageBitmap | HTMLImageElement, gKey: string, dy: number) => {
        const { w: iw, h: ih } = this.getImageLogicalSize(gKey, img);
        const naturalW = height * (iw / Math.max(1, ih));
        const drawX = curX + (cellW - naturalW) * 0.5;
        if (tintCss) {
          this.drawTintedImage(ctx, img, drawX, dy, naturalW, height, tintCss);
        } else {
          ctx.drawImage(img, drawX, dy, naturalW, height);
        }
      };

      const slotIdx = reelKey ? this.tmpOdoDigits[i] : -1;
      if (reelKey && slotIdx >= 0) {
        const targetDigit = text.charCodeAt(i) - 48;
        const reelVal = this.stepOdometerSlot(reelKey, slotIdx, targetDigit, reelTauMs);
        const val = ((reelVal % 10) + 10) % 10;
        const d0 = Math.floor(val) % 10;
        const d1 = (d0 + 1) % 10;
        const frac = val - Math.floor(val);
        if (frac <= 0.01 || frac >= 0.99) {
          const dk = frac >= 0.99 ? d1 : d0;
          const k = this.skin.images[`${prefix}-${dk}`] ? `${prefix}-${dk}` : `score-${dk}`;
          const imgD = this.skin.images[k] ?? im;
          drawGlyph(imgD, k, y);
        } else {
          const k0 = this.skin.images[`${prefix}-${d0}`] ? `${prefix}-${d0}` : `score-${d0}`;
          const k1 = this.skin.images[`${prefix}-${d1}`] ? `${prefix}-${d1}` : `score-${d1}`;
          const im0 = this.skin.images[k0] ?? im;
          const im1 = this.skin.images[k1] ?? im;
          ctx.save();
          ctx.beginPath();
          ctx.rect(curX - 2, y - 1, cellW + 4, height + 2);
          ctx.clip();
          ctx.globalAlpha = baseAlpha * Math.max(0, Math.pow(1 - frac, 1.45));
          drawGlyph(im0, k0, y - frac * height);
          ctx.globalAlpha = baseAlpha * Math.min(1, Math.pow(frac, 1.45));
          drawGlyph(im1, k1, y + (1 - frac) * height);
          ctx.restore();
        }
      } else {
        drawGlyph(im, glyphKey, y);
      }
      curX += cellW - overlap;
    }

    if (reelKey) {
      const entry = this.odometerReels.get(reelKey);
      if (entry) entry.initialized = true;
    }
    ctx.globalAlpha = baseAlpha;
    return { drawn: true, left: startLeft, width: measured.width };
  }

  private computeGradeKey(state: ActiveGameplayState, mods: string[]): string {
    const total = state.count300 + state.count100 + state.count50 + state.countMiss;
    const silver = mods.includes('HD') || mods.includes('FL') || mods.includes('TC');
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
    const flRaw = Math.max(1.02, Math.min(1.2, 1.2 - 0.2 * ((settings.modSettings?.flSizeMultiplier ?? 1.0) - 1)));
    const flMult = settings.modSettings?.flComboBasedSize === false ? 1 + (flRaw - 1) / 5 : flRaw;
    const flFinal = settings.mods.includes('FR') ? 1 + (flMult - 1) / 2 : flMult;
    const hdMult = settings.mods.includes('HD')
      ? settings.modSettings?.hdOnlyFadeApproach ? 1.03 : 1.06
      : 1;
    const modBonus =
      hdMult *
      (settings.mods.includes('HR') ? 1.04 : 1) *
      (settings.mods.includes('FL') ? flFinal : 1);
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

  private estimateTosuStats(
    lastJudgIdx: number,
    state: ActiveGameplayState,
    settings: RenderSettings,
    useRealReplay: boolean,
  ): { livePp: number; fcPp: number; sr: number } {
    if (!this.map || !this.diff) return { livePp: 0, fcPp: 0, sr: 0 };
    const totalObjs = Math.max(1, this.map.hitObjects.length);
    const drainSec = Math.max(
      10,
      ((this.map.hitObjects[totalObjs - 1]?.endTime ?? this.map.metadata.duration) -
        (this.map.hitObjects[0]?.time ?? 0)) /
        1000 /
        this.diff.speedMultiplier,
    );
    const nps = totalObjs / drainSec;
    const sr = Math.max(
      1.2,
      Math.min(11.5, 1.45 * Math.pow(nps, 0.56) * (0.88 + this.diff.cs * 0.03) * (0.9 + this.diff.od * 0.02)),
    );
    const livePp = this.estimateLivePp(lastJudgIdx, state, settings, useRealReplay);
    const baseMaxPp = Math.pow(Math.max(0.5, 5 * Math.max(1, sr / 0.0675) - 4), 2.2) / 10000;
    const flRaw = Math.max(1.02, Math.min(1.2, 1.2 - 0.2 * ((settings.modSettings?.flSizeMultiplier ?? 1.0) - 1)));
    const flMult = settings.modSettings?.flComboBasedSize === false ? 1 + (flRaw - 1) / 5 : flRaw;
    const flFinal = settings.mods.includes('FR') ? 1 + (flMult - 1) / 2 : flMult;
    const hdMult = settings.mods.includes('HD')
      ? settings.modSettings?.hdOnlyFadeApproach ? 1.03 : 1.06
      : 1;
    const modBonus =
      hdMult *
      (settings.mods.includes('HR') ? 1.04 : 1) *
      (settings.mods.includes('FL') ? flFinal : 1);
    const replayTargetPp =
      useRealReplay && this.replay && this.replay.scoreId
        ? this.leaderboardScores.find((s) => s.scoreId === this.replay?.scoreId)?.pp
        : undefined;
    const noMissDenom = Math.max(1, state.count300 + state.count100 + state.count50 + state.countMiss);
    const fcAcc = (state.count300 + state.countMiss + state.count100 / 3 + state.count50 / 6) / noMissDenom;
    const fcPp = replayTargetPp && replayTargetPp > 0
      ? Math.max(livePp, replayTargetPp * Math.pow(Math.max(0.1, fcAcc / Math.max(0.25, state.accuracy)), 2.2))
      : Math.max(0, baseMaxPp * modBonus * Math.pow(Math.max(0.1, fcAcc), 4.2));
    return { livePp, fcPp, sr };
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
    frameDt = 16,
    didSeek = false,
  ): void {
    // Authentic 1280x720 virtual coordinate system (Config.RES_HEIGHT = 720, GameplayHUD.kt)
    const hudScale = Math.min(w / 1280, h / 720);
    const preset = resolveHudPreset(settings);
    if (preset === 'off') return;

    const firstObjTime = this.map?.hitObjects[0]?.time ?? 0;
    const lastObjEndTime = this.map?.hitObjects[this.map.hitObjects.length - 1]?.endTime ?? this.map?.metadata.duration ?? 1;
    this.odoFrameDt = frameDt;
    this.odoDidSeek = didSeek;

    // Smooth wall-clock preset switch enter animation (works even while paused!)
    const wallNow = typeof performance !== 'undefined' ? performance.now() : timeMs;
    const wallDt = this.hudEnterLastWallMs > 0 ? Math.min(80, Math.max(1, wallNow - this.hudEnterLastWallMs)) : 16;
    this.hudEnterLastWallMs = wallNow;
    if (!this.lastHudPresetSeen) {
      this.lastHudPresetSeen = preset;
      this.hudEnterAnim = 1;
    } else if (this.lastHudPresetSeen !== preset) {
      this.lastHudPresetSeen = preset;
      this.hudEnterAnim = 0;
    } else if (this.hudEnterAnim < 1) {
      this.hudEnterAnim = Math.min(1, this.hudEnterAnim + wallDt / 280);
    }
    const enterEase = 1 - Math.pow(1 - this.hudEnterAnim, 3);

    // Smooth springy K1/K2 press interpolation & tap count pop (shared by SimpleOverlay & drawKeyOverlay)
    if (didSeek) {
      this.k1PressAnim = state.k1Pressed ? 1 : 0;
      this.k2PressAnim = state.k2Pressed ? 1 : 0;
      this.prevK1CountVal = state.k1Count;
      this.prevK2CountVal = state.k2Count;
      this.k1CountPulse = 0;
      this.k2CountPulse = 0;
    } else {
      const k1Rate = state.k1Pressed ? 38 : 115;
      const k2Rate = state.k2Pressed ? 38 : 115;
      this.k1PressAnim += ((state.k1Pressed ? 1 : 0) - this.k1PressAnim) * (1 - Math.exp(-frameDt / k1Rate));
      this.k2PressAnim += ((state.k2Pressed ? 1 : 0) - this.k2PressAnim) * (1 - Math.exp(-frameDt / k2Rate));
      this.k1CountPulse *= Math.exp(-frameDt / 130);
      this.k2CountPulse *= Math.exp(-frameDt / 130);
      if (state.k1Count > this.prevK1CountVal) this.k1CountPulse = 1;
      if (state.k2Count > this.prevK2CountVal) this.k2CountPulse = 1;
      this.prevK1CountVal = state.k1Count;
      this.prevK2CountVal = state.k2Count;
    }

    // Shared smooth raw UR / song progress / BPM values for all presets
    const rawSongProg = Math.max(0, Math.min(1, state.time / Math.max(1, lastObjEndTime)));
    const rawLinearProg = state.time < firstObjTime && firstObjTime > 0
      ? Math.max(0, Math.min(1, state.time / Math.max(1, firstObjTime)))
      : Math.max(0, Math.min(1, (state.time - firstObjTime) / Math.max(1, lastObjEndTime - firstObjTime)));
    const sharedJudgEv = lastJudgIdx >= 0 ? this.judgementEvents[lastJudgIdx] : null;
    const sharedN = sharedJudgEv?.hitCount ?? 0;
    const sharedMean = sharedJudgEv?.offsetMean ?? 0;
    const sharedVar = sharedN > 1 ? (sharedJudgEv?.offsetM2 ?? 0) / sharedN : 0;
    const rawUr = Math.sqrt(Math.max(0, sharedVar)) * 10;

    if (didSeek) {
      this.displaySongProg = rawSongProg;
      this.displayLinearProg = rawLinearProg;
      this.displayUr = rawUr;
      this.displayAvgOffset = sharedMean;
      this.displayTps = this.tapsPerSec;
    } else {
      const progLerp = 1 - Math.exp(-frameDt / 140);
      const statLerp = 1 - Math.exp(-frameDt / 160);
      this.displaySongProg += (rawSongProg - this.displaySongProg) * progLerp;
      this.displayLinearProg += (rawLinearProg - this.displayLinearProg) * progLerp;
      this.displayUr += (rawUr - this.displayUr) * statLerp;
      this.displayAvgOffset += (sharedMean - this.displayAvgOffset) * statLerp;
      this.displayTps += (this.tapsPerSec - this.displayTps) * (1 - Math.exp(-frameDt / 180));
    }

    // Full-screen standalone tosuapp/counters HUD presets (every tosu-* preset replaces base HUD 100%)
    if (isTosuFullHudPreset(preset) && this.map && this.diff) {
      const tosu = this.estimateTosuStats(lastJudgIdx, state, settings, useRealReplay);
      const effTrackRate = calculateEffectiveTrackRate(
        settings.mods,
        settings.modSettings,
        state.time,
        firstObjTime,
        lastObjEndTime,
      );
      let beatLen = 60000 / Math.max(40, this.map.metadata.bpmMain || 120);
      for (let t = 0; t < this.map.timingPoints.length; t++) {
        const tp = this.map.timingPoints[t];
        if (tp.time <= state.time && tp.uninherited && tp.beatLength > 0) beatLen = tp.beatLength;
        else if (tp.time > state.time) break;
      }
      const effBeatMs = Math.max(120, beatLen / Math.max(0.25, effTrackRate));
      const rawBpmNow = 60000 / effBeatMs;

      if (didSeek) {
        this.displayPp = tosu.livePp;
        this.displayFcPp = tosu.fcPp;
        this.displaySr = tosu.sr;
        this.displayBpm = rawBpmNow;
        this.prevRoundedPp = Math.round(tosu.livePp);
      } else {
        this.displayPp += (tosu.livePp - this.displayPp) * (1 - Math.exp(-frameDt / 180));
        this.displayFcPp += (tosu.fcPp - this.displayFcPp) * (1 - Math.exp(-frameDt / 220));
        this.displaySr += (tosu.sr - this.displaySr) * (1 - Math.exp(-frameDt / 200));
        this.displayBpm += (rawBpmNow - this.displayBpm) * (1 - Math.exp(-frameDt / 180));
        const curRoundedPp = Math.round(this.displayPp);
        if (curRoundedPp > this.prevRoundedPp + 1) this.displayPpPulse = Math.min(1, this.displayPpPulse + 0.55);
        this.prevRoundedPp = curRoundedPp;
      }

      // Smooth average hit error triangle indicator for UR meters
      const maxWin = this.diff.hitWindow50 || 140;
      let wSum = 0;
      let wTot = 0;
      for (let i = 0; i < state.recentHitOffsets.length; i++) {
        const ev = state.recentHitOffsets[i];
        if (ev.judgement === 0) continue;
        const age = 1 - Math.max(0, state.time - ev.time) / 3200;
        if (age <= 0.02) continue;
        wSum += Math.max(-1, Math.min(1, ev.offset / maxWin)) * age;
        wTot += age;
      }
      if (wTot > 0.1) {
        const targetFrac = wSum / wTot;
        if (didSeek || !this.hasErrorAvgInit) {
          this.displayErrorAvgFrac = targetFrac;
          this.hasErrorAvgInit = true;
        } else {
          this.displayErrorAvgFrac += (targetFrac - this.displayErrorAvgFrac) * (1 - Math.exp(-frameDt / 130));
        }
      }

      const gradeRaw = this.computeGradeKey(state, settings.mods)
        .replace('ranking-', '')
        .replace('-small', '')
        .toUpperCase();
      const gradeText = gradeRaw.replace('X', 'SS').replace('H', '');
      if (this.prevGradeRaw !== gradeRaw) {
        if (this.prevGradeRaw && !didSeek) this.rankPopAnim = 1;
        this.prevGradeRaw = gradeRaw;
      }
      const targetRankRgb: [number, number, number] =
        preset === 'tosu-simplistic'
          ? (gradeRaw === 'XH' || gradeRaw === 'SH' ? [224, 224, 224]
            : gradeRaw === 'X' || gradeRaw === 'S' ? [214, 194, 83]
            : gradeRaw === 'A' ? [126, 214, 83]
            : gradeRaw === 'B' ? [83, 212, 214]
            : gradeRaw === 'C' ? [214, 83, 142]
            : [240, 72, 72])
          : (gradeRaw === 'XH' || gradeRaw === 'SH' ? [228, 228, 228]
            : gradeRaw === 'X' || gradeRaw === 'S' ? [255, 251, 139]
            : gradeRaw === 'A' ? [157, 249, 170]
            : gradeRaw === 'B' ? [157, 172, 249]
            : gradeRaw === 'C' ? [237, 157, 249]
            : [249, 157, 157]);
      if (didSeek || this.hudEnterAnim === 0) {
        this.displayRankR = targetRankRgb[0];
        this.displayRankG = targetRankRgb[1];
        this.displayRankB = targetRankRgb[2];
      } else {
        const rcLerp = 1 - Math.exp(-frameDt / 200);
        this.displayRankR += (targetRankRgb[0] - this.displayRankR) * rcLerp;
        this.displayRankG += (targetRankRgb[1] - this.displayRankG) * rcLerp;
        this.displayRankB += (targetRankRgb[2] - this.displayRankB) * rcLerp;
      }
      const smoothRankColor = `rgb(${Math.round(this.displayRankR)},${Math.round(this.displayRankG)},${Math.round(this.displayRankB)})`;
      const fcPillTarget = state.countMiss >= 1 ? 1 : 0;
      if (didSeek) this.simplisticFcPillAnim = fcPillTarget;
      else this.simplisticFcPillAnim += (fcPillTarget - this.simplisticFcPillAnim) * (1 - Math.exp(-frameDt / 160));

      const playerName = useRealReplay && this.replay ? this.replay.playerName : 'Autoplay';
      const liveScoreId = this.replay?.scoreId ?? '';
      const lbKey = `${this.leaderboardScores.length}:${liveScoreId}`;
      if (this.leaderboardCacheKey !== lbKey) {
        this.leaderboardCacheKey = lbKey;
        const opp: Array<{ scoreId: string; name: string; score: number; combo: number; scoreLabel: string; avatarUrl?: string }> = [];
        for (let sIdx = 0; sIdx < this.leaderboardScores.length; sIdx++) {
          const sc = this.leaderboardScores[sIdx];
          if (liveScoreId && sc.scoreId === liveScoreId) continue;
          opp.push({
            scoreId: sc.scoreId,
            name: sc.username,
            score: sc.score,
            combo: sc.combo,
            scoreLabel: sc.score.toLocaleString('en-US'),
            avatarUrl: sc.avatarUrl,
          });
        }
        opp.sort((a, b) => b.score - a.score);
        this.leaderboardSortedOpponents = opp;
      }

      if (preset.startsWith('ord-') || preset.startsWith('dr-')) {
        const ordCtx = {
          ctx,
          w,
          h,
          preset,
          map: this.map,
          diff: this.diff,
          settings,
          state,
          playerName,
          bgImage: this.bgImage,
          playerAvatarImg: this.playerAvatarImg,
          playerAvatarUrl: this.playerAvatarUrl || undefined,
          onAssetReady: this.onAssetReady,
          lastJudgIdx,
          recentHits: state.recentHitOffsets,
          leaderboardOpponents: this.leaderboardSortedOpponents,
          k1Segments: this.k1Segments,
          k2Segments: this.k2Segments,
          frameDt,
          didSeek,
          enterEase,
          firstObjTime,
          lastObjEndTime,
          displayHp: this.displayHp,
          displayAcc: this.displayAcc,
          displayScore: this.displayScore,
          displayPp: this.displayPp,
          displayFcPp: this.displayFcPp,
          displaySr: this.displaySr,
          displayBpm: this.displayBpm,
          displayUr: this.displayUr,
          displaySongProg: this.displaySongProg,
          displayErrorAvgFrac: this.displayErrorAvgFrac,
          hitPulse300: this.hitPulse300,
          hitPulse100: this.hitPulse100,
          hitPulse50: this.hitPulse50,
          hitPulseMiss: this.hitPulseMiss,
          comboPulse: this.comboPulse,
          comboBreakPulse: this.comboBreakPulse,
          displayPpPulse: this.displayPpPulse,
          rankPopAnim: this.rankPopAnim,
          k1PressAnim: this.k1PressAnim,
          k2PressAnim: this.k2PressAnim,
          k1CountPulse: this.k1CountPulse,
          k2CountPulse: this.k2CountPulse,
          gradeRaw,
          gradeText,
          smoothRankColor,
          drawOdometerText: (c: CanvasRenderingContext2D, rk: string, txt: string, x: number, y: number, px: number, al: 'left' | 'center' | 'right', bl: 'alphabetic' | 'bottom' | 'middle' | 'top', tau?: number) =>
            this.drawOdometerText(c, rk, txt, x, y, px, al, bl, tau),
          traceRoundedRect: (c: CanvasRenderingContext2D, x: number, y: number, rw: number, rh: number, rad: number) =>
            this.traceRoundedRect(c, x, y, rw, rh, rad),
          drawTruncatedText: (c: CanvasRenderingContext2D, txt: string, x: number, y: number, mw: number) =>
            this.drawTruncatedText(c, txt, x, y, mw),
          getModIcon: (modCode: ModKey) => {
            const ik = MOD_ICON_MAP[modCode] ?? '';
            return ik ? this.skin.images[ik] ?? getBundledModIconImage(ik, this.onAssetReady) : undefined;
          },
        };
        if (preset.startsWith('dr-')) drawDroidRenderPresetHud(ordCtx);
        else drawOrdPresetHud(ordCtx);
        this.lastHudTopRightY = 120;
        this.lastHudBottomRightY = h - 100;
        return;
      }

      const bounds = drawTosuFullScreenHud({
        ctx,
        w,
        h,
        preset,
        map: this.map,
        diff: this.diff,
        settings,
        state,
        playerName,
        bgImage: this.bgImage,
        playerAvatarImg: this.playerAvatarImg,
        playerAvatarUrl: this.playerAvatarUrl || undefined,
        onAssetReady: this.onAssetReady,
        lastJudgIdx,
        judgementEvents: this.judgementEvents,
        recentHits: state.recentHitOffsets,
        leaderboardOpponents: this.leaderboardSortedOpponents,
        k1Segments: this.k1Segments,
        k2Segments: this.k2Segments,
        frameDt,
        didSeek,
        enterEase,
        firstObjTime,
        lastObjEndTime,
        displayHp: this.displayHp,
        displayAcc: this.displayAcc,
        displayScore: this.displayScore,
        displayPp: this.displayPp,
        displayFcPp: this.displayFcPp,
        displaySr: this.displaySr,
        displayBpm: this.displayBpm,
        displayUr: this.displayUr,
        displaySongProg: this.displaySongProg,
        displayErrorAvgFrac: this.displayErrorAvgFrac,
        hitPulse300: this.hitPulse300,
        hitPulse100: this.hitPulse100,
        hitPulse50: this.hitPulse50,
        hitPulseMiss: this.hitPulseMiss,
        comboPulse: this.comboPulse,
        comboBreakPulse: this.comboBreakPulse,
        displayPpPulse: this.displayPpPulse,
        rankPopAnim: this.rankPopAnim,
        simplisticFcPillAnim: this.simplisticFcPillAnim,
        k1PressAnim: this.k1PressAnim,
        k2PressAnim: this.k2PressAnim,
        k1CountPulse: this.k1CountPulse,
        k2CountPulse: this.k2CountPulse,
        gradeRaw,
        gradeText,
        smoothRankColor,
        drawOdometerText: (c, rk, txt, x, y, px, al, bl, tau) => this.drawOdometerText(c, rk, txt, x, y, px, al, bl, tau),
        traceRoundedRect: (c, x, y, rw, rh, rad) => this.traceRoundedRect(c, x, y, rw, rh, rad),
        drawTruncatedText: (c, txt, x, y, mw) => this.drawTruncatedText(c, txt, x, y, mw),
        getModIcon: (modCode: ModKey) => {
          const ik = MOD_ICON_MAP[modCode] ?? '';
          return ik ? this.skin.images[ik] ?? getBundledModIconImage(ik, this.onAssetReady) : undefined;
        },
        getStrainCanvases: (key, gW, gH, buildPair) => {
          const pts = this.map?.strainPoints;
          if (!pts || pts.length < 2) return null;
          const fullKey = `${key}:${pts.length}:${this.map?.metadata.md5 ?? ''}`;
          if (this.strainGraphCacheKey !== fullKey || !this.strainGraphInactiveCache || !this.strainGraphActiveCache) {
            this.strainGraphCacheKey = fullKey;
            const pair = buildPair(pts);
            this.strainGraphInactiveCache = pair.inactive;
            this.strainGraphActiveCache = pair.active;
          }
          return { inactive: this.strainGraphInactiveCache, active: this.strainGraphActiveCache };
        },
      });
      this.lastHudTopRightY = bounds.topRightY;
      this.lastHudBottomRightY = bounds.bottomRightY;
      return;
    }

    const isOsudroidFull = preset === 'osudroid-full';

    const skinLayout =
      this.skin.config.hudLayout && this.skin.config.hudLayout.length > 0
        ? this.skin.config.hudLayout.filter((el) => el.type !== 'back_button')
        : DEFAULT_HUD_LAYOUT;

    // Cache resolved HUD layout array
    const hudKey = `${preset}:${this.lastSkinId}:${this.lastSkinImageCount}:${skinLayout.length}`;
    let layout = this.hudLayoutCache;
    if (!layout || this.hudLayoutCacheKey !== hudKey) {
      layout = [...skinLayout];
      const hasType = (t: string) => layout!.some((el) => el.type === t);
      if (!hasType('ur_counter')) layout.push({ type: 'ur_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -10, y: -32 });
      if (!hasType('avg_offset_counter')) layout.push({ type: 'avg_offset_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -10, y: -59 });
      if (!hasType('leaderboard')) layout.push({ type: 'leaderboard', anchor: 'TopLeft', origin: 'TopLeft', scale: 1, x: 0, y: 83 });

      if (isOsudroidFull) {
        if (!hasType('pp_counter')) layout.push({ type: 'pp_counter', anchor: 'TopRight', origin: 'TopRight', scale: 0.72, x: -10, y: 120 });
        if (!hasType('great_counter')) layout.push({ type: 'great_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -12, y: -164 });
        if (!hasType('ok_counter')) layout.push({ type: 'ok_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -12, y: -140 });
        if (!hasType('meh_counter')) layout.push({ type: 'meh_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -12, y: -116 });
        if (!hasType('miss_counter')) layout.push({ type: 'miss_counter', anchor: 'BottomRight', origin: 'BottomRight', scale: 1, x: -12, y: -92 });
        if (!hasType('bpm_counter')) layout.push({ type: 'bpm_counter', anchor: 'TopLeft', origin: 'TopLeft', scale: 1, x: 14, y: 78 });
        if (!hasType('notes_per_second_counter')) layout.push({ type: 'notes_per_second_counter', anchor: 'TopLeft', origin: 'TopLeft', scale: 1, x: 14, y: 98 });
        if (!hasType('taps_per_second_counter')) layout.push({ type: 'taps_per_second_counter', anchor: 'TopLeft', origin: 'TopLeft', scale: 1, x: 14, y: 118 });
        if (!hasType('color_hit_error_meter')) layout.push({ type: 'color_hit_error_meter', anchor: 'BottomCenter', origin: 'BottomCenter', scale: 1, x: 0, y: -30 });
        if (!hasType('aim_error_meter')) layout.push({ type: 'aim_error_meter', anchor: 'BottomLeft', origin: 'BottomLeft', scale: 1, x: 14, y: -88 });
        if (!hasType('strain_graph')) layout.push({ type: 'strain_graph', anchor: 'BottomLeft', origin: 'BottomLeft', scale: 1, x: 14, y: -224 });
        if (!hasType('linear_song_progress')) layout.push({ type: 'linear_song_progress', anchor: 'BottomLeft', origin: 'BottomLeft', scale: 1, x: 0, y: 0 });
      }
      this.hudLayoutCache = layout;
      this.hudLayoutCacheKey = hudKey;
    }

    // Non-overlapping per-corner stack cursors
    const isCustomSkinHud = Boolean(this.skin.config.hudLayout && this.skin.config.hudLayout.length > 0);
    const hasBottomBar = isOsudroidFull;
    const bottomBarH = hasBottomBar ? Math.max(3, 6 * hudScale) : 0;
    const padEdge = 12 * hudScale;

    let topLeftY = 8 * hudScale;
    let topRightY = 6 * hudScale;
    let bottomLeftY = h - bottomBarH - 8 * hudScale;
    let bottomCenterY = h - bottomBarH - 4 * hudScale;
    let bottomRightY = h - bottomBarH - 8 * hudScale;

    // Precompute score height & accuracy left/center so pie_song_progress docks cleanly to accuracy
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

    // Reserve BottomLeft widgets (combo -> aim_error_meter -> strain_graph) BEFORE leaderboard
    // so HUDLeaderboard always fits cleanly in the exact remaining vertical band with zero overlap!
    const orderRank = (t: string): number => {
      switch (t) {
        case 'health_bar': return 0;
        case 'score_counter': return 1;
        case 'accuracy_counter': return 2;
        case 'pie_song_progress': return 3;
        case 'linear_song_progress': return 4;
        case 'combo_counter': return 5;
        case 'aim_error_meter': return 6;
        case 'strain_graph': return 7;
        case 'hit_error_meter': return 8;
        case 'color_hit_error_meter': return 9;
        case 'ur_counter': return 10;
        case 'avg_offset_counter': return 11;
        case 'miss_counter': return 12;
        case 'meh_counter': return 13;
        case 'ok_counter': return 14;
        case 'great_counter': return 15;
        case 'pp_counter': return 16;
        case 'leaderboard': return 17;
        case 'bpm_counter': return 18;
        case 'notes_per_second_counter': return 19;
        case 'taps_per_second_counter': return 20;
        default: return 30;
      }
    };
    const orderedLayout = [...layout].sort((a, b) => orderRank(a.type) - orderRank(b.type));

    for (let idx = 0; idx < orderedLayout.length; idx++) {
      const el = orderedLayout[idx];
      const anchorPt = this.resolveAnchorPoint(el.anchor, w, h);
      const ex = anchorPt.x + el.x * hudScale;
      const ey = anchorPt.y + el.y * hudScale;
      const elScale = el.scale || 1;

      if (el.type === 'health_bar') {
        // HUDHealthBar.kt: hidden during long breaks
        if (activeBreak && activeBreak.length > 1500) continue;

        const hpVal = Math.max(0, Math.min(1, this.displayHp));
        const sbBg = this.skin.images['scorebar-bg'];
        const sbCol = this.skin.images['scorebar-colour'];
        const sbKi = this.skin.images['scorebar-ki'];
        const sbDanger = this.skin.images['scorebar-kidanger'];
        const sbDanger2 = this.skin.images['scorebar-kidanger2'];
        const sbMarker = this.skin.images['scorebar-marker'];

        if (sbBg && sbCol) {
          const { w: bgW, h: bgH } = this.getImageLogicalSize('scorebar-bg', sbBg);
          const { w: colW, h: colH } = this.getImageLogicalSize('scorebar-colour', sbCol);
          const drawW = bgW * hudScale * elScale;
          const drawH = bgH * hudScale * elScale;
          const { ox, oy } = this.originOffset(el.origin, drawW, drawH);
          const bx = ex - ox;
          const by = ey - oy;
          topLeftY = Math.max(topLeftY, by + drawH + 8 * hudScale);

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

          // Bulge/explode animation on recent non-miss judgement (HUDHealthBar.kt:144-156)
          let bulgeScale = 1;
          let explodeScale = 1;
          let explodeAlpha = 0;
          if (state.recentHitOffsets.length > 0 && state.recentHitOffsets[0].judgement !== 0) {
            const since = state.time - state.recentHitOffsets[0].time;
            if (since >= 0 && since < 200) {
              bulgeScale = 1 + 0.4 * (1 - since / 200);
            }
            if (since >= 0 && since < 120) {
              const ep = since / 120;
              explodeScale = 1 + (hpVal >= 0.5 ? 1.0 : 0.6) * ep;
              explodeAlpha = 1 - ep;
            }
          }

          const tipKey =
            sbMarker
              ? 'scorebar-marker'
              : hpVal < 0.2 && sbDanger2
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
            const isAdditive = isNewStyle || hpVal >= 0.5;
            if (isAdditive) {
              ctx.save();
              ctx.globalCompositeOperation = 'lighter';
              ctx.drawImage(tipImg, tipX - dw * 0.5, tipY - dh * 0.5, dw, dh);
              if (explodeAlpha > 0.02) {
                const ew = tw * hudScale * elScale * explodeScale;
                const eh = th * hudScale * elScale * explodeScale;
                ctx.globalAlpha = explodeAlpha;
                ctx.drawImage(tipImg, tipX - ew * 0.5, tipY - eh * 0.5, ew, eh);
              }
              ctx.restore();
            } else {
              ctx.drawImage(tipImg, tipX - dw * 0.5, tipY - dh * 0.5, dw, dh);
              if (explodeAlpha > 0.02) {
                const ew = tw * hudScale * elScale * explodeScale;
                const eh = th * hudScale * elScale * explodeScale;
                ctx.save();
                ctx.globalAlpha = explodeAlpha;
                ctx.drawImage(tipImg, tipX - ew * 0.5, tipY - eh * 0.5, ew, eh);
                ctx.restore();
              }
            }
          }
        } else {
          const drawW = 280 * hudScale * elScale;
          const drawH = 8 * hudScale * elScale;
          const { ox, oy } = this.originOffset(el.origin, drawW, drawH);
          const bx = ex - ox + 12 * hudScale;
          const by = ey - oy + 12 * hudScale;
          topLeftY = Math.max(topLeftY, by + drawH + 12 * hudScale);
          ctx.fillStyle = 'rgba(255,255,255,0.14)';
          ctx.fillRect(bx, by, drawW, drawH);
          ctx.fillStyle = hpVal > 0.35 ? '#F4A9C4' : '#F28B9E';
          ctx.fillRect(bx, by, drawW * hpVal, drawH);
        }
      } else if (el.type === 'score_counter') {
        const scoreStr = String(Math.max(0, Math.round(state.score))).padStart(8, '0');
        const hPx = baseScoreH * hudScale * elScale;
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        const scoreDrawY = !isCustomSkinHud ? Math.max(ey, 6 * hudScale) : ey;
        const res = this.drawScoreSpriteText(ctx, scoreStr, ex, scoreDrawY, hPx, align, 'score', true, undefined, 'hud-score', 72);
        if (!res.drawn) {
          const sfPx = Math.round(hPx * 0.9);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `600 ${sfPx}px "JetBrains Mono", monospace`;
          this.drawOdometerText(ctx, 'hud-score', scoreStr, ex, scoreDrawY, sfPx, align, 'top', 72);
        }
        if (el.anchor === 'TopRight') {
          topRightY = Math.max(topRightY, scoreDrawY + hPx + 4 * hudScale);
        }
      } else if (el.type === 'accuracy_counter') {
        const accStr = `${(Math.max(0, Math.min(1, this.displayAcc)) * 100).toFixed(2)}%`;
        const hPx = baseScoreH * hudScale * elScale;
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        const isDefaultStack = !isCustomSkinHud && el.anchor === 'TopRight' && el.y >= 0 && el.y <= 15;
        // GameplayHUD.kt applyDefaultLayout(): accuracyCounter.y += scoreCounter.y + scoreCounter.height
        const accY = isDefaultStack ? scoreBottomY + Math.max(0, el.y * hudScale) : ey;
        const res = this.drawScoreSpriteText(ctx, accStr, ex, accY, hPx, align, 'score', true, undefined, 'hud-acc', 82);
        if (res.drawn) {
          accLeftX = res.left;
          accCenterY = accY + hPx * 0.5;
        } else {
          const afPx = Math.round(hPx * 0.9);
          ctx.fillStyle = 'rgba(250,244,247,0.94)';
          ctx.font = `500 ${afPx}px "JetBrains Mono", monospace`;
          const tw = this.drawOdometerText(ctx, 'hud-acc', accStr, ex, accY, afPx, align, 'top', 82);
          accLeftX = align === 'right' ? ex - tw : ex;
          accCenterY = accY + hPx * 0.5;
        }
        if (el.anchor === 'TopRight') {
          topRightY = Math.max(topRightY, accY + hPx + 8 * hudScale);
        }
      } else if (el.type === 'pie_song_progress') {
        // HUDPieSongProgress.kt: 33px ring, 30px pie, 4px dot beside accuracy
        const size = 33 * hudScale * elScale;
        const r = size * 0.5;
        const isDefaultDocked = el.anchor === 'TopRight' && el.x === 0 && el.y === 0;
        const cx = isDefaultDocked ? accLeftX - 18 * hudScale - r : ex - r;
        const cy = isDefaultDocked ? accCenterY : ey;

        const inIntroLead = state.time < firstObjTime && firstObjTime > 0;
        const prog = inIntroLead ? 1 - this.displayLinearProg : this.displayLinearProg;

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
        // HUDSongProgress.kt (smoothed fill + soft glowing leading edge)
        const barH = Math.max(3, 7 * hudScale * elScale);
        const inLead = state.time < firstObjTime && firstObjTime > 0;
        const prog = this.displayLinearProg;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
        ctx.fillRect(0, h - barH, w, barH);
        const fillW = w * prog;
        ctx.fillStyle = inLead ? 'rgb(153, 204, 51)' : 'rgb(255, 255, 150)';
        ctx.fillRect(0, h - barH, fillW, barH);
        if (fillW > 2) {
          ctx.save();
          ctx.shadowColor = inLead ? 'rgb(153, 204, 51)' : 'rgb(255, 255, 180)';
          ctx.shadowBlur = 10 * hudScale;
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(fillW - 2, h - barH, 3, barH);
          ctx.restore();
        }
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
            echoPop = 1.4 - 0.4 * ep;
            echoAlpha = 0.4 * (1 - ep);
          }
        }

        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';

        const drawComboY = !isCustomSkinHud ? bottomLeftY : ey;
        if (echoAlpha > 0.02) {
          const echoH = baseComboH * hudScale * cScale * echoPop;
          ctx.globalAlpha = echoAlpha;
          const resE = this.drawScoreSpriteText(ctx, comboStr, ex, drawComboY - echoH, echoH, align, 'combo', false);
          if (!resE.drawn) {
            ctx.textAlign = align;
            ctx.textBaseline = 'bottom';
            ctx.fillStyle = '#FFFFFF';
            ctx.font = `700 ${Math.round(echoH)}px "JetBrains Mono", monospace`;
            ctx.fillText(comboStr, ex, drawComboY);
          }
          ctx.globalAlpha = 1;
        }

        const comboH = baseComboH * hudScale * cScale * comboPop;
        const resC = this.drawScoreSpriteText(ctx, comboStr, ex, drawComboY - comboH, comboH, align, 'combo', false, undefined, 'hud-combo', 78);
        if (!resC.drawn) {
          const cfPx = Math.round(comboH);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `700 ${cfPx}px "JetBrains Mono", monospace`;
          this.drawOdometerText(ctx, 'hud-combo', comboStr, ex, drawComboY, cfPx, align, 'bottom', 78);
        }
        if (el.anchor === 'BottomLeft') {
          bottomLeftY = Math.min(bottomLeftY, drawComboY - baseComboH * hudScale * cScale * 1.15 - 12 * hudScale);
        }
      } else if (el.type === 'hit_error_meter' && settings.showHitErrorBar !== false) {
        const meterY = !isCustomSkinHud ? bottomCenterY : ey;
        this.drawHitErrorBar(ctx, w, h, hudScale * elScale, ex, meterY, el.origin, state.recentHitOffsets, state.time, frameDt, didSeek);
        if (el.anchor === 'BottomCenter') {
          bottomCenterY = Math.min(bottomCenterY, meterY - 24 * hudScale * elScale - 6 * hudScale);
        }
      } else if (el.type === 'color_hit_error_meter') {
        // HUDColorHitErrorMeter.kt: 20 squares over 0.6 alpha black strip fading by 0.05 per hit
        const maxBars = 20;
        const sq = Math.max(6, Math.round(10 * hudScale * elScale));
        const gap = Math.max(2, Math.round(3 * hudScale * elScale));
        const stripW = maxBars * sq + (maxBars - 1) * gap + gap * 2;
        const stripH = sq + gap * 2;
        const { ox, oy } = this.originOffset(el.origin, stripW, stripH);
        const targetY = !isCustomSkinHud && el.anchor === 'BottomCenter' ? bottomCenterY : ey;
        const bx = ex - ox;
        const by = targetY - oy;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.fillRect(bx, by, stripW, stripH);

        const count = Math.min(maxBars, state.recentHitOffsets.length);
        for (let b = 0; b < count; b++) {
          const ev = state.recentHitOffsets[b];
          const slot = maxBars - 1 - b;
          const ageMs = Math.max(0, state.time - ev.time);
          const pop = ageMs < 130 ? 0.55 + 0.45 * (1 - Math.pow(1 - ageMs / 130, 3)) : 1;
          const barAlpha = Math.max(0.05, 1 - b * 0.05) * (ageMs < 90 ? 0.4 + 0.6 * (ageMs / 90) : 1);
          const drawSq = sq * pop;
          const sqOff = (sq - drawSq) * 0.5;
          ctx.globalAlpha = barAlpha;
          ctx.fillStyle =
            ev.judgement === 300
              ? 'rgb(70, 180, 220)'
              : ev.judgement === 100
                ? 'rgb(100, 220, 40)'
                : ev.judgement === 50
                  ? 'rgb(200, 180, 110)'
                  : 'rgb(255, 0, 0)';
          ctx.fillRect(bx + gap + slot * (sq + gap) + sqOff, by + gap + sqOff, drawSq, drawSq);
        }
        ctx.globalAlpha = 1;
        if (!isCustomSkinHud && el.anchor === 'BottomCenter') {
          bottomCenterY = Math.min(bottomCenterY, by - 6 * hudScale);
        }
      } else if (el.type === 'aim_error_meter') {
        // HUDAimErrorMeter.kt: 125x125 radar plotting cursor-to-object error markers & exponential moving average
        const size = Math.max(68, Math.round(125 * hudScale * elScale));
        const { ox, oy } = this.originOffset(el.origin, size, size);
        const targetY = !isCustomSkinHud && el.anchor === 'BottomLeft' ? bottomLeftY : ey;
        const bx = !isCustomSkinHud && el.anchor === 'BottomLeft' ? padEdge : ex - ox;
        const by = targetY - oy;
        const cx = bx + size * 0.5;
        const cy = by + size * 0.5;
        const bgCanvas = this.ensureAimMeterBgCache(size);
        ctx.drawImage(bgCanvas, bx, by, size, size);
        if (!isCustomSkinHud && el.anchor === 'BottomLeft') {
          bottomLeftY = Math.min(bottomLeftY, by - 10 * hudScale);
        }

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
        const mean = this.displayAvgOffset;
        const ur = this.displayUr;
        const label =
          el.type === 'avg_offset_counter'
            ? `${mean >= 0 ? '+' : ''}${mean.toFixed(1)}ms`
            : `UR ${ur.toFixed(1)}`;
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        const fontPx = Math.max(11, Math.round(17 * hudScale * elScale));
        const useStacked = !isCustomSkinHud && el.anchor === 'BottomRight';
        const drawY = useStacked ? bottomRightY : ey;
        ctx.save();
        ctx.fillStyle = 'rgba(250, 244, 247, 0.88)';
        ctx.font = `600 ${fontPx}px "JetBrains Mono", monospace`;
        const urBase = el.origin.toLowerCase().includes('bottom') ? 'bottom' : 'middle';
        this.drawOdometerText(ctx, el.type === 'avg_offset_counter' ? 'hud-offset' : 'hud-ur', label, useStacked ? w - padEdge : ex, drawY, fontPx, align, urBase, 92);
        ctx.restore();
        if (useStacked) {
          bottomRightY = Math.min(bottomRightY, drawY - fontPx - 5 * hudScale);
        }
      } else if (el.type === 'pp_counter') {
        // HUDPPCounter.kt: RollingDoubleCounter (rollingDuration = 1f) + SpriteFont(scorePrefix) with dpp/pp suffix
        const targetPp = this.estimateLivePp(lastJudgIdx, state, settings, useRealReplay);
        if (didSeek) {
          this.displayPp = targetPp;
        } else {
          this.displayPp += (targetPp - this.displayPp) * (1 - Math.exp(-frameDt / 260));
        }
        const suffix = settings.circleSizeMode === 'standard' ? 'pp' : 'dpp';
        const ppText = `${Math.round(this.displayPp)}${suffix}`;
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        const spriteH = Math.max(14, baseScoreH * 0.62 * hudScale * elScale);
        const useStacked = !isCustomSkinHud && el.anchor === 'TopRight';
        const drawX = useStacked ? w - padEdge : ex;
        const drawY = useStacked ? topRightY : ey;
        const resPp = this.drawScoreSpriteText(ctx, ppText, drawX, drawY, spriteH, align, 'score', false, undefined, 'hud-pp', 92);
        if (!resPp.drawn) {
          const fontPx = Math.max(12, Math.round(24 * hudScale * elScale));
          ctx.save();
          ctx.fillStyle = '#FAF4F7';
          ctx.font = `700 ${fontPx}px "JetBrains Mono", monospace`;
          this.drawOdometerText(ctx, 'hud-pp', ppText, drawX, drawY, fontPx, align, 'top', 92);
          ctx.restore();
          if (useStacked) topRightY = Math.max(topRightY, drawY + fontPx + 6 * hudScale);
        } else if (useStacked) {
          topRightY = Math.max(topRightY, drawY + spriteH + 6 * hudScale);
        }
      } else if (
        el.type === 'great_counter' ||
        el.type === 'ok_counter' ||
        el.type === 'meh_counter' ||
        el.type === 'miss_counter'
      ) {
        // HUDStatisticsCounters.kt: label stacked above tinted SpriteFont(scorePrefix) with smooth hit bounce + odometer roll
        const meta =
          el.type === 'great_counter'
            ? { label: 'Great', val: state.count300, color: '#46B4DC', pulse: this.hitPulse300, key: 'hud-c300' }
            : el.type === 'ok_counter'
              ? { label: 'Ok', val: state.count100, color: '#64DC28', pulse: this.hitPulse100, key: 'hud-c100' }
              : el.type === 'meh_counter'
                ? { label: 'Meh', val: state.count50, color: '#C8B46E', pulse: this.hitPulse50, key: 'hud-c50' }
                : { label: 'Miss', val: state.countMiss, color: '#FF2E2E', pulse: this.hitPulseMiss, key: 'hud-c0' };
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        const labelPx = Math.max(9, Math.round(12 * hudScale * elScale));
        const valH = Math.max(11, Math.round(18 * hudScale * elScale));
        const totalBlockH = labelPx + valH + 1 * hudScale;
        const useStacked = !isCustomSkinHud && el.anchor === 'BottomRight';
        const drawX = useStacked ? w - padEdge : ex;
        const anchorBottom = el.origin.toLowerCase().includes('bottom') || useStacked;
        const blockTopY = anchorBottom ? (useStacked ? bottomRightY : ey) - totalBlockH : ey;

        ctx.save();
        ctx.font = `600 ${labelPx}px "JetBrains Mono", monospace`;
        ctx.textAlign = align;
        ctx.textBaseline = 'top';
        ctx.fillStyle = meta.color;
        ctx.fillText(meta.label, drawX, blockTopY);
        ctx.restore();

        const valStr = String(meta.val);
        const bounceH = valH * (1 + 0.18 * meta.pulse);
        const resVal = this.drawScoreSpriteText(
          ctx,
          valStr,
          drawX,
          blockTopY + labelPx + 1 * hudScale - (bounceH - valH) * 0.4,
          bounceH,
          align,
          'score',
          false,
          meta.color,
          meta.key,
          95,
        );
        if (!resVal.drawn) {
          const vfPx = Math.round(bounceH * 0.9);
          ctx.save();
          ctx.font = `700 ${vfPx}px "JetBrains Mono", monospace`;
          ctx.fillStyle = meta.color;
          this.drawOdometerText(ctx, meta.key, valStr, drawX, blockTopY + labelPx + 1 * hudScale - (bounceH - valH) * 0.4, vfPx, align, 'top', 95);
          ctx.restore();
        }
        if (useStacked) {
          bottomRightY = Math.min(bottomRightY, blockTopY - 4 * hudScale);
        }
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
          const rawBpm = (60000 / Math.max(1, beatLen)) * effTrackRate;
          if (didSeek) this.displayBpm = rawBpm;
          else this.displayBpm += (rawBpm - this.displayBpm) * (1 - Math.exp(-frameDt / 180));
          label = `${Math.round(this.displayBpm)} BPM`;
        } else if (el.type === 'notes_per_second_counter') {
          const hitObjects = this.map?.hitObjects ?? [];
          const win = 1000 * effTrackRate;
          const minT = state.time - win;
          let count = 0;
          for (let i = startIdx; i < endIdx; i++) {
            const o = hitObjects[i];
            if (o.time >= minT && o.time <= state.time) count++;
          }
          if (didSeek) this.displayNps = count;
          else this.displayNps += (count - this.displayNps) * (1 - Math.exp(-frameDt / 180));
          label = `${this.displayNps.toFixed(0)} NPS`;
        } else {
          label = `${this.displayTps.toFixed(0)} TPS`;
        }
        const align = el.origin.toLowerCase().includes('right')
          ? 'right'
          : el.origin.toLowerCase().includes('left')
            ? 'left'
            : 'center';
        const fontPx = Math.max(10, Math.round(14 * hudScale * elScale));
        const useStacked = !isCustomSkinHud && el.anchor === 'TopLeft';
        const drawY = useStacked ? topLeftY : ey;
        ctx.save();
        ctx.fillStyle = 'rgba(250, 244, 247, 0.85)';
        ctx.font = `600 ${fontPx}px "JetBrains Mono", monospace`;
        this.drawOdometerText(ctx, `hud-${el.type}`, label, useStacked ? padEdge : ex, drawY, fontPx, align, 'top', 95);
        ctx.restore();
        if (useStacked) {
          topLeftY += fontPx + 5 * hudScale;
        }
      } else if (el.type === 'leaderboard') {
        // 1:1 osudroid/osu-droid HUDLeaderboard.kt + ScoreBoardItem.java:
        // - menu-button-background skin sprite tinted (0.5,0.5,0.5) normal / (0.5,0.5,1) self / (1,0.5,0.5) own score
        // - 3-line info (userName / score / combo+"x") + big right-aligned #rank
        // - 5-row scrolling window (pins #1 at top, player at bottom when rank > 5)
        // - Smooth vertical row sliding, fade in/out, color lerp & 1000ms white-flash overtake decay
        const SCORE_COUNT = 5;
        const playerName = useRealReplay && this.replay ? this.replay.playerName : 'Autoplay';
        const liveScoreId = this.replay?.scoreId ?? '';

        const lbKey = `${this.leaderboardScores.length}:${liveScoreId}`;
        if (this.leaderboardCacheKey !== lbKey) {
          this.leaderboardCacheKey = lbKey;
          const opp: Array<{ scoreId: string; name: string; score: number; combo: number; scoreLabel: string; avatarUrl?: string }> = [];
          for (let s = 0; s < this.leaderboardScores.length; s++) {
            const sc = this.leaderboardScores[s];
            if (liveScoreId && sc.scoreId === liveScoreId) continue;
            opp.push({
              scoreId: sc.scoreId,
              name: sc.username,
              score: sc.score,
              combo: sc.combo,
              scoreLabel: sc.score.toLocaleString('en-US'),
              avatarUrl: sc.avatarUrl,
            });
          }
          opp.sort((a, b) => b.score - a.score);
          this.leaderboardSortedOpponents = opp;
        }

        const opp = this.leaderboardSortedOpponents;
        const lbTopY = !isCustomSkinHud ? Math.max(83 * hudScale, topLeftY) : ey;
        const availH = !isCustomSkinHud ? Math.max(120 * hudScale, bottomLeftY - lbTopY - 14 * hudScale) : 340 * hudScale * elScale;
        const rowH = Math.max(30, Math.min(Math.round(62 * hudScale * elScale), Math.floor(availH / SCORE_COUNT)));
        const gap = Math.max(2, Math.round(3 * hudScale * elScale));
        const rowStep = rowH + gap;
        const rowW = Math.max(132, Math.round(rowH * 2.9));
        const maxY = rowStep * (SCORE_COUNT - 1);

        const selfScore = Math.round(state.score);
        let selfIdx = 0;
        while (selfIdx < opp.length && opp[selfIdx].score >= selfScore) selfIdx++;
        const selfRank = selfIdx + 1;

        const animCtxKey = `${lbKey}:${rowH}:${Math.round(lbTopY)}`;
        const shouldSnap = didSeek || this.leaderboardAnimContextKey !== animCtxKey;
        if (this.leaderboardAnimContextKey !== animCtxKey) {
          this.leaderboardAnimMap.clear();
          this.leaderboardAnimContextKey = animCtxKey;
        }

        if (shouldSnap) {
          this.rankClimbAnimStartMs = -1e9;
        } else if (this.prevSelfRank > 0 && selfRank < this.prevSelfRank) {
          this.rankClimbAnimStartMs = timeMs;
        }
        this.prevSelfRank = selfRank;

        // Exact HUDLeaderboard.kt 1s flash elapsed curve (1.0 -> target color)
        const flashElapsed = (timeMs - this.rankClimbAnimStartMs) * 0.001;
        const flashActive = flashElapsed >= 0 && flashElapsed < 1 ? 1 - flashElapsed : 0;

        const totalEntries = opp.length + 1;
        const selfScoreLabel = selfScore.toLocaleString('en-US');
        const selfComboLabel = `${(state.maxCombo ?? state.combo).toLocaleString('en-US')}x`;
        const moveAlpha = shouldSnap ? 1 : 1 - Math.exp(-frameDt / 135);
        const fadeAlpha = shouldSnap ? 1 : 1 - Math.exp(-frameDt / 170);
        const colorAlpha = shouldSnap ? 1 : 1 - Math.exp(-frameDt / 180);
        const minBound = selfIdx - SCORE_COUNT + 1;

        const vis = this.leaderboardScratchVisible;
        vis.length = 0;

        for (let i = 0; i < totalEntries; i++) {
          const isSelf = i === selfIdx;
          const o = isSelf ? null : opp[i < selfIdx ? i : i - 1];
          const entryKey = isSelf ? '__self__' : `o:${o!.scoreId || i}`;
          const isOwnScore = !isSelf && o!.name === playerName;

          // HUDLeaderboard.kt exact scrolling window math
          let isVisibleTarget: boolean;
          let targetY: number;
          if (selfIdx < SCORE_COUNT) {
            isVisibleTarget = i < SCORE_COUNT;
            targetY = i >= SCORE_COUNT ? maxY : rowStep * i;
          } else {
            const isInBounds = i > minBound && i < selfIdx;
            isVisibleTarget = i === 0 || i === selfIdx || isInBounds;
            if (i === 0) targetY = 0;
            else if (i === selfIdx) targetY = maxY;
            else if (!isInBounds) targetY = i < minBound ? 0 : maxY;
            else targetY = maxY - rowStep * (selfIdx - i);
          }

          // HUDLeaderboard.kt exact colors (r, g, b, a)
          const tr = isOwnScore ? 1.0 : 0.5;
          const tg = 0.5;
          const tb = isSelf ? 1.0 : 0.5;
          const ta = 0.5;

          let anim = this.leaderboardAnimMap.get(entryKey);
          const curRank = i + 1;
          if (!anim) {
            anim = {
              y: targetY,
              alpha: isVisibleTarget ? 1 : 0,
              r: tr,
              g: tg,
              b: tb,
              a: ta,
              rank: curRank,
              rankDelta: 0,
              deltaStartMs: -1e9,
              climbStartMs: -1e9,
              dropStartMs: -1e9,
              initialized: true,
            };
            this.leaderboardAnimMap.set(entryKey, anim);
          } else if (shouldSnap) {
            anim.y = targetY;
            anim.alpha = isVisibleTarget ? 1 : 0;
            anim.r = tr;
            anim.g = tg;
            anim.b = tb;
            anim.a = ta;
            anim.rank = curRank;
            anim.rankDelta = 0;
            anim.deltaStartMs = -1e9;
            anim.climbStartMs = -1e9;
            anim.dropStartMs = -1e9;
          } else {
            if (anim.rank !== curRank) {
              const delta = anim.rank - curRank; // >0 climbed, <0 dropped
              anim.rankDelta = delta;
              anim.deltaStartMs = timeMs;
              if (delta > 0) anim.climbStartMs = timeMs;
              else if (delta < 0) anim.dropStartMs = timeMs;
              anim.rank = curRank;
            }
            const targetA = isVisibleTarget ? 1 : 0;
            anim.y += (targetY - anim.y) * moveAlpha;
            anim.alpha += (targetA - anim.alpha) * fadeAlpha;
            anim.r += (tr - anim.r) * colorAlpha;
            anim.g += (tg - anim.g) * colorAlpha;
            anim.b += (tb - anim.b) * colorAlpha;
            anim.a += (ta - anim.a) * colorAlpha;
          }

          if (anim.alpha < 0.025) continue;

          const climbAge = (timeMs - anim.climbStartMs) * 0.001;
          const dropAge = (timeMs - anim.dropStartMs) * 0.001;
          const deltaAge = (timeMs - anim.deltaStartMs) * 0.001;
          const climbFlash = climbAge >= 0 && climbAge < 1.1 ? 1 - climbAge / 1.1 : 0;
          const dropFlash = dropAge >= 0 && dropAge < 1.1 ? 1 - dropAge / 1.1 : 0;
          const deltaAlpha =
            deltaAge >= 0 && deltaAge < 2.2
              ? deltaAge < 1.5
                ? 1
                : Math.max(0, 1 - (deltaAge - 1.5) / 0.7)
              : 0;
          const anyPulse = Math.max(isSelf ? flashActive : 0, climbFlash, dropFlash);
          const popScale = isSelf && anyPulse > 0.01 ? 1 + 0.045 * anyPulse * anyPulse : 1;
          vis.push({
            key: entryKey,
            rank: curRank,
            name: isSelf ? playerName : o!.name,
            scoreLabel: isSelf ? selfScoreLabel : o!.scoreLabel,
            comboLabel: isSelf ? selfComboLabel : `${o!.combo.toLocaleString('en-US')}x`,
            avatarUrl: isSelf ? (this.playerAvatarUrl || undefined) : o!.avatarUrl,
            isSelf,
            isOwnScore,
            y: anim.y,
            alpha: anim.alpha,
            r: anim.r,
            g: anim.g,
            b: anim.b,
            a: anim.a,
            flash: isSelf ? flashActive : 0,
            climbFlash,
            dropFlash,
            rankDelta: anim.rankDelta,
            deltaAlpha,
            scale: popScale,
          });
        }

        // Draw non-self rows first, player row on top (matches HUDLeaderboard.kt setChildIndex)
        const bgTex =
          this.skin.images['menu-button-background'] ??
          getBundledClientImage('menu-button-background', this.onAssetReady);
        const infoPx = Math.max(8, Math.round(rowH * 0.215));
        const lineGap = Math.max(9, Math.round(rowH * 0.26));
        const rankPx = Math.max(14, Math.round(rowH * 0.48));
        const baseX = ex;

        ctx.save();
        for (let pass = 0; pass < 2; pass++) {
          const drawSelfPass = pass === 1;
          for (let v = 0; v < vis.length; v++) {
            const item = vis[v];
            if (item.isSelf !== drawSelfPass) continue;

            // Exact HUDLeaderboard.kt flash lerp: 1 + (target - 1) * elapsed
            const cr = item.flash > 0 ? item.r + (1 - item.r) * item.flash : item.r;
            const cg = item.flash > 0 ? item.g + (1 - item.g) * item.flash : item.g;
            const cb = item.flash > 0 ? item.b + (1 - item.b) * item.flash : item.b;
            const ca = item.flash > 0 ? item.a + (1 - item.a) * item.flash : item.a;

            const ry = lbTopY + item.y;
            const drawW = rowW * item.scale;
            const drawH = rowH * item.scale;
            const rx = baseX;
            const drawY = ry - (drawH - rowH) * 0.5;

            ctx.globalAlpha = Math.max(0, Math.min(1, item.alpha));
            if (bgTex) {
              // Quantize tint slightly so WeakMap cache stays tiny & fast on Oracle VMs
              const qr = Math.round(cr * 32) * 8 - 1;
              const qg = Math.round(cg * 32) * 8 - 1;
              const qb = Math.round(cb * 32) * 8 - 1;
              const tint = `rgb(${Math.max(0, Math.min(255, qr))},${Math.max(0, Math.min(255, qg))},${Math.max(0, Math.min(255, qb))})`;
              ctx.globalAlpha = Math.max(0, Math.min(1, item.alpha * Math.min(0.92, ca * 1.45)));
              this.drawTintedImage(ctx, bgTex, rx, drawY, drawW, drawH, tint);
              ctx.globalAlpha = Math.max(0, Math.min(1, item.alpha));
            } else {
              ctx.fillStyle = `rgba(${Math.round(cr * 255)}, ${Math.round(cg * 255)}, ${Math.round(cb * 255)}, ${(ca * 0.85).toFixed(3)})`;
              this.traceRoundedRect(ctx, rx, drawY, drawW, drawH, 4 * hudScale);
              ctx.fill();
            }

            // Left accent bar highlighting current player / own score / climb / drop
            if (item.isSelf || item.isOwnScore || item.climbFlash > 0.05 || item.dropFlash > 0.05) {
              ctx.fillStyle =
                item.climbFlash > 0.1
                  ? '#4ADE80'
                  : item.dropFlash > 0.1
                    ? '#F87171'
                    : item.flash > 0.05
                      ? '#FFFFFF'
                      : item.isSelf
                        ? '#7BB6FF'
                        : '#FF8A8A';
              ctx.fillRect(rx, drawY + 2, Math.max(2, 3 * hudScale), drawH - 4);
            }

            // Climb / drop glow overlay
            if (item.climbFlash > 0.03 || item.dropFlash > 0.03) {
              ctx.fillStyle =
                item.climbFlash >= item.dropFlash
                  ? `rgba(74, 222, 128, ${(item.climbFlash * 0.24).toFixed(3)})`
                  : `rgba(248, 113, 113, ${(item.dropFlash * 0.24).toFixed(3)})`;
              ctx.fillRect(rx, drawY, drawW, drawH);
            }

            // Player avatar thumbnail (Vanilla or RX via protected proxy)
            const avSize = Math.max(18, Math.round(drawH - 10 * hudScale));
            const avX = rx + Math.max(6, 7 * hudScale);
            const avY = drawY + (drawH - avSize) * 0.5;
            drawLeaderboardAvatar(
              ctx,
              item.avatarUrl,
              item.isSelf ? this.playerAvatarImg : null,
              item.name,
              avX,
              avY,
              avSize,
              Math.max(3, 5 * hudScale),
              item.isSelf ? '#7BB6FF' : '#F4A9C4',
              (c, bx, by, bw, bh, br) => this.traceRoundedRect(c, bx, by, bw, bh, br),
              this.onAssetReady,
            );

            // Big translucent #rank on the right + animated ▲/▼ rank delta badge
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            ctx.font = `700 ${rankPx}px "JetBrains Mono", monospace`;
            ctx.fillStyle =
              item.climbFlash > 0.1
                ? 'rgba(74, 222, 128, 0.9)'
                : item.dropFlash > 0.1
                  ? 'rgba(248, 113, 113, 0.9)'
                  : item.flash > 0.05
                    ? 'rgba(255, 255, 255, 0.92)'
                    : item.isSelf
                      ? 'rgba(215, 232, 255, 0.65)'
                      : 'rgba(210, 210, 210, 0.48)';
            ctx.fillText(`#${item.rank}`, rx + drawW - 8 * hudScale, drawY + drawH * 0.52);

            // 3-line info text (ScoreBoardItem.get(): userName, score, maxCombo+"x")
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.font = `600 ${infoPx}px "JetBrains Mono", monospace`;
            ctx.fillStyle = 'rgba(240, 240, 240, 0.96)';
            const textX = avX + avSize + Math.max(5, 6 * hudScale);
            const textTop = drawY + Math.max(4, (drawH - lineGap * 3) * 0.5 + 1);
            const maxTextW = Math.max(40, drawW - (textX - rx) - rankPx * 1.65);
            this.drawTruncatedText(ctx, item.name, textX, textTop, maxTextW);
            ctx.fillStyle = item.isSelf ? '#EAF2FF' : 'rgba(235, 235, 235, 0.9)';
            ctx.fillText(item.scoreLabel, textX, textTop + lineGap);
            ctx.fillStyle = 'rgba(210, 222, 235, 0.85)';
            ctx.fillText(item.comboLabel, textX, textTop + lineGap * 2);
          }
        }
        ctx.restore();
        if (!isCustomSkinHud) {
          topLeftY = lbTopY + Math.min(SCORE_COUNT, totalEntries) * rowStep + 8 * hudScale;
        }
      } else if (el.type === 'strain_graph') {
        // HUDStrainGraph.kt: pre-baked inactive/active canvases blitted with zero per-frame clipping/gradients
        const pts = this.map?.strainPoints;
        if (!pts || pts.length < 2) continue;
        const graphW = Math.round(146 * hudScale * elScale);
        const graphH = Math.round(52 * hudScale * elScale);
        const { ox, oy } = this.originOffset(el.origin, graphW, graphH);
        const targetY = !isCustomSkinHud && el.anchor === 'BottomLeft' ? bottomLeftY : ey;
        const gx = !isCustomSkinHud && el.anchor === 'BottomLeft' ? padEdge : ex - ox;
        const gy = targetY - oy;
        if (!isCustomSkinHud && el.anchor === 'BottomLeft') {
          bottomLeftY = Math.min(bottomLeftY, gy - 10 * hudScale);
        }
        const prog = this.displayLinearProg;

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
          ctx.save();
          ctx.fillStyle = 'rgba(255, 224, 236, 0.85)';
          ctx.shadowColor = '#F4A9C4';
          ctx.shadowBlur = 6 * hudScale;
          ctx.fillRect(gx + progW - 1, gy + 2, 2, graphH - 4);
          ctx.restore();
        }
      }
    }

    // Export right-edge bounds so drawKeyOverlay never collides with TopRight or BottomRight widgets
    this.lastHudTopRightY = topRightY;
    this.lastHudBottomRightY = bottomRightY;

    // Authentic GameScene.java ModIcon intro (placed safely below TopRight stack so it never covers PP/tosu! cards)
    if (settings.mods.length > 0) {
      const elapsedFromFirst = state.time - firstObjTime;
      const modCenterY = Math.max(130 * hudScale, topRightY + 34 * hudScale);
      for (let i = 0; i < settings.mods.length; i++) {
        const modKey = settings.mods[i];
        const imgKey = MOD_ICON_MAP[modKey] ?? '';
        const modImg = imgKey
          ? this.skin.images[imgKey] ?? getBundledModIconImage(imgKey, this.onAssetReady)
          : undefined;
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
        const mx = w - (48 + i * 28) * hudScale;
        const my = modCenterY;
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
  }

  private traceRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    ctx.beginPath();
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      return;
    }
    const rad = Math.max(0, Math.min(Number.isFinite(r) ? r : 0, w * 0.5, h * 0.5));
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

  private estimateDisplaySr(): number {
    if (!this.map || !this.diff) return 1.2;
    const totalObjs = Math.max(1, this.map.hitObjects.length);
    const drainSec = Math.max(
      10,
      ((this.map.hitObjects[totalObjs - 1]?.endTime ?? this.map.metadata.duration) -
        (this.map.hitObjects[0]?.time ?? 0)) /
        1000 /
        this.diff.speedMultiplier,
    );
    const nps = totalObjs / drainSec;
    return Math.max(
      1.2,
      Math.min(11.5, 1.45 * Math.pow(nps, 0.56) * (0.88 + this.diff.cs * 0.03) * (0.9 + this.diff.od * 0.02)),
    );
  }

  public computePlayThumbnailStats(
    settings: RenderSettings,
    useRealReplay: boolean,
  ): PlayThumbnailStats {
    const map = this.map;
    const diff = this.diff;
    const rStats = useRealReplay && this.replay ? this.replay.stats : null;
    const lastEv = this.judgementEvents.length > 0 ? this.judgementEvents[this.judgementEvents.length - 1] : null;
    const totalObjs = Math.max(1, map?.hitObjects.length ?? 1);
    let maxComboMap = 0;
    if (map) {
      for (let i = 0; i < map.hitObjects.length; i++) {
        const obj = map.hitObjects[i];
        if (obj.type === 'slider') {
          maxComboMap += 1 + Math.max(0, (obj.slides ?? 1) - 1) + (obj.ticks?.length ?? 0) + 1;
        } else {
          maxComboMap += 1;
        }
      }
    }

    const finalC300 = rStats && (rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss > 0)
      ? rStats.count300
      : lastEv?.count300 ?? totalObjs;
    const finalC100 = rStats && (rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss > 0)
      ? rStats.count100
      : lastEv?.count100 ?? 0;
    const finalC50 = rStats && (rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss > 0)
      ? rStats.count50
      : lastEv?.count50 ?? 0;
    const finalMiss = rStats && (rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss > 0)
      ? rStats.countMiss
      : lastEv?.countMiss ?? 0;
    const finalCombo = rStats && rStats.maxCombo > 0
      ? rStats.maxCombo
      : lastEv?.maxCombo ?? maxComboMap;
    const finalAcc = rStats
      ? rStats.accuracy
      : lastEv
        ? (lastEv.count300 + lastEv.count100 * (1 / 3) + lastEv.count50 * (1 / 6)) /
          Math.max(1, lastEv.count300 + lastEv.count100 + lastEv.count50 + lastEv.countMiss)
        : 1;
    const finalScore = rStats && rStats.score > 0 ? rStats.score : lastEv?.score ?? 0;

    const estSr = this.estimateDisplaySr();
    const ms = settings.modSettings;
    const flRaw = Math.max(1.02, Math.min(1.2, 1.2 - 0.2 * ((ms?.flSizeMultiplier ?? 1.0) - 1)));
    const flMult = ms?.flComboBasedSize === false ? 1 + (flRaw - 1) / 5 : flRaw;
    const flFinal = settings.mods.includes('FR') ? 1 + (flMult - 1) / 2 : flMult;
    const hdMult = settings.mods.includes('HD') ? (ms?.hdOnlyFadeApproach ? 1.03 : 1.06) : 1;
    const modBonus = hdMult * (settings.mods.includes('HR') ? 1.04 : 1) * (settings.mods.includes('FL') ? flFinal : 1);
    const maxPpEst = (Math.pow(Math.max(0.5, 5 * Math.max(1, estSr / 0.0675) - 4), 2.2) / 10000) * modBonus;

    let lbRank: number | undefined;
    let replayTargetPp: number | undefined;
    if (useRealReplay && this.replay && this.replay.scoreId) {
      const idx = this.leaderboardScores.findIndex((sc) => sc.scoreId === this.replay?.scoreId);
      if (idx >= 0) {
        lbRank = this.leaderboardScores[idx].rank ?? idx + 1;
        replayTargetPp = this.leaderboardScores[idx].pp;
      }
    }
    const curPp =
      replayTargetPp && replayTargetPp > 0
        ? replayTargetPp
        : Math.max(
            0,
            maxPpEst *
              Math.pow(Math.max(0.1, finalAcc), 4.2) *
              Math.pow(0.97, finalMiss) *
              Math.min(1, Math.pow(Math.max(1, finalCombo) / Math.max(1, totalObjs), 0.35)),
          );

    const dummyState: ActiveGameplayState = {
      time: 0,
      score: finalScore,
      combo: finalCombo,
      maxCombo: finalCombo,
      accuracy: finalAcc,
      count300: finalC300,
      count100: finalC100,
      count50: finalC50,
      countMiss: finalMiss,
      hp: 1,
      recentHitOffsets: [],
      activePointers: [],
      k1Pressed: false,
      k2Pressed: false,
      k1Count: 0,
      k2Count: 0,
    };
    const smallGrade = this.computeGradeKey(dummyState, settings.mods);
    const gradeLetter = smallGrade.replace('ranking-', '').replace('-small', '').toUpperCase();
    const bpm = Math.round((map?.metadata.bpmMain || 120) * (diff?.speedMultiplier || 1));

    return {
      playerName: useRealReplay && this.replay ? this.replay.playerName : 'Autoplay',
      accuracy: finalAcc,
      pp: curPp,
      maxCombo: finalCombo,
      maxComboMap: Math.max(finalCombo, maxComboMap),
      missCount: finalMiss,
      gradeLetter,
      sr: estSr,
      bpm,
      leaderboardRank: lbRank ?? 1,
      isPerfect: finalMiss === 0 && Math.abs(finalAcc - 1) < 1e-6,
      ppUnit: settings.circleSizeMode === 'droid' ? 'dpp' : 'pp',
    };
  }

  private renderThumbnailScene(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    prog: number,
    settings: RenderSettings,
    useRealReplay: boolean,
  ): void {
    if (!this.map || !this.diff) return;
    const blurredBgCanvas = this.ensureBackgroundCache(w, h, 0, true, 1);
    renderPlayThumbnail({
      ctx,
      w,
      h,
      prog,
      style: resolveThumbnailStyle(settings),
      map: this.map,
      diff: this.diff,
      settings,
      stats: this.computePlayThumbnailStats(settings, useRealReplay),
      bgImage: this.bgImage,
      blurredBgCanvas,
      playerAvatarImg: this.playerAvatarImg,
      skin: this.skin,
      onAssetReady: this.onAssetReady,
    });
  }

  public renderThumbnailToCanvas(
    canvas: HTMLCanvasElement,
    settings: RenderSettings,
    prog = 1,
  ): boolean {
    if (!this.map) return false;
    const eff = resolveEffectiveRenderSettings(settings, this.replay);
    const modSig = this.computeModSignature(eff);
    if (this.lastModSignature !== modSig || !this.diff) {
      this.recomputeModState(eff);
    }
    if (!this.diff) return false;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const useRealReplay = eff.useReplay && this.replay !== null && this.replay.frames.length > 0;
    this.renderThumbnailScene(ctx, canvas.width, canvas.height, prog, eff, useRealReplay);
    return true;
  }

  public exportThumbnailPngDataUrl(
    settings: RenderSettings,
    width = 1920,
    height = 1080,
  ): string | null {
    if (!this.map) return null;
    const eff = resolveEffectiveRenderSettings(settings, this.replay);
    const modSig = this.computeModSignature(eff);
    if (this.lastModSignature !== modSig || !this.diff) {
      this.recomputeModState(eff);
    }
    if (!this.diff) return null;
    const useRealReplay = eff.useReplay && this.replay !== null && this.replay.frames.length > 0;
    const blurredBgCanvas = this.ensureBackgroundCache(width, height, 0, true, 1);
    return exportPlayThumbnailPngDataUrl(
      {
        style: resolveThumbnailStyle(eff),
        map: this.map,
        diff: this.diff,
        settings: eff,
        stats: this.computePlayThumbnailStats(eff, useRealReplay),
        bgImage: this.bgImage,
        blurredBgCanvas,
        playerAvatarImg: this.playerAvatarImg,
        skin: this.skin,
        onAssetReady: this.onAssetReady,
      },
      width,
      height,
    );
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

    const introStyle = resolveIntroStyle(settings);
    if (introStyle !== 'osudroid') {
      const blurredBgCanvas = this.ensureBackgroundCache(w, h, 0, true, 1);
      renderStyledIntro({
        ctx,
        w,
        h,
        prog,
        style: introStyle,
        map: this.map,
        diff: this.diff,
        settings,
        replay: this.replay,
        useRealReplay,
        bgImage: this.bgImage,
        blurredBgCanvas,
        playerAvatarImg: this.playerAvatarImg,
        skin: this.skin,
        estSr: this.estimateDisplaySr(),
        durationMs: this.map.metadata.duration,
        onAssetReady: this.onAssetReady,
        getImageLogicalSize: (key, img) => this.getImageLogicalSize(key, img),
      });
      return;
    }

    // Exact osudroid/osu-droid GameLoaderScene.kt timing mapped onto introMs (2800ms)
    const totalMs = getIntroDurationMs(introStyle);
    const elapsedMs = Math.max(0, Math.min(totalMs, prog * totalMs));
    const easeOutCubic = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
    const easeOutExpo = (t: number) => {
      const x = Math.max(0, Math.min(1, t));
      return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
    };

    // 1. Background sprite (ScaleType.Crop, unblurred, fallback solid black)
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    if (this.bgImage && this.bgImage.naturalWidth > 0) {
      const iw = this.bgImage.naturalWidth;
      const ih = this.bgImage.naturalHeight;
      const ratio = Math.max(w / iw, h / ih);
      const dw = iw * ratio;
      const dh = ih * ratio;
      ctx.drawImage(this.bgImage, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
    }

    // 2. dimBox: alpha 0.7 during loader, fading over last 200ms to settings.backgroundDim
    const exitStartDimMs = totalMs - 200;
    const targetDim = Math.max(0, Math.min(1, settings.backgroundDim));
    const dimAlpha =
      elapsedMs >= exitStartDimMs
        ? 0.7 + (targetDim - 0.7) * Math.min(1, (elapsedMs - exitStartDimMs) / 200)
        : 0.7;
    ctx.fillStyle = `rgba(0, 0, 0, ${dimAlpha.toFixed(4)})`;
    ctx.fillRect(0, 0, w, h);

    // 3. mainContainer animation:
    // onLoadComplete: fadeIn(0.2s, OutCubic) & scaleTo(0.9 -> 1.0, 0.2s, OutCubic)
    // exit: fadeOut(0.1s, OutExpo) over final 100ms
    const enterT = easeOutCubic(elapsedMs / 200);
    const exitT = elapsedMs >= totalMs - 100 ? easeOutExpo((elapsedMs - (totalMs - 100)) / 100) : 0;
    const containerAlpha = enterT * (1 - exitT);
    const containerScale = 0.9 + 0.1 * enterT;

    if (containerAlpha <= 0.002) return;

    // 1280x720 virtual coordinate system matching Config.RES_WIDTH / RES_HEIGHT
    const s = Math.min(w / 1280, h / 720);
    const ox = (w - 1280 * s) * 0.5;
    const oy = (h - 720 * s) * 0.5;
    const accent = '#F4A9C4';
    const accentSub = 'rgba(244, 169, 196, 0.9)';

    ctx.save();
    ctx.globalAlpha = containerAlpha;
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(containerScale, containerScale);
    ctx.translate(-w * 0.5, -h * 0.5);

    // Left-aligned vertical stack (anchor=CenterLeft, origin=CenterLeft, x=60, spacing=10, width=700)
    // Font sizes from ResourceManager.java: bigFont=36, middleFont=24
    const bigPx = Math.round(36 * s);
    const midPx = Math.round(24 * s);
    const spacing = 10 * s;
    const maxTextW = 700 * s;
    const leftX = ox + 60 * s;

    const visibleMods = settings.mods.filter((m) => Boolean(MOD_ICON_MAP[m]));
    const modIconSize = 42 * s; // ModsIndicator.kt iconSize = 42f
    const modRowH = visibleMods.length > 0 ? modIconSize : 0;
    const totalStackH =
      bigPx + spacing + midPx + spacing + midPx + (modRowH > 0 ? spacing + modRowH : 0);
    let curY = oy + (720 * s - totalStackH) * 0.5;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    // Title (bigFont, accentColor)
    ctx.fillStyle = accent;
    ctx.font = `700 ${bigPx}px "Exo 2", "Onest", sans-serif`;
    this.drawTruncatedText(ctx, this.map.metadata.title, leftX, curY, maxTextW);
    curY += bigPx + spacing;

    // Difficulty version (middleFont, accentColor)
    ctx.fillStyle = accent;
    ctx.font = `600 ${midPx}px "Exo 2", "Onest", sans-serif`;
    this.drawTruncatedText(ctx, this.map.metadata.version, leftX, curY, maxTextW);
    curY += midPx + spacing;

    // Artist: "by <artist>" (middleFont, accentColor * 0.9)
    ctx.fillStyle = accentSub;
    ctx.font = `500 ${midPx}px "Onest", "Exo 2", sans-serif`;
    this.drawTruncatedText(ctx, `by ${this.map.metadata.artist}`, leftX, curY, maxTextW);
    curY += midPx + spacing;

    // ModsIndicator horizontal row (official mod icons)
    if (visibleMods.length > 0) {
      const modGap = 6 * s;
      let mx = leftX;
      for (let i = 0; i < visibleMods.length; i++) {
        const mod = visibleMods[i];
        const imgKey = MOD_ICON_MAP[mod];
        const modImg = imgKey
          ? this.skin.images[imgKey] ?? getBundledModIconImage(imgKey, this.onAssetReady)
          : undefined;
        if (modImg) {
          ctx.drawImage(modImg, mx, curY, modIconSize, modIconSize);
        } else {
          ctx.fillStyle = 'rgba(244, 169, 196, 0.22)';
          ctx.fillRect(mx, curY, modIconSize, modIconSize);
          ctx.fillStyle = accent;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `700 ${Math.max(10, Math.round(13 * s))}px "JetBrains Mono", monospace`;
          ctx.fillText(mod, mx + modIconSize * 0.5, curY + modIconSize * 0.5);
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
        }
        mx += modIconSize + modGap;
      }
    }

    // Bottom-left CircularProgressBar (32x32 at anchor=BottomLeft, x=60, y=-30)
    // reco1l CircularProgressBar.kt: track lineWidth=4f alpha=0.3, rotating 90deg arc at 360deg/s
    const spinnerSize = 32 * s;
    const spCx = ox + 60 * s + spinnerSize * 0.5;
    const spCy = oy + (720 - 30) * s - spinnerSize * 0.5;
    const trackR = spinnerSize * 0.5 - 2 * s;
    const rotRad = (elapsedMs / 1000) * Math.PI * 2;

    ctx.save();
    ctx.strokeStyle = 'rgba(244, 169, 196, 0.3)';
    ctx.lineWidth = Math.max(1.5, 4 * s);
    ctx.beginPath();
    ctx.arc(spCx, spCy, trackR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = accent;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(spCx, spCy, trackR * 0.85, rotRad, rotRad + Math.PI * 0.5);
    ctx.stroke();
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
    if (!this.map || !this.diff) return;

    const outroStyle = resolveOutroStyle(settings);
    const totalOutroMs = getOutroDurationMs(outroStyle);
    const elapsedMs = Math.max(0, Math.min(totalOutroMs, prog * totalOutroMs));
    const markT = Math.min(1, elapsedMs / 2000);

    // Gather final replay / gameplay stats
    const rStats = useRealReplay && this.replay ? this.replay.stats : null;
    const hasReplayHits = Boolean(
      rStats && rStats.count300 + rStats.count100 + rStats.count50 + rStats.countMiss > 0,
    );
    const finalScore = rStats && rStats.score > 0 ? rStats.score : state.score;
    const finalCombo = rStats && rStats.maxCombo > 0 ? rStats.maxCombo : state.maxCombo;
    const finalC300 = hasReplayHits && rStats ? rStats.count300 : state.count300;
    const finalC100 = hasReplayHits && rStats ? rStats.count100 : state.count100;
    const finalC50 = hasReplayHits && rStats ? rStats.count50 : state.count50;
    const finalMiss = hasReplayHits && rStats ? rStats.countMiss : state.countMiss;
    const finalAcc = rStats ? rStats.accuracy : state.accuracy;

    // Compute hit300k/geki, hit100k/katu and hit error metrics from judgementEvents
    let ev300k = 0;
    let ev100k = 0;
    let negSum = 0;
    let negCount = 0;
    let posSum = 0;
    let posCount = 0;
    let offSum = 0;
    let offSqSum = 0;
    let offCount = 0;
    const hitOffsets: number[] = [];
    for (let i = 0; i < this.judgementEvents.length; i++) {
      const ev = this.judgementEvents[i];
      if (ev.burstKey === 'hit300g' || ev.burstKey === 'hit300k') ev300k++;
      else if (ev.burstKey === 'hit100k') ev100k++;
      if (ev.judgement !== 0 && Number.isFinite(ev.offset)) {
        if (ev.offset < 0) {
          negSum += ev.offset;
          negCount++;
        } else if (ev.offset > 0) {
          posSum += ev.offset;
          posCount++;
        }
        offSum += ev.offset;
        offSqSum += ev.offset * ev.offset;
        offCount++;
        hitOffsets.push(ev.offset);
      }
    }
    const final300k = rStats && rStats.countGeki > 0 ? rStats.countGeki : ev300k;
    const final100k = rStats && rStats.countKatu > 0 ? rStats.countKatu : ev100k;
    const negHitErr = negCount > 0 ? negSum / negCount : 0;
    const posHitErr = posCount > 0 ? posSum / posCount : 0;
    const computedUr =
      offCount > 1
        ? 10 * Math.sqrt(Math.max(0, offSqSum / offCount - Math.pow(offSum / offCount, 2)))
        : 0;
    const finalUr = rStats && rStats.unstableRate > 0 ? rStats.unstableRate : computedUr;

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
    const gradeLetter = smallGrade.replace('ranking-', '').replace('-small', '').toUpperCase();
    const clientGradeKey = `ranking-${gradeLetter}`;
    const isPerfect =
      finalC300 + finalC100 + finalC50 + finalMiss > 0 && Math.abs(finalAcc - 1) < 1e-6;

    const totalObjs = Math.max(1, this.map.hitObjects.length);
    const estSr = this.estimateDisplaySr();
    const ms = settings.modSettings;
    const flRaw = Math.max(1.02, Math.min(1.2, 1.2 - 0.2 * ((ms?.flSizeMultiplier ?? 1.0) - 1)));
    const flMult = ms?.flComboBasedSize === false ? 1 + (flRaw - 1) / 5 : flRaw;
    const flFinal = settings.mods.includes('FR') ? 1 + (flMult - 1) / 2 : flMult;
    const hdMult = settings.mods.includes('HD') ? (ms?.hdOnlyFadeApproach ? 1.03 : 1.06) : 1;
    const modBonus = hdMult * (settings.mods.includes('HR') ? 1.04 : 1) * (settings.mods.includes('FL') ? flFinal : 1);
    const maxPpEst = (Math.pow(Math.max(0.5, 5 * Math.max(1, estSr / 0.0675) - 4), 2.2) / 10000) * modBonus;
    const replayTargetPp =
      useRealReplay && this.replay && this.replay.scoreId
        ? this.leaderboardScores.find((sc) => sc.scoreId === this.replay?.scoreId)?.pp
        : undefined;
    const curPpEst =
      replayTargetPp && replayTargetPp > 0
        ? replayTargetPp
        : Math.max(
            0,
            maxPpEst *
              Math.pow(Math.max(0.1, finalAcc), 4.2) *
              Math.pow(0.97, finalMiss) *
              Math.min(1, Math.pow(Math.max(1, finalCombo) / Math.max(1, totalObjs), 0.35)),
          );
    const ppUnit: 'dpp' | 'pp' = settings.circleSizeMode === 'droid' ? 'dpp' : 'pp';

    const playerName = useRealReplay && this.replay ? this.replay.playerName : 'Autoplay';
    const ts = useRealReplay && this.replay && this.replay.timestamp > 0 ? this.replay.timestamp : Date.now();

    if (outroStyle !== 'osudroid') {
      // Sample HP graph (exact danser-go ranking.go thinning to <= 100 points)
      const hpGraph: Array<{ time: number; hp: number }> = [];
      if (this.judgementEvents.length > 0) {
        const t0 = Math.max(0, (this.map.hitObjects[0]?.time ?? this.judgementEvents[0].time) - 100);
        hpGraph.push({ time: t0, hp: 1 });
        for (let i = 0; i < this.judgementEvents.length; i++) {
          hpGraph.push({ time: this.judgementEvents[i].time, hp: this.judgementEvents[i].hp });
        }
        while (hpGraph.length > 100) {
          for (let i = hpGraph.length - 1; i >= 0 && hpGraph.length > 100; i -= 2) {
            hpGraph.splice(i, 1);
          }
        }
      }

      // Compute slider ticks/repeats/ends and map max achievable combo
      let totalSliderTicks = 0;
      let hitSliderTicks = 0;
      let totalSliderRepeats = 0;
      let hitSliderRepeats = 0;
      let totalSliderEnds = 0;
      let hitSliderEnds = 0;
      let maxComboMap = 0;
      for (let i = 0; i < this.map.hitObjects.length; i++) {
        const obj = this.map.hitObjects[i];
        if (obj.type === 'slider') {
          const tCount = obj.ticks?.length ?? 0;
          const sCount = Math.max(1, obj.slides ?? 1);
          const repCount = Math.max(0, sCount - 1);
          totalSliderTicks += tCount;
          totalSliderRepeats += repCount;
          totalSliderEnds += 1;
          maxComboMap += 1 + repCount + tCount + 1;
          const ev = this.judgementEvents[i];
          if (!useRealReplay || ev?.judgement === 300) {
            hitSliderTicks += tCount;
            hitSliderRepeats += repCount;
            hitSliderEnds += 1;
          } else if (ev?.judgement === 100) {
            hitSliderTicks += Math.max(0, tCount - 1);
            hitSliderRepeats += repCount;
          } else if (ev?.judgement === 50) {
            hitSliderTicks += Math.floor(tCount * 0.5);
            hitSliderRepeats += Math.floor(repCount * 0.5);
          }
        } else {
          maxComboMap += 1;
        }
      }

      const stats: OutroComputedStats = {
        playerName,
        timestamp: ts,
        score: finalScore,
        maxCombo: finalCombo,
        maxComboMap: Math.max(finalCombo, maxComboMap),
        accuracy: finalAcc,
        count300: finalC300,
        count100: finalC100,
        count50: finalC50,
        countMiss: finalMiss,
        countGeki: final300k,
        countKatu: final100k,
        gradeLetter,
        smallGradeKey: smallGrade,
        isPerfect,
        sr: estSr,
        pp: curPpEst,
        maxPp: Math.max(maxPpEst, curPpEst),
        ppUnit,
        ur: finalUr,
        negErr: negHitErr,
        posErr: posHitErr,
        hitOffsets,
        hpGraph,
        sliderTicks: [hitSliderTicks, totalSliderTicks],
        sliderRepeats: [hitSliderRepeats, totalSliderRepeats],
        sliderEnds: [hitSliderEnds, totalSliderEnds],
        durationMs: this.map.metadata.duration,
      };
      const blurredBgCanvas = this.ensureBackgroundCache(w, h, 0, true, 1);
      renderStyledOutro({
        ctx,
        w,
        h,
        prog,
        style: outroStyle,
        map: this.map,
        diff: this.diff,
        settings,
        stats,
        bgImage: this.bgImage,
        blurredBgCanvas,
        playerAvatarImg: this.playerAvatarImg,
        skin: this.skin,
        onAssetReady: this.onAssetReady,
        drawScoreSprites: (targetCtx, text, dx, dy, heightPx, align = 'left', fixedCell = false) =>
          this.drawScoreSpriteText(targetCtx, text, dx, dy, heightPx, align, 'score', fixedCell),
        getImageLogicalSize: (key, img) => this.getImageLogicalSize(key, img),
      });
      return;
    }

    // 1. Background sprite (ScoringScene.java lines 101-105: width-fit, vertically centered, unblurred)
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    if (this.bgImage && this.bgImage.naturalWidth > 0) {
      const iw = this.bgImage.naturalWidth;
      const ih = this.bgImage.naturalHeight;
      const drawH = ih * (w / Math.max(1, iw));
      ctx.drawImage(this.bgImage, 0, (h - drawH) * 0.5, w, drawH);
    }

    // 1280x720 virtual coordinate space matching Config.RES_WIDTH / RES_HEIGHT
    const s = Math.min(w / 1280, h / 720);
    const ox = (w - 1280 * s) * 0.5;
    const oy = (h - 720 * s) * 0.5;

    // 2. Top dark bar bgTopRect: (0, 0, RES_WIDTH, 100), rgba(0, 0, 0, 0.8)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.fillRect(0, 0, w, oy + 100 * s);

    const getClientTex = (key: string): ImageBitmap | HTMLImageElement | undefined =>
      this.skin.images[key] ??
      this.skin.images[key.toLowerCase()] ??
      getBundledClientImage(key, this.onAssetReady);

    const drawScoreNum = (
      text: string,
      vx: number,
      vy: number,
      heightPx: number,
      fixedCell: boolean,
    ): { bottomY: number; height: number } => {
      const dx = ox + vx * s;
      const dy = oy + vy * s;
      const dh = heightPx * s;
      const res = this.drawScoreSpriteText(ctx, text, dx, dy, dh, 'left', 'score', fixedCell);
      if (!res.drawn) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `700 ${Math.round(dh * 0.92)}px "JetBrains Mono", monospace`;
        ctx.fillText(text, dx, dy);
      }
      return { bottomY: vy + heightPx, height: heightPx };
    };

    // 3. Left scaledContainer at (0, 100)
    const cY = 100;
    const panelImg = getClientTex('ranking-panel');
    if (panelImg) {
      const pw = (panelImg instanceof HTMLImageElement ? panelImg.naturalWidth : panelImg.width) || 622;
      const ph = (panelImg instanceof HTMLImageElement ? panelImg.naturalHeight : panelImg.height) || 505;
      // ScoringScene.java lines 130-131: panelr.getWidth() * 0.9f, panelr.getHeight() * 0.9f
      ctx.drawImage(panelImg, ox, oy + cY * s, pw * 0.9 * s, ph * 0.9 * s);
    } else {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
      ctx.fillRect(ox, oy + cY * s, 622 * 0.9 * s, 505 * 0.9 * s);
    }

    // Score digits: 8-digit zero-padded at (220, 18) inside scaledContainer
    const scoreStr = String(Math.max(0, Math.round(finalScore))).padStart(8, '0');
    drawScoreNum(scoreStr, 220, cY + 18, 42, true);

    // 2x3 hit judgement grid (ScoringScene.java lines 134-207)
    const drawHitIcon = (
      primaryKey: string,
      fallbackKey: string,
      fallbackLabel: string,
      fallbackColor: string,
      cx: number,
      cy: number,
    ) => {
      const tex = this.skin.images[primaryKey] ?? this.skin.images[fallbackKey];
      if (tex) {
        const useKey = this.skin.images[primaryKey] ? primaryKey : fallbackKey;
        const { w: iw, h: ih } = this.getImageLogicalSize(useKey, tex);
        // Cap max height to prevent oversized custom HD skin sprites from overlapping maxcombo/accuracy
        const maxIconH = 74;
        const scaleFit = Math.min(1, maxIconH / Math.max(1, ih));
        const dw = iw * scaleFit * s;
        const dh = ih * scaleFit * s;
        ctx.drawImage(tex, ox + cx * s - dw * 0.5, oy + (cY + cy) * s - dh * 0.5, dw, dh);
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = fallbackColor;
        ctx.font = `800 ${Math.round(32 * s)}px "Exo 2", "Onest", sans-serif`;
        ctx.fillText(fallbackLabel, ox + cx * s, oy + (cY + cy) * s);
      }
    };

    // Left column icons (x=70, y=130 / 222 / 314)
    drawHitIcon('hit300', 'hit300', '300', '#8FD3E8', 70, 130);
    drawHitIcon('hit100', 'hit100', '100', '#9EE2BD', 70, 130 + 92);
    drawHitIcon('hit50', 'hit50', '50', '#F2D69B', 70, 130 + 92 * 2);

    // Right column icons (x=340, y=130 / 222 / 314)
    drawHitIcon('hit300g', 'hit300', '300g', '#F2D69B', 340, 130);
    drawHitIcon('hit100k', 'hit100', '100k', '#9EE2BD', 340, 130 + 92);
    drawHitIcon('hit0', 'hit0', 'X', '#F28B9E', 340, 130 + 92 * 2);

    // Left column numbers (x=138, y=110 / 195 / 280)
    drawScoreNum(`${finalC300}x`, 138, cY + 110, 36, false);
    drawScoreNum(`${finalC100}x`, 138, cY + 110 + 85, 36, false);
    drawScoreNum(`${finalC50}x`, 138, cY + 110 + 85 * 2, 36, false);

    // Right column numbers (x=400, y=110 / 195 / 280)
    drawScoreNum(`${final300k}x`, 400, cY + 110, 36, false);
    drawScoreNum(`${final100k}x`, 400, cY + 110 + 85, 36, false);
    drawScoreNum(`${finalMiss}x`, 400, cY + 110 + 85 * 2, 36, false);

    // ranking-maxcombo at (20, 332) & value at (20, 370)
    const maxComboTex = getClientTex('ranking-maxcombo');
    if (maxComboTex) {
      const mw = (maxComboTex instanceof HTMLImageElement ? maxComboTex.naturalWidth : maxComboTex.width) || 162;
      const mh = (maxComboTex instanceof HTMLImageElement ? maxComboTex.naturalHeight : maxComboTex.height) || 50;
      const { w: lw, h: lh } = this.skin.images['ranking-maxcombo']
        ? this.getImageLogicalSize('ranking-maxcombo', maxComboTex)
        : { w: mw, h: mh };
      ctx.drawImage(maxComboTex, ox + 20 * s, oy + (cY + 332) * s, lw * s, lh * s);
    } else {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.round(20 * s)}px "Exo 2", sans-serif`;
      ctx.fillText('MAX COMBO', ox + 20 * s, oy + (cY + 340) * s);
    }
    drawScoreNum(`${finalCombo}x`, 20, cY + 370, 38, false);

    // ranking-accuracy at (260, 332) & value at (260, 370)
    const accTex = getClientTex('ranking-accuracy');
    if (accTex) {
      const aw = (accTex instanceof HTMLImageElement ? accTex.naturalWidth : accTex.width) || 192;
      const ah = (accTex instanceof HTMLImageElement ? accTex.naturalHeight : accTex.height) || 58;
      const { w: lw, h: lh } = this.skin.images['ranking-accuracy']
        ? this.getImageLogicalSize('ranking-accuracy', accTex)
        : { w: aw, h: ah };
      ctx.drawImage(accTex, ox + 260 * s, oy + (cY + 332) * s, lw * s, lh * s);
    } else {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.round(20 * s)}px "Exo 2", sans-serif`;
      ctx.fillText('ACCURACY', ox + 260 * s, oy + (cY + 340) * s);
    }
    const accRes = drawScoreNum(`${(finalAcc * 100).toFixed(2)}%`, 260, cY + 370, 38, false);

    // ranking-perfect when StatisticV2.isPerfect() (accuracy == 1.0)
    if (isPerfect) {
      const perfTex = getClientTex('ranking-perfect');
      if (perfTex) {
        const pw = (perfTex instanceof HTMLImageElement ? perfTex.naturalWidth : perfTex.width) || 478;
        const ph = (perfTex instanceof HTMLImageElement ? perfTex.naturalHeight : perfTex.height) || 150;
        const { w: lw, h: lh } = this.skin.images['ranking-perfect']
          ? this.getImageLogicalSize('ranking-perfect', perfTex)
          : { w: pw, h: ph };
        ctx.drawImage(perfTex, ox, oy + (accRes.bottomY + 10) * s, lw * s, lh * s);
      }
    }

    // 4. Top-right ranking-title centered at x = 1280 * 5 / 6, y = 0
    const titleTex = getClientTex('ranking-title');
    if (titleTex) {
      const tw = (titleTex instanceof HTMLImageElement ? titleTex.naturalWidth : titleTex.width) || 269;
      const th = (titleTex instanceof HTMLImageElement ? titleTex.naturalHeight : titleTex.height) || 90;
      const { w: lw, h: lh } = this.skin.images['ranking-title']
        ? this.getImageLogicalSize('ranking-title', titleTex)
        : { w: tw, h: th };
      const tx = ox + ((1280 * 5) / 6 - lw * 0.5) * s;
      ctx.drawImage(titleTex, tx, oy, lw * s, lh * s);
    }

    // 5. Right grade mark centered at x = 1280 * 5 / 6, y = 80
    // ScoringScene.java lines 229-235: ParallelEntityModifier(FadeInModifier(2), ScaleModifier(2, 2, 1))
    const markTex = getClientTex(clientGradeKey) ?? this.skin.images[smallGrade];
    const markWLogical = markTex
      ? this.skin.images[clientGradeKey]
        ? this.getImageLogicalSize(clientGradeKey, markTex).w
        : this.skin.images[smallGrade]
          ? this.getImageLogicalSize(smallGrade, markTex).w
          : (markTex instanceof HTMLImageElement ? markTex.naturalWidth : markTex.width) || 341
      : 341;
    const markHLogical = markTex
      ? this.skin.images[clientGradeKey]
        ? this.getImageLogicalSize(clientGradeKey, markTex).h
        : this.skin.images[smallGrade]
          ? this.getImageLogicalSize(smallGrade, markTex).h
          : (markTex instanceof HTMLImageElement ? markTex.naturalHeight : markTex.height) || 418
      : 418;
    const markX = (1280 * 5) / 6 - markWLogical * 0.5;
    const markY = 80;
    const markScale = 2 - markT;
    const markAlpha = markT;

    ctx.save();
    ctx.globalAlpha = markAlpha;
    const mCx = ox + (markX + markWLogical * 0.5) * s;
    const mCy = oy + (markY + markHLogical * 0.5) * s;
    ctx.translate(mCx, mCy);
    ctx.scale(markScale, markScale);
    if (markTex) {
      ctx.drawImage(markTex, -markWLogical * 0.5 * s, -markHLogical * 0.5 * s, markWLogical * s, markHLogical * s);
    } else {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = gradeLetter.startsWith('X') || gradeLetter.startsWith('S') ? '#F4A9C4' : '#FFFFFF';
      ctx.font = `800 ${Math.round(240 * s)}px "Exo 2", sans-serif`;
      ctx.fillText(gradeLetter, 0, 0);
    }
    ctx.restore();

    // 6. Active mod icons row (ScoringScene.java lines 341-353)
    // modX = mark.getX() - 30, modY = mark.getY() + mark.getHeight() * 2 / 3, size 68x66, step -30
    const visibleMods = settings.mods.filter((m) => Boolean(MOD_ICON_MAP[m]));
    if (visibleMods.length > 0) {
      let modX = markX - 30;
      const modY = markY + (markHLogical * 2) / 3;
      const modW = 68 * s;
      const modH = 66 * s;
      for (let i = 0; i < visibleMods.length; i++) {
        const mod = visibleMods[i];
        const imgKey = MOD_ICON_MAP[mod];
        const modImg = imgKey
          ? this.skin.images[imgKey] ?? getBundledModIconImage(imgKey, this.onAssetReady)
          : undefined;
        if (modImg) {
          ctx.drawImage(modImg, ox + modX * s, oy + modY * s, modW, modH);
        } else {
          ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
          ctx.fillRect(ox + modX * s, oy + modY * s, modW, modH);
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `700 ${Math.round(18 * s)}px "JetBrains Mono", monospace`;
          ctx.fillText(mod, ox + modX * s + modW * 0.5, oy + modY * s + modH * 0.5);
        }
        modX -= 30;
      }
    }

    // 7. Top-left 3 metadata lines (ScoringScene.java lines 355-414)
    // Fonts from ResourceManager.java: font=28, smallFont=21
    const fontPx = Math.round(28 * s);
    const smallPx = Math.round(21 * s);
    const infoStr = `${this.map.metadata.artist} - ${this.map.metadata.title} [${this.map.metadata.version}]`;

    let mapperStr = `Beatmap by ${this.map.metadata.creator}`;
    const customParts: string[] = [];
    if (settings.mods.includes('CS') && ms?.customSpeed && Math.abs(ms.customSpeed - 1) > 0.001) {
      customParts.push(`${ms.customSpeed.toFixed(2)}x`);
    }
    if (settings.mods.includes('DA')) {
      if (ms?.daAR != null) customParts.push(`AR${ms.daAR.toFixed(1)}`);
      if (ms?.daOD != null) customParts.push(`OD${ms.daOD.toFixed(1)}`);
      if (ms?.daCS != null) customParts.push(`CS${ms.daCS.toFixed(1)}`);
      if (ms?.daHP != null) customParts.push(`HP${ms.daHP.toFixed(1)}`);
    }
    if (settings.mods.includes('FL')) {
      if (ms?.flFollowDelay != null && Math.abs(ms.flFollowDelay - 0.12) > 0.001) {
        customParts.push(`FLD${ms.flFollowDelay.toFixed(2)}`);
      }
      if (ms?.flSizeMultiplier != null && Math.abs(ms.flSizeMultiplier - 1.0) > 0.001) {
        customParts.push(`${ms.flSizeMultiplier.toFixed(2)}x`);
      }
    }
    if (customParts.length > 0) {
      mapperStr += ` [${customParts.join(',')}]`;
    }

    const d = new Date(ts);
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const dateStr = `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    const playerStr = `Played by ${playerName} on ${dateStr}`;

    const topMaxW = Math.max(200, ((1280 * 5) / 6 - 150) * s);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';

    let topY = oy + 2 * s;
    ctx.font = `600 ${fontPx}px "Onest", "Exo 2", sans-serif`;
    this.drawTruncatedText(ctx, infoStr, ox + 4 * s, topY, topMaxW);
    topY += fontPx + 4 * s;

    ctx.font = `400 ${smallPx}px "Onest", "Exo 2", sans-serif`;
    this.drawTruncatedText(ctx, mapperStr, ox + 4 * s, topY, topMaxW);
    topY += smallPx + 4 * s;

    this.drawTruncatedText(ctx, playerStr, ox + 4 * s, topY, topMaxW);

    // 8. Bottom statistics box (ScoringScene.java lines 516-540)
    // Positioned at x=240, y=720 - boxH - 4, rgba(0, 0, 0, 0.5)
    const statLines: string[] = [
      `${estSr.toFixed(2)}★ | ${curPpEst.toFixed(2)}/${Math.max(maxPpEst, curPpEst).toFixed(2)}${ppUnit}`,
    ];
    if (finalUr > 0) {
      statLines.push(`Error: ${negHitErr.toFixed(2)}ms - ${posHitErr.toFixed(2)}ms avg`);
      statLines.push(`Unstable Rate: ${finalUr.toFixed(2)}`);
    }

    ctx.font = `400 ${smallPx}px "Onest", "JetBrains Mono", sans-serif`;
    let maxStatW = 0;
    for (const line of statLines) {
      const mw = ctx.measureText(line).width;
      if (mw > maxStatW) maxStatW = mw;
    }
    const lineH = Math.round(smallPx * 1.24);
    const textBlockH = statLines.length * lineH;
    const boxW = maxStatW + 12 * s;
    const boxH = textBlockH + 4 * s;
    const boxX = ox + 240 * s;
    const boxY = oy + 720 * s - boxH - 4 * s;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (let i = 0; i < statLines.length; i++) {
      ctx.fillText(statLines[i], boxX + 4 * s, boxY + 2 * s + i * lineH);
    }
  }

  private drawKeyOverlay(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: ActiveGameplayState,
    _frameDt = 16,
    _didSeek = false,
  ): void {
    const hudScale = Math.min(w / 1280, h / 720);
    const box = Math.max(26, Math.round(44 * hudScale));
    const gap = Math.max(4, Math.round(6 * hudScale));
    const pad = Math.round(14 * hudScale);
    const x = w - pad - box;
    const totalH = box * 2 + gap;
    const minY = this.lastHudTopRightY + 10 * hudScale;
    const maxY = Math.max(minY, this.lastHudBottomRightY - 10 * hudScale - totalH);
    const yBase = Math.max(minY, Math.min(maxY, h * 0.5 - totalH * 0.5));

    const drawKey = (label: string, y: number, press: number, pulse: number, count: number, keyId: string) => {
      const kScale = 1 - 0.14 * press;
      const cx = x + box * 0.5;
      const cy = y + box * 0.5;
      const bgR = Math.round(10 + (244 - 10) * press);
      const bgG = Math.round(8 + (169 - 8) * press);
      const bgB = Math.round(10 + (196 - 10) * press);
      const bgA = 0.78 + 0.16 * press;
      const txR = Math.round(250 + (20 - 250) * press);
      const txG = Math.round(244 + (9 - 244) * press);
      const txB = Math.round(247 + (14 - 247) * press);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(kScale, kScale);
      if (press > 0.05) {
        ctx.shadowColor = 'rgba(244, 169, 196, 0.55)';
        ctx.shadowBlur = 12 * hudScale * press;
      }
      ctx.fillStyle = `rgba(${bgR},${bgG},${bgB},${bgA.toFixed(3)})`;
      ctx.strokeStyle = `rgba(244,169,196,${(0.22 + 0.78 * press).toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.fillRect(-box * 0.5, -box * 0.5, box, box);
      ctx.strokeRect(-box * 0.5, -box * 0.5, box, box);
      ctx.shadowBlur = 0;

      const tScale = 1 + 0.14 * pulse;
      ctx.scale(tScale, tScale);
      const kFontPx = Math.max(10, Math.round(box * 0.34));
      ctx.fillStyle = `rgb(${txR},${txG},${txB})`;
      ctx.font = `600 ${kFontPx}px "JetBrains Mono", monospace`;
      this.drawOdometerText(ctx, keyId, count > 0 ? String(count) : label, 0, 0, kFontPx, 'center', 'middle', 72);
      ctx.restore();
    };

    drawKey('K1', yBase, this.k1PressAnim, this.k1CountPulse, state.k1Count, 'key-k1');
    drawKey('K2', yBase + box + gap, this.k2PressAnim, this.k2CountPulse, state.k2Count, 'key-k2');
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
    frameDt = 16,
    didSeek = false,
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
      const elapsedMs = Math.max(0, timeMs - ev.time);
      const age = 1 - elapsedMs / 3333;
      if (age <= 0.02) continue;
      const enter = elapsedMs < 110 ? 1 - Math.pow(1 - elapsedMs / 110, 3) : 1;
      const frac = Math.max(-1, Math.min(1, ev.offset / maxWindow));
      const tx = centerX + frac * (totalW * 0.5);
      weightedSum += frac * age;
      weightTotal += age;
      const tickH = totalH * (0.45 + 0.55 * enter);
      ctx.globalAlpha = age * 0.85 * (0.4 + 0.6 * enter);
      ctx.fillStyle =
        ev.judgement === 300
          ? 'rgb(70, 180, 220)'
          : ev.judgement === 100
            ? 'rgb(100, 220, 40)'
            : 'rgb(200, 180, 110)';
      ctx.fillRect(tx - indW * 0.5, centerY - tickH * 0.5, indW, tickH);
    }
    ctx.globalAlpha = 1;

    // Smoothly gliding average error triangle marker above meter
    if (weightTotal > 0.1) {
      const targetAvgFrac = weightedSum / weightTotal;
      if (didSeek || !this.hasErrorAvgInit) {
        this.displayErrorAvgFrac = targetAvgFrac;
        this.hasErrorAvgInit = true;
      } else {
        this.displayErrorAvgFrac += (targetAvgFrac - this.displayErrorAvgFrac) * (1 - Math.exp(-frameDt / 130));
      }
      const ax = centerX + this.displayErrorAvgFrac * (totalW * 0.5);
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

