import SparkMD5 from 'spark-md5';
import { safeUnzipSync } from './zipUtils';
import { buildSliderPath, sampleSliderPath } from './curveMath';
import type {
  BeatmapData,
  BeatmapDiffOption,
  BeatmapMetadata,
  BreakPeriod,
  CurveType,
  HitObject,
  ModKey,
  ModSettingsConfig,
  TimingPoint,
  Vec2,
} from '../types/osu';

const DEFAULT_COMBO_COLORS = [
  '#F4A9C4',
  '#8FD3E8',
  '#F2D69B',
  '#B8B5F5',
];

function stripQuotes(val: string): string {
  const s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    clamp(r).toString(16).padStart(2, '0') +
    clamp(g).toString(16).padStart(2, '0') +
    clamp(b).toString(16).padStart(2, '0')
  );
}

export function getTimingPointAt(timingPoints: TimingPoint[], time: number): TimingPoint {
  let active = timingPoints[0];
  for (let i = 0; i < timingPoints.length; i++) {
    if (timingPoints[i].time <= time) active = timingPoints[i];
    else break;
  }
  return active;
}

export function getUninheritedTimingPointAt(timingPoints: TimingPoint[], time: number): TimingPoint {
  let active = timingPoints.find((t) => t.uninherited) ?? timingPoints[0];
  for (let i = 0; i < timingPoints.length; i++) {
    if (timingPoints[i].uninherited && timingPoints[i].time <= time) {
      active = timingPoints[i];
    } else if (timingPoints[i].time > time) {
      break;
    }
  }
  return active;
}

export function difficultyRange(
  difficulty: number,
  min: number,
  mid: number,
  max: number,
): number {
  if (difficulty > 5) return mid + ((max - mid) * (difficulty - 5)) / 5;
  if (difficulty < 5) return mid - ((mid - min) * (5 - difficulty)) / 5;
  return mid;
}

export function inverseDifficultyRange(
  value: number,
  min: number,
  mid: number,
  max: number,
): number {
  if (value < mid) return 5 + ((mid - value) * 5) / (mid - max === 0 ? 1 : mid - max);
  if (value > mid) return 5 - ((value - mid) * 5) / (min - mid === 0 ? 1 : min - mid);
  return 5;
}

export interface ComputedDifficulty {
  ar: number;
  baseAr: number;
  cs: number;
  od: number;
  hp: number;
  preempt: number; // ms in map time
  fadeIn: number; // ms in map time
  hitWindow300: number;
  hitWindow100: number;
  hitWindow50: number;
  gameplayScale: number; // CircleSizeCalculator scale (multiplied by 64 for OBJECT_RADIUS)
  circleRadius: number; // 64 * gameplayScale in osu!pixels
  speedMultiplier: number;
  stackOffset: number;
  stackOffsetMultiplier: number;
}

const DROID_STANDARD_CS_OFFSET = 6.855634;
const BROKEN_GAMEFIELD_ROUNDING_ALLOWANCE = 1.00041;
const OLD_ASSUMED_DROID_HEIGHT = 681;
const OLD_DROID_SCALE_MULTIPLIER = (0.5 * (11 - 5.2450170716245195)) / 5;

function droidCSToOldDroidDifficultyScale(cs: number): number {
  return Math.max(
    1e-3,
    (OLD_ASSUMED_DROID_HEIGHT / 480) * ((54.42 - cs * 4.48) / 64) + OLD_DROID_SCALE_MULTIPLIER,
  );
}

function droidOldDifficultyScaleToDroidCS(scale: number): number {
  return (54.42 - ((Math.max(1e-3, scale) - OLD_DROID_SCALE_MULTIPLIER) * 64 * 480) / OLD_ASSUMED_DROID_HEIGHT) / 4.48;
}

export function calculateBaseTrackRate(
  mods: ModKey[],
  modSettings?: ModSettingsConfig,
): number {
  let rate = 1.0;
  if (mods.includes('DT') || mods.includes('NC')) rate *= 1.5;
  if (mods.includes('HT')) rate *= 0.75;
  if (mods.includes('CS')) {
    const cs = modSettings?.customSpeed ?? 1.0;
    if (Number.isFinite(cs) && cs >= 0.4 && cs <= 2.5) rate *= cs;
  }
  return rate;
}

export function calculateEffectiveTrackRate(
  mods: ModKey[],
  modSettings?: ModSettingsConfig,
  timeMs?: number,
  firstObjTimeMs = 0,
  lastObjEndMs = 10000,
): number {
  let rate = calculateBaseTrackRate(mods, modSettings);
  if (mods.includes('WU')) {
    const init = modSettings?.wuInitialRate ?? 1.0;
    const fin = modSettings?.wuFinalRate ?? 1.5;
    if (timeMs === undefined) {
      rate *= fin;
    } else {
      const finalAt = firstObjTimeMs + (lastObjEndMs - firstObjTimeMs) * 0.75;
      const frac = Math.max(0, Math.min(1, (timeMs - firstObjTimeMs) / Math.max(1, finalAt - firstObjTimeMs)));
      rate *= init + (fin - init) * frac;
    }
  } else if (mods.includes('WD')) {
    const init = modSettings?.wdInitialRate ?? 1.0;
    const fin = modSettings?.wdFinalRate ?? 0.75;
    if (timeMs === undefined) {
      rate *= fin;
    } else {
      const finalAt = firstObjTimeMs + (lastObjEndMs - firstObjTimeMs) * 0.75;
      const frac = Math.max(0, Math.min(1, (timeMs - firstObjTimeMs) / Math.max(1, finalAt - firstObjTimeMs)));
      rate *= init + (fin - init) * frac;
    }
  }
  return Math.max(0.25, Math.min(3.0, rate));
}

export interface TrackTimeMapper {
  isDynamic: boolean;
  totalOutSec: number;
  outSecToMapMs: (outSec: number) => number;
  mapMsToOutSec: (mapMs: number) => number;
  rateAtMapMs: (mapMs: number) => number;
}

/**
 * Exact piecewise time mapper for constant speed (DT/NC/HT/CS) and dynamic WindUp/WindDown (WU/WD)
 * ramps so audio playback, hitsounds, and offline video export stay perfectly aligned.
 */
