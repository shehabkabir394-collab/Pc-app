import { useEffect, useRef } from 'react';
import type HlsType from 'hls.js';
import type {
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
} from 'hls.js';
import {
  getNativeCapacitorHttp,
  isNativeBundledApp,
  unwrapEdgeDeliveryUrl,
  type NativeCapacitorHttpPlugin,
} from '../data/contentRules';

export interface HlsAudioTrackOption {
  id: number;
  name: string;
  lang: string;
}

export interface HlsSubtitleTrackOption {
  id: number;
  name: string;
  lang: string;
}

export interface HlsQualityLevelOption {
  id: number;
  label: string;
  height: number;
  width: number;
  bitrate: number;
}

interface UseHlsOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  src: string;
  isHls?: boolean;
  startSeconds?: number;
  autoPlay?: boolean;
  reloadKey?: number;
  audioTrackId?: number;
  subtitleTrackId?: number;
  hideNativeSubtitles?: boolean;
  qualityLevelId?: number;
  preferLowQuality?: boolean;
  onAudioTracks?: (tracks: HlsAudioTrackOption[], activeId: number) => void;
  onSubtitleTracks?: (tracks: HlsSubtitleTrackOption[], activeId: number) => void;
  onQualityLevels?: (levels: HlsQualityLevelOption[], activeId: number) => void;
  onError?: (msg: string) => void;
  onAutoplayBlocked?: () => void;
}

const HLS_WEB_MAX_SINGLE_RANGE_BYTES = 10 * 1024 * 1024; // 10 MB per Range request on Web proxy
const HLS_NATIVE_MAX_SINGLE_RANGE_BYTES = 2 * 1024 * 1024; // 2 MB per native CapacitorHttp bridge call

function decodeCapacitorBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data)) {
    return Uint8Array.from(data);
  }
  if (typeof data === 'string') {
    const clean = data.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const padded = clean.length % 4 === 0 ? clean : `${clean}${'='.repeat(4 - (clean.length % 4))}`;
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(0);
}

function buildNativeRequestHeaders(
  targetUrl: string,
  extraHeaders?: Record<string, string>
): Record<string, string> {
  const merged: Record<string, string> = { Accept: '*/*' };
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      const lower = k.toLowerCase();
      if (lower === 'origin' || lower === 'referer' || lower === 'host') continue;
      if (v) merged[k] = v;
    }
  }
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    if (host.endsWith('moviestreambd.fun')) {
      merged.Referer = 'https://moviestreambd.fun/';
    } else if (host.endsWith('aisports.cc') || host.endsWith('aisports.mobi')) {
      merged.Referer = 'https://aisports.mobi/';
      merged.Origin = 'https://aisports.mobi';
    } else if (host.endsWith('hakunaymatata.com')) {
      merged.Referer = 'https://movie-box.co/';
    }
  } catch {
    // ignore URL parse errors
  }
  return merged;
}

/**
 * Custom hls.js loader supporting both:
 * 1) Web proxy: splits oversized BYTERANGE segments (>10 MB) into clean sequential 10 MB Range fetches.
 * 2) Native Android APK: unwraps edge delivery URLs and routes aisports/proxy streams
 *    through Capacitor's native HTTP client in safe 2 MB sequential chunks.
 */
