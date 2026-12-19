import { useCallback, useEffect, useRef, useState } from 'react';
import { Upload, Search, Film } from 'lucide-react';
import { AudioEngine } from './engine/audioEngine';
import {
  buildBeatmapFromOsz,
  computeDifficulty,
  createDemoBeatmap,
  parseOsuBeatmap,
  unpackOsz,
  type UnpackedOsz,
} from './engine/osuParser';
import { OsuReplayRenderer } from './engine/renderer';
import { parseOdrReplay, parseReplayFile } from './engine/replayParser';
import {
  createProceduralSkin,
  deleteStoredSkin,
  importCustomSkinZip,
  listStoredSkins,
  loadOfficialOsuDroidSkin,
  loadStoredSkin,
} from './engine/skinManager';
import { exportReplayVideo } from './engine/videoExporter';
import { LeftPanel } from './components/LeftPanel';
import { TimelineBar } from './components/TimelineBar';
import type {
  ActiveSidebarTab,
  BeatmapData,
  BeatmapDiffOption,
  MirrorBeatmapSet,
  RenderJobState,
  RenderSettings,
  ReplayData,
  SkinAssets,
  StoredSkinMeta,
} from './types/osu';

const STORAGE_SETTINGS_KEY = 'osudroid_studio_settings_v1';

const DEFAULT_SETTINGS: RenderSettings = {
  backgroundDim: 0.72,
  cursorSize: 1.0,
  cursorTrailLength: 22,
  showHud: true,
  showKeyOverlay: true,
  showHitErrorBar: true,
  showStrainOverlay: true,
  showFollowPoints: true,
  showHitBursts: true,
  showTouchRipples: true,
  snakingSliders: true,
  musicVolume: 0.65,
  hitsoundVolume: 0.75,
  playbackRate: 1.0,
  mods: [],
  useReplay: true,
  exportWidth: 1920,
  exportHeight: 1080,
  exportFps: 60,
  exportBitrateMbps: 14,
  exportAspect: '16:9',
  exportFormat: 'auto',
  exportIncludeAudio: true,
};

