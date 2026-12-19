import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { AudioEngine } from './audioEngine';
import { OsuReplayRenderer } from './renderer';
import type {
  BeatmapData,
  RenderJobState,
  RenderSettings,
  ReplayData,
  SkinAssets,
} from '../types/osu';

function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'replay';
}

export function getExportDimensions(settings: RenderSettings): { width: number; height: number } {
  const baseH = settings.exportHeight || 1080;
  if (settings.exportAspect === '4:3') {
    const w = Math.round((baseH * 4) / 3);
    return { width: w - (w % 2), height: baseH - (baseH % 2) };
  }
  if (settings.exportAspect === '9:16') {
    const h = settings.exportHeight >= 1080 ? 1920 : 1280;
    const w = settings.exportHeight >= 1080 ? 1080 : 720;
    return { width: w, height: h };
  }
  const w = Math.round((baseH * 16) / 9);
  return { width: w - (w % 2), height: baseH - (baseH % 2) };
}

async function detectWebCodecsSupport(width: number, height: number, fps: number, bitrateBps: number, wantAudio: boolean): Promise<{
  videoSupported: boolean;
  videoCodec: string;
  audioSupported: boolean;
}> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return { videoSupported: false, videoCodec: '', audioSupported: false };
  }

  const videoCandidates = ['avc1.640028', 'avc1.4d002a', 'avc1.42001f'];
  let videoCodec = '';
  for (const codec of videoCandidates) {
    try {
      const check = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate: bitrateBps,
        framerate: fps,
      });
      if (check.supported) {
        videoCodec = codec;
        break;
      }
    } catch {
      continue;
    }
  }

  let audioSupported = false;
  if (wantAudio && typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined') {
    try {
      const check = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 192_000,
      });
      audioSupported = Boolean(check.supported);
    } catch {
      audioSupported = false;
    }
  }

  return {
    videoSupported: Boolean(videoCodec),
    videoCodec,
    audioSupported,
  };
}

function chooseWebmMimeType(): string {
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return 'video/webm';
}

export interface ExportOptions {
  map: BeatmapData;
  replay: ReplayData | null;
  skin: SkinAssets;
  settings: RenderSettings;
  audioEngine: AudioEngine;
  signal: AbortSignal;
  onProgress: (state: RenderJobState) => void;
}

/**
 * Exports a genuine downloadable MP4 (WebCodecs frame-accurate offline render)
 * or WebM (MediaRecorder real-time fallback) video with mixed audio & hitsounds.
 */
export async function exportReplayVideo(opts: ExportOptions): Promise<RenderJobState> {
  const { map, replay, skin, settings, audioEngine, signal, onProgress } = opts;
  const { width, height } = getExportDimensions(settings);
  const fps = settings.exportFps;
  const bitrateBps = Math.max(2_000_000, Math.min(40_000_000, settings.exportBitrateMbps * 1_000_000));
  const speed =
    settings.mods.includes('DT') || settings.mods.includes('NC')
      ? 1.5
      : settings.mods.includes('HT')
        ? 0.75
        : 1.0;

  const durationMapMs = Math.max(3000, map.metadata.duration);
  const outputDurationSec = durationMapMs / 1000 / speed;
  const totalFrames = Math.max(1, Math.ceil(outputDurationSec * fps));
  const baseName = sanitizeFilename(
    `${map.metadata.artist} - ${map.metadata.title} [${map.metadata.version}]${
      settings.useReplay && replay ? ` (${replay.playerName})` : ' (Auto)'
    }`,
  );

  onProgress({
    status: 'preparing',
    progress: 0,
    currentFrame: 0,
    totalFrames,
    elapsedSec: 0,
    etaSec: outputDurationSec,
    codecLabel: 'Определение кодека…',
  });

  const wcSupport =
    settings.exportFormat !== 'webm'
      ? await detectWebCodecsSupport(width, height, fps, bitrateBps, settings.exportIncludeAudio)
      : { videoSupported: false, videoCodec: '', audioSupported: false };

  const startTs = performance.now();

  if (wcSupport.videoSupported && (settings.exportFormat === 'auto' || settings.exportFormat === 'mp4')) {
    return await exportWithWebCodecsMp4({
      map,
      replay,
      skin,
      settings,
      audioEngine,
      width,
      height,
      fps,
      bitrateBps,
      speed,
      totalFrames,
      durationMapMs,
      baseName,
      videoCodec: wcSupport.videoCodec,
      includeAudio: wcSupport.audioSupported,
      signal,
      startTs,
      onProgress,
    });
  }

  return await exportWithMediaRecorderWebm({
    map,
    replay,
    skin,
    settings,
    audioEngine,
    width,
    height,
    fps,
    bitrateBps,
    speed,
    totalFrames,
    durationMapMs,
    baseName,
    signal,
    startTs,
    onProgress,
  });
}

