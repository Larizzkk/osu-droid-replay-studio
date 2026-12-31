import type { HudPresetId, RenderSettings } from '../types/osu';

export type { HudPresetId };

export interface HudPresetMeta {
  id: HudPresetId;
  group: 'osudroid' | 'youtube' | 'tosu' | 'none';
  label: string;
  description: string;
  source?: string;
}

export const HUD_PRESETS: HudPresetMeta[] = [
  {
    id: 'osudroid',
    group: 'osudroid',
    label: 'osu!droid',
    description: 'Classic client 1:1 (HP, score, acc, combo, leaderboard, UR, K1/K2)',
    source: 'osudroid/osu-droid',
  },
  {
    id: 'osudroid-full',
    group: 'osudroid',
    label: 'osu!droid Pro',
    description: 'Full client v2 (PP, 300/100/50/X, aim error radar, strain graph, BPM/NPS/TPS)',
    source: 'osudroid/osu-droid',
  },
  {
    id: 'tosu-btmc',
    group: 'youtube',
    label: 'BTMC',
    description: 'Full BTMC-Overlay style HUD (#F3F589 gold BPM pulse, SR/BPM, PP/FC, misses graph)',
    source: 'tosuapp/counters/BTMC-Overlay by Happy_24',
  },
  {
    id: 'tosu-luscent',
    group: 'youtube',
    label: 'Luscent',
    description: 'Full Luscent Remake HUD (wave graph along the bottom, PP/FC pill, smooth scrolling title)',
    source: 'tosuapp/counters/Luscent Remake by Dartandr',
  },
  {
    id: 'tosu-anon',
    group: 'youtube',
    label: 'ANON',
    description: 'Full ANON OVERLAY esports HUD (centered score, PP + glowing rank, leaderboard, K1/K2 input graph)',
    source: 'tosuapp/counters/ANON OVERLAY by ANON TOKYO',
  },
  {
    id: 'tosu-comfortaa',
    group: 'youtube',
    label: 'reComfortaa',
    description: 'Full soft reComfortaa HUD (rounded pastel type, card with background, PP/rank, K1/K2 pills)',
    source: 'tosuapp/counters/reComfortaa by Dartandr',
  },
  {
    id: 'tosu-modern',
    group: 'youtube',
    label: 'Modern',
    description: 'Full Modern HUD (dark Poppins minimalism, #9532FF purple neon, bottom progress bar)',
    source: 'tosuapp/counters/Modern by iSweat',
  },
  {
    id: 'tosu-simple',
    group: 'tosu',
    label: 'SimpleOverlay',
    description: 'Full SimpleOverlay HUD (white minimalism: top HP bar, centered score, PP/UR, K1/K2 boxes)',
    source: 'tosuapp/counters/SimpleOverlay by HosizoraN',
  },
  {
    id: 'tosu-compact',
    group: 'tosu',
    label: 'VictimCrasher',
    description: 'Full VictimCrasherOverlay HUD (HUD wings, 1300px HP, 1400px graph, 80px PP, CS/AR/OD/HP card)',
    source: 'tosuapp/counters/VictimCrasherOverlay by VictimCrasher',
  },
  {
    id: 'tosu-souei',
    group: 'tosu',
    label: 'Souei',
    description: 'Full Souei-Overlay HUD (tilted ±20° combo and PP/FC wings around the UR bar, K1/K2 input trail)',
    source: 'tosuapp/counters/Souei-Overlay by -Souei',
  },
  {
    id: 'tosu-evos',
    group: 'tosu',
    label: 'EvosOverlay',
    description: 'Full EvosOverlay HUD (top HP 1491px with stars and BPM, 4-lane hit graph, dark combo/PP wings)',
    source: 'tosuapp/counters/EvosOverlay by Paraliyzed_evo',
  },
  {
    id: 'tosu-simplistic',
    group: 'tosu',
    label: 'Simplistic',
    description: 'Full Simplistic HUD (#5837EC purple gradient, floating FC pill, live rank, dark UR bar)',
    source: 'tosuapp/counters/Simplistic by jassper0',
  },
  {
    id: 'tosu-minimal',
    group: 'tosu',
    label: 'DarkAndWhite',
    description: 'Full monochrome DarkAndWhite HUD (hard black-and-white Roboto contrast, white x100/x50/x0 plate)',
    source: 'tosuapp/counters/DarkAndWhite by cyperdark',
  },
  {
    id: 'tosu-osulike',
    group: 'tosu',
    label: 'osuLike',
    description: 'Full classic osuLike HUD (beveled HP bar, large score/acc, combo with black outline)',
    source: 'tosuapp/counters/osuLike Overlay by Dartandr',
  },
  {
    id: 'off',
    group: 'none',
    label: 'Off',
    description: 'Playfield only, no interface elements',
  },
];

export function isValidHudPreset(value: string | null | undefined): value is HudPresetId {
  return (
    value === 'osudroid' ||
    value === 'osudroid-full' ||
    value === 'tosu-btmc' ||
    value === 'tosu-luscent' ||
    value === 'tosu-anon' ||
    value === 'tosu-comfortaa' ||
    value === 'tosu-modern' ||
    value === 'tosu-simple' ||
    value === 'tosu-compact' ||
    value === 'tosu-souei' ||
    value === 'tosu-evos' ||
    value === 'tosu-simplistic' ||
    value === 'tosu-minimal' ||
    value === 'tosu-osulike' ||
    value === 'off'
  );
}

