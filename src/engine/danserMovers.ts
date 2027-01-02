import { getSliderBallPosition } from './curveMath';
import type {
  AutoPlayStyle,
  BreakMovementStyle,
  BreakPeriod,
  HitObject,
  SliderDanceMode,
  SpinnerMoverStyle,
} from '../types/osu';

interface Vec2 {
  x: number;
  y: number;
}

const OSU_WIDTH = 512;
const OSU_HEIGHT = 384;
const SIXTY_TIME = 1000 / 60;
const SPINNER_RPMS = 0.00795;
const PLAYFIELD_CENTER: Vec2 = { x: 256, y: 192 };

// ---- Exact danser-go vector helpers (framework/math/vector/vector2f.go) ----
const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const scl = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 });
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: (b.x - a.x) * t + a.x,
  y: (b.y - a.y) * t + a.y,
});
const dstSq = (a: Vec2, b: Vec2): number => {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
};
const dst = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const nor = (a: Vec2): Vec2 => {
  const l = Math.hypot(a.x, a.y);
  return l > 1e-9 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};
const vecRad = (rad: number, len: number): Vec2 => ({ x: Math.cos(rad) * len, y: Math.sin(rad) * len });
const angleRV = (v: Vec2, v1: Vec2): number => Math.atan2(v.y - v1.y, v.x - v1.x);
const rotate = (v: Vec2, rad: number): Vec2 => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
};
const angleBetween32 = (centre: Vec2, p1: Vec2, p2: Vec2): number => {
  const a = dst(centre, p1);
  const b = dst(centre, p2);
  const c = dst(p1, p2);
  if (a < 1e-6 || b < 1e-6) return 0;
  const cosVal = Math.max(-1, Math.min(1, (a * a + b * b - c * c) / (2 * a * b)));
  return Math.acos(cosVal);
};

// ---- Exact danser-go easings ----
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const outQuad = (t: number) => 1 - (1 - t) * (1 - t);
const outSine = (t: number) => Math.sin((t * Math.PI) / 2);
const inOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const anorm = (a: number): number => {
  const pi2 = 2 * Math.PI;
  let r = a % pi2;
  if (r < 0) r += pi2;
  return r;
};
const anorm2 = (a: number): number => {
  const r = anorm(a);
  return r > Math.PI ? -(2 * Math.PI - r) : r;
};

// ---- Exact danser-go curves (BezierNA, CirArc, SolveBSpline, SplineW, Polyline) ----
function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  const m = Math.min(k, n - k);
  let c = 1;
  for (let i = 1; i <= m; i++) {
    c = (c * (n + 1 - i)) / i;
  }
  return c;
}

function evalBezier(points: Vec2[], t: number): Vec2 {
  const n = points.length - 1;
  if (n <= 0) return points[0] ?? { ...PLAYFIELD_CENTER };
  if (n === 1) return lerp(points[0], points[1], t);
  if (n === 2) {
    const u = 1 - t;
    return {
      x: u * u * points[0].x + 2 * u * t * points[1].x + t * t * points[2].x,
      y: u * u * points[0].y + 2 * u * t * points[1].y + t * t * points[2].y,
    };
  }
  if (n === 3) {
    const u = 1 - t;
    const u2 = u * u;
    const t2 = t * t;
    return {
      x: u2 * u * points[0].x + 3 * u2 * t * points[1].x + 3 * u * t2 * points[2].x + t2 * t * points[3].x,
      y: u2 * u * points[0].y + 3 * u2 * t * points[1].y + 3 * u * t2 * points[2].y + t2 * t * points[3].y,
    };
  }
  let x = 0;
  let y = 0;
  for (let i = 0; i <= n; i++) {
    const b = binomial(n, i) * Math.pow(t, i) * Math.pow(1 - t, n - i);
    x += points[i].x * b;
    y += points[i].y * b;
  }
  return { x, y };
}

interface CurveFn {
  pointAt: (t: number) => Vec2;
}

function makeLinear(a: Vec2, b: Vec2): CurveFn {
  return { pointAt: (t) => lerp(a, b, t) };
}

function makeBezier(points: Vec2[]): CurveFn {
  return { pointAt: (t) => evalBezier(points, t) };
}

function makePolyline(points: Vec2[]): CurveFn {
  const segs: number[] = [0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += dst(points[i - 1], points[i]);
    segs.push(total);
  }
  return {
    pointAt: (t) => {
      if (points.length === 0) return { ...PLAYFIELD_CENTER };
      if (points.length === 1 || total <= 1e-6) return points[0];
      const desired = total * clamp01(t);
      let lo = 1;
      let hi = segs.length - 1;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (segs[m] < desired) lo = m + 1;
        else hi = m;
      }
      const len = segs[lo] - segs[lo - 1];
      if (len <= 1e-6) return points[lo - 1];
      return lerp(points[lo - 1], points[lo], (desired - segs[lo - 1]) / len);
    },
  };
}

function makeCirArc(a: Vec2, b: Vec2, c: Vec2): CurveFn {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-4) {
    return makePolyline([a, b, c]);
  }
  const aSq = a.x * a.x + a.y * a.y;
  const bSq = b.x * b.x + b.y * b.y;
  const cSq = c.x * c.x + c.y * c.y;
  const centre: Vec2 = {
    x: (aSq * (b.y - c.y) + bSq * (c.y - a.y) + cSq * (a.y - b.y)) / d,
    y: (aSq * (c.x - b.x) + bSq * (a.x - c.x) + cSq * (b.x - a.x)) / d,
  };
  const r = dst(a, centre);
  const startAngle = angleRV(a, centre);
  let endAngle = angleRV(c, centre);
  while (endAngle < startAngle) endAngle += 2 * Math.PI;
  let totalAngle = endAngle - startAngle;
  let dir = 1;
  const ac = sub(c, a);
  const perp = { x: ac.y, y: -ac.x };
  const ba = sub(b, a);
  if (perp.x * ba.x + perp.y * ba.y < 0) {
    dir = -1;
    totalAngle = 2 * Math.PI - totalAngle;
  }
  return {
    pointAt: (t) => add(centre, vecRad(startAngle + dir * t * totalAngle, r)),
  };
}

/** Exact port of framework/math/curves/bspline.go SolveBSpline */
function solveBSpline(points1: Vec2[]): Vec2[][] {
  const len1 = points1.length;
  if (len1 < 4) return [[points1[0], points1[len1 - 1]]];
  const points: Vec2[] = [points1[0]];
  for (let i = 2; i < len1 - 2; i++) points.push(points1[i]);
  points.push(points1[len1 - 1], points1[1], points1[len1 - 2]);

  const n = points.length - 2;
  if (n < 2) return [[points[0], points[1]]];
  const d: Vec2[] = new Array(n);
  d[0] = sub(points[n], points[0]);
  d[n - 1] = scl(sub(points[n + 1], points[n - 1]), -1);

  const A: Vec2[] = new Array(points.length);
  const Bi: number[] = new Array(points.length).fill(0);
  if (n > 2) {
    Bi[1] = -0.25;
    A[1] = scl(sub(sub(points[2], points[0]), d[0]), 0.25);
    for (let i = 2; i < n - 1; i++) {
      Bi[i] = -1 / (4 + Bi[i - 1]);
      A[i] = scl(sub(sub(points[i + 1], points[i - 1]), A[i - 1]), -Bi[i]);
    }
    for (let i = n - 2; i > 0; i--) {
      d[i] = add(A[i], scl(d[i + 1], Bi[i]));
    }
  }

  const bezierPoints: Vec2[] = [points[0], add(points[0], d[0])];
  for (let i = 1; i < n - 1; i++) {
    bezierPoints.push(sub(points[i], d[i]), points[i], add(points[i], d[i]));
  }
  bezierPoints.push(sub(points[n - 1], d[n - 1]), points[n - 1]);

  const out: Vec2[][] = [];
  for (let i = 0; i < bezierPoints.length - 3; i += 3) {
    out.push([bezierPoints[i], bezierPoints[i + 1], bezierPoints[i + 2], bezierPoints[i + 3]]);
  }
  return out;
}

function makeSplineW(curves: CurveFn[], weights: number[]): CurveFn {
  const sections: number[] = [0];
  let total = 0;
  for (let i = 0; i < weights.length; i++) {
    total += Math.max(0, weights[i]);
    sections.push(total);
  }
  return {
    pointAt: (t) => {
      if (curves.length === 0) return { ...PLAYFIELD_CENTER };
      const desired = total * clamp01(t);
      let lo = 0;
      let hi = curves.length - 1;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (sections[m + 1] < desired) lo = m + 1;
        else hi = m;
      }
      const span = sections[lo + 1] - sections[lo];
      if (span <= 1e-6) return curves[lo].pointAt(0);
      return curves[lo].pointAt((desired - sections[lo]) / span);
    },
  };
}

