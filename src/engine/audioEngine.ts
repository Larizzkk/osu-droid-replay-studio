import type { BeatmapData, HitObject, SkinAssets } from '../types/osu';
import type { TrackTimeMapper } from './osuParser';

interface SoundEvent {
  time: number; // map ms
  kind: 'hitnormal' | 'whistle' | 'finish' | 'clap' | 'slidertick' | 'spinnerbonus';
  sampleSet: 'normal' | 'soft' | 'drum';
  volume: number;
}

function sampleSetToName(set?: number): 'normal' | 'soft' | 'drum' {
  if (set === 2) return 'soft';
  if (set === 3) return 'drum';
  return 'normal';
}

export function extractSoundEvents(map: BeatmapData): SoundEvent[] {
  const events: SoundEvent[] = [];
  for (const obj of map.hitObjects) {
    const baseSet = sampleSetToName(obj.sampleSet);
    const addSet = obj.additionSet ? sampleSetToName(obj.additionSet) : baseSet;
    const vol = Math.max(0.1, Math.min(1, obj.volume ?? 0.8));

    if (obj.type === 'circle' || obj.type === 'slider') {
      events.push({ time: obj.time, kind: 'hitnormal', sampleSet: baseSet, volume: vol });
      if (obj.hitSound & 2) events.push({ time: obj.time, kind: 'whistle', sampleSet: addSet, volume: vol * 0.85 });
      if (obj.hitSound & 4) events.push({ time: obj.time, kind: 'finish', sampleSet: addSet, volume: vol * 0.9 });
      if (obj.hitSound & 8) events.push({ time: obj.time, kind: 'clap', sampleSet: addSet, volume: vol * 0.9 });

      if (obj.type === 'slider' && obj.ticks) {
        for (const tick of obj.ticks) {
          events.push({ time: tick.time, kind: 'slidertick', sampleSet: baseSet, volume: vol * 0.45 });
        }
        // Tail hitnormal
        events.push({ time: obj.endTime, kind: 'hitnormal', sampleSet: baseSet, volume: vol * 0.65 });
      }
    } else if (obj.type === 'spinner') {
      events.push({ time: obj.endTime, kind: 'spinnerbonus', sampleSet: 'normal', volume: vol * 0.6 });
    }
  }
  events.sort((a, b) => a.time - b.time);
  return events;
}

