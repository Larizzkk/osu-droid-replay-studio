import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { AudioEngine } from './audioEngine';
import { calculateBaseTrackRate, computeMutedModScale, createTrackTimeMapper, type TrackTimeMapper } from './osuParser';
import { OsuReplayRenderer, getRenderTimeline, resolveEffectiveRenderSettings } from './renderer';
import type {
  BattlePlayerEntry,
  BeatmapData,
  OsuDroidApiScore,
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

async function detectWebCodecsSupport(
  width: number,
  height: number,
  fps: number,
  bitrateBps: number,
  bitrateMode: 'variable' | 'constant',
  wantAudio: boolean,
  audioBitrateBps: number,
  encoderSpeed: 'fast' | 'quality' = 'fast',
): Promise<{
  videoSupported: boolean;
  videoCodec: string;
  latencyMode: LatencyMode | undefined;
  bitrateMode: VideoEncoderBitrateMode | undefined;
  hardwareAcceleration: HardwareAcceleration | undefined;
  audioSupported: boolean;
  audioCodec: 'mp4a.40.2' | 'opus' | '';
  muxerAudioCodec: 'aac' | 'opus' | '';
}> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return {
      videoSupported: false,
      videoCodec: '',
      latencyMode: undefined,
      bitrateMode: undefined,
      hardwareAcceleration: undefined,
      audioSupported: false,
      audioCodec: '',
      muxerAudioCodec: '',
    };
  }

  // Prefer High Profile (CABAC + 8x8 transform, much sharper at equal bitrate),
  // then Main Profile, then Constrained Baseline; check Level 5.2 down to 3.1.
  const videoCandidates = [
    'avc1.640034',
    'avc1.640033',
    'avc1.640032',
    'avc1.64002a',
    'avc1.640028',
    'avc1.4d0034',
    'avc1.4d0033',
    'avc1.4d002a',
    'avc1.42e034',
    'avc1.42e033',
    'avc1.42e02a',
    'avc1.420033',
    'avc1.42002a',
    'avc1.42001f',
  ];

  let videoCodec = '';
  let latencyMode: LatencyMode | undefined;
  let resolvedBitrateMode: VideoEncoderBitrateMode | undefined;
  let resolvedHardwareAccel: HardwareAcceleration | undefined;

  // 'fast' skips slow multi-pass CPU lookahead ('quality') so Oracle Free Tier VMs render 3-5x faster
  // while keeping the exact same High Profile bitrate and visual sharpness.
  const hwOrder: Array<HardwareAcceleration | undefined> =
    encoderSpeed === 'fast' ? ['prefer-hardware', undefined] : [undefined];
  const latencyOrder: Array<LatencyMode | undefined> =
    encoderSpeed === 'quality' ? ['quality', undefined, 'realtime'] : ['realtime', undefined];
  const brModeOrder: Array<VideoEncoderBitrateMode | undefined> = [bitrateMode, undefined];

  for (const hw of hwOrder) {
    for (const mode of latencyOrder) {
      for (const brMode of brModeOrder) {
        for (const codec of videoCandidates) {
          try {
            const config: VideoEncoderConfig = {
              codec,
              width,
              height,
              bitrate: bitrateBps,
              framerate: fps,
              ...(hw ? { hardwareAcceleration: hw } : {}),
              ...(brMode ? { bitrateMode: brMode } : {}),
              ...(mode ? { latencyMode: mode } : {}),
            };
            const check = await VideoEncoder.isConfigSupported(config);
            if (check.supported) {
              videoCodec = codec;
              latencyMode = mode;
              resolvedBitrateMode = brMode;
              resolvedHardwareAccel = hw;
              break;
            }
          } catch {
            continue;
          }
        }
        if (videoCodec) break;
      }
      if (videoCodec) break;
    }
    if (videoCodec) break;
  }

  // Try AAC first (broadest MP4 player compatibility), then Opus (supported by Firefox and Chrome on Linux).
  let audioCodec: 'mp4a.40.2' | 'opus' | '' = '';
  let muxerAudioCodec: 'aac' | 'opus' | '' = '';
  if (wantAudio && typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined') {
    const audioCandidates: Array<{ webCodec: 'mp4a.40.2' | 'opus'; muxer: 'aac' | 'opus'; bitrate: number }> = [
      { webCodec: 'mp4a.40.2', muxer: 'aac', bitrate: audioBitrateBps },
      { webCodec: 'opus', muxer: 'opus', bitrate: Math.min(256_000, audioBitrateBps) },
    ];
    for (const cand of audioCandidates) {
      try {
        const check = await AudioEncoder.isConfigSupported({
          codec: cand.webCodec,
          sampleRate: 48000,
          numberOfChannels: 2,
          bitrate: cand.bitrate,
        });
        if (check.supported) {
          audioCodec = cand.webCodec;
          muxerAudioCodec = cand.muxer;
          break;
        }
      } catch {
        continue;
      }
    }
  }

  return {
    videoSupported: Boolean(videoCodec),
    videoCodec,
    latencyMode,
    bitrateMode: resolvedBitrateMode,
    hardwareAcceleration: resolvedHardwareAccel,
    audioSupported: Boolean(audioCodec),
    audioCodec,
    muxerAudioCodec,
  };
}