function loadInitialSettings(): RenderSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<RenderSettings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveSidebarTab>('maps');
  const [settings, setSettings] = useState<RenderSettings>(loadInitialSettings);

  // Beatmap & Replay state (both optional!)
  const [beatmap, setBeatmap] = useState<BeatmapData | null>(null);
  const [unpackedOsz, setUnpackedOsz] = useState<UnpackedOsz | null>(null);
  const [availableDiffs, setAvailableDiffs] = useState<BeatmapDiffOption[]>([]);
  const [replay, setReplay] = useState<ReplayData | null>(null);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchStatus, setSearchStatus] = useState('ranked');
  const [searchMirror, setSearchMirror] = useState('auto');
  const [searchResults, setSearchResults] = useState<MirrorBeatmapSet[]>([]);
  const [searchSource, setSearchSource] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [downloadingSetId, setDownloadingSetId] = useState<number | null>(null);

  // Replay lookup state
  const [replayLookupInput, setReplayLookupInput] = useState('');
  const [isFetchingReplay, setIsFetchingReplay] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);

  // Skins state
  const [activeSkin, setActiveSkin] = useState<SkinAssets>(() => createProceduralSkin());
  const [storedSkins, setStoredSkins] = useState<StoredSkinMeta[]>([]);
  const [isLoadingSkin, setIsLoadingSkin] = useState(false);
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

  // Persistent engine refs
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<AudioEngine | null>(null);
  const rendererRef = useRef<OsuReplayRenderer | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const settingsRef = useRef(settings);
  const beatmapRef = useRef(beatmap);
  const replayRef = useRef(replay);
  const isPlayingRef = useRef(isPlaying);
  const currentTimeRef = useRef(currentTimeMs);

  settingsRef.current = settings;
  beatmapRef.current = beatmap;
  replayRef.current = replay;
  isPlayingRef.current = isPlaying;
  currentTimeRef.current = currentTimeMs;

  // Persist user studio settings
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // ignore quota errors
    }
  }, [settings]);

  // Initialize engine instances once
  useEffect(() => {
    const audio = new AudioEngine();
    const renderer = new OsuReplayRenderer(activeSkin);
    audioRef.current = audio;
    rendererRef.current = renderer;

    void listStoredSkins().then(setStoredSkins);

    // Subtle toast helper timeout cleanup handled on demand
    return () => {
      audio.dispose();
      exportAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load initial popular beatmap list from mirrors on mount
  const runSearch = useCallback(
    async (override?: { q?: string; status?: string; mirror?: string }) => {
      const q = override?.q ?? searchQuery;
      const status = override?.status ?? searchStatus;
      const mirror = override?.mirror ?? searchMirror;

      setIsSearching(true);
      setSearchError(null);
      try {
        const params = new URLSearchParams({ q, status, mirror });
        const res = await fetch(`/api/maps/search?${params.toString()}`);
        const data = (await res.json()) as {
          results?: MirrorBeatmapSet[];
          source?: string;
          error?: string;
        };
        if (!res.ok) {
          setSearchError(data.error || 'Не удалось получить карты с зеркал.');
          setSearchResults([]);
        } else {
          setSearchResults(Array.isArray(data.results) ? data.results : []);
          setSearchSource(data.source || mirror);
        }
      } catch {
        setSearchError('Сервер поиска временно недоступен.');
      } finally {
        setIsSearching(false);
      }
    },
    [searchQuery, searchStatus, searchMirror],
  );

  useEffect(() => {
    void runSearch({ q: '', status: 'ranked', mirror: 'auto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flashNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => {
      setStatusNotice((prev) => (prev === msg ? null : prev));
    }, 3600);
  }, []);

  const updateSettings = useCallback((patch: Partial<RenderSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      if (patch.musicVolume !== undefined || patch.hitsoundVolume !== undefined) {
        audioRef.current?.setVolumes(next.musicVolume, next.hitsoundVolume);
      }
      if (patch.playbackRate !== undefined || patch.mods !== undefined) {
        const modSpeed =
          next.mods.includes('DT') || next.mods.includes('NC')
            ? 1.5
            : next.mods.includes('HT')
              ? 0.75
              : 1.0;
        audioRef.current?.setPlaybackRate(next.playbackRate * modSpeed);
      }
      if (
        patch.mods !== undefined ||
        patch.useReplay !== undefined
      ) {
        rendererRef.current?.recomputeModState(next);
      }
      return next;
    });
  }, []);

  // Activate a decoded beatmap into renderer & audio
  const activateBeatmap = useCallback(
    async (map: BeatmapData, autoStart = false) => {
      if (audioRef.current) {
        audioRef.current.pause();
      }
      setIsPlaying(false);
      setBeatmap(map);
      setCurrentTimeMs(0);
      currentTimeRef.current = 0;

      rendererRef.current?.setBeatmap(map, settingsRef.current);
      if (audioRef.current) {
        await audioRef.current.loadBeatmapAudio(map);
        const musicDur = audioRef.current.getMusicDurationMs();
        if (musicDur > map.metadata.duration) {
          map.metadata.duration = musicDur;
        }
        const modSpeed =
          settingsRef.current.mods.includes('DT') || settingsRef.current.mods.includes('NC')
            ? 1.5
            : settingsRef.current.mods.includes('HT')
              ? 0.75
              : 1.0;
        audioRef.current.setVolumes(settingsRef.current.musicVolume, settingsRef.current.hitsoundVolume);
        audioRef.current.setPlaybackRate(settingsRef.current.playbackRate * modSpeed);
      }

      if (autoStart) {
        audioRef.current?.play(0);
        setIsPlaying(true);
      }
    },
    [],
  );

  // Sync skin updates into renderer and audio
  const applySkin = useCallback(async (skin: SkinAssets) => {
    setActiveSkin(skin);
    rendererRef.current?.setSkin(skin);
    if (audioRef.current) {
      await audioRef.current.loadSkinSounds(skin);
    }
  }, []);

  // Download .osz from mirrors with automatic fallback
  const downloadBeatmapSet = useCallback(
    async (set: MirrorBeatmapSet, preferDiffId?: number, matchMd5?: string) => {
      setDownloadingSetId(set.id);
      setSearchError(null);
      try {
        const res = await fetch(`/api/maps/download/${set.id}`);
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        const osz = unpackOsz(bytes);
        if (osz.diffs.length === 0) {
          throw new Error('В архиве не найдены файлы .osu.');
        }
        setUnpackedOsz(osz);
        setAvailableDiffs(osz.diffs);

        let targetDiff = osz.diffs[osz.diffs.length - 1];
        if (matchMd5) {
          const found = osz.diffs.find((d) => d.md5.toLowerCase() === matchMd5.toLowerCase());
          if (found) targetDiff = found;
        } else if (preferDiffId) {
          const diffObj = set.beatmaps.find((b) => b.id === preferDiffId);
          if (diffObj?.checksum) {
            const found = osz.diffs.find((d) => d.md5.toLowerCase() === diffObj.checksum!.toLowerCase());
            if (found) targetDiff = found;
          } else if (diffObj) {
            const found = osz.diffs.find((d) => d.version === diffObj.version);
            if (found) targetDiff = found;
          }
        }

        const built = buildBeatmapFromOsz(osz, targetDiff);
        await activateBeatmap(built, false);
        flashNotice(`Загружена карта: ${built.metadata.title} [${built.metadata.version}]`);
      } catch (err) {
        setSearchError(
          err instanceof Error ? err.message : 'Не удалось скачать архив .osz.',
        );
      } finally {
        setDownloadingSetId(null);
      }
    },
    [activateBeatmap, flashNotice],
  );

  // Auto-lookup matching beatmap from a replay's MD5 / beatmapId
  const autoFindMapForReplay = useCallback(
    async (parsed: ReplayData, externalBeatmapId?: number) => {
      if (beatmapRef.current?.metadata.md5.toLowerCase() === parsed.beatmapMd5.toLowerCase()) {
        return;
      }
      if (!parsed.beatmapMd5 && !externalBeatmapId) return;

      flashNotice('Поиск карты для реплея на зеркалах...');
      try {
        const params = new URLSearchParams();
        if (parsed.beatmapMd5) params.set('md5', parsed.beatmapMd5);
        if (externalBeatmapId) params.set('beatmapId', String(externalBeatmapId));
        const res = await fetch(`/api/maps/lookup?${params.toString()}`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          beatmapset?: MirrorBeatmapSet;
          beatmapId?: number;
        };
        if (data.beatmapset) {
          await downloadBeatmapSet(data.beatmapset, data.beatmapId, parsed.beatmapMd5);
        }
      } catch {
        // Non-fatal; user can load map manually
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
          if (osz.diffs.length === 0) throw new Error('В архиве нет файлов .osu.');
          setUnpackedOsz(osz);
          setAvailableDiffs(osz.diffs);
          const built = buildBeatmapFromOsz(osz, osz.diffs[osz.diffs.length - 1]);
          await activateBeatmap(built, false);
          flashNotice(`Импортирована карта: ${built.metadata.title}`);
        } else if (lower.endsWith('.osu')) {
          const text = await file.text();
          setUnpackedOsz(null);
          setAvailableDiffs([]);
          const map = parseOsuBeatmap(text);
          await activateBeatmap(map, false);
          flashNotice(`Открыт файл: ${map.metadata.title} [${map.metadata.version}]`);
        }
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : 'Ошибка разбора файла карты.');
      }
    },
    [activateBeatmap, flashNotice],
  );

  const handleLoadDemoBeatmap = useCallback(async () => {
    setUnpackedOsz(null);
    setAvailableDiffs([]);
    const demo = createDemoBeatmap();
    await activateBeatmap(demo, true);
    flashNotice('Запущен демонстрационный паттерн');
  }, [activateBeatmap, flashNotice]);

  const handleFetchReplayByInput = useCallback(async () => {
    const trimmed = replayLookupInput.trim();
    if (!trimmed) return;
    setIsFetchingReplay(true);
    setReplayError(null);
    try {
      const res = await fetch(`/api/replays/fetch?input=${encodeURIComponent(trimmed)}`);
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Не удалось загрузить реплей.');
      }
      const metaRaw = res.headers.get('X-Score-Meta');
      let extMeta: {
        id?: string;
        username?: string;
        hash?: string;
        beatmapId?: number;
        score?: number;
        combo?: number;
        accuracy?: number;
        mods?: string;
      } | undefined;
      if (metaRaw) {
        try {
          extMeta = JSON.parse(atob(metaRaw)) as typeof extMeta;
        } catch {
          extMeta = undefined;
        }
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      const parsed = parseOdrReplay(bytes, `Score #${extMeta?.id ?? trimmed}`, extMeta);
      setReplay(parsed);
      rendererRef.current?.setReplay(parsed, {
        ...settingsRef.current,
        useReplay: true,
        mods: parsed.mods.length > 0 ? parsed.mods : settingsRef.current.mods,
      });
      updateSettings({
        useReplay: true,
        ...(parsed.mods.length > 0 ? { mods: parsed.mods } : {}),
      });
      flashNotice(`Загружен реплей: ${parsed.playerName}`);
      await autoFindMapForReplay(parsed, extMeta?.beatmapId);
    } catch (err) {
      setReplayError(err instanceof Error ? err.message : 'Ошибка загрузки реплея.');
    } finally {
      setIsFetchingReplay(false);
    }
  }, [replayLookupInput, updateSettings, autoFindMapForReplay, flashNotice]);

  const handleUploadReplayFile = useCallback(
    async (file: File) => {
      setReplayError(null);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const parsed = parseReplayFile(bytes, file.name);
        setReplay(parsed);
        const nextMods = parsed.mods.length > 0 ? parsed.mods : settingsRef.current.mods;
        rendererRef.current?.setReplay(parsed, {
          ...settingsRef.current,
          useReplay: true,
          mods: nextMods,
        });
        updateSettings({ useReplay: true, mods: nextMods });
        flashNotice(`Реплей: ${parsed.playerName}`);
        await autoFindMapForReplay(parsed);
      } catch (err) {
        setReplayError(err instanceof Error ? err.message : 'Не удалось прочитать файл реплея.');
      }
    },
    [updateSettings, autoFindMapForReplay, flashNotice],
  );

  const handleClearReplay = useCallback(() => {
    setReplay(null);
    rendererRef.current?.setReplay(null, settingsRef.current);
    updateSettings({ useReplay: false });
  }, [updateSettings]);

  const handleLoadOfficialSkin = useCallback(async () => {
    setIsLoadingSkin(true);
    setSkinMessage(null);
    setSkinProgress({ loaded: 0, total: 1 });
    try {
      const skin = await loadOfficialOsuDroidSkin((loaded, total) => {
        setSkinProgress({ loaded, total });
      });
      await applySkin(skin);
      setSkinMessage(
        skin.loadedImageCount > 0 || skin.loadedSoundCount > 0
          ? `Загружено: ${skin.loadedImageCount} текстур, ${skin.loadedSoundCount} звуков из osudroid/osu-droid.`
          : 'GitHub недоступен — используется встроенный векторный рендер.',
      );
    } catch {
      setSkinMessage('Не удалось загрузить ассеты из репозитория.');
    } finally {
      setIsLoadingSkin(false);
    }
  }, [applySkin]);

  const handleUploadSkinZip = useCallback(
    async (file: File) => {
      setIsLoadingSkin(true);
      setSkinMessage(null);
      try {
        const skin = await importCustomSkinZip(file);
        await applySkin(skin);
        const list = await listStoredSkins();
        setStoredSkins(list);
        setSkinMessage(`Импортирован скин «${skin.name}» (${skin.loadedImageCount} текстур).`);
      } catch {
        setSkinMessage('Не удалось распаковать архив скина (.zip / .osk).');
      } finally {
        setIsLoadingSkin(false);
      }
    },
    [applySkin],
  );

  const handleSelectStoredSkin = useCallback(
    async (id: string) => {
      setIsLoadingSkin(true);
      try {
        const loaded = await loadStoredSkin(id);
        if (loaded) {
          await applySkin(loaded);
          setSkinMessage(`Активен скин «${loaded.name}».`);
        }
      } finally {
        setIsLoadingSkin(false);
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

  const togglePlay = useCallback(() => {
    if (!beatmapRef.current || !audioRef.current) return;
    if (isPlayingRef.current) {
      const pausedAt = audioRef.current.pause();
      setCurrentTimeMs(pausedAt);
      currentTimeRef.current = pausedAt;
      setIsPlaying(false);
    } else {
      let startAt = currentTimeRef.current;
      if (startAt >= beatmapRef.current.metadata.duration - 100) startAt = 0;
      audioRef.current.play(startAt);
      setIsPlaying(true);
    }
  }, []);

  const handleSeek = useCallback((timeMs: number) => {
    const clamped = Math.max(0, Math.min(beatmapRef.current?.metadata.duration ?? 0, timeMs));
    audioRef.current?.seek(clamped);
    rendererRef.current?.resetEphemeral();
    currentTimeRef.current = clamped;
    setCurrentTimeMs(clamped);
  }, []);

  const handleRestart = useCallback(() => {
    handleSeek(0);
    if (!isPlayingRef.current && beatmapRef.current && audioRef.current) {
      audioRef.current.play(0);
      setIsPlaying(true);
    }
  }, [handleSeek]);

  // Real Video Export handler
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
      await exportReplayVideo({
        map,
        replay: replayRef.current,
        skin: activeSkin,
        settings: settingsRef.current,
        audioEngine: audio,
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
        error: err instanceof Error ? err.message : 'Ошибка во время кодирования видео.',
      });
    } finally {
      exportAbortRef.current = null;
    }
  }, [activeSkin, renderJob.outputUrl]);

  const handleCancelExport = useCallback(() => {
    exportAbortRef.current?.abort();
  }, []);

  // Drag & drop across main canvas (supports .osz, .osu, .odr, .osr, .osk, .zip)
  const handleDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDraggingFile(false);
      const files = Array.from(e.dataTransfer.files);
      for (const f of files) {
        const lower = f.name.toLowerCase();
        if (lower.endsWith('.osz') || lower.endsWith('.osu')) {
          await handleUploadBeatmapFile(f);
        } else if (lower.endsWith('.odr') || lower.endsWith('.osr')) {
          await handleUploadReplayFile(f);
        } else if (lower.endsWith('.osk') || lower.endsWith('.zip')) {
          await handleUploadSkinZip(f);
        }
      }
    },
    [handleUploadBeatmapFile, handleUploadReplayFile, handleUploadSkinZip],
  );

  // Keyboard shortcuts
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
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, handleSeek, updateSettings]);

  // Primary real-time preview animation loop
  useEffect(() => {
    let rafId = 0;
    let lastUiSync = 0;

    const frame = (now: number) => {
      const canvas = canvasRef.current;
      const wrap = stageWrapRef.current;
      const renderer = rendererRef.current;
      const audio = audioRef.current;

      if (canvas && wrap && renderer) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const rect = wrap.getBoundingClientRect();
        const w = Math.max(320, Math.round(rect.width * dpr));
        const h = Math.max(180, Math.round(rect.height * dpr));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }

        let tMs = currentTimeRef.current;
        if (isPlayingRef.current && audio && beatmapRef.current) {
          tMs = audio.getCurrentMapTimeMs();
          audio.tickHitsounds(tMs, 70);
          if (tMs >= beatmapRef.current.metadata.duration) {
            audio.pause();
            tMs = beatmapRef.current.metadata.duration;
            isPlayingRef.current = false;
            setIsPlaying(false);
          }
          currentTimeRef.current = tMs;
          if (now - lastUiSync > 50) {
            setCurrentTimeMs(tMs);
            lastUiSync = now;
          }
        }

        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          renderer.renderFrame(ctx, w, h, tMs, settingsRef.current);
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const computedDiff = beatmap ? computeDifficulty(beatmap.metadata, settings.mods) : null;

  return (
    <div
      className="h-screen w-screen flex flex-col bg-[#0B0E14] text-[#E6EBF5] overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFile(false);
      }}
      onDrop={handleDrop}
    >
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="h-14 shrink-0 px-5 flex items-center justify-between gap-8 border-b border-[#232C3D] bg-[#0B0E14]">
        {/* Zone 1: Single wordmark */}
        <div className="font-[Plus_Jakarta_Sans] text-[15px] font-bold tracking-tight text-[#E6EBF5] whitespace-nowrap shrink-0">
          osu!droid Replay Studio
        </div>

        {/* Zone 2: 4 clean single-line navigation links */}
        <nav className="hidden sm:flex items-center gap-6 text-sm font-medium">
          {[
            { id: 'maps' as const, label: 'Поиск карт' },
            { id: 'replay' as const, label: 'Реплей' },
            { id: 'skins' as const, label: 'Скины' },
            { id: 'settings' as const, label: 'Настройки' },
          ].map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`py-1 text-sm transition-colors whitespace-nowrap shrink-0 border-b-2 cursor-pointer ${
                  active
                    ? 'text-[#E6EBF5] border-[#E84A7F]'
                    : 'text-[#8E9BB2] border-transparent hover:text-[#E6EBF5]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary CTA */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('export')}
            className="h-9 px-4 flex items-center gap-2 rounded-md bg-[#E84A7F] hover:bg-[#F25B8E] text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Film className="w-3.5 h-3.5" />
            <span>Рендер видео</span>
          </button>
        </div>
      </header>

      {/* Mobile compact tabs */}
      <div className="flex sm:hidden items-center gap-1 px-3 py-2 border-b border-[#232C3D] bg-[#121721] overflow-x-auto">
        {[
          { id: 'maps' as const, label: 'Карты' },
          { id: 'replay' as const, label: 'Реплей' },
          { id: 'skins' as const, label: 'Скины' },
          { id: 'settings' as const, label: 'Настройки' },
          { id: 'export' as const, label: 'Экспорт' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3 py-1.5 rounded text-xs font-medium whitespace-nowrap shrink-0 ${
              activeTab === tab.id
                ? 'bg-[#E84A7F] text-white'
                : 'text-[#8E9BB2] bg-[#0B0E14]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Main studio split */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        {/* Left workbench panel */}
        <div className="w-full lg:w-[360px] shrink-0 min-h-[260px] lg:min-h-0 max-h-[42vh] lg:max-h-none overflow-hidden">
          <LeftPanel
            activeTab={activeTab}
            beatmap={beatmap}
            availableDiffs={availableDiffs}
            searchQuery={searchQuery}
            searchStatus={searchStatus}
            searchMirror={searchMirror}
            searchResults={searchResults}
            searchSource={searchSource}
            isSearching={isSearching}
            searchError={searchError}
            downloadingSetId={downloadingSetId}
            onSearchQueryChange={setSearchQuery}
            onSearchStatusChange={(s) => {
              setSearchStatus(s);
              void runSearch({ status: s });
            }}
            onSearchMirrorChange={(m) => {
              setSearchMirror(m);
              void runSearch({ mirror: m });
            }}
            onRunSearch={() => void runSearch()}
            onDownloadBeatmapSet={(set, id) => void downloadBeatmapSet(set, id)}
            onSelectDiff={(d) => void selectDiff(d)}
            onUploadBeatmapFile={(f) => void handleUploadBeatmapFile(f)}
            onLoadDemoBeatmap={() => void handleLoadDemoBeatmap()}
            replay={replay}
            replayLookupInput={replayLookupInput}
            isFetchingReplay={isFetchingReplay}
            replayError={replayError}
            onReplayLookupChange={setReplayLookupInput}
            onFetchReplayByInput={() => void handleFetchReplayByInput()}
            onUploadReplayFile={(f) => void handleUploadReplayFile(f)}
            onClearReplay={handleClearReplay}
            activeSkin={activeSkin}
            storedSkins={storedSkins}
            isLoadingSkin={isLoadingSkin}
            skinProgress={skinProgress}
            skinMessage={skinMessage}
            onLoadOfficialSkin={() => void handleLoadOfficialSkin()}
            onUseProceduralSkin={() => void applySkin(createProceduralSkin())}
            onUploadSkinZip={(f) => void handleUploadSkinZip(f)}
            onSelectStoredSkin={(id) => void handleSelectStoredSkin(id)}
            onDeleteStoredSkin={(id) => void handleDeleteStoredSkin(id)}
            settings={settings}
            onUpdateSettings={updateSettings}
            renderJob={renderJob}
            onStartExport={() => void handleStartExport()}
            onCancelExport={handleCancelExport}
          />
        </div>

        {/* Center Preview Viewport + Timeline */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#080B10]">
          {/* Quiet metadata strip above canvas */}
          <div className="shrink-0 h-11 px-4 flex items-center justify-between gap-4 border-b border-[#232C3D] bg-[#0B0E14]">
            {beatmap && computedDiff ? (
              <div className="min-w-0 flex items-center gap-2 text-xs truncate">
                <span className="font-semibold text-[#E6EBF5] truncate">
                  {beatmap.metadata.artist} — {beatmap.metadata.title}
                </span>
                <span className="text-[#64728A] hidden md:inline">·</span>
                <span className="text-[#8E9BB2] hidden md:inline truncate">
                  {beatmap.metadata.version}
                </span>
              </div>
            ) : (
              <span className="text-xs text-[#64728A]">
                Выбери карту слева или перетащи .osz / .osu / .odr файл
              </span>
            )}

            {beatmap && computedDiff && (
              <div className="shrink-0 font-mono text-[11px] tabular-nums text-[#8E9BB2] whitespace-nowrap">
                AR {computedDiff.ar.toFixed(1)} · CS {computedDiff.cs.toFixed(1)} · OD{' '}
                {computedDiff.od.toFixed(1)} · {Math.round(beatmap.metadata.bpmMain * computedDiff.speedMultiplier)} BPM
              </div>
            )}
          </div>

          {/* Canvas viewport */}
          <div
            ref={stageWrapRef}
            className="relative flex-1 min-h-[240px] w-full flex items-center justify-center overflow-hidden bg-[#080B10]"
          >
            <canvas ref={canvasRef} className="w-full h-full block" />

            {/* Empty state overlay when no beatmap loaded */}
            {!beatmap && (
              <div className="absolute inset-0 flex items-center justify-center p-6 pointer-events-none">
                <div className="pointer-events-auto max-w-md text-center space-y-4">
                  <h1 className="font-[Plus_Jakarta_Sans] text-2xl font-semibold text-[#E6EBF5] tracking-tight text-balance">
                    Студия рендеринга реплеев osu!droid
                  </h1>
                  <p className="text-sm text-[#8E9BB2] leading-relaxed">
                    Найди карту через зеркала слева, вставь Score ID реплея или перетащи файлы{' '}
                    <span className="font-mono text-[#E6EBF5]">.osz</span>,{' '}
                    <span className="font-mono text-[#E6EBF5]">.osu</span>,{' '}
                    <span className="font-mono text-[#E6EBF5]">.odr</span> и{' '}
                    <span className="font-mono text-[#E6EBF5]">.osk</span> прямо на сцену.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleLoadDemoBeatmap()}
                      className="h-10 px-5 rounded-md bg-[#E84A7F] hover:bg-[#F25B8E] text-white text-sm font-medium transition-colors cursor-pointer"
                    >
                      Открыть демо-паттерн
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('maps')}
                      className="h-10 px-4 flex items-center gap-2 rounded-md bg-[#121721] hover:bg-[#181F2C] border border-[#232C3D] text-sm font-medium text-[#E6EBF5] transition-colors cursor-pointer"
                    >
                      <Search className="w-4 h-4" />
                      <span>Поиск карт</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Status toast */}
            {statusNotice && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-md bg-[#121721]/95 border border-[#232C3D] text-xs text-[#E6EBF5] pointer-events-none">
                {statusNotice}
              </div>
            )}

            {/* Drag overlay */}
            {isDraggingFile && (
              <div className="absolute inset-0 bg-[#0B0E14]/85 border-2 border-dashed border-[#E84A7F] flex flex-col items-center justify-center gap-2 z-20 pointer-events-none">
                <Upload className="w-8 h-8 text-[#E84A7F]" />
                <div className="text-sm font-medium text-[#E6EBF5]">
                  Отпусти .osz, .osu, .odr, .osr или .osk скин
                </div>
              </div>
            )}
          </div>

          {/* Interactive timeline & playback controls */}
          <TimelineBar
            currentTimeMs={currentTimeMs}
            durationMs={beatmap?.metadata.duration ?? 0}
            isPlaying={isPlaying}
            playbackRate={settings.playbackRate}
            musicVolume={settings.musicVolume}
            hitsoundVolume={settings.hitsoundVolume}
            strainPoints={beatmap?.strainPoints ?? new Array(100).fill(0.08)}
            hasBeatmap={Boolean(beatmap)}
            onTogglePlay={togglePlay}
            onSeek={handleSeek}
            onRestart={handleRestart}
            onChangeRate={(r) => updateSettings({ playbackRate: r })}
            onChangeMusicVolume={(v) => updateSettings({ musicVolume: v })}
            onChangeHitsoundVolume={(v) => updateSettings({ hitsoundVolume: v })}
          />
        </main>
      </div>
    </div>
  );
}
