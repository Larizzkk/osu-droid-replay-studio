export interface Vec2 {
  x: number;
  y: number;
}

export interface TimingPoint {
  time: number;
  beatLength: number;
  meter: number;
  sampleSet: number;
  sampleIndex: number;
  volume: number;
  uninherited: boolean;
  effects: number;
}

export type CurveType = 'L' | 'B' | 'P' | 'C';

export interface HitObject {
  index: number;
  x: number;
  y: number;
  time: number;
  endTime: number;
  type: 'circle' | 'slider' | 'spinner';
  rawType: number;
  newCombo: boolean;
  comboSkip: number;
  comboIndex: number;
  comboNumber: number;
  hitSound: number;
  // Slider specifics
  curveType?: CurveType;
  controlPoints?: Vec2[];
  slides?: number;
  length?: number;
  path?: Vec2[];
  pathLengths?: number[];
  totalPathLength?: number;
  slideDuration?: number;
  ticks?: Array<{ time: number; x: number; y: number; span: number }>;
  // Cached timing / style
  sampleSet?: number;
  additionSet?: number;
  volume?: number;
  stackHeight: number;
  stackedX: number;
  stackedY: number;
  // Computed in gameplay space after mods
  renderX?: number;
  renderY?: number;
  // Immutable parsed geometry restored before applying RN/MR/FR/RV6 mods
  origX?: number;
  origY?: number;
  origPath?: Vec2[];
  origTicks?: Array<{ time: number; x: number; y: number; span: number }>;
  // Per-object preempt override (e.g. ModFreezeFrame)
  timePreemptOverride?: number;
  // Auto / Replay judgement annotation
  hitTime?: number;
  judgement?: 300 | 100 | 50 | 0;
  hitOffset?: number;
}

export interface BreakPeriod {
  start: number;
  end: number;
}

export interface BeatmapMetadata {
  title: string;
  titleUnicode: string;
  artist: string;
  artistUnicode: string;
  creator: string;
  version: string;
  source: string;
  beatmapId: number;
  beatmapSetId: number;
  audioFilename: string;
  audioLeadIn: number;
  previewTime: number;
  backgroundFilename: string;
  stackLeniency: number;
  mode: number;
  hp: number;
  cs: number;
  od: number;
  ar: number;
  sliderMultiplier: number;
  sliderTickRate: number;
  md5: string;
  bpmMin: number;
  bpmMax: number;
  bpmMain: number;
  duration: number;
}

export interface BeatmapData {
  metadata: BeatmapMetadata;
  comboColors: string[];
  timingPoints: TimingPoint[];
  breaks: BreakPeriod[];
  hitObjects: HitObject[];
  strainPoints: number[]; // Normalized 0..1 intensity buckets for timeline graph
  audioBytes?: ArrayBuffer;
  backgroundUrl?: string;
  backgroundMime?: string;
  rawText: string;
}

export interface BeatmapDiffOption {
  name: string;
  rawText: string;
  version: string;
  md5: string;
  mode: number;
  hitObjectCount: number;
  ar: number;
  cs: number;
  od: number;
}

export interface MirrorBeatmapDiff {
  id: number;
  version: string;
  difficultyRating: number;
  ar: number;
  cs: number;
  od: number;
  hp: number;
  bpm: number;
  totalLength: number;
  mode: number;
  checksum?: string;
}

export interface MirrorBeatmapSet {
  id: number;
  title: string;
  artist: string;
  creator: string;
  status: string;
  bpm: number;
  source: string;
  coverUrl: string;
  beatmaps: MirrorBeatmapDiff[];
}

export enum ModBit {
  None = 0,
  NF = 1 << 0,
  EZ = 1 << 1,
  TD = 1 << 2,
  HD = 1 << 3,
  HR = 1 << 4,
  SD = 1 << 5,
  DT = 1 << 6,
  RX = 1 << 7,
  HT = 1 << 8,
  NC = 1 << 9,
  FL = 1 << 10,
  AT = 1 << 11,
  PF = 1 << 14,
}

