import { unzipSync, inflateSync } from 'fflate';
import { getSliderBallPosition } from './curveMath';
import type {
  BeatmapData,
  HitObject,
  ModKey,
  ReplayCursorFrame,
  ReplayData,
  Vec2,
} from '../types/osu';

/**
 * Lightweight binary cursor reader supporting Java DataInputStream (big-endian)
 * and .NET BinaryReader (little-endian) conventions.
 */
class BinaryCursor {
  private view: DataView;
  private bytes: Uint8Array;
  public offset = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.byteLength - this.offset;
  }

  readUint8(): number {
    if (this.offset + 1 > this.bytes.byteLength) throw new Error('Unexpected EOF');
    return this.bytes[this.offset++];
  }

  readInt16BE(): number {
    if (this.offset + 2 > this.bytes.byteLength) throw new Error('Unexpected EOF');
    const v = this.view.getInt16(this.offset, false);
    this.offset += 2;
    return v;
  }

  readInt16LE(): number {
    if (this.offset + 2 > this.bytes.byteLength) throw new Error('Unexpected EOF');
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readUint16BE(): number {
    if (this.offset + 2 > this.bytes.byteLength) throw new Error('Unexpected EOF');
    const v = this.view.getUint16(this.offset, false);
    this.offset += 2;
    return v;
  }

  readInt32BE(): number {
    if (this.offset + 4 > this.bytes.byteLength) throw new Error('Unexpected EOF');
    const v = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return v;
  }

  readInt32LE(): number {
    if (this.offset + 4 > this.bytes.byteLength) throw new Error('Unexpected EOF');
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readFloat32BE(): number {
    if (this.offset + 4 > this.bytes.byteLength) throw new Error('Unexpected EOF');
    const v = this.view.getFloat32(this.offset, false);
    this.offset += 4;
    return v;
  }

  readBigInt64BE(): bigint {
    if (this.offset + 8 > this.bytes.byteLength) throw new Error('Unexpected EOF');
    const v = this.view.getBigInt64(this.offset, false);
    this.offset += 8;
    return v;
  }

  readBigInt64LE(): bigint {
    if (this.offset + 8 > this.bytes.byteLength) throw new Error('Unexpected EOF');
    const v = this.view.getBigInt64(this.offset, true);
    this.offset += 8;
    return v;
  }

  readJavaUTF(): string {
    const len = this.readUint16BE();
    if (this.offset + len > this.bytes.byteLength) throw new Error('Unexpected EOF in UTF string');
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return new TextDecoder('utf-8').decode(slice);
  }

  readULEB128(): number {
    let result = 0;
    let shift = 0;
    while (this.offset < this.bytes.byteLength) {
      const byte = this.bytes[this.offset++];
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    return result;
  }

  readOsrString(): string {
    const marker = this.readUint8();
    if (marker === 0x00) return '';
    if (marker !== 0x0b) throw new Error(`Unexpected .osr string marker 0x${marker.toString(16)}`);
    const len = this.readULEB128();
    if (this.offset + len > this.bytes.byteLength) throw new Error('Unexpected EOF in OSR string');
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return new TextDecoder('utf-8').decode(slice);
  }

  readBytes(count: number): Uint8Array {
    if (this.offset + count > this.bytes.byteLength) throw new Error('Unexpected EOF');
    const out = this.bytes.subarray(this.offset, this.offset + count);
    this.offset += count;
    return out;
  }
}

function parseOsuDroidModString(modStr: string): ModKey[] {
  const mods: ModKey[] = [];
  const map: Record<string, ModKey> = {
    a: 'AT',
    h: 'HD',
    r: 'HR',
    d: 'DT',
    c: 'NC',
    e: 'EZ',
    t: 'HT',
    i: 'FL',
    n: 'NF',
  };
  for (const ch of modStr.toLowerCase()) {
    const m = map[ch];
    if (m && !mods.includes(m)) mods.push(m);
  }
  return mods;
}

function parseOsrModBitmask(mask: number): ModKey[] {
  const mods: ModKey[] = [];
  if (mask & (1 << 0)) mods.push('NF');
  if (mask & (1 << 1)) mods.push('EZ');
  if (mask & (1 << 3)) mods.push('HD');
  if (mask & (1 << 4)) mods.push('HR');
  if (mask & (1 << 6)) mods.push('DT');
  if (mask & (1 << 8)) mods.push('HT');
  if (mask & (1 << 9)) mods.push('NC');
  if (mask & (1 << 10)) mods.push('FL');
  if (mask & (1 << 11)) mods.push('AT');
  return mods;
}

/**
 * Extracts raw inner data payload from an .odr container.
 * Modern osu!droid .odr files are ZIP archives containing a single file named "data".
 * Older files may be raw zlib streams or uncompressed binary payloads.
 */
function unwrapOdrPayload(bytes: Uint8Array): Uint8Array {
  // ZIP signature PK\x03\x04
  if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const unzipped = unzipSync(bytes);
    const dataEntry =
      unzipped['data'] ?? Object.values(unzipped).find((arr) => arr.byteLength > 0);
    if (dataEntry) return dataEntry;
  }
  // zlib header (0x78 0x9c / 0x01 / 0xda)
  if (bytes.length > 4 && bytes[0] === 0x78 && (bytes[1] === 0x9c || bytes[1] === 0x01 || bytes[1] === 0xda)) {
    try {
      return inflateSync(bytes);
    } catch {
      // fall through
    }
  }
  return bytes;
}

/**
 * Parses an osu!droid .odr binary replay (v1 through v5+).
 */
export function parseOdrReplay(
  rawBytes: Uint8Array,
  sourceLabel = 'Локальный .odr',
  externalMeta?: {
    id?: string;
    username?: string;
    hash?: string;
    score?: number;
    combo?: number;
    accuracy?: number;
    mods?: string;
  },
): ReplayData {
  const payload = unwrapOdrPayload(rawBytes);
  const reader = new BinaryCursor(payload);

  // Header: "odr" magic (Java ObjectInputStream or DataInputStream)
  let version = 3;
  let folderName = '';
  let fileName = '';
  let beatmapMd5 = externalMeta?.hash ?? '';
  let playerName = externalMeta?.username ?? 'Player';
  let score = externalMeta?.score ?? 0;
  let maxCombo = externalMeta?.combo ?? 0;
  let count300 = 0;
  let count100 = 0;
  let count50 = 0;
  let countMiss = 0;
  let countGeki = 0;
  let countKatu = 0;
  let accuracy = externalMeta?.accuracy ?? 1;
  let timestamp = Date.now();
  let mods: ModKey[] = externalMeta?.mods ? parseOsuDroidModString(externalMeta.mods) : [];

  try {
    // Check if Java serialization header (AC ED 00 05) wraps block data
    if (payload.length > 4 && payload[0] === 0xac && payload[1] === 0xed) {
      // Skip Java ObjectOutputStream framing prefix to locate "odr" UTF string
      for (let i = 4; i < Math.min(48, payload.length - 4); i++) {
        if (payload[i] === 0x00 && payload[i + 1] === 0x03 && payload[i + 2] === 0x6f && payload[i + 3] === 0x64 && payload[i + 4] === 0x72) {
          reader.offset = i;
          break;
        }
      }
    }

    const headerMagic = reader.readJavaUTF();
    if (headerMagic === 'odr') {
      version = reader.readInt32BE();
      folderName = reader.readJavaUTF();
      fileName = reader.readJavaUTF();
      const parsedMd5 = reader.readJavaUTF();
      if (parsedMd5 && parsedMd5.length >= 16) beatmapMd5 = parsedMd5.toLowerCase();

      if (version >= 3) {
        timestamp = Number(reader.readBigInt64BE()) || Date.now();
        count300 = reader.readInt32BE();
        countGeki = reader.readInt32BE();
        count100 = reader.readInt32BE();
        countKatu = reader.readInt32BE();
        count50 = reader.readInt32BE();
        countMiss = reader.readInt32BE();
        score = reader.readInt32BE();
        maxCombo = reader.readInt32BE();
        accuracy = reader.readFloat32BE();
        reader.readUint8(); // isFullCombo
        const parsedPlayer = reader.readJavaUTF();
        if (parsedPlayer) playerName = parsedPlayer;
        const modString = reader.readJavaUTF();
        if (modString) mods = parseOsuDroidModString(modString);
      }

      // Skip optional v4+ mod settings string or speed multiplier
      if (version >= 4 && reader.remaining > 8) {
        try {
          const maybeMoveCount = reader.readInt32BE();
          // Heuristic: valid move track count is small (1..32)
          if (maybeMoveCount > 0 && maybeMoveCount <= 32) {
            reader.offset -= 4;
          } else {
            // Rewind and skip UTF or float
            reader.offset -= 4;
            if (version >= 5) {
              reader.readFloat32BE();
            } else {
              reader.readJavaUTF();
            }
          }
        } catch {
          // continue safely
        }
      }
    }
  } catch {
    // Graceful fallback if container has slightly non-standard header padding
  }

  // Decode multi-touch pointer tracks (osu!droid stores each finger track separately)
  const frames: ReplayCursorFrame[] = [];
  let pointerCount = 0;

  try {
    if (reader.remaining >= 4) {
      const numTracks = reader.readInt32BE();
      if (numTracks >= 1 && numTracks <= 20) {
        pointerCount = numTracks;
        for (let pId = 0; pId < numTracks; pId++) {
          if (reader.remaining < 4) break;
          const moveCount = reader.readInt32BE();
          if (moveCount < 0 || moveCount > 250_000) break;

          let time = 0;
          let lastX = 256;
          let lastY = 192;
          for (let m = 0; m < moveCount; m++) {
            if (reader.remaining < 3) break;
            const timeDelta = reader.readInt16BE();
            const typeByte = reader.readUint8();
            const id = typeByte & 0x0f; // action type: 0 move, 1 down, 2 up
            if (id === 0 || id === 1) {
              if (reader.remaining < 4) break;
              const x = reader.readInt16BE();
              const y = reader.readInt16BE();
              time += timeDelta;
              lastX = x;
              lastY = y;
              frames.push({
                time,
                x: Math.max(-160, Math.min(672, x)),
                y: Math.max(-120, Math.min(504, y)),
                pointerId: pId,
                type: id === 1 ? 'down' : 'move',
              });
            } else {
              time += timeDelta;
              frames.push({
                time,
                x: lastX,
                y: lastY,
                pointerId: pId,
                type: 'up',
              });
            }
          }
        }
      }
    }
  } catch {
    // Keep any frames decoded so far
  }

  frames.sort((a, b) => a.time - b.time);

  const totalHits = count300 + count100 + count50 + countMiss;
  if (totalHits > 0 && (accuracy <= 0 || accuracy > 1.001 || Number.isNaN(accuracy))) {
    accuracy = (count300 * 300 + count100 * 100 + count50 * 50) / (totalHits * 300);
  }
  if (accuracy > 1 && accuracy <= 100) accuracy /= 100;

  return {
    format: 'odr',
    version,
    playerName,
    beatmapMd5,
    mapName: fileName || folderName || 'Unknown Beatmap',
    scoreId: externalMeta?.id,
    timestamp,
    mods,
    stats: {
      score,
      maxCombo,
      count300,
      count100,
      count50,
      countMiss,
      countGeki,
      countKatu,
      accuracy: Math.max(0, Math.min(1, accuracy || 0)),
      unstableRate: 0,
    },
    frames,
    pointerCount: Math.max(1, pointerCount),
    judgementEvents: [],
    sourceLabel,
  };
}

/**
 * Parses an osu!standard .osr replay header (and extracts metadata/MD5 for auto-lookup).
 */
export function parseOsrReplay(rawBytes: Uint8Array, sourceLabel = 'Локальный .osr'): ReplayData {
  const reader = new BinaryCursor(rawBytes);
  const mode = reader.readUint8();
  const version = reader.readInt32LE();
  const beatmapMd5 = reader.readOsrString().toLowerCase();
  const playerName = reader.readOsrString() || 'Player';
  reader.readOsrString(); // replay hash
  const count300 = reader.readInt16LE();
  const count100 = reader.readInt16LE();
  const count50 = reader.readInt16LE();
  const countGeki = reader.readInt16LE();
  const countKatu = reader.readInt16LE();
  const countMiss = reader.readInt16LE();
  const score = reader.readInt32LE();
  const maxCombo = reader.readInt16LE();
  reader.readUint8(); // perfect
  const modMask = reader.readInt32LE();
  reader.readOsrString(); // life bar graph
  const ticks = reader.readBigInt64LE();
  const unixMs = Number((ticks - 621355968000000000n) / 10000n);

  const totalHits = count300 + count100 + count50 + countMiss;
  const accuracy =
    totalHits > 0
      ? (count300 * 300 + count100 * 100 + count50 * 50) / (totalHits * 300)
      : 1;

  void mode;
  return {
    format: 'osr',
    version,
    playerName,
    beatmapMd5,
    mapName: `Beatmap (${beatmapMd5.slice(0, 8)})`,
    timestamp: Number.isFinite(unixMs) && unixMs > 0 ? unixMs : Date.now(),
    mods: parseOsrModBitmask(modMask),
    stats: {
      score,
      maxCombo,
      count300,
      count100,
      count50,
      countMiss,
      countGeki,
      countKatu,
      accuracy,
      unstableRate: 0,
    },
    frames: [],
    pointerCount: 1,
    judgementEvents: [],
    sourceLabel,
  };
}

export function parseReplayFile(bytes: Uint8Array, filename: string): ReplayData {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.osr')) return parseOsrReplay(bytes, filename);
  return parseOdrReplay(bytes, filename);
}

/**
 * Smooth cubic-eased Auto cursor interpolation between hit objects.
 * Replicates clean danser/Auto feel with zero jitter and accurate slider tracking.
 */
export function sampleAutoCursor(
  hitObjects: HitObject[],
  timeMs: number,
  hardRock: boolean,
): { x: number; y: number; down: boolean; k1: boolean; k2: boolean; tapIndex: number } {
  if (hitObjects.length === 0) {
    return { x: 256, y: 192, down: false, k1: false, k2: false, tapIndex: 0 };
  }

  // Binary search for the first object whose endTime >= timeMs
  let lo = 0;
  let hi = hitObjects.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (hitObjects[mid].endTime < timeMs) lo = mid + 1;
    else hi = mid;
  }

  const getStartPos = (obj: HitObject): Vec2 => ({
    x: obj.stackedX,
    y: hardRock ? 384 - obj.stackedY : obj.stackedY,
  });

  const getEndPos = (obj: HitObject): Vec2 => {
    if (obj.type === 'slider') return getSliderBallPosition(obj, obj.endTime, hardRock);
    if (obj.type === 'spinner') return { x: 256, y: 192 };
    return getStartPos(obj);
  };

  if (lo >= hitObjects.length) {
    const last = getEndPos(hitObjects[hitObjects.length - 1]);
    return { x: last.x, y: last.y, down: false, k1: false, k2: false, tapIndex: hitObjects.length };
  }

  const cur = hitObjects[lo];
  // Active slider or spinner
  if (timeMs >= cur.time && timeMs <= cur.endTime) {
    if (cur.type === 'spinner') {
      const elapsed = timeMs - cur.time;
      const angle = elapsed * 0.042; // ~400 RPM smooth spin
      return {
        x: 256 + Math.cos(angle) * 58,
        y: 192 + Math.sin(angle) * 58,
        down: true,
        k1: lo % 2 === 0,
        k2: lo % 2 === 1,
        tapIndex: lo,
      };
    }
    if (cur.type === 'slider') {
      const pos = getSliderBallPosition(cur, timeMs, hardRock);
      return {
        x: pos.x,
        y: pos.y,
        down: true,
        k1: lo % 2 === 0,
        k2: lo % 2 === 1,
        tapIndex: lo,
      };
    }
  }

  // Moving between previous object end and current object start
  const targetPos = cur.type === 'spinner' ? { x: 314, y: 192 } : getStartPos(cur);
  if (lo === 0) {
    const startLead = Math.max(250, cur.time - 800);
    const t = Math.max(0, Math.min(1, (timeMs - startLead) / Math.max(1, cur.time - startLead)));
    const ease = 1 - (1 - t) ** 3;
    const isHitFlash = Math.abs(timeMs - cur.time) < 55;
    return {
      x: 256 + (targetPos.x - 256) * ease,
      y: 192 + (targetPos.y - 192) * ease,
      down: isHitFlash,
      k1: isHitFlash,
      k2: false,
      tapIndex: 0,
    };
  }

  const prev = hitObjects[lo - 1];
  const prevPos = getEndPos(prev);
  const gap = Math.max(1, cur.time - prev.endTime);
  const rawT = Math.max(0, Math.min(1, (timeMs - prev.endTime) / gap));

  // Smooth sine-in-out movement with slight arc on big jumps
  const ease = rawT < 0.5 ? 2 * rawT * rawT : 1 - (-2 * rawT + 2) ** 2 / 2;
  const dx = targetPos.x - prevPos.x;
  const dy = targetPos.y - prevPos.y;
  const dist = Math.hypot(dx, dy);

  let cx = prevPos.x + dx * ease;
  let cy = prevPos.y + dy * ease;

  if (dist > 140 && gap > 180) {
    // Subtle natural arc offset perpendicular to travel vector
    const nx = -dy / dist;
    const ny = dx / dist;
    const arc = Math.sin(rawT * Math.PI) * Math.min(36, dist * 0.14) * (lo % 2 === 0 ? 1 : -1);
    cx += nx * arc;
    cy += ny * arc;
  }

  const pressWindow = Math.min(75, gap * 0.45);
  const pressingPrev = timeMs - prev.endTime < pressWindow;
  const pressingCur = cur.time - timeMs < 18;
  const down = pressingPrev || pressingCur;
  const tapIdx = pressingPrev ? lo - 1 : lo;

  return {
    x: cx,
    y: cy,
    down,
    k1: down && tapIdx % 2 === 0,
    k2: down && tapIdx % 2 === 1,
    tapIndex: lo,
  };
}