export function createTrackTimeMapper(
  minTimeMs: number,
  endTimeMs: number,
  mods: ModKey[],
  modSettings?: ModSettingsConfig,
  firstObjTimeMs = 0,
  lastObjEndMs = 10000,
): TrackTimeMapper {
  const safeSpan = Math.max(100, endTimeMs - minTimeMs);
  const isDynamic = mods.includes('WU') || mods.includes('WD');
  const rateAtMapMs = (t: number) =>
    calculateEffectiveTrackRate(mods, modSettings, t, firstObjTimeMs, lastObjEndMs);

  if (!isDynamic) {
    const baseRate = Math.max(0.25, Math.min(3.0, calculateBaseTrackRate(mods, modSettings)));
    return {
      isDynamic: false,
      totalOutSec: safeSpan / 1000 / baseRate,
      outSecToMapMs: (outSec: number) => minTimeMs + outSec * 1000 * baseRate,
      mapMsToOutSec: (mapMs: number) => (mapMs - minTimeMs) / 1000 / baseRate,
      rateAtMapMs: () => baseRate,
    };
  }

  const SEGMENTS = 256;
  const dtMs = safeSpan / SEGMENTS;
  const outSecs = new Float64Array(SEGMENTS + 1);
  for (let i = 0; i < SEGMENTS; i++) {
    const midMapMs = minTimeMs + (i + 0.5) * dtMs;
    const r = Math.max(0.25, Math.min(3.0, rateAtMapMs(midMapMs)));
    outSecs[i + 1] = outSecs[i] + dtMs / 1000 / r;
  }
  const totalOutSec = Math.max(0.1, outSecs[SEGMENTS]);

  const mapMsToOutSec = (mapMs: number): number => {
    if (mapMs <= minTimeMs) {
      const r0 = Math.max(0.25, Math.min(3.0, rateAtMapMs(minTimeMs)));
      return (mapMs - minTimeMs) / 1000 / r0;
    }
    if (mapMs >= endTimeMs) {
      const r1 = Math.max(0.25, Math.min(3.0, rateAtMapMs(endTimeMs)));
      return totalOutSec + (mapMs - endTimeMs) / 1000 / r1;
    }
    const f = (mapMs - minTimeMs) / dtMs;
    const idx = Math.min(SEGMENTS - 1, Math.floor(f));
    const frac = f - idx;
    return outSecs[idx] + (outSecs[idx + 1] - outSecs[idx]) * frac;
  };

  const outSecToMapMs = (outSec: number): number => {
    if (outSec <= 0) {
      const r0 = Math.max(0.25, Math.min(3.0, rateAtMapMs(minTimeMs)));
      return minTimeMs + outSec * 1000 * r0;
    }
    if (outSec >= totalOutSec) {
      const r1 = Math.max(0.25, Math.min(3.0, rateAtMapMs(endTimeMs)));
      return endTimeMs + (outSec - totalOutSec) * 1000 * r1;
    }
    let lo = 0;
    let hi = SEGMENTS - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (outSecs[mid + 1] < outSec) lo = mid + 1;
      else hi = mid - 1;
    }
    const idx = Math.max(0, Math.min(SEGMENTS - 1, lo));
    const span = Math.max(1e-9, outSecs[idx + 1] - outSecs[idx]);
    const frac = Math.max(0, Math.min(1, (outSec - outSecs[idx]) / span));
    return minTimeMs + (idx + frac) * dtMs;
  };

  return {
    isDynamic: true,
    totalOutSec,
    outSecToMapMs,
    mapMsToOutSec,
    rateAtMapMs,
  };
}

/**
 * Exact ModMuted.kt volume scaling based on current combo.
 */
export function computeMutedModScale(
  combo: number,
  modSettings?: ModSettingsConfig,
): { musicScale: number; sfxScale: number } {
  const inverse = Boolean(modSettings?.mutedInverse);
  const count = Math.max(1, modSettings?.mutedComboCount ?? 100);
  const affectsSfx = Boolean(modSettings?.mutedAffectsHitSounds);
  const frac = Math.max(0, Math.min(1, combo / count));
  const volume = inverse ? frac : 1 - frac;
  return {
    musicScale: volume,
    sfxScale: affectsSfx ? volume : 1,
  };
}

