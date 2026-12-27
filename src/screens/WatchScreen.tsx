import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  ArrowUpDown,
  Bookmark,
  Captions,
  Check,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  FastForward,
  Gauge,
  Globe,
  HardDriveDownload,
  Languages,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Server,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Type,
  Upload,
  User,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  CommentItem,
  DubOption,
  EpisodeItem,
  MediaItem,
  StreamData,
  StreamSource,
  SubtitleCue,
  SubtitleStylePreferences,
  TitleDetail,
} from '../types/media';
import { getBestStreamUrl, isHlsSource } from '../types/media';
import { MovieApiService } from '../data/apiService';
import {
  formatDurationMs,
  formatFileSize,
  getDesktopDownloadManager,
  getNativeCapacitorHttp,
  isAdult,
  isCapacitorNativeApp,
  resolveApiUrl,
  sanitizeMediaUrl,
  startDirectPcDownload,
  toUpstreamDirectUrl,
  unwrapEdgeDeliveryUrl,
} from '../data/contentRules';
import { useBackHandler } from '../data/backNavigation';
import {
  buildDownloadServerHash,
  buildMirrorDownloadLinks,
  prepareSeriesPackZip,
} from '../data/downloadHelpers';
import { buildDownloadId } from '../data/offlineDownloadManager';
import { DEFAULT_SUBTITLE_STYLE, useAppStore } from '../data/store';
import { findActiveSubtitleCues, parseSubtitleText } from '../data/subtitleParser';
import {
  GeneratedPosterFallback,
  HorizontalScrollRow,
  MoviePosterCard,
  SectionHeaderRow,
} from '../components/MovieComponents';
import {
  useHlsPlayer,
  type HlsAudioTrackOption,
  type HlsQualityLevelOption,
  type HlsSubtitleTrackOption,
} from '../components/useHlsPlayer';

interface WatchScreenProps {
  path: string;
  initialTitle?: string;
  offlineId?: string;
  onBack: () => void;
  onOpenWatch: (path: string, title?: string) => void;
  onOpenDownloadCenter: (path: string, title: string, episodeIndex: number) => void;
  onOpenDownloadServer?: (args: {
    token: string;
    title: string;
    quality: string;
    sizeText?: string;
    filename: string;
    path?: string;
    poster?: string;
    fallbackMp4Url?: string;
  }) => void;
  onShowToast: (msg: string) => void;
}

const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 3.5, 4] as const;

function parseQualityHeight(q: string): number {
  const m = (q || '').match(/(\d{3,4})/);
  return m ? Number(m[1]) : 720;
}

function scoreWatchCandidate(src: StreamSource): number {
  let score = 0;
  if (src.serverOk === false) score -= 1000;
  if (src.serverOk === true) score += 200;
  if (src.autoFast) score += 80;
  const hls = isHlsSource(src);
  if (hls && src.serverOk !== false) score += 140;
  else if (hls) score += 25;
  if (src.directCors && src.serverOk !== false) score += 40;

  const qVal = parseQualityHeight(src.quality);
  const sizeMb = src.sizeBytes ? src.sizeBytes / (1024 * 1024) : 0;
  const conn =
    typeof navigator !== 'undefined'
      ? (navigator as unknown as { connection?: { downlink?: number; saveData?: boolean } }).connection
      : undefined;
  const slowNet = Boolean(conn?.saveData) || (typeof conn?.downlink === 'number' && conn.downlink < 6);

  if (qVal >= 2160) {
    score += slowNet ? 15 : 54;
  } else if (qVal >= 1440) {
    score += slowNet ? 20 : 56;
  } else if (qVal >= 1080) {
    if (hls) score += 65;
    else if (slowNet && sizeMb > 1400) score += 32;
    else score += 60;
  } else if (qVal >= 720) {
    score += 45;
  } else if (qVal >= 480) {
    score += slowNet ? 36 : 20;
  } else if (qVal >= 360) {
    score += 5;
  }
  return score;
}

function pickPreferredSourceIndex(
  sources: StreamSource[],
  mode: 'high-quality' | 'data-saver'
): number {
  if (sources.length <= 1) return 0;

  const workingIndices = sources
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => s.serverOk !== false);
  const candidates = workingIndices.length > 0 ? workingIndices : sources.map((s, idx) => ({ s, idx }));

  if (mode === 'data-saver') {
    const verifiedHls = candidates.find(({ s }) => s.serverOk === true && isHlsSource(s));
    if (verifiedHls) return verifiedHls.idx;
    const anyHls = candidates.find(({ s }) => isHlsSource(s));
    if (anyHls) return anyHls.idx;
    const fastLow = candidates.find(
      ({ s }) => (s.serverOk === true || s.autoFast || s.directCors) && /480|360|sd/i.test(s.quality)
    );
    if (fastLow) return fastLow.idx;
    const anyLow = candidates.find(({ s }) => /480|360|sd/i.test(s.quality));
    if (anyLow) return anyLow.idx;
    let bestIdx = candidates[0].idx;
    let bestVal = Infinity;
    for (const { s, idx } of candidates) {
      const v = parseQualityHeight(s.quality);
      if (v < bestVal) {
        bestVal = v;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  // High quality: pick fast adaptive HLS, 720p, or compact <=950MB 1080p before giant multi-GB MP4s
  let best = candidates[0];
  let bestScore = scoreWatchCandidate(best.s);
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i];
    const candidateScore = scoreWatchCandidate(candidate.s);
    if (candidateScore > bestScore) {
      best = candidate;
      bestScore = candidateScore;
    }
  }
  return best.idx;
}

