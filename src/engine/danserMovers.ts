import { getSliderBallPosition } from './curveMath';
import type { AutoPlayStyle, HitObject } from '../types/osu';

interface Vec2 {
  x: number;
  y: number;
}

const OSU_WIDTH = 512;
const OSU_HEIGHT = 384;
const SIXTY_TIME = 1000 / 60;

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

// ---- Exact danser-go curves (BezierNA, CirArc, SolveBSpline, SplineW, MultiCurve) ----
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
  if (n <= 0) return points[0] ?? { x: 256, y: 192 };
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
      if (points.length === 0) return { x: 256, y: 192 };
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
      if (curves.length === 0) return { x: 256, y: 192 };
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

// ---- Exact danser-go object geometry helpers ----
function getStartPos(obj: HitObject, hr: boolean): Vec2 {
  if (obj.type === 'spinner') return { x: 256, y: 192 };
  return { x: obj.stackedX, y: hr ? OSU_HEIGHT - obj.stackedY : obj.stackedY };
}

function getEndPos(obj: HitObject, hr: boolean): Vec2 {
  if (obj.type === 'slider') return getSliderBallPosition(obj, obj.endTime, hr);
  if (obj.type === 'spinner') return { x: 256, y: 192 };
  return getStartPos(obj, hr);
}

function getPosAt(obj: HitObject, timeMs: number, hr: boolean): Vec2 {
  if (obj.type === 'slider') return getSliderBallPosition(obj, timeMs, hr);
  if (obj.type === 'spinner') return { x: 256, y: 192 };
  return getStartPos(obj, hr);
}

function isLong(obj: HitObject): boolean {
  return obj.type === 'slider';
}

function getSliderStartAngle(obj: HitObject, hr: boolean): number {
  const start = getStartPos(obj, hr);
  const dt = Math.min(10, Math.max(1, (obj.endTime - obj.time) * 0.5));
  const after = getSliderBallPosition(obj, obj.time + dt, hr);
  return angleRV(start, after);
}

function getSliderEndAngle(obj: HitObject, hr: boolean): number {
  const end = getEndPos(obj, hr);
  const dt = Math.min(10, Math.max(1, (obj.endTime - obj.time) * 0.5));
  const before = getSliderBallPosition(obj, obj.endTime - dt, hr);
  return angleRV(end, before);
}

function samePos(a: HitObject, b: HitObject, hr: boolean, skipStack: boolean): boolean {
  const pa = getStartPos(a, hr);
  const pb = getStartPos(b, hr);
  if (pa.x === pb.x && pa.y === pb.y) return true;
  if (skipStack && a.x === b.x && a.y === b.y) return true;
  return false;
}

// Deterministic seeded LCG matching ExGon's seeded pseudo-random jumps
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

export interface MoverSegment {
  startTime: number;
  endTime: number;
  curve: CurveFn | null;
  evalPos: (timeMs: number) => Vec2;
  /** Objects skipped inside this segment (e.g. SplineMover multi-circle spans) */
  startObjIdx: number;
  endObjIdx: number;
}

