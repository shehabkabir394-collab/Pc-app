import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  HardDrive,
  HardDriveDownload,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import {
  formatFileSize,
  getDesktopDownloadManager,
  resolveEndpointUrl,
  sanitizeMediaUrl,
  startDirectPcDownload,
} from '../data/contentRules';
import { buildDownloadId } from '../data/offlineDownloadManager';
import { useAppStore } from '../data/store';

interface DownloadServerOption {
  id: string;
  name: string;
  badge: string;
  subtitle: string;
  url: string;
  isDirect: boolean;
  supportsResume: boolean;
  ext: string;
}

interface DownloadServerScreenProps {
  token: string;
  title: string;
  quality: string;
  sizeText?: string;
  filename: string;
  path?: string;
  poster?: string;
  fallbackMp4Url?: string;
  onBack: () => void;
  onPlayOffline?: (path: string, title: string, offlineId: string) => void;
  onOpenPcDownloads?: () => void;
  onShowToast: (msg: string) => void;
}

export function DownloadServerScreen({
  token,
  title,
  quality,
  sizeText = '',
  filename,
  path = '',
  poster = '',
  fallbackMp4Url = '',
  onBack,
  onPlayOffline,
  onOpenPcDownloads,
  onShowToast,
}: DownloadServerScreenProps) {
  const { offlineDownloads, startOrResumeDownload, pauseDownload, resumeDownload } = useAppStore();
  const hasDesktopDm = Boolean(getDesktopDownloadManager());
  const [queuedOnPc, setQueuedOnPc] = useState(false);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [servers, setServers] = useState<DownloadServerOption[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [resolvedName, setResolvedName] = useState(filename || title);
  const [resolvedSize, setResolvedSize] = useState(sizeText);
  const [resolvedQuality, setResolvedQuality] = useState(quality || 'HD');
  const [resolvedFormat, setResolvedFormat] = useState('MP4');
  const [refreshTick, setRefreshTick] = useState(0);
  const [posterFailed, setPosterFailed] = useState(false);

  const safeFallbackMp4 = useMemo(() => sanitizeMediaUrl(fallbackMp4Url), [fallbackMp4Url]);

  const loadServers = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');

    const combined: DownloadServerOption[] = [];
    let hadFetchError = false;

    if (token) {
      try {
        const qs = new URLSearchParams({ t: token });
        if (filename) qs.set('filename', filename);
        const endpoint = resolveEndpointUrl(`/api/mlbd/servers?${qs.toString()}`);
        const resp = await fetch(endpoint, { headers: { Accept: 'application/json' } });
        const data = (await resp.json()) as {
          ok?: boolean;
          fileName?: string;
          fileSize?: string;
          qualityBadge?: string;
          format?: string;
          servers?: DownloadServerOption[];
          error?: string;
        };

        if (data.fileName) setResolvedName(data.fileName);
        if (data.fileSize) setResolvedSize(data.fileSize);
        if (data.qualityBadge) setResolvedQuality(data.qualityBadge);
        if (data.format) setResolvedFormat(data.format);

        if (Array.isArray(data.servers)) {
          data.servers.forEach((srv) => {
            const safeUrl = sanitizeMediaUrl(srv.url);
            if (!safeUrl) return;
            combined.push({ ...srv, url: safeUrl });
          });
        }
      } catch {
        hadFetchError = true;
        setErrorMsg('Could not reach download servers right now. Try refreshing.');
      }
    }

    if (safeFallbackMp4 && !combined.some((s) => s.url === safeFallbackMp4)) {
      const isPrimary = combined.length === 0;
      const extMatch = safeFallbackMp4.match(/\.(mkv|webm|mov|mp4)(?:$|\?)/i);
      const ext = (extMatch?.[1] || 'mp4').toUpperCase();
      combined.push({
        id: 'srv_direct_mp4',
        name: isPrimary
          ? 'MovieStream BD Fast Server (Server 1)'
          : 'MovieStream BD Backup MP4 Server',
        badge: isPrimary ? 'FASTEST · RESUME' : 'DIRECT MP4 · RESUME',
        subtitle: isPrimary
          ? 'High-speed direct download with pause & resume support (1DM / ADM / Browser)'
          : 'Built-in HD Direct MP4 stream with pause & resume support',
        url: safeFallbackMp4,
        isDirect: true,
        supportsResume: true,
        ext,
      });
    }

    setServers(combined);
    setSelectedId((prev) =>
      prev && combined.some((s) => s.id === prev) ? prev : combined[0]?.id || ''
    );
    setLoading(false);

    if (combined.length === 0 && !hadFetchError) {
      setErrorMsg('No direct download servers responded for this quality yet.');
    }
  }, [token, filename, safeFallbackMp4]);

  useEffect(() => {
    void loadServers();
  }, [loadServers, refreshTick]);

  const activeServer = useMemo(
    () => servers.find((s) => s.id === selectedId) || servers[0] || null,
    [servers, selectedId]
  );

  const downloadFilename = useMemo(() => {
    const rawBase = (resolvedName || filename || title || 'MovieStreamBD-Video')
      .replace(/movielink\s*bd(?:\.[a-z]{2,10})?\s*[-–:|]?\s*/gi, '')
      .trim();
    const branded = /^moviestream\s*bd/i.test(rawBase) ? rawBase : `MovieStreamBD - ${rawBase}`;
    if (/\.(zip|rar|7z|mkv|webm|mov|avi|m4v|mp4)$/i.test(branded)) return branded;
    const extHint = (activeServer?.ext || resolvedFormat || '').toLowerCase().replace(/^\./, '');
    const ext = /^(zip|rar|7z|mkv|webm|mov|avi|m4v|mp4)$/.test(extHint)
      ? extHint
      : /complete\s*pack/i.test(`${title} ${filename}`)
        ? 'zip'
        : 'mp4';
    return `${branded}.${ext}`;
  }, [resolvedName, filename, title, activeServer?.ext, resolvedFormat]);

  const fullDownloadUrl = useMemo(() => {
    if (!activeServer) return '';
    try {
      const u = new URL(activeServer.url, window.location.origin);
      u.searchParams.set('dl', '1');
      u.searchParams.set('download', '1');
      u.searchParams.set('filename', downloadFilename);
      return u.origin === window.location.origin ? `${u.pathname}${u.search}` : u.href;
    } catch {
      return activeServer.url;
    }
  }, [activeServer, downloadFilename]);

  const copyableUrl = useMemo(() => {
    if (!fullDownloadUrl) return '';
    try {
      return new URL(fullDownloadUrl, window.location.origin).toString();
    } catch {
      return fullDownloadUrl;
    }
  }, [fullDownloadUrl]);

  const isArchiveFile = useMemo(
    () =>
      /^(ZIP|RAR|7Z)$/i.test(resolvedFormat) ||
      /\.(zip|rar|7z)(?:$|\?)/i.test(downloadFilename) ||
      /\.(zip|rar|7z)$/i.test(activeServer?.ext || '') ||
      /^(zip|rar|7z)$/i.test(activeServer?.ext || '') ||
      (/complete\s*pack/i.test(`${title} ${filename}`) && !/\.(mp4|mkv|webm|mov)$/i.test(downloadFilename)),
    [resolvedFormat, downloadFilename, activeServer?.ext, title, filename]
  );

  const offlineId = useMemo(
    () => (path && !isArchiveFile ? buildDownloadId(`${path}#${resolvedQuality}`, 0, 0) : ''),
    [path, resolvedQuality, isArchiveFile]
  );
  const offlineRecord = useMemo(
    () => (offlineId ? offlineDownloads.find((d) => d.id === offlineId) : undefined),
    [offlineDownloads, offlineId]
  );

  const handleCopyLink = async () => {
    if (!copyableUrl) return;
    try {
      await navigator.clipboard.writeText(copyableUrl);
      onShowToast('Direct MovieStream BD download link copied!');
    } catch {
      onShowToast('Could not copy link in this browser');
    }
  };

  const handleSaveOffline = () => {
    if (!activeServer || !offlineId) return;
    if (offlineRecord?.status === 'downloading') {
      pauseDownload(offlineRecord.id);
    }
    startOrResumeDownload({
      id: offlineId,
      path: path || downloadFilename,
      title: title || downloadFilename,
      poster,
      quality: resolvedQuality || 'HD',
      episodeLabel: resolvedFormat || 'MP4',
      season: 0,
      episode: 0,
      sourceUrl: fullDownloadUrl,
    });
    onShowToast(`Saving ${resolvedQuality} offline inside MovieStream BD…`);
  };

  return (
    <div className="max-w-3xl mx-auto px-4 md:px-6 py-4 pb-16 space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-cv-text-muted hover:text-white transition-colors cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Back</span>
      </button>

      <div className="rounded-3xl bg-cv-surface/94 border border-cv-glass-border p-4 sm:p-6 space-y-5 shadow-2xl shadow-black/60">
        {/* MovieStream BD Cloud Downloader Header */}
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-cv-glass-border/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/images/moviestreambd-logo.svg"
              alt="MovieStream BD"
              className="w-9 h-9 rounded-xl border border-cv-accent-red/40 shrink-0"
            />
            <div className="min-w-0">
              <p className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-cv-accent-red-light">
                MovieStream BD Cloud Downloader
              </p>
              <p className="text-xs text-cv-text-muted truncate">
                Select a download server right inside your app
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-cv-emerald/15 border border-cv-emerald/35 font-mono text-[10px] font-bold text-cv-emerald shrink-0">
            <ShieldCheck className="w-3.5 h-3.5" />
            AD-FREE
          </span>
        </div>

        {/* File Info Card */}
        <div className="flex items-center gap-3.5">
          {poster && !posterFailed && (
            <div className="w-14 sm:w-16 aspect-[2/3] rounded-xl overflow-hidden bg-cv-surface-elevated border border-white/15 shrink-0">
              <img
                src={poster}
                alt={title}
                referrerPolicy="no-referrer"
                onError={() => setPosterFailed(true)}
                className="w-full h-full object-cover"
              />
            </div>
          )}
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="font-display font-extrabold text-base sm:text-lg text-white leading-snug line-clamp-2">
              {title || downloadFilename}
            </h1>
            <p className="font-mono text-[11px] text-cv-text-muted break-all line-clamp-2">
              {downloadFilename}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {resolvedQuality && (
                <span className="px-2 py-0.5 rounded-md bg-cv-accent-red/20 border border-cv-accent-red/40 font-mono text-[10px] font-bold text-cv-accent-red-light">
                  {resolvedQuality}
                </span>
              )}
              {resolvedSize && (
                <span className="px-2 py-0.5 rounded-md bg-cv-surface-elevated border border-cv-glass-border font-mono text-[10px] font-bold text-white">
                  {resolvedSize}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-md bg-cv-emerald/15 border border-cv-emerald/35 font-mono text-[10px] font-bold text-cv-emerald">
                {activeServer?.ext || resolvedFormat || 'MP4'}
              </span>
            </div>
          </div>
        </div>

        {/* Server Selection List */}
        <div className="space-y-3 pt-2 border-t border-cv-glass-border/80">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-cv-accent-red-light" />
              <h2 className="font-display font-bold text-sm text-white">
                Select Download Server
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setRefreshTick((n) => n + 1)}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cv-surface-elevated border border-cv-glass-border text-[11px] font-semibold text-cv-text-muted hover:text-white transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {loading ? (
            <div className="py-10 rounded-2xl bg-cv-surface-elevated/70 border border-cv-glass-border flex flex-col items-center justify-center gap-2.5 text-center">
              <Loader2 className="w-7 h-7 text-cv-accent-red animate-spin" />
              <p className="text-xs font-semibold text-white">
                Preparing MovieStream BD download servers…
              </p>
              <p className="text-[11px] text-cv-text-muted">
                No ads, no external redirects — fetching direct links
              </p>
            </div>
          ) : servers.length === 0 ? (
            <div className="py-8 px-4 rounded-2xl bg-cv-surface-elevated border border-cv-glass-border text-center space-y-3">
              <p className="text-xs text-cv-text-muted">
                {errorMsg || 'No servers available for this quality right now.'}
              </p>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setRefreshTick((n) => n + 1)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white text-xs font-bold cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Try Again</span>
                </button>
                <button
                  type="button"
                  onClick={onBack}
                  className="px-4 py-2 rounded-xl bg-cv-surface border border-cv-glass-border text-white/85 hover:text-white text-xs font-semibold cursor-pointer"
                >
                  Choose Another Quality
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {servers.map((srv, idx) => {
                const isSelected = srv.id === activeServer?.id;
                return (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() => setSelectedId(srv.id)}
                    className={`w-full text-left flex items-center justify-between gap-3 p-3.5 sm:p-4 rounded-2xl border transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-gradient-to-r from-[#2D141C] to-[#122026] border-cv-emerald/75 shadow-lg shadow-emerald-950/30'
                        : 'bg-cv-surface-elevated border-cv-glass-border hover:border-cv-accent-red/50'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <span
                        className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                          isSelected
                            ? 'bg-cv-emerald/20 border-cv-emerald text-cv-emerald'
                            : 'bg-cv-surface border-white/10 text-cv-accent-red-light'
                        }`}
                      >
                        {idx === 0 ? <Zap className="w-4 h-4" /> : <Server className="w-4 h-4" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-display font-bold text-sm text-white truncate">
                            {srv.name}
                          </p>
                          <span className="px-1.5 py-0.5 rounded bg-cv-emerald/15 border border-cv-emerald/35 font-mono text-[9px] font-bold text-cv-emerald">
                            {srv.badge}
                          </span>
                        </div>
                        <p className="text-[11px] text-cv-text-muted truncate mt-0.5">
                          {srv.subtitle}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`w-6 h-6 rounded-full border flex items-center justify-center shrink-0 ${
                        isSelected
                          ? 'bg-cv-emerald border-cv-emerald text-[#050711]'
                          : 'border-white/25 bg-transparent'
                      }`}
                    >
                      {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Selected Server Action Buttons */}
        {activeServer && !loading && (
          <div className="space-y-2.5 pt-2 border-t border-cv-glass-border/80">
            <a
              href={fullDownloadUrl}
              download={downloadFilename}
              onClick={async (e) => {
                if (!hasDesktopDm) {
                  onShowToast(`Downloading directly to your PC Downloads folder…`);
                  return;
                }
                e.preventDefault();
                const res = await startDirectPcDownload({
                  url: fullDownloadUrl,
                  filename: downloadFilename,
                  title: title || downloadFilename,
                  poster,
                  quality: resolvedQuality || 'HD',
                });
                if (res.ok) {
                  setQueuedOnPc(true);
                  onShowToast(`Added "${title || downloadFilename}" to PC Download Manager`);
                } else {
                  onShowToast(res.error || 'Could not start PC download');
                }
              }}
              className="w-full h-12 rounded-2xl bg-gradient-to-r from-[#EF4444] to-[#DC2626] hover:from-[#F87171] hover:to-[#EF4444] text-white font-display font-extrabold text-sm flex items-center justify-center gap-2 shadow-lg shadow-red-950/50 transition-all"
            >
              <Download className="w-4 h-4" />
              <span>
                {hasDesktopDm ? 'Download to PC' : 'Download Now'} {resolvedSize ? `(${resolvedSize})` : ''}
              </span>
            </a>

            {queuedOnPc && onOpenPcDownloads && (
              <button
                type="button"
                onClick={onOpenPcDownloads}
                className="w-full h-10 rounded-xl bg-cv-emerald/15 border border-cv-emerald/45 hover:bg-cv-emerald/25 text-cv-emerald text-xs font-display font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>Open PC Download Manager</span>
              </button>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              {offlineId && (
                offlineRecord?.status === 'downloading' ? (
                  <button
                    type="button"
                    onClick={() => pauseDownload(offlineRecord.id)}
                    className="h-11 rounded-xl bg-cv-surface-elevated border border-cv-glass-border text-xs font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    <span>Pause Offline</span>
                  </button>
                ) : offlineRecord?.status === 'complete' && onPlayOffline ? (
                  <button
                    type="button"
                    onClick={() => onPlayOffline(path, title || downloadFilename, offlineRecord.id)}
                    className="h-11 rounded-xl bg-cv-emerald/20 border border-cv-emerald/45 text-xs font-bold text-cv-emerald flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Play Offline</span>
                  </button>
                ) : offlineRecord?.status === 'paused' || offlineRecord?.status === 'error' ? (
                  <button
                    type="button"
                    onClick={() => resumeDownload(offlineRecord.id)}
                    className="h-11 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/45 text-xs font-bold text-cv-accent-red-light flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{offlineRecord.status === 'error' ? 'Retry Offline' : 'Resume Offline'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSaveOffline}
                    className="h-11 rounded-xl bg-cv-emerald/15 border border-cv-emerald/40 hover:bg-cv-emerald/25 text-xs font-bold text-cv-emerald flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <HardDriveDownload className="w-3.5 h-3.5" />
                    <span>Save Offline</span>
                  </button>
                )
              )}

              <button
                type="button"
                onClick={handleCopyLink}
                className={`h-11 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-white/30 text-xs font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  !offlineId ? 'col-span-2' : ''
                }`}
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Link (1DM / ADM)</span>
              </button>
            </div>

            {offlineRecord?.status === 'downloading' && (
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between text-[11px] font-mono text-cv-text-muted">
                  <span>Saving inside MovieStream BD…</span>
                  <span>
                    {formatFileSize(offlineRecord.downloadedBytes)} /{' '}
                    {formatFileSize(offlineRecord.totalBytes) || '…'}
                  </span>
                </div>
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
              </div>
            )}

            <p className="text-[11px] text-cv-text-muted text-center pt-1">
              {isArchiveFile
                ? 'Extract this ZIP archive after downloading directly to your PC.'
                : hasDesktopDm
                  ? 'Saves straight to your PC folder with pause, resume, speed & folder controls inside Download Manager.'
                  : 'Saves directly to your PC Downloads folder (press Ctrl+J in your browser to track progress).'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
