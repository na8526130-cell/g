import { AudioQualityMode, AudioStreamMetadata, DEFAULT_EQ_BANDS, EqualizerBands, SpatialAudioPreset } from '../types/music';
import {
  attachMediaSourceUrl,
  detachHlsFromElement,
  getAttachedMediaUrl,
  isHlsStreamUrl,
} from '../utils/hlsAttach';

/**
 * Genuine Dual-Deck Web Audio API DSP Engine for kaito-music:
 * - Lossless / Hi-Res clarity EQ + zero-clipping mastering dynamics
 * - Spatial Audio (3D Cinema, Concert Hall, Studio) via M/S widening + acoustic Convolver IR + Haas spread
 * - Apple Music Sing / Karaoke Vocal Volume (0%..100%) via Mid/Side (L-R) vocal-band attenuation
 * - True overlapping Dual-Deck DJ Crossfade (equal-power cos/sin curve)
 */

interface DeckNodes {
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode | null;
  deckGain: GainNode | null;
  lowShelf: BiquadFilterNode | null;
  eqLow: BiquadFilterNode | null;
  eqMid: BiquadFilterNode | null;
  eqHigh: BiquadFilterNode | null;
  currentTrackId: string | null;
}

export interface DjDeckSnapshot {
  trackId: string | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  eqLow: number;
  eqMid: number;
  eqHigh: number;
}

class AudioDspEngine {
  private ctx: AudioContext | null = null;
  private nativeEl: HTMLAudioElement | null = null;
  private nativeFadeEl: HTMLAudioElement | null = null;
  private nativeFadeAnimFrame: number | null = null;
  private nativeTrackId: string | null = null;
  private usingNativeMode = true;
  private isMigratingMode = false;
  private primingNative = false;
  private primedNative = false;
  private decks: [DeckNodes, DeckNodes] | null = null;
  private activeDeckIdx: 0 | 1 = 0;

  // M/S Sing + Spatial processing graph
  private preSumGain: GainNode | null = null;
  private splitter: ChannelSplitterNode | null = null;
  private midLowPass: BiquadFilterNode | null = null;
  private midBandPass: BiquadFilterNode | null = null;
  private midHighPass: BiquadFilterNode | null = null;

  private midLLow: GainNode | null = null;
  private midRLow: GainNode | null = null;
  private midLVocal: GainNode | null = null;
  private midRVocal: GainNode | null = null;
  private midLHigh: GainNode | null = null;
  private midRHigh: GainNode | null = null;

  private vocalGainNode: GainNode | null = null;
  private midLowGain: GainNode | null = null;
  private midHighGain: GainNode | null = null;

  private sideLL: GainNode | null = null;
  private sideLR: GainNode | null = null;
  private sideRL: GainNode | null = null;
  private sideRR: GainNode | null = null;
  private sideWidthGain: GainNode | null = null;

  // Spatial Convolver & Stereo Haas delay
  private convolver: ConvolverNode | null = null;
  private reverbWetGain: GainNode | null = null;
  private spatialDelayR: DelayNode | null = null;
  private spatialDelayGain: GainNode | null = null;

  // Lossless / Hi-Res mastering EQ + 6-Band Graphic EQ + Limiter / Normalizer + Analyser
  private hiresLowShelf: BiquadFilterNode | null = null;
  private hiresPresence: BiquadFilterNode | null = null;
  private hiresAirShelf: BiquadFilterNode | null = null;
  private eqNodes: BiquadFilterNode[] = [];
  private compressor: DynamicsCompressorNode | null = null;
  private makeupGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private spectrumScratch: Uint8Array<ArrayBuffer> | null = null;

  // Parameters
  private vocalLevel = 100; // 0..100 (0 = off vocal / karaoke)
  private spatialPreset: SpatialAudioPreset = 'off';
  private audioQuality: AudioQualityMode = 'auto';
  private eqBands: EqualizerBands = { ...DEFAULT_EQ_BANDS };
  private loudnessNormalize = false;
  private masterVolume = 100;
  private isMuted = false;
  private playbackRate = 1.0;