export function isTosuFullHudPreset(preset: HudPresetId): boolean {
  return preset !== 'osudroid' && preset !== 'osudroid-full' && preset !== 'off';
}

/** Resolves the effective HUD preset for both new preset-based and legacy boolean settings. */
export function resolveHudPreset(settings: Partial<RenderSettings>): HudPresetId {
  if (settings.showHud === false) return 'off';
  if ((settings.hudPreset as string | undefined) === 'tosu-victim') return 'tosu-compact';
  if (isValidHudPreset(settings.hudPreset)) return settings.hudPreset;
  if (settings.showTosuOverlay) return 'tosu-btmc';
  if (
    settings.showPpCounter ||
    settings.showHitCounters ||
    settings.showSpeedCounters ||
    settings.showAimErrorMeter ||
    settings.showColorHitErrorMeter
  ) {
    return 'osudroid-full';
  }
  return 'osudroid';
}

/** Returns a cohesive, self-consistent RenderSettings patch for a chosen HUD preset. */
export function getHudPresetPatch(preset: HudPresetId): Partial<RenderSettings> {
  switch (preset) {
    case 'off':
      return {
        hudPreset: 'off',
        showHud: false,
        showKeyOverlay: false,
        showHitErrorBar: false,
        showUrCounter: false,
        showPpCounter: false,
        showTosuOverlay: false,
        showHitCounters: false,
        showSpeedCounters: false,
        showColorHitErrorMeter: false,
        showAimErrorMeter: false,
        showLinearProgress: false,
        showLeaderboard: false,
        showStrainOverlay: false,
      };
    case 'osudroid':
      return {
        hudPreset: 'osudroid',
        showHud: true,
        showKeyOverlay: true,
        showHitErrorBar: true,
        showUrCounter: true,
        showPpCounter: false,
        showTosuOverlay: false,
        showHitCounters: false,
        showSpeedCounters: false,
        showColorHitErrorMeter: false,
        showAimErrorMeter: false,
        showLinearProgress: false,
        showLeaderboard: true,
        showStrainOverlay: false,
      };
    case 'osudroid-full':
      return {
        hudPreset: 'osudroid-full',
        showHud: true,
        showKeyOverlay: true,
        showHitErrorBar: true,
        showUrCounter: true,
        showPpCounter: true,
        showTosuOverlay: false,
        showHitCounters: true,
        showSpeedCounters: true,
        showColorHitErrorMeter: true,
        showAimErrorMeter: true,
        showLinearProgress: true,
        showLeaderboard: true,
        showStrainOverlay: true,
      };
    case 'tosu-simple':
      return {
        hudPreset: 'tosu-simple',
        showHud: true,
        showKeyOverlay: true,
        showHitErrorBar: false,
        showUrCounter: true,
        showPpCounter: true,
        showTosuOverlay: true,
        showHitCounters: true,
        showSpeedCounters: false,
        showColorHitErrorMeter: false,
        showAimErrorMeter: false,
        showLinearProgress: false,
        showLeaderboard: false,
        showStrainOverlay: false,
      };
    case 'tosu-btmc':
    case 'tosu-luscent':
    case 'tosu-compact':
    case 'tosu-evos':
      return {
        hudPreset: preset,
        showHud: true,
        showKeyOverlay: true,
        showHitErrorBar: true,
        showUrCounter: true,
        showPpCounter: true,
        showTosuOverlay: true,
        showHitCounters: true,
        showSpeedCounters: false,
        showColorHitErrorMeter: false,
        showAimErrorMeter: false,
        showLinearProgress: true,
        showLeaderboard: preset === 'tosu-evos',
        showStrainOverlay: true,
      };
    case 'tosu-anon':
      return {
        hudPreset: 'tosu-anon',
        showHud: true,
        showKeyOverlay: true,
        showHitErrorBar: true,
        showUrCounter: true,
        showPpCounter: true,
        showTosuOverlay: true,
        showHitCounters: true,
        showSpeedCounters: false,
        showColorHitErrorMeter: false,
        showAimErrorMeter: false,
        showLinearProgress: false,
        showLeaderboard: true,
        showStrainOverlay: false,
      };
    case 'tosu-osulike':
      return {
        hudPreset: 'tosu-osulike',
        showHud: true,
        showKeyOverlay: false,
        showHitErrorBar: false,
        showUrCounter: false,
        showPpCounter: false,
        showTosuOverlay: true,
        showHitCounters: false,
        showSpeedCounters: false,
        showColorHitErrorMeter: false,
        showAimErrorMeter: false,
        showLinearProgress: false,
        showLeaderboard: false,
        showStrainOverlay: false,
      };
    case 'tosu-comfortaa':
    case 'tosu-modern':
    case 'tosu-souei':
    case 'tosu-simplistic':
    case 'tosu-minimal':
      return {
        hudPreset: preset,
        showHud: true,
        showKeyOverlay: true,
        showHitErrorBar: true,
        showUrCounter: true,
        showPpCounter: true,
        showTosuOverlay: true,
        showHitCounters: true,
        showSpeedCounters: false,
        showColorHitErrorMeter: false,
        showAimErrorMeter: false,
        showLinearProgress: true,
        showLeaderboard: false,
        showStrainOverlay: false,
      };
  }
}
