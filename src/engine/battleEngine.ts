import {
  sampleAutoCursor,
  sampleReplayPointers,
  sampleReplayTrailStrokes,
  buildReplayTimelineStats,
  type SampledReplayPointer,
  type SampledTrailStroke,
} from './replayParser';
import type { DanceConfigOptions } from './danserMovers';
import type {
  AutoPlayStyle,
  BattleMode,
  BattlePlayerEntry,
  BattleSettings,
  BeatmapData,
  ModKey,
  SkinAssets,
} from '../types/osu';
import type { ComputedDifficulty } from './osuParser';

const OSU_HEIGHT = 384;

export const DEFAULT_BATTLE_SETTINGS: BattleSettings = {
  enabled: false,
  mode: 'combo_break',
  sortBy: 'score',
  liveSort: true,
  graceEndTimeSec: -10,
  minPlayers: 1,
  bubbleMinimumCombo: 200,
  revivePlayersAtEnd: false,
  hideOverlayOnBreaks: false,
  addDanser: false,
  minCursorSize: 3.0,
  maxCursorSize: 7.0,
};

// High-contrast distinct palette inspired by danser-go HSV rainbow generation
const BATTLE_PALETTE = [
  '#F4A9C4', '#63E2B7', '#70C0E8', '#F2C97D', '#B69CFF',
  '#FF8A9E', '#8CE99A', '#74C0FC', '#FFD43B', '#DA77F2',
  '#FF922B', '#66D9E8', '#C0EB75', '#FFA8A8', '#B197FC',
  '#38D9A9', '#A5D8FF', '#FFE066', '#E599F7', '#FFC078',
];

export function getBattlePlayerColor(index: number, total: number): string {
  if (index < BATTLE_PALETTE.length && total <= BATTLE_PALETTE.length) {
    return BATTLE_PALETTE[index];
  }
  const hue = Math.round(((index * 137.508) % 360));
  return `hsl(${hue}, 82%, 72%)`;
}

export interface BattleEventSnapshot {
  objIndex: number;
  time: number;
  judgement: 300 | 100 | 50 | 0;
  score: number;
  combo: number;
  maxCombo: number;
  prevCombo: number;
  comboBreak: boolean;
  accuracy: number;
  pp: number;
  count300: number;
  count100: number;
  count50: number;
  countMiss: number;
  gradeKey: string;
  ox: number;
  oy: number;
}

export interface BattlePlayerRuntime {
  entry: BattlePlayerEntry;
  color: string;
  oldIndex: number; // deterministic index for colors
  events: BattleEventSnapshot[];
  trail: Array<{ x: number; y: number; time: number }>;
  isReplayCursor: boolean;
  activePointers: SampledReplayPointer[];
  replayStrokes: SampledTrailStroke[];
  // Dynamic simulation state at current timeMs
  eventIdx: number;
  score: number;
  pp: number;
  accuracy: number;
  combo: number;
  sCombo: number;
  maxCombo: number;
  count300: number;
  count100: number;
  count50: number;
  countMiss: number;
  gradeKey: string;
  hasBroken: boolean;
  breakTime: number;
  revived: boolean;
  lastHitJudg: 100 | 50 | 0 | null;
  lastHitTime: number;
  k1Pressed: boolean;
  k2Pressed: boolean;
  cursorX: number;
  cursorY: number;
  cursorDown: boolean;
  // Animated row layout state
  displayRank: number;
  animFromRank: number;
  animToRank: number;
  animStartMs: number;
  animDurationMs: number;
  rowFade: number; // 0..1
  rowHeightFactor: number; // 0..1
  deathTimeMs: number;
  reviveTimeMs: number;
  modsStr: string;
}

export interface BattleBubble {
  x: number;
  y: number;
  spawnTime: number;
  endTime: number;
  playerName: string;
  color: string;
  combo: number;
  judgement: 100 | 50 | 0;
  isOneVsOne: boolean;
  seed: number;
}

function easeInOutQuad(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function easeOutQuad(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return 1 - (1 - x) * (1 - x);
}

function easeInQuad(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x;
}

function easeOutElastic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  if (x === 0 || x === 1) return x;
  const c4 = (2 * Math.PI) / 3;
  return Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * c4) + 1;
}

function computeGrade(c300: number, c100: number, c50: number, cMiss: number, mods: ModKey[]): string {
  const total = c300 + c100 + c50 + cMiss;
  if (total === 0) return 'ranking-xh-small';
  const hdOrFl = mods.includes('HD') || mods.includes('FL') || mods.includes('TC');
  const ratio300 = c300 / total;
  const ratio50 = c50 / total;
  if (c100 === 0 && c50 === 0 && cMiss === 0) return hdOrFl ? 'ranking-xh-small' : 'ranking-x-small';
  if (ratio300 > 0.9 && ratio50 <= 0.01 && cMiss === 0) return hdOrFl ? 'ranking-sh-small' : 'ranking-s-small';
  if ((ratio300 > 0.8 && cMiss === 0) || ratio300 > 0.9) return 'ranking-a-small';
  if ((ratio300 > 0.7 && cMiss === 0) || ratio300 > 0.8) return 'ranking-b-small';
  if (ratio300 > 0.6) return 'ranking-c-small';
  return 'ranking-d-small';
}

function formatModTag(mods: ModKey[]): string {
  if (!mods.length) return '';
  return `+${mods.join('')}`;
}