function createSmartHlsLoader(HlsCtor: typeof HlsType) {
  const BaseLoader = HlsCtor.DefaultConfig.loader;
  return class SmartHlsLoader extends BaseLoader {
    private fetchController: AbortController | null = null;
    private isCustomManaged = false;
    private cancelled = false;

  override abort(): void {
    this.cancelled = true;
    if (this.isCustomManaged) {
      if (this.fetchController) {
        this.fetchController.abort();
        this.fetchController = null;
      }
      return;
    }
    super.abort();
  }

  override destroy(): void {
    this.cancelled = true;
    if (this.fetchController) {
      this.fetchController.abort();
      this.fetchController = null;
    }
    super.destroy();
  }

  private loadNativeViaCapacitorHttp(
    capHttp: NativeCapacitorHttpPlugin,
    targetUrl: string,
    context: LoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<LoaderContext>
  ): void {
    this.isCustomManaged = true;
    this.cancelled = false;
    const controller = new AbortController();
    this.fetchController = controller;

    const stats: LoaderStats = this.stats;
    const t0 = performance.now();
    stats.loading = { start: t0, first: 0, end: 0 };
    stats.loaded = 0;
    stats.aborted = false;

    const isBinary = context.responseType === 'arraybuffer';
    const start = context.rangeStart;
    const endExclusive = context.rangeEnd;
    const hasRange =
      isBinary &&
      typeof start === 'number' &&
      typeof endExclusive === 'number' &&
      endExclusive > start;

    const totalExpected = hasRange ? endExclusive - start : 0;
    if (totalExpected > 0) stats.total = totalExpected;

    const timeoutMs = Math.max(config.loadPolicy?.maxLoadTimeMs || 45_000, 45_000);
    const timeoutId = setTimeout(() => {
      this.cancelled = true;
      controller.abort();
    }, timeoutMs);

    const isCancelled = () => this.cancelled || controller.signal.aborted;

    void (async () => {
      try {
        const baseHeaders = buildNativeRequestHeaders(targetUrl, context.headers);

        if (!isBinary) {
          const res = await capHttp.request({
            method: 'GET',
            url: targetUrl,
            headers: baseHeaders,
            responseType: 'text',
            connectTimeout: 20_000,
            readTimeout: timeoutMs,
          });
          clearTimeout(timeoutId);
          if (isCancelled()) {
            stats.aborted = true;
            callbacks.onAbort?.(stats, context, null);
            return;
          }
          const isSubTrack =
            String(context.type || '').toLowerCase().includes('subtitle') ||
            /\/vsub\/|[?&]sub=1(?:&|$)|\.vtt(?:\?|$)/i.test(targetUrl);
          if (res.status < 200 || res.status >= 300) {
            if (isSubTrack) {
              stats.loading.first = performance.now();
              stats.loading.end = performance.now();
              const emptyVtt = 'WEBVTT\n\n';
              stats.loaded = emptyVtt.length;
              stats.total = emptyVtt.length;
              callbacks.onSuccess({ url: targetUrl, data: emptyVtt }, stats, context, null);
              return;
            }
            callbacks.onError(
              { code: res.status, text: `HTTP ${res.status}` },
              context,
              null,
              stats
            );
            return;
          }
          const textData =
            typeof res.data === 'string'
              ? res.data
              : res.data != null
                ? JSON.stringify(res.data)
                : '';
          if (textData.includes('#EXT-X-ERROR:')) {
            if (isSubTrack) {
              stats.loading.first = performance.now();
              stats.loading.end = performance.now();
              const emptyVtt = 'WEBVTT\n\n';
              stats.loaded = emptyVtt.length;
              stats.total = emptyVtt.length;
              callbacks.onSuccess({ url: targetUrl, data: emptyVtt }, stats, context, null);
              return;
            }
            callbacks.onError(
              { code: 502, text: 'HLS upstream stream error' },
              context,
              null,
              stats
            );
            return;
          }
          stats.loading.first = stats.loading.first || performance.now();
          stats.loading.end = performance.now();
          stats.loaded = textData.length;
          stats.total = textData.length;
          callbacks.onSuccess({ url: targetUrl, data: textData }, stats, context, null);
          return;
        }

        if (!hasRange) {
          const res = await capHttp.request({
            method: 'GET',
            url: targetUrl,
            headers: baseHeaders,
            responseType: 'arraybuffer',
            connectTimeout: 20_000,
            readTimeout: timeoutMs,
          });
          clearTimeout(timeoutId);
          if (isCancelled()) {
            stats.aborted = true;
            callbacks.onAbort?.(stats, context, null);
            return;
          }
          if (res.status < 200 || res.status >= 300) {
            callbacks.onError(
              { code: res.status, text: `HTTP ${res.status}` },
              context,
              null,
              stats
            );
            return;
          }
          const bytes = decodeCapacitorBytes(res.data);
          stats.loading.first = performance.now();
          stats.loading.end = performance.now();
          stats.loaded = bytes.byteLength;
          stats.total = bytes.byteLength;
          const elapsedSec = Math.max(0.001, (stats.loading.end - t0) / 1000);
          stats.bwEstimate = Math.round((bytes.byteLength * 8) / elapsedSec);
          const buf = bytes.slice().buffer;
          callbacks.onSuccess({ url: targetUrl, data: buf }, stats, context, null);
          return;
        }

        const totalBytes = endExclusive - start;
        const merged = new Uint8Array(totalBytes);
        let written = 0;

        while (written < totalBytes) {
          if (isCancelled()) {
            clearTimeout(timeoutId);
            stats.aborted = true;
            callbacks.onAbort?.(stats, context, null);
            return;
          }
          const chunkStart = start + written;
          const chunkEnd = Math.min(
            endExclusive - 1,
            chunkStart + HLS_NATIVE_MAX_SINGLE_RANGE_BYTES - 1
          );
          const res = await capHttp.request({
            method: 'GET',
            url: targetUrl,
            headers: {
              ...baseHeaders,
              Range: `bytes=${chunkStart}-${chunkEnd}`,
            },
            responseType: 'arraybuffer',
            connectTimeout: 20_000,
            readTimeout: timeoutMs,
          });

          if (isCancelled()) {
            clearTimeout(timeoutId);
            stats.aborted = true;
            callbacks.onAbort?.(stats, context, null);
            return;
          }

          if (res.status < 200 || res.status >= 300) {
            clearTimeout(timeoutId);
            callbacks.onError(
              { code: res.status, text: `HTTP ${res.status}` },
              context,
              null,
              stats
            );
            return;
          }

          if (stats.loading.first === 0) {
            stats.loading.first = performance.now();
          }

          const chunk = decodeCapacitorBytes(res.data);
          if (chunk.byteLength === 0) break;

          const copyLen = Math.min(chunk.byteLength, totalBytes - written);
          merged.set(chunk.subarray(0, copyLen), written);
          written += copyLen;
          stats.loaded = written;
          callbacks.onProgress?.(stats, context, chunk.slice().buffer, null);
        }

        clearTimeout(timeoutId);
        if (isCancelled()) {
          stats.aborted = true;
          callbacks.onAbort?.(stats, context, null);
          return;
        }

        stats.loading.end = performance.now();
        const elapsedSec = Math.max(0.001, (stats.loading.end - t0) / 1000);
        stats.bwEstimate = Math.round((written * 8) / elapsedSec);

        const finalBuffer =
          written === totalBytes ? merged.buffer : merged.slice(0, written).buffer;
        callbacks.onSuccess({ url: targetUrl, data: finalBuffer }, stats, context, null);
      } catch (err) {
        clearTimeout(timeoutId);
        if (isCancelled()) {
          stats.aborted = true;
          callbacks.onAbort?.(stats, context, null);
          return;
        }
        callbacks.onError(
          { code: 0, text: err instanceof Error ? err.message : 'Native HLS load failed' },
          context,
          null,
          stats
        );
      } finally {
        if (this.fetchController === controller) {
          this.fetchController = null;
        }
      }
    })();
  }

  override load(
    context: LoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<LoaderContext>
  ): void {
    const nativeApp = isNativeBundledApp();
    const capHttp = nativeApp ? getNativeCapacitorHttp() : null;
    const unwrappedEdge = unwrapEdgeDeliveryUrl(context.url);
    let ctxHost = '';
    try {
      ctxHost = new URL(context.url, window.location.origin).hostname.toLowerCase();
    } catch {
      ctxHost = '';
    }
    const isLocalProxy = ctxHost === '127.0.0.1' || ctxHost === 'localhost';
    const isAisports = !isLocalProxy && (ctxHost.endsWith('aisports.cc') || ctxHost.endsWith('aisports.mobi'));
    const isMoviestreamHlsEndpoint =
      !isLocalProxy &&
      /moviestreambd\.fun\/api\/(?:mlbd-hls|mlbd-stream|sports-hls|moviebox-subtitle)/i.test(
        context.url
      );

    if (capHttp && !isLocalProxy && (unwrappedEdge || isMoviestreamHlsEndpoint || isAisports)) {
      const targetUrl = unwrappedEdge || context.url;
      this.loadNativeViaCapacitorHttp(capHttp, targetUrl, context, config, callbacks);
      return;
    }

    const start = context.rangeStart;
    const endExclusive = context.rangeEnd;
    const isBinary = context.responseType === 'arraybuffer';
    const hasLargeRange =
      isBinary &&
      typeof start === 'number' &&
      typeof endExclusive === 'number' &&
      endExclusive > start &&
      endExclusive - start > HLS_WEB_MAX_SINGLE_RANGE_BYTES;

    if (!hasLargeRange) {
      this.isCustomManaged = false;
      this.cancelled = false;
      super.load(context, config, callbacks);
      return;
    }

    this.isCustomManaged = true;
    this.cancelled = false;
    const totalBytes = endExclusive - start;
    const controller = new AbortController();
    this.fetchController = controller;
    const stats: LoaderStats = this.stats;
    const t0 = performance.now();
    stats.loading = { start: t0, first: 0, end: 0 };
    stats.loaded = 0;
    stats.total = totalBytes;
    stats.aborted = false;

    const timeoutMs = Math.max(config.loadPolicy?.maxLoadTimeMs || 45_000, 45_000);
    const timeoutId = setTimeout(() => {
      this.cancelled = true;
      controller.abort();
    }, timeoutMs);

    void (async () => {
      try {
        const merged = new Uint8Array(totalBytes);
        let written = 0;

        while (written < totalBytes) {
          const chunkStart = start + written;
          const chunkEnd = Math.min(
            endExclusive - 1,
            chunkStart + HLS_WEB_MAX_SINGLE_RANGE_BYTES - 1
          );
          const resp = await fetch(context.url, {
            method: 'GET',
            headers: {
              ...(context.headers || {}),
              Range: `bytes=${chunkStart}-${chunkEnd}`,
            },
            signal: controller.signal,
          });

          if (!resp.ok) {
            clearTimeout(timeoutId);
            callbacks.onError(
              { code: resp.status, text: resp.statusText || `HTTP ${resp.status}` },
              context,
              resp,
              stats
            );
            return;
          }

          if (stats.loading.first === 0) {
            stats.loading.first = performance.now();
          }

          const buf = new Uint8Array(await resp.arrayBuffer());
          if (buf.byteLength === 0) break;

          const copyLen = Math.min(buf.byteLength, totalBytes - written);
          merged.set(buf.subarray(0, copyLen), written);
          written += copyLen;
          stats.loaded = written;
          callbacks.onProgress?.(stats, context, buf.buffer, resp);
        }

        clearTimeout(timeoutId);
        if (this.cancelled || controller.signal.aborted) {
          stats.aborted = true;
          callbacks.onAbort?.(stats, context, null);
          return;
        }

        stats.loading.end = performance.now();
        const elapsedSec = Math.max(0.001, (stats.loading.end - t0) / 1000);
        stats.bwEstimate = Math.round((written * 8) / elapsedSec);

        const finalBuffer =
          written === totalBytes ? merged.buffer : merged.slice(0, written).buffer;
        callbacks.onSuccess({ url: context.url, data: finalBuffer }, stats, context, null);
      } catch (err) {
        clearTimeout(timeoutId);
        if (this.cancelled || controller.signal.aborted) {
          stats.aborted = true;
          callbacks.onAbort?.(stats, context, null);
          return;
        }
        callbacks.onError(
          { code: 0, text: err instanceof Error ? err.message : 'Chunk load failed' },
          context,
          null,
          stats
        );
      } finally {
        if (this.fetchController === controller) {
          this.fetchController = null;
        }
      }
    })();
  }
  };
}

