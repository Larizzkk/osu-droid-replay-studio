// Official osudroid/osu-droid ScoringScene textures bundled under /public/client/
// Used as authentic fallback whenever the active skin does not override a ranking texture.

const CLIENT_ASSET_FILES: Record<string, string> = {
  'ranking-panel': '/client/ranking-panel.png',
  'ranking-graph': '/client/ranking-graph.png',
  'ranking-title': '/client/ranking-title.png',
  'ranking-maxcombo': '/client/ranking-maxcombo.png',
  'ranking-accuracy': '/client/ranking-accuracy.png',
  'ranking-perfect': '/client/ranking-perfect.png',
  'ranking-X': '/client/ranking-x.png',
  'ranking-XH': '/client/ranking-xh.png',
  'ranking-S': '/client/ranking-s.png',
  'ranking-SH': '/client/ranking-sh.png',
  'ranking-A': '/client/ranking-a.png',
  'ranking-B': '/client/ranking-b.png',
  'ranking-C': '/client/ranking-c.png',
  'ranking-D': '/client/ranking-d.png',
  'menu-button-background': '/client/menu-button-background.png',
  'score-d': '/client/score-d.png',
  'score-p': '/client/score-p.png',
  'play-skip': '/client/play-skip.png',
  'play-unranked': '/client/play-unranked.png',
  'emptyavatar': '/client/emptyavatar.png',
  'star': '/client/star.png',
  'star2': '/client/star2.png',
  'danser-coin': '/client/danser-coin.png',
  'danser-warning': '/client/danser-warning.png',
  'droid-render-logo': '/client/droid-render-logo.png',
  'lazer-logo': '/client/lazer-logo.png',
};

const imageCache = new Map<string, HTMLImageElement>();
const loadingSet = new Set<string>();

/**
 * Lazily loads an official bundled osu!droid client texture (e.g. `ranking-panel`, `ranking-S`).
 * Returns the HTMLImageElement once decoded, or undefined while loading.
 */
export function getBundledClientImage(
  key: string,
  onLoaded?: () => void,
): HTMLImageElement | undefined {
  const url = CLIENT_ASSET_FILES[key];
  if (!url || typeof Image === 'undefined') return undefined;
  const cached = imageCache.get(key);
  if (cached) return cached;
  if (loadingSet.has(key)) return undefined;
  loadingSet.add(key);

  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    loadingSet.delete(key);
    imageCache.set(key, img);
    onLoaded?.();
  };
  img.onerror = () => {
    loadingSet.delete(key);
  };
  img.src = url;
  return undefined;
}