/**
 * Samples all active multi-touch pointers from a real replay at timeMs via binary search.
 */
export function sampleReplayPointers(
  replay: ReplayData,
  timeMs: number,
  hardRock: boolean,
): Array<{ id: number; x: number; y: number; down: boolean }> {
  const frames = replay.frames;
  if (frames.length === 0) return [];

  // Find last frame <= timeMs
  let lo = 0;
  let hi = frames.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].time <= timeMs) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 0) return [];

  // Walk backward briefly to reconstruct active pointer positions
  const seen = new Map<number, { id: number; x: number; y: number; down: boolean }>();
  const lookbackStart = Math.max(0, idx - 60);
  for (let i = idx; i >= lookbackStart; i--) {
    const f = frames[i];
    if (seen.has(f.pointerId)) continue;
    if (timeMs - f.time > 350 && f.type === 'up') continue;
    seen.set(f.pointerId, {
      id: f.pointerId,
      x: f.x,
      y: hardRock ? 384 - f.y : f.y,
      down: f.type !== 'up' && timeMs - f.time < 220,
    });
    if (seen.size >= replay.pointerCount) break;
  }

  return Array.from(seen.values());
}

/**
 * Lightweight beatmap-replay compatibility check and simulated judgement timeline
 * when a replay doesn't include explicit per-object judgements.
 */
