import type { SkinAssets, SkinJsonConfig, SkinPresetId, SkinPresetMeta } from '../types/osu';

interface PresetDefinition extends SkinPresetMeta {
  config: SkinJsonConfig;
  style: {
    ringWidth: number;
    innerFillAlpha: number;
    innerDarkHex: string;
    overlayGlow: boolean;
    overlayColor: string;
    approachWidth: number;
    cursorRadius: number;
    cursorRingWidth: number;
    cursorFill: string;
    cursorStroke: string;
    cursorGlow: string;
    cursorTrailColor: string;
    followColor: string;
    digitColor: string;
    digitStroke: string;
  };
}

const PRESET_DEFS: PresetDefinition[] = [
  {
    id: 'procedural',
    name: 'Studio Vector',
    subtitle: 'Pastel vector',
    colors: ['#F4A9C4', '#8FD3E8', '#F2D69B', '#B8B5F5'],
    ringColor: '#FFFFFF',
    cursorColor: '#F4A9C4',
    config: {
      name: 'Studio Vector',
      author: 'Studio',
      cursorRotate: false,
      cursorExpand: true,
      comboColors: ['#F4A9C4', '#8FD3E8', '#F2D69B', '#B8B5F5'],
      sliderFollowComboColor: true,
      sliderBodyBaseAlpha: 0.72,
      sliderHintEnable: true,
      sliderHintAlpha: 0.28,
      sliderHintWidth: 2.5,
      sliderHintShowMinLength: 260,
    },
    style: {
      ringWidth: 9,
      innerFillAlpha: 0.9,
      innerDarkHex: '#18141A',
      overlayGlow: false,
      overlayColor: '#FFFFFF',
      approachWidth: 5,
      cursorRadius: 20,
      cursorRingWidth: 4,
      cursorFill: '#F4A9C4',
      cursorStroke: '#FFFFFF',
      cursorGlow: 'rgba(244,169,196,0.45)',
      cursorTrailColor: '#F4A9C4',
      followColor: '#F4A9C4',
      digitColor: '#FFFFFF',
      digitStroke: 'rgba(0,0,0,0.45)',
    },
  },
  {
    id: 'preset-mono',
    name: 'Monochrome Pro',
    subtitle: 'Crisp minimalism',
    colors: ['#E8ECF2', '#B9C4D4', '#FFFFFF', '#94A3B8'],
    ringColor: '#FFFFFF',
    cursorColor: '#FFFFFF',
    config: {
      name: 'Monochrome Pro',
      author: 'Built-in',
      cursorRotate: false,
      cursorExpand: false,
      cursorSize: 0.92,
      comboColors: ['#E8ECF2', '#B9C4D4', '#FFFFFF', '#94A3B8'],
      sliderFollowComboColor: false,
      sliderBodyColor: '#0A0D12',
      sliderBorderColor: '#DCE3EC',
      sliderBodyBaseAlpha: 0.76,
      sliderHintEnable: true,
      sliderHintAlpha: 0.22,
      sliderHintWidth: 2,
      sliderHintShowMinLength: 280,
      hitCircleOverlap: 2,
    },
    style: {
      ringWidth: 8,
      innerFillAlpha: 0.85,
      innerDarkHex: '#0F1115',
      overlayGlow: false,
      overlayColor: '#FFFFFF',
      approachWidth: 4,
      cursorRadius: 15,
      cursorRingWidth: 4,
      cursorFill: '#FFFFFF',
      cursorStroke: '#E2E8F0',
      cursorGlow: 'rgba(255,255,255,0.35)',
      cursorTrailColor: '#CBD5E1',
      followColor: '#FFFFFF',
      digitColor: '#FFFFFF',
      digitStroke: 'rgba(0,0,0,0.6)',
    },
  },
  {
    id: 'preset-cyan',
    name: 'Rafis Cyan',
    subtitle: 'High-contrast HDDT',
    colors: ['#38BDF8', '#22D3EE', '#818CF8', '#E0F2FE'],
    ringColor: '#E0F2FE',
    cursorColor: '#38BDF8',
    config: {
      name: 'Rafis Cyan',
      author: 'Built-in',
      cursorRotate: false,
      cursorExpand: true,
      cursorSize: 0.95,
      comboColors: ['#38BDF8', '#22D3EE', '#818CF8', '#E0F2FE'],
      sliderFollowComboColor: false,
      sliderBodyColor: '#07131D',
      sliderBorderColor: '#7DD3FC',
      sliderBodyBaseAlpha: 0.74,
      sliderHintEnable: true,
      sliderHintAlpha: 0.26,
      sliderHintWidth: 2.2,
      sliderHintShowMinLength: 240,
      hitCircleOverlap: 2,
    },
    style: {
      ringWidth: 9,
      innerFillAlpha: 0.92,
      innerDarkHex: '#091522',
      overlayGlow: true,
      overlayColor: '#E0F2FE',
      approachWidth: 4.5,
      cursorRadius: 18,
      cursorRingWidth: 4.5,
      cursorFill: '#E0F2FE',
      cursorStroke: '#38BDF8',
      cursorGlow: 'rgba(56,189,248,0.65)',
      cursorTrailColor: '#22D3EE',
      followColor: '#38BDF8',
      digitColor: '#FFFFFF',
      digitStroke: 'rgba(4,22,40,0.72)',
    },
  },
  {
    id: 'preset-whitecat',
    name: 'WhiteCat Gold',
    subtitle: 'Thin rings',
    colors: ['#FDE68A', '#FCA5A5', '#93C5FD', '#FFFFFF'],
    ringColor: '#FFFFFF',
    cursorColor: '#FDE047',
    config: {
      name: 'WhiteCat Gold',
      author: 'Built-in',
      cursorRotate: false,
      cursorExpand: false,
      cursorSize: 0.88,
      comboColors: ['#FDE68A', '#FCA5A5', '#93C5FD', '#FFFFFF'],
      sliderFollowComboColor: false,
      sliderBodyColor: '#0B0B0D',
      sliderBorderColor: '#D4D4D8',
      sliderBodyBaseAlpha: 0.76,
      sliderHintEnable: false,
      hitCircleOverlap: 3,
    },
    style: {
      ringWidth: 6.5,
      innerFillAlpha: 0.95,
      innerDarkHex: '#121215',
      overlayGlow: false,
      overlayColor: '#FAFAFA',
      approachWidth: 3.8,
      cursorRadius: 14,
      cursorRingWidth: 3.5,
      cursorFill: '#FDE047',
      cursorStroke: '#FFFFFF',
      cursorGlow: 'rgba(253,224,71,0.55)',
      cursorTrailColor: '#FDE68A',
      followColor: '#FDE047',
      digitColor: '#FFFFFF',
      digitStroke: 'rgba(0,0,0,0.65)',
    },
  },
  {
    id: 'preset-sakura',
    name: 'Sakura Neon',
    subtitle: 'Bright neon',
    colors: ['#FF6BA6', '#C084FC', '#38BDF8', '#FDA4AF'],
    ringColor: '#FFF1F5',
    cursorColor: '#FF6BA6',
    config: {
      name: 'Sakura Neon',
      author: 'Built-in',
      cursorRotate: true,
      cursorExpand: true,
      cursorSize: 1.0,
      comboColors: ['#FF6BA6', '#C084FC', '#38BDF8', '#FDA4AF'],
      sliderFollowComboColor: true,
      sliderBodyColor: '#160B16',
      sliderBorderColor: '#FFC1DC',
      sliderBodyBaseAlpha: 0.68,
      sliderHintEnable: true,
      sliderHintAlpha: 0.34,
      sliderHintWidth: 2.5,
      sliderHintShowMinLength: 220,
      hitCircleOverlap: 2,
    },
    style: {
      ringWidth: 9.5,
      innerFillAlpha: 0.88,
      innerDarkHex: '#1A0C1B',
      overlayGlow: true,
      overlayColor: '#FFE4EE',
      approachWidth: 4.5,
      cursorRadius: 19,
      cursorRingWidth: 4.5,
      cursorFill: '#FFE4EE',
      cursorStroke: '#FF6BA6',
      cursorGlow: 'rgba(255,107,166,0.7)',
      cursorTrailColor: '#FF6BA6',
      followColor: '#FF8FC0',
      digitColor: '#FFFFFF',
      digitStroke: 'rgba(40,0,28,0.65)',
    },
  },
  {
    id: 'preset-mint',
    name: 'Mint Flat',
    subtitle: 'Clean flat',
    colors: ['#34D399', '#2DD4BF', '#A7F3D0', '#60A5FA'],
    ringColor: '#ECFDF5',
    cursorColor: '#34D399',
    config: {
      name: 'Mint Flat',
      author: 'Built-in',
      cursorRotate: false,
      cursorExpand: true,
      cursorSize: 0.9,
      comboColors: ['#34D399', '#2DD4BF', '#A7F3D0', '#60A5FA'],
      sliderFollowComboColor: false,
      sliderBodyColor: '#071412',
      sliderBorderColor: '#99F6E4',
      sliderBodyBaseAlpha: 0.72,
      sliderHintEnable: true,
      sliderHintAlpha: 0.25,
      sliderHintWidth: 2,
      sliderHintShowMinLength: 260,
      hitCircleOverlap: 2,
    },
    style: {
      ringWidth: 7.5,
      innerFillAlpha: 0.9,
      innerDarkHex: '#0A1A17',
      overlayGlow: false,
      overlayColor: '#ECFDF5',
      approachWidth: 4,
      cursorRadius: 16,
      cursorRingWidth: 4,
      cursorFill: '#6EE7B7',
      cursorStroke: '#ECFDF5',
      cursorGlow: 'rgba(52,211,153,0.5)',
      cursorTrailColor: '#2DD4BF',
      followColor: '#34D399',
      digitColor: '#FFFFFF',
      digitStroke: 'rgba(4,28,22,0.7)',
    },
  },
];