function seededRand(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Computes approximate max pp for the beatmap matching the renderer's lightweight estimator
 * so battle PP live sorting stays responsive on low-spec 2-core VMs without heavy strain calc.
 */
function estimateMapMaxPp(map: BeatmapData, diff: ComputedDifficulty, mods: ModKey[]): number {
  const totalObjs = Math.max(1, map.hitObjects.length);
  const drainSec = Math.max(
    10,
    ((map.hitObjects[totalObjs - 1]?.endTime ?? map.metadata.duration) - (map.hitObjects[0]?.time ?? 0)) /
      1000 /
      Math.max(0.25, diff.speedMultiplier),
  );
  const nps = totalObjs / drainSec;
  const estSr = Math.max(
    1.2,
    Math.min(11.5, 1.45 * Math.pow(nps, 0.56) * (0.88 + diff.cs * 0.03) * (0.9 + diff.od * 0.02)),
  );
  const modBonus =
    (mods.includes('HD') ? 1.06 : 1) *
    (mods.includes('HR') ? 1.04 : 1) *
    (mods.includes('FL') ? 1.12 : 1) *
    (mods.includes('DT') || mods.includes('NC') ? 1.15 : 1);
  return (Math.pow(Math.max(0.5, 5 * Math.max(1, estSr / 0.0675) - 4), 2.2) / 10000) * modBonus;
}

export class DanserBattleEngine {
  private map: BeatmapData | null = null;
  private diff: ComputedDifficulty | null = null;
  private settings: BattleSettings = { ...DEFAULT_BATTLE_SETTINGS };
  private players: BattlePlayerRuntime[] = [];
  private sortedOrder: BattlePlayerRuntime[] = [];
  private bubbles: BattleBubble[] = [];
  private lastObjIndexProcessed = -1;
  private lastTimeMs = -1;
  private revivedAll = false;
  private overlayAlpha = 1;
  private maxEventsLen = 0;
  private lastSkinRef: SkinAssets | null = null;
  private tintedSpriteCache = new WeakMap<ImageBitmap | HTMLImageElement, Map<string, HTMLCanvasElement>>();
  private trailDurationMs = 180;
  private trailUseLong = false;
  private trailStepOsu = 8;
  private trailMaxPts = 28;

  public configure(
    map: BeatmapData | null,
    diff: ComputedDifficulty | null,
    entries: BattlePlayerEntry[],
    settings: BattleSettings,
    hardRock: boolean,
  ): void {
    this.map = map;
    this.diff = diff;
    this.settings = { ...settings };
    this.players = [];
    this.sortedOrder = [];
    this.bubbles = [];
    this.lastObjIndexProcessed = -1;
    this.lastTimeMs = -1;
    this.revivedAll = false;
    this.overlayAlpha = 1;
    this.maxEventsLen = 0;

    if (!map || !diff) return;

    const list: BattlePlayerEntry[] = entries.filter((e) => e.status === 'ready');
    if (settings.addDanser && !list.some((e) => e.source === 'auto')) {
      list.push({
        id: '__danser__',
        name: 'danser',
        source: 'auto',
        mods: ['AT'],
        status: 'ready',
      });
    }

    const total = Math.max(1, list.length);
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      const color = entry.color ?? getBattlePlayerColor(i, total);
      const events = this.buildPlayerEvents(map, diff, entry, hardRock);
      if (events.length > this.maxEventsLen) this.maxEventsLen = events.length;

      const rt: BattlePlayerRuntime = {
        entry,
        color,
        oldIndex: i,
        events,
        trail: [],
        isReplayCursor: Boolean(entry.replay && entry.replay.frames.length > 0 && entry.source !== 'auto'),
        activePointers: [],
        replayStrokes: [],
        eventIdx: -1,
        score: 0,
        pp: 0,
        accuracy: 1,
        combo: 0,
        sCombo: 0,
        maxCombo: 0,
        count300: 0,
        count100: 0,
        count50: 0,
        countMiss: 0,
        gradeKey: 'ranking-xh-small',
        hasBroken: false,
        breakTime: 0,
        revived: false,
        lastHitJudg: null,
        lastHitTime: -1e9,
        k1Pressed: false,
        k2Pressed: false,
        cursorX: 256,
        cursorY: 192,
        cursorDown: false,
        displayRank: i,
        animFromRank: i,
        animToRank: i,
        animStartMs: -1e9,
        animDurationMs: 200,
        rowFade: 1,
        rowHeightFactor: 1,
        deathTimeMs: -1e9,
        reviveTimeMs: -1e9,
        modsStr: formatModTag(entry.mods),
      };
      this.players.push(rt);
    }

    // Initial shuffle when liveSort is enabled (exact danser-go knockoutoverlay.go behavior)
    if (settings.liveSort && this.players.length > 1) {
      this.sortedOrder = [...this.players].sort(
        (a, b) => seededRand(a.oldIndex * 31 + 7) - seededRand(b.oldIndex * 31 + 7),
      );
    } else {
      this.sortedOrder = [...this.players];
    }

    for (let i = 0; i < this.sortedOrder.length; i++) {
      this.sortedOrder[i].displayRank = i;
      this.sortedOrder[i].animFromRank = i;
      this.sortedOrder[i].animToRank = i;
    }
  }

  private buildPlayerEvents(
    map: BeatmapData,
    diff: ComputedDifficulty,
    entry: BattlePlayerEntry,
    hardRock: boolean,
  ): BattleEventSnapshot[] {
    const objs = map.hitObjects;
    const totalObjs = Math.max(1, objs.length);
    const maxPp = entry.targetPp && entry.targetPp > 0 ? entry.targetPp : estimateMapMaxPp(map, diff, entry.mods);
    const out: BattleEventSnapshot[] = [];

    if (entry.replay && entry.replay.frames.length > 0 && entry.source !== 'auto') {
      const built = buildReplayTimelineStats(
        map,
        entry.replay,
        true,
        hardRock,
        diff.hitWindow300,
        diff.hitWindow100,
        diff.hitWindow50,
        diff.circleRadius,
        entry.mods,
        entry.replay.modSettings,
      );
      const timeline = built.events;
      let c300 = 0;
      let c100 = 0;
      let c50 = 0;
      let cMiss = 0;
      let maxCombo = 0;
      let prevCombo = 0;
      for (let i = 0; i < objs.length; i++) {
        const obj = objs[i];
        const t = timeline[i];
        const judg = t ? t.judgement : 300;
        const combo = t ? t.combo : prevCombo + 1;
        const score = t ? t.score : 0;
        if (judg === 300) c300++;
        else if (judg === 100) c100++;
        else if (judg === 50) c50++;
        else cMiss++;
        if (combo > maxCombo) maxCombo = combo;
        const total = c300 + c100 + c50 + cMiss;
        const acc = total > 0 ? (c300 * 300 + c100 * 100 + c50 * 50) / (total * 300) : 1;
        const comboBreak = judg === 0 || (prevCombo > 0 && combo < prevCombo);
        const pp =
          maxPp *
          Math.pow(Math.max(0.05, acc), 4.2) *
          Math.pow(0.97, cMiss) *
          Math.min(1, Math.pow(Math.max(1, maxCombo) / totalObjs, 0.35)) *
          ((i + 1) / totalObjs);
        const oy = hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY;
        out.push({
          objIndex: i,
          time: obj.type === 'slider' ? obj.endTime : obj.time,
          judgement: judg,
          score,
          combo,
          maxCombo,
          prevCombo,
          comboBreak,
          accuracy: acc,
          pp,
          count300: c300,
          count100: c100,
          count50: c50,
          countMiss: cMiss,
          gradeKey: computeGrade(c300, c100, c50, cMiss, entry.mods),
          ox: obj.stackedX,
          oy,
        });
        prevCombo = combo;
      }
      return out;
    }

    // Auto / fallback deterministic run
    let c300 = 0;
    let combo = 0;
    let score = 0;
    const modScoreMult =
      (entry.mods.includes('HD') ? 1.06 : 1) *
      (entry.mods.includes('HR') ? 1.04 : 1) *
      (entry.mods.includes('DT') || entry.mods.includes('NC') ? 1.12 : 1) *
      (entry.mods.includes('FL') ? 1.12 : 1);
    const diffMult = Math.round((diff.hp + diff.cs + diff.od + totalObjs / 100) / 8 + 2);

    for (let i = 0; i < objs.length; i++) {
      const obj = objs[i];
      c300++;
      combo++;
      score += 300 + Math.round((300 * Math.max(0, combo - 1) * diffMult * modScoreMult) / 25);
      const oy = hardRock ? OSU_HEIGHT - obj.stackedY : obj.stackedY;
      out.push({
        objIndex: i,
        time: obj.type === 'slider' ? obj.endTime : obj.time,
        judgement: 300,
        score,
        combo,
        maxCombo: combo,
        prevCombo: combo - 1,
        comboBreak: false,
        accuracy: 1,
        pp: maxPp * ((i + 1) / totalObjs),
        count300: c300,
        count100: 0,
        count50: 0,
        countMiss: 0,
        gradeKey: computeGrade(c300, 0, 0, 0, entry.mods),
        ox: obj.stackedX,
        oy,
      });
    }
    return out;
  }

  public getPlayerCount(): number {
    return this.players.length;
  }

  public getAliveCount(): number {
    let alive = 0;
    for (let i = 0; i < this.players.length; i++) {
      if (!this.players[i].hasBroken) alive++;
    }
    return alive;
  }

  /**
   * Exact danser-go knockoutoverlay.go dynamic cursor scaling formula.
   * Returns a multiplier relative to our renderer's base cursor size.
   */
  public getCursorSizeScale(): number {
    const total = Math.max(1, this.players.length);
    const alive = this.getAliveCount();
    const minSz = this.settings.minCursorSize || 3.0;
    const maxSz = Math.max(minSz, this.settings.maxCursorSize || 7.0);
    const raw = minSz + (maxSz - minSz) * Math.pow(1 - Math.sin((alive / Math.max(51, total)) * (Math.PI / 2)), 3);
    // Normalize around danser-go default 7.0 -> ~1.0x renderer base cursor
    return Math.max(0.45, Math.min(1.6, raw / 7.0));
  }

  private resetSimulationState(): void {
    this.bubbles = [];
    this.lastObjIndexProcessed = -1;
    this.revivedAll = false;
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      p.eventIdx = -1;
      p.score = 0;
      p.pp = 0;
      p.accuracy = 1;
      p.combo = 0;
      p.sCombo = 0;
      p.maxCombo = 0;
      p.count300 = 0;
      p.count100 = 0;
      p.count50 = 0;
      p.countMiss = 0;
      p.gradeKey = 'ranking-xh-small';
      p.hasBroken = false;
      p.breakTime = 0;
      p.revived = false;
      p.lastHitJudg = null;
      p.lastHitTime = -1e9;
      p.rowFade = 1;
      p.rowHeightFactor = 1;
      p.deathTimeMs = -1e9;
      p.reviveTimeMs = -1e9;
      p.trail.length = 0;
      p.activePointers = [];
      p.replayStrokes = [];
    }
    if (this.settings.liveSort && this.players.length > 1) {
      this.sortedOrder = [...this.players].sort(
        (a, b) => seededRand(a.oldIndex * 31 + 7) - seededRand(b.oldIndex * 31 + 7),
      );
    } else {
      this.sortedOrder = [...this.players];
    }
    for (let i = 0; i < this.sortedOrder.length; i++) {
      this.sortedOrder[i].displayRank = i;
      this.sortedOrder[i].animFromRank = i;
      this.sortedOrder[i].animToRank = i;
    }
  }

  private shouldEliminate(
    mode: BattleMode,
    p: BattlePlayerRuntime,
    ev: BattleEventSnapshot,
    timeMs: number,
  ): boolean {
    if (p.entry.source === 'auto') return false;
    const minAlive = Math.max(1, this.settings.minPlayers);
    if (this.getAliveCount() <= minAlive) return false;

    const graceMs = this.settings.graceEndTimeSec * 1000;
    if (mode === 'combo_break') {
      return ev.comboBreak && ev.objIndex !== 0 && timeMs > graceMs;
    }
    if (mode === 'max_combo') {
      const targetMax = p.entry.maxCombo ?? p.events[p.events.length - 1]?.maxCombo ?? 0;
      return ev.comboBreak && targetMax > 5 && Math.abs(p.sCombo - targetMax) < 5;
    }
    if (mode === 'ss_or_quit') {
      return ev.judgement === 100 || ev.judgement === 50 || ev.judgement === 0 || ev.comboBreak;
    }
    // x_replays & vs do not eliminate
    return false;
  }

  private sortPlayers(timeMs: number, instant = false): void {
    const sortBy = this.settings.sortBy;
    const metric = (p: BattlePlayerRuntime) =>
      sortBy === 'pp' ? p.pp : sortBy === 'accuracy' ? p.accuracy : p.score;

    const prevIndex = new Map<BattlePlayerRuntime, number>();
    for (let i = 0; i < this.sortedOrder.length; i++) {
      prevIndex.set(this.sortedOrder[i], i);
    }

    this.sortedOrder.sort((a, b) => {
      if (a.hasBroken !== b.hasBroken) return a.hasBroken ? 1 : -1;
      if (a.hasBroken && b.hasBroken) {
        if (b.breakTime !== a.breakTime) return b.breakTime - a.breakTime;
      }
      const diff = metric(b) - metric(a);
      if (Math.abs(diff) > 1e-9) return diff;
      return a.oldIndex - b.oldIndex;
    });

    for (let i = 0; i < this.sortedOrder.length; i++) {
      const p = this.sortedOrder[i];
      const oldIdx = prevIndex.get(p) ?? i;
      if (instant) {
        p.displayRank = i;
        p.animFromRank = i;
        p.animToRank = i;
        p.animDurationMs = 0;
      } else if (oldIdx !== i) {
        p.animFromRank = p.displayRank;
        p.animToRank = i;
        p.animStartMs = timeMs;
        // Exact danser-go animation duration: 200ms + |Δidx| * 10ms
        p.animDurationMs = 200 + Math.abs(i - oldIdx) * 10;
      }
    }
  }

  public update(
    timeMs: number,
    frameDt: number,
    hardRock: boolean,
    activeBreak: { start: number; end: number; length: number } | null,
    didSeek: boolean,
    danceStyle: AutoPlayStyle = 'spline',
    danceOpts?: Partial<DanceConfigOptions>,
  ): void {
    if (!this.map || this.players.length === 0) return;

    if (didSeek || timeMs < this.lastTimeMs) {
      this.resetSimulationState();
    }
    this.lastTimeMs = timeMs;

    const mode = this.settings.mode;
    const hitObjects = this.map.hitObjects;
    const lastObjIdx = hitObjects.length - 1;
    let changedRankOrLife = false;

    // Advance each player's events up to timeMs
    for (let pi = 0; pi < this.players.length; pi++) {
      const p = this.players[pi];
      while (p.eventIdx + 1 < p.events.length && p.events[p.eventIdx + 1].time <= timeMs) {
        const nextIdx = p.eventIdx + 1;
        const ev = p.events[nextIdx];
        p.eventIdx = nextIdx;

        // Track previous combo for bubble display (sCombo in danser-go)
        const sComboBefore = p.sCombo;
        p.score = ev.score;
        p.pp = ev.pp;
        p.accuracy = ev.accuracy;
        p.combo = ev.combo;
        p.maxCombo = ev.maxCombo;
        p.count300 = ev.count300;
        p.count100 = ev.count100;
        p.count50 = ev.count50;
        p.countMiss = ev.countMiss;
        p.gradeKey = ev.gradeKey;

        if (ev.comboBreak) {
          p.sCombo = 0;
        } else {
          p.sCombo = ev.combo;
        }

        if (ev.judgement === 100 || ev.judgement === 50 || ev.judgement === 0) {
          p.lastHitJudg = ev.judgement;
          p.lastHitTime = ev.time;
        }

        const jitterX = (seededRand(pi * 97 + nextIdx * 13) - 0.5) * 10;
        const jitterY = (seededRand(pi * 131 + nextIdx * 17) - 0.5) * 10;

        if (!p.hasBroken) {
          const elim = this.shouldEliminate(mode, p, ev, ev.time);
          if (elim) {
            p.hasBroken = true;
            p.breakTime = ev.time;
            p.deathTimeMs = ev.time;
            changedRankOrLife = true;
            this.bubbles.push({
              x: ev.ox + jitterX,
              y: ev.oy + jitterY,
              spawnTime: ev.time,
              endTime: ev.time + 2000,
              playerName: p.entry.name,
              color: p.color,
              combo: sComboBefore,
              judgement: ev.judgement === 300 ? 0 : ev.judgement,
              isOneVsOne: false,
              seed: pi * 31 + nextIdx,
            });
          } else if (mode === 'x_replays' && ev.comboBreak && sComboBefore >= this.settings.bubbleMinimumCombo) {
            this.bubbles.push({
              x: ev.ox + jitterX,
              y: ev.oy + jitterY,
              spawnTime: ev.time,
              endTime: ev.time + 2000,
              playerName: p.entry.name,
              color: p.color,
              combo: sComboBefore,
              judgement: ev.judgement === 300 ? 0 : ev.judgement,
              isOneVsOne: false,
              seed: pi * 31 + nextIdx,
            });
          } else if (mode === 'vs' && (ev.judgement === 100 || ev.judgement === 50 || ev.judgement === 0)) {
            this.bubbles.push({
              x: ev.ox + jitterX,
              y: ev.oy + jitterY,
              spawnTime: ev.time,
              endTime: ev.time + 2000,
              playerName: p.entry.name,
              color: p.color,
              combo: ev.combo,
              judgement: ev.judgement,
              isOneVsOne: true,
              seed: pi * 31 + nextIdx,
            });
          }
        }

        if (nextIdx > this.lastObjIndexProcessed) {
          this.lastObjIndexProcessed = nextIdx;
          changedRankOrLife = true;
        }
      }

      // Optional revivePlayersAtEnd at last hit object (danser-go)
      if (
        this.settings.revivePlayersAtEnd &&
        !this.revivedAll &&
        lastObjIdx >= 0 &&
        this.lastObjIndexProcessed >= lastObjIdx
      ) {
        this.revivedAll = true;
        for (let r = 0; r < this.players.length; r++) {
          const rp = this.players[r];
          if (rp.hasBroken) {
            rp.hasBroken = false;
            rp.revived = true;
            rp.reviveTimeMs = timeMs;
          }
        }
        this.sortPlayers(timeMs, true);
      }

      // Update row fade & height collapse animations (danser-go timings)
      if (p.hasBroken) {
        const dtDead = Math.max(0, timeMs - p.deathTimeMs);
        p.rowFade = Math.max(0, 1 - dtDead / 3000);
        p.rowHeightFactor = dtDead < 2500 ? 1 : Math.max(0, 1 - easeOutQuad((dtDead - 2500) / 500));
      } else if (p.revived) {
        const dtRev = Math.max(0, timeMs - p.reviveTimeMs);
        p.rowFade = Math.min(1, dtRev / 750);
        p.rowHeightFactor = Math.min(1, easeInQuad(dtRev / 200));
      } else {
        p.rowFade = 1;
        p.rowHeightFactor = 1;
      }

      // Update animated row position
      if (p.animDurationMs > 0) {
        const ap = (timeMs - p.animStartMs) / p.animDurationMs;
        if (ap >= 1) {
          p.displayRank = p.animToRank;
          p.animDurationMs = 0;
        } else if (ap >= 0) {
          p.displayRank = p.animFromRank + (p.animToRank - p.animFromRank) * easeInOutQuad(ap);
        }
      }

      // Sample player cursor position(s), trail strokes, & key states
      if (p.isReplayCursor && p.entry.replay) {
        const ptrs = sampleReplayPointers(p.entry.replay, timeMs, hardRock, this.map);
        p.activePointers = ptrs;
        p.replayStrokes =
          this.trailDurationMs > 0 && (!p.hasBroken || p.rowFade > 0.05)
            ? sampleReplayTrailStrokes(p.entry.replay, timeMs, this.trailDurationMs, hardRock, this.map)
            : [];
        p.trail.length = 0;
        if (ptrs.length > 0) {
          const mainPtr = ptrs.find((pt) => pt.down) ?? ptrs[0];
          p.cursorX = mainPtr.x;
          p.cursorY = mainPtr.y;
          p.cursorDown = ptrs.some((pt) => pt.down);
          p.k1Pressed = ptrs.some((pt) => pt.down && pt.id % 2 === 0);
          p.k2Pressed = ptrs.some((pt) => pt.down && pt.id % 2 === 1);
        } else {
          // Finger is lifted (tap between notes); do not leave the cursor stuck down or drag-connect
          p.cursorDown = false;
          p.k1Pressed = false;
          p.k2Pressed = false;
        }
      } else {
        const auto = sampleAutoCursor(hitObjects, timeMs, hardRock, danceStyle, {
          preempt: this.diff?.preempt ?? 600,
          speed: this.diff?.speedMultiplier ?? 1,
          circleRadius: this.diff?.circleRadius ?? 32,
          breaks: this.map.breaks,
          ...danceOpts,
        });
        p.cursorX = auto.x;
        p.cursorY = auto.y;
        p.cursorDown = auto.down;
        p.k1Pressed = auto.k1;
        p.k2Pressed = auto.k2;
        p.activePointers = [
          {
            id: 0,
            x: auto.x,
            y: auto.y,
            down: auto.down,
            lastDownTime: auto.down ? timeMs : -1e9,
            releaseAgeMs: 0,
          },
        ];
        p.replayStrokes = [];

        // Maintain smooth skin-sprite cursor trail for explicit danser auto bot
        if (!p.hasBroken || p.rowFade > 0.05) {
          const lastPt = p.trail[p.trail.length - 1];
          if (!lastPt || timeMs < lastPt.time || timeMs - lastPt.time > 200) {
            p.trail.length = 0;
            p.trail.push({ x: p.cursorX, y: p.cursorY, time: timeMs });
          } else {
            const dx = p.cursorX - lastPt.x;
            const dy = p.cursorY - lastPt.y;
            const distOsu = Math.hypot(dx, dy);
            if (this.trailUseLong) {
              if (distOsu >= this.trailStepOsu) {
                const count = Math.min(36, Math.floor(distOsu / this.trailStepOsu));
                for (let k = 1; k <= count; k++) {
                  const frac = (k * this.trailStepOsu) / distOsu;
                  p.trail.push({
                    x: lastPt.x + dx * frac,
                    y: lastPt.y + dy * frac,
                    time: lastPt.time + (timeMs - lastPt.time) * frac,
                  });
                }
              }
            } else if (distOsu >= 2 || timeMs - lastPt.time >= 14) {
              p.trail.push({ x: p.cursorX, y: p.cursorY, time: timeMs });
            }
          }
          while (
            p.trail.length > 0 &&
            (timeMs - p.trail[0].time > this.trailDurationMs || p.trail.length > this.trailMaxPts)
          ) {
            p.trail.shift();
          }
        }
      }
    }

    if (changedRankOrLife && (this.settings.liveSort || this.sortedOrder.some((p) => p.hasBroken))) {
      this.sortPlayers(timeMs, false);
    }

    // Prune expired bubbles
    while (this.bubbles.length > 0 && timeMs > this.bubbles[0].endTime) {
      this.bubbles.shift();
    }

    // Break overlay fade (hideOverlayOnBreaks, 500ms OutQuad)
    const shouldHide = Boolean(this.settings.hideOverlayOnBreaks && activeBreak && activeBreak.length >= 1000);
    const targetAlpha = shouldHide ? 0 : 1;
    const step = Math.max(0.02, frameDt / 500);
    if (this.overlayAlpha < targetAlpha) this.overlayAlpha = Math.min(targetAlpha, this.overlayAlpha + step);
    else if (this.overlayAlpha > targetAlpha) this.overlayAlpha = Math.max(targetAlpha, this.overlayAlpha - step);

    // Keep unused warning quiet
    void this.maxEventsLen;
  }

  private getTintedSkinSprite(
    img: ImageBitmap | HTMLImageElement,
    color: string,
    maxDim = 96,
  ): HTMLCanvasElement {
    let byColor = this.tintedSpriteCache.get(img);
    if (!byColor) {
      byColor = new Map();
      this.tintedSpriteCache.set(img, byColor);
    }
    const existing = byColor.get(color);
    if (existing) return existing;

    const srcW = (img as HTMLImageElement).naturalWidth || img.width || 64;
    const srcH = (img as HTMLImageElement).naturalHeight || img.height || 64;
    const fit = Math.min(1, maxDim / Math.max(srcW, srcH, 1));
    const cw = Math.max(1, Math.round(srcW * fit));
    const ch = Math.max(1, Math.round(srcH * fit));

    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const gctx = c.getContext('2d');
    if (gctx) {
      // Multiply player color over skin texture while preserving original alpha mask & highlights
      gctx.drawImage(img, 0, 0, cw, ch);
      gctx.globalCompositeOperation = 'multiply';
      gctx.fillStyle = color;
      gctx.fillRect(0, 0, cw, ch);
      gctx.globalCompositeOperation = 'destination-in';
      gctx.drawImage(img, 0, 0, cw, ch);
      gctx.globalCompositeOperation = 'source-over';
    }
    if (byColor.size > 64) byColor.clear();
    byColor.set(color, c);
    return c;
  }

  public setTrailOptions(
    skin: SkinAssets,
    cursorTrailLength: number,
    longTrailEnabled?: boolean,
    longTrailLength?: number,
    longTrailDensity?: number,
  ): void {
    if (this.lastSkinRef !== skin) {
      this.tintedSpriteCache = new WeakMap();
      this.lastSkinRef = skin;
    }
    const trailImg = skin.images['cursortrail'];
    const trailScale = skin.imageScales?.['cursortrail'] ?? 1;
    const logicalTW = trailImg
      ? ((trailImg as HTMLImageElement).naturalWidth || trailImg.width || 32) / trailScale
      : 32;

    if (longTrailEnabled) {
      const len = Math.max(256, Math.min(8192, longTrailLength ?? 2048));
      const dens = Math.max(0.2, Math.min(3.0, longTrailDensity ?? 1.0));
      this.trailUseLong = true;
      this.trailDurationMs = Math.max(50, 300 * (1 + (len - 2048) / 4096));
      this.trailStepOsu = Math.max(2.5, ((logicalTW / 2.5) * 0.625) / dens);
      this.trailMaxPts = Math.min(96, Math.max(24, Math.round(len / 48)));
    } else {
      const maxTrail = Math.max(0, cursorTrailLength);
      this.trailUseLong = false;
      this.trailDurationMs = maxTrail <= 0 ? 0 : 100 + Math.max(0, maxTrail - 18) * 6;
      this.trailStepOsu = 6;
      this.trailMaxPts = Math.min(36, Math.max(0, Math.round(maxTrail * 0.9)));
    }
  }

  public drawPlayfieldLayer(
    ctx: CanvasRenderingContext2D,
    timeMs: number,
    osuToCanvasX: (x: number) => number,
    osuToCanvasY: (y: number) => number,
    scale: number,
    baseCursorSize: number,
    skin: SkinAssets,
  ): void {
    if (this.lastSkinRef !== skin) {
      this.tintedSpriteCache = new WeakMap();
      this.lastSkinRef = skin;
    }

    const cursorScaleMult = this.getCursorSizeScale();
    const cursorImg = skin.images['cursor'];
    const cursorMidImg = skin.images['cursormiddle'];
    const trailImg = skin.images['cursortrail'];
    const skinCursorScale = skin.config.cursorSize ?? 1;
    const expandEnabled = skin.config.cursorExpand !== false;
    const rotateCursor = Boolean(skin.config.cursorRotate);
    const rotateTrail = Boolean(skin.config.rotateCursorTrail);
    const rotAngle = rotateCursor ? ((timeMs / 14000) * Math.PI * 2) % (Math.PI * 2) : 0;

    const getLogical = (key: string, img: ImageBitmap | HTMLImageElement) => {
      const sc = skin.imageScales?.[key] ?? 1;
      const w = ((img as HTMLImageElement).naturalWidth || img.width || 64) / sc;
      const h = ((img as HTMLImageElement).naturalHeight || img.height || 64) / sc;
      return { w, h };
    };

    const baseMult = baseCursorSize * cursorScaleMult * skinCursorScale * (2 / 3) * scale;
    const logicalC = cursorImg ? getLogical('cursor', cursorImg) : { w: 76, h: 76 };
    const logicalM = cursorMidImg ? getLogical('cursormiddle', cursorMidImg) : null;
    const logicalT = trailImg ? getLogical('cursortrail', trailImg) : null;
    const tDrawW = logicalT ? logicalT.w * baseCursorSize * cursorScaleMult * skinCursorScale * scale * 1.15 : 0;
    const tDrawH = logicalT ? logicalT.h * baseCursorSize * cursorScaleMult * skinCursorScale * scale * 1.15 : 0;
    const getTrailAlpha = (ageMs: number) =>
      this.trailUseLong
        ? Math.max(0, Math.min(1, (this.trailDurationMs - ageMs) / 300))
        : Math.max(0, Math.min(1, 1 - ageMs / Math.max(1, this.trailDurationMs)));

    // 1. Draw tinted skin cursortrail + tinted skin cursor + cursormiddle for all players
    for (let i = this.sortedOrder.length - 1; i >= 0; i--) {
      const p = this.sortedOrder[i];
      const alpha = p.hasBroken ? p.rowFade : p.revived ? p.rowFade : 1;
      if (alpha <= 0.02) continue;

      const drawTrailSprite = (
        sprite: HTMLCanvasElement,
        sx: number,
        sy: number,
        gAlpha: number,
      ) => {
        ctx.globalAlpha = gAlpha;
        if (rotateTrail && rotAngle !== 0) {
          ctx.save();
          ctx.translate(sx, sy);
          ctx.rotate(rotAngle);
          ctx.drawImage(sprite, -tDrawW * 0.5, -tDrawH * 0.5, tDrawW, tDrawH);
          ctx.restore();
        } else {
          ctx.drawImage(sprite, sx - tDrawW * 0.5, sy - tDrawH * 0.5, tDrawW, tDrawH);
        }
      };

      // Draw skin cursortrail: split per DOWN/UP stroke for real replays (tap != drag)
      if (this.trailDurationMs > 0 && trailImg && logicalT) {
        const tintedTrail = this.getTintedSkinSprite(trailImg, p.color, 64);
        const alphaGain = this.trailUseLong ? 0.56 : 0.62;
        if (p.isReplayCursor) {
          if (p.replayStrokes.length > 0) {
            const stepPx = Math.max(
              2.5,
              this.trailUseLong ? this.trailStepOsu * scale : Math.min(tDrawW, tDrawH) * 0.34,
            );
            let stampCount = 0;
            const maxStamps = this.trailUseLong ? Math.min(256, this.trailMaxPts * 3) : 180;
            if (this.trailUseLong) {
              ctx.save();
              ctx.globalCompositeOperation = 'lighter';
            }
            for (let s = 0; s < p.replayStrokes.length && stampCount < maxStamps; s++) {
              const pts = p.replayStrokes[s].points;
              if (pts.length === 0) continue;
              for (let t = 0; t < pts.length && stampCount < maxStamps; t++) {
                const b = pts[t];
                const bx = osuToCanvasX(b.x);
                const by = osuToCanvasY(b.y);
                if (t === 0) {
                  const age = getTrailAlpha(timeMs - b.time);
                  if (age > 0.03) {
                    drawTrailSprite(tintedTrail, bx, by, alpha * age * alphaGain);
                    stampCount++;
                  }
                  continue;
                }
                const a = pts[t - 1];
                if (timeMs - a.time > this.trailDurationMs && timeMs - b.time > this.trailDurationMs) {
                  continue;
                }
                const ax = osuToCanvasX(a.x);
                const ay = osuToCanvasY(a.y);
                const segLen = Math.hypot(bx - ax, by - ay);
                const steps = Math.max(1, Math.min(28, Math.ceil(segLen / stepPx)));
                for (let k = 1; k <= steps && stampCount < maxStamps; k++) {
                  const frac = k / steps;
                  const ptTime = a.time + (b.time - a.time) * frac;
                  const age = getTrailAlpha(timeMs - ptTime);
                  if (age <= 0.03) continue;
                  drawTrailSprite(
                    tintedTrail,
                    ax + (bx - ax) * frac,
                    ay + (by - ay) * frac,
                    alpha * age * alphaGain,
                  );
                  stampCount++;
                }
              }
            }
            if (this.trailUseLong) {
              ctx.restore();
            }
            ctx.globalAlpha = 1;
          }
        } else if (p.trail.length > 0) {
          if (this.trailUseLong) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
          }
          for (let t = 0; t < p.trail.length; t++) {
            const pt = p.trail[t];
            const age = getTrailAlpha(timeMs - pt.time);
            if (age <= 0.03) continue;
            drawTrailSprite(
              tintedTrail,
              osuToCanvasX(pt.x),
              osuToCanvasY(pt.y),
              alpha * age * alphaGain,
            );
          }
          if (this.trailUseLong) {
            ctx.restore();
          }
          ctx.globalAlpha = 1;
        }
      }

      // Draw active cursor(s): real replays hide lifted fingers & show multi-touch fingers
      const tintedCursor = cursorImg ? this.getTintedSkinSprite(cursorImg, p.color, 96) : null;
      const fallbackTrail = !tintedCursor && trailImg && logicalT ? this.getTintedSkinSprite(trailImg, p.color, 96) : null;
      for (let pi = 0; pi < p.activePointers.length; pi++) {
        const ptr = p.activePointers[pi];
        const cx = osuToCanvasX(ptr.x);
        const cy = osuToCanvasY(ptr.y);
        const expand = expandEnabled && ptr.down ? 1.2 : 1.0;
        const mult = baseMult * expand;
        const drawW = logicalC.w * mult;
        const drawH = logicalC.h * mult;
        const ptrAlpha = ptr.releaseAgeMs > 0 ? Math.max(0.15, 1 - ptr.releaseAgeMs / 24) : 1;

        ctx.globalAlpha = alpha * ptrAlpha * 0.96;
        if (tintedCursor) {
          if (rotateCursor && rotAngle !== 0) {
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(rotAngle);
            ctx.drawImage(tintedCursor, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
            ctx.restore();
          } else {
            ctx.drawImage(tintedCursor, cx - drawW * 0.5, cy - drawH * 0.5, drawW, drawH);
          }
          if (cursorMidImg && logicalM) {
            const mw = logicalM.w * mult;
            const mh = logicalM.h * mult;
            ctx.drawImage(cursorMidImg, cx - mw * 0.5, cy - mh * 0.5, mw, mh);
          }
        } else if (fallbackTrail) {
          ctx.drawImage(fallbackTrail, cx - drawW * 0.4, cy - drawH * 0.4, drawW * 0.8, drawH * 0.8);
        }
      }
      ctx.globalAlpha = 1;
    }

    // 2. Draw danser-go break / 1v1 hit bubbles
    for (let i = 0; i < this.bubbles.length; i++) {
      const b = this.bubbles[i];
      const dt = timeMs - b.spawnTime;
      if (dt < 0 || timeMs > b.endTime) continue;

      let bx = osuToCanvasX(b.x);
      let by = osuToCanvasY(b.y);
      let alpha = 1;
      let sc = 1;

      if (b.isOneVsOne) {
        // 1v1 hit bubble: stays in place, OutElastic 0.4->1.0, fade in 0..150ms, fade out 800..1400ms
        sc = 0.4 + 0.6 * easeOutElastic(Math.min(1, dt / 600));
        alpha = dt < 150 ? dt / 150 : dt < 800 ? 1 : Math.max(0, 1 - (dt - 800) / 600);
        if (alpha <= 0.01) continue;

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(bx, by);
        ctx.scale(sc, sc);
        const label = b.judgement === 0 ? 'X' : String(b.judgement);
        ctx.font = `800 ${Math.max(14, Math.round(24 * scale))}px "JetBrains Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = b.color;
        ctx.fillText(label, 0, 0);
        ctx.restore();
      } else {
        // Death / break bubble: slides +50 osu!px down over 2000ms (OutQuad), fade in 0..200, hold 200..800, fade out 800..1200
        by += 50 * easeOutQuad(Math.min(1, dt / 2000)) * scale;
        alpha = dt < 200 ? dt / 200 : dt < 800 ? 1 : Math.max(0, 1 - (dt - 800) / 400);
        if (alpha <= 0.01) continue;

        const fontPx = Math.max(10, Math.round(13 * scale));
        const tag = `${b.playerName} · ${b.combo}x ${b.judgement === 0 ? 'X' : b.judgement}`;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = `700 ${fontPx}px "Onest", "JetBrains Mono", sans-serif`;
        const tw = ctx.measureText(tag).width;
        const padX = 8 * scale;
        const boxW = tw + padX * 2;
        const boxH = fontPx + 10 * scale;
        ctx.fillStyle = 'rgba(10, 8, 12, 0.86)';
        ctx.fillRect(bx - boxW * 0.5, by - boxH * 0.5, boxW, boxH);
        ctx.fillStyle = b.color;
        ctx.fillRect(bx - boxW * 0.5, by - boxH * 0.5, 3 * scale, boxH);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#FAF4F7';
        ctx.fillText(tag, bx + 1.5 * scale, by);
        ctx.restore();
      }
    }
  }

  /**
   * 1:1 port of danser-go knockoutoverlay.go DrawHUD on virtual 1080p grid.
   */
  public drawHud(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    timeMs: number,
    skin: SkinAssets,
  ): void {
    if (this.sortedOrder.length === 0 || this.overlayAlpha <= 0.01) return;

    const scl = (h * 0.9) / 51;
    const rowPitch = (h * 0.9 * 1.04) / 51;
    const rowH = Math.max(scl * 1.25, rowPitch * 1.32);

    let cumulativeH = 0;
    for (let i = 0; i < this.sortedOrder.length; i++) {
      cumulativeH += rowH * this.sortedOrder[i].rowHeightFactor;
    }

    const startY = Math.max((h - cumulativeH) * 0.5, scl * 1.6);
    const padX = Math.max(10, scl * 0.8);
    const fontPx = Math.max(10, Math.round(rowH * 0.52));
    const smallFontPx = Math.max(8, Math.round(fontPx * 0.78));

    ctx.save();
    ctx.globalAlpha = this.overlayAlpha;
    ctx.textBaseline = 'middle';

    // Compact mode header above list
    const alive = this.getAliveCount();
    const total = this.players.length;
    ctx.font = `600 ${Math.max(10, Math.round(fontPx * 0.82))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(250, 244, 247, 0.75)';
    ctx.fillText(`BATTLE · ${alive}/${total}`, padX, Math.max(14, startY - rowH * 0.7));

    for (let i = 0; i < this.sortedOrder.length; i++) {
      const p = this.sortedOrder[i];
      if (p.rowFade <= 0.01 || p.rowHeightFactor <= 0.01) continue;

      const ry = startY + p.displayRank * rowH + rowH * 0.5;
      if (ry < -rowH || ry > h + rowH) continue;

      ctx.globalAlpha = this.overlayAlpha * p.rowFade;
      let curX = padX;

      // 1. Two key-indicator dots (K1 / K2) in player's color
      const dotR = Math.max(2.5, rowH * 0.16);
      ctx.beginPath();
      ctx.arc(curX + dotR, ry, dotR, 0, Math.PI * 2);
      ctx.fillStyle = p.k1Pressed ? p.color : 'rgba(255,255,255,0.16)';
      ctx.fill();
      curX += dotR * 2 + Math.max(2, dotR * 0.65);

      ctx.beginPath();
      ctx.arc(curX + dotR, ry, dotR, 0, Math.PI * 2);
      ctx.fillStyle = p.k2Pressed ? p.color : 'rgba(255,255,255,0.16)';
      ctx.fill();
      curX += dotR * 2 + Math.max(6, rowH * 0.35);

      // 2. Monospace acc% + pp
      ctx.font = `600 ${fontPx}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#FAF4F7';
      const statStr = `${(p.accuracy * 100).toFixed(1)}% ${Math.round(p.pp)}pp`;
      ctx.fillText(statStr, curX, ry);
      curX += ctx.measureText('100.0% 999pp').width + Math.max(6, rowH * 0.35);

      // 3. Small grade icon
      const gradeImg = skin.images[p.gradeKey];
      const gradeSz = rowH * 0.72;
      if (gradeImg) {
        ctx.drawImage(gradeImg, curX, ry - gradeSz * 0.5, gradeSz, gradeSz);
      } else {
        const gLetter = p.gradeKey.replace('ranking-', '').replace('-small', '').toUpperCase().replace('XH', 'SS').replace('X', 'SS').replace('SH', 'S');
        ctx.font = `800 ${smallFontPx}px "Exo 2", sans-serif`;
        ctx.fillStyle = gLetter.startsWith('S') ? '#F4A9C4' : '#FAF4F7';
        ctx.textAlign = 'center';
        ctx.fillText(gLetter, curX + gradeSz * 0.5, ry);
        ctx.textAlign = 'left';
      }
      curX += gradeSz + Math.max(6, rowH * 0.3);

      // 4. Player name (in player's color) + optional +MODS
      ctx.font = `600 ${fontPx}px "Onest", "Exo 2", sans-serif`;
      ctx.fillStyle = p.color;
      ctx.fillText(p.entry.name, curX, ry);
      curX += ctx.measureText(p.entry.name).width + Math.max(4, rowH * 0.2);

      if (p.modsStr) {
        ctx.font = `600 ${smallFontPx}px "JetBrains Mono", monospace`;
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.fillText(p.modsStr, curX, ry);
        curX += ctx.measureText(p.modsStr).width + Math.max(6, rowH * 0.25);
      }

      // 5. Fleeting last non-300 hit indicator (300ms in / 300ms hold / 300ms out)
      if (p.lastHitJudg !== null) {
        const hdt = timeMs - p.lastHitTime;
        if (hdt >= 0 && hdt < 900) {
          const hitAlpha = hdt < 300 ? hdt / 300 : hdt < 600 ? 1 : 1 - (hdt - 600) / 300;
          const hitScale = hdt < 300 ? 0.5 + 0.5 * easeOutQuad(hdt / 300) : 1;
          ctx.save();
          ctx.globalAlpha = this.overlayAlpha * p.rowFade * hitAlpha;
          ctx.translate(curX + fontPx * 0.5, ry);
          ctx.scale(hitScale, hitScale);
          ctx.textAlign = 'center';
          ctx.font = `800 ${smallFontPx}px "JetBrains Mono", monospace`;
          ctx.fillStyle = p.lastHitJudg === 0 ? '#FF4D6A' : p.lastHitJudg === 50 ? '#F2C97D' : '#64DC28';
          ctx.fillText(p.lastHitJudg === 0 ? 'X' : String(p.lastHitJudg), 0, 0);
          ctx.restore();
        }
      }

      // 6. Right side: combo (Nx) + formatted score
      ctx.font = `600 ${fontPx}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'right';
      const rightStr = `${p.combo}x  ${Math.round(p.score).toLocaleString('en-US')}`;
      ctx.fillStyle = 'rgba(250, 244, 247, 0.92)';
      ctx.fillText(rightStr, w - padX, ry);
    }

    ctx.restore();
  }
}
