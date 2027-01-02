import type { IntroStyleId, OutroStyleId, RenderSettings } from '../types/osu';

export type { IntroStyleId, OutroStyleId };

export interface IntroStyleMeta {
  id: IntroStyleId;
  group: 'clients' | 'renderers' | 'youtube' | 'aesthetic';
  label: string;
  description: string;
  source: string;
}

export interface OutroStyleMeta {
  id: OutroStyleId;
  group: 'clients' | 'renderers' | 'youtube' | 'aesthetic';
  label: string;
  description: string;
  source: string;
}

export const INTRO_STYLES: IntroStyleMeta[] = [
  {
    id: 'osudroid',
    group: 'clients',
    label: 'osu!droid',
    description: 'Original GameLoaderScene.kt (text on the left, mods, spinner, smooth dim)',
    source: 'osudroid/osu-droid',
  },
  {
    id: 'osustable',
    group: 'clients',
    label: 'osu!stable',
    description: 'Clean PC client loading screen: beatmap background, title, difficulty and mapper',
    source: 'osu!stable Classic',
  },
  {
    id: 'lazer-argon',
    group: 'clients',
    label: 'osu!lazer Argon',
    description: 'PlayerLoader + BeatmapMetadataDisplay from ppy/osu: official OsuLogo, 300×60 cover with spinner, ★ pill, Source/Mapper',
    source: 'ppy/osu (BeatmapMetadataDisplay)',
  },
  {
    id: 'danser',
    group: 'renderers',
    label: 'danser-go',
    description: 'Original player.go: warning.png screen, DanserCoin (coinbig.png) and rising triangles',
    source: 'Wieku/danser-go',
  },
  {
    id: 'droid-render',
    group: 'renderers',
    label: 'Droid-Render',
    description: 'Exact intro.ts from Shenac10/Droid-Render: official droid-render-logo.png (0.25×2×1.05) with beat pulse and background dim',
    source: 'Shenac10/Droid-Render',
  },
  {
    id: 'ord-director',
    group: 'renderers',
    label: 'Director',
    description: 'Exact beatmap-card from osu-replay-director (#141416, #8e9aff, 250×152 cover, AR/OD/CS/HP bars 590px, 1260×132 strain)',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'cpol',
    group: 'youtube',
    label: 'CPOL (DarkAndWhite)',
    description: 'Original CPOL (cyperdark) overlay: #000000 bar, progress on top, white block with a 0 6px 0 #ccc shadow',
    source: 'tosuapp/counters · DarkAndWhite (cyperdark)',
  },
  {
    id: 'circle-people',
    group: 'youtube',
    label: 'Circle People',
    description: 'Original Circle People title card: "Player | Artist - Title [Diff]" and the signature white-pink rings (#FF4E88)',
    source: 'YouTube · Circle People',
  },
  {
    id: 'btmc-stream',
    group: 'youtube',
    label: 'BTMC Overlay',
    description: 'Exact BTMC-Overlay by Happy_24: mod-container tab, 570×104 #1D3860→#072045, #F3F589 BPM, #F06363 SR, graph',
    source: 'tosuapp/counters · BTMC-Overlay',
  },
  {
    id: 'owc-broadcast',
    group: 'youtube',
    label: 'WaveTournament (OWC)',
    description: 'Exact WaveTournament by VictimCrasher: #007E93 Blue / #8E0029 Red player pills and a white "Now Playing" plate',
    source: 'tosuapp/counters · WaveTournament',
  },
  {
    id: 'tokyo-neon',
    group: 'aesthetic',
    label: 'ANON OVERLAY',
    description: 'Exact ANON OVERLAY by ANON TOKYO: skewX(±5deg) dark glass beatmap/player cards and white stat plates',
    source: 'tosuapp/counters · ANON TOKYO',
  },
  {
    id: 'sakura-kiai',
    group: 'aesthetic',
    label: 'PP Blossom',
    description: 'Exact PP Blossom by rosekki: #111014 with soft background blur, DM Sans, rgba(18,18,19,0.92) rounded panels',
    source: 'tosuapp/counters · PP Blossom',
  },
  {
    id: 'minimal-cinema',
    group: 'aesthetic',
    label: 'Triangles Lazer',
    description: 'Exact Triangles Lazer PP by uwuclxdy with rising ppy/osu triangles (#E0FFFF)',
    source: 'tosuapp/counters · Triangles Lazer PP',
  },
];