// ---- Exact danser-go Spinner Movers (app/dance/spinners/*) ----
const TRIANGLE_VERTS: Vec2[] = [
  { x: -0.8660254, y: -0.5 },
  { x: 0.8660254, y: -0.5 },
  { x: 0, y: 1 },
];
const SQUARE_VERTS: Vec2[] = [
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
];
const CUBE_VERTS: ReadonlyArray<readonly [number, number, number]> = [
  [-1, -1, -1],
  [-1, 1, -1],
  [1, 1, -1],
  [1, -1, -1],
  [-1, -1, 1],
  [-1, 1, 1],
  [1, 1, 1],
  [1, -1, 1],
];
const CUBE_INDICES = [0, 1, 2, 3, 0, 4, 5, 1, 5, 6, 2, 6, 7, 3, 7, 4];

type SpinnerEvalFn = (timeMs: number) => Vec2;

function createSpinnerEval(
  moverStyle: SpinnerMoverStyle,
  startMs: number,
  speed: number,
  radius: number,
): SpinnerEvalFn {
  const denom = Math.max(0.25, Math.min(1, speed));
  const r = clamp(radius, 20, 185);
  const getSDelta = (timeMs: number) => (timeMs - startMs) / denom;

  if (moverStyle === 'heart') {
    return (timeMs: number) => {
      const rad = SPINNER_RPMS * getSDelta(timeMs) * 2 * Math.PI;
      const sinR = Math.sin(rad);
      const hx = sinR * sinR * sinR;
      const hy = (13 * Math.cos(rad) - 5 * Math.cos(2 * rad) - 2 * Math.cos(3 * rad) - Math.cos(4 * rad)) / 16;
      return {
        x: PLAYFIELD_CENTER.x + hx * r,
        y: PLAYFIELD_CENTER.y - hy * r,
      };
    };
  }

  if (moverStyle === 'triangle') {
    return (timeMs: number) => {
      const sDelta = getSDelta(timeMs);
      const rot = (sDelta / 2000) * 2 * Math.PI;
      const step = Math.max(0, sDelta) / 10;
      const startIndex = Math.floor(step) % 3;
      const nextIndex = startIndex < 2 ? startIndex + 1 : 0;
      const t = step - Math.floor(step);
      const pt = lerp(TRIANGLE_VERTS[startIndex], TRIANGLE_VERTS[nextIndex], t);
      const rotated = rotate({ x: pt.x * r, y: pt.y * r }, rot);
      return add(rotated, PLAYFIELD_CENTER);
    };
  }

  if (moverStyle === 'square') {
    return (timeMs: number) => {
      const sDelta = getSDelta(timeMs);
      const rot = (sDelta / 2000) * 2 * Math.PI;
      const step = Math.max(0, sDelta) / 10;
      const startIndex = Math.floor(step) % 4;
      const nextIndex = startIndex < 3 ? startIndex + 1 : 0;
      const t = step - Math.floor(step);
      const pt = lerp(SQUARE_VERTS[startIndex], SQUARE_VERTS[nextIndex], t);
      const rotated = rotate({ x: pt.x * r, y: pt.y * r }, rot);
      return add(rotated, PLAYFIELD_CENTER);
    };
  }

  if (moverStyle === 'cube') {
    return (timeMs: number) => {
      const sDelta = getSDelta(timeMs);
      const radY = Math.sin((sDelta / 9000) * 2 * Math.PI) * (3 / 18) * Math.PI;
      const radX = Math.sin((sDelta / 5000) * 2 * Math.PI) * (3 / 18) * Math.PI;
      const scale = (1 + Math.sin((sDelta / 4500) * 2 * Math.PI) * 0.3) * r;
      const step = Math.max(0, sDelta) / 4;
      const startIndex = Math.floor(step) % CUBE_INDICES.length;
      const nextIndex = startIndex < CUBE_INDICES.length - 1 ? startIndex + 1 : 0;
      const t = step - Math.floor(step);

      const p1 = CUBE_VERTS[CUBE_INDICES[startIndex]];
      const p2 = CUBE_VERTS[CUBE_INDICES[nextIndex]];
      const sx = ((p2[0] - p1[0]) * t + p1[0]) * scale;
      const sy = ((p2[1] - p1[1]) * t + p1[1]) * scale;
      const sz = ((p2[2] - p1[2]) * t + p1[2]) * scale;

      // Exact mgl32 order: HomogRotate3DY(radY) * HomogRotate3DX(radX) * Scale3D(scale) * pt
      const cosX = Math.cos(radX);
      const sinX = Math.sin(radX);
      const y1 = sy * cosX - sz * sinX;
      const z1 = sy * sinX + sz * cosX;

      const cosY = Math.cos(radY);
      const sinY = Math.sin(radY);
      const x2 = sx * cosY + z1 * sinY;
      const z2 = -sx * sinY + z1 * cosY;

      const persp = 1 + z2 / Math.max(1e-3, scale) / 10;
      return {
        x: PLAYFIELD_CENTER.x + x2 * persp,
        y: PLAYFIELD_CENTER.y + y1 * persp,
      };
    };
  }

  // Default: circle
  return (timeMs: number) => {
    const rad = SPINNER_RPMS * getSDelta(timeMs) * 2 * Math.PI;
    return add(PLAYFIELD_CENTER, vecRad(rad, r));
  };
}

// ---- Preprocessed DanceNode Queue (Solve2B, SliderDance, DoubleClick, Spread, DanceSpinner) ----
interface DanceNode {
  kind: 'circle' | 'slider' | 'spinner';
  time: number;
  endTime: number;
  origIndex: number;
  // Circle fields
  pos?: Vec2;
  rawPos?: Vec2;
  doubleClick?: boolean;
  sliderPoint?: boolean;
  sliderPointStart?: boolean;
  sliderPointEnd?: boolean;
  sliderHoldStart?: number;
  sliderHoldEnd?: number;
  // Slider source
  hitObj?: HitObject;
  // Spinner source
  spinnerEval?: SpinnerEvalFn;
}

// Deterministic seeded LCG matching danser-go seeded behavior
class SeededRng {
  private s: number;
  constructor(seed: number) {
    this.s = (Math.floor(seed) >>> 0) || 1;
  }
  next(): number {
    this.s = (Math.imul(1664525, this.s) + 1013904223) >>> 0;
    return this.s / 4294967296;
  }
}

function isRetardedSlider(obj: HitObject): boolean {
  return (
    obj.type === 'slider' &&
    (!obj.path || obj.path.length === 0 || (obj.totalPathLength ?? 0) <= 0.01 || obj.endTime <= obj.time)
  );
}

function stableSortByTime(nodes: DanceNode[]): DanceNode[] {
  return nodes
    .map((node, idx) => ({ node, idx }))
    .sort((a, b) => (a.node.time !== b.node.time ? a.node.time - b.node.time : a.idx - b.idx))
    .map((entry) => entry.node);
}

/** Exact port of app/beatmap/objects/slider.go GetAsDummyCircles */
function sliderToDummyCircles(node: DanceNode, hr: boolean): DanceNode[] {
  const obj = node.hitObj;
  if (!obj) {
    return [
      {
        kind: 'circle',
        time: node.time,
        endTime: node.time,
        origIndex: node.origIndex,
        pos: { x: 256, y: 192 },
        rawPos: { x: 256, y: 192 },
        sliderPoint: true,
        sliderPointStart: true,
        sliderPointEnd: false,
      },
    ];
  }

  const makePoint = (tMs: number, isStart: boolean, isEnd: boolean): DanceNode => {
    const pos = getSliderBallPosition(obj, tMs, hr);
    const ox = obj.stackedX - obj.x;
    const oy = obj.stackedY - obj.y;
    const rawPos: Vec2 = {
      x: pos.x - ox,
      y: hr ? pos.y + oy : pos.y - oy,
    };
    return {
      kind: 'circle',
      time: tMs,
      endTime: tMs,
      origIndex: obj.index,
      pos,
      rawPos,
      sliderPoint: true,
      sliderPointStart: isStart,
      sliderPointEnd: isEnd,
      sliderHoldStart: obj.time,
      sliderHoldEnd: obj.endTime,
    };
  };

  const out: DanceNode[] = [makePoint(obj.time, true, false)];
  if (isRetardedSlider(obj)) {
    return out;
  }

  // Collect ticks + reverse edges + tail in exact chronological ScorePoints order
  const scoreTimes: number[] = [];
  if (obj.ticks && obj.ticks.length > 0) {
    for (let i = 0; i < obj.ticks.length; i++) {
      const tt = obj.ticks[i].time;
      if (tt > obj.time + 1 && tt < obj.endTime - 1) {
        scoreTimes.push(tt);
      }
    }
  }
  const slides = Math.max(1, obj.slides ?? 1);
  const slideDuration = obj.slideDuration || (obj.endTime - obj.time) / slides;
  for (let span = 1; span < slides; span++) {
    const revTime = obj.time + span * slideDuration;
    if (revTime > obj.time + 1 && revTime < obj.endTime - 1) {
      scoreTimes.push(revTime);
    }
  }
  scoreTimes.push(obj.endTime);
  scoreTimes.sort((a, b) => a - b);

  let prevT = obj.time;
  for (let i = 0; i < scoreTimes.length; i++) {
    const t = scoreTimes[i];
    const isLast = i === scoreTimes.length - 1;
    if (t - prevT < 0.5 && !isLast) continue;
    out.push(makePoint(t, false, isLast));
    prevT = t;
  }

  return out;
}