function safeCloseEncoder(encoder: VideoEncoder | AudioEncoder | null): void {
  if (!encoder) return;
  try {
    if (encoder.state !== 'closed') {
      encoder.close();
    }
  } catch {
    // Ignore close errors after abort or fatal encoder failure.
  }
}

async function waitForEncoderDrain(encoder: VideoEncoder | AudioEncoder, maxQueueSize: number): Promise<void> {
  if (encoder.encodeQueueSize <= maxQueueSize || encoder.state !== 'configured') return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      encoder.removeEventListener('dequeue', onDequeue);
      clearTimeout(timer);
      resolve();
    };
    const onDequeue = () => {
      if (encoder.encodeQueueSize <= maxQueueSize || encoder.state !== 'configured') {
        finish();
      }
    };
    const timer = setTimeout(finish, 250);
    encoder.addEventListener('dequeue', onDequeue);
  });
}

function createImmediateYield(): () => Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    const ch = new MessageChannel();
    return () =>
      new Promise<void>((resolve) => {
        ch.port1.onmessage = () => resolve();
        ch.port2.postMessage(null);
      });
  }
  return () => new Promise<void>((resolve) => setTimeout(resolve, 0));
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
  playerAvatarUrl?: string;
  leaderboardScores?: OsuDroidApiScore[];
  battlePlayers?: BattlePlayerEntry[];
  signal: AbortSignal;
  onProgress: (state: RenderJobState) => void;
}

/**
 * Exports a genuine downloadable MP4 (WebCodecs frame-accurate offline render)
 * or WebM (MediaRecorder real-time fallback) video with mixed audio & hitsounds.
 */