export type ModKey =
  | 'AT'
  | 'HD'
  | 'HR'
  | 'DT'
  | 'NC'
  | 'EZ'
  | 'HT'
  | 'FL'
  | 'NF'
  | 'PR'
  | 'SD'
  | 'PF'
  | 'RX'
  | 'AP'
  | 'SC'
  | 'RE'
  | 'DA'
  | 'CS'
  | 'MR'
  | 'V2'
  | 'FR'
  | 'RN'
  | 'MU'
  | 'WU'
  | 'WD'
  | 'SY'
  | 'TC'
  | 'AD'
  | 'RV6'
  | 'BR';

export type ApproachDifferentStyle =
  | 'Linear'
  | 'Gravity'
  | 'InOut1'
  | 'InOut2'
  | 'Accelerate1'
  | 'Accelerate2'
  | 'Accelerate3'
  | 'Decelerate1'
  | 'Decelerate2'
  | 'Decelerate3'
  | 'BounceIn'
  | 'BounceOut'
  | 'BounceInOut';

export type MirrorMode = 'horizontal' | 'vertical' | 'both';

export interface ModSettingsConfig {
  customSpeed?: number; // ModCustomSpeed (0.50..2.00)
  daCS?: number | null; // ModDifficultyAdjust
  daAR?: number | null;
  daOD?: number | null;
  daHP?: number | null;
  mirrorMode?: MirrorMode; // ModMirror
  hdOnlyFadeApproach?: boolean; // ModHidden.onlyFadeApproachCircles
  flFollowDelay?: number; // ModFlashlight (0.12..1.20s)
  flSizeMultiplier?: number; // ModFlashlight (0.5..2.0x)
  flComboBasedSize?: boolean; // ModFlashlight
  adScale?: number; // ModApproachDifferent (1.5..10.0)
  adStyle?: ApproachDifferentStyle; // ModApproachDifferent
  wuInitialRate?: number; // ModWindUp
  wuFinalRate?: number;
  wdInitialRate?: number; // ModWindDown
  wdFinalRate?: number;
  mutedInverse?: boolean; // ModMuted
  mutedComboCount?: number;
  mutedAffectsHitSounds?: boolean;
  randomSeed?: number | null; // ModRandom
  randomAngleSharpness?: number;
  showFirstApproachCircle?: boolean; // Config.isShowFirstApproachCircle
  brSpinSpeed?: number; // Barrel Roll RPM (0.02..12.0, default 0.5)
  brDirection?: 'cw' | 'ccw'; // Barrel Roll direction
}

export type AutoPlayStyle =
  | 'spline'
  | 'flower'
  | 'momentum'
  | 'bezier'
  | 'circular'
  | 'linear'
  | 'axis'
  | 'aggressive'
  | 'exgon'
  | 'pippi';

export type SpinnerMoverStyle = 'circle' | 'heart' | 'triangle' | 'square' | 'cube';
export type SliderDanceMode = 'off' | 'on' | 'random';
export type BreakMovementStyle = 'center' | 'idle' | 'wait' | 'mover';

export interface ReplayCursorFrame {
  time: number; // ms
  x: number; // osu! playfield 0..512
  y: number; // osu! playfield 0..384
  pointerId: number; // multi-touch finger index (0..9)
  type: 'move' | 'down' | 'up';
  keys?: number; // bitmask for .osr K1/K2/M1/M2
}

export interface ReplayHitStats {
  score: number;
  maxCombo: number;
  count300: number;
  count100: number;
  count50: number;
  countMiss: number;
  countGeki: number;
  countKatu: number;
  accuracy: number;
  unstableRate: number;
}