export const BUILTIN_SKIN_PRESETS: SkinPresetMeta[] = PRESET_DEFS.map((p) => ({
  id: p.id,
  name: p.name,
  subtitle: p.subtitle,
  colors: p.colors,
  ringColor: p.ringColor,
  cursorColor: p.cursorColor,
}));

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

async function canvasToBitmap(canvas: HTMLCanvasElement): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(canvas);
    } catch {
      // Fallback below
    }
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.src = canvas.toDataURL('image/png');
  });
}

function drawJudgmentSprite(
  ctx: CanvasRenderingContext2D,
  label: string,
  fill: string,
  glow: string,
) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.font = '800 58px "Onest", "Montserrat", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = glow;
  ctx.shadowBlur = 16;
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.strokeText(label, w * 0.5, h * 0.5);
  ctx.fillStyle = fill;
  ctx.fillText(label, w * 0.5, h * 0.5);
  ctx.restore();
}

export function isBuiltinPresetId(id: string): id is SkinPresetId {
  return PRESET_DEFS.some((p) => p.id === id);
}

/**
 * Generates a crisp, ready-to-render built-in skin with baked ImageBitmap textures
 * (zero network wait, 100% deterministic look for every preset).
 */
export async function buildPresetSkin(id: SkinPresetId): Promise<SkinAssets> {
  const def = PRESET_DEFS.find((p) => p.id === id) ?? PRESET_DEFS[0];

  // Keep 'procedural' lightweight with pure vector rendering if desired
  if (def.id === 'procedural') {
    return {
      id: def.id,
      name: def.name,
      source: 'procedural',
      config: { ...def.config },
      images: {},
      sounds: {},
      loadedImageCount: 0,
      loadedSoundCount: 0,
    };
  }

  const s = def.style;
  const images: Record<string, ImageBitmap | HTMLImageElement> = {};
  const imageScales: Record<string, 1 | 2> = {};

  const put = async (key: string, canvas: HTMLCanvasElement, scale: 1 | 2 = 2) => {
    images[key] = await canvasToBitmap(canvas);
    imageScales[key] = scale;
  };

  // 1. hitcircle (white-tinted inner circle so renderer multiplies comboColor cleanly)
  {
    const [c, ctx] = makeCanvas(256, 256);
    const g = ctx.createRadialGradient(128, 128, 16, 128, 128, 118);
    g.addColorStop(0, `rgba(255,255,255,${s.innerFillAlpha})`);
    g.addColorStop(0.76, `rgba(235,235,240,${s.innerFillAlpha})`);
    g.addColorStop(0.96, `rgba(210,210,220,${Math.min(1, s.innerFillAlpha + 0.05)})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(128, 128, 116, 0, Math.PI * 2);
    ctx.fill();

    // Subtle recessed center for readability on high-contrast skins
    if (def.id === 'preset-whitecat' || def.id === 'preset-mono') {
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.beginPath();
      ctx.arc(128, 128, 116 - s.ringWidth * 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
    await put('hitcircle', c, 2);
  }

  // 2. hitcircleoverlay (sharp crisp ring)
  {
    const [c, ctx] = makeCanvas(256, 256);
    const r = 114 - s.ringWidth;
    ctx.save();
    if (s.overlayGlow) {
      ctx.shadowColor = def.colors[0];
      ctx.shadowBlur = 14;
    }
    ctx.strokeStyle = s.overlayColor;
    ctx.lineWidth = s.ringWidth * 2;
    ctx.beginPath();
    ctx.arc(128, 128, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    await put('hitcircleoverlay', c, 2);
  }

  // 3. approachcircle
  {
    const [c, ctx] = makeCanvas(256, 256);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = s.approachWidth * 2;
    ctx.beginPath();
    ctx.arc(128, 128, 116, 0, Math.PI * 2);
    ctx.stroke();
    await put('approachcircle', c, 2);
  }

  // 4. cursor
  {
    const [c, ctx] = makeCanvas(128, 128);
    ctx.save();
    ctx.shadowColor = s.cursorGlow;
    ctx.shadowBlur = 16;
    ctx.fillStyle = s.cursorFill;
    ctx.beginPath();
    ctx.arc(64, 64, s.cursorRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = s.cursorStroke;
    ctx.lineWidth = s.cursorRingWidth;
    ctx.beginPath();
    ctx.arc(64, 64, s.cursorRadius + 2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    await put('cursor', c, 2);
  }

  // 5. cursormiddle
  {
    const [c, ctx] = makeCanvas(64, 64);
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(32, 32, 5, 0, Math.PI * 2);
    ctx.fill();
    await put('cursormiddle', c, 2);
  }

  // 6. cursortrail
  {
    const [c, ctx] = makeCanvas(96, 96);
    const g = ctx.createRadialGradient(48, 48, 2, 48, 48, 36);
    g.addColorStop(0, s.cursorTrailColor);
    g.addColorStop(0.45, `${s.cursorTrailColor}88`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(48, 48, 36, 0, Math.PI * 2);
    ctx.fill();
    await put('cursortrail', c, 2);
  }

  // 7. sliderfollowcircle
  {
    const [c, ctx] = makeCanvas(256, 256);
    ctx.fillStyle = `${s.followColor}1F`;
    ctx.beginPath();
    ctx.arc(128, 128, 108, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = s.followColor;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(128, 128, 108, 0, Math.PI * 2);
    ctx.stroke();
    await put('sliderfollowcircle', c, 2);
  }

  // 8. reversearrow
  {
    const [c, ctx] = makeCanvas(128, 128);
    ctx.save();
    ctx.translate(64, 64);
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(28, 0);
    ctx.lineTo(-10, -24);
    ctx.lineTo(-2, -8);
    ctx.lineTo(-28, -8);
    ctx.lineTo(-28, 8);
    ctx.lineTo(-2, 8);
    ctx.lineTo(-10, 24);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.restore();
    await put('reversearrow', c, 2);
  }

  // 9. default-0..9 combo digits
  for (let d = 0; d <= 9; d++) {
    const [c, ctx] = makeCanvas(96, 128);
    ctx.font = '700 84px "Montserrat", "Onest", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 8;
    ctx.strokeStyle = s.digitStroke;
    ctx.strokeText(String(d), 48, 66);
    ctx.fillStyle = s.digitColor;
    ctx.fillText(String(d), 48, 66);
    await put(`default-${d}`, c, 2);
  }

  // 10. hit judgements (100, 50, 0; crisp 300 transparent-ish minimal flash)
  {
    const [c, ctx] = makeCanvas(180, 96);
    drawJudgmentSprite(ctx, '300', '#7DD3FC', 'rgba(56,189,248,0.65)');
    await put('hit300', c, 2);
  }
  {
    const [c, ctx] = makeCanvas(180, 96);
    drawJudgmentSprite(ctx, '100', '#4ADE80', 'rgba(74,222,128,0.65)');
    await put('hit100', c, 2);
  }
  {
    const [c, ctx] = makeCanvas(180, 96);
    drawJudgmentSprite(ctx, '50', '#FACC15', 'rgba(250,204,21,0.6)');
    await put('hit50', c, 2);
  }
  {
    const [c, ctx] = makeCanvas(128, 128);
    ctx.save();
    ctx.strokeStyle = '#FB7185';
    ctx.shadowColor = 'rgba(251,113,133,0.7)';
    ctx.shadowBlur = 14;
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(34, 34);
    ctx.lineTo(94, 94);
    ctx.moveTo(94, 34);
    ctx.lineTo(34, 94);
    ctx.stroke();
    ctx.restore();
    await put('hit0', c, 2);
  }

  return {
    id: def.id,
    name: def.name,
    source: 'procedural',
    config: { ...def.config },
    images,
    imageScales,
    sounds: {},
    loadedImageCount: Object.keys(images).length,
    loadedSoundCount: 0,
  };
}
