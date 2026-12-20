import { memo, useRef, useState } from 'react';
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
  Sparkles,
  RefreshCw,
  X,
  Bot,
  Copy,
  Trophy,
  Activity,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type {
  ActiveSidebarTab,
  BeatmapData,
  BeatmapDiffOption,
  MirrorBeatmapSet,
  ModKey,
  OsuDroidApiProfile,
  OsuDroidApiScore,
  RenderJobState,
  RenderSettings,
  ReplayData,
  SkinAssets,
  StoredSkinMeta,
} from '../types/osu';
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
  isFetchingReplay: boolean;
  isLookingUpMap: boolean;
  replayError: string | null;
  onReplayLookupChange: (val: string) => void;
  onFetchReplayByInput: () => void;
  onCancelReplayFetch: () => void;
  onUploadReplayFile: (file: File) => void;
  onClearReplay: () => void;
  onFindMapForReplay: () => void;
  // osu!droid API v2 replay picker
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
  skinProgress: { loaded: number; total: number } | null;
  skinMessage: string | null;
  onLoadOfficialSkin: () => void;
  onCancelSkinLoad: () => void;
  onUploadSkinZip: (file: File) => void;
  onSelectStoredSkin: (id: string) => void;
  onDeleteStoredSkin: (id: string) => void;
  // Render settings
  settings: RenderSettings;
  onUpdateSettings: (patch: Partial<RenderSettings>) => void;
  // Export job
  renderJob: RenderJobState;
  onStartExport: () => void;
  onCancelExport: () => void;
}