function preprocessQueue(
  hitObjects: HitObject[],
  hr: boolean,
  opts: DanceConfigOptions,
): DanceNode[] {
  const sliderDanceMode: SliderDanceMode = opts.sliderDanceMode ?? 'off';
  const spinnerMoverStyle: SpinnerMoverStyle = opts.spinnerMover ?? 'circle';
  const spinnerRadius = clamp(opts.spinnerRadius ?? 100, 20, 185);
  const resolve2B = opts.resolve2B !== false;
  const speed = Math.max(0.25, opts.speed || 1);

  let queue: DanceNode[] = [];
  for (let i = 0; i < hitObjects.length; i++) {
    const o = hitObjects[i];
    if (o.type === 'slider') {
      const sliderNode: DanceNode = {
        kind: 'slider',
        time: o.time,
        endTime: o.endTime,
        origIndex: o.index,
        hitObj: o,
      };
      if (isRetardedSlider(o)) {
        queue.push(...sliderToDummyCircles(sliderNode, hr));
      } else {
        queue.push(sliderNode);
      }
    } else if (o.type === 'spinner') {
      queue.push({
        kind: 'spinner',
        time: o.time,
        endTime: Math.max(o.time + 1, o.endTime),
        origIndex: o.index,
      });
    } else {
      const y = hr ? OSU_HEIGHT - o.stackedY : o.stackedY;
      const rawY = hr ? OSU_HEIGHT - o.y : o.y;
      queue.push({
        kind: 'circle',
        time: o.time,
        endTime: o.time,
        origIndex: o.index,
        pos: { x: o.stackedX, y },
        rawPos: { x: o.x, y: rawY },
      });
    }
  }

  // Exact port of app/dance/utils/solver.go Solve2B
  if (resolve2B) {
    // Pass 1: 2B sliders overlapping previous or next objects
    for (let i = 0; i < queue.length; i++) {
      const s = queue[i];
      if (s.kind !== 'slider') continue;
      let conflict = false;
      for (let j = i - 1; j >= 0; j--) {
        if (queue[j].endTime >= s.time) {
          conflict = true;
          break;
        }
      }
      if (!conflict && i + 1 < queue.length && queue[i + 1].time <= s.endTime) {
        conflict = true;
      }
      if (conflict) {
        const replacement = sliderToDummyCircles(s, hr);
        queue.splice(i, 1, ...replacement);
        queue = stableSortByTime(queue);
        i = Math.max(-1, i - 1);
      }
    }

    // Pass 2: 2B spinners split around overlapping objects into sub-spinners
    for (let i = 0; i < queue.length; i++) {
      const sp = queue[i];
      if (sp.kind !== 'spinner') continue;
      const subSpinners: DanceNode[] = [];
      let startTime = sp.time;
      if (i - 1 >= 0 && Math.abs(queue[i - 1].endTime - startTime) < 1) {
        startTime += 30;
      }
      for (let j = i + 1; j < queue.length; j++) {
        const nextObj = queue[j];
        if (nextObj.time > sp.endTime) break;
        const endTime = nextObj.time - 30;
        if (endTime > startTime) {
          subSpinners.push({
            kind: 'spinner',
            time: startTime,
            endTime,
            origIndex: sp.origIndex,
          });
        }
        startTime = nextObj.endTime + 30;
      }
      if (startTime === sp.time) continue;
      if (sp.endTime > startTime) {
        subSpinners.push({
          kind: 'spinner',
          time: startTime,
          endTime: sp.endTime,
          origIndex: sp.origIndex,
        });
      }
      queue.splice(i, 1, ...subSpinners);
      if (subSpinners.length === 0) {
        i--;
        continue;
      }
      queue = stableSortByTime(queue);
    }
  }

  // Exact port of SliderDance & RandomSliderDance preprocessing
  if (sliderDanceMode !== 'off') {
    const first = hitObjects[0];
    const rng = new SeededRng((first ? Math.round(first.time) : 1) * 97 + hitObjects.length * 13);
    for (let i = 0; i < queue.length; i++) {
      const n = queue[i];
      if (n.kind !== 'slider') continue;
      const shouldDance = sliderDanceMode === 'on' || (sliderDanceMode === 'random' && rng.next() < 0.5);
      if (shouldDance) {
        const replacement = sliderToDummyCircles(n, hr);
        queue.splice(i, 1, ...replacement);
        queue = stableSortByTime(queue);
        i += Math.max(0, replacement.length - 1);
      }
    }
  }

  // Attach DanceSpinner movers (app/dance/schedulers/generic.go:34-38)
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i];
    if (n.kind === 'spinner') {
      n.spinnerEval = createSpinnerEval(spinnerMoverStyle, n.time, speed, spinnerRadius);
    }
  }

  // Merge two overlapping circles into one DoubleClick circle (generic.go:40-57)
  for (let i = 0; i < queue.length - 1; i++) {
    const current = queue[i];
    const next = queue[i + 1];
    if (
      current.kind === 'circle' &&
      next.kind === 'circle' &&
      (!current.sliderPoint || current.sliderPointStart || current.sliderPointEnd) &&
      (!next.sliderPoint || next.sliderPointStart || next.sliderPointEnd)
    ) {
      const p1 = current.pos!;
      const p2 = next.pos!;
      const d = dst(p1, p2);
      if (d <= opts.circleRadius * 1.995 && next.time - current.endTime <= 3) {
        const sTime = (next.time + current.time) * 0.5;
        const mPos = mid(p1, p2);
        const rawMid = mid(current.rawPos ?? p1, next.rawPos ?? p2);
        queue.splice(i, 2, {
          kind: 'circle',
          time: sTime,
          endTime: sTime,
          origIndex: current.origIndex,
          pos: mPos,
          rawPos: rawMid,
          doubleClick: true,
        });
      }
    }
  }

  // Spread overlapping circles timing-wise (generic.go:59-72)
  for (let i = 0; i < queue.length - 1; i++) {
    const current = queue[i];
    const dtP = current.kind === 'circle' && current.doubleClick ? 1 : 0;
    for (let j = i + 1; j < queue.length; j++) {
      const o = queue[j];
      if (current.endTime < o.time) break;
      if (o.kind === 'circle' && (!o.sliderPoint || o.sliderPointStart)) {
        const bumped = Math.max(current.time, o.time) + (j - i) + dtP;
        o.time = bumped;
        o.endTime = bumped;
      }
    }
  }

  return queue;
}

// ---- Geometry helpers over DanceNode ----
function getStartPos(node: DanceNode, hr: boolean): Vec2 {
  if (node.kind === 'spinner' && node.spinnerEval) {
    return node.spinnerEval(node.time);
  }
  if (node.kind === 'slider' && node.hitObj) {
    return { x: node.hitObj.stackedX, y: hr ? OSU_HEIGHT - node.hitObj.stackedY : node.hitObj.stackedY };
  }
  return node.pos ?? { ...PLAYFIELD_CENTER };
}

function getEndPos(node: DanceNode, hr: boolean): Vec2 {
  if (node.kind === 'spinner' && node.spinnerEval) {
    return node.spinnerEval(node.endTime);
  }
  if (node.kind === 'slider' && node.hitObj) {
    return getSliderBallPosition(node.hitObj, node.endTime, hr);
  }
  return node.pos ?? { ...PLAYFIELD_CENTER };
}