  private crossfadeAnimFrame: number | null = null;
  private isCrossfading = false;
  private djMixerActive = false;
  private djCrossfaderVal = 0.5;
  private djEqDb: [{ low: number; mid: number; high: number }, { low: number; mid: number; high: number }] = [
    { low: 0, mid: 0, high: 0 },
    { low: 0, mid: 0, high: 0 },
  ];
  private timeUpdateListeners = new Set<(time: number, duration: number, trackId: string) => void>();
  private endedListeners = new Set<(trackId: string) => void>();
  private errorListeners = new Set<(trackId: string, err: string) => void>();
  private stateListeners = new Set<(playing: boolean) => void>();
  private bufferingListeners = new Set<(buffering: boolean) => void>();
  private bufferProgressListeners = new Set<(bufferedPct: number) => void>();
  private djStateListeners = new Set<() => void>();
  private unlockBound = false;
  private primingDecks = new Set<0 | 1>();
  private primedDecks = new Set<0 | 1>();
  private isCurrentlyBuffering = false;
  private stallRecoveryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.bindGlobalUnlock();
  }

  private setPlaybackAudioSession() {
    try {
      const nav = navigator as any;
      if (nav?.audioSession && nav.audioSession.type !== 'playback') {
        nav.audioSession.type = 'playback';
      }
    } catch {}
  }

  public isDspGraphRequired(_crossfadeSec = 0): boolean {
    return this.needsDspGraph();
  }

  private needsDspGraph(_crossfadeSec = 0): boolean {
    if (this.djMixerActive) return true;
    if (this.vocalLevel < 100) return true;
    if (this.spatialPreset !== 'off') return true;
    if (this.audioQuality === 'lossless' || this.audioQuality === 'hires') return true;
    if (this.loudnessNormalize) return true;
    if (Object.values(this.eqBands).some((g) => Math.abs(g) > 0.05)) return true;
    return false;
  }

  private emitBuffering(buffering: boolean) {
    if (this.isCurrentlyBuffering === buffering) return;
    this.isCurrentlyBuffering = buffering;
    this.bufferingListeners.forEach((cb) => cb(buffering));
  }

  private emitBufferedProgress(el: HTMLAudioElement) {
    try {
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
      if (dur <= 0 || !el.buffered || el.buffered.length === 0) {
        this.bufferProgressListeners.forEach((cb) => cb(0));
        return;
      }
      const cur = el.currentTime || 0;
      let maxEnd = 0;
      for (let i = 0; i < el.buffered.length; i++) {
        const start = el.buffered.start(i);
        const end = el.buffered.end(i);
        if (cur >= start - 0.5 && end > maxEnd) {
          maxEnd = end;
        } else if (end > maxEnd && i === el.buffered.length - 1) {
          maxEnd = end;
        }
      }
      const pct = Math.max(0, Math.min(100, (maxEnd / dur) * 100));
      this.bufferProgressListeners.forEach((cb) => cb(pct));
    } catch {}
  }

  private scheduleStallRecovery(el: HTMLAudioElement) {
    if (this.stallRecoveryTimer) {
      clearTimeout(this.stallRecoveryTimer);
    }
    this.stallRecoveryTimer = setTimeout(() => {
      this.stallRecoveryTimer = null;
      if (!el.paused && el.readyState >= 3) {
        this.emitBuffering(false);
        return;
      }
      if (!el.paused && el.src) {
        el.play().catch(() => {});
      }
    }, 2400);
  }

  private bindGlobalUnlock() {
    if (typeof window === 'undefined' || this.unlockBound) return;
    this.unlockBound = true;
    const handleUnlock = () => {
      this.setPlaybackAudioSession();
      if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted')) {
        this.ctx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', handleUnlock, { passive: true });
    window.addEventListener('touchstart', handleUnlock, { passive: true });
    window.addEventListener('keydown', handleUnlock, { passive: true });
  }

  public unlock() {
    try {
      this.setPlaybackAudioSession();
      const SILENT_WAV =
        'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAD///8=';

      // Always prime pure native HTMLAudioElement first inside the user gesture for iOS AVPlayer background playback
      const nativeEl = this.ensureNativeElement();
      if (nativeEl && !this.primedNative && nativeEl.paused && !nativeEl.src) {
        this.primedNative = true;
        this.primingNative = true;
        try {
          nativeEl.muted = true;
          nativeEl.src = SILENT_WAV;
          const np = nativeEl.play();
          if (np && typeof np.then === 'function') {
            np.then(() => {
              if (this.primingNative) {
                nativeEl.pause();
                nativeEl.removeAttribute('src');
                nativeEl.load();
                nativeEl.muted = false;
                this.primingNative = false;
              }
            }).catch(() => {
              nativeEl.muted = false;
              this.primingNative = false;
              this.primedNative = false;
            });
          } else {
            nativeEl.pause();
            nativeEl.removeAttribute('src');
            nativeEl.muted = false;
            this.primingNative = false;
          }
        } catch {
          nativeEl.muted = false;
          this.primingNative = false;
          this.primedNative = false;
        }
      }

      // Only initialize & unlock Web Audio DSP graph when DSP effects/crossfade are active (or already created)
      if (!this.needsDspGraph() && !this.ctx && !this.decks) {
        return;
      }

      const decks = this.ensureDecks();
      this.ensureAudioGraph();
      if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted')) {
        this.ctx.resume().catch(() => {});
      }
      // Prime both HTMLAudioElements inside user gesture so dual-deck crossfade auto-advance
      // on mobile Safari/Chrome never fails with NotAllowedError on Deck B.
      if (decks) {
        ([0, 1] as const).forEach((idx) => {
          const deck = decks[idx];
          if (this.primedDecks.has(idx) || !deck.el.paused || deck.el.src) return;
          this.primedDecks.add(idx);
          this.primingDecks.add(idx);
          try {
            deck.el.muted = true;
            deck.el.src = SILENT_WAV;
            const p = deck.el.play();
            if (p && typeof p.then === 'function') {
              p.then(() => {
                if (this.primingDecks.has(idx)) {
                  deck.el.pause();
                  deck.el.removeAttribute('src');
                  deck.el.load();
                  deck.el.muted = false;
                  this.primingDecks.delete(idx);
                }
              }).catch(() => {
                deck.el.muted = false;
                this.primingDecks.delete(idx);
                this.primedDecks.delete(idx);
              });
            } else {
              deck.el.pause();
              deck.el.removeAttribute('src');
              deck.el.muted = false;
              this.primingDecks.delete(idx);
            }
          } catch {
            deck.el.muted = false;
            this.primingDecks.delete(idx);
            this.primedDecks.delete(idx);
          }
        });
      }
    } catch {}
  }

  private notifyDjListeners() {
    this.djStateListeners.forEach((cb) => cb());
  }

  private ensureNativeElement(): HTMLAudioElement | null {
    if (typeof window === 'undefined') return null;
    if (!this.nativeEl) {
      const a = document.createElement('audio');
      a.id = 'zero-native-audio';
      a.setAttribute('referrerpolicy', 'no-referrer');
      a.setAttribute('playsinline', '');
      a.setAttribute('webkit-playsinline', '');
      a.setAttribute('x-webkit-airplay', 'allow');
      a.preload = 'auto';
      a.style.display = 'none';
      document.body.appendChild(a);

      a.addEventListener('timeupdate', () => {
        if (this.primingNative || this.isMigratingMode || !this.usingNativeMode) return;
        const trackId = this.nativeTrackId || '';
        if (!trackId || !getAttachedMediaUrl(a)) return;
        this.emitBuffering(false);
        const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
        this.timeUpdateListeners.forEach((cb) => cb(a.currentTime || 0, dur, trackId));
        this.emitBufferedProgress(a);
      });
      a.addEventListener('progress', () => {
        if (this.primingNative || this.isMigratingMode || !this.usingNativeMode) return;
        if (!this.nativeTrackId || !getAttachedMediaUrl(a)) return;
        this.emitBufferedProgress(a);
      });
      a.addEventListener('waiting', () => {
        if (this.primingNative || this.isMigratingMode || !this.usingNativeMode) return;
        if (!this.nativeTrackId || !getAttachedMediaUrl(a)) return;
        this.emitBuffering(true);
        this.scheduleStallRecovery(a);
      });
      a.addEventListener('stalled', () => {
        if (this.primingNative || this.isMigratingMode || !this.usingNativeMode) return;
        if (!this.nativeTrackId || !getAttachedMediaUrl(a)) return;
        this.emitBuffering(true);
        this.scheduleStallRecovery(a);
      });
      a.addEventListener('canplay', () => {
        if (this.primingNative || this.isMigratingMode || !this.usingNativeMode) return;
        this.emitBuffering(false);
      });
      a.addEventListener('playing', () => {
        if (this.primingNative || this.isMigratingMode || !this.usingNativeMode) return;
        this.emitBuffering(false);
      });
      a.addEventListener('ended', () => {
        if (this.primingNative || this.isMigratingMode || !this.usingNativeMode) return;
        const trackId = this.nativeTrackId || '';
        if (!trackId || !getAttachedMediaUrl(a)) return;
        this.emitBuffering(false);
        this.endedListeners.forEach((cb) => cb(trackId));
      });
      a.addEventListener('play', () => {
        if (this.primingNative) return;
        this.primedNative = true;
        this.setPlaybackAudioSession();
        if (this.isMigratingMode || !this.usingNativeMode || !this.nativeTrackId) return;
        this.stateListeners.forEach((cb) => cb(true));
      });
      a.addEventListener('pause', () => {
        if (this.primingNative || this.isMigratingMode || !this.usingNativeMode) return;
        this.emitBuffering(false);
        if (!a.ended && this.nativeTrackId) {
          this.stateListeners.forEach((cb) => cb(false));
        }
      });
      a.addEventListener('error', () => {
        if (this.primingNative || this.isMigratingMode || !this.usingNativeMode) return;
        const trackId = this.nativeTrackId || '';
        if (!trackId || !getAttachedMediaUrl(a)) return;
        this.emitBuffering(false);
        this.errorListeners.forEach((cb) => cb(trackId, a.error?.message || 'Audio element error'));
      });

      this.nativeEl = a;
    }
    return this.nativeEl;
  }

  private ensureNativeFadeElement(): HTMLAudioElement | null {
    if (typeof window === 'undefined') return null;
    if (!this.nativeFadeEl) {
      const a = document.createElement('audio');
      a.id = 'zero-native-fade-audio';
      a.setAttribute('referrerpolicy', 'no-referrer');
      a.setAttribute('playsinline', '');
      a.setAttribute('webkit-playsinline', '');
      a.preload = 'auto';
      a.style.display = 'none';
      document.body.appendChild(a);
      this.nativeFadeEl = a;
    }
    return this.nativeFadeEl;
  }

  private stopNativeFadeOut() {
    if (this.nativeFadeAnimFrame) {
      cancelAnimationFrame(this.nativeFadeAnimFrame);
      this.nativeFadeAnimFrame = null;
    }
    if (this.nativeFadeEl) {
      try {
        this.nativeFadeEl.pause();
        detachHlsFromElement(this.nativeFadeEl);
        this.nativeFadeEl.removeAttribute('src');
        this.nativeFadeEl.load();
      } catch {}
    }
  }

  private ensureDecks() {
    if (typeof window === 'undefined') return null;
    if (!this.decks) {
      const makeAudio = (id: string): HTMLAudioElement => {
        const a = document.createElement('audio');
        a.id = id;
        a.setAttribute('referrerpolicy', 'no-referrer');
        a.setAttribute('playsinline', '');
        a.setAttribute('webkit-playsinline', '');
        a.preload = 'auto';
        a.style.display = 'none';
        document.body.appendChild(a);
        return a;
      };
      const elA = makeAudio('zero-dsp-deck-a');
      const elB = makeAudio('zero-dsp-deck-b');

      const bindEvents = (el: HTMLAudioElement, deckIdx: 0 | 1) => {
        el.addEventListener('timeupdate', () => {
          if (this.primingDecks.has(deckIdx) || this.isMigratingMode) return;
          if (this.djMixerActive) {
            this.notifyDjListeners();
            return;
          }
          if (this.usingNativeMode || this.activeDeckIdx !== deckIdx) return;
          const trackId = this.decks?.[deckIdx].currentTrackId || '';
          if (!trackId || !getAttachedMediaUrl(el)) return;
          this.emitBuffering(false);
          const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
          this.timeUpdateListeners.forEach((cb) => cb(el.currentTime || 0, dur, trackId));
          this.emitBufferedProgress(el);
        });
        el.addEventListener('progress', () => {
          if (this.primingDecks.has(deckIdx) || this.isMigratingMode) return;
          if (!this.usingNativeMode && this.activeDeckIdx === deckIdx && this.decks?.[deckIdx].currentTrackId && getAttachedMediaUrl(el)) {
            this.emitBufferedProgress(el);
          }
        });
        el.addEventListener('waiting', () => {
          if (this.primingDecks.has(deckIdx) || this.isMigratingMode) return;
          if (!this.usingNativeMode && this.activeDeckIdx === deckIdx && this.decks?.[deckIdx].currentTrackId && getAttachedMediaUrl(el)) {
            this.emitBuffering(true);
            this.scheduleStallRecovery(el);
          }
        });
        el.addEventListener('stalled', () => {
          if (this.primingDecks.has(deckIdx) || this.isMigratingMode) return;
          if (!this.usingNativeMode && this.activeDeckIdx === deckIdx && this.decks?.[deckIdx].currentTrackId && getAttachedMediaUrl(el)) {
            this.emitBuffering(true);
            this.scheduleStallRecovery(el);
          }
        });
        el.addEventListener('canplay', () => {
          if (this.primingDecks.has(deckIdx) || this.isMigratingMode) return;
          if (!this.usingNativeMode && this.activeDeckIdx === deckIdx) {
            this.emitBuffering(false);
          }
        });
        el.addEventListener('playing', () => {
          if (this.primingDecks.has(deckIdx) || this.isMigratingMode) return;
          if (!this.usingNativeMode && this.activeDeckIdx === deckIdx) {
            this.emitBuffering(false);
          }
        });
        el.addEventListener('ended', () => {
          if (this.primingDecks.has(deckIdx) || this.isMigratingMode) return;
          if (this.djMixerActive) {
            this.notifyDjListeners();
            return;
          }
          if (this.usingNativeMode || this.activeDeckIdx !== deckIdx) return;
          const trackId = this.decks?.[deckIdx].currentTrackId || '';
          if (!trackId || !getAttachedMediaUrl(el)) return;
          this.emitBuffering(false);
          this.endedListeners.forEach((cb) => cb(trackId));
        });
        el.addEventListener('play', () => {
          if (this.primingDecks.has(deckIdx)) return;
          this.primedDecks.add(deckIdx);
          if (this.isMigratingMode) return;
          if (this.djMixerActive) {
            this.notifyDjListeners();
            return;
          }
          if (!this.usingNativeMode && this.activeDeckIdx === deckIdx && this.decks?.[deckIdx].currentTrackId) {
            this.stateListeners.forEach((cb) => cb(true));
          }
        });
        el.addEventListener('pause', () => {
          if (this.primingDecks.has(deckIdx) || this.isMigratingMode) return;
          if (this.djMixerActive) {
            this.notifyDjListeners();
            return;
          }
          if (!this.usingNativeMode && this.activeDeckIdx === deckIdx) {
            this.emitBuffering(false);
          }
          // Ignore natural end-of-stream pause so 'ended' triggers seamless auto-advance without pause flicker
          if (!this.usingNativeMode && !el.ended && this.activeDeckIdx === deckIdx && !this.isCrossfading && this.decks?.[deckIdx].currentTrackId) {
            this.stateListeners.forEach((cb) => cb(false));
          }
        });
        el.addEventListener('loadedmetadata', () => {
          if (this.primingDecks.has(deckIdx)) return;
          if (this.djMixerActive) this.notifyDjListeners();
        });
        el.addEventListener('error', () => {
          if (this.primingDecks.has(deckIdx) || this.isMigratingMode) return;
          if (this.djMixerActive) {
            this.notifyDjListeners();
            return;
          }
          if (this.usingNativeMode || this.activeDeckIdx !== deckIdx) return;
          const trackId = this.decks?.[deckIdx].currentTrackId || '';
          if (!trackId || !getAttachedMediaUrl(el)) return;
          this.emitBuffering(false);
          this.errorListeners.forEach((cb) => cb(trackId, el.error?.message || 'Audio element error'));
        });
      };

      bindEvents(elA, 0);
      bindEvents(elB, 1);

      this.decks = [
        { el: elA, source: null, deckGain: null, lowShelf: null, eqLow: null, eqMid: null, eqHigh: null, currentTrackId: null },
        { el: elB, source: null, deckGain: null, lowShelf: null, eqLow: null, eqMid: null, eqHigh: null, currentTrackId: null },
      ];
    }
    return this.decks;
  }

  private buildImpulseResponse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let prev = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, decay);
        // Slightly decorrelated L/R filtered acoustic noise tail
        const white = Math.random() * 2 - 1;
        prev = prev * 0.45 + white * 0.55;
        data[i] = prev * env * 0.45;
      }
    }
    return impulse;
  }

  private ensureAudioGraph() {
    const decks = this.ensureDecks();
    if (!decks || typeof window === 'undefined') return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    ctx.onstatechange = () => {
      if (
        !this.usingNativeMode &&
        (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted')
      ) {
        const active = this.decks?.[this.activeDeckIdx];
        if (active && !active.el.paused) {
          ctx.resume().catch(() => {});
        }
      }
    };
    this.ctx = ctx;

    // Pre-sum bus from both decks
    const preSum = ctx.createGain();
    preSum.gain.value = 1;
    this.preSumGain = preSum;

    for (let i = 0; i < decks.length; i++) {
      const deck = decks[i];
      deck.source = ctx.createMediaElementSource(deck.el);
      deck.lowShelf = ctx.createBiquadFilter();
      deck.lowShelf.type = 'highpass';
      deck.lowShelf.frequency.value = 10; // Transparent by default unless DJ transition filter sweeps

      deck.eqLow = ctx.createBiquadFilter();
      deck.eqLow.type = 'lowshelf';
      deck.eqLow.frequency.value = 250;
      deck.eqLow.gain.value = this.djEqDb[i as 0 | 1]?.low || 0;

      deck.eqMid = ctx.createBiquadFilter();
      deck.eqMid.type = 'peaking';
      deck.eqMid.frequency.value = 1000;
      deck.eqMid.Q.value = 0.85;
      deck.eqMid.gain.value = this.djEqDb[i as 0 | 1]?.mid || 0;

      deck.eqHigh = ctx.createBiquadFilter();
      deck.eqHigh.type = 'highshelf';
      deck.eqHigh.frequency.value = 4000;
      deck.eqHigh.gain.value = this.djEqDb[i as 0 | 1]?.high || 0;

      deck.deckGain = ctx.createGain();
      deck.deckGain.gain.value = deck === decks[this.activeDeckIdx] ? 1 : 0;

      deck.source.connect(deck.lowShelf);
      deck.lowShelf.connect(deck.eqLow);
      deck.eqLow.connect(deck.eqMid);
      deck.eqMid.connect(deck.eqHigh);
      deck.eqHigh.connect(deck.deckGain);
      deck.deckGain.connect(preSum);
    }

    // M/S Matrix for Apple Music Sing Vocal Control + Spatial Stereo Widening
    const splitter = ctx.createChannelSplitter(2);
    this.splitter = splitter;
    preSum.connect(splitter);

    // Mid = 0.5*(L + R)
    const midSummer = ctx.createGain();
    midSummer.gain.value = 1;
    const midHalfL = ctx.createGain();
    midHalfL.gain.value = 0.5;
    const midHalfR = ctx.createGain();
    midHalfR.gain.value = 0.5;
    splitter.connect(midHalfL, 0);
    splitter.connect(midHalfR, 1);
    midHalfL.connect(midSummer);
    midHalfR.connect(midSummer);

    // Split Mid into Bass (<240Hz), Vocal Band (240..4200Hz), Air (>4200Hz)
    const midLowPass = ctx.createBiquadFilter();
    midLowPass.type = 'lowpass';
    midLowPass.frequency.value = 235;
    midLowPass.Q.value = 0.707;
    this.midLowPass = midLowPass;

    const midBandPass = ctx.createBiquadFilter();
    midBandPass.type = 'bandpass';
    midBandPass.frequency.value = 1350;
    midBandPass.Q.value = 0.52;
    this.midBandPass = midBandPass;

    const midHighPass = ctx.createBiquadFilter();
    midHighPass.type = 'highpass';
    midHighPass.frequency.value = 4200;
    midHighPass.Q.value = 0.707;
    this.midHighPass = midHighPass;

    midSummer.connect(midLowPass);
    midSummer.connect(midBandPass);
    midSummer.connect(midHighPass);

    const midLowGain = ctx.createGain();
    midLowGain.gain.value = 1;
    this.midLowGain = midLowGain;

    const vocalGain = ctx.createGain();
    vocalGain.gain.value = 1;
    this.vocalGainNode = vocalGain;

    const midHighGain = ctx.createGain();
    midHighGain.gain.value = 1;
    this.midHighGain = midHighGain;

    midLowPass.connect(midLowGain);
    midBandPass.connect(vocalGain);
    midHighPass.connect(midHighGain);

    // Side L = 0.5*(L - R), Side R = 0.5*(R - L)
    const sideLBus = ctx.createGain();
    const sideRBus = ctx.createGain();
    const sLL = ctx.createGain();
    sLL.gain.value = 0.5;
    const sLR = ctx.createGain();
    sLR.gain.value = -0.5;
    const sRL = ctx.createGain();
    sRL.gain.value = -0.5;
    const sRR = ctx.createGain();
    sRR.gain.value = 0.5;

    this.sideLL = sLL;
    this.sideLR = sLR;
    this.sideRL = sRL;
    this.sideRR = sRR;

    splitter.connect(sLL, 0);
    splitter.connect(sLR, 1);
    splitter.connect(sRL, 0);
    splitter.connect(sRR, 1);
    sLL.connect(sideLBus);
    sLR.connect(sideLBus);
    sRL.connect(sideRBus);
    sRR.connect(sideRBus);

    const sideWidthGain = ctx.createGain();
    sideWidthGain.gain.value = 1.0;
    this.sideWidthGain = sideWidthGain;

    const sideOutL = ctx.createGain();
    const sideOutR = ctx.createGain();
    sideLBus.connect(sideWidthGain);
    sideWidthGain.connect(sideOutL);
    // Use another gain linked for Right side
    const sideWidthGainR = ctx.createGain();
    sideWidthGainR.gain.value = 1.0;
    sideRBus.connect(sideWidthGainR);
    sideWidthGainR.connect(sideOutR);

    // Keep right side width synchronized via reference on object
    (this as any)._sideWidthGainR = sideWidthGainR;

    // Recombine L & R via Merger
    const merger = ctx.createChannelMerger(2);
    const outL = ctx.createGain();
    const outR = ctx.createGain();

    this.midLLow = ctx.createGain();
    this.midRLow = ctx.createGain();
    this.midLVocal = ctx.createGain();
    this.midRVocal = ctx.createGain();
    this.midLHigh = ctx.createGain();
    this.midRHigh = ctx.createGain();

    midLowGain.connect(this.midLLow);
    midLowGain.connect(this.midRLow);
    vocalGain.connect(this.midLVocal);
    vocalGain.connect(this.midRVocal);
    midHighGain.connect(this.midLHigh);
    midHighGain.connect(this.midRHigh);

    this.midLLow.connect(outL);
    this.midLVocal.connect(outL);
    this.midLHigh.connect(outL);
    sideOutL.connect(outL);

    this.midRLow.connect(outR);
    this.midRVocal.connect(outR);
    this.midRHigh.connect(outR);
    sideOutR.connect(outR);

    outL.connect(merger, 0, 0);
    outR.connect(merger, 0, 1);

    // Lossless / Hi-Res Mastering EQ Chain
    const hiresLow = ctx.createBiquadFilter();
    hiresLow.type = 'lowshelf';
    hiresLow.frequency.value = 65;
    hiresLow.gain.value = 0;
    this.hiresLowShelf = hiresLow;

    const hiresPres = ctx.createBiquadFilter();
    hiresPres.type = 'peaking';
    hiresPres.frequency.value = 3200;
    hiresPres.Q.value = 0.8;
    hiresPres.gain.value = 0;
    this.hiresPresence = hiresPres;

    const hiresAir = ctx.createBiquadFilter();
    hiresAir.type = 'highshelf';
    hiresAir.frequency.value = 12500;
    hiresAir.gain.value = 0;
    this.hiresAirShelf = hiresAir;

    // 6-Band Graphic EQ Chain (60Hz, 170Hz, 450Hz, 1.2kHz, 3.6kHz, 10kHz)
    const eqDefs: Array<{ type: BiquadFilterType; freq: number; q?: number }> = [
      { type: 'lowshelf', freq: 60 },
      { type: 'peaking', freq: 170, q: 1.0 },
      { type: 'peaking', freq: 450, q: 1.0 },
      { type: 'peaking', freq: 1200, q: 1.0 },
      { type: 'peaking', freq: 3600, q: 1.0 },
      { type: 'highshelf', freq: 10000 },
    ];
    this.eqNodes = eqDefs.map((def) => {
      const f = ctx.createBiquadFilter();
      f.type = def.type;
      f.frequency.value = def.freq;
      if (def.q) f.Q.value = def.q;
      f.gain.value = 0;
      return f;
    });

    merger.connect(hiresLow);
    hiresLow.connect(hiresPres);
    hiresPres.connect(hiresAir);

    let eqTail: AudioNode = hiresAir;
    for (const node of this.eqNodes) {
      eqTail.connect(node);
      eqTail = node;
    }

    // Spatial Convolver (Dolby Atmos-style acoustic soundstage)
    const convolver = ctx.createConvolver();
    convolver.buffer = this.buildImpulseResponse(ctx, 1.35, 2.8);
    this.convolver = convolver;

    const reverbWet = ctx.createGain();
    reverbWet.gain.value = 0;
    this.reverbWetGain = reverbWet;

    const spatialDelayR = ctx.createDelay(0.05);
    spatialDelayR.delayTime.value = 0.011;
    this.spatialDelayR = spatialDelayR;

    const spatialDelayGain = ctx.createGain();
    spatialDelayGain.gain.value = 0;
    this.spatialDelayGain = spatialDelayGain;

    // Gentle Limiter / Loudness Normalizer -> Makeup Gain -> Master Gain -> Destination (+ Analyser tap)
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -8;
    compressor.knee.value = 18;
    compressor.ratio.value = 2.5;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.16;
    this.compressor = compressor;

    const makeupGain = ctx.createGain();
    makeupGain.gain.value = 1.0;
    this.makeupGain = makeupGain;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.isMuted ? 0 : this.masterVolume / 100;
    this.masterGain = masterGain;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.78;
    this.analyser = analyser;
    this.spectrumScratch = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

    eqTail.connect(compressor);
    eqTail.connect(convolver);
    convolver.connect(reverbWet);
    reverbWet.connect(compressor);

    eqTail.connect(spatialDelayR);
    spatialDelayR.connect(spatialDelayGain);
    spatialDelayGain.connect(compressor);

    compressor.connect(makeupGain);
    makeupGain.connect(masterGain);
    masterGain.connect(ctx.destination);
    masterGain.connect(analyser);

    this.applyAllDspParams();
  }

  private applyAllDspParams() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    // 1. Vocal Level (Apple Music Sing: 100% original -> 0% karaoke vocal suppressed)
    const vNorm = Math.max(0, Math.min(1, this.vocalLevel / 100));
    if (this.vocalGainNode) {
      this.vocalGainNode.gain.setTargetAtTime(vNorm, now, 0.03);
    }
    // Slight stereo accompaniment lift when vocal is reduced so music stays rich & full
    const karaokeSideBoost = vNorm < 0.75 ? 1 + (0.75 - vNorm) * 0.45 : 1.0;

    // 2. Spatial Audio Preset (Dolby Atmos-style soundstage)
    let spatialWidth = 1.0;
    let reverbWet = 0.0;
    let haasWet = 0.0;

    if (this.spatialPreset === 'studio') {
      spatialWidth = 1.28;
      reverbWet = 0.14;
      haasWet = 0.08;
      if (this.convolver) this.convolver.buffer = this.buildImpulseResponse(this.ctx, 0.65, 3.6);
    } else if (this.spatialPreset === 'cinema') {
      spatialWidth = 1.52;
      reverbWet = 0.24;
      haasWet = 0.14;
      if (this.convolver) this.convolver.buffer = this.buildImpulseResponse(this.ctx, 1.25, 2.6);
    } else if (this.spatialPreset === 'concert') {
      spatialWidth = 1.72;
      reverbWet = 0.36;
      haasWet = 0.18;
      if (this.convolver) this.convolver.buffer = this.buildImpulseResponse(this.ctx, 2.1, 2.1);
    }

    const finalSideWidth = spatialWidth * karaokeSideBoost;
    if (this.sideWidthGain) {
      this.sideWidthGain.gain.setTargetAtTime(finalSideWidth, now, 0.04);
    }
    const sideGainR = (this as any)._sideWidthGainR as GainNode | undefined;
    if (sideGainR) {
      sideGainR.gain.setTargetAtTime(finalSideWidth, now, 0.04);
    }
    if (this.reverbWetGain) {
      this.reverbWetGain.gain.setTargetAtTime(reverbWet, now, 0.05);
    }
    if (this.spatialDelayGain) {
      this.spatialDelayGain.gain.setTargetAtTime(haasWet, now, 0.05);
    }

    // 3. Lossless / Hi-Res Clarity Curve
    let lowDb = 0;
    let presDb = 0;
    let airDb = 0;
    if (this.audioQuality === 'lossless') {
      lowDb = 1.2;
      presDb = 1.0;
      airDb = 1.8;
    } else if (this.audioQuality === 'hires') {
      lowDb = 1.8;
      presDb = 1.6;
      airDb = 2.8;
    }
    if (this.hiresLowShelf) this.hiresLowShelf.gain.setTargetAtTime(lowDb, now, 0.05);
    if (this.hiresPresence) this.hiresPresence.gain.setTargetAtTime(presDb, now, 0.05);
    if (this.hiresAirShelf) this.hiresAirShelf.gain.setTargetAtTime(airDb, now, 0.05);

    // 4. 6-Band Graphic EQ
    if (this.eqNodes.length === 6) {
      const bandValues = [
        this.eqBands.b60,
        this.eqBands.b170,
        this.eqBands.b450,
        this.eqBands.b1200,
        this.eqBands.b3600,
        this.eqBands.b10000,
      ];
      this.eqNodes.forEach((node, idx) => {
        const clamped = Math.max(-12, Math.min(12, bandValues[idx] || 0));
        node.gain.setTargetAtTime(clamped, now, 0.03);
      });
    }

    // 5. Loudness Normalization (Consistent Perceived Volume)
    if (this.compressor) {
      if (this.loudnessNormalize) {
        this.compressor.threshold.setTargetAtTime(-19, now, 0.05);
        this.compressor.knee.setTargetAtTime(24, now, 0.05);
        this.compressor.ratio.setTargetAtTime(4.5, now, 0.05);
        this.compressor.attack.setTargetAtTime(0.003, now, 0.05);
        this.compressor.release.setTargetAtTime(0.22, now, 0.05);
      } else {
        this.compressor.threshold.setTargetAtTime(-8, now, 0.05);
        this.compressor.knee.setTargetAtTime(18, now, 0.05);
        this.compressor.ratio.setTargetAtTime(2.5, now, 0.05);
        this.compressor.attack.setTargetAtTime(0.004, now, 0.05);
        this.compressor.release.setTargetAtTime(0.16, now, 0.05);
      }
    }
    if (this.makeupGain) {
      this.makeupGain.gain.setTargetAtTime(this.loudnessNormalize ? 1.32 : 1.0, now, 0.05);
    }

    // 6. Master Gain
    if (this.masterGain) {
      const target = this.isMuted ? 0 : Math.max(0, Math.min(1, this.masterVolume / 100));
      this.masterGain.gain.setTargetAtTime(target, now, 0.02);
    }
  }

  private syncPlaybackModeIfNeeded() {
    if (this.djMixerActive) return;
    const shouldUseNative = !this.needsDspGraph();
    if (shouldUseNative === this.usingNativeMode) return;

    const currentEl = this.getCurrentElement();
    const currentTrackId = this.usingNativeMode
      ? this.nativeTrackId
      : this.decks?.[this.activeDeckIdx].currentTrackId || null;
    const currentSrc = getAttachedMediaUrl(currentEl);
    const wasPlaying = Boolean(currentEl && !currentEl.paused);
    const resumeSec = currentEl && Number.isFinite(currentEl.currentTime) ? currentEl.currentTime : 0;

    if (!currentTrackId || !currentSrc) {
      this.usingNativeMode = shouldUseNative;
      return;
    }

    this.isMigratingMode = true;
    try {
      if (currentEl && !currentEl.paused) {
        currentEl.pause();
      }
      this.loadAndPlay({
        trackId: currentTrackId,
        src: currentSrc,
        startSec: resumeSec,
        autoplay: wasPlaying,
        crossfadeSec: 0,
      }).finally(() => {
        this.isMigratingMode = false;
      });
    } catch {
      this.isMigratingMode = false;
    }
  }

  public setVocalLevel(level: number) {
    this.vocalLevel = Math.max(0, Math.min(100, Math.round(level)));
    this.applyAllDspParams();
    this.syncPlaybackModeIfNeeded();
  }

  public setSpatialPreset(preset: SpatialAudioPreset) {
    this.spatialPreset = preset;
    this.applyAllDspParams();
    this.syncPlaybackModeIfNeeded();
  }

  public setAudioQuality(q: AudioQualityMode) {
    this.audioQuality = q;
    this.applyAllDspParams();
    this.syncPlaybackModeIfNeeded();
  }

  public setEqBands(bands: EqualizerBands) {
    this.eqBands = { ...bands };
    this.applyAllDspParams();
    this.syncPlaybackModeIfNeeded();
  }

  public setLoudnessNormalize(enabled: boolean) {
    this.loudnessNormalize = Boolean(enabled);
    this.applyAllDspParams();
    this.syncPlaybackModeIfNeeded();
  }

  public getSpectrumBars(count = 24): number[] {
    if (!this.analyser || !this.spectrumScratch || this.usingNativeMode) {
      return new Array(count).fill(0);
    }
    try {
      this.analyser.getByteFrequencyData(this.spectrumScratch);
      const binCount = Math.min(this.spectrumScratch.length, 48);
      const out: number[] = [];
      for (let i = 0; i < count; i++) {
        const start = Math.floor((i / count) * binCount);
        const end = Math.max(start + 1, Math.floor(((i + 1) / count) * binCount));
        let sum = 0;
        for (let b = start; b < end; b++) {
          sum += this.spectrumScratch[b];
        }
        out.push(Math.min(1, sum / ((end - start) * 255)));
      }
      return out;
    } catch {
      return new Array(count).fill(0);
    }
  }

  public setVolume(vol: number, muted: boolean) {
    this.masterVolume = Math.max(0, Math.min(100, vol));
    this.isMuted = muted;
    this.applyAllDspParams();
    const htmlVol = muted ? 0 : this.masterVolume / 100;
    if (this.nativeEl) {
      this.nativeEl.volume = htmlVol;
      this.nativeEl.muted = muted;
    }
    if (this.decks) {
      this.decks.forEach((d) => {
        if (!this.ctx) d.el.volume = htmlVol;
        else d.el.volume = 1; // MasterGain controls output when WebAudio active
      });
    }
  }

  public setPlaybackRate(rate: number) {
    this.playbackRate = rate;
    if (this.nativeEl) {
      this.nativeEl.playbackRate = rate;
    }
    if (this.decks) {
      this.decks.forEach((d) => {
        d.el.playbackRate = rate;
      });
    }
  }

  public getEngineTelemetry(): Partial<AudioStreamMetadata> {
    return {
      sampleRateHz: this.ctx?.sampleRate || 48000,
      usingDirectDsp: !this.usingNativeMode,
    };
  }

  public getCurrentElement(): HTMLAudioElement | null {
    if (this.usingNativeMode && !this.djMixerActive) {
      return this.nativeEl || this.ensureNativeElement();
    }
    return this.decks ? this.decks[this.activeDeckIdx].el : null;
  }

  private applyCrossOriginForSrc(el: HTMLAudioElement, src: string, requireCors = true) {
    try {
      const isDirectLocal =
        !src ||
        src.startsWith('blob:') ||
        src.startsWith('data:') ||
        src.startsWith('/') ||
        (typeof window !== 'undefined' && src.startsWith(window.location.origin));
      if (!requireCors || isDirectLocal) {
        el.removeAttribute('crossorigin');
      } else {
        el.crossOrigin = 'anonymous';
      }
    } catch {}
  }

  public async loadAndPlay(params: {
    trackId: string;
    src: string;
    startSec?: number;
    autoplay?: boolean;
    crossfadeSec?: number;
    djEqSweep?: boolean;
  }) {
    this.setPlaybackAudioSession();

    // Pure native HTML5 <audio> path (bypasses AudioContext/crossOrigin so direct streams + iOS AVPlayer work cleanly)
    if (!this.needsDspGraph(params.crossfadeSec || 0)) {
      const nativeEl = this.ensureNativeElement();
      if (!nativeEl) return;

      this.usingNativeMode = true;
      if (this.crossfadeAnimFrame) cancelAnimationFrame(this.crossfadeAnimFrame);
      this.isCrossfading = false;
      this.decks?.forEach((d) => {
        if (!d.el.paused) d.el.pause();
      });

      const isHidden = typeof document !== 'undefined' && document.hidden;
      const oldNativeUrl = getAttachedMediaUrl(nativeEl);
      const shouldNativeCrossfade =
        Boolean(params.crossfadeSec && params.crossfadeSec > 0.3) &&
        !isHidden &&
        Boolean(this.nativeTrackId && this.nativeTrackId !== params.trackId) &&
        Boolean(oldNativeUrl && !isHlsStreamUrl(oldNativeUrl) && !nativeEl.paused && !nativeEl.error) &&
        params.autoplay !== false;

      this.stopNativeFadeOut();
      if (shouldNativeCrossfade) {
        const fadeOutEl = this.ensureNativeFadeElement();
        if (fadeOutEl) {
          try {
            const oldSrc = oldNativeUrl;
            const oldTime = nativeEl.currentTime || 0;
            const targetVol = this.isMuted ? 0 : Math.max(0, Math.min(1, this.masterVolume / 100));
            fadeOutEl.muted = this.isMuted;
            fadeOutEl.volume = targetVol;
            fadeOutEl.playbackRate = nativeEl.playbackRate || this.playbackRate;
            attachMediaSourceUrl(fadeOutEl, oldSrc, { requireCors: false });
            const seekOld = () => {
              try {
                if (oldTime > 0.1) fadeOutEl.currentTime = oldTime;
              } catch {}
            };
            if (fadeOutEl.readyState >= 1) seekOld();
            else fadeOutEl.addEventListener('loadedmetadata', seekOld, { once: true });
            fadeOutEl.play().catch(() => {});

            const fadeMs = Math.min(8000, Math.max(600, (params.crossfadeSec || 3) * 1000));
            const startTs = performance.now();
            const tickNativeFade = (nowTs: number) => {
              const p = Math.min(1, (nowTs - startTs) / fadeMs);
              const vol = this.isMuted ? 0 : Math.max(0, Math.min(1, this.masterVolume / 100));
              try {
                fadeOutEl.volume = vol * Math.cos(p * Math.PI * 0.5);
                nativeEl.volume = vol * Math.sin(p * Math.PI * 0.5);
              } catch {}
              if (p < 1) {
                this.nativeFadeAnimFrame = requestAnimationFrame(tickNativeFade);
              } else {
                this.stopNativeFadeOut();
                try {
                  nativeEl.volume = this.isMuted ? 0 : Math.max(0, Math.min(1, this.masterVolume / 100));
                } catch {}
              }
            };
            this.nativeFadeAnimFrame = requestAnimationFrame(tickNativeFade);
          } catch {
            this.stopNativeFadeOut();
          }
        }
      }

      this.primingNative = false;
      nativeEl.setAttribute('referrerpolicy', 'no-referrer');
      nativeEl.muted = this.isMuted;
      nativeEl.volume = shouldNativeCrossfade ? 0 : this.isMuted ? 0 : this.masterVolume / 100;

      const isSameTrack =
        this.nativeTrackId === params.trackId &&
        getAttachedMediaUrl(nativeEl) === params.src &&
        !nativeEl.error &&
        nativeEl.readyState > 0;
      this.nativeTrackId = params.trackId;
      if (!isSameTrack) {
        attachMediaSourceUrl(nativeEl, params.src, {
          requireCors: false,
          onHlsFatalError: (err) => {
            if (this.nativeTrackId === params.trackId && !this.isMigratingMode && this.usingNativeMode) {
              this.emitBuffering(false);
              this.errorListeners.forEach((cb) => cb(params.trackId, err));
            }
          },
        });
      }
      nativeEl.playbackRate = this.playbackRate;
      if (typeof params.startSec === 'number' && params.startSec > 0 && (!isSameTrack || Math.abs(nativeEl.currentTime - params.startSec) > 0.6)) {
        if (nativeEl.readyState >= 1) {
          nativeEl.currentTime = params.startSec;
        } else {
          const targetSec = params.startSec;
          nativeEl.addEventListener(
            'loadedmetadata',
            () => {
              if (this.nativeTrackId === params.trackId) {
                nativeEl.currentTime = targetSec;
              }
            },
            { once: true }
          );
        }
      }

      if (params.autoplay !== false) {
        await nativeEl.play().catch((e) => {
          this.stopNativeFadeOut();
          nativeEl.volume = this.isMuted ? 0 : this.masterVolume / 100;
          if (e?.name === 'AbortError') return;
          if (e?.name === 'NotAllowedError') {
            this.stateListeners.forEach((cb) => cb(false));
            return;
          }
          this.errorListeners.forEach((cb) => cb(params.trackId, e?.message || 'Play blocked'));
        });
      } else {
        this.stopNativeFadeOut();
        nativeEl.pause();
      }
      return;
    }

    // Web Audio API DSP graph path (Vocal control / Spatial / Lossless-HiRes / Loudness / EQ / DJ Mixer)
    this.stopNativeFadeOut();
    this.usingNativeMode = false;
    if (this.nativeEl && !this.nativeEl.paused) {
      this.nativeEl.pause();
    }

    const decks = this.ensureDecks();
    if (!decks) return;

    try {
      this.ensureAudioGraph();
    } catch {}

    const prevIdx = this.activeDeckIdx;
    const prevDeck = decks[prevIdx];
    const shouldCrossfade =
      Boolean(params.crossfadeSec && params.crossfadeSec > 0.3) &&
      prevDeck.currentTrackId &&
      prevDeck.currentTrackId !== params.trackId &&
      !prevDeck.el.paused;

    if (shouldCrossfade && this.ctx && prevDeck.deckGain) {
      const nextIdx: 0 | 1 = prevIdx === 0 ? 1 : 0;
      const nextDeck = decks[nextIdx];
      this.activeDeckIdx = nextIdx;

      if (this.crossfadeAnimFrame) cancelAnimationFrame(this.crossfadeAnimFrame);
      this.isCrossfading = true;

      this.primingDecks.delete(nextIdx);
      nextDeck.el.muted = false;
      nextDeck.currentTrackId = params.trackId;
      if (getAttachedMediaUrl(nextDeck.el) !== params.src || nextDeck.el.error) {
        attachMediaSourceUrl(nextDeck.el, params.src, {
          requireCors: true,
          onHlsFatalError: (err) => {
            if (nextDeck.currentTrackId === params.trackId && !this.isMigratingMode && !this.usingNativeMode) {
              this.isCrossfading = false;
              this.emitBuffering(false);
              this.errorListeners.forEach((cb) => cb(params.trackId, err));
            }
          },
        });
      }
      nextDeck.el.playbackRate = this.playbackRate;
      if (typeof params.startSec === 'number' && params.startSec > 0) {
        if (nextDeck.el.readyState >= 1) {
          nextDeck.el.currentTime = params.startSec;
        } else {
          const targetSec = params.startSec;
          nextDeck.el.addEventListener(
            'loadedmetadata',
            () => {
              if (nextDeck.currentTrackId === params.trackId) {
                nextDeck.el.currentTime = targetSec;
              }
            },
            { once: true }
          );
        }
      }

      if (nextDeck.deckGain) {
        nextDeck.deckGain.gain.setValueAtTime(0, this.ctx.currentTime);
      }
      let nextPlayBlocked = false;
      let nextPlayError: any = null;
      if (params.autoplay !== false) {
        if (this.ctx && this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        await nextDeck.el.play().catch((e) => {
          if (e?.name === 'AbortError') return;
          if (e?.name === 'NotAllowedError') {
            nextPlayBlocked = true;
          } else {
            nextPlayError = e;
          }
        });
      }

      if (nextPlayError) {
        this.isCrossfading = false;
        nextDeck.el.pause();
        prevDeck.el.pause();
        this.errorListeners.forEach((cb) => cb(params.trackId, nextPlayError?.message || 'Audio play error'));
        return;
      }

      if (nextPlayBlocked) {
        // Fallback cleanly to the already-unlocked deck if Deck B wasn't unlocked yet on mobile
        this.isCrossfading = false;
        this.activeDeckIdx = prevIdx;
        nextDeck.el.pause();
        if (this.ctx) {
          const t = this.ctx.currentTime;
          prevDeck.deckGain?.gain.setValueAtTime(1, t);
          nextDeck.deckGain?.gain.setValueAtTime(0, t);
        }
        await this.loadAndPlay({
          ...params,
          crossfadeSec: 0,
        });
        return;
      }

      const fadeMs = Math.min(12000, Math.max(800, (params.crossfadeSec || 4) * 1000));
      const startTime = performance.now();

      const tickCrossfade = (nowTs: number) => {
        const elapsed = nowTs - startTime;
        const p = Math.min(1, elapsed / fadeMs);
        // Equal-power DJ crossfade curve (cos / sin)
        const fadeOut = Math.cos(p * Math.PI * 0.5);
        const fadeIn = Math.sin(p * Math.PI * 0.5);

        if (this.ctx) {
          const t = this.ctx.currentTime;
          prevDeck.deckGain?.gain.setValueAtTime(fadeOut, t);
          nextDeck.deckGain?.gain.setValueAtTime(fadeIn, t);
          if (params.djEqSweep && prevDeck.lowShelf) {
            // Subtle DJ high-pass bass cut on outgoing track during crossover
            prevDeck.lowShelf.frequency.setValueAtTime(10 + p * 340, t);
          }
        }

        if (p < 1) {
          this.crossfadeAnimFrame = requestAnimationFrame(tickCrossfade);
        } else {
          this.isCrossfading = false;
          prevDeck.el.pause();
          prevDeck.el.currentTime = 0;
          if (prevDeck.lowShelf && this.ctx) {
            prevDeck.lowShelf.frequency.setValueAtTime(10, this.ctx.currentTime);
          }
        }
      };

      this.crossfadeAnimFrame = requestAnimationFrame(tickCrossfade);
      return;
    }

    // Standard single-deck load/play
    if (this.crossfadeAnimFrame) cancelAnimationFrame(this.crossfadeAnimFrame);
    this.isCrossfading = false;
    const otherIdx: 0 | 1 = prevIdx === 0 ? 1 : 0;
    decks[otherIdx].el.pause();

    const activeDeck = decks[this.activeDeckIdx];
    this.primingDecks.delete(this.activeDeckIdx);
    activeDeck.el.muted = false;
    if (this.ctx) {
      const t = this.ctx.currentTime;
      activeDeck.deckGain?.gain.setValueAtTime(1, t);
      decks[otherIdx].deckGain?.gain.setValueAtTime(0, t);
    }

    const isSameTrack =
      activeDeck.currentTrackId === params.trackId &&
      getAttachedMediaUrl(activeDeck.el) === params.src &&
      !activeDeck.el.error &&
      activeDeck.el.readyState > 0;
    activeDeck.currentTrackId = params.trackId;
    if (!isSameTrack) {
      attachMediaSourceUrl(activeDeck.el, params.src, {
        requireCors: true,
        onHlsFatalError: (err) => {
          if (activeDeck.currentTrackId === params.trackId && !this.isMigratingMode && !this.usingNativeMode) {
            this.emitBuffering(false);
            this.errorListeners.forEach((cb) => cb(params.trackId, err));
          }
        },
      });
    }
    activeDeck.el.playbackRate = this.playbackRate;
    if (typeof params.startSec === 'number' && params.startSec > 0 && !isSameTrack) {
      if (activeDeck.el.readyState >= 1) {
        activeDeck.el.currentTime = params.startSec;
      } else {
        const targetSec = params.startSec;
        activeDeck.el.addEventListener(
          'loadedmetadata',
          () => {
            if (activeDeck.currentTrackId === params.trackId) {
              activeDeck.el.currentTime = targetSec;
            }
          },
          { once: true }
        );
      }
    }

    if (params.autoplay !== false) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      await activeDeck.el.play().catch((e) => {
        if (e?.name === 'AbortError') return;
        if (e?.name === 'NotAllowedError') {
          this.stateListeners.forEach((cb) => cb(false));
          return;
        }
        this.errorListeners.forEach((cb) => cb(params.trackId, e?.message || 'Play blocked'));
      });
    } else {
      activeDeck.el.pause();
    }
  }

  public play() {
    this.setPlaybackAudioSession();
    if (this.usingNativeMode && !this.djMixerActive) {
      const nativeEl = this.ensureNativeElement();
      if (nativeEl && nativeEl.paused && getAttachedMediaUrl(nativeEl) && this.nativeTrackId) {
        nativeEl.play().catch(() => {});
      }
      return;
    }
    try {
      this.ensureAudioGraph();
      if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted')) {
        this.ctx.resume().catch(() => {});
      }
    } catch {}
    const el = this.getCurrentElement();
    if (el && el.paused && getAttachedMediaUrl(el)) {
      el.play().catch(() => {});
    }
  }

  public pause() {
    this.stopNativeFadeOut();
    if (this.nativeEl && !this.nativeEl.paused) {
      this.nativeEl.pause();
    }
    this.decks?.forEach((d) => d.el.pause());
  }

  public seekTo(seconds: number) {
    const el = this.getCurrentElement();
    if (el && Number.isFinite(seconds)) {
      el.currentTime = Math.max(0, seconds);
    }
  }

  public stopAll(clearTrack = false) {
    if (this.crossfadeAnimFrame) cancelAnimationFrame(this.crossfadeAnimFrame);
    this.isCrossfading = false;
    this.stopNativeFadeOut();
    if (this.nativeEl) {
      if (!this.nativeEl.paused) this.nativeEl.pause();
      if (clearTrack) {
        try {
          detachHlsFromElement(this.nativeEl);
          this.nativeEl.removeAttribute('src');
          this.nativeEl.load();
        } catch {}
        this.nativeTrackId = null;
      }
    }
    this.decks?.forEach((d) => {
      if (!d.el.paused) d.el.pause();
      if (clearTrack) {
        try {
          detachHlsFromElement(d.el);
          d.el.removeAttribute('src');
          d.el.load();
        } catch {}
        d.currentTrackId = null;
      }
    });
    if (clearTrack) {
      this.emitBuffering(false);
    }
  }

  public onTimeUpdate(cb: (time: number, duration: number, trackId: string) => void) {
    this.timeUpdateListeners.add(cb);
    return () => this.timeUpdateListeners.delete(cb);
  }

  public onEnded(cb: (trackId: string) => void) {
    this.endedListeners.add(cb);
    return () => this.endedListeners.delete(cb);
  }

  public onError(cb: (trackId: string, err: string) => void) {
    this.errorListeners.add(cb);
    return () => this.errorListeners.delete(cb);
  }

  public onStateChange(cb: (playing: boolean) => void) {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  public onBufferingChange(cb: (buffering: boolean) => void) {
    this.bufferingListeners.add(cb);
    return () => this.bufferingListeners.delete(cb);
  }

  public onBufferProgress(cb: (bufferedPct: number) => void) {
    this.bufferProgressListeners.add(cb);
    return () => this.bufferProgressListeners.delete(cb);
  }

  // =====================================
  // Interactive Dual-Deck DJ Mixer API
  // =====================================
  public setDjMixerActive(active: boolean) {
    this.djMixerActive = active;
    if (active) {
      this.usingNativeMode = false;
      if (this.nativeEl && !this.nativeEl.paused) {
        this.nativeEl.pause();
      }
      this.ensureDecks();
      try {
        this.ensureAudioGraph();
      } catch {}
      this.setDjManualCrossfader(this.djCrossfaderVal);
    } else {
      this.resetDjNodes();
      this.usingNativeMode = !this.needsDspGraph();
    }
    this.notifyDjListeners();
  }

  public async loadDjDeckTrack(deckIdx: 0 | 1, src: string, trackId: string) {
    const decks = this.ensureDecks();
    if (!decks) return;
    try {
      this.ensureAudioGraph();
    } catch {}
    const deck = decks[deckIdx];
    const wasSame =
      deck.currentTrackId === trackId && getAttachedMediaUrl(deck.el) === src && !deck.el.error;
    deck.currentTrackId = trackId;
    if (!wasSame) {
      deck.el.pause();
      attachMediaSourceUrl(deck.el, src, { requireCors: true });
    }
    this.notifyDjListeners();
  }

  public async toggleDjDeckPlay(deckIdx: 0 | 1): Promise<boolean> {
    const decks = this.ensureDecks();
    if (!decks) return false;
    try {
      this.ensureAudioGraph();
    } catch {}
    const deck = decks[deckIdx];
    if (deck.el.paused) {
      await deck.el.play().catch(() => {});
    } else {
      deck.el.pause();
    }
    this.notifyDjListeners();
    return !deck.el.paused;
  }

  public seekDjDeck(deckIdx: 0 | 1, sec: number) {
    const deck = this.decks?.[deckIdx];
    if (deck && Number.isFinite(sec)) {
      deck.el.currentTime = Math.max(0, sec);
      this.notifyDjListeners();
    }
  }

  public setDjDeckRate(deckIdx: 0 | 1, rate: number) {
    const deck = this.decks?.[deckIdx];
    const clamped = Math.max(0.75, Math.min(1.25, rate));
    if (deck) {
      deck.el.playbackRate = clamped;
      this.notifyDjListeners();
    }
  }

  public setDjDeckEq(deckIdx: 0 | 1, eq: { low?: number; mid?: number; high?: number }) {
    const cur = this.djEqDb[deckIdx];
    if (typeof eq.low === 'number') cur.low = Math.max(-18, Math.min(12, eq.low));
    if (typeof eq.mid === 'number') cur.mid = Math.max(-18, Math.min(12, eq.mid));
    if (typeof eq.high === 'number') cur.high = Math.max(-18, Math.min(12, eq.high));

    const deck = this.decks?.[deckIdx];
    if (deck && this.ctx) {
      const now = this.ctx.currentTime;
      if (deck.eqLow) deck.eqLow.gain.setTargetAtTime(cur.low, now, 0.02);
      if (deck.eqMid) deck.eqMid.gain.setTargetAtTime(cur.mid, now, 0.02);
      if (deck.eqHigh) deck.eqHigh.gain.setTargetAtTime(cur.high, now, 0.02);
    }
    this.notifyDjListeners();
  }

  public setDjManualCrossfader(val: number) {
    const p = Math.max(0, Math.min(1, val));
    this.djCrossfaderVal = p;
    const gainA = Math.cos(p * Math.PI * 0.5);
    const gainB = Math.sin(p * Math.PI * 0.5);
    if (this.decks && this.ctx) {
      const now = this.ctx.currentTime;
      this.decks[0].deckGain?.gain.setTargetAtTime(gainA, now, 0.02);
      this.decks[1].deckGain?.gain.setTargetAtTime(gainB, now, 0.02);
    } else if (this.decks) {
      const volScale = this.isMuted ? 0 : this.masterVolume / 100;
      this.decks[0].el.volume = gainA * volScale;
      this.decks[1].el.volume = gainB * volScale;
    }
    this.notifyDjListeners();
  }

  public resetDjNodes() {
    this.djEqDb = [
      { low: 0, mid: 0, high: 0 },
      { low: 0, mid: 0, high: 0 },
    ];
    this.djCrossfaderVal = 0.5;
    if (this.decks) {
      this.decks.forEach((d, idx) => {
        d.el.pause();
        d.el.playbackRate = this.playbackRate;
        if (this.ctx) {
          const now = this.ctx.currentTime;
          d.eqLow?.gain.setTargetAtTime(0, now, 0.02);
          d.eqMid?.gain.setTargetAtTime(0, now, 0.02);
          d.eqHigh?.gain.setTargetAtTime(0, now, 0.02);
          d.deckGain?.gain.setTargetAtTime(idx === this.activeDeckIdx ? 1 : 0, now, 0.02);
        }
      });
    }
    this.notifyDjListeners();
  }

  public getDjState(): {
    decks: [DjDeckSnapshot, DjDeckSnapshot];
    crossfader: number;
  } {
    const readDeck = (idx: 0 | 1): DjDeckSnapshot => {
      const d = this.decks?.[idx];
      const eq = this.djEqDb[idx];
      return {
        trackId: d?.currentTrackId || null,
        playing: Boolean(d && !d.el.paused),
        currentTime: d?.el.currentTime || 0,
        duration: d && Number.isFinite(d.el.duration) ? d.el.duration : 0,
        playbackRate: d?.el.playbackRate || 1,
        eqLow: eq.low,
        eqMid: eq.mid,
        eqHigh: eq.high,
      };
    };
    return {
      decks: [readDeck(0), readDeck(1)],
      crossfader: this.djCrossfaderVal,
    };
  }

  public onDjStateChange(cb: () => void) {
    this.djStateListeners.add(cb);
    return () => this.djStateListeners.delete(cb);
  }
}

export const audioDspEngine = new AudioDspEngine();