export function computeDifficulty(
  metadata: Pick<BeatmapMetadata, 'ar' | 'cs' | 'od' | 'hp'>,
  mods: ModKey[],
  circleSizeMode: 'droid' | 'standard' = 'droid',
  modSettings?: ModSettingsConfig,
): ComputedDifficulty {
  let ar = metadata.ar;
  let cs = metadata.cs;
  let od = metadata.od;
  let hp = metadata.hp;

  const hasEZ = mods.includes('EZ');
  const hasHR = mods.includes('HR');
  const hasSC = mods.includes('SC');
  const hasDA = mods.includes('DA');
  const hasRE = mods.includes('RE');
  const hasPR = mods.includes('PR');
  const hasRV6 = mods.includes('RV6');

  // 1. ModEasy (ModEasy.kt)
  if (hasEZ) {
    if (circleSizeMode === 'standard' || !hasRV6) {
      cs *= 0.5;
    } else {
      const s = droidCSToOldDroidDifficultyScale(cs);
      cs = droidOldDifficultyScaleToDroidCS(s + (0.125 * 480) / OLD_ASSUMED_DROID_HEIGHT);
    }
    ar *= 0.5;
    od *= 0.5;
    hp *= 0.5;
  }

  // 2. ModHardRock (ModHardRock.kt)
  if (hasHR) {
    if (circleSizeMode === 'standard' || !hasRV6) {
      cs = Math.min(10, cs * 1.3);
    } else {
      const s = droidCSToOldDroidDifficultyScale(cs);
      cs = droidOldDifficultyScaleToDroidCS(s - (0.125 * 480) / OLD_ASSUMED_DROID_HEIGHT);
    }
    ar = Math.min(10, ar * 1.4);
    od = Math.min(10, od * 1.4);
    hp = Math.min(10, hp * 1.4);
  }

  // 3. ModSmallCircle (ModSmallCircle.kt)
  if (hasSC) {
    cs += 4;
  }

  // 4. ModDifficultyAdjust (ModDifficultyAdjust.kt)
  const daCS = hasDA && modSettings?.daCS != null ? modSettings.daCS : null;
  const daAR = hasDA && modSettings?.daAR != null ? modSettings.daAR : null;
  const daOD = hasDA && modSettings?.daOD != null ? modSettings.daOD : null;
  const daHP = hasDA && modSettings?.daHP != null ? modSettings.daHP : null;
  if (daCS != null) cs = daCS;
  if (daAR != null) ar = daAR;
  if (daOD != null) od = daOD;
  if (daHP != null) hp = daHP;

  const baseRate = calculateBaseTrackRate(mods, modSettings);
  const effRate = calculateEffectiveTrackRate(mods, modSettings);

  // Special RV6 force-AR rule (ModDifficultyAdjust.kt)
  if (daAR != null && hasRV6) {
    const p = difficultyRange(daAR, 1800, 1200, 450);
    const inv = p * baseRate;
    ar = inv > 1200 ? 5 - ((inv - 1200) * 5) / 600 : 5 + ((1200 - inv) * 5) / 750;
  }

  // 5. ModReallyEasy (ModReallyEasy.kt)
  if (hasRE) {
    if (daAR == null) {
      if (hasEZ) {
        ar = ar * 2 - 0.5;
      }
      ar -= 0.5;
      ar -= effRate - 1;
    }
    if (daCS == null) cs *= 0.5;
    if (daOD == null) od *= 0.5;
    if (daHP == null) hp *= 0.5;
  }

  const baseAr = ar;
  const preempt = difficultyRange(ar, 1800, 1200, 450);
  // Exact osudroid/osu-droid HitObject.kt: timeFadeIn = 400 * min(1.0, timePreempt / 450)
  const fadeIn = 400 * Math.min(1, preempt / 450);

  // Exact DroidHitWindow.kt / PreciseDroidHitWindow.kt / StandardHitWindow.kt
  let hitWindow300: number;
  let hitWindow100: number;
  let hitWindow50: number;
  if (circleSizeMode === 'droid') {
    if (hasPR) {
      hitWindow300 = 55 + 6 * (5 - od);
      hitWindow100 = 120 + 8 * (5 - od);
      hitWindow50 = 180 + 10 * (5 - od);
    } else {
      hitWindow300 = 75 + 5 * (5 - od);
      hitWindow100 = 150 + 10 * (5 - od);
      hitWindow50 = 250 + 10 * (5 - od);
    }
  } else {
    hitWindow300 = Math.floor(80 - 6 * od) - 0.5;
    hitWindow100 = Math.floor(140 - 8 * od) - 0.5;
    hitWindow50 = Math.floor(200 - 10 * od) - 0.5;
  }

  // Exact CircleSizeCalculator.kt (plus ModReplayV6 pre-v7 legacy droid scale)
  let gameplayScale: number;
  if (circleSizeMode === 'droid' && hasRV6) {
    // Assumed 720p virtual height used in web renderer (`RES_HEIGHT = 720`)
    gameplayScale = Math.max(
      1e-3,
      (54.42 - cs * 4.48) / 64 + (OLD_DROID_SCALE_MULTIPLIER * 480) / 720,
    );
  } else {
    const effectiveCs = circleSizeMode === 'droid' ? cs - DROID_STANDARD_CS_OFFSET : cs;
    gameplayScale = Math.max(
      1e-3,
      ((1 - (0.7 * (effectiveCs - 5)) / 5) / 2) * BROKEN_GAMEFIELD_ROUNDING_ALLOWANCE,
    );
  }
  const circleRadius = 64 * gameplayScale;
  const stackOffsetMultiplier = circleSizeMode === 'droid' ? 4.0 : 6.4;
  const stackOffset = gameplayScale * stackOffsetMultiplier;

  // Effective AR/OD display with track rate (Mods.kt applyMods withRateChange)
  const effPreempt = preempt / effRate;
  const effAr =
    effPreempt > 1200
      ? 5 - ((effPreempt - 1200) * 5) / 600
      : 5 + ((1200 - effPreempt) * 5) / 750;

  let effOd: number;
  if (circleSizeMode === 'droid') {
    effOd = hasPR
      ? 5 - (hitWindow300 / effRate - 55) / 6
      : 5 - (hitWindow300 / effRate - 75) / 5;
  } else {
    effOd = (80 - hitWindow300 / effRate) / 6;
  }

  return {
    ar: Math.max(-5, Math.min(13, effAr)),
    baseAr,
    cs,
    od: Math.max(-5, Math.min(13, effOd)),
    hp,
    preempt,
    fadeIn,
    hitWindow300: Math.max(1, hitWindow300),
    hitWindow100: Math.max(1, hitWindow100),
    hitWindow50: Math.max(1, hitWindow50),
    gameplayScale,
    circleRadius,
    speedMultiplier: baseRate,
    stackOffset,
    stackOffsetMultiplier,
  };
}

const PREDEFINED_DIVISORS = [1, 2, 3, 4, 6, 8, 12, 16];

/**
 * Exact BeatmapControlPoints.getClosestBeatDivisor(time) from osudroid/osu-droid.
 */
export function getClosestBeatDivisor(timingPoints: TimingPoint[], timeMs: number): number {
  const tp = getUninheritedTimingPointAt(timingPoints, timeMs);
  if (!tp || tp.beatLength <= 0) return 0;
  const msPerBeat = tp.beatLength;
  let closestDivisor = 0;
  let closestDist = Infinity;

  for (let i = 0; i < PREDEFINED_DIVISORS.length; i++) {
    const divisor = PREDEFINED_DIVISORS[i];
    const beatLen = msPerBeat / divisor;
    const beats = Math.round((Math.max(timeMs, 0) - tp.time) / beatLen);
    let snapped = tp.time + beats * beatLen;
    if (snapped < 0) snapped += beatLen;
    const dist = Math.abs(timeMs - snapped);
    if (closestDist - dist > 1e-3) {
      closestDivisor = divisor;
      closestDist = dist;
    }
  }
  return closestDivisor;
}

function applyStacking(hitObjects: HitObject[], stackLeniency: number, preempt: number): void {
  const stackDistance = 3;
  const stackThreshold = preempt * stackLeniency;

  for (const obj of hitObjects) {
    obj.stackHeight = 0;
  }

  const getEndPos = (obj: HitObject): Vec2 => {
    if (obj.type === 'slider' && obj.path && obj.path.length > 0) {
      if ((obj.slides ?? 1) % 2 === 1) return obj.path[obj.path.length - 1];
      return obj.path[0];
    }
    return { x: obj.x, y: obj.y };
  };

  for (let i = hitObjects.length - 1; i > 0; i--) {
    let n = i;
    let objI = hitObjects[i];
    if (objI.stackHeight !== 0 || objI.type === 'spinner') continue;

    if (objI.type === 'circle') {
      while (--n >= 0) {
        const objN = hitObjects[n];
        if (objN.type === 'spinner') continue;
        if (objI.time - objN.endTime > stackThreshold) break;

        if (Math.hypot(objN.x - objI.x, objN.y - objI.y) < stackDistance) {
          objN.stackHeight = objI.stackHeight + 1;
          objI = objN;
        } else if (objN.type === 'slider') {
          const endPos = getEndPos(objN);
          if (Math.hypot(endPos.x - objI.x, endPos.y - objI.y) < stackDistance) {
            objN.stackHeight = objI.stackHeight + 1;
            objI = objN;
          }
        }
      }
    } else if (objI.type === 'slider') {
      while (--n >= 0) {
        const objN = hitObjects[n];
        if (objN.type === 'spinner') continue;
        if (objI.time - objN.endTime > stackThreshold) break;
        const endPos = getEndPos(objN);
        if (
          Math.hypot(endPos.x - objI.x, endPos.y - objI.y) < stackDistance ||
          Math.hypot(objN.x - objI.x, objN.y - objI.y) < stackDistance
        ) {
          objN.stackHeight = objI.stackHeight + 1;
          objI = objN;
        }
      }
    }
  }
}