function getPosAt(node: DanceNode, timeMs: number, hr: boolean): Vec2 {
  if (node.kind === 'spinner' && node.spinnerEval) {
    return node.spinnerEval(timeMs);
  }
  if (node.kind === 'slider' && node.hitObj) {
    return getSliderBallPosition(node.hitObj, timeMs, hr);
  }
  return node.pos ?? { ...PLAYFIELD_CENTER };
}

function isLong(node: DanceNode): boolean {
  return node.kind === 'slider' || node.kind === 'spinner';
}

function getLongStartAngle(node: DanceNode, hr: boolean): number {
  const start = getStartPos(node, hr);
  const dur = Math.max(1, node.endTime - node.time);
  const dt = node.kind === 'spinner' ? Math.min(10, dur) : Math.min(10, dur * 0.5);
  const after = getPosAt(node, node.time + dt, hr);
  return angleRV(start, after);
}

function getLongEndAngle(node: DanceNode, hr: boolean): number {
  const end = getEndPos(node, hr);
  const dur = Math.max(1, node.endTime - node.time);
  const dt = node.kind === 'spinner' ? Math.min(10, dur) : Math.min(10, dur * 0.5);
  const before = getPosAt(node, node.endTime - dt, hr);
  return angleRV(end, before);
}

function samePos(a: DanceNode, b: DanceNode, hr: boolean, skipStack: boolean): boolean {
  const pa = getStartPos(a, hr);
  const pb = getStartPos(b, hr);
  if (pa.x === pb.x && pa.y === pb.y) return true;
  if (skipStack && a.rawPos && b.rawPos && a.rawPos.x === b.rawPos.x && a.rawPos.y === b.rawPos.y) {
    return true;
  }
  return false;
}

// ---- Break Detection & Break Motion Curves ----
function isBreakSegment(
  startTime: number,
  endTime: number,
  breaks: BreakPeriod[] | undefined,
  speed: number,
): boolean {
  const gap = endTime - startTime;
  if (gap < 1000 * speed) return false;
  if (breaks && breaks.length > 0) {
    for (let i = 0; i < breaks.length; i++) {
      const b = breaks[i];
      if (b.end - b.start < 1000 * speed) continue;
      // Overlap check between beatmap break period and inter-object interval
      if (b.start <= endTime + 250 && b.end >= startTime - 250) {
        return true;
      }
    }
  }
  // Fallback for maps without explicit [Events] breaks that still have long quiet sections (>= 2.5s)
  return gap >= 2500 * speed;
}

function buildBreakEvaluator(
  startNode: DanceNode,
  endNode: DanceNode,
  hr: boolean,
  breakStyle: BreakMovementStyle,
  opts: DanceConfigOptions,
): (timeMs: number) => Vec2 {
  const startTime = startNode.endTime;
  const endTime = endNode.time;
  const dur = Math.max(1, endTime - startTime);
  const startPos = getEndPos(startNode, hr);
  const endPos = getStartPos(endNode, hr);
  const speed = Math.max(0.25, opts.speed || 1);

  if (breakStyle === 'wait') {
    const moveStart = Math.max(startTime, endTime - Math.max(200, opts.preempt - 100 * speed));
    const moveDur = Math.max(1, endTime - moveStart);
    const curve = makeLinear(startPos, endPos);
    return (tMs: number) => {
      if (tMs <= moveStart) return startPos;
      return curve.pointAt(outQuad(clamp01((tMs - moveStart) / moveDur)));
    };
  }

  // 'center' or 'idle': exit smoothly to playfield center, optionally idle figure-8, then approach during preempt
  const exitDur = Math.min(550 * speed, dur * 0.25);
  const approachDur = Math.min(Math.max(380, opts.preempt), dur * 0.35);
  const exitEnd = startTime + exitDur;
  const approachStart = endTime - approachDur;

  const exitCurve = isLong(startNode)
    ? makeBezier([
        startPos,
        add(startPos, vecRad(getLongEndAngle(startNode, hr), Math.min(130, dst(startPos, PLAYFIELD_CENTER) * 0.55))),
        mid(startPos, PLAYFIELD_CENTER),
        PLAYFIELD_CENTER,
      ])
    : makeLinear(startPos, PLAYFIELD_CENTER);

  const approachCurve = isLong(endNode)
    ? makeBezier([
        PLAYFIELD_CENTER,
        mid(PLAYFIELD_CENTER, endPos),
        add(endPos, vecRad(getLongStartAngle(endNode, hr), Math.min(130, dst(PLAYFIELD_CENTER, endPos) * 0.55))),
        endPos,
      ])
    : makeLinear(PLAYFIELD_CENTER, endPos);

  const idleSpan = Math.max(0, approachStart - exitEnd);

  return (tMs: number) => {
    if (tMs <= exitEnd) {
      return exitCurve.pointAt(outQuad(clamp01((tMs - startTime) / Math.max(1, exitDur))));
    }
    if (tMs >= approachStart) {
      return approachCurve.pointAt(outQuad(clamp01((tMs - approachStart) / Math.max(1, approachDur))));
    }
    if (breakStyle === 'idle' && idleSpan > 350) {
      const f = clamp01((tMs - exitEnd) / idleSpan);
      const env = Math.sin(Math.PI * f);
      const theta = ((tMs - exitEnd) / 1000) * 1.9;
      return {
        x: PLAYFIELD_CENTER.x + Math.sin(theta) * 48 * env,
        y: PLAYFIELD_CENTER.y + Math.sin(theta * 2) * 26 * env,
      };
    }
    return PLAYFIELD_CENTER;
  };
}

// ---- Segment & Natural Input Schedule ----
export interface MoverSegment {
  startTime: number;
  endTime: number;
  curve: CurveFn | null;
  evalPos: (timeMs: number) => Vec2;
  /** Objects covered inside this segment (e.g. SplineMover multi-circle spans) */
  startObjIdx: number;
  endObjIdx: number;
}

interface InputAction {
  time: number;
  releaseLeftAt: number;
  releaseRightAt: number;
  k1: boolean;
  k2: boolean;
  tapIndex: number;
  isDoubleClick: boolean;
}

interface CachedDancePlan {
  nodes: DanceNode[];
  segs: MoverSegment[];
  inputs: InputAction[];
}

export interface DanceConfigOptions {
  preempt: number;
  speed: number;
  circleRadius: number;
  breaks?: BreakPeriod[];
  sliderDanceMode?: SliderDanceMode;
  spinnerMover?: SpinnerMoverStyle;
  spinnerRadius?: number;
  breakStyle?: BreakMovementStyle;
  linearChoppyLongObjects?: boolean;
  resolve2B?: boolean;
}

// Exact danser-go defaults from app/settings/dance.go
const DEFAULTS = {
  bezier: { aggressiveness: 60, sliderAggressiveness: 3 },
  flower: { angleOffset: 90, distanceMult: 0.666, streamAngleOffset: 90, longJump: -1, longJumpMult: 0.7, longJumpOnEqualPos: false },
  circular: { radiusMultiplier: 1.0, streamTrigger: 130 },
  spline: { rotationalForce: false, streamHalfCircle: true, streamWobble: true, wobbleScale: 0.67 },
  momentum: {
    skipStackAngles: false,
    streamRestrict: true,
    streamMult: 0.7,
    durationMult: 2,
    durationTrigger: 500,
    restrictAngle: 90,
    restrictArea: 40,
    restrictInvert: true,
    distanceMult: 0.6,
    distanceMultOut: 0.45,
  },
  exgon: { delay: 50 },
  linear: { waitForPreempt: true, reactionTime: 100 },
  pippi: { rotationSpeed: 1.6, radiusMultiplier: 0.98, spinnerRadius: 100 },
};

