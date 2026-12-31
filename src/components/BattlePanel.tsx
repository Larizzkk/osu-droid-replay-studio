import React, { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Loader2, Trash2, Trophy, Upload, UserPlus, Users, X } from 'lucide-react';
import { parseReplayFile } from '../engine/replayParser';
import { getBattlePlayerColor } from '../engine/battleEngine';
import { apiUrl } from '../lib/http';
import type {
  BattleMode,
  BattlePlayerEntry,
  BattleSettings,
  BattleSortBy,
  BeatmapData,
  ModKey,
  OsuDroidApiScore,
} from '../types/osu';

interface BattlePanelProps {
  beatmap: BeatmapData | null;
  battle: BattleSettings;
  players: BattlePlayerEntry[];
  leaderboardScores: OsuDroidApiScore[];
  leaderboardLoading: boolean;
  onFetchLeaderboard: () => void;
  onChangeBattle: (next: BattleSettings) => void;
  onChangePlayers: React.Dispatch<React.SetStateAction<BattlePlayerEntry[]>>;
}

const BATTLE_MODES: Array<{ id: BattleMode; label: string; hint: string }> = [
  { id: 'combo_break', label: 'Combo break', hint: 'Eliminated on combo break' },
  { id: 'max_combo', label: 'Max combo', hint: 'Eliminated at the player max combo' },
  { id: 'x_replays', label: 'X replays', hint: 'No elimination, combo breaks are marked' },
  { id: 'vs', label: '1v1', hint: 'Compared by hit judgements' },
  { id: 'ss_or_quit', label: 'SS or quit', hint: 'Eliminated on a 100, 50, or miss' },
];

const SORT_OPTIONS: Array<{ id: BattleSortBy; label: string }> = [
  { id: 'score', label: 'Score' },
  { id: 'pp', label: 'PP' },
  { id: 'accuracy', label: 'Accuracy' },
];

function parseApiMods(raw: string | undefined): ModKey[] {
  if (!raw) return [];
  const up = raw.toUpperCase();
  const found: ModKey[] = [];
  const known: ModKey[] = ['HD', 'HR', 'DT', 'NC', 'EZ', 'HT', 'FL', 'NF', 'PF', 'SD', 'RX', 'AP', 'AT', 'PR', 'V2', 'RE', 'SC', 'DA', 'CS', 'MR', 'FR', 'RN', 'MU', 'WU', 'WD', 'SY', 'TC', 'AD', 'BR'];
  for (const m of known) {
    if (up.includes(m)) found.push(m);
  }
  return found;
}

