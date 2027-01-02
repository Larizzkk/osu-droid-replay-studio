import type { HudPresetId, RenderSettings } from '../types/osu';

export type { HudPresetId };

export interface HudPresetMeta {
  id: HudPresetId;
  group: 'osudroid' | 'droid-render' | 'ord' | 'ord-vertical' | 'youtube' | 'streamer' | 'tosu' | 'none';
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
    id: 'dr-cpol-arms',
    group: 'droid-render',
    label: 'CPOL Arms',
    description: 'Droid-Render 1:1 (HP arcs from the avatar #c26a6e, Combo/PP pills, SB/Miss/UR/Ok/Meh, speed/aim/reading graph, input log)',
    source: 'Shenac10/Droid-Render',
  },
  {
    id: 'dr-cpol-panels',
    group: 'droid-render',
    label: 'CPOL Panels',
    description: 'Droid-Render 1:1 (angled HP wings, 58px avatar, BPM metronome, rank, counters, K1/K2 graph and log)',
    source: 'Shenac10/Droid-Render',
  },
  {
    id: 'dr-extra',
    group: 'droid-render',
    label: 'Extra (o!rdr)',
    description: 'Droid-Render 1:1 ExtraHud (100/50/X on the left at y=290, K1-K4 squares on the right at x=1222, mods at y=130)',
    source: 'Shenac10/Droid-Render',
  },
  {
    id: 'ord-stable-plus',
    group: 'ord',
    label: 'Stable+',
    description: 'osu-replay-director Stable+ 1:1 (classic look plus the osu!lazer/stable UR bar and live PP)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-showcase',
    group: 'ord',
    label: 'Showcase',
    description: 'osu-replay-director Showcase 1:1 (broadcast top panel, Aim/Spd graph, leaderboard, K1/K2 trail, UR box, PP with corner marks)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-arc',
    group: 'ord',
    label: 'Arc',
    description: 'osu-replay-director Arc 1:1 (14px slant, blue #4aa3df, Nunito, smooth graph areas, hard shadow 1/2)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-block',
    group: 'ord',
    label: 'Block',
    description: 'osu-replay-director Block 1:1 (black blocks, yellow #ffd200, Saira Semi Condensed, 5px top line, graph bars)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-hairline',
    group: 'ord',
    label: 'Hairline',
    description: 'osu-replay-director Hairline 1:1 (no plates, thin 1px lines, vermilion #ff4f1f, Newsreader + Outfit fonts)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-arcade',
    group: 'ord',
    label: 'Arcade',
    description: 'osu-replay-director Arcade 1:1 (16px slant, lime #c6f432, segmented HP of 20 chips, 3/3 shadow, out-back pop)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-riso',
    group: 'ord',
    label: 'Riso',
    description: 'osu-replay-director Riso 1:1 (paper #e0e4e8, pink #ff3d8b plus an offset blue #2a55e6 layer at 4px, black typography)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-visor',
    group: 'ord',
    label: 'Visor',
    description: 'osu-replay-director Visor 1:1 (no plates, corner brackets, HP scale with 20 ticks, teal #3ee8c4, JetBrains Mono)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-facet',
    group: 'ord',
    label: 'Facet',
    description: 'osu-replay-director Facet 1:1 (cut corners, purple #15111f and lilac #a47dff, hex HP, 36 graph shards)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-arc-vertical',
    group: 'ord-vertical',
    label: 'Arc V',
    description: 'Vertical Arc preset (1080x1920, playfield 864x648, HP bar y=327.5, bottom graph)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-block-vertical',
    group: 'ord-vertical',
    label: 'Block V',
    description: 'Vertical Block preset (1080x1920, full-width HP at y=350.5, square blocks)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-hairline-vertical',
    group: 'ord-vertical',
    label: 'Hairline V',
    description: 'Vertical Hairline preset (1080x1920, no plates, thin lines, y=276.75)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-arcade-vertical',
    group: 'ord-vertical',
    label: 'Arcade V',
    description: 'Vertical Arcade preset (1080x1920, angled plates and HP chips at y=338)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-riso-vertical',
    group: 'ord-vertical',
    label: 'Riso V',
    description: 'Vertical Riso preset (1080x1920, paper and double ink, HP at y=370)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-visor-vertical',
    group: 'ord-vertical',
    label: 'Visor V',
    description: 'Vertical Visor preset (1080x1920, instrument brackets and a mono HP scale at y=366.5)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'ord-facet-vertical',
    group: 'ord-vertical',
    label: 'Facet V',
    description: 'Vertical Facet preset (1080x1920, cut corners, hex HP at y=286)',
    source: 'ChingJe/osu-replay-director',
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
    id: 'tosu-nekomimi',
    group: 'streamer',
    label: 'Nekomimi',
    description: 'Kawaii streamer HUD (soft pink glass pills, BPM pulse, compact PP/FC and UR)',
    source: 'tosu! Streamer Pack',
  },
  {
    id: 'tosu-broadcast',
    group: 'streamer',
    label: 'Broadcast',
    description: 'Esports broadcast (top map ticker, CS/AR/OD/HP, mini leaderboard and vertical K1/K2)',
    source: 'tosu! Esports Pack',
  },
  {
    id: 'tosu-glass',
    group: 'streamer',
    label: 'Glass',
    description: 'Ultra-clean streamer HUD (matte glass corner cards and ring progress around the rank)',
    source: 'tosu! Streamer Pack',
  },
  {
    id: 'tosu-tokyo',
    group: 'streamer',
    label: 'Tokyo Neon',
    description: 'Neon stream HUD (#FF2E93 + #00E5FF, angled brackets, live BPM and UR bars)',
    source: 'tosu! Streamer Pack',
  },
  {
    id: 'tosu-kuro',
    group: 'streamer',
    label: 'Kuro',
    description: 'Minimal high-FPS mrekk-style HUD (thin line, tabular PP/FC, 100/50/X and K1/K2 log)',
    source: 'tosu! Streamer Pack',
  },
  {
    id: 'tosu-paradox',
    group: 'streamer',
    label: 'Paradox',
    description: 'Tournament HUD (map card with cover, score/acc frame, 300/100/50/X bar and UR telemetry)',
    source: 'tosu! Tournament Pack',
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
    value?.startsWith('tosu-') === true ||
    value?.startsWith('ord-') === true ||
    value?.startsWith('dr-') === true ||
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
    default:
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
        showStrainOverlay: true,
      };
  }
}