export interface ReplayData {
  format: 'odr' | 'osr';
  version: number;
  playerName: string;
  beatmapMd5: string;
  beatmapsetName?: string;
  beatmapName?: string;
  mapName: string;
  scoreId?: string;
  timestamp: number;
  mods: ModKey[];
  modSettings?: ModSettingsConfig;
  stats: ReplayHitStats;
  frames: ReplayCursorFrame[]; // sorted by time
  pointerCount: number;
  judgementEvents: Array<{
    time: number;
    objectIndex: number;
    judgement: 300 | 100 | 50 | 0;
    offset: number;
    x: number;
    y: number;
  }>;
  sourceLabel: string;
  /** Score server that served the replay: the official osu!droid servers or a relax server. */
  scoreServer?: 'vanilla' | 'relax';
}

export interface HudElementLayoutConfig {
  type: string;
  x: number;
  y: number;
  anchor: string;
  origin: string;
  scale: number;
}

export interface SkinJsonConfig {
  name?: string;
  author?: string;
  version?: number;
  // ComboColor
  comboColors?: string[];
  forceOverrideComboColor?: boolean;
  // Slider (official osu!droid skin.json + skin.ini)
  sliderFollowComboColor?: boolean;
  sliderBorderColor?: string;
  sliderBorderWidth?: number;
  sliderTrackOverride?: string;
  sliderBodyColor?: string;
  sliderBodyBaseAlpha?: number;
  sliderBodyWidth?: number;
  sliderHintEnable?: boolean;
  sliderHintAlpha?: number;
  sliderHintWidth?: number;
  sliderHintShowMinLength?: number;
  sliderHintColor?: string;
  sliderBallFlip?: boolean;
  sliderBallTint?: boolean;
  sliderBallColor?: string;
  // Cursor
  cursorSize?: number;
  cursorRotate?: boolean;
  rotateCursorTrail?: boolean;
  cursorExpand?: boolean;
  cursorCentre?: boolean;
  // Fonts & prefixes
  hitCirclePrefix?: string;
  hitCircleOverlap?: number;
  scorePrefix?: string;
  scoreOverlap?: number;
  comboPrefix?: string;
  comboOverlap?: number;
  comboTextScale?: number;
  animationFramerate?: number;
  // Utils
  limitComboTextLength?: boolean;
  disableKiai?: boolean;
  // Color (HUD/UI theme colors from skin.json)
  menuItemDefaultColor?: string;
  menuItemVersionsDefaultColor?: string;
  menuItemSelectedTextColor?: string;
  menuItemDefaultTextColor?: string;
  // Layout metadata from skin.json
  layout?: Record<string, { w?: number; h?: number; x?: number; y?: number; scale?: number; scaleWhenHold?: boolean }>;
  hudLayout?: HudElementLayoutConfig[];
  // Detected config files present in skin archive
  hasSkinIni?: boolean;
  hasSkinJson?: boolean;
}

export type SkinPresetId =
  | 'procedural'
  | 'preset-mono'
  | 'preset-cyan'
  | 'preset-whitecat'
  | 'preset-sakura'
  | 'preset-mint';

export interface SkinPresetMeta {
  id: SkinPresetId;
  name: string;
  subtitle: string;
  colors: string[];
  ringColor: string;
  cursorColor: string;
}

export interface SkinLibraryItem {
  id: number;
  slug: string;
  name: string;
  author: string;
  version: string;
  timesUsed: number;
  hasCursorMiddle: boolean;
  modified: boolean;
  previewUrl: string;
  gridPreviewUrl: string;
  downloadUrl: string;
}

export interface CustomOrdrSkinInfo {
  found: boolean;
  removed: boolean;
  message: string;
  skinName?: string;
  skinAuthor?: string;
  downloadLink?: string;
}

export interface OsuDroidSkinCatalogItem {
  name: string;
  jsonName: string;
  version: string;
  lastUpdated: string;
  downloadLink: string;
  previewLink: string;
}

