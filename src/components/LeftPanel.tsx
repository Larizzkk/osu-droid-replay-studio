import { useRef, useState } from 'react';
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
} from 'lucide-react';
import type {
  ActiveSidebarTab,
  BeatmapData,
  BeatmapDiffOption,
  MirrorBeatmapSet,
  ModKey,
  RenderJobState,
  RenderSettings,
  ReplayData,
  SkinAssets,
  StoredSkinMeta,
} from '../types/osu';
import { formatTimeMs } from './TimelineBar';

interface LeftPanelProps {
  activeTab: ActiveSidebarTab;
  // Beatmap search & state
  beatmap: BeatmapData | null;
  availableDiffs: BeatmapDiffOption[];
  searchQuery: string;
  searchStatus: string;
  searchMirror: string;
  searchResults: MirrorBeatmapSet[];
  searchSource: string;
  isSearching: boolean;
  searchError: string | null;
  downloadingSetId: number | null;
  onSearchQueryChange: (q: string) => void;
  onSearchStatusChange: (s: string) => void;
  onSearchMirrorChange: (m: string) => void;
  onRunSearch: () => void;
  onDownloadBeatmapSet: (set: MirrorBeatmapSet, preferDiffId?: number) => void;
  onSelectDiff: (diff: BeatmapDiffOption) => void;
  onUploadBeatmapFile: (file: File) => void;
  onLoadDemoBeatmap: () => void;
  // Replay state
  replay: ReplayData | null;
  replayLookupInput: string;
  isFetchingReplay: boolean;
  replayError: string | null;
  onReplayLookupChange: (val: string) => void;
  onFetchReplayByInput: () => void;
  onUploadReplayFile: (file: File) => void;
  onClearReplay: () => void;
  // Skins state
  activeSkin: SkinAssets;
  storedSkins: StoredSkinMeta[];
  isLoadingSkin: boolean;
  skinProgress: { loaded: number; total: number } | null;
  skinMessage: string | null;
  onLoadOfficialSkin: () => void;
  onUseProceduralSkin: () => void;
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

export function LeftPanel(props: LeftPanelProps) {
  const { activeTab, settings, onUpdateSettings } = props;
  const mapInputRef = useRef<HTMLInputElement | null>(null);
  const replayInputRef = useRef<HTMLInputElement | null>(null);
  const skinInputRef = useRef<HTMLInputElement | null>(null);
  const [failedCovers, setFailedCovers] = useState<Set<number>>(new Set());

  const toggleMod = (mod: ModKey) => {
    const next = new Set(settings.mods);
    if (next.has(mod)) {
      next.delete(mod);
    } else {
      // Handle mutually exclusive pairs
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

  return (
    <aside className="flex flex-col h-full bg-[#121721] border-r border-[#232C3D] overflow-hidden">
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
        {/* ================= MAPS TAB ================= */}
        {activeTab === 'maps' && (
          <>
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-[Plus_Jakarta_Sans] text-sm font-semibold text-[#E6EBF5]">
                  Поиск битмап
                </h2>
                <span className="text-[11px] font-mono text-[#64728A]">
                  {props.searchSource || 'auto'}
                </span>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  props.onRunSearch();
                }}
                className="flex gap-2"
              >
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 text-[#64728A] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={props.searchQuery}
                    onChange={(e) => props.onSearchQueryChange(e.target.value)}
                    placeholder="Название, артист, маппер..."
                    className="w-full h-9 pl-8 pr-3 rounded-md bg-[#0B0E14] border border-[#232C3D] text-sm text-[#E6EBF5] placeholder:text-[#64728A] focus:outline-none focus:border-[#E84A7F]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={props.isSearching}
                  className="h-9 px-3.5 rounded-md bg-[#181F2C] hover:bg-[#232C3D] border border-[#232C3D] text-xs font-medium text-[#E6EBF5] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {props.isSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Найти'}
                </button>
              </form>

              {/* Status & Mirror selectors */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded-md border border-[#232C3D]">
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
                          ? 'bg-[#181F2C] text-[#E6EBF5]'
                          : 'text-[#64728A] hover:text-[#8E9BB2]'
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
                  className="h-7 px-2 rounded-md bg-[#0B0E14] border border-[#232C3D] text-[11px] text-[#8E9BB2] focus:outline-none focus:border-[#E84A7F]"
                >
                  <option value="auto">Авто (резерв)</option>
                  <option value="nerinyan">nerinyan.moe</option>
                  <option value="catboy">catboy.best</option>
                  <option value="osudirect">osu.direct</option>
                </select>
              </div>

              {/* Local import row */}
              <div className="flex gap-2">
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
                  className="flex-1 h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#181F2C] hover:bg-[#232C3D] border border-[#232C3D] text-xs font-medium text-[#E6EBF5] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Загрузить .osz / .osu</span>
                </button>
                <button
                  type="button"
                  onClick={props.onLoadDemoBeatmap}
                  title="Загрузить встроенную тестовую карту"
                  className="h-9 px-3 flex items-center justify-center gap-1.5 rounded-md bg-[#0B0E14] hover:bg-[#181F2C] border border-[#232C3D] text-xs text-[#8E9BB2] hover:text-[#E6EBF5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Демо</span>
                </button>
              </div>
            </div>

            {/* Active diff switcher when .osz has multiple diffs */}
            {props.availableDiffs.length > 1 && props.beatmap && (
              <div className="pt-4 border-t border-[#232C3D] space-y-2">
                <div className="text-xs font-medium text-[#8E9BB2]">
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
                            ? 'bg-[#181F2C] border-[#E84A7F]/60 text-[#E6EBF5]'
                            : 'bg-[#0B0E14] border-[#232C3D] text-[#8E9BB2] hover:text-[#E6EBF5] hover:border-[#2E3A50]'
                        }`}
                      >
                        <div className="font-medium truncate">{diff.version}</div>
                        <div className="text-[11px] font-mono tabular-nums text-[#64728A] mt-0.5">
                          AR {diff.ar.toFixed(1)} · CS {diff.cs.toFixed(1)} · OD {diff.od.toFixed(1)} ·{' '}
                          {diff.hitObjectCount} нот
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Search errors */}
            {props.searchError && (
              <div className="flex items-start gap-2 p-3 rounded-md bg-[#F43F5E]/10 border border-[#F43F5E]/25 text-xs text-[#FCA5A5]">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{props.searchError}</span>
              </div>
            )}

            {/* Search results */}
            <div className="pt-2 border-t border-[#232C3D] space-y-2.5">
              {props.isSearching && props.searchResults.length === 0 && (
                <div className="space-y-2">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-20 rounded-md bg-[#0B0E14] border border-[#232C3D] animate-pulse"
                    />
                  ))}
                </div>
              )}

              {!props.isSearching && props.searchResults.length === 0 && !props.searchError && (
                <div className="py-6 text-center text-xs text-[#64728A]">
                  Введи запрос или нажми «Найти», чтобы загрузить список карт с зеркал.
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
                    className="w-full text-left group rounded-md overflow-hidden border border-[#232C3D] hover:border-[#2E3A50] bg-[#0B0E14] transition-colors cursor-pointer disabled:opacity-70"
                  >
                    <div className="relative h-14 w-full overflow-hidden bg-gradient-to-br from-[#181F2C] to-[#0B0E14]">
                      {!coverBroken && (
                        <img
                          src={set.coverUrl}
                          alt={set.title}
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setFailedCovers((prev) => new Set(prev).add(set.id))
                          }
                          className="w-full h-full object-cover opacity-55 group-hover:opacity-75 transition-opacity"
                        />
                      )}
                      <div className="absolute inset-0 bg-gradient-to-r from-[#0B0E14]/95 via-[#0B0E14]/70 to-[#0B0E14]/45" />
                      <div className="absolute inset-0 px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#E6EBF5] truncate">
                            {set.title}
                          </div>
                          <div className="text-[11px] text-[#8E9BB2] truncate">
                            {set.artist} · {set.creator}
                          </div>
                        </div>
                        <div className="shrink-0 text-[#8E9BB2] group-hover:text-[#E84A7F]">
                          {isDownloading ? (
                            <Loader2 className="w-4 h-4 animate-spin text-[#E84A7F]" />
                          ) : (
                            <Download className="w-4 h-4" />
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="px-3 py-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums text-[#64728A]">
                      <span>
                        {set.status} · {Math.round(set.bpm)} BPM · {set.beatmaps.length} diff
                      </span>
                      <span>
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
              <h2 className="font-[Plus_Jakarta_Sans] text-sm font-semibold text-[#E6EBF5]">
                Реплей osu!droid
              </h2>
              <p className="text-xs text-[#8E9BB2] leading-relaxed">
                Реплей опционален. Без него используется плавный Auto-бот. Если загрузить только реплей, карта найдётся автоматически по MD5.
              </p>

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
                  className="flex-1 min-w-0 h-9 px-3 rounded-md bg-[#0B0E14] border border-[#232C3D] text-xs font-mono text-[#E6EBF5] placeholder:text-[#64728A] placeholder:font-sans focus:outline-none focus:border-[#E84A7F]"
                />
                <button
                  type="submit"
                  disabled={props.isFetchingReplay}
                  className="h-9 px-3.5 rounded-md bg-[#181F2C] hover:bg-[#232C3D] border border-[#232C3D] text-xs font-medium text-[#E6EBF5] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {props.isFetchingReplay ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    'Загрузить'
                  )}
                </button>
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
                className="w-full h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#181F2C] hover:bg-[#232C3D] border border-[#232C3D] text-xs font-medium text-[#E6EBF5] transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Открыть локальный .odr / .osr</span>
              </button>

              {props.replayError && (
                <div className="flex items-start gap-2 p-3 rounded-md bg-[#F43F5E]/10 border border-[#F43F5E]/25 text-xs text-[#FCA5A5]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{props.replayError}</span>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-[#232C3D] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#8E9BB2]">Режим курсора</span>
                <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded-md border border-[#232C3D]">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ useReplay: false })}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                      !settings.useReplay || !props.replay
                        ? 'bg-[#181F2C] text-[#E6EBF5]'
                        : 'text-[#64728A]'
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
                        ? 'bg-[#E84A7F] text-white'
                        : 'text-[#64728A]'
                    }`}
                  >
                    Реплей
                  </button>
                </div>
              </div>

              {props.replay ? (
                <div className="rounded-md bg-[#0B0E14] border border-[#232C3D] p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#E6EBF5] truncate">
                        {props.replay.playerName}
                      </div>
                      <div className="text-[11px] text-[#64728A] truncate mt-0.5">
                        {props.replay.format.toUpperCase()} v{props.replay.version} · {props.replay.sourceLabel}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={props.onClearReplay}
                      aria-label="Убрать реплей"
                      className="p-1.5 rounded text-[#64728A] hover:text-[#F43F5E] hover:bg-[#181F2C] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-y-2 gap-x-3 text-xs pt-2 border-t border-[#232C3D]">
                    <div>
                      <div className="text-[11px] text-[#64728A]">Счёт</div>
                      <div className="font-mono tabular-nums text-[#E6EBF5]">
                        {props.replay.stats.score.toLocaleString('ru-RU')}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64728A]">Точность</div>
                      <div className="font-mono tabular-nums text-[#E6EBF5]">
                        {(props.replay.stats.accuracy * 100).toFixed(2)}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64728A]">Комбо</div>
                      <div className="font-mono tabular-nums text-[#E6EBF5]">
                        {props.replay.stats.maxCombo}x
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64728A]">Кадры / Пальцы</div>
                      <div className="font-mono tabular-nums text-[#E6EBF5]">
                        {props.replay.frames.length} · {props.replay.pointerCount}
                      </div>
                    </div>
                  </div>

                  <div className="text-[11px] font-mono tabular-nums text-[#8E9BB2] pt-2 border-t border-[#232C3D]">
                    300: {props.replay.stats.count300} · 100: {props.replay.stats.count100} · 50:{' '}
                    {props.replay.stats.count50} · X: {props.replay.stats.countMiss}
                  </div>
                </div>
              ) : (
                <div className="py-5 text-center text-xs text-[#64728A] border border-dashed border-[#232C3D] rounded-md">
                  Реплей не загружен — активен Auto-бот.
                </div>
              )}
            </div>
          </>
        )}

        {/* ================= SKINS TAB ================= */}
        {activeTab === 'skins' && (
          <>
            <div className="space-y-3">
              <h2 className="font-[Plus_Jakarta_Sans] text-sm font-semibold text-[#E6EBF5]">
                Ассеты и скины
              </h2>
              <div className="rounded-md bg-[#0B0E14] border border-[#232C3D] p-3 text-xs space-y-1">
                <div className="font-medium text-[#E6EBF5]">{props.activeSkin.name}</div>
                <div className="text-[11px] font-mono tabular-nums text-[#64728A]">
                  Текстур: {props.activeSkin.loadedImageCount} · Звуков: {props.activeSkin.loadedSoundCount}
                </div>
              </div>

              {props.isLoadingSkin && props.skinProgress && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#8E9BB2]">
                    <span>Загрузка из osudroid/osu-droid</span>
                    <span>
                      {props.skinProgress.loaded}/{props.skinProgress.total}
                    </span>
                  </div>
                  <div className="h-1.5 rounded bg-[#0B0E14] overflow-hidden">
                    <div
                      className="h-full bg-[#E84A7F] transition-all duration-150"
                      style={{
                        width: `${Math.round(
                          (props.skinProgress.loaded / Math.max(1, props.skinProgress.total)) * 100,
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {props.skinMessage && (
                <div className="text-xs text-[#8E9BB2]">{props.skinMessage}</div>
              )}

              <div className="space-y-2">
                <button
                  type="button"
                  disabled={props.isLoadingSkin}
                  onClick={props.onLoadOfficialSkin}
                  className="w-full h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#181F2C] hover:bg-[#232C3D] border border-[#232C3D] text-xs font-medium text-[#E6EBF5] disabled:opacity-50 cursor-pointer"
                >
                  {props.isLoadingSkin ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>Загрузить ассеты osudroid/osu-droid</span>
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
                  className="w-full h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#0B0E14] hover:bg-[#181F2C] border border-[#232C3D] text-xs font-medium text-[#E6EBF5] cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Импорт скина (.zip / .osk)</span>
                </button>

                <button
                  type="button"
                  onClick={props.onUseProceduralSkin}
                  className={`w-full h-9 px-3 rounded-md border text-xs font-medium transition-colors cursor-pointer ${
                    props.activeSkin.id === 'procedural'
                      ? 'bg-[#181F2C] border-[#E84A7F]/60 text-[#E6EBF5]'
                      : 'bg-[#0B0E14] border-[#232C3D] text-[#8E9BB2] hover:text-[#E6EBF5]'
                  }`}
                >
                  Векторный студийный скин
                </button>
              </div>
            </div>

            {props.storedSkins.length > 0 && (
              <div className="pt-4 border-t border-[#232C3D] space-y-2">
                <div className="text-xs font-medium text-[#8E9BB2]">Сохранённые скины</div>
                <div className="space-y-1.5">
                  {props.storedSkins.map((sk) => {
                    const active = props.activeSkin.id === sk.id;
                    return (
                      <div
                        key={sk.id}
                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-md border text-xs ${
                          active
                            ? 'bg-[#181F2C] border-[#E84A7F]/60 text-[#E6EBF5]'
                            : 'bg-[#0B0E14] border-[#232C3D] text-[#8E9BB2]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => props.onSelectStoredSkin(sk.id)}
                          className="flex-1 text-left truncate cursor-pointer hover:text-[#E6EBF5]"
                        >
                          <div className="font-medium truncate">{sk.name}</div>
                          <div className="text-[11px] font-mono text-[#64728A]">
                            {sk.fileCount} файлов
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => props.onDeleteStoredSkin(sk.id)}
                          aria-label="Удалить скин"
                          className="p-1.5 text-[#64728A] hover:text-[#F43F5E] cursor-pointer"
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
              <h2 className="font-[Plus_Jakarta_Sans] text-sm font-semibold text-[#E6EBF5]">
                Моды и сцена
              </h2>
              <div className="grid grid-cols-4 gap-1.5">
                {MOD_LIST.map((m) => {
                  const active = settings.mods.includes(m.key);
                  return (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => toggleMod(m.key)}
                      className={`h-8 rounded-md font-mono text-xs font-medium border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#E84A7F] border-[#E84A7F] text-white'
                          : 'bg-[#0B0E14] border-[#232C3D] text-[#8E9BB2] hover:text-[#E6EBF5]'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-[#232C3D] space-y-4">
              <label className="block space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#8E9BB2]">Затемнение фона</span>
                  <span className="font-mono tabular-nums text-[#E6EBF5]">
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
                  <span className="text-[#8E9BB2]">Размер курсора</span>
                  <span className="font-mono tabular-nums text-[#E6EBF5]">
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
                  <span className="text-[#8E9BB2]">Длина шлейфа</span>
                  <span className="font-mono tabular-nums text-[#E6EBF5]">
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

            <div className="pt-4 border-t border-[#232C3D] space-y-2.5">
              <div className="text-xs font-medium text-[#8E9BB2]">Отображение элементов</div>
              {[
                { key: 'showHud' as const, label: 'Интерфейс (счёт, комбо, точность)' },
                { key: 'showKeyOverlay' as const, label: 'Оверлей нажатий (K1 / K2)' },
                { key: 'showHitErrorBar' as const, label: 'Линейка нестабильности (UR)' },
                { key: 'showFollowPoints' as const, label: 'Направляющие точки' },
                { key: 'showHitBursts' as const, label: 'Вспышки попаданий (300/100/50)' },
                { key: 'snakingSliders' as const, label: 'Выдвижение слайдеров' },
                { key: 'showTouchRipples' as const, label: 'Волны касаний (мультитач)' },
              ].map((item) => (
                <label
                  key={item.key}
                  className="flex items-center justify-between gap-3 py-1 text-xs text-[#E6EBF5] cursor-pointer"
                >
                  <span>{item.label}</span>
                  <input
                    type="checkbox"
                    checked={settings[item.key]}
                    onChange={(e) => onUpdateSettings({ [item.key]: e.target.checked })}
                    className="w-4 h-4 accent-[#E84A7F] rounded"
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
              <h2 className="font-[Plus_Jakarta_Sans] text-sm font-semibold text-[#E6EBF5]">
                Экспорт видео
              </h2>
              <p className="text-xs text-[#8E9BB2] leading-relaxed">
                Рендерится локально в браузере с музыкой и хитсаундами. При поддержке WebCodecs создаётся покадровый MP4 без пропусков, иначе — WebM.
              </p>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="text-[11px] text-[#8E9BB2]">Разрешение</span>
                  <select
                    value={settings.exportHeight}
                    onChange={(e) => {
                      const h = Number(e.target.value);
                      onUpdateSettings({
                        exportHeight: h,
                        exportWidth: Math.round((h * 16) / 9),
                      });
                    }}
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0E14] border border-[#232C3D] text-xs font-mono text-[#E6EBF5]"
                  >
                    <option value={720}>720p HD</option>
                    <option value={1080}>1080p Full HD</option>
                    <option value={1440}>1440p QHD</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#8E9BB2]">Частота кадров</span>
                  <select
                    value={settings.exportFps}
                    onChange={(e) =>
                      onUpdateSettings({ exportFps: Number(e.target.value) as 30 | 60 | 120 })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0E14] border border-[#232C3D] text-xs font-mono text-[#E6EBF5]"
                  >
                    <option value={30}>30 FPS</option>
                    <option value={60}>60 FPS</option>
                    <option value={120}>120 FPS</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#8E9BB2]">Пропорции</span>
                  <select
                    value={settings.exportAspect}
                    onChange={(e) =>
                      onUpdateSettings({
                        exportAspect: e.target.value as '16:9' | '4:3' | '9:16',
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0E14] border border-[#232C3D] text-xs font-mono text-[#E6EBF5]"
                  >
                    <option value="16:9">16:9 (YouTube)</option>
                    <option value="4:3">4:3 (Classic)</option>
                    <option value="9:16">9:16 (Shorts)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-[#8E9BB2]">Формат</span>
                  <select
                    value={settings.exportFormat}
                    onChange={(e) =>
                      onUpdateSettings({
                        exportFormat: e.target.value as 'auto' | 'mp4' | 'webm',
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-md bg-[#0B0E14] border border-[#232C3D] text-xs font-mono text-[#E6EBF5]"
                  >
                    <option value="auto">Авто (MP4/WebM)</option>
                    <option value="mp4">MP4 (H.264)</option>
                    <option value="webm">WebM (VP9)</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1.5 pt-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#8E9BB2]">Битрейт видео</span>
                  <span className="font-mono tabular-nums text-[#E6EBF5]">
                    {settings.exportBitrateMbps} Мбит/с
                  </span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={30}
                  step={2}
                  value={settings.exportBitrateMbps}
                  onChange={(e) =>
                    onUpdateSettings({ exportBitrateMbps: Number(e.target.value) })
                  }
                  className="w-full"
                />
              </label>

              <label className="flex items-center justify-between gap-2 text-xs text-[#E6EBF5] cursor-pointer py-1">
                <span>Включить музыку и хитсаунды</span>
                <input
                  type="checkbox"
                  checked={settings.exportIncludeAudio}
                  onChange={(e) =>
                    onUpdateSettings({ exportIncludeAudio: e.target.checked })
                  }
                  className="w-4 h-4 accent-[#E84A7F]"
                />
              </label>
            </div>

            {/* Render Action / Progress */}
            <div className="pt-4 border-t border-[#232C3D] space-y-3">
              {props.renderJob.status === 'preparing' ||
              props.renderJob.status === 'rendering' ||
              props.renderJob.status === 'finalizing' ? (
                <div className="space-y-3 rounded-md bg-[#0B0E14] border border-[#232C3D] p-3.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#E6EBF5]">
                      {props.renderJob.status === 'preparing'
                        ? 'Подготовка...'
                        : props.renderJob.status === 'finalizing'
                          ? 'Сохранение контейнера...'
                          : 'Идёт рендеринг'}
                    </span>
                    <span className="font-mono tabular-nums text-[#E84A7F]">
                      {Math.round(props.renderJob.progress * 100)}%
                    </span>
                  </div>

                  <div className="h-2 rounded bg-[#181F2C] overflow-hidden">
                    <div
                      className="h-full bg-[#E84A7F] transition-all duration-150"
                      style={{ width: `${Math.round(props.renderJob.progress * 100)}%` }}
                    />
                  </div>

                  <div className="text-[11px] font-mono tabular-nums text-[#8E9BB2] space-y-0.5">
                    <div>
                      Кадр {props.renderJob.currentFrame} / {props.renderJob.totalFrames}
                    </div>
                    <div>
                      Прошло {formatTimeMs(props.renderJob.elapsedSec * 1000)} · Осталось ~
                      {formatTimeMs(props.renderJob.etaSec * 1000)}
                    </div>
                    <div className="text-[#64728A]">{props.renderJob.codecLabel}</div>
                  </div>

                  <button
                    type="button"
                    onClick={props.onCancelExport}
                    className="w-full h-9 px-3 flex items-center justify-center gap-2 rounded-md bg-[#181F2C] hover:bg-[#232C3D] border border-[#232C3D] text-xs font-medium text-[#E6EBF5] cursor-pointer"
                  >
                    <Square className="w-3 h-3" />
                    <span>Отменить рендер</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!props.beatmap}
                  onClick={props.onStartExport}
                  className="w-full h-10 px-4 flex items-center justify-center gap-2 rounded-md bg-[#E84A7F] hover:bg-[#F25B8E] text-white text-sm font-medium disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <Film className="w-4 h-4" />
                  <span>Начать рендер видео</span>
                </button>
              )}

              {props.renderJob.status === 'error' && props.renderJob.error && (
                <div className="flex items-start gap-2 p-3 rounded-md bg-[#F43F5E]/10 border border-[#F43F5E]/25 text-xs text-[#FCA5A5]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{props.renderJob.error}</span>
                </div>
              )}

              {props.renderJob.status === 'done' && props.renderJob.outputUrl && (
                <div className="rounded-md bg-[#0B0E14] border border-[#232C3D] p-3.5 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-medium text-[#4ADE80]">
                    <Check className="w-4 h-4" />
                    <span>Видео готово к скачиванию</span>
                  </div>

                  <video
                    src={props.renderJob.outputUrl}
                    controls
                    className="w-full rounded border border-[#232C3D] bg-black"
                  />

                  <div className="text-[11px] font-mono tabular-nums text-[#8E9BB2]">
                    {props.renderJob.codecLabel} · {formatBytes(props.renderJob.outputSizeBytes)} ·{' '}
                    {formatTimeMs(props.renderJob.elapsedSec * 1000)}
                  </div>

                  <a
                    href={props.renderJob.outputUrl}
                    download={props.renderJob.outputFilename || 'osudroid-replay.mp4'}
                    className="w-full h-9 px-4 flex items-center justify-center gap-2 rounded-md bg-[#E84A7F] hover:bg-[#F25B8E] text-white text-xs font-medium transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Скачать видео</span>
                  </a>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
