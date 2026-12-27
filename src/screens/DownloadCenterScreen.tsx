import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  Check,
  ChevronRight,
  Download,
  ExternalLink,
  HardDriveDownload,
  Loader2,
  Pause,
  Play,
} from 'lucide-react';
import type { EpisodeItem, StreamSource, TitleDetail } from '../types/media';
import { MovieApiService } from '../data/apiService';
import {
  formatFileSize,
  getDesktopDownloadManager,
  isCapacitorNativeApp,
  resolveApiUrl,
  startDirectPcDownload,
} from '../data/contentRules';
import {
  buildDownloadServerHash,
  buildMirrorDownloadLinks,
  prepareSeriesPackZip,
} from '../data/downloadHelpers';
import { buildDownloadId } from '../data/offlineDownloadManager';
import { useAppStore } from '../data/store';
import { GeneratedPosterFallback } from '../components/MovieComponents';

interface DownloadCenterScreenProps {
  path: string;
  initialTitle?: string;
  initialEpisodeIndex?: number;
  onBack: () => void;
  onPlayOffline?: (path: string, title: string, offlineId: string) => void;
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
  onOpenPcDownloads?: () => void;
  onShowToast: (msg: string) => void;
}

export function DownloadCenterScreen({
  path,
  initialTitle = '',
  initialEpisodeIndex = 0,
  onBack,
  onPlayOffline,
  onOpenDownloadServer,
  onOpenPcDownloads,
  onShowToast,
}: DownloadCenterScreenProps) {
  const hasDesktopDm = Boolean(getDesktopDownloadManager());
  const { offlineDownloads, startOrResumeDownload, pauseDownload, resumeDownload } = useAppStore();
  const initialCachedDetail = useMemo(() => MovieApiService.peekDetails(path), [path]);

  const [detail, setDetail] = useState<TitleDetail | null>(initialCachedDetail);
  const [isLoadingDetail, setIsLoadingDetail] = useState(!initialCachedDetail);
  const [posterFailed, setPosterFailed] = useState(false);

  const [selectedEpIdx, setSelectedEpIdx] = useState(() => {
    if (!initialCachedDetail?.episodes?.length) return Math.max(0, initialEpisodeIndex);
    return Math.min(Math.max(0, initialEpisodeIndex), initialCachedDetail.episodes.length - 1);
  });
  const [selectedSeason, setSelectedSeason] = useState(() => {
    const ep =
      initialCachedDetail?.episodes?.[initialEpisodeIndex] || initialCachedDetail?.episodes?.[0];
    return ep?.seasonNumber || 1;
  });

  const [streamSources, setStreamSources] = useState<StreamSource[]>(() => {
    if (!initialCachedDetail) return [];
    const ep =
      initialCachedDetail.episodes?.[initialEpisodeIndex] ||
      initialCachedDetail.episodes?.[0] ||
      null;
    const se = ep ? ep.seasonNumber || 0 : 0;
    const epNum = ep ? ep.episodeNumber || ep.number || 1 : 0;
    const peeked =
      MovieApiService.peekStreams(initialCachedDetail.path || path, se, epNum) ||
      (se === 0 && ep
        ? MovieApiService.peekStreams(initialCachedDetail.path || path, 1, epNum)
        : null);
    return [
      ...(ep?.downloadButtons || []),
      ...(ep?.sources || []),
      ...(peeked?.downloads || []),
      ...(peeked?.sources || []),
    ];
  });
  const [isLoadingMirrors, setIsLoadingMirrors] = useState(false);
  const [isPreparingZip, setIsPreparingZip] = useState(false);

  // Load title details (instant if cached)
  useEffect(() => {
    let active = true;
    const cached = MovieApiService.peekDetails(path);
    setPosterFailed(false);

    if (cached) {
      setDetail(cached);
      setIsLoadingDetail(false);
      const safeIdx = cached.episodes.length
        ? Math.min(Math.max(0, initialEpisodeIndex), cached.episodes.length - 1)
        : 0;
      setSelectedEpIdx(safeIdx);
      setSelectedSeason(cached.episodes[safeIdx]?.seasonNumber || 1);
      return () => {
        active = false;
      };
    }

    setIsLoadingDetail(true);
    MovieApiService.getDetails(path, initialTitle).then((det) => {
      if (!active) return;
      setDetail(det);
      setIsLoadingDetail(false);
      const safeIdx = det.episodes.length
        ? Math.min(Math.max(0, initialEpisodeIndex), det.episodes.length - 1)
        : 0;
      setSelectedEpIdx(safeIdx);
      setSelectedSeason(det.episodes[safeIdx]?.seasonNumber || 1);
    });

    return () => {
      active = false;
    };
  }, [path, initialTitle, initialEpisodeIndex]);

  const episodes = useMemo(() => detail?.episodes ?? [], [detail]);
  const activeEpisode: EpisodeItem | null =
    episodes.length > 0 ? episodes[selectedEpIdx] || episodes[0] : null;

  const seasons = useMemo(() => {
    if (episodes.length <= 1) return [];
    const set = new Set<number>();
    episodes.forEach((ep) => set.add(ep.seasonNumber || 1));
    return [...set].sort((a, b) => a - b);
  }, [episodes]);

  const seasonEpisodes = useMemo(() => {
    if (episodes.length <= 1) return [];
    return episodes
      .map((ep, idx) => ({ ep, idx }))
      .filter(({ ep }) => seasons.length <= 1 || (ep.seasonNumber || 1) === selectedSeason);
  }, [episodes, seasons, selectedSeason]);

  // Fetch mirror/download links for active episode
  useEffect(() => {
    if (!detail) return;
    let active = true;

    const epBundled = [
      ...(activeEpisode?.downloadButtons || []),
      ...(activeEpisode?.sources || []),
    ];
    const se = activeEpisode ? activeEpisode.seasonNumber || 0 : 0;
    const epNum = activeEpisode
      ? activeEpisode.episodeNumber || activeEpisode.number || selectedEpIdx + 1
      : 0;
    const peeked =
      MovieApiService.peekStreams(detail.path || path, se, epNum) ||
      (se === 0 && activeEpisode
        ? MovieApiService.peekStreams(detail.path || path, 1, epNum)
        : null);

    if (epBundled.length > 0 || peeked) {
      setStreamSources([
        ...epBundled,
        ...(peeked?.downloads || []),
        ...(peeked?.sources || []),
      ]);
    }

    // If episode already includes full downloadButtons & direct MP4, skip waiting on spinner
    const hasBundledMirrors = (activeEpisode?.downloadButtons?.length ?? 0) > 0;
    if (hasBundledMirrors && peeked) {
      setIsLoadingMirrors(false);
      return () => {
        active = false;
      };
    }

    if (!hasBundledMirrors && epBundled.length === 0) {
      setIsLoadingMirrors(true);
    }

    MovieApiService.getStreams(detail.path || path, detail.title, se, epNum).then((data) => {
      if (!active) return;
      setStreamSources([
        ...epBundled,
        ...(data.downloads || []),
        ...(data.sources || []),
      ]);
      setIsLoadingMirrors(false);
    });

    return () => {
      active = false;
    };
  }, [detail, path, activeEpisode, selectedEpIdx]);

  const displayTitle = detail?.title || initialTitle || 'Download';
  const displayPoster = detail
    ? resolveApiUrl(detail.poster || detail.previewImage || detail.rawPoster)
    : '';

  const mirrorLinks = useMemo(() => {
    if (!detail) return [];
    return buildMirrorDownloadLinks({
      rawSources: streamSources,
      title: detail.title,
      path: detail.path || path,
      episode: activeEpisode,
      episodeIndex: selectedEpIdx,
    });
  }, [detail, streamSources, path, activeEpisode, selectedEpIdx]);

  const packLinks = useMemo(() => {
    if (!detail?.packDownloads || detail.packDownloads.length === 0) return [];
    return buildMirrorDownloadLinks({
      rawSources: detail.packDownloads,
      title: detail.title,
      path: detail.path || path,
      episode: null,
      isPack: true,
    });
  }, [detail, path]);

  const packTargetEpisodes = useMemo(
    () => (seasonEpisodes.length > 1 ? seasonEpisodes.map((x) => x.ep) : episodes),
    [seasonEpisodes, episodes]
  );

  const handleDownloadAllAsZip = async () => {
    if (!detail || packTargetEpisodes.length <= 1 || isPreparingZip) return;
    setIsPreparingZip(true);
    try {
      const seasonForZip = seasons.length > 1 ? selectedSeason : 0;
      const res = await prepareSeriesPackZip({
        title: displayTitle,
        path: detail.path || path,
        season: seasonForZip,
        quality: mirrorLinks[0]?.quality || 'HD',
        episodes: packTargetEpisodes,
      });
      if (!res.ok || !res.zipUrl) {
        onShowToast(res.error || 'Could not prepare ZIP pack.');
        return;
      }
      const resolvedZipUrl = resolveApiUrl(res.zipUrl);
      const zipFilename = res.filename || `${displayTitle} - Complete Pack.zip`;
      if (hasDesktopDm) {
        const dmRes = await startDirectPcDownload({
          url: resolvedZipUrl,
          filename: zipFilename,
          title: `${displayTitle} (All ${res.episodeCount || packTargetEpisodes.length} Episodes ZIP)`,
          poster: displayPoster,
          quality: mirrorLinks[0]?.quality || 'ZIP',
        });
        onShowToast(
          dmRes.ok
            ? `Added Complete Pack ZIP (${res.episodeCount || packTargetEpisodes.length} episodes) to PC Download Manager`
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
        onShowToast(`Downloading ${res.episodeCount || packTargetEpisodes.length} episodes as ZIP…`);
      }
    } finally {
      setIsPreparingZip(false);
    }
  };

  const activeEpTitle = activeEpisode
    ? activeEpisode.seasonNumber > 0
      ? `Season ${activeEpisode.seasonNumber} · Episode ${activeEpisode.episodeNumber || activeEpisode.number}`
      : episodes.length > 1
        ? activeEpisode.label || `Episode ${activeEpisode.episodeNumber || activeEpisode.number}`
        : ''
    : '';

  const activeSe = activeEpisode ? activeEpisode.seasonNumber || 0 : 0;
  const activeEpNum = activeEpisode
    ? activeEpisode.episodeNumber || activeEpisode.number || selectedEpIdx + 1
    : 0;
  const offlineId = detail ? buildDownloadId(detail.path || path, activeSe, activeEpNum) : '';
  const offlineRecord = useMemo(
    () => (offlineId ? offlineDownloads.find((d) => d.id === offlineId) : undefined),
    [offlineDownloads, offlineId]
  );
  const [selectedOfflineIdx, setSelectedOfflineIdx] = useState(0);

  const offlineOptions = useMemo(() => {
    const seen = new Set<string>();
    return mirrorLinks.filter((link) => {
      if (link.isGateway || /\.m3u8(?:$|\?)|mlbd-hls|sports-hls/i.test(link.url)) return false;
      const key = `${link.quality.toLowerCase()}|${link.url}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [mirrorLinks]);

  useEffect(() => {
    setSelectedOfflineIdx(0);
  }, [activeSe, activeEpNum, path]);

  const selectedOfflineLink = offlineOptions[selectedOfflineIdx] || offlineOptions[0] || null;

  const isDifferentQualitySelected = Boolean(
    offlineRecord &&
      selectedOfflineLink &&
      offlineRecord.sourceUrl !== selectedOfflineLink.url
  );

  const handleSaveOffline = () => {
    if (!detail || !selectedOfflineLink) return;
    if (offlineRecord?.status === 'downloading') {
      pauseDownload(offlineRecord.id);
    }
    startOrResumeDownload({
      id: offlineId,
      path: detail.path || path,
      title: detail.title,
      poster: displayPoster,
      quality: selectedOfflineLink.quality || 'HD',
      episodeLabel: activeEpTitle,
      season: activeSe,
      episode: activeEpNum,
      sourceUrl: selectedOfflineLink.url,
    });
    onShowToast(`Saving ${selectedOfflineLink.quality} offline…`);
  };

  return (
    <div className="max-w-3xl mx-auto px-4 md:px-6 py-4 pb-16 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-cv-text-muted hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Watch</span>
        </button>
        {hasDesktopDm && onOpenPcDownloads && (
          <button
            type="button"
            onClick={onOpenPcDownloads}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-emerald/50 text-xs font-semibold text-cv-emerald transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>PC Download Manager</span>
          </button>
        )}
      </div>

      {isLoadingDetail && !detail ? (
        <div className="py-20 flex items-center justify-center">
          <Loader2 className="w-7 h-7 text-cv-accent-red animate-spin" />
        </div>
      ) : (
        <div className="rounded-3xl bg-cv-surface/92 border border-cv-glass-border p-4 sm:p-6 space-y-5 shadow-2xl shadow-black/50">
          {/* Compact Title Header */}
          <div className="flex items-center gap-3.5">
            <div className="w-14 sm:w-16 aspect-[2/3] rounded-xl overflow-hidden bg-cv-surface-elevated border border-white/15 shrink-0">
              {!posterFailed && displayPoster ? (
                <img
                  src={displayPoster}
                  alt={displayTitle}
                  referrerPolicy="no-referrer"
                  onError={() => setPosterFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : detail ? (
                <GeneratedPosterFallback item={detail} />
              ) : null}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <h1 className="font-display font-extrabold text-lg sm:text-xl text-white leading-tight line-clamp-2">
                {displayTitle}
              </h1>
              <p className="text-xs text-cv-text-muted truncate">
                {[
                  detail?.quality?.toUpperCase(),
                  detail?.year,
                  detail?.language,
                  episodes.length > 1 ? `${episodes.length} Episodes` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {activeEpTitle && (
                <p className="font-mono text-[11px] font-bold text-cv-accent-red-light">
                  {activeEpTitle}
                </p>
              )}
            </div>
          </div>

          {/* Season & Episode Picker (only for series / multi-episode titles) */}
          {episodes.length > 1 && (
            <div className="space-y-2.5 pt-2 border-t border-cv-glass-border">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-[11px] font-bold tracking-widest text-cv-text-muted uppercase">
                  Select Episode
                </p>
                {seasons.length > 1 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                    {seasons.map((se) => (
                      <button
                        key={se}
                        type="button"
                        onClick={() => {
                          setSelectedSeason(se);
                          const firstIdx = episodes.findIndex((e) => (e.seasonNumber || 1) === se);
                          if (firstIdx >= 0) setSelectedEpIdx(firstIdx);
                        }}
                        className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold border cursor-pointer ${
                          selectedSeason === se
                            ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light'
                            : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
                        }`}
                      >
                        S{se}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-56 overflow-y-auto pr-0.5">
                {seasonEpisodes.map(({ ep, idx }) => {
                  const epNum = ep.episodeNumber || ep.number || idx + 1;
                  const active = idx === selectedEpIdx;
                  return (
                    <button
                      key={`${ep.seasonNumber}_${epNum}_${idx}`}
                      type="button"
                      onClick={() => setSelectedEpIdx(idx)}
                      className={`p-2 rounded-xl border text-left flex items-center gap-2 transition-colors cursor-pointer ${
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
            </div>
          )}

          {/* Save Offline (In-App Storage) with Quality Selector */}
          {(selectedOfflineLink || offlineRecord) && (
            <div className="p-3.5 sm:p-4 rounded-2xl bg-cv-surface-elevated border border-cv-glass-border-strong space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-9 h-9 rounded-xl bg-cv-emerald/15 border border-cv-emerald/35 flex items-center justify-center text-cv-emerald shrink-0">
                    <HardDriveDownload className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="font-display font-bold text-sm text-white truncate">
                      {offlineRecord?.status === 'complete' && !isDifferentQualitySelected
                        ? `Saved Offline · ${offlineRecord.quality}`
                        : offlineRecord && !isDifferentQualitySelected
                          ? `Saving Offline · ${offlineRecord.quality}`
                          : `Save Offline · ${selectedOfflineLink?.quality || 'HD'}`}
                    </p>
                    <p className="text-[11px] text-cv-text-muted truncate">
                      {offlineRecord?.status === 'complete' && !isDifferentQualitySelected
                        ? `Ready in Downloads (${formatFileSize(offlineRecord.downloadedBytes) || 'Offline'})`
                        : offlineRecord?.status === 'downloading' && !isDifferentQualitySelected
                          ? `${formatFileSize(offlineRecord.downloadedBytes)} / ${formatFileSize(offlineRecord.totalBytes) || '…'}`
                          : offlineRecord?.status === 'paused' && !isDifferentQualitySelected
                            ? 'Paused — tap Resume to continue'
                            : offlineRecord?.status === 'error' && !isDifferentQualitySelected
                              ? offlineRecord.errorMessage || 'Save failed — tap Retry'
                              : offlineOptions.length > 1
                                ? 'Choose a quality below, then save inside app'
                                : 'Save directly inside app to watch without internet'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {offlineRecord?.status === 'downloading' && !isDifferentQualitySelected && (
                    <button
                      type="button"
                      onClick={() => pauseDownload(offlineRecord.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-surface border border-cv-glass-border text-xs font-semibold text-white hover:border-white/30 cursor-pointer"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      <span>Pause</span>
                    </button>
                  )}
                  {(offlineRecord?.status === 'paused' || offlineRecord?.status === 'error') &&
                    !isDifferentQualitySelected && (
                      <button
                        type="button"
                        onClick={() => resumeDownload(offlineRecord.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/50 text-xs font-semibold text-cv-accent-red-light hover:bg-cv-accent-red/30 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>{offlineRecord.status === 'error' ? 'Retry' : 'Resume'}</span>
                      </button>
                    )}
                  {offlineRecord?.status === 'complete' &&
                    !isDifferentQualitySelected &&
                    (onPlayOffline ? (
                      <button
                        type="button"
                        onClick={() =>
                          onPlayOffline(detail?.path || path, displayTitle, offlineRecord.id)
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-emerald/20 border border-cv-emerald/45 text-xs font-mono font-bold text-cv-emerald cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>PLAY</span>
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-mono font-bold text-cv-emerald">
                        <Check className="w-4 h-4" />
                        SAVED
                      </span>
                    ))}
                  {(!offlineRecord || isDifferentQualitySelected) && selectedOfflineLink && (
                    <button
                      type="button"
                      onClick={handleSaveOffline}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cv-emerald/18 border border-cv-emerald/45 text-xs font-semibold text-cv-emerald hover:bg-cv-emerald/28 transition-colors cursor-pointer"
                    >
                      <HardDriveDownload className="w-3.5 h-3.5" />
                      <span>
                        {isDifferentQualitySelected
                          ? `Save ${selectedOfflineLink.quality}`
                          : 'Save Offline'}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* Selectable Offline Quality Chips */}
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
                        key={`off_q_${opt.id}`}
                        type="button"
                        onClick={() => setSelectedOfflineIdx(idx)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-mono font-bold transition-colors cursor-pointer ${
                          active
                            ? 'bg-cv-emerald/22 border-cv-emerald text-cv-emerald'
                            : 'bg-cv-surface border-cv-glass-border text-white/75 hover:text-white hover:border-white/30'
                        }`}
                      >
                        <span>{opt.quality || `Server ${idx + 1}`}</span>
                        {sizeMatch && (
                          <span className="text-[10px] font-normal opacity-80">
                            {sizeMatch[1]}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {offlineRecord?.status === 'downloading' && (
                <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-cv-emerald transition-all duration-200"
                    style={{
                      width: `${
                        offlineRecord.totalBytes > 0
                          ? Math.min(
                              100,
                              Math.round(
                                (offlineRecord.downloadedBytes / offlineRecord.totalBytes) * 100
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

          {/* FULL DRAMA / ZIP PACK */}
          {(packLinks.length > 0 || packTargetEpisodes.length > 1) && (
            <div className="space-y-2.5 pt-2 border-t border-cv-glass-border">
              <div className="flex items-center justify-center gap-1.5">
                <Archive className="w-4 h-4 text-cv-emerald" />
                <h2 className="font-mono text-xs font-bold tracking-[0.2em] text-cv-emerald uppercase">
                  Complete Series / ZIP Pack
                </h2>
              </div>
              <div className="space-y-2">
                {packTargetEpisodes.length > 1 && (
                  <button
                    type="button"
                    disabled={isPreparingZip}
                    onClick={handleDownloadAllAsZip}
                    className="w-full text-left group flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-gradient-to-r from-[#0F2C24] to-[#121D2B] border border-cv-emerald/60 hover:border-cv-emerald transition-all cursor-pointer disabled:opacity-60"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-display font-bold text-sm text-white truncate">
                        {isPreparingZip
                          ? 'Preparing Complete Pack (.ZIP)…'
                          : seasons.length > 1
                            ? `Download Season ${selectedSeason} Pack (.ZIP)`
                            : 'Download All Episodes Pack (.ZIP)'}
                      </p>
                      <p className="text-xs text-cv-emerald/90 truncate mt-0.5">
                        Bundles all {packTargetEpisodes.length} episodes into one real .ZIP archive
                      </p>
                    </div>
                    <span className="w-9 h-9 rounded-xl bg-cv-emerald/20 group-hover:bg-cv-emerald/35 border border-cv-emerald/40 flex items-center justify-center text-cv-emerald shrink-0 transition-colors">
                      {isPreparingZip ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Download className="w-4 h-4" />
                      )}
                    </span>
                  </button>
                )}
                {packLinks.map((link) => {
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
                    : `${displayTitle} - Complete Pack - ${link.quality}.zip`;
                  const useCloudDownloader = Boolean(onOpenDownloadServer && isMlbdMirror);
                  const cloudHref = useCloudDownloader
                    ? buildDownloadServerHash({
                        token: mlbdToken || undefined,
                        title: `${displayTitle} (Complete Pack)`,
                        quality: link.quality,
                        sizeText: link.sizeText,
                        filename: packFileName,
                        path: detail?.path || path,
                        poster: displayPoster,
                      })
                    : link.url;
                  return (
                    <a
                      key={`dc_pack_${link.id}`}
                      href={cloudHref}
                      onClick={async (e) => {
                        if (useCloudDownloader && onOpenDownloadServer) {
                          e.preventDefault();
                          onOpenDownloadServer({
                            token: mlbdToken,
                            title: `${displayTitle} (Complete Pack)`,
                            quality: link.quality,
                            sizeText: link.sizeText,
                            filename: packFileName,
                            path: detail?.path || path,
                            poster: displayPoster,
                          });
                          return;
                        }
                        if (hasDesktopDm && !link.isGateway) {
                          e.preventDefault();
                          const res = await startDirectPcDownload({
                            url: link.url,
                            filename: packFileName,
                            title: `${displayTitle} (Complete Pack)`,
                            poster: displayPoster,
                            quality: link.quality,
                          });
                          onShowToast(
                            res.ok
                              ? `Added ${link.quality} pack to PC Download Manager`
                              : res.error || 'Could not start pack download'
                          );
                          return;
                        }
                        onShowToast(`Starting ${link.quality} ZIP pack download…`);
                      }}
                      className="group flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-gradient-to-r from-[#0F2420] to-[#121826] border border-cv-emerald/45 hover:border-cv-emerald transition-all"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-display font-bold text-sm text-white truncate">
                          {link.quality} · FULL PACK / ZIP
                        </p>
                        <p className="text-xs text-cv-emerald/85 truncate mt-0.5">
                          {[
                            'MovieStream BD Cloud Downloader',
                            link.sizeText,
                            link.audioLanguage,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <span className="w-9 h-9 rounded-xl bg-cv-emerald/15 group-hover:bg-cv-emerald/30 border border-cv-emerald/30 flex items-center justify-center text-cv-emerald shrink-0 transition-colors">
                        <ChevronRight className="w-4 h-4" />
                      </span>
                    </a>
                  );
                })}
              </div>
            </div>
          )}

          {/* DOWNLOAD LINKS — Mirror Links Only */}
          <div className="space-y-3 pt-2 border-t border-cv-glass-border">
            <h2 className="text-center font-mono text-xs font-bold tracking-[0.2em] text-cv-accent-red-light uppercase">
              Download Links
            </h2>

            {isLoadingMirrors && mirrorLinks.length === 0 ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-cv-text-muted">
                <Loader2 className="w-5 h-5 text-cv-accent-red animate-spin" />
                <span>Loading mirror links…</span>
              </div>
            ) : mirrorLinks.length === 0 ? (
              <div className="py-10 text-center rounded-2xl bg-cv-surface-elevated border border-cv-glass-border text-xs text-cv-text-muted">
                No direct download mirrors available for this {episodes.length > 1 ? 'episode' : 'title'} yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {mirrorLinks.map((link) => {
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
                    ? mirrorLinks.find(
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
                        title: displayTitle,
                        quality: link.quality,
                        sizeText: link.sizeText,
                        filename: link.filename,
                        path: detail?.path || path,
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
                    onClick={async (e) => {
                      if (useCloudDownloader && onOpenDownloadServer) {
                        e.preventDefault();
                        onOpenDownloadServer({
                          token: mlbdToken,
                          title: displayTitle,
                          quality: link.quality,
                          sizeText: link.sizeText,
                          filename: link.filename,
                          path: detail?.path || path,
                          poster: displayPoster,
                          fallbackMp4Url: fallbackMp4 || undefined,
                        });
                        return;
                      }
                      if (hasDesktopDm && !link.isGateway) {
                        e.preventDefault();
                        const res = await startDirectPcDownload({
                          url: link.url,
                          filename: link.filename,
                          title: displayTitle,
                          poster: displayPoster,
                          quality: link.quality,
                        });
                        onShowToast(
                          res.ok
                            ? `Added ${link.quality} download to PC Download Manager`
                            : res.error || 'Could not start PC download'
                        );
                        return;
                      }
                      onShowToast(
                        link.isGateway
                          ? `Opening ${link.quality} mirror…`
                          : `Starting ${link.quality} download…`
                      );
                    }}
                    className={`group flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl border transition-all ${
                      link.isFast
                        ? 'bg-gradient-to-r from-[#2D141C] to-[#1D1220] border-cv-accent-red/70 hover:border-cv-accent-red-light shadow-md shadow-red-950/35'
                        : 'bg-gradient-to-r from-[#22121B] to-[#171222] border-cv-accent-red/35 hover:border-cv-accent-red/75'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-display font-bold text-sm sm:text-[15px] text-white truncate">
                        {link.title}
                      </p>
                      <p className="text-xs text-cv-accent-red-light/85 truncate mt-0.5">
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
                    <span className="w-9 h-9 rounded-xl bg-white/5 group-hover:bg-cv-accent-red-deep/80 border border-white/10 flex items-center justify-center text-white/90 shrink-0 transition-colors">
                      {useCloudDownloader ? (
                        <ChevronRight className="w-4 h-4" />
                      ) : link.isGateway ? (
                        <ExternalLink className="w-4 h-4" />
                      ) : (
                        <Download className="w-4 h-4" />
                      )}
                    </span>
                  </a>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