interface InternalExportArgs {
  map: BeatmapData;
  replay: ReplayData | null;
  skin: SkinAssets;
  settings: RenderSettings;
  audioEngine: AudioEngine;
  width: number;
  height: number;
  fps: number;
  bitrateBps: number;
  speed: number;
  totalFrames: number;
  durationMapMs: number;
  baseName: string;
  signal: AbortSignal;
  startTs: number;
  onProgress: (state: RenderJobState) => void;
}

async function exportWithWebCodecsMp4(
  args: InternalExportArgs & { videoCodec: string; includeAudio: boolean },
): Promise<RenderJobState> {
  const {
    map,
    replay,
    skin,
    settings,
    audioEngine,
    width,
    height,
    fps,
    bitrateBps,
    speed,
    totalFrames,
    durationMapMs,
    baseName,
    videoCodec,
    includeAudio,
    signal,
    startTs,
    onProgress,
  } = args;

  const codecLabel = includeAudio ? `MP4 (H.264 + AAC · ${fps} FPS)` : `MP4 (H.264 · ${fps} FPS)`;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Не удалось создать контекст холста для экспорта.');
  }

  const renderer = new OsuReplayRenderer(skin);
  renderer.setBeatmap(map, settings);
  renderer.setReplay(replay, settings);

  const muxerTarget = new ArrayBufferTarget();
  const muxer = new Muxer({
    target: muxerTarget,
    video: {
      codec: 'avc',
      width,
      height,
    },
    ...(includeAudio
      ? {
          audio: {
            codec: 'aac',
            sampleRate: 48000,
            numberOfChannels: 2,
          },
        }
      : {}),
    fastStart: 'in-memory',
  });

  let encodeError: Error | null = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encodeError = err;
    },
  });

  videoEncoder.configure({
    codec: videoCodec,
    width,
    height,
    bitrate: bitrateBps,
    framerate: fps,
  });

  // Encode offline mixed audio first (if enabled & supported)
  if (includeAudio) {
    onProgress({
      status: 'preparing',
      progress: 0.02,
      currentFrame: 0,
      totalFrames,
      elapsedSec: (performance.now() - startTs) / 1000,
      etaSec: totalFrames / Math.max(15, fps),
      codecLabel: 'Микширование аудио…',
    });

    const mixedBuffer = await audioEngine.renderOfflineMix(
      durationMapMs,
      speed,
      settings.musicVolume,
      settings.hitsoundVolume,
    );

    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => {
        encodeError = err;
      },
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      sampleRate: mixedBuffer.sampleRate,
      numberOfChannels: mixedBuffer.numberOfChannels,
      bitrate: 192_000,
    });

    const chunkSize = 1024;
    const totalSamples = mixedBuffer.length;
    const left = mixedBuffer.getChannelData(0);
    const right = mixedBuffer.numberOfChannels > 1 ? mixedBuffer.getChannelData(1) : left;

    for (let offset = 0; offset < totalSamples; offset += chunkSize) {
      if (signal.aborted) {
        audioEncoder.close();
        videoEncoder.close();
        return {
          status: 'cancelled',
          progress: 0,
          currentFrame: 0,
          totalFrames,
          elapsedSec: (performance.now() - startTs) / 1000,
          etaSec: 0,
          codecLabel,
        };
      }
      const frames = Math.min(chunkSize, totalSamples - offset);
      const planar = new Float32Array(frames * 2);
      planar.set(left.subarray(offset, offset + frames), 0);
      planar.set(right.subarray(offset, offset + frames), frames);

      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: mixedBuffer.sampleRate,
        numberOfFrames: frames,
        numberOfChannels: 2,
        timestamp: Math.round((offset / mixedBuffer.sampleRate) * 1_000_000),
        data: planar,
      });
      audioEncoder.encode(audioData);
      audioData.close();
    }

    await audioEncoder.flush();
    audioEncoder.close();
  }

  // Deterministic frame-by-frame offline render
  const keyFrameInterval = fps * 2;
  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
    if (signal.aborted) {
      videoEncoder.close();
      return {
        status: 'cancelled',
        progress: frameIdx / totalFrames,
        currentFrame: frameIdx,
        totalFrames,
        elapsedSec: (performance.now() - startTs) / 1000,
        etaSec: 0,
        codecLabel,
      };
    }
    if (encodeError) throw encodeError;

    const mapTimeMs = (frameIdx / fps) * 1000 * speed;
    renderer.renderFrame(ctx, width, height, mapTimeMs, settings);

    const timestampUs = Math.round((frameIdx / fps) * 1_000_000);
    const frame = new VideoFrame(canvas, { timestamp: timestampUs, duration: Math.round(1_000_000 / fps) });
    videoEncoder.encode(frame, { keyFrame: frameIdx % keyFrameInterval === 0 });
    frame.close();

    // Prevent encoder queue overflow & keep UI responsive
    if (videoEncoder.encodeQueueSize > 8 || frameIdx % 4 === 0) {
      const elapsedSec = (performance.now() - startTs) / 1000;
      const fpsRate = (frameIdx + 1) / Math.max(0.05, elapsedSec);
      const etaSec = Math.max(0, (totalFrames - frameIdx - 1) / Math.max(1, fpsRate));
      onProgress({
        status: 'rendering',
        progress: (frameIdx + 1) / totalFrames,
        currentFrame: frameIdx + 1,
        totalFrames,
        elapsedSec,
        etaSec,
        codecLabel,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  onProgress({
    status: 'finalizing',
    progress: 0.99,
    currentFrame: totalFrames,
    totalFrames,
    elapsedSec: (performance.now() - startTs) / 1000,
    etaSec: 0,
    codecLabel,
  });

  await videoEncoder.flush();
  videoEncoder.close();
  muxer.finalize();

  const blob = new Blob([muxerTarget.buffer], { type: 'video/mp4' });
  const outputUrl = URL.createObjectURL(blob);
  const doneState: RenderJobState = {
    status: 'done',
    progress: 1,
    currentFrame: totalFrames,
    totalFrames,
    elapsedSec: (performance.now() - startTs) / 1000,
    etaSec: 0,
    codecLabel,
    outputUrl,
    outputBlob: blob,
    outputFilename: `${baseName}.mp4`,
    outputSizeBytes: blob.size,
  };
  onProgress(doneState);
  return doneState;
}

async function exportWithMediaRecorderWebm(args: InternalExportArgs): Promise<RenderJobState> {
  const {
    map,
    replay,
    skin,
    settings,
    audioEngine,
    width,
    height,
    fps,
    bitrateBps,
    speed,
    totalFrames,
    durationMapMs,
    baseName,
    signal,
    startTs,
    onProgress,
  } = args;

  const mimeType = chooseWebmMimeType();
  const codecLabel = `WebM (${mimeType.includes('vp9') ? 'VP9' : 'VP8'} · ${fps} FPS)`;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Не удалось создать холст для записи.');

  const renderer = new OsuReplayRenderer(skin);
  renderer.setBeatmap(map, settings);
  renderer.setReplay(replay, settings);

  const videoStream = canvas.captureStream(fps);
  const combinedTracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
  if (settings.exportIncludeAudio) {
    const audioStream = audioEngine.getAudioStream();
    combinedTracks.push(...audioStream.getAudioTracks());
  }
  const combinedStream = new MediaStream(combinedTracks);

  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: bitrateBps,
    audioBitsPerSecond: 160_000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });

  // Start audio playback synced with recording start
  audioEngine.setVolumes(settings.musicVolume, settings.hitsoundVolume);
  audioEngine.setPlaybackRate(speed);
  audioEngine.play(0);
  recorder.start(250);

  let rafId = 0;
  await new Promise<void>((resolve) => {
    const step = () => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const mapTimeMs = audioEngine.getCurrentMapTimeMs();
      audioEngine.tickHitsounds(mapTimeMs, 80);
      renderer.renderFrame(ctx, width, height, mapTimeMs, settings);

      const prog = Math.max(0, Math.min(1, mapTimeMs / durationMapMs));
      const curFrame = Math.min(totalFrames, Math.floor(prog * totalFrames));
      const elapsedSec = (performance.now() - startTs) / 1000;
      const etaSec = prog > 0.01 ? (elapsedSec / prog) * (1 - prog) : durationMapMs / 1000 / speed;

      onProgress({
        status: 'rendering',
        progress: prog,
        currentFrame: curFrame,
        totalFrames,
        elapsedSec,
        etaSec,
        codecLabel,
      });

      if (mapTimeMs >= durationMapMs) {
        resolve();
        return;
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  });

  cancelAnimationFrame(rafId);
  audioEngine.pause();
  if (recorder.state !== 'inactive') recorder.stop();
  await stopped;

  if (signal.aborted) {
    return {
      status: 'cancelled',
      progress: 0,
      currentFrame: 0,
      totalFrames,
      elapsedSec: (performance.now() - startTs) / 1000,
      etaSec: 0,
      codecLabel,
    };
  }

  const blob = new Blob(chunks, { type: 'video/webm' });
  const outputUrl = URL.createObjectURL(blob);
  const doneState: RenderJobState = {
    status: 'done',
    progress: 1,
    currentFrame: totalFrames,
    totalFrames,
    elapsedSec: (performance.now() - startTs) / 1000,
    etaSec: 0,
    codecLabel,
    outputUrl,
    outputBlob: blob,
    outputFilename: `${baseName}.webm`,
    outputSizeBytes: blob.size,
  };
  onProgress(doneState);
  return doneState;
}
