import type { RenderSettings, ThumbnailStyleId } from '../types/osu';

export type { ThumbnailStyleId };

export interface ThumbnailStyleMeta {
  id: ThumbnailStyleId;
  label: string;
  description: string;
  source: string;
}

export const THUMBNAIL_STYLES: ThumbnailStyleMeta[] = [
  {
    id: 'osu-thumb-reference',
    label: 'osu-thumbnailer (Classic)',
    description: 'Top bar with FC/Miss status, Ranked ★ tab, Combo/Diff/BPM badges, giant rank, avatar and tilted mods',
    source: 'purnac501/osu-thumbnailer (reference)',
  },
  {
    id: 'osu-thumb-cute',
    label: 'osu-thumbnailer (Glass)',
    description: 'Centered glass card with Grade · PP · FC/Miss, avatar and mods at the top left, accuracy and #Rank on the right',
    source: 'purnac501/osu-thumbnailer (cute)',
  },
  {
    id: 'osu-thumb-adaptable',
    label: 'osu-thumbnailer (Edge)',
    description: 'Inner white frame, neon PP gradient (#FFEAA7→#55E6C1), FC and accuracy pills, mods next to the profile',
    source: 'purnac501/osu-thumbnailer (adaptable)',
  },
  {
    id: 'osu-thumb-showcase',
    label: 'Showcase Title',
    description: 'Widescreen showcase cover: bold gradient beatmap title with 3D shadow and subtitles',
    source: 'purnac501/osu-thumbnailer (showcase)',
  },
  {
    id: 'cpol-classic',
    label: 'AutoThumb Classic (YouTube)',
    description: 'Blurred dimmed background, title and difficulty on top, avatar in the center, accuracy/mods/rank on the left and PP/★/#1 on the right',
    source: 'ishnad/automatic-osu-thumbnail-maker',
  },
];

const VALID_THUMBNAIL_SET = new Set<string>(THUMBNAIL_STYLES.map((t) => t.id));

export function isValidThumbnailStyle(value: string | null | undefined): value is ThumbnailStyleId {
  return Boolean(value && VALID_THUMBNAIL_SET.has(value));
}

export function resolveThumbnailStyle(
  settings: Pick<RenderSettings, 'thumbnailStyle'>,
): ThumbnailStyleId {
  return isValidThumbnailStyle(settings.thumbnailStyle)
    ? settings.thumbnailStyle
    : 'osu-thumb-reference';
}

export function getThumbnailDurationMs(
  settings: Pick<RenderSettings, 'includeThumbnail' | 'thumbnailDurationMs'>,
): number {
  if (!settings.includeThumbnail) return 0;
  const raw = settings.thumbnailDurationMs ?? 2000;
  return Math.max(1000, Math.min(5000, Math.round(raw)));
}
