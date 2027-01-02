import type {
  BeatmapData,
  ModKey,
  RenderSettings,
  SkinAssets,
  ThumbnailStyleId,
} from '../types/osu';
import type { ComputedDifficulty } from './osuParser';
import { MOD_ICON_MAP, getBundledModIconImage } from './modIcons';
import { getBundledClientImage } from './clientAssets';

export interface PlayThumbnailStats {
  playerName: string;
  accuracy: number; // 0..1
  pp: number;
  maxCombo: number;
  maxComboMap: number;
  missCount: number;
  gradeLetter: string; // 'XH' | 'X' | 'SH' | 'S' | 'A' | 'B' | 'C' | 'D'
  sr: number;
  bpm: number;
  leaderboardRank?: number;
  isPerfect: boolean;
  ppUnit: 'dpp' | 'pp';
}

export interface PlayThumbnailContext {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  prog: number; // 0..1 timeline animation progress (1.0 for static export)
  style: ThumbnailStyleId;
  map: BeatmapData;
  diff: ComputedDifficulty;
  settings: RenderSettings;
  stats: PlayThumbnailStats;
  bgImage: HTMLImageElement | null;
  blurredBgCanvas?: HTMLCanvasElement | null;
  playerAvatarImg: HTMLImageElement | null;
  skin: SkinAssets;
  onAssetReady?: () => void;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const easeOutCubic = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number | [number, number, number, number],
): void {
  const [rtl, rtr, rbr, rbl] = Array.isArray(r) ? r : [r, r, r, r];
  const m = Math.min(w * 0.5, h * 0.5);
  const tl = Math.max(0, Math.min(rtl, m));
  const tr = Math.max(0, Math.min(rtr, m));
  const br = Math.max(0, Math.min(rbr, m));
  const bl = Math.max(0, Math.min(rbl, m));
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
  ctx.lineTo(x, y + tl);
  ctx.quadraticCurveTo(x, y, x + tl, y);
  ctx.closePath();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | HTMLCanvasElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
  zoom = 1,
): void {
  if (!img) return;
  const iw = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
  const ih = img instanceof HTMLImageElement ? img.naturalHeight : img.height;
  if (!iw || !ih) return;
  const ratio = Math.max(w / iw, h / ih) * zoom;
  const dw = iw * ratio;
  const dh = ih * ratio;
  ctx.drawImage(img, x + (w - dw) * 0.5, y + (h - dh) * 0.5, dw, dh);
}

function drawTruncated(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
): void {
  if (maxWidth <= 8) return;
  if (ctx.measureText(text).width <= maxWidth) {
    ctx.fillText(text, x, y);
    return;
  }
  const ell = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + ell).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  ctx.fillText(text.slice(0, Math.max(1, lo)) + ell, x, y);
}

function fitFontText(
  ctx: CanvasRenderingContext2D,
  text: string,
  weight: string,
  family: string,
  startSize: number,
  minSize: number,
  maxWidth: number,
): number {
  let fs = startSize;
  while (fs > minSize) {
    ctx.font = `${weight} ${Math.round(fs)}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) return fs;
    fs -= 2;
  }
  return minSize;
}

function drawThumbBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  bgImage: HTMLImageElement | null,
  blurredBgCanvas: HTMLCanvasElement | null | undefined,
  dimAlpha: number,
  blurPx: number,
  zoom = 1,
): void {
  ctx.fillStyle = '#0B0A10';
  ctx.fillRect(0, 0, w, h);
  if (blurPx > 0 && blurredBgCanvas && blurredBgCanvas.width > 0) {
    drawCoverImage(ctx, blurredBgCanvas, 0, 0, w, h, zoom);
  } else if (bgImage && bgImage.naturalWidth > 0) {
    ctx.save();
    if (blurPx > 0 && typeof ctx.filter === 'string') {
      ctx.filter = `blur(${blurPx}px)`;
    }
    drawCoverImage(ctx, bgImage, 0, 0, w, h, zoom * (blurPx > 0 ? 1.06 : 1));
    ctx.restore();
  }
  if (dimAlpha > 0.002) {
    ctx.fillStyle = `rgba(0, 0, 0, ${clamp01(dimAlpha).toFixed(4)})`;
    ctx.fillRect(0, 0, w, h);
  }
}

function drawAvatar(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  onAssetReady: (() => void) | undefined,
  playerName: string,
  x: number,
  y: number,
  size: number,
  radius: number,
  borderCol?: string,
  borderWidth = 2,
): void {
  const avatar = img && img.complete && img.naturalWidth > 0 ? img : getBundledClientImage('emptyavatar', onAssetReady);
  ctx.save();
  roundRectPath(ctx, x, y, size, size, radius);
  ctx.fillStyle = '#18181D';
  ctx.fill();
  ctx.clip();
  if (avatar && avatar.naturalWidth > 0) {
    drawCoverImage(ctx, avatar, x, y, size, size, 1);
  } else {
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(size * 0.44)}px "Exo 2", sans-serif`;
    ctx.fillText((playerName.trim()[0] || 'O').toUpperCase(), x + size * 0.5, y + size * 0.52);
  }
  ctx.restore();
  if (borderCol) {
    ctx.save();
    roundRectPath(ctx, x, y, size, size, radius);
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = borderWidth;
    ctx.stroke();
    ctx.restore();
  }
}

