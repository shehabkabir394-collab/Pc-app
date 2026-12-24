import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BellRing,
  ExternalLink,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { SportsLeagueOption, SportsMatch } from '../types/media';
import { isMatchEnded, matchHasTeams } from '../types/media';
import { MovieApiService } from '../data/apiService';
import { useBackHandler } from '../data/backNavigation';
import { resolveApiUrl } from '../data/contentRules';
import { useAppStore } from '../data/store';
import { useHlsPlayer } from '../components/useHlsPlayer';
import { SportsTeamBadge } from '../components/SportsTeamBadge';

interface SportsScreenProps {
  initialLeagueId?: string;
  onShowToast: (msg: string) => void;
}

export function SportsScreen({ initialLeagueId = '0', onShowToast }: SportsScreenProps) {
  const { sportsReminders, toggleSportsReminder } = useAppStore();
  const [leagues, setLeagues] = useState<SportsLeagueOption[]>([{ id: '0', name: 'All Leagues' }]);
  const [activeLeagueKey, setActiveLeagueKey] = useState(
    initialLeagueId && initialLeagueId !== 'All Leagues' ? initialLeagueId : '0'
  );
  const [liveOnly, setLiveOnly] = useState(false);
  const [matches, setMatches] = useState<SportsMatch[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [activeMatch, setActiveMatch] = useState<SportsMatch | null>(null);
  const [activeChannelIdx, setActiveChannelIdx] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);

  const loadSports = useCallback(async (leagueKey: string) => {
    setIsLoading(true);
    try {
      const [lgList, list] = await Promise.all([
        MovieApiService.getSportsLeagues(),
        MovieApiService.getSports(leagueKey === '0' || leagueKey === 'All Leagues' ? '' : leagueKey),
      ]);
      setLeagues(lgList);
      setMatches(list);
      setActiveMatch((prev) => {
        if (prev) {
          const updated = list.find((m) => m.id === prev.id);
          if (updated) return updated;
        }
        return list.find((m) => m.live && m.streamUrl) || list.find((m) => m.streamUrl) || list[0] || null;
      });
      setActiveChannelIdx(0);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSports(activeLeagueKey);
  }, [activeLeagueKey, loadSports]);

  const reminderIds = useMemo(
    () => new Set(sportsReminders.map((r) => r.matchId)),
    [sportsReminders]
  );

  const liveCount = useMemo(() => matches.filter((m) => m.live).length, [matches]);
  const visibleMatches = useMemo(
    () => (liveOnly ? matches.filter((m) => m.live) : matches),
    [matches, liveOnly]
  );
  const activeLeagueLabel = useMemo(() => {
    const found = leagues.find(
      (l) => l.id === activeLeagueKey || l.name.toLowerCase() === activeLeagueKey.toLowerCase()
    );
    return found?.name || 'All Leagues';
  }, [leagues, activeLeagueKey]);

  const activeChannel =
    activeMatch?.channels?.[activeChannelIdx] || activeMatch?.channels?.[0] || null;
  const activeStreamUrl = resolveApiUrl(activeChannel?.url || activeMatch?.streamUrl || '');

  return (
    <div className="px-4 md:px-6 py-5 pb-12 space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Radio className="w-5 h-5 text-cv-accent-red animate-pulse" />
            <h1 className="font-display font-bold text-xl md:text-2xl text-white">Live Sports</h1>
          </div>
          <p className="text-xs text-cv-text-muted mt-0.5 tabular-nums">
            {liveCount} live now · {matches.length} fixtures
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadSports(activeLeagueKey)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-display font-bold text-white cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Integrated 16:9 Live Player Stage */}
      {activeMatch && (
        <LiveSportsPlayerStage
          match={activeMatch}
          streamUrl={activeStreamUrl}
          isHls={Boolean(activeChannel?.isHls)}
          isEmbed={Boolean(activeChannel?.isEmbed)}
          channelIdx={activeChannelIdx}
          reloadKey={reloadKey}
          onSelectChannel={(idx) => {
            setActiveChannelIdx(idx);
            setReloadKey((k) => k + 1);
          }}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      )}

      {/* League & Live-only filter chips */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
        <button
          type="button"
          onClick={() => setLiveOnly((v) => !v)}
          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-mono font-bold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            liveOnly
              ? 'bg-cv-accent-red-deep text-white border-cv-accent-red-light/60'
              : 'bg-cv-surface text-cv-accent-red-light border-cv-accent-red/35 hover:bg-cv-accent-red/15'
          }`}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
          LIVE Only
        </button>

        {leagues.map((lg) => {
          const active =
            lg.id === activeLeagueKey ||
            lg.name.toLowerCase() === activeLeagueKey.toLowerCase();
          return (
            <button
              key={`${lg.id}_${lg.name}`}
              type="button"
              onClick={() => setActiveLeagueKey(lg.id || lg.name)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-cv-accent-red-deep text-white border-cv-accent-red-light/50'
                  : 'bg-cv-surface text-cv-text-muted border-cv-glass-border hover:text-white'
              }`}
            >
              {lg.name}
            </button>
          );
        })}
      </div>

      {/* Match Scorecard Grid */}
      {isLoading ? (
        <div className="py-20 flex items-center justify-center">
          <Loader2 className="w-7 h-7 text-cv-accent-red animate-spin" />
        </div>
      ) : visibleMatches.length === 0 ? (
        <div className="py-16 px-4 rounded-2xl bg-cv-surface border border-cv-glass-border text-center space-y-2">
          <p className="text-sm font-semibold text-white">
            {liveOnly
              ? `No live matches streaming right now${activeLeagueLabel !== 'All Leagues' ? ` in ${activeLeagueLabel}` : ''}.`
              : `No live or scheduled matches found for ${activeLeagueLabel}.`}
          </p>
          {liveOnly && matches.length > 0 && (
            <button
              type="button"
              onClick={() => setLiveOnly(false)}
              className="px-3.5 py-1.5 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/40 text-xs font-bold text-cv-accent-red-light cursor-pointer"
            >
              Show All {matches.length} Fixtures
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {visibleMatches.map((match) => {
            const isSelected = activeMatch?.id === match.id;
            const ended = isMatchEnded(match);
            const hasTeams = matchHasTeams(match);
            const reminded = reminderIds.has(match.id);

            return (
              <div
                key={match.id}
                className={`p-4 rounded-2xl border flex flex-col justify-between gap-3.5 transition-colors ${
                  isSelected
                    ? 'bg-cv-surface-elevated border-cv-accent-red/70 shadow-lg shadow-red-950/30'
                    : 'bg-cv-surface border-cv-glass-border hover:border-cv-glass-border-strong'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-cv-text-muted truncate">
                    {match.leagueName || match.league || 'Sports'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-mono text-[10px] font-bold shrink-0 ${
                      match.live
                        ? 'bg-cv-accent-red-deep text-white'
                        : ended
                          ? 'bg-white/10 text-cv-text-muted'
                          : 'bg-cv-emerald/15 text-cv-emerald border border-cv-emerald/30'
                    }`}
                  >
                    {match.live && <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />}
                    {match.live ? 'LIVE' : ended ? 'FINAL' : 'UPCOMING'}
                  </span>
                </div>

                {hasTeams ? (
                  <div className="flex items-center justify-between gap-3 py-1">
                    <div className="flex flex-col items-center gap-1.5 flex-1 min-w-0">
                      <SportsTeamBadge
                        name={match.team1Name}
                        src={match.team1Avatar}
                        sizeClass="w-10 h-10"
                        textClass="text-xs"
                      />
                      <span className="text-xs font-bold text-white truncate max-w-full">
                        {match.team1Name}
                      </span>
                    </div>

                    <div className="text-center px-2 shrink-0">
                      {match.team1Score || match.team2Score ? (
                        <p className="font-mono text-base font-bold text-white tabular-nums">
                          {match.team1Score || '0'} – {match.team2Score || '0'}
                        </p>
                      ) : (
                        <p className="font-mono text-xs font-bold text-cv-accent-red-light">VS</p>
                      )}
                      {match.timeDesc && (
                        <p className="text-[11px] text-cv-text-muted mt-0.5">{match.timeDesc}</p>
                      )}
                    </div>

                    <div className="flex flex-col items-center gap-1.5 flex-1 min-w-0">
                      <SportsTeamBadge
                        name={match.team2Name}
                        src={match.team2Avatar}
                        sizeClass="w-10 h-10"
                        textClass="text-xs"
                      />
                      <span className="text-xs font-bold text-white truncate max-w-full">
                        {match.team2Name}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-3 py-2">
                    <div className="w-10 h-10 rounded-xl bg-cv-accent-red/18 border border-cv-glass-border-strong flex items-center justify-center shrink-0">
                      <Tv className="w-5 h-5 text-cv-accent-red-light" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-white truncate">{match.name}</p>
                      {match.timeDesc && (
                        <p className="text-xs text-cv-text-muted truncate">{match.timeDesc}</p>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveMatch(match);
                      setActiveChannelIdx(0);
                      setReloadKey((k) => k + 1);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className={`flex-1 py-2 rounded-xl font-display text-xs font-bold border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-cv-emerald/20 border-cv-emerald/45 text-cv-emerald'
                        : match.live
                          ? 'bg-cv-accent-red-deep hover:bg-red-600 border-cv-accent-red-light/40 text-white'
                          : 'bg-cv-surface-elevated hover:bg-white/10 border-cv-glass-border text-white'
                    }`}
                  >
                    {isSelected ? 'Selected' : match.live && match.streamUrl ? 'Watch Live' : 'Match Info'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const added = toggleSportsReminder(match);
                      onShowToast(
                        added ? `Reminder set for ${match.name}` : `Removed reminder for ${match.name}`
                      );
                    }}
                    aria-label={reminded ? 'Remove reminder' : 'Set match reminder'}
                    className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                      reminded
                        ? 'bg-cv-accent-red/20 border-cv-accent-red text-cv-accent-red-light'
                        : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
                    }`}
                  >
                    {reminded ? <BellRing className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function LiveSportsPlayerStage({
  match,
  streamUrl,
  isHls,
  isEmbed,
  channelIdx,
  reloadKey,
  onSelectChannel,
  onRetry,
}: {
  match: SportsMatch;
  streamUrl: string;
  isHls: boolean;
  isEmbed: boolean;
  channelIdx: number;
  reloadKey: number;
  onSelectChannel: (idx: number) => void;
  onRetry: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const autoTriedRef = useRef<Set<number>>(new Set());
  const hasFrameRef = useRef(false);
  const userPausedRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(Boolean(streamUrl) && !isEmbed);
  const [isMuted, setIsMuted] = useState(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isCssFullscreen, setIsCssFullscreen] = useState(false);
  const [videoFit, setVideoFit] = useState<'contain' | 'cover'>('contain');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isFullscreen = isNativeFullscreen || isCssFullscreen;
  const ended = isMatchEnded(match);
  const isInsecureEmbed =
    isEmbed &&
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    streamUrl.startsWith('http://');

  useBackHandler(isCssFullscreen, () => setIsCssFullscreen(false));

  useEffect(() => {
    autoTriedRef.current = new Set();
  }, [match.id]);

  useEffect(() => {
    hasFrameRef.current = false;
    userPausedRef.current = false;
    setErrorMsg(null);
    setIsPlaying(false);
    setIsBuffering(Boolean(streamUrl) && !isEmbed);
  }, [streamUrl, isEmbed, reloadKey]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = isMuted;
    }
  }, [isMuted, streamUrl, reloadKey]);

  useEffect(() => {
    if (!isCssFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onExitEvent = () => setIsCssFullscreen(false);
    window.addEventListener('cv:exit-css-fullscreen', onExitEvent);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('cv:exit-css-fullscreen', onExitEvent);
    };
  }, [isCssFullscreen]);

  const handleChannelFailure = useCallback(
    (fallbackMsg: string) => {
      if (!streamUrl) return;
      autoTriedRef.current.add(channelIdx);
      const channels = match.channels || [];
      const nextIdx = channels.findIndex((_, i) => !autoTriedRef.current.has(i));
      if (nextIdx >= 0) {
        onSelectChannel(nextIdx);
        return;
      }
      setIsBuffering(false);
      setErrorMsg(fallbackMsg);
    },
    [streamUrl, channelIdx, match.channels, onSelectChannel]
  );

  // Fullscreen listener (standard, webkit, and video element fullscreen)
  useEffect(() => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    const v = videoRef.current as (HTMLVideoElement & { webkitDisplayingFullscreen?: boolean }) | null;
    const onFs = () => {
      const activeNative = Boolean(
        doc.fullscreenElement || doc.webkitFullscreenElement || v?.webkitDisplayingFullscreen
      );
      setIsNativeFullscreen(activeNative);
      if (!activeNative) {
        try {
          (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
        } catch {
          // ignore
        }
      }
    };
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);
    v?.addEventListener('webkitbeginfullscreen', onFs);
    v?.addEventListener('webkitendfullscreen', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs);
      v?.removeEventListener('webkitbeginfullscreen', onFs);
      v?.removeEventListener('webkitendfullscreen', onFs);
    };
  }, []);

  // Watchdog: auto-switch channel if video broadcast stalls at 0 frames for >10s
  useEffect(() => {
    if (!streamUrl || isEmbed || errorMsg) return;
    const timer = setTimeout(() => {
      if (hasFrameRef.current || userPausedRef.current) return;
      const v = videoRef.current;
      if (!v || v.readyState >= 2) return;
      const hasBackup = (match.channels || []).some(
        (_, i) => i !== channelIdx && !autoTriedRef.current.has(i)
      );
      if (hasBackup) {
        handleChannelFailure('Live feed timed out; switching channel.');
      }
    }, 10_000);
    return () => clearTimeout(timer);
  }, [streamUrl, isEmbed, reloadKey, errorMsg, match.channels, channelIdx, handleChannelFailure]);

  const tryAutoplay = useCallback(() => {
    const v = videoRef.current;
    if (!v || !streamUrl || isEmbed || userPausedRef.current || !v.paused) return;
    v.play().catch(() => {
      if (!v.muted) {
        v.muted = true;
        setIsMuted(true);
        v.play().catch(() => {
          setIsBuffering(false);
        });
      } else {
        setIsBuffering(false);
      }
    });
  }, [streamUrl, isEmbed]);

  useHlsPlayer({
    videoRef,
    src: isEmbed ? '' : streamUrl,
    isHls,
    autoPlay: true,
    reloadKey,
    onError: (msg) => handleChannelFailure(msg || 'Live feed currently unavailable.'),
    onAutoplayBlocked: tryAutoplay,
  });

  const toggleFullscreen = useCallback(() => {
    const el = boxRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    if (!el) return;

    if (isFullscreen) {
      setIsCssFullscreen(false);
      try {
        (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
      } catch {
        // ignore
      }
      if (doc.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else if (doc.webkitFullscreenElement) {
        try {
          void Promise.resolve(doc.webkitExitFullscreen?.()).catch(() => {});
        } catch {
          // ignore
        }
      }
      return;
    }

    try {
      void (screen.orientation as { lock?: (o: string) => Promise<void> } | undefined)
        ?.lock?.('landscape')
        ?.catch?.(() => {});
    } catch {
      // ignore
    }

    if (typeof el.requestFullscreen === 'function') {
      el.requestFullscreen().catch(() => {
        setIsCssFullscreen(true);
      });
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      try {
        Promise.resolve(el.webkitRequestFullscreen()).catch(() => {
          setIsCssFullscreen(true);
        });
      } catch {
        setIsCssFullscreen(true);
      }
    } else {
      setIsCssFullscreen(true);
    }
  }, [isFullscreen]);

  const noStreamMessage = ended
    ? 'Match Ended · Final Score'
    : match.status === 'MatchNotStart'
      ? `Upcoming · Stream starts at kickoff (${match.timeDesc || 'Scheduled'})`
      : match.live
        ? 'Live Score Only — video stream not started yet'
        : `Broadcast info: ${match.timeDesc || 'Unavailable'}`;

  return (
    <div className="rounded-2xl overflow-hidden bg-cv-surface border border-cv-glass-border-strong shadow-2xl">
      <div
        ref={boxRef}
        data-cv-css-fullscreen={isCssFullscreen ? '1' : undefined}
        className={
          isCssFullscreen
            ? 'fixed inset-0 z-[9999] w-[100dvw] h-[100dvh] bg-black overflow-hidden flex items-center justify-center'
            : isNativeFullscreen
              ? 'relative w-full h-full bg-black overflow-hidden flex items-center justify-center'
              : 'relative w-full aspect-video max-h-[480px] bg-black overflow-hidden'
        }
      >
        {streamUrl && isEmbed ? (
          isInsecureEmbed ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-3 p-5 text-center text-cv-text-muted">
              <Tv className="w-10 h-10 text-cv-accent-red-light" />
              <p className="text-sm font-semibold text-white">{match.name}</p>
              <p className="text-xs max-w-md">
                This channel uses an external web feed that cannot be embedded directly over HTTPS.
              </p>
              <a
                href={streamUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cv-accent-red-deep text-white text-xs font-bold"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open Live Feed
              </a>
            </div>
          ) : (
            <iframe
              key={`${streamUrl}_${reloadKey}`}
              src={streamUrl}
              title={match.name}
              allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
              allowFullScreen
              className="w-full h-full border-0 bg-black"
            />
          )
        ) : streamUrl ? (
          <video
            ref={videoRef}
            playsInline
            muted={isMuted}
            poster="/images/hero-fallback.jpg"
            onPlay={() => {
              setIsPlaying(true);
              setErrorMsg(null);
            }}
            onPlaying={() => {
              hasFrameRef.current = true;
              setIsPlaying(true);
              setIsBuffering(false);
              setErrorMsg(null);
            }}
            onLoadedData={() => {
              hasFrameRef.current = true;
              setIsBuffering(false);
            }}
            onCanPlay={() => {
              hasFrameRef.current = true;
              setIsBuffering(false);
              tryAutoplay();
            }}
            onWaiting={() => setIsBuffering(true)}
            onPause={() => {
              setIsPlaying(false);
              setIsBuffering(false);
            }}
            onError={(e) => {
              if (!streamUrl || (isHls && e.currentTarget.currentSrc.startsWith('blob:'))) return;
              handleChannelFailure('Stream unavailable or blocked by broadcaster.');
            }}
            className={`block w-full h-full bg-black [transform:translateZ(0)] ${isFullscreen && videoFit === 'cover' ? 'object-cover' : 'object-contain'}`}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2 px-4 text-center text-cv-text-muted">
            <Tv className="w-10 h-10 text-cv-accent-red-light" />
            <p className="text-sm font-semibold text-white">{match.name}</p>
            <p className="text-xs max-w-md">{noStreamMessage}</p>
          </div>
        )}

        {streamUrl && !isEmbed && isBuffering && !errorMsg && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
            <div className="w-12 h-12 rounded-full bg-black/70 flex items-center justify-center">
              <Loader2 className="w-6 h-6 text-cv-accent-red animate-spin" />
            </div>
          </div>
        )}

        {streamUrl && !isEmbed && !isPlaying && !isBuffering && !errorMsg && (
          <button
            type="button"
            onClick={() => {
              const v = videoRef.current;
              if (!v) return;
              userPausedRef.current = false;
              v.play().catch(() => {
                v.muted = true;
                setIsMuted(true);
                v.play().catch(() => {});
              });
            }}
            aria-label="Play stream"
            className="absolute inset-0 flex items-center justify-center bg-black/35 hover:bg-black/25 transition-colors z-10 cursor-pointer"
          >
            <span className="w-14 h-14 rounded-full bg-cv-accent-red-deep/95 border border-white/40 text-white flex items-center justify-center shadow-2xl">
              <Play className="w-6 h-6 fill-white ml-0.5" />
            </span>
          </button>
        )}

        {errorMsg && (
          <div className="absolute inset-0 bg-black/85 flex flex-col items-center justify-center p-5 text-center gap-3 z-20">
            <AlertCircle className="w-8 h-8 text-cv-accent-red-light" />
            <p className="text-xs sm:text-sm text-white max-w-md">{errorMsg}</p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  autoTriedRef.current = new Set();
                  setErrorMsg(null);
                  onRetry();
                }}
                className="px-3.5 py-2 rounded-xl bg-cv-accent-red-deep text-white text-xs font-bold cursor-pointer"
              >
                Retry Feed
              </button>
              {streamUrl && (
                <a
                  href={streamUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-white/10 border border-white/25 text-white text-xs font-bold"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open External
                </a>
              )}
            </div>
          </div>
        )}

        {/* Top overlay badge */}
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none z-10">
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-mono text-[10px] font-bold backdrop-blur-sm ${
                match.live ? 'bg-cv-accent-red-deep/90 text-white' : 'bg-black/70 text-cv-emerald'
              }`}
            >
              {match.live && <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />}
              {match.live ? 'LIVE' : ended ? 'FINAL' : match.timeDesc || 'UPCOMING'}
            </span>
            {streamUrl && !isEmbed && isPlaying && isMuted && (
              <button
                type="button"
                onClick={() => {
                  if (videoRef.current) videoRef.current.muted = false;
                  setIsMuted(false);
                }}
                className="pointer-events-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/75 border border-white/25 font-mono text-[10px] font-bold text-white hover:border-cv-accent-red cursor-pointer"
              >
                <VolumeX className="w-3 h-3 text-cv-accent-red-light" />
                Tap to Unmute
              </button>
            )}
          </div>
          <span className="px-2.5 py-1 rounded-full bg-black/65 border border-white/15 font-mono text-[10px] font-semibold text-white truncate max-w-[60%]">
            {match.leagueName || match.league}
          </span>
        </div>

        {/* Bottom mini controls (video mode; iframe provides its own controls + fullscreen button fallback) */}
        {streamUrl && !isEmbed && !errorMsg && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-4 py-3 flex items-center justify-between z-10">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  if (v.paused) {
                    userPausedRef.current = false;
                    v.play().catch(() => {});
                  } else {
                    userPausedRef.current = true;
                    v.pause();
                  }
                }}
                aria-label={isPlaying ? 'Pause stream' : 'Play stream'}
                className="w-8 h-8 rounded-full bg-white/15 hover:bg-cv-accent-red-deep text-white flex items-center justify-center cursor-pointer"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
              </button>
              <button
                type="button"
                onClick={() => setIsMuted((m) => !m)}
                aria-label={isMuted ? 'Unmute' : 'Mute'}
                className="text-white hover:text-cv-accent-red-light cursor-pointer"
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <span className="text-xs font-semibold text-white truncate max-w-[180px] sm:max-w-sm">
                {match.name}
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              {isFullscreen && (
                <button
                  type="button"
                  onClick={() => setVideoFit((f) => (f === 'contain' ? 'cover' : 'contain'))}
                  aria-label="Toggle video fill"
                  className="px-2 py-0.5 rounded bg-white/15 hover:bg-white/25 border border-white/20 font-mono text-[10px] font-bold text-white cursor-pointer"
                >
                  {videoFit === 'cover' ? 'Fill' : 'Fit'}
                </button>
              )}
              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Toggle fullscreen'}
                className="text-white hover:text-cv-accent-red-light cursor-pointer"
              >
                {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
              </button>
            </div>
          </div>
        )}

        {streamUrl && isEmbed && !isInsecureEmbed && (
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Toggle fullscreen'}
            className="absolute bottom-3 right-3 z-20 p-2 rounded-lg bg-black/75 border border-white/25 text-white hover:border-cv-accent-red cursor-pointer"
          >
            {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
          </button>
        )}
      </div>

      {/* Match footer + multi-channel switcher */}
      <div className="px-4 py-3 border-t border-cv-glass-border flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {matchHasTeams(match) && (
            <div className="flex items-center -space-x-1.5 shrink-0">
              <SportsTeamBadge
                name={match.team1Name}
                src={match.team1Avatar}
                sizeClass="w-8 h-8"
                textClass="text-[10px]"
              />
              <SportsTeamBadge
                name={match.team2Name}
                src={match.team2Avatar}
                sizeClass="w-8 h-8"
                textClass="text-[10px]"
              />
            </div>
          )}
          <div className="min-w-0">
            <p className="font-display font-bold text-sm text-white truncate">{match.name}</p>
            <p className="text-[11px] text-cv-text-muted truncate">
              {match.leagueName || match.league}
              {match.timeDesc ? ` · ${match.timeDesc}` : ''}
            </p>
          </div>
        </div>
        {match.channels.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {match.channels.map((ch, idx) => (
              <button
                key={`${ch.name}_${idx}`}
                type="button"
                onClick={() => onSelectChannel(idx)}
                className={`px-3 py-1.5 rounded-lg font-mono text-[11px] font-bold border whitespace-nowrap cursor-pointer ${
                  idx === channelIdx
                    ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light'
                    : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
                }`}
              >
                {ch.name}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
