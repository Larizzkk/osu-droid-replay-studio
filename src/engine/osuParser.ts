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

export function difficultyRange(difficulty: number, min: number, mid: number, max: number): number {
  if (difficulty > 5) return mid + ((max - mid) * (difficulty - 5)) / 5;
  if (difficulty < 5) return mid - ((mid - min) * (5 - difficulty)) / 5;
  return mid;
}

export interface ComputedDifficulty {
  ar: number;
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
}

const DROID_STANDARD_CS_OFFSET = 6.855634;
const BROKEN_GAMEFIELD_ROUNDING_ALLOWANCE = 1.00041;

export function computeDifficulty(
  metadata: Pick<BeatmapMetadata, 'ar' | 'cs' | 'od' | 'hp'>,
  mods: ModKey[],
  circleSizeMode: 'droid' | 'standard' = 'droid',
): ComputedDifficulty {
  let ar = metadata.ar;
  let cs = metadata.cs;
  let od = metadata.od;
  let hp = metadata.hp;

  const hasEZ = mods.includes('EZ');
  const hasHR = mods.includes('HR');
  const hasDT = mods.includes('DT') || mods.includes('NC');
  const hasHT = mods.includes('HT');

  if (hasEZ) {
    ar *= 0.5;
    cs *= 0.5;
    od *= 0.5;
    hp *= 0.5;
  }
  if (hasHR) {
    ar = Math.min(10, ar * 1.4);
    cs = Math.min(10, cs * 1.3);
    od = Math.min(10, od * 1.4);
    hp = Math.min(10, hp * 1.4);
  }

  const speedMultiplier = hasDT ? 1.5 : hasHT ? 0.75 : 1.0;

  const preempt = difficultyRange(ar, 1800, 1200, 450);
  // Exact osudroid/osu-droid HitObject.kt: timeFadeIn = 400 * min(1.0, timePreempt / 450)
  const fadeIn = 400 * Math.min(1, preempt / 450);
  const hitWindow300 = 80 - 6 * od;
  const hitWindow100 = 140 - 8 * od;
  const hitWindow50 = 200 - 10 * od;

  // Exact CircleSizeCalculator.kt
  const effectiveCs = circleSizeMode === 'droid' ? cs - DROID_STANDARD_CS_OFFSET : cs;
  const gameplayScale = Math.max(
    1e-3,
    ((1 - (0.7 * (effectiveCs - 5)) / 5) / 2) * BROKEN_GAMEFIELD_ROUNDING_ALLOWANCE,
  );
  // HitObject.OBJECT_RADIUS = 64f
  const circleRadius = 64 * gameplayScale;
  const stackOffsetMultiplier = circleSizeMode === 'droid' ? 4.0 : 6.4;
  const stackOffset = gameplayScale * stackOffsetMultiplier;

  // Effective AR/OD display with speed multiplier
  const effPreempt = preempt / speedMultiplier;
  const effAr = effPreempt > 1200
    ? 5 - ((effPreempt - 1200) * 5) / 600
    : 5 + ((1200 - effPreempt) * 5) / 750;
  const effOd = (80 - hitWindow300 / speedMultiplier) / 6;

  return {
    ar: Math.max(0, Math.min(11, effAr)),
    cs,
    od: Math.max(0, Math.min(11.1, effOd)),
    hp,
    preempt,
    fadeIn,
    hitWindow300,
    hitWindow100,
    hitWindow50,
    gameplayScale,
    circleRadius,
    speedMultiplier,
    stackOffset,
  };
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
): void {
  applyStacking(hitObjects, stackLeniency, preempt);
  for (const obj of hitObjects) {
    const off = obj.stackHeight * stackOffset;
    obj.stackedX = obj.x - off;
    obj.stackedY = obj.y - off;
  }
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

export function parseOsuBeatmap(rawText: string): BeatmapData {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const md5 = SparkMD5.hash(rawText);
  const lines = normalized.split('\n');

  let section = '';
  const metadata: BeatmapMetadata = {
    title: 'Unknown Title',
    titleUnicode: '',
    artist: 'Unknown Artist',
    artistUnicode: '',
    creator: 'Unknown',
    version: 'Normal',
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
        case 'AudioLeadIn':
          metadata.audioLeadIn = Number(value) || 0;
          break;
        case 'PreviewTime':
          metadata.previewTime = Number(value) || -1;
          break;
        case 'StackLeniency':
          metadata.stackLeniency = Number(value) || 0.7;
          break;
        case 'Mode':
          metadata.mode = Number(value) || 0;
          break;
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
        case 'BeatmapID':
          metadata.beatmapId = Number(value) || 0;
          break;
        case 'BeatmapSetID':
          metadata.beatmapSetId = Number(value) || 0;
          break;
        case 'HPDrainRate':
          metadata.hp = Number(value);
          break;
        case 'CircleSize':
          metadata.cs = Number(value);
          break;
        case 'OverallDifficulty':
          metadata.od = Number(value);
          if (!arSpecified) metadata.ar = metadata.od;
          break;
        case 'ApproachRate':
          metadata.ar = Number(value);
          arSpecified = true;
          break;
        case 'SliderMultiplier':
          metadata.sliderMultiplier = Math.max(0.1, Number(value) || 1.4);
          break;
        case 'SliderTickRate':
          metadata.sliderTickRate = Math.max(0.5, Number(value) || 1);
          break;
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

  // Assign combo colors & numbers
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
    if (i === 0 || obj.newCombo || hitObjects[i - 1].type === 'spinner') {
      comboIdx = (comboIdx + 1 + obj.comboSkip) % palette.length;
      comboNum = 1;
    }
    obj.comboIndex = comboIdx;
    obj.comboNumber = comboNum++;
  }

  // Compute BPM stats
  const redPoints = timingPoints.filter((t) => t.uninherited && t.beatLength > 0);
  if (redPoints.length > 0) {
    const bpms = redPoints.map((t) => 60000 / t.beatLength);
    metadata.bpmMin = Math.round(Math.min(...bpms));
    metadata.bpmMax = Math.round(Math.max(...bpms));
    metadata.bpmMain = Math.round(60000 / redPoints[0].beatLength);
  }

  const lastObj = hitObjects[hitObjects.length - 1];
  metadata.duration = lastObj ? Math.max(5000, lastObj.endTime + 2500) : 10_000;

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
      const parsed = parseOsuBeatmap(rawText);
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
  const map = parseOsuBeatmap(diff.rawText);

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