export function buildReplayTimelineStats(
  map: BeatmapData,
  replay: ReplayData | null,
  useReplay: boolean,
  hardRock: boolean,
  hitWindow300: number,
  hitWindow100: number,
  hitWindow50: number,
  circleRadius: number,
): {
  events: Array<{ time: number; judgement: 300 | 100 | 50 | 0; offset: number; score: number; combo: number }>;
} {
  const events: Array<{ time: number; judgement: 300 | 100 | 50 | 0; offset: number; score: number; combo: number }> = [];
  let combo = 0;
  let score = 0;
  const activeReplay = useReplay && replay && replay.frames.length > 0 ? replay : null;

  for (let i = 0; i < map.hitObjects.length; i++) {
    const obj = map.hitObjects[i];
    let judgement: 300 | 100 | 50 | 0 = 300;
    let offset = 0;

    if (activeReplay && obj.type !== 'spinner') {
      const targetX = obj.stackedX;
      const targetY = hardRock ? 384 - obj.stackedY : obj.stackedY;
      // Find closest 'down' frame near obj.time
      let bestOffset = Infinity;
      let bestDist = Infinity;

      let lo = 0;
      let hi = activeReplay.frames.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (activeReplay.frames[mid].time < obj.time - hitWindow50) lo = mid + 1;
        else hi = mid;
      }

      for (let j = lo; j < activeReplay.frames.length; j++) {
        const f = activeReplay.frames[j];
        if (f.time > obj.time + hitWindow50) break;
        if (f.type === 'down') {
          const fy = hardRock ? 384 - f.y : f.y;
          const d = Math.hypot(f.x - targetX, fy - targetY);
          const off = f.time - obj.time;
          if (d <= circleRadius * 1.45 && Math.abs(off) < Math.abs(bestOffset)) {
            bestOffset = off;
            bestDist = d;
          }
        }
      }

      if (bestDist <= circleRadius * 1.45 && Number.isFinite(bestOffset)) {
        offset = bestOffset;
        const abs = Math.abs(offset);
        if (abs <= hitWindow300) judgement = 300;
        else if (abs <= hitWindow100) judgement = 100;
        else if (abs <= hitWindow50) judgement = 50;
        else judgement = 0;
      } else {
        // Check if cursor was hovering inside circle anyway (e.g. legacy track)
        const ptrs = sampleReplayPointers(activeReplay, obj.time, hardRock);
        const near = ptrs.find((p) => Math.hypot(p.x - targetX, p.y - targetY) <= circleRadius * 1.35);
        judgement = near ? 300 : 0;
      }
    }

    if (judgement === 0) {
      combo = 0;
    } else {
      combo++;
      score += Math.round(judgement * (1 + Math.max(0, combo - 1) / 25));
    }
    events.push({ time: obj.time, judgement, offset, score, combo });
  }

  return { events };
}
