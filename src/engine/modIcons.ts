import type { ModKey } from '../types/osu';

/**
 * Exact iconTextureName mapping from osudroid/osu-droid (Mod.kt)
 * and Larizzkk/osu-droid-plus (ModBarrelRoll.kt).
 *
 * All PNGs live under /public/mods/selection-mod-*.png.
 * `SC` (Small Circle) and `RV6` (Replay V6) have no PNG in osudroid/osu-droid,
 * so they intentionally render the ModIcon.kt rounded-acronym fallback.
 */
export const MOD_ICON_MAP: Partial<Record<ModKey, string>> = {
  AT: 'selection-mod-autoplay',
  HD: 'selection-mod-hidden',
  HR: 'selection-mod-hardrock',
  DT: 'selection-mod-doubletime',
  NC: 'selection-mod-nightcore',
  EZ: 'selection-mod-easy',
  HT: 'selection-mod-halftime',
  FL: 'selection-mod-flashlight',
  NF: 'selection-mod-nofail',
  PR: 'selection-mod-precise',
  SD: 'selection-mod-suddendeath',
  PF: 'selection-mod-perfect',
  RX: 'selection-mod-relax',
  AP: 'selection-mod-relax2',
  RE: 'selection-mod-reallyeasy',
  DA: 'selection-mod-difficultyadjust',
  CS: 'selection-mod-customspeed',
  MR: 'selection-mod-mirror',
  V2: 'selection-mod-scorev2',
  FR: 'selection-mod-freezeframe',
  RN: 'selection-mod-random',
  MU: 'selection-mod-muted',
  WU: 'selection-mod-windup',
  WD: 'selection-mod-winddown',
  SY: 'selection-mod-synesthesia',
  TC: 'selection-mod-traceable',
  AD: 'selection-mod-approachdifferent',
  BR: 'selection-mod-barrelroll',
};

export function getModIconUrl(mod: ModKey): string | null {
  const key = MOD_ICON_MAP[mod];
  return key ? `/mods/${key}.png` : null;
}

const cachedIcons = new Map<string, HTMLImageElement>();
const loadingIcons = new Set<string>();

/**
 * Lazily fetches an official bundled mod icon image for canvas rendering
 * when the active skin does not override that `selection-mod-*` texture.
 */
export function getBundledModIconImage(
  assetKey: string,
  onLoaded?: () => void,
): HTMLImageElement | null {
  const existing = cachedIcons.get(assetKey);
  if (existing) {
    return existing.complete && existing.naturalWidth > 0 ? existing : null;
  }
  if (typeof Image === 'undefined' || loadingIcons.has(assetKey)) {
    return null;
  }
  loadingIcons.add(assetKey);
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    loadingIcons.delete(assetKey);
    cachedIcons.set(assetKey, img);
    onLoaded?.();
  };
  img.onerror = () => {
    loadingIcons.delete(assetKey);
  };
  img.src = `/mods/${assetKey}.png`;
  return null;
}