/** Exact port of app/dance/input/input.go NaturalInputProcessor */
function buildNaturalInputs(nodes: DanceNode[], speed: number): InputAction[] {
  const singleTapThreshold = 140;
  const spd = Math.max(0.25, speed || 1);
  const actions: InputAction[] = [];

  let wasLeftBefore: boolean = false;
  let previousEnd = -1e9;
  let releaseLeftAt = -1e9;
  let releaseRightAt = -1e9;

  for (let i = 0; i < nodes.length; i++) {
    const g = nodes[i];
    if (g.sliderPoint && !g.sliderPointStart) {
      continue;
    }

    const startTime = g.time;
    let endTime = g.endTime;
    let releaseAt = endTime + 50 * spd;

    // Prolong click across all SliderDance dummy circles belonging to the same slider
    let nextRealIdx = i + 1;
    while (
      nextRealIdx < nodes.length &&
      nodes[nextRealIdx].sliderPoint &&
      !nodes[nextRealIdx].sliderPointStart
    ) {
      endTime = Math.max(endTime, nodes[nextRealIdx].endTime);
      releaseAt = endTime + 50 * spd;
      nextRealIdx++;
    }

    const isDoubleClick = Boolean(g.doubleClick);
    if (nextRealIdx < nodes.length) {
      let checkObj: DanceNode | null = null;
      if (isDoubleClick || nodes[nextRealIdx].doubleClick) {
        checkObj = nodes[nextRealIdx];
      } else if (nextRealIdx + 1 < nodes.length) {
        checkObj = nodes[nextRealIdx + 1];
      }
      if (checkObj) {
        releaseAt = clamp(checkObj.time - 1, endTime + 1, releaseAt);
      }
    }

    const shouldBeLeft: boolean =
      !wasLeftBefore && (startTime - previousEnd < singleTapThreshold * spd || releaseRightAt >= startTime);

    if (isDoubleClick) {
      releaseLeftAt = releaseAt;
      releaseRightAt = releaseAt;
    } else if (shouldBeLeft) {
      releaseLeftAt = releaseAt;
    } else {
      releaseRightAt = releaseAt;
    }

    wasLeftBefore = shouldBeLeft;
    previousEnd = endTime;

    actions.push({
      time: startTime,
      releaseLeftAt,
      releaseRightAt,
      k1: isDoubleClick || shouldBeLeft,
      k2: isDoubleClick || !shouldBeLeft,
      tapIndex: g.origIndex,
      isDoubleClick,
    });
  }

  return actions;
}

