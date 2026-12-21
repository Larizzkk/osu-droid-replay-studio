import { memo, useEffect, useRef } from 'react';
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
  minTimeMs?: number;
  maxTimeMs?: number;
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

export const TimelineBar = memo(function TimelineBar({
  currentTimeMs,
  durationMs,
  minTimeMs = 0,
  maxTimeMs,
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
  const strainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const effectiveMin = minTimeMs;
  const effectiveMax = maxTimeMs ?? durationMs;
  const totalSpanMs = Math.max(1, effectiveMax - effectiveMin);
  const elapsedMs = Math.max(0, Math.min(totalSpanMs, currentTimeMs - effectiveMin));
  const progress = elapsedMs / totalSpanMs;

  useEffect(() => {
    const canvas = strainCanvasRef.current;
    if (!canvas) return;
    const w = 480;
    const h = 44;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    const n = strainPoints.length;
    if (n === 0) return;
    const barW = w / n;
    ctx.fillStyle = 'rgba(244, 169, 196, 0.24)';
    for (let i = 0; i < n; i++) {
      const val = Math.max(0.06, Math.min(1, strainPoints[i]));
      const bh = val * (h - 8);
      ctx.fillRect(i * barW, h - 2 - bh, Math.max(1, barW - 1), bh);
    }
  }, [strainPoints]);

  const seekFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el || !hasBeatmap) return;
    const rect = el.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(effectiveMin + frac * totalSpanMs);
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
    <div className="border-t border-[#241B21] bg-[#0A080A] px-4 py-3 select-none">
      {/* Interactive cached-canvas strain-graph seekbar */}
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        role="slider"
        aria-label="Позиция воспроизведения"
        aria-valuemin={0}
        aria-valuemax={Math.round(totalSpanMs / 1000)}
        aria-valuenow={Math.round(elapsedMs / 1000)}
        tabIndex={0}
        className={`relative h-9 w-full rounded-md bg-[#000000] border border-[#241B21] overflow-hidden mb-3 ${
          hasBeatmap ? 'cursor-pointer' : 'opacity-45 cursor-default'
        }`}
      >
        <canvas
          ref={strainCanvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none"
        />

        <div
          className="absolute inset-y-0 left-0 bg-[#F4A9C4]/22 pointer-events-none"
          style={{ width: `${progress * 100}%` }}
        />

        <div
          className="absolute top-0 bottom-0 w-[2px] bg-[#F4A9C4] pointer-events-none"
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
            className="h-9 w-9 flex items-center justify-center rounded-md text-[#B6A3AD] hover:text-[#FAF4F7] hover:bg-[#171115] disabled:opacity-35 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSeek(Math.max(effectiveMin, currentTimeMs - 5000))}
            disabled={!hasBeatmap}
            aria-label="Назад 5 секунд"
            className="h-9 w-9 flex items-center justify-center rounded-md text-[#B6A3AD] hover:text-[#FAF4F7] hover:bg-[#171115] disabled:opacity-35 transition-colors cursor-pointer"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!hasBeatmap}
            aria-label={isPlaying ? 'Пауза' : 'Воспроизвести'}
            className="h-9 w-11 flex items-center justify-center rounded-md bg-[#F4A9C4] hover:bg-[#F9C1D5] text-[#14090E] disabled:opacity-35 transition-colors shrink-0 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={() => onSeek(Math.min(effectiveMax, currentTimeMs + 5000))}
            disabled={!hasBeatmap}
            aria-label="Вперед 5 секунд"
            className="h-9 w-9 flex items-center justify-center rounded-md text-[#B6A3AD] hover:text-[#FAF4F7] hover:bg-[#171115] disabled:opacity-35 transition-colors cursor-pointer"
          >
            <SkipForward className="w-4 h-4" />
          </button>

          <div className="ml-2 font-mono text-xs tabular-nums text-[#FAF4F7] whitespace-nowrap">
            <span>{formatTimeMs(elapsedMs)}</span>
            <span className="text-[#9A8590] mx-1">/</span>
            <span className="text-[#B6A3AD]">{formatTimeMs(totalSpanMs)}</span>
          </div>
        </div>

        <div className="flex items-center gap-0.5 bg-[#000000] p-0.5 rounded-md border border-[#241B21]">
          {rates.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => onChangeRate(r)}
              className={`px-2.5 py-1 rounded text-[11px] font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                Math.abs(playbackRate - r) < 0.01
                  ? 'bg-[#26161E] text-[#F4A9C4]'
                  : 'text-[#9A8590] hover:text-[#FAF4F7]'
              }`}
            >
              {r}x
            </button>
          ))}
        </div>

        <div className="hidden sm:flex items-center gap-4 text-xs text-[#B6A3AD]">
          <label className="flex items-center gap-2 whitespace-nowrap">
            <button
              type="button"
              onClick={() => onChangeMusicVolume(musicVolume > 0 ? 0 : 0.65)}
              aria-label="Громкость музыки"
              className="hover:text-[#F4A9C4] transition-colors cursor-pointer"
            >
              {musicVolume > 0 ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <span className="text-[11px]">Музыка</span>
            <input
              type="range"
              aria-label="Уровень громкости музыки"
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
              aria-label="Уровень громкости хитсаундов"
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
});
