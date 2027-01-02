export interface LeaderboardInputRow {
  key: string;
  name: string;
  score: number;
  combo: number;
  avatarUrl?: string;
  isSelf: boolean;
  isOwnScore?: boolean;
  scoreLabel?: string;
}

export interface AnimatedLeaderboardRow {
  key: string;
  rank: number;
  name: string;
  score: number;
  scoreLabel: string;
  combo: number;
  avatarUrl?: string;
  isSelf: boolean;
  isOwnScore: boolean;
  y: number;
  alpha: number;
  /** Positive = climbed up ranks, Negative = dropped down ranks */
  rankDelta: number;
  /** 1..0 decay when climbing up */
  climbFlash: number;
  /** 1..0 decay when dropping down */
  dropFlash: number;
  /** 1..0 decay for rank delta badge visibility */
  deltaAlpha: number;
  /** Subtle scale bump on rank change */
  scale: number;
}

interface InternalRowState {
  y: number;
  alpha: number;
  prevRank: number;
  rankDelta: number;
  deltaStartMs: number;
  climbStartMs: number;
  dropStartMs: number;
}

const avatarCache = new Map<string, HTMLImageElement | 'loading' | 'failed'>();

function isSafeAvatarUrl(url: string | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  // Allow same-origin proxy paths (/api/...) and strict https:// URLs only
  if (trimmed.startsWith('/api/osudroid/avatar/') || trimmed.startsWith('/api/odrx/avatar/')) {
    return /^\/api\/(osudroid|odrx)\/avatar\/\d{1,12}$/.test(trimmed);
  }
  return false;
}

export function getLeaderboardAvatarImg(
  url: string | undefined,
  onReady?: () => void,
): HTMLImageElement | null {
  if (!isSafeAvatarUrl(url) || typeof Image === 'undefined') return null;
  const existing = avatarCache.get(url);
  if (existing === 'loading' || existing === 'failed') return null;
  if (existing) {
    return existing.complete && existing.naturalWidth > 0 && existing.naturalHeight > 0
      ? existing
      : null;
  }
  // Keep cache bounded
  if (avatarCache.size > 160) {
    const firstKey = avatarCache.keys().next().value;
    if (firstKey) avatarCache.delete(firstKey);
  }
  avatarCache.set(url, 'loading');
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  img.onload = () => {
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      avatarCache.set(url, img);
      onReady?.();
    } else {
      avatarCache.set(url, 'failed');
    }
  };
  img.onerror = () => {
    avatarCache.set(url, 'failed');
  };
  img.src = url;
  return null;
}