export const OUTRO_STYLES: OutroStyleMeta[] = [
  {
    id: 'osudroid',
    group: 'clients',
    label: 'osu!droid',
    description: 'Original ScoringScene.java (ranking-panel, 300g/100k/50/X, UR and ★ dpp)',
    source: 'osudroid/osu-droid',
  },
  {
    id: 'osustable',
    group: 'clients',
    label: 'osu!stable',
    description: 'Exact osu!stable/danser results screen (img1=64/img2=384, ranking-graph.png, ranking-panel, score-*, rank)',
    source: 'osu!stable / Wieku/danser-go',
  },
  {
    id: 'lazer-argon',
    group: 'clients',
    label: 'osu!lazer Argon',
    description: 'ScorePanel + AccuracyCircle from ppy/osu: 360×586 card, #7CF6FF→#BAFFA9 ring (0.8× GradedCircles), RankText and #222 pills',
    source: 'ppy/osu (ScorePanel / AccuracyCircle)',
  },
  {
    id: 'danser',
    group: 'renderers',
    label: 'danser-go',
    description: 'Exact ranking.go from Wieku/danser-go: ranking-panel, HP graph, stats window (582, 684.8) 12px and PP',
    source: 'Wieku/danser-go',
  },
  {
    id: 'droid-render',
    group: 'renderers',
    label: 'Droid-Render',
    description: 'Exact resultsScreen.ts from Shenac10/Droid-Render: 1280×720 scale 0.9, Slider ticks/repeats/ends, Error/UR and dpp',
    source: 'Shenac10/Droid-Render',
  },
  {
    id: 'ord-director',
    group: 'renderers',
    label: 'Director',
    description: 'Exact results.ts + results-right.ts from osu-replay-director: small "SCORE" above the 64px score, #8e9aff PP, skewed judgementCells',
    source: 'ChingJe/osu-replay-director',
  },
  {
    id: 'tosu-glass',
    group: 'renderers',
    label: 'Simplistic (tosu)',
    description: 'Exact Simplistic by jassper0 from tosuapp/counters: #313131→#161616 bar, purple progress line, 75px Rank, hr dividers',
    source: 'tosuapp/counters · Simplistic',
  },
  {
    id: 'cpol',
    group: 'youtube',
    label: 'CPOL (DarkAndWhite)',
    description: 'Exact DarkAndWhite by cyperdark (CPOL author): #000000 block, white top line and raised #FFFFFF card with a 0 6px 0 #ccc shadow',
    source: 'tosuapp/counters · DarkAndWhite (cyperdark)',
  },
  {
    id: 'circle-people',
    group: 'youtube',
    label: 'Circle People',
    description: 'Original Circle People end screen: "Thanks for watching!", credits on the left and 2 16:9 recommendation slots on the right + emblem',
    source: 'YouTube · Circle People',
  },
  {
    id: 'btmc-stream',
    group: 'youtube',
    label: 'BTMC Overlay',
    description: 'Exact BTMC-Overlay by Happy_24: 570×114 #1D3860→#072045 panel, #254982 dashed line, colored 100/50/X bars and graph at the bottom',
    source: 'tosuapp/counters · BTMC-Overlay',
  },
  {
    id: 'owc-broadcast',
    group: 'youtube',
    label: 'WaveTournament (OWC)',
    description: 'Exact WaveTournament by VictimCrasher: #007E93 vs #8E0029 rounded team cards, accuracy/combo/hits and beatmap',
    source: 'tosuapp/counters · WaveTournament',
  },
  {
    id: 'tokyo-neon',
    group: 'aesthetic',
    label: 'ANON OVERLAY',
    description: 'Exact ANON OVERLAY by ANON TOKYO: giant 460px italic rank at the bottom left, skewX(-5deg) white plates and 4 dark hit blocks',
    source: 'tosuapp/counters · ANON TOKYO',
  },
  {
    id: 'minimal-cinema',
    group: 'aesthetic',
    label: 'Triangles Lazer',
    description: 'Exact Triangles Lazer PP by uwuclxdy with rising ppy/osu triangles (#E0FFFF), accuracy, hits and PP',
    source: 'tosuapp/counters · Triangles Lazer PP',
  },
];

const VALID_INTRO_SET = new Set<string>(INTRO_STYLES.map((s) => s.id));
const VALID_OUTRO_SET = new Set<string>(OUTRO_STYLES.map((s) => s.id));

export function isValidIntroStyle(value: string | null | undefined): value is IntroStyleId {
  return Boolean(value && VALID_INTRO_SET.has(value));
}

export function isValidOutroStyle(value: string | null | undefined): value is OutroStyleId {
  return Boolean(value && VALID_OUTRO_SET.has(value));
}

export function resolveIntroStyle(settings: Pick<RenderSettings, 'introStyle'>): IntroStyleId {
  if ((settings.introStyle as string | undefined) === 'ordr') return 'danser';
  return isValidIntroStyle(settings.introStyle) ? settings.introStyle : 'osudroid';
}

export function resolveOutroStyle(settings: Pick<RenderSettings, 'outroStyle'>): OutroStyleId {
  if ((settings.outroStyle as string | undefined) === 'ordr') return 'danser';
  return isValidOutroStyle(settings.outroStyle) ? settings.outroStyle : 'osudroid';
}

export function getIntroDurationMs(_style: IntroStyleId): number {
  return 2800;
}

export function getOutroDurationMs(_style: OutroStyleId): number {
  return 4200;
}