export function applyStackOffsets(
  hitObjects: HitObject[],
  stackLeniency: number,
  preempt: number,
  stackOffset: number,
  isReplayV6 = false,
  gameplayScale = 0.5,
): void {
  if (isReplayV6) {
    // Exact ModReplayV6.kt legacy stacking
    for (const obj of hitObjects) obj.stackHeight = 0;
    const maxDeltaTime = 2000 * stackLeniency;
    const distSqLimit = Math.max(1e-6, gameplayScale * gameplayScale);
    for (let i = 0; i < hitObjects.length - 1; i++) {
      const cur = hitObjects[i];
      const next = hitObjects[i + 1];
      if (cur.type === 'circle' && next.time - cur.time < maxDeltaTime) {
        const dx = next.x - cur.x;
        const dy = next.y - cur.y;
        if (dx * dx + dy * dy < distSqLimit) {
          next.stackHeight = cur.stackHeight + 1;
        }
      }
    }
  } else {
    applyStacking(hitObjects, stackLeniency, preempt);
  }
  for (const obj of hitObjects) {
    const off = obj.stackHeight * stackOffset;
    obj.stackedX = obj.x - off;
    obj.stackedY = obj.y - off;
  }
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianRandom(rng: () => number, mean: number, stdDev: number): number {
  const u1 = Math.max(1e-7, 1 - rng());
  const u2 = 1 - rng();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return mean + z * stdDev;
}

/**
 * Applies non-destructive beatmap-level mods (ModRandom, ModMirror, ModFreezeFrame, ModReplayV6 stacking)
 * by always restoring from origX / origY / origPath / origTicks first.
 */
export function applyBeatmapModsToObjects(
  hitObjects: HitObject[],
  timingPoints: TimingPoint[],
  stackLeniency: number,
  diff: ComputedDifficulty,
  mods: ModKey[],
  modSettings?: ModSettingsConfig,
  circleSizeMode: 'droid' | 'standard' = 'droid',
): void {
  const hasMirror = mods.includes('MR');
  const mirrorMode = modSettings?.mirrorMode ?? 'horizontal';
  const hasRandom = mods.includes('RN');
  const hasFreezeFrame = mods.includes('FR') && !mods.includes('HD') && !mods.includes('AD');
  const isRV6 = mods.includes('RV6') && circleSizeMode === 'droid';

  // 1. Restore immutable parsed geometry
  for (let i = 0; i < hitObjects.length; i++) {
    const obj = hitObjects[i];
    if (obj.origX === undefined) obj.origX = obj.x;
    if (obj.origY === undefined) obj.origY = obj.y;
    if (obj.path && obj.origPath === undefined) {
      obj.origPath = obj.path.map((p) => ({ x: p.x, y: p.y }));
    }
    if (obj.ticks && obj.origTicks === undefined) {
      obj.origTicks = obj.ticks.map((t) => ({ ...t }));
    }
    obj.x = obj.origX;
    obj.y = obj.origY;
    obj.timePreemptOverride = undefined;
    if (obj.origPath && obj.path) {
      for (let k = 0; k < obj.origPath.length; k++) {
        obj.path[k] = { x: obj.origPath[k].x, y: obj.origPath[k].y };
      }
    }
    if (obj.origTicks && obj.ticks) {
      for (let k = 0; k < obj.origTicks.length; k++) {
        obj.ticks[k] = { ...obj.origTicks[k] };
      }
    }
  }

  // 2. ModRandom (ModRandom.kt deterministic seeded repositioning)
  if (hasRandom && hitObjects.length > 0) {
    const seedVal = modSettings?.randomSeed ?? 1337;
    const rng = mulberry32(seedVal);
    const angleSharpness = Math.max(1, Math.min(10, modSettings?.randomAngleSharpness ?? 7));
    const sharpnessNorm = angleSharpness / 10;
    const angleWideness = 1 - sharpnessNorm;
    const customMult = (1.5 * 10 - angleSharpness) / (1.5 * 10 - 7);
    const diag = Math.hypot(512, 384);

    let sectionOffset = 0;
    let flowDir = false;
    let prevX = 256;
    let prevY = 192;
    let prevJumpAngle = 0;

    for (let i = 0; i < hitObjects.length; i++) {
      const obj = hitObjects[i];
      if (obj.type === 'spinner') continue;

      const origPrevX = i > 0 ? hitObjects[i - 1].origX ?? 256 : 256;
      const origPrevY = i > 0 ? hitObjects[i - 1].origY ?? 192 : 192;
      const distFromPrev = i === 0 ? rng() * 192 : Math.hypot(obj.x - origPrevX, obj.y - origPrevY);

      const divisor = getClosestBeatDivisor(timingPoints, obj.time);
      const onBeat = divisor === 1 || divisor === 2 || divisor === 4;
      if (i === 0 || (obj.newCombo && rng() < 0.6) || (onBeat && rng() < 0.4)) {
        sectionOffset = gaussianRandom(rng, 0, 0.0008 * customMult);
        flowDir = !flowDir;
      }

      let relAngle: number;
      if (i === 0) {
        relAngle = rng() * Math.PI * 2 - Math.PI;
      } else {
        const oneTimeOffset = gaussianRandom(rng, 0, 0.002 * customMult);
        let flowChangeOffset = 0;
        if (obj.newCombo && rng() < 0.6) {
          flowChangeOffset = gaussianRandom(rng, 0, 0.002 * customMult);
          flowDir = !flowDir;
        }
        const totalOff =
          (sectionOffset + oneTimeOffset) * distFromPrev +
          flowChangeOffset * (diag - distFromPrev);
        const customOffX = sharpnessNorm * 100 - 70;
        const customOffY = angleWideness * 0.25 - 0.075;
        const ang =
          2.16 / (1 + 200 * Math.exp(0.036 * (distFromPrev + customOffX * 2 - 310))) +
          0.5 +
          totalOff +
          customOffY;
        relAngle = (flowDir ? -1 : 1) * (Math.PI - ang);
      }

      const targetAng = prevJumpAngle + relAngle;
      const dx = Math.cos(targetAng) * distFromPrev;
      const dy = Math.sin(targetAng) * distFromPrev;
      const rPad = Math.max(24, diff.circleRadius);
      const nx = Math.max(rPad, Math.min(512 - rPad, prevX + dx));
      const ny = Math.max(rPad, Math.min(384 - rPad, prevY + dy));
      const shiftX = nx - obj.x;
      const shiftY = ny - obj.y;

      obj.x = nx;
      obj.y = ny;
      if (obj.path) {
        const flipH = rng() < 0.5;
        for (let k = 0; k < obj.path.length; k++) {
          const px = obj.path[k].x + shiftX;
          obj.path[k] = {
            x: flipH ? nx - (px - nx) : px,
            y: Math.max(16, Math.min(368, obj.path[k].y + shiftY)),
          };
        }
        if (obj.ticks) {
          for (let k = 0; k < obj.ticks.length; k++) {
            const tx = obj.ticks[k].x + shiftX;
            obj.ticks[k] = {
              ...obj.ticks[k],
              x: flipH ? nx - (tx - nx) : tx,
              y: Math.max(16, Math.min(368, obj.ticks[k].y + shiftY)),
            };
          }
        }
      }

      prevJumpAngle = Math.atan2(ny - prevY, nx - prevX);
      if (obj.type === 'slider' && obj.path && obj.path.length > 0) {
        const endPt = (obj.slides ?? 1) % 2 === 1 ? obj.path[obj.path.length - 1] : obj.path[0];
        prevX = endPt.x;
        prevY = endPt.y;
      } else {
        prevX = nx;
        prevY = ny;
      }
    }
  }

  // 3. ModMirror (ModMirror.kt horizontal/vertical/both playfield reflection)
  if (hasMirror) {
    const flipH = mirrorMode === 'horizontal' || mirrorMode === 'both';
    const flipV = mirrorMode === 'vertical' || mirrorMode === 'both';
    for (let i = 0; i < hitObjects.length; i++) {
      const obj = hitObjects[i];
      if (flipH) obj.x = 512 - obj.x;
      if (flipV) obj.y = 384 - obj.y;
      if (obj.path) {
        for (let k = 0; k < obj.path.length; k++) {
          obj.path[k] = {
            x: flipH ? 512 - obj.path[k].x : obj.path[k].x,
            y: flipV ? 384 - obj.path[k].y : obj.path[k].y,
          };
        }
      }
      if (obj.ticks) {
        for (let k = 0; k < obj.ticks.length; k++) {
          obj.ticks[k] = {
            ...obj.ticks[k],
            x: flipH ? 512 - obj.ticks[k].x : obj.ticks[k].x,
            y: flipV ? 384 - obj.ticks[k].y : obj.ticks[k].y,
          };
        }
      }
    }
  }

  // 4. ModFreezeFrame (ModFreezeFrame.kt: timePreempt += startTime - lastNewComboTime)
  if (hasFreezeFrame) {
    let lastNewComboTime = 0;
    for (let i = 0; i < hitObjects.length; i++) {
      const obj = hitObjects[i];
      if (obj.newCombo || i === 0) {
        lastNewComboTime = obj.time;
      }
      if (obj.type !== 'spinner') {
        obj.timePreemptOverride = diff.preempt + Math.max(0, obj.time - lastNewComboTime);
      }
    }
  }

  // 5. Recompute stacking
  applyStackOffsets(
    hitObjects,
    stackLeniency,
    diff.preempt,
    diff.stackOffset,
    isRV6,
    diff.gameplayScale,
  );
}

function buildStrainGraph(hitObjects: HitObject[], duration: number): number[] {
  const buckets = 140;
  if (hitObjects.length === 0 || duration <= 0) return new Array(buckets).fill(0);
  const raw = new Float32Array(buckets);

  for (let i = 0; i < hitObjects.length; i++) {
    const obj = hitObjects[i];
    const b = Math.max(0, Math.min(buckets - 1, Math.floor((obj.time / duration) * buckets)));
    let weight = 1.0;
    if (i > 0) {
      const prev = hitObjects[i - 1];
      const dt = Math.max(45, obj.time - prev.endTime);
      const dist = Math.hypot(obj.x - prev.x, obj.y - prev.y);
      weight = Math.min(5.0, 0.8 + (dist / dt) * 1.15 + 160 / dt);
    }
    raw[b] += weight;
  }

  let maxVal = 0;
  for (let i = 0; i < buckets; i++) {
    if (raw[i] > maxVal) maxVal = raw[i];
  }
  if (maxVal <= 0) return new Array(buckets).fill(0);

  // Light smoothing pass for clean silhouette
  const out: number[] = new Array(buckets);
  for (let i = 0; i < buckets; i++) {
    const prev = raw[Math.max(0, i - 1)];
    const cur = raw[i];
    const next = raw[Math.min(buckets - 1, i + 1)];
    out[i] = Math.min(1, (prev * 0.2 + cur * 0.6 + next * 0.2) / maxVal);
  }
  return out;
}

function parseMetadataFromOsuFilename(filename?: string): {
  artist?: string;
  title?: string;
  creator?: string;
  version?: string;
} {
  if (!filename) return {};
  const base = filename.replace(/\\/g, '/').split('/').pop()?.replace(/\.osu$/i, '').trim() ?? '';
  if (!base) return {};
  let rest = base;
  let version: string | undefined;
  let creator: string | undefined;
  const vm = rest.match(/\[([^\]]+)\]\s*$/);
  if (vm) {
    version = vm[1].trim();
    rest = rest.slice(0, vm.index).trim();
  }
  const cm = rest.match(/\(([^()]+)\)\s*$/);
  if (cm) {
    creator = cm[1].trim();
    rest = rest.slice(0, cm.index).trim();
  }
  const sep = rest.indexOf(' - ');
  if (sep > 0) {
    return {
      artist: rest.slice(0, sep).trim() || undefined,
      title: rest.slice(sep + 3).trim() || undefined,
      creator: creator || undefined,
      version: version || undefined,
    };
  }
  return {
    title: rest || undefined,
    creator: creator || undefined,
    version: version || undefined,
  };
}

