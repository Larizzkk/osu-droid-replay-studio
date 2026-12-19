import type { CurveType, HitObject, Vec2 } from '../types/osu';

const BEZIER_TOLERANCE = 0.25;

function dist(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function isFlatEnough(points: Vec2[], toleranceSq: number): boolean {
  for (let i = 1; i < points.length - 1; i++) {
    const x = points[i - 1].x - 2 * points[i].x + points[i + 1].x;
    const y = points[i - 1].y - 2 * points[i].y + points[i + 1].y;
    if (x * x + y * y > toleranceSq * 4) return false;
  }
  return true;
}

function subdivideBezier(
  controlPoints: Vec2[],
  left: Vec2[],
  right: Vec2[],
  midScratch: Vec2[],
): void {
  const count = controlPoints.length;
  for (let i = 0; i < count; i++) {
    midScratch[i] = { x: controlPoints[i].x, y: controlPoints[i].y };
  }
  for (let i = 0; i < count; i++) {
    left[i] = { x: midScratch[0].x, y: midScratch[0].y };
    right[count - i - 1] = { x: midScratch[count - i - 1].x, y: midScratch[count - i - 1].y };
    for (let j = 0; j < count - i - 1; j++) {
      midScratch[j] = {
        x: (midScratch[j].x + midScratch[j + 1].x) * 0.5,
        y: (midScratch[j].y + midScratch[j + 1].y) * 0.5,
      };
    }
  }
}

function approximateBezierSegment(points: Vec2[]): Vec2[] {
  if (points.length <= 2) return [...points];
  const output: Vec2[] = [];
  const stack: Vec2[][] = [points.map((p) => ({ x: p.x, y: p.y }))];
  const n = points.length;
  const toleranceSq = BEZIER_TOLERANCE * BEZIER_TOLERANCE;
  const left = new Array<Vec2>(n);
  const right = new Array<Vec2>(n);
  const midScratch = new Array<Vec2>(n);

  let iterations = 0;
  while (stack.length > 0 && iterations < 512) {
    iterations++;
    const parent = stack.pop()!;
    if (isFlatEnough(parent, toleranceSq)) {
      if (output.length === 0) output.push(parent[0]);
      for (let i = 1; i < parent.length; i++) {
        output.push(parent[i]);
      }
      continue;
    }
    subdivideBezier(parent, left, right, midScratch);
    const rightCopy = right.map((p) => ({ x: p.x, y: p.y }));
    const leftCopy = left.map((p) => ({ x: p.x, y: p.y }));
    stack.push(rightCopy);
    stack.push(leftCopy);
  }
  if (output.length === 0) return [...points];
  return output;
}

function approximateBezier(controlPoints: Vec2[]): Vec2[] {
  const result: Vec2[] = [];
  let start = 0;
  for (let i = 0; i < controlPoints.length; i++) {
    const isRedAnchor =
      i > start &&
      i < controlPoints.length - 1 &&
      controlPoints[i].x === controlPoints[i + 1].x &&
      controlPoints[i].y === controlPoints[i + 1].y;
    if (isRedAnchor || i === controlPoints.length - 1) {
      const segment = controlPoints.slice(start, i + 1);
      const sub = approximateBezierSegment(segment);
      if (result.length > 0 && sub.length > 0) result.pop();
      for (const pt of sub) result.push(pt);
      start = i + 1;
    }
  }
  return result.length >= 2 ? result : controlPoints;
}

function approximatePerfectCircle(a: Vec2, b: Vec2, c: Vec2, pixelLength: number): Vec2[] {
  const aSq = (b.x - c.x) ** 2 + (b.y - c.y) ** 2;
  const bSq = (a.x - c.x) ** 2 + (a.y - c.y) ** 2;
  const cSq = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

  if (Math.abs(aSq) < 1e-4 || Math.abs(bSq) < 1e-4 || Math.abs(cSq) < 1e-4) {
    return [a, b, c];
  }

  const s = aSq * (bSq + cSq - aSq);
  const t = bSq * (aSq + cSq - bSq);
  const u = cSq * (aSq + bSq - cSq);
  const sum = s + t + u;

  if (Math.abs(sum) < 1e-4) {
    return approximateBezier([a, b, c]);
  }

  const center: Vec2 = {
    x: (s * a.x + t * b.x + u * c.x) / sum,
    y: (s * a.y + t * b.y + u * c.y) / sum,
  };
  const dA = { x: a.x - center.x, y: a.y - center.y };
  const dC = { x: c.x - center.x, y: c.y - center.y };
  const r = Math.hypot(dA.x, dA.y);

  if (!Number.isFinite(r) || r > 4000 || r < 2) {
    return approximateBezier([a, b, c]);
  }

  const startAngle = Math.atan2(dA.y, dA.x);
  let endAngle = Math.atan2(dC.y, dC.x);
  const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const dir = cross >= 0 ? 1 : -1;

  while (endAngle < startAngle) endAngle += Math.PI * 2;
  let delta = endAngle - startAngle;
  if (dir < 0) delta -= Math.PI * 2;

  // Match osu! exact behavior: keep curving along the circle to exact pixelLength
  if (pixelLength > 0) {
    const maxDelta = pixelLength / r;
    if (Math.abs(delta) > 1e-4) {
      delta = dir * Math.min(Math.PI * 2 * 10, maxDelta);
    }
  }

  const arcLen = Math.abs(delta) * r;
  const amount = Math.max(8, Math.min(256, Math.ceil(arcLen / 4)));
  const out: Vec2[] = new Array(amount + 1);
  for (let i = 0; i <= amount; i++) {
    const fract = i / amount;
    const angle = startAngle + delta * fract;
    out[i] = {
      x: center.x + Math.cos(angle) * r,
      y: center.y + Math.sin(angle) * r,
    };
  }
  return out;
}

function catmullFindPoint(p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2, t: number): Vec2 {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x:
      0.5 *
      (2 * p2.x +
        (-p1.x + p3.x) * t +
        (2 * p1.x - 5 * p2.x + 4 * p3.x - p4.x) * t2 +
        (-p1.x + 3 * p2.x - 3 * p3.x + p4.x) * t3),
    y:
      0.5 *
      (2 * p2.y +
        (-p1.y + p3.y) * t +
        (2 * p1.y - 5 * p2.y + 4 * p3.y - p4.y) * t2 +
        (-p1.y + 3 * p2.y - 3 * p3.y + p4.y) * t3),
  };
}

