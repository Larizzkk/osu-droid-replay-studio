import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload,
  Search,
  Film,
  Play,
  Pause,
  Disc3,
  RefreshCw,
  Square,
  User,
} from 'lucide-react';
import { AudioEngine } from './engine/audioEngine';
import {
  buildBeatmapFromOsz,
  calculateBaseTrackRate,
  calculateEffectiveTrackRate,
  computeDifficulty,
  computeMutedModScale,
  createDemoBeatmap,
  parseOsuBeatmap,
  unpackOsz,
  type UnpackedOsz,
} from './engine/osuParser';
import { OsuReplayRenderer, getRenderTimeline, resolveEffectiveRenderSettings } from './engine/renderer';
import { getHudPresetPatch, isValidHudPreset } from './engine/hudPresets';
import { isValidIntroStyle, isValidOutroStyle } from './engine/introOutroPresets';
import { isValidThumbnailStyle } from './engine/playThumbnailPresets';
import {
  extractReplayMapHints,
  parseOdrReplay,
  parseReplayFile,
} from './engine/replayParser';
import {
  createProceduralSkin,
  deleteStoredSkin,
  downloadOrdrSkin,
  importCustomSkinZip,
  listStoredSkins,
  loadOfficialOsuDroidSkin,
  loadStoredSkin,
} from './engine/skinManager';
import { buildPresetSkin } from './engine/skinPresets';
import { exportReplayVideo } from './engine/videoExporter';
import { downloadOsz, isBackendUp, searchBeatmaps } from './lib/backendless';
import { apiUrl, readJsonResponse } from './lib/http';
import { MIRRORS_UNREACHABLE_MESSAGE } from '../shared/mirrorSearch';
import { ActivityBar } from './components/ActivityBar';
import { LeftPanel, type OsuDroidActivityItem } from './components/LeftPanel';
import { BattlePanel } from './components/BattlePanel';
import { DEFAULT_BATTLE_SETTINGS } from './engine/battleEngine';
import { TimelineBar, formatTimeMs } from './components/TimelineBar';
import type {
  ActiveSidebarTab,
  ActivityTask,
  AutoPlayStyle,
  BattlePlayerEntry,
  BeatmapData,
  BeatmapDiffOption,
  MirrorBeatmapSet,
  ModKey,
  OsuDroidApiProfile,
  OsuDroidApiScore,
  RenderJobState,
  RenderSettings,
  ReplayData,
  ReplayServerSource,
  SkinAssets,
  SkinLibraryItem,
  SkinPresetId,
  StoredSkinMeta,
} from './types/osu';

const VALID_MOD_SET = new Set<ModKey>([
  'AT',
  'HD',
  'HR',
  'DT',
  'NC',
  'EZ',
  'HT',
  'FL',
  'NF',
  'PR',
  'SD',
  'PF',
  'RX',
  'AP',
  'SC',
  'RE',
  'DA',
  'CS',
  'MR',
  'V2',
  'FR',
  'RN',
  'MU',
  'WU',
  'WD',
  'SY',
  'TC',
  'AD',
  'RV6',
  'BR',
]);

const STORAGE_SETTINGS_KEY = 'osudroid_studio_settings_v1';
const STORAGE_SKIN_ID_KEY = 'osudroid_studio_skin_id_v1';
const EMPTY_STRAIN_POINTS: number[] = new Array(100).fill(0.08);

const DEFAULT_SETTINGS: RenderSettings = {
  backgroundDim: 0.72,
  playfieldSize: 0.88,
  playfieldVerticalPos: 0.5,
  showPlayfieldBorder: true,
  circleSizeMode: 'droid',
  spinnerStyle: 'modern',
  showSliderEndCircles: true,
  showComboNumbers: true,
  includeThumbnail: false,
  thumbnailStyle: 'osu-thumb-reference',
  thumbnailDurationMs: 2000,
  includeIntro: false,
  introStyle: 'osudroid',
  includeOutro: false,
  outroStyle: 'osudroid',
  skipIntro: true,
  fadeInOut: true,
  cursorSize: 1.0,
  cursorTrailLength: 22,
  longTrailEnabled: false,
  longTrailLength: 2048,
  longTrailDensity: 1.0,
  showHud: true,
  hudPreset: 'osudroid',
  showKeyOverlay: true,
  showHitErrorBar: true,
  showUrCounter: true,
  showPpCounter: false,
  showTosuOverlay: false,
  showHitCounters: false,
  showSpeedCounters: false,
  showColorHitErrorMeter: false,
  showAimErrorMeter: false,
  showLinearProgress: false,
  showLeaderboard: true,
  showStrainOverlay: false,
  showFollowPoints: true,
  showHitBursts: true,
  snakingSliders: true,
  backgroundBlur: false,
  parallaxEnabled: true,
  parallaxStrength: 0.35,
  trianglesEnabled: true,
  triangleDensity: 1.0,
  triangleScale: 1.0,
  triangleSpeed: 1.0,
  kiaiFlash: true,
  kiaiFlashBrightness: 0.2,
  kiaiParticles: true,
  hitCirclePulse: true,
  shaderEffects: false,
  bloomIntensity: 0.08,
  cursorSquashStretch: true,
  cursorDirectionalBlur: false,
  cursorRipple: false,
  automaticCursorSizing: false,
  autoPlayStyle: 'spline',
  autoSliderDance: 'off',
  autoSpinnerMover: 'circle',
  autoSpinnerRadius: 100,
  autoBreakStyle: 'center',
  linearChoppyLongObjects: false,
  resolve2BObjects: true,
  mandalaMirrors: 0,
  breakOverlayStyle: 'lazer',
  musicVolume: 0.65,
  hitsoundVolume: 0.75,
  playbackRate: 1.0,
  mods: [],
  modSettings: {
    customSpeed: 1.0,
    mirrorMode: 'horizontal',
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
    showFirstApproachCircle: true,
    brSpinSpeed: 0.5,
    brDirection: 'cw',
  },
  useReplay: true,
  exportWidth: 1920,
  exportHeight: 1080,
  exportFps: 60,
  exportBitrateMbps: 18,
  exportBitrateMode: 'variable',
  exportQualityPreset: 'balanced',
  exportKeyframeIntervalSec: 2,
  exportAudioBitrateKbps: 192,
  exportEncoderSpeed: 'fast',
  exportAspect: '16:9',
  exportFormat: 'auto',
  exportIncludeAudio: true,
  battle: DEFAULT_BATTLE_SETTINGS,
};

function loadInitialSettings(): RenderSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<RenderSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      battle: { ...DEFAULT_BATTLE_SETTINGS, ...(parsed.battle ?? {}) },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