export function parseOsuBeatmap(rawText: string, fallbackFilename?: string): BeatmapData {
  const md5 = SparkMD5.hash(rawText);
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  let section = '';
  const metadata: BeatmapMetadata = {
    title: '',
    titleUnicode: '',
    artist: '',
    artistUnicode: '',
    creator: '',
    version: '',
    source: '',
    beatmapId: 0,
    beatmapSetId: 0,
    audioFilename: '',
    audioLeadIn: 0,
    previewTime: -1,
    backgroundFilename: '',
    stackLeniency: 0.7,
    mode: 0,
    hp: 5,
    cs: 4,
    od: 7,
    ar: 8,
    sliderMultiplier: 1.4,
    sliderTickRate: 1,
    md5,
    bpmMin: 120,
    bpmMax: 120,
    bpmMain: 120,
    duration: 10_000,
  };

  let arSpecified = false;
  const comboColors: string[] = [];
  const timingPoints: TimingPoint[] = [];
  const breaks: BreakPeriod[] = [];
  const rawHitObjectLines: string[] = [];
  const hitObjects: HitObject[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;

    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim();
      continue;
    }

    if (section === 'General' || section === 'Metadata' || section === 'Difficulty') {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const key = line.slice(0, colonIdx).trim();
      const value = line.slice(colonIdx + 1).trim();

      switch (key) {
        case 'AudioFilename':
          metadata.audioFilename = value;
          break;
        case 'AudioLeadIn': {
          const n = Number(value);
          metadata.audioLeadIn = Number.isFinite(n) && n >= 0 ? n : 0;
          break;
        }
        case 'PreviewTime': {
          const n = Number(value);
          metadata.previewTime = Number.isFinite(n) ? n : -1;
          break;
        }
        case 'StackLeniency': {
          const n = Number(value);
          metadata.stackLeniency = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.7;
          break;
        }
        case 'Mode': {
          const n = Number(value);
          metadata.mode = Number.isFinite(n) ? Math.max(0, Math.min(3, Math.trunc(n))) : 0;
          break;
        }
        case 'Title':
          metadata.title = value;
          break;
        case 'TitleUnicode':
          metadata.titleUnicode = value;
          break;
        case 'Artist':
          metadata.artist = value;
          break;
        case 'ArtistUnicode':
          metadata.artistUnicode = value;
          break;
        case 'Creator':
          metadata.creator = value;
          break;
        case 'Version':
          metadata.version = value;
          break;
        case 'Source':
          metadata.source = value;
          break;
        case 'BeatmapID': {
          const n = Number(value);
          metadata.beatmapId = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
          break;
        }
        case 'BeatmapSetID': {
          const n = Number(value);
          metadata.beatmapSetId = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
          break;
        }
        case 'HPDrainRate': {
          const n = Number(value);
          if (Number.isFinite(n)) metadata.hp = Math.max(0, Math.min(15, n));
          break;
        }
        case 'CircleSize': {
          const n = Number(value);
          if (Number.isFinite(n)) metadata.cs = Math.max(0, Math.min(15, n));
          break;
        }
        case 'OverallDifficulty': {
          const n = Number(value);
          if (Number.isFinite(n)) {
            metadata.od = Math.max(0, Math.min(15, n));
            if (!arSpecified) metadata.ar = metadata.od;
          }
          break;
        }
        case 'ApproachRate': {
          const n = Number(value);
          if (Number.isFinite(n)) {
            metadata.ar = Math.max(0, Math.min(15, n));
            arSpecified = true;
          }
          break;
        }
        case 'SliderMultiplier': {
          const n = Number(value);
          metadata.sliderMultiplier = Number.isFinite(n) && n > 0 ? Math.max(0.1, Math.min(10, n)) : 1.4;
          break;
        }
        case 'SliderTickRate': {
          const n = Number(value);
          metadata.sliderTickRate = Number.isFinite(n) && n > 0 ? Math.max(0.5, Math.min(8, n)) : 1;
          break;
        }
      }
    } else if (section === 'Events') {
      const parts = line.split(',');
      if (parts[0] === '0' && parts.length >= 3 && !metadata.backgroundFilename) {
        metadata.backgroundFilename = stripQuotes(parts[2]);
      } else if ((parts[0] === '2' || parts[0] === 'Break') && parts.length >= 3) {
        const start = Number(parts[1]);
        const end = Number(parts[2]);
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
          breaks.push({ start, end });
        }
      }
    } else if (section === 'Colours') {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const key = line.slice(0, colonIdx).trim();
      if (/^Combo\d+$/i.test(key)) {
        const rgb = line
          .slice(colonIdx + 1)
          .split(',')
          .map((n) => Number(n.trim()));
        if (rgb.length >= 3) comboColors.push(rgbToHex(rgb[0], rgb[1], rgb[2]));
      }
    } else if (section === 'TimingPoints') {
      const p = line.split(',');
      if (p.length < 2) continue;
      const time = Number(p[0]);
      const beatLength = Number(p[1]);
      const meter = p.length > 2 ? Number(p[2]) || 4 : 4;
      const sampleSet = p.length > 3 ? Number(p[3]) || 1 : 1;
      const sampleIndex = p.length > 4 ? Number(p[4]) || 0 : 0;
      const volume = p.length > 5 ? Number(p[5]) || 100 : 100;
      const uninherited = p.length > 6 ? p[6].trim() === '1' : beatLength > 0;
      const effects = p.length > 7 ? Number(p[7]) || 0 : 0;
      if (Number.isFinite(time) && Number.isFinite(beatLength)) {
        timingPoints.push({
          time,
          beatLength,
          meter,
          sampleSet,
          sampleIndex,
          volume,
          uninherited,
          effects,
        });
      }
    } else if (section === 'HitObjects') {
      rawHitObjectLines.push(line);
    }
  }

  if (timingPoints.length === 0) {
    timingPoints.push({
      time: 0,
      beatLength: 500,
      meter: 4,
      sampleSet: 1,
      sampleIndex: 0,
      volume: 100,
      uninherited: true,
      effects: 0,
    });
  }
  // Stable sort: chronological, with uninherited (red) points before inherited (green) at identical timestamps
  timingPoints.sort((a, b) => {
    if (a.time !== b.time) return a.time - b.time;
    if (a.uninherited !== b.uninherited) return a.uninherited ? -1 : 1;
    return 0;
  });

  // Now parse HitObjects with accurate sorted TimingPoints
  for (const line of rawHitObjectLines) {
    const p = line.split(',');
    if (p.length < 5) continue;
    const x = Number(p[0]);
    const y = Number(p[1]);
    const time = Number(p[2]);
    const rawType = Number(p[3]);
    const hitSound = Number(p[4]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(time)) continue;

    const isCircle = (rawType & 1) !== 0;
    const isSlider = (rawType & 2) !== 0;
    const newCombo = (rawType & 4) !== 0;
    const isSpinner = (rawType & 8) !== 0;
    const comboSkip = (rawType >> 4) & 0b111;

    const tp = getTimingPointAt(timingPoints, time);
    const utp = getUninheritedTimingPointAt(timingPoints, time);

    const obj: HitObject = {
      index: hitObjects.length,
      x,
      y,
      time,
      endTime: time,
      type: isSpinner ? 'spinner' : isSlider ? 'slider' : isCircle ? 'circle' : 'circle',
      rawType,
      newCombo,
      comboSkip,
      comboIndex: 0,
      comboNumber: 1,
      hitSound,
      stackHeight: 0,
      stackedX: x,
      stackedY: y,
      sampleSet: tp?.sampleSet ?? 1,
      volume: (tp?.volume ?? 100) / 100,
    };

    if (isSlider && p.length >= 8) {
      const curveSpec = p[5].split('|');
      const curveLetter = (curveSpec[0] || 'B').trim().toUpperCase();
      const curveType: CurveType =
        curveLetter === 'L' || curveLetter === 'P' || curveLetter === 'C' ? curveLetter : 'B';
      const controlPoints: Vec2[] = [{ x, y }];
      for (let i = 1; i < curveSpec.length; i++) {
        const coords = curveSpec[i].split(':');
        if (coords.length === 2) {
          const cx = Number(coords[0]);
          const cy = Number(coords[1]);
          if (Number.isFinite(cx) && Number.isFinite(cy)) {
            controlPoints.push({ x: cx, y: cy });
          }
        }
      }
      const slides = Math.max(1, Number(p[6]) || 1);
      const length = Math.max(1, Number(p[7]) || 1);
      const built = buildSliderPath(curveType, controlPoints, length);

      const beatLength = Math.max(10, utp?.beatLength ?? 500);
      const svMultiplier =
        tp && !tp.uninherited && tp.beatLength < 0
          ? Math.max(0.1, Math.min(10, -100 / tp.beatLength))
          : 1.0;

      const slideDuration = (length / (metadata.sliderMultiplier * 100 * svMultiplier)) * beatLength;
      obj.curveType = curveType;
      obj.controlPoints = controlPoints;
      obj.slides = slides;
      obj.length = length;
      obj.path = built.path;
      obj.pathLengths = built.lengths;
      obj.totalPathLength = built.totalLength;
      obj.slideDuration = slideDuration;
      obj.endTime = time + slideDuration * slides;

      // Apply slider head edgeSound/edgeSet if present (p[8], p[9])
      if (p[8] && p[8].includes('|')) {
        const headSound = Number(p[8].split('|')[0]);
        if (Number.isFinite(headSound)) obj.hitSound = headSound;
      }
      if (p[9] && p[9].includes('|')) {
        const headSets = p[9].split('|')[0].split(':');
        const ns = Number(headSets[0]);
        const ad = Number(headSets[1]);
        if (ns > 0) obj.sampleSet = ns;
        if (ad > 0) obj.additionSet = ad;
      }

      // Precompute slider ticks accurately (clamp away from head/tail within 10ms)
      const ticks: Array<{ time: number; x: number; y: number; span: number }> = [];
      const tickDistance = (metadata.sliderMultiplier * 100 * svMultiplier) / metadata.sliderTickRate;
      const minTickDist = Math.max(8, (metadata.sliderMultiplier * 100 * svMultiplier * 10) / beatLength);
      if (tickDistance > 8 && slides <= 40) {
        for (let span = 0; span < slides; span++) {
          const reverse = span % 2 === 1;
          for (let d = tickDistance; d < length - minTickDist; d += tickDistance) {
            const frac = d / length;
            const pathFrac = reverse ? 1 - frac : frac;
            const pt = sampleSliderPath(built.path, built.lengths, built.totalLength, pathFrac);
            ticks.push({
              time: time + span * slideDuration + frac * slideDuration,
              x: pt.x,
              y: pt.y,
              span,
            });
          }
        }
      }
      obj.ticks = ticks;
    } else if (isSpinner && p.length >= 6) {
      const endTime = Number(p[5]);
      obj.endTime = Number.isFinite(endTime) ? Math.max(time + 50, endTime) : time + 1000;
    }

    // Parse hitSample suffix volume if present (only when it has 4+ colon-separated fields)
    const lastPart = p[p.length - 1];
    if (lastPart && lastPart.includes(':')) {
      const hs = lastPart.split(':');
      if (hs.length >= 4 && !lastPart.includes('|')) {
        const ns = Number(hs[0]);
        const ad = Number(hs[1]);
        const vol = Number(hs[3]);
        if (ns > 0) obj.sampleSet = ns;
        if (ad > 0) obj.additionSet = ad;
        if (vol > 0) obj.volume = vol / 100;
      }
    }

    hitObjects.push(obj);
  }

  hitObjects.sort((a, b) => a.time - b.time);

  // Assign combo colors & numbers (object 0 starts at comboSkip % palette.length, matching osudroid/osu-droid)
  const palette = comboColors.length > 0 ? comboColors : DEFAULT_COMBO_COLORS;
  let comboIdx = 0;
  let comboNum = 1;
  for (let i = 0; i < hitObjects.length; i++) {
    const obj = hitObjects[i];
    obj.index = i;
    if (obj.type === 'spinner') {
      comboNum = 1;
      obj.comboIndex = comboIdx;
      obj.comboNumber = 1;
      continue;
    }
    if (i === 0) {
      comboIdx = obj.comboSkip % palette.length;
      comboNum = 1;
    } else if (obj.newCombo || hitObjects[i - 1].type === 'spinner') {
      comboIdx = (comboIdx + 1 + obj.comboSkip) % palette.length;
      comboNum = 1;
    }
    obj.comboIndex = comboIdx;
    obj.comboNumber = comboNum++;
  }

  // Compute BPM stats (main BPM = longest-duration uninherited red timing point)
  const redPoints = timingPoints.filter((t) => t.uninherited && t.beatLength > 0);
  if (redPoints.length > 0) {
    const bpms = redPoints.map((t) => 60000 / t.beatLength);
    metadata.bpmMin = Math.round(Math.min(...bpms));
    metadata.bpmMax = Math.round(Math.max(...bpms));
    const lastEndMs = hitObjects.length > 0 ? hitObjects[hitObjects.length - 1].endTime : redPoints[redPoints.length - 1].time;
    const durByBeatLength = new Map<number, number>();
    for (let i = 0; i < redPoints.length; i++) {
      const start = redPoints[i].time;
      const end = i + 1 < redPoints.length ? redPoints[i + 1].time : Math.max(start, lastEndMs);
      const span = Math.max(0, end - start);
      const key = Math.round(redPoints[i].beatLength * 1000) / 1000;
      durByBeatLength.set(key, (durByBeatLength.get(key) ?? 0) + span);
    }
    let bestBeatLen = redPoints[0].beatLength;
    let bestDur = -1;
    for (const [bl, dur] of durByBeatLength) {
      if (dur > bestDur) {
        bestDur = dur;
        bestBeatLen = bl;
      }
    }
    metadata.bpmMain = Math.round(60000 / Math.max(1e-3, bestBeatLen));
  }

  const lastObj = hitObjects[hitObjects.length - 1];
  metadata.duration = lastObj ? Math.max(5000, lastObj.endTime + 2500) : 10_000;

  // Resolve missing metadata from Unicode fields or the .osu filename (never emit "Unknown")
  const fnMeta = parseMetadataFromOsuFilename(fallbackFilename);
  metadata.title = metadata.title || metadata.titleUnicode || fnMeta.title || 'Untitled';
  metadata.artist = metadata.artist || metadata.artistUnicode || fnMeta.artist || 'Unknown artist';
  metadata.creator = metadata.creator || fnMeta.creator || '-';
  metadata.version = metadata.version || fnMeta.version || 'Normal';

  // Apply base stacking (recomputed when mods change)
  const baseDiff = computeDifficulty(metadata, []);
  applyStackOffsets(hitObjects, metadata.stackLeniency, baseDiff.preempt, baseDiff.stackOffset);

  return {
    metadata,
    comboColors: palette,
    timingPoints,
    breaks,
    hitObjects,
    strainPoints: buildStrainGraph(hitObjects, metadata.duration),
    rawText,
  };
}

