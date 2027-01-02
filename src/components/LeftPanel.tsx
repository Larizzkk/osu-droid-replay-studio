import { memo, useEffect, useRef, useState } from 'react';
import {
  Search,
  Upload,
  Download,
  Loader2,
  Trash2,
  Film,
  Square,
  Check,
  AlertCircle,
  Disc3,
  RefreshCw,
  X,
  Bot,
  Copy,
  Trophy,
  Activity,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
} from 'lucide-react';
import type {
  ActiveSidebarTab,
  ApproachDifferentStyle,
  AutoPlayStyle,
  BeatmapData,
  BeatmapDiffOption,
  BreakMovementStyle,
  MirrorBeatmapSet,
  MirrorMode,
  ModKey,
  ModSettingsConfig,
  OsuDroidApiProfile,
  OsuDroidApiScore,
  RenderJobState,
  RenderSettings,
  ReplayData,
  ReplayServerSource,
  SkinAssets,
  SkinLibraryItem,
  SkinPresetId,
  SliderDanceMode,
  SpinnerMoverStyle,
  StoredSkinMeta,
} from '../types/osu';
import { calculateBaseTrackRate } from '../engine/osuParser';
import { apiOrigin } from '../lib/http';
import { HUD_PRESETS, getHudPresetPatch, resolveHudPreset } from '../engine/hudPresets';
import {
  INTRO_STYLES,
  OUTRO_STYLES,
  resolveIntroStyle,
  resolveOutroStyle,
} from '../engine/introOutroPresets';
import {
  THUMBNAIL_STYLES,
  getThumbnailDurationMs,
  resolveThumbnailStyle,
} from '../engine/playThumbnailPresets';
import { getRenderTimeline } from '../engine/renderer';
import { BUILTIN_SKIN_PRESETS } from '../engine/skinPresets';
import { getModIconUrl } from '../engine/modIcons';
import { SkinLibrarySection } from './SkinLibrarySection';
import { formatTimeMs } from './TimelineBar';

export interface OsuDroidActivityItem {
  uid: number;
  username: string;
  filename: string;
  mark: string;
  mapRank: number;
  beatmapId?: number;
  avatarUrl: string;
}

interface LeftPanelProps {
  activeTab: ActiveSidebarTab;
  // Beatmap search & state
  beatmap: BeatmapData | null;
  availableDiffs: BeatmapDiffOption[];
  activeSetId: number | null;
  activeBeatmapId: number | null;
  searchQuery: string;
  searchStatus: string;
  searchMirror: string;
  searchResults: MirrorBeatmapSet[];
  isSearching: boolean;
  searchError: string | null;
  downloadingSetId: number | null;
  downloadProgress: number | null;
  downloadLabel: string;
  onSearchQueryChange: (q: string) => void;
  onSearchStatusChange: (s: string) => void;
  onSearchMirrorChange: (m: string) => void;
  onRunSearch: () => void;
  onCancelSearch: () => void;
  onDownloadBeatmapSet: (set: MirrorBeatmapSet, preferDiffId?: number) => void;
  onCancelDownload: () => void;
  onSelectDiff: (diff: BeatmapDiffOption) => void;
  onUploadBeatmapFile: (file: File) => void;
  onLoadDemoBeatmap: () => void;
  // Replay state
  replay: ReplayData | null;
  replayLookupInput: string;
  replayServer: ReplayServerSource;
  replayRequestSource: string | null;
  isFetchingReplay: boolean;
  isLookingUpMap: boolean;
  replayError: string | null;
  onReplayLookupChange: (val: string) => void;
  onReplayServerChange: (srv: ReplayServerSource) => void;
  onFetchReplayByInput: () => void;
  onCancelReplayFetch: () => void;
  onUploadReplayFile: (file: File) => void;
  onClearReplay: () => void;
  onFindMapForReplay: () => void;
  // osu!droid API v2 / ODRX replay picker
  apiServerMode: 'vanilla' | 'relax';
  onApiServerModeChange: (mode: 'vanilla' | 'relax') => void;
  apiMode: 'search' | 'leaderboard' | 'activity';
  apiQuery: string;
  apiProfile: OsuDroidApiProfile | null;
  apiScores: OsuDroidApiScore[];
  apiActivity: OsuDroidActivityItem[];
  isLoadingApi: boolean;
  apiError: string | null;
  loadingScoreId: string | null;
  onApiModeChange: (mode: 'search' | 'leaderboard' | 'activity') => void;
  onApiQueryChange: (val: string) => void;
  onSearchApiPlayer: (overrideUidOrName?: string) => void;
  onLoadApiLeaderboard: () => void;
  onLoadApiActivity: () => void;
  onSelectApiScore: (score: OsuDroidApiScore) => void;
  // Skins state
  activeSkin: SkinAssets;
  storedSkins: StoredSkinMeta[];
  isLoadingSkin: boolean;
  downloadingSkinSlug: string | null;
  skinProgress: { loaded: number; total: number } | null;
  skinMessage: string | null;
  onSelectPresetSkin: (presetId: SkinPresetId) => void;
  onDownloadLibrarySkin: (item: SkinLibraryItem) => void;
  onLoadOfficialSkin: () => void;
  onCancelSkinLoad: () => void;
  onUploadSkinZip: (file: File) => void;
  onSelectStoredSkin: (id: string) => void;
  onDeleteStoredSkin: (id: string) => void;
  // Render settings
  settings: RenderSettings;
  onUpdateSettings: (patch: Partial<RenderSettings>) => void;
  thumbnailAssetVersion?: number;
  onRenderThumbnailCanvas?: (canvas: HTMLCanvasElement) => boolean;
  onExportThumbnailPng?: () => string | null;
  onOpenTab?: (tab: ActiveSidebarTab) => void;
  // Export job
  renderJob: RenderJobState;
  onStartExport: () => void;
  onCancelExport: () => void;
}

const MOD_GROUPS: Array<{
  title: string;
  items: Array<{ key: ModKey; label: string; title: string }>;
}> = [
  {
    title: 'Easier',
    items: [
      { key: 'EZ', label: 'EZ', title: 'Easy - lower CS/AR/OD/HP (0.80x)' },
      { key: 'NF', label: 'NF', title: 'No Fail - cannot lose (0.50x)' },
      { key: 'HT', label: 'HT', title: 'Half Time - 0.75x speed' },
      { key: 'RE', label: 'RE', title: 'Really Easy - easier for the speed (0.30x)' },
    ],
  },
  {
    title: 'Harder',
    items: [
      { key: 'HR', label: 'HR', title: 'Hard Rock - Y flip and higher difficulty (1.04x)' },
      { key: 'SD', label: 'SD', title: 'Sudden Death - one miss ends the run' },
      { key: 'PF', label: 'PF', title: 'Perfect - 300s only' },
      { key: 'DT', label: 'DT', title: 'Double Time - 1.50x speed' },
      { key: 'NC', label: 'NC', title: 'Nightcore - 1.50x speed (pitch up)' },
      { key: 'HD', label: 'HD', title: 'Hidden - circles fade out (1.06x)' },
      { key: 'FL', label: 'FL', title: 'Flashlight - limited view (1.02x–1.20x)' },
      { key: 'PR', label: 'PR', title: 'Precise - tight hit windows' },
      { key: 'SC', label: 'SC', title: 'Small Circle - CS +4' },
      { key: 'TC', label: 'TC', title: 'Traceable - hides circles and slider bodies (1.03x)' },
    ],
  },
  {
    title: 'Auto',
    items: [
      { key: 'AT', label: 'AT', title: 'Auto - perfect bot play' },
      { key: 'RX', label: 'RX', title: 'Relax - auto clicks (0.001x)' },
      { key: 'AP', label: 'AP', title: 'Autopilot - auto aim (0.001x)' },
    ],
  },
  {
    title: 'Special / Conversion',
    items: [
      { key: 'CS', label: 'CS', title: 'Custom Speed - own track speed (0.40x–2.50x)' },
      { key: 'DA', label: 'DA', title: 'Difficulty Adjust - manual CS/AR/OD/HP' },
      { key: 'MR', label: 'MR', title: 'Mirror - flip playfield X/Y' },
      { key: 'FR', label: 'FR', title: 'Freeze Frame - same-combo objects appear at once' },
      { key: 'RN', label: 'RN', title: 'Random - new layout generated (0.70x)' },
      { key: 'MU', label: 'MU', title: 'Muted - music fades with combo' },
      { key: 'WU', label: 'WU', title: 'Wind Up - gradual speed up' },
      { key: 'WD', label: 'WD', title: 'Wind Down - gradual slow down' },
      { key: 'SY', label: 'SY', title: 'Synesthesia - object colors by beat divisions (0.99x)' },
      { key: 'AD', label: 'AD', title: 'Approach Different - custom approach curves (0.70x)' },
      { key: 'V2', label: 'V2', title: 'ScoreV2 - modern scoring system' },
      { key: 'BR', label: 'BR', title: 'Barrel Roll - playfield rotation (osu!droid+)' },
    ],
  },
];

const CONFIGURABLE_MODS = new Set<ModKey>([
  'CS',
  'DA',
  'MR',
  'HD',
  'FL',
  'AD',
  'WU',
  'WD',
  'MU',
  'RN',
  'BR',
]);

const DEFAULT_MOD_SETTINGS: ModSettingsConfig = {
  customSpeed: 1.0,
  daCS: null,
  daAR: null,
  daOD: null,
  daHP: null,
  mirrorMode: 'horizontal',
  hdOnlyFadeApproach: false,
  showFirstApproachCircle: true,
  flFollowDelay: 0.12,
  flSizeMultiplier: 1.0,
  flComboBasedSize: true,
  adScale: 3.0,
  adStyle: 'Gravity',
  wuInitialRate: 1.0,
  wuFinalRate: 1.5,
  wdInitialRate: 1.0,
  wdFinalRate: 0.75,
  mutedInverse: false,
  mutedComboCount: 100,
  mutedAffectsHitSounds: false,
  randomSeed: 1337,
  randomAngleSharpness: 7,
  brSpinSpeed: 0.5,
  brDirection: 'cw',
};

const AD_STYLES: Array<{ value: ApproachDifferentStyle; label: string }> = [
  { value: 'Gravity', label: 'Gravity (default)' },
  { value: 'Linear', label: 'Linear' },
  { value: 'InOut1', label: 'InOut1' },
  { value: 'InOut2', label: 'InOut2' },
  { value: 'Accelerate1', label: 'Accelerate1' },
  { value: 'Accelerate2', label: 'Accelerate2' },
  { value: 'Accelerate3', label: 'Accelerate3' },
  { value: 'Decelerate1', label: 'Decelerate1' },
  { value: 'Decelerate2', label: 'Decelerate2' },
  { value: 'Decelerate3', label: 'Decelerate3' },
  { value: 'BounceIn', label: 'BounceIn' },
  { value: 'BounceOut', label: 'BounceOut' },
  { value: 'BounceInOut', label: 'BounceInOut' },
];

const MOD_MUTEX_MAP: Partial<Record<ModKey, ModKey[]>> = {
  EZ: ['HR'],
  HR: ['EZ'],
  DT: ['HT', 'NC'],
  NC: ['HT', 'DT'],
  HT: ['DT', 'NC'],
  WU: ['WD'],
  WD: ['WU'],
  HD: ['TC', 'AD', 'FR'],
  TC: ['HD'],
  AD: ['HD', 'FR'],
  FR: ['HD', 'AD'],
  NF: ['SD', 'PF', 'AP', 'RX'],
  SD: ['NF', 'PF', 'AT'],
  PF: ['NF', 'SD', 'AT'],
  RX: ['AT', 'NF', 'AP'],
  AP: ['RX', 'AT', 'NF'],
  AT: ['RX', 'AP', 'PF', 'SD'],
};

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const MAPS_PAGE_SIZE = 6;
const SCORES_PAGE_SIZE = 8;