function buildSegments(
  objs: DanceNode[],
  hr: boolean,
  style: AutoPlayStyle,
  opts: DanceConfigOptions,
): MoverSegment[] {
  const segs: MoverSegment[] = [];
  if (objs.length < 2) return segs;

  const breakStyle: BreakMovementStyle = opts.breakStyle ?? 'center';
  const speed = Math.max(0.25, opts.speed || 1);

  // Persistent state across segments (exact danser-go mover struct fields)
  let flowerLastAngle = 0;
  let flowerInvert = 1;
  let flowerLastPt: Vec2 = { x: 0, y: 0 };

  let bezierPt: Vec2 = { ...PLAYFIELD_CENTER };
  let bezierPrevSpeed = -1;

  let circInvert = -1;

  let aggLastAngle = 0;

  let momFirst = true;
  let momLast: Vec2 = { x: 0, y: 0 };
  let momWasStream = false;

  let exgonRng: SeededRng | null = null;

  const resetMoverAfterBreak = (nextEndPos: Vec2) => {
    flowerLastAngle = 0;
    flowerInvert = 1;
    flowerLastPt = { ...PLAYFIELD_CENTER };
    bezierPt = { ...PLAYFIELD_CENTER };
    bezierPrevSpeed = -1;
    circInvert = -1;
    aggLastAngle = angleRV(PLAYFIELD_CENTER, nextEndPos);
    momFirst = true;
    momLast = { ...PLAYFIELD_CENTER };
    momWasStream = false;
  };

  let i = 0;
  while (i < objs.length - 1) {
    const segStart = objs[i];
    const segEnd = objs[i + 1];
    const gapIsBreak = isBreakSegment(segStart.endTime, segEnd.time, opts.breaks, speed);

    // Non-'mover' break behavior: smooth exit -> center/idle/wait -> preempt entry
    if (gapIsBreak && breakStyle !== 'mover') {
      const evalBreak = buildBreakEvaluator(segStart, segEnd, hr, breakStyle, opts);
      segs.push({
        startTime: segStart.endTime,
        endTime: segEnd.time,
        curve: null,
        startObjIdx: i,
        endObjIdx: i + 1,
        evalPos: evalBreak,
      });
      resetMoverAfterBreak(getStartPos(segEnd, hr));
      i++;
      continue;
    }

    // ---- SPLINE (multi-object B-spline span, exact app/dance/movers/spline.go) ----
    if (style === 'spline') {
      const cfg = DEFAULTS.spline;
      const points: Vec2[] = [];
      const timing: number[] = [];
      let angle = 0;
      let stream = false;
      const spanStartIdx = i;
      let j = i;
      let startTime = 0;
      let endTime = 0;

      for (; j < objs.length; j++) {
        const o = objs[j];
        if (j === i) {
          const cEnd = getEndPos(o, hr);
          const nStart = getStartPos(objs[j + 1], hr);
          const wPoint = isLong(o)
            ? add(cEnd, vecRad(getLongEndAngle(o, hr), dst(cEnd, nStart) * 0.7))
            : lerp(cEnd, nStart, 0.333);
          points.push(cEnd, wPoint);
          const st = Math.max(o.time, o.endTime);
          timing.push(st);
          startTime = st;
          continue;
        }
        const nextIsBreak =
          breakStyle !== 'mover' &&
          j + 1 < objs.length &&
          isBreakSegment(o.endTime, objs[j + 1].time, opts.breaks, speed);
        if (isLong(o) || j === objs.length - 1 || nextIsBreak) {
          const pEnd = getEndPos(objs[j - 1], hr);
          const cStart = getStartPos(o, hr);
          const wPoint = isLong(o)
            ? add(cStart, vecRad(getLongStartAngle(o, hr), dst(cStart, pEnd) * 0.7))
            : lerp(cStart, pEnd, 0.333);
          points.push(wPoint, cStart);
          timing.push(o.time);
          endTime = o.time;
          break;
        }
        if (j > i + 1 && j < objs.length - 1) {
          const pos1 = getStartPos(objs[j - 1], hr);
          const pos2 = getStartPos(o, hr);
          const pos3 = getStartPos(objs[j + 1], hr);
          const minV = 25;
          const maxV = stream ? 8000 : 4000;
          const sq1 = dstSq(pos1, pos2);
          const sq2 = dstSq(pos2, pos3);

          if (sq1 > maxV && sq2 > maxV && cfg.rotationalForce) {
            if (stream) {
              angle = 0;
              stream = false;
            } else {
              const angInt = Math.trunc(Math.abs(angleRV(pos1, pos2) - angleRV(pos1, pos3)));
              angle = angInt === 0 ? -angle : (angInt * Math.PI) / 2;
            }
          } else if (sq1 >= minV && sq1 <= maxV && sq2 >= minV && sq2 <= maxV && (cfg.streamWobble || cfg.streamHalfCircle)) {
            if (stream) {
              angle = -angle;
              if (Math.abs(angle) < 0.01) {
                const pp1 = points[points.length - 1];
                const shoeF = pp1.x * pos2.y + pos2.x * pos3.y + pos3.x * pp1.y;
                const shoeS = pp1.y * pos2.x + pos2.y * pos3.x + pos3.y * pp1.x;
                angle = shoeF - shoeS > 0 ? -Math.PI / 2 : Math.PI / 2;
              }
            } else {
              stream = true;
            }
          } else {
            stream = false;
            angle = 0;
          }

          if (Math.abs(angle) > 0.01) {
            const m = mid(pos1, pos2);
            const sc = stream && !cfg.streamHalfCircle ? cfg.wobbleScale : 1.0;
            if (stream && cfg.streamHalfCircle) {
              const sign = angle < 0 ? 1 : -1;
              const prevT = objs[j - 1].time;
              for (let t = -2; t <= 2; t++) {
                const p4 = add(rotate(scl(sub(m, pos1), sc), angle + (sign * t * Math.PI) / 6), m);
                points.push(p4);
                timing.push(((o.time - prevT) * (3 + t)) / 6 + prevT);
              }
            } else {
              const p4 = add(rotate(scl(sub(m, pos1), sc), angle), m);
              points.push(p4);
              timing.push((o.time - objs[j - 1].time) / 2 + objs[j - 1].time);
            }
          }
        }
        points.push(getEndPos(o, hr));
        timing.push(o.time);
      }

      const timeDiff: number[] = [];
      for (let k = 0; k < timing.length - 1; k++) {
        timeDiff.push(Math.max(0.01, timing[k + 1] - timing[k]));
      }
      const beziers = solveBSpline(points);
      const curves: CurveFn[] = beziers.map((b, k) => {
        if (b.length === 4 && (timeDiff[k] ?? 0) > 600) {
          // Guard extreme multi-second pauses so control handles stay inside playfield
          const sclLen = Math.min(timeDiff[k] / 2, Math.max(120, dst(b[0], b[3]) * 1.1));
          const p1 = add(b[0], scl(nor(sub(b[1], b[0])), sclLen));
          const p2 = add(b[3], scl(nor(sub(b[2], b[3])), sclLen));
          return makeBezier([b[0], p1, p2, b[3]]);
        }
        return makeBezier(b);
      });
      const spline = makeSplineW(curves, timeDiff.slice(0, curves.length));
      const dur = Math.max(1, endTime - startTime);
      segs.push({
        startTime,
        endTime,
        curve: spline,
        startObjIdx: spanStartIdx,
        endObjIdx: j,
        evalPos: (tMs) => spline.pointAt(clamp01((tMs - startTime) / dur)),
      });
      i = Math.max(i + 1, j);
      continue;
    }

    const start = objs[i];
    const end = objs[i + 1];
    const startTime = start.endTime;
    const endTime = end.time;
    const timeDelta = endTime - startTime;
    const dur = Math.max(1, timeDelta);
    const startPos = getEndPos(start, hr);
    const endPos = getStartPos(end, hr);
    const distance = dst(startPos, endPos);
    const ok1 = isLong(start);
    const ok2 = isLong(end);
    // Clamp Bezier/momentum handle expansion across long break gaps so cursors stay visible on playfield
    const effectiveBreakDelta = gapIsBreak ? Math.min(timeDelta, 420) : timeDelta;

    if (style === 'flower') {
      const cfg = DEFAULTS.flower;
      let scaledDistance = distance * cfg.distanceMult;
      let newAngle = (cfg.angleOffset * Math.PI) / 180;
      if (start.time > 0 && cfg.longJump >= 0 && effectiveBreakDelta > cfg.longJump) {
        scaledDistance = Math.min(480, effectiveBreakDelta * cfg.longJumpMult);
      }
      let pts: Vec2[];
      if (startPos.x === endPos.x && startPos.y === endPos.y) {
        if (cfg.longJumpOnEqualPos) {
          scaledDistance = Math.min(480, effectiveBreakDelta * cfg.longJumpMult);
          flowerLastAngle += Math.PI;
          const pt1 = add(startPos, vecRad(ok1 ? getLongEndAngle(start, hr) : flowerLastAngle, scaledDistance));
          if (!ok2) {
            const ang = flowerLastAngle - newAngle * flowerInvert;
            const pt2 = add(endPos, vecRad(ang, scaledDistance));
            flowerLastAngle = ang;
            pts = [startPos, pt1, pt2, endPos];
          } else {
            pts = [startPos, pt1, add(endPos, vecRad(getLongStartAngle(end, hr), scaledDistance)), endPos];
          }
        } else {
          pts = [startPos, endPos];
        }
      } else if (ok1 && ok2) {
        flowerInvert = -flowerInvert;
        pts = [
          startPos,
          add(startPos, vecRad(getLongEndAngle(start, hr), scaledDistance)),
          add(endPos, vecRad(getLongStartAngle(end, hr), scaledDistance)),
          endPos,
        ];
      } else if (ok1) {
        flowerInvert = -flowerInvert;
        flowerLastAngle = angleRV(startPos, endPos) - newAngle * flowerInvert;
        pts = [
          startPos,
          add(startPos, vecRad(getLongEndAngle(start, hr), scaledDistance)),
          add(endPos, vecRad(flowerLastAngle, scaledDistance)),
          endPos,
        ];
      } else if (ok2) {
        flowerLastAngle += Math.PI;
        pts = [
          startPos,
          add(startPos, vecRad(flowerLastAngle, scaledDistance)),
          add(endPos, vecRad(getLongStartAngle(end, hr), scaledDistance)),
          endPos,
        ];
      } else {
        if (angleBetween32(startPos, flowerLastPt, endPos) >= (cfg.angleOffset * Math.PI) / 180) {
          flowerInvert = -flowerInvert;
          newAngle = (cfg.streamAngleOffset * Math.PI) / 180;
        }
        const ang = angleRV(startPos, endPos) - newAngle * flowerInvert;
        const pt1 = add(startPos, vecRad(flowerLastAngle + Math.PI, scaledDistance));
        const pt2 = add(endPos, vecRad(ang, scaledDistance));
        flowerLastAngle = ang;
        pts = [startPos, pt1, pt2, endPos];
      }
      flowerLastPt = startPos;
      const curve = makeBezier(pts);
      segs.push({ startTime, endTime, curve, startObjIdx: i, endObjIdx: i + 1, evalPos: (t) => curve.pointAt(clamp01((t - startTime) / dur)) });
    } else if (style === 'bezier') {
      const cfg = DEFAULTS.bezier;
      if (bezierPrevSpeed < 0) bezierPrevSpeed = distance / dur;
      const genScale = gapIsBreak ? Math.min(1.5, bezierPrevSpeed) : bezierPrevSpeed;
      const aggr = cfg.aggressiveness;
      const sAggr = cfg.sliderAggressiveness;
      let pts: Vec2[];
      if (startPos.x === endPos.x && startPos.y === endPos.y) {
        pts = [startPos, endPos];
      } else if (ok1 && ok2) {
        const len1 = (dst(getPosAt(start, startTime - 10, hr), startPos) * aggr * sAggr) / 10;
        const len2 = (dst(getPosAt(end, endTime + 10, hr), endPos) * aggr * sAggr) / 10;
        bezierPt = add(startPos, vecRad(getLongEndAngle(start, hr), len1));
        const pt2 = add(endPos, vecRad(getLongStartAngle(end, hr), len2));
        pts = [startPos, bezierPt, pt2, endPos];
      } else if (ok1) {
        const len1 = (dst(getPosAt(start, startTime - 10, hr), startPos) * aggr * sAggr) / 10;
        const pt1 = add(startPos, vecRad(getLongEndAngle(start, hr), len1));
        bezierPt = add(endPos, vecRad(angleRV(endPos, bezierPt), genScale * aggr));
        pts = [startPos, pt1, bezierPt, endPos];
      } else if (ok2) {
        bezierPt = add(startPos, vecRad(angleRV(startPos, bezierPt), genScale * aggr));
        const len2 = (dst(getPosAt(end, endTime + 10, hr), endPos) * aggr * sAggr) / 10;
        const pt2 = add(endPos, vecRad(getLongStartAngle(end, hr), len2));
        pts = [startPos, bezierPt, pt2, endPos];
      } else {
        let ang = angleRV(startPos, bezierPt);
        if (!Number.isFinite(ang)) ang = 0;
        bezierPt = add(startPos, vecRad(ang, genScale * aggr));
        pts = [startPos, bezierPt, endPos];
      }
      bezierPrevSpeed = (distance + 1) / dur;
      const curve = makeBezier(pts);
      segs.push({ startTime, endTime, curve, startObjIdx: i, endObjIdx: i + 1, evalPos: (t) => curve.pointAt(clamp01((t - startTime) / dur)) });
    } else if (style === 'circular') {
      const cfg = DEFAULTS.circular;
      if (cfg.streamTrigger < 0 || timeDelta < cfg.streamTrigger) {
        circInvert = -circInvert;
      }
      let curve: CurveFn;
      if (startPos.x === endPos.x && startPos.y === endPos.y) {
        curve = makeLinear(startPos, endPos);
      } else {
        const m = mid(startPos, endPos);
        const p = add(m, scl(rotate(sub(m, startPos), (circInvert * Math.PI) / 2), cfg.radiusMultiplier));
        curve = makeCirArc(startPos, p, endPos);
      }
      segs.push({ startTime, endTime, curve, startObjIdx: i, endObjIdx: i + 1, evalPos: (t) => curve.pointAt(clamp01((t - startTime) / dur)) });
    } else if (style === 'axis') {
      const midP: Vec2 =
        Math.abs(endPos.x - startPos.x) < Math.abs(endPos.y - startPos.y)
          ? { x: startPos.x, y: endPos.y }
          : { x: endPos.x, y: startPos.y };
      const curve = makePolyline([startPos, midP, endPos]);
      segs.push({ startTime, endTime, curve, startObjIdx: i, endObjIdx: i + 1, evalPos: (t) => curve.pointAt(outSine(clamp01((t - startTime) / dur))) });
    } else if (style === 'aggressive') {
      const scaledDist = Math.max(0, effectiveBreakDelta);
      const newAngle = ok1 ? getLongEndAngle(start, hr) : aggLastAngle + Math.PI;
      const p1 = add(startPos, vecRad(newAngle, scaledDist));
      if (scaledDist > 1) {
        aggLastAngle = angleRV(p1, endPos);
      }
      const pts: Vec2[] = [startPos, p1];
      if (ok2) {
        pts.push(add(endPos, vecRad(getLongStartAngle(end, hr), scaledDist)));
      }
      pts.push(endPos);
      const curve = makeBezier(pts);
      segs.push({ startTime, endTime, curve, startObjIdx: i, endObjIdx: i + 1, evalPos: (t) => curve.pointAt(clamp01((t - startTime) / dur)) });
    } else if (style === 'momentum') {
      const ms = DEFAULTS.momentum;
      const next = i + 2 < objs.length ? objs[i + 2] : null;
      const hasNext = next !== null && next.kind === 'circle';
      let a2 = 0;
      let fromLong = false;
      for (let k = i + 1; k < objs.length; k++) {
        const o = objs[k];
        if (isLong(o)) {
          a2 = getLongStartAngle(o, hr);
          fromLong = true;
          break;
        }
        if (k === objs.length - 1) {
          a2 = angleRV(momLast, startPos);
          break;
        }
        if (!samePos(o, objs[k + 1], hr, ms.skipStackAngles)) {
          a2 = angleRV(getStartPos(o, hr), getStartPos(objs[k + 1], hr));
          break;
        }
      }
      const sq1 = next ? dstSq(startPos, endPos) : 0;
      const sq2 = next ? dstSq(endPos, getStartPos(next, hr)) : 0;
      let stream = false;
      if (hasNext && !fromLong && ms.streamRestrict) {
        if ((sq1 >= 25 && sq1 <= 10000 && momWasStream) || (sq2 >= 25 && sq2 <= 10000)) {
          stream = true;
        }
      }
      momWasStream = stream;

      const a1 = ok1
        ? getLongEndAngle(start, hr)
        : momFirst
          ? a2 + Math.PI
          : angleRV(startPos, momLast);
      let mult = ms.distanceMultOut;
      const ac = a2 - angleRV(endPos, startPos);
      const area = (ms.restrictArea * Math.PI) / 180;

      if (area > 0 && stream && anorm(ac) < anorm(2 * Math.PI - area)) {
        const a = angleRV(startPos, endPos);
        a2 = anorm(a1 - a) > Math.PI ? a - 0.5 * Math.PI : a + 0.5 * Math.PI;
        mult = ms.streamMult;
      } else if (!fromLong && area > 0 && Math.abs(anorm2(ac)) < area) {
        const a = angleRV(endPos, startPos);
        const offset = (ms.restrictAngle * Math.PI) / 180;
        a2 = (anorm(a2 - a) < offset) !== ms.restrictInvert ? a + offset : a - offset;
        mult = ms.distanceMult;
      } else if (next && !fromLong && sq1 + sq2 > 1e-6) {
        const r = sq1 / (sq1 + sq2);
        const a = angleRV(startPos, endPos);
        a2 = a + r * anorm2(a2 - a);
      }
      if (ms.durationTrigger > 0 && effectiveBreakDelta >= ms.durationTrigger) {
        mult *= ms.durationMult * (effectiveBreakDelta / ms.durationTrigger);
      }
      if (gapIsBreak) {
        mult = Math.min(mult, 1.5);
      }
      const p1 = add(startPos, vecRad(a1, distance * mult));
      const p2 = add(endPos, vecRad(a2, distance * mult));
      let curve: CurveFn;
      if (!samePos(start, end, hr, ms.skipStackAngles)) {
        momLast = p2;
        curve = makeBezier([startPos, p1, p2, endPos]);
      } else {
        curve = makeLinear(startPos, endPos);
      }
      momFirst = false;
      segs.push({ startTime, endTime, curve, startObjIdx: i, endObjIdx: i + 1, evalPos: (t) => curve.pointAt(clamp01((t - startTime) / dur)) });
    } else if (style === 'exgon') {
      const delay = DEFAULTS.exgon.delay;
      if (!exgonRng) {
        exgonRng = new SeededRng((Math.round(endPos.x) + 1000 * Math.round(endPos.y)) * 100 + Math.round(end.time));
      }
      const hops: Array<{ t: number; p: Vec2 }> = [{ t: startTime, p: startPos }];
      let nt = startTime + delay;
      while (nt < endTime - delay) {
        hops.push({
          t: nt,
          p: {
            x: 568 * inOutCubic(exgonRng.next()) - 28,
            y: 426 * inOutCubic(exgonRng.next()) - 21,
          },
        });
        nt += delay;
      }
      segs.push({
        startTime,
        endTime,
        curve: null,
        startObjIdx: i,
        endObjIdx: i + 1,
        evalPos: (t) => {
          if (endTime - t < delay) return endPos;
          let lo = 0;
          let hi = hops.length - 1;
          while (lo < hi) {
            const m = (lo + hi + 1) >> 1;
            if (hops[m].t <= t) lo = m;
            else hi = m - 1;
          }
          return hops[lo].p;
        },
      });
    } else if (style === 'pippi') {
      const cfg = DEFAULTS.pippi;
      const moveStart = Math.max(startTime, endTime - (opts.preempt - 100 * speed));
      const moveDur = Math.max(1, endTime - moveStart);
      const spinnerR = clamp(opts.spinnerRadius ?? cfg.spinnerRadius, 20, 185);
      const modify = (tMs: number, spinner: boolean, pos: Vec2): Vec2 => {
        const rad = (((tMs / 1000) * cfg.rotationSpeed) % 1) * 2 * Math.PI;
        const r = spinner ? spinnerR : opts.circleRadius * clamp01(cfg.radiusMultiplier);
        return add(pos, vecRad(rad, r));
      };
      const startDouble = Boolean(start.doubleClick);
      const endDouble = Boolean(end.doubleClick);
      const pts: Vec2[] = [startDouble ? startPos : modify(startTime, start.kind === 'spinner', startPos)];
      for (let t = SIXTY_TIME; t < moveDur; t += SIXTY_TIME) {
        const f = t / moveDur;
        let basePos = modify(moveStart + t, false, lerp(startPos, endPos, f));
        if (startDouble) basePos = lerp(startPos, basePos, f);
        if (endDouble) basePos = lerp(basePos, endPos, f);
        pts.push(basePos);
      }
      pts.push(endDouble ? endPos : modify(endTime, end.kind === 'spinner', endPos));
      const curve = makePolyline(pts);
      segs.push({
        startTime: moveStart,
        endTime,
        curve,
        startObjIdx: i,
        endObjIdx: i + 1,
        evalPos: (t) => curve.pointAt(outQuad(clamp01((t - moveStart) / moveDur))),
      });
    } else {
      // LINEAR (exact app/dance/movers/linear.go: WaitForPreempt=true, ReactionTime=100, OutQuad)
      const cfg = DEFAULTS.linear;
      const moveStart = cfg.waitForPreempt
        ? Math.max(startTime, endTime - (opts.preempt - cfg.reactionTime * speed))
        : startTime;
      const moveDur = Math.max(1, endTime - moveStart);
      const curve = makeLinear(startPos, endPos);
      segs.push({
        startTime: moveStart,
        endTime,
        curve,
        startObjIdx: i,
        endObjIdx: i + 1,
        evalPos: (t) => curve.pointAt(outQuad(clamp01((t - moveStart) / moveDur))),
      });
    }

    i++;
  }

  return segs;
}