function approximateCatmull(controlPoints: Vec2[]): Vec2[] {
  const result: Vec2[] = [];
  const detail = 24;
  for (let j = 0; j < controlPoints.length - 1; j++) {
    const p1 = j > 0 ? controlPoints[j - 1] : controlPoints[j];
    const p2 = controlPoints[j];
    const p3 = controlPoints[j + 1];
    const p4 = j < controlPoints.length - 2 ? controlPoints[j + 2] : p3;
    for (let c = 0; c < detail; c++) {
      result.push(catmullFindPoint(p1, p2, p3, p4, c / detail));
    }
  }
  if (controlPoints.length > 0) result.push(controlPoints[controlPoints.length - 1]);
  return result;
}

export function buildSliderPath(
  curveType: CurveType,
  controlPoints: Vec2[],
  pixelLength: number,
): { path: Vec2[]; lengths: number[]; totalLength: number } {
  let rawPath: Vec2[];
  if (controlPoints.length <= 1) {
    rawPath = controlPoints.length === 1 ? [controlPoints[0], controlPoints[0]] : [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  } else if (curveType === 'L') {
    rawPath = controlPoints;
  } else if (curveType === 'P' && controlPoints.length === 3) {
    rawPath = approximatePerfectCircle(controlPoints[0], controlPoints[1], controlPoints[2], pixelLength);
  } else if (curveType === 'C') {
    rawPath = approximateCatmull(controlPoints);
  } else {
    rawPath = approximateBezier(controlPoints);
  }

  // Deduplicate ultra-close consecutive points & clamp to exact pixelLength
  const path: Vec2[] = [rawPath[0]];
  const lengths: number[] = [0];
  let total = 0;

  for (let i = 1; i < rawPath.length; i++) {
    const prev = path[path.length - 1];
    const cur = rawPath[i];
    const seg = dist(prev, cur);
    if (seg < 0.05) continue;

    if (pixelLength > 0 && total + seg >= pixelLength) {
      const remain = pixelLength - total;
      const ratio = remain / seg;
      path.push({
        x: prev.x + (cur.x - prev.x) * ratio,
        y: prev.y + (cur.y - prev.y) * ratio,
      });
      total = pixelLength;
      lengths.push(total);
      break;
    }

    total += seg;
    path.push(cur);
    lengths.push(total);
  }

  // Extend slightly along final tangent if control points were shorter than pixelLength
  if (pixelLength > 0 && total < pixelLength && path.length >= 2) {
    const last = path[path.length - 1];
    const prev = path[path.length - 2];
    const seg = dist(prev, last);
    if (seg > 0.01) {
      const extra = pixelLength - total;
      path.push({
        x: last.x + ((last.x - prev.x) / seg) * extra,
        y: last.y + ((last.y - prev.y) / seg) * extra,
      });
      total = pixelLength;
      lengths.push(total);
    }
  }

  if (path.length < 2) {
    path.push({ x: path[0].x, y: path[0].y });
    lengths.push(total);
  }

  return { path, lengths, totalLength: total };
}

/**
 * Binary-search lookup along precomputed slider path (progress in 0..1)
 */
export function sampleSliderPath(
  path: Vec2[],
  lengths: number[],
  totalLength: number,
  progress: number,
): Vec2 {
  if (path.length === 0) return { x: 0, y: 0 };
  if (path.length === 1 || totalLength <= 0.001) return path[0];
  const clamped = Math.max(0, Math.min(1, progress));
  const target = clamped * totalLength;

  let lo = 0;
  let hi = lengths.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (lengths[mid] <= target) lo = mid;
    else hi = mid;
  }

  const d0 = lengths[lo];
  const d1 = lengths[hi];
  const span = d1 - d0;
  if (span <= 1e-6) return path[lo];
  const t = (target - d0) / span;
  return {
    x: path[lo].x + (path[hi].x - path[lo].x) * t,
    y: path[lo].y + (path[hi].y - path[lo].y) * t,
  };
}

