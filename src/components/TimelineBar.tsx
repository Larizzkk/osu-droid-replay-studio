import { useRef } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  RotateCcw,
} from 'lucide-react';

interface TimelineBarProps {
  currentTimeMs: number;
  durationMs: number;
  isPlaying: boolean;
  playbackRate: number;
  musicVolume: number;
  hitsoundVolume: number;
  strainPoints: number[];
  hasBeatmap: boolean;
  onTogglePlay: () => void;
  onSeek: (timeMs: number) => void;
  onRestart: () => void;
  onChangeRate: (rate: number) => void;
  onChangeMusicVolume: (v: number) => void;
  onChangeHitsoundVolume: (v: number) => void;
}

export function formatTimeMs(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function TimelineBar({
  currentTimeMs,
  durationMs,
  isPlaying,
  playbackRate,
  musicVolume,
  hitsoundVolume,
  strainPoints,
  hasBeatmap,
  onTogglePlay,
  onSeek,
  onRestart,
  onChangeRate,
  onChangeMusicVolume,
  onChangeHitsoundVolume,
}: TimelineBarProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const safeDuration = Math.max(1, durationMs);
  const progress = Math.max(0, Math.min(1, currentTimeMs / safeDuration));

  const seekFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el || !hasBeatmap) return;
    const rect = el.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(frac * safeDuration);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasBeatmap) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1 || !hasBeatmap) return;
    seekFromClientX(e.clientX);
  };

  const rates = [0.5, 0.75, 1, 1.25, 1.5];

  return (
    <div className="border-t border-[#232C3D] bg-[#121721] px-4 py-3 select-none">
      {/* Interactive strain-graph seekbar */}
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        role="slider"
        aria-label="Позиция воспроизведения"
        aria-valuemin={0}
        aria-valuemax={Math.round(safeDuration / 1000)}
        aria-valuenow={Math.round(currentTimeMs / 1000)}
        tabIndex={0}
        className={`relative h-10 w-full rounded-md bg-[#0B0E14] border border-[#232C3D] overflow-hidden mb-3 ${
          hasBeatmap ? 'cursor-pointer' : 'opacity-50 cursor-default'
        }`}
      >
        {/* Strain bars */}
        <div className="absolute inset-0 flex items-end gap-[1px] px-0.5 pt-2 pb-0.5 pointer-events-none">
          {strainPoints.map((val, idx) => {
            const barFrac = idx / Math.max(1, strainPoints.length - 1);
            const passed = barFrac <= progress;
            const hPct = Math.max(6, Math.round(val * 100));
            return (
              <div
                key={idx}
                className="flex-1 rounded-t-[1px] transition-colors duration-100"
                style={{
                  height: `${hPct}%`,
                  backgroundColor: passed
                    ? 'rgba(232, 74, 127, 0.72)'
                    : 'rgba(142, 155, 178, 0.22)',
                }}
              />
            );
          })}
        </div>

        {/* Playhead line */}
        <div
          className="absolute top-0 bottom-0 w-[2px] bg-[#E84A7F] pointer-events-none"
          style={{ left: `${progress * 100}%` }}
        />
      </div>

      {/* Controls row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRestart}
            disabled={!hasBeatmap}
            aria-label="В начало"
            className="h-9 w-9 flex items-center justify-center rounded-md text-[#8E9BB2] hover:text-[#E6EBF5] hover:bg-[#181F2C] disabled:opacity-40 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSeek(Math.max(0, currentTimeMs - 5000))}
            disabled={!hasBeatmap}
            aria-label="Назад 5 секунд"
            className="h-9 w-9 flex items-center justify-center rounded-md text-[#8E9BB2] hover:text-[#E6EBF5] hover:bg-[#181F2C] disabled:opacity-40 transition-colors cursor-pointer"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!hasBeatmap}
            aria-label={isPlaying ? 'Пауза' : 'Воспроизвести'}
            className="h-9 px-4 flex items-center gap-2 rounded-md bg-[#E84A7F] hover:bg-[#F25B8E] text-white text-sm font-medium disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            <span>{isPlaying ? 'Пауза' : 'Играть'}</span>
          </button>
          <button
            type="button"
            onClick={() => onSeek(Math.min(safeDuration, currentTimeMs + 5000))}
            disabled={!hasBeatmap}
            aria-label="Вперед 5 секунд"
            className="h-9 w-9 flex items-center justify-center rounded-md text-[#8E9BB2] hover:text-[#E6EBF5] hover:bg-[#181F2C] disabled:opacity-40 transition-colors cursor-pointer"
          >
            <SkipForward className="w-4 h-4" />
          </button>

          <div className="ml-2 font-mono text-xs tabular-nums text-[#E6EBF5] whitespace-nowrap">
            <span>{formatTimeMs(currentTimeMs)}</span>
            <span className="text-[#64728A] mx-1">/</span>
            <span className="text-[#8E9BB2]">{formatTimeMs(safeDuration)}</span>
          </div>
        </div>

        {/* Speed selector */}
        <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded-md border border-[#232C3D]">
          {rates.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => onChangeRate(r)}
              className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                Math.abs(playbackRate - r) < 0.01
                  ? 'bg-[#181F2C] text-[#E6EBF5]'
                  : 'text-[#64728A] hover:text-[#8E9BB2]'
              }`}
            >
              {r}x
            </button>
          ))}
        </div>

        {/* Volume controls */}
        <div className="hidden sm:flex items-center gap-4 text-xs text-[#8E9BB2]">
          <label className="flex items-center gap-2 whitespace-nowrap">
            <button
              type="button"
              onClick={() => onChangeMusicVolume(musicVolume > 0 ? 0 : 0.65)}
              aria-label="Громкость музыки"
              className="hover:text-[#E6EBF5] cursor-pointer"
            >
              {musicVolume > 0 ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            </button>
            <span className="text-[11px]">Музыка</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={musicVolume}
              onChange={(e) => onChangeMusicVolume(Number(e.target.value))}
              className="w-16 h-1"
            />
          </label>
          <label className="flex items-center gap-2 whitespace-nowrap">
            <span className="text-[11px]">Звуки</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={hitsoundVolume}
              onChange={(e) => onChangeHitsoundVolume(Number(e.target.value))}
              className="w-16 h-1"
            />
          </label>
        </div>
      </div>
    </div>
  );
}