export interface SkinAssets {
  id: string;
  name: string;
  source: 'osudroid' | 'custom' | 'procedural' | 'ordr';
  config: SkinJsonConfig;
  images: Record<string, ImageBitmap | HTMLImageElement>;
  /** 2 when sourced from an @2x asset so logical 720p dimensions stay 1:1 with osu!droid */
  imageScales?: Record<string, 1 | 2>;
  sounds: Record<string, ArrayBuffer>;
  loadedImageCount: number;
  loadedSoundCount: number;
}

export interface ActivityTask {
  id: 'skin' | 'map-search' | 'map-download' | 'replay-fetch' | 'replay-lookup' | 'export';
  label: string;
  detail?: string;
  /** 0..1 when determinate, null when indeterminate */
  progress: number | null;
  cancellable: boolean;
  onCancel?: () => void;
}

export interface StoredSkinMeta {
  id: string;
  name: string;
  source: 'custom' | 'ordr';
  slug?: string;
  createdAt: number;
  fileCount: number;
}

export type HudPresetId =
  | 'osudroid'
  | 'osudroid-full'
  | 'tosu-btmc'
  | 'tosu-luscent'
  | 'tosu-anon'
  | 'tosu-comfortaa'
  | 'tosu-modern'
  | 'tosu-simple'
  | 'tosu-compact'
  | 'tosu-souei'
  | 'tosu-evos'
  | 'tosu-simplistic'
  | 'tosu-minimal'
  | 'tosu-osulike'
  | 'tosu-nekomimi'
  | 'tosu-broadcast'
  | 'tosu-glass'
  | 'tosu-tokyo'
  | 'tosu-kuro'
  | 'tosu-paradox'
  | 'dr-cpol-arms'
  | 'dr-cpol-panels'
  | 'dr-extra'
  | 'ord-stable-plus'
  | 'ord-showcase'
  | 'ord-arc'
  | 'ord-block'
  | 'ord-hairline'
  | 'ord-arcade'
  | 'ord-riso'
  | 'ord-visor'
  | 'ord-facet'
  | 'ord-arc-vertical'
  | 'ord-block-vertical'
  | 'ord-hairline-vertical'
  | 'ord-arcade-vertical'
  | 'ord-riso-vertical'
  | 'ord-visor-vertical'
  | 'ord-facet-vertical'
  | 'off';

export type ThumbnailStyleId =
  | 'osu-thumb-reference'
  | 'osu-thumb-cute'
  | 'osu-thumb-adaptable'
  | 'osu-thumb-showcase'
  | 'cpol-classic';

export type IntroStyleId =
  | 'osudroid'
  | 'danser'
  | 'lazer-argon'
  | 'cpol'
  | 'circle-people'
  | 'osustable'
  | 'btmc-stream'
  | 'owc-broadcast'
  | 'droid-render'
  | 'ord-director'
  | 'tokyo-neon'
  | 'sakura-kiai'
  | 'minimal-cinema';

export type OutroStyleId =
  | 'osudroid'
  | 'osustable'
  | 'lazer-argon'
  | 'danser'
  | 'cpol'
  | 'circle-people'
  | 'droid-render'
  | 'ord-director'
  | 'btmc-stream'
  | 'owc-broadcast'
  | 'tosu-glass'
  | 'tokyo-neon'
  | 'minimal-cinema';