export interface DanceConfigOptions {
  preempt: number;
  speed: number;
  circleRadius: number;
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

function buildSegments(
  objs: HitObject[],
  hr: boolean,
  style: AutoPlayStyle,
  opts: DanceConfigOptions,
): MoverSegment[] {
  const segs: MoverSegment[] = [];
  if (objs.length < 2) return segs;

  // Persistent state across segments (exact danser-go mover struct fields)
  let flowerLastAngle = 0;
  let flowerInvert = 1;
  let flowerLastPt: Vec2 = { x: 0, y: 0 };

  let bezierPt: Vec2 = { x: 256, y: 192 };
  let bezierPrevSpeed = -1;

  let circInvert = -1;

  let aggLastAngle = 0;

  let momFirst = true;
  let momLast: Vec2 = { x: 0, y: 0 };
  let momWasStream = false;

  let exgonRng: SeededRng | null = null;

  let i = 0;
  while (i < objs.length - 1) {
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
            ? add(cEnd, vecRad(getSliderEndAngle(o, hr), dst(cEnd, nStart) * 0.7))
            : lerp(cEnd, nStart, 0.333);
          points.push(cEnd, wPoint);
          const st = Math.max(o.time, o.endTime);
          timing.push(st);
          startTime = st;
          continue;
        }
        if (isLong(o) || j === objs.length - 1) {
          const pEnd = getEndPos(objs[j - 1], hr);
          const cStart = getStartPos(o, hr);
          const wPoint = isLong(o)
            ? add(cStart, vecRad(getSliderStartAngle(o, hr), dst(cStart, pEnd) * 0.7))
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
          const sclLen = timeDiff[k] / 2;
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

    if (style === 'flower') {
      const cfg = DEFAULTS.flower;
      let scaledDistance = distance * cfg.distanceMult;
      let newAngle = (cfg.angleOffset * Math.PI) / 180;
      if (start.time > 0 && cfg.longJump >= 0 && timeDelta > cfg.longJump) {
        scaledDistance = timeDelta * cfg.longJumpMult;
      }
      let pts: Vec2[];
      if (startPos.x === endPos.x && startPos.y === endPos.y) {
        if (cfg.longJumpOnEqualPos) {
          scaledDistance = timeDelta * cfg.longJumpMult;
          flowerLastAngle += Math.PI;
          const pt1 = add(startPos, vecRad(ok1 ? getSliderEndAngle(start, hr) : flowerLastAngle, scaledDistance));
          if (!ok2) {
            const ang = flowerLastAngle - newAngle * flowerInvert;
            const pt2 = add(endPos, vecRad(ang, scaledDistance));
            flowerLastAngle = ang;
            pts = [startPos, pt1, pt2, endPos];
          } else {
            pts = [startPos, pt1, add(endPos, vecRad(getSliderStartAngle(end, hr), scaledDistance)), endPos];
          }
        } else {
          pts = [startPos, endPos];
        }
      } else if (ok1 && ok2) {
        flowerInvert = -flowerInvert;
        pts = [
          startPos,
          add(startPos, vecRad(getSliderEndAngle(start, hr), scaledDistance)),
          add(endPos, vecRad(getSliderStartAngle(end, hr), scaledDistance)),
          endPos,
        ];
      } else if (ok1) {
        flowerInvert = -flowerInvert;
        flowerLastAngle = angleRV(startPos, endPos) - newAngle * flowerInvert;
        pts = [
          startPos,
          add(startPos, vecRad(getSliderEndAngle(start, hr), scaledDistance)),
          add(endPos, vecRad(flowerLastAngle, scaledDistance)),
          endPos,
        ];
      } else if (ok2) {
        flowerLastAngle += Math.PI;
        pts = [
          startPos,
          add(startPos, vecRad(flowerLastAngle, scaledDistance)),
          add(endPos, vecRad(getSliderStartAngle(end, hr), scaledDistance)),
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
      const genScale = bezierPrevSpeed;
      const aggr = cfg.aggressiveness;
      const sAggr = cfg.sliderAggressiveness;
      let pts: Vec2[];
      if (startPos.x === endPos.x && startPos.y === endPos.y) {
        pts = [startPos, endPos];
      } else if (ok1 && ok2) {
        const len1 = (dst(getPosAt(start, startTime - 10, hr), startPos) * aggr * sAggr) / 10;
        const len2 = (dst(getPosAt(end, endTime + 10, hr), endPos) * aggr * sAggr) / 10;
        bezierPt = add(startPos, vecRad(getSliderEndAngle(start, hr), len1));
        const pt2 = add(endPos, vecRad(getSliderStartAngle(end, hr), len2));
        pts = [startPos, bezierPt, pt2, endPos];
      } else if (ok1) {
        const len1 = (dst(getPosAt(start, startTime - 10, hr), startPos) * aggr * sAggr) / 10;
        const pt1 = add(startPos, vecRad(getSliderEndAngle(start, hr), len1));
        bezierPt = add(endPos, vecRad(angleRV(endPos, bezierPt), genScale * aggr));
        pts = [startPos, pt1, bezierPt, endPos];
      } else if (ok2) {
        bezierPt = add(startPos, vecRad(angleRV(startPos, bezierPt), genScale * aggr));
        const len2 = (dst(getPosAt(end, endTime + 10, hr), endPos) * aggr * sAggr) / 10;
        const pt2 = add(endPos, vecRad(getSliderStartAngle(end, hr), len2));
        pts = [startPos, bezierPt, pt2, endPos];
      } else {
        let ang = angleRV(startPos, bezierPt);
        if (!Number.isFinite(ang)) ang = 0;
        bezierPt = add(startPos, vecRad(ang, bezierPrevSpeed * aggr));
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
      const scaledDist = Math.max(0, timeDelta);
      const newAngle = ok1 ? getSliderEndAngle(start, hr) : aggLastAngle + Math.PI;
      const p1 = add(startPos, vecRad(newAngle, scaledDist));
      if (scaledDist > 1) {
        aggLastAngle = angleRV(p1, endPos);
      }
      const pts: Vec2[] = [startPos, p1];
      if (ok2) {
        pts.push(add(endPos, vecRad(getSliderStartAngle(end, hr), scaledDist)));
      }
      pts.push(endPos);
      const curve = makeBezier(pts);
      segs.push({ startTime, endTime, curve, startObjIdx: i, endObjIdx: i + 1, evalPos: (t) => curve.pointAt(clamp01((t - startTime) / dur)) });
    } else if (style === 'momentum') {
      const ms = DEFAULTS.momentum;
      const next = i + 2 < objs.length ? objs[i + 2] : null;
      const hasNext = next !== null && next.type === 'circle';
      let a2 = 0;
      let fromLong = false;
      for (let k = i + 1; k < objs.length; k++) {
        const o = objs[k];
        if (isLong(o)) {
          a2 = getSliderStartAngle(o, hr);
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
        ? getSliderEndAngle(start, hr)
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
      if (ms.durationTrigger > 0 && timeDelta >= ms.durationTrigger) {
        mult *= ms.durationMult * (timeDelta / ms.durationTrigger);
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
        exgonRng = new SeededRng((Math.round(end.x) + 1000 * Math.round(end.y)) * 100 + Math.round(end.time));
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
      const moveStart = Math.max(startTime, endTime - (opts.preempt - 100 * opts.speed));
      const moveDur = Math.max(1, endTime - moveStart);
      const modify = (tMs: number, spinner: boolean, pos: Vec2): Vec2 => {
        const rad = (((tMs / 1000) * cfg.rotationSpeed) % 1) * 2 * Math.PI;
        const r = spinner ? cfg.spinnerRadius : opts.circleRadius * clamp01(cfg.radiusMultiplier);
        return add(pos, vecRad(rad, r));
      };
      const pts: Vec2[] = [modify(startTime, start.type === 'spinner', startPos)];
      for (let t = SIXTY_TIME; t < moveDur; t += SIXTY_TIME) {
        const f = t / moveDur;
        pts.push(modify(moveStart + t, false, lerp(startPos, endPos, f)));
      }
      pts.push(modify(endTime, end.type === 'spinner', endPos));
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
        ? Math.max(startTime, endTime - (opts.preempt - cfg.reactionTime * opts.speed))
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

const moverCache = new WeakMap<HitObject[], Map<string, MoverSegment[]>>();

function getCachedSegments(
  objs: HitObject[],
  hr: boolean,
  style: AutoPlayStyle,
  opts: DanceConfigOptions,
): MoverSegment[] {
  let byKey = moverCache.get(objs);
  if (!byKey) {
    byKey = new Map();
    moverCache.set(objs, byKey);
  }
  const key = `${style}:${hr ? 1 : 0}:${objs.length}:${Math.round(opts.preempt)}:${opts.speed.toFixed(2)}:${Math.round(opts.circleRadius)}`;
  let cached = byKey.get(key);
  if (!cached) {
    cached = buildSegments(objs, hr, style, opts);
    if (byKey.size > 8) byKey.clear();
    byKey.set(key, cached);
  }
  return cached;
}

/**
 * 1:1 port of Wieku/danser-go movers (Spline, Flower, Bezier, Circular, Linear,
 * Axis, Aggressive, Momentum, ExGon, Pippi) with WeakMap segment caching for low-CPU rendering.
 */
export function sampleDanserAutoCursor(
  hitObjects: HitObject[],
  timeMs: number,
  hardRock: boolean,
  style: AutoPlayStyle = 'spline',
  opts: DanceConfigOptions = { preempt: 600, speed: 1, circleRadius: 32 },
): { x: number; y: number; down: boolean; k1: boolean; k2: boolean; tapIndex: number } {
  if (hitObjects.length === 0) {
    return { x: 256, y: 192, down: false, k1: false, k2: false, tapIndex: 0 };
  }

  let lo = 0;
  let hi = hitObjects.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (hitObjects[m].endTime < timeMs) lo = m + 1;
    else hi = m;
  }

  if (lo >= hitObjects.length) {
    const last = getEndPos(hitObjects[hitObjects.length - 1], hardRock);
    return { x: last.x, y: last.y, down: false, k1: false, k2: false, tapIndex: hitObjects.length };
  }

  const cur = hitObjects[lo];
  // Active long object (slider / spinner)
  if (timeMs >= cur.time && timeMs <= cur.endTime) {
    if (cur.type === 'spinner') {
      // Exact danser-go default circle spinner mover (radius = 100)
      const rad = (timeMs - cur.time) * 0.042;
      const r = 100;
      return {
        x: 256 + Math.cos(rad) * r,
        y: 192 + Math.sin(rad) * r,
        down: true,
        k1: lo % 2 === 0,
        k2: lo % 2 === 1,
        tapIndex: lo,
      };
    }
    if (cur.type === 'slider') {
      let pos = getSliderBallPosition(cur, timeMs, hardRock);
      if (style === 'pippi') {
        const rad = (((timeMs / 1000) * DEFAULTS.pippi.rotationSpeed) % 1) * 2 * Math.PI;
        pos = add(pos, vecRad(rad, opts.circleRadius * DEFAULTS.pippi.radiusMultiplier));
      }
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

  // Lead-in before first object
  if (lo === 0) {
    const target = cur.type === 'spinner' ? { x: 356, y: 192 } : getStartPos(cur, hardRock);
    const startLead = Math.max(0, cur.time - Math.max(250, opts.preempt));
    const t = clamp01((timeMs - startLead) / Math.max(1, cur.time - startLead));
    const pos = lerp({ x: 256, y: 192 }, target, outQuad(t));
    const flash = Math.abs(timeMs - cur.time) < 50;
    return { x: pos.x, y: pos.y, down: flash, k1: flash, k2: false, tapIndex: 0 };
  }

  // Binary search precomputed mover segment
  const segs = getCachedSegments(hitObjects, hardRock, style, opts);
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
    pos = getEndPos(hitObjects[lo - 1], hardRock);
    if (style === 'pippi') {
      const rad = (((timeMs / 1000) * DEFAULTS.pippi.rotationSpeed) % 1) * 2 * Math.PI;
      pos = add(pos, vecRad(rad, opts.circleRadius * DEFAULTS.pippi.radiusMultiplier));
    }
  } else {
    pos = getStartPos(cur, hardRock);
  }

  const prev = hitObjects[lo - 1];
  const gap = Math.max(1, cur.time - prev.endTime);
  const pressWindow = Math.min(75, gap * 0.45);
  const pressingPrev = timeMs - prev.endTime < pressWindow;
  const pressingCur = cur.time - timeMs < 18;
  const down = pressingPrev || pressingCur;
  const tapIdx = pressingPrev ? lo - 1 : lo;

  return {
    x: pos.x,
    y: pos.y,
    down,
    k1: down && tapIdx % 2 === 0,
    k2: down && tapIdx % 2 === 1,
    tapIndex: lo,
  };
}