export async function exportReplayVideo(opts: ExportOptions): Promise<RenderJobState> {
  const { map, replay, skin, settings: rawSettings, audioEngine, playerAvatarUrl, leaderboardScores, battlePlayers, signal, onProgress } = opts;
  const settings = resolveEffectiveRenderSettings(rawSettings, replay);
  const { width, height } = getExportDimensions(settings);
  const fps = settings.exportFps;
  const bitrateBps = Math.max(2_000_000, Math.min(60_000_000, settings.exportBitrateMbps * 1_000_000));
  const bitrateMode: 'variable' | 'constant' = settings.exportBitrateMode ?? 'variable';
  const audioBitrateBps = (settings.exportAudioBitrateKbps ?? 192) * 1000;
  const speed = calculateBaseTrackRate(settings.mods, settings.modSettings);

  const timeline = getRenderTimeline(map, settings);
  const durationMapMs = timeline.mapDurationMs;
  const gameplayStartMs = timeline.gameplayStartMs;
  const minTimeMs = timeline.minTimeMs;
  const maxTimeMs = timeline.maxTimeMs;
  const introMs = timeline.thumbnailMs + timeline.introMs;
  const outroMs = timeline.outroMs;
  const totalRenderMs = Math.max(1000, timeline.totalMs);
  const firstObjMs = map.hitObjects[0]?.time ?? 0;
  const lastObjEndMs = map.hitObjects[map.hitObjects.length - 1]?.endTime ?? map.metadata.duration ?? 10000;
  const timeMapper = createTrackTimeMapper(
    minTimeMs,
    maxTimeMs,
    settings.mods,
    settings.modSettings,
    firstObjMs,
    lastObjEndMs,
  );
  const outputDurationSec = timeMapper.isDynamic ? timeMapper.totalOutSec : totalRenderMs / 1000 / speed;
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
    codecLabel: 'Preparing fonts and codec…',
  });

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
  }

  const wcSupport =
    settings.exportFormat !== 'webm'
      ? await detectWebCodecsSupport(
          width,
          height,
          fps,
          bitrateBps,
          bitrateMode,
          settings.exportIncludeAudio,
          audioBitrateBps,
          settings.exportEncoderSpeed ?? 'fast',
        )
      : {
          videoSupported: false,
          videoCodec: '',
          latencyMode: undefined,
          bitrateMode: undefined,
          hardwareAcceleration: undefined,
          audioSupported: false,
          audioCodec: '' as const,
          muxerAudioCodec: '' as const,
        };

  const startTs = performance.now();

  // In 'auto' mode, if user wants audio and WebCodecs cannot encode AAC or Opus,
  // prefer WebM (MediaRecorder + Opus) over silently exporting a muted MP4.
  const webmHasAudioFallback =
    settings.exportFormat === 'auto' &&
    settings.exportIncludeAudio &&
    !wcSupport.audioSupported &&
    typeof MediaRecorder !== 'undefined' &&
    typeof AudioContext !== 'undefined';

  if (
    wcSupport.videoSupported &&
    !webmHasAudioFallback &&
    (settings.exportFormat === 'auto' || settings.exportFormat === 'mp4')
  ) {
    return await exportWithWebCodecsMp4({
      map,
      replay,
      skin,
      settings,
      audioEngine,
      playerAvatarUrl,
      leaderboardScores,
      battlePlayers,
      width,
      height,
      fps,
      bitrateBps,
      speed,
      timeMapper,
      totalFrames,
      durationMapMs,
      gameplayStartMs,
      minTimeMs,
      introMs,
      outroMs,
      totalRenderMs,
      baseName,
      videoCodec: wcSupport.videoCodec,
      latencyMode: wcSupport.latencyMode,
      bitrateMode: wcSupport.bitrateMode,
      hardwareAcceleration: wcSupport.hardwareAcceleration,
      includeAudio: settings.exportIncludeAudio && wcSupport.audioSupported,
      audioCodec: wcSupport.audioCodec,
      muxerAudioCodec: wcSupport.muxerAudioCodec,
      audioBitrateBps,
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
    playerAvatarUrl,
    leaderboardScores,
    battlePlayers,
    width,
    height,
    fps,
    bitrateBps,
    speed,
    timeMapper,
    totalFrames,
    durationMapMs,
    gameplayStartMs,
    minTimeMs,
    introMs,
    outroMs,
    totalRenderMs,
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
  playerAvatarUrl?: string;
  leaderboardScores?: OsuDroidApiScore[];
  battlePlayers?: BattlePlayerEntry[];
  width: number;
  height: number;
  fps: number;
  bitrateBps: number;
  speed: number;
  timeMapper: TrackTimeMapper;
  totalFrames: number;
  durationMapMs: number;
  gameplayStartMs: number;
  minTimeMs: number;
  introMs: number;
  outroMs: number;
  totalRenderMs: number;
  baseName: string;
  signal: AbortSignal;
  startTs: number;
  onProgress: (state: RenderJobState) => void;
}

async function exportWithWebCodecsMp4(
  args: InternalExportArgs & {
    videoCodec: string;
    latencyMode: LatencyMode | undefined;
    bitrateMode: VideoEncoderBitrateMode | undefined;
    hardwareAcceleration: HardwareAcceleration | undefined;
    includeAudio: boolean;
    audioCodec: 'mp4a.40.2' | 'opus' | '';
    muxerAudioCodec: 'aac' | 'opus' | '';
    audioBitrateBps: number;
  },
): Promise<RenderJobState> {
  const {
    map,
    replay,
    skin,
    settings,
    audioEngine,
    playerAvatarUrl,
    leaderboardScores,
    battlePlayers,
    width,
    height,
    fps,
    bitrateBps,
    speed,
    timeMapper,
    totalFrames,
    durationMapMs,
    gameplayStartMs,
    minTimeMs,
    introMs,
    outroMs,
    baseName,
    videoCodec,
    latencyMode,
    bitrateMode,
    hardwareAcceleration,
    includeAudio,
    audioCodec,
    muxerAudioCodec,
    audioBitrateBps,
    signal,
    startTs,
    onProgress,
  } = args;

  const hasValidAudio = includeAudio && Boolean(audioCodec) && Boolean(muxerAudioCodec);
  const audioLabel = muxerAudioCodec === 'opus' ? 'Opus' : 'AAC';
  const profileLabel = videoCodec.startsWith('avc1.64')
    ? 'High'
    : videoCodec.startsWith('avc1.4d')
      ? 'Main'
      : 'H.264';
  const codecLabel = hasValidAudio
    ? `MP4 (${profileLabel} + ${audioLabel} · ${fps} FPS)`
    : `MP4 (${profileLabel} · no audio · ${fps} FPS)`;

  const canvas: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : (() => {
          const c = document.createElement('canvas');
          c.width = width;
          c.height = height;
          return c;
        })();
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true }) as CanvasRenderingContext2D | null;
  if (!ctx) {
    throw new Error('Failed to create a canvas context for export.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';

  const renderer = new OsuReplayRenderer(skin);
  renderer.setBeatmap(map, settings);
  renderer.setReplay(replay, settings);
  if (battlePlayers?.length || settings.battle?.enabled) {
    renderer.setBattlePlayers(battlePlayers ?? [], settings.battle, settings);
  }
  if (playerAvatarUrl) {
    renderer.setPlayerAvatarUrl(playerAvatarUrl);
  }
  if (leaderboardScores) {
    renderer.setLeaderboard(leaderboardScores);
  }

  const muxerTarget = new ArrayBufferTarget();
  const muxer = new Muxer({
    target: muxerTarget,
    video: {
      codec: 'avc',
      width,
      height,
      frameRate: fps,
    },
    ...(hasValidAudio
      ? {
          audio: {
            codec: muxerAudioCodec as 'aac' | 'opus',
            sampleRate: 48000,
            numberOfChannels: 2,
          },
        }
      : {}),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  const frameDurationUs = 1_000_000 / fps;
  let encodeError: Error | null = null;
  const recordEncodeError = (err: unknown) => {
    if (!encodeError) {
      encodeError = err instanceof Error ? err : new Error(String(err));
    }
  };

  // Small startup window handles encoders that emit non-zero initial timestamps or B-frame reordering
  // (mp4-muxer uses unsigned ctts v0, so compositionTimeOffset must remain >= 0).
  interface BufferedVideoChunk {
    data: Uint8Array;
    type: 'key' | 'delta';
    rawTimestampUs: number;
    durationUs: number;
    meta?: EncodedVideoChunkMetadata;
  }
  const STARTUP_WINDOW = 16;
  const startupChunks: BufferedVideoChunk[] = [];
  let startupFlushed = false;
  let baseVideoTimestampUs = 0;
  let reorderOffsetUs = 0;
  let useMonotonicDts = false;
  let outVideoChunkIndex = 0;
  let lastMuxedDtsUs = -1;
  let lastRawPtsSeen = -Infinity;

  const writeVideoChunk = (item: BufferedVideoChunk) => {
    let dtsUs: number;
    let ptsUs: number;
    let ctoUs = 0;

    if (useMonotonicDts) {
      dtsUs = Math.round(outVideoChunkIndex * frameDurationUs);
      if (dtsUs <= lastMuxedDtsUs) {
        dtsUs = lastMuxedDtsUs + 1;
      }
      ptsUs = Math.max(dtsUs, Math.round(item.rawTimestampUs - baseVideoTimestampUs + reorderOffsetUs));
      ctoUs = Math.max(0, ptsUs - dtsUs);
    } else {
      const normalized = Math.max(0, Math.round(item.rawTimestampUs - baseVideoTimestampUs));
      if (normalized < lastMuxedDtsUs) {
        // Late B-frame arrived after startup window: fall back to monotonic decode timestamps.
        useMonotonicDts = true;
        dtsUs = Math.max(lastMuxedDtsUs + 1, Math.round(outVideoChunkIndex * frameDurationUs));
        ptsUs = dtsUs;
        ctoUs = 0;
      } else {
        dtsUs = normalized;
        ptsUs = normalized;
      }
    }

    lastMuxedDtsUs = dtsUs;
    outVideoChunkIndex++;
    muxer.addVideoChunkRaw(item.data, item.type, ptsUs, Math.max(1, Math.round(item.durationUs)), item.meta, ctoUs);
  };

  const flushStartupChunks = () => {
    if (startupFlushed || startupChunks.length === 0) return;
    startupFlushed = true;

    let minTs = Infinity;
    let hasReordering = false;
    let prevTs = -Infinity;
    for (const c of startupChunks) {
      if (c.rawTimestampUs < minTs) minTs = c.rawTimestampUs;
      if (c.rawTimestampUs < prevTs) hasReordering = true;
      prevTs = c.rawTimestampUs;
    }

    baseVideoTimestampUs = Number.isFinite(minTs) ? minTs : 0;
    if (hasReordering) {
      useMonotonicDts = true;
      let maxNegative = 0;
      for (let i = 0; i < startupChunks.length; i++) {
        const expectedDts = Math.round(i * frameDurationUs);
        const relPts = Math.round(startupChunks[i].rawTimestampUs - baseVideoTimestampUs);
        if (expectedDts - relPts > maxNegative) {
          maxNegative = expectedDts - relPts;
        }
      }
      // Round up to a frame multiple with 1 extra frame headroom for deeper GOP B-frame chains.
      reorderOffsetUs = Math.ceil((maxNegative + frameDurationUs) / frameDurationUs) * Math.round(frameDurationUs);
    }

    for (const c of startupChunks) {
      writeVideoChunk(c);
    }
    startupChunks.length = 0;
  };

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (encodeError) return;
      try {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const item: BufferedVideoChunk = {
          data,
          type: chunk.type,
          rawTimestampUs: chunk.timestamp,
          durationUs: chunk.duration ?? frameDurationUs,
          meta,
        };
        if (chunk.timestamp < lastRawPtsSeen) {
          useMonotonicDts = true;
        }
        lastRawPtsSeen = chunk.timestamp;

        if (!startupFlushed) {
          startupChunks.push(item);
          if (startupChunks.length >= STARTUP_WINDOW) {
            flushStartupChunks();
          }
        } else {
          writeVideoChunk(item);
        }
      } catch (err) {
        recordEncodeError(err);
      }
    },
    error: (err) => {
      recordEncodeError(err);
    },
  });

  const videoConfig: VideoEncoderConfig = {
    codec: videoCodec,
    width,
    height,
    bitrate: bitrateBps,
    framerate: fps,
    ...(hardwareAcceleration ? { hardwareAcceleration } : {}),
    ...(bitrateMode ? { bitrateMode } : {}),
    ...(latencyMode ? { latencyMode } : {}),
  };
  videoEncoder.configure(videoConfig);

  let audioEncoder: AudioEncoder | null = null;
  let audioChunksWritten = 0;
  try {
    // Encode offline mixed audio first (if enabled & supported)
    if (hasValidAudio) {
      onProgress({
        status: 'preparing',
        progress: 0.02,
        currentFrame: 0,
        totalFrames,
        elapsedSec: (performance.now() - startTs) / 1000,
        etaSec: totalFrames / Math.max(15, fps),
        codecLabel: `Mixing audio (${audioLabel})…`,
      });

      const mutedCurve = renderer.getMutedAudioCurve(settings);
      let mixedBuffer: AudioBuffer | null = await audioEngine.renderOfflineMix(
        durationMapMs,
        speed,
        settings.musicVolume,
        settings.hitsoundVolume,
        introMs,
        outroMs,
        mutedCurve,
        gameplayStartMs,
        settings.fadeInOut !== false,
        timeMapper,
      );

      let lastAudioDtsUs = -1;
      audioEncoder = new AudioEncoder({
        output: (chunk, meta) => {
          if (encodeError) return;
          try {
            // Ensure strictly monotonic non-negative audio timestamp for mp4-muxer
            const rawTs = Math.max(0, Math.round(chunk.timestamp));
            const safeTs = rawTs <= lastAudioDtsUs ? lastAudioDtsUs + 1 : rawTs;
            lastAudioDtsUs = safeTs;

            // Validate Opus decoder description >= 18 bytes (some browsers omit or emit short headers)
            let safeMeta = meta;
            if (
              muxerAudioCodec === 'opus' &&
              meta?.decoderConfig?.description &&
              meta.decoderConfig.description.byteLength < 18
            ) {
              safeMeta = {
                ...meta,
                decoderConfig: {
                  ...meta.decoderConfig,
                  description: undefined,
                },
              };
            }
            muxer.addAudioChunk(chunk, safeMeta, safeTs);
            audioChunksWritten++;
          } catch (err) {
            recordEncodeError(err);
          }
        },
        error: (err) => {
          recordEncodeError(err);
        },
      });
      audioEncoder.configure({
        codec: audioCodec,
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: muxerAudioCodec === 'opus' ? Math.min(256_000, audioBitrateBps) : audioBitrateBps,
      });

      const chunkSize = muxerAudioCodec === 'opus' ? 960 : 1024;
      const totalSamples = mixedBuffer.length;
      const left = mixedBuffer.getChannelData(0);
      const right = mixedBuffer.numberOfChannels > 1 ? mixedBuffer.getChannelData(1) : left;
      const planarFull = new Float32Array(chunkSize * 2);

      for (let offset = 0; offset < totalSamples; offset += chunkSize) {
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
        if (encodeError) throw encodeError;

        const frames = Math.min(chunkSize, totalSamples - offset);
        const planar = frames === chunkSize ? planarFull : new Float32Array(frames * 2);
        planar.set(left.subarray(offset, offset + frames), 0);
        planar.set(right.subarray(offset, offset + frames), frames);

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: 48000,
          numberOfFrames: frames,
          numberOfChannels: 2,
          timestamp: Math.round((offset / 48000) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();

        if (audioEncoder.encodeQueueSize > 24) {
          await waitForEncoderDrain(audioEncoder, 8);
        }
      }

      await audioEncoder.flush();
      safeCloseEncoder(audioEncoder);
      audioEncoder = null;
      // Release large decoded PCM buffer before allocating WebCodecs video frames (1 GB VM safety)
      mixedBuffer = null;
      if (encodeError) throw encodeError;
      if (audioChunksWritten === 0) {
        throw new Error('The audio encoder produced no audio packets. Try the WebM format.');
      }
    }

    // Deterministic frame-by-frame offline render with time-budgeted MessageChannel yield
    // (eliminates 4ms browser setTimeout clamping on Oracle Free Tier VMs).
    const keyFrameInterval = fps * (settings.exportKeyframeIntervalSec ?? 2);
    const frameDurRounded = Math.round(frameDurationUs);
    const yieldToMain = createImmediateYield();
    let lastUiReportTs = performance.now();

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal.aborted) {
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

      const mapTimeMs = timeMapper.outSecToMapMs(frameIdx / fps);
      renderer.renderFrame(ctx, width, height, mapTimeMs, settings);

      const timestampUs = Math.round((frameIdx / fps) * 1_000_000);
      const frame = new VideoFrame(canvas, { timestamp: timestampUs, duration: frameDurRounded });
      videoEncoder.encode(frame, { keyFrame: frameIdx % keyFrameInterval === 0 });
      frame.close();

      if (videoEncoder.encodeQueueSize > 4) {
        await waitForEncoderDrain(videoEncoder, 2);
      }

      const now = performance.now();
      if (now - lastUiReportTs >= 150 || frameIdx === totalFrames - 1) {
        lastUiReportTs = now;
        const elapsedSec = (now - startTs) / 1000;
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
        await yieldToMain();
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
    try {
      flushStartupChunks();
    } catch (err) {
      recordEncodeError(err);
    }
    if (encodeError) throw encodeError;
  } finally {
    safeCloseEncoder(audioEncoder);
    safeCloseEncoder(videoEncoder);
    renderer.dispose();
    canvas.width = 0;
    canvas.height = 0;
  }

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
    playerAvatarUrl,
    leaderboardScores,
    battlePlayers,
    width,
    height,
    fps,
    bitrateBps,
    speed,
    timeMapper,
    totalFrames,
    durationMapMs,
    gameplayStartMs,
    minTimeMs,
    introMs: _introMs,
    outroMs,
    totalRenderMs,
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
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  if (!ctx) throw new Error('Failed to create a canvas for recording.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';

  const renderer = new OsuReplayRenderer(skin);
  renderer.setBeatmap(map, settings);
  renderer.setReplay(replay, settings);
  if (battlePlayers?.length || settings.battle?.enabled) {
    renderer.setBattlePlayers(battlePlayers ?? [], settings.battle, settings);
  }
  if (playerAvatarUrl) {
    renderer.setPlayerAvatarUrl(playerAvatarUrl);
  }
  if (leaderboardScores) {
    renderer.setLeaderboard(leaderboardScores);
  }

  // Ensure AudioContext is awake before grabbing the MediaStream track (a suspended context records silence)
  if (settings.exportIncludeAudio) {
    await audioEngine.resume();
  }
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
    audioBitsPerSecond: (settings.exportAudioBitrateKbps ?? 192) * 1000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });

  // Start audio playback synced with recording start (including optional intro lead-in and skip)
  audioEngine.setVolumes(settings.musicVolume, settings.hitsoundVolume);
  audioEngine.setDynamicModVolume(1, 1);
  audioEngine.setPlaybackRate(timeMapper.rateAtMapMs(minTimeMs));
  audioEngine.play(minTimeMs, gameplayStartMs);
  recorder.start(250);

  const endMapMs = durationMapMs + outroMs;
  let rafId = 0;
  await new Promise<void>((resolve) => {
    const step = () => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const mapTimeMs = audioEngine.getCurrentMapTimeMs();
      if (timeMapper.isDynamic) {
        audioEngine.setLivePlaybackRate(timeMapper.rateAtMapMs(mapTimeMs));
      }
      audioEngine.tickHitsounds(mapTimeMs, 80);
      const renderedState = renderer.renderFrame(ctx, width, height, mapTimeMs, settings);
      if (settings.mods.includes('MU')) {
        const { musicScale, sfxScale } = computeMutedModScale(
          renderedState.combo,
          settings.modSettings,
        );
        audioEngine.setDynamicModVolume(musicScale, sfxScale);
      }

      const prog = Math.max(0, Math.min(1, (mapTimeMs - minTimeMs) / Math.max(1, totalRenderMs)));
      const curFrame = Math.min(totalFrames, Math.floor(prog * totalFrames));
      const elapsedSec = (performance.now() - startTs) / 1000;
      const etaSec = prog > 0.01 ? (elapsedSec / prog) * (1 - prog) : totalRenderMs / 1000 / speed;

      onProgress({
        status: 'rendering',
        progress: prog,
        currentFrame: curFrame,
        totalFrames,
        elapsedSec,
        etaSec,
        codecLabel,
      });

      if (mapTimeMs >= endMapMs) {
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
  renderer.dispose();
  canvas.width = 0;
  canvas.height = 0;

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
