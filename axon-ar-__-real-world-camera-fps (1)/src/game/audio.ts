// Web Audio API tactical SFX player backed strictly by real uploaded weapon recordings

const WEAPON_AUDIO_URL = '/assets/audio/gunshot_v3.mp3';
const RELOAD_AUDIO_URL = '/assets/audio/reload.mp3?v=3';
const DRY_FIRE_AUDIO_URL =
  '/assets/aistudio/freesound_community-empty-gun-shot-6209_e6b886b4.mp3';

// Verified transient offsets:
// Trimmed gunshot MP3 (0.50s active): starts immediately at 0.00s with zero loading sound + natural tail
// MyInstants reload MP3 (1.28s total):
//   0: 0.23s - 0.46s : mag release + slide out  (animation fr=23..28, norm ~0.22)
//   1: 0.59s - 0.70s : mag seat / insert click  (animation fr=41..45, norm ~0.56)
//   2: 0.71s - 0.90s : bolt slam / lock forward (animation fr=54..56, norm ~0.74)
// Empty gun shot MP3 (0.39s total): 0.04s leading silence skipped for instant click
const SHOT_DURATION_SEC = 0.5;
const DRY_FIRE_OFFSET_SEC = 0.04;
export const RELOAD_SEGMENTS = [
  { offset: 0.23, duration: 0.23, normStart: 0.22, gain: 0.92 },
  { offset: 0.59, duration: 0.11, normStart: 0.56, gain: 0.95 },
  { offset: 0.71, duration: 0.19, normStart: 0.74, gain: 0.98 },
] as const;

class TacticalAudio {
  private ctx: AudioContext | null = null;
  private rawFireBytes: ArrayBuffer | null = null;
  private rawReloadBytes: ArrayBuffer | null = null;
  private rawDryFireBytes: ArrayBuffer | null = null;
  private fireSampleBuffer: AudioBuffer | null = null;
  private reloadSampleBuffer: AudioBuffer | null = null;
  private dryFireSampleBuffer: AudioBuffer | null = null;
  private prefetchPromise: Promise<void> | null = null;
  private fireDecodePromise: Promise<void> | null = null;
  private reloadDecodePromise: Promise<void> | null = null;
  private dryFireDecodePromise: Promise<void> | null = null;
  private activeReloadSources: AudioBufferSourceNode[] = [];
  public muted = false;

  constructor() {
    if (typeof window !== 'undefined') {
      void this.prefetchRawBytes();
    }
  }

  private prefetchRawBytes(): Promise<void> {
    if (this.prefetchPromise) return this.prefetchPromise;
    this.prefetchPromise = Promise.all([
      this.fetchFireBytes(),
      this.fetchReloadBytes(),
      this.fetchDryFireBytes(),
    ]).then(() => {
      if (this.ctx) {
        void this.decodeFireSample(this.ctx);
        void this.decodeReloadSample(this.ctx);
        void this.decodeDryFireSample(this.ctx);
      }
    });
    return this.prefetchPromise;
  }

  private async fetchFireBytes(): Promise<void> {
    try {
      const res = await fetch(WEAPON_AUDIO_URL, { cache: 'no-store' });
      if (!res.ok) return;
      this.rawFireBytes = await res.arrayBuffer();
    } catch {
      // ignore fetch error
    }
  }

  private async fetchReloadBytes(): Promise<void> {
    try {
      const res = await fetch(RELOAD_AUDIO_URL, { cache: 'no-store' });
      if (!res.ok) return;
      this.rawReloadBytes = await res.arrayBuffer();
    } catch {
      // ignore fetch error
    }
  }

  private async fetchDryFireBytes(): Promise<void> {
    try {
      const res = await fetch(DRY_FIRE_AUDIO_URL, { cache: 'no-store' });
      if (!res.ok) return;
      this.rawDryFireBytes = await res.arrayBuffer();
    } catch {
      // ignore fetch error
    }
  }

  private decodeFireSample(ctx: AudioContext): Promise<void> {
    if (this.fireSampleBuffer) return Promise.resolve();
    if (this.fireDecodePromise) return this.fireDecodePromise;
    this.fireDecodePromise = (async () => {
      try {
        if (!this.rawFireBytes) await this.fetchFireBytes();
        if (this.rawFireBytes && !this.fireSampleBuffer) {
          this.fireSampleBuffer = await ctx.decodeAudioData(this.rawFireBytes.slice(0));
        }
      } catch {
        // ignore decode error
      } finally {
        this.fireDecodePromise = null;
      }
    })();
    return this.fireDecodePromise;
  }