export function drawLeaderboardAvatar(
  ctx: CanvasRenderingContext2D,
  avatarUrl: string | undefined,
  fallbackImg: HTMLImageElement | null | undefined,
  playerName: string,
  x: number,
  y: number,
  size: number,
  radius: number,
  accentColor: string,
  traceRoundedRect: (
    c: CanvasRenderingContext2D,
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    rr: number,
  ) => void,
  onReady?: () => void,
): void {
  if (!Number.isFinite(size) || size <= 2) return;
  const loaded =
    getLeaderboardAvatarImg(avatarUrl, onReady) ??
    (fallbackImg &&
    fallbackImg.complete &&
    fallbackImg.naturalWidth > 0 &&
    fallbackImg.naturalHeight > 0
      ? fallbackImg
      : null);

  ctx.save();
  traceRoundedRect(ctx, x, y, size, size, Math.max(0, Math.min(size * 0.5, radius)));
  ctx.clip();
  if (loaded) {
    ctx.drawImage(loaded, x, y, size, size);
  } else {
    // Clean initial badge while loading or if missing
    ctx.fillStyle = 'rgba(26, 20, 28, 0.92)';
    ctx.fillRect(x, y, size, size);
    ctx.fillStyle = accentColor;
    const ch = (playerName?.trim()?.[0] || 'P').toUpperCase();
    ctx.font = `700 ${Math.max(8, Math.round(size * 0.52))}px "Inter", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ch, x + size * 0.5, y + size * 0.53);
  }
  ctx.restore();
}

export function drawRankDeltaBadge(
  _ctx: CanvasRenderingContext2D,
  _delta: number,
  _alpha: number,
  _x: number,
  _y: number,
  _fontPx: number,
  _align: 'left' | 'right' | 'center' = 'right',
): void {
  // Rank delta triangle badges intentionally disabled.
}

export class AnimatedLeaderboardTracker {
  private states = new Map<string, InternalRowState>();
  private ctxKey = '';

  public update(
    contextKey: string,
    opponents: Array<{
      scoreId: string;
      name: string;
      score: number;
      combo: number;
      avatarUrl?: string;
      scoreLabel?: string;
    }>,
    self: {
      name: string;
      score: number;
      combo: number;
      avatarUrl?: string;
    },
    visibleCount: number,
    rowStep: number,
    timeMs: number,
    frameDt: number,
    didSeek: boolean,
  ): { rows: AnimatedLeaderboardRow[]; selfRank: number; totalCount: number } {
    const shouldSnap = didSeek || this.ctxKey !== contextKey;
    if (this.ctxKey !== contextKey) {
      this.states.clear();
      this.ctxKey = contextKey;
    }

    const selfScore = Math.max(0, Math.round(self.score));
    let selfIdx = 0;
    while (selfIdx < opponents.length && opponents[selfIdx].score >= selfScore) {
      selfIdx++;
    }
    const selfRank = selfIdx + 1;
    const totalCount = opponents.length + 1;
    const maxY = rowStep * Math.max(0, visibleCount - 1);
    const minBound = selfIdx - visibleCount + 1;

    const moveLerp = shouldSnap ? 1 : 1 - Math.exp(-frameDt / 125);
    const fadeLerp = shouldSnap ? 1 : 1 - Math.exp(-frameDt / 160);

    const out: AnimatedLeaderboardRow[] = [];

    for (let i = 0; i < totalCount; i++) {
      const isSelf = i === selfIdx;
      const o = isSelf ? null : opponents[i < selfIdx ? i : i - 1];
      const key = isSelf ? '__self__' : `o:${o!.scoreId || o!.name || i}`;
      const isOwnScore = !isSelf && Boolean(o && o.name === self.name);

      let isVisibleTarget: boolean;
      let targetY: number;
      if (selfIdx < visibleCount) {
        isVisibleTarget = i < visibleCount;
        targetY = i >= visibleCount ? maxY : rowStep * i;
      } else {
        const isInBounds = i > minBound && i < selfIdx;
        isVisibleTarget = i === 0 || i === selfIdx || isInBounds;
        if (i === 0) targetY = 0;
        else if (i === selfIdx) targetY = maxY;
        else if (!isInBounds) targetY = i < minBound ? 0 : maxY;
        else targetY = maxY - rowStep * (selfIdx - i);
      }

      const rank = i + 1;
      let st = this.states.get(key);
      if (!st) {
        st = {
          y: targetY,
          alpha: isVisibleTarget ? 1 : 0,
          prevRank: rank,
          rankDelta: 0,
          deltaStartMs: -1e9,
          climbStartMs: -1e9,
          dropStartMs: -1e9,
        };
        this.states.set(key, st);
      } else if (shouldSnap) {
        st.y = targetY;
        st.alpha = isVisibleTarget ? 1 : 0;
        st.prevRank = rank;
        st.rankDelta = 0;
        st.deltaStartMs = -1e9;
        st.climbStartMs = -1e9;
        st.dropStartMs = -1e9;
      } else {
        if (st.prevRank !== rank) {
          const delta = st.prevRank - rank; // >0 climbed up, <0 dropped down
          st.rankDelta = delta;
          st.deltaStartMs = timeMs;
          if (delta > 0) st.climbStartMs = timeMs;
          else if (delta < 0) st.dropStartMs = timeMs;
          st.prevRank = rank;
        }
        st.y += (targetY - st.y) * moveLerp;
        const targetA = isVisibleTarget ? 1 : 0;
        st.alpha += (targetA - st.alpha) * fadeLerp;
      }

      if (st.alpha < 0.025) continue;

      const climbAge = (timeMs - st.climbStartMs) * 0.001;
      const dropAge = (timeMs - st.dropStartMs) * 0.001;
      const deltaAge = (timeMs - st.deltaStartMs) * 0.001;
      const climbFlash = climbAge >= 0 && climbAge < 1.1 ? 1 - climbAge / 1.1 : 0;
      const dropFlash = dropAge >= 0 && dropAge < 1.1 ? 1 - dropAge / 1.1 : 0;
      const deltaAlpha =
        deltaAge >= 0 && deltaAge < 2.2
          ? deltaAge < 1.5
            ? 1
            : Math.max(0, 1 - (deltaAge - 1.5) / 0.7)
          : 0;
      const pulse = Math.max(climbFlash, dropFlash);
      const scale = isSelf && pulse > 0.01 ? 1 + 0.04 * pulse * pulse : 1;

      out.push({
        key,
        rank,
        name: isSelf ? self.name : o!.name,
        score: isSelf ? selfScore : o!.score,
        scoreLabel: isSelf ? selfScore.toLocaleString('en-US') : (o!.scoreLabel ?? o!.score.toLocaleString('en-US')),
        combo: isSelf ? self.combo : o!.combo,
        avatarUrl: isSelf ? self.avatarUrl : o!.avatarUrl,
        isSelf,
        isOwnScore,
        y: st.y,
        alpha: Math.max(0, Math.min(1, st.alpha)),
        rankDelta: st.rankDelta,
        climbFlash,
        dropFlash,
        deltaAlpha,
        scale,
      });
    }

    // Draw non-self rows first so the active player glides cleanly above others
    out.sort((a, b) => (a.isSelf === b.isSelf ? a.y - b.y : a.isSelf ? 1 : -1));
    return { rows: out, selfRank, totalCount };
  }
}

const hudTrackers = new Map<string, AnimatedLeaderboardTracker>();

export function getHudLeaderboardTracker(id: string): AnimatedLeaderboardTracker {
  let tr = hudTrackers.get(id);
  if (!tr) {
    tr = new AnimatedLeaderboardTracker();
    hudTrackers.set(id, tr);
  }
  return tr;
}