export const BattlePanel: React.FC<BattlePanelProps> = ({
  beatmap,
  battle,
  players,
  leaderboardScores,
  leaderboardLoading,
  onFetchLeaderboard,
  onChangeBattle,
  onChangePlayers,
}) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [manualNames, setManualNames] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualMsg, setManualMsg] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const existingScoreIds = useMemo(() => new Set(players.map((p) => p.scoreId).filter(Boolean)), [players]);

  const fetchReplayForScore = async (score: OsuDroidApiScore, fallbackColor: string): Promise<BattlePlayerEntry> => {
    const id = `lb-${score.scoreId}`;
    try {
      const res = await fetch(apiUrl(`/api/replays/fetch?scoreId=${encodeURIComponent(score.scoreId)}&hash=${encodeURIComponent(score.hash || '')}`));
      if (!res.ok) throw new Error('Replay is unavailable');
      const buf = await res.arrayBuffer();
      const parsed = await parseReplayFile(new Uint8Array(buf), `${score.username}_${score.scoreId}.odr`);
      return {
        id,
        name: score.username || parsed.playerName || 'Player',
        color: fallbackColor,
        source: 'leaderboard',
        scoreId: score.scoreId,
        replay: parsed,
        mods: parsed.mods.length ? parsed.mods : parseApiMods(score.mods),
        maxCombo: score.combo || parsed.stats.maxCombo,
        targetScore: score.score || parsed.stats.score,
        targetPp: score.pp,
        targetAcc: score.accuracy,
        status: 'ready',
      };
    } catch {
      return {
        id,
        name: score.username || 'Player',
        color: fallbackColor,
        source: 'leaderboard',
        scoreId: score.scoreId,
        mods: parseApiMods(score.mods),
        maxCombo: score.combo,
        targetScore: score.score,
        targetPp: score.pp,
        targetAcc: score.accuracy,
        status: 'error',
        error: 'Failed to load the replay file',
      };
    }
  };

  const toggleSelect = (scoreId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(scoreId)) next.delete(scoreId);
      else next.add(scoreId);
      return next;
    });
  };

  const handleAddSelected = async () => {
    const picks = leaderboardScores.filter((s) => selectedIds.has(s.scoreId) && !existingScoreIds.has(s.scoreId));
    if (picks.length === 0) return;

    const startLen = players.length;
    const placeholders: BattlePlayerEntry[] = picks.map((s, idx) => ({
      id: `lb-${s.scoreId}`,
      name: s.username,
      color: getBattlePlayerColor(startLen + idx, startLen + picks.length),
      source: 'leaderboard',
      scoreId: s.scoreId,
      mods: parseApiMods(s.mods),
      maxCombo: s.combo,
      targetScore: s.score,
      targetPp: s.pp,
      targetAcc: s.accuracy,
      status: 'loading',
    }));
    onChangePlayers((prev) => [...prev, ...placeholders]);
    if (!battle.enabled) onChangeBattle({ ...battle, enabled: true });
    setSelectedIds(new Set());

    // Load replays with small concurrency so low-spec VMs/browsers stay responsive
    const queue = picks.map((score, idx) => ({ score, color: placeholders[idx].color! }));
    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const item = queue[cursor++];
        const result = await fetchReplayForScore(item.score, item.color);
        onChangePlayers((prev) => prev.map((p) => (p.id === result.id ? result : p)));
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
  };

  const handleAddManualNames = async () => {
    const names = manualNames
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length === 0) return;
    if (!beatmap) {
      setManualMsg('Select a beatmap first.');
      return;
    }

    setManualBusy(true);
    setManualMsg(null);
    let sourceBoard = leaderboardScores;
    if (sourceBoard.length === 0 && beatmap.metadata.md5) {
      try {
        const res = await fetch(apiUrl(`/api/osudroid/leaderboard?hash=${encodeURIComponent(beatmap.metadata.md5)}&limit=100`));
        if (res.ok) {
          const data = (await res.json()) as { scores?: OsuDroidApiScore[] };
          if (Array.isArray(data.scores)) sourceBoard = data.scores;
        }
      } catch {
        // fallback to name-only entries below
      }
    }

    const added: string[] = [];
    const missing: string[] = [];
    const startLen = players.length;
    const tasks: Array<{ score: OsuDroidApiScore; color: string }> = [];
    const placeholders: BattlePlayerEntry[] = [];

    names.forEach((rawName, idx) => {
      const lower = rawName.toLowerCase();
      const matched = sourceBoard.find((s) => s.username.toLowerCase() === lower);
      const color = getBattlePlayerColor(startLen + idx, startLen + names.length);
      if (matched) {
        if (existingScoreIds.has(matched.scoreId)) return;
        placeholders.push({
          id: `lb-${matched.scoreId}`,
          name: matched.username,
          color,
          source: 'manual',
          scoreId: matched.scoreId,
          mods: parseApiMods(matched.mods),
          maxCombo: matched.combo,
          targetScore: matched.score,
          targetPp: matched.pp,
          targetAcc: matched.accuracy,
          status: 'loading',
        });
        tasks.push({ score: matched, color });
        added.push(matched.username);
      } else {
        missing.push(rawName);
      }
    });

    if (placeholders.length > 0) {
      onChangePlayers((prev) => [...prev, ...placeholders]);
      if (!battle.enabled) onChangeBattle({ ...battle, enabled: true });
      for (const t of tasks) {
        const result = await fetchReplayForScore(t.score, t.color);
        result.source = 'manual';
        onChangePlayers((prev) => prev.map((p) => (p.id === result.id ? result : p)));
      }
    }

    setManualBusy(false);
    setManualNames('');
    if (missing.length > 0) {
      setManualMsg(`Not found on the beatmap leaderboard: ${missing.join(', ')}`);
    } else if (added.length > 0) {
      setManualMsg(`Added: ${added.length}`);
    }
  };

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    const loaded: BattlePlayerEntry[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      try {
        const buf = new Uint8Array(await f.arrayBuffer());
        const parsed = await parseReplayFile(buf, f.name);
        loaded.push({
          id: `file-${Date.now()}-${i}`,
          name: parsed.playerName || f.name.replace(/\.(odr|edr|osr)$/i, ''),
          color: getBattlePlayerColor(players.length + i, players.length + files.length),
          source: 'file',
          replay: parsed,
          mods: parsed.mods,
          maxCombo: parsed.stats.maxCombo,
          targetScore: parsed.stats.score,
          targetAcc: parsed.stats.accuracy,
          status: 'ready',
        });
      } catch {
        // skip unreadable file
      }
    }
    if (loaded.length > 0) {
      onChangePlayers((prev) => [...prev, ...loaded]);
      if (!battle.enabled) onChangeBattle({ ...battle, enabled: true });
    }
  };

  const activeModeMeta = BATTLE_MODES.find((m) => m.id === battle.mode) ?? BATTLE_MODES[0];

  return (
    <div className="flex flex-col h-full overflow-y-auto px-4 py-4 space-y-5 text-[13px] text-[#FAF4F7]">
      {/* Mode toggle & header */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="font-display font-semibold text-[15px] text-[#FAF4F7] leading-tight">
            Battle
          </div>
          <div className="text-[12px] text-[#9A8B94] mt-0.5">
            Knockout mode in the danser-go style
          </div>
        </div>
        <button
          type="button"
          onClick={() => onChangeBattle({ ...battle, enabled: !battle.enabled })}
          className={`shrink-0 whitespace-nowrap px-3 h-8 rounded-md text-[12px] font-medium transition-colors ${
            battle.enabled
              ? 'bg-[#F4A9C4] text-[#0A080A]'
              : 'bg-[#171216] text-[#D8C8D2] hover:bg-[#221A20]'
          }`}
        >
          {battle.enabled ? 'On' : 'Enable'}
        </button>
      </div>

      {/* Knockout mode & sort */}
      <div className="pt-4 border-t border-[#241B21] space-y-3">
        <div className="text-[12px] text-[#9A8B94]">Rules</div>
        <div className="grid grid-cols-2 gap-1.5">
          {BATTLE_MODES.map((m) => {
            const active = battle.mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onChangeBattle({ ...battle, mode: m.id })}
                className={`px-2.5 py-2 rounded-md text-left transition-colors whitespace-nowrap truncate text-[12px] font-medium ${
                  active
                    ? 'bg-[#F4A9C4]/15 text-[#F4A9C4]'
                    : 'bg-[#120E11] text-[#C8B8C1] hover:bg-[#1B151A]'
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>
        <p className="text-[12px] text-[#8E7F88]">{activeModeMeta.hint}</p>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-[12px] text-[#9A8B94]">Sort</span>
          <div className="flex items-center gap-1 bg-[#120E11] p-0.5 rounded-md">
            {SORT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeBattle({ ...battle, sortBy: opt.id })}
                className={`px-2.5 py-1 rounded text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                  battle.sortBy === opt.id
                    ? 'bg-[#251C22] text-[#FAF4F7] font-medium'
                    : 'text-[#9A8B94] hover:text-[#FAF4F7]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Leaderboard multi-select picker */}
      <div className="pt-4 border-t border-[#241B21] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] text-[#9A8B94] flex items-center gap-1.5">
            <Trophy className="w-3.5 h-3.5" />
            Beatmap leaderboard
          </span>
          <button
            type="button"
            disabled={!beatmap || leaderboardLoading}
            onClick={onFetchLeaderboard}
            className="text-[12px] text-[#F4A9C4] hover:text-[#FFD1E2] disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
          >
            {leaderboardLoading ? 'Loading…' : leaderboardScores.length > 0 ? 'Refresh' : 'Load leaderboard'}
          </button>
        </div>

        {leaderboardScores.length > 0 ? (
          <>
            <div className="max-h-48 overflow-y-auto divide-y divide-[#1D161B]">
              {leaderboardScores.slice(0, 50).map((sc, i) => {
                const alreadyAdded = existingScoreIds.has(sc.scoreId);
                const checked = selectedIds.has(sc.scoreId);
                return (
                  <button
                    key={sc.scoreId}
                    type="button"
                    disabled={alreadyAdded}
                    onClick={() => toggleSelect(sc.scoreId)}
                    className={`w-full flex items-center justify-between gap-2 py-2 px-1 text-left transition-colors ${
                      alreadyAdded ? 'opacity-40' : 'hover:bg-[#141013]'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center shrink-0 transition-colors ${
                          checked || alreadyAdded
                            ? 'bg-[#F4A9C4] text-[#0A080A]'
                            : 'border border-[#3A2D35]'
                        }`}
                      >
                        {(checked || alreadyAdded) && <Check className="w-3 h-3" />}
                      </span>
                      <span className="font-mono text-[11px] text-[#8E7F88] tabular-nums w-5 shrink-0">
                        {i + 1}
                      </span>
                      <span className="truncate text-[12px] text-[#FAF4F7]">{sc.username}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] tabular-nums text-[#9A8B94]">
                      <span>{(sc.accuracy * 100).toFixed(1)}%</span>
                      {sc.mods && sc.mods !== 'NM' && <span className="text-[#F4A9C4]">{sc.mods}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={handleAddSelected}
                className="w-full h-9 rounded-md bg-[#F4A9C4] text-[#0A080A] text-[12px] font-semibold hover:bg-[#FFC0D7] transition-colors"
              >
                Add selected ({selectedIds.size})
              </button>
            )}
          </>
        ) : (
          <p className="text-[12px] text-[#7E7079]">
            {beatmap ? 'Press "Load leaderboard" to pick players straight from the beatmap ranking.' : 'Select a beatmap to load its leaderboard.'}
          </p>
        )}
      </div>

      {/* Manual names input */}
      <div className="pt-4 border-t border-[#241B21] space-y-2.5">
        <label className="text-[12px] text-[#9A8B94] flex items-center gap-1.5">
          <UserPlus className="w-3.5 h-3.5" />
          Add by name
        </label>
        <textarea
          rows={2}
          value={manualNames}
          onChange={(e) => setManualNames(e.target.value)}
          placeholder="Usernames separated by commas or new lines"
          className="w-full rounded-md bg-[#120E11] px-3 py-2 text-[12px] text-[#FAF4F7] placeholder:text-[#6B5D66] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F4A9C4] resize-none"
        />
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={manualBusy || !manualNames.trim()}
            onClick={handleAddManualNames}
            className="flex-1 h-8 rounded-md bg-[#1B151A] text-[#FAF4F7] text-[12px] font-medium hover:bg-[#261D24] disabled:opacity-40 flex items-center justify-center gap-1.5 transition-colors"
          >
            {manualBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Find and add
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="h-8 px-3 rounded-md bg-[#120E11] text-[#C8B8C1] text-[12px] hover:bg-[#1B151A] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            Files
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".odr,.edr,.osr"
            className="hidden"
            onChange={handleUploadFiles}
          />
        </div>
        {manualMsg && <p className="text-[12px] text-[#9A8B94]">{manualMsg}</p>}
      </div>

      {/* Player roster */}
      <div className="pt-4 border-t border-[#241B21] space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[12px] text-[#9A8B94] flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5" />
            Players ({players.length + (battle.addDanser ? 1 : 0)})
          </span>
          {players.length > 0 && (
            <button
              type="button"
              onClick={() => onChangePlayers([])}
              className="text-[12px] text-[#8E7F88] hover:text-[#F4A9C4] flex items-center gap-1 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              Clear
            </button>
          )}
        </div>

        <label className="flex items-center justify-between py-1.5 cursor-pointer">
          <span className="text-[12px] text-[#C8B8C1]">Add the danser auto-cursor</span>
          <input
            type="checkbox"
            checked={battle.addDanser}
            onChange={(e) => onChangeBattle({ ...battle, addDanser: e.target.checked })}
            className="accent-[#F4A9C4] w-4 h-4"
          />
        </label>

        {players.length > 0 && (
          <div className="divide-y divide-[#1D161B]">
            {players.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 py-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: p.color ?? '#F4A9C4' }}
                  />
                  <span className="truncate text-[12px] text-[#FAF4F7]">{p.name}</span>
                  {p.mods.length > 0 && (
                    <span className="text-[11px] font-mono text-[#9A8B94] shrink-0">
                      +{p.mods.join('')}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {p.status === 'loading' && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F4A9C4]" />}
                  {p.status === 'error' && (
                    <span className="text-[11px] text-[#F28B9E]" title={p.error}>
                      error
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onChangePlayers((prev) => prev.filter((item) => item.id !== p.id))}
                    className="text-[#7E7079] hover:text-[#FAF4F7] p-0.5 transition-colors"
                    aria-label={`Remove ${p.name}`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Collapsible advanced knockout tuning */}
      <div className="pt-4 border-t border-[#241B21]">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="w-full flex items-center justify-between text-[12px] text-[#9A8B94] hover:text-[#FAF4F7] py-1 transition-colors"
        >
          <span>Extra options</span>
          {showAdvanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </button>

        {showAdvanced && (
          <div className="mt-3 space-y-3 text-[12px]">
            <label className="flex items-center justify-between">
              <span className="text-[#C8B8C1]">Live sorting</span>
              <input
                type="checkbox"
                checked={battle.liveSort}
                onChange={(e) => onChangeBattle({ ...battle, liveSort: e.target.checked })}
                className="accent-[#F4A9C4] w-4 h-4"
              />
            </label>
            <label className="flex items-center justify-between">
              <span className="text-[#C8B8C1]">Revive at the end</span>
              <input
                type="checkbox"
                checked={battle.revivePlayersAtEnd}
                onChange={(e) => onChangeBattle({ ...battle, revivePlayersAtEnd: e.target.checked })}
                className="accent-[#F4A9C4] w-4 h-4"
              />
            </label>
            <label className="flex items-center justify-between">
              <span className="text-[#C8B8C1]">Hide the list during breaks</span>
              <input
                type="checkbox"
                checked={battle.hideOverlayOnBreaks}
                onChange={(e) => onChangeBattle({ ...battle, hideOverlayOnBreaks: e.target.checked })}
                className="accent-[#F4A9C4] w-4 h-4"
              />
            </label>

            <div className="space-y-1">
              <div className="flex justify-between text-[#9A8B94] font-mono tabular-nums">
                <span>Start grace period</span>
                <span>{battle.graceEndTimeSec} s</span>
              </div>
              <input
                type="range"
                min={-10}
                max={60}
                step={1}
                value={battle.graceEndTimeSec}
                onChange={(e) => onChangeBattle({ ...battle, graceEndTimeSec: Number(e.target.value) })}
                className="w-full accent-[#F4A9C4]"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[#9A8B94] font-mono tabular-nums">
                <span>Min. survivors</span>
                <span>{battle.minPlayers}</span>
              </div>
              <input
                type="range"
                min={1}
                max={10}
                step={1}
                value={battle.minPlayers}
                onChange={(e) => onChangeBattle({ ...battle, minPlayers: Number(e.target.value) })}
                className="w-full accent-[#F4A9C4]"
              />
            </div>

            {battle.mode === 'x_replays' && (
              <div className="space-y-1">
                <div className="flex justify-between text-[#9A8B94] font-mono tabular-nums">
                  <span>Min. combo for a mark</span>
                  <span>{battle.bubbleMinimumCombo}x</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1000}
                  step={25}
                  value={battle.bubbleMinimumCombo}
                  onChange={(e) => onChangeBattle({ ...battle, bubbleMinimumCombo: Number(e.target.value) })}
                  className="w-full accent-[#F4A9C4]"
                />
              </div>
            )}

            <div className="space-y-1">
              <div className="flex justify-between text-[#9A8B94] font-mono tabular-nums">
                <span>Min. cursor</span>
                <span>{battle.minCursorSize.toFixed(1)}</span>
              </div>
              <input
                type="range"
                min={1.5}
                max={7.0}
                step={0.5}
                value={battle.minCursorSize}
                onChange={(e) => onChangeBattle({ ...battle, minCursorSize: Number(e.target.value) })}
                className="w-full accent-[#F4A9C4]"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