export interface RenderSettings {
  backgroundDim: number; // 0..1
  playfieldSize: number; // 0.50..1.00 (GameScene.java SmoothCamera zoom)
  playfieldVerticalPos: number; // 0..1 (Config.playfieldVerticalPosition, 0.5 = center)
  showPlayfieldBorder: boolean; // GameScene.java sceneBorder when playfieldSize < 1.0
  circleSizeMode: 'droid' | 'standard'; // osu!droid GameMode.Droid vs osu!standard
  spinnerStyle: 'modern' | 'classic'; // GameplayModernSpinner vs GameplaySpinner
  showSliderEndCircles: boolean; // toggle GameplaySlider tailCirclePiece
  showComboNumbers: boolean; // toggle NumberedCirclePiece digits
  includeThumbnail?: boolean; // optional pre-intro 1:1 osu! play cover card
  thumbnailStyle?: ThumbnailStyleId;
  thumbnailDurationMs?: number; // 1000..5000 (default 2000)
  includeIntro: boolean; // optional pre-gameplay beatmap card intro
  introStyle?: IntroStyleId;
  includeOutro: boolean; // optional post-gameplay ranking screen outro
  outroStyle?: OutroStyleId;
  skipIntro?: boolean; // auto-skip long empty map intros (> 4.5s before first object)
  fadeInOut?: boolean; // smooth fade-in from black at start & fade-out to black at end
  cursorSize: number; // 0.5..2.0
  cursorTrailLength: number; // 0..40 points
  longTrailEnabled?: boolean; // danser-go ForceLongTrail (additive dense trail)
  longTrailLength?: number; // danser-go LongTrailLength (256..8192, default 2048)
  longTrailDensity?: number; // danser-go LongTrailDensity (0.2..3.0, default 1.0)
  showHud: boolean;
  hudPreset?: HudPresetId;
  showKeyOverlay: boolean;
  showHitErrorBar: boolean;
  showUrCounter?: boolean;
  showPpCounter?: boolean;
  showTosuOverlay?: boolean; // compact tosu! live PP/FC, 100/50/X, and SR/CS/AR/OD/BPM overlay
  showHitCounters?: boolean;
  showSpeedCounters?: boolean;
  showColorHitErrorMeter?: boolean;
  showAimErrorMeter?: boolean;
  showLinearProgress?: boolean;
  showLeaderboard?: boolean;
  showStrainOverlay: boolean;
  showFollowPoints: boolean;
  showHitBursts: boolean;
  snakingSliders: boolean;
  // osu!droid+ customizable visual, cursor & danser features
  backgroundBlur?: boolean;
  parallaxEnabled?: boolean;
  parallaxStrength?: number; // 0..1 (default 0.35)
  trianglesEnabled?: boolean;
  triangleDensity?: number; // 0.3..3.0 (default 1.0)
  triangleScale?: number; // 0.4..2.2 (default 1.0)
  triangleSpeed?: number; // 0.4..2.5 (default 1.0)
  kiaiFlash?: boolean;
  kiaiFlashBrightness?: number; // 0.05..0.60 (default 0.20)
  kiaiParticles?: boolean;
  hitCirclePulse?: boolean;
  shaderEffects?: boolean;
  bloomIntensity?: number; // 0.02..0.25 (default 0.08 per BloomEffect.TAP_INTENSITY)
  cursorSquashStretch?: boolean;
  cursorDirectionalBlur?: boolean;
  cursorRipple?: boolean;
  automaticCursorSizing?: boolean;
  autoPlayStyle?: AutoPlayStyle;
  autoSliderDance?: SliderDanceMode; // danser-go SliderDance / RandomSliderDance
  autoSpinnerMover?: SpinnerMoverStyle; // danser-go spinners (circle/heart/triangle/square/cube)
  autoSpinnerRadius?: number; // danser-go Spinners[].Radius (default 100)
  autoBreakStyle?: BreakMovementStyle; // danser-go break-time cursor behavior
  linearChoppyLongObjects?: boolean; // danser-go Linear.ChoppyLongObjects (60Hz slider/spinner stepping)
  resolve2BObjects?: boolean; // danser-go Solve2B overlapping sliders & sub-spinners
  mandalaMirrors?: number; // 0..8
  breakOverlayStyle?: 'lazer' | 'classic';
  musicVolume: number; // 0..1
  hitsoundVolume: number; // 0..1
  playbackRate: number; // 0.25..2.0
  mods: ModKey[];
  modSettings?: ModSettingsConfig;
  useReplay: boolean; // if false or no replay, uses optimized Auto bot
  // Export settings
  exportWidth: number;
  exportHeight: number;
  exportFps: 24 | 30 | 48 | 60 | 90 | 120 | 144 | 240;
  exportBitrateMbps: number;
  exportBitrateMode?: 'variable' | 'constant';
  exportQualityPreset?: 'compact' | 'balanced' | 'high' | 'ultra' | 'custom';
  exportKeyframeIntervalSec?: 1 | 2 | 4;
  exportAudioBitrateKbps?: 128 | 192 | 256 | 320;
  exportEncoderSpeed?: 'fast' | 'quality';
  exportAspect: '16:9' | '4:3' | '9:16';
  exportFormat: 'auto' | 'mp4' | 'webm';
  exportIncludeAudio: boolean;
  battle?: BattleSettings;
}

