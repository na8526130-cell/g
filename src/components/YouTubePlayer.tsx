import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePlayer } from '../context/PlayerContext';
import { audioDspEngine } from '../services/audioDspEngine';
import { forceRefreshSharedBlobUrl } from '../services/offlineStorage';
import {
  BridgeAudioTrack,
  BridgeVideoTrack,
  ResolvedDirectYtStreams,
  evictResolvedYtStream,
  fetchStreamBlobViaBridge,
  pickAudioStreamFormat,
  resolveDirectYtStreams,
} from '../utils/ytStreamBridge';
import {
  attachMediaSourceUrl,
  canPlayHlsStream,
  detachHlsFromElement,
  getAttachedMediaUrl,
} from '../utils/hlsAttach';
import {
  X,
  Tv,
  Maximize2,
  Minimize2,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  MessageSquare,
  FileText,
  Volume2,
  VolumeX,
  Music,
  Zap,
  RefreshCw,
} from 'lucide-react';

function formatSeconds(secs: number): string {
  if (isNaN(secs) || secs < 0) return '0:00';
  const total = Math.floor(secs);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
}

export const YouTubePlayer: React.FC = () => {
  const {
    currentTrack,
    isPlaying,
    progress,
    duration,
    seekTo,
    togglePlay,
    prevTrack,
    nextTrack,
    volume,
    setVolume,
    isMuted,
    toggleMute,
    playerMode,
    setPlayerMode,
    videoLayout,
    setVideoLayout,
    danmakuEnabled,
    setDanmakuEnabled,
    setLyricsOpen,
    backgroundPlaybackEnabled,
    playbackRate,
    userIntendedPlayingRef,
    onPlayerTimeUpdate,
    onPlayerStateChange,
    onPlayerTrackEnded,
    onPlayerError,
    trackTimestamps,
    digestMode,
    toggleDigestMode,
    digestRemainingSec,
    shouldUseDirectDsp,
    audioQuality,
    crossfadeDuration,
    djEqSweep,
    setAudioStreamMeta,
    showToast,
    setIsBuffering,
    setBufferedPercent,
  } = usePlayer();

  const containerRef = useRef<HTMLDivElement>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const syncAudioElRef = useRef<HTMLAudioElement | null>(null);

  const shouldUseDirectDspRef = useRef<boolean>(shouldUseDirectDsp);
  shouldUseDirectDspRef.current = shouldUseDirectDsp;
  const isPlayingRef = useRef<boolean>(isPlaying);
  isPlayingRef.current = isPlaying;
  const volumeRef = useRef<number>(volume);
  volumeRef.current = volume;
  const isMutedRef = useRef<boolean>(isMuted);
  isMutedRef.current = isMuted;
  const playbackRateRef = useRef<number>(playbackRate);
  playbackRateRef.current = playbackRate;
  const crossfadeDurationRef = useRef<number>(crossfadeDuration);
  crossfadeDurationRef.current = crossfadeDuration;
  const djEqSweepRef = useRef<boolean>(djEqSweep);
  djEqSweepRef.current = djEqSweep;
  const bgPlaybackRef = useRef(backgroundPlaybackEnabled);
  bgPlaybackRef.current = backgroundPlaybackEnabled;
  const audioQualityRef = useRef(audioQuality);
  audioQualityRef.current = audioQuality;
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const playerModeRef = useRef(playerMode);
  playerModeRef.current = playerMode;

  const onTimeUpdateCbRef = useRef(onPlayerTimeUpdate);
  onTimeUpdateCbRef.current = onPlayerTimeUpdate;
  const onEndedCbRef = useRef(onPlayerTrackEnded);
  onEndedCbRef.current = onPlayerTrackEnded;
  const onStateChangeCbRef = useRef(onPlayerStateChange);
  onStateChangeCbRef.current = onPlayerStateChange;
  const onErrorCbRef = useRef(onPlayerError);
  onErrorCbRef.current = onPlayerError;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const setIsBufferingRef = useRef(setIsBuffering);
  setIsBufferingRef.current = setIsBuffering;
  const setBufferedPercentRef = useRef(setBufferedPercent);
  setBufferedPercentRef.current = setBufferedPercent;
  const setAudioStreamMetaRef = useRef(setAudioStreamMeta);
  setAudioStreamMetaRef.current = setAudioStreamMeta;

  const dspLastLoadAtRef = useRef<number>(0);
  const audioLoadSeqRef = useRef<number>(0);
  const videoLoadSeqRef = useRef<number>(0);
  const retriedSharedBlobIdsRef = useRef<Set<string>>(new Set());
  const bridgeBlobUrlRef = useRef<{ trackId: string; url: string } | null>(null);
  const lastKnownTimeRef = useRef<number>(0);
  const prevEngineTrackRef = useRef<{ trackId: string; mode: 'dsp' | 'video' } | null>(null);

  // Ordered audio stream fallback state for the current track
  const audioCandidatesRef = useRef<{
    trackId: string;
    targetYtId: string;
    candidates: BridgeAudioTrack[];
    idx: number;
    blobTried: boolean;
    forceRefreshed: boolean;
    serverFallbackTried: boolean;
  } | null>(null);

  const buildServerAudioFallbackCandidate = useCallback(
    (ytId: string, qual: string): BridgeAudioTrack => ({
      url: `/api/music/audio-stream/${encodeURIComponent(ytId)}?quality=${encodeURIComponent(qual || 'high')}`,
      label: 'サーバー経由 (AAC)',
      mimeType: 'audio/mp4',
      codecLabel: 'AAC (Proxy)',
      bitrateKbps: 128,
      sampleRateHz: 48000,
      contentLength: 0,
      codecScore: 1,
      clientKey: 'SERVER_PROXY',
      verified: true,
    }),
    []
  );

  // Video stream state (Normal combined vs High-Quality adaptive video+audio)
  const [videoStreamMode, setVideoStreamMode] = useState<'normal' | 'hq'>('normal');
  const videoStreamModeRef = useRef<'normal' | 'hq'>('normal');
  videoStreamModeRef.current = videoStreamMode;

  const [videoFormats, setVideoFormats] = useState<BridgeVideoTrack[]>([]);
  const [selectedVideoFormatIdx, setSelectedVideoFormatIdx] = useState<number>(0);
  const [videoStatusMsg, setVideoStatusMsg] = useState<string>('');
  const [videoResolved, setVideoResolved] = useState<ResolvedDirectYtStreams | null>(null);
  const videoResolvedRef = useRef<ResolvedDirectYtStreams | null>(null);
  videoResolvedRef.current = videoResolved;

  const activeVideoListRef = useRef<BridgeVideoTrack[]>([]);
  const activeVideoIdxRef = useRef<number>(0);
  const activeSyncAudioUrlRef = useRef<string>('');
  const videoForceRefreshedRef = useRef<boolean>(false);
  const primedVideoRef = useRef<boolean>(false);
  const videoLastLoadAtRef = useRef<number>(0);
  const tryNextVideoFallbackRef = useRef<(() => void) | null>(null);

  const revokeBridgeBlob = () => {
    if (bridgeBlobUrlRef.current) {
      try {
        URL.revokeObjectURL(bridgeBlobUrlRef.current.url);
      } catch {}
      bridgeBlobUrlRef.current = null;
    }
  };

  const stopDirectVideoElements = useCallback(() => {
    const v = videoElRef.current;
    const a = syncAudioElRef.current;
    activeSyncAudioUrlRef.current = '';
    if (v) {
      try {
        v.pause();
        detachHlsFromElement(v);
        v.removeAttribute('src');
        v.load();
      } catch {}
    }
    if (a) {
      try {
        a.pause();
        detachHlsFromElement(a);
        a.removeAttribute('src');
        a.load();
      } catch {}
    }
  }, []);

  const applyVideoFormat = useCallback(
    (fmt: BridgeVideoTrack, resumeSec = -1) => {
      const v = videoElRef.current;
      const a = syncAudioElRef.current;
      if (!v || !fmt?.url) return;

      setVideoStatusMsg('');
      setIsBufferingRef.current(true);
      videoLastLoadAtRef.current = Date.now();

      const targetTime = resumeSec >= 0 ? resumeSec : v.currentTime || 0;
      const syncUrl = fmt.audioUrl || '';
      activeSyncAudioUrlRef.current = syncUrl;

      v.muted = isMutedRef.current;
      v.volume = isMutedRef.current ? 0 : Math.max(0, Math.min(1, volumeRef.current / 100));
      v.playbackRate = playbackRateRef.current || 1;
      attachMediaSourceUrl(v, fmt.url, {
        mimeType: fmt.mimeType,
        requireCors: false,
        onHlsFatalError: () => {
          tryNextVideoFallbackRef.current?.();
        },
      });

      if (a) {
        if (syncUrl) {
          a.muted = isMutedRef.current;
          a.volume = isMutedRef.current ? 0 : Math.max(0, Math.min(1, volumeRef.current / 100));
          a.playbackRate = playbackRateRef.current || 1;
          attachMediaSourceUrl(a, syncUrl, {
            requireCors: false,
            onHlsFatalError: () => {
              tryNextVideoFallbackRef.current?.();
            },
          });
        } else {
          try {
            a.pause();
            detachHlsFromElement(a);
            a.removeAttribute('src');
            a.load();
          } catch {}
        }
      }

      if (targetTime > 0.5) {
        const applyTime = (el: HTMLMediaElement) => {
          const seekFn = () => {
            try {
              el.currentTime = targetTime;
            } catch {}
          };
          if (el.readyState >= 1) seekFn();
          else el.addEventListener('loadedmetadata', seekFn, { once: true });
        };
        applyTime(v);
        if (a && syncUrl) applyTime(a);
      }

      const tr = currentTrackRef.current;
      if (tr) {
        setAudioStreamMetaRef.current({
          videoId: tr.podcastVideoId || tr.id,
          quality: audioQualityRef.current,
          codec: fmt.isHls
            ? 'HLS Direct Stream'
            : fmt.audioUrl
            ? `HD Stream (${fmt.label} + AAC)`
            : `MP4 Direct (${fmt.label})`,
          bitrateKbps: fmt.height >= 1080 ? 2500 : fmt.height >= 720 ? 1500 : 600,
          sampleRateHz: 48000,
          channels: 2,
          mimeType: fmt.mimeType || 'video/mp4',
          usingDirectDsp: false,
        });
      }

      if (userIntendedPlayingRef.current || isPlayingRef.current) {
        v.play().catch((err) => {
          if (err?.name === 'AbortError') return;
          if (err?.name === 'NotAllowedError') {
            onStateChangeCbRef.current(false);
          }
        });
        if (a && syncUrl) {
          a.play().catch(() => {});
        }
      }
    },
    [userIntendedPlayingRef]
  );

  // Register global __streamVideoPlayer interface for PlayerContext commands
  useEffect(() => {
    const SILENT_WAV =
      'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAD///8=';
    const api = {
      prime: () => {
        const v = videoElRef.current;
        const a = syncAudioElRef.current;
        if (!v || primedVideoRef.current || getAttachedMediaUrl(v) || !v.paused) return;
        primedVideoRef.current = true;
        try {
          if (a && !getAttachedMediaUrl(a) && a.paused) {
            a.muted = true;
            a.src = SILENT_WAV;
            a.play()
              .then(() => {
                if (!activeSyncAudioUrlRef.current) {
                  a.pause();
                  a.removeAttribute('src');
                  a.load();
                  a.muted = isMutedRef.current;
                }
              })
              .catch(() => {
                a.muted = isMutedRef.current;
              });
          }
        } catch {}
      },
      play: () => {
        const v = videoElRef.current;
        const a = syncAudioElRef.current;
        if (v && getAttachedMediaUrl(v)) {
          v.play().catch(() => {});
          if (activeSyncAudioUrlRef.current && a && getAttachedMediaUrl(a)) {
            if (Math.abs(a.currentTime - v.currentTime) > 0.25) {
              try {
                a.currentTime = v.currentTime;
              } catch {}
            }
            a.play().catch(() => {});
          }
        }
      },
      pause: () => {
        const v = videoElRef.current;
        const a = syncAudioElRef.current;
        if (v && !v.paused) v.pause();
        if (a && !a.paused) a.pause();
      },
      seekTo: (sec: number) => {
        const v = videoElRef.current;
        const a = syncAudioElRef.current;
        const clamped = Math.max(0, sec);
        if (v && getAttachedMediaUrl(v) && Number.isFinite(clamped)) {
          try {
            v.currentTime = clamped;
          } catch {}
        }
        if (a && activeSyncAudioUrlRef.current && getAttachedMediaUrl(a) && Number.isFinite(clamped)) {
          try {
            a.currentTime = clamped;
          } catch {}
        }
      },
      setVolume: (vol: number, muted: boolean) => {
        const htmlVol = muted ? 0 : Math.max(0, Math.min(1, vol / 100));
        if (videoElRef.current) {
          videoElRef.current.volume = htmlVol;
          videoElRef.current.muted = muted;
        }
        if (syncAudioElRef.current) {
          syncAudioElRef.current.volume = htmlVol;
          syncAudioElRef.current.muted = muted;
        }
      },
      setPlaybackRate: (rate: number) => {
        if (videoElRef.current) videoElRef.current.playbackRate = rate;
        if (syncAudioElRef.current) syncAudioElRef.current.playbackRate = rate;
      },
      getCurrentTime: () => videoElRef.current?.currentTime || 0,
      getDuration: () => videoElRef.current?.duration || 0,
    };

    (window as any).__streamVideoPlayer = api;
    return () => {
      if ((window as any).__streamVideoPlayer === api) {
        (window as any).__streamVideoPlayer = null;
      }
    };
  }, []);

  // Build ordered deduplicated candidate list for audio-only streaming (HLS AAC first, then direct AAC, then Opus/muxed)
  const buildOrderedAudioCandidates = (
    resolved: ResolvedDirectYtStreams,
    qual: string
  ): BridgeAudioTrack[] => {
    const primary = pickAudioStreamFormat(resolved, qual, { preferHls: true });
    const out: BridgeAudioTrack[] = [];
    const seen = new Set<string>();
    const isAac = (t: BridgeAudioTrack) =>
      !t.isMuxed &&
      !t.isHls &&
      (t.codecLabel === 'AAC' ||
        t.codecLabel === 'M4A' ||
        String(t.mimeType || '').toLowerCase().includes('mp4'));
    const pushIf = (t?: BridgeAudioTrack | null) => {
      if (!t?.url || seen.has(t.url)) return;
      seen.add(t.url);
      out.push(t);
    };
    pushIf(primary);
    const verifiedHls = resolved.audioList.filter((t) => t.verified && t.isHls);
    const unverifiedHls = resolved.audioList.filter((t) => !t.verified && t.isHls);
    const verifiedAac = resolved.audioList.filter((t) => t.verified && isAac(t));
    const unverifiedAac = resolved.audioList.filter((t) => !t.verified && isAac(t));
    const verifiedOtherAudio = resolved.audioList.filter(
      (t) => t.verified && !t.isHls && !t.isMuxed && !isAac(t)
    );
    const unverifiedOtherAudio = resolved.audioList.filter(
      (t) => !t.verified && !t.isHls && !t.isMuxed && !isAac(t)
    );
    const verifiedMux = resolved.audioList.filter((t) => t.verified && t.isMuxed);
    const unverifiedMux = resolved.audioList.filter((t) => !t.verified && t.isMuxed);

    verifiedHls.forEach(pushIf);
    verifiedAac.forEach(pushIf);
    unverifiedHls.forEach(pushIf);
    unverifiedAac.forEach(pushIf);
    verifiedOtherAudio.forEach(pushIf);
    unverifiedOtherAudio.forEach(pushIf);
    verifiedMux.forEach(pushIf);
    unverifiedMux.forEach(pushIf);
    return out;
  };

  // Load candidate index into audioDspEngine
  const playAudioCandidate = useCallback(
    async (
      trackId: string,
      targetYtId: string,
      candidate: BridgeAudioTrack,
      opts: { startSec?: number; autoplay?: boolean; useBlob?: boolean } = {}
    ) => {
      let playableSrc = candidate.url;
      if (opts.useBlob) {
        const blob = await fetchStreamBlobViaBridge(candidate.url, {
          mimeType: candidate.mimeType,
          contentLength: candidate.contentLength,
        });
        if (currentTrackRef.current?.id !== trackId) return;
        revokeBridgeBlob();
        playableSrc = URL.createObjectURL(blob);
        bridgeBlobUrlRef.current = { trackId, url: playableSrc };
      }

      if (currentTrackRef.current?.id !== trackId) return;

      setAudioStreamMetaRef.current({
        videoId: targetYtId,
        quality: audioQualityRef.current,
        codec: candidate.codecLabel,
        bitrateKbps: candidate.bitrateKbps || 128,
        sampleRateHz: candidate.sampleRateHz || 48000,
        channels: 2,
        mimeType: candidate.mimeType,
        usingDirectDsp: true,
      });

      dspLastLoadAtRef.current = Date.now();
      audioDspEngine.loadAndPlay({
        trackId,
        src: playableSrc,
        startSec: opts.startSec && opts.startSec > 0 ? opts.startSec : undefined,
        autoplay: opts.autoplay ?? (isPlayingRef.current || userIntendedPlayingRef.current),
        crossfadeSec:
          opts.startSec && opts.startSec > 0
            ? 0
            : typeof document !== 'undefined' && document.hidden
            ? 0
            : crossfadeDurationRef.current,
        djEqSweep: djEqSweepRef.current,
      });
    },
    [userIntendedPlayingRef]
  );

  // Subscribe to Dual-Deck Web Audio / Native <audio> DSP Engine events
  useEffect(() => {
    const unsubTime = audioDspEngine.onTimeUpdate((cur, dur, tid) => {
      if (!shouldUseDirectDspRef.current) return;
      if (!currentTrackRef.current || !tid || tid !== currentTrackRef.current.id) return;
      lastKnownTimeRef.current = cur;
      const fallbackDur = currentTrackRef.current?.durationSeconds || 0;
      onTimeUpdateCbRef.current(cur, dur > 0 ? dur : fallbackDur);
    });

    const unsubEnded = audioDspEngine.onEnded((tid) => {
      if (!shouldUseDirectDspRef.current) return;
      if (!currentTrackRef.current || !tid || tid !== currentTrackRef.current.id) return;
      onEndedCbRef.current();
    });

    const bgAutoResumeRef = { count: 0, ts: 0 };
    const unsubState = audioDspEngine.onStateChange((playing) => {
      if (!shouldUseDirectDspRef.current) return;
      if (!playing && userIntendedPlayingRef.current && (document.hidden || !document.hasFocus())) {
        const now = Date.now();
        if (now - bgAutoResumeRef.ts > 4000) {
          bgAutoResumeRef.count = 0;
          bgAutoResumeRef.ts = now;
        }
        if (bgAutoResumeRef.count < 1) {
          bgAutoResumeRef.count += 1;
          audioDspEngine.play();
          return;
        }
      }
      if (playing) {
        bgAutoResumeRef.count = 0;
      }
      onStateChangeCbRef.current(playing);
    });

    const unsubErr = audioDspEngine.onError((tid) => {
      const tr = currentTrackRef.current;
      if (!tr || !tid || tr.id !== tid || !shouldUseDirectDspRef.current) return;

      if ((tr.isSharedOffline || tr.id.startsWith('shared_')) && !retriedSharedBlobIdsRef.current.has(tr.id)) {
        retriedSharedBlobIdsRef.current.add(tr.id);
        forceRefreshSharedBlobUrl(tr.id).then((freshUrl) => {
          if (freshUrl && currentTrackRef.current?.id === tr.id) {
            audioDspEngine.loadAndPlay({
              trackId: tr.id,
              src: freshUrl,
              autoplay: true,
              crossfadeSec: 0,
            });
            return;
          }
          showToastRef.current('音声ストリームの読み込みに失敗しました', 'warning', 3200);
        });
        return;
      }

      if (tr.isLocal || tr.isSharedOffline || (tr.trackType === 'podcast' && tr.audioUrl && !tr.podcastVideoId)) {
        showToastRef.current('音声ストリームの読み込みに失敗しました', 'warning', 3200);
        return;
      }

      const targetYtId = tr.podcastVideoId || tr.id;
      const state = audioCandidatesRef.current;

      const tryNextAudioCandidate = async () => {
        if (!state || state.trackId !== tr.id) return false;
        const dspRequired = audioDspEngine.isDspGraphRequired(crossfadeDurationRef.current);
        const pureAudioOnly = state.candidates.filter((c) => !c.isMuxed && !c.isHls);
        const currentCand = state.candidates[state.idx];

        // 1. If Web Audio DSP failed on a non-HLS direct URL, recover immediately via Origin:null bridge Blob
        if (
          dspRequired &&
          !state.blobTried &&
          currentCand &&
          !currentCand.isHls &&
          currentCand.clientKey !== 'SERVER_PROXY'
        ) {
          const blobCand = pureAudioOnly.find((c) => c.clientKey !== 'SERVER_PROXY') ||
            (!currentCand.isHls && currentCand.clientKey !== 'SERVER_PROXY' ? currentCand : undefined);
          if (blobCand && !blobCand.isHls) {
            state.blobTried = true;
            try {
              await playAudioCandidate(tr.id, targetYtId, blobCand, {
                startSec: lastKnownTimeRef.current || 0,
                autoplay: true,
                useBlob: true,
              });
              return true;
            } catch {
              // continue to remaining candidates
            }
          }
        }

        // 2. Try next pure audio-only or HLS candidate before muxed video/mp4 or Blob fallback
        const nextIdx = state.idx + 1;
        if (
          nextIdx < state.candidates.length &&
          nextIdx < 10 &&
          !state.candidates[nextIdx].isMuxed
        ) {
          state.idx = nextIdx;
          const nextCand = state.candidates[nextIdx];
          await playAudioCandidate(tr.id, targetYtId, nextCand, {
            startSec: lastKnownTimeRef.current || 0,
            autoplay: true,
            useBlob: false,
          });
          return true;
        }

        // 3. Try Origin:null bridge Blob on primary non-HLS direct AAC stream
        if (!state.blobTried) {
          const blobCand =
            pureAudioOnly.find((c) => c.clientKey !== 'SERVER_PROXY') ||
            state.candidates.find((c) => !c.isHls && c.clientKey !== 'SERVER_PROXY');
          if (blobCand && !blobCand.isHls) {
            state.blobTried = true;
            try {
              await playAudioCandidate(tr.id, targetYtId, blobCand, {
                startSec: lastKnownTimeRef.current || 0,
                autoplay: true,
                useBlob: true,
              });
              return true;
            } catch {
              // continue
            }
          }
        }

        // 4. Force fresh InnerTube stream resolution once (with fresh visitor_id / URLs)
        if (!state.forceRefreshed) {
          state.forceRefreshed = true;
          evictResolvedYtStream(targetYtId);
          const fresh = await resolveDirectYtStreams(targetYtId, {
            forceRefresh: true,
            needVideo: false,
          });
          if (currentTrackRef.current?.id === tr.id && fresh) {
            const freshCandidates = buildOrderedAudioCandidates(fresh, audioQualityRef.current);
            if (freshCandidates.length > 0) {
              audioCandidatesRef.current = {
                trackId: tr.id,
                targetYtId,
                candidates: freshCandidates,
                idx: 0,
                blobTried: false,
                forceRefreshed: true,
                serverFallbackTried: state.serverFallbackTried,
              };
              await playAudioCandidate(tr.id, targetYtId, freshCandidates[0], {
                startSec: lastKnownTimeRef.current || 0,
                autoplay: true,
                useBlob: false,
              });
              return true;
            }
          }
        }

        // 5. Try muxed fallback if available
        if (nextIdx < state.candidates.length && nextIdx < 10) {
          state.idx = nextIdx;
          const nextCand = state.candidates[nextIdx];
          await playAudioCandidate(tr.id, targetYtId, nextCand, {
            startSec: lastKnownTimeRef.current || 0,
            autoplay: true,
            useBlob: false,
          });
          return true;
        }

        // 6. Final fallback: Render / GAS server audio proxy (InnerTube + Piped + Invidious)
        if (!state.serverFallbackTried && /^[a-zA-Z0-9_-]{11}$/.test(targetYtId)) {
          state.serverFallbackTried = true;
          const serverCand = buildServerAudioFallbackCandidate(targetYtId, audioQualityRef.current);
          await playAudioCandidate(tr.id, targetYtId, serverCand, {
            startSec: lastKnownTimeRef.current || 0,
            autoplay: true,
            useBlob: false,
          });
          return true;
        }

        return false;
      };

      tryNextAudioCandidate()
        .then((handled) => {
          if (!handled && currentTrackRef.current?.id === tr.id) {
            onErrorCbRef.current(5, '音声ストリームの取得に失敗しました');
          }
        })
        .catch(() => {
          if (currentTrackRef.current?.id === tr.id) {
            onErrorCbRef.current(5, '音声ストリームの取得に失敗しました');
          }
        });
    });

    return () => {
      unsubTime();
      unsubEnded();
      unsubState();
      unsubErr();
      revokeBridgeBlob();
    };
  }, [playAudioCandidate, userIntendedPlayingRef]);

  // Reset per-track trackers when track changes
  useEffect(() => {
    lastKnownTimeRef.current = 0;
    if (currentTrack?.id) {
      retriedSharedBlobIdsRef.current.delete(currentTrack.id);
    }
    if (bridgeBlobUrlRef.current && bridgeBlobUrlRef.current.trackId !== currentTrack?.id) {
      revokeBridgeBlob();
    }
  }, [currentTrack?.id]);

  // Main Playback Orchestrator (Audio Direct Stream vs MV Direct Video+Audio Stream)
  useEffect(() => {
    if (!currentTrack) {
      audioLoadSeqRef.current += 1;
      videoLoadSeqRef.current += 1;
      prevEngineTrackRef.current = null;
      audioCandidatesRef.current = null;
      activeVideoListRef.current = [];
      audioDspEngine.stopAll(true);
      stopDirectVideoElements();
      setAudioStreamMeta(null);
      setVideoFormats([]);
      setVideoResolved(null);
      setVideoStatusMsg('');
      return;
    }

    const targetYtId = currentTrack.podcastVideoId || currentTrack.id;
    const isTrackChange = prevEngineTrackRef.current?.trackId !== currentTrack.id;

    if (shouldUseDirectDsp) {
      // Switching to Audio stream mode (cover / offline / local / podcast)
      videoLoadSeqRef.current += 1;
      dspLastLoadAtRef.current = Date.now();
      let handoffSec = 0;
      if (
        prevEngineTrackRef.current?.mode === 'video' &&
        prevEngineTrackRef.current.trackId === currentTrack.id &&
        videoElRef.current
      ) {
        handoffSec = Math.max(0, videoElRef.current.currentTime || lastKnownTimeRef.current || 0);
      }
      stopDirectVideoElements();
      activeVideoListRef.current = [];
      audioCandidatesRef.current = null;
      prevEngineTrackRef.current = { trackId: currentTrack.id, mode: 'dsp' };

      const isLocalOrShared = Boolean(
        currentTrack.isLocal || currentTrack.isSharedOffline || currentTrack.id.startsWith('shared_')
      );
      if ((isLocalOrShared || currentTrack.isCachedOffline) && currentTrack.audioUrl) {
        const streamSrc = currentTrack.audioUrl;
        setAudioStreamMeta({
          videoId: currentTrack.id,
          quality: audioQuality,
          codec: currentTrack.audioMimeType?.includes('flac')
            ? 'FLAC Lossless'
            : currentTrack.isCachedOffline && !currentTrack.isLocal
            ? 'Offline Cache Audio + DSP'
            : 'Local Master Audio',
          bitrateKbps: currentTrack.isLocal ? 1411 : 256,
          sampleRateHz: audioDspEngine.getEngineTelemetry().sampleRateHz || 48000,
          channels: 2,
          mimeType: currentTrack.audioMimeType || 'audio/mp4',
          usingDirectDsp: true,
        });
        const el = audioDspEngine.getCurrentElement();
        const sameSrcLoaded = Boolean(
          el && !el.error && el.src && (el.src === streamSrc || el.src.endsWith(streamSrc))
        );
        if (!sameSrcLoaded || handoffSec > 0) {
          dspLastLoadAtRef.current = Date.now();
          audioDspEngine.loadAndPlay({
            trackId: currentTrack.id,
            src: streamSrc,
            startSec: handoffSec > 0 ? handoffSec : undefined,
            autoplay: isPlayingRef.current || userIntendedPlayingRef.current,
            crossfadeSec:
              handoffSec > 0 || (typeof document !== 'undefined' && document.hidden)
                ? 0
                : crossfadeDuration,
            djEqSweep,
          });
        } else if (isPlayingRef.current) {
          audioDspEngine.play();
        } else {
          audioDspEngine.pause();
        }
        return;
      }

      if (isLocalOrShared && !currentTrack.audioUrl) {
        audioDspEngine.stopAll();
        if (currentTrack.isSharedOffline || currentTrack.id.startsWith('shared_')) {
          forceRefreshSharedBlobUrl(currentTrack.id).then((freshUrl) => {
            if (freshUrl && currentTrackRef.current?.id === currentTrack.id) {
              audioDspEngine.loadAndPlay({
                trackId: currentTrack.id,
                src: freshUrl,
                autoplay: isPlayingRef.current,
                crossfadeSec: 0,
              });
            }
          });
        }
        return;
      }

      if (currentTrack.trackType === 'podcast' && currentTrack.audioUrl) {
        const streamSrc = `/api/podcasts/proxy-audio?url=${encodeURIComponent(currentTrack.audioUrl)}`;
        setAudioStreamMeta({
          videoId: currentTrack.id,
          quality: 'high',
          codec: 'Podcast RSS Audio + DSP',
          bitrateKbps: 192,
          sampleRateHz: audioDspEngine.getEngineTelemetry().sampleRateHz || 48000,
          channels: 2,
          mimeType: 'audio/mpeg',
          usingDirectDsp: true,
        });
        dspLastLoadAtRef.current = Date.now();
        audioDspEngine.loadAndPlay({
          trackId: currentTrack.id,
          src: streamSrc,
          startSec: handoffSec > 0 ? handoffSec : undefined,
          autoplay: isPlayingRef.current || userIntendedPlayingRef.current,
          crossfadeSec:
            handoffSec > 0 || (typeof document !== 'undefined' && document.hidden)
              ? 0
              : crossfadeDuration,
          djEqSweep,
        });
        return;
      }

      // Online YouTube track -> resolve directly via Origin:null InnerTube bridge (zero YouTube iframe embed!)
      const seq = ++audioLoadSeqRef.current;
      dspLastLoadAtRef.current = Date.now();
      setIsBufferingRef.current(true);

      // When quality changes on the same track, preserve playback position instead of restarting at 0
      const sameTrackResumeSec = !isTrackChange && handoffSec === 0
        ? Math.max(0, audioDspEngine.getCurrentElement()?.currentTime || lastKnownTimeRef.current || 0)
        : handoffSec;

      const fallbackToServerProxy = () => {
        if (audioLoadSeqRef.current !== seq || currentTrackRef.current?.id !== currentTrack.id) return;
        if (!/^[a-zA-Z0-9_-]{11}$/.test(targetYtId)) {
          onErrorCbRef.current(5, '音声ストリームを取得できませんでした');
          return;
        }
        const serverCand = buildServerAudioFallbackCandidate(targetYtId, audioQuality);
        audioCandidatesRef.current = {
          trackId: currentTrack.id,
          targetYtId,
          candidates: [serverCand],
          idx: 0,
          blobTried: true,
          forceRefreshed: true,
          serverFallbackTried: true,
        };
        playAudioCandidate(currentTrack.id, targetYtId, serverCand, {
          startSec: sameTrackResumeSec > 0 ? sameTrackResumeSec : undefined,
          autoplay: isPlayingRef.current || userIntendedPlayingRef.current,
          useBlob: false,
        }).catch(() => {
          if (audioLoadSeqRef.current !== seq || currentTrackRef.current?.id !== currentTrack.id) return;
          onErrorCbRef.current(5, '音声ストリームを取得できませんでした');
        });
      };

      resolveDirectYtStreams(targetYtId, { needVideo: false })
        .then((resolved) => {
          if (audioLoadSeqRef.current !== seq || currentTrackRef.current?.id !== currentTrack.id) return;
          if (!resolved || resolved.audioList.length === 0) {
            fallbackToServerProxy();
            return;
          }
          const candidates = buildOrderedAudioCandidates(resolved, audioQuality);
          if (candidates.length === 0) {
            fallbackToServerProxy();
            return;
          }
          audioCandidatesRef.current = {
            trackId: currentTrack.id,
            targetYtId,
            candidates,
            idx: 0,
            blobTried: false,
            forceRefreshed: false,
            serverFallbackTried: false,
          };
          return playAudioCandidate(currentTrack.id, targetYtId, candidates[0], {
            startSec: sameTrackResumeSec > 0 ? sameTrackResumeSec : undefined,
            autoplay: isPlayingRef.current || userIntendedPlayingRef.current,
            useBlob: false,
          });
        })
        .catch(() => {
          fallbackToServerProxy();
        });
      return;
    }

    // Switching to Direct Video Stream mode (MV Theater / PiP)
    audioLoadSeqRef.current += 1;
    videoLastLoadAtRef.current = Date.now();
    audioCandidatesRef.current = null;
    let handoffSec = 0;
    if (
      prevEngineTrackRef.current?.mode === 'dsp' &&
      prevEngineTrackRef.current.trackId === currentTrack.id
    ) {
      handoffSec =
        audioDspEngine.getCurrentElement()?.currentTime || lastKnownTimeRef.current || 0;
    }
    audioDspEngine.stopAll(true);
    if (isTrackChange) {
      stopDirectVideoElements();
      activeVideoListRef.current = [];
      setVideoFormats([]);
      setVideoResolved(null);
    }
    prevEngineTrackRef.current = { trackId: currentTrack.id, mode: 'video' };

    const vSeq = ++videoLoadSeqRef.current;
    videoForceRefreshedRef.current = false;
    setVideoStatusMsg('');
    setIsBufferingRef.current(true);

    resolveDirectYtStreams(targetYtId, { needVideo: true })
      .then((resolved) => {
        if (videoLoadSeqRef.current !== vSeq || currentTrackRef.current?.id !== currentTrack.id) return;
        if (!resolved) {
          setVideoStatusMsg('動画ストリームを取得できませんでした。再取得をお試しください。');
          setIsBufferingRef.current(false);
          onErrorCbRef.current(5, '動画ストリームを取得できませんでした');
          return;
        }
        setVideoResolved(resolved);

        const preferHq = videoStreamModeRef.current === 'hq' && resolved.hqList.length > 0;
        const list = preferHq
          ? resolved.hqList
          : resolved.combined.length > 0
          ? resolved.combined
          : resolved.hqList;
        const effectiveMode: 'normal' | 'hq' =
          preferHq || resolved.combined.length === 0 ? 'hq' : 'normal';
        if (videoStreamModeRef.current !== effectiveMode) {
          setVideoStreamMode(effectiveMode);
        }

        activeVideoListRef.current = list;
        activeVideoIdxRef.current = 0;
        setVideoFormats(list);
        setSelectedVideoFormatIdx(0);

        if (list.length > 0) {
          applyVideoFormat(list[0], handoffSec > 0.5 ? handoffSec : -1);
        } else if (canPlayHlsStream() && resolved.hlsManifestUrl) {
          const hlsFmt: BridgeVideoTrack = {
            url: resolved.hlsManifestUrl,
            audioUrl: '',
            label: '自動 (HLS)',
            mimeType: 'application/vnd.apple.mpegurl',
            height: 720,
            hasAudio: true,
            codecScore: 4,
            clientKey: resolved.clientKey,
            verified: true,
            isHls: true,
          };
          activeVideoListRef.current = [hlsFmt];
          activeVideoIdxRef.current = 0;
          setVideoFormats([hlsFmt]);
          setSelectedVideoFormatIdx(0);
          applyVideoFormat(hlsFmt, handoffSec > 0.5 ? handoffSec : -1);
        } else {
          setVideoStatusMsg('利用可能な動画ストリームが見つかりませんでした。');
          setIsBufferingRef.current(false);
          onErrorCbRef.current(5, '利用可能な動画ストリームが見つかりません');
        }
      })
      .catch(() => {
        if (videoLoadSeqRef.current !== vSeq || currentTrackRef.current?.id !== currentTrack.id) return;
        setVideoStatusMsg('ストリーム解析エラー。再取得ボタンをお試しください。');
        setIsBufferingRef.current(false);
      });
  }, [
    currentTrack?.id,
    currentTrack?.podcastVideoId,
    currentTrack?.audioUrl,
    shouldUseDirectDsp,
    audioQuality,
    applyVideoFormat,
    playAudioCandidate,
    stopDirectVideoElements,
  ]);

  // Attach <video> & synced <audio> listeners for MV Theater / PiP mode
  useEffect(() => {
    const v = videoElRef.current;
    const a = syncAudioElRef.current;
    if (!v) return;
    try {
      v.setAttribute('referrerpolicy', 'no-referrer');
      a?.setAttribute('referrerpolicy', 'no-referrer');
    } catch {}

    const tryNextVideoFallback = async () => {
      if (shouldUseDirectDspRef.current) return;
      const seqAtStart = videoLoadSeqRef.current;
      const trackAtStart = currentTrackRef.current;
      if (!trackAtStart) return;

      const list = activeVideoListRef.current;
      const nextIdx = activeVideoIdxRef.current + 1;
      if (nextIdx < list.length) {
        activeVideoIdxRef.current = nextIdx;
        setSelectedVideoFormatIdx(nextIdx);
        applyVideoFormat(list[nextIdx], v.currentTime || lastKnownTimeRef.current || -1);
        return;
      }

      const res = videoResolvedRef.current;
      if (
        canPlayHlsStream() &&
        res?.hlsManifestUrl &&
        getAttachedMediaUrl(v) !== res.hlsManifestUrl
      ) {
        const hlsFmt: BridgeVideoTrack = {
          url: res.hlsManifestUrl,
          audioUrl: '',
          label: '自動 (HLS)',
          mimeType: 'application/vnd.apple.mpegurl',
          height: 720,
          hasAudio: true,
          codecScore: 4,
          clientKey: res.clientKey,
          verified: true,
          isHls: true,
        };
        activeVideoListRef.current = [hlsFmt];
        activeVideoIdxRef.current = 0;
        setVideoFormats([hlsFmt]);
        setSelectedVideoFormatIdx(0);
        applyVideoFormat(hlsFmt, v.currentTime || lastKnownTimeRef.current || -1);
        return;
      }

      if (!videoForceRefreshedRef.current) {
        videoForceRefreshedRef.current = true;
        const targetYtId = trackAtStart.podcastVideoId || trackAtStart.id;
        evictResolvedYtStream(targetYtId);
        const fresh = await resolveDirectYtStreams(targetYtId, {
          forceRefresh: true,
          needVideo: true,
        }).catch(() => null);
        if (
          videoLoadSeqRef.current !== seqAtStart ||
          currentTrackRef.current?.id !== trackAtStart.id ||
          shouldUseDirectDspRef.current
        ) {
          return;
        }
        if (fresh) {
          setVideoResolved(fresh);
          const freshList = fresh.combined.length > 0 ? fresh.combined : fresh.hqList;
          if (freshList.length > 0) {
            activeVideoListRef.current = freshList;
            activeVideoIdxRef.current = 0;
            setVideoFormats(freshList);
            setSelectedVideoFormatIdx(0);
            applyVideoFormat(freshList[0], v.currentTime || lastKnownTimeRef.current || -1);
            return;
          }
        }
      }

      if (
        videoLoadSeqRef.current !== seqAtStart ||
        currentTrackRef.current?.id !== trackAtStart.id ||
        shouldUseDirectDspRef.current
      ) {
        return;
      }
      setIsBufferingRef.current(false);
      setVideoStatusMsg('動画ストリームの読み込みに失敗しました。再取得ボタンをお試しください。');
      onErrorCbRef.current(5, '動画ストリームの読み込みに失敗しました');
    };

    const emitBuf = () => {
      try {
        const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
        if (dur <= 0 || !v.buffered || v.buffered.length === 0) return;
        let maxEnd = 0;
        for (let i = 0; i < v.buffered.length; i++) {
          const end = v.buffered.end(i);
          if (end > maxEnd) maxEnd = end;
        }
        setBufferedPercentRef.current(Math.max(0, Math.min(100, Math.round((maxEnd / dur) * 100))));
      } catch {}
    };

    const onTimeUpdate = () => {
      if (shouldUseDirectDspRef.current) return;
      const cur = v.currentTime || 0;
      const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : currentTrackRef.current?.durationSeconds || 0;
      lastKnownTimeRef.current = cur;
      onTimeUpdateCbRef.current(cur, dur);
      emitBuf();

      // Drift guard for paired adaptive audio track
      if (activeSyncAudioUrlRef.current && a && a.src && !v.paused && Math.abs(a.currentTime - cur) > 0.35) {
        try {
          a.currentTime = cur;
        } catch {}
      }
    };

    const onPlay = () => {
      if (shouldUseDirectDspRef.current) return;
      setIsBufferingRef.current(false);
      onStateChangeCbRef.current(true);
      if (activeSyncAudioUrlRef.current && a && a.src) {
        if (Math.abs(a.currentTime - v.currentTime) > 0.2) {
          try {
            a.currentTime = v.currentTime;
          } catch {}
        }
        a.play().catch(() => {});
      }
    };

    const onPause = () => {
      if (activeSyncAudioUrlRef.current && a && !a.paused) {
        a.pause();
      }
      if (shouldUseDirectDspRef.current) return;
      const isBgPause =
        bgPlaybackRef.current &&
        userIntendedPlayingRef.current &&
        (document.hidden || !document.hasFocus());
      if (isBgPause && Date.now() - videoLastLoadAtRef.current >= 300) {
        v.play().catch(() => {});
        return;
      }
      setIsBufferingRef.current(false);
      if (!v.ended) {
        onStateChangeCbRef.current(false);
      }
    };

    const onSeeking = () => {
      if (activeSyncAudioUrlRef.current && a && a.src) {
        try {
          a.currentTime = v.currentTime;
        } catch {}
      }
    };

    const onWaiting = () => {
      if (shouldUseDirectDspRef.current) return;
      setIsBufferingRef.current(true);
      if (activeSyncAudioUrlRef.current && a && !a.paused) {
        a.pause();
      }
    };

    const onPlaying = () => {
      if (shouldUseDirectDspRef.current) return;
      setIsBufferingRef.current(false);
      if (activeSyncAudioUrlRef.current && a && a.src && a.paused) {
        try {
          a.currentTime = v.currentTime;
        } catch {}
        a.play().catch(() => {});
      }
    };

    const onRateChange = () => {
      if (activeSyncAudioUrlRef.current && a) {
        a.playbackRate = v.playbackRate;
      }
    };

    const onVolumeChange = () => {
      if (activeSyncAudioUrlRef.current && a) {
        a.volume = v.volume;
        a.muted = v.muted;
      }
    };

    const onEnded = () => {
      if (activeSyncAudioUrlRef.current && a) {
        a.pause();
      }
      if (shouldUseDirectDspRef.current) return;
      setIsBufferingRef.current(false);
      onEndedCbRef.current();
    };

    const onVideoError = () => {
      if (!getAttachedMediaUrl(v)) return;
      tryNextVideoFallback();
    };

    const onSyncAudioError = () => {
      if (!activeSyncAudioUrlRef.current || !getAttachedMediaUrl(a)) return;
      tryNextVideoFallback();
    };

    tryNextVideoFallbackRef.current = tryNextVideoFallback;

    v.addEventListener('timeupdate', onTimeUpdate);
    v.addEventListener('progress', emitBuf);
    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('seeking', onSeeking);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('stalled', onWaiting);
    v.addEventListener('playing', onPlaying);
    v.addEventListener('canplay', onPlaying);
    v.addEventListener('ratechange', onRateChange);
    v.addEventListener('volumechange', onVolumeChange);
    v.addEventListener('ended', onEnded);
    v.addEventListener('error', onVideoError);
    a?.addEventListener('error', onSyncAudioError);

    return () => {
      tryNextVideoFallbackRef.current = null;
      v.removeEventListener('timeupdate', onTimeUpdate);
      v.removeEventListener('progress', emitBuf);
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('seeking', onSeeking);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('stalled', onWaiting);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('canplay', onPlaying);
      v.removeEventListener('ratechange', onRateChange);
      v.removeEventListener('volumechange', onVolumeChange);
      v.removeEventListener('ended', onEnded);
      v.removeEventListener('error', onVideoError);
      a?.removeEventListener('error', onSyncAudioError);
    };
  }, [applyVideoFormat, userIntendedPlayingRef]);

  // Listen to visibilitychange and blur events to prevent background pause
  useEffect(() => {
    const handleBackgroundEvent = () => {
      if (backgroundPlaybackEnabled && userIntendedPlayingRef.current) {
        if (shouldUseDirectDspRef.current) {
          const curEl = audioDspEngine.getCurrentElement();
          if (curEl && curEl.paused) {
            audioDspEngine.play();
          }
          return;
        }
        const v = videoElRef.current;
        if (v && v.src && v.paused) {
          v.play().catch(() => {});
        }
      }
    };

    document.addEventListener('visibilitychange', handleBackgroundEvent);
    window.addEventListener('blur', handleBackgroundEvent);
    return () => {
      document.removeEventListener('visibilitychange', handleBackgroundEvent);
      window.removeEventListener('blur', handleBackgroundEvent);
    };
  }, [backgroundPlaybackEnabled, userIntendedPlayingRef]);

  // Sync play/pause state
  useEffect(() => {
    if (shouldUseDirectDsp) {
      if (isPlaying) {
        if (Date.now() - dspLastLoadAtRef.current >= 150) {
          audioDspEngine.play();
        }
      } else {
        audioDspEngine.pause();
      }
      return;
    }

    const v = videoElRef.current;
    const a = syncAudioElRef.current;
    if (!v || !getAttachedMediaUrl(v)) return;
    if (isPlaying && v.paused && Date.now() - videoLastLoadAtRef.current >= 180) {
      v.play().catch(() => {});
      if (activeSyncAudioUrlRef.current && a && getAttachedMediaUrl(a) && a.paused) {
        a.play().catch(() => {});
      }
    } else if (!isPlaying && !v.paused) {
      v.pause();
      if (a && !a.paused) a.pause();
    }
  }, [isPlaying, shouldUseDirectDsp]);

  // Sync volume & mute
  useEffect(() => {
    audioDspEngine.setVolume(volume, isMuted);
    const htmlVol = isMuted ? 0 : Math.max(0, Math.min(1, volume / 100));
    if (videoElRef.current) {
      videoElRef.current.volume = htmlVol;
      videoElRef.current.muted = isMuted;
    }
    if (syncAudioElRef.current) {
      syncAudioElRef.current.volume = htmlVol;
      syncAudioElRef.current.muted = isMuted;
    }
  }, [volume, isMuted]);

  // Expose active audio element reference for compatibility
  useEffect(() => {
    (window as any).__localAudio = shouldUseDirectDsp
      ? audioDspEngine.getCurrentElement()
      : syncAudioElRef.current || videoElRef.current;
    return () => {
      (window as any).__localAudio = null;
    };
  }, [currentTrack?.id, shouldUseDirectDsp]);

  const handleSwitchVideoMode = (mode: 'normal' | 'hq') => {
    const res = videoResolvedRef.current;
    if (!res) return;
    const list = mode === 'hq' ? res.hqList : res.combined;
    if (!list || list.length === 0) {
      showToastRef.current(
        mode === 'hq' ? '高画質ストリームが利用できない動画です' : '通常ストリームが利用できない動画です',
        'info',
        2000
      );
      return;
    }
    setVideoStreamMode(mode);
    activeVideoListRef.current = list;
    activeVideoIdxRef.current = 0;
    setVideoFormats(list);
    setSelectedVideoFormatIdx(0);
    const curSec = videoElRef.current?.currentTime || lastKnownTimeRef.current || 0;
    applyVideoFormat(list[0], curSec);
  };

  const handleSelectVideoFormat = (idx: number) => {
    const list = activeVideoListRef.current;
    if (!list[idx]) return;
    activeVideoIdxRef.current = idx;
    setSelectedVideoFormatIdx(idx);
    const curSec = videoElRef.current?.currentTime || lastKnownTimeRef.current || 0;
    applyVideoFormat(list[idx], curSec);
  };

  const handleReloadVideoStream = () => {
    if (!currentTrack) return;
    const targetYtId = currentTrack.podcastVideoId || currentTrack.id;
    const curSec = videoElRef.current?.currentTime || lastKnownTimeRef.current || 0;
    evictResolvedYtStream(targetYtId);
    setVideoStatusMsg('');
    setIsBufferingRef.current(true);
    resolveDirectYtStreams(targetYtId, { forceRefresh: true, needVideo: true })
      .then((fresh) => {
        if (!fresh || currentTrackRef.current?.id !== currentTrack.id) return;
        setVideoResolved(fresh);
        const list =
          videoStreamModeRef.current === 'hq' && fresh.hqList.length > 0
            ? fresh.hqList
            : fresh.combined.length > 0
            ? fresh.combined
            : fresh.hqList;
        activeVideoListRef.current = list;
        activeVideoIdxRef.current = 0;
        setVideoFormats(list);
        setSelectedVideoFormatIdx(0);
        if (list[0]) {
          applyVideoFormat(list[0], curSec);
        }
      })
      .catch(() => {
        setIsBufferingRef.current(false);
        setVideoStatusMsg('ストリームの再取得に失敗しました。');
      });
  };

  return (
    <>
      <div
        ref={containerRef}
        className={`transition-all duration-300 ${
          playerMode === 'video'
            ? videoLayout === 'theater'
              ? 'fixed inset-0 z-50 bg-black/95 backdrop-blur-xl flex flex-col justify-between p-3 sm:p-6 overflow-hidden animate-in fade-in duration-200'
              : 'fixed bottom-24 right-4 sm:right-6 z-40 w-80 sm:w-96 aspect-video bg-black rounded-2xl overflow-hidden shadow-2xl border border-neutral-700/80 ring-1 ring-white/10 group animate-in slide-in-from-bottom-4 duration-200'
            : 'fixed -bottom-40 -right-40 w-px h-px overflow-hidden pointer-events-none opacity-0 -z-10'
        }`}
      >
        {/* Theater View: Top Cinema Header */}
        {playerMode === 'video' && videoLayout === 'theater' && (
          <div className="w-full max-w-6xl mx-auto flex items-center justify-between pb-2 sm:pb-3 shrink-0 gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="px-2.5 py-1 rounded-full bg-red-600/25 border border-red-500/40 text-red-400 text-xs font-bold flex items-center gap-1.5 shrink-0 shadow-sm shadow-red-950/50">
                <Tv className="w-3.5 h-3.5 text-red-500" />
                <span>公式MVシアター</span>
                <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-ping" />
              </span>
              <div className="min-w-0">
                <h3 className="text-white font-extrabold text-sm sm:text-base truncate drop-shadow-md">
                  {currentTrack ? currentTrack.title : 'MVシアター'}
                </h3>
                <p className="text-xs text-neutral-400 truncate">
                  {currentTrack ? currentTrack.artist : '曲を選択'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* Danmaku Toggle */}
              <button
                type="button"
                onClick={() => setDanmakuEnabled((prev) => !prev)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer border ${
                  danmakuEnabled
                    ? 'bg-red-950/60 text-red-300 border-red-600/40'
                    : 'bg-neutral-900 text-neutral-400 border-neutral-800 hover:text-white'
                }`}
                title="弾幕コメント表示切替"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">弾幕 {danmakuEnabled ? 'ON' : 'OFF'}</span>
              </button>

              {/* Switch to Floating PiP Mode */}
              <button
                type="button"
                onClick={() => setVideoLayout('pip')}
                className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-white border border-neutral-800 flex items-center gap-1.5 transition-colors cursor-pointer"
                title="小画面 (PiP) にして他のページを閲覧"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">小画面 (PiP)</span>
              </button>

              {/* Back to Audio Only */}
              <button
                type="button"
                onClick={() => setPlayerMode('cover')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-neutral-800 hover:bg-neutral-700 text-neutral-200 hover:text-white transition-colors flex items-center gap-1.5 cursor-pointer"
                title="動画を閉じて音声モードに戻す"
              >
                <Music className="w-3.5 h-3.5" />
                <span className="hidden xs:inline sm:inline">音声のみ</span>
              </button>

              {/* Close Button */}
              <button
                type="button"
                onClick={() => setPlayerMode('cover')}
                className="p-1.5 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded-lg transition-colors cursor-pointer"
                title="閉じる"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
        )}

        {/* Video Stage Frame */}
        <div
          className={`${
            playerMode === 'video' && videoLayout === 'theater'
              ? 'w-full flex-1 min-h-0 flex items-center justify-center p-1 sm:p-4 my-auto relative'
              : 'w-full h-full relative'
          }`}
        >
          {playerMode === 'video' && videoLayout === 'theater' && (
            <div className="absolute -inset-2 bg-gradient-to-r from-red-700/25 via-red-950/20 to-black rounded-3xl blur-2xl -z-10 pointer-events-none" />
          )}

          <div
            className={`${
              playerMode === 'video' && videoLayout === 'theater'
                ? 'relative w-full max-w-5xl aspect-video max-h-[78vh] rounded-2xl overflow-hidden shadow-2xl border border-neutral-700/80 bg-black flex items-center justify-center'
                : 'w-full h-full relative'
            }`}
          >
            {/* 1. Direct Stream HTML5 Video + Synced Audio Elements */}
            <div className="absolute inset-0 z-0 overflow-hidden bg-black flex items-center justify-center">
              <video
                ref={videoElRef}
                controls={playerMode === 'video'}
                playsInline
                poster={currentTrack?.thumbnail || undefined}
                className="w-full h-full object-contain bg-black"
              />
              <audio ref={syncAudioElRef} className="hidden" />
            </div>

            {videoStatusMsg && playerMode === 'video' && (
              <div className="absolute bottom-14 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-lg bg-black/85 border border-red-500/40 text-xs text-red-300 flex items-center gap-2 pointer-events-auto">
                <span>{videoStatusMsg}</span>
                <button
                  type="button"
                  onClick={handleReloadVideoStream}
                  className="px-2 py-0.5 rounded bg-red-600 text-white font-semibold cursor-pointer"
                >
                  再取得
                </button>
              </div>
            )}

            {/* 2. Floating PiP Top Hover Controls */}
            {playerMode === 'video' && videoLayout === 'pip' && currentTrack && (
              <div className="absolute top-2 left-2 right-2 z-20 flex items-center justify-between bg-black/80 backdrop-blur-md rounded-lg px-2.5 py-1.5 pointer-events-auto border border-white/10 opacity-90 group-hover:opacity-100 transition-opacity">
                <div className="flex items-center gap-1.5 min-w-0 pr-2">
                  <Tv className="w-3.5 h-3.5 text-red-500 shrink-0" />
                  <span className="text-[11px] text-white font-semibold truncate drop-shadow-sm">
                    {currentTrack.title}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setVideoLayout('theater')}
                    className="text-neutral-300 hover:text-white p-1 rounded hover:bg-white/10 transition-colors cursor-pointer"
                    title="大画面シアターモードに拡大"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlayerMode('cover')}
                    className="text-neutral-400 hover:text-white p-1 rounded hover:bg-white/10 transition-colors cursor-pointer"
                    title="動画を閉じてカバーモードへ"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* 3. If no track is playing yet in theater mode */}
            {playerMode === 'video' && videoLayout === 'theater' && !currentTrack && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center bg-neutral-900/90 text-white pointer-events-auto">
                <Tv className="w-12 h-12 text-red-500 mb-3 animate-pulse" />
                <h4 className="text-lg font-bold mb-1">公式MVシアター</h4>
                <p className="text-xs text-neutral-400 max-w-md mb-4">
                  ダイレクトストリーム再生
                </p>
                <button
                  type="button"
                  onClick={() => setPlayerMode('cover')}
                  className="px-4 py-2 rounded-full bg-red-600 hover:bg-red-500 text-white text-xs font-semibold cursor-pointer shadow-lg shadow-red-900/40"
                >
                  楽曲一覧に戻る
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Theater View: Bottom Cinema Controls */}
        {playerMode === 'video' && videoLayout === 'theater' && currentTrack && (
          <div className="w-full max-w-5xl mx-auto pt-3 shrink-0">
            {/* Scrub Bar with Comment Heatmap Markers */}
            <div
              className="w-full h-1.5 bg-neutral-800 rounded-full cursor-pointer relative overflow-hidden group hover:h-2.5 transition-all mb-2"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                seekTo(pos * duration);
              }}
            >
              {trackTimestamps?.heatMarkers?.map((m, idx) => (
                <span
                  key={idx}
                  title={`${m.timeLabel} ${m.topLabel}`}
                  className="absolute top-0 bottom-0 w-1.5 -translate-x-1/2 bg-red-500 rounded-full z-10 pointer-events-none"
                  style={{ left: `${m.percent}%`, opacity: 0.45 + m.heat * 0.55 }}
                />
              ))}
              <div
                className="h-full bg-gradient-to-r from-red-600 to-rose-500 rounded-full relative z-20"
                style={{
                  width: `${duration > 0 ? Math.min(100, (progress / duration) * 100) : 0}%`,
                }}
              />
            </div>

            {/* Quick Playback Bar */}
            <div className="flex items-center justify-between text-xs text-neutral-400 gap-2 sm:gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={prevTrack}
                  className="p-1.5 hover:text-white transition-colors cursor-pointer"
                  title="前の曲"
                >
                  <SkipBack className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={togglePlay}
                  className="p-2 rounded-full bg-red-600 hover:bg-red-500 text-white shadow-lg shadow-red-900/40 transition-transform active:scale-95 cursor-pointer"
                  title={isPlaying ? '一時停止' : '再生'}
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => nextTrack(true)}
                  className="p-1.5 hover:text-white transition-colors cursor-pointer"
                  title="次の曲"
                >
                  <SkipForward className="w-4 h-4" />
                </button>
                <span className="font-mono text-neutral-300 tabular-nums">
                  {formatSeconds(progress)} / {formatSeconds(duration)}
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Direct Stream Mode & Quality Picker */}
                <div className="flex items-center gap-1 bg-neutral-900 border border-neutral-800 rounded-lg p-0.5">
                  <button
                    type="button"
                    onClick={() => handleSwitchVideoMode('normal')}
                    className={`px-2 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                      videoStreamMode === 'normal'
                        ? 'bg-red-600 text-white'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    通常
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchVideoMode('hq')}
                    className={`px-2 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                      videoStreamMode === 'hq'
                        ? 'bg-red-600 text-white'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    高画質
                  </button>
                  {videoFormats.length > 0 && (
                    <select
                      aria-label="動画画質"
                      value={selectedVideoFormatIdx}
                      onChange={(e) => handleSelectVideoFormat(Number(e.target.value))}
                      className="bg-transparent text-[11px] text-neutral-200 px-1.5 py-0.5 outline-none cursor-pointer"
                    >
                      {videoFormats.map((f, idx) => (
                        <option key={`${f.label}-${idx}`} value={idx} className="bg-neutral-900 text-white">
                          {f.label}
                          {f.audioUrl ? ' (映像+音声)' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={handleReloadVideoStream}
                    className="p-1 text-neutral-400 hover:text-white cursor-pointer"
                    title="ストリーム再取得"
                  >
                    <RefreshCw className="w-3 h-3" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={toggleDigestMode}
                  className={`px-2.5 py-1 rounded-lg flex items-center gap-1 border transition-colors cursor-pointer ${
                    digestMode
                      ? 'bg-red-600 text-white border-red-400 font-bold'
                      : 'bg-neutral-900 hover:bg-neutral-800 text-neutral-300 border-neutral-800'
                  }`}
                  title="サビ・見どころ25秒ダイジェスト再生"
                >
                  <Zap className={`w-3.5 h-3.5 ${digestMode ? 'fill-white' : 'text-red-400'}`} />
                  <span className="text-[11px] font-mono">
                    {digestMode ? `${digestRemainingSec}s` : 'ダイジェスト'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setLyricsOpen(true)}
                  className="px-2.5 py-1 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-white flex items-center gap-1.5 border border-neutral-800 transition-colors cursor-pointer"
                  title="歌詞を見る"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">歌詞</span>
                </button>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={toggleMute}
                    className="p-1 hover:text-white transition-colors cursor-pointer"
                    title={isMuted ? 'ミュート解除' : 'ミュート'}
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="w-4 h-4 text-red-400" />
                    ) : (
                      <Volume2 className="w-4 h-4" />
                    )}
                  </button>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={isMuted ? 0 : volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    className="w-16 sm:w-24 h-1 accent-red-600 bg-neutral-800 rounded-lg cursor-pointer"
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
};