export function useHlsPlayer({
  videoRef,
  src,
  isHls = false,
  startSeconds = 0,
  autoPlay = true,
  reloadKey = 0,
  audioTrackId,
  subtitleTrackId,
  hideNativeSubtitles = false,
  qualityLevelId,
  preferLowQuality = false,
  onAudioTracks,
  onSubtitleTracks,
  onQualityLevels,
  onError,
  onAutoplayBlocked,
}: UseHlsOptions) {
  const hlsRef = useRef<HlsType | null>(null);
  const onErrorRef = useRef(onError);
  const onAutoplayBlockedRef = useRef(onAutoplayBlocked);
  const onAudioTracksRef = useRef(onAudioTracks);
  const onSubtitleTracksRef = useRef(onSubtitleTracks);
  const onQualityLevelsRef = useRef(onQualityLevels);

  onErrorRef.current = onError;
  onAutoplayBlockedRef.current = onAutoplayBlocked;
  onAudioTracksRef.current = onAudioTracks;
  onSubtitleTracksRef.current = onSubtitleTracks;
  onQualityLevelsRef.current = onQualityLevels;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    let hls: HlsType | null = null;
    let disposed = false;
    let mediaRecoverAttempts = 0;
    let networkRecoverAttempts = 0;
    let cleanupDirect: (() => void) | null = null;

    const hlsStream =
      isHls ||
      src.toLowerCase().includes('.m3u8') ||
      src.toLowerCase().includes('mlbd-hls') ||
      src.toLowerCase().includes('sports-hls') ||
      src.toLowerCase().includes('/hls?');

    onAudioTracksRef.current?.([], -1);
    onSubtitleTracksRef.current?.([], -1);
    onQualityLevelsRef.current?.([], -1);

    const applyStartAndPlay = () => {
      if (disposed) return;
      if (
        startSeconds > 2 &&
        Number.isFinite(video.duration) &&
        startSeconds < video.duration - 5 &&
        Math.abs(video.currentTime - startSeconds) > 3
      ) {
        video.currentTime = startSeconds;
      }
      if (autoPlay) {
        video.play().catch((err) => {
          if (disposed) return;
          if (err?.name === 'NotAllowedError' || !video.muted) {
            onAutoplayBlockedRef.current?.();
          }
        });
      }
    };

    const attachDirectVideo = () => {
      hlsRef.current = null;
      let playedOnce = false;
      video.src = src;
      video.load();
      const onReadyToPlay = () => {
        if (playedOnce || disposed) return;
        playedOnce = true;
        applyStartAndPlay();
      };
      video.addEventListener('loadedmetadata', onReadyToPlay, { once: true });
      video.addEventListener('canplay', onReadyToPlay, { once: true });
      cleanupDirect = () => {
        video.removeEventListener('loadedmetadata', onReadyToPlay);
        video.removeEventListener('canplay', onReadyToPlay);
      };
    };

    if (hlsStream) {
      void import('hls.js')
        .then(({ default: Hls }) => {
          if (disposed) return;
          if (!Hls.isSupported()) {
            attachDirectVideo();
            return;
          }
          const SmartHlsLoader = createSmartHlsLoader(Hls);
          const isLinuxClient =
            typeof document !== 'undefined' &&
            document.documentElement.classList.contains('msbd-linux');
          hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            startFragPrefetch: true,
            capLevelToPlayerSize: true,
            maxBufferLength: isLinuxClient ? 28 : 45,
            maxMaxBufferLength: isLinuxClient ? 60 : 120,
            maxBufferSize: isLinuxClient ? 45 * 1000 * 1000 : 80 * 1000 * 1000,
            backBufferLength: isLinuxClient ? 15 : 30,
            maxBufferHole: 0.5,
            highBufferWatchdogPeriod: 2,
            abrEwmaDefaultEstimate: preferLowQuality ? 420_000 : 650_000,
            abrBandWidthFactor: 0.9,
            abrBandWidthUpFactor: 0.7,
            startLevel: -1,
            startPosition: startSeconds > 2 ? startSeconds : -1,
            fragLoadingTimeOut: 15_000,
            fragLoadingMaxRetry: 4,
            fragLoadingRetryDelay: 350,
            fragLoadingMaxRetryTimeout: 8_000,
            manifestLoadingTimeOut: 9_000,
            manifestLoadingMaxRetry: 2,
            levelLoadingTimeOut: 8_000,
            levelLoadingMaxRetry: 2,
            pLoader: SmartHlsLoader as unknown as typeof Hls.DefaultConfig.pLoader,
            fLoader: SmartHlsLoader as unknown as typeof Hls.DefaultConfig.fLoader,
          });
          hlsRef.current = hls;

          const emitTracks = () => {
            if (!hls || disposed) return;
            const aTracks: HlsAudioTrackOption[] = (hls.audioTracks || []).map((t, idx) => ({
              id: idx,
              name: t.name || t.lang || `Audio ${idx + 1}`,
              lang: t.lang || '',
            }));
            onAudioTracksRef.current?.(aTracks, hls.audioTrack);

            const sTracks: HlsSubtitleTrackOption[] = (hls.subtitleTracks || []).map((t, idx) => ({
              id: idx,
              name: t.name || t.lang || `Subtitle ${idx + 1}`,
              lang: t.lang || '',
            }));
            onSubtitleTracksRef.current?.(sTracks, hls.subtitleTrack);

            const qLevels: HlsQualityLevelOption[] = (hls.levels || []).map((lvl, idx) => ({
              id: idx,
              label: lvl.height ? `${lvl.height}p` : lvl.name || `${Math.round((lvl.bitrate || 0) / 1000)}k`,
              height: lvl.height || 0,
              width: lvl.width || 0,
              bitrate: lvl.bitrate || 0,
            }));
            const activeQualityId = hls.autoLevelEnabled ? -1 : hls.currentLevel;
            onQualityLevelsRef.current?.(qLevels, activeQualityId);
          };

          const brokenLevels = new Set<number>();

          hls.loadSource(src);
          hls.attachMedia(video);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (hls && preferLowQuality && hls.levels.length > 1) {
              const capIdx = hls.levels.findIndex((l) => l.height > 0 && l.height <= 480);
              if (capIdx >= 0) hls.autoLevelCapping = capIdx;
            }
            emitTracks();
            applyStartAndPlay();
          });
          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, emitTracks);
          hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, emitTracks);
          hls.on(Hls.Events.LEVEL_SWITCHED, emitTracks);
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (disposed || !hls) return;
            if (String(data.details || '').toLowerCase().includes('subtitle')) {
              return;
            }
            const isLevelOrFragErr =
              data.details === 'fragLoadError' ||
              data.details === 'fragLoadTimeOut' ||
              data.details === 'levelLoadError' ||
              data.details === 'levelLoadTimeOut';
            if (isLevelOrFragErr && hls.levels.length > 1) {
              const badLevel =
                typeof data.frag?.level === 'number'
                  ? data.frag.level
                  : typeof data.level === 'number'
                    ? data.level
                    : hls.currentLevel >= 0
                      ? hls.currentLevel
                      : hls.nextLoadLevel;
              if (typeof badLevel === 'number' && badLevel >= 0) {
                brokenLevels.add(badLevel);
                const remaining = hls.levels
                  .map((_, i) => i)
                  .filter((i) => !brokenLevels.has(i));
                if (remaining.length > 0) {
                  const fallbackLevel = remaining[remaining.length - 1];
                  hls.currentLevel = fallbackLevel;
                  hls.nextLevel = fallbackLevel;
                  hls.startLoad();
                  return;
                }
              }
            }
            if (!data.fatal) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoverAttempts < 2) {
              mediaRecoverAttempts += 1;
              hls.recoverMediaError();
              return;
            }
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoverAttempts < 1) {
              networkRecoverAttempts += 1;
              hls.startLoad();
              return;
            }
            onErrorRef.current?.(
              data.details === 'fragLoadError' || data.details === 'fragLoadTimeOut'
                ? 'Unable to load video segment from this server.'
                : data.details === 'manifestLoadError' || data.details === 'levelLoadError'
                  ? 'Unable to load playlist from this server.'
                  : 'Unable to play this HLS stream.'
            );
          });
        })
        .catch(() => {
          if (!disposed) attachDirectVideo();
        });
    } else {
      attachDirectVideo();
    }

    return () => {
      disposed = true;
      cleanupDirect?.();
      if (hls) {
        hls.destroy();
        hls = null;
      }
      hlsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, isHls, reloadKey, preferLowQuality]);

  // Apply HLS resolution level switch (-1 = Auto ABR)
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls || typeof qualityLevelId !== 'number') return;
    if (qualityLevelId === -1) {
      hls.currentLevel = -1;
    } else if (qualityLevelId >= 0 && qualityLevelId < hls.levels.length) {
      hls.currentLevel = qualityLevelId;
    }
  }, [qualityLevelId]);

  // Apply HLS audio track switch when user picks a different language
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls || typeof audioTrackId !== 'number' || audioTrackId < 0) return;
    if (audioTrackId < hls.audioTracks.length && hls.audioTrack !== audioTrackId) {
      hls.audioTrack = audioTrackId;
    }
  }, [audioTrackId]);

  // Apply HLS subtitle track switch (-1 turns subtitles off)
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls || typeof subtitleTrackId !== 'number') return;
    if (subtitleTrackId >= -1 && subtitleTrackId < hls.subtitleTracks.length) {
      hls.subtitleTrack = subtitleTrackId;
      hls.subtitleDisplay = subtitleTrackId >= 0 && !hideNativeSubtitles;
    }
  }, [subtitleTrackId, hideNativeSubtitles]);
}