function drawThumbMods(
  ctx: CanvasRenderingContext2D,
  mods: ModKey[],
  skin: SkinAssets,
  onAssetReady: (() => void) | undefined,
  x: number,
  y: number,
  iconSize: number,
  gap: number,
  radius: number,
): void {
  if (mods.length === 0) return;
  let mx = x;
  for (let i = 0; i < mods.length; i++) {
    const mod = mods[i];
    const imgKey = MOD_ICON_MAP[mod];
    const modImg = imgKey
      ? skin.images[imgKey] ?? getBundledModIconImage(imgKey, onAssetReady)
      : undefined;
    if (modImg) {
      ctx.drawImage(modImg, mx, y, iconSize, iconSize * 0.94);
    } else {
      const bgCol =
        mod === 'HD' ? '#FFCC22' : mod === 'NC' || mod === 'DT' ? '#7A5CFF' : mod === 'HR' ? '#FF5E7E' : '#262936';
      const fgCol = mod === 'HD' ? '#111111' : '#FFFFFF';
      roundRectPath(ctx, mx, y, iconSize, iconSize * 0.72, radius);
      ctx.fillStyle = bgCol;
      ctx.fill();
      ctx.fillStyle = fgCol;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.max(10, Math.round(iconSize * 0.34))}px "Onest", sans-serif`;
      ctx.fillText(mod, mx + iconSize * 0.5, y + iconSize * 0.38);
    }
    mx += iconSize + gap;
  }
}

function formatGradeDisplay(gradeLetter: string): string {
  if (gradeLetter === 'X' || gradeLetter === 'XH') return 'SS';
  if (gradeLetter === 'SH') return 'S';
  return gradeLetter;
}

function getGradeColor(gradeLetter: string): string {
  switch (gradeLetter) {
    case 'XH':
    case 'SH':
      return '#E8EEF5';
    case 'X':
      return '#FFD166';
    case 'S':
      return '#FFC048';
    case 'A':
      return '#4ADE80';
    case 'B':
      return '#38BDF8';
    case 'C':
      return '#C084FC';
    default:
      return '#FF5252';
  }
}

function drawFourPointSparkle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
  alpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.quadraticCurveTo(cx, cy, cx + r, cy);
  ctx.quadraticCurveTo(cx, cy, cx, cy + r);
  ctx.quadraticCurveTo(cx, cy, cx - r, cy);
  ctx.quadraticCurveTo(cx, cy, cx, cy - r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function renderPlayThumbnail(tc: PlayThumbnailContext): void {
  const { ctx, w, h, prog, style, map, settings, stats, bgImage, blurredBgCanvas, playerAvatarImg, skin, onAssetReady } = tc;

  const enter = prog >= 0.99 ? 1 : easeOutCubic(prog / 0.28);
  const bgZoom = prog >= 0.99 ? 1 : 1.03 - 0.03 * easeOutCubic(prog);
  const gradeTxt = formatGradeDisplay(stats.gradeLetter);
  const isFc = stats.missCount === 0 && stats.maxCombo >= Math.max(1, stats.maxComboMap - 10);
  const statusText = stats.missCount > 0 ? `${stats.missCount}X` : isFc ? 'FC' : `${stats.maxCombo}x`;
  const rankBadge = stats.leaderboardRank && stats.leaderboardRank > 0 ? `#${stats.leaderboardRank}` : '#1';
  const accStr = `${(stats.accuracy * 100).toFixed(2)}%`;
  const ppRounded = Math.round(stats.pp);
  const modStr = settings.mods.length > 0 ? `+${settings.mods.join('')}` : 'NM';

  // --------------------------------------------------------------------------
  // 5. ishnad/automatic-osu-thumbnail-maker (1920x1080 exact PIL coordinates)
  // --------------------------------------------------------------------------
  if (style === 'cpol-classic') {
    drawThumbBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.4, 5, bgZoom);
    // Soft radial edge vignette matching overlay.png
    const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.25, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.45)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    const s = Math.min(w / 1920, h / 1080);
    const ox = (w - 1920 * s) * 0.5;
    const oy = (h - 1080 * s) * 0.5;
    const px = (x: number) => ox + x * s;
    const py = (y: number) => oy + y * s;

    ctx.save();
    ctx.globalAlpha = enter;

    const drawOutlined = (
      txt: string,
      x: number,
      y: number,
      align: CanvasTextAlign,
      baseline: CanvasTextBaseline,
      color = '#FFFFFF',
      outlineW = 3,
    ) => {
      ctx.textAlign = align;
      ctx.textBaseline = baseline;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = Math.max(2, outlineW * 2 * s);
      ctx.strokeText(txt, x, y);
      ctx.fillStyle = color;
      ctx.fillText(txt, x, y);
    };

    // 1 & 2. Song title & difficulty (center top: y=30, gap=10, maxWidth=960)
    const titleSize = fitFontText(ctx, map.metadata.title, '700', '"Exo 2", "Onest", sans-serif', 140 * s, 40 * s, 960 * s);
    ctx.font = `700 ${Math.round(titleSize)}px "Exo 2", "Onest", sans-serif`;
    drawOutlined(map.metadata.title, px(960), py(30), 'center', 'top');

    const diffLabel = `[${map.metadata.version}]`;
    const diffSize = fitFontText(ctx, diffLabel, '700', '"Exo 2", "Onest", sans-serif', 70 * s, 30 * s, 960 * s);
    ctx.font = `700 ${Math.round(diffSize)}px "Exo 2", "Onest", sans-serif`;
    const diffY = py(30) + titleSize + 10 * s;
    drawOutlined(diffLabel, px(960), diffY, 'center', 'top');

    // 3. Username centered bottom (y = 1080 - 30 - size)
    const userSize = fitFontText(ctx, stats.playerName, '700', '"Exo 2", "Onest", sans-serif', 120 * s, 40 * s, 1720 * s);
    ctx.font = `700 ${Math.round(userSize)}px "Exo 2", "Onest", sans-serif`;
    drawOutlined(stats.playerName, px(960), py(1080 - 30) - userSize, 'center', 'top');

    // Center Circular Avatar: 450x450 centered at (735, 315)
    const avatarSize = 450 * s;
    const avatarX = px(735);
    const avatarY = py(315);
    drawAvatar(ctx, playerAvatarImg, onAssetReady, stats.playerName, avatarX, avatarY, avatarSize, avatarSize * 0.5);

    const sideSpacing = 30 * s;
    const vertSpacing = 60 * s;
    const sideCenterY = avatarY + avatarSize * 0.25;

    // Left block (Accuracy over Mods, right-aligned at avatarX - 30; Rank left of Mods with glow)
    const accModsSize = 115 * s;
    const leftBlockH = accModsSize * 2 + vertSpacing;
    const accY = sideCenterY - leftBlockH * 0.5;
    const modsY = accY + accModsSize + vertSpacing;
    const leftXEnd = avatarX - sideSpacing;

    ctx.font = `700 ${Math.round(accModsSize)}px "Exo 2", "Onest", sans-serif`;
    drawOutlined(accStr, leftXEnd, accY, 'right', 'top');
    drawOutlined(modStr, leftXEnd, modsY, 'right', 'top');
    const modsWidth = ctx.measureText(modStr).width;

    // Rank left of Mods with neon glow (Silver if HD/SH/XH)
    const useSilver =
      stats.gradeLetter.endsWith('H') ||
      ((stats.gradeLetter === 'S' || stats.gradeLetter === 'X') && settings.mods.includes('HD'));
    const rankColor = useSilver ? '#C0C0C0' : getGradeColor(stats.gradeLetter);
    const rankFontPx = 180 * s;
    ctx.save();
    ctx.font = `800 ${Math.round(rankFontPx)}px "Exo 2", "Onest", sans-serif`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.shadowColor = rankColor;
    ctx.shadowBlur = 22 * s;
    ctx.fillStyle = rankColor;
    const rankX = leftXEnd - modsWidth - 40 * s;
    const rankBottomY = modsY + accModsSize;
    ctx.fillText(gradeTxt, rankX, rankBottomY);
    ctx.fillText(gradeTxt, rankX, rankBottomY);
    ctx.restore();

    // Right block (PP over SR ★, and #1 below if global/top #1)
    const rightX = avatarX + avatarSize + sideSpacing;
    const ppText = `${ppRounded}PP`;
    const totalRightH = accModsSize * 2 + vertSpacing;
    const ppY = sideCenterY - totalRightH * 0.5;
    const srY = ppY + accModsSize + vertSpacing;

    ctx.font = `700 ${Math.round(accModsSize)}px "Exo 2", "Onest", sans-serif`;
    drawOutlined(ppText, rightX, ppY, 'left', 'top');

    const starNumText = stats.sr.toFixed(2);
    drawOutlined(starNumText, rightX, srY, 'left', 'top');
    const starNumW = ctx.measureText(starNumText).width;
    ctx.font = `700 ${Math.round(135 * s)}px "Exo 2", "Onest", sans-serif`;
    drawOutlined('★', rightX + starNumW + 8 * s, srY - 12 * s, 'left', 'top', '#FFD700');

    if (stats.leaderboardRank === 1) {
      ctx.font = `700 ${Math.round(accModsSize)}px "Exo 2", "Onest", sans-serif`;
      drawOutlined('#1', rightX, srY + accModsSize + vertSpacing, 'left', 'top');
    }

    // Top-left glowing gold FC when FC (x=50, y=30, size=300)
    if (isFc) {
      ctx.save();
      ctx.font = `800 ${Math.round(280 * s)}px "Exo 2", "Onest", sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(255, 255, 150, 0.85)';
      ctx.shadowBlur = 26 * s;
      ctx.fillStyle = '#FFD700';
      ctx.fillText('FC', px(50), py(30));
      ctx.fillText('FC', px(50), py(30));
      ctx.restore();
    }

    ctx.restore();
    return;
  }

  // Shared 1280x720 coordinate system for purnac501/osu-thumbnailer templates
  const s = Math.min(w / 1280, h / 720);
  const ox = (w - 1280 * s) * 0.5;
  const oy = (h - 720 * s) * 0.5;
  const px = (x: number) => ox + x * s;
  const py = (y: number) => oy + y * s;

  // --------------------------------------------------------------------------
  // 4. Showcase Title (purnac501/osu-thumbnailer showcase)
  // --------------------------------------------------------------------------
  if (style === 'osu-thumb-showcase') {
    drawThumbBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.42, 4, bgZoom);
    ctx.save();
    ctx.globalAlpha = enter;

    const accent = '#00F0FF';
    const titleUpper = map.metadata.title.toUpperCase();
    const titlePx = fitFontText(ctx, titleUpper, '800', '"Exo 2", "Teko", sans-serif', 142 * s, 48 * s, 1180 * s);
    ctx.font = `800 ${Math.round(titlePx)}px "Exo 2", "Teko", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Deep dark extrusion + soft shadow + white->accent vertical gradient
    for (let d = 6; d >= 1; d--) {
      ctx.fillStyle = '#06070C';
      ctx.fillText(titleUpper, w * 0.5, py(332) + d * 1.5 * s);
    }
    const tg = ctx.createLinearGradient(0, py(260), 0, py(400));
    tg.addColorStop(0, '#FFFFFF');
    tg.addColorStop(1, accent);
    ctx.fillStyle = tg;
    ctx.fillText(titleUpper, w * 0.5, py(332));

    ctx.fillStyle = '#D0DCD5';
    ctx.font = `700 ${Math.round(28 * s)}px "Onest", "Exo 2", sans-serif`;
    drawTruncated(
      ctx,
      `${map.metadata.artist}  ·  [${map.metadata.version}]  ·  ★ ${stats.sr.toFixed(2)}  ·  ${stats.bpm} BPM`,
      w * 0.5,
      py(456),
      1100 * s,
    );

    ctx.restore();
    return;
  }

  // --------------------------------------------------------------------------
  // 3. Adaptable (purnac501/osu-thumbnailer adaptable)
  // --------------------------------------------------------------------------
  if (style === 'osu-thumb-adaptable') {
    drawThumbBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.34, 6, bgZoom);
    ctx.save();
    ctx.globalAlpha = enter;

    const mint = '#55E6C1';
    const gold = '#FFEAA7';

    // Inner white border: inset 24, radius 18, stroke 2.5px rgba(255,255,255,0.45)
    roundRectPath(ctx, px(24), py(24), 1232 * s, 672 * s, 18 * s);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = Math.max(1.5, 2.5 * s);
    ctx.stroke();

    // Top-left circular avatar (52, 40, 60x60, r=30) + username pill (124, 42) + mods (124, 74)
    drawAvatar(ctx, playerAvatarImg, onAssetReady, stats.playerName, px(52), py(40), 60 * s, 30 * s, mint, 2.5 * s);

    ctx.font = `700 ${Math.round(20 * s)}px "Onest", sans-serif`;
    const uNameW = Math.min(240 * s, Math.max(110 * s, ctx.measureText(stats.playerName).width + 28 * s));
    roundRectPath(ctx, px(126), py(40), uNameW, 32 * s, 16 * s);
    ctx.fillStyle = 'rgba(18, 24, 20, 0.8)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 1.5 * s;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    drawTruncated(ctx, stats.playerName, px(140), py(57), uNameW - 28 * s);

    drawThumbMods(ctx, settings.mods, skin, onAssetReady, px(126), py(78), 28 * s, 6 * s, 6 * s);

    // Top-right StarRating pill (right-aligned near 1228, y=40)
    const srPillTxt = `★ ${stats.sr.toFixed(2)}`;
    ctx.font = `700 ${Math.round(24 * s)}px "Exo 2", sans-serif`;
    const srW = ctx.measureText(srPillTxt).width + 38 * s;
    roundRectPath(ctx, px(1228) - srW, py(40), srW, 42 * s, 16 * s);
    ctx.fillStyle = 'rgba(18, 24, 20, 0.8)';
    ctx.fill();
    ctx.strokeStyle = '#FFD166';
    ctx.lineWidth = 2 * s;
    ctx.stroke();
    ctx.fillStyle = '#FFFDF9';
    ctx.textAlign = 'center';
    ctx.fillText(srPillTxt, px(1228) - srW * 0.5, py(62));

    // Left vertical highlight block: Status pill (52, 350), Huge Gradient PP (52, 412), Map Title (52, 540), Acc/Rank pills (52, 636)
    const stCol = stats.missCount > 0 ? '#FF5252' : mint;
    ctx.font = `700 ${Math.round(30 * s)}px "Exo 2", sans-serif`;
    const stW = ctx.measureText(statusText).width + 40 * s;
    roundRectPath(ctx, px(52), py(348), stW, 46 * s, 16 * s);
    ctx.fillStyle = 'rgba(18, 24, 20, 0.8)';
    ctx.fill();
    ctx.strokeStyle = stCol;
    ctx.lineWidth = 2 * s;
    ctx.stroke();
    ctx.fillStyle = stCol;
    ctx.textAlign = 'center';
    ctx.fillText(statusText, px(52) + stW * 0.5, py(372));

    // Huge gradient PP (112px, #FFEAA7 -> #55E6C1 -> #10AC84, shadow -4,8 #101612, stroke 3.5px)
    const ppLabel = `${ppRounded}${stats.ppUnit}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `800 ${Math.round(110 * s)}px "Exo 2", "Onest", sans-serif`;
    ctx.fillStyle = '#101612';
    ctx.fillText(ppLabel, px(48), py(418));
    const ppGrad = ctx.createLinearGradient(px(52), py(410), px(52), py(520));
    ppGrad.addColorStop(0, '#FFEAA7');
    ppGrad.addColorStop(0.55, '#55E6C1');
    ppGrad.addColorStop(1, '#10AC84');
    ctx.lineWidth = Math.max(2, 3.5 * s);
    ctx.strokeStyle = '#101612';
    ctx.strokeText(ppLabel, px(52), py(410));
    ctx.fillStyle = ppGrad;
    ctx.fillText(ppLabel, px(52), py(410));

    // Map Title
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(42 * s)}px "Exo 2", "Onest", sans-serif`;
    drawTruncated(ctx, `${map.metadata.title} [${map.metadata.version}]`, px(52), py(542), 1160 * s);

    // Bottom pills: Accuracy & #1
    ctx.font = `700 ${Math.round(24 * s)}px "Exo 2", sans-serif`;
    const accW = ctx.measureText(accStr).width + 40 * s;
    roundRectPath(ctx, px(52), py(626), accW, 42 * s, 16 * s);
    ctx.fillStyle = 'rgba(18, 24, 20, 0.8)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 2 * s;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(accStr, px(52) + accW * 0.5, py(648));

    const rkW = ctx.measureText(rankBadge).width + 36 * s;
    roundRectPath(ctx, px(52) + accW + 14 * s, py(626), rkW, 42 * s, 16 * s);
    ctx.fillStyle = 'rgba(18, 24, 20, 0.8)';
    ctx.fill();
    ctx.strokeStyle = gold;
    ctx.stroke();
    ctx.fillStyle = gold;
    ctx.fillText(rankBadge, px(52) + accW + 14 * s + rkW * 0.5, py(648));

    ctx.restore();
    return;
  }

  // --------------------------------------------------------------------------
  // 2. Cute / Glass (purnac501/osu-thumbnailer cute)
  // --------------------------------------------------------------------------
  if (style === 'osu-thumb-cute') {
    drawThumbBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.44, 10, bgZoom);
    ctx.save();
    ctx.globalAlpha = enter;

    const gold = '#FFD166';
    const rose = '#FF6584';

    // Top-left avatar (60, 52, 120x120, r=24) + username (200, 60) + mods (200, 128)
    drawAvatar(ctx, playerAvatarImg, onAssetReady, stats.playerName, px(60), py(52), 120 * s, 24 * s, rose, 2.5 * s);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(46 * s)}px "Exo 2", "Onest", sans-serif`;
    drawTruncated(ctx, stats.playerName, px(200), py(58), 380 * s);
    drawThumbMods(ctx, settings.mods, skin, onAssetReady, px(200), py(124), 40 * s, 6 * s, 8 * s);

    // Top-center Star Notch + Stars (555, 0) -> Stars pill
    roundRectPath(ctx, px(555), py(0), 170 * s, 86 * s, [0, 0, 22 * s, 22 * s]);
    ctx.fillStyle = '#3699F3';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(28 * s)}px "Exo 2", sans-serif`;
    ctx.fillText(`★ ${stats.sr.toFixed(2)}`, px(640), py(44));

    // Top-right Leaderboard #1 (960..1220, y=66) & Accuracy (y=112)
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = gold;
    ctx.font = `700 ${Math.round(38 * s)}px "Exo 2", sans-serif`;
    ctx.fillText(rankBadge, px(1220), py(62));

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(58 * s)}px "Exo 2", sans-serif`;
    ctx.fillText(accStr, px(1220), py(108));

    // Centered frosted glass card (x=30, y=185, w=1220, h=275, r=24)
    roundRectPath(ctx, px(30), py(185), 1220 * s, 275 * s, 24 * s);
    ctx.fillStyle = 'rgba(10, 8, 14, 0.56)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(184, 184, 184, 0.45)';
    ctx.lineWidth = Math.max(1.5, 1.5 * s);
    ctx.stroke();

    drawFourPointSparkle(ctx, px(118), py(232), 11 * s, rose, 0.65);
    drawFourPointSparkle(ctx, px(1162), py(418), 11 * s, rose, 0.65);

    // Inside card: Left Grade (70..350), Center glowing PP (350..930), Right FC/Miss (930..1190)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = getGradeColor(stats.gradeLetter);
    ctx.font = `800 ${Math.round(182 * s)}px "Exo 2", sans-serif`;
    ctx.fillText(gradeTxt, px(210), py(328));

    ctx.save();
    ctx.shadowColor = 'rgba(255, 101, 132, 0.45)';
    ctx.shadowBlur = 18 * s;
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `800 ${Math.round(134 * s)}px "Exo 2", sans-serif`;
    ctx.fillText(`${ppRounded}${stats.ppUnit}`, px(640), py(326));
    ctx.restore();

    ctx.fillStyle = stats.missCount > 0 ? '#FF5252' : '#55E6C1';
    ctx.font = `800 ${Math.round(138 * s)}px "Exo 2", sans-serif`;
    ctx.fillText(statusText, px(1060), py(326));

    // Below card: Artist (y=486), Title (y=528), BadgeRow (y=612)
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#E2E8F0';
    ctx.font = `600 ${Math.round(28 * s)}px "Onest", sans-serif`;
    drawTruncated(ctx, map.metadata.artist, w * 0.5, py(482), 1080 * s);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(52 * s)}px "Exo 2", "Onest", sans-serif`;
    drawTruncated(ctx, map.metadata.title, w * 0.5, py(524), 1140 * s);

    // Badge row at y=612: Combo, Difficulty, BPM
    const badges = [
      { t: `${stats.maxCombo}x`, col: '#FFFFFF' },
      { t: map.metadata.version.toUpperCase(), col: '#FFFFFF' },
      { t: `${stats.bpm} BPM`, col: '#FFFFFF' },
    ];
    ctx.font = `700 ${Math.round(22 * s)}px "Onest", sans-serif`;
    const bwList = badges.map((b) => Math.min(480 * s, Math.max(120 * s, ctx.measureText(b.t).width + 48 * s)));
    const rowTotalW = bwList.reduce((a, b) => a + b, 0) + 48 * s;
    let bx = w * 0.5 - rowTotalW * 0.5;
    for (let i = 0; i < badges.length; i++) {
      roundRectPath(ctx, bx, py(608), bwList[i], 48 * s, 14 * s);
      ctx.fillStyle = 'rgba(10, 8, 14, 0.72)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1.5 * s;
      ctx.stroke();
      ctx.fillStyle = badges[i].col;
      ctx.textBaseline = 'middle';
      drawTruncated(ctx, badges[i].t, bx + bwList[i] * 0.5, py(633), bwList[i] - 24 * s);
      bx += bwList[i] + 24 * s;
    }

    ctx.restore();
    return;
  }

  // --------------------------------------------------------------------------
  // 1. Reference / Classic (purnac501/osu-thumbnailer reference - default)
  // --------------------------------------------------------------------------
  drawThumbBackground(ctx, w, h, bgImage, blurredBgCanvas, 0.48, 8, bgZoom);
  ctx.save();
  ctx.globalAlpha = enter;

  // Top panel: x=14, y=12, w=1252, h=244, r=26, background image + gradient overlay + border rgba(190,190,190,0.85) 4px
  ctx.save();
  roundRectPath(ctx, px(14), py(12), 1252 * s, 244 * s, 26 * s);
  ctx.clip();
  drawCoverImage(ctx, bgImage, px(14), py(12), 1252 * s, 244 * s, 1.35);
  const tpGrad = ctx.createLinearGradient(0, py(12), 0, py(256));
  tpGrad.addColorStop(0, 'rgba(20, 14, 15, 0.28)');
  tpGrad.addColorStop(0.5, 'rgba(20, 14, 15, 0.52)');
  tpGrad.addColorStop(1, 'rgba(20, 14, 15, 0.90)');
  ctx.fillStyle = tpGrad;
  ctx.fillRect(px(14), py(12), 1252 * s, 244 * s);
  ctx.restore();

  roundRectPath(ctx, px(14), py(12), 1252 * s, 244 * s, 26 * s);
  ctx.strokeStyle = 'rgba(190, 190, 190, 0.85)';
  ctx.lineWidth = Math.max(2, 4 * s);
  ctx.stroke();

  // Status FC / 2X at (112, 38)
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const stColor = stats.missCount > 0 ? '#FF355A' : '#F5A83C';
  ctx.shadowColor = stColor;
  ctx.shadowBlur = 18 * s;
  ctx.fillStyle = stColor;
  ctx.font = `700 ${Math.round((stats.missCount > 0 ? 142 : 168) * s)}px "Exo 2", sans-serif`;
  ctx.fillText(statusText, px(92), py(32));
  ctx.restore();

  // Star Notch hanging tab at (415, 12, w=170, h=86)
  roundRectPath(ctx, px(415), py(12), 170 * s, 86 * s, [0, 0, 22 * s, 22 * s]);
  ctx.fillStyle = '#3699F3';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.round(22 * s)}px "Exo 2", sans-serif`;
  ctx.fillText('RANKED', px(500), py(56));

  // StarRating at (598, 34): #4FA8E8 ★ 8.45
  ctx.save();
  ctx.shadowColor = 'rgba(79, 168, 232, 0.6)';
  ctx.shadowBlur = 12 * s;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#4FA8E8';
  ctx.font = `700 ${Math.round(80 * s)}px "Exo 2", sans-serif`;
  ctx.fillText(`★${stats.sr.toFixed(2)}`, px(598), py(36));
  ctx.restore();

  // PP right-aligned at (805..1235, y=40)
  ctx.save();
  ctx.shadowColor = 'rgba(255, 255, 255, 0.45)';
  ctx.shadowBlur = 14 * s;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(118 * s)}px "Exo 2", sans-serif`;
  ctx.fillText(`${ppRounded}${stats.ppUnit}`, px(1235), py(40));
  ctx.restore();

  // Overlapped badgeRow at y=230: Combo left (radius 33,12,12,33), Diff center (radius 12), BPM right (radius 12,33,33,12)
  const badgeH = 62 * s;
  const badgeY = py(226);
  ctx.font = `700 ${Math.round(24 * s)}px "Onest", "Exo 2", sans-serif`;
  const comboTxt = `${stats.maxCombo}x`;
  const diffTxt = map.metadata.version.toUpperCase();
  const bpmTxt = `${stats.bpm} BPM`;
  const comboW = Math.max(152 * s, Math.min(280 * s, ctx.measureText(comboTxt).width + 52 * s));
  const diffW = Math.max(220 * s, Math.min(540 * s, ctx.measureText(diffTxt).width + 80 * s));
  const bpmW = Math.max(180 * s, Math.min(280 * s, ctx.measureText(bpmTxt).width + 56 * s));

  const drawBadge = (bx: number, bw: number, rad: number | [number, number, number, number], text: string) => {
    roundRectPath(ctx, bx, badgeY, bw, badgeH, rad);
    ctx.fillStyle = '#141418';
    ctx.fill();
    ctx.strokeStyle = 'rgba(184, 184, 184, 0.65)';
    ctx.lineWidth = Math.max(1.5, 2 * s);
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawTruncated(ctx, text, bx + bw * 0.5, badgeY + badgeH * 0.52, bw - 32 * s);
  };

  drawBadge(px(48), comboW, [31 * s, 12 * s, 12 * s, 31 * s], comboTxt);
  drawBadge(w * 0.5 - diffW * 0.5, diffW, 12 * s, diffTxt);
  drawBadge(px(1232) - bpmW, bpmW, [12 * s, 31 * s, 31 * s, 12 * s], bpmTxt);

  // Map Title centered at (140, 302, w=1000, h=110)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const rTitlePx = fitFontText(ctx, map.metadata.title, '700', '"Exo 2", "Onest", sans-serif', 68 * s, 32 * s, 1000 * s);
  ctx.font = `700 ${Math.round(rTitlePx)}px "Exo 2", "Onest", sans-serif`;
  ctx.fillStyle = '#FFFFFF';
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 12 * s;
  ctx.fillText(map.metadata.title, w * 0.5, py(356));
  ctx.shadowBlur = 0;

  // Giant Grade at left (82, 350 -> center 184, 530)
  ctx.save();
  ctx.shadowColor = 'rgba(255, 255, 255, 0.35)';
  ctx.shadowBlur = 22 * s;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = getGradeColor(stats.gradeLetter);
  ctx.font = `800 ${Math.round(238 * s)}px "Exo 2", sans-serif`;
  ctx.fillText(gradeTxt, px(188), py(528));
  ctx.restore();

  // Accuracy right-aligned at (300..530, y=424) & #1 at (530, y=522)
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(64 * s)}px "Exo 2", sans-serif`;
  ctx.fillText(accStr, px(530), py(430));

  ctx.fillStyle = '#F5A83C';
  ctx.font = `700 ${Math.round(54 * s)}px "Exo 2", sans-serif`;
  ctx.fillText(rankBadge, px(530), py(522));

  // Centered square avatar (566, 420, 152x152, r=10)
  drawAvatar(
    ctx,
    playerAvatarImg,
    onAssetReady,
    stats.playerName,
    px(566),
    py(420),
    152 * s,
    10 * s,
    'rgba(255,255,255,0.22)',
    2 * s,
  );

  // Username panel (738, 418, 506x82, r=12, leftAccent 14px)
  roundRectPath(ctx, px(738), py(418), 506 * s, 82 * s, 12 * s);
  const upGrad = ctx.createLinearGradient(0, py(418), 0, py(500));
  upGrad.addColorStop(0, 'rgba(73, 64, 65, 0.88)');
  upGrad.addColorStop(1, 'rgba(50, 39, 40, 0.78)');
  ctx.fillStyle = upGrad;
  ctx.fill();

  roundRectPath(ctx, px(738), py(418), 14 * s, 82 * s, [12 * s, 0, 0, 12 * s]);
  ctx.fillStyle = 'rgba(129, 124, 124, 0.9)';
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.round(46 * s)}px "Exo 2", "Onest", sans-serif`;
  drawTruncated(ctx, stats.playerName, px(768), py(460), 456 * s);

  // Overlapped Mod list below username (750, 514, size 72, gap -6)
  drawThumbMods(ctx, settings.mods, skin, onAssetReady, px(750), py(514), 68 * s, -6 * s, 12 * s);

  // Bottom message strip (centered at y=632)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#E2E8F0';
  ctx.font = `600 ${Math.round(28 * s)}px "Onest", sans-serif`;
  drawTruncated(
    ctx,
    `${map.metadata.artist}  ·  Mapped by ${map.metadata.creator}`,
    w * 0.5,
    py(634),
    1040 * s,
  );

  ctx.restore();
}

export function exportPlayThumbnailPngDataUrl(
  tc: Omit<PlayThumbnailContext, 'ctx' | 'w' | 'h' | 'prog'>,
  width = 1920,
  height = 1080,
): string | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  renderPlayThumbnail({
    ...tc,
    ctx,
    w: width,
    h: height,
    prog: 1,
  });
  return canvas.toDataURL('image/png');
}