export interface UnpackedOsz {
  diffs: BeatmapDiffOption[];
  files: Record<string, Uint8Array>;
  fileLookup: Map<string, string>; // lowercased path -> exact zip key
}

export function unpackOsz(bytes: Uint8Array): UnpackedOsz {
  const files = safeUnzipSync(bytes);
  const fileLookup = new Map<string, string>();
  const diffs: BeatmapDiffOption[] = [];
  const decoder = new TextDecoder('utf-8');

  for (const key of Object.keys(files)) {
    const norm = key.replace(/\\/g, '/').toLowerCase();
    fileLookup.set(norm, key);
    if (norm.endsWith('.osu')) {
      const rawText = decoder.decode(files[key]);
      const parsed = parseOsuBeatmap(rawText, key);
      diffs.push({
        name: key,
        rawText,
        version: parsed.metadata.version,
        md5: parsed.metadata.md5,
        mode: parsed.metadata.mode,
        hitObjectCount: parsed.hitObjects.length,
        ar: parsed.metadata.ar,
        cs: parsed.metadata.cs,
        od: parsed.metadata.od,
      });
    }
  }

  // Prefer osu!standard diffs first, then sort by object count ascending
  diffs.sort((a, b) => {
    if (a.mode === 0 && b.mode !== 0) return -1;
    if (a.mode !== 0 && b.mode === 0) return 1;
    return a.hitObjectCount - b.hitObjectCount;
  });

  return { diffs, files, fileLookup };
}