export function WatchScreen({
  path,
  initialTitle = '',
  offlineId,
  onBack,
  onOpenWatch,
  onOpenDownloadCenter,
  onOpenDownloadServer,
  onShowToast,
}: WatchScreenProps) {
  const {
    prefs,
    effectiveFamilySafe,
    savedPaths,
    toggleWatchlist,
    saveWatchProgress,
    getWatchProgress,
    offlineDownloads,
    startOrResumeDownload,
    pauseDownload,
    resumeDownload,
    resolveOfflinePlaybackUrl,
    setSubtitleSettings,
    resetSubtitleSettings,
  } = useAppStore();

  const resumeSnapshot = useMemo(() => getWatchProgress(path), [getWatchProgress, path]);

  const initialCachedDetail = useMemo(() => MovieApiService.peekDetails(path), [path]);
  const initialEp = useMemo(() => {
    if (!initialCachedDetail?.episodes?.length) return null;
    if (resumeSnapshot) {
      const matched = initialCachedDetail.episodes.find(
        (ep) =>
          (ep.seasonNumber || 1) === (resumeSnapshot.season || 1) &&
          (ep.episodeNumber || ep.number) === (resumeSnapshot.episode || 1)
      );
      if (matched) return matched;
    }
    return initialCachedDetail.episodes[0];
  }, [initialCachedDetail, resumeSnapshot]);

  const initialCachedStream = useMemo(() => {
    if (!initialCachedDetail) return null;
    const se = initialEp ? initialEp.seasonNumber || 0 : 0;
    const ep = initialEp ? initialEp.episodeNumber || initialEp.number || 1 : 0;
    return (
      MovieApiService.peekStreams(initialCachedDetail.path || path, se, ep) ||
      (se === 0 && initialEp
        ? MovieApiService.peekStreams(initialCachedDetail.path || path, 1, ep)
        : null)
    );
  }, [initialCachedDetail, initialEp, path]);

  const [detail, setDetail] = useState<TitleDetail | null>(initialCachedDetail);
  const [streamData, setStreamData] = useState<StreamData>(() => {
    if (initialCachedStream && initialCachedStream.sources.length > 0) {
      return initialCachedStream;
    }
    return {
      sources: initialEp?.sources || [],
      downloads: [...(initialEp?.downloadButtons || []), ...(initialEp?.sources || [])],
      subtitles: [],
    };
  });
  const [related, setRelated] = useState<MediaItem[]>([]);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [isLoadingDetail, setIsLoadingDetail] = useState(!initialCachedDetail);
  const [isLoadingStream, setIsLoadingStream] = useState(
    !((initialCachedStream && initialCachedStream.sources.length > 0) || (initialEp?.sources?.length ?? 0) > 0)
  );

  const [selectedSeason, setSelectedSeason] = useState(() => initialEp?.seasonNumber || 1);
  const [selectedEpisode, setSelectedEpisode] = useState<EpisodeItem | null>(initialEp);
  const [selectedSourceIdx, setSelectedSourceIdx] = useState(() =>
    pickPreferredSourceIndex(
      initialCachedStream?.sources?.length ? initialCachedStream.sources : initialEp?.sources || [],
      prefs.playbackMode
    )
  );
  const [offlinePlaybackUrl, setOfflinePlaybackUrl] = useState<string | null>(null);
  const [isOfflineMode, setIsOfflineMode] = useState(Boolean(offlineId));
  const [isLoadingOffline, setIsLoadingOffline] = useState(Boolean(offlineId));

  const [storyExpanded, setStoryExpanded] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [hlsQualityLevels, setHlsQualityLevels] = useState<HlsQualityLevelOption[]>([]);
  const [activeHlsLevelId, setActiveHlsLevelId] = useState<number>(-1);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<HlsAudioTrackOption[]>([]);
  const [activeHlsAudioId, setActiveHlsAudioId] = useState<number>(-1);
  const [ambientMode, setAmbientMode] = useState<boolean>(() => {
    const isLinuxClient =
      typeof document !== 'undefined' &&
      document.documentElement.classList.contains('msbd-linux');
    try {
      const saved = localStorage.getItem('cv_ambient_mode_v1');
      return saved === null ? !isLinuxClient : saved === '1' || saved === 'true';
    } catch {
      return !isLinuxClient;
    }
  });

  const toggleAmbientMode = useCallback(() => {
    setAmbientMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('cv_ambient_mode_v1', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      onShowToast(next ? 'Ambient Mode On' : 'Ambient Mode Off');
      return next;
    });
  }, [onShowToast]);

  // Resolve local IndexedDB blob URL if opened from Offline Downloads
  useEffect(() => {
    if (!offlineId) {
      setOfflinePlaybackUrl(null);
      setIsOfflineMode(false);
      setIsLoadingOffline(false);
      return;
    }
    let active = true;
    let createdBlobUrl: string | null = null;
    setIsOfflineMode(true);
    setIsLoadingOffline(true);
    resolveOfflinePlaybackUrl(offlineId)
      .then((url) => {
        if (!active) {
          if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
          return;
        }
        if (url && url.startsWith('blob:')) createdBlobUrl = url;
        setOfflinePlaybackUrl(url);
        setIsLoadingOffline(false);
      })
      .catch(() => {
        if (active) setIsLoadingOffline(false);
      });
    return () => {
      active = false;
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    };
  }, [offlineId, resolveOfflinePlaybackUrl]);

  // Load title details, related, comments (instant paint when prefetched/cached)
  useEffect(() => {
    let active = true;
    const cached = MovieApiService.peekDetails(path);
    setPosterFailed(false);
    setStoryExpanded(false);

    if (cached) {
      setDetail(cached);
      setIsLoadingDetail(false);
      if (cached.episodes.length > 0) {
        const saved = getWatchProgress(path);
        const matched = saved
          ? cached.episodes.find(
              (ep) =>
                (ep.seasonNumber || 1) === (saved.season || 1) &&
                (ep.episodeNumber || ep.number) === (saved.episode || 1)
            )
          : undefined;
        const firstEp = matched || cached.episodes[0];
        setSelectedSeason(firstEp.seasonNumber || 1);
        setSelectedEpisode(firstEp);
      } else {
        setSelectedSeason(1);
        setSelectedEpisode(null);
      }
    } else {
      setDetail(null);
      setIsLoadingDetail(true);
      setSelectedEpisode(null);
    }

    const savedOnMount = getWatchProgress(path);
    const hasImmediateCachedStream = Boolean(
      cached &&
        MovieApiService.peekStreams(
          cached.path || path,
          cached.episodes.length > 0
            ? savedOnMount?.season || cached.episodes[0]?.seasonNumber || 1
            : 0,
          cached.episodes.length > 0
            ? savedOnMount?.episode || cached.episodes[0]?.episodeNumber || cached.episodes[0]?.number || 1
            : 0
        )
    );
    if (!offlineId && !hasImmediateCachedStream) {
      MovieApiService.prefetchStreams(
        path,
        initialTitle,
        savedOnMount?.season || 0,
        savedOnMount?.episode || 0
      );
    }

    MovieApiService.getDetails(path, initialTitle).then((det) => {
      if (!active) return;
      setDetail(det);
      setIsLoadingDetail(false);
      if (!cached) {
        if (det.episodes.length > 0) {
          const saved = getWatchProgress(path);
          const matched = saved
            ? det.episodes.find(
                (ep) =>
                  (ep.seasonNumber || 1) === (saved.season || 1) &&
                  (ep.episodeNumber || ep.number) === (saved.episode || 1)
              )
            : undefined;
          const firstEp = matched || det.episodes[0];
          setSelectedSeason(firstEp.seasonNumber || 1);
          setSelectedEpisode(firstEp);
        } else {
          setSelectedSeason(1);
          setSelectedEpisode(null);
        }
      }
    });

    MovieApiService.getComments(path).then((com) => {
      if (active) setComments(com);
    });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, initialTitle]);

  // Fetch genuinely related suggestions once full title metadata (title/genre/type/country/isAdult) is known
  useEffect(() => {
    if (!detail) return;
    let active = true;
    const isAdultTitle = isAdult({
      id: detail.id,
      subjectId: detail.subjectId,
      path: detail.path || path,
      title: detail.title,
      type: detail.type,
      mediaType: detail.type,
      typeBadge: detail.typeBadge,
      quality: detail.quality,
      language: detail.language,
      audioLanguage: detail.audioLanguage,
      country: detail.country,
      year: detail.year,
      releaseDate: detail.releaseDate,
      uploadedAtMs: 0,
      genre: detail.genre,
      platform: detail.platform,
      views: 0,
      rating: detail.rating,
      status: '',
      totalEpisodes: detail.episodes.length,
      storyline: detail.storyline,
      description: '',
      poster: detail.poster,
      rawPoster: detail.rawPoster,
      previewImage: detail.previewImage,
      bannerImage: detail.poster,
      isAnime: detail.type.toLowerCase() === 'anime' || /anime/i.test(detail.genre),
      isAdult: false,
      isHindiDubbed: /hindi/i.test(`${detail.language} ${detail.audioLanguage}`),
      isUpcoming: detail.isUpcoming,
      hasResource: detail.hasResource,
      paletteColors: detail.paletteColors,
    });
    MovieApiService.reportTrendingActivity(
      {
        id: detail.subjectId || detail.id,
        subjectId: detail.subjectId || detail.id,
        path: detail.path || path,
        title: detail.title,
        type: detail.type,
        quality: detail.quality,
        language: detail.language,
        audioLanguage: detail.audioLanguage,
        country: detail.country,
        year: detail.year,
        genre: detail.genre,
        platform: detail.platform,
        rating: detail.rating,
        poster: detail.poster,
        isAdult: isAdultTitle,
        isAnime: detail.type.toLowerCase() === 'anime' || /anime/i.test(detail.genre),
        isHindiDubbed: /hindi/i.test(`${detail.language} ${detail.audioLanguage}`),
      },
      'view'
    );
    MovieApiService.getRelated(
      detail.path || path,
      effectiveFamilySafe,
      {
        title: detail.title,
        genre: detail.genre,
        type: detail.type,
        language: detail.audioLanguage || detail.language,
        country: detail.country,
        platform: detail.platform,
        isAdult: isAdultTitle,
        isAnime: detail.type.toLowerCase() === 'anime' || /anime/i.test(detail.genre),
      },
      Boolean(prefs.kidsMode)
    ).then((rel) => {
      if (active) setRelated(rel);
    });
    return () => {
      active = false;
    };
  }, [detail, path, effectiveFamilySafe, prefs.kidsMode]);

  // Load stream sources for active episode (instant play if episode already carries sources)
  useEffect(() => {
    if (!detail) return;
    let active = true;

    const se = selectedEpisode ? selectedEpisode.seasonNumber || 0 : 0;
    const ep = selectedEpisode ? selectedEpisode.episodeNumber || selectedEpisode.number || 1 : 0;
    const epSources = selectedEpisode?.sources || [];
    const epDownloads = selectedEpisode?.downloadButtons || [];
    const cachedStream =
      MovieApiService.peekStreams(detail.path || path, se, ep) ||
      (se === 0 && selectedEpisode
        ? MovieApiService.peekStreams(detail.path || path, 1, ep)
        : null);

    if (cachedStream && cachedStream.sources.length > 0) {
      const mergedDownloads = [
        ...epDownloads,
        ...cachedStream.downloads,
        ...cachedStream.sources,
      ];
      setStreamData({
        sources: cachedStream.sources,
        downloads: mergedDownloads,
        subtitles: cachedStream.subtitles,
      });
      setSelectedSourceIdx(pickPreferredSourceIndex(cachedStream.sources, prefs.playbackMode));
      setIsLoadingStream(false);
      MovieApiService.reportTrendingActivity(
        {
          id: detail.subjectId || detail.id,
          subjectId: detail.subjectId || detail.id,
          path: detail.path || path,
          title: detail.title,
          type: detail.type,
          quality: detail.quality,
          language: detail.language,
          country: detail.country,
          year: detail.year,
          genre: detail.genre,
          platform: detail.platform,
          rating: detail.rating,
          poster: detail.poster,
        },
        'play'
      );
      return () => {
        active = false;
      };
    }

    // Start playing immediately from detail episode sources without waiting on an extra round trip,
    // while enriching subtitles, download links, and additional backup servers in the background.
    const hasImmediateSources = epSources.length > 0;
    if (hasImmediateSources) {
      setStreamData({
        sources: epSources,
        downloads: [...epDownloads, ...epSources],
        subtitles: [],
      });
      setSelectedSourceIdx(pickPreferredSourceIndex(epSources, prefs.playbackMode));
      setIsLoadingStream(false);
    } else {
      setIsLoadingStream(true);
    }

    MovieApiService.getStreams(detail.path || path, detail.title, se, ep).then((data) => {
      if (!active) return;
      if (hasImmediateSources) {
        const probedByUrl = new Map<string, StreamSource>();
        for (const s of data.sources) {
          const u = getBestStreamUrl(s);
          if (u) probedByUrl.set(u, s);
        }
        let nextPreferredIdx = -1;
        setStreamData((prev) => {
          const baseSources = prev.sources.length > 0 ? prev.sources : epSources;
          const updatedBase = baseSources.map((s) => {
            const match = probedByUrl.get(getBestStreamUrl(s));
            return match
              ? {
                  ...s,
                  serverOk: match.serverOk ?? s.serverOk,
                  autoFast: match.autoFast ?? s.autoFast,
                  serverLatencyMs: match.serverLatencyMs ?? s.serverLatencyMs,
                }
              : s;
          });
          const seen = new Set(updatedBase.map((s) => `${getBestStreamUrl(s)}_${s.quality}`));
          const extraSources = data.sources.filter(
            (s) => !seen.has(`${getBestStreamUrl(s)}_${s.quality}`)
          );
          const mergedSources = [...updatedBase, ...extraSources];
          const preferred = pickPreferredSourceIndex(mergedSources, prefs.playbackMode);
          const curSource = mergedSources[selectedSourceIdx];
          if (curSource?.serverOk === false && mergedSources[preferred]?.serverOk === true) {
            nextPreferredIdx = preferred;
          }
          const mergedDownloads = [...epDownloads, ...data.downloads, ...mergedSources];
          return {
            sources: mergedSources,
            downloads: mergedDownloads,
            subtitles: data.subtitles.length > 0 ? data.subtitles : prev.subtitles,
          };
        });
        if (nextPreferredIdx >= 0) {
          setSelectedSourceIdx(nextPreferredIdx);
          setReloadKey((k) => k + 1);
        }
      } else {
        const mergedSources = data.sources.length > 0 ? data.sources : epSources;
        const mergedDownloads = [...epDownloads, ...data.downloads, ...mergedSources];
        setStreamData({
          sources: mergedSources,
          downloads: mergedDownloads,
          subtitles: data.subtitles,
        });
        setSelectedSourceIdx(pickPreferredSourceIndex(mergedSources, prefs.playbackMode));
        setIsLoadingStream(false);
      }
    });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, path, selectedEpisode, prefs.playbackMode]);

  const activeSource = streamData.sources[selectedSourceIdx] || streamData.sources[0] || null;
  const activeStreamUrl = useMemo(() => {
    if (isOfflineMode && offlinePlaybackUrl) return offlinePlaybackUrl;
    return activeSource ? resolveApiUrl(getBestStreamUrl(activeSource)) : '';
  }, [isOfflineMode, offlinePlaybackUrl, activeSource]);

  const activeIsHls = useMemo(() => {
    if (isOfflineMode && offlinePlaybackUrl?.startsWith('blob:')) return false;
    return activeSource ? isHlsSource(activeSource) : false;
  }, [isOfflineMode, offlinePlaybackUrl, activeSource]);

  const startSeconds = useMemo(() => {
    if (!resumeSnapshot || resumeSnapshot.positionMs < 1500) return 0;
    if (selectedEpisode) {
      const sameSe = (selectedEpisode.seasonNumber || 1) === (resumeSnapshot.season || 1);
      const sameEp =
        (selectedEpisode.episodeNumber || selectedEpisode.number) === (resumeSnapshot.episode || 1);
      if (!sameSe || !sameEp) return 0;
    }
    return Math.floor(resumeSnapshot.positionMs / 1000);
  }, [resumeSnapshot, selectedEpisode]);

  const displayTitle = detail?.title || initialTitle || 'Loading…';
  const displayPoster = detail
    ? resolveApiUrl(detail.poster || detail.previewImage || detail.rawPoster)
    : '';
  useEffect(() => {
    setPosterFailed(false);
  }, [displayPoster]);
  const isSaved = savedPaths.has(detail?.path || path);

  const activeSe = selectedEpisode ? selectedEpisode.seasonNumber || 1 : 0;
  const activeEp = selectedEpisode
    ? selectedEpisode.episodeNumber || selectedEpisode.number || 1
    : 0;
  const activeEpisodeLabel = selectedEpisode
    ? selectedEpisode.seasonNumber > 0
      ? `S${selectedEpisode.seasonNumber} · Ep ${selectedEpisode.episodeNumber || selectedEpisode.number}`
      : selectedEpisode.label || `Episode ${selectedEpisode.episodeNumber || selectedEpisode.number}`
    : '';

  const activeEpisodeIndex = useMemo(() => {
    if (!detail?.episodes?.length || !selectedEpisode) return 0;
    const idx = detail.episodes.findIndex(
      (ep) =>
        (ep.seasonNumber || 1) === (selectedEpisode.seasonNumber || 1) &&
        (ep.episodeNumber || ep.number) === (selectedEpisode.episodeNumber || selectedEpisode.number)
    );
    return idx >= 0 ? idx : 0;
  }, [detail, selectedEpisode]);

  const currentDownloadId = buildDownloadId(detail?.path || path, activeSe, activeEp);
  const currentDownloadRecord = useMemo(
    () => offlineDownloads.find((d) => d.id === currentDownloadId),
    [offlineDownloads, currentDownloadId]
  );

  const seasons = useMemo(() => {
    if (!detail?.episodes?.length) return [];
    const set = new Set<number>();
    detail.episodes.forEach((ep) => set.add(ep.seasonNumber || 1));
    return [...set].sort((a, b) => a - b);
  }, [detail]);

  const seasonEpisodes = useMemo(() => {
    if (!detail?.episodes?.length) return [];
    if (seasons.length <= 1) return detail.episodes;
    return detail.episodes.filter((ep) => (ep.seasonNumber || 1) === selectedSeason);
  }, [detail, seasons, selectedSeason]);

  const handleProgressSave = useCallback(
    (positionMs: number, durationMs: number) => {
      if (positionMs < 1500) return;
      saveWatchProgress({
        path: detail?.path || path,
        title: detail?.title || initialTitle || 'Video',
        poster: displayPoster,
        isSeries:
          (detail?.episodes?.length ?? 0) > 0 ||
          detail?.type?.toLowerCase() === 'series',
        season: activeSe || 1,
        episode: activeEp || 1,
        positionMs,
        durationMs,
      });
    },
    [detail, initialTitle, path, displayPoster, activeSe, activeEp, saveWatchProgress]
  );

  const handleToggleWatchlist = useCallback(() => {
    if (!detail) return;
    const added = toggleWatchlist({
      path: detail.path || path,
      title: detail.title,
      poster: displayPoster,
      typeBadge: detail.typeBadge || detail.type || 'Movie',
      rating: detail.rating,
      quality: detail.quality,
    });
    onShowToast(added ? `Saved "${detail.title}" to My List` : `Removed from My List`);
  }, [detail, path, displayPoster, toggleWatchlist, onShowToast]);

  const handleShare = useCallback(async () => {
    const shareTitle = displayTitle;
    const shareUrl = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title: shareTitle, text: `Watch ${shareTitle} on MovieStream BD`, url: shareUrl });
        return;
      }
    } catch {
      // User cancelled or unavailable — fall back to clipboard
    }
    try {
      await navigator.clipboard.writeText(`${shareTitle} — ${shareUrl}`);
      onShowToast('Watch link copied to clipboard');
    } catch {
      onShowToast('Copy link unavailable in this browser');
    }
  }, [displayTitle, onShowToast]);

  const rawExternalSafeUrl = activeSource
    ? toUpstreamDirectUrl(getBestStreamUrl(activeSource))
    : '';
  const externalSafeUrl = /movielinkbd\./i.test(rawExternalSafeUrl) ? '' : rawExternalSafeUrl;
  const mirrorDownloadLinks = useMemo(() => {
    if (!detail) return [];
    const combined = [
      ...(selectedEpisode?.downloadButtons || []),
      ...streamData.downloads,
      ...streamData.sources,
      ...(selectedEpisode?.sources || []),
    ];
    return buildMirrorDownloadLinks({
      rawSources: combined,
      title: detail.title,
      path: detail.path || path,
      episode: selectedEpisode,
      episodeIndex: activeEpisodeIndex,
    });
  }, [detail, streamData.downloads, streamData.sources, selectedEpisode, path, activeEpisodeIndex]);

  const [selectedOfflineIdx, setSelectedOfflineIdx] = useState(0);
  const [isPreparingZip, setIsPreparingZip] = useState(false);

  const packDownloadLinks = useMemo(() => {
    if (!detail?.packDownloads || detail.packDownloads.length === 0) return [];
    return buildMirrorDownloadLinks({
      rawSources: detail.packDownloads,
      title: detail.title,
      path: detail.path || path,
      episode: null,
      isPack: true,
    });
  }, [detail, path]);

  const handleDownloadAllAsZip = async () => {
    const targetEpisodes = seasonEpisodes.length > 1 ? seasonEpisodes : detail?.episodes || [];
    if (!detail || targetEpisodes.length <= 1 || isPreparingZip) return;
    setIsPreparingZip(true);
    try {
      const seasonForZip = seasons.length > 1 ? selectedSeason : 0;
      const res = await prepareSeriesPackZip({
        title: detail.title,
        path: detail.path || path,
        season: seasonForZip,
        quality: mirrorDownloadLinks[0]?.quality || 'HD',
        episodes: targetEpisodes,
      });
      if (!res.ok || !res.zipUrl) {
        onShowToast(res.error || 'Could not prepare ZIP pack.');
        return;
      }
      const resolvedZipUrl = resolveApiUrl(res.zipUrl);
      const zipFilename = res.filename || `${detail.title} - Complete Pack.zip`;
      if (getDesktopDownloadManager()) {
        const dmRes = await startDirectPcDownload({
          url: resolvedZipUrl,
          filename: zipFilename,
          title: `${detail.title} (All ${res.episodeCount || targetEpisodes.length} Episodes ZIP)`,
          poster: displayPoster,
          quality: mirrorDownloadLinks[0]?.quality || 'ZIP',
        });
        onShowToast(
          dmRes.ok
            ? `Added Complete Pack ZIP (${res.episodeCount || targetEpisodes.length} episodes) to PC Download Manager`
            : dmRes.error || 'Could not start ZIP download'
        );
      } else {
        const a = document.createElement('a');
        a.href = resolvedZipUrl;
        a.download = zipFilename;
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        onShowToast(`Downloading ${res.episodeCount || targetEpisodes.length} episodes as ZIP…`);
      }
    } finally {
      setIsPreparingZip(false);
    }
  };

  const offlineOptions = useMemo(() => {
    const seen = new Set<string>();
    return mirrorDownloadLinks.filter((link) => {
      if (link.isGateway || /\.m3u8(?:$|\?)|mlbd-hls|sports-hls/i.test(link.url)) return false;
      const key = `${link.quality.toLowerCase()}|${link.url}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [mirrorDownloadLinks]);

  useEffect(() => {
    setSelectedOfflineIdx(0);
  }, [activeSe, activeEp, path]);

  const selectedOfflineLink = offlineOptions[selectedOfflineIdx] || offlineOptions[0] || null;
  const isDifferentOfflineQuality = Boolean(
    currentDownloadRecord &&
      selectedOfflineLink &&
      currentDownloadRecord.sourceUrl !== selectedOfflineLink.url
  );

  const handleSaveOffline = useCallback(() => {
    if (!detail || !selectedOfflineLink) return;
    if (currentDownloadRecord?.status === 'downloading') {
      pauseDownload(currentDownloadRecord.id);
    }
    const epLabel = selectedEpisode
      ? selectedEpisode.seasonNumber > 0
        ? `S${selectedEpisode.seasonNumber}E${selectedEpisode.episodeNumber || selectedEpisode.number}`
        : detail.episodes.length > 1
          ? selectedEpisode.label || `Ep ${selectedEpisode.episodeNumber || selectedEpisode.number}`
          : ''
      : '';
    startOrResumeDownload({
      id: currentDownloadId,
      path: detail.path || path,
      title: detail.title,
      poster: displayPoster,
      quality: selectedOfflineLink.quality || 'HD',
      episodeLabel: epLabel,
      season: activeSe,
      episode: activeEp,
      sourceUrl: selectedOfflineLink.url,
    });
    onShowToast(`Saving ${selectedOfflineLink.quality} offline…`);
  }, [
    detail,
    selectedOfflineLink,
    currentDownloadRecord,
    pauseDownload,
    selectedEpisode,
    startOrResumeDownload,
    currentDownloadId,
    path,
    displayPoster,
    activeSe,
    activeEp,
    onShowToast,
  ]);

  return (
    <div className="min-h-screen cv-liquid-canvas pb-14 overflow-x-clip">
      {/* Sticky/Full-bleed Video Player Stage */}
      <div
        className={`relative w-full transition-colors duration-500 ${
          ambientMode
            ? 'bg-transparent md:pt-3'
            : 'bg-black border-b border-cv-glass-border'
        }`}
      >
        <div className="relative max-w-6xl mx-auto">
          <WebsiteVideoPlayerBox
            title={displayTitle}
            subtitle={
              isOfflineMode
                ? `${activeEpisodeLabel ? `${activeEpisodeLabel} · ` : ''}Offline Playback`
                : activeEpisodeLabel
            }
            src={activeStreamUrl}
            isHls={activeIsHls}
            poster={displayPoster || '/images/hero-fallback.jpg'}
            isLoading={(isLoadingStream && !isOfflineMode) || (isOfflineMode && isLoadingOffline)}
            preferLowQuality={prefs.playbackMode === 'data-saver'}
            sources={streamData.sources}
            selectedSourceIdx={selectedSourceIdx}
            subtitles={streamData.subtitles}
            dubs={detail?.dubs || []}
            currentPath={detail?.path || path}
            currentLanguage={detail?.audioLanguage || detail?.language || ''}
            hlsQualityLevels={hlsQualityLevels}
            activeHlsLevelId={activeHlsLevelId}
            hlsAudioTracks={hlsAudioTracks}
            activeHlsAudioId={activeHlsAudioId}
            startSeconds={startSeconds}
            reloadKey={reloadKey}
            externalUrl={externalSafeUrl}
            onBack={onBack}
            onSelectSource={(idx) => {
              setIsOfflineMode(false);
              setSelectedSourceIdx(idx);
              setActiveHlsLevelId(-1);
              setReloadKey((k) => k + 1);
            }}
            onSelectDub={(dubPath) => {
              if (dubPath && dubPath !== (detail?.path || path)) {
                onOpenWatch(dubPath, detail?.title || displayTitle);
              }
            }}
            onQualityLevelsChange={(levels, activeId) => {
              setHlsQualityLevels(levels);
              setActiveHlsLevelId(activeId);
            }}
            onSelectQualityLevel={(levelId) => setActiveHlsLevelId(levelId)}
            onAudioTracksChange={(tracks, activeId) => {
              setHlsAudioTracks(tracks);
              setActiveHlsAudioId(activeId);
            }}
            onSelectAudioTrack={(trackId) => setActiveHlsAudioId(trackId)}
            onRetry={() => {
              if (detail && !isOfflineMode) {
                const se = selectedEpisode ? selectedEpisode.seasonNumber || 0 : 0;
                const ep = selectedEpisode ? selectedEpisode.episodeNumber || selectedEpisode.number || 1 : 0;
                setIsLoadingStream(true);
                MovieApiService.getStreams(detail.path || path, detail.title, se, ep, true).then((data) => {
                  const epSources = selectedEpisode?.sources || [];
                  const epDownloads = selectedEpisode?.downloadButtons || [];
                  const mergedSources = data.sources.length > 0 ? data.sources : epSources;
                  setStreamData({
                    sources: mergedSources,
                    downloads: [...epDownloads, ...data.downloads, ...mergedSources],
                    subtitles: data.subtitles,
                  });
                  setSelectedSourceIdx(pickPreferredSourceIndex(mergedSources, prefs.playbackMode));
                  setIsLoadingStream(false);
                  setReloadKey((k) => k + 1);
                });
                return;
              }
              setReloadKey((k) => k + 1);
            }}
            onProgressSave={handleProgressSave}
            ambientMode={ambientMode}
            paletteColors={detail?.paletteColors}
            onToggleAmbientMode={toggleAmbientMode}
            subtitleSettings={prefs.subtitleSettings || DEFAULT_SUBTITLE_STYLE}
            onUpdateSubtitleSettings={setSubtitleSettings}
            onResetSubtitleSettings={resetSubtitleSettings}
            onShowToast={onShowToast}
          />
        </div>
      </div>

      {/* Below-player details container */}
      <div className="relative z-10 max-w-5xl mx-auto px-4 md:px-6 pt-5 space-y-5">
        {isLoadingDetail && !detail ? (
          <div className="py-16 flex items-center justify-center">
            <Loader2 className="w-7 h-7 text-cv-accent-red animate-spin" />
          </div>
        ) : detail ? (
          <>
            {/* Title Metadata Card */}
            <section className="p-4 md:p-5 rounded-2xl bg-cv-surface/92 border border-cv-glass-border flex gap-4">
              <div className="w-[88px] sm:w-[112px] aspect-[2/3] rounded-xl overflow-hidden bg-cv-surface-elevated border border-white/15 shrink-0">
                {!posterFailed && displayPoster ? (
                  <img
                    src={displayPoster}
                    alt={detail.title}
                    referrerPolicy="no-referrer"
                    onError={() => setPosterFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <GeneratedPosterFallback item={detail} />
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {detail.quality && (
                    <span className="px-2 py-0.5 rounded-md bg-cv-emerald/15 border border-cv-emerald/35 font-mono text-[10px] font-bold text-cv-emerald">
                      {detail.quality.toUpperCase()}
                    </span>
                  )}
                  {detail.rating && detail.rating !== '0' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cv-surface-elevated font-mono text-[11px] font-bold text-white tabular-nums">
                      <Star className="w-3 h-3 text-cv-gold fill-cv-gold" />
                      {detail.rating}
                    </span>
                  )}
                  {detail.platform && (
                    <span className="px-2 py-0.5 rounded-md bg-cv-accent-red/18 border border-cv-accent-red/35 font-mono text-[10px] font-bold text-cv-accent-red-light">
                      {detail.platform}
                    </span>
                  )}
                  {isOfflineMode && (
                    <span className="px-2 py-0.5 rounded-md bg-cv-emerald/20 font-mono text-[10px] font-bold text-cv-emerald">
                      OFFLINE COPY
                    </span>
                  )}
                </div>

                <h1 className="font-display font-extrabold text-xl sm:text-2xl text-white leading-tight">
                  {detail.title}
                </h1>

                <p className="text-xs text-cv-text-muted">
                  {[detail.typeBadge || detail.type, detail.year, detail.country, detail.language]
                    .filter(Boolean)
                    .join(' · ')}
                </p>

                {detail.genre && (
                  <p className="text-xs font-medium text-cv-accent-red-light">{detail.genre}</p>
                )}

                {detail.storyline && (
                  <div className="pt-1">
                    <p
                      className={`text-xs sm:text-sm text-white/80 leading-relaxed ${
                        storyExpanded ? '' : 'line-clamp-3'
                      }`}
                    >
                      {detail.storyline}
                    </p>
                    {detail.storyline.length > 160 && (
                      <button
                        type="button"
                        onClick={() => setStoryExpanded((v) => !v)}
                        className="mt-1 text-xs font-semibold text-cv-accent-red-light hover:text-white cursor-pointer"
                      >
                        {storyExpanded ? 'Show less' : 'Read more'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </section>

            {/* 4-tile Action Strip */}
            <div className="grid grid-cols-4 gap-2.5">
              <button
                type="button"
                onClick={handleToggleWatchlist}
                className={`py-3 px-2 rounded-2xl border flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  isSaved
                    ? 'bg-cv-emerald/15 border-cv-emerald/45 text-cv-emerald'
                    : 'bg-cv-surface border-cv-glass-border text-cv-text-primary hover:border-cv-glass-border-strong'
                }`}
              >
                {isSaved ? <Check className="w-5 h-5" /> : <Bookmark className="w-5 h-5" />}
                <span className="text-[11px] font-semibold">{isSaved ? 'Saved' : 'My List'}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onOpenDownloadCenter(detail.path || path, detail.title, activeEpisodeIndex)
                }
                className="py-3 px-2 rounded-2xl bg-gradient-to-b from-cv-accent-red/20 to-cv-surface border border-cv-accent-red/45 hover:border-cv-accent-red-light text-white flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Download className="w-5 h-5 text-cv-accent-red-light" />
                <span className="text-[11px] font-semibold">Download</span>
              </button>

              {externalSafeUrl ? (
                <a
                  href={externalSafeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-3 px-2 rounded-2xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-cv-text-primary flex flex-col items-center justify-center gap-1.5 transition-colors"
                >
                  <ExternalLink className="w-5 h-5" />
                  <span className="text-[11px] font-semibold">External</span>
                </a>
              ) : (
                <div className="py-3 px-2 rounded-2xl bg-cv-surface/50 border border-cv-glass-border text-cv-text-muted flex flex-col items-center justify-center gap-1.5 opacity-50">
                  <ExternalLink className="w-5 h-5" />
                  <span className="text-[11px] font-semibold">External</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleShare}
                className="py-3 px-2 rounded-2xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-cv-text-primary flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Share2 className="w-5 h-5" />
                <span className="text-[11px] font-semibold">Share</span>
              </button>
            </div>

            {/* Active offline download progress banner or Save Offline with quality selector */}
            {(currentDownloadRecord || selectedOfflineLink) && (
              <div className="p-3.5 rounded-2xl bg-cv-surface-elevated border border-cv-glass-border-strong space-y-2.5">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-xl bg-cv-emerald/15 border border-cv-emerald/35 flex items-center justify-center text-cv-emerald shrink-0">
                      <HardDriveDownload className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">
                        {currentDownloadRecord && !isDifferentOfflineQuality
                          ? `Offline Save · ${currentDownloadRecord.quality}${currentDownloadRecord.episodeLabel ? ` (${currentDownloadRecord.episodeLabel})` : ''}`
                          : `Watch Offline · ${selectedOfflineLink?.quality || 'HD'}`}
                      </p>
                      <p className="text-[11px] text-cv-text-muted truncate">
                        {currentDownloadRecord && !isDifferentOfflineQuality
                          ? currentDownloadRecord.status === 'complete'
                            ? `Saved locally (${formatFileSize(currentDownloadRecord.downloadedBytes) || 'Ready'})`
                            : currentDownloadRecord.status === 'downloading'
                              ? `${formatFileSize(currentDownloadRecord.downloadedBytes)} / ${formatFileSize(currentDownloadRecord.totalBytes) || '…'}`
                              : currentDownloadRecord.status === 'paused'
                                ? 'Paused'
                                : currentDownloadRecord.errorMessage || 'Download paused'
                          : offlineOptions.length > 1
                            ? 'Select quality & save inside app'
                            : 'Save inside app for offline playback'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {currentDownloadRecord?.status === 'downloading' && !isDifferentOfflineQuality && (
                      <button
                        type="button"
                        onClick={() => pauseDownload(currentDownloadRecord.id)}
                        className="px-3 py-1.5 rounded-xl bg-cv-surface border border-cv-glass-border text-xs font-semibold text-white cursor-pointer"
                      >
                        Pause
                      </button>
                    )}
                    {(currentDownloadRecord?.status === 'paused' ||
                      currentDownloadRecord?.status === 'error') &&
                      !isDifferentOfflineQuality && (
                        <button
                          type="button"
                          onClick={() => resumeDownload(currentDownloadRecord.id)}
                          className="px-3 py-1.5 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/45 text-xs font-semibold text-cv-accent-red-light cursor-pointer"
                        >
                          {currentDownloadRecord.status === 'error' ? 'Retry' : 'Resume'}
                        </button>
                      )}
                    {currentDownloadRecord?.status === 'complete' && !isDifferentOfflineQuality && (
                      <span className="inline-flex items-center gap-1 text-xs font-mono font-bold text-cv-emerald">
                        <Check className="w-4 h-4" />
                        SAVED
                      </span>
                    )}
                    {(!currentDownloadRecord || isDifferentOfflineQuality) && selectedOfflineLink && (
                      <button
                        type="button"
                        onClick={handleSaveOffline}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-emerald/18 border border-cv-emerald/45 text-xs font-semibold text-cv-emerald hover:bg-cv-emerald/28 transition-colors cursor-pointer"
                      >
                        <HardDriveDownload className="w-3.5 h-3.5" />
                        <span>
                          {isDifferentOfflineQuality
                            ? `Save ${selectedOfflineLink.quality}`
                            : 'Save Offline'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {offlineOptions.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-cv-glass-border/70">
                    <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-cv-text-muted mr-1">
                      Quality:
                    </span>
                    {offlineOptions.map((opt, idx) => {
                      const active = opt.id === selectedOfflineLink?.id;
                      const sizeMatch = opt.subtitle.match(/(\d+(?:\.\d+)?\s*(?:GB|MB|KB))/i);
                      return (
                        <button
                          key={`w_off_q_${opt.id}`}
                          type="button"
                          onClick={() => setSelectedOfflineIdx(idx)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-mono text-[10px] font-bold transition-colors cursor-pointer ${
                            active
                              ? 'bg-cv-emerald/22 border-cv-emerald text-cv-emerald'
                              : 'bg-cv-surface border-cv-glass-border text-white/75 hover:text-white hover:border-white/30'
                          }`}
                        >
                          <span>{opt.quality || `Server ${idx + 1}`}</span>
                          {sizeMatch && (
                            <span className="font-normal opacity-80">{sizeMatch[1]}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {currentDownloadRecord?.status === 'downloading' && (
                  <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-cv-accent-red transition-all duration-200"
                      style={{
                        width: `${
                          currentDownloadRecord.totalBytes > 0
                            ? Math.min(
                                100,
                                Math.round(
                                  (currentDownloadRecord.downloadedBytes /
                                    currentDownloadRecord.totalBytes) *
                                    100
                                )
                              )
                            : 15
                        }%`,
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Streaming Servers & Resolution card */}
            {(streamData.sources.length > 0 || hlsQualityLevels.length > 1) && (
              <section className="p-4 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-3">
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-cv-accent-red-light" />
                  <h2 className="font-display font-bold text-sm text-white">Streaming Servers &amp; Quality</h2>
                  <span className="font-mono text-[10px] text-cv-text-muted ml-auto">
                    {streamData.sources.length} available
                  </span>
                </div>
                {hlsQualityLevels.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5 pb-1 border-b border-cv-glass-border/70">
                    <span className="text-[11px] font-semibold text-cv-text-muted mr-1">Quality:</span>
                    <button
                      type="button"
                      onClick={() => setActiveHlsLevelId(-1)}
                      className={`px-2.5 py-1 rounded-lg border font-mono text-[11px] font-bold cursor-pointer ${
                        activeHlsLevelId === -1
                          ? 'bg-cv-accent-red-deep text-white border-cv-accent-red-light/60'
                          : 'bg-cv-surface-elevated text-cv-text-muted border-cv-glass-border hover:text-white'
                      }`}
                    >
                      Auto
                    </button>
                    {[...hlsQualityLevels]
                      .sort((a, b) => (b.height || b.bitrate) - (a.height || a.bitrate))
                      .map((lvl) => (
                        <button
                          key={`bar_lvl_${lvl.id}`}
                          type="button"
                          onClick={() => setActiveHlsLevelId(lvl.id)}
                          className={`px-2.5 py-1 rounded-lg border font-mono text-[11px] font-bold cursor-pointer ${
                            activeHlsLevelId === lvl.id
                              ? 'bg-cv-accent-red-deep text-white border-cv-accent-red-light/60'
                              : 'bg-cv-surface-elevated text-cv-text-muted border-cv-glass-border hover:text-white'
                          }`}
                        >
                          {lvl.label}
                        </button>
                      ))}
                  </div>
                )}
                {streamData.sources.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {streamData.sources.map((src, idx) => {
                      const active = !isOfflineMode && idx === selectedSourceIdx;
                      const hls = isHlsSource(src);
                      return (
                        <button
                          key={`${src.provider}_${src.quality}_${idx}`}
                          type="button"
                          onClick={() => {
                            setIsOfflineMode(false);
                            setSelectedSourceIdx(idx);
                            setActiveHlsLevelId(-1);
                            setReloadKey((k) => k + 1);
                          }}
                          className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer ${
                            active
                              ? 'bg-cv-accent-red-deep text-white border-cv-accent-red-light/60'
                              : 'bg-cv-surface-elevated text-cv-text-primary border-cv-glass-border hover:border-cv-glass-border-strong'
                          }`}
                        >
                          <span>{src.provider || `Server ${idx + 1}`}</span>
                          <span className="font-mono text-[10px] opacity-85">{src.quality}</span>
                          {src.audioLanguage && (
                            <span className="font-mono text-[10px] text-cv-gold/90">
                              {src.audioLanguage}
                            </span>
                          )}
                          <span
                            className={`px-1 py-0.5 rounded font-mono text-[9px] font-bold ${
                              active
                                ? 'bg-black/30 text-white'
                                : hls
                                  ? 'bg-cv-accent-red/18 text-cv-accent-red-light'
                                  : 'bg-cv-emerald/15 text-cv-emerald'
                            }`}
                          >
                            {hls ? 'HLS' : 'MP4'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Episodes card (with multi-season tabs) */}
            {detail.episodes.length > 0 && (
              <section className="p-4 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display font-bold text-sm text-white">
                    Episodes ({detail.episodes.length})
                  </h2>
                  {seasons.length > 1 && (
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {seasons.map((se) => (
                        <button
                          key={se}
                          type="button"
                          onClick={() => setSelectedSeason(se)}
                          className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold border cursor-pointer ${
                            selectedSeason === se
                              ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light'
                              : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
                          }`}
                        >
                          Season {se}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                  {seasonEpisodes.map((ep, idx) => {
                    const epNum = ep.episodeNumber || ep.number;
                    const active =
                      selectedEpisode &&
                      (selectedEpisode.seasonNumber || 1) === (ep.seasonNumber || 1) &&
                      (selectedEpisode.episodeNumber || selectedEpisode.number) === epNum;
                    return (
                      <button
                        key={`${ep.seasonNumber}_${epNum}_${ep.label}_${idx}`}
                        type="button"
                        onClick={() => {
                          setIsOfflineMode(false);
                          setSelectedEpisode(ep);
                          setReloadKey((k) => k + 1);
                        }}
                        className={`p-2.5 rounded-xl border text-left flex items-center gap-2 transition-colors cursor-pointer ${
                          active
                            ? 'bg-cv-accent-red/22 border-cv-accent-red text-white'
                            : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white hover:border-cv-glass-border-strong'
                        }`}
                      >
                        <span
                          className={`w-7 h-7 rounded-lg font-mono text-xs font-bold flex items-center justify-center shrink-0 ${
                            active
                              ? 'bg-cv-accent-red-deep text-white'
                              : 'bg-cv-surface text-cv-text-primary'
                          }`}
                        >
                          {epNum}
                        </span>
                        <span className="text-xs font-semibold truncate">
                          {ep.label || `Episode ${epNum}`}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Audio & Dubbing Switcher */}
            {(detail.dubs.length > 0 || hlsAudioTracks.length > 1) && (
              <section className="p-4 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-2.5">
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-cv-accent-red-light" />
                  <h2 className="font-display font-bold text-sm text-white">Audio &amp; Dubbing</h2>
                </div>
                {hlsAudioTracks.length > 1 && (
                  <div className="flex flex-wrap gap-2">
                    {hlsAudioTracks.map((tr) => {
                      const active = tr.id === activeHlsAudioId;
                      return (
                        <button
                          key={`below_aud_${tr.id}`}
                          type="button"
                          onClick={() => setActiveHlsAudioId(tr.id)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                            active
                              ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light'
                              : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-primary hover:border-cv-glass-border-strong'
                          }`}
                        >
                          {tr.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                {detail.dubs.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {detail.dubs.map((dub, idx) => {
                      const active = dub.path === (detail.path || path);
                      const playable = Boolean(dub.path);
                      return (
                        <button
                          key={`${dub.language}_${dub.path}_${idx}`}
                          type="button"
                          disabled={!playable && !active}
                          onClick={() => {
                            if (dub.path && !active) onOpenWatch(dub.path, detail.title);
                          }}
                          className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                            active
                              ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light cursor-default'
                              : playable
                                ? 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-primary hover:border-cv-glass-border-strong cursor-pointer'
                                : 'bg-cv-surface/50 border-cv-glass-border/50 text-cv-text-muted opacity-60 cursor-not-allowed'
                          }`}
                        >
                          {dub.label || dub.language}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Download Mirror Links */}
            {(mirrorDownloadLinks.length > 0 || isLoadingStream) && (
              <section className="p-4 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Download className="w-4 h-4 text-cv-accent-red-light" />
                    <h2 className="font-display font-bold text-sm text-white">Download Links</h2>
                  </div>
                  {detail.episodes.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenDownloadCenter(detail.path || path, detail.title, activeEpisodeIndex)
                      }
                      className="inline-flex items-center gap-0.5 text-xs font-display font-bold text-cv-accent-red-light hover:text-white transition-colors cursor-pointer"
                    >
                      <span>All Episodes</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {mirrorDownloadLinks.length > 0 ? (
                  <div className="space-y-2">
                    {mirrorDownloadLinks.map((link) => {
                      const isMlbdMirror = link.url.includes('/api/mlbd/go');
                      const mlbdToken = (() => {
                        if (!isMlbdMirror) return '';
                        try {
                          return new URL(link.url, window.location.origin).searchParams.get('t') || '';
                        } catch {
                          return '';
                        }
                      })();
                      const fallbackMp4 = isMlbdMirror
                        ? mirrorDownloadLinks.find(
                            (m) =>
                              !m.isGateway &&
                              m.url.includes('/api/mlbd-stream.mp4') &&
                              !/\.m3u8(?:$|\?)/i.test(m.url)
                          )?.url || ''
                        : link.url;
                      const useCloudDownloader = Boolean(
                        onOpenDownloadServer && (!link.isGateway || isMlbdMirror)
                      );
                      const cloudHref = useCloudDownloader
                        ? buildDownloadServerHash({
                            token: mlbdToken || undefined,
                            title: detail.title,
                            quality: link.quality,
                            sizeText: link.sizeText,
                            filename: link.filename,
                            path: detail.path || path,
                            poster: displayPoster,
                            fallbackMp4Url: fallbackMp4 || undefined,
                          })
                        : link.url;
                      const openInNewTab =
                        !useCloudDownloader &&
                        link.isGateway &&
                        !(
                          isCapacitorNativeApp() &&
                          /^http:\/\/127\.0\.0\.1:47821\//i.test(link.url)
                        );
                      return (
                      <a
                        key={link.id}
                        href={cloudHref}
                        target={openInNewTab ? '_blank' : undefined}
                        rel={openInNewTab ? 'noopener noreferrer' : undefined}
                        download={useCloudDownloader || link.isGateway ? undefined : link.filename}
                        onClick={(e) => {
                          if (useCloudDownloader && onOpenDownloadServer) {
                            e.preventDefault();
                            onOpenDownloadServer({
                              token: mlbdToken,
                              title: detail.title,
                              quality: link.quality,
                              sizeText: link.sizeText,
                              filename: link.filename,
                              path: detail.path || path,
                              poster: displayPoster,
                              fallbackMp4Url: fallbackMp4 || undefined,
                            });
                            return;
                          }
                          onShowToast(
                            link.isGateway
                              ? `Opening ${link.quality} mirror…`
                              : `Starting ${link.quality} download…`
                          );
                        }}
                        className={`group flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl border transition-colors ${
                          link.isFast
                            ? 'bg-gradient-to-r from-[#2D141C] to-[#1D1220] border-cv-accent-red/65 hover:border-cv-accent-red-light'
                            : 'bg-gradient-to-r from-[#22121B] to-[#171222] border-cv-accent-red/30 hover:border-cv-accent-red/70'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-display font-bold text-[13px] text-white truncate">
                            {link.title}
                          </p>
                          <p className="text-[11px] text-cv-accent-red-light/85 truncate mt-0.5">
                            {useCloudDownloader
                              ? [
                                  'MovieStream BD Cloud Downloader',
                                  link.sizeText,
                                  link.audioLanguage,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')
                              : link.subtitle}
                          </p>
                        </div>
                        <span className="w-8 h-8 rounded-lg bg-white/5 group-hover:bg-cv-accent-red-deep/80 border border-white/10 flex items-center justify-center text-white/90 shrink-0 transition-colors">
                          {useCloudDownloader ? (
                            <ChevronRight className="w-4 h-4" />
                          ) : link.isGateway ? (
                            <ExternalLink className="w-3.5 h-3.5" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                        </span>
                      </a>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-4 flex items-center justify-center gap-2 text-xs text-cv-text-muted">
                    <Loader2 className="w-4 h-4 text-cv-accent-red animate-spin" />
                    <span>Loading mirror links…</span>
                  </div>
                )}
              </section>
            )}

            {/* Complete Series / ZIP Pack Downloads */}
            {(packDownloadLinks.length > 0 || seasonEpisodes.length > 1 || (detail?.episodes?.length ?? 0) > 1) && (
              <section className="p-4 rounded-2xl bg-cv-surface border border-cv-emerald/30 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Archive className="w-4 h-4 text-cv-emerald" />
                    <h2 className="font-display font-bold text-sm text-white">
                      Complete Series / ZIP Pack
                    </h2>
                  </div>
                  <span className="font-mono text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-cv-emerald/15 border border-cv-emerald/35 text-cv-emerald">
                    {seasonEpisodes.length > 1 ? `${seasonEpisodes.length} Episodes` : 'All Episodes'}
                  </span>
                </div>
                <div className="space-y-2">
                  {(seasonEpisodes.length > 1 || (detail?.episodes?.length ?? 0) > 1) && (
                    <button
                      type="button"
                      disabled={isPreparingZip}
                      onClick={handleDownloadAllAsZip}
                      className="w-full text-left group flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl bg-gradient-to-r from-[#0F2C24] to-[#121D2B] border border-cv-emerald/60 hover:border-cv-emerald transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-display font-bold text-[13px] text-white truncate">
                          {isPreparingZip
                            ? 'Preparing Complete Pack (.ZIP)…'
                            : seasons.length > 1
                              ? `Download Season ${selectedSeason} Pack (.ZIP)`
                              : 'Download All Episodes Pack (.ZIP)'}
                        </p>
                        <p className="text-[11px] text-cv-emerald/90 truncate mt-0.5">
                          Bundles all {seasonEpisodes.length > 1 ? seasonEpisodes.length : detail.episodes.length} episodes into one real .ZIP archive
                        </p>
                      </div>
                      <span className="w-8 h-8 rounded-lg bg-cv-emerald/20 group-hover:bg-cv-emerald/35 border border-cv-emerald/40 flex items-center justify-center text-cv-emerald shrink-0 transition-colors">
                        {isPreparingZip ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                      </span>
                    </button>
                  )}
                  {packDownloadLinks.map((link) => {
                    const isMlbdMirror = link.url.includes('/api/mlbd/go');
                    const mlbdToken = (() => {
                      if (!isMlbdMirror) return '';
                      try {
                        return new URL(link.url, window.location.origin).searchParams.get('t') || '';
                      } catch {
                        return '';
                      }
                    })();
                    const packFileName = /\.(zip|rar|7z|mkv|mp4|webm|mov)$/i.test(link.filename)
                      ? link.filename
                      : `${detail.title} - Complete Pack - ${link.quality}.zip`;
                    const useCloudDownloader = Boolean(onOpenDownloadServer && isMlbdMirror);
                    const cloudHref = useCloudDownloader
                      ? buildDownloadServerHash({
                          token: mlbdToken || undefined,
                          title: `${detail.title} (Complete Pack)`,
                          quality: link.quality,
                          sizeText: link.sizeText,
                          filename: packFileName,
                          path: detail.path || path,
                          poster: displayPoster,
                        })
                      : link.url;
                    return (
                      <a
                        key={`pack_${link.id}`}
                        href={cloudHref}
                        onClick={(e) => {
                          if (useCloudDownloader && onOpenDownloadServer) {
                            e.preventDefault();
                            onOpenDownloadServer({
                              token: mlbdToken,
                              title: `${detail.title} (Complete Pack)`,
                              quality: link.quality,
                              sizeText: link.sizeText,
                              filename: packFileName,
                              path: detail.path || path,
                              poster: displayPoster,
                            });
                            return;
                          }
                          onShowToast(`Starting ${link.quality} ZIP pack download…`);
                        }}
                        className="group flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl bg-gradient-to-r from-[#0F2420] to-[#121826] border border-cv-emerald/40 hover:border-cv-emerald transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-display font-bold text-[13px] text-white truncate">
                            {link.quality} · FULL PACK / ZIP
                          </p>
                          <p className="text-[11px] text-cv-emerald/85 truncate mt-0.5">
                            {[
                              'MovieStream BD Cloud Downloader',
                              link.sizeText,
                              link.audioLanguage,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        </div>
                        <span className="w-8 h-8 rounded-lg bg-cv-emerald/15 group-hover:bg-cv-emerald/30 border border-cv-emerald/30 flex items-center justify-center text-cv-emerald shrink-0 transition-colors">
                          <ChevronRight className="w-4 h-4" />
                        </span>
                      </a>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Cast & Crew strip */}
            {detail.staff.length > 0 && (
              <section className="space-y-3">
                <SectionHeaderRow title="Cast & Crew" className="px-0" />
                <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1">
                  {detail.staff.map((member, idx) => (
                    <StaffCard key={`${member.staffId}_${member.name}_${idx}`} member={member} />
                  ))}
                </div>
              </section>
            )}

            {/* Related Titles */}
            {related.length > 0 && (
              <section className="space-y-3 -mx-4 md:-mx-6">
                <SectionHeaderRow title="More Like This" />
                <HorizontalScrollRow className="gap-3">
                  {related.slice(0, 14).map((item, idx) => (
                    <MoviePosterCard
                      key={`rel_${item.path}_${item.id}_${idx}`}
                      item={item}
                      onClick={() => onOpenWatch(item.path, item.title)}
                      className="w-[126px] sm:w-[144px] shrink-0"
                    />
                  ))}
                </HorizontalScrollRow>
              </section>
            )}

            {/* Viewer Reviews */}
            {comments.length > 0 && (
              <section className="p-4 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-3">
                <h2 className="font-display font-bold text-sm text-white">
                  Viewer Reviews ({comments.length})
                </h2>
                <div className="space-y-2.5">
                  {comments.slice(0, 8).map((c, idx) => (
                    <div
                      key={`${c.userName}_${idx}`}
                      className="p-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border/70 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white">{c.userName}</span>
                        {c.createdAt && (
                          <span className="font-mono text-[10px] text-cv-text-muted">
                            {c.createdAt}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-white/80 leading-relaxed">{c.content}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

function StaffCard({ member }: { member: TitleDetail['staff'][number] }) {
  const [failed, setFailed] = useState(!member.avatar);
  return (
    <div className="w-[104px] shrink-0 p-2 rounded-xl bg-cv-surface border border-cv-glass-border text-center space-y-1.5">
      <div className="w-14 h-14 mx-auto rounded-full overflow-hidden bg-cv-surface-elevated border border-white/15 flex items-center justify-center">
        {!failed && member.avatar ? (
          <img
            src={member.avatar}
            alt={member.name}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <User className="w-6 h-6 text-cv-text-muted" />
        )}
      </div>
      <p className="text-xs font-semibold text-white truncate">{member.name}</p>
      {member.role && <p className="text-[10px] text-cv-text-muted truncate">{member.role}</p>}
    </div>
  );
}

interface WebsiteVideoPlayerBoxProps {
  title: string;
  subtitle?: string;
  src: string;
  isHls: boolean;
  poster: string;
  isLoading: boolean;
  preferLowQuality?: boolean;
  sources: StreamSource[];
  selectedSourceIdx: number;
  subtitles: StreamData['subtitles'];
  dubs: DubOption[];
  currentPath: string;
  currentLanguage?: string;
  hlsQualityLevels: HlsQualityLevelOption[];
  activeHlsLevelId: number;
  hlsAudioTracks: HlsAudioTrackOption[];
  activeHlsAudioId: number;
  startSeconds: number;
  reloadKey: number;
  externalUrl: string;
  onBack: () => void;
  onSelectSource: (idx: number) => void;
  onSelectDub: (dubPath: string) => void;
  onQualityLevelsChange: (levels: HlsQualityLevelOption[], activeId: number) => void;
  onSelectQualityLevel: (levelId: number) => void;
  onAudioTracksChange: (tracks: HlsAudioTrackOption[], activeId: number) => void;
  onSelectAudioTrack: (trackId: number) => void;
  onRetry: () => void;
  onProgressSave: (positionMs: number, durationMs: number) => void;
  ambientMode: boolean;
  paletteColors?: string[];
  onToggleAmbientMode: () => void;
  subtitleSettings: SubtitleStylePreferences;
  onUpdateSubtitleSettings: (patch: Partial<SubtitleStylePreferences>) => void;
  onResetSubtitleSettings: () => void;
  onShowToast: (msg: string) => void;
}

function WebsiteVideoPlayerBox({
  title,
  subtitle,
  src,
  isHls,
  poster,
  isLoading,
  preferLowQuality = false,
  sources,
  selectedSourceIdx,
  subtitles,
  dubs,
  currentPath,
  currentLanguage = '',
  hlsQualityLevels,
  activeHlsLevelId,
  hlsAudioTracks,
  activeHlsAudioId,
  startSeconds,
  reloadKey,
  externalUrl,
  onBack,
  onSelectSource,
  onSelectDub,
  onQualityLevelsChange,
  onSelectQualityLevel,
  onAudioTracksChange,
  onSelectAudioTrack,
  onRetry,
  onProgressSave,
  ambientMode,
  paletteColors,
  onToggleAmbientMode,
  subtitleSettings,
  onUpdateSubtitleSettings,
  onResetSubtitleSettings,
  onShowToast,
}: WebsiteVideoPlayerBoxProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const ambientCanvasRef = useRef<HTMLCanvasElement>(null);
  const subFileInputRef = useRef<HTMLInputElement>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdActiveRef = useRef(false);
  const suppressClickRef = useRef(false);
  const latestCurrentSecRef = useRef(0);
  const latestDurationSecRef = useRef(0);
  const lastUiSecRef = useRef(0);
  const lastUiDurRef = useRef(0);
  const lastUiBufRef = useRef(0);
  const latestProgressSaveRef = useRef(onProgressSave);
  latestProgressSaveRef.current = onProgressSave;

  const clearWaitingTimer = useCallback(() => {
    if (waitingTimerRef.current) {
      clearTimeout(waitingTimerRef.current);
      waitingTimerRef.current = null;
    }
  }, []);

  const [showHud, setShowHud] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isCssFullscreen, setIsCssFullscreen] = useState(false);
  const [videoFit, setVideoFit] = useState<'contain' | 'cover'>('contain');
  const [speed, setSpeed] = useState<number>(1);
  const [isHold2x, setIsHold2x] = useState(false);
  const [activeSubIdx, setActiveSubIdx] = useState<number>(-1);
  const [hlsSubTracks, setHlsSubTracks] = useState<HlsSubtitleTrackOption[]>([]);
  const [activeHlsSubId, setActiveHlsSubId] = useState<number>(-1);
  const [hlsExtractedCues, setHlsExtractedCues] = useState<SubtitleCue[]>([]);
  const [customSubtitles, setCustomSubtitles] = useState<
    Array<{ id: string; label: string; cues: SubtitleCue[] }>
  >([]);
  const [activeCustomSubId, setActiveCustomSubId] = useState<string | null>(null);
  const [subtitleOffsetSec, setSubtitleOffsetSec] = useState<number>(0);
  const [currentSec, setCurrentSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<'quality' | 'audio' | 'sound' | 'speed' | 'subs' | null>(null);
  const [soundBoostPct, setSoundBoostPct] = useState<number>(100);
  const [dolbyMode, setDolbyMode] = useState<boolean>(false);
  const audioCtxRef = useRef<{
    ctx: AudioContext;
    source: MediaElementAudioSourceNode;
    lowShelf: BiquadFilterNode;
    midPeak: BiquadFilterNode;
    highShelf: BiquadFilterNode;
    compressor: DynamicsCompressorNode;
    gain: GainNode;
    video: HTMLVideoElement;
  } | null>(null);
  const [banglaSubEnabled, setBanglaSubEnabled] = useState<boolean>(false);
  const [banglaSubBusy, setBanglaSubBusy] = useState<boolean>(false);
  const [bnCueVersion, setBnCueVersion] = useState<number>(0);
  const bnCacheRef = useRef<Map<string, string>>(new Map());
  const bnInflightRef = useRef<Set<string>>(new Set());
  const [seekBadge, setSeekBadge] = useState<'-10s' | '+10s' | null>(null);
  const [resolvedSubtitles, setResolvedSubtitles] = useState<
    Array<{ url: string; label: string; language: string; cues: SubtitleCue[] }>
  >([]);
  const [hasAmbientFrame, setHasAmbientFrame] = useState(false);

  const autoTriedRef = useRef<Set<number>>(new Set());
  const streamRefreshAttemptedRef = useRef(false);
  const hasFirstFrameRef = useRef(false);
  const userPausedRef = useRef(false);
  const isFullscreen = isNativeFullscreen || isCssFullscreen;

  useBackHandler(openMenu !== null, () => setOpenMenu(null));
  useBackHandler(isCssFullscreen, () => setIsCssFullscreen(false));

  useEffect(() => {
    return () => {
      clearWaitingTimer();
    };
  }, [clearWaitingTimer]);

  useEffect(() => {
    autoTriedRef.current = new Set();
  }, [title, subtitle, sources]);

  useEffect(() => {
    streamRefreshAttemptedRef.current = false;
  }, [title, subtitle]);

  useEffect(() => {
    clearWaitingTimer();
    hasFirstFrameRef.current = false;
    userPausedRef.current = false;
    setErrorMsg(null);
    setIsBuffering(Boolean(src));
    lastUiSecRef.current = 0;
    lastUiDurRef.current = 0;
    lastUiBufRef.current = 0;
    setCurrentSec(0);
    setDurationSec(0);
    setBufferedPct(0);
    onAudioTracksChange([], -1);
    onQualityLevelsChange([], -1);
    setHlsSubTracks([]);
    setActiveHlsSubId(-1);
    setHasAmbientFrame(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, reloadKey]);

  // Keep DOM muted state synced imperatively (React's muted prop only reads initial mount on some browsers)
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = isMuted;
    }
  }, [isMuted, src, reloadKey]);

  // Lock body scroll & handle global exit-css-fullscreen event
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

  // Fetch & parse external VTT subtitles on-demand when a track is selected so startup video buffering gets full bandwidth
  const subCacheRef = useRef<
    Map<string, { url: string; label: string; language: string; cues: SubtitleCue[] }>
  >(new Map());

  useEffect(() => {
    const cache = subCacheRef.current;
    return () => {
      cache.forEach((entry) => {
        if (entry.url.startsWith('blob:')) URL.revokeObjectURL(entry.url);
      });
      cache.clear();
    };
  }, []);

  useEffect(() => {
    setResolvedSubtitles([]);
    setActiveSubIdx((prev) => (subtitles && prev >= 0 && prev < subtitles.length ? prev : -1));
  }, [subtitles]);

  useEffect(() => {
    if (!subtitles || subtitles.length === 0) {
      return;
    }
    if (activeSubIdx < 0 || activeSubIdx >= subtitles.length) {
      return;
    }
    const targetSub = subtitles[activeSubIdx];
    const cacheKey = `${targetSub.url}::${activeSubIdx}`;
    const cached = subCacheRef.current.get(cacheKey);
    if (cached) {
      setResolvedSubtitles((prev) => {
        const next = [...prev];
        next[activeSubIdx] = cached;
        return next;
      });
      return;
    }

    let active = true;
    void (async () => {
      const capHttp = getNativeCapacitorHttp();
      const fallbackUrl = sanitizeMediaUrl(targetSub.url);
      const edgeTarget = unwrapEdgeDeliveryUrl(targetSub.url);
      const fetchUrl = edgeTarget || resolveApiUrl(targetSub.url);
      let entry: { url: string; label: string; language: string; cues: SubtitleCue[] } = {
        url: fallbackUrl,
        label: targetSub.label || `Track ${activeSubIdx + 1}`,
        language: targetSub.language || 'en',
        cues: [],
      };
      try {
        let vttText = '';
        let isLocalProxySub = false;
        try {
          const parsed = new URL(fetchUrl, window.location.origin);
          isLocalProxySub = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
        } catch {
          isLocalProxySub = false;
        }
        if (capHttp && fetchUrl && !isLocalProxySub) {
          const headers: Record<string, string> = { Accept: 'text/vtt, */*' };
          try {
            const subHost = new URL(fetchUrl).hostname.toLowerCase();
            if (subHost.endsWith('moviestreambd.fun')) {
              headers.Referer = 'https://moviestreambd.fun/';
            } else if (/hakunaymatata\.com|aoneroom\.com|movie-box\.co|moviebox/i.test(subHost)) {
              headers.Referer = 'https://movie-box.co/';
            }
          } catch {
            // ignore
          }
          const res = await capHttp.request({
            method: 'GET',
            url: fetchUrl,
            headers,
            responseType: 'text',
            connectTimeout: 10_000,
            readTimeout: 10_000,
          });
          if (res.status >= 200 && res.status < 300 && typeof res.data === 'string') {
            vttText = res.data;
          }
        } else if (fetchUrl) {
          const resp = await fetch(fetchUrl);
          if (resp.ok) {
            vttText = await resp.text();
          }
        }

        if (vttText.trim()) {
          const cleaned = vttText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
          const normalized = /^\s*WEBVTT/i.test(cleaned)
            ? cleaned
            : `WEBVTT\n\n${cleaned.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2 --> $3.$4')}`;
          const parsedCues = parseSubtitleText(normalized);
          const blobUrl = URL.createObjectURL(new Blob([normalized], { type: 'text/vtt' }));
          entry = {
            url: blobUrl,
            label: targetSub.label || `Track ${activeSubIdx + 1}`,
            language: targetSub.language || 'en',
            cues: parsedCues,
          };
        }
      } catch {
        // Fall back to sanitized URL if blob resolution fails
      }

      if (!active) {
        if (entry.url.startsWith('blob:')) URL.revokeObjectURL(entry.url);
        return;
      }
      subCacheRef.current.set(cacheKey, entry);
      setResolvedSubtitles((prev) => {
        const next = [...prev];
        next[activeSubIdx] = entry;
        return next;
      });
    })();

    return () => {
      active = false;
    };
  }, [subtitles, activeSubIdx]);

  const handleSourceFailure = useCallback(
    (fallbackMsg: string) => {
      if (!src) return;
      autoTriedRef.current.add(selectedSourceIdx);
      if (sources.length > 1) {
        const nextIdx = sources.findIndex((_, i) => !autoTriedRef.current.has(i));
        if (nextIdx >= 0) {
          onSelectSource(nextIdx);
          return;
        }
      }
      if (!streamRefreshAttemptedRef.current) {
        streamRefreshAttemptedRef.current = true;
        autoTriedRef.current = new Set();
        onRetry();
        return;
      }
      setIsBuffering(false);
      setErrorMsg(fallbackMsg);
    },
    [src, selectedSourceIdx, sources, onSelectSource, onRetry]
  );

  // Progress-aware watchdog: allow large MP4 moov headers to finish downloading while catching stalled servers
  useEffect(() => {
    if (!src || errorMsg) return;
    const v = videoRef.current;
    const startedAt = Date.now();
    let lastProgressAt = startedAt;
    let lastBufferedEnd = 0;

    const markProgress = () => {
      lastProgressAt = Date.now();
      if (v && v.buffered.length > 0) {
        try {
          lastBufferedEnd = Math.max(lastBufferedEnd, v.buffered.end(v.buffered.length - 1));
        } catch {
          // ignore
        }
      }
    };

    v?.addEventListener('progress', markProgress);
    v?.addEventListener('loadedmetadata', markProgress);

    const interval = setInterval(() => {
      if (hasFirstFrameRef.current || userPausedRef.current) return;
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
      const hasAnyHeaderOrData = vid.readyState >= 1 || lastBufferedEnd > 0;
      const shouldFail = hasAnyHeaderOrData
        ? stalledFor >= 15_000 || totalElapsed >= 28_000
        : stalledFor >= 15_000;

      if (!shouldFail) return;

      const hasBackup = sources.some(
        (_, i) => i !== selectedSourceIdx && !autoTriedRef.current.has(i)
      );
      if (hasBackup) {
        handleSourceFailure('Server timed out; switching to backup server.');
      } else if (!isHls) {
        handleSourceFailure('Stream server failed to respond. Tap Retry or check Download Links.');
      }
    }, 2_000);

    return () => {
      clearInterval(interval);
      v?.removeEventListener('progress', markProgress);
      v?.removeEventListener('loadedmetadata', markProgress);
    };
  }, [src, reloadKey, errorMsg, isHls, sources, selectedSourceIdx, handleSourceFailure]);

  // Mid-playback stall watchdog: if active buffering freezes >8.5s without frame advance, auto-switch backup
  useEffect(() => {
    if (!src || !isBuffering || errorMsg) return;
    const vSnapshotTime = videoRef.current?.currentTime ?? 0;
    const timer = setTimeout(() => {
      if (userPausedRef.current) return;
      const v = videoRef.current;
      if (!v || v.paused || !isBuffering) return;
      if (Math.abs((v.currentTime || 0) - vSnapshotTime) > 0.4) return;
      const hasBackup = sources.some(
        (_, i) => i !== selectedSourceIdx && !autoTriedRef.current.has(i)
      );
      if (hasBackup) {
        handleSourceFailure('Playback stalled; switching to faster backup server.');
      }
    }, 8_500);
    return () => clearTimeout(timer);
  }, [src, isBuffering, errorMsg, sources, selectedSourceIdx, handleSourceFailure]);

  const handleAudioTracks = useCallback(
    (tracks: HlsAudioTrackOption[], activeId: number) => {
      onAudioTracksChange(tracks, activeId);
    },
    [onAudioTracksChange]
  );

  const handleSubtitleTracks = useCallback((tracks: HlsSubtitleTrackOption[], activeId: number) => {
    setHlsSubTracks(tracks);
    setActiveHlsSubId(activeId);
  }, []);

  const handleQualityLevels = useCallback(
    (levels: HlsQualityLevelOption[], activeId: number) => {
      onQualityLevelsChange(levels, activeId);
    },
    [onQualityLevelsChange]
  );

  const attemptAutoplayWithMutedFallback = useCallback(() => {
    const v = videoRef.current;
    if (!v || !src || userPausedRef.current || !v.paused) return;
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
  }, [src]);

  useHlsPlayer({
    videoRef,
    src,
    isHls,
    startSeconds,
    autoPlay: true,
    reloadKey,
    audioTrackId: activeHlsAudioId,
    subtitleTrackId: activeHlsSubId,
    hideNativeSubtitles: true,
    qualityLevelId: activeHlsLevelId,
    preferLowQuality,
    onAudioTracks: handleAudioTracks,
    onSubtitleTracks: handleSubtitleTracks,
    onQualityLevels: handleQualityLevels,
    onError: (msg) => handleSourceFailure(msg || 'Stream failed to load.'),
    onAutoplayBlocked: attemptAutoplayWithMutedFallback,
  });

  const scheduleHideHud = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    setShowHud(true);
    hideTimerRef.current = setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused && !openMenu) {
        setShowHud(false);
      }
    }, 3500);
  }, [openMenu]);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    };
  }, []);

  // Periodic watch progress auto-save (every 4s + tab hide + pagehide + unmount)
  useEffect(() => {
    const saveSnapshot = () => {
      const sec = latestCurrentSecRef.current;
      const dur = latestDurationSecRef.current;
      if (sec >= 1.5) {
        latestProgressSaveRef.current(
          Math.round(sec * 1000),
          Math.round((Number.isFinite(dur) ? dur : 0) * 1000)
        );
      }
    };
    const id = setInterval(() => {
      const v = videoRef.current;
      if (v && !v.paused && v.currentTime >= 1.5 && Number.isFinite(v.duration)) {
        latestCurrentSecRef.current = v.currentTime;
        latestDurationSecRef.current = v.duration;
        onProgressSave(Math.round(v.currentTime * 1000), Math.round(v.duration * 1000));
      }
    }, 4000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') saveSnapshot();
    };
    window.addEventListener('pagehide', saveSnapshot);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(id);
      window.removeEventListener('pagehide', saveSnapshot);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      saveSnapshot();
    };
  }, [onProgressSave]);

  // Apply playback rate (respects hold-for-2x gesture)
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = isHold2x ? 2 : speed;
    }
  }, [speed, isHold2x, src]);

  // Keep native browser captions hidden and extract HLS subtitle cues for custom styled overlay
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;

    const syncHlsCues = () => {
      const tracks = v.textTracks;
      for (let i = 0; i < tracks.length; i++) {
        // Keep hidden so native browser box stays off while cues remain readable
        if (tracks[i].mode !== 'hidden') {
          tracks[i].mode = 'hidden';
        }
      }
      if (activeHlsSubId < 0) {
        setHlsExtractedCues([]);
        return;
      }
      const targetMeta = hlsSubTracks[activeHlsSubId];
      let matchedTrack: TextTrack | null = null;
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (
          targetMeta &&
          ((t.label && t.label === targetMeta.name) ||
            (t.language && targetMeta.lang && t.language === targetMeta.lang))
        ) {
          matchedTrack = t;
          break;
        }
      }
      if (!matchedTrack) {
        for (let i = 0; i < tracks.length; i++) {
          if (tracks[i].cues && tracks[i].cues!.length > 0) {
            matchedTrack = tracks[i];
            break;
          }
        }
      }
      if (!matchedTrack?.cues) {
        setHlsExtractedCues([]);
        return;
      }
      const extracted: SubtitleCue[] = [];
      for (let i = 0; i < matchedTrack.cues.length; i++) {
        const cue = matchedTrack.cues[i] as VTTCue;
        const raw = typeof cue.text === 'string' ? cue.text : '';
        const clean = raw
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<[^>]+>/g, '')
          .trim();
        if (clean) {
          extracted.push({
            startSec: Number(cue.startTime) || 0,
            endSec: Number(cue.endTime) || 0,
            text: clean,
          });
        }
      }
      setHlsExtractedCues(extracted);
    };

    syncHlsCues();
    const tracks = v.textTracks;
    const onTrackChange = () => syncHlsCues();
    tracks.addEventListener?.('addtrack', onTrackChange);
    for (let i = 0; i < tracks.length; i++) {
      tracks[i].addEventListener?.('cuechange', onTrackChange);
    }
    const pollId = activeHlsSubId >= 0 ? setInterval(syncHlsCues, 1500) : null;
    return () => {
      if (pollId) clearInterval(pollId);
      tracks.removeEventListener?.('addtrack', onTrackChange);
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].removeEventListener?.('cuechange', onTrackChange);
      }
    };
  }, [activeHlsSubId, hlsSubTracks, activeSubIdx, resolvedSubtitles, src, reloadKey]);

  const handleUploadExtraSubtitle = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const rawText = await file.text();
        const cues = parseSubtitleText(rawText);
        if (cues.length === 0) {
          onShowToast('No readable cues found in subtitle file (.srt / .vtt)');
          return;
        }
        const id = `extra_${Date.now()}`;
        const label = file.name.replace(/\.(srt|vtt|txt)$/i, '') || 'Extra Subtitle';
        setCustomSubtitles((prev) => [...prev, { id, label, cues }]);
        setActiveCustomSubId(id);
        setActiveSubIdx(-1);
        setActiveHlsSubId(-1);
        onShowToast(`Loaded "${label}" (${cues.length} lines)`);
      } catch {
        onShowToast('Failed to read subtitle file');
      }
    },
    [onShowToast]
  );

  const activeSourceCues = useMemo(() => {
    if (activeCustomSubId) {
      return customSubtitles.find((s) => s.id === activeCustomSubId)?.cues || [];
    }
    if (activeSubIdx >= 0) {
      return resolvedSubtitles[activeSubIdx]?.cues || [];
    }
    if (activeHlsSubId >= 0) {
      return hlsExtractedCues;
    }
    return [] as SubtitleCue[];
  }, [
    activeCustomSubId,
    customSubtitles,
    activeSubIdx,
    resolvedSubtitles,
    activeHlsSubId,
    hlsExtractedCues,
  ]);

  const activeRawSubtitleCues = useMemo(() => {
    if (activeSourceCues.length === 0) return [];
    return findActiveSubtitleCues(activeSourceCues, currentSec, subtitleOffsetSec);
  }, [activeSourceCues, currentSec, subtitleOffsetSec]);

  // Apply Web Audio 200% boost + Dolby Cinema EQ only when enabled (leaves default playback untouched)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (soundBoostPct <= 100 && !dolbyMode) {
      if (audioCtxRef.current && audioCtxRef.current.video === video) {
        audioCtxRef.current.gain.gain.value = 1;
        audioCtxRef.current.lowShelf.gain.value = 0;
        audioCtxRef.current.midPeak.gain.value = 0;
        audioCtxRef.current.highShelf.gain.value = 0;
      }
      return;
    }
    const srcNow = video.currentSrc || video.src || '';
    const isSameOrBlob =
      !srcNow ||
      srcNow.startsWith('blob:') ||
      srcNow.startsWith('/') ||
      (typeof window !== 'undefined' && srcNow.startsWith(window.location.origin));
    if (!isSameOrBlob && video.crossOrigin !== 'anonymous') {
      onShowToast('Audio boost unavailable for this external stream');
      setSoundBoostPct(100);
      setDolbyMode(false);
      return;
    }
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) {
        onShowToast('Audio boost not supported in this browser');
        setSoundBoostPct(100);
        setDolbyMode(false);
        return;
      }
      if (!audioCtxRef.current || audioCtxRef.current.video !== video) {
        const ctx = new AudioCtor();
        const source = ctx.createMediaElementSource(video);
        const lowShelf = ctx.createBiquadFilter();
        lowShelf.type = 'lowshelf';
        lowShelf.frequency.value = 110;
        const midPeak = ctx.createBiquadFilter();
        midPeak.type = 'peaking';
        midPeak.frequency.value = 2600;
        midPeak.Q.value = 1.0;
        const highShelf = ctx.createBiquadFilter();
        highShelf.type = 'highshelf';
        highShelf.frequency.value = 6500;
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -12;
        compressor.knee.value = 18;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.005;
        compressor.release.value = 0.12;
        const gain = ctx.createGain();
        source
          .connect(lowShelf)
          .connect(midPeak)
          .connect(highShelf)
          .connect(compressor)
          .connect(gain)
          .connect(ctx.destination);
        audioCtxRef.current = { ctx, source, lowShelf, midPeak, highShelf, compressor, gain, video };
      }
      const node = audioCtxRef.current;
      if (node.ctx.state === 'suspended') {
        void node.ctx.resume().catch(() => {});
      }
      node.gain.gain.value = Math.max(1, Math.min(2, soundBoostPct / 100));
      node.lowShelf.gain.value = dolbyMode ? 4.5 : 0;
      node.midPeak.gain.value = dolbyMode ? 2.5 : 0;
      node.highShelf.gain.value = dolbyMode ? 3.5 : 0;
    } catch {
      onShowToast('Audio boost unavailable for this stream');
      setSoundBoostPct(100);
      setDolbyMode(false);
    }
  }, [soundBoostPct, dolbyMode, onShowToast]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        try {
          void audioCtxRef.current.ctx.close();
        } catch {
          // ignore
        }
        audioCtxRef.current = null;
      }
    };
  }, []);

  // Translate active + upcoming subtitle cues to Bangla when 1-tap Bangla CC is active
  useEffect(() => {
    if (!banglaSubEnabled || activeSourceCues.length === 0) return;
    const adjusted = currentSec - subtitleOffsetSec;
    const upcoming = activeSourceCues
      .filter((c) => c.endSec >= adjusted - 0.5 && c.startSec <= adjusted + 25)
      .slice(0, 12)
      .map((c) => c.text.trim())
      .filter((t) => Boolean(t) && !/[\u0980-\u09FF]/.test(t));
    const missing = [...new Set(upcoming)].filter(
      (t) => !bnCacheRef.current.has(t) && !bnInflightRef.current.has(t)
    );
    if (missing.length === 0) return;

    let cancelled = false;
    missing.forEach((t) => bnInflightRef.current.add(t));
    setBanglaSubBusy(true);
    void fetch('/api/subtitle/translate-bn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts: missing }),
    })
      .then(async (r) => {
        if (!r.ok) return;
        const data = (await r.json()) as { ok?: boolean; translations?: string[] };
        if (!cancelled && data.ok && Array.isArray(data.translations)) {
          missing.forEach((orig, idx) => {
            const tr = String(data.translations?.[idx] || '').trim();
            if (tr) bnCacheRef.current.set(orig, tr);
          });
          setBnCueVersion((v) => v + 1);
        }
      })
      .catch(() => {})
      .finally(() => {
        missing.forEach((t) => bnInflightRef.current.delete(t));
        if (!cancelled) setBanglaSubBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [banglaSubEnabled, activeSourceCues, currentSec, subtitleOffsetSec]);

  const activeSubtitleCues = useMemo(() => {
    void bnCueVersion;
    if (!banglaSubEnabled) return activeRawSubtitleCues;
    return activeRawSubtitleCues.map((line) => {
      const clean = line.trim();
      return bnCacheRef.current.get(clean) || line;
    });
  }, [banglaSubEnabled, activeRawSubtitleCues, bnCueVersion]);

  const handleToggleBanglaSubtitle = useCallback(() => {
    if (banglaSubEnabled) {
      setBanglaSubEnabled(false);
      onShowToast('বাংলা সাবটাইটেল বন্ধ করা হয়েছে');
      return;
    }
    const hasActiveTrack =
      activeCustomSubId !== null || activeSubIdx >= 0 || activeHlsSubId >= 0;
    if (!hasActiveTrack) {
      if (customSubtitles.length > 0) {
        setActiveCustomSubId(customSubtitles[0].id);
      } else if (subtitles.length > 0) {
        const engIdx = subtitles.findIndex((s) =>
          /english|^en\b/i.test(`${s.label || ''} ${s.language || ''}`)
        );
        setActiveSubIdx(engIdx >= 0 ? engIdx : 0);
      } else if (hlsSubTracks.length > 0) {
        const engTrack = hlsSubTracks.find((s) =>
          /english|^en\b/i.test(`${s.name || ''} ${s.lang || ''}`)
        );
        setActiveHlsSubId(engTrack ? engTrack.id : hlsSubTracks[0].id);
      } else {
        onShowToast('No subtitle track found — load a .srt/.vtt file to auto-translate to Bangla');
        return;
      }
    }
    setBanglaSubEnabled(true);
    onShowToast('১-ট্যাপ বাংলা সাবটাইটেল চালু হয়েছে');
  }, [
    banglaSubEnabled,
    activeCustomSubId,
    activeSubIdx,
    activeHlsSubId,
    customSubtitles,
    subtitles,
    hlsSubTracks,
    onShowToast,
  ]);

  const startHold2xTimer = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || errorMsg || openMenu) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, input, label, a, [data-no-hold-2x="1"]')) return;
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      holdTimerRef.current = setTimeout(() => {
        holdTimerRef.current = null;
        const v = videoRef.current;
        if (!v || v.paused) return;
        holdActiveRef.current = true;
        suppressClickRef.current = true;
        setIsHold2x(true);
        v.playbackRate = 2;
      }, 260);
    },
    [errorMsg, openMenu]
  );

  const stopHold2x = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (holdActiveRef.current) {
      holdActiveRef.current = false;
      setIsHold2x(false);
      if (videoRef.current) {
        videoRef.current.playbackRate = speed;
      }
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 80);
    }
  }, [speed]);

  // Fullscreen listener (supports standard, webkit, and native video element fullscreen)
  useEffect(() => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    const onFs = () => {
      const v = videoRef.current as (HTMLVideoElement & { webkitDisplayingFullscreen?: boolean }) | null;
      const activeNative = Boolean(
        doc.fullscreenElement || doc.webkitFullscreenElement || v?.webkitDisplayingFullscreen
      );
      setIsNativeFullscreen(activeNative);
      if (!activeNative) {
        try {
          (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
        } catch {
          // ignore orientation unlock failures
        }
      }
    };
    const v = videoRef.current;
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

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      userPausedRef.current = false;
      v.play().catch(() => {
        if (!v.muted) {
          v.muted = true;
          setIsMuted(true);
          v.play().catch(() => {});
        }
      });
    } else {
      userPausedRef.current = true;
      v.pause();
    }
    scheduleHideHud();
  }, [scheduleHideHud]);

  const seekBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      const max = Number.isFinite(v.duration) ? v.duration : v.currentTime + delta;
      v.currentTime = Math.max(0, Math.min(max, v.currentTime + delta));
      setSeekBadge(delta < 0 ? '-10s' : '+10s');
      setTimeout(() => setSeekBadge(null), 650);
      scheduleHideHud();
    },
    [scheduleHideHud]
  );

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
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
      // ignore unsupported orientation lock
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

  const togglePiP = useCallback(() => {
    const v = videoRef.current as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<void> }) | null;
    if (!v) return;
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture?.().catch(() => {});
    } else if (v.requestPictureInPicture) {
      v.requestPictureInPicture().catch(() => {});
    }
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekBy(-10);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekBy(10);
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key.toLowerCase() === 'a') {
        e.preventDefault();
        onToggleAmbientMode();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, seekBy, toggleFullscreen, onToggleAmbientMode]);

  // Ambient Mode live frame sampler (draws low-res video frame onto blurred ambient canvas)
  useEffect(() => {
    const isLinuxClient =
      typeof document !== 'undefined' &&
      document.documentElement.classList.contains('msbd-linux');
    if (!ambientMode || isFullscreen || isLinuxClient || isBuffering) return;
    let active = true;
    const drawFrame = () => {
      if (!active) return;
      const v = videoRef.current;
      const canvas = ambientCanvasRef.current;
      if (!v || !canvas || v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) {
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      try {
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        setHasAmbientFrame((prev) => (prev ? prev : true));
      } catch {
        setHasAmbientFrame(false);
      }
    };
    drawFrame();
    const interval = isPlaying ? setInterval(drawFrame, 350) : null;
    return () => {
      active = false;
      if (interval) clearInterval(interval);
    };
  }, [ambientMode, isFullscreen, isPlaying, isBuffering, src, reloadKey]);

  const progressPct = durationSec > 0 ? Math.min(100, (currentSec / durationSec) * 100) : 0;
  const ambientPrimary = paletteColors?.[0] || '#ef4444';
  const ambientSecondary = paletteColors?.[1] || '#1e1b4b';

  return (
    <div className="relative w-full">
      {/* YouTube-style Ambient Mode Glow Layer */}
      {ambientMode && !isFullscreen && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -inset-x-6 sm:-inset-x-16 -top-6 -bottom-16 z-0 overflow-visible"
          style={{
            WebkitMaskImage:
              'radial-gradient(ellipse 84% 76% at 50% 45%, black 42%, transparent 100%)',
            maskImage:
              'radial-gradient(ellipse 84% 76% at 50% 45%, black 42%, transparent 100%)',
          }}
        >
          {/* Palette color base aura */}
          <div
            className="absolute inset-4 rounded-full opacity-30 blur-[48px] transition-colors duration-700"
            style={{
              background: `radial-gradient(circle at 30% 40%, ${ambientPrimary}, transparent 65%), radial-gradient(circle at 75% 55%, ${ambientSecondary}, transparent 65%)`,
            }}
          />
          {/* Poster fallback ambient blur (hidden once live video frame canvas takes over) */}
          {poster && !hasAmbientFrame && (
            <img
              key={poster}
              src={poster}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
              className="cv-ambient-heavy absolute inset-2 w-full h-full object-cover blur-[44px] saturate-150 scale-110 opacity-50 transition-opacity duration-500"
            />
          )}
          {/* Real-time sampled video frame canvas */}
          <canvas
            ref={ambientCanvasRef}
            width={24}
            height={14}
            className={`cv-ambient-heavy absolute inset-2 w-full h-full object-cover blur-[44px] saturate-[1.85] contrast-110 scale-110 transition-opacity duration-500 ${
              hasAmbientFrame ? 'opacity-75' : 'opacity-0'
            }`}
          />
        </div>
      )}

    <div
      ref={containerRef}
      data-cv-css-fullscreen={isCssFullscreen ? '1' : undefined}
      onMouseMove={scheduleHideHud}
      onPointerDown={startHold2xTimer}
      onPointerUp={stopHold2x}
      onPointerCancel={stopHold2x}
      onPointerLeave={stopHold2x}
      onClick={() => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        if (openMenu) {
          setOpenMenu(null);
        } else if (showHud && isPlaying) {
          if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
          setShowHud(false);
        } else {
          scheduleHideHud();
        }
      }}
      className={
        isCssFullscreen
          ? 'fixed inset-0 z-[9999] w-[100dvw] h-[100dvh] bg-black overflow-hidden select-none flex items-center justify-center'
          : isNativeFullscreen
            ? 'relative z-10 w-full h-full bg-black overflow-hidden select-none flex items-center justify-center'
            : `relative z-10 w-full aspect-video bg-black overflow-hidden select-none ${
                ambientMode
                  ? 'md:rounded-2xl ring-1 ring-white/12 shadow-2xl shadow-black/80'
                  : ''
              }`
      }
    >
      <input
        ref={subFileInputRef}
        type="file"
        accept=".srt,.vtt,.txt"
        onChange={handleUploadExtraSubtitle}
        className="hidden"
      />
      <video
        ref={videoRef}
        playsInline
        preload="auto"
        poster={poster}
        muted={isMuted}
        onPlay={() => {
          setIsPlaying(true);
          setErrorMsg(null);
          scheduleHideHud();
        }}
        onPlaying={() => {
          clearWaitingTimer();
          hasFirstFrameRef.current = true;
          setIsPlaying(true);
          setIsBuffering(false);
          setErrorMsg(null);
        }}
        onPause={() => {
          clearWaitingTimer();
          stopHold2x();
          setIsPlaying(false);
          setIsBuffering(false);
          setShowHud(true);
          const v = videoRef.current;
          if (v && v.currentTime >= 1.5) {
            onProgressSave(
              Math.round(v.currentTime * 1000),
              Math.round((Number.isFinite(v.duration) ? v.duration : 0) * 1000)
            );
          }
        }}
        onWaiting={() => {
          if (!hasFirstFrameRef.current) {
            setIsBuffering(true);
            return;
          }
          if (!waitingTimerRef.current) {
            waitingTimerRef.current = setTimeout(() => {
              waitingTimerRef.current = null;
              setIsBuffering(true);
            }, 350);
          }
        }}
        onLoadedData={() => {
          clearWaitingTimer();
          hasFirstFrameRef.current = true;
          setIsBuffering(false);
        }}
        onCanPlay={() => {
          clearWaitingTimer();
          hasFirstFrameRef.current = true;
          setIsBuffering(false);
          attemptAutoplayWithMutedFallback();
        }}
        onTimeUpdate={() => {
          if (waitingTimerRef.current || isBuffering) {
            clearWaitingTimer();
            if (isBuffering) setIsBuffering(false);
          }
          const v = videoRef.current;
          if (!v) return;
          const nowSec = v.currentTime || 0;
          latestCurrentSecRef.current = nowSec;
          const hasSubs = activeSubIdx >= 0 || activeHlsSubId >= 0 || activeCustomSubId !== null;
          if (Math.abs(nowSec - lastUiSecRef.current) >= (hasSubs ? 0.15 : 0.25)) {
            lastUiSecRef.current = nowSec;
            setCurrentSec(nowSec);
          }
          if (Number.isFinite(v.duration)) {
            latestDurationSecRef.current = v.duration;
            if (Math.abs(v.duration - lastUiDurRef.current) >= 0.5) {
              lastUiDurRef.current = v.duration;
              setDurationSec(v.duration);
            }
            if (v.buffered.length > 0) {
              const end = v.buffered.end(v.buffered.length - 1);
              const nextBuf = Math.min(100, (end / v.duration) * 100);
              if (Math.abs(nextBuf - lastUiBufRef.current) >= 1) {
                lastUiBufRef.current = nextBuf;
                setBufferedPct(nextBuf);
              }
            }
          }
        }}
        onError={(e) => {
          // hls.js attaches a MediaSource blob URL and handles retries + fatal errors itself
          const lowSrc = src.toLowerCase();
          const isManagedHls =
            isHls ||
            lowSrc.includes('.m3u8') ||
            lowSrc.includes('mlbd-hls') ||
            lowSrc.includes('sports-hls') ||
            lowSrc.includes('/hls?');
          if (!src || (isManagedHls && e.currentTarget.currentSrc.startsWith('blob:'))) return;
          handleSourceFailure('Unable to play this stream source in the browser.');
        }}
        className={`block w-full h-full bg-black [transform:translateZ(0)] ${isFullscreen && videoFit === 'cover' ? 'object-cover' : 'object-contain'}`}
      >
        {resolvedSubtitles.map((sub, i) =>
          sub ? (
            <track
              key={`${sub.language}_${i}_${sub.url}`}
              kind="subtitles"
              src={sub.url}
              srcLang={sub.language || 'en'}
              label={sub.label || `Track ${i + 1}`}
            />
          ) : null
        )}
      </video>

      {/* Custom Styled Subtitle Overlay (adjustable position, font, color, background & sync) */}
      {activeSubtitleCues.length > 0 && !errorMsg && (
        <div
          className="absolute inset-x-4 sm:inset-x-10 z-20 flex flex-col items-center gap-1 pointer-events-none transition-[bottom] duration-150"
          style={{ bottom: `${subtitleSettings.bottomPct}%` }}
        >
          {activeSubtitleCues.map((cueText, idx) => {
            const fontClass =
              subtitleSettings.fontFamily === 'display'
                ? 'font-display'
                : subtitleSettings.fontFamily === 'serif'
                  ? 'font-serif'
                  : subtitleSettings.fontFamily === 'mono'
                    ? 'font-mono'
                    : 'font-sans';
            const bgClass =
              subtitleSettings.bgStyle === 'shadow'
                ? 'px-2 py-0.5 [text-shadow:0_2px_6px_rgba(0,0,0,0.98),0_0_12px_rgba(0,0,0,0.9)]'
                : subtitleSettings.bgStyle === 'outline'
                  ? 'px-2 py-0.5 [text-shadow:-1px_-1px_0_#000,1px_-1px_0_#000,-1px_1px_0_#000,1px_1px_0_#000,0_2px_6px_rgba(0,0,0,0.95)]'
                  : 'bg-black/85 px-3 py-1 rounded-lg shadow-lg';
            return (
              <div
                key={`cue_${idx}`}
                className={`max-w-[92%] text-center font-semibold leading-snug whitespace-pre-line ${fontClass} ${bgClass}`}
                style={{
                  fontSize: `${subtitleSettings.fontSize}px`,
                  color: subtitleSettings.color,
                }}
              >
                {cueText}
              </div>
            );
          })}
        </div>
      )}

      {/* Hold-screen 2x Speed Pill */}
      {isHold2x && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-black/80 border border-white/25 font-mono text-xs font-bold text-white shadow-xl pointer-events-none animate-pulse">
          <FastForward className="w-3.5 h-3.5 text-cv-accent-red-light" />
          <span>2× Speed</span>
        </div>
      )}

      {/* Double-click seek zones */}
      <div
        onDoubleClick={(e) => {
          e.stopPropagation();
          seekBy(-10);
        }}
        className="absolute left-0 top-14 bottom-16 w-1/3 z-10"
      />
      <div
        onDoubleClick={(e) => {
          e.stopPropagation();
          seekBy(10);
        }}
        className="absolute right-0 top-14 bottom-16 w-1/3 z-10"
      />

      {/* Seek feedback badge */}
      {seekBadge && (
        <div
          className={`absolute top-1/2 -translate-y-1/2 z-30 px-4 py-2 rounded-full bg-black/75 border border-white/25 font-mono text-sm font-bold text-white pointer-events-none ${
            seekBadge === '-10s' ? 'left-8 sm:left-16' : 'right-8 sm:right-16'
          }`}
        >
          {seekBadge}
        </div>
      )}

      {/* Loading / Buffering spinner */}
      {(isLoading || isBuffering) && !errorMsg && (
        <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
          <div className="w-12 h-12 rounded-full bg-black/70 flex items-center justify-center">
            <Loader2 className="w-6 h-6 text-cv-accent-red animate-spin" />
          </div>
        </div>
      )}

      {/* Error or empty-source overlay */}
      {(errorMsg || (!isLoading && !src)) && (
        <div className="absolute inset-0 z-30 bg-black/90 flex flex-col items-center justify-center p-6 text-center gap-3">
          <AlertCircle className="w-9 h-9 text-cv-accent-red-light" />
          <p className="text-sm font-semibold text-white max-w-md">
            {errorMsg || 'No stream source available right now. Tap Retry or try the Download links below.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setErrorMsg(null);
                onRetry();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white text-xs font-bold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
            {sources.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setErrorMsg(null);
                  onSelectSource((selectedSourceIdx + 1) % sources.length);
                }}
                className="px-3.5 py-2 rounded-xl bg-cv-surface border border-cv-glass-border-strong text-white text-xs font-bold cursor-pointer"
              >
                Next Server
              </button>
            )}
            {externalUrl && (
              <a
                href={externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 border border-white/25 text-white text-xs font-bold"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                External
              </a>
            )}
          </div>
        </div>
      )}

      {/* Always-visible Tap to Unmute pill when muted autoplay is active */}
      {isPlaying && isMuted && !errorMsg && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (videoRef.current) videoRef.current.muted = false;
            setIsMuted(false);
            scheduleHideHud();
          }}
          className="absolute top-3 right-3 sm:top-14 sm:right-5 z-30 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/80 hover:bg-cv-accent-red-deep border border-white/30 font-mono text-[11px] font-bold text-white shadow-lg cursor-pointer"
        >
          <VolumeX className="w-3.5 h-3.5 text-cv-accent-red-light" />
          Tap to Unmute
        </button>
      )}

      {/* HUD Controls Overlay */}
      <div
        className={`absolute inset-0 z-20 flex flex-col justify-between transition-opacity duration-200 ${
          showHud || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Top bar */}
        <div className="bg-gradient-to-b from-black/85 via-black/45 to-transparent px-3 sm:px-5 pt-3 pb-8 flex items-center gap-2.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (isFullscreen) {
                toggleFullscreen();
              } else {
                onBack();
              }
            }}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Go back'}
            className="w-9 h-9 rounded-full bg-black/50 hover:bg-white/20 border border-white/15 flex items-center justify-center text-white shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="min-w-0 flex-1">
            <p className="font-display font-bold text-sm sm:text-base text-white truncate">
              {title}
            </p>
            {subtitle && (
              <p className="font-mono text-[10px] sm:text-xs text-cv-accent-red-light truncate">
                {subtitle}
              </p>
            )}
          </div>

          {/* Quality / Server dropdown (HLS ABR levels + Mirror Servers) */}
          {(sources.length > 0 || hlsQualityLevels.length > 0) && (
            <div className="relative" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'quality' ? null : 'quality'))}
                className="px-2.5 py-1.5 rounded-lg bg-black/55 hover:bg-black/80 border border-white/20 font-mono text-[11px] font-bold text-white cursor-pointer"
              >
                {activeHlsLevelId >= 0
                  ? hlsQualityLevels.find((l) => l.id === activeHlsLevelId)?.label || 'HD'
                  : hlsQualityLevels.length > 1
                    ? 'Auto'
                    : sources[selectedSourceIdx]?.quality || 'HD'}
              </button>
              {openMenu === 'quality' && (
                <div className="absolute right-0 mt-1.5 w-52 max-h-64 overflow-y-auto rounded-xl bg-cv-surface/95 border border-cv-glass-border-strong shadow-2xl py-1 z-40">
                  {hlsQualityLevels.length > 1 && (
                    <div className="pb-1 mb-1 border-b border-cv-glass-border">
                      <p className="px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-cv-text-muted">
                        Video Quality
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectQualityLevel(-1);
                          setOpenMenu(null);
                        }}
                        className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between hover:bg-cv-surface-elevated cursor-pointer ${
                          activeHlsLevelId === -1 ? 'text-cv-accent-red-light font-bold' : 'text-white'
                        }`}
                      >
                        <span>Auto (Adaptive)</span>
                        {activeHlsLevelId === -1 && <Check className="w-3.5 h-3.5" />}
                      </button>
                      {[...hlsQualityLevels]
                        .sort((a, b) => (b.height || b.bitrate) - (a.height || a.bitrate))
                        .map((lvl) => (
                          <button
                            key={`hlvl_${lvl.id}`}
                            type="button"
                            onClick={() => {
                              onSelectQualityLevel(lvl.id);
                              setOpenMenu(null);
                            }}
                            className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between hover:bg-cv-surface-elevated cursor-pointer ${
                              activeHlsLevelId === lvl.id ? 'text-cv-accent-red-light font-bold' : 'text-white'
                            }`}
                          >
                            <span>{lvl.label}</span>
                            {activeHlsLevelId === lvl.id && <Check className="w-3.5 h-3.5" />}
                          </button>
                        ))}
                    </div>
                  )}
                  {sources.length > 0 && (
                    <div>
                      <p className="px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-cv-text-muted">
                        Stream Servers
                      </p>
                      {sources.map((s, i) => (
                        <button
                          key={`q_${i}`}
                          type="button"
                          onClick={() => {
                            setOpenMenu(null);
                            onSelectSource(i);
                          }}
                          className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 hover:bg-cv-surface-elevated cursor-pointer ${
                            i === selectedSourceIdx ? 'text-cv-accent-red-light font-bold' : 'text-white'
                          }`}
                        >
                          <span className="truncate">{s.provider || `Server ${i + 1}`}</span>
                          <span className="font-mono text-[10px] shrink-0">{s.quality}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Audio & Dubbing dropdown (HLS multi-audio + language servers + archive/API dubs) */}
          {(() => {
            const audioTaggedSources = sources
              .map((s, idx) => ({ s, idx, lang: (s.audioLanguage || '').trim() }))
              .filter((x) => Boolean(x.lang));
            const uniqueSourceLangs = new Set(audioTaggedSources.map((x) => x.lang.toLowerCase()));
            const showAudioBtn =
              hlsAudioTracks.length > 0 ||
              uniqueSourceLangs.size > 1 ||
              dubs.length > 0 ||
              Boolean(currentLanguage);
            if (!showAudioBtn) return null;

            const activeLabel =
              hlsAudioTracks[activeHlsAudioId]?.name ||
              sources[selectedSourceIdx]?.audioLanguage ||
              dubs.find((d) => d.path === currentPath)?.label ||
              currentLanguage ||
              'Audio';

            return (
              <div className="relative" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => setOpenMenu((m) => (m === 'audio' ? null : 'audio'))}
                  aria-label="Audio and Dubbing"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-black/55 hover:bg-black/80 border border-white/20 font-mono text-[11px] font-bold text-white cursor-pointer"
                >
                  <Globe className="w-3.5 h-3.5 text-cv-accent-red-light" />
                  <span className="max-w-[72px] truncate">{activeLabel}</span>
                </button>
                {openMenu === 'audio' && (
                  <div className="absolute right-0 mt-1.5 w-48 max-h-64 overflow-y-auto rounded-xl bg-cv-surface/95 border border-cv-glass-border-strong shadow-2xl py-1 z-40">
                    {hlsAudioTracks.length > 0 && (
                      <div className={dubs.length > 0 || uniqueSourceLangs.size > 1 ? 'pb-1 mb-1 border-b border-cv-glass-border' : ''}>
                        <p className="px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-cv-text-muted">
                          Audio Tracks
                        </p>
                        {hlsAudioTracks.map((tr) => (
                          <button
                            key={`aud_${tr.id}`}
                            type="button"
                            onClick={() => {
                              onSelectAudioTrack(tr.id);
                              setOpenMenu(null);
                            }}
                            className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 hover:bg-cv-surface-elevated cursor-pointer ${
                              tr.id === activeHlsAudioId ? 'text-cv-accent-red-light font-bold' : 'text-white'
                            }`}
                          >
                            <span className="truncate">{tr.name}</span>
                            {tr.id === activeHlsAudioId && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </button>
                        ))}
                      </div>
                    )}
                    {uniqueSourceLangs.size > 1 && (
                      <div className={dubs.length > 0 ? 'pb-1 mb-1 border-b border-cv-glass-border' : ''}>
                        <p className="px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-cv-text-muted">
                          Server Audio
                        </p>
                        {audioTaggedSources.map(({ s, idx, lang }) => (
                          <button
                            key={`saud_${idx}`}
                            type="button"
                            onClick={() => {
                              onSelectSource(idx);
                              setOpenMenu(null);
                            }}
                            className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 hover:bg-cv-surface-elevated cursor-pointer ${
                              idx === selectedSourceIdx ? 'text-cv-accent-red-light font-bold' : 'text-white'
                            }`}
                          >
                            <span className="truncate">{lang} ({s.quality})</span>
                            {idx === selectedSourceIdx && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </button>
                        ))}
                      </div>
                    )}
                    {dubs.length > 0 ? (
                      <div>
                        <p className="px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-cv-text-muted">
                          Dubbed Versions
                        </p>
                        {dubs.map((dub, di) => {
                          const isCurrent = dub.path === currentPath;
                          const canSwitch = Boolean(dub.path) && !isCurrent;
                          return (
                            <button
                              key={`dub_${di}_${dub.path}`}
                              type="button"
                              disabled={!canSwitch && !isCurrent}
                              onClick={() => {
                                if (canSwitch) {
                                  setOpenMenu(null);
                                  onSelectDub(dub.path);
                                }
                              }}
                              className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 ${
                                isCurrent
                                  ? 'text-cv-accent-red-light font-bold'
                                  : canSwitch
                                    ? 'text-white hover:bg-cv-surface-elevated cursor-pointer'
                                    : 'text-cv-text-muted opacity-60 cursor-not-allowed'
                              }`}
                            >
                              <span className="truncate">{dub.label || dub.language}</span>
                              {isCurrent && <Check className="w-3.5 h-3.5 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    ) : hlsAudioTracks.length === 0 && uniqueSourceLangs.size <= 1 && currentLanguage ? (
                      <div className="px-3 py-1.5 text-xs text-white/80">
                        {currentLanguage} (Active)
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Sound Boost (up to 200%) & Dolby Cinema EQ */}
          <div className="relative" onClick={(e) => e.stopPropagation()} data-no-hold-2x="1">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'sound' ? null : 'sound'))}
              aria-label="Sound Boost and Dolby Audio"
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-mono text-[11px] font-bold cursor-pointer ${
                soundBoostPct > 100 || dolbyMode
                  ? 'bg-amber-500/25 border-amber-400/70 text-amber-300'
                  : 'bg-black/55 hover:bg-black/80 border-white/20 text-white'
              }`}
            >
              <Volume2 className="w-3.5 h-3.5" />
              <span>{dolbyMode ? 'Dolby' : `${soundBoostPct}%`}</span>
            </button>
            {openMenu === 'sound' && (
              <div className="absolute right-0 mt-1.5 w-56 rounded-2xl bg-cv-surface/98 border border-cv-glass-border-strong shadow-2xl p-3 space-y-3 z-50">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-white">Dolby Cinema Audio</p>
                    <p className="text-[10px] text-cv-text-muted">Deep bass + crisp vocals</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={dolbyMode}
                    onClick={() => {
                      setDolbyMode((v) => !v);
                      onShowToast(!dolbyMode ? 'Dolby Cinema Audio ON' : 'Dolby Cinema Audio OFF');
                    }}
                    className={`w-10 h-6 rounded-full border transition-colors relative shrink-0 cursor-pointer ${
                      dolbyMode
                        ? 'bg-amber-400 border-amber-300'
                        : 'bg-cv-surface-elevated border-white/20'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                        dolbyMode ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-cv-glass-border">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-cv-text-muted">
                      Sound Boost
                    </span>
                    <span className="font-mono text-[11px] font-bold text-amber-300">
                      {soundBoostPct}%
                    </span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {[100, 125, 150, 175, 200].map((pct) => (
                      <button
                        key={`boost_${pct}`}
                        type="button"
                        onClick={() => {
                          setSoundBoostPct(pct);
                          onShowToast(`Sound Boost: ${pct}%`);
                        }}
                        className={`py-1.5 rounded-lg border font-mono text-[10px] font-bold cursor-pointer transition-colors ${
                          soundBoostPct === pct
                            ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                            : 'bg-cv-surface-elevated border-cv-glass-border text-white/75 hover:text-white'
                        }`}
                      >
                        {pct}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Speed dropdown (0.5x to 4x) */}
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'speed' ? null : 'speed'))}
              aria-label="Playback speed"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-black/55 hover:bg-black/80 border border-white/20 font-mono text-[11px] font-bold text-white cursor-pointer"
            >
              <Gauge className="w-3.5 h-3.5" />
              {isHold2x ? '2x' : `${speed}x`}
            </button>
            {openMenu === 'speed' && (
              <div className="absolute right-0 mt-1.5 w-28 max-h-64 overflow-y-auto rounded-xl bg-cv-surface/95 border border-cv-glass-border-strong shadow-2xl py-1 z-40">
                {PLAYBACK_SPEEDS.map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => {
                      setSpeed(sp);
                      setOpenMenu(null);
                    }}
                    className={`w-full px-3 py-1.5 text-left font-mono text-xs flex items-center justify-between hover:bg-cv-surface-elevated cursor-pointer ${
                      sp === speed ? 'text-cv-accent-red-light font-bold' : 'text-white'
                    }`}
                  >
                    <span>{sp}×</span>
                    {sp === speed && <Check className="w-3 h-3" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Subtitles & Customization dropdown (always visible so user can add extra .srt/.vtt & style subtitles) */}
          <div className="relative" onClick={(e) => e.stopPropagation()} data-no-hold-2x="1">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'subs' ? null : 'subs'))}
              aria-label="Subtitles and Style"
              className={`p-1.5 rounded-lg border cursor-pointer ${
                activeSubIdx >= 0 || activeHlsSubId >= 0 || activeCustomSubId !== null
                  ? 'bg-cv-accent-red-deep border-cv-accent-red-light text-white'
                  : 'bg-black/55 border-white/20 text-white'
              }`}
            >
              <Captions className="w-4 h-4" />
            </button>
            {openMenu === 'subs' && (
              <div className="absolute right-0 mt-1.5 w-72 sm:w-80 max-h-[72vh] overflow-y-auto rounded-2xl bg-cv-surface/98 border border-cv-glass-border-strong shadow-2xl p-3 space-y-3 z-50">
                {/* 1-Tap Live Bangla Subtitle Toggle */}
                <button
                  type="button"
                  onClick={handleToggleBanglaSubtitle}
                  className={`w-full px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    banglaSubEnabled
                      ? 'bg-cv-emerald/20 border-cv-emerald/55 text-cv-emerald'
                      : 'bg-cv-surface-elevated border-cv-glass-border text-white hover:border-cv-emerald/45'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Languages className="w-4 h-4 shrink-0" />
                    <span>১-ট্যাপ বাংলা সাবটাইটেল</span>
                  </span>
                  <span className="font-mono text-[10px] shrink-0">
                    {banglaSubBusy ? '…' : banglaSubEnabled ? 'ON' : 'OFF'}
                  </span>
                </button>

                {/* Tracks + Add Extra Subtitle */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-cv-text-muted">
                      Subtitle Tracks
                    </span>
                    <button
                      type="button"
                      onClick={() => subFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cv-accent-red/20 hover:bg-cv-accent-red/35 border border-cv-accent-red/40 text-[10px] font-bold text-cv-accent-red-light cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      Add .srt/.vtt
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveSubIdx(-1);
                      setActiveHlsSubId(-1);
                      setActiveCustomSubId(null);
                      setBanglaSubEnabled(false);
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center justify-between hover:bg-cv-surface-elevated cursor-pointer ${
                      activeSubIdx === -1 && activeHlsSubId === -1 && activeCustomSubId === null
                        ? 'bg-cv-surface-elevated text-cv-accent-red-light font-bold'
                        : 'text-white'
                    }`}
                  >
                    <span>Off</span>
                    {activeSubIdx === -1 && activeHlsSubId === -1 && activeCustomSubId === null && (
                      <Check className="w-3.5 h-3.5" />
                    )}
                  </button>

                  {hlsSubTracks.map((sub, i) => (
                    <button
                      key={`hsub_${sub.id}`}
                      type="button"
                      onClick={() => {
                        setActiveSubIdx(-1);
                        setActiveCustomSubId(null);
                        setActiveHlsSubId(sub.id);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center justify-between gap-2 hover:bg-cv-surface-elevated cursor-pointer ${
                        activeHlsSubId === sub.id
                          ? 'bg-cv-surface-elevated text-cv-accent-red-light font-bold'
                          : 'text-white'
                      }`}
                    >
                      <span className="truncate">
                        {sub.name}
                        {hlsSubTracks.length > 1 ? ` #${i + 1}` : ''}
                      </span>
                      {activeHlsSubId === sub.id && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  ))}

                  {subtitles.map((sub, i) => (
                    <button
                      key={`sub_${i}`}
                      type="button"
                      onClick={() => {
                        setActiveHlsSubId(-1);
                        setActiveCustomSubId(null);
                        setActiveSubIdx(i);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center justify-between gap-2 hover:bg-cv-surface-elevated cursor-pointer ${
                        activeSubIdx === i
                          ? 'bg-cv-surface-elevated text-cv-accent-red-light font-bold'
                          : 'text-white'
                      }`}
                    >
                      <span className="truncate">{sub.label || sub.language}</span>
                      {activeSubIdx === i && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  ))}

                  {customSubtitles.map((csub) => (
                    <div key={csub.id} className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveHlsSubId(-1);
                          setActiveSubIdx(-1);
                          setActiveCustomSubId(csub.id);
                        }}
                        className={`flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center justify-between gap-2 hover:bg-cv-surface-elevated cursor-pointer ${
                          activeCustomSubId === csub.id
                            ? 'bg-cv-surface-elevated text-cv-accent-red-light font-bold'
                            : 'text-white'
                        }`}
                      >
                        <span className="truncate">{csub.label}</span>
                        {activeCustomSubId === csub.id && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                      <button
                        type="button"
                        aria-label="Remove subtitle"
                        onClick={() => {
                          setCustomSubtitles((prev) => prev.filter((item) => item.id !== csub.id));
                          if (activeCustomSubId === csub.id) setActiveCustomSubId(null);
                        }}
                        className="p-1.5 rounded-lg text-cv-text-muted hover:text-cv-accent-red-light hover:bg-cv-surface-elevated cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                {/* Vertical Position (Move Up / Down) */}
                <div className="pt-2 border-t border-cv-glass-border space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="inline-flex items-center gap-1 font-semibold text-white">
                      <ArrowUpDown className="w-3.5 h-3.5 text-cv-accent-red-light" />
                      Position (Up / Down)
                    </span>
                    <span className="font-mono text-[10px] text-cv-text-muted">
                      {subtitleSettings.bottomPct}%
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSubtitleSettings({
                          bottomPct: Math.max(4, subtitleSettings.bottomPct - 4),
                        })
                      }
                      className="px-2 py-0.5 rounded bg-cv-surface-elevated border border-cv-glass-border font-mono text-[10px] text-white cursor-pointer"
                    >
                      Down
                    </button>
                    <input
                      type="range"
                      min={4}
                      max={78}
                      step={2}
                      value={subtitleSettings.bottomPct}
                      onChange={(e) =>
                        onUpdateSubtitleSettings({ bottomPct: Number(e.target.value) })
                      }
                      aria-label="Subtitle vertical position"
                      className="flex-1 accent-cv-accent-red cursor-pointer"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSubtitleSettings({
                          bottomPct: Math.min(78, subtitleSettings.bottomPct + 4),
                        })
                      }
                      className="px-2 py-0.5 rounded bg-cv-surface-elevated border border-cv-glass-border font-mono text-[10px] text-white cursor-pointer"
                    >
                      Up
                    </button>
                  </div>
                </div>

                {/* Sync Time Offset */}
                <div className="pt-2 border-t border-cv-glass-border space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="inline-flex items-center gap-1 font-semibold text-white">
                      <Clock className="w-3.5 h-3.5 text-cv-accent-red-light" />
                      Sync Time
                    </span>
                    <span className="font-mono text-[10px] text-cv-accent-red-light font-bold">
                      {subtitleOffsetSec >= 0 ? '+' : ''}
                      {subtitleOffsetSec.toFixed(1)}s
                    </span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {[-1, -0.1, 0, 0.1, 1].map((delta) => (
                      <button
                        key={`sync_${delta}`}
                        type="button"
                        onClick={() => {
                          if (delta === 0) {
                            setSubtitleOffsetSec(0);
                          } else {
                            setSubtitleOffsetSec((prev) =>
                              Math.max(-30, Math.min(30, Number((prev + delta).toFixed(1))))
                            );
                          }
                        }}
                        className="py-1 rounded-lg bg-cv-surface-elevated hover:bg-white/10 border border-cv-glass-border font-mono text-[10px] font-bold text-white cursor-pointer"
                      >
                        {delta === 0 ? 'Reset' : delta > 0 ? `+${delta}s` : `${delta}s`}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Font Family & Font Size */}
                <div className="pt-2 border-t border-cv-glass-border space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="inline-flex items-center gap-1 font-semibold text-white">
                      <Type className="w-3.5 h-3.5 text-cv-accent-red-light" />
                      Font &amp; Size
                    </span>
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateSubtitleSettings({
                            fontSize: Math.max(12, subtitleSettings.fontSize - 2),
                          })
                        }
                        className="w-5 h-5 rounded bg-cv-surface-elevated border border-cv-glass-border font-mono text-xs text-white cursor-pointer"
                      >
                        -
                      </button>
                      <span className="font-mono text-[10px] text-white w-8 text-center">
                        {subtitleSettings.fontSize}px
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateSubtitleSettings({
                            fontSize: Math.min(32, subtitleSettings.fontSize + 2),
                          })
                        }
                        className="w-5 h-5 rounded bg-cv-surface-elevated border border-cv-glass-border font-mono text-xs text-white cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        { id: 'sans', label: 'Sans' },
                        { id: 'display', label: 'Modern' },
                        { id: 'serif', label: 'Serif' },
                        { id: 'mono', label: 'Mono' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => onUpdateSubtitleSettings({ fontFamily: f.id })}
                        className={`py-1 rounded-lg border text-[10px] font-semibold cursor-pointer ${
                          subtitleSettings.fontFamily === f.id
                            ? 'bg-cv-accent-red/25 border-cv-accent-red-light text-white'
                            : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Color, Background Style & Reset */}
                <div className="pt-2 border-t border-cv-glass-border flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {(['#FFFFFF', '#FACC15', '#38BDF8', '#4ADE80'] as const).map((col) => (
                      <button
                        key={col}
                        type="button"
                        aria-label={`Subtitle color ${col}`}
                        onClick={() => onUpdateSubtitleSettings({ color: col })}
                        style={{ backgroundColor: col }}
                        className={`w-5 h-5 rounded-full border-2 cursor-pointer ${
                          subtitleSettings.color === col ? 'border-cv-accent-red scale-110' : 'border-white/30'
                        }`}
                      />
                    ))}
                  </div>
                  <div className="flex items-center gap-1">
                    {(['dark', 'shadow', 'outline'] as const).map((bg) => (
                      <button
                        key={bg}
                        type="button"
                        onClick={() => onUpdateSubtitleSettings({ bgStyle: bg })}
                        className={`px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase cursor-pointer ${
                          subtitleSettings.bgStyle === bg
                            ? 'bg-cv-accent-red/25 border-cv-accent-red-light text-white'
                            : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted'
                        }`}
                      >
                        {bg === 'dark' ? 'Box' : bg}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        onResetSubtitleSettings();
                        setSubtitleOffsetSec(0);
                      }}
                      title="Reset subtitle style"
                      className="px-1.5 py-0.5 rounded border border-cv-glass-border bg-cv-surface-elevated text-[9px] font-bold text-cv-text-muted hover:text-white cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Center transport controls */}
        {!errorMsg && (
          <div className="flex items-center justify-center gap-6 sm:gap-10 pointer-events-auto">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                seekBy(-10);
              }}
              aria-label="Rewind 10 seconds"
              className="w-11 h-11 rounded-full bg-black/65 hover:bg-black/85 border border-white/20 text-white flex items-center justify-center cursor-pointer"
            >
              <RotateCcw className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                togglePlay();
              }}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-cv-accent-red-deep/92 hover:bg-red-600 border border-white/30 text-white flex items-center justify-center shadow-xl shadow-red-950/60 cursor-pointer"
            >
              {isPlaying ? (
                <Pause className="w-7 h-7 fill-white" />
              ) : (
                <Play className="w-7 h-7 fill-white ml-0.5" />
              )}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                seekBy(10);
              }}
              aria-label="Forward 10 seconds"
              className="w-11 h-11 rounded-full bg-black/65 hover:bg-black/85 border border-white/20 text-white flex items-center justify-center cursor-pointer"
            >
              <RotateCw className="w-5 h-5" />
            </button>
          </div>
        )}

        {/* Bottom scrubber & actions */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="bg-gradient-to-t from-black/90 via-black/55 to-transparent px-3 sm:px-5 pt-6 pb-3 space-y-2"
        >
          {/* Buffered + scrub track */}
          <div className="relative h-5 flex items-center">
            <div className="absolute inset-x-0 h-1 rounded-full bg-white/20 overflow-hidden pointer-events-none">
              <div
                className="h-full bg-white/35 transition-all"
                style={{ width: `${bufferedPct}%` }}
              />
            </div>
            <div
              className="absolute left-0 h-1 rounded-full bg-cv-accent-red pointer-events-none"
              style={{ width: `${progressPct}%` }}
            />
            <input
              type="range"
              min={0}
              max={durationSec || 100}
              step={0.5}
              value={currentSec}
              aria-label="Seek video"
              onChange={(e) => {
                const next = Number(e.target.value);
                setCurrentSec(next);
                if (videoRef.current) videoRef.current.currentTime = next;
                scheduleHideHud();
              }}
              className="cv-slider relative z-10 w-full bg-transparent cursor-pointer"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? 'Pause' : 'Play'}
                className="text-white hover:text-cv-accent-red-light cursor-pointer"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => setIsMuted((m) => !m)}
                aria-label={isMuted ? 'Unmute' : 'Mute'}
                className="text-white hover:text-cv-accent-red-light cursor-pointer"
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <span className="font-mono text-[11px] text-white/90 tabular-nums">
                {formatDurationMs(currentSec * 1000)} / {formatDurationMs(durationSec * 1000)}
              </span>
            </div>

            <div className="flex items-center gap-2.5">
              {!isFullscreen && (
                <button
                  type="button"
                  onClick={onToggleAmbientMode}
                  aria-label={ambientMode ? 'Turn off Ambient Mode' : 'Turn on Ambient Mode'}
                  aria-pressed={ambientMode}
                  title={ambientMode ? 'Ambient Mode: On (A)' : 'Ambient Mode: Off (A)'}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-mono text-[10px] font-bold transition-colors cursor-pointer ${
                    ambientMode
                      ? 'bg-cv-accent-red/25 border-cv-accent-red-light/50 text-cv-accent-red-light'
                      : 'bg-white/10 border-white/15 text-white/75 hover:text-white hover:bg-white/20'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Ambient</span>
                </button>
              )}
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
              {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
                <button
                  type="button"
                  onClick={togglePiP}
                  aria-label="Picture in Picture"
                  className="text-white hover:text-cv-accent-red-light cursor-pointer"
                >
                  <PictureInPicture2 className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                className="text-white hover:text-cv-accent-red-light cursor-pointer"
              >
                {isFullscreen ? (
                  <Minimize className="w-4 h-4" />
                ) : (
                  <Maximize className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
    </div>
  );
}