const moverCache = new WeakMap<HitObject[], Map<string, CachedDancePlan>>();

function getCachedPlan(
  objs: HitObject[],
  hr: boolean,
  style: AutoPlayStyle,
  opts: DanceConfigOptions,
): CachedDancePlan {
  let byKey = moverCache.get(objs);
  if (!byKey) {
    byKey = new Map();
    moverCache.set(objs, byKey);
  }
  const sdMode = opts.sliderDanceMode ?? 'off';
  const spMover = opts.spinnerMover ?? 'circle';
  const spRad = Math.round(clamp(opts.spinnerRadius ?? 100, 20, 185));
  const brStyle = opts.breakStyle ?? 'center';
  const brCount = opts.breaks?.length ?? 0;
  const brHash = brCount > 0 ? `${Math.round(opts.breaks![0].start)}:${Math.round(opts.breaks![brCount - 1].end)}` : '0';
  const res2B = opts.resolve2B !== false ? 1 : 0;

  // Fingerprint mutated coordinates so MR/RN/EZ/HR/DA/SC/RV6 immediately invalidate stale dance paths
  let coordHash = 2166136261;
  const stride = Math.max(1, Math.floor(objs.length / 24));
  for (let i = 0; i < objs.length; i += stride) {
    const o = objs[i];
    coordHash ^= Math.round(o.stackedX * 10);
    coordHash = Math.imul(coordHash, 16777619);
    coordHash ^= Math.round(o.stackedY * 10);
    coordHash = Math.imul(coordHash, 16777619);
    if (o.path && o.path.length > 0) {
      const last = o.path[o.path.length - 1];
      coordHash ^= Math.round(last.x * 10) ^ Math.round(last.y * 10);
      coordHash = Math.imul(coordHash, 16777619);
    }
  }
  const key = `${style}:${hr ? 1 : 0}:${objs.length}:${Math.round(opts.preempt)}:${opts.speed.toFixed(2)}:${Math.round(opts.circleRadius)}:${sdMode}:${spMover}:${spRad}:${brStyle}:${brCount}:${brHash}:${res2B}:${coordHash >>> 0}`;
  let cached = byKey.get(key);
  if (!cached) {
    const nodes = preprocessQueue(objs, hr, opts);
    const segs = buildSegments(nodes, hr, style, opts);
    const inputs = buildNaturalInputs(nodes, opts.speed);
    cached = { nodes, segs, inputs };
    if (byKey.size > 10) byKey.clear();
    byKey.set(key, cached);
  }
  return cached;
}