/**
 * Sample-accurate Web Audio engine handling:
 * - music playback with speed/pitch adjustment (DT / NC / HT)
 * - skin hitsound decoding + procedural fallback hitsounds
 * - live capture stream for MediaRecorder video export
 * - offline audio mixdown for WebCodecs MP4 export
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private captureDest: MediaStreamAudioDestinationNode | null = null;

  private musicBuffer: AudioBuffer | null = null;
  private activeMusicSource: AudioBufferSourceNode | null = null;
  private skinBuffers = new Map<string, AudioBuffer>();
  private soundEvents: SoundEvent[] = [];

  private isPlaying = false;
  private musicVolume = 0.65;
  private hitsoundVolume = 0.75;
  private muMusicScale = 1.0;
  private muSfxScale = 1.0;
  private playbackRate = 1.0;

  private anchorCtxTime = 0;
  private anchorMapTimeMs = 0;
  private lastMusicStartMapMs = 0;
  private lastScheduledEventIdx = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.musicGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();

      this.musicGain.gain.value = this.musicVolume;
      this.sfxGain.gain.value = this.hitsoundVolume;

      this.musicGain.connect(this.masterGain);
      this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  public async resume(): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
  }

  public getAudioStream(): MediaStream {
    const ctx = this.ensureContext();
    if (!this.captureDest) {
      this.captureDest = ctx.createMediaStreamDestination();
      this.masterGain!.connect(this.captureDest);
    }
    return this.captureDest.stream;
  }

  public hasMusicLoaded(): boolean {
    return this.musicBuffer !== null;
  }

  public getSoundEventCount(): number {
    return this.soundEvents.length;
  }

  public async loadBeatmapAudio(map: BeatmapData): Promise<void> {
    this.soundEvents = extractSoundEvents(map);
    this.lastScheduledEventIdx = 0;
    this.musicBuffer = null;
    if (!map.audioBytes || map.audioBytes.byteLength < 64) return;
    try {
      const ctx = this.ensureContext();
      const copy = map.audioBytes.slice(0);
      this.musicBuffer = await ctx.decodeAudioData(copy);
    } catch {
      this.musicBuffer = null;
    }
  }

  public async loadSkinSounds(skin: SkinAssets): Promise<void> {
    this.skinBuffers.clear();
    const ctx = this.ensureContext();
    const entries = Object.entries(skin.sounds);
    await Promise.all(
      entries.map(async ([key, ab]) => {
        try {
          const decoded = await ctx.decodeAudioData(ab.slice(0));
          this.skinBuffers.set(key.toLowerCase(), decoded);
        } catch {
          // Ignore unsupported codec for single hitsound
        }
      }),
    );
  }

  public getMusicDurationMs(): number {
    return this.musicBuffer ? this.musicBuffer.duration * 1000 : 0;
  }

  public setVolumes(music: number, hitsound: number): void {
    this.musicVolume = Math.max(0, Math.min(1, music));
    this.hitsoundVolume = Math.max(0, Math.min(1, hitsound));
    this.applyEffectiveGains();
  }

  public setDynamicModVolume(musicScale: number, sfxScale: number): void {
    const m = Math.max(0, Math.min(1, musicScale));
    const s = Math.max(0, Math.min(1, sfxScale));
    if (Math.abs(m - this.muMusicScale) < 0.005 && Math.abs(s - this.muSfxScale) < 0.005) return;
    this.muMusicScale = m;
    this.muSfxScale = s;
    this.applyEffectiveGains();
  }

  private applyEffectiveGains(): void {
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.setTargetAtTime(this.musicVolume * this.muMusicScale, this.ctx.currentTime, 0.03);
    }
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(this.hitsoundVolume * this.muSfxScale, this.ctx.currentTime, 0.03);
    }
  }

  public setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.25, Math.min(3.0, rate));
    if (this.playbackRate === clamped) return;
    const currentMapMs = this.getCurrentMapTimeMs();
    this.playbackRate = clamped;
    if (this.isPlaying) {
      this.play(currentMapMs, this.lastMusicStartMapMs);
    }
  }

  public setLivePlaybackRate(rate: number): void {
    const clamped = Math.max(0.25, Math.min(3.0, rate));
    if (Math.abs(this.playbackRate - clamped) < 0.002) return;
    if (this.isPlaying && this.ctx) {
      const nowCtx = this.ctx.currentTime;
      const elapsedSec = Math.max(0, nowCtx - this.anchorCtxTime);
      this.anchorMapTimeMs += elapsedSec * 1000 * this.playbackRate;
      this.anchorCtxTime = nowCtx;
      this.playbackRate = clamped;
      if (this.activeMusicSource) {
        this.activeMusicSource.playbackRate.setValueAtTime(clamped, nowCtx);
      }
      return;
    }
    this.playbackRate = clamped;
  }

  public getCurrentMapTimeMs(): number {
    if (!this.isPlaying || !this.ctx) return this.anchorMapTimeMs;
    const elapsedSec = Math.max(0, this.ctx.currentTime - this.anchorCtxTime);
    return this.anchorMapTimeMs + elapsedSec * 1000 * this.playbackRate;
  }

  private findFirstEventAfter(timeMs: number): number {
    let lo = 0;
    let hi = this.soundEvents.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.soundEvents[mid].time < timeMs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  public play(fromMapTimeMs: number, musicStartMapMs = 0, fadeInSec = 0): void {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    this.stopSource();

    this.anchorMapTimeMs = Math.max(-15000, fromMapTimeMs);
    this.anchorCtxTime = ctx.currentTime;
    const safeMusicStartMs = Number.isFinite(musicStartMapMs) && musicStartMapMs > 0 ? musicStartMapMs : 0;
    this.lastMusicStartMapMs = safeMusicStartMs;
    this.isPlaying = true;
    this.lastScheduledEventIdx = this.findFirstEventAfter(this.anchorMapTimeMs);

    if (this.musicBuffer) {
      if (this.musicGain && fadeInSec > 0.01) {
        const targetGain = Math.max(0.0001, this.musicVolume * this.muMusicScale);
        this.musicGain.gain.cancelScheduledValues(ctx.currentTime);
        this.musicGain.gain.setValueAtTime(0.0001, ctx.currentTime);
        this.musicGain.gain.linearRampToValueAtTime(targetGain, ctx.currentTime + fadeInSec);
      }
      if (this.anchorMapTimeMs < safeMusicStartMs) {
        const songOffsetSec = Math.max(0, safeMusicStartMs / 1000);
        if (songOffsetSec < this.musicBuffer.duration) {
          const src = ctx.createBufferSource();
          src.buffer = this.musicBuffer;
          src.playbackRate.value = this.playbackRate;
          src.connect(this.musicGain!);
          const delaySec = (safeMusicStartMs - this.anchorMapTimeMs) / 1000 / this.playbackRate;
          src.start(ctx.currentTime + delaySec, songOffsetSec);
          this.activeMusicSource = src;
        }
      } else {
        const offsetSec = Math.max(0, this.anchorMapTimeMs / 1000);
        if (offsetSec < this.musicBuffer.duration) {
          const src = ctx.createBufferSource();
          src.buffer = this.musicBuffer;
          src.playbackRate.value = this.playbackRate;
          src.connect(this.musicGain!);
          src.start(ctx.currentTime, offsetSec);
          this.activeMusicSource = src;
        }
      }
    }
  }

  public pause(): number {
    const t = this.getCurrentMapTimeMs();
    this.isPlaying = false;
    this.anchorMapTimeMs = t;
    this.stopSource();
    return t;
  }

  public seek(mapTimeMs: number): void {
    this.anchorMapTimeMs = Math.max(-15000, mapTimeMs);
    this.lastScheduledEventIdx = this.findFirstEventAfter(this.anchorMapTimeMs);
    if (this.isPlaying) {
      this.play(this.anchorMapTimeMs, this.lastMusicStartMapMs);
    }
  }

  private stopSource(): void {
    if (this.activeMusicSource) {
      try {
        this.activeMusicSource.stop();
        this.activeMusicSource.disconnect();
      } catch {
        // already stopped
      }
      this.activeMusicSource = null;
    }
  }

  /**
   * Lookahead hitsound scheduler called from animation loop (preview) or export pump.
   */
  public tickHitsounds(currentMapTimeMs: number, lookaheadMs = 60): void {
    if (!this.isPlaying || !this.ctx || !this.sfxGain || this.hitsoundVolume <= 0.005) return;
    const windowEnd = currentMapTimeMs + lookaheadMs * this.playbackRate;

    while (this.lastScheduledEventIdx < this.soundEvents.length) {
      const ev = this.soundEvents[this.lastScheduledEventIdx];
      if (ev.time > windowEnd) break;
      this.lastScheduledEventIdx++;
      if (ev.time < currentMapTimeMs - 45) continue;

      const deltaSec = Math.max(0, (ev.time - currentMapTimeMs) / (1000 * this.playbackRate));
      const when = this.ctx.currentTime + deltaSec;
      this.scheduleSingleSound(this.ctx, this.sfxGain, ev, when);
    }
  }

  private scheduleSingleSound(
    ctx: BaseAudioContext,
    dest: AudioNode,
    ev: SoundEvent,
    when: number,
  ): void {
    // Client .ogg/.wav filenames are normal-hitwhistle, normal-hitfinish, normal-hitclap (not normal-whistle)
    const suffix =
      ev.kind === 'whistle' || ev.kind === 'finish' || ev.kind === 'clap'
        ? `hit${ev.kind}`
        : ev.kind;
    const exactKey = `${ev.sampleSet}-${suffix}`;
    const fallbackKey = `normal-${suffix}`;
    const buf =
      this.skinBuffers.get(exactKey) ??
      this.skinBuffers.get(fallbackKey) ??
      (ev.kind === 'spinnerbonus' ? this.skinBuffers.get('spinnerbonus') : undefined);

    if (buf) {
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      src.buffer = buf;
      gain.gain.value = ev.volume;
      src.connect(gain);
      gain.connect(dest);
      src.start(when);
      return;
    }

    // Procedural fallback hitsound used when no .wav sample is available
    this.scheduleSynthHitsound(ctx, dest, ev.kind, ev.sampleSet, ev.volume, when);
  }

  private scheduleSynthHitsound(
    ctx: BaseAudioContext,
    dest: AudioNode,
    kind: SoundEvent['kind'],
    sampleSet: SoundEvent['sampleSet'],
    volume: number,
    when: number,
  ): void {
    const g = ctx.createGain();
    g.connect(dest);

    if (kind === 'slidertick') {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1180, when);
      osc.frequency.exponentialRampToValueAtTime(620, when + 0.025);
      g.gain.setValueAtTime(volume * 0.25, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.03);
      osc.connect(g);
      osc.start(when);
      osc.stop(when + 0.035);
      return;
    }

    if (kind === 'clap') {
      const bufferSize = Math.floor(ctx.sampleRate * 0.055);
      const noiseBuf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.25));
      }
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1850;
      bp.Q.value = 1.4;
      g.gain.setValueAtTime(volume * 0.42, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.055);
      noise.connect(bp);
      bp.connect(g);
      noise.start(when);
      return;
    }

    if (kind === 'whistle') {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1650, when);
      osc.frequency.exponentialRampToValueAtTime(2200, when + 0.045);
      g.gain.setValueAtTime(volume * 0.16, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.06);
      osc.connect(g);
      osc.start(when);
      osc.stop(when + 0.065);
      return;
    }

    // hitnormal / finish / spinnerbonus
    const osc = ctx.createOscillator();
    osc.type = sampleSet === 'drum' ? 'triangle' : 'sine';
    const baseFreq =
      kind === 'spinnerbonus'
        ? 880
        : sampleSet === 'soft'
          ? 240
          : sampleSet === 'drum'
            ? 190
            : 300;
    const endFreq = kind === 'spinnerbonus' ? 1320 : 72;
    const dur = kind === 'finish' ? 0.13 : 0.075;

    osc.frequency.setValueAtTime(baseFreq, when);
    osc.frequency.exponentialRampToValueAtTime(endFreq, when + dur);
    g.gain.setValueAtTime(volume * (kind === 'finish' ? 0.45 : 0.34), when);
    g.gain.exponentialRampToValueAtTime(0.001, when + dur);
    osc.connect(g);
    osc.start(when);
    osc.stop(when + dur + 0.01);
  }

  /**
   * Renders the full mixed audio (music + hitsounds) offline into an AudioBuffer
   * for frame-accurate WebCodecs MP4 export.
   */
  public async renderOfflineMix(
    durationMs: number,
    speedMultiplier: number,
    musicVol: number,
    hitsoundVol: number,
    introMs = 0,
    outroMs = 0,
    mutedCurve?: Array<{ timeMs: number; musicScale: number; sfxScale: number }>,
    gameplayStartMs = 0,
    fadeInOut = true,
    timeMapper?: TrackTimeMapper,
  ): Promise<AudioBuffer> {
    const sampleRate = 48000;
    const safeSpeed = Number.isFinite(speedMultiplier) && speedMultiplier > 0.1 ? speedMultiplier : 1.0;
    const safeDurationMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 3000;
    const safeStartMs =
      Number.isFinite(gameplayStartMs) && gameplayStartMs > 0
        ? Math.min(gameplayStartMs, Math.max(0, safeDurationMs - 200))
        : 0;
    const safeIntroMs = Number.isFinite(introMs) && introMs > 0 ? introMs : 0;
    const safeOutroMs = Number.isFinite(outroMs) && outroMs > 0 ? outroMs : 0;
    const activeGameplayMs = Math.max(500, safeDurationMs - safeStartMs);
    const totalMs = safeIntroMs + activeGameplayMs + safeOutroMs;
    const useDyn = Boolean(timeMapper && timeMapper.isDynamic);
    const outDurationSec = useDyn && timeMapper
      ? Math.max(0.5, timeMapper.totalOutSec)
      : Math.max(0.5, totalMs / 1000 / safeSpeed);
    const mapMsToOutSec = (mapMs: number): number => {
      if (useDyn && timeMapper) return timeMapper.mapMsToOutSec(mapMs);
      return safeIntroMs / 1000 / safeSpeed + (mapMs - safeStartMs) / 1000 / safeSpeed;
    };
    const introSec = useDyn && timeMapper
      ? Math.max(0, timeMapper.mapMsToOutSec(safeStartMs))
      : safeIntroMs / 1000 / safeSpeed;
    const frameCount = Math.ceil(outDurationSec * sampleRate);
    const offline = new OfflineAudioContext(2, frameCount, sampleRate);

    const baseMusic = Math.max(0, Math.min(1, musicVol));
    const baseSfx = Math.max(0, Math.min(1, hitsoundVol));

    if (this.musicBuffer && baseMusic > 0.005) {
      const songOffsetSec = Math.max(0, safeStartMs / 1000);
      if (songOffsetSec < this.musicBuffer.duration) {
        const mGain = offline.createGain();
        let initMusicScale = 1;
        if (mutedCurve && mutedCurve.length > 0) {
          initMusicScale = mutedCurve[0].musicScale;
          for (const pt of mutedCurve) {
            if (pt.timeMs <= safeStartMs) initMusicScale = pt.musicScale;
            else break;
          }
        }
        const targetStartGain = Math.max(0.0001, baseMusic * initMusicScale);
        const fadeInSec = Math.min(
          fadeInOut ? (safeStartMs > 0 ? 0.6 : 0.38) : safeStartMs > 0 ? 0.03 : 0.01,
          Math.max(0.01, (outDurationSec - introSec) * 0.25),
        );
        mGain.gain.setValueAtTime(0.0001, 0);
        mGain.gain.setValueAtTime(0.0001, introSec);
        mGain.gain.linearRampToValueAtTime(targetStartGain, introSec + fadeInSec);

        let lastMusicScale = initMusicScale;
        if (mutedCurve && mutedCurve.length > 0) {
          for (const pt of mutedCurve) {
            if (pt.timeMs <= safeStartMs) continue;
            const when = mapMsToOutSec(pt.timeMs);
            if (when >= introSec + fadeInSec && when < outDurationSec - 0.1) {
              mGain.gain.setTargetAtTime(baseMusic * pt.musicScale, when, 0.03);
              lastMusicScale = pt.musicScale;
            }
          }
        }

        const fadeOutSec = Math.min(fadeInOut ? 1.0 : 0.04, Math.max(0.02, outDurationSec * 0.25));
        const fadeOutStart = Math.max(introSec + fadeInSec, outDurationSec - fadeOutSec);
        mGain.gain.setValueAtTime(Math.max(0.0001, baseMusic * lastMusicScale), fadeOutStart);
        mGain.gain.linearRampToValueAtTime(0.0001, outDurationSec);

        mGain.connect(offline.destination);
        const src = offline.createBufferSource();
        src.buffer = this.musicBuffer;
        if (useDyn && timeMapper) {
          const steps = 64;
          const rStart = timeMapper.rateAtMapMs(safeStartMs);
          src.playbackRate.setValueAtTime(rStart, introSec);
          for (let s = 1; s <= steps; s++) {
            const frac = s / steps;
            const tOut = introSec + (outDurationSec - introSec) * frac;
            const tMap = timeMapper.outSecToMapMs(tOut);
            src.playbackRate.linearRampToValueAtTime(timeMapper.rateAtMapMs(tMap), tOut);
          }
        } else {
          src.playbackRate.value = safeSpeed;
        }
        src.connect(mGain);
        src.start(introSec, songOffsetSec);
      }
    }

    if (baseSfx > 0.005 && this.soundEvents.length > 0) {
      const sGain = offline.createGain();
      let initSfxScale = 1;
      if (mutedCurve && mutedCurve.length > 0) {
        initSfxScale = mutedCurve[0].sfxScale;
        for (const pt of mutedCurve) {
          if (pt.timeMs <= safeStartMs) initSfxScale = pt.sfxScale;
          else break;
        }
      }
      sGain.gain.setValueAtTime(baseSfx * initSfxScale, 0);
      if (mutedCurve && mutedCurve.length > 0) {
        for (const pt of mutedCurve) {
          if (pt.timeMs <= safeStartMs) continue;
          const when = mapMsToOutSec(pt.timeMs);
          if (when >= introSec && when < outDurationSec) {
            sGain.gain.setTargetAtTime(baseSfx * pt.sfxScale, when, 0.03);
          }
        }
      }
      sGain.connect(offline.destination);
      for (const ev of this.soundEvents) {
        if (ev.time < safeStartMs - 50) continue;
        const when = mapMsToOutSec(ev.time);
        if (when >= introSec - 0.02 && when < outDurationSec - 0.02) {
          this.scheduleSingleSound(offline, sGain, ev, Math.max(0, when));
        }
      }
    }

    return await offline.startRendering();
  }

  public dispose(): void {
    this.stopSource();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}

export type { HitObject };