export function getSliderBallPosition(obj: HitObject, timeMs: number, hardRock = false): Vec2 {
  if (!obj.path || !obj.pathLengths || !obj.totalPathLength) {
    return {
      x: obj.stackedX,
      y: hardRock ? 384 - obj.stackedY : obj.stackedY,
    };
  }
  const slides = Math.max(1, obj.slides ?? 1);
  const slideDuration = obj.slideDuration || (obj.endTime - obj.time) / slides;
  if (slideDuration <= 0) {
    return {
      x: obj.stackedX,
      y: hardRock ? 384 - obj.stackedY : obj.stackedY,
    };
  }
  const elapsed = Math.max(0, Math.min(obj.endTime - obj.time, timeMs - obj.time));
  const rawSpan = elapsed / slideDuration;
  const spanIndex = Math.min(slides - 1, Math.floor(rawSpan));
  let progress = rawSpan - spanIndex;
  if (spanIndex % 2 === 1) progress = 1 - progress;
  const p = sampleSliderPath(obj.path, obj.pathLengths, obj.totalPathLength, progress);
  const ox = obj.stackedX - obj.x;
  const oy = obj.stackedY - obj.y;
  const x = p.x + ox;
  const y = p.y + oy;
  return { x, y: hardRock ? 384 - y : y };
}