const MOD_LIST: Array<{ key: ModKey; label: string }> = [
  { key: 'HD', label: 'HD' },
  { key: 'HR', label: 'HR' },
  { key: 'DT', label: 'DT' },
  { key: 'NC', label: 'NC' },
  { key: 'EZ', label: 'EZ' },
  { key: 'HT', label: 'HT' },
  { key: 'FL', label: 'FL' },
  { key: 'NF', label: 'NF' },
];

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 МБ';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export const LeftPanel = memo(function LeftPanel(props: LeftPanelProps) {
  const { activeTab, settings, onUpdateSettings } = props;
  const mapInputRef = useRef<HTMLInputElement | null>(null);
  const replayInputRef = useRef<HTMLInputElement | null>(null);
  const skinInputRef = useRef<HTMLInputElement | null>(null);
  const [failedCovers, setFailedCovers] = useState<Set<number>>(new Set());
  const [showBotPanel, setShowBotPanel] = useState(false);
  const [botFramework, setBotFramework] = useState<'discord' | 'telegram'>('telegram');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    });
  };

  const toggleMod = (mod: ModKey) => {
    const next = new Set(settings.mods);
    if (next.has(mod)) {
      next.delete(mod);
    } else {
      if (mod === 'HR') next.delete('EZ');
      if (mod === 'EZ') next.delete('HR');
      if (mod === 'DT') {
        next.delete('HT');
        next.delete('NC');
      }
      if (mod === 'NC') {
        next.delete('HT');
        next.delete('DT');
      }
      if (mod === 'HT') {
        next.delete('DT');
        next.delete('NC');
      }
      next.add(mod);
    }
    onUpdateSettings({ mods: Array.from(next) });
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
    <aside className="flex flex-col h-full bg-[#0A080A] border-r border-[#241B21] overflow-hidden">
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
        {/* ================= MAPS TAB ================= */}
        {activeTab === 'maps' && (
          <>
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                Карты
              </h2>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  props.onRunSearch();
                }}
                className="flex gap-2"
              >
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 text-[#7A6771] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={props.searchQuery}
                    onChange={(e) => props.onSearchQueryChange(e.target.value)}
                    placeholder="Название, артист, маппер..."
                    className="w-full h-9 pl-8 pr-3 rounded-md bg-[#000000] border border-[#241B21] text-xs text-[#FAF4F7] placeholder:text-[#7A6771] focus:outline-none focus:border-[#F4A9C4]"
                  />
                </div>
                {props.isSearching ? (
                  <button
                    type="button"
                    onClick={props.onCancelSearch}
                    className="h-9 px-3 flex items-center gap-1 rounded-md bg-[#1A1217] hover:bg-[#2A1A23] border border-[#362731] text-xs font-medium text-[#FAF4F7] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5 text-[#F28B9E]" />
                    <span>Стоп</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="h-9 px-3.5 rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    Найти
                  </button>
                )}
              </form>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
                  {[
                    { id: 'ranked', label: 'Ranked' },
                    { id: 'loved', label: 'Loved' },
                    { id: 'all', label: 'Все' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => props.onSearchStatusChange(item.id)}
                      className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        props.searchStatus === item.id
                          ? 'bg-[#26161E] text-[#F4A9C4]'
                          : 'text-[#7A6771] hover:text-[#FAF4F7]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <select
                  value={props.searchMirror}
                  onChange={(e) => props.onSearchMirrorChange(e.target.value)}
                  aria-label="Зеркало карт"
                  className="h-7 px-2 rounded-md bg-[#000000] border border-[#241B21] text-[11px] text-[#B6A3AD] focus:outline-none focus:border-[#F4A9C4]"
                >
                  <option value="auto">Авто</option>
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
                  <span>Загрузить .osz / .osu</span>
                </button>
                <button
                  type="button"
                  onClick={props.onLoadDemoBeatmap}
                  title="Загрузить встроенную тестовую карту"
                  className="h-9 px-2.5 flex items-center justify-center gap-1.5 rounded-md bg-[#000000] hover:bg-[#120E12] border border-[#241B21] text-xs text-[#B6A3AD] hover:text-[#FAF4F7] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#F4A9C4]" />
                  <span>Демо</span>
                </button>
              </div>

              {/* Active beatmap download progress bar */}
              {props.downloadingSetId !== null && (
                <div className="rounded-md bg-[#000000] border border-[#362731] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-[#FAF4F7] truncate">{props.downloadLabel || 'Скачивание .osz…'}</span>
                    <button
                      type="button"
                      onClick={props.onCancelDownload}
                      className="text-[11px] font-medium text-[#F4A9C4] hover:text-[#F9C1D5] whitespace-nowrap cursor-pointer"
                    >
                      Отмена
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
                  Сложность ({props.availableDiffs.length})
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
                        <div className="text-[11px] font-mono tabular-nums text-[#7A6771] mt-0.5">
                          AR {diff.ar.toFixed(1)} · CS {diff.cs.toFixed(1)} · OD {diff.od.toFixed(1)} ·{' '}
                          {diff.hitObjectCount} нот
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
                <div className="py-6 text-center text-xs text-[#7A6771]">
                  Ничего не найдено. Попробуй другой запрос или зеркало.
                </div>
              )}

              {props.searchResults.map((set) => {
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
                    <div className="px-3 py-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums text-[#7A6771]">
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
            </div>
          </>
        )}

        {/* ================= REPLAY TAB ================= */}
        {activeTab === 'replay' && (
          <>
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                Реплей
              </h2>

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
                  placeholder="Score ID или ссылка osudroid.moe"
                  className="flex-1 min-w-0 h-9 px-3 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] placeholder:text-[#7A6771] placeholder:font-sans focus:outline-none focus:border-[#F4A9C4]"
                />
                {props.isFetchingReplay ? (
                  <button
                    type="button"
                    onClick={props.onCancelReplayFetch}
                    className="h-9 px-3 flex items-center gap-1 rounded-md bg-[#1A1217] hover:bg-[#2A1A23] border border-[#362731] text-xs font-medium text-[#FAF4F7] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5 text-[#F28B9E]" />
                    <span>Стоп</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="h-9 px-3.5 rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    Загрузить
                  </button>
                )}
              </form>

              <input
                ref={replayInputRef}
                type="file"
                accept=".odr,.osr"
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
                <span>Открыть .odr / .osr файл</span>
              </button>

              {props.replayError && (
                <div className="flex items-start gap-2 p-3 rounded-md bg-[#2A1118] border border-[#F28B9E]/30 text-xs text-[#F9C7D1]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#F28B9E]" />
                  <span>{props.replayError}</span>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-[#241B21] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#B6A3AD]">Режим курсора</span>
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ useReplay: false })}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                      !settings.useReplay || !props.replay
                        ? 'bg-[#26161E] text-[#F4A9C4]'
                        : 'text-[#7A6771] hover:text-[#FAF4F7]'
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
                        : 'text-[#7A6771] hover:text-[#FAF4F7]'
                    }`}
                  >
                    Реплей
                  </button>
                </div>
              </div>

              {props.replay ? (
                <div className="rounded-md bg-[#000000] border border-[#241B21] p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#FAF4F7] truncate">
                        {props.replay.playerName}
                      </div>
                      <div className="text-[11px] text-[#7A6771] truncate mt-0.5">
                        {props.replay.format.toUpperCase()} v{props.replay.version} · {props.replay.sourceLabel}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={props.onClearReplay}
                      aria-label="Убрать реплей"
                      className="p-1.5 rounded text-[#7A6771] hover:text-[#F28B9E] hover:bg-[#1A1217] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-y-2 gap-x-3 text-xs pt-2 border-t border-[#241B21]">
                    <div>
                      <div className="text-[11px] text-[#7A6771]">Счёт</div>
                      <div className="font-mono tabular-nums text-[#FAF4F7]">
                        {props.replay.stats.score.toLocaleString('ru-RU')}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#7A6771]">Точность</div>
                      <div className="font-mono tabular-nums text-[#F4A9C4]">
                        {(props.replay.stats.accuracy * 100).toFixed(2)}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#7A6771]">Комбо</div>
                      <div className="font-mono tabular-nums text-[#FAF4F7]">
                        {props.replay.stats.maxCombo}x
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#7A6771]">Кадры / Пальцы</div>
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
                      <span className="text-[11px] font-mono text-[#7A6771]">
                        {props.beatmap &&
                        props.replay.beatmapMd5 &&
                        props.beatmap.metadata.md5.toLowerCase() === props.replay.beatmapMd5.toLowerCase()
                          ? 'MD5 совпадает'
                          : props.replay.beatmapMd5
                            ? `MD5 ${props.replay.beatmapMd5.slice(0, 8)}…`
                            : 'Нет MD5'}
                      </span>
                      <button
                        type="button"
                        disabled={props.isLookingUpMap}
                        onClick={props.onFindMapForReplay}
                        className="px-2.5 py-1 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[11px] text-[#FAF4F7] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        {props.isLookingUpMap ? 'Поиск…' : 'Найти карту'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-5 text-center text-xs text-[#7A6771] border border-dashed border-[#241B21] rounded-md">
                  Реплей не загружен — активен Auto-бот.
                </div>
              )}
            </div>

            {/* osu!droid API v2 Replay Browser */}
            <div className="pt-4 border-t border-[#241B21] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#FAF4F7]">osu!droid API v2</span>
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
                  {[
                    { id: 'search' as const, label: 'Игрок' },
                    { id: 'leaderboard' as const, label: 'Топ карты' },
                    { id: 'activity' as const, label: 'Лента' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => props.onApiModeChange(item.id)}
                      className={`px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        props.apiMode === item.id
                          ? 'bg-[#26161E] text-[#F4A9C4]'
                          : 'text-[#7A6771] hover:text-[#FAF4F7]'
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
                    placeholder="Ник или UID игрока (напр. 55374)"
                    className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs text-[#FAF4F7] placeholder:text-[#7A6771] focus:outline-none focus:border-[#F4A9C4]"
                  />
                  <button
                    type="submit"
                    disabled={props.isLoadingApi}
                    className="h-8 px-3 rounded-md bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-xs font-medium text-[#F4A9C4] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {props.isLoadingApi ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Найти'}
                  </button>
                </form>
              )}

              {props.apiMode === 'leaderboard' && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#B6A3AD]">
                  <span className="truncate">
                    {props.beatmap
                      ? `${props.beatmap.metadata.title} [${props.beatmap.metadata.version}]`
                      : 'Открой карту для таблицы лидеров'}
                  </span>
                  <button
                    type="button"
                    disabled={!props.beatmap || props.isLoadingApi}
                    onClick={props.onLoadApiLeaderboard}
                    className="h-7 px-2.5 flex items-center gap-1 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[#F4A9C4] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Trophy className="w-3 h-3" />
                    <span>Обновить</span>
                  </button>
                </div>
              )}

              {props.apiMode === 'activity' && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#B6A3AD]">
                  <span>Последние скоры сервера</span>
                  <button
                    type="button"
                    disabled={props.isLoadingApi}
                    onClick={props.onLoadApiActivity}
                    className="h-7 px-2.5 flex items-center gap-1 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[#F4A9C4] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Activity className="w-3 h-3" />
                    <span>Обновить</span>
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
                    <div className="text-[11px] font-mono tabular-nums text-[#7A6771] mt-0.5">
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

              {!props.isLoadingApi && props.apiMode !== 'activity' && props.apiScores.length > 0 && (
                <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                  {props.apiScores.map((sc) => {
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
                        <div
                          className={`w-7 h-7 rounded-sm border bg-[#0A080A] flex items-center justify-center font-mono text-xs font-bold shrink-0 ${gradeTone}`}
                        >
                          {loadingThis ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F4A9C4]" /> : grade}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-[#FAF4F7] truncate">
                              {props.apiMode === 'leaderboard' ? sc.username : sc.filename}
                            </span>
                            <span className="text-[11px] font-mono tabular-nums text-[#F4A9C4] shrink-0">
                              {(sc.accuracy * 100).toFixed(2)}%
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#7A6771] mt-0.5">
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
                </div>
              )}

              {!props.isLoadingApi && props.apiMode === 'activity' && props.apiActivity.length > 0 && (
                <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                  {props.apiActivity.map((item, idx) => (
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
                        referrerPolicy="no-referrer"
                        className="w-7 h-7 rounded-sm object-cover border border-[#362731] shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-[#FAF4F7] truncate">{item.username}</span>
                          <span className="text-[11px] font-mono text-[#F4A9C4] shrink-0">{item.mark}</span>
                        </div>
                        <div className="text-[11px] text-[#7A6771] truncate">{item.filename}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* ================= SKINS TAB ================= */}
        {activeTab === 'skins' && (
          <>
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                Скины
              </h2>

              <div className="rounded-md bg-[#000000] border border-[#241B21] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-medium text-xs text-[#FAF4F7] truncate">{props.activeSkin.name}</div>
                  <div className="text-[11px] font-mono text-[#F4A9C4] shrink-0">
                    {skinCfg.hasSkinJson && skinCfg.hasSkinIni
                      ? 'ini + json'
                      : skinCfg.hasSkinJson
                        ? 'skin.json'
                        : skinCfg.hasSkinIni
                          ? 'skin.ini'
                          : 'встроенный'}
                  </div>
                </div>

                <div className="text-[11px] font-mono tabular-nums text-[#B6A3AD]">
                  Текстур: {props.activeSkin.loadedImageCount} · Звуков: {props.activeSkin.loadedSoundCount}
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

                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#7A6771] pt-1 border-t border-[#241B21]">
                  <span>Курсор: {skinCfg.cursorRotate ? 'вращ.' : 'стат.'}</span>
                  <span>Kiai: {skinCfg.disableKiai ? 'выкл' : 'вкл'}</span>
                  <span>Слайдер: {skinCfg.sliderFollowComboColor === false ? 'свой цвет' : 'комбо'}</span>
                  {skinCfg.limitComboTextLength && <span>Combo: 1 цифра</span>}
                </div>
              </div>

              {props.isLoadingSkin && props.skinProgress && (
                <div className="rounded-md bg-[#000000] border border-[#362731] p-3 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#B6A3AD]">
                    <span>Загрузка ассетов</span>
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
                    <span>Отменить загрузку</span>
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
                      ? 'Обновить osudroid/osu-droid'
                      : 'Загрузить osudroid/osu-droid'}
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
                  <span>Импорт скина (.zip / .osk)</span>
                </button>
              </div>
            </div>

            {props.storedSkins.length > 0 && (
              <div className="pt-4 border-t border-[#241B21] space-y-2">
                <div className="text-xs font-medium text-[#B6A3AD]">Сохранённые скины</div>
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
                          <div className="text-[11px] font-mono text-[#7A6771]">
                            {sk.fileCount} файлов
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => props.onDeleteStoredSkin(sk.id)}
                          aria-label="Удалить скин"
                          className="p-1.5 text-[#7A6771] hover:text-[#F28B9E] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {/* ================= SETTINGS TAB ================= */}
        {activeTab === 'settings' && (
          <>
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                Настройки и моды
              </h2>
              <div className="grid grid-cols-4 gap-1.5">
                {MOD_LIST.map((m) => {
                  const active = settings.mods.includes(m.key);
                  return (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => toggleMod(m.key)}
                      className={`h-8 rounded-md font-mono text-xs font-semibold border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#F4A9C4] border-[#F4A9C4] text-[#14090E]'
                          : 'bg-[#000000] border-[#241B21] text-[#B6A3AD] hover:text-[#FAF4F7] hover:border-[#362731]'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-[#241B21] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#B6A3AD]">Расчёт кругов (CS)</span>
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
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
                          ? 'bg-[#26161E] text-[#F4A9C4]'
                          : 'text-[#7A6771] hover:text-[#FAF4F7]'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#B6A3AD]">Стиль спиннера</span>
                <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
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
                          ? 'bg-[#26161E] text-[#F4A9C4]'
                          : 'text-[#7A6771] hover:text-[#FAF4F7]'
                      }`}
                    >
                      {sp.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-[#241B21] space-y-4">
              <label className="block space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#B6A3AD]">Размер поля (Playfield)</span>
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
                  className="w-full"
                />
              </label>

              <label className="block space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#B6A3AD]">Позиция поля по вертикали</span>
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
                  className="w-full"
                />
              </label>

              <label className="block space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#B6A3AD]">Затемнение фона</span>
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
                  className="w-full"
                />
              </label>

              <label className="block space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#B6A3AD]">Размер курсора</span>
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
                  className="w-full"
                />
              </label>

              <label className="block space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#B6A3AD]">Длина шлейфа</span>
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
                  className="w-full"
                />
              </label>
            </div>

            <div className="pt-4 border-t border-[#241B21] space-y-2.5">
              <div className="text-xs font-medium text-[#B6A3AD]">Элементы GameScene</div>
              {(
                [
                  {
                    key: 'showPlayfieldBorder',
                    label: 'Рамка поля при уменьшении',
                    checked: settings.showPlayfieldBorder,
                  },
                  {
                    key: 'showSliderEndCircles',
                    label: 'Концы слайдеров (Slider End Circle)',
                    checked: settings.showSliderEndCircles,
                  },
                  {
                    key: 'showComboNumbers',
                    label: 'Номера на кругах (Combo Numbers)',
                    checked: settings.showComboNumbers,
                  },
                  {
                    key: 'includeIntro',
                    label: 'Интро перед картой',
                    checked: settings.includeIntro,
                  },
                  {
                    key: 'includeOutro',
                    label: 'Оутро с результатами',
                    checked: settings.includeOutro,
                  },
                  {
                    key: 'showHud',
                    label: 'HUD (счёт, HP, ранг, комбо)',
                    checked: settings.showHud,
                  },
                  {
                    key: 'showKeyOverlay',
                    label: 'Оверлей нажатий (K1 / K2)',
                    checked: settings.showKeyOverlay,
                  },
                  {
                    key: 'showHitErrorBar',
                    label: 'Линейка точности (Hit Error)',
                    checked: settings.showHitErrorBar,
                  },
                  {
                    key: 'showUrCounter',
                    label: 'Счётчики UR и Avg Offset',
                    checked: settings.showUrCounter !== false,
                  },
                  {
                    key: 'showPpCounter',
                    label: 'Счётчик PP',
                    checked: Boolean(settings.showPpCounter),
                  },
                  {
                    key: 'showHitCounters',
                    label: 'Счётчики оценок (300/100/50/X)',
                    checked: Boolean(settings.showHitCounters),
                  },
                  {
                    key: 'showSpeedCounters',
                    label: 'Счётчики BPM / NPS / TPS',
                    checked: Boolean(settings.showSpeedCounters),
                  },
                  {
                    key: 'showColorHitErrorMeter',
                    label: 'Цветная линейка ошибок',
                    checked: Boolean(settings.showColorHitErrorMeter),
                  },
                  {
                    key: 'showAimErrorMeter',
                    label: 'Радар точности прицела (Aim)',
                    checked: Boolean(settings.showAimErrorMeter),
                  },
                  {
                    key: 'showLinearProgress',
                    label: 'Линейный прогресс песни',
                    checked: Boolean(settings.showLinearProgress),
                  },
                  {
                    key: 'showLeaderboard',
                    label: 'Таблица рекордов (HUD)',
                    checked: Boolean(settings.showLeaderboard),
                  },
                  {
                    key: 'showBackButton',
                    label: 'Кнопка «Назад» (клиент)',
                    checked: Boolean(settings.showBackButton),
                  },
                  {
                    key: 'showFollowPoints',
                    label: 'Направляющие точки',
                    checked: settings.showFollowPoints,
                  },
                  {
                    key: 'showHitBursts',
                    label: 'Оценки 300 / 100 / 50 / X',
                    checked: settings.showHitBursts,
                  },
                  {
                    key: 'snakingSliders',
                    label: 'Выдвижение слайдеров',
                    checked: settings.snakingSliders,
                  },
                ] as Array<{ key: keyof RenderSettings; label: string; checked: boolean }>
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex items-center justify-between gap-3 py-1 text-xs text-[#FAF4F7] cursor-pointer"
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
          </>
        )}

        {/* ================= EXPORT TAB ================= */}
        {activeTab === 'export' && (
          <>
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[#FAF4F7]">
                Экспорт видео
              </h2>

              <div className="space-y-1.5">
                <span className="text-[11px] text-[#B6A3AD]">Пресет качества</span>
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
                        label: 'Баланс',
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
                        label: 'Высокое',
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
                        label: 'Ультра',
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
                  <span className="text-[11px] text-[#B6A3AD]">Разрешение</span>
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
                  <span className="text-[11px] text-[#B6A3AD]">Частота кадров</span>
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
                  <span className="text-[11px] text-[#B6A3AD]">Пропорции</span>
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
                  <span className="text-[11px] text-[#B6A3AD]">Формат</span>
                  <select
                    value={settings.exportFormat}
                    onChange={(e) =>
                      onUpdateSettings({
                        exportFormat: e.target.value as 'auto' | 'mp4' | 'webm',
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                  >
                    <option value="auto">Авто (MP4 High)</option>
                    <option value="mp4">MP4 (H.264 High)</option>
                    <option value="webm">WebM (VP9)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#B6A3AD]">Режим битрейта</span>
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
                    <option value="variable">VBR (переменный)</option>
                    <option value="constant">CBR (постоянный)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#B6A3AD]">Звук / Ключ-кадры</span>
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
                  <span className="text-[11px] text-[#B6A3AD]">Скорость кодирования</span>
                  <select
                    value={settings.exportEncoderSpeed ?? 'fast'}
                    onChange={(e) =>
                      onUpdateSettings({
                        exportEncoderSpeed: e.target.value as 'fast' | 'quality',
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#000000] border border-[#241B21] text-xs font-mono text-[#FAF4F7] focus:outline-none focus:border-[#F4A9C4]"
                  >
                    <option value="fast">Быстрая (VM / HW · без потери резкости)</option>
                    <option value="quality">Макс. сжатие (медленнее на CPU)</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1.5 pt-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#B6A3AD]">Битрейт видео</span>
                  <span className="font-mono tabular-nums text-[#F4A9C4]">
                    {settings.exportBitrateMbps} Мбит/с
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
                  const speed =
                    settings.mods.includes('DT') || settings.mods.includes('NC')
                      ? 1.5
                      : settings.mods.includes('HT')
                        ? 0.75
                        : 1.0;
                  const totalSec =
                    (props.beatmap.metadata.duration +
                      (settings.includeIntro ? 2800 : 0) +
                      (settings.includeOutro ? 4200 : 0)) /
                    1000 /
                    speed;
                  const audioKbps = settings.exportIncludeAudio
                    ? (settings.exportAudioBitrateKbps ?? 192)
                    : 0;
                  const estMb = Math.max(
                    1,
                    ((settings.exportBitrateMbps * 1000 + audioKbps) * totalSec) / 8192,
                  );
                  return (
                    <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#7A6771]">
                      <span>Оценка размера</span>
                      <span className={estMb > 49 ? 'text-[#F2D69B]' : 'text-[#B6A3AD]'}>
                        ~{estMb.toFixed(1)} МБ
                      </span>
                    </div>
                  );
                })()}
              </label>

              <div className="space-y-1.5 pt-1">
                <label className="flex items-center justify-between gap-2 text-xs text-[#FAF4F7] cursor-pointer py-1">
                  <span>Интро с инфо о карте (2.8с)</span>
                  <input
                    type="checkbox"
                    checked={settings.includeIntro}
                    onChange={(e) => onUpdateSettings({ includeIntro: e.target.checked })}
                    className="w-4 h-4 accent-[#F4A9C4]"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 text-xs text-[#FAF4F7] cursor-pointer py-1">
                  <span>Оутро с результатами (4.2с)</span>
                  <input
                    type="checkbox"
                    checked={settings.includeOutro}
                    onChange={(e) => onUpdateSettings({ includeOutro: e.target.checked })}
                    className="w-4 h-4 accent-[#F4A9C4]"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 text-xs text-[#FAF4F7] cursor-pointer py-1">
                  <span>Включить музыку и хитсаунды</span>
                  <input
                    type="checkbox"
                    checked={settings.exportIncludeAudio}
                    onChange={(e) =>
                      onUpdateSettings({ exportIncludeAudio: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#F4A9C4]"
                  />
                </label>
              </div>
            </div>

            <div className="pt-4 border-t border-[#241B21] space-y-3">
              {isExportActive ? (
                <div className="space-y-3 rounded-md bg-[#000000] border border-[#362731] p-3.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#FAF4F7]">
                      {props.renderJob.status === 'preparing'
                        ? 'Подготовка...'
                        : props.renderJob.status === 'finalizing'
                          ? 'Сохранение контейнера...'
                          : 'Идёт рендеринг'}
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
                      Кадр {props.renderJob.currentFrame} / {props.renderJob.totalFrames}
                    </div>
                    <div>
                      Прошло {formatTimeMs(props.renderJob.elapsedSec * 1000)} · Осталось ~
                      {formatTimeMs(props.renderJob.etaSec * 1000)}
                    </div>
                    <div className="text-[#7A6771]">{props.renderJob.codecLabel}</div>
                  </div>

                  <button
                    type="button"
                    onClick={props.onCancelExport}
                    className="w-full h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#1A1217] hover:bg-[#2A1A23] border border-[#362731] text-xs font-medium text-[#FAF4F7] cursor-pointer"
                  >
                    <Square className="w-3 h-3 text-[#F28B9E]" />
                    <span>Отменить рендер</span>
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
                  <span>Начать рендер видео</span>
                </button>
              )}

              {props.renderJob.status === 'cancelled' && (
                <div className="text-xs text-[#B6A3AD] px-3 py-2 rounded-md bg-[#000000] border border-[#241B21]">
                  Рендер отменён.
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
                    <span>Видео готово к скачиванию</span>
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
                    <span>Скачать видео</span>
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
                  <span>Telegram / Discord бот</span>
                </span>
                {showBotPanel ? (
                  <ChevronUp className="w-3.5 h-3.5 text-[#7A6771]" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-[#7A6771]" />
                )}
              </button>

              {showBotPanel && (() => {
                const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
                const p = new URLSearchParams();
                if (props.replay?.scoreId) p.set('scoreId', props.replay.scoreId);
                if (props.activeSetId) p.set('setId', String(props.activeSetId));
                if (props.activeBeatmapId) p.set('beatmapId', String(props.activeBeatmapId));
                if (settings.mods.length > 0) p.set('mods', settings.mods.join(','));
                if (settings.includeIntro) p.set('intro', '1');
                if (settings.includeOutro) p.set('outro', '1');
                if (!settings.showSliderEndCircles) p.set('noEndCircles', '1');
                if (!settings.showComboNumbers) p.set('noNumbers', '1');
                if (settings.spinnerStyle === 'classic') p.set('spinner', 'classic');
                if (settings.exportEncoderSpeed === 'quality') p.set('encoder', 'quality');
                p.set('playfieldSize', settings.playfieldSize.toFixed(2));
                p.set('fps', String(settings.exportFps));
                p.set('res', String(settings.exportHeight));
                p.set('autorun', '1');
                p.set('bot', '1');
                const botDeepLink = `${origin}/?${p.toString()}`;

                const telegramSnippet = `import aiohttp
from playwright.async_api import async_playwright

async def render_osudroid(score_id: str, out_path: str):
    async with aiohttp.ClientSession() as s:
        async with s.post("${origin}/api/bot/prepare", json={
            "scoreId": score_id,
            "includeIntro": True,
            "includeOutro": True,
            "showSliderEndCircles": ${settings.showSliderEndCircles ? 'True' : 'False'},
            "showComboNumbers": ${settings.showComboNumbers ? 'True' : 'False'},
        }) as r:
            prep = await r.json()
    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        page = await browser.new_page(accept_downloads=True)
        async with page.expect_download(timeout=180000) as dl:
            await page.goto(prep["renderUrl"])
        await (await dl.value).save_as(out_path)
        await browser.close()`;

                const discordSnippet = `import { chromium } from 'playwright';

export async function renderScoreForDiscord(scoreId) {
  const prep = await fetch('${origin}/api/bot/prepare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scoreId,
      includeIntro: true,
      includeOutro: true,
      showSliderEndCircles: ${settings.showSliderEndCircles},
      showComboNumbers: ${settings.showComboNumbers},
    }),
  }).then((r) => r.json());

  const browser = await chromium.launch();
  const page = await browser.newPage({ acceptDownloads: true });
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 180_000 }),
    page.goto(prep.renderUrl),
  ]);
  const path = await download.path();
  await browser.close();
  return path;
}`;

                return (
                  <div className="mt-2 rounded-md bg-[#000000] border border-[#241B21] p-3 space-y-2.5 text-[11px]">
                    <div className="text-[#B6A3AD] leading-relaxed">
                      Отправь запрос на <span className="font-mono text-[#F4A9C4]">POST /api/bot/prepare</span> или открой ссылку авто-рендера в Playwright — видео скачается автоматически.
                    </div>

                    <button
                      type="button"
                      onClick={() => copyText('url', botDeepLink)}
                      className="w-full h-8 px-2.5 flex items-center justify-between gap-2 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[#FAF4F7] cursor-pointer"
                    >
                      <span className="font-mono truncate text-[#F4A9C4]">{botDeepLink}</span>
                      <span className="shrink-0 flex items-center gap-1 text-[10px] text-[#B6A3AD]">
                        <Copy className="w-3 h-3" />
                        {copiedKey === 'url' ? 'Скопировано' : 'URL'}
                      </span>
                    </button>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-0.5 bg-[#0A080A] p-0.5 rounded border border-[#241B21]">
                        {(['telegram', 'discord'] as const).map((fw) => (
                          <button
                            key={fw}
                            type="button"
                            onClick={() => setBotFramework(fw)}
                            className={`px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer ${
                              botFramework === fw
                                ? 'bg-[#26161E] text-[#F4A9C4]'
                                : 'text-[#7A6771] hover:text-[#FAF4F7]'
                            }`}
                          >
                            {fw === 'telegram' ? 'aiogram / py' : 'discord.js'}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          copyText('code', botFramework === 'telegram' ? telegramSnippet : discordSnippet)
                        }
                        className="px-2 py-0.5 flex items-center gap-1 rounded bg-[#120E12] hover:bg-[#1C141A] border border-[#241B21] text-[10px] text-[#FAF4F7] cursor-pointer"
                      >
                        <Copy className="w-3 h-3 text-[#F4A9C4]" />
                        <span>{copiedKey === 'code' ? 'Готово' : 'Копировать код'}</span>
                      </button>
                    </div>

                    <pre className="p-2 rounded bg-[#070507] border border-[#241B21] font-mono text-[10px] text-[#B6A3AD] overflow-x-auto max-h-40 whitespace-pre">
                      {botFramework === 'telegram' ? telegramSnippet : discordSnippet}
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