export function findFileInOsz(osz: UnpackedOsz, filename: string): Uint8Array | undefined {
  if (!filename) return undefined;
  const target = filename.replace(/\\/g, '/').toLowerCase();
  const exactKey = osz.fileLookup.get(target);
  if (exactKey) return osz.files[exactKey];
  // Suffix fallback
  const baseName = target.split('/').pop() ?? target;
  for (const [lower, orig] of osz.fileLookup.entries()) {
    if (lower.endsWith(`/${baseName}`) || lower === baseName) {
      return osz.files[orig];
    }
  }
  return undefined;
}

export function buildBeatmapFromOsz(osz: UnpackedOsz, diff: BeatmapDiffOption): BeatmapData {
  const map = parseOsuBeatmap(diff.rawText, diff.name);

  if (map.metadata.audioFilename) {
    const audioBytes = findFileInOsz(osz, map.metadata.audioFilename);
    if (audioBytes) {
      const copy = new Uint8Array(audioBytes.byteLength);
      copy.set(audioBytes);
      map.audioBytes = copy.buffer;
    }
  }

  if (map.metadata.backgroundFilename) {
    const bgBytes = findFileInOsz(osz, map.metadata.backgroundFilename);
    if (bgBytes) {
      const ext = map.metadata.backgroundFilename.split('.').pop()?.toLowerCase() ?? 'jpg';
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      const bgCopy = new Uint8Array(bgBytes.byteLength);
      bgCopy.set(bgBytes);
      const blob = new Blob([bgCopy.buffer], { type: mime });
      map.backgroundUrl = URL.createObjectURL(blob);
      map.backgroundMime = mime;
    }
  }

  return map;
}