  private decodeReloadSample(ctx: AudioContext): Promise<void> {
    if (this.reloadSampleBuffer) return Promise.resolve();
    if (this.reloadDecodePromise) return this.reloadDecodePromise;
    this.reloadDecodePromise = (async () => {
      try {
        if (!this.rawReloadBytes) await this.fetchReloadBytes();
        if (this.rawReloadBytes && !this.reloadSampleBuffer) {
          this.reloadSampleBuffer = await ctx.decodeAudioData(this.rawReloadBytes.slice(0));
        }
      } catch {
        // ignore decode error
      } finally {
        this.reloadDecodePromise = null;
      }
    })();
    return this.reloadDecodePromise;
  }

  private decodeDryFireSample(ctx: AudioContext): Promise<void> {
    if (this.dryFireSampleBuffer) return Promise.resolve();
    if (this.dryFireDecodePromise) return this.dryFireDecodePromise;
    this.dryFireDecodePromise = (async () => {
      try {
        if (!this.rawDryFireBytes) await this.fetchDryFireBytes();
        if (this.rawDryFireBytes && !this.dryFireSampleBuffer) {
          this.dryFireSampleBuffer = await ctx.decodeAudioData(this.rawDryFireBytes.slice(0));
        }
      } catch {
        // ignore decode error
      } finally {
        this.dryFireDecodePromise = null;
      }
    })();
    return this.dryFireDecodePromise;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    void this.decodeFireSample(this.ctx);
    void this.decodeReloadSample(this.ctx);
    void this.decodeDryFireSample(this.ctx);
    return this.ctx;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public async preload(): Promise<void> {
    await this.prefetchRawBytes();
  }

  public playPistolShot(isEnemy = false, distance = 1): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const atten = isEnemy ? Math.min(0.65, 3.2 / Math.max(2, distance)) : 1.0;
    if (atten < 0.03) return;

    const trigger = () => {
      if (!this.fireSampleBuffer || this.muted) return;
      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.fireSampleBuffer;
      src.playbackRate.value = 0.98 + Math.random() * 0.04;

      const gain = ctx.createGain();
      const dur = Math.min(SHOT_DURATION_SEC, this.fireSampleBuffer.duration);
      gain.gain.setValueAtTime(1.0 * atten, now);
      gain.gain.setValueAtTime(1.0 * atten, now + Math.max(0.05, dur - 0.08));
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

      src.connect(gain).connect(ctx.destination);
      src.start(now, 0, dur);
    };

    if (this.fireSampleBuffer) {
      trigger();
    } else {
      void this.decodeFireSample(ctx).then(trigger);
    }
  }

  public playDryFire(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const trigger = () => {
      if (!this.dryFireSampleBuffer || this.muted) return;
      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.dryFireSampleBuffer;
      src.playbackRate.value = 1.0;

      const offset = Math.min(
        DRY_FIRE_OFFSET_SEC,
        Math.max(0, this.dryFireSampleBuffer.duration - 0.05),
      );
      const dur = Math.max(0.05, this.dryFireSampleBuffer.duration - offset);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(1.0, now);

      src.connect(gain).connect(ctx.destination);
      src.start(now, offset, dur);
    };

    if (this.dryFireSampleBuffer) {
      trigger();
    } else {
      void this.decodeDryFireSample(ctx).then(trigger);
    }
  }

  public stopReloadAudio(): void {
    for (const prev of this.activeReloadSources) {
      try {
        prev.stop();
      } catch {
        // already stopped
      }
    }
    this.activeReloadSources = [];
  }

  public playReloadSegment(index: 0 | 1 | 2): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const seg = RELOAD_SEGMENTS[index];
    if (!seg) return;

    const trigger = () => {
      if (!this.reloadSampleBuffer || this.muted) return;
      const bufDur = this.reloadSampleBuffer.duration;
      if (seg.offset >= bufDur - 0.02) return;

      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.reloadSampleBuffer;
      src.playbackRate.value = 1.0;

      const dur = Math.min(seg.duration, bufDur - seg.offset);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(seg.gain, now + 0.008);
      gain.gain.setValueAtTime(seg.gain, now + Math.max(0.02, dur - 0.025));
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

      src.connect(gain).connect(ctx.destination);
      src.start(now, seg.offset, dur);
      this.activeReloadSources.push(src);
      src.onended = () => {
        this.activeReloadSources = this.activeReloadSources.filter((n) => n !== src);
      };
    };

    if (this.reloadSampleBuffer) {
      trigger();
    } else {
      void this.decodeReloadSample(ctx).then(trigger);
    }
  }

  public playHitMarker(isKill = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isKill ? 1550 : 1050, now);
    osc.frequency.exponentialRampToValueAtTime(isKill ? 880 : 620, now + 0.06);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }
}

export const tacticalAudio = new TacticalAudio();
