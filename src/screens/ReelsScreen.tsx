import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Globe,
  ListVideo,
  Loader2,
  Play,
  RefreshCw,
  Star,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { ReelItem, StreamSource } from '../types/media';
import { getBestStreamUrl, isHlsSource } from '../types/media';
import { MovieApiService } from '../data/apiService';
import { useBackHandler } from '../data/backNavigation';
import { resolveApiUrl, supportedLanguages } from '../data/contentRules';
import { useAppStore } from '../data/store';
import { useHlsPlayer } from '../components/useHlsPlayer';

interface ReelsScreenProps {
  initialId?: string;
  onBack: () => void;
  onOpenWatch: (path: string, title?: string) => void;
}

const REEL_TYPES: ReadonlyArray<[string, string]> = [
  ['all', 'All'],
  ['trailers', 'Trailers'],
  ['shorttv', 'ShortTV'],
];

export function ReelsScreen({ initialId, onBack, onOpenWatch }: ReelsScreenProps) {
  const { prefs, effectiveFamilySafe, setApiLanguage } = useAppStore();
  const [reelType, setReelType] = useState('all');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<ReelItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  const [activeIndex, setActiveIndex] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [showLangMenu, setShowLangMenu] = useState(false);
  const [resolvedSourcesMap, setResolvedSourcesMap] = useState<Record<string, StreamSource[]>>({});
  const [resolvingKeys, setResolvingKeys] = useState<Record<string, boolean>>({});

  const scrollerRef = useRef<HTMLDivElement>(null);
  const slideRefs = useRef<Array<HTMLDivElement | null>>([]);
  const didScrollInitial = useRef(false);
  const inFlightKeysRef = useRef<Set<string>>(new Set());

  useBackHandler(showQueue, () => setShowQueue(false));
  useBackHandler(showLangMenu, () => setShowLangMenu(false));

  const fetchReels = useCallback(
    async (type: string, targetPage: number, append: boolean) => {
      if (append) setIsLoadingMore(true);
      else setIsLoading(true);
      try {
        const res = await MovieApiService.getReels(
          type,
          targetPage,
          prefs.apiLanguage,
          effectiveFamilySafe
        );
        setItems((prev) => {
          if (!append) return res.items;
          const seen = new Set(prev.map((r) => r.id));
          return [...prev, ...res.items.filter((r) => !seen.has(r.id))];
        });
        setHasMore(res.hasMore);
        setPage(targetPage);
        if (!append) setActiveIndex(0);
      } finally {
        setIsLoading(false);
        setIsLoadingMore(false);
      }
    },
    [prefs.apiLanguage, effectiveFamilySafe]
  );

  useEffect(() => {
    didScrollInitial.current = false;
    fetchReels(reelType, 1, false);
  }, [reelType, fetchReels]);

  // Jump to initialId once loaded
  useEffect(() => {
    if (!initialId || didScrollInitial.current || items.length === 0) return;
    const idx = items.findIndex((r) => r.id === initialId);
    if (idx >= 0) {
      didScrollInitial.current = true;
      setActiveIndex(idx);
      slideRefs.current[idx]?.scrollIntoView({ behavior: 'instant' as ScrollBehavior });
    }
  }, [initialId, items]);

  // Live API reels return `path` without `playUrl`; resolve active slide + next slide lazily
  useEffect(() => {
    if (items.length === 0) return;
    let active = true;
    const indicesToResolve = [activeIndex, activeIndex + 1];

    for (const idx of indicesToResolve) {
      if (idx < 0 || idx >= items.length) continue;
      const reel = items[idx];
      if (!reel || reel.playUrl || !reel.path) continue;
      const key = `${reel.path}::${reel.season || 0}::${reel.episode || 1}`;
      if (resolvedSourcesMap[key] !== undefined || inFlightKeysRef.current.has(key)) continue;

      inFlightKeysRef.current.add(key);
      setResolvingKeys((prev) => ({ ...prev, [key]: true }));

      void (async () => {
        try {
          let sources: StreamSource[] = [];
          const streamRes = await MovieApiService.getStreams(
            reel.path,
            reel.title,
            reel.season || 0,
            reel.episode || 1
          );
          if (streamRes.sources.length > 0) {
            sources = streamRes.sources;
          } else {
            const det = await MovieApiService.getDetails(reel.path, reel.title);
            const firstEp = det.episodes.find((ep) => ep.sources.length > 0) || det.episodes[0];
            if (firstEp?.sources?.length) {
              sources = firstEp.sources;
            }
          }
          if (active) {
            setResolvedSourcesMap((prev) => ({ ...prev, [key]: sources }));
          }
        } catch {
          if (active) {
            setResolvedSourcesMap((prev) => ({ ...prev, [key]: [] }));
          }
        } finally {
          inFlightKeysRef.current.delete(key);
          if (active) {
            setResolvingKeys((prev) => {
              const copy = { ...prev };
              delete copy[key];
              return copy;
            });
          }
        }
      })();
    }

    return () => {
      active = false;
    };
  }, [items, activeIndex, resolvedSourcesMap]);

  // Track active slide via IntersectionObserver
  useEffect(() => {
    const root = scrollerRef.current;
    if (!root || items.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            const idx = Number((entry.target as HTMLElement).dataset.index);
            if (Number.isFinite(idx)) setActiveIndex(idx);
          }
        }
      },
      { root, threshold: 0.6 }
    );
    slideRefs.current.forEach((el) => {
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, [items]);

  const scrollToSlide = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(items.length - 1, idx));
      slideRefs.current[clamped]?.scrollIntoView({ behavior: 'smooth' });
      setActiveIndex(clamped);
    },
    [items.length]
  );

  // Keyboard navigation (ArrowUp / ArrowDown / Escape)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        scrollToSlide(activeIndex + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        scrollToSlide(activeIndex - 1);
      } else if (e.key === 'Escape') {
        if (showLangMenu) setShowLangMenu(false);
        else if (showQueue) setShowQueue(false);
        else onBack();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIndex, scrollToSlide, showQueue, showLangMenu, onBack]);

  return (
    <div className="fixed inset-0 z-40 bg-black flex flex-col overflow-hidden">
      {/* Top Overlay Bar */}
      <div className="absolute top-0 inset-x-0 z-30 px-3 sm:px-5 pt-3 pb-6 bg-gradient-to-b from-black/85 via-black/40 to-transparent flex items-center justify-between gap-2 pointer-events-none">
        <button
          type="button"
          onClick={onBack}
          aria-label="Exit reels"
          className="pointer-events-auto w-10 h-10 rounded-full bg-black/55 hover:bg-white/20 border border-white/20 flex items-center justify-center text-white shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>

        <div className="pointer-events-auto flex items-center gap-1 p-1 rounded-full bg-black/60 border border-white/15 backdrop-blur-md">
          {REEL_TYPES.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setReelType(key)}
              className={`px-3 py-1 rounded-full text-xs font-display font-bold transition-colors cursor-pointer ${
                reelType === key
                  ? 'bg-cv-accent-red-deep text-white'
                  : 'text-white/75 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="pointer-events-auto relative">
          <button
            type="button"
            onClick={() => setShowLangMenu((v) => !v)}
            aria-label="Reels language"
            className="h-9 px-2.5 rounded-full bg-black/60 border border-white/20 text-white flex items-center gap-1 font-mono text-[11px] font-bold cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5" />
            {prefs.apiLanguage.toUpperCase()}
          </button>
          {showLangMenu && (
            <div className="absolute right-0 mt-2 w-40 rounded-xl bg-cv-surface/95 border border-cv-glass-border-strong shadow-2xl py-1 z-50">
              {supportedLanguages.map(([code, label]) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => {
                    setShowLangMenu(false);
                    setApiLanguage(code);
                  }}
                  className={`w-full px-3 py-1.5 text-left text-xs hover:bg-cv-surface-elevated cursor-pointer ${
                    code === prefs.apiLanguage ? 'text-cv-accent-red-light font-bold' : 'text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Main vertical snap-scroll feed */}
      {isLoading ? (
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-cv-accent-red animate-spin" />
        </div>
      ) : items.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-cv-text-muted px-6 text-center">
          <p className="text-sm">No reels available for this filter.</p>
          <button
            type="button"
            onClick={() => setReelType('all')}
            className="px-4 py-2 rounded-xl bg-cv-accent-red-deep text-white text-xs font-bold cursor-pointer"
          >
            Show All Reels
          </button>
        </div>
      ) : (
        <div
          ref={scrollerRef}
          className="flex-1 h-screen overflow-y-scroll snap-y snap-mandatory no-scrollbar"
        >
          {items.map((reel, idx) => {
            const key = `${reel.path}::${reel.season || 0}::${reel.episode || 1}`;
            return (
              <div
                key={`${reel.id}_${idx}`}
                data-index={idx}
                ref={(el) => {
                  slideRefs.current[idx] = el;
                }}
                className="relative w-full h-screen snap-start snap-always flex items-center justify-center bg-[#050711]"
              >
                <ReelSlide
                  reel={reel}
                  index={idx}
                  total={items.length}
                  isActive={idx === activeIndex}
                  isNearby={Math.abs(idx - activeIndex) <= 1}
                  isMuted={isMuted}
                  resolvedSources={resolvedSourcesMap[key]}
                  isResolving={Boolean(resolvingKeys[key])}
                  canPrev={idx > 0}
                  canNext={idx < items.length - 1}
                  hasMore={hasMore && idx === items.length - 1}
                  isLoadingMore={isLoadingMore}
                  onToggleMute={() => setIsMuted((m) => !m)}
                  onForceMute={() => setIsMuted(true)}
                  onOpenQueue={() => setShowQueue(true)}
                  onPrev={() => scrollToSlide(idx - 1)}
                  onNext={() => scrollToSlide(idx + 1)}
                  onWatchFull={() => {
                    if (reel.path) onOpenWatch(reel.path, reel.title);
                  }}
                  onRetryResolve={() => {
                    inFlightKeysRef.current.delete(key);
                    setResolvedSourcesMap((prev) => {
                      if (!(key in prev)) return prev;
                      const copy = { ...prev };
                      delete copy[key];
                      return copy;
                    });
                  }}
                  onLoadMore={() => fetchReels(reelType, page + 1, true)}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Up Next Queue Modal Sheet */}
      {showQueue && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => setShowQueue(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Up Next queue"
            onClick={(e) => e.stopPropagation()}
            className="w-full md:max-w-md max-h-[75vh] rounded-t-3xl md:rounded-2xl bg-cv-surface border border-cv-glass-border-strong flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-cv-glass-border flex items-center justify-between">
              <h3 className="font-display font-bold text-base text-white">
                Up Next ({items.length})
              </h3>
              <button
                type="button"
                onClick={() => setShowQueue(false)}
                aria-label="Close queue"
                className="w-8 h-8 rounded-full flex items-center justify-center text-cv-text-muted hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 overflow-y-auto space-y-2">
              {items.map((r, i) => (
                <button
                  key={`q_${r.id}_${i}`}
                  type="button"
                  onClick={() => {
                    setShowQueue(false);
                    scrollToSlide(i);
                  }}
                  className={`w-full p-2.5 rounded-xl border flex items-center gap-3 text-left transition-colors cursor-pointer ${
                    i === activeIndex
                      ? 'bg-cv-accent-red/20 border-cv-accent-red text-white'
                      : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-primary hover:border-cv-glass-border-strong'
                  }`}
                >
                  <span className="font-mono text-xs text-cv-text-muted w-5 text-center tabular-nums">
                    {i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold truncate">{r.title}</p>
                    <p className="text-[10px] text-cv-text-muted truncate">
                      {r.reelType.toUpperCase()} {r.year ? `· ${r.year}` : ''}
                    </p>
                  </div>
                  {i === activeIndex && (
                    <span className="font-mono text-[9px] font-bold text-cv-accent-red-light">
                      NOW
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ReelSlide({
  reel,
  index,
  total,
  isActive,
  isNearby,
  isMuted,
  resolvedSources,
  isResolving,
  canPrev,
  canNext,
  hasMore,
  isLoadingMore,
  onToggleMute,
  onForceMute,
  onOpenQueue,
  onPrev,
  onNext,
  onWatchFull,
  onRetryResolve,
  onLoadMore,
}: {
  reel: ReelItem;
  index: number;
  total: number;
  isActive: boolean;
  isNearby: boolean;
  isMuted: boolean;
  resolvedSources?: StreamSource[];
  isResolving: boolean;
  canPrev: boolean;
  canNext: boolean;
  hasMore: boolean;
  isLoadingMore: boolean;
  onToggleMute: () => void;
  onForceMute: () => void;
  onOpenQueue: () => void;
  onPrev: () => void;
  onNext: () => void;
  onWatchFull: () => void;
  onRetryResolve: () => void;
  onLoadMore: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const autoTriedRef = useRef<Set<number>>(new Set());
  const hasFrameRef = useRef(false);

  const [pausedByTap, setPausedByTap] = useState(false);
  const [sourceIdx, setSourceIdx] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const [isBuffering, setIsBuffering] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const sources = useMemo<StreamSource[]>(() => {
    const list: StreamSource[] = [];
    if (reel.playUrl) {
      const url = resolveApiUrl(reel.playUrl);
      if (url) {
        const isM3u8 = url.toLowerCase().includes('.m3u8');
        list.push({
          url,
          proxyUrl: url,
          quality: 'HD',
          provider: 'Reel',
          type: isM3u8 ? 'application/x-mpegURL' : 'video/mp4',
          format: isM3u8 ? 'hls' : 'mp4',
          mime: isM3u8 ? 'application/x-mpegURL' : 'video/mp4',
          audioLanguage: '',
          sizeBytes: 0,
          isTrailer: reel.reelType.toLowerCase() !== 'shorttv',
        });
      }
    }
    if (resolvedSources?.length) {
      for (const s of resolvedSources) {
        const u = resolveApiUrl(getBestStreamUrl(s));
        if (u && !list.some((existing) => getBestStreamUrl(existing) === u)) {
          list.push(s);
        }
      }
    }
    return list;
  }, [reel.playUrl, reel.reelType, resolvedSources]);

  const activeSource = sources[sourceIdx] || sources[0] || null;
  const activeUrl = activeSource ? resolveApiUrl(getBestStreamUrl(activeSource)) : '';
  const activeIsHls = activeSource ? isHlsSource(activeSource) : false;
  const poster = resolveApiUrl(reel.poster) || '/images/hero-fallback.jpg';
  const isShort = reel.reelType.toLowerCase() === 'shorttv';

  useEffect(() => {
    autoTriedRef.current = new Set();
    setSourceIdx(0);
    setErrorMsg(null);
  }, [reel.id]);

  useEffect(() => {
    hasFrameRef.current = false;
    setErrorMsg(null);
    setIsBuffering(Boolean(isActive && activeUrl));
  }, [activeUrl, reloadKey, isActive]);

  const handleSourceFailure = useCallback(() => {
    autoTriedRef.current.add(sourceIdx);
    const nextIdx = sources.findIndex((_, i) => !autoTriedRef.current.has(i));
    if (nextIdx >= 0) {
      setSourceIdx(nextIdx);
      setReloadKey((k) => k + 1);
      return;
    }
    setIsBuffering(false);
    setErrorMsg('Clip unavailable right now.');
  }, [sourceIdx, sources]);

  useHlsPlayer({
    videoRef,
    src: isNearby ? activeUrl : '',
    isHls: activeIsHls,
    autoPlay: isActive && !pausedByTap,
    reloadKey,
    onError: handleSourceFailure,
  });

  // Progress-aware watchdog: switch backup source only if active reel genuinely stalls before first frame
  useEffect(() => {
    if (!isActive || !activeUrl || pausedByTap || errorMsg) return;
    const v = videoRef.current;
    const startedAt = Date.now();
    let lastProgressAt = startedAt;
    let lastBufferedEnd = 0;

    const markProgress = () => {
      lastProgressAt = Date.now();
    };
    v?.addEventListener('progress', markProgress);
    v?.addEventListener('loadedmetadata', markProgress);

    const interval = setInterval(() => {
      if (hasFrameRef.current || pausedByTap) return;
      const vid = videoRef.current;
      if (!vid || vid.readyState >= 2) return;
      if (vid.buffered.length > 0) {
        try {
          const bEnd = vid.buffered.end(vid.buffered.length - 1);
          if (bEnd > lastBufferedEnd) {
            lastBufferedEnd = bEnd;
            lastProgressAt = Date.now();
          }
        } catch {
          // ignore
        }
      }
      const now = Date.now();
      const totalElapsed = now - startedAt;
      const stalledFor = now - lastProgressAt;
      const hasHeader = vid.readyState >= 1 || lastBufferedEnd > 0;
      const shouldFail = hasHeader
        ? stalledFor >= 12_000 || totalElapsed >= 25_000
        : stalledFor >= 12_000;
      if (!shouldFail) return;

      const hasBackup = sources.some((_, i) => i !== sourceIdx && !autoTriedRef.current.has(i));
      if (hasBackup) {
        handleSourceFailure();
      }
    }, 2_500);

    return () => {
      clearInterval(interval);
      v?.removeEventListener('progress', markProgress);
      v?.removeEventListener('loadedmetadata', markProgress);
    };
  }, [isActive, activeUrl, pausedByTap, errorMsg, sources, sourceIdx, handleSourceFailure]);

  // Play / pause active slide with automatic muted fallback if WebView blocks unmuted autoplay
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !activeUrl) return;
    if (isActive && !pausedByTap) {
      v.play().catch((err) => {
        if (!v.muted && err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
          v.muted = true;
          onForceMute();
          v.play().catch(() => {});
        }
      });
    } else {
      v.pause();
    }
  }, [isActive, pausedByTap, activeUrl, onForceMute]);

  useEffect(() => {
    if (!isActive) setPausedByTap(false);
  }, [isActive]);

  const handleTap = () => {
    const v = videoRef.current;
    if (!v || !activeUrl) return;
    if (v.paused) {
      setPausedByTap(false);
      v.play().catch(() => {});
    } else {
      setPausedByTap(true);
      v.pause();
    }
  };

  return (
    <div className="relative w-full max-w-[460px] h-full sm:h-[94vh] sm:rounded-3xl overflow-hidden bg-black sm:border sm:border-cv-glass-border-strong shadow-2xl">
      {isNearby && activeUrl ? (
        <video
          ref={videoRef}
          poster={poster}
          playsInline
          loop
          muted={isMuted}
          onClick={handleTap}
          onLoadedData={() => {
            hasFrameRef.current = true;
            setIsBuffering(false);
            setErrorMsg(null);
          }}
          onCanPlay={() => {
            hasFrameRef.current = true;
            setIsBuffering(false);
          }}
          onPlaying={() => {
            hasFrameRef.current = true;
            setIsBuffering(false);
            setErrorMsg(null);
          }}
          onWaiting={() => setIsBuffering(true)}
          onError={(e) => {
            if (!activeUrl || (activeIsHls && e.currentTarget.currentSrc.startsWith('blob:'))) return;
            handleSourceFailure();
          }}
          className="w-full h-full object-cover cursor-pointer"
        />
      ) : (
        <img
          src={poster}
          alt={reel.title}
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
        />
      )}

      {/* Scrim */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/92 via-transparent to-black/45" />

      {/* Centered loading spinner while fetching or buffering active reel */}
      {isActive && (isResolving || isBuffering) && !pausedByTap && !errorMsg && (
        <div className="pointer-events-none absolute inset-0 m-auto w-14 h-14 rounded-full bg-black/55 backdrop-blur-sm flex items-center justify-center">
          <Loader2 className="w-6 h-6 text-cv-accent-red animate-spin" />
        </div>
      )}

      {/* Centered Play indicator when paused */}
      {pausedByTap && activeUrl && !errorMsg && (
        <button
          type="button"
          onClick={handleTap}
          aria-label="Resume reel"
          className="absolute inset-0 m-auto w-16 h-16 rounded-full bg-black/60 border border-white/35 flex items-center justify-center text-white backdrop-blur-sm cursor-pointer"
        >
          <Play className="w-7 h-7 fill-white ml-0.5" />
        </button>
      )}

      {/* Centered error & retry prompt if all sources failed */}
      {errorMsg && isActive && (
        <div className="absolute inset-x-6 top-1/2 -translate-y-1/2 z-20 p-4 rounded-2xl bg-black/80 border border-white/20 backdrop-blur-md flex flex-col items-center gap-2.5 text-center">
          <AlertCircle className="w-6 h-6 text-cv-accent-red-light" />
          <p className="text-xs font-medium text-white">{errorMsg}</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                autoTriedRef.current = new Set();
                setErrorMsg(null);
                setSourceIdx(0);
                onRetryResolve();
                setReloadKey((k) => k + 1);
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-accent-red-deep text-white text-xs font-bold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
            {reel.path && (
              <button
                type="button"
                onClick={onWatchFull}
                className="px-3 py-1.5 rounded-xl bg-white/15 border border-white/25 text-white text-xs font-bold cursor-pointer"
              >
                Watch Full
              </button>
            )}
          </div>
        </div>
      )}

      {/* Right Action Rail */}
      <div className="absolute right-3 bottom-24 z-20 flex flex-col items-center gap-3">
        <button
          type="button"
          onClick={onToggleMute}
          aria-label={isMuted ? 'Unmute' : 'Mute'}
          className="w-11 h-11 rounded-full bg-black/60 hover:bg-black/80 border border-white/25 text-white flex items-center justify-center backdrop-blur-sm cursor-pointer"
        >
          {isMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
        </button>

        <button
          type="button"
          onClick={onOpenQueue}
          aria-label="Open Up Next queue"
          className="w-11 h-11 rounded-full bg-black/60 hover:bg-black/80 border border-white/25 text-white flex items-center justify-center backdrop-blur-sm cursor-pointer"
        >
          <ListVideo className="w-5 h-5" />
        </button>

        <div className="hidden sm:flex flex-col gap-1.5 pt-2">
          <button
            type="button"
            disabled={!canPrev}
            onClick={onPrev}
            aria-label="Previous reel"
            className="w-9 h-9 rounded-full bg-black/55 border border-white/20 text-white flex items-center justify-center disabled:opacity-30 cursor-pointer"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!canNext}
            onClick={onNext}
            aria-label="Next reel"
            className="w-9 h-9 rounded-full bg-black/55 border border-white/20 text-white flex items-center justify-center disabled:opacity-30 cursor-pointer"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Bottom metadata overlay */}
      <div className="absolute left-4 right-16 bottom-5 z-20 space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`px-2 py-0.5 rounded-md font-mono text-[10px] font-bold text-white ${
              isShort ? 'bg-cv-accent-red-deep' : 'bg-white/15 border border-white/25'
            }`}
          >
            {isShort ? 'SHORTTV DRAMA' : 'HD TRAILER'}
          </span>
          {reel.rating && reel.rating !== '0' && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-black/60 font-mono text-[10px] font-semibold text-white tabular-nums">
              <Star className="w-2.5 h-2.5 text-cv-gold fill-cv-gold" />
              {reel.rating}
            </span>
          )}
          <span className="font-mono text-[10px] text-white/75 tabular-nums">
            {index + 1} / {total}
          </span>
        </div>

        <h2 className="font-display font-extrabold text-lg text-white leading-tight line-clamp-2">
          {reel.title}
        </h2>

        {(reel.year || reel.genre) && (
          <p className="text-xs text-cv-accent-red-light font-medium truncate">
            {[reel.year, reel.genre].filter(Boolean).join(' · ')}
          </p>
        )}

        {reel.description && (
          <p className="text-xs text-white/80 line-clamp-2 leading-relaxed">{reel.description}</p>
        )}

        <div className="flex items-center gap-2 pt-1">
          {reel.path && (
            <button
              type="button"
              onClick={onWatchFull}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white font-display text-xs font-bold shadow-lg cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-white" />
              Watch Full
            </button>
          )}
          {hasMore && (
            <button
              type="button"
              onClick={onLoadMore}
              disabled={isLoadingMore}
              className="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-bold cursor-pointer"
            >
              {isLoadingMore ? 'Loading…' : 'Load More'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