export type BattleMode = 'combo_break' | 'max_combo' | 'x_replays' | 'vs' | 'ss_or_quit';
export type BattleSortBy = 'score' | 'pp' | 'accuracy';

export interface BattleSettings {
  enabled: boolean;
  mode: BattleMode;
  sortBy: BattleSortBy;
  liveSort: boolean;
  graceEndTimeSec: number; // default -10 (matches danser-go knockout.go)
  minPlayers: number; // minimum alive players (default 1)
  bubbleMinimumCombo: number; // default 200 (used in x_replays)
  revivePlayersAtEnd: boolean; // default false
  hideOverlayOnBreaks: boolean; // default false
  addDanser: boolean; // include an auto cursor named "danser"
  minCursorSize: number; // danser-go default 3.0
  maxCursorSize: number; // danser-go default 7.0
}

export interface BattlePlayerEntry {
  id: string;
  name: string;
  color?: string;
  source: 'leaderboard' | 'manual' | 'file' | 'auto';
  scoreId?: string;
  replay?: ReplayData;
  mods: ModKey[];
  maxCombo?: number;
  targetScore?: number;
  targetPp?: number;
  targetAcc?: number;
  status: 'loading' | 'ready' | 'error';
  error?: string;
}

export type ReplayServerSource = 'auto' | 'osudroid' | 'odrx';

export interface OsuDroidApiScore {
  scoreId: string;
  uid: number;
  username: string;
  filename: string;
  hash: string;
  beatmapId?: number;
  score: number;
  combo: number;
  mark: string;
  mods: string;
  accuracy: number; // 0..1
  pp?: number;
  perfect?: number;
  good?: number;
  bad?: number;
  miss?: number;
  date?: string | number;
  rank?: number;
  avatarUrl: string;
  server?: 'osudroid' | 'odrx';
}

export interface OsuDroidApiProfile {
  uid: number;
  username: string;
  globalRank: number;
  countryRank: number;
  region: string;
  overallScore: number;
  overallPp: number;
  overallAccuracy: number;
  playcount: number;
  avatarUrl: string;
  topPlays: OsuDroidApiScore[];
  server?: 'osudroid' | 'odrx';
}

export interface RenderJobState {
  status: 'idle' | 'preparing' | 'rendering' | 'finalizing' | 'done' | 'error' | 'cancelled';
  progress: number; // 0..1
  currentFrame: number;
  totalFrames: number;
  elapsedSec: number;
  etaSec: number;
  codecLabel: string;
  outputUrl?: string;
  outputBlob?: Blob;
  outputFilename?: string;
  outputSizeBytes?: number;
  error?: string;
}

export type ActiveSidebarTab = 'maps' | 'replay' | 'battle' | 'skins' | 'settings' | 'export';

export interface ActiveGameplayState {
  time: number;
  score: number;
  combo: number;
  maxCombo: number;
  accuracy: number;
  count300: number;
  count100: number;
  count50: number;
  countMiss: number;
  hp: number;
  recentHitOffsets: Array<{
    time: number;
    offset: number;
    judgement: 300 | 100 | 50 | 0;
    aimDx?: number;
    aimDy?: number;
  }>;
  activePointers: Array<{ id: number; x: number; y: number; down: boolean }>;
  k1Pressed: boolean;
  k2Pressed: boolean;
  k1Count: number;
  k2Count: number;
}