function sampleKeyState(
  inputs: InputAction[],
  timeMs: number,
  activeOrigIndex: number,
): { down: boolean; k1: boolean; k2: boolean; tapIndex: number } {
  if (inputs.length === 0) {
    return { down: false, k1: false, k2: false, tapIndex: activeOrigIndex };
  }
  let lo = 0;
  let hi = inputs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (inputs[m].time <= timeMs) lo = m + 1;
    else hi = m;
  }
  const idx = lo - 1;
  if (idx < 0) {
    return { down: false, k1: false, k2: false, tapIndex: activeOrigIndex };
  }
  const act = inputs[idx];
  const k1 = timeMs < act.releaseLeftAt;
  const k2 = timeMs < act.releaseRightAt;
  const down = k1 || k2;
  return {
    down,
    k1,
    k2,
    tapIndex: down ? act.tapIndex : activeOrigIndex,
  };
}

/**
 * 1:1 port of Wieku/danser-go movers (Spline, Flower, Bezier, Circular, Linear,
 * Axis, Aggressive, Momentum, ExGon, Pippi), spinners (Circle, Heart, Triangle, Square, Cube),
 * SliderDance / RandomSliderDance, Solve2B, DoubleClick, Linear.ChoppyLongObjects,
 * NaturalInputProcessor, and Break-Time cursor choreography.
 */
export function sampleDanserAutoCursor(
  hitObjects: HitObject[],
  timeMs: number,
  hardRock: boolean,
  style: AutoPlayStyle = 'spline',
  opts: DanceConfigOptions = { preempt: 600, speed: 1, circleRadius: 32 },
): { x: number; y: number; down: boolean; k1: boolean; k2: boolean; tapIndex: number } {
  if (hitObjects.length === 0) {
    return { x: PLAYFIELD_CENTER.x, y: PLAYFIELD_CENTER.y, down: false, k1: false, k2: false, tapIndex: 0 };
  }

  const plan = getCachedPlan(hitObjects, hardRock, style, opts);
  const nodes = plan.nodes;
  if (nodes.length === 0) {
    return { x: PLAYFIELD_CENTER.x, y: PLAYFIELD_CENTER.y, down: false, k1: false, k2: false, tapIndex: 0 };
  }

  let lo = 0;
  let hi = nodes.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (nodes[m].endTime < timeMs) lo = m + 1;
    else hi = m;
  }

  if (lo >= nodes.length) {
    const lastNode = nodes[nodes.length - 1];
    const last = getEndPos(lastNode, hardRock);
    const ks = sampleKeyState(plan.inputs, timeMs, lastNode.origIndex);
    return { x: last.x, y: last.y, down: ks.down, k1: ks.k1, k2: ks.k2, tapIndex: ks.tapIndex };
  }

  const cur = nodes[lo];

  // Active long object (slider or spinner)
  if (timeMs >= cur.time && timeMs <= cur.endTime && isLong(cur)) {
    let pos: Vec2;
    if (style === 'linear' && opts.linearChoppyLongObjects) {
      // Exact LinearMover.GetObjectsPosition ChoppyLongObjects (60Hz step lerp)
      const td = (timeMs - cur.time) % SIXTY_TIME;
      const t1 = timeMs - (td < 0 ? td + SIXTY_TIME : td);
      const t2 = Math.min(cur.endTime, t1 + SIXTY_TIME);
      pos = lerp(getPosAt(cur, t1, hardRock), getPosAt(cur, t2, hardRock), clamp01((timeMs - t1) / SIXTY_TIME));
    } else if (cur.kind === 'spinner' && style === 'pippi') {
      const spPos = getPosAt(cur, timeMs, hardRock);
      const rad = (((timeMs / 1000) * DEFAULTS.pippi.rotationSpeed) % 1) * 2 * Math.PI;
      const sr = clamp(opts.spinnerRadius ?? DEFAULTS.pippi.spinnerRadius, 20, 185);
      // When custom spinner shapes are chosen with pippi, stay centered on spinner mover shape or apply circle orbit
      pos = (opts.spinnerMover ?? 'circle') === 'circle'
        ? add(PLAYFIELD_CENTER, vecRad(rad, sr))
        : spPos;
    } else if (cur.kind === 'slider' && style === 'pippi') {
      const bPos = getPosAt(cur, timeMs, hardRock);
      const rad = (((timeMs / 1000) * DEFAULTS.pippi.rotationSpeed) % 1) * 2 * Math.PI;
      pos = add(bPos, vecRad(rad, opts.circleRadius * DEFAULTS.pippi.radiusMultiplier));
    } else {
      pos = getPosAt(cur, timeMs, hardRock);
    }

    const ks = sampleKeyState(plan.inputs, timeMs, cur.origIndex);
    return {
      x: pos.x,
      y: pos.y,
      down: true,
      k1: ks.down ? ks.k1 : cur.origIndex % 2 === 0,
      k2: ks.down ? ks.k2 : cur.origIndex % 2 === 1,
      tapIndex: cur.origIndex,
    };
  }

  // Lead-in before first object (preempt glide from center -> first object entry point)
  if (lo === 0) {
    const target = getStartPos(cur, hardRock);
    const speed = Math.max(0.25, opts.speed || 1);
    const startLead = cur.time - Math.max(250, opts.preempt - 80 * speed);
    let pos: Vec2;
    if (timeMs <= startLead) {
      pos = PLAYFIELD_CENTER;
    } else {
      const t = clamp01((timeMs - startLead) / Math.max(1, cur.time - startLead));
      if (isLong(cur)) {
        const ctrl = add(target, vecRad(getLongStartAngle(cur, hardRock), Math.min(110, dst(PLAYFIELD_CENTER, target) * 0.45)));
        pos = makeBezier([PLAYFIELD_CENTER, mid(PLAYFIELD_CENTER, target), ctrl, target]).pointAt(outQuad(t));
      } else {
        pos = lerp(PLAYFIELD_CENTER, target, outQuad(t));
      }
    }
    const ks = sampleKeyState(plan.inputs, timeMs, cur.origIndex);
    const flash = Math.abs(timeMs - cur.time) < 40;
    return {
      x: pos.x,
      y: pos.y,
      down: ks.down || flash,
      k1: ks.down ? ks.k1 : flash,
      k2: ks.down ? ks.k2 : false,
      tapIndex: cur.origIndex,
    };
  }

  // Binary search precomputed mover segment
  const segs = plan.segs;
  let slo = 0;
  let shi = segs.length - 1;
  while (slo < shi) {
    const m = (slo + shi) >> 1;
    if (segs[m].endObjIdx < lo) slo = m + 1;
    else shi = m;
  }

  const seg = segs[slo];
  let pos: Vec2;
  if (seg && timeMs >= seg.startTime && timeMs <= seg.endTime) {
    pos = seg.evalPos(timeMs);
  } else if (seg && timeMs < seg.startTime) {
    // Waiting at previous object (e.g. Linear WaitForPreempt / Pippi)
    const prevNode = nodes[lo - 1];
    pos = getEndPos(prevNode, hardRock);
    if (style === 'pippi' && !prevNode.doubleClick) {
      const rad = (((timeMs / 1000) * DEFAULTS.pippi.rotationSpeed) % 1) * 2 * Math.PI;
      pos = add(pos, vecRad(rad, opts.circleRadius * DEFAULTS.pippi.radiusMultiplier));
    }
  } else {
    pos = getStartPos(cur, hardRock);
  }

  const ks = sampleKeyState(plan.inputs, timeMs, cur.origIndex);
  return {
    x: pos.x,
    y: pos.y,
    down: ks.down,
    k1: ks.k1,
    k2: ks.k2,
    tapIndex: ks.tapIndex,
  };
}