function safeDecodeHeaderFilename(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  try {
    return decodeURIComponent(raw) || fallback;
  } catch {
    return raw || fallback;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveSidebarTab>('maps');
  const [settings, setSettings] = useState<RenderSettings>(loadInitialSettings);

  // Beatmap & Replay state (both optional)
  const [beatmap, setBeatmap] = useState<BeatmapData | null>(null);
  const [unpackedOsz, setUnpackedOsz] = useState<UnpackedOsz | null>(null);
  const [availableDiffs, setAvailableDiffs] = useState<BeatmapDiffOption[]>([]);
  const [activeSetId, setActiveSetId] = useState<number | null>(null);
  const [activeBeatmapId, setActiveBeatmapId] = useState<number | null>(null);
  const [replay, setReplay] = useState<ReplayData | null>(null);
  const [battlePlayers, setBattlePlayers] = useState<BattlePlayerEntry[]>([]);
  const battlePlayersRef = useRef<BattlePlayerEntry[]>([]);
  const [playerAvatarUrl, setPlayerAvatarUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    battlePlayersRef.current = battlePlayers;
    rendererRef.current?.setBattlePlayers(battlePlayers, settings.battle, settings);
  }, [battlePlayers, settings, beatmap]);

  // Search & download state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchStatus, setSearchStatus] = useState('ranked');
  const [searchMirror, setSearchMirror] = useState('auto');
  const [searchResults, setSearchResults] = useState<MirrorBeatmapSet[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [downloadingSetId, setDownloadingSetId] = useState<number | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [downloadLabel, setDownloadLabel] = useState('');

  // Replay lookup & osu!droid API v2 explorer state
  const [replayLookupInput, setReplayLookupInput] = useState('');
  const [replayServer, setReplayServer] = useState<ReplayServerSource>('auto');
  const [replayRequestSource, setReplayRequestSource] = useState<string | null>(null);
  const [isFetchingReplay, setIsFetchingReplay] = useState(false);
  const [isLookingUpMap, setIsLookingUpMap] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [apiServerMode, setApiServerMode] = useState<'vanilla' | 'relax'>('vanilla');
  const [apiMode, setApiMode] = useState<'search' | 'leaderboard' | 'activity'>('search');
  const [apiQuery, setApiQuery] = useState('');
  const [apiProfile, setApiProfile] = useState<OsuDroidApiProfile | null>(null);
  const [apiScores, setApiScores] = useState<OsuDroidApiScore[]>([]);
  const [apiActivity, setApiActivity] = useState<OsuDroidActivityItem[]>([]);
  const [isLoadingApi, setIsLoadingApi] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [loadingScoreId, setLoadingScoreId] = useState<string | null>(null);

  // Skins state
  const [activeSkin, setActiveSkin] = useState<SkinAssets>(() => createProceduralSkin());
  const [storedSkins, setStoredSkins] = useState<StoredSkinMeta[]>([]);
  const [isLoadingSkin, setIsLoadingSkin] = useState(false);
  const [downloadingSkinSlug, setDownloadingSkinSlug] = useState<string | null>(null);
  const [skinProgress, setSkinProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [skinMessage, setSkinMessage] = useState<string | null>(null);

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Export state
  const [renderJob, setRenderJob] = useState<RenderJobState>({
    status: 'idle',
    progress: 0,
    currentFrame: 0,
    totalFrames: 0,
    elapsedSec: 0,
    etaSec: 0,
    codecLabel: '',
  });

  // Persistent engine & abort refs
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<AudioEngine | null>(null);
  const rendererRef = useRef<OsuReplayRenderer | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const skinAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const replayAbortRef = useRef<AbortController | null>(null);
  const lookupAbortRef = useRef<AbortController | null>(null);

  const settingsRef = useRef(settings);
  const beatmapRef = useRef(beatmap);
  const replayRef = useRef(replay);
  const playerAvatarUrlRef = useRef(playerAvatarUrl);
  const apiScoresRef = useRef(apiScores);
  const activeSkinRef = useRef(activeSkin);
  const skinLoadPromiseRef = useRef<Promise<SkinAssets> | null>(null);
  const isPlayingRef = useRef(isPlaying);
  const currentTimeRef = useRef(currentTimeMs);
  const botTriggeredDownloadUrlRef = useRef<string | null>(null);
  const botJobRef = useRef<{
    jobId: string;
    workerToken: string;
    uploadResult: boolean;
    lastSentAt: number;
    lastStatus: string;
    uploadedUrl?: string;
    uploadPending?: boolean;
    uploadDone?: boolean;
    uploadError?: string;
  } | null>(null);
  const handleStartExportRef = useRef<(() => Promise<void>) | null>(null);
  const handleCancelExportRef = useRef<(() => void) | null>(null);
  const [botMetaVersion, setBotMetaVersion] = useState(0);
  const [thumbnailAssetVersion, setThumbnailAssetVersion] = useState(0);

  settingsRef.current = settings;
  beatmapRef.current = beatmap;
  replayRef.current = replay;
  playerAvatarUrlRef.current = playerAvatarUrl;
  apiScoresRef.current = apiScores;
  activeSkinRef.current = activeSkin;
  isPlayingRef.current = isPlaying;
  currentTimeRef.current = currentTimeMs;

  useEffect(() => {
    rendererRef.current?.setLeaderboard(apiScores);
    dirtyRef.current = true;
  }, [apiScores]);

  useEffect(() => {
    const effective = resolveEffectiveRenderSettings(settingsRef.current, replay);
    const bm = beatmapRef.current;
    const firstObjMs = bm?.hitObjects[0]?.time ?? 0;
    const lastObjEndMs = bm?.hitObjects[bm.hitObjects.length - 1]?.endTime ?? bm?.metadata.duration ?? 10000;
    const modSpeed =
      effective.mods.includes('WU') || effective.mods.includes('WD')
        ? calculateEffectiveTrackRate(effective.mods, effective.modSettings, currentTimeRef.current, firstObjMs, lastObjEndMs)
        : calculateBaseTrackRate(effective.mods, effective.modSettings);
    audioRef.current?.setPlaybackRate(effective.playbackRate * modSpeed);
    if (!effective.mods.includes('MU')) {
      audioRef.current?.setDynamicModVolume(1, 1);
    }
    rendererRef.current?.recomputeModState(settingsRef.current);
    dirtyRef.current = true;
  }, [replay, settings.useReplay]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // ignore quota errors
    }
  }, [settings]);

  const flashNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => {
      setStatusNotice((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const cancelSkinLoad = useCallback(() => {
    if (skinAbortRef.current) {
      skinAbortRef.current.abort();
      skinAbortRef.current = null;
      setIsLoadingSkin(false);
      setSkinProgress(null);
      setSkinMessage('Asset loading cancelled.');
      flashNotice('Skin loading cancelled');
    }
  }, [flashNotice]);

  const cancelSearch = useCallback(() => {
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
      setIsSearching(false);
      flashNotice('Map search cancelled');
    }
  }, [flashNotice]);

  const cancelDownload = useCallback(() => {
    if (downloadAbortRef.current) {
      downloadAbortRef.current.abort();
      downloadAbortRef.current = null;
      setDownloadingSetId(null);
      setDownloadProgress(null);
      setDownloadLabel('');
      flashNotice('Map download cancelled');
    }
  }, [flashNotice]);

  const cancelReplayFetch = useCallback(() => {
    if (replayAbortRef.current) {
      replayAbortRef.current.abort();
      replayAbortRef.current = null;
      setIsFetchingReplay(false);
      flashNotice('Replay loading cancelled');
    }
  }, [flashNotice]);

  const cancelMapLookup = useCallback(() => {
    if (lookupAbortRef.current) {
      lookupAbortRef.current.abort();
      lookupAbortRef.current = null;
      setIsLookingUpMap(false);
      flashNotice('Auto map lookup cancelled');
    }
  }, [flashNotice]);

  const handleCancelExport = useCallback(() => {
    exportAbortRef.current?.abort();
  }, []);

  // Initialize engine instances once & auto-load official osudroid/osu-droid client assets
  useEffect(() => {
    const audio = new AudioEngine();
    const renderer = new OsuReplayRenderer(activeSkin);
    renderer.onAssetReady = () => {
      dirtyRef.current = true;
      setThumbnailAssetVersion((v) => v + 1);
    };
    audioRef.current = audio;
    rendererRef.current = renderer;

    let cancelled = false;
    void (async () => {
      const savedList = await listStoredSkins();
      if (!cancelled) setStoredSkins(savedList);

      let savedSkinId: string | null = null;
      try {
        savedSkinId = localStorage.getItem(STORAGE_SKIN_ID_KEY);
      } catch {
        savedSkinId = null;
      }

      if (savedSkinId && savedSkinId.startsWith('custom-')) {
        setIsLoadingSkin(true);
        setSkinProgress({ loaded: 0, total: 1 });
        const custom = await loadStoredSkin(savedSkinId, (loaded, total) => {
          if (!cancelled) setSkinProgress({ loaded, total });
        });
        if (!cancelled) {
          setIsLoadingSkin(false);
          setSkinProgress(null);
        }
        if (!cancelled && custom && custom.loadedImageCount > 0) {
          activeSkinRef.current = custom;
          setActiveSkin(custom);
          renderer.setSkin(custom);
          dirtyRef.current = true;
          await audio.loadSkinSounds(custom);
          setSkinMessage(`Skin "${custom.name}" is active.`);
          return;
        }
      }

      if (!cancelled) {
        const controller = new AbortController();
        skinAbortRef.current = controller;
        setIsLoadingSkin(true);
        setSkinProgress({ loaded: 0, total: 1 });
        setSkinMessage('Loading official osudroid/osu-droid assets...');

        const loadPromise = loadOfficialOsuDroidSkin(
          (loaded, total) => {
            if (!cancelled) setSkinProgress({ loaded, total });
          },
          (partial) => {
            if (cancelled) return;
            activeSkinRef.current = partial;
            renderer.setSkin(partial);
            dirtyRef.current = true;
          },
          controller.signal,
        );
        skinLoadPromiseRef.current = loadPromise;
        try {
          const skin = await loadPromise;
          if (cancelled || controller.signal.aborted) return;
          if (skin.loadedImageCount > 0 || skin.loadedSoundCount > 0) {
            activeSkinRef.current = skin;
            setActiveSkin(skin);
            renderer.setSkin(skin);
            dirtyRef.current = true;
            await audio.loadSkinSounds(skin);
            setSkinMessage(
              `Client assets: ${skin.loadedImageCount} textures, ${skin.loadedSoundCount} sounds.`,
            );
          } else {
            setSkinMessage('GitHub is unavailable, using the built-in renderer.');
          }
        } catch (err) {
          if (!cancelled && !isAbortError(err)) {
            setSkinMessage('Failed to load osudroid/osu-droid assets.');
          }
        } finally {
          skinLoadPromiseRef.current = null;
          if (skinAbortRef.current === controller) skinAbortRef.current = null;
          if (!cancelled) {
            setIsLoadingSkin(false);
            setSkinProgress(null);
          }
        }
      }
    })();

    return () => {
      cancelled = true;
      audio.dispose();
      renderer.dispose();
      exportAbortRef.current?.abort();
      skinAbortRef.current?.abort();
      searchAbortRef.current?.abort();
      downloadAbortRef.current?.abort();
      replayAbortRef.current?.abort();
      lookupAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runSearch = useCallback(
    async (override?: { q?: string; status?: string; mirror?: string }) => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      const q = override?.q ?? searchQuery;
      const status = override?.status ?? searchStatus;
      const mirror = override?.mirror ?? searchMirror;

      setIsSearching(true);
      setSearchError(null);
      try {
        const data = await searchBeatmaps({
          q,
          status,
          mirror,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (data.source === null) {
          setSearchError(MIRRORS_UNREACHABLE_MESSAGE);
          setSearchResults([]);
        } else {
          setSearchResults(Array.isArray(data.results) ? data.results : []);
        }
      } catch (err) {
        if (!isAbortError(err)) {
          setSearchError(
            err instanceof Error && err.message ? err.message : 'Beatmap search failed.',
          );
        }
      } finally {
        if (searchAbortRef.current === controller) {
          searchAbortRef.current = null;
          setIsSearching(false);
        }
      }
    },
    [searchQuery, searchStatus, searchMirror],
  );

  useEffect(() => {
    void runSearch({ q: '', status: 'ranked', mirror: 'auto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateSettings = useCallback((patch: Partial<RenderSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      settingsRef.current = next;
      if (patch.musicVolume !== undefined || patch.hitsoundVolume !== undefined) {
        audioRef.current?.setVolumes(next.musicVolume, next.hitsoundVolume);
      }
      const effective = resolveEffectiveRenderSettings(next, replayRef.current);
      if (
        patch.playbackRate !== undefined ||
        patch.mods !== undefined ||
        patch.modSettings !== undefined ||
        patch.useReplay !== undefined
      ) {
        const bm = beatmapRef.current;
        const firstObjMs = bm?.hitObjects[0]?.time ?? 0;
        const lastObjEndMs = bm?.hitObjects[bm.hitObjects.length - 1]?.endTime ?? bm?.metadata.duration ?? 10000;
        const modSpeed =
          effective.mods.includes('WU') || effective.mods.includes('WD')
            ? calculateEffectiveTrackRate(effective.mods, effective.modSettings, currentTimeRef.current, firstObjMs, lastObjEndMs)
            : calculateBaseTrackRate(effective.mods, effective.modSettings);
        audioRef.current?.setPlaybackRate(effective.playbackRate * modSpeed);
      }
      if ((patch.mods !== undefined || patch.useReplay !== undefined) && !effective.mods.includes('MU')) {
        audioRef.current?.setDynamicModVolume(1, 1);
      }
      if (
        (patch.skipIntro !== undefined ||
          patch.includeThumbnail !== undefined ||
          patch.thumbnailStyle !== undefined ||
          patch.thumbnailDurationMs !== undefined ||
          patch.includeIntro !== undefined ||
          patch.includeOutro !== undefined ||
          patch.introStyle !== undefined ||
          patch.outroStyle !== undefined) &&
        beatmapRef.current
      ) {
        const oldTl = getRenderTimeline(beatmapRef.current, prev);
        const tl = getRenderTimeline(beatmapRef.current, next);
        const cur = currentTimeRef.current;
        if (
          (patch.includeThumbnail === true || patch.includeIntro === true) &&
          !isPlayingRef.current &&
          (Math.abs(cur - oldTl.minTimeMs) < 120 || Math.abs(cur - oldTl.gameplayStartMs) < 120)
        ) {
          currentTimeRef.current = tl.minTimeMs;
          setCurrentTimeMs(tl.minTimeMs);
        } else if (cur < tl.minTimeMs || cur > tl.maxTimeMs) {
          const clamped = Math.max(tl.minTimeMs, Math.min(tl.maxTimeMs, cur));
          currentTimeRef.current = clamped;
          audioRef.current?.seek(clamped);
          setCurrentTimeMs(clamped);
        }
      }
      if (
        patch.mods !== undefined ||
        patch.modSettings !== undefined ||
        patch.useReplay !== undefined ||
        patch.circleSizeMode !== undefined
      ) {
        rendererRef.current?.recomputeModState(next);
      }
      return next;
    });
  }, []);

  const activateBeatmap = useCallback(async (map: BeatmapData, autoStart = false) => {
    if (audioRef.current) audioRef.current.pause();
    setIsPlaying(false);
    setBeatmap(map);
    beatmapRef.current = map;
    if (map.metadata.beatmapSetId) setActiveSetId(map.metadata.beatmapSetId);
    if (map.metadata.beatmapId) setActiveBeatmapId(map.metadata.beatmapId);

    const tl = getRenderTimeline(map, settingsRef.current);
    const initialTime = tl.minTimeMs;
    setCurrentTimeMs(initialTime);
    currentTimeRef.current = initialTime;

    rendererRef.current?.setBeatmap(map, settingsRef.current);
    if (audioRef.current) {
      await audioRef.current.loadBeatmapAudio(map);
      const musicDur = audioRef.current.getMusicDurationMs();
      if (musicDur > map.metadata.duration) {
        map.metadata.duration = musicDur;
      }
      const effective = resolveEffectiveRenderSettings(settingsRef.current, replayRef.current);
      const firstObjMs = map.hitObjects[0]?.time ?? 0;
      const lastObjEndMs = map.hitObjects[map.hitObjects.length - 1]?.endTime ?? map.metadata.duration ?? 10000;
      const modSpeed =
        effective.mods.includes('WU') || effective.mods.includes('WD')
          ? calculateEffectiveTrackRate(effective.mods, effective.modSettings, initialTime, firstObjMs, lastObjEndMs)
          : calculateBaseTrackRate(effective.mods, effective.modSettings);
      audioRef.current.setVolumes(effective.musicVolume, effective.hitsoundVolume);
      audioRef.current.setDynamicModVolume(1, 1);
      audioRef.current.setPlaybackRate(effective.playbackRate * modSpeed);
    }

    if (autoStart) {
      const fadeSec = settingsRef.current.fadeInOut !== false ? 0.45 : 0;
      audioRef.current?.play(initialTime, tl.gameplayStartMs, fadeSec);
      setIsPlaying(true);
    }
  }, []);

  const applySkin = useCallback(async (skin: SkinAssets) => {
    activeSkinRef.current = skin;
    setActiveSkin(skin);
    rendererRef.current?.setSkin(skin);
    dirtyRef.current = true;
    try {
      localStorage.setItem(STORAGE_SKIN_ID_KEY, skin.id);
    } catch {
      // ignore storage errors
    }
    if (audioRef.current) {
      await audioRef.current.loadSkinSounds(skin);
    }
  }, []);

  const downloadBeatmapSet = useCallback(
    async (
      set: MirrorBeatmapSet,
      preferDiffId?: number,
      matchMd5?: string,
      matchVersion?: string,
      matchedByLabel?: string,
    ) => {
      downloadAbortRef.current?.abort();
      const controller = new AbortController();
      downloadAbortRef.current = controller;

      setDownloadingSetId(set.id);
      setDownloadProgress(null);
      setDownloadLabel(`Download: ${set.title}`);
      setSearchError(null);
      try {
        const bytes = await downloadOsz(set.id, controller.signal, (loaded, total) => {
          if (controller.signal.aborted) return;
          const mbLoaded = (loaded / (1024 * 1024)).toFixed(1);
          if (total) {
            setDownloadProgress(loaded / total);
            setDownloadLabel(`${set.title} (${mbLoaded} / ${(total / (1024 * 1024)).toFixed(1)} MB)`);
          } else {
            setDownloadProgress(null);
            setDownloadLabel(`${set.title} (${mbLoaded} MB)`);
          }
        });
        if (controller.signal.aborted) return;
        setDownloadLabel('Unpacking .osz archive...');
        const osz = unpackOsz(bytes);
        if (osz.diffs.length === 0) {
          throw new Error('No .osu files found in the archive.');
        }
        setUnpackedOsz(osz);
        setAvailableDiffs(osz.diffs);

        const targetMd5 = (matchMd5 || replayRef.current?.beatmapMd5 || '').toLowerCase();
        const targetVer = (
          matchVersion ||
          (replayRef.current ? extractReplayMapHints(replayRef.current).version : '') ||
          ''
        ).toLowerCase();

        let targetDiff = osz.diffs[osz.diffs.length - 1];
        if (targetMd5) {
          const found = osz.diffs.find((d) => d.md5.toLowerCase() === targetMd5);
          if (found) targetDiff = found;
        }
        if (targetDiff.md5.toLowerCase() !== targetMd5 && preferDiffId) {
          const diffObj = set.beatmaps.find((b) => b.id === preferDiffId);
          if (diffObj?.checksum) {
            const found = osz.diffs.find((d) => d.md5.toLowerCase() === diffObj.checksum!.toLowerCase());
            if (found) targetDiff = found;
          } else if (diffObj) {
            const found = osz.diffs.find((d) => d.version.toLowerCase() === diffObj.version.toLowerCase());
            if (found) targetDiff = found;
          }
        }
        if (targetDiff.md5.toLowerCase() !== targetMd5 && targetVer) {
          const foundExact = osz.diffs.find((d) => d.version.toLowerCase() === targetVer);
          const foundPartial = !foundExact
            ? osz.diffs.find((d) => d.version.toLowerCase().includes(targetVer))
            : undefined;
          if (foundExact) targetDiff = foundExact;
          else if (foundPartial) targetDiff = foundPartial;
        }

        const built = buildBeatmapFromOsz(osz, targetDiff);
        setActiveSetId(set.id);
        setActiveBeatmapId(preferDiffId ?? set.beatmaps[0]?.id ?? null);
        await activateBeatmap(built, false);
        const suffix = matchedByLabel ? ` (${matchedByLabel})` : '';
        flashNotice(`Map loaded${suffix}: ${built.metadata.title} [${built.metadata.version}]`);
      } catch (err) {
        if (!isAbortError(err)) {
          setSearchError(err instanceof Error ? err.message : 'Failed to download the .osz archive.');
        }
      } finally {
        if (downloadAbortRef.current === controller) {
          downloadAbortRef.current = null;
          setDownloadingSetId(null);
          setDownloadProgress(null);
          setDownloadLabel('');
        }
      }
    },
    [activateBeatmap, flashNotice],
  );

  const autoFindMapForReplay = useCallback(
    async (parsed: ReplayData, externalBeatmapId?: number, force = false) => {
      if (
        !force &&
        beatmapRef.current &&
        parsed.beatmapMd5 &&
        beatmapRef.current.metadata.md5.toLowerCase() === parsed.beatmapMd5.toLowerCase()
      ) {
        flashNotice('Beatmap already matches the replay by MD5');
        return;
      }

      const hints = extractReplayMapHints(parsed);
      if (!hints.md5 && !externalBeatmapId && !hints.setId && !hints.query) {
        setReplayError('Replay has no MD5 or beatmap name. Pick a .osz / .osu manually.');
        return;
      }

      lookupAbortRef.current?.abort();
      const controller = new AbortController();
      lookupAbortRef.current = controller;

      setReplayError(null);
      setIsLookingUpMap(true);
      try {
        const params = new URLSearchParams();
        if (hints.md5) params.set('md5', hints.md5);
        if (externalBeatmapId) params.set('beatmapId', String(externalBeatmapId));
        if (hints.setId) params.set('setId', String(hints.setId));
        if (hints.query) params.set('query', hints.query);
        if (hints.version) params.set('version', hints.version);
        if (hints.creator) params.set('creator', hints.creator);

        const res = await fetch(apiUrl(`/api/maps/lookup?${params.toString()}`), {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          setReplayError(
            errData.error || 'Could not find the beatmap automatically. Find it in the Maps tab or load a .osz.',
          );
          if (hints.query) setSearchQuery(hints.query);
          return;
        }
        const data = (await res.json()) as {
          beatmapset?: MirrorBeatmapSet;
          beatmapId?: number;
          matchedBy?: 'md5' | 'beatmapId' | 'setId' | 'search';
        };
        if (data.beatmapset && !controller.signal.aborted) {
          const label =
            data.matchedBy === 'md5'
              ? 'exact MD5 match'
              : data.matchedBy === 'beatmapId'
                ? 'by Beatmap ID'
                : data.matchedBy === 'setId'
                  ? 'by Set ID'
                  : 'by name';
          await downloadBeatmapSet(data.beatmapset, data.beatmapId, hints.md5, hints.version, label);
        }
      } catch (err) {
        if (!isAbortError(err)) {
          setReplayError('Network error while looking up the map for the replay.');
        }
      } finally {
        if (lookupAbortRef.current === controller) {
          lookupAbortRef.current = null;
          setIsLookingUpMap(false);
        }
      }
    },
    [downloadBeatmapSet, flashNotice],
  );

  const selectDiff = useCallback(
    async (diff: BeatmapDiffOption) => {
      if (unpackedOsz) {
        const built = buildBeatmapFromOsz(unpackedOsz, diff);
        await activateBeatmap(built, false);
      } else {
        await activateBeatmap(parseOsuBeatmap(diff.rawText), false);
      }
    },
    [unpackedOsz, activateBeatmap],
  );

  const handleUploadBeatmapFile = useCallback(
    async (file: File) => {
      setSearchError(null);
      const lower = file.name.toLowerCase();
      try {
        if (lower.endsWith('.osz') || lower.endsWith('.zip')) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const osz = unpackOsz(bytes);
          if (osz.diffs.length === 0) throw new Error('No .osu files in the archive.');
          setUnpackedOsz(osz);
          setAvailableDiffs(osz.diffs);

          let chosen = osz.diffs[osz.diffs.length - 1];
          if (replayRef.current) {
            const hints = extractReplayMapHints(replayRef.current);
            const byMd5 = hints.md5
              ? osz.diffs.find((d) => d.md5.toLowerCase() === hints.md5)
              : undefined;
            const byVer =
              !byMd5 && hints.version
                ? osz.diffs.find((d) => d.version.toLowerCase() === hints.version!.toLowerCase())
                : undefined;
            if (byMd5) chosen = byMd5;
            else if (byVer) chosen = byVer;
          }

          const built = buildBeatmapFromOsz(osz, chosen);
          await activateBeatmap(built, false);
          flashNotice(`Imported map: ${built.metadata.title} [${built.metadata.version}]`);
        } else if (lower.endsWith('.osu')) {
          const text = await file.text();
          setUnpackedOsz(null);
          setAvailableDiffs([]);
          const map = parseOsuBeatmap(text);
          await activateBeatmap(map, false);
          flashNotice(`Opened file: ${map.metadata.title} [${map.metadata.version}]`);
        }
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : 'Failed to parse the beatmap file.');
      }
    },
    [activateBeatmap, flashNotice],
  );

  const handleLoadDemoBeatmap = useCallback(async () => {
    setUnpackedOsz(null);
    setAvailableDiffs([]);
    const demo = createDemoBeatmap();
    await activateBeatmap(demo, true);
    flashNotice('Demo pattern started');
  }, [activateBeatmap, flashNotice]);

  const loadReplayByScoreInput = useCallback(
    async (
      scoreInput: string,
      apiHint?: {
        beatmapId?: number;
        avatarUrl?: string;
        hash?: string;
        username?: string;
        mods?: string;
        score?: number;
        combo?: number;
        accuracy?: number;
        server?: 'osudroid' | 'odrx';
      },
    ): Promise<boolean> => {
      const trimmed = scoreInput.trim();
      if (!trimmed) return false;
      replayAbortRef.current?.abort();
      const controller = new AbortController();
      replayAbortRef.current = controller;

      setIsFetchingReplay(true);
      setReplayError(null);
      try {
        if (!(await isBackendUp(controller.signal))) {
          throw new Error('Replay fetching needs the app server, so it is unavailable on the static site.');
        }
        const srv = apiHint?.server ?? replayServer;
        const looksOdrx = srv === 'odrx' || /v4rx\.me|^odrx[:#]/i.test(trimmed);
        setReplayRequestSource(
          looksOdrx
            ? 'Replay request from osu!droid Replay Studio to v4rx.me (ODRX)'
            : 'Replay request from osu!droid Replay Studio to osudroid.moe / v4rx.me',
        );
        const qs = new URLSearchParams({ input: trimmed });
        if (srv && srv !== 'auto') qs.set('server', srv);
        const res = await fetch(apiUrl(`/api/replays/fetch?${qs.toString()}`), {
          signal: controller.signal,
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || 'Failed to load the replay.');
        }
        const scoreServerHeader = res.headers.get('X-Score-Server');
        const resolvedServer = res.headers.get('X-Replay-Server') === 'odrx' ? 'ODRX' : 'osu!droid';
        const upstreamHost = res.headers.get('X-Upstream-Host') || (resolvedServer === 'ODRX' ? 'v4rx.me' : 'osudroid.moe');
        setReplayRequestSource(`Loaded by osu!droid Replay Studio from ${upstreamHost} (${resolvedServer})`);
        const resolvedScoreId = res.headers.get('X-Score-Id') || trimmed;
        const metaRaw = res.headers.get('X-Score-Meta');
        let extMeta:
          | {
              id?: string;
              uid?: number;
              username?: string;
              hash?: string;
              beatmapId?: number;
              score?: number;
              combo?: number;
              accuracy?: number;
              mods?: string;
            }
          | undefined;
        if (metaRaw) {
          try {
            extMeta = JSON.parse(atob(metaRaw)) as typeof extMeta;
          } catch {
            extMeta = undefined;
          }
        }
        const mergedMeta = {
          id: extMeta?.id ?? resolvedScoreId,
          username: extMeta?.username ?? apiHint?.username,
          hash: extMeta?.hash ?? apiHint?.hash,
          beatmapId: extMeta?.beatmapId ?? apiHint?.beatmapId,
          score: extMeta?.score ?? apiHint?.score,
          combo: extMeta?.combo ?? apiHint?.combo,
          accuracy: extMeta?.accuracy ?? apiHint?.accuracy,
          mods: extMeta?.mods ?? apiHint?.mods,
        };
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (controller.signal.aborted) return false;
        const parsed = parseOdrReplay(bytes, `${resolvedServer} #${mergedMeta.id}`, mergedMeta);
        if (scoreServerHeader === 'relax' || scoreServerHeader === 'vanilla') {
          parsed.scoreServer = scoreServerHeader;
        }
        setReplay(parsed);
        replayRef.current = parsed;

        const avatar =
          apiHint?.avatarUrl ??
          (extMeta?.uid
            ? apiUrl(
                resolvedServer === 'ODRX'
                  ? `/api/odrx/avatar/${extMeta.uid}`
                  : `/api/osudroid/avatar/${extMeta.uid}`,
              )
            : apiUrl(resolvedServer === 'ODRX' ? '/api/odrx/avatar/0' : '/api/osudroid/avatar/0'));
        setPlayerAvatarUrl(avatar);
        playerAvatarUrlRef.current = avatar;
        rendererRef.current?.setPlayerAvatarUrl(avatar);

        const nextMods = parsed.mods.length > 0 ? parsed.mods : settingsRef.current.mods;
        const nextModSettings = parsed.modSettings
          ? { ...(DEFAULT_SETTINGS.modSettings ?? {}), ...parsed.modSettings }
          : settingsRef.current.modSettings;
        rendererRef.current?.setReplay(parsed, {
          ...settingsRef.current,
          useReplay: true,
          mods: nextMods,
          modSettings: nextModSettings,
        });
        updateSettings({
          useReplay: true,
          ...(parsed.mods.length > 0 ? { mods: parsed.mods } : {}),
          ...(parsed.modSettings ? { modSettings: nextModSettings } : {}),
        });
        flashNotice(`Loaded replay from ${upstreamHost} (${resolvedServer}): ${parsed.playerName}`);
        await autoFindMapForReplay(parsed, mergedMeta.beatmapId);
        return true;
      } catch (err) {
        if (!isAbortError(err)) {
          setReplayError(err instanceof Error ? err.message : 'Replay loading failed.');
          setReplayRequestSource(null);
        }
        return false;
      } finally {
        if (replayAbortRef.current === controller) {
          replayAbortRef.current = null;
          setIsFetchingReplay(false);
        }
      }
    },
    [replayServer, updateSettings, autoFindMapForReplay, flashNotice],
  );

  const handleFetchReplayByInput = useCallback(async () => {
    await loadReplayByScoreInput(replayLookupInput);
  }, [replayLookupInput, loadReplayByScoreInput]);

  const handleSearchApiPlayer = useCallback(
    async (overrideUidOrName?: string, overrideMode?: 'vanilla' | 'relax') => {
      const q = (overrideUidOrName ?? apiQuery).trim();
      if (!q) return;
      if (overrideUidOrName !== undefined) setApiQuery(q);
      const effectiveMode = overrideMode ?? apiServerMode;
      setIsLoadingApi(true);
      setApiError(null);
      try {
        if (!(await isBackendUp())) {
          throw new Error('The osu!droid API needs the app server, so it is unavailable on the static site.');
        }
        const isUid = /^\d{1,12}$/.test(q);
        const paramKey = isUid ? 'uid' : 'username';
        const qs = new URLSearchParams({ [paramKey]: q }).toString();

        const isOdrx = effectiveMode === 'relax';
        if (isOdrx) {
          setReplayRequestSource('Player search from osu!droid Replay Studio to v4rx.me (Relax / ODRX)');
          const profRes = await fetch(apiUrl(`/api/odrx/profile?${qs}`)).catch(() => null);
          if (!profRes || !profRes.ok) {
            const errMsg =
              profRes ? ((await profRes.json().catch(() => ({}))) as { error?: string }).error : undefined;
            throw new Error(errMsg || 'ODRX (Relax) player not found.');
          }
          const pData = (await profRes.json()) as {
            profile?: OsuDroidApiProfile;
            scores?: OsuDroidApiScore[];
          };
          const mergedMap = new Map<string, OsuDroidApiScore>();
          for (const item of pData.scores ?? []) mergedMap.set(item.scoreId, item);
          if (pData.profile) {
            for (const item of pData.profile.topPlays) {
              if (!mergedMap.has(item.scoreId)) mergedMap.set(item.scoreId, item);
            }
          }
          setApiProfile(pData.profile ?? null);
          setApiScores(Array.from(mergedMap.values()));
          setReplayRequestSource('Relax profile loaded from v4rx.me');
          return;
        }

        const [profRes, scoresRes] = await Promise.all([
          fetch(apiUrl(`/api/osudroid/profile?${qs}`)).catch(() => null),
          fetch(apiUrl(`/api/osudroid/scores?${qs}&order=date`)).catch(() => null),
        ]);

        let nextProfile: OsuDroidApiProfile | null = null;
        if (profRes && profRes.ok) {
          const pData = (await profRes.json()) as { profile?: OsuDroidApiProfile };
          if (pData.profile) nextProfile = pData.profile;
        }

        const mergedMap = new Map<string, OsuDroidApiScore>();
        if (scoresRes && scoresRes.ok) {
          const sData = (await scoresRes.json()) as { scores?: OsuDroidApiScore[] };
          for (const item of sData.scores ?? []) {
            mergedMap.set(item.scoreId, item);
          }
        }
        if (nextProfile) {
          for (const item of nextProfile.topPlays) {
            if (!mergedMap.has(item.scoreId)) mergedMap.set(item.scoreId, item);
          }
        }

        if (mergedMap.size === 0 && !nextProfile) {
          const errMsg =
            (scoresRes && !scoresRes.ok
              ? ((await scoresRes.json().catch(() => ({}))) as { error?: string }).error
              : undefined) ||
            (profRes && !profRes.ok
              ? ((await profRes.json().catch(() => ({}))) as { error?: string }).error
              : undefined) ||
            'Player or scores not found.';
          throw new Error(errMsg);
        }

        setApiProfile(nextProfile);
        setApiScores(Array.from(mergedMap.values()));
      } catch (err) {
        setApiError(err instanceof Error ? err.message : 'osu!droid API v2 error.');
      } finally {
        setIsLoadingApi(false);
      }
    },
    [apiQuery, apiServerMode],
  );

  const handleLoadApiLeaderboard = useCallback(
    async (overrideMode?: 'vanilla' | 'relax') => {
      const hash = beatmapRef.current?.metadata.md5?.trim().toLowerCase();
      if (!hash || !/^[a-f0-9]{32}$/.test(hash)) {
        setApiError('The current map has no valid MD5 hash for the leaderboard.');
        return;
      }
      const effectiveMode = overrideMode ?? apiServerMode;
      setIsLoadingApi(true);
      setApiError(null);
      try {
        if (!(await isBackendUp())) {
          throw new Error('The osu!droid API needs the app server, so it is unavailable on the static site.');
        }
        if (effectiveMode === 'relax') {
          setReplayRequestSource('Leaderboard request from osu!droid Replay Studio to v4rx.me (Relax)');
        }
        const endpoint =
          effectiveMode === 'relax'
            ? apiUrl(`/api/odrx/leaderboard?md5=${encodeURIComponent(hash)}`)
            : apiUrl(`/api/osudroid/leaderboard?hash=${encodeURIComponent(hash)}&type=score`);
        const res = await fetch(endpoint);
        const data = await readJsonResponse<{ scores?: OsuDroidApiScore[]; error?: string }>(
          res,
          'The osu!droid leaderboard',
        );
        if (!res.ok) throw new Error(data.error || 'Failed to load the leaderboard.');
        setApiScores(Array.isArray(data.scores) ? data.scores : []);
        if (effectiveMode === 'relax') {
          setReplayRequestSource('Relax leaderboard loaded from v4rx.me');
        }
      } catch (err) {
        setApiError(err instanceof Error ? err.message : 'Leaderboard loading failed.');
      } finally {
        setIsLoadingApi(false);
      }
    },
    [apiServerMode],
  );

  const handleLoadApiActivity = useCallback(
    async (overrideMode?: 'vanilla' | 'relax') => {
      const effectiveMode = overrideMode ?? apiServerMode;
      setIsLoadingApi(true);
      setApiError(null);
      try {
        if (!(await isBackendUp())) {
          throw new Error('The osu!droid API needs the app server, so it is unavailable on the static site.');
        }
        if (effectiveMode === 'relax') {
          setReplayRequestSource('Top players request from osu!droid Replay Studio to v4rx.me (Relax)');
          const res = await fetch(apiUrl('/api/odrx/top-players'));
          const data = await readJsonResponse<{
            players?: Array<{ id?: number; uid?: number; username?: string; pp?: number }>;
            error?: string;
          }>(res, 'The ODRX top players');
          if (!res.ok) throw new Error(data.error || 'Failed to load the ODRX top players.');
          const players = Array.isArray(data.players) ? data.players : [];
          setApiActivity(
            players.slice(0, 30).map((pl, idx) => ({
              uid: pl.uid ?? pl.id ?? 0,
              username: pl.username ?? `Player #${pl.uid ?? pl.id ?? idx + 1}`,
              filename: `${Math.round(pl.pp ?? 0)}pp - Relax (ODRX)`,
              mark: 'SS',
              mapRank: idx + 1,
              avatarUrl: apiUrl(
                (pl.uid ?? pl.id ?? 0) > 0
                  ? `/api/odrx/avatar/${pl.uid ?? pl.id}`
                  : '/api/odrx/avatar/0',
              ),
            })),
          );
          setReplayRequestSource('Relax top players loaded from v4rx.me');
          return;
        }
        const res = await fetch(apiUrl('/api/osudroid/activity'));
        const data = await readJsonResponse<{ items?: OsuDroidActivityItem[]; error?: string }>(
          res,
          'The osu!droid activity feed',
        );
        if (!res.ok) throw new Error(data.error || 'Failed to load the activity feed.');
        setApiActivity(Array.isArray(data.items) ? data.items : []);
      } catch (err) {
        setApiError(err instanceof Error ? err.message : 'Activity loading failed.');
      } finally {
        setIsLoadingApi(false);
      }
    },
    [apiServerMode],
  );

  const handleApiServerModeChange = useCallback(
    (nextMode: 'vanilla' | 'relax') => {
      setApiServerMode(nextMode);
      setApiError(null);
      setApiProfile(null);
      setApiScores([]);
      setApiActivity([]);
      if (apiMode === 'leaderboard' && beatmapRef.current) {
        void handleLoadApiLeaderboard(nextMode);
      } else if (apiMode === 'activity') {
        void handleLoadApiActivity(nextMode);
      } else if (apiMode === 'search' && apiQuery.trim()) {
        void handleSearchApiPlayer(apiQuery.trim(), nextMode);
      }
    },
    [apiMode, apiQuery, handleLoadApiLeaderboard, handleLoadApiActivity, handleSearchApiPlayer],
  );

  const handleReplayServerChange = useCallback(
    (srv: ReplayServerSource) => {
      setReplayServer(srv);
      if (srv === 'odrx') setApiServerMode('relax');
      else if (srv === 'osudroid') setApiServerMode('vanilla');
    },
    [],
  );

  const handleApiModeChange = useCallback(
    (mode: 'search' | 'leaderboard' | 'activity') => {
      setApiMode(mode);
      setApiError(null);
      if (mode === 'leaderboard' && beatmapRef.current) {
        void handleLoadApiLeaderboard();
      } else if (mode === 'activity' && apiActivity.length === 0) {
        void handleLoadApiActivity();
      }
    },
    [handleLoadApiLeaderboard, handleLoadApiActivity, apiActivity.length],
  );

  const handleSelectApiScore = useCallback(
    async (sc: OsuDroidApiScore) => {
      setLoadingScoreId(sc.scoreId);
      setReplayLookupInput(sc.scoreId);
      try {
        await loadReplayByScoreInput(sc.scoreId, {
          beatmapId: sc.beatmapId,
          avatarUrl: sc.avatarUrl,
          hash: sc.hash,
          username: sc.username,
          mods: sc.mods,
          score: sc.score,
          combo: sc.combo,
          accuracy: sc.accuracy,
          server: sc.server ?? (apiServerMode === 'relax' ? 'odrx' : 'osudroid'),
        });
      } finally {
        setLoadingScoreId(null);
      }
    },
    [loadReplayByScoreInput, apiServerMode],
  );

  const handleUploadReplayFile = useCallback(
    async (file: File) => {
      setReplayError(null);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const parsed = parseReplayFile(bytes, file.name);
        setReplay(parsed);
        replayRef.current = parsed;
        setPlayerAvatarUrl(undefined);
        playerAvatarUrlRef.current = undefined;
        rendererRef.current?.setPlayerAvatarUrl(undefined);
        const nextMods = parsed.mods.length > 0 ? parsed.mods : settingsRef.current.mods;
        const nextModSettings = parsed.modSettings
          ? { ...(DEFAULT_SETTINGS.modSettings ?? {}), ...parsed.modSettings }
          : settingsRef.current.modSettings;
        rendererRef.current?.setReplay(parsed, {
          ...settingsRef.current,
          useReplay: true,
          mods: nextMods,
          modSettings: nextModSettings,
        });
        updateSettings({
          useReplay: true,
          mods: nextMods,
          ...(parsed.modSettings ? { modSettings: nextModSettings } : {}),
        });
        flashNotice(`Replay: ${parsed.playerName}`);
        await autoFindMapForReplay(parsed);
      } catch (err) {
        setReplayError(err instanceof Error ? err.message : 'Failed to read the replay file.');
      }
    },
    [updateSettings, autoFindMapForReplay, flashNotice],
  );

  const handleClearReplay = useCallback(() => {
    setReplay(null);
    replayRef.current = null;
    setPlayerAvatarUrl(undefined);
    playerAvatarUrlRef.current = undefined;
    rendererRef.current?.setPlayerAvatarUrl(undefined);
    rendererRef.current?.setReplay(null, settingsRef.current);
    updateSettings({ useReplay: false });
  }, [updateSettings]);

  const handleLoadOfficialSkin = useCallback(async () => {
    skinAbortRef.current?.abort();
    const controller = new AbortController();
    skinAbortRef.current = controller;

    setIsLoadingSkin(true);
    setSkinMessage('Loading official osudroid/osu-droid assets...');
    setSkinProgress({ loaded: 0, total: 1 });
    const loadPromise = loadOfficialOsuDroidSkin(
      (loaded, total) => {
        setSkinProgress({ loaded, total });
      },
      (partial) => {
        if (controller.signal.aborted) return;
        activeSkinRef.current = partial;
        rendererRef.current?.setSkin(partial);
        dirtyRef.current = true;
      },
      controller.signal,
    );
    skinLoadPromiseRef.current = loadPromise;
    try {
      const skin = await loadPromise;
      if (controller.signal.aborted) return;
      await applySkin(skin);
      setSkinMessage(
        skin.loadedImageCount > 0 || skin.loadedSoundCount > 0
          ? `Loaded: ${skin.loadedImageCount} textures, ${skin.loadedSoundCount} sounds.`
          : 'GitHub is unavailable, using the built-in renderer.',
      );
    } catch (err) {
      if (!isAbortError(err)) {
        setSkinMessage('Failed to load assets from the repository.');
      }
    } finally {
      skinLoadPromiseRef.current = null;
      if (skinAbortRef.current === controller) {
        skinAbortRef.current = null;
        setIsLoadingSkin(false);
        setSkinProgress(null);
      }
    }
  }, [applySkin]);

  const handleUploadSkinZip = useCallback(
    async (file: File) => {
      setIsLoadingSkin(true);
      setSkinProgress({ loaded: 0, total: 1 });
      setSkinMessage(`Unpacking "${file.name}"...`);
      try {
        const skin = await importCustomSkinZip(file, (loaded, total) => {
          setSkinProgress({ loaded, total });
        });
        await applySkin(skin);
        const list = await listStoredSkins();
        setStoredSkins(list);
        const cfgTag =
          skin.config.hasSkinJson && skin.config.hasSkinIni
            ? 'skin.ini + skin.json'
            : skin.config.hasSkinJson
              ? 'skin.json'
              : skin.config.hasSkinIni
                ? 'skin.ini'
                : 'no config';
        setSkinMessage(`Skin "${skin.name}": ${skin.loadedImageCount} textures (${cfgTag}).`);
      } catch {
        setSkinMessage('Failed to unpack the skin archive (.zip / .osk).');
      } finally {
        setIsLoadingSkin(false);
        setSkinProgress(null);
      }
    },
    [applySkin],
  );

  const handleSelectStoredSkin = useCallback(
    async (id: string) => {
      setIsLoadingSkin(true);
      setSkinProgress({ loaded: 0, total: 1 });
      try {
        const loaded = await loadStoredSkin(id, (l, t) => setSkinProgress({ loaded: l, total: t }));
        if (loaded) {
          await applySkin(loaded);
          setSkinMessage(`Skin "${loaded.name}" is active.`);
        }
      } finally {
        setIsLoadingSkin(false);
        setSkinProgress(null);
      }
    },
    [applySkin],
  );

  const handleDeleteStoredSkin = useCallback(
    async (id: string) => {
      await deleteStoredSkin(id);
      const list = await listStoredSkins();
      setStoredSkins(list);
      if (activeSkin.id === id) {
        await applySkin(createProceduralSkin());
      }
    },
    [activeSkin.id, applySkin],
  );

  const handleSelectPresetSkin = useCallback(
    async (presetId: SkinPresetId) => {
      skinAbortRef.current?.abort();
      setIsLoadingSkin(true);
      setSkinMessage('Applying the built-in skin…');
      try {
        const skin = await buildPresetSkin(presetId);
        await applySkin(skin);
        setSkinMessage(`Built-in skin "${skin.name}" is active.`);
      } catch {
        setSkinMessage('Failed to build the built-in skin.');
      } finally {
        setIsLoadingSkin(false);
      }
    },
    [applySkin],
  );

  const handleDownloadLibrarySkin = useCallback(
    async (item: SkinLibraryItem) => {
      skinAbortRef.current?.abort();
      const controller = new AbortController();
      skinAbortRef.current = controller;

      setIsLoadingSkin(true);
      setDownloadingSkinSlug(item.slug);
      setSkinProgress({ loaded: 0, total: 1 });
      setSkinMessage(`Downloading "${item.name}" from o!rdr…`);

      try {
        const skin = await downloadOrdrSkin(
          item,
          (loadedBytes, totalBytes) => {
            if (controller.signal.aborted) return;
            setSkinProgress({
              loaded: Math.round(loadedBytes / 1024),
              total: totalBytes ? Math.max(1, Math.round(totalBytes / 1024)) : Math.max(1, Math.round(loadedBytes / 1024) + 512),
            });
            const mb = (loadedBytes / (1024 * 1024)).toFixed(1);
            const totalMb = totalBytes ? ` / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : ' MB';
            setSkinMessage(`Downloading "${item.name}": ${mb}${totalMb}`);
          },
          (loaded, total) => {
            if (controller.signal.aborted) return;
            setSkinProgress({ loaded, total });
            setSkinMessage(`Unpacking "${item.name}" (${loaded}/${total})…`);
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        await applySkin(skin);
        const list = await listStoredSkins();
        setStoredSkins(list);
        const cfgTag =
          skin.config.hasSkinJson && skin.config.hasSkinIni
            ? 'skin.ini + skin.json'
            : skin.config.hasSkinJson
              ? 'skin.json'
              : skin.config.hasSkinIni
                ? 'skin.ini'
                : 'no config';
        setSkinMessage(`Skin "${skin.name}": ${skin.loadedImageCount} textures, ${skin.loadedSoundCount} sounds (${cfgTag}).`);
      } catch (err) {
        if (!isAbortError(err)) {
          setSkinMessage(err instanceof Error ? err.message : 'Failed to download the skin from o!rdr.');
        } else {
          setSkinMessage('Skin loading cancelled.');
        }
      } finally {
        if (skinAbortRef.current === controller) {
          skinAbortRef.current = null;
          setIsLoadingSkin(false);
          setDownloadingSkinSlug(null);
          setSkinProgress(null);
        }
      }
    },
    [applySkin],
  );

  const togglePlay = useCallback(() => {
    if (!beatmapRef.current || !audioRef.current) return;
    if (isPlayingRef.current) {
      const pausedAt = audioRef.current.pause();
      setCurrentTimeMs(pausedAt);
      currentTimeRef.current = pausedAt;
      setIsPlaying(false);
    } else {
      const tl = getRenderTimeline(beatmapRef.current, settingsRef.current);
      const minMs = tl.minTimeMs;
      const maxMs = tl.maxTimeMs;
      let startAt = currentTimeRef.current;
      if (startAt >= maxMs - 100 || startAt < minMs) startAt = minMs;
      const fadeSec = settingsRef.current.fadeInOut !== false && startAt <= minMs + 20 ? 0.45 : 0;
      audioRef.current.play(startAt, tl.gameplayStartMs, fadeSec);
      setIsPlaying(true);
    }
  }, []);

  const handleSeek = useCallback((timeMs: number) => {
    const tl = getRenderTimeline(beatmapRef.current, settingsRef.current);
    const minMs = tl.minTimeMs;
    const maxMs = tl.maxTimeMs;
    const clamped = Math.max(minMs, Math.min(maxMs, timeMs));
    audioRef.current?.seek(clamped);
    rendererRef.current?.resetEphemeral();
    currentTimeRef.current = clamped;
    setCurrentTimeMs(clamped);
  }, []);

  const handleRestart = useCallback(() => {
    const tl = getRenderTimeline(beatmapRef.current, settingsRef.current);
    const startMs = tl.minTimeMs;
    handleSeek(startMs);
    if (!isPlayingRef.current && beatmapRef.current && audioRef.current) {
      const fadeSec = settingsRef.current.fadeInOut !== false ? 0.45 : 0;
      audioRef.current.play(startMs, tl.gameplayStartMs, fadeSec);
      setIsPlaying(true);
    }
  }, [handleSeek]);

  const handleStartExport = useCallback(async () => {
    const map = beatmapRef.current;
    const audio = audioRef.current;
    if (!map || !audio) return;

    if (isPlayingRef.current) {
      audio.pause();
      setIsPlaying(false);
    }

    if (renderJob.outputUrl) {
      URL.revokeObjectURL(renderJob.outputUrl);
    }

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setActiveTab('export');

    try {
      if (skinLoadPromiseRef.current) {
        setRenderJob({
          status: 'preparing',
          progress: 0,
          currentFrame: 0,
          totalFrames: 0,
          elapsedSec: 0,
          etaSec: 0,
          codecLabel: 'Waiting for osu!droid assets...',
        });
        const loadedSkin = await skinLoadPromiseRef.current.catch(() => activeSkinRef.current);
        activeSkinRef.current = loadedSkin;
      }

      await exportReplayVideo({
        map,
        replay: replayRef.current,
        skin: activeSkinRef.current,
        settings: settingsRef.current,
        audioEngine: audio,
        playerAvatarUrl: playerAvatarUrlRef.current,
        leaderboardScores: apiScoresRef.current,
        battlePlayers: battlePlayersRef.current,
        signal: controller.signal,
        onProgress: (state) => setRenderJob(state),
      });
    } catch (err) {
      setRenderJob({
        status: 'error',
        progress: 0,
        currentFrame: 0,
        totalFrames: 0,
        elapsedSec: 0,
        etaSec: 0,
        codecLabel: '',
        error: err instanceof Error ? err.message : 'Error while encoding video.',
      });
    } finally {
      exportAbortRef.current = null;
    }
  }, [renderJob.outputUrl]);

  handleStartExportRef.current = handleStartExport;
  handleCancelExportRef.current = handleCancelExport;

  const handleDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDraggingFile(false);
      const files = Array.from(e.dataTransfer.files);
      for (const f of files) {
        const lower = f.name.toLowerCase();
        if (lower.endsWith('.osz') || lower.endsWith('.osu')) {
          await handleUploadBeatmapFile(f);
        } else if (lower.endsWith('.odr') || lower.endsWith('.edr') || lower.endsWith('.osr')) {
          await handleUploadReplayFile(f);
        } else if (lower.endsWith('.osk') || lower.endsWith('.zip')) {
          await handleUploadSkinZip(f);
        }
      }
    },
    [handleUploadBeatmapFile, handleUploadReplayFile, handleUploadSkinZip],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        handleSeek(currentTimeRef.current - 5000);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        handleSeek(currentTimeRef.current + 5000);
      } else if (e.key === 'm' || e.key === 'M') {
        updateSettings({ musicVolume: settingsRef.current.musicVolume > 0 ? 0 : 0.65 });
      } else if (e.code === 'Escape') {
        if (exportAbortRef.current) handleCancelExport();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, handleSeek, updateSettings, handleCancelExport]);

  const dirtyRef = useRef(true);
  const canvasSizeRef = useRef({ w: 960, h: 540 });

  useEffect(() => {
    dirtyRef.current = true;
  }, [settings, beatmap, replay, activeSkin, isPlaying, currentTimeMs]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = stageWrapRef.current;
    if (!canvas || !wrap) return;

    const updateSize = () => {
      // Cap preview canvas to 1x CSS pixels so software/ANGLE rendering holds 60fps; export uses full native resolution.
      const dpr = Math.min(1.0, window.devicePixelRatio || 1);
      const rect = wrap.getBoundingClientRect();
      const w = Math.max(320, Math.round(rect.width * dpr));
      const h = Math.max(180, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        canvasSizeRef.current = { w, h };
        dirtyRef.current = true;
      }
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(wrap);

    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    let rafId = 0;
    let lastUiSync = 0;

    const frame = (now: number) => {
      const renderer = rendererRef.current;
      const audio = audioRef.current;
      const playing = isPlayingRef.current;

      if (ctx && renderer && (playing || dirtyRef.current)) {
        const { w, h } = canvasSizeRef.current;
        let tMs = currentTimeRef.current;

        if (playing && audio && beatmapRef.current) {
          const tl = getRenderTimeline(beatmapRef.current, settingsRef.current);
          const endMs = tl.mapDurationMs + tl.outroMs;
          tMs = audio.getCurrentMapTimeMs();
          audio.tickHitsounds(tMs, 75);
          if (tMs >= endMs) {
            audio.pause();
            tMs = endMs;
            isPlayingRef.current = false;
            setIsPlaying(false);
            setCurrentTimeMs(tMs);
          }
          currentTimeRef.current = tMs;
          if (now - lastUiSync > 100) {
            setCurrentTimeMs(tMs);
            lastUiSync = now;
          }
        } else {
          dirtyRef.current = false;
        }

        const renderedState = renderer.renderFrame(ctx, w, h, tMs, settingsRef.current);
        if (playing && audio) {
          const eff = resolveEffectiveRenderSettings(settingsRef.current, replayRef.current);
          if (eff.mods.includes('MU')) {
            const { musicScale, sfxScale } = computeMutedModScale(
              renderedState.combo,
              eff.modSettings,
            );
            audio.setDynamicModVolume(musicScale, sfxScale);
          } else {
            audio.setDynamicModVolume(1, 1);
          }
          if (beatmapRef.current && (eff.mods.includes('WU') || eff.mods.includes('WD'))) {
            const bm = beatmapRef.current;
            const firstObjMs = bm.hitObjects[0]?.time ?? 0;
            const lastObjEndMs = bm.hitObjects[bm.hitObjects.length - 1]?.endTime ?? bm.metadata.duration ?? 10000;
            const effRate = calculateEffectiveTrackRate(eff.mods, eff.modSettings, tMs, firstObjMs, lastObjEndMs);
            audio.setLivePlaybackRate(eff.playbackRate * effRate);
          }
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  // Build unified live activity tasks list for the top progress bar strip
  const activityTasks = useMemo<ActivityTask[]>(() => {
    const list: ActivityTask[] = [];
    if (
      renderJob.status === 'preparing' ||
      renderJob.status === 'rendering' ||
      renderJob.status === 'finalizing'
    ) {
      const label =
        renderJob.status === 'preparing'
          ? 'Preparing video export'
          : renderJob.status === 'finalizing'
            ? 'Finalizing video file'
            : 'Rendering video';
      list.push({
        id: 'export',
        label,
        detail:
          renderJob.totalFrames > 0
            ? `${renderJob.currentFrame}/${renderJob.totalFrames} frames · ~${formatTimeMs(renderJob.etaSec * 1000)}`
            : renderJob.codecLabel,
        progress: renderJob.status === 'preparing' && renderJob.progress < 0.03 ? null : renderJob.progress,
        cancellable: true,
        onCancel: handleCancelExport,
      });
    }
    if (isLoadingSkin) {
      const prog = skinProgress ? skinProgress.loaded / Math.max(1, skinProgress.total) : null;
      list.push({
        id: 'skin',
        label: 'Loading skin / assets',
        detail: skinProgress ? `${skinProgress.loaded} / ${skinProgress.total}` : undefined,
        progress: prog !== null && skinProgress && skinProgress.total > 1 ? prog : null,
        cancellable: Boolean(skinAbortRef.current),
        onCancel: cancelSkinLoad,
      });
    }
    if (downloadingSetId !== null) {
      list.push({
        id: 'map-download',
        label: downloadLabel || 'Downloading map (.osz)',
        progress: downloadProgress,
        cancellable: true,
        onCancel: cancelDownload,
      });
    }
    if (isFetchingReplay) {
      list.push({
        id: 'replay-fetch',
        label: 'Loading replay',
        detail: replayLookupInput.trim() || undefined,
        progress: null,
        cancellable: true,
        onCancel: cancelReplayFetch,
      });
    }
    if (isLookingUpMap) {
      list.push({
        id: 'replay-lookup',
        label: 'Auto map lookup from replay',
        progress: null,
        cancellable: true,
        onCancel: cancelMapLookup,
      });
    }
    if (isSearching) {
      list.push({
        id: 'map-search',
        label: 'Searching mirrors for maps',
        detail: searchQuery.trim() || searchStatus,
        progress: null,
        cancellable: true,
        onCancel: cancelSearch,
      });
    }
    return list;
  }, [
    renderJob,
    isLoadingSkin,
    skinProgress,
    downloadingSetId,
    downloadLabel,
    downloadProgress,
    isFetchingReplay,
    replayLookupInput,
    isLookingUpMap,
    isSearching,
    searchQuery,
    searchStatus,
    handleCancelExport,
    cancelSkinLoad,
    cancelDownload,
    cancelReplayFetch,
    cancelMapLookup,
    cancelSearch,
  ]);

  const cancelAllTasks = useCallback(() => {
    handleCancelExport();
    cancelSkinLoad();
    cancelDownload();
    cancelReplayFetch();
    cancelMapLookup();
    cancelSearch();
  }, [
    handleCancelExport,
    cancelSkinLoad,
    cancelDownload,
    cancelReplayFetch,
    cancelMapLookup,
    cancelSearch,
  ]);

  const onSearchStatusChange = useCallback(
    (s: string) => {
      setSearchStatus(s);
      void runSearch({ status: s });
    },
    [runSearch],
  );
  const onSearchMirrorChange = useCallback(
    (m: string) => {
      setSearchMirror(m);
      void runSearch({ mirror: m });
    },
    [runSearch],
  );
  const onRunSearchClick = useCallback(() => {
    void runSearch();
  }, [runSearch]);
  const onDownloadBeatmapSetCb = useCallback(
    (set: MirrorBeatmapSet, id?: number) => {
      void downloadBeatmapSet(set, id);
    },
    [downloadBeatmapSet],
  );
  const onSelectDiffCb = useCallback(
    (d: BeatmapDiffOption) => {
      void selectDiff(d);
    },
    [selectDiff],
  );
  const onUploadBeatmapFileCb = useCallback(
    (f: File) => {
      void handleUploadBeatmapFile(f);
    },
    [handleUploadBeatmapFile],
  );
  const onLoadDemoBeatmapCb = useCallback(() => {
    void handleLoadDemoBeatmap();
  }, [handleLoadDemoBeatmap]);
  const onFetchReplayByInputCb = useCallback(() => {
    void handleFetchReplayByInput();
  }, [handleFetchReplayByInput]);
  const onUploadReplayFileCb = useCallback(
    (f: File) => {
      void handleUploadReplayFile(f);
    },
    [handleUploadReplayFile],
  );
  const onFindMapForReplayCb = useCallback(() => {
    if (replayRef.current) void autoFindMapForReplay(replayRef.current, undefined, true);
  }, [autoFindMapForReplay]);
  const onLoadOfficialSkinCb = useCallback(() => {
    void handleLoadOfficialSkin();
  }, [handleLoadOfficialSkin]);
  const onUploadSkinZipCb = useCallback(
    (f: File) => {
      void handleUploadSkinZip(f);
    },
    [handleUploadSkinZip],
  );
  const onSelectStoredSkinCb = useCallback(
    (id: string) => {
      void handleSelectStoredSkin(id);
    },
    [handleSelectStoredSkin],
  );
  const onSelectPresetSkinCb = useCallback(
    (presetId: SkinPresetId) => {
      void handleSelectPresetSkin(presetId);
    },
    [handleSelectPresetSkin],
  );
  const onDownloadLibrarySkinCb = useCallback(
    (item: SkinLibraryItem) => {
      void handleDownloadLibrarySkin(item);
    },
    [handleDownloadLibrarySkin],
  );
  const onDeleteStoredSkinCb = useCallback(
    (id: string) => {
      void handleDeleteStoredSkin(id);
    },
    [handleDeleteStoredSkin],
  );
  const onStartExportCb = useCallback(() => {
    void handleStartExport();
  }, [handleStartExport]);
  const onChangeRateCb = useCallback(
    (r: number) => updateSettings({ playbackRate: r }),
    [updateSettings],
  );
  const onChangeMusicVolumeCb = useCallback(
    (v: number) => updateSettings({ musicVolume: v }),
    [updateSettings],
  );
  const onChangeHitsoundVolumeCb = useCallback(
    (v: number) => updateSettings({ hitsoundVolume: v }),
    [updateSettings],
  );
  const renderThumbnailCanvasCb = useCallback((canvas: HTMLCanvasElement) => {
    return rendererRef.current?.renderThumbnailToCanvas(canvas, settingsRef.current, 1) ?? false;
  }, []);
  const exportThumbnailPngCb = useCallback(() => {
    return rendererRef.current?.exportThumbnailPngDataUrl(settingsRef.current, 1920, 1080) ?? null;
  }, []);

  // Bot URL query & staged job bootstrap (?jobId=...&workerToken=... or ?scoreId=...&autorun=1&bot=1)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.toString()) return;

    const jobIdParam = params.get('jobId')?.trim() || '';
    const workerTokenParam = params.get('workerToken')?.trim() || '';
    const autorun = params.get('autorun') === '1' || params.get('autorun') === 'true';

    let cancelled = false;
    void (async () => {
      interface BotJobBootstrapConfig {
        scoreId?: string | null;
        setId?: number;
        beatmapId?: number;
        md5?: string;
        version?: string;
        replayToken?: string;
        mapToken?: string;
        skinToken?: string;
        settings?: Partial<RenderSettings>;
        uploadResult?: boolean;
      }

      let jobConfig: BotJobBootstrapConfig | null = null;
      if (jobIdParam) {
        try {
          const jobUrl = apiUrl(`/api/bot/job/${encodeURIComponent(jobIdParam)}${
            workerTokenParam ? `?workerToken=${encodeURIComponent(workerTokenParam)}` : ''
          }`);
          const jobRes = await fetch(jobUrl);
          if (jobRes.ok) {
            const jobJson = (await jobRes.json()) as { config?: BotJobBootstrapConfig };
            jobConfig = jobJson.config ?? {};
            botJobRef.current = {
              jobId: jobIdParam,
              workerToken: workerTokenParam,
              uploadResult: jobConfig.uploadResult !== false,
              lastSentAt: 0,
              lastStatus: 'queued',
            };
            void fetch(
              apiUrl(`/api/bot/job/${encodeURIComponent(jobIdParam)}/progress`),
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(workerTokenParam ? { 'X-Worker-Token': workerTokenParam } : {}),
                },
                body: JSON.stringify({ status: 'preparing', progress: 0.01 }),
              },
            ).catch(() => {});
          }
        } catch {
          // ignore job fetch errors; fall back to direct query params
        }
      }

      if (cancelled) return;

      const patch: Partial<RenderSettings> = {};
      if (jobConfig?.settings && typeof jobConfig.settings === 'object') {
        Object.assign(patch, jobConfig.settings);
        if (jobConfig.settings.modSettings) {
          patch.modSettings = {
            ...(DEFAULT_SETTINGS.modSettings ?? {}),
            ...settingsRef.current.modSettings,
            ...jobConfig.settings.modSettings,
          };
        }
      }

      const presetParam = params.get('preset')?.toLowerCase();
      if (presetParam === 'telegram' || presetParam === 'compact') {
        Object.assign(patch, {
          exportQualityPreset: 'compact' as const,
          exportHeight: 720,
          exportWidth: 1280,
          exportFps: 60 as const,
          exportBitrateMbps: 8,
          exportBitrateMode: 'variable' as const,
          exportAudioBitrateKbps: 128 as const,
          exportEncoderSpeed: 'fast' as const,
        });
      } else if (presetParam === 'balanced') {
        Object.assign(patch, {
          exportQualityPreset: 'balanced' as const,
          exportHeight: 1080,
          exportWidth: 1920,
          exportFps: 60 as const,
          exportBitrateMbps: 18,
          exportBitrateMode: 'variable' as const,
          exportAudioBitrateKbps: 192 as const,
        });
      } else if (presetParam === 'high') {
        Object.assign(patch, {
          exportQualityPreset: 'high' as const,
          exportHeight: 1080,
          exportWidth: 1920,
          exportFps: 60 as const,
          exportBitrateMbps: 30,
          exportAudioBitrateKbps: 256 as const,
        });
      } else if (presetParam === 'ultra') {
        Object.assign(patch, {
          exportQualityPreset: 'ultra' as const,
          exportHeight: 1440,
          exportWidth: 2560,
          exportFps: 120 as const,
          exportBitrateMbps: 48,
          exportAudioBitrateKbps: 320 as const,
        });
      }

      const modsParam = params.get('mods');
      if (modsParam !== null) {
        patch.mods = modsParam
          .split(',')
          .map((m) => m.trim().toUpperCase() as ModKey)
          .filter((m) => VALID_MOD_SET.has(m));
      }
      const botModSettings = {
        ...(DEFAULT_SETTINGS.modSettings ?? {}),
        ...(patch.modSettings ?? {}),
      };
      let hasBotModSettings = Boolean(patch.modSettings);
      const customSpeedParam = Number(params.get('customSpeed'));
      if (Number.isFinite(customSpeedParam) && customSpeedParam >= 0.4 && customSpeedParam <= 2.5) {
        botModSettings.customSpeed = customSpeedParam;
        hasBotModSettings = true;
      }
      const mirrorParam = params.get('mirrorMode');
      if (mirrorParam === 'horizontal' || mirrorParam === 'vertical' || mirrorParam === 'both') {
        botModSettings.mirrorMode = mirrorParam;
        hasBotModSettings = true;
      }
      for (const key of ['daCS', 'daAR', 'daOD', 'daHP'] as const) {
        const rawVal = params.get(key);
        if (rawVal !== null) {
          const num = Number(rawVal);
          if (Number.isFinite(num)) {
            botModSettings[key] = num;
            hasBotModSettings = true;
          }
        }
      }
      const brSpeedParam = Number(params.get('brSpinSpeed'));
      if (params.get('brSpinSpeed') !== null && Number.isFinite(brSpeedParam) && brSpeedParam >= 0.02 && brSpeedParam <= 12.0) {
        botModSettings.brSpinSpeed = brSpeedParam;
        hasBotModSettings = true;
      }
      const brDirParam = params.get('brDirection');
      if (brDirParam === 'cw' || brDirParam === 'ccw') {
        botModSettings.brDirection = brDirParam;
        hasBotModSettings = true;
      }
      if (hasBotModSettings) {
        patch.modSettings = botModSettings;
      }

      const parseBool = (key: string): boolean | undefined => {
        const v = params.get(key);
        if (v === '1' || v === 'true') return true;
        if (v === '0' || v === 'false') return false;
        return undefined;
      };
      const boolParamMap: Array<[string, keyof RenderSettings]> = [
        ['thumbnail', 'includeThumbnail'],
        ['intro', 'includeIntro'],
        ['outro', 'includeOutro'],
        ['skipIntro', 'skipIntro'],
        ['fadeInOut', 'fadeInOut'],
        ['includeAudio', 'exportIncludeAudio'],
        ['hud', 'showHud'],
        ['keyOverlay', 'showKeyOverlay'],
        ['hitError', 'showHitErrorBar'],
        ['ur', 'showUrCounter'],
        ['pp', 'showPpCounter'],
        ['tosu', 'showTosuOverlay'],
        ['hitCounters', 'showHitCounters'],
        ['speedCounters', 'showSpeedCounters'],
        ['colorError', 'showColorHitErrorMeter'],
        ['aimError', 'showAimErrorMeter'],
        ['linearProgress', 'showLinearProgress'],
        ['leaderboard', 'showLeaderboard'],
        ['strain', 'showStrainOverlay'],
        ['followPoints', 'showFollowPoints'],
        ['hitBursts', 'showHitBursts'],
        ['snaking', 'snakingSliders'],
        ['parallax', 'parallaxEnabled'],
        ['triangles', 'trianglesEnabled'],
        ['longTrail', 'longTrailEnabled'],
        ['bloom', 'shaderEffects'],
        ['blur', 'backgroundBlur'],
        ['useReplay', 'useReplay'],
      ];
      for (const [qKey, sKey] of boolParamMap) {
        const parsed = parseBool(qKey);
        if (parsed !== undefined) {
          (patch as Record<string, unknown>)[sKey] = parsed;
        }
      }
      const hudParam = params.get('hud')?.toLowerCase();
      if (hudParam === '0' || hudParam === 'false' || hudParam === 'off') {
        Object.assign(patch, getHudPresetPatch('off'));
      } else if (isValidHudPreset(hudParam)) {
        Object.assign(patch, getHudPresetPatch(hudParam));
      } else if (params.get('tosu') === '1') {
        Object.assign(patch, getHudPresetPatch('tosu-compact'));
      } else if (
        params.get('pp') === '1' ||
        params.get('hitCounters') === '1' ||
        params.get('speedCounters') === '1' ||
        params.get('aimError') === '1'
      ) {
        Object.assign(patch, getHudPresetPatch('osudroid-full'));
      }
      if (params.get('noEndCircles') === '1') patch.showSliderEndCircles = false;
      if (params.get('noNumbers') === '1') patch.showComboNumbers = false;

      const pfSize = Number(params.get('playfieldSize'));
      if (Number.isFinite(pfSize) && pfSize >= 0.5 && pfSize <= 1.0) {
        patch.playfieldSize = pfSize;
      }
      const vPos = Number(params.get('verticalPos'));
      if (Number.isFinite(vPos) && vPos >= 0 && vPos <= 1.0) {
        patch.playfieldVerticalPos = vPos;
      }
      const dimParam = Number(params.get('dim'));
      if (Number.isFinite(dimParam) && dimParam >= 0 && dimParam <= 1.0) {
        patch.backgroundDim = dimParam;
      }
      const musicVol = Number(params.get('musicVol'));
      if (Number.isFinite(musicVol) && musicVol >= 0 && musicVol <= 1.0) {
        patch.musicVolume = musicVol;
      }
      const sfxVol = Number(params.get('sfxVol'));
      if (Number.isFinite(sfxVol) && sfxVol >= 0 && sfxVol <= 1.0) {
        patch.hitsoundVolume = sfxVol;
      }
      const playbackRate = Number(params.get('playbackRate'));
      if (Number.isFinite(playbackRate) && playbackRate >= 0.25 && playbackRate <= 2.5) {
        patch.playbackRate = playbackRate;
      }
      const csMode = params.get('csMode');
      if (csMode === 'droid' || csMode === 'standard') patch.circleSizeMode = csMode;
      const spinnerParam = params.get('spinner');
      if (spinnerParam === 'modern' || spinnerParam === 'classic') patch.spinnerStyle = spinnerParam;
      const encoderParam = params.get('encoder');
      if (encoderParam === 'fast' || encoderParam === 'quality') patch.exportEncoderSpeed = encoderParam;

      const fpsParam = Number(params.get('fps'));
      if (
        fpsParam === 24 ||
        fpsParam === 30 ||
        fpsParam === 48 ||
        fpsParam === 60 ||
        fpsParam === 90 ||
        fpsParam === 120 ||
        fpsParam === 144 ||
        fpsParam === 240
      ) {
        patch.exportFps = fpsParam;
      }

      const resParam = Number(params.get('res'));
      if (
        resParam === 480 ||
        resParam === 720 ||
        resParam === 1080 ||
        resParam === 1440 ||
        resParam === 2160
      ) {
        patch.exportHeight = resParam;
        patch.exportWidth = Math.round((resParam * 16) / 9);
      }

      const bitrateParam = Number(params.get('bitrate'));
      if (Number.isFinite(bitrateParam) && bitrateParam >= 2 && bitrateParam <= 60) {
        patch.exportBitrateMbps = Math.round(bitrateParam);
        patch.exportQualityPreset = 'custom';
      }
      const brModeParam = params.get('bitrateMode');
      if (brModeParam === 'variable' || brModeParam === 'constant') {
        patch.exportBitrateMode = brModeParam;
      }
      const keyIntParam = Number(params.get('keyint'));
      if (keyIntParam === 1 || keyIntParam === 2 || keyIntParam === 4) {
        patch.exportKeyframeIntervalSec = keyIntParam;
      }
      const audioBrParam = Number(params.get('audioBitrate'));
      if (
        audioBrParam === 128 ||
        audioBrParam === 192 ||
        audioBrParam === 256 ||
        audioBrParam === 320
      ) {
        patch.exportAudioBitrateKbps = audioBrParam;
      }
      const fmt = params.get('format');
      if (fmt === 'auto' || fmt === 'mp4' || fmt === 'webm') patch.exportFormat = fmt;
      const aspect = params.get('aspect');
      if (aspect === '16:9' || aspect === '4:3' || aspect === '9:16') patch.exportAspect = aspect;

      const danceParam = params.get('dance') as AutoPlayStyle | null;
      if (
        danceParam === 'spline' ||
        danceParam === 'flower' ||
        danceParam === 'momentum' ||
        danceParam === 'bezier' ||
        danceParam === 'circular' ||
        danceParam === 'linear' ||
        danceParam === 'axis' ||
        danceParam === 'aggressive' ||
        danceParam === 'exgon' ||
        danceParam === 'pippi'
      ) {
        patch.autoPlayStyle = danceParam;
      }
      const sdParam = params.get('sliderDance');
      if (sdParam === 'off' || sdParam === 'on' || sdParam === 'random') {
        patch.autoSliderDance = sdParam;
      }
      const spMoverParam = params.get('spinnerMover');
      if (
        spMoverParam === 'circle' ||
        spMoverParam === 'heart' ||
        spMoverParam === 'triangle' ||
        spMoverParam === 'square' ||
        spMoverParam === 'cube'
      ) {
        patch.autoSpinnerMover = spMoverParam;
      }
      const spRadParam = Number(params.get('spinnerRadius'));
      if (Number.isFinite(spRadParam) && spRadParam >= 20 && spRadParam <= 185) {
        patch.autoSpinnerRadius = Math.round(spRadParam);
      }
      const brMoveParam = params.get('breakMove');
      if (brMoveParam === 'center' || brMoveParam === 'idle' || brMoveParam === 'wait' || brMoveParam === 'mover') {
        patch.autoBreakStyle = brMoveParam;
      }
      if (params.get('choppyLong') === '1') patch.linearChoppyLongObjects = true;
      if (params.get('solve2b') === '0') patch.resolve2BObjects = false;
      const mandalaParam = Number(params.get('mandala'));
      if (Number.isFinite(mandalaParam) && mandalaParam >= 0 && mandalaParam <= 8) {
        patch.mandalaMirrors = mandalaParam === 1 ? 2 : Math.round(mandalaParam);
      }
      const ltLen = Number(params.get('longTrailLength'));
      if (Number.isFinite(ltLen) && ltLen >= 256 && ltLen <= 8192) {
        patch.longTrailLength = Math.round(ltLen);
      }
      const ltDens = Number(params.get('longTrailDensity'));
      if (Number.isFinite(ltDens) && ltDens >= 0.2 && ltDens <= 3.0) {
        patch.longTrailDensity = ltDens;
      }
      const breakParam = params.get('break');
      if (breakParam === 'lazer' || breakParam === 'classic') patch.breakOverlayStyle = breakParam;
      const thumbStyleParam = params.get('thumbnailStyle');
      if (isValidThumbnailStyle(thumbStyleParam)) {
        patch.thumbnailStyle = thumbStyleParam;
        if (params.get('thumbnail') !== '0' && params.get('thumbnail') !== 'false') {
          patch.includeThumbnail = true;
        }
      }
      const thumbMsParam = Number(params.get('thumbnailMs'));
      if (Number.isFinite(thumbMsParam) && thumbMsParam >= 1000 && thumbMsParam <= 5000) {
        patch.thumbnailDurationMs = Math.round(thumbMsParam);
      }
      const introStyleParam = params.get('introStyle');
      if (isValidIntroStyle(introStyleParam)) {
        patch.introStyle = introStyleParam;
        if (params.get('intro') !== '0' && params.get('intro') !== 'false') {
          patch.includeIntro = true;
        }
      }
      const outroStyleParam = params.get('outroStyle');
      if (isValidOutroStyle(outroStyleParam)) {
        patch.outroStyle = outroStyleParam;
        if (params.get('outro') !== '0' && params.get('outro') !== 'false') {
          patch.includeOutro = true;
        }
      }

      const explicitModsOverride = patch.mods;
      const explicitModSettingsOverride = patch.modSettings;
      const explicitUseReplayOverride = patch.useReplay;

      if (Object.keys(patch).length > 0) {
        settingsRef.current = { ...settingsRef.current, ...patch };
        updateSettings(patch);
      }

      const fileAuthQs =
        jobIdParam && workerTokenParam
          ? `?jobId=${encodeURIComponent(jobIdParam)}&workerToken=${encodeURIComponent(workerTokenParam)}`
          : '';

      const skinToken = jobConfig?.skinToken || params.get('skinToken') || '';
      if (skinToken) {
        skinAbortRef.current?.abort();
        skinLoadPromiseRef.current = null;
        try {
          const sRes = await fetch(apiUrl(`/api/bot/file/${encodeURIComponent(skinToken)}${fileAuthQs}`));
          if (sRes.ok && !cancelled) {
            const skinName = safeDecodeHeaderFilename(sRes.headers.get('X-Filename'), 'bot-skin.osk');
            const sBytes = await sRes.arrayBuffer();
            const skinFile = new File([sBytes], skinName, { type: 'application/zip' });
            const customSkin = await importCustomSkinZip(skinFile, () => {});
            if (!cancelled) {
              await applySkin(customSkin);
            }
          }
        } catch {
          // keep default/official skin if custom staged skin failed
        }
      }

      const replayToken = jobConfig?.replayToken || params.get('replayToken') || '';
      const scoreIdParam = jobConfig?.scoreId || params.get('scoreId') || '';
      const setIdParam = jobConfig?.setId ? String(jobConfig.setId) : params.get('setId') || '';
      const beatmapIdParam = jobConfig?.beatmapId ? String(jobConfig.beatmapId) : params.get('beatmapId') || '';
      const mapToken = jobConfig?.mapToken || params.get('mapToken') || '';

      if (replayToken && !cancelled) {
        try {
          const rRes = await fetch(apiUrl(`/api/bot/file/${encodeURIComponent(replayToken)}${fileAuthQs}`));
          if (rRes.ok && !cancelled) {
            const replayName = safeDecodeHeaderFilename(rRes.headers.get('X-Filename'), 'replay.odr');
            const rBytes = new Uint8Array(await rRes.arrayBuffer());
            const parsed = parseReplayFile(rBytes, replayName);
            setReplay(parsed);
            replayRef.current = parsed;
            const nextMods =
              explicitModsOverride ??
              (parsed.mods.length > 0 ? parsed.mods : settingsRef.current.mods);
            const nextModSettings = explicitModSettingsOverride
              ? explicitModSettingsOverride
              : parsed.modSettings
                ? { ...(DEFAULT_SETTINGS.modSettings ?? {}), ...parsed.modSettings }
                : settingsRef.current.modSettings;
            const nextUseReplay = explicitUseReplayOverride ?? true;
            const modPatch: Partial<RenderSettings> = {
              useReplay: nextUseReplay,
              mods: nextMods,
              modSettings: nextModSettings,
            };
            settingsRef.current = { ...settingsRef.current, ...modPatch };
            rendererRef.current?.setReplay(parsed, settingsRef.current);
            updateSettings(modPatch);
            if (botJobRef.current) {
              void fetch(
                apiUrl(`/api/bot/job/${encodeURIComponent(botJobRef.current.jobId)}/progress`),
                {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    ...(botJobRef.current.workerToken
                      ? { 'X-Worker-Token': botJobRef.current.workerToken }
                      : {}),
                  },
                  body: JSON.stringify({
                    replayInfo: {
                      playerName: parsed.playerName,
                      beatmapMd5: parsed.beatmapMd5,
                      mods: parsed.mods,
                    },
                  }),
                },
              ).catch(() => {});
            }
          }
        } catch (err) {
          if (!cancelled) {
            setReplayError(err instanceof Error ? err.message : 'Failed to load the replay file.');
          }
        }
      } else if (scoreIdParam && !cancelled) {
        setReplayLookupInput(scoreIdParam);
        setActiveTab('replay');
        await loadReplayByScoreInput(scoreIdParam, {
          beatmapId: beatmapIdParam ? Number(beatmapIdParam) : undefined,
        });
        if ((explicitModsOverride !== undefined || explicitUseReplayOverride !== undefined) && !cancelled) {
          const overridePatch: Partial<RenderSettings> = {
            ...(explicitModsOverride !== undefined ? { mods: explicitModsOverride } : {}),
            ...(explicitModSettingsOverride !== undefined
              ? { modSettings: explicitModSettingsOverride }
              : {}),
            ...(explicitUseReplayOverride !== undefined
              ? { useReplay: explicitUseReplayOverride }
              : {}),
          };
          settingsRef.current = { ...settingsRef.current, ...overridePatch };
          updateSettings(overridePatch);
          if (replayRef.current) {
            rendererRef.current?.setReplay(replayRef.current, settingsRef.current);
          }
        }
      }

      if (mapToken && !cancelled) {
        try {
          const mRes = await fetch(apiUrl(`/api/bot/file/${encodeURIComponent(mapToken)}${fileAuthQs}`));
          if (mRes.ok && !cancelled) {
            const mapName = safeDecodeHeaderFilename(mRes.headers.get('X-Filename'), 'beatmap.osz');
            const mBytes = new Uint8Array(await mRes.arrayBuffer());
            if (mapName.toLowerCase().endsWith('.osu')) {
              const built = parseOsuBeatmap(new TextDecoder().decode(mBytes));
              await activateBeatmap(built, false);
            } else {
              const osz = unpackOsz(mBytes);
              if (osz.diffs.length > 0) {
                setUnpackedOsz(osz);
                setAvailableDiffs(osz.diffs);
                const targetMd5 = (jobConfig?.md5 || replayRef.current?.beatmapMd5 || '').toLowerCase();
                const targetVer = (
                  jobConfig?.version ||
                  (replayRef.current ? extractReplayMapHints(replayRef.current).version : '') ||
                  ''
                ).toLowerCase();
                let chosen = osz.diffs[osz.diffs.length - 1];
                if (targetMd5) {
                  const found = osz.diffs.find((d) => d.md5.toLowerCase() === targetMd5);
                  if (found) chosen = found;
                }
                if (chosen.md5.toLowerCase() !== targetMd5 && targetVer) {
                  const foundExact = osz.diffs.find((d) => d.version.toLowerCase() === targetVer);
                  const foundPart = !foundExact
                    ? osz.diffs.find((d) => d.version.toLowerCase().includes(targetVer))
                    : undefined;
                  if (foundExact) chosen = foundExact;
                  else if (foundPart) chosen = foundPart;
                }
                const built = buildBeatmapFromOsz(osz, chosen);
                await activateBeatmap(built, false);
              }
            }
          }
        } catch (err) {
          if (!cancelled) {
            setSearchError(err instanceof Error ? err.message : 'Failed to parse the beatmap file.');
          }
        }
      } else if (!cancelled && !beatmapRef.current && replayRef.current) {
        await autoFindMapForReplay(
          replayRef.current,
          beatmapIdParam ? Number(beatmapIdParam) : undefined,
        );
      } else if (!cancelled && !beatmapRef.current && (setIdParam || beatmapIdParam)) {
        const q = new URLSearchParams();
        if (beatmapIdParam) q.set('beatmapId', beatmapIdParam);
        if (setIdParam) q.set('setId', setIdParam);
        const res = await fetch(apiUrl(`/api/maps/lookup?${q.toString()}`)).catch(() => null);
        if (res && res.ok) {
          const data = (await res.json()) as { beatmapset?: MirrorBeatmapSet; beatmapId?: number };
          if (data.beatmapset && !cancelled) {
            await downloadBeatmapSet(
              data.beatmapset,
              data.beatmapId,
              jobConfig?.md5,
              jobConfig?.version,
            );
          }
        }
      }

      if (!skinToken && skinLoadPromiseRef.current && !cancelled) {
        await skinLoadPromiseRef.current.catch(() => activeSkinRef.current);
      }

      if (!cancelled && autorun) {
        if (beatmapRef.current) {
          void handleStartExport();
        } else {
          setRenderJob({
            status: 'error',
            progress: 0,
            currentFrame: 0,
            totalFrames: 0,
            elapsedSec: 0,
            etaSec: 0,
            codecLabel: '',
            error: 'Map not found for auto render. Pass mapToken or setId/beatmapId.',
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Redraw preview canvas as soon as web fonts (Exo 2 / Onest / JetBrains Mono) finish loading
  useEffect(() => {
    const fonts = document.fonts;
    if (!fonts?.ready) return;
    let active = true;
    void fonts.ready.then(() => {
      if (active) dirtyRef.current = true;
    });
    return () => {
      active = false;
    };
  }, []);

  // Sync renderJob progress & upload completed video back to /api/bot/job/:jobId
  useEffect(() => {
    const job = botJobRef.current;
    if (!job || renderJob.status === 'idle') return;

    const now = Date.now();
    const isTerminal =
      renderJob.status === 'done' || renderJob.status === 'error' || renderJob.status === 'cancelled';
    if (
      renderJob.status !== job.lastStatus ||
      isTerminal ||
      now - job.lastSentAt >= 1100
    ) {
      job.lastStatus = renderJob.status;
      job.lastSentAt = now;
      void fetch(apiUrl(`/api/bot/job/${encodeURIComponent(job.jobId)}/progress`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(job.workerToken ? { 'X-Worker-Token': job.workerToken } : {}),
        },
        body: JSON.stringify({
          status:
            renderJob.status === 'done' && job.uploadResult && !job.uploadDone && !job.uploadError
              ? 'finalizing'
              : renderJob.status,
          progress: renderJob.progress,
          currentFrame: renderJob.currentFrame,
          totalFrames: renderJob.totalFrames,
          elapsedSec: renderJob.elapsedSec,
          etaSec: renderJob.etaSec,
          codecLabel: renderJob.codecLabel,
          error: renderJob.error,
        }),
      }).catch(() => {});
    }

    if (
      renderJob.status === 'done' &&
      renderJob.outputBlob &&
      job.uploadResult &&
      !job.uploadPending &&
      !job.uploadDone &&
      !job.uploadError
    ) {
      job.uploadPending = true;
      const blob = renderJob.outputBlob;
      const filename = renderJob.outputFilename || 'osudroid-replay.mp4';
      void fetch(apiUrl(`/api/bot/job/${encodeURIComponent(job.jobId)}/result`), {
        method: 'POST',
        headers: {
          'Content-Type': blob.type || 'video/mp4',
          'X-Filename': encodeURIComponent(filename),
          ...(job.workerToken ? { 'X-Worker-Token': job.workerToken } : {}),
        },
        body: blob,
      })
        .then(async (res) => {
          if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(err.error || `HTTP ${res.status}`);
          }
          const data = (await res.json()) as { videoPath?: string };
          job.uploadPending = false;
          job.uploadDone = true;
          job.uploadedUrl = data.videoPath ? apiUrl(data.videoPath) : undefined;
          setBotMetaVersion((v) => v + 1);
        })
        .catch((err) => {
          job.uploadPending = false;
          job.uploadError = err instanceof Error ? err.message : 'Failed to upload the result to the server.';
          void fetch(
            apiUrl(`/api/bot/job/${encodeURIComponent(job.jobId)}/progress`),
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(job.workerToken ? { 'X-Worker-Token': job.workerToken } : {}),
              },
              body: JSON.stringify({
                status: 'done',
                progress: 1,
              }),
            },
          ).catch(() => {});
          setBotMetaVersion((v) => v + 1);
        });
    }
  }, [renderJob]);

  // Expose automation status bridge for Telegram / Discord Playwright bots
  useEffect(() => {
    const job = botJobRef.current;
    const isUploadSettled = !job?.uploadResult || Boolean(job.uploadDone || job.uploadError);
    const win = window as unknown as {
      __OSUDROID_BOT__?: {
        jobId?: string;
        ready: boolean;
        status: RenderJobState['status'];
        progress: number;
        currentFrame: number;
        totalFrames: number;
        elapsedSec: number;
        etaSec: number;
        codecLabel: string;
        filename?: string;
        sizeBytes?: number;
        error?: string;
        blobUrl?: string;
        serverVideoUrl?: string;
        uploadDone: boolean;
        uploadError?: string;
        beatmap: {
          title: string;
          artist: string;
          version: string;
          md5: string;
          setId?: number;
          beatmapId?: number;
          durationMs: number;
        } | null;
        replay: {
          playerName: string;
          scoreId?: string;
          mods: ModKey[];
          score?: number;
          maxCombo?: number;
          accuracy?: number;
        } | null;
        startExport: () => Promise<void>;
        cancelExport: () => void;
        getArrayBuffer: () => Promise<ArrayBuffer | null>;
        getBase64: () => Promise<string | null>;
      };
    };
    win.__OSUDROID_BOT__ = {
      jobId: job?.jobId,
      ready: renderJob.status === 'done' && isUploadSettled,
      status: renderJob.status,
      progress: renderJob.progress,
      currentFrame: renderJob.currentFrame,
      totalFrames: renderJob.totalFrames,
      elapsedSec: renderJob.elapsedSec,
      etaSec: renderJob.etaSec,
      codecLabel: renderJob.codecLabel,
      filename: renderJob.outputFilename,
      sizeBytes: renderJob.outputSizeBytes,
      error: renderJob.error,
      blobUrl: renderJob.outputUrl,
      serverVideoUrl: job?.uploadedUrl,
      uploadDone: Boolean(job?.uploadDone),
      uploadError: job?.uploadError,
      beatmap: beatmap
        ? {
            title: beatmap.metadata.title,
            artist: beatmap.metadata.artist,
            version: beatmap.metadata.version,
            md5: beatmap.metadata.md5,
            setId: beatmap.metadata.beatmapSetId,
            beatmapId: beatmap.metadata.beatmapId,
            durationMs: beatmap.metadata.duration,
          }
        : null,
      replay: replay
        ? {
            playerName: replay.playerName,
            scoreId: replay.scoreId,
            mods: replay.mods,
            score: replay.stats.score,
            maxCombo: replay.stats.maxCombo,
            accuracy: replay.stats.accuracy,
          }
        : null,
      startExport: () => handleStartExportRef.current?.() ?? Promise.resolve(),
      cancelExport: () => handleCancelExportRef.current?.(),
      getArrayBuffer: async () => (renderJob.outputBlob ? await renderJob.outputBlob.arrayBuffer() : null),
      getBase64: async () => {
        if (!renderJob.outputBlob) return null;
        return await new Promise<string>((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => {
            const s = typeof fr.result === 'string' ? fr.result : '';
            const idx = s.indexOf(',');
            resolve(idx >= 0 ? s.slice(idx + 1) : s);
          };
          fr.onerror = () => reject(fr.error);
          fr.readAsDataURL(renderJob.outputBlob!);
        });
      },
    };

    const params = new URLSearchParams(window.location.search);
    const isBotAuto =
      params.get('bot') === '1' ||
      params.get('autorun') === '1' ||
      params.get('autorun') === 'true';
    if (
      isBotAuto &&
      renderJob.status === 'done' &&
      renderJob.outputUrl &&
      botTriggeredDownloadUrlRef.current !== renderJob.outputUrl
    ) {
      botTriggeredDownloadUrlRef.current = renderJob.outputUrl;
      const a = document.createElement('a');
      a.href = renderJob.outputUrl;
      a.download = renderJob.outputFilename || 'osudroid-replay.mp4';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  }, [renderJob, beatmap, replay, botMetaVersion]);

  const effectiveSettings = resolveEffectiveRenderSettings(settings, replay);
  const computedDiff = beatmap
    ? computeDifficulty(
        beatmap.metadata,
        effectiveSettings.mods,
        effectiveSettings.circleSizeMode,
        effectiveSettings.modSettings,
      )
    : null;
  const activeTimeline = getRenderTimeline(beatmap, settings);
  const isExportActive =
    renderJob.status === 'preparing' ||
    renderJob.status === 'rendering' ||
    renderJob.status === 'finalizing';
  const hasCancellableTask = activityTasks.some((t) => t.cancellable);

  return (
    <div
      className="h-screen w-screen flex flex-col bg-[#000000] text-[#FAF4F7] overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFile(false);
      }}
      onDrop={handleDrop}
    >
      {/* 3-zone AMOLED top bar */}
      <header className="h-12 shrink-0 px-5 flex items-center justify-between gap-8 border-b border-[#241B21] bg-[#000000]">
        <div className="font-display text-sm font-semibold tracking-tight text-[#FAF4F7] whitespace-nowrap shrink-0">
          osu!droid Studio
        </div>

        <nav className="hidden sm:flex items-center gap-6 text-xs font-medium">
          {[
            { id: 'maps' as const, label: 'Maps' },
            { id: 'replay' as const, label: 'Replay' },
            { id: 'battle' as const, label: 'Battle' },
            { id: 'skins' as const, label: 'Skins' },
            { id: 'settings' as const, label: 'Settings' },
          ].map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`py-1.5 transition-colors whitespace-nowrap shrink-0 border-b-2 cursor-pointer ${
                  active
                    ? 'text-[#F4A9C4] border-[#F4A9C4]'
                    : 'text-[#B6A3AD] border-transparent hover:text-[#FAF4F7]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('export')}
            className="h-8 px-4 flex items-center gap-1.5 rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Film className="w-3.5 h-3.5" />
            <span>Render</span>
          </button>
        </div>
      </header>

      {/* Mobile compact tabs */}
      <div className="flex sm:hidden items-center gap-1.5 px-3 py-2 border-b border-[#241B21] bg-[#0A080A] overflow-x-auto">
        {[
          { id: 'maps' as const, label: 'Maps' },
          { id: 'replay' as const, label: 'Replay' },
          { id: 'battle' as const, label: 'Battle' },
          { id: 'skins' as const, label: 'Skins' },
          { id: 'settings' as const, label: 'Settings' },
          { id: 'export' as const, label: 'Render' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
              activeTab === tab.id
                ? 'bg-[#F4A9C4] text-[#14090E] font-semibold'
                : 'text-[#B6A3AD] bg-[#120E11]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Live Progress Bars & Per-Task Cancel Controls */}
      <ActivityBar tasks={activityTasks} onCancelAll={cancelAllTasks} />

      {/* Main Studio Split */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        {/* Left Workbench Panel */}
        <div className="w-full lg:w-[336px] shrink-0 min-h-[240px] lg:min-h-0 max-h-[42vh] lg:max-h-none overflow-hidden border-b lg:border-b-0 lg:border-r border-[#241B21] bg-[#0A080A]">
          {activeTab === 'battle' ? (
            <BattlePanel
              beatmap={beatmap}
              battle={settings.battle ?? DEFAULT_BATTLE_SETTINGS}
              players={battlePlayers}
              leaderboardScores={apiScores}
              leaderboardLoading={isLoadingApi && apiMode === 'leaderboard'}
              onFetchLeaderboard={() => void handleLoadApiLeaderboard()}
              onChangeBattle={(next) => updateSettings({ battle: next })}
              onChangePlayers={setBattlePlayers}
            />
          ) : (
          <LeftPanel
            activeTab={activeTab}
            beatmap={beatmap}
            availableDiffs={availableDiffs}
            activeSetId={activeSetId}
            activeBeatmapId={activeBeatmapId}
            searchQuery={searchQuery}
            searchStatus={searchStatus}
            searchMirror={searchMirror}
            searchResults={searchResults}
            isSearching={isSearching}
            searchError={searchError}
            downloadingSetId={downloadingSetId}
            downloadProgress={downloadProgress}
            downloadLabel={downloadLabel}
            onSearchQueryChange={setSearchQuery}
            onSearchStatusChange={onSearchStatusChange}
            onSearchMirrorChange={onSearchMirrorChange}
            onRunSearch={onRunSearchClick}
            onCancelSearch={cancelSearch}
            onDownloadBeatmapSet={onDownloadBeatmapSetCb}
            onCancelDownload={cancelDownload}
            onSelectDiff={onSelectDiffCb}
            onUploadBeatmapFile={onUploadBeatmapFileCb}
            onLoadDemoBeatmap={onLoadDemoBeatmapCb}
            replay={replay}
            replayLookupInput={replayLookupInput}
            replayServer={replayServer}
            replayRequestSource={replayRequestSource}
            isFetchingReplay={isFetchingReplay}
            isLookingUpMap={isLookingUpMap}
            replayError={replayError}
            onReplayLookupChange={setReplayLookupInput}
            onReplayServerChange={handleReplayServerChange}
            onFetchReplayByInput={onFetchReplayByInputCb}
            onCancelReplayFetch={cancelReplayFetch}
            onUploadReplayFile={onUploadReplayFileCb}
            onClearReplay={handleClearReplay}
            onFindMapForReplay={onFindMapForReplayCb}
            apiServerMode={apiServerMode}
            onApiServerModeChange={handleApiServerModeChange}
            apiMode={apiMode}
            apiQuery={apiQuery}
            apiProfile={apiProfile}
            apiScores={apiScores}
            apiActivity={apiActivity}
            isLoadingApi={isLoadingApi}
            apiError={apiError}
            loadingScoreId={loadingScoreId}
            onApiModeChange={handleApiModeChange}
            onApiQueryChange={setApiQuery}
            onSearchApiPlayer={(v) => void handleSearchApiPlayer(v)}
            onLoadApiLeaderboard={() => void handleLoadApiLeaderboard()}
            onLoadApiActivity={() => void handleLoadApiActivity()}
            onSelectApiScore={(sc) => void handleSelectApiScore(sc)}
            activeSkin={activeSkin}
            storedSkins={storedSkins}
            isLoadingSkin={isLoadingSkin}
            downloadingSkinSlug={downloadingSkinSlug}
            skinProgress={skinProgress}
            skinMessage={skinMessage}
            onSelectPresetSkin={onSelectPresetSkinCb}
            onDownloadLibrarySkin={onDownloadLibrarySkinCb}
            onLoadOfficialSkin={onLoadOfficialSkinCb}
            onCancelSkinLoad={cancelSkinLoad}
            onUploadSkinZip={onUploadSkinZipCb}
            onSelectStoredSkin={onSelectStoredSkinCb}
            onDeleteStoredSkin={onDeleteStoredSkinCb}
            settings={settings}
            onUpdateSettings={updateSettings}
            thumbnailAssetVersion={thumbnailAssetVersion}
            onRenderThumbnailCanvas={renderThumbnailCanvasCb}
            onExportThumbnailPng={exportThumbnailPngCb}
            onOpenTab={setActiveTab}
            renderJob={renderJob}
            onStartExport={onStartExportCb}
            onCancelExport={handleCancelExport}
          />
          )}
        </div>

        {/* Center Preview Viewport + Action Bar + Timeline */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#000000]">
          {/* Action buttons + map metadata */}
          <div className="shrink-0 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 border-b border-[#241B21] bg-[#0A080A]">
            <div className="min-w-0 flex items-center gap-2 text-xs">
              {beatmap && computedDiff ? (
                <>
                  <span className="font-semibold text-[#FAF4F7] truncate max-w-[300px]">
                    {beatmap.metadata.artist} - {beatmap.metadata.title}
                  </span>
                  <span className="text-[#9A8590] hidden md:inline">·</span>
                  <span className="text-[#B6A3AD] hidden md:inline truncate max-w-[160px]">
                    {beatmap.metadata.version}
                  </span>
                  <span className="text-[#9A8590] hidden xl:inline">·</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#F4A9C4] hidden xl:inline whitespace-nowrap">
                    AR {computedDiff.ar.toFixed(1)} · CS {computedDiff.cs.toFixed(1)} · OD{' '}
                    {computedDiff.od.toFixed(1)} ·{' '}
                    {Math.round(beatmap.metadata.bpmMain * computedDiff.speedMultiplier)} BPM
                  </span>
                </>
              ) : (
                <span className="text-xs text-[#9A8590]">
                  No beatmap selected. Pick one on the left or drop a file.
                </span>
              )}
            </div>

            {/* Quick action buttons */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                disabled={!beatmap}
                onClick={togglePlay}
                className="h-8 px-3 flex items-center gap-1.5 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#FAF4F7] disabled:opacity-35 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isPlaying ? (
                  <>
                    <Pause className="w-3.5 h-3.5 text-[#F4A9C4]" />
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 text-[#F4A9C4]" />
                    <span>Play</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleLoadDemoBeatmap()}
                className="h-8 px-3 flex items-center gap-1.5 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#FAF4F7] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Disc3 className="w-3.5 h-3.5 text-[#F4A9C4]" />
                <span>Demo</span>
              </button>

              <button
                type="button"
                onClick={() => updateSettings({ useReplay: !settings.useReplay })}
                disabled={!replay}
                title={replay ? 'Toggle Auto / Replay' : 'Replay not loaded'}
                className="h-8 px-3 flex items-center gap-1.5 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#FAF4F7] disabled:opacity-35 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <User className="w-3.5 h-3.5 text-[#F4A9C4]" />
                <span>{settings.useReplay && replay ? 'Replay' : 'Auto'}</span>
              </button>

              <button
                type="button"
                disabled={isLoadingSkin}
                onClick={() => void handleLoadOfficialSkin()}
                className="h-8 px-3 hidden md:flex items-center gap-1.5 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#FAF4F7] disabled:opacity-35 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#F4A9C4]" />
                <span>Skin</span>
              </button>

              {isExportActive ? (
                <button
                  type="button"
                  onClick={handleCancelExport}
                  className="h-8 px-3 flex items-center gap-1.5 rounded-md bg-[#2A1118] hover:bg-[#3A1620] border border-[#F28B9E]/40 text-xs font-semibold text-[#F9C7D1] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Square className="w-3 h-3" />
                  <span>Cancel render</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!beatmap}
                  onClick={() => void handleStartExport()}
                  className="h-8 px-3.5 flex items-center gap-1.5 rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-xs font-semibold disabled:opacity-35 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Film className="w-3.5 h-3.5" />
                  <span>Export</span>
                </button>
              )}

              {hasCancellableTask && !isExportActive && (
                <button
                  type="button"
                  onClick={cancelAllTasks}
                  className="h-8 px-3 flex items-center gap-1.5 rounded-md bg-[#2A1118] hover:bg-[#3A1620] border border-[#F28B9E]/40 text-xs font-medium text-[#F9C7D1] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Square className="w-3 h-3" />
                  <span>Cancel</span>
                </button>
              )}
            </div>
          </div>

          {/* Canvas Viewport */}
          <div
            ref={stageWrapRef}
            className="relative flex-1 min-h-[240px] w-full flex items-center justify-center overflow-hidden bg-[#000000]"
          >
            <canvas ref={canvasRef} className="w-full h-full block" />

            {!beatmap && (
              <div className="absolute inset-0 flex items-center justify-center p-6 pointer-events-none">
                <div className="pointer-events-auto text-center space-y-4">
                  <div className="font-display text-lg font-medium text-[#FAF4F7] tracking-tight">
                    Drop <span className="font-mono text-[#F4A9C4]">.osz</span>,{' '}
                    <span className="font-mono text-[#F4A9C4]">.odr / .edr</span> or{' '}
                    <span className="font-mono text-[#F4A9C4]">.osk</span>
                  </div>
                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleLoadDemoBeatmap()}
                      className="h-9 px-4 rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Run demo
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('maps')}
                      className="h-9 px-4 flex items-center gap-1.5 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[#FAF4F7] text-xs font-medium transition-colors cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5 text-[#F4A9C4]" />
                      <span>Find beatmap</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {statusNotice && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-md bg-[#0A080A]/95 border border-[#362731] text-xs text-[#FAF4F7] pointer-events-none">
                {statusNotice}
              </div>
            )}

            {isDraggingFile && (
              <div className="absolute inset-0 bg-[#000000]/85 border-2 border-dashed border-[#F4A9C4] flex flex-col items-center justify-center gap-2 z-20 pointer-events-none">
                <Upload className="w-8 h-8 text-[#F4A9C4]" />
                <div className="text-sm font-medium text-[#FAF4F7]">
                  Drop .osz, .osu, .odr, .edr, .osr or a .osk skin
                </div>
              </div>
            )}
          </div>

          <TimelineBar
            currentTimeMs={currentTimeMs}
            durationMs={beatmap?.metadata.duration ?? 0}
            minTimeMs={activeTimeline.minTimeMs}
            maxTimeMs={activeTimeline.maxTimeMs}
            isPlaying={isPlaying}
            playbackRate={settings.playbackRate}
            musicVolume={settings.musicVolume}
            hitsoundVolume={settings.hitsoundVolume}
            strainPoints={beatmap?.strainPoints ?? EMPTY_STRAIN_POINTS}
            hasBeatmap={Boolean(beatmap)}
            onTogglePlay={togglePlay}
            onSeek={handleSeek}
            onRestart={handleRestart}
            onChangeRate={onChangeRateCb}
            onChangeMusicVolume={onChangeMusicVolumeCb}
            onChangeHitsoundVolume={onChangeHitsoundVolumeCb}
          />
        </main>
      </div>
    </div>
  );
}