/**
 * Generates a short playable built-in demonstration beatmap so users can immediately
 * inspect the renderer, cursor trail, slider baking, and video export even offline.
 */
export function createDemoBeatmap(): BeatmapData {
  const osu = `osu file format v14

[General]
AudioFilename: 
AudioLeadIn: 0
PreviewTime: 1000
Mode: 0
StackLeniency: 0.7

[Metadata]
Title: Studio Calibration Pattern
TitleUnicode: Studio Calibration Pattern
Artist: Replay Studio
ArtistUnicode: Replay Studio
Creator: Built-in Demo
Version: Showcase
BeatmapID: 0
BeatmapSetID: 0

[Difficulty]
HPDrainRate: 5
CircleSize: 4
OverallDifficulty: 8
ApproachRate: 9
SliderMultiplier: 1.8
SliderTickRate: 2

[Colours]
Combo1 : 244,169,196
Combo2 : 143,211,232
Combo3 : 242,214,155
Combo4 : 184,181,245

[TimingPoints]
0,375,4,1,0,85,1,0

[HitObjects]
120,192,1000,5,0,0:0:0:0:
200,120,1375,1,2,0:0:0:0:
312,120,1750,1,8,0:0:0:0:
392,192,2125,2,0,B|392:280|300:290|256:240,1,160,0|2,0:0|0:0,0:0:0:0:
160,260,2875,5,0,0:0:0:0:
220,140,3250,1,0,0:0:0:0:
292,240,3625,1,2,0:0:0:0:
360,120,4000,2,0,P|410:192|360:264,2,180,2|0|8,0:0|0:0|0:0,0:0:0:0:
140,140,5125,5,0,0:0:0:0:
175,165,5312,1,0,0:0:0:0:
215,190,5500,1,0,0:0:0:0:
256,210,5687,1,2,0:0:0:0:
298,190,5875,1,0,0:0:0:0:
338,165,6062,1,0,0:0:0:0:
372,140,6250,1,8,0:0:0:0:
256,192,6625,12,0,8500,0:0:0:0:
120,270,9000,5,0,0:0:0:0:
256,100,9375,2,0,L|392:270,1,220,0|2,0:0|0:0,0:0:0:0:
256,192,10125,1,4,0:0:0:0:
`;
  return parseOsuBeatmap(osu);
}