export const LeftPanel = memo(function LeftPanel(props: LeftPanelProps) {
  const { activeTab, settings, onUpdateSettings } = props;
  const mapInputRef = useRef<HTMLInputElement | null>(null);
  const replayInputRef = useRef<HTMLInputElement | null>(null);
  const skinInputRef = useRef<HTMLInputElement | null>(null);
  const thumbCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [failedCovers, setFailedCovers] = useState<Set<number>>(new Set());
  const [mapsPage, setMapsPage] = useState(1);
  const [scoresPage, setScoresPage] = useState(1);
  const [activityPage, setActivityPage] = useState(1);
  const [settingsSubTab, setSettingsSubTab] = useState<'start' | 'hud' | 'mods' | 'effects'>('start');
  const [thumbPreviewReady, setThumbPreviewReady] = useState(false);
  const [showBotPanel, setShowBotPanel] = useState(false);
  const [showModOptions, setShowModOptions] = useState(true);
  const [showExtraHud, setShowExtraHud] = useState(false);
  const [botFramework, setBotFramework] = useState<'telegram' | 'discord' | 'rest' | 'json'>('telegram');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setMapsPage(1);
  }, [props.searchResults]);

  useEffect(() => {
    setScoresPage(1);
  }, [props.apiScores, props.apiMode, props.apiServerMode]);

  useEffect(() => {
    setActivityPage(1);
  }, [props.apiActivity, props.apiMode, props.apiServerMode]);

  useEffect(() => {
    if (activeTab !== 'settings' || settingsSubTab !== 'start') return;
    const canvas = thumbCanvasRef.current;
    if (!canvas) return;
    const ok = props.onRenderThumbnailCanvas?.(canvas) ?? false;
    setThumbPreviewReady(ok);
  }, [
    activeTab,
    settingsSubTab,
    settings,
    props.beatmap,
    props.replay,
    props.activeSkin,
    props.apiScores,
    props.thumbnailAssetVersion,
    props.onRenderThumbnailCanvas,
  ]);

  const handleDownloadCoverPng = () => {
    const dataUrl = props.onExportThumbnailPng?.();
    if (!dataUrl) return;
    const safeTitle =
      (props.beatmap?.metadata.title || 'osudroid-play')
        .replace(/[<>:"/\\|?*]+/g, '')
        .trim()
        .slice(0, 60) || 'osudroid-play';
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${safeTitle}-cover.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    });
  };

  const isReplayModsLocked = Boolean(
    settings.useReplay && props.replay && props.replay.frames.length > 0,
  );
  const activeMods: ModKey[] = isReplayModsLocked && props.replay ? props.replay.mods : settings.mods;
  const modCfg: ModSettingsConfig =
    isReplayModsLocked && props.replay ? (props.replay.modSettings ?? {}) : (settings.modSettings ?? {});

  const toggleMod = (mod: ModKey) => {
    if (isReplayModsLocked) return;
    const next = new Set(settings.mods);
    if (next.has(mod)) {
      next.delete(mod);
    } else {
      const conflicts = MOD_MUTEX_MAP[mod];
      if (conflicts) {
        for (const c of conflicts) next.delete(c);
      }
      next.add(mod);
    }
    onUpdateSettings({ mods: Array.from(next) });
  };

  const updateModSettings = (patch: Partial<ModSettingsConfig>) => {
    if (isReplayModsLocked) return;
    onUpdateSettings({ modSettings: { ...(settings.modSettings ?? {}), ...patch } });
  };

  const skinCfg = props.activeSkin.config;
  const skinPct = props.skinProgress
    ? Math.max(0, Math.min(100, Math.round((props.skinProgress.loaded / Math.max(1, props.skinProgress.total)) * 100)))
    : 0;
  const isExportActive =
    props.renderJob.status === 'preparing' ||
    props.renderJob.status === 'rendering' ||
    props.renderJob.status === 'finalizing';

  return (
    <aside className="flex flex-col h-full bg-[#0A080A] overflow-hidden">
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
        {/* ================= MAPS TAB ================= */}
        {activeTab === 'maps' && (
          <>
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                Maps
              </h2>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  props.onRunSearch();
                }}
                className="flex gap-2"
              >
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 text-[#9A8590] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={props.searchQuery}
                    onChange={(e) => props.onSearchQueryChange(e.target.value)}
                    placeholder="Title, artist, mapper..."
                    className="w-full h-9 pl-8 pr-3 rounded-md bg-[#000000] border border-[#241B21] text-xs text-[#FAF4F7] placeholder:text-[#9A8590] focus:outline-none focus:border-[#F4A9C4]"
                  />
                </div>
                {props.isSearching ? (
                  <button
                    type="button"
                    onClick={props.onCancelSearch}
                    className="h-9 px-3 flex items-center gap-1 rounded-md bg-[#1A1217] hover:bg-[#2A1A23] border border-[#362731] text-xs font-medium text-[#FAF4F7] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5 text-[#F28B9E]" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="h-9 px-3.5 rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    Search
                  </button>
                )}
              </form>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
                  {[
                    { id: 'ranked', label: 'Ranked' },
                    { id: 'loved', label: 'Loved' },
                    { id: 'all', label: 'All' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => props.onSearchStatusChange(item.id)}
                      className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        props.searchStatus === item.id
                          ? 'bg-[#26161E] text-[#F4A9C4]'
                          : 'text-[#9A8590] hover:text-[#FAF4F7]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <select
                  value={props.searchMirror}
                  onChange={(e) => props.onSearchMirrorChange(e.target.value)}
                  aria-label="Beatmap mirror"
                  className="h-7 px-2 rounded-md bg-[#000000] border border-[#241B21] text-[11px] text-[#B6A3AD] focus:outline-none focus:border-[#F4A9C4]"
                >
                  <option value="auto">Auto</option>
                  <option value="nerinyan">nerinyan.moe</option>
                  <option value="catboy">catboy.best</option>
                  <option value="osudirect">osu.direct</option>
                </select>
              </div>

              {/* Action block: Upload / Demo */}
              <div className="grid grid-cols-3 gap-2">
                <input
                  ref={mapInputRef}
                  type="file"
                  accept=".osz,.osu"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) props.onUploadBeatmapFile(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => mapInputRef.current?.click()}
                  className="col-span-2 h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#FAF4F7] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-[#F4A9C4]" />
                  <span>Load .osz / .osu</span>
                </button>
                <button
                  type="button"
                  onClick={props.onLoadDemoBeatmap}
                  title="Load built-in test beatmap"
                  className="h-9 px-2.5 flex items-center justify-center gap-1.5 rounded-md bg-[#000000] hover:bg-[#120E12] border border-[#241B21] text-xs text-[#B6A3AD] hover:text-[#FAF4F7] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Disc3 className="w-3.5 h-3.5 text-[#F4A9C4]" />
                  <span>Demo</span>
                </button>
              </div>

              {/* Active beatmap download progress bar */}
              {props.downloadingSetId !== null && (
                <div className="rounded-md bg-[#000000] border border-[#362731] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-[#FAF4F7] truncate">{props.downloadLabel || 'Downloading .osz…'}</span>
                    <button
                      type="button"
                      onClick={props.onCancelDownload}
                      className="text-[11px] font-medium text-[#F4A9C4] hover:text-[#F9C1D5] whitespace-nowrap cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="h-1.5 rounded-sm bg-[#1A1217] overflow-hidden">
                    {props.downloadProgress !== null ? (
                      <div
                        className="h-full bg-[#F4A9C4] transition-transform duration-150 origin-left"
                        style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, props.downloadProgress))})` }}
                      />
                    ) : (
                      <div className="h-full w-1/3 bg-[#F4A9C4] animate-indeterminate" />
                    )}
                  </div>
                </div>
              )}
            </div>

            {props.availableDiffs.length > 1 && props.beatmap && (
              <div className="pt-4 border-t border-[#241B21] space-y-2">
                <div className="text-xs font-medium text-[#B6A3AD]">
                  Difficulty ({props.availableDiffs.length})
                </div>
                <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
                  {props.availableDiffs.map((diff) => {
                    const active = diff.md5 === props.beatmap?.metadata.md5;
                    return (
                      <button
                        key={diff.md5}
                        type="button"
                        onClick={() => props.onSelectDiff(diff)}
                        className={`w-full text-left px-3 py-2 rounded-md border text-xs transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#1C1217] border-[#F4A9C4]/60 text-[#FAF4F7]'
                            : 'bg-[#000000] border-[#241B21] text-[#B6A3AD] hover:text-[#FAF4F7] hover:border-[#362731]'
                        }`}
                      >
                        <div className="font-medium truncate">{diff.version}</div>
                        <div className="text-[11px] font-mono tabular-nums text-[#9A8590] mt-0.5">
                          AR {diff.ar.toFixed(1)} · CS {diff.cs.toFixed(1)} · OD {diff.od.toFixed(1)} ·{' '}
                          {diff.hitObjectCount} objects
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {props.searchError && (
              <div className="flex items-start gap-2 p-3 rounded-md bg-[#2A1118] border border-[#F28B9E]/30 text-xs text-[#F9C7D1]">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#F28B9E]" />
                <span>{props.searchError}</span>
              </div>
            )}

            <div className="pt-2 border-t border-[#241B21] space-y-2.5">
              {props.isSearching && props.searchResults.length === 0 && (
                <div className="space-y-2">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-20 rounded-md bg-[#000000] border border-[#241B21] animate-pulse"
                    />
                  ))}
                </div>
              )}

              {!props.isSearching && props.searchResults.length === 0 && !props.searchError && (
                <div className="py-6 text-center text-xs text-[#9A8590]">
                  Nothing found. Try a different query or mirror.
                </div>
              )}

              {(() => {
                const totalMapsPages = Math.max(1, Math.ceil(props.searchResults.length / MAPS_PAGE_SIZE));
                const safeMapsPage = Math.min(mapsPage, totalMapsPages);
                const pageItems = props.searchResults.slice(
                  (safeMapsPage - 1) * MAPS_PAGE_SIZE,
                  safeMapsPage * MAPS_PAGE_SIZE,
                );
                return (
                  <>
                    {pageItems.map((set) => {
                      const isDownloading = props.downloadingSetId === set.id;
                      const coverBroken = failedCovers.has(set.id);
                      const minStar = set.beatmaps[0]?.difficultyRating ?? 0;
                      const maxStar = set.beatmaps[set.beatmaps.length - 1]?.difficultyRating ?? 0;

                      return (
                        <button
                          key={set.id}
                          type="button"
                          disabled={isDownloading}
                          onClick={() => props.onDownloadBeatmapSet(set)}
                          className="w-full text-left group rounded-md overflow-hidden border border-[#241B21] hover:border-[#F4A9C4]/50 bg-[#000000] transition-colors cursor-pointer disabled:opacity-75"
                        >
                          <div className="relative h-14 w-full overflow-hidden bg-[#120E12]">
                            {!coverBroken && (
                              <img
                                src={set.coverUrl}
                                alt={set.title}
                                referrerPolicy="no-referrer"
                                onError={() =>
                                  setFailedCovers((prev) => new Set(prev).add(set.id))
                                }
                                className="w-full h-full object-cover opacity-50 group-hover:opacity-70 transition-opacity"
                              />
                            )}
                            <div className="absolute inset-0 bg-gradient-to-r from-[#000000]/95 via-[#000000]/70 to-[#000000]/45" />
                            <div className="absolute inset-0 px-3 py-2 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-[#FAF4F7] truncate">
                                  {set.title}
                                </div>
                                <div className="text-[11px] text-[#B6A3AD] truncate">
                                  {set.artist} · {set.creator}
                                </div>
                              </div>
                              <div className="shrink-0 text-[#B6A3AD] group-hover:text-[#F4A9C4]">
                                {isDownloading ? (
                                  <Loader2 className="w-4 h-4 animate-spin text-[#F4A9C4]" />
                                ) : (
                                  <Download className="w-4 h-4" />
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="px-3 py-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums text-[#9A8590]">
                            <span>
                              {set.status} · {Math.round(set.bpm)} BPM · {set.beatmaps.length} diff
                            </span>
                            <span className="text-[#B6A3AD]">
                              {minStar.toFixed(1)}–{maxStar.toFixed(1)}★
                            </span>
                          </div>
                        </button>
                      );
                    })}

                    {totalMapsPages > 1 && (
                      <div className="flex items-center justify-between gap-2 pt-2">
                        <button
                          type="button"
                          disabled={safeMapsPage <= 1}
                          onClick={() => setMapsPage((p) => Math.max(1, p - 1))}
                          className="h-7 px-2.5 flex items-center gap-1 rounded bg-[#000000] hover:bg-[#120E12] border border-[#241B21] text-[11px] text-[#FAF4F7] disabled:opacity-35 cursor-pointer"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          <span>Back</span>
                        </button>
                        <span className="text-[11px] font-mono tabular-nums text-[#9A8590]">
                          {safeMapsPage} / {totalMapsPages} ({props.searchResults.length})
                        </span>
                        <button
                          type="button"
                          disabled={safeMapsPage >= totalMapsPages}
                          onClick={() => setMapsPage((p) => Math.min(totalMapsPages, p + 1))}
                          className="h-7 px-2.5 flex items-center gap-1 rounded bg-[#000000] hover:bg-[#120E12] border border-[#241B21] text-[11px] text-[#FAF4F7] disabled:opacity-35 cursor-pointer"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </>
        )}

        {/* ================= REPLAY TAB ================= */}
        {activeTab === 'replay' && (
          <>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                  Replay
                </h2>
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'osudroid', label: 'Droid' },
                      { id: 'odrx', label: 'ODRX' },
                    ] as Array<{ id: ReplayServerSource; label: string }>
                  ).map((srv) => (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => props.onReplayServerChange(srv.id)}
                      className={`px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors ${
                        props.replayServer === srv.id
                          ? 'bg-[#26161E] text-[#F4A9C4]'
                          : 'text-[#9A8590] hover:text-[#FAF4F7]'
                      }`}
                    >
                      {srv.label}
                    </button>
                  ))}
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  props.onFetchReplayByInput();
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={props.replayLookupInput}
                  onChange={(e) => props.onReplayLookupChange(e.target.value)}
                  placeholder={
                    props.replayServer === 'odrx'
                      ? 'ODRX score ID or v4rx.me/api/upload/278426.odr'
                      : 'Score ID or osudroid.moe / v4rx.me link'
                  }
                  className="flex-1 min-w-0 h-9 px-3 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] placeholder:text-[#9A8590] placeholder:font-sans focus:outline-none focus:border-[#F4A9C4]"
                />
                {props.isFetchingReplay ? (
                  <button
                    type="button"
                    onClick={props.onCancelReplayFetch}
                    className="h-9 px-3 flex items-center gap-1 rounded-md bg-[#1A1217] hover:bg-[#2A1A23] border border-[#362731] text-xs font-medium text-[#FAF4F7] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5 text-[#F28B9E]" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="h-9 px-3.5 rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    Load
                  </button>
                )}
              </form>

              <input
                ref={replayInputRef}
                type="file"
                accept=".odr,.edr,.osr"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) props.onUploadReplayFile(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => replayInputRef.current?.click()}
                className="w-full h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#FAF4F7] transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-[#F4A9C4]" />
                <span>Open .odr / .edr / .osr file</span>
              </button>

              {props.replayRequestSource && (
                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#120E12] border border-[#2C1F27] text-[10px] font-mono text-[#D6BFC9]">
                  {props.isFetchingReplay && <Loader2 className="w-3 h-3 shrink-0 animate-spin text-[#F4A9C4]" />}
                  <span className="truncate">{props.replayRequestSource}</span>
                </div>
              )}

              {props.replayError && (
                <div className="flex items-start gap-2 p-3 rounded-md bg-[#2A1118] border border-[#F28B9E]/30 text-xs text-[#F9C7D1]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#F28B9E]" />
                  <span>{props.replayError}</span>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-[#241B21] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#B6A3AD]">Cursor mode</span>
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ useReplay: false })}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                      !settings.useReplay || !props.replay
                        ? 'bg-[#26161E] text-[#F4A9C4]'
                        : 'text-[#9A8590] hover:text-[#FAF4F7]'
                    }`}
                  >
                    Auto
                  </button>
                  <button
                    type="button"
                    disabled={!props.replay}
                    onClick={() => onUpdateSettings({ useReplay: true })}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium disabled:opacity-40 cursor-pointer ${
                      settings.useReplay && props.replay
                        ? 'bg-[#F4A9C4] text-[#14090E]'
                        : 'text-[#9A8590] hover:text-[#FAF4F7]'
                    }`}
                  >
                    Replay
                  </button>
                </div>
              </div>

              {props.replay ? (
                <div className="rounded-md bg-[#000000] border border-[#241B21] p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-semibold text-[#FAF4F7] truncate">
                          {props.replay.playerName}
                        </span>
                        {props.replay.scoreServer && (
                          <span
                            className={`shrink-0 text-[9px] font-mono uppercase tracking-wider px-1.5 py-px rounded border ${
                              props.replay.scoreServer === 'relax'
                                ? 'text-[#F4A9C4] border-[#F4A9C4]/40 bg-[#F4A9C4]/10'
                                : 'text-[#9A8590] border-[#3A2D35] bg-[#241B21]'
                            }`}
                          >
                            {props.replay.scoreServer}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#9A8590] truncate mt-0.5">
                        {props.replay.format.toUpperCase()} v{props.replay.version} · {props.replay.sourceLabel}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={props.onClearReplay}
                      aria-label="Remove replay"
                      className="p-1.5 rounded text-[#9A8590] hover:text-[#F28B9E] hover:bg-[#1A1217] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-y-2 gap-x-3 text-xs pt-2 border-t border-[#241B21]">
                    <div>
                      <div className="text-[11px] text-[#9A8590]">Score</div>
                      <div className="font-mono tabular-nums text-[#FAF4F7]">
                        {props.replay.stats.score.toLocaleString('ru-RU')}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#9A8590]">Accuracy</div>
                      <div className="font-mono tabular-nums text-[#F4A9C4]">
                        {(props.replay.stats.accuracy * 100).toFixed(2)}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#9A8590]">Combo</div>
                      <div className="font-mono tabular-nums text-[#FAF4F7]">
                        {props.replay.stats.maxCombo}x
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#9A8590]">Frames / Fingers</div>
                      <div className="font-mono tabular-nums text-[#FAF4F7]">
                        {props.replay.frames.length} · {props.replay.pointerCount}
                      </div>
                    </div>
                  </div>

                  <div className="text-[11px] font-mono tabular-nums text-[#B6A3AD] pt-2 border-t border-[#241B21] flex items-center justify-between gap-2">
                    <span>
                      300: {props.replay.stats.count300} · 100: {props.replay.stats.count100} · 50:{' '}
                      {props.replay.stats.count50} · X: {props.replay.stats.countMiss}
                    </span>
                    {props.replay.stats.unstableRate > 0 && (
                      <span className="text-[#FAF4F7]">
                        {props.replay.stats.unstableRate.toFixed(1)} UR
                      </span>
                    )}
                  </div>

                  <div className="pt-2 border-t border-[#241B21] space-y-2">
                    <div className="text-[11px] text-[#B6A3AD] truncate" title={props.replay.mapName}>
                      {props.replay.mapName}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono text-[#9A8590]">
                        {props.beatmap &&
                        props.replay.beatmapMd5 &&
                        props.beatmap.metadata.md5.toLowerCase() === props.replay.beatmapMd5.toLowerCase()
                          ? 'MD5 matches'
                          : props.replay.beatmapMd5
                            ? `MD5 ${props.replay.beatmapMd5.slice(0, 8)}…`
                            : 'No MD5'}
                      </span>
                      <button
                        type="button"
                        disabled={props.isLookingUpMap}
                        onClick={props.onFindMapForReplay}
                        className="px-2.5 py-1 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[11px] text-[#FAF4F7] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        {props.isLookingUpMap ? 'Searching…' : 'Search map'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-5 text-center text-xs text-[#9A8590] border border-dashed border-[#241B21] rounded-md">
                  No replay loaded, the Auto bot is active.
                </div>
              )}
            </div>

            {/* Vanilla (osu!droid) / Relax (ODRX) Leaderboard & Scores Browser */}
            <div className="pt-4 border-t border-[#241B21] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#FAF4F7]">
                  {props.apiServerMode === 'relax' ? 'Relax leaderboard (ODRX)' : 'Vanilla leaderboard'}
                </span>
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
                  {(
                    [
                      { id: 'vanilla', label: 'Vanilla' },
                      { id: 'relax', label: 'Relax (RX)' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => props.onApiServerModeChange(m.id)}
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        props.apiServerMode === m.id
                          ? 'bg-[#F4A9C4] text-[#14090E]'
                          : 'text-[#9A8590] hover:text-[#FAF4F7]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono text-[#7C6773] truncate">
                  {props.apiServerMode === 'relax'
                    ? 'osu!droid Replay Studio → v4rx.me'
                    : 'osu!droid Replay Studio → osudroid.moe'}
                </span>
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
                  {[
                    { id: 'search' as const, label: 'Player' },
                    { id: 'leaderboard' as const, label: 'Top maps' },
                    { id: 'activity' as const, label: props.apiServerMode === 'relax' ? 'Top RX' : 'Feed' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => props.onApiModeChange(item.id)}
                      className={`px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        props.apiMode === item.id
                          ? 'bg-[#26161E] text-[#F4A9C4]'
                          : 'text-[#9A8590] hover:text-[#FAF4F7]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {props.apiMode === 'search' && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    props.onSearchApiPlayer();
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    value={props.apiQuery}
                    onChange={(e) => props.onApiQueryChange(e.target.value)}
                    placeholder={
                      props.apiServerMode === 'relax'
                        ? 'Relax player nick or UID (v4rx.me)'
                        : 'Player nick or UID (e.g. 55374)'
                    }
                    className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs text-[#FAF4F7] placeholder:text-[#9A8590] focus:outline-none focus:border-[#F4A9C4]"
                  />
                  <button
                    type="submit"
                    disabled={props.isLoadingApi}
                    className="h-8 px-3 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#F4A9C4] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {props.isLoadingApi ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Search'}
                  </button>
                </form>
              )}

              {props.apiMode === 'leaderboard' && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#B6A3AD]">
                  <span className="truncate">
                    {props.beatmap
                      ? `${props.beatmap.metadata.title} [${props.beatmap.metadata.version}]`
                      : 'Open a beatmap for the leaderboard'}
                  </span>
                  <button
                    type="button"
                    disabled={!props.beatmap || props.isLoadingApi}
                    onClick={props.onLoadApiLeaderboard}
                    className="h-7 px-2.5 flex items-center gap-1 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[#F4A9C4] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Trophy className="w-3 h-3" />
                    <span>Refresh</span>
                  </button>
                </div>
              )}

              {props.apiMode === 'activity' && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#B6A3AD]">
                  <span>Latest server scores</span>
                  <button
                    type="button"
                    disabled={props.isLoadingApi}
                    onClick={props.onLoadApiActivity}
                    className="h-7 px-2.5 flex items-center gap-1 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[#F4A9C4] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Activity className="w-3 h-3" />
                    <span>Refresh</span>
                  </button>
                </div>
              )}

              {props.apiError && (
                <div className="flex items-start gap-2 p-2.5 rounded-md bg-[#2A1118] border border-[#F28B9E]/30 text-[11px] text-[#F9C7D1]">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#F28B9E]" />
                  <span>{props.apiError}</span>
                </div>
              )}

              {props.apiMode === 'search' && props.apiProfile && (
                <div className="flex items-center gap-2.5 p-2.5 rounded-md bg-[#000000] border border-[#241B21]">
                  <img
                    src={props.apiProfile.avatarUrl}
                    alt={props.apiProfile.username}
                    referrerPolicy="no-referrer"
                    className="w-9 h-9 rounded-md object-cover border border-[#362731] bg-[#120E12] shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#FAF4F7] truncate">
                        {props.apiProfile.username}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-[#F4A9C4] shrink-0">
                        #{props.apiProfile.globalRank.toLocaleString('ru-RU')}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-[#9A8590] mt-0.5">
                      {Math.round(props.apiProfile.overallPp).toLocaleString('ru-RU')} pp ·{' '}
                      {(props.apiProfile.overallAccuracy * 100).toFixed(2)}%
                    </div>
                  </div>
                </div>
              )}

              {props.isLoadingApi && (
                <div className="space-y-1.5">
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="h-12 rounded-md bg-[#000000] border border-[#241B21] animate-pulse"
                    />
                  ))}
                </div>
              )}

              {!props.isLoadingApi && props.apiMode !== 'activity' && props.apiScores.length > 0 && (() => {
                const totalScorePages = Math.max(1, Math.ceil(props.apiScores.length / SCORES_PAGE_SIZE));
                const safeScorePage = Math.min(scoresPage, totalScorePages);
                const pagedScores = props.apiScores.slice(
                  (safeScorePage - 1) * SCORES_PAGE_SIZE,
                  safeScorePage * SCORES_PAGE_SIZE,
                );
                return (
                  <div className="space-y-1.5">
                    {pagedScores.map((sc) => {
                      const loadingThis = props.loadingScoreId === sc.scoreId;
                      const grade = (sc.mark || 'B').toUpperCase();
                      const gradeTone =
                        grade === 'X' || grade === 'XH'
                          ? 'text-[#FFE28A] border-[#FFE28A]/40'
                          : grade === 'S' || grade === 'SH'
                            ? 'text-[#F4A9C4] border-[#F4A9C4]/40'
                            : grade === 'A'
                              ? 'text-[#9EE2BD] border-[#9EE2BD]/35'
                              : 'text-[#B6A3AD] border-[#362731]';
                      return (
                        <button
                          key={sc.scoreId}
                          type="button"
                          disabled={Boolean(props.loadingScoreId)}
                          onClick={() => props.onSelectApiScore(sc)}
                          className="w-full text-left px-2.5 py-2 rounded-md bg-[#000000] hover:bg-[#140D12] border border-[#241B21] hover:border-[#F4A9C4]/50 transition-colors flex items-center gap-2.5 cursor-pointer disabled:opacity-60"
                        >
                          {props.apiMode === 'leaderboard' && sc.avatarUrl ? (
                            <div className="relative w-7 h-7 shrink-0">
                              <img
                                src={sc.avatarUrl}
                                alt={sc.username}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                                className="w-7 h-7 rounded-sm object-cover border border-[#362731] bg-[#0A080A]"
                              />
                              <span
                                className={`absolute -bottom-1 -right-1 px-0.5 rounded-[2px] border bg-[#0A080A] font-mono text-[8px] font-bold leading-tight ${gradeTone}`}
                              >
                                {loadingThis ? '…' : grade}
                              </span>
                            </div>
                          ) : (
                            <div
                              className={`w-7 h-7 rounded-sm border bg-[#0A080A] flex items-center justify-center font-mono text-xs font-bold shrink-0 ${gradeTone}`}
                            >
                              {loadingThis ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F4A9C4]" /> : grade}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium text-[#FAF4F7] truncate">
                                {props.apiMode === 'leaderboard' ? sc.username : sc.filename}
                              </span>
                              <span className="text-[11px] font-mono tabular-nums text-[#F4A9C4] shrink-0">
                                {(sc.accuracy * 100).toFixed(2)}%
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#9A8590] mt-0.5">
                              <span className="truncate">
                                {sc.mods ? `+${sc.mods} · ` : ''}
                                {sc.combo}x · {sc.score.toLocaleString('ru-RU')}
                              </span>
                              {sc.pp !== undefined && sc.pp > 0 && (
                                <span className="text-[#B6A3AD] shrink-0">{Math.round(sc.pp)}pp</span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                    {totalScorePages > 1 && (
                      <div className="flex items-center justify-between gap-2 pt-1.5">
                        <button
                          type="button"
                          disabled={safeScorePage <= 1}
                          onClick={() => setScoresPage((p) => Math.max(1, p - 1))}
                          className="h-7 px-2 flex items-center gap-1 rounded bg-[#000000] hover:bg-[#120E12] border border-[#241B21] text-[11px] text-[#FAF4F7] disabled:opacity-35 cursor-pointer"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                        </button>
                        <span className="text-[11px] font-mono tabular-nums text-[#9A8590]">
                          {safeScorePage} / {totalScorePages} ({props.apiScores.length})
                        </span>
                        <button
                          type="button"
                          disabled={safeScorePage >= totalScorePages}
                          onClick={() => setScoresPage((p) => Math.min(totalScorePages, p + 1))}
                          className="h-7 px-2 flex items-center gap-1 rounded bg-[#000000] hover:bg-[#120E12] border border-[#241B21] text-[11px] text-[#FAF4F7] disabled:opacity-35 cursor-pointer"
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {!props.isLoadingApi && props.apiMode === 'activity' && props.apiActivity.length > 0 && (() => {
                const totalActPages = Math.max(1, Math.ceil(props.apiActivity.length / SCORES_PAGE_SIZE));
                const safeActPage = Math.min(activityPage, totalActPages);
                const pagedAct = props.apiActivity.slice(
                  (safeActPage - 1) * SCORES_PAGE_SIZE,
                  safeActPage * SCORES_PAGE_SIZE,
                );
                return (
                  <div className="space-y-1.5">
                    {pagedAct.map((item, idx) => (
                      <button
                        key={`${item.uid}-${idx}`}
                        type="button"
                        onClick={() => {
                          props.onApiModeChange('search');
                          props.onSearchApiPlayer(String(item.uid || item.username));
                        }}
                        className="w-full text-left px-2.5 py-2 rounded-md bg-[#000000] hover:bg-[#140D12] border border-[#241B21] hover:border-[#F4A9C4]/50 transition-colors flex items-center gap-2.5 cursor-pointer"
                      >
                        <img
                          src={item.avatarUrl}
                          alt={item.username}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.style.visibility = 'hidden';
                          }}
                          className="w-7 h-7 rounded-sm object-cover border border-[#362731] bg-[#0A080A] shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-[#FAF4F7] truncate">{item.username}</span>
                            <span className="text-[11px] font-mono text-[#F4A9C4] shrink-0">{item.mark}</span>
                          </div>
                          <div className="text-[11px] text-[#9A8590] truncate">{item.filename}</div>
                        </div>
                      </button>
                    ))}
                    {totalActPages > 1 && (
                      <div className="flex items-center justify-between gap-2 pt-1.5">
                        <button
                          type="button"
                          disabled={safeActPage <= 1}
                          onClick={() => setActivityPage((p) => Math.max(1, p - 1))}
                          className="h-7 px-2 flex items-center gap-1 rounded bg-[#000000] hover:bg-[#120E12] border border-[#241B21] text-[11px] text-[#FAF4F7] disabled:opacity-35 cursor-pointer"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                        </button>
                        <span className="text-[11px] font-mono tabular-nums text-[#9A8590]">
                          {safeActPage} / {totalActPages} ({props.apiActivity.length})
                        </span>
                        <button
                          type="button"
                          disabled={safeActPage >= totalActPages}
                          onClick={() => setActivityPage((p) => Math.min(totalActPages, p + 1))}
                          className="h-7 px-2 flex items-center gap-1 rounded bg-[#000000] hover:bg-[#120E12] border border-[#241B21] text-[11px] text-[#FAF4F7] disabled:opacity-35 cursor-pointer"
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          </>
        )}

        {/* ================= SKINS TAB ================= */}
        {activeTab === 'skins' && (
          <>
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                Skins
              </h2>

              <div className="rounded-md bg-[#000000] border border-[#241B21] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-medium text-xs text-[#FAF4F7] truncate">{props.activeSkin.name}</div>
                  <div className="text-[11px] font-mono text-[#F4A9C4] shrink-0">
                    {props.activeSkin.source === 'ordr'
                      ? skinCfg.hasSkinJson && skinCfg.hasSkinIni
                        ? 'o!rdr · ini+json'
                        : skinCfg.hasSkinJson
                          ? 'o!rdr · json'
                          : skinCfg.hasSkinIni
                            ? 'o!rdr · ini'
                            : 'o!rdr'
                      : skinCfg.hasSkinJson && skinCfg.hasSkinIni
                        ? 'ini + json'
                        : skinCfg.hasSkinJson
                          ? 'skin.json'
                          : skinCfg.hasSkinIni
                            ? 'skin.ini'
                            : 'built-in'}
                  </div>
                </div>

                <div className="text-[11px] font-mono tabular-nums text-[#B6A3AD]">
                  Textures: {props.activeSkin.loadedImageCount} · Sounds: {props.activeSkin.loadedSoundCount}
                </div>

                {skinCfg.comboColors && skinCfg.comboColors.length > 0 && (
                  <div className="flex items-center gap-1.5 pt-1">
                    {skinCfg.comboColors.slice(0, 8).map((c, idx) => (
                      <span
                        key={`${c}-${idx}`}
                        title={c}
                        className="w-4 h-4 rounded-sm border border-[#362731]"
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#9A8590] pt-1 border-t border-[#241B21]">
                  <span>Cursor: {skinCfg.cursorRotate ? 'rotating' : 'static'}</span>
                  <span>Kiai: {skinCfg.disableKiai ? 'off' : 'on'}</span>
                  <span>Slider: {skinCfg.sliderFollowComboColor === false ? 'own color' : 'combo'}</span>
                  {skinCfg.limitComboTextLength && <span>Combo: 1 digit</span>}
                </div>
              </div>

              {props.isLoadingSkin && props.skinProgress && (
                <div className="rounded-md bg-[#000000] border border-[#362731] p-3 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#B6A3AD]">
                    <span>Loading assets</span>
                    <span className="text-[#F4A9C4]">
                      {props.skinProgress.loaded}/{props.skinProgress.total} ({skinPct}%)
                    </span>
                  </div>
                  <div className="h-1.5 rounded-sm bg-[#1A1217] overflow-hidden">
                    <div
                      className="h-full bg-[#F4A9C4] transition-transform duration-150 origin-left"
                      style={{ transform: `scaleX(${Math.max(0.01, skinPct / 100)})` }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={props.onCancelSkinLoad}
                    className="w-full h-8 px-3 flex items-center justify-center gap-1.5 rounded-md bg-[#1A1217] hover:bg-[#2A1A23] border border-[#362731] text-xs font-medium text-[#FAF4F7] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5 text-[#F28B9E]" />
                    <span>Cancel loading</span>
                  </button>
                </div>
              )}

              {props.skinMessage && (
                <div className="text-xs text-[#B6A3AD]">{props.skinMessage}</div>
              )}

              <div className="space-y-2">
                <button
                  type="button"
                  disabled={props.isLoadingSkin}
                  onClick={props.onLoadOfficialSkin}
                  className="w-full h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#FAF4F7] disabled:opacity-50 cursor-pointer transition-colors"
                >
                  {props.isLoadingSkin ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F4A9C4]" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-[#F4A9C4]" />
                  )}
                  <span>
                    {props.activeSkin.id === 'osudroid-official'
                      ? 'Refresh osudroid/osu-droid'
                      : 'Load osudroid/osu-droid'}
                  </span>
                </button>

                <input
                  ref={skinInputRef}
                  type="file"
                  accept=".zip,.osk"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) props.onUploadSkinZip(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => skinInputRef.current?.click()}
                  className="w-full h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#000000] hover:bg-[#120E12] border border-[#241B21] text-xs font-medium text-[#FAF4F7] cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-[#F4A9C4]" />
                  <span>Import skin (.zip / .osk)</span>
                </button>
              </div>
              {/* Built-in instant skins */}
              <div className="pt-2 space-y-2">
                <div className="text-xs font-medium text-[#B6A3AD]">Built-in skins</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {BUILTIN_SKIN_PRESETS.map((preset) => {
                    const active = props.activeSkin.id === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={props.isLoadingSkin}
                        onClick={() => props.onSelectPresetSkin(preset.id)}
                        className={`p-2 rounded-md border text-left transition-colors cursor-pointer disabled:opacity-60 ${
                          active
                            ? 'bg-[#1C1217] border-[#F4A9C4]/70'
                            : 'bg-[#000000] border-[#241B21] hover:border-[#F4A9C4]/45'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className="w-5 h-5 rounded-full shrink-0 border-2 flex items-center justify-center"
                            style={{
                              borderColor: preset.ringColor,
                              backgroundColor: preset.colors[0],
                            }}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: preset.cursorColor }}
                            />
                          </span>
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium text-[#FAF4F7] truncate">{preset.name}</div>
                            <div className="text-[10px] text-[#9A8590] truncate">{preset.subtitle}</div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {props.storedSkins.length > 0 && (
              <div className="pt-4 border-t border-[#241B21] space-y-2">
                <div className="text-xs font-medium text-[#B6A3AD]">
                  Saved skins ({props.storedSkins.length})
                </div>
                <div className="space-y-1.5">
                  {props.storedSkins.map((sk) => {
                    const active = props.activeSkin.id === sk.id;
                    return (
                      <div
                        key={sk.id}
                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-md border text-xs ${
                          active
                            ? 'bg-[#1C1217] border-[#F4A9C4]/60 text-[#FAF4F7]'
                            : 'bg-[#000000] border-[#241B21] text-[#B6A3AD]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => props.onSelectStoredSkin(sk.id)}
                          className="flex-1 text-left truncate cursor-pointer hover:text-[#FAF4F7]"
                        >
                          <div className="font-medium truncate">{sk.name}</div>
                          <div className="text-[11px] font-mono text-[#9A8590]">
                            {sk.source === 'ordr' ? 'o!rdr · ' : ''}
                            {sk.fileCount} files
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => props.onDeleteStoredSkin(sk.id)}
                          aria-label="Delete skin"
                          className="p-1.5 text-[#9A8590] hover:text-[#F28B9E] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <SkinLibrarySection
              activeSkin={props.activeSkin}
              storedSkins={props.storedSkins}
              isLoadingSkin={props.isLoadingSkin}
              downloadingSkinSlug={props.downloadingSkinSlug}
              onDownloadLibrarySkin={props.onDownloadLibrarySkin}
              onSelectStoredSkin={props.onSelectStoredSkin}
            />
          </>
        )}

        {/* ================= SETTINGS TAB ================= */}
        {activeTab === 'settings' && (
          <div className="space-y-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                  Studio settings
                </h2>
                {settingsSubTab === 'mods' && !isReplayModsLocked && activeMods.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ mods: [] })}
                    className="text-[11px] font-mono text-[#9A8590] hover:text-[#F4A9C4] cursor-pointer"
                  >
                    Reset ({activeMods.length})
                  </button>
                )}
              </div>

              <div className="grid grid-cols-4 gap-1 bg-[#000000] p-1 rounded-md border border-[#241B21]">
                {(
                  [
                    { id: 'start' as const, label: 'Cover' },
                    { id: 'hud' as const, label: 'HUD' },
                    { id: 'mods' as const, label: activeMods.length > 0 ? `Mods (${activeMods.length})` : 'Mods' },
                    { id: 'effects' as const, label: 'Effects' },
                  ]
                ).map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => setSettingsSubTab(sub.id)}
                    className={`py-1.5 px-1 rounded text-[11px] font-medium transition-colors truncate cursor-pointer ${
                      settingsSubTab === sub.id
                        ? 'bg-[#F4A9C4] text-[#14090E] font-semibold'
                        : 'text-[#B6A3AD] hover:text-[#FAF4F7] hover:bg-[#120E12]'
                    }`}
                  >
                    {sub.label}
                  </button>
                ))}
              </div>
            </div>

            {/* -------- SUB-TAB 1: PLAY COVER & INTRO / OUTRO -------- */}
            {settingsSubTab === 'start' && (
              <div className="space-y-4">
                {/* Play Cover Section at the very beginning */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#FAF4F7] flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-[#F4A9C4]" />
                      <span>Play cover (YouTube)</span>
                    </span>
                    <button
                      type="button"
                      disabled={!props.beatmap || !thumbPreviewReady}
                      onClick={handleDownloadCoverPng}
                      className="h-7 px-2.5 flex items-center gap-1 rounded bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-[11px] font-semibold disabled:opacity-35 transition-colors cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>PNG 1080p</span>
                    </button>
                  </div>

                  <div className="relative w-full aspect-video rounded-md overflow-hidden border border-[#241B21] bg-[#000000]">
                    <canvas
                      ref={thumbCanvasRef}
                      width={640}
                      height={360}
                      className="w-full h-full block"
                    />
                    {(!props.beatmap || !thumbPreviewReady) && (
                      <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-[11px] text-[#9A8590] bg-[#000000]/80">
                        Load a beatmap to preview the play cover
                      </div>
                    )}
                  </div>

                  <label className="flex items-center justify-between gap-2 py-1 text-xs text-[#FAF4F7] cursor-pointer">
                    <span>Show cover at the start of the video</span>
                    <input
                      type="checkbox"
                      checked={Boolean(settings.includeThumbnail)}
                      onChange={(e) => onUpdateSettings({ includeThumbnail: e.target.checked })}
                      className="w-4 h-4 accent-[#F4A9C4] rounded"
                    />
                  </label>

                  {settings.includeThumbnail && (
                    <label className="block space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#B6A3AD]">Cover duration</span>
                        <span className="font-mono tabular-nums text-[#F4A9C4]">
                          {(getThumbnailDurationMs(settings) / 1000).toFixed(1)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={1000}
                        max={5000}
                        step={250}
                        value={getThumbnailDurationMs(settings)}
                        onChange={(e) => onUpdateSettings({ thumbnailDurationMs: Number(e.target.value) })}
                        className="w-full accent-[#F4A9C4]"
                      />
                    </label>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono text-[#7C6773]">Cover template (1:1)</div>
                    <div className="grid grid-cols-2 gap-1 bg-[#120E11] p-1 rounded-md">
                      {THUMBNAIL_STYLES.map((st) => {
                        const active = resolveThumbnailStyle(settings) === st.id;
                        return (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() => onUpdateSettings({ thumbnailStyle: st.id })}
                            className={`px-2 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer truncate ${
                              active
                                ? 'bg-[#F4A9C4] text-[#14090E]'
                                : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {st.label}
                          </button>
                        );
                      })}
                    </div>
                    {(() => {
                      const meta = THUMBNAIL_STYLES.find((s) => s.id === resolveThumbnailStyle(settings));
                      return (
                        <div className="space-y-0.5">
                          {meta?.source && (
                            <div className="text-[10px] font-mono text-[#F4A9C4]/80">
                              Source: {meta.source}
                            </div>
                          )}
                          <p className="text-[11px] leading-snug text-[#8B7682]">{meta?.description}</p>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* Timeline Staging Flags */}
                <div className="pt-3 border-t border-[#241B21] space-y-1.5">
                  <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#FAF4F7] cursor-pointer">
                    <span>Skip long empty intro</span>
                    <input
                      type="checkbox"
                      checked={settings.skipIntro !== false}
                      onChange={(e) => onUpdateSettings({ skipIntro: e.target.checked })}
                      className="w-4 h-4 accent-[#F4A9C4] rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#FAF4F7] cursor-pointer">
                    <span>Fade in/out to black</span>
                    <input
                      type="checkbox"
                      checked={settings.fadeInOut !== false}
                      onChange={(e) => onUpdateSettings({ fadeInOut: e.target.checked })}
                      className="w-4 h-4 accent-[#F4A9C4] rounded"
                    />
                  </label>
                </div>

                {/* Intro Section */}
                <div className="pt-3 border-t border-[#241B21] space-y-2.5">
                  <label className="flex items-center justify-between gap-3 text-xs font-medium text-[#FAF4F7] cursor-pointer">
                    <span>Intro before the map (2.8s)</span>
                    <input
                      type="checkbox"
                      checked={settings.includeIntro}
                      onChange={(e) => onUpdateSettings({ includeIntro: e.target.checked })}
                      className="w-4 h-4 accent-[#F4A9C4] rounded"
                    />
                  </label>
                  {(
                    [
                      { id: 'clients', title: 'osu! clients' },
                      { id: 'renderers', title: 'Renderers (danser / Droid / Director)' },
                      { id: 'youtube', title: 'YouTube and streams' },
                      { id: 'aesthetic', title: 'Themed styles' },
                    ] as const
                  ).map((grp) => (
                    <div key={grp.id} className="space-y-1">
                      <div className="text-[10px] font-mono text-[#7C6773]">{grp.title}</div>
                      <div className="grid grid-cols-2 gap-1 bg-[#120E11] p-1 rounded-md">
                        {INTRO_STYLES.filter((s) => s.group === grp.id).map((style) => {
                          const active = resolveIntroStyle(settings) === style.id;
                          return (
                            <button
                              key={style.id}
                              type="button"
                              onClick={() => onUpdateSettings({ introStyle: style.id, includeIntro: true })}
                              className={`px-2 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer truncate ${
                                active
                                  ? 'bg-[#F4A9C4] text-[#14090E]'
                                  : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                              }`}
                            >
                              {style.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                  {(() => {
                    const meta = INTRO_STYLES.find((s) => s.id === resolveIntroStyle(settings));
                    return (
                      <div className="space-y-0.5">
                        {meta?.source && (
                          <div className="text-[10px] font-mono text-[#F4A9C4]/80">
                            Source: {meta.source}
                          </div>
                        )}
                        <p className="text-[11px] leading-snug text-[#8B7682]">{meta?.description}</p>
                      </div>
                    );
                  })()}
                </div>

                {/* Outro Section */}
                <div className="pt-3 border-t border-[#241B21] space-y-2.5">
                  <label className="flex items-center justify-between gap-3 text-xs font-medium text-[#FAF4F7] cursor-pointer">
                    <span>Outro with results (4.2s)</span>
                    <input
                      type="checkbox"
                      checked={settings.includeOutro}
                      onChange={(e) => onUpdateSettings({ includeOutro: e.target.checked })}
                      className="w-4 h-4 accent-[#F4A9C4] rounded"
                    />
                  </label>
                  {(
                    [
                      { id: 'clients', title: 'osu! clients' },
                      { id: 'renderers', title: 'Renderers and tosu!' },
                      { id: 'youtube', title: 'YouTube end screens and streams' },
                      { id: 'aesthetic', title: 'Themed styles' },
                    ] as const
                  ).map((grp) => (
                    <div key={grp.id} className="space-y-1">
                      <div className="text-[10px] font-mono text-[#7C6773]">{grp.title}</div>
                      <div className="grid grid-cols-2 gap-1 bg-[#120E11] p-1 rounded-md">
                        {OUTRO_STYLES.filter((s) => s.group === grp.id).map((style) => {
                          const active = resolveOutroStyle(settings) === style.id;
                          return (
                            <button
                              key={style.id}
                              type="button"
                              onClick={() => onUpdateSettings({ outroStyle: style.id, includeOutro: true })}
                              className={`px-2 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer truncate ${
                                active
                                  ? 'bg-[#F4A9C4] text-[#14090E]'
                                  : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                              }`}
                            >
                              {style.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                  {(() => {
                    const meta = OUTRO_STYLES.find((s) => s.id === resolveOutroStyle(settings));
                    return (
                      <div className="space-y-0.5">
                        {meta?.source && (
                          <div className="text-[10px] font-mono text-[#F4A9C4]/80">
                            Source: {meta.source}
                          </div>
                        )}
                        <p className="text-[11px] leading-snug text-[#8B7682]">{meta?.description}</p>
                      </div>
                    );
                  })()}
                </div>
              </div>
            )}

            {/* -------- SUB-TAB 2: HUD & PLAYFIELD -------- */}
            {settingsSubTab === 'hud' && (
              <div className="space-y-4">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-[#9A8590]">
                      HUD preset
                    </span>
                    <button
                      type="button"
                      onClick={() => onUpdateSettings(getHudPresetPatch('off'))}
                      className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer ${
                        resolveHudPreset(settings) === 'off'
                          ? 'bg-[#251C22] text-[#F4A9C4]'
                          : 'text-[#8B7682] hover:text-[#FAF4F7]'
                      }`}
                    >
                      Off
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono text-[#7C6773]">osu!droid</div>
                    <div className="grid grid-cols-2 gap-1 bg-[#120E11] p-1 rounded-md">
                      {HUD_PRESETS.filter((p) => p.group === 'osudroid').map((preset) => {
                        const active = resolveHudPreset(settings) === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onUpdateSettings(getHudPresetPatch(preset.id))}
                            className={`px-2 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#F4A9C4] text-[#14090E]'
                                : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono text-[#7C6773]">Shenac10/Droid-Render (1:1)</div>
                    <div className="grid grid-cols-3 gap-1 bg-[#120E11] p-1 rounded-md">
                      {HUD_PRESETS.filter((p) => p.group === 'droid-render').map((preset) => {
                        const active = resolveHudPreset(settings) === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onUpdateSettings(getHudPresetPatch(preset.id))}
                            className={`px-1.5 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer truncate ${
                              active
                                ? 'bg-[#F4A9C4] text-[#14090E]'
                                : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono text-[#7C6773]">osu-replay-director (16:9 horizontal)</div>
                    <div className="grid grid-cols-3 gap-1 bg-[#120E11] p-1 rounded-md">
                      {HUD_PRESETS.filter((p) => p.group === 'ord').map((preset) => {
                        const active = resolveHudPreset(settings) === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onUpdateSettings(getHudPresetPatch(preset.id))}
                            className={`px-1.5 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer truncate ${
                              active
                                ? 'bg-[#F4A9C4] text-[#14090E]'
                                : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono text-[#7C6773]">osu-replay-director (9:16 vertical)</div>
                    <div className="grid grid-cols-4 gap-1 bg-[#120E11] p-1 rounded-md">
                      {HUD_PRESETS.filter((p) => p.group === 'ord-vertical').map((preset) => {
                        const active = resolveHudPreset(settings) === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onUpdateSettings(getHudPresetPatch(preset.id))}
                            className={`px-1 py-1.5 rounded text-[10px] font-medium transition-colors cursor-pointer truncate ${
                              active
                                ? 'bg-[#F4A9C4] text-[#14090E]'
                                : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono text-[#7C6773]">tosu! / streamer HUD</div>
                    <div className="grid grid-cols-3 gap-1 bg-[#120E11] p-1 rounded-md">
                      {HUD_PRESETS.filter((p) => p.group === 'streamer').map((preset) => {
                        const active = resolveHudPreset(settings) === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onUpdateSettings(getHudPresetPatch(preset.id))}
                            className={`px-1.5 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer truncate ${
                              active
                                ? 'bg-[#F4A9C4] text-[#14090E]'
                                : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono text-[#7C6773]">YouTube / streams (full HUD)</div>
                    <div className="grid grid-cols-3 gap-1 bg-[#120E11] p-1 rounded-md">
                      {HUD_PRESETS.filter((p) => p.group === 'youtube').map((preset) => {
                        const active = resolveHudPreset(settings) === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onUpdateSettings(getHudPresetPatch(preset.id))}
                            className={`px-1.5 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer truncate ${
                              active
                                ? 'bg-[#F4A9C4] text-[#14090E]'
                                : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono text-[#7C6773]">tosuapp/counters (full HUD)</div>
                    <div className="grid grid-cols-2 gap-1 bg-[#120E11] p-1 rounded-md">
                      {HUD_PRESETS.filter((p) => p.group === 'tosu').map((preset) => {
                        const active = resolveHudPreset(settings) === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onUpdateSettings(getHudPresetPatch(preset.id))}
                            className={`px-2 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer truncate ${
                              active
                                ? 'bg-[#F4A9C4] text-[#14090E]'
                                : 'text-[#C8B8C1] hover:bg-[#1E171C] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {(() => {
                    const activeMeta = HUD_PRESETS.find((p) => p.id === resolveHudPreset(settings));
                    return (
                      <div className="space-y-1">
                        {activeMeta?.source && (
                          <div className="text-[10px] font-mono text-[#F4A9C4]/80">
                            Source: {activeMeta.source}
                          </div>
                        )}
                        <p className="text-[11px] leading-snug text-[#8B7682]">{activeMeta?.description}</p>
                      </div>
                    );
                  })()}
                </div>

                {/* Playfield & Cursor Sliders */}
                <div className="pt-3 border-t border-[#241B21] space-y-3.5">
                  <label className="block space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#C8B8C1]">Background dim</span>
                      <span className="font-mono tabular-nums text-[#F4A9C4]">
                        {Math.round(settings.backgroundDim * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={0.95}
                      step={0.05}
                      value={settings.backgroundDim}
                      onChange={(e) => onUpdateSettings({ backgroundDim: Number(e.target.value) })}
                      className="w-full accent-[#F4A9C4]"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#C8B8C1]">Playfield size</span>
                      <span className="font-mono tabular-nums text-[#F4A9C4]">
                        {Math.round(settings.playfieldSize * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={1.0}
                      step={0.01}
                      value={settings.playfieldSize}
                      onChange={(e) => onUpdateSettings({ playfieldSize: Number(e.target.value) })}
                      className="w-full accent-[#F4A9C4]"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#C8B8C1]">Cursor size</span>
                      <span className="font-mono tabular-nums text-[#F4A9C4]">
                        {settings.cursorSize.toFixed(2)}x
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.6}
                      max={1.8}
                      step={0.05}
                      value={settings.cursorSize}
                      onChange={(e) => onUpdateSettings({ cursorSize: Number(e.target.value) })}
                      className="w-full accent-[#F4A9C4]"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#C8B8C1]">Trail length</span>
                      <span className="font-mono tabular-nums text-[#F4A9C4]">
                        {settings.cursorTrailLength}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={40}
                      step={2}
                      value={settings.cursorTrailLength}
                      onChange={(e) => onUpdateSettings({ cursorTrailLength: Number(e.target.value) })}
                      className="w-full accent-[#F4A9C4]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                    <span>Long Trail (danser-go)</span>
                    <input
                      type="checkbox"
                      checked={Boolean(settings.longTrailEnabled)}
                      onChange={(e) => onUpdateSettings({ longTrailEnabled: e.target.checked })}
                      className="w-4 h-4 accent-[#F4A9C4] rounded"
                    />
                  </label>

                  {settings.longTrailEnabled && (
                    <div className="space-y-2.5 pt-0.5">
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-[#8E7F88]">Long Trail length</span>
                          <span className="font-mono tabular-nums text-[#F4A9C4]">
                            {settings.longTrailLength ?? 2048}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={256}
                          max={8192}
                          step={256}
                          value={settings.longTrailLength ?? 2048}
                          onChange={(e) => onUpdateSettings({ longTrailLength: Number(e.target.value) })}
                          className="w-full accent-[#F4A9C4]"
                        />
                      </label>
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-[#8E7F88]">Long Trail density</span>
                          <span className="font-mono tabular-nums text-[#F4A9C4]">
                            {(settings.longTrailDensity ?? 1.0).toFixed(1)}x
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.2}
                          max={3.0}
                          step={0.1}
                          value={settings.longTrailDensity ?? 1.0}
                          onChange={(e) => onUpdateSettings({ longTrailDensity: Number(e.target.value) })}
                          className="w-full accent-[#F4A9C4]"
                        />
                      </label>
                    </div>
                  )}
                </div>

                {/* Essential gameplay toggles */}
                <div className="pt-3 border-t border-[#241B21] space-y-1.5">
                  {(
                    [
                      { key: 'showHitBursts', label: 'Hit judgments 300 / 100 / 50 / X', checked: settings.showHitBursts },
                      { key: 'showFollowPoints', label: 'Follow points', checked: settings.showFollowPoints },
                    ] as Array<{ key: keyof RenderSettings; label: string; checked: boolean }>
                  ).map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center justify-between gap-3 py-1.5 text-xs text-[#FAF4F7] cursor-pointer"
                    >
                      <span>{item.label}</span>
                      <input
                        type="checkbox"
                        checked={item.checked}
                        onChange={(e) => onUpdateSettings({ [item.key]: e.target.checked })}
                        className="w-4 h-4 accent-[#F4A9C4] rounded"
                      />
                    </label>
                  ))}
                </div>

                {/* Collapsible secondary HUD & gameplay controls */}
                <div className="pt-3 border-t border-[#241B21]">
                  <button
                    type="button"
                    onClick={() => setShowExtraHud((v) => !v)}
                    className="w-full flex items-center justify-between py-1 text-xs text-[#9A8590] hover:text-[#FAF4F7] cursor-pointer"
                  >
                    <span>Gameplay options</span>
                    {showExtraHud ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                  {showExtraHud && (
                    <div className="mt-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-[#9A8590]">Circle size calc (CS)</span>
                        <div className="flex items-center gap-0.5 bg-[#120E11] p-0.5 rounded-md">
                          {[
                            { id: 'droid' as const, label: 'osu!droid' },
                            { id: 'standard' as const, label: 'osu!std' },
                          ].map((mode) => (
                            <button
                              key={mode.id}
                              type="button"
                              onClick={() => onUpdateSettings({ circleSizeMode: mode.id })}
                              className={`px-2 py-1 rounded text-[11px] font-mono transition-colors cursor-pointer ${
                                settings.circleSizeMode === mode.id
                                  ? 'bg-[#251C22] text-[#F4A9C4]'
                                  : 'text-[#9A8590] hover:text-[#FAF4F7]'
                              }`}
                            >
                              {mode.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-[#9A8590]">Spinner style</span>
                        <div className="flex items-center gap-0.5 bg-[#120E11] p-0.5 rounded-md">
                          {[
                            { id: 'modern' as const, label: 'Modern' },
                            { id: 'classic' as const, label: 'Classic' },
                          ].map((sp) => (
                            <button
                              key={sp.id}
                              type="button"
                              onClick={() => onUpdateSettings({ spinnerStyle: sp.id })}
                              className={`px-2 py-1 rounded text-[11px] font-mono transition-colors cursor-pointer ${
                                (settings.spinnerStyle ?? 'modern') === sp.id
                                  ? 'bg-[#251C22] text-[#F4A9C4]'
                                  : 'text-[#9A8590] hover:text-[#FAF4F7]'
                              }`}
                            >
                              {sp.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <label className="block space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-[#9A8590]">Playfield vertical position</span>
                          <span className="font-mono tabular-nums text-[#F4A9C4]">
                            {Math.round(settings.playfieldVerticalPos * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.0}
                          max={1.0}
                          step={0.02}
                          value={settings.playfieldVerticalPos}
                          onChange={(e) => onUpdateSettings({ playfieldVerticalPos: Number(e.target.value) })}
                          className="w-full accent-[#F4A9C4]"
                        />
                      </label>

                      {(
                        [
                          { key: 'showPlayfieldBorder', label: 'Playfield border', checked: settings.showPlayfieldBorder },
                          { key: 'showSliderEndCircles', label: 'Slider ends', checked: settings.showSliderEndCircles },
                          { key: 'showComboNumbers', label: 'Numbers on circles', checked: settings.showComboNumbers },
                          { key: 'snakingSliders', label: 'Snaking sliders', checked: settings.snakingSliders },
                          { key: 'showKeyOverlay', label: 'Keys K1 / K2', checked: settings.showKeyOverlay !== false },
                        ] as Array<{ key: keyof RenderSettings; label: string; checked: boolean }>
                      ).map((item) => (
                        <label
                          key={item.key}
                          className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer"
                        >
                          <span>{item.label}</span>
                          <input
                            type="checkbox"
                            checked={item.checked}
                            onChange={(e) => onUpdateSettings({ [item.key]: e.target.checked })}
                            className="w-4 h-4 accent-[#F4A9C4] rounded"
                          />
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* -------- SUB-TAB 3: MODS -------- */}
            {settingsSubTab === 'mods' && (
              <div className="space-y-3">
                {isReplayModsLocked && (
                  <div className="rounded-md border border-[#F4A9C4]/35 bg-[#F4A9C4]/10 px-2.5 py-2 text-[11px] text-[#F4D9E4] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#F4A9C4]">Replay mods</span>
                      <span className="font-mono text-[#FAF4F7]">
                        {activeMods.length > 0 ? activeMods.join(' + ') : 'NM'}
                      </span>
                    </div>
                    <div className="text-[10px] leading-snug text-[#D6BAC7]">
                      A replay always uses its own mods. You can only change mods in Autoplay mode.
                    </div>
                  </div>
                )}

                <div className={`space-y-3 ${isReplayModsLocked ? 'opacity-55 pointer-events-none select-none' : ''}`}>
                  {MOD_GROUPS.map((grp) => (
                    <div key={grp.title} className="space-y-1.5">
                      <div className="text-[11px] text-[#8E7F88]">
                        {grp.title}
                      </div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {grp.items.map((m) => {
                          const active = activeMods.includes(m.key);
                          const iconUrl = getModIconUrl(m.key);
                          return (
                            <button
                              key={m.key}
                              type="button"
                              disabled={isReplayModsLocked}
                              title={isReplayModsLocked ? `${m.title} (Autoplay only)` : m.title}
                              aria-label={m.title}
                              aria-pressed={active}
                              onClick={() => toggleMod(m.key)}
                              className={`h-10 rounded-md flex items-center justify-center transition-colors ${
                                isReplayModsLocked ? 'cursor-not-allowed' : 'cursor-pointer'
                              } ${
                                active
                                  ? 'bg-[#F4A9C4]/20 ring-1 ring-[#F4A9C4]'
                                  : 'bg-[#120E11] hover:bg-[#1B151A] opacity-80 hover:opacity-100'
                              }`}
                            >
                              {iconUrl ? (
                                <img
                                  src={iconUrl}
                                  alt={m.label}
                                  draggable={false}
                                  className={`w-8 h-8 object-contain select-none ${
                                    active ? '' : 'grayscale-[25%]'
                                  }`}
                                />
                              ) : (
                                <span
                                  className={`font-mono text-[11px] font-bold ${
                                    active ? 'text-[#F4A9C4]' : 'text-[#B6A3AD]'
                                  }`}
                                >
                                  {m.label}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {activeMods.includes('RV6') && (
                  <div className="flex items-center justify-between py-1.5 text-[12px] text-[#B6A3AD]">
                    <span>Replay V6</span>
                    {!isReplayModsLocked ? (
                      <button
                        type="button"
                        onClick={() => toggleMod('RV6')}
                        className="font-mono text-[#F4A9C4] hover:underline cursor-pointer"
                      >
                        RV6 ✕
                      </button>
                    ) : (
                      <span className="font-mono text-[#9A8590]">from replay</span>
                    )}
                  </div>
                )}

                {!isReplayModsLocked && activeMods.some((m) => CONFIGURABLE_MODS.has(m)) && (
                  <div className="pt-3 border-t border-[#241B21] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setShowModOptions((v) => !v)}
                        className="flex items-center gap-1.5 text-[12px] font-medium text-[#F4A9C4] cursor-pointer"
                      >
                        <span>Mod parameters</span>
                        {showModOptions ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateSettings({ modSettings: { ...DEFAULT_MOD_SETTINGS } })}
                        className="text-[11px] text-[#8E7F88] hover:text-[#F4A9C4] cursor-pointer"
                      >
                        Reset
                      </button>
                    </div>
                    {showModOptions && (
                      <div className="space-y-3">
                        {settings.mods.includes('CS') && (
                          <div className="space-y-1.5">
                            <div className="flex justify-between text-[11px]">
                              <span className="text-[#B6A3AD]">Custom Speed (CS)</span>
                              <span className="font-mono tabular-nums text-[#F4A9C4]">
                                {(modCfg.customSpeed ?? 1.0).toFixed(2)}x
                              </span>
                            </div>
                            <input
                              type="range"
                              aria-label="Custom Speed rate"
                              min={0.4}
                              max={2.5}
                              step={0.05}
                              value={modCfg.customSpeed ?? 1.0}
                              onChange={(e) => updateModSettings({ customSpeed: Number(e.target.value) })}
                              className="w-full"
                            />
                            <div className="flex flex-wrap gap-1">
                              {[0.75, 1.0, 1.1, 1.25, 1.5, 2.0].map((rate) => {
                                const isCurrent = Math.abs((modCfg.customSpeed ?? 1.0) - rate) < 0.005;
                                return (
                                  <button
                                    key={rate}
                                    type="button"
                                    onClick={() => updateModSettings({ customSpeed: rate })}
                                    className={`px-1.5 py-0.5 rounded font-mono text-[10px] border transition-colors cursor-pointer ${
                                      isCurrent
                                        ? 'bg-[#26161E] border-[#F4A9C4]/50 text-[#F4A9C4]'
                                        : 'bg-[#0A080A] border-[#241B21] text-[#9A8590] hover:text-[#FAF4F7]'
                                    }`}
                                  >
                                    {rate.toFixed(rate % 0.25 === 0 && rate !== 1.25 && rate !== 0.75 ? 1 : 2)}x
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {settings.mods.includes('DA') && (
                          <div className="space-y-2 pt-1 border-t border-[#181216]">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-[#B6A3AD]">Difficulty Adjust (DA)</span>
                              <button
                                type="button"
                                onClick={() => updateModSettings({ daCS: null, daAR: null, daOD: null, daHP: null })}
                                className="text-[10px] font-mono text-[#9A8590] hover:text-[#F4A9C4] cursor-pointer"
                              >
                                From beatmap
                              </button>
                            </div>
                            {(
                              [
                                { field: 'daCS', label: 'CS', min: 0, max: 15, fallback: props.beatmap?.metadata.cs ?? 4 },
                                { field: 'daAR', label: 'AR', min: 0, max: 12.5, fallback: props.beatmap?.metadata.ar ?? 9 },
                                { field: 'daOD', label: 'OD', min: 0, max: 11, fallback: props.beatmap?.metadata.od ?? 8 },
                                { field: 'daHP', label: 'HP', min: 0, max: 11, fallback: props.beatmap?.metadata.hp ?? 6 },
                              ] as const
                            ).map((stat) => {
                              const val = modCfg[stat.field];
                              const eff = val ?? stat.fallback;
                              return (
                                <div key={stat.field} className="space-y-0.5">
                                  <div className="flex items-center justify-between text-[11px]">
                                    <span className="font-mono text-[#B6A3AD]">DA {stat.label}</span>
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono tabular-nums text-[#F4A9C4]">
                                        {val != null ? eff.toFixed(1) : `${eff.toFixed(1)} (auto)`}
                                      </span>
                                      {val != null && (
                                        <button
                                          type="button"
                                          aria-label={`Reset DA ${stat.label}`}
                                          onClick={() => updateModSettings({ [stat.field]: null })}
                                          className="text-[10px] text-[#9A8590] hover:text-[#FAF4F7] cursor-pointer"
                                        >
                                          ✕
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                  <input
                                    type="range"
                                    aria-label={`Difficulty Adjust ${stat.label}`}
                                    min={stat.min}
                                    max={stat.max}
                                    step={0.1}
                                    value={eff}
                                    onChange={(e) => updateModSettings({ [stat.field]: Number(e.target.value) })}
                                    className="w-full"
                                  />
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {settings.mods.includes('MR') && (
                          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#181216]">
                            <span className="text-[11px] text-[#B6A3AD]">Mirror (axes)</span>
                            <div className="flex items-center gap-0.5 bg-[#0A080A] p-0.5 rounded border border-[#241B21]">
                              {(
                                [
                                  { id: 'horizontal', label: 'X' },
                                  { id: 'vertical', label: 'Y' },
                                  { id: 'both', label: 'X+Y' },
                                ] as Array<{ id: MirrorMode; label: string }>
                              ).map((ax) => (
                                <button
                                  key={ax.id}
                                  type="button"
                                  onClick={() => updateModSettings({ mirrorMode: ax.id })}
                                  className={`px-2 py-0.5 rounded text-[11px] font-mono cursor-pointer ${
                                    (modCfg.mirrorMode ?? 'horizontal') === ax.id
                                      ? 'bg-[#26161E] text-[#F4A9C4]'
                                      : 'text-[#9A8590] hover:text-[#FAF4F7]'
                                  }`}
                                >
                                  {ax.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {settings.mods.includes('HD') && (
                          <div className="space-y-1.5 pt-1 border-t border-[#181216]">
                            <label className="flex items-center justify-between gap-2 text-[11px] text-[#FAF4F7] cursor-pointer">
                              <span>HD: fade approach circles only</span>
                              <input
                                type="checkbox"
                                checked={Boolean(modCfg.hdOnlyFadeApproach)}
                                onChange={(e) => updateModSettings({ hdOnlyFadeApproach: e.target.checked })}
                                className="w-3.5 h-3.5 accent-[#F4A9C4] rounded"
                              />
                            </label>
                            <label className="flex items-center justify-between gap-2 text-[11px] text-[#FAF4F7] cursor-pointer">
                              <span>HD: approach circle on first object</span>
                              <input
                                type="checkbox"
                                checked={modCfg.showFirstApproachCircle !== false}
                                onChange={(e) => updateModSettings({ showFirstApproachCircle: e.target.checked })}
                                className="w-3.5 h-3.5 accent-[#F4A9C4] rounded"
                              />
                            </label>
                          </div>
                        )}

                        {settings.mods.includes('FL') && (
                          <div className="space-y-2 pt-1 border-t border-[#181216]">
                            <label className="block space-y-0.5">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[#B6A3AD]">FL: follow delay</span>
                                <span className="font-mono tabular-nums text-[#F4A9C4]">
                                  {(modCfg.flFollowDelay ?? 0.12).toFixed(2)}s
                                </span>
                              </div>
                              <input
                                type="range"
                                aria-label="Flashlight follow delay"
                                min={0}
                                max={1.2}
                                step={0.04}
                                value={modCfg.flFollowDelay ?? 0.12}
                                onChange={(e) => updateModSettings({ flFollowDelay: Number(e.target.value) })}
                                className="w-full"
                              />
                            </label>
                            <label className="block space-y-0.5">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[#B6A3AD]">FL: area size</span>
                                <span className="font-mono tabular-nums text-[#F4A9C4]">
                                  {(modCfg.flSizeMultiplier ?? 1.0).toFixed(2)}x
                                </span>
                              </div>
                              <input
                                type="range"
                                aria-label="Flashlight area size"
                                min={0.5}
                                max={2.0}
                                step={0.05}
                                value={modCfg.flSizeMultiplier ?? 1.0}
                                onChange={(e) => updateModSettings({ flSizeMultiplier: Number(e.target.value) })}
                                className="w-full"
                              />
                            </label>
                            <label className="flex items-center justify-between gap-2 text-[11px] text-[#FAF4F7] cursor-pointer">
                              <span>FL: combo shrink (100/200)</span>
                              <input
                                type="checkbox"
                                checked={modCfg.flComboBasedSize !== false}
                                onChange={(e) => updateModSettings({ flComboBasedSize: e.target.checked })}
                                className="w-3.5 h-3.5 accent-[#F4A9C4] rounded"
                              />
                            </label>
                          </div>
                        )}

                        {settings.mods.includes('AD') && (
                          <div className="space-y-2 pt-1 border-t border-[#181216]">
                            <label className="block space-y-1">
                              <span className="text-[11px] text-[#B6A3AD]">AD: animation style</span>
                              <select
                                aria-label="Approach Different animation style"
                                value={modCfg.adStyle ?? 'Gravity'}
                                onChange={(e) =>
                                  updateModSettings({ adStyle: e.target.value as ApproachDifferentStyle })
                                }
                                className="w-full h-7 px-2 rounded bg-[#0A080A] border border-[#241B21] text-[11px] font-mono text-[#FAF4F7]"
                              >
                                {AD_STYLES.map((st) => (
                                  <option key={st.value} value={st.value}>
                                    {st.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="block space-y-0.5">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[#B6A3AD]">AD: initial scale</span>
                                <span className="font-mono tabular-nums text-[#F4A9C4]">
                                  {(modCfg.adScale ?? 3.0).toFixed(1)}x
                                </span>
                              </div>
                              <input
                                type="range"
                                aria-label="Approach Different initial scale"
                                min={1.5}
                                max={10.0}
                                step={0.5}
                                value={modCfg.adScale ?? 3.0}
                                onChange={(e) => updateModSettings({ adScale: Number(e.target.value) })}
                                className="w-full"
                              />
                            </label>
                          </div>
                        )}

                        {settings.mods.includes('WU') && (
                          <div className="space-y-1.5 pt-1 border-t border-[#181216]">
                            <div className="flex justify-between text-[11px]">
                              <span className="text-[#B6A3AD]">Wind Up (WU): speed</span>
                              <span className="font-mono tabular-nums text-[#F4A9C4]">
                                {(modCfg.wuInitialRate ?? 1.0).toFixed(2)}x → {(modCfg.wuFinalRate ?? 1.5).toFixed(2)}x
                              </span>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <label className="block space-y-0.5">
                                <span className="text-[10px] text-[#9A8590]">Start</span>
                                <input
                                  type="range"
                                  aria-label="Wind Up start speed"
                                  min={0.5}
                                  max={2.0}
                                  step={0.05}
                                  value={modCfg.wuInitialRate ?? 1.0}
                                  onChange={(e) => updateModSettings({ wuInitialRate: Number(e.target.value) })}
                                  className="w-full"
                                />
                              </label>
                              <label className="block space-y-0.5">
                                <span className="text-[10px] text-[#9A8590]">End</span>
                                <input
                                  type="range"
                                  aria-label="Wind Up end speed"
                                  min={0.5}
                                  max={2.0}
                                  step={0.05}
                                  value={modCfg.wuFinalRate ?? 1.5}
                                  onChange={(e) => updateModSettings({ wuFinalRate: Number(e.target.value) })}
                                  className="w-full"
                                />
                              </label>
                            </div>
                          </div>
                        )}

                        {settings.mods.includes('WD') && (
                          <div className="space-y-1.5 pt-1 border-t border-[#181216]">
                            <div className="flex justify-between text-[11px]">
                              <span className="text-[#B6A3AD]">Wind Down (WD): speed</span>
                              <span className="font-mono tabular-nums text-[#F4A9C4]">
                                {(modCfg.wdInitialRate ?? 1.0).toFixed(2)}x → {(modCfg.wdFinalRate ?? 0.75).toFixed(2)}x
                              </span>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <label className="block space-y-0.5">
                                <span className="text-[10px] text-[#9A8590]">Start</span>
                                <input
                                  type="range"
                                  aria-label="Wind Down start speed"
                                  min={0.5}
                                  max={2.0}
                                  step={0.05}
                                  value={modCfg.wdInitialRate ?? 1.0}
                                  onChange={(e) => updateModSettings({ wdInitialRate: Number(e.target.value) })}
                                  className="w-full"
                                />
                              </label>
                              <label className="block space-y-0.5">
                                <span className="text-[10px] text-[#9A8590]">End</span>
                                <input
                                  type="range"
                                  aria-label="Wind Down end speed"
                                  min={0.5}
                                  max={2.0}
                                  step={0.05}
                                  value={modCfg.wdFinalRate ?? 0.75}
                                  onChange={(e) => updateModSettings({ wdFinalRate: Number(e.target.value) })}
                                  className="w-full"
                                />
                              </label>
                            </div>
                          </div>
                        )}

                        {settings.mods.includes('MU') && (
                          <div className="space-y-1.5 pt-1 border-t border-[#181216]">
                            <label className="block space-y-0.5">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[#B6A3AD]">Muted: full mute combo</span>
                                <span className="font-mono tabular-nums text-[#F4A9C4]">
                                  {modCfg.mutedComboCount ?? 100}x
                                </span>
                              </div>
                              <input
                                type="range"
                                aria-label="Muted combo threshold"
                                min={10}
                                max={500}
                                step={10}
                                value={modCfg.mutedComboCount ?? 100}
                                onChange={(e) => updateModSettings({ mutedComboCount: Number(e.target.value) })}
                                className="w-full"
                              />
                            </label>
                            <label className="flex items-center justify-between gap-2 text-[11px] text-[#FAF4F7] cursor-pointer">
                              <span>MU: inverse (quiet at start)</span>
                              <input
                                type="checkbox"
                                checked={Boolean(modCfg.mutedInverse)}
                                onChange={(e) => updateModSettings({ mutedInverse: e.target.checked })}
                                className="w-3.5 h-3.5 accent-[#F4A9C4] rounded"
                              />
                            </label>
                            <label className="flex items-center justify-between gap-2 text-[11px] text-[#FAF4F7] cursor-pointer">
                              <span>MU: mute hitsounds too</span>
                              <input
                                type="checkbox"
                                checked={Boolean(modCfg.mutedAffectsHitSounds)}
                                onChange={(e) => updateModSettings({ mutedAffectsHitSounds: e.target.checked })}
                                className="w-3.5 h-3.5 accent-[#F4A9C4] rounded"
                              />
                            </label>
                          </div>
                        )}

                        {settings.mods.includes('RN') && (
                          <div className="space-y-1.5 pt-1 border-t border-[#181216]">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="text-[#B6A3AD]">Random: Seed</span>
                              <div className="flex items-center gap-1">
                                <input
                                  type="number"
                                  aria-label="Random generator seed"
                                  value={modCfg.randomSeed ?? 1337}
                                  onChange={(e) =>
                                    updateModSettings({ randomSeed: Math.trunc(Number(e.target.value) || 0) })
                                  }
                                  className="w-20 h-6 px-2 rounded bg-[#0A080A] border border-[#241B21] font-mono text-[11px] text-[#FAF4F7]"
                                />
                                <button
                                  type="button"
                                  title="Random seed"
                                  aria-label="Generate random seed"
                                  onClick={() =>
                                    updateModSettings({ randomSeed: Math.floor(Math.random() * 999999) + 1 })
                                  }
                                  className="h-6 w-6 flex items-center justify-center rounded bg-[#0A080A] border border-[#241B21] text-[#B6A3AD] hover:text-[#F4A9C4] hover:border-[#362731] cursor-pointer"
                                >
                                  <RefreshCw className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                            <label className="block space-y-0.5">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[#B6A3AD]">RN: angle sharpness</span>
                                <span className="font-mono tabular-nums text-[#F4A9C4]">
                                  {(modCfg.randomAngleSharpness ?? 7).toFixed(1)}
                                </span>
                              </div>
                              <input
                                type="range"
                                aria-label="Random angle sharpness"
                                min={1}
                                max={10}
                                step={0.5}
                                value={modCfg.randomAngleSharpness ?? 7}
                                onChange={(e) => updateModSettings({ randomAngleSharpness: Number(e.target.value) })}
                                className="w-full"
                              />
                            </label>
                          </div>
                        )}

                        {settings.mods.includes('BR') && (
                          <div className="space-y-2 pt-1 border-t border-[#181216]">
                            <label className="block space-y-0.5">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-[#B6A3AD]">Barrel Roll: speed</span>
                                <span className="font-mono tabular-nums text-[#F4A9C4]">
                                  {(modCfg.brSpinSpeed ?? 0.5).toFixed(2)} rpm
                                </span>
                              </div>
                              <input
                                type="range"
                                aria-label="Barrel Roll spin speed"
                                min={0.02}
                                max={12.0}
                                step={0.02}
                                value={modCfg.brSpinSpeed ?? 0.5}
                                onChange={(e) => updateModSettings({ brSpinSpeed: Number(e.target.value) })}
                                className="w-full"
                              />
                            </label>
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="text-[#B6A3AD]">BR: direction</span>
                              <div className="flex items-center gap-0.5 bg-[#0A080A] p-0.5 rounded border border-[#241B21]">
                                {(
                                  [
                                    { id: 'cw', label: 'CW' },
                                    { id: 'ccw', label: 'CCW' },
                                  ] as const
                                ).map((dir) => (
                                  <button
                                    key={dir.id}
                                    type="button"
                                    onClick={() => updateModSettings({ brDirection: dir.id })}
                                    className={`px-2 py-0.5 rounded text-[11px] font-mono cursor-pointer ${
                                      (modCfg.brDirection ?? 'cw') === dir.id
                                        ? 'bg-[#26161E] text-[#F4A9C4]'
                                        : 'text-[#9A8590] hover:text-[#FAF4F7]'
                                    }`}
                                  >
                                    {dir.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* -------- SUB-TAB 4: EFFECTS & AUTOPLAY -------- */}
            {settingsSubTab === 'effects' && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-[#9A8590]">Break screen</span>
                  <div className="flex items-center gap-0.5 bg-[#120E11] p-0.5 rounded-md">
                    {[
                      { id: 'lazer' as const, label: 'lazer' },
                      { id: 'classic' as const, label: 'Classic' },
                    ].map((br) => (
                      <button
                        key={br.id}
                        type="button"
                        onClick={() => onUpdateSettings({ breakOverlayStyle: br.id })}
                        className={`px-2 py-1 rounded text-[11px] font-mono transition-colors cursor-pointer ${
                          (settings.breakOverlayStyle ?? 'lazer') === br.id
                            ? 'bg-[#251C22] text-[#F4A9C4]'
                            : 'text-[#9A8590] hover:text-[#FAF4F7]'
                        }`}
                      >
                        {br.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] text-[#9A8590]">Autoplay path</span>
                  <select
                    value={settings.autoPlayStyle ?? 'spline'}
                    onChange={(e) => onUpdateSettings({ autoPlayStyle: e.target.value as AutoPlayStyle })}
                    className="w-full h-8 px-2.5 rounded-md bg-[#120E11] text-xs font-mono text-[#FAF4F7] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F4A9C4]"
                  >
                    <option value="spline">Spline (default)</option>
                    <option value="flower">Flower (AngleOffset)</option>
                    <option value="momentum">Momentum</option>
                    <option value="bezier">Bezier</option>
                    <option value="circular">Circular (HalfCircle)</option>
                    <option value="linear">Linear</option>
                    <option value="axis">Axis</option>
                    <option value="aggressive">Aggressive</option>
                    <option value="exgon">ExGon</option>
                    <option value="pippi">Pippi</option>
                  </select>
                </label>

                <div className="space-y-2 rounded-md bg-[#0A080A] border border-[#241B21] p-2.5">
                  <div className="text-[11px] font-medium text-[#FAF4F7]">danser-go movers</div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#9A8590]">Sliders (SliderDance)</span>
                    <div className="flex items-center gap-0.5 bg-[#120E11] p-0.5 rounded-md">
                      {[
                        { id: 'off' as const, label: 'Off' },
                        { id: 'on' as const, label: 'On' },
                        { id: 'random' as const, label: 'Rand.' },
                      ].map((sd) => (
                        <button
                          key={sd.id}
                          type="button"
                          onClick={() => onUpdateSettings({ autoSliderDance: sd.id as SliderDanceMode })}
                          className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                            (settings.autoSliderDance ?? 'off') === sd.id
                              ? 'bg-[#251C22] text-[#F4A9C4]'
                              : 'text-[#9A8590] hover:text-[#FAF4F7]'
                          }`}
                        >
                          {sd.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-[11px] text-[#9A8590]">Spinner auto</span>
                    <select
                      value={settings.autoSpinnerMover ?? 'circle'}
                      onChange={(e) => onUpdateSettings({ autoSpinnerMover: e.target.value as SpinnerMoverStyle })}
                      className="w-full h-8 px-2.5 rounded-md bg-[#120E11] text-xs font-mono text-[#FAF4F7] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F4A9C4]"
                    >
                      <option value="circle">Circle</option>
                      <option value="heart">Heart</option>
                      <option value="triangle">Triangle</option>
                      <option value="square">Square</option>
                      <option value="cube">Cube (3D)</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#8E7F88]">Spinner radius</span>
                      <span className="font-mono tabular-nums text-[#F4A9C4]">{settings.autoSpinnerRadius ?? 100} px</span>
                    </div>
                    <input
                      type="range"
                      min={30}
                      max={175}
                      step={5}
                      value={settings.autoSpinnerRadius ?? 100}
                      onChange={(e) => onUpdateSettings({ autoSpinnerRadius: Number(e.target.value) })}
                      className="w-full accent-[#F4A9C4]"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] text-[#9A8590]">Breaks (break time)</span>
                    <select
                      value={settings.autoBreakStyle ?? 'center'}
                      onChange={(e) => onUpdateSettings({ autoBreakStyle: e.target.value as BreakMovementStyle })}
                      className="w-full h-8 px-2.5 rounded-md bg-[#120E11] text-xs font-mono text-[#FAF4F7] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F4A9C4]"
                    >
                      <option value="center">Center + smooth preempt</option>
                      <option value="idle">Orbit in center (figure-8)</option>
                      <option value="wait">Wait in place (waitForPreempt)</option>
                      <option value="mover">Follow the mover path</option>
                    </select>
                  </label>

                  <label className="flex items-center justify-between gap-3 py-0.5 text-[11px] text-[#C8B8C1] cursor-pointer">
                    <span>2B layering (Solve2B)</span>
                    <input
                      type="checkbox"
                      checked={settings.resolve2BObjects !== false}
                      onChange={(e) => onUpdateSettings({ resolve2BObjects: e.target.checked })}
                      className="w-4 h-4 accent-[#F4A9C4] rounded"
                    />
                  </label>

                  {(settings.autoPlayStyle ?? 'spline') === 'linear' && (
                    <label className="flex items-center justify-between gap-3 py-0.5 text-[11px] text-[#C8B8C1] cursor-pointer">
                      <span>Linear: 60Hz sliders (choppy)</span>
                      <input
                        type="checkbox"
                        checked={Boolean(settings.linearChoppyLongObjects)}
                        onChange={(e) => onUpdateSettings({ linearChoppyLongObjects: e.target.checked })}
                        className="w-4 h-4 accent-[#F4A9C4] rounded"
                      />
                    </label>
                  )}
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-[#9A8590]">Kaleidoscope</span>
                    <span className="font-mono tabular-nums text-[#F4A9C4]">
                      {(settings.mandalaMirrors ?? 0) >= 2 ? `${settings.mandalaMirrors}x` : 'Off'}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={8}
                    step={1}
                    value={settings.mandalaMirrors ?? 0}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      onUpdateSettings({ mandalaMirrors: v === 1 ? 2 : v });
                    }}
                    className="w-full accent-[#F4A9C4]"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Background blur</span>
                  <input type="checkbox" checked={Boolean(settings.backgroundBlur)} onChange={(e) => onUpdateSettings({ backgroundBlur: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Background parallax</span>
                  <input type="checkbox" checked={settings.parallaxEnabled !== false} onChange={(e) => onUpdateSettings({ parallaxEnabled: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                {settings.parallaxEnabled !== false && (
                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#8E7F88]">Parallax strength</span>
                      <span className="font-mono tabular-nums text-[#F4A9C4]">{Math.round((settings.parallaxStrength ?? 0.35) * 100)}%</span>
                    </div>
                    <input type="range" min={0.05} max={1.0} step={0.05} value={settings.parallaxStrength ?? 0.35} onChange={(e) => onUpdateSettings({ parallaxStrength: Number(e.target.value) })} className="w-full accent-[#F4A9C4]" />
                  </label>
                )}

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Background triangles</span>
                  <input type="checkbox" checked={settings.trianglesEnabled !== false} onChange={(e) => onUpdateSettings({ trianglesEnabled: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                {settings.trianglesEnabled !== false && (
                  <div className="space-y-2">
                    <label className="block space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#8E7F88]">Density</span>
                        <span className="font-mono tabular-nums text-[#F4A9C4]">{(settings.triangleDensity ?? 1.0).toFixed(1)}x</span>
                      </div>
                      <input type="range" min={0.3} max={2.5} step={0.1} value={settings.triangleDensity ?? 1.0} onChange={(e) => onUpdateSettings({ triangleDensity: Number(e.target.value) })} className="w-full accent-[#F4A9C4]" />
                    </label>
                    <label className="block space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#8E7F88]">Size</span>
                        <span className="font-mono tabular-nums text-[#F4A9C4]">{(settings.triangleScale ?? 1.0).toFixed(1)}x</span>
                      </div>
                      <input type="range" min={0.4} max={2.2} step={0.1} value={settings.triangleScale ?? 1.0} onChange={(e) => onUpdateSettings({ triangleScale: Number(e.target.value) })} className="w-full accent-[#F4A9C4]" />
                    </label>
                    <label className="block space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#8E7F88]">Speed</span>
                        <span className="font-mono tabular-nums text-[#F4A9C4]">{(settings.triangleSpeed ?? 1.0).toFixed(1)}x</span>
                      </div>
                      <input type="range" min={0.3} max={2.5} step={0.1} value={settings.triangleSpeed ?? 1.0} onChange={(e) => onUpdateSettings({ triangleSpeed: Number(e.target.value) })} className="w-full accent-[#F4A9C4]" />
                    </label>
                  </div>
                )}

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Kiai flash</span>
                  <input type="checkbox" checked={settings.kiaiFlash !== false} onChange={(e) => onUpdateSettings({ kiaiFlash: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                {settings.kiaiFlash !== false && (
                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#8E7F88]">Kiai brightness</span>
                      <span className="font-mono tabular-nums text-[#F4A9C4]">{Math.round((settings.kiaiFlashBrightness ?? 0.2) * 100)}%</span>
                    </div>
                    <input type="range" min={0.05} max={0.6} step={0.05} value={settings.kiaiFlashBrightness ?? 0.2} onChange={(e) => onUpdateSettings({ kiaiFlashBrightness: Number(e.target.value) })} className="w-full accent-[#F4A9C4]" />
                  </label>
                )}

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Kiai sparks</span>
                  <input type="checkbox" checked={settings.kiaiParticles !== false} onChange={(e) => onUpdateSettings({ kiaiParticles: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Hit circle pulse</span>
                  <input type="checkbox" checked={settings.hitCirclePulse !== false} onChange={(e) => onUpdateSettings({ hitCirclePulse: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Glow (Bloom)</span>
                  <input type="checkbox" checked={Boolean(settings.shaderEffects)} onChange={(e) => onUpdateSettings({ shaderEffects: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                {settings.shaderEffects && (
                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#8E7F88]">Bloom strength</span>
                      <span className="font-mono tabular-nums text-[#F4A9C4]">{Math.round((settings.bloomIntensity ?? 0.08) * 100)}%</span>
                    </div>
                    <input type="range" min={0.02} max={0.25} step={0.01} value={settings.bloomIntensity ?? 0.08} onChange={(e) => onUpdateSettings({ bloomIntensity: Number(e.target.value) })} className="w-full accent-[#F4A9C4]" />
                  </label>
                )}

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Cursor squash stretch</span>
                  <input type="checkbox" checked={settings.cursorSquashStretch !== false} onChange={(e) => onUpdateSettings({ cursorSquashStretch: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Cursor blur trail</span>
                  <input type="checkbox" checked={Boolean(settings.cursorDirectionalBlur)} onChange={(e) => onUpdateSettings({ cursorDirectionalBlur: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Click ripple</span>
                  <input type="checkbox" checked={Boolean(settings.cursorRipple)} onChange={(e) => onUpdateSettings({ cursorRipple: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>

                <label className="flex items-center justify-between gap-3 py-1 text-xs text-[#C8B8C1] cursor-pointer">
                  <span>Auto cursor size from CS</span>
                  <input type="checkbox" checked={Boolean(settings.automaticCursorSizing)} onChange={(e) => onUpdateSettings({ automaticCursorSizing: e.target.checked })} className="w-4 h-4 accent-[#F4A9C4] rounded" />
                </label>
              </div>
            )}
          </div>
        )}

        {/* ================= EXPORT TAB ================= */}
        {activeTab === 'export' && (
          <>
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                Video export
              </h2>

              <div className="space-y-1.5">
                <span className="text-[11px] text-[#B6A3AD]">Quality preset</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      {
                        id: 'compact',
                        label: 'Telegram',
                        apply: {
                          exportQualityPreset: 'compact' as const,
                          exportHeight: 720,
                          exportWidth: 1280,
                          exportFps: 60 as const,
                          exportBitrateMbps: 8,
                          exportBitrateMode: 'variable' as const,
                          exportAudioBitrateKbps: 128 as const,
                        },
                      },
                      {
                        id: 'balanced',
                        label: 'Balanced',
                        apply: {
                          exportQualityPreset: 'balanced' as const,
                          exportHeight: 1080,
                          exportWidth: 1920,
                          exportFps: 60 as const,
                          exportBitrateMbps: 18,
                          exportBitrateMode: 'variable' as const,
                          exportAudioBitrateKbps: 192 as const,
                        },
                      },
                      {
                        id: 'high',
                        label: 'High',
                        apply: {
                          exportQualityPreset: 'high' as const,
                          exportHeight: 1080,
                          exportWidth: 1920,
                          exportFps: 60 as const,
                          exportBitrateMbps: 30,
                          exportBitrateMode: 'variable' as const,
                          exportAudioBitrateKbps: 256 as const,
                        },
                      },
                      {
                        id: 'ultra',
                        label: 'Ultra',
                        apply: {
                          exportQualityPreset: 'ultra' as const,
                          exportHeight: 1440,
                          exportWidth: 2560,
                          exportFps: 120 as const,
                          exportBitrateMbps: 48,
                          exportBitrateMode: 'variable' as const,
                          exportAudioBitrateKbps: 320 as const,
                        },
                      },
                    ] as const
                  ).map((preset) => {
                    const active = (settings.exportQualityPreset ?? 'balanced') === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => onUpdateSettings(preset.apply)}
                        className={`h-8 px-1.5 rounded-md text-[11px] font-medium border transition-colors whitespace-nowrap cursor-pointer ${
                          active
                            ? 'bg-[#26161E] border-[#F4A9C4] text-[#F4A9C4]'
                            : 'bg-[#000000] border-[#241B21] text-[#B6A3AD] hover:text-[#FAF4F7]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="text-[11px] text-[#B6A3AD]">Resolution</span>
                  <select
                    value={settings.exportHeight}
                    onChange={(e) => {
                      const h = Number(e.target.value);
                      onUpdateSettings({
                        exportHeight: h,
                        exportWidth: Math.round((h * 16) / 9),
                        exportQualityPreset: 'custom',
                      });
                    }}
                    className="w-full h-9 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                  >
                    <option value={480}>480p SD</option>
                    <option value={720}>720p HD</option>
                    <option value={1080}>1080p Full HD</option>
                    <option value={1440}>1440p QHD</option>
                    <option value={2160}>2160p 4K UHD</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#B6A3AD]">Frame rate</span>
                  <select
                    value={settings.exportFps}
                    onChange={(e) =>
                      onUpdateSettings({
                        exportFps: Number(e.target.value) as RenderSettings['exportFps'],
                        exportQualityPreset: 'custom',
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                  >
                    <option value={24}>24 FPS</option>
                    <option value={30}>30 FPS</option>
                    <option value={48}>48 FPS</option>
                    <option value={60}>60 FPS</option>
                    <option value={90}>90 FPS</option>
                    <option value={120}>120 FPS</option>
                    <option value={144}>144 FPS</option>
                    <option value={240}>240 FPS</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#B6A3AD]">Aspect ratio</span>
                  <select
                    value={settings.exportAspect}
                    onChange={(e) =>
                      onUpdateSettings({
                        exportAspect: e.target.value as '16:9' | '4:3' | '9:16',
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                  >
                    <option value="16:9">16:9 (YouTube)</option>
                    <option value="4:3">4:3 (Classic)</option>
                    <option value="9:16">9:16 (Shorts)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#B6A3AD]">Format</span>
                  <select
                    value={settings.exportFormat}
                    onChange={(e) =>
                      onUpdateSettings({
                        exportFormat: e.target.value as 'auto' | 'mp4' | 'webm',
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                  >
                    <option value="auto">Auto (MP4 High)</option>
                    <option value="mp4">MP4 (H.264 High)</option>
                    <option value="webm">WebM (VP9)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#B6A3AD]">Bitrate mode</span>
                  <select
                    value={settings.exportBitrateMode ?? 'variable'}
                    onChange={(e) =>
                      onUpdateSettings({
                        exportBitrateMode: e.target.value as 'variable' | 'constant',
                        exportQualityPreset: 'custom',
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                  >
                    <option value="variable">VBR (variable)</option>
                    <option value="constant">CBR (constant)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#B6A3AD]">Audio / Keyframes</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={settings.exportAudioBitrateKbps ?? 192}
                      onChange={(e) =>
                        onUpdateSettings({
                          exportAudioBitrateKbps: Number(e.target.value) as 128 | 192 | 256 | 320,
                          exportQualityPreset: 'custom',
                        })
                      }
                      className="w-full h-9 px-1.5 rounded-md bg-[#000000] border border-[#241B21] text-[11px] font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                    >
                      <option value={128}>128k</option>
                      <option value={192}>192k</option>
                      <option value={256}>256k</option>
                      <option value={320}>320k</option>
                    </select>
                    <select
                      value={settings.exportKeyframeIntervalSec ?? 2}
                      onChange={(e) =>
                        onUpdateSettings({
                          exportKeyframeIntervalSec: Number(e.target.value) as 1 | 2 | 4,
                        })
                      }
                      className="w-full h-9 px-1.5 rounded-md bg-[#000000] border border-[#241B21] text-[11px] font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                    >
                      <option value={1}>KF 1s</option>
                      <option value={2}>KF 2s</option>
                      <option value={4}>KF 4s</option>
                    </select>
                  </div>
                </label>

                <label className="col-span-2 space-y-1">
                  <span className="text-[11px] text-[#B6A3AD]">Encoding speed</span>
                  <select
                    value={settings.exportEncoderSpeed ?? 'fast'}
                    onChange={(e) =>
                      onUpdateSettings({
                        exportEncoderSpeed: e.target.value as 'fast' | 'quality',
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                  >
                    <option value="fast">Fast (VM / HW · no sharpness loss)</option>
                    <option value="quality">Max compression (slower on CPU)</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1.5 pt-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#B6A3AD]">Video bitrate</span>
                  <span className="font-mono tabular-nums text-[#F4A9C4]">
                    {settings.exportBitrateMbps} Mbps
                  </span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={60}
                  step={2}
                  value={settings.exportBitrateMbps}
                  onChange={(e) =>
                    onUpdateSettings({
                      exportBitrateMbps: Number(e.target.value),
                      exportQualityPreset: 'custom',
                    })
                  }
                  className="w-full"
                />
                {props.beatmap && (() => {
                  const speed = calculateBaseTrackRate(activeMods, modCfg);
                  const tl = getRenderTimeline(props.beatmap, settings);
                  const totalSec = tl.totalMs / 1000 / speed;
                  const audioKbps = settings.exportIncludeAudio
                    ? (settings.exportAudioBitrateKbps ?? 192)
                    : 0;
                  const estMb = Math.max(
                    1,
                    ((settings.exportBitrateMbps * 1000 + audioKbps) * totalSec) / 8192,
                  );
                  return (
                    <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#9A8590]">
                      <span>Size estimate</span>
                      <span className={estMb > 49 ? 'text-[#F2D69B]' : 'text-[#B6A3AD]'}>
                        ~{estMb.toFixed(1)} MB
                      </span>
                    </div>
                  );
                })()}
              </label>

              <div className="space-y-2 pt-1">
                <label className="flex items-center justify-between gap-2 text-xs text-[#FAF4F7] cursor-pointer py-1">
                  <span>Include music and hitsounds</span>
                  <input
                    type="checkbox"
                    checked={settings.exportIncludeAudio}
                    onChange={(e) =>
                      onUpdateSettings({ exportIncludeAudio: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#F4A9C4]"
                  />
                </label>

                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#000000] border border-[#241B21] text-[11px]">
                  <span className="text-[#9A8590] truncate">
                    Cover: {settings.includeThumbnail ? resolveThumbnailStyle(settings) : 'off'} · Intro: {settings.includeIntro ? resolveIntroStyle(settings) : 'off'} · Outro: {settings.includeOutro ? resolveOutroStyle(settings) : 'off'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsSubTab('start');
                      props.onOpenTab?.('settings');
                    }}
                    className="shrink-0 font-medium text-[#F4A9C4] hover:underline cursor-pointer"
                  >
                    Configure
                  </button>
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-[#241B21] space-y-3">
              {isExportActive ? (
                <div className="space-y-3 rounded-md bg-[#000000] border border-[#362731] p-3.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#FAF4F7]">
                      {props.renderJob.status === 'preparing'
                        ? 'Preparing...'
                        : props.renderJob.status === 'finalizing'
                          ? 'Saving container...'
                          : 'Rendering'}
                    </span>
                    <span className="font-mono tabular-nums text-[#F4A9C4] font-semibold">
                      {Math.round(props.renderJob.progress * 100)}%
                    </span>
                  </div>

                  <div className="h-2 rounded-sm bg-[#1A1217] overflow-hidden">
                    <div
                      className="h-full bg-[#F4A9C4] transition-transform duration-150 origin-left"
                      style={{ transform: `scaleX(${Math.max(0.01, props.renderJob.progress)})` }}
                    />
                  </div>

                  <div className="text-[11px] font-mono tabular-nums text-[#B6A3AD] space-y-0.5">
                    <div>
                      Frame {props.renderJob.currentFrame} / {props.renderJob.totalFrames}
                    </div>
                    <div>
                      Elapsed {formatTimeMs(props.renderJob.elapsedSec * 1000)} · Remaining ~
                      {formatTimeMs(props.renderJob.etaSec * 1000)}
                    </div>
                    <div className="text-[#9A8590]">{props.renderJob.codecLabel}</div>
                  </div>

                  <button
                    type="button"
                    onClick={props.onCancelExport}
                    className="w-full h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#1A1217] hover:bg-[#2A1A23] border border-[#362731] text-xs font-medium text-[#FAF4F7] cursor-pointer"
                  >
                    <Square className="w-3 h-3 text-[#F28B9E]" />
                    <span>Cancel render</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!props.beatmap}
                  onClick={props.onStartExport}
                  className="w-full h-10 px-4 flex items-center justify-center gap-2 rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-sm font-semibold disabled:opacity-35 transition-colors cursor-pointer"
                >
                  <Film className="w-4 h-4" />
                  <span>Start video render</span>
                </button>
              )}

              {props.renderJob.status === 'cancelled' && (
                <div className="text-xs text-[#B6A3AD] px-3 py-2 rounded-md bg-[#000000] border border-[#241B21]">
                  Render cancelled.
                </div>
              )}

              {props.renderJob.status === 'error' && props.renderJob.error && (
                <div className="flex items-start gap-2 p-3 rounded-md bg-[#2A1118] border border-[#F28B9E]/30 text-xs text-[#F9C7D1]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#F28B9E]" />
                  <span>{props.renderJob.error}</span>
                </div>
              )}

              {props.renderJob.status === 'done' && props.renderJob.outputUrl && (
                <div className="rounded-md bg-[#000000] border border-[#241B21] p-3.5 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-medium text-[#9EE2BD]">
                    <Check className="w-4 h-4" />
                    <span>Video ready to download</span>
                  </div>

                  <video
                    src={props.renderJob.outputUrl}
                    controls
                    className="w-full rounded border border-[#241B21] bg-black"
                  />

                  <div className="text-[11px] font-mono tabular-nums text-[#B6A3AD]">
                    {props.renderJob.codecLabel} · {formatBytes(props.renderJob.outputSizeBytes)} ·{' '}
                    {formatTimeMs(props.renderJob.elapsedSec * 1000)}
                  </div>

                  <a
                    href={props.renderJob.outputUrl}
                    download={props.renderJob.outputFilename || 'osudroid-replay.mp4'}
                    className="w-full h-9 px-4 flex items-center justify-center gap-2 rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-xs font-semibold transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download video</span>
                  </a>
                </div>
              )}
            </div>

            {/* Telegram / Discord Bot Automation Panel */}
            <div className="pt-4 border-t border-[#241B21]">
              <button
                type="button"
                onClick={() => setShowBotPanel((v) => !v)}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#000000] hover:bg-[#140D12] border border-[#241B21] text-xs font-medium text-[#FAF4F7] cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Bot className="w-3.5 h-3.5 text-[#F4A9C4]" />
                  <span>Bot automation (API)</span>
                </span>
                {showBotPanel ? (
                  <ChevronUp className="w-3.5 h-3.5 text-[#9A8590]" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-[#9A8590]" />
                )}
              </button>

              {showBotPanel && (() => {
                const origin = apiOrigin();
                const p = new URLSearchParams();
                if (props.replay?.scoreId) p.set('scoreId', props.replay.scoreId);
                if (props.activeSetId) p.set('setId', String(props.activeSetId));
                if (props.activeBeatmapId) p.set('beatmapId', String(props.activeBeatmapId));
                if (activeMods.length > 0) p.set('mods', activeMods.join(','));
                if (activeMods.includes('CS') && modCfg.customSpeed) {
                  p.set('customSpeed', String(modCfg.customSpeed));
                }
                if (activeMods.includes('MR') && modCfg.mirrorMode) {
                  p.set('mirrorMode', modCfg.mirrorMode);
                }
                if (activeMods.includes('DA')) {
                  if (typeof modCfg.daCS === 'number') p.set('daCS', String(modCfg.daCS));
                  if (typeof modCfg.daAR === 'number') p.set('daAR', String(modCfg.daAR));
                  if (typeof modCfg.daOD === 'number') p.set('daOD', String(modCfg.daOD));
                  if (typeof modCfg.daHP === 'number') p.set('daHP', String(modCfg.daHP));
                }
                if (activeMods.includes('BR')) {
                  if (typeof modCfg.brSpinSpeed === 'number') p.set('brSpinSpeed', String(modCfg.brSpinSpeed));
                  if (modCfg.brDirection) p.set('brDirection', modCfg.brDirection);
                }
                const activeThumbStyle = resolveThumbnailStyle(settings);
                const activeIntroStyle = resolveIntroStyle(settings);
                const activeOutroStyle = resolveOutroStyle(settings);
                if (settings.includeThumbnail) {
                  p.set('thumbnail', '1');
                  if ((settings.thumbnailDurationMs ?? 2000) !== 2000) {
                    p.set('thumbnailMs', String(getThumbnailDurationMs(settings)));
                  }
                }
                if (activeThumbStyle !== 'osu-thumb-reference') p.set('thumbnailStyle', activeThumbStyle);
                if (settings.includeIntro) p.set('intro', '1');
                if (activeIntroStyle !== 'osudroid') p.set('introStyle', activeIntroStyle);
                if (settings.includeOutro) p.set('outro', '1');
                if (activeOutroStyle !== 'osudroid') p.set('outroStyle', activeOutroStyle);
                if (settings.skipIntro === false) p.set('skipIntro', '0');
                if (settings.fadeInOut === false) p.set('fadeInOut', '0');
                if (settings.exportIncludeAudio === false) p.set('includeAudio', '0');
                if (!settings.showSliderEndCircles) p.set('noEndCircles', '1');
                if (!settings.showComboNumbers) p.set('noNumbers', '1');
                const activeHudPreset = resolveHudPreset(settings);
                if (activeHudPreset === 'off') {
                  p.set('hud', '0');
                } else if (activeHudPreset !== 'osudroid') {
                  p.set('hud', activeHudPreset);
                }
                if (settings.autoPlayStyle && settings.autoPlayStyle !== 'spline') {
                  p.set('dance', settings.autoPlayStyle);
                }
                if (settings.autoSliderDance && settings.autoSliderDance !== 'off') {
                  p.set('sliderDance', settings.autoSliderDance);
                }
                if (settings.autoSpinnerMover && settings.autoSpinnerMover !== 'circle') {
                  p.set('spinnerMover', settings.autoSpinnerMover);
                }
                if ((settings.autoSpinnerRadius ?? 100) !== 100) {
                  p.set('spinnerRadius', String(settings.autoSpinnerRadius));
                }
                if (settings.autoBreakStyle && settings.autoBreakStyle !== 'center') {
                  p.set('breakMove', settings.autoBreakStyle);
                }
                if (settings.linearChoppyLongObjects) {
                  p.set('choppyLong', '1');
                }
                if (settings.resolve2BObjects === false) {
                  p.set('solve2b', '0');
                }
                if ((settings.mandalaMirrors ?? 0) > 0) {
                  p.set('mandala', String(settings.mandalaMirrors));
                }
                if (settings.longTrailEnabled) {
                  p.set('longTrail', '1');
                  if ((settings.longTrailLength ?? 2048) !== 2048) {
                    p.set('longTrailLength', String(settings.longTrailLength));
                  }
                  if ((settings.longTrailDensity ?? 1.0) !== 1.0) {
                    p.set('longTrailDensity', String(settings.longTrailDensity));
                  }
                }
                if (settings.shaderEffects) p.set('bloom', '1');
                if (settings.backgroundBlur) p.set('blur', '1');
                if (settings.circleSizeMode === 'standard') p.set('csMode', 'standard');
                if (settings.spinnerStyle === 'classic') p.set('spinner', 'classic');
                if (settings.breakOverlayStyle === 'classic') p.set('break', 'classic');
                if (settings.exportEncoderSpeed === 'quality') p.set('encoder', 'quality');
                if (settings.exportBitrateMode === 'constant') p.set('bitrateMode', 'constant');
                if ((settings.exportKeyframeIntervalSec ?? 2) !== 2) {
                  p.set('keyint', String(settings.exportKeyframeIntervalSec));
                }
                if ((settings.exportAudioBitrateKbps ?? 192) !== 192) {
                  p.set('audioBitrate', String(settings.exportAudioBitrateKbps));
                }
                p.set('playfieldSize', settings.playfieldSize.toFixed(2));
                if (Math.abs((settings.playfieldVerticalPos ?? 0.5) - 0.5) > 0.005) {
                  p.set('verticalPos', (settings.playfieldVerticalPos ?? 0.5).toFixed(2));
                }
                p.set('dim', settings.backgroundDim.toFixed(2));
                p.set('musicVol', settings.musicVolume.toFixed(2));
                p.set('sfxVol', settings.hitsoundVolume.toFixed(2));
                if (Math.abs(settings.playbackRate - 1) > 0.005) {
                  p.set('playbackRate', settings.playbackRate.toFixed(2));
                }
                p.set('fps', String(settings.exportFps));
                p.set('res', String(settings.exportHeight));
                p.set('bitrate', String(settings.exportBitrateMbps));
                p.set('format', settings.exportFormat);
                if (settings.exportAspect !== '16:9') p.set('aspect', settings.exportAspect);
                p.set('autorun', '1');
                p.set('bot', '1');
                const botDeepLink = `${origin}/?${p.toString()}`;

                const renderConfig: Record<string, unknown> = {
                  preset: settings.exportQualityPreset === 'compact' ? 'telegram' : settings.exportQualityPreset ?? 'balanced',
                  mods: activeMods,
                  ...(activeMods.length > 0 ? { modSettings: modCfg } : {}),
                  circleSizeMode: settings.circleSizeMode,
                  spinnerStyle: settings.spinnerStyle,
                  breakOverlayStyle: settings.breakOverlayStyle ?? 'lazer',
                  includeThumbnail: Boolean(settings.includeThumbnail),
                  thumbnailStyle: activeThumbStyle,
                  thumbnailDurationMs: getThumbnailDurationMs({
                    includeThumbnail: true,
                    thumbnailDurationMs: settings.thumbnailDurationMs,
                  }),
                  includeIntro: settings.includeIntro,
                  introStyle: activeIntroStyle,
                  includeOutro: settings.includeOutro,
                  outroStyle: activeOutroStyle,
                  skipIntro: settings.skipIntro !== false,
                  fadeInOut: settings.fadeInOut !== false,
                  showPlayfieldBorder: settings.showPlayfieldBorder,
                  showSliderEndCircles: settings.showSliderEndCircles,
                  showComboNumbers: settings.showComboNumbers,
                  showFollowPoints: settings.showFollowPoints,
                  showHitBursts: settings.showHitBursts,
                  snakingSliders: settings.snakingSliders,
                  showHud: activeHudPreset !== 'off',
                  hudPreset: activeHudPreset,
                  showKeyOverlay: settings.showKeyOverlay,
                  showHitErrorBar: settings.showHitErrorBar,
                  showUrCounter: Boolean(settings.showUrCounter),
                  showPpCounter: Boolean(settings.showPpCounter),
                  showTosuOverlay: Boolean(settings.showTosuOverlay),
                  showHitCounters: Boolean(settings.showHitCounters),
                  showSpeedCounters: Boolean(settings.showSpeedCounters),
                  showColorHitErrorMeter: Boolean(settings.showColorHitErrorMeter),
                  showAimErrorMeter: Boolean(settings.showAimErrorMeter),
                  showLinearProgress: Boolean(settings.showLinearProgress),
                  showLeaderboard: Boolean(settings.showLeaderboard),
                  showStrainOverlay: settings.showStrainOverlay,
                  autoPlayStyle: settings.autoPlayStyle ?? 'spline',
                  autoSliderDance: settings.autoSliderDance ?? 'off',
                  autoSpinnerMover: settings.autoSpinnerMover ?? 'circle',
                  autoSpinnerRadius: settings.autoSpinnerRadius ?? 100,
                  autoBreakStyle: settings.autoBreakStyle ?? 'center',
                  linearChoppyLongObjects: Boolean(settings.linearChoppyLongObjects),
                  resolve2BObjects: settings.resolve2BObjects !== false,
                  mandalaMirrors: settings.mandalaMirrors ?? 0,
                  cursorSize: settings.cursorSize,
                  cursorTrailLength: settings.cursorTrailLength,
                  longTrailEnabled: Boolean(settings.longTrailEnabled),
                  longTrailLength: settings.longTrailLength ?? 2048,
                  longTrailDensity: settings.longTrailDensity ?? 1.0,
                  cursorSquashStretch: settings.cursorSquashStretch !== false,
                  cursorDirectionalBlur: settings.cursorDirectionalBlur !== false,
                  cursorRipple: settings.cursorRipple !== false,
                  automaticCursorSizing: Boolean(settings.automaticCursorSizing),
                  backgroundDim: settings.backgroundDim,
                  backgroundBlur: Boolean(settings.backgroundBlur),
                  parallaxEnabled: settings.parallaxEnabled !== false,
                  parallaxStrength: settings.parallaxStrength ?? 0.35,
                  trianglesEnabled: settings.trianglesEnabled !== false,
                  triangleDensity: settings.triangleDensity ?? 1.0,
                  triangleScale: settings.triangleScale ?? 1.0,
                  triangleSpeed: settings.triangleSpeed ?? 1.0,
                  kiaiFlash: settings.kiaiFlash !== false,
                  kiaiFlashBrightness: settings.kiaiFlashBrightness ?? 0.2,
                  kiaiParticles: settings.kiaiParticles !== false,
                  hitCirclePulse: settings.hitCirclePulse !== false,
                  shaderEffects: Boolean(settings.shaderEffects),
                  bloomIntensity: settings.bloomIntensity ?? 0.08,
                  playfieldSize: settings.playfieldSize,
                  playfieldVerticalPos: settings.playfieldVerticalPos ?? 0.5,
                  musicVolume: settings.musicVolume,
                  hitsoundVolume: settings.hitsoundVolume,
                  playbackRate: settings.playbackRate,
                  exportIncludeAudio: settings.exportIncludeAudio !== false,
                  exportHeight: settings.exportHeight,
                  exportFps: settings.exportFps,
                  exportBitrateMbps: settings.exportBitrateMbps,
                  exportBitrateMode: settings.exportBitrateMode ?? 'variable',
                  exportKeyframeIntervalSec: settings.exportKeyframeIntervalSec ?? 2,
                  exportAudioBitrateKbps: settings.exportAudioBitrateKbps ?? 192,
                  exportFormat: settings.exportFormat,
                  exportAspect: settings.exportAspect,
                  exportEncoderSpeed: settings.exportEncoderSpeed ?? 'fast',
                };

                const preparePayload: Record<string, unknown> = {
                  ...(props.replay?.scoreId ? { scoreId: props.replay.scoreId } : {}),
                  ...(props.activeSetId ? { setId: props.activeSetId } : {}),
                  ...(props.activeBeatmapId ? { beatmapId: props.activeBeatmapId } : {}),
                  renderConfig,
                };
                const jsonSnippet = JSON.stringify(preparePayload, null, 2);

                const downloadConfigJson = () => {
                  const blob = new Blob([jsonSnippet], { type: 'application/json;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = 'osudroid-render-settings.json';
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  URL.revokeObjectURL(url);
                };

                const toPythonLiteral = (val: unknown, indent = 0): string => {
                  const pad = ' '.repeat(indent);
                  const nextPad = ' '.repeat(indent + 4);
                  if (val === null || val === undefined) return 'None';
                  if (typeof val === 'boolean') return val ? 'True' : 'False';
                  if (typeof val === 'number' || typeof val === 'string') return JSON.stringify(val);
                  if (Array.isArray(val)) {
                    if (val.length === 0) return '[]';
                    return `[${val.map((item) => toPythonLiteral(item, indent + 4)).join(', ')}]`;
                  }
                  const entries = Object.entries(val as Record<string, unknown>);
                  if (entries.length === 0) return '{}';
                  return `{\n${entries
                    .map(([k, v]) => `${nextPad}${JSON.stringify(k)}: ${toPythonLiteral(v, indent + 4)},`)
                    .join('\n')}\n${pad}}`;
                };

                const telegramSnippet = `import asyncio, json, os, aiohttp
from playwright.async_api import async_playwright

API = "${origin}"
HEADERS = {"Authorization": f"Bearer {os.environ['BOT_API_TOKEN']}"} if os.getenv("BOT_API_TOKEN") else {}

# Full render settings (can also be loaded from osudroid-render-settings.json)
RENDER_CONFIG = ${toPythonLiteral(renderConfig)}

async def stage_file(s: aiohttp.ClientSession, data: bytes, filename: str) -> str:
    async with s.post(f"{API}/api/bot/upload", data=data, headers={**HEADERS, "X-Filename": filename}) as r:
        r.raise_for_status()
        return (await r.json())["token"]

async def render_osudroid(out_path: str, score_id: str | None = None, replay_bytes: bytes | None = None,
                          replay_name: str = "replay.odr", map_bytes: bytes | None = None,
                          map_name: str = "map.osz", skin_bytes: bytes | None = None,
                          config_override: dict | None = None, on_progress=None):
    async with aiohttp.ClientSession(headers=HEADERS) as s:
        payload = {"renderConfig": {**RENDER_CONFIG, **(config_override or {})}}
        if score_id: payload["scoreId"] = score_id
        if replay_bytes: payload["replayToken"] = await stage_file(s, replay_bytes, replay_name)
        if map_bytes: payload["mapToken"] = await stage_file(s, map_bytes, map_name)
        if skin_bytes: payload["skinToken"] = await stage_file(s, skin_bytes, "skin.osk")

        async with s.post(f"{API}/api/bot/prepare", json=payload) as r:
            prep = await r.json()
        job_id = prep["jobId"]

        async with async_playwright() as pw:
            browser = await pw.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader"])
            page = await browser.new_page(viewport={"width": 1280, "height": 720})
            await page.goto(prep["renderUrl"])
            while True:
                await asyncio.sleep(1.5)
                async with s.get(f"{API}/api/bot/job/{job_id}") as jr:
                    st = await jr.json()
                if on_progress: await on_progress(st)
                if st.get("resultAvailable"): break
                if st.get("status") in ("error", "cancelled"): raise RuntimeError(st.get("error") or st["status"])
            await browser.close()

        async with s.get(f"{API}/api/bot/job/{job_id}/video") as vr:
            with open(out_path, "wb") as f: f.write(await vr.read())
        await s.delete(f"{API}/api/bot/job/{job_id}")`;

                const discordSnippet = `import { chromium } from 'playwright';

const API = '${origin}';
const AUTH = process.env.BOT_API_TOKEN ? { Authorization: \`Bearer \${process.env.BOT_API_TOKEN}\` } : {};

// Full render settings (can also be loaded via JSON.parse(fs.readFileSync('osudroid-render-settings.json', 'utf8')).renderConfig)
export const RENDER_CONFIG = ${JSON.stringify(renderConfig, null, 2)};

export async function stageBotFile(buf, filename) {
  const res = await fetch(\`\${API}/api/bot/upload\`, {
    method: 'POST',
    headers: { ...AUTH, 'X-Filename': filename },
    body: buf,
  });
  if (!res.ok) throw new Error(await res.text());
  return (await res.json()).token;
}

export async function renderForDiscord({ scoreId, replayBuf, replayName, mapBuf, mapName, skinBuf, configOverride, onProgress }) {
  const body = {
    ...(scoreId ? { scoreId } : {}),
    renderConfig: { ...RENDER_CONFIG, ...(configOverride || {}) },
  };
  if (replayBuf) body.replayToken = await stageBotFile(replayBuf, replayName || 'replay.odr');
  if (mapBuf) body.mapToken = await stageBotFile(mapBuf, mapName || 'map.osz');
  if (skinBuf) body.skinToken = await stageBotFile(skinBuf, 'skin.osk');

  const prep = await fetch(\`\${API}/api/bot/prepare\`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json());

  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(prep.renderUrl);

  while (true) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = await fetch(\`\${API}/api/bot/job/\${prep.jobId}\`, { headers: AUTH }).then((r) => r.json());
    if (onProgress) await onProgress(st);
    if (st.resultAvailable) break;
    if (st.status === 'error' || st.status === 'cancelled') throw new Error(st.error || st.status);
  }
  await browser.close();

  const video = Buffer.from(await fetch(\`\${API}/api/bot/job/\${prep.jobId}/video\`, { headers: AUTH }).then((r) => r.arrayBuffer()));
  await fetch(\`\${API}/api/bot/job/\${prep.jobId}\`, { method: 'DELETE', headers: AUTH });
  return video;
}`;

                const restSnippet = `# 1. Check capabilities, mods, HUD presets and limits
GET  ${origin}/api/bot/capabilities

# 2. Unified lookup for map, player and leaderboard (scoreId / player / md5 / beatmapId / q)
GET  ${origin}/api/bot/resolve?player=Alekei&scoreId=123456

# 3. Upload .odr / .edr / .osr / .osz / .osu / .osk (raw binary + X-Filename or JSON base64)
POST ${origin}/api/bot/upload
     Headers: X-Filename: replay.odr  (or Authorization: Bearer $BOT_API_TOKEN)
     -> { "token": "uuid", "kind": "replay|map|skin" }

# 4. Create render job with the full renderConfig (JSON tab / osudroid-render-settings.json)
POST ${origin}/api/bot/prepare
     Body: { "scoreId" | "replayToken", "mapToken", "skinToken", "renderConfig": { ... } }
     -> { "jobId", "statusPath", "videoPath", "renderUrl" }

# 5. Open renderUrl in Playwright, track progress and fetch the finished video
GET    ${origin}/api/bot/job/:jobId        # progress, etaSec, config, resultAvailable
GET    ${origin}/api/bot/job/:jobId/video  # finished MP4 / WebM
DELETE ${origin}/api/bot/job/:jobId        # free memory after download`;

                const activeSnippet =
                  botFramework === 'telegram'
                    ? telegramSnippet
                    : botFramework === 'discord'
                      ? discordSnippet
                      : botFramework === 'rest'
                        ? restSnippet
                        : jsonSnippet;

                return (
                  <div className="mt-2 rounded-md bg-[#000000] border border-[#241B21] p-3 space-y-2.5 text-[11px]">
                    <div className="text-[#B6A3AD] leading-relaxed">
                      Bots can upload <span className="font-mono text-[#F4A9C4]">.odr/.edr/.osr/.osz/.osk</span> via{' '}
                      <span className="font-mono text-[#F4A9C4]">/api/bot/upload</span>, search maps/leaderboards via{' '}
                      <span className="font-mono text-[#F4A9C4]">/api/bot/resolve</span>, track progress and fetch MP4 via the API. Current settings (mods, HUD, effects, sound, export) are included in{' '}
                      <span className="font-mono text-[#F4A9C4]">renderConfig</span> together with ready-made URLs and code for{' '}
                      <span className="font-mono text-[#F4A9C4]">aiogram</span> /{' '}
                      <span className="font-mono text-[#F4A9C4]">discord.js</span>.
                    </div>

                    <button
                      type="button"
                      onClick={() => copyText('url', botDeepLink)}
                      className="w-full h-8 px-2.5 flex items-center justify-between gap-2 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[#FAF4F7] cursor-pointer"
                    >
                      <span className="font-mono truncate text-[#F4A9C4]">{botDeepLink}</span>
                      <span className="shrink-0 flex items-center gap-1 text-[10px] text-[#B6A3AD]">
                        <Copy className="w-3 h-3" />
                        {copiedKey === 'url' ? 'Copied' : 'URL'}
                      </span>
                    </button>

                    <div className="flex items-center justify-between gap-1.5 pt-1 flex-wrap">
                      <div className="flex items-center gap-0.5 bg-[#0A080A] p-0.5 rounded border border-[#241B21]">
                        {(
                          [
                            { id: 'telegram', label: 'aiogram' },
                            { id: 'discord', label: 'discord.js' },
                            { id: 'rest', label: 'REST API' },
                            { id: 'json', label: 'JSON' },
                          ] as const
                        ).map((fw) => (
                          <button
                            key={fw.id}
                            type="button"
                            onClick={() => setBotFramework(fw.id)}
                            className={`px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer ${
                              botFramework === fw.id
                                ? 'bg-[#26161E] text-[#F4A9C4]'
                                : 'text-[#9A8590] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {fw.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={downloadConfigJson}
                          className="px-2 py-0.5 flex items-center gap-1 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[10px] text-[#FAF4F7] cursor-pointer"
                          title="Download osudroid-render-settings.json"
                        >
                          <Download className="w-3 h-3 text-[#F4A9C4]" />
                          <span>JSON</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => copyText('code', activeSnippet)}
                          className="px-2 py-0.5 flex items-center gap-1 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[10px] text-[#FAF4F7] cursor-pointer"
                        >
                          <Copy className="w-3 h-3 text-[#F4A9C4]" />
                          <span>{copiedKey === 'code' ? 'Done' : 'Copy'}</span>
                        </button>
                      </div>
                    </div>

                    <pre className="p-2 rounded bg-[#070507] border border-[#241B21] font-mono text-[10px] text-[#B6A3AD] overflow-x-auto max-h-48 whitespace-pre">
                      {activeSnippet}
                    </pre>
                  </div>
                );
              })()}
            </div>
          </>
        )}
      </div>
    </aside>
  );
});
