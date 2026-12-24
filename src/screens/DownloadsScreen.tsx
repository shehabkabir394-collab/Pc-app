import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Download,
  FileDown,
  FileUp,
  Heart,
  Pause,
  Play,
  Star,
  Trash2,
} from 'lucide-react';
import type { OfflineDownloadEntity, WatchlistEntity } from '../types/media';
import { formatFileSize, resolveApiUrl } from '../data/contentRules';
import { useAppStore } from '../data/store';
import { PcDownloadManager, usePcDownloadsSnapshot } from '../components/PcDownloadManager';

type SavedTab = 'all' | 'pc' | 'offline' | 'favorites' | 'watchLater';

interface DownloadsScreenProps {
  initialTab?: SavedTab;
  onOpenWatch: (path: string, title?: string, offlineId?: string) => void;
  onShowToast: (msg: string) => void;
}

export function DownloadsScreen({
  initialTab = 'all',
  onOpenWatch,
  onShowToast,
}: DownloadsScreenProps) {
  const {
    watchlist,
    offlineDownloads,
    toggleWatchlistFolder,
    removeWatchlist,
    exportWatchlistJson,
    importWatchlistJson,
    pauseDownload,
    resumeDownload,
    deleteDownload,
    clearAllDownloads,
  } = useAppStore();

  const [activeTab, setActiveTab] = useState<SavedTab>(initialTab);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pcSnapshot = usePcDownloadsSnapshot();

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const favorites = useMemo(
    () => watchlist.filter((w) => w.folder === 'favorites'),
    [watchlist]
  );
  const watchLater = useMemo(
    () => watchlist.filter((w) => w.folder !== 'favorites'),
    [watchlist]
  );

  const visibleWatchlist = useMemo(() => {
    if (activeTab === 'favorites') return favorites;
    if (activeTab === 'watchLater') return watchLater;
    return watchlist;
  }, [activeTab, favorites, watchLater, watchlist]);

  const handleExport = () => {
    const json = exportWatchlistJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'moviestreambd-watchlist.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onShowToast(`Exported ${watchlist.length} saved titles`);
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      onShowToast('Backup file is too large (max 5 MB)');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const count = importWatchlistJson(String(reader.result || ''));
        onShowToast(`Restored ${count} watchlist title${count === 1 ? '' : 's'}`);
      } catch {
        onShowToast('Invalid watchlist JSON backup file');
      }
    };
    reader.readAsText(file);
  };

  const tabs: ReadonlyArray<{ key: SavedTab; label: string; count?: number }> = [
    {
      key: 'all',
      label: 'All',
      count:
        watchlist.length +
        offlineDownloads.length +
        (pcSnapshot.isDesktopDmAvailable ? pcSnapshot.items.length : 0),
    },
    {
      key: 'pc',
      label: 'PC Downloads',
      count: pcSnapshot.isDesktopDmAvailable ? pcSnapshot.items.length : undefined,
    },
    { key: 'offline', label: 'Offline', count: offlineDownloads.length },
    { key: 'favorites', label: 'Favorites', count: favorites.length },
    { key: 'watchLater', label: 'Watch Later', count: watchLater.length },
  ];

  const showPcSection =
    activeTab === 'pc' || (activeTab === 'all' && pcSnapshot.isDesktopDmAvailable);
  const showOfflineSection = activeTab === 'all' || activeTab === 'offline';
  const showWatchlistSection = activeTab !== 'offline' && activeTab !== 'pc';

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 py-5 pb-12 space-y-5">
      {/* Header + Backup/Restore */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="w-1 h-5 rounded-full bg-cv-accent-red shrink-0" />
            <h1 className="font-display font-bold text-xl md:text-2xl text-white">
              {activeTab === 'pc' ? 'PC Download Manager' : 'My List & Downloads'}
            </h1>
          </div>
          <p className="text-xs text-cv-text-muted mt-0.5 pl-3">
            Stored locally in your browser with JSON backup support.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-semibold text-cv-text-primary cursor-pointer"
          >
            <FileDown className="w-3.5 h-3.5 text-cv-emerald" />
            Backup JSON
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-semibold text-cv-text-primary cursor-pointer"
          >
            <FileUp className="w-3.5 h-3.5 text-cv-accent-red-light" />
            Restore JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json,text/plain"
            onChange={handleImportFile}
            className="hidden"
          />
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
        {tabs.map((tab) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`px-3.5 py-2 rounded-full text-xs font-display font-bold border inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'bg-cv-accent-red-deep text-white border-cv-accent-red-light/50'
                  : 'bg-cv-surface text-cv-text-muted border-cv-glass-border hover:text-white'
              }`}
            >
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && (
                <span
                  className={`px-1.5 py-0.5 rounded-full font-mono text-[10px] tabular-nums ${
                    active ? 'bg-black/25 text-white' : 'bg-cv-surface-elevated text-cv-text-muted'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Native PC Download Manager Section */}
      {showPcSection && (
        <PcDownloadManager snapshot={pcSnapshot} onShowToast={onShowToast} />
      )}

      {/* Offline Downloads Section */}
      {showOfflineSection && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Download className="w-4 h-4 text-cv-emerald" />
              <h2 className="font-display font-bold text-base text-white">Offline Downloads</h2>
            </div>
            {offlineDownloads.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  await clearAllDownloads();
                  onShowToast('Cleared all offline downloads');
                }}
                className="text-xs font-semibold text-cv-accent-red-light hover:text-white cursor-pointer"
              >
                Clear All
              </button>
            )}
          </div>

          {offlineDownloads.length === 0 ? (
            <div className="p-6 rounded-2xl bg-cv-surface border border-cv-glass-border text-center space-y-1">
              <Download className="w-7 h-7 text-cv-text-muted mx-auto mb-1" />
              <p className="text-sm font-semibold text-white">No offline saves yet</p>
              <p className="text-xs text-cv-text-muted">
                Open any movie or episode and tap &ldquo;Save Offline&rdquo; to cache it in IndexedDB.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {offlineDownloads.map((item) => (
                <OfflineDownloadCard
                  key={item.id}
                  item={item}
                  onPlay={() => onOpenWatch(item.path, item.title, item.id)}
                  onPause={() => pauseDownload(item.id)}
                  onResume={() => resumeDownload(item.id)}
                  onDelete={async () => {
                    await deleteDownload(item.id);
                    onShowToast(`Removed "${item.title}" from offline saves`);
                  }}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* Watchlist Section */}
      {showWatchlistSection && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Bookmark className="w-4 h-4 text-cv-accent-red-light" />
            <h2 className="font-display font-bold text-base text-white">
              {activeTab === 'favorites'
                ? 'Favorites'
                : activeTab === 'watchLater'
                  ? 'Watch Later'
                  : 'Saved Watchlist'}
            </h2>
          </div>

          {visibleWatchlist.length === 0 ? (
            <div className="p-6 rounded-2xl bg-cv-surface border border-cv-glass-border text-center space-y-1">
              <Bookmark className="w-7 h-7 text-cv-text-muted mx-auto mb-1" />
              <p className="text-sm font-semibold text-white">No titles saved here</p>
              <p className="text-xs text-cv-text-muted">
                Tap &ldquo;My List&rdquo; on any spotlight banner or watch page to bookmark it.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {visibleWatchlist.map((item) => (
                <WatchlistItemCard
                  key={item.path}
                  item={item}
                  onOpen={() => onOpenWatch(item.path, item.title)}
                  onToggleFavorite={() => {
                    toggleWatchlistFolder(item.path);
                    onShowToast(
                      item.folder === 'favorites'
                        ? `Moved "${item.title}" to Watch Later`
                        : `Added "${item.title}" to Favorites`
                    );
                  }}
                  onRemove={() => {
                    removeWatchlist(item.path);
                    onShowToast(`Removed "${item.title}" from My List`);
                  }}
                />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function OfflineDownloadCard({
  item,
  onPlay,
  onPause,
  onResume,
  onDelete,
}: {
  item: OfflineDownloadEntity;
  onPlay: () => void;
  onPause: () => void;
  onResume: () => void;
  onDelete: () => void;
}) {
  const poster = resolveApiUrl(item.poster);
  const [imgErr, setImgErr] = useState(!poster);
  const pct =
    item.status === 'complete'
      ? 100
      : item.totalBytes > 0
        ? Math.min(100, Math.round((item.downloadedBytes / item.totalBytes) * 100))
        : 0;

  return (
    <div className="p-3 rounded-2xl bg-cv-surface border border-cv-glass-border flex gap-3">
      <div className="w-16 aspect-[2/3] rounded-xl overflow-hidden bg-cv-surface-elevated shrink-0">
        {!imgErr && poster ? (
          <img
            src={poster}
            alt={item.title}
            referrerPolicy="no-referrer"
            onError={() => setImgErr(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-[#7F1D1D] to-[#050711]">
            <Download className="w-5 h-5 text-white/70" />
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1 flex flex-col justify-between gap-2">
        <div>
          <p className="font-display font-bold text-sm text-white truncate">{item.title}</p>
          <p className="text-[11px] text-cv-text-muted truncate">
            {[item.quality, item.episodeLabel].filter(Boolean).join(' · ')}
          </p>
          <p className="font-mono text-[10px] text-cv-text-muted mt-0.5 tabular-nums">
            {item.status === 'complete'
              ? `Ready offline · ${formatFileSize(item.downloadedBytes) || 'Cached'}`
              : item.status === 'downloading'
                ? `Downloading ${pct}% · ${formatFileSize(item.downloadedBytes)} / ${formatFileSize(item.totalBytes) || '…'}`
                : item.status === 'paused'
                  ? `Paused · ${pct}%`
                  : item.errorMessage || 'Download interrupted'}
          </p>
        </div>

        {item.status !== 'complete' && (
          <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className={`h-full transition-all ${
                item.status === 'error' ? 'bg-amber-500' : 'bg-cv-accent-red'
              }`}
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </div>
        )}

        <div className="flex items-center gap-2">
          {item.status === 'complete' ? (
            <button
              type="button"
              onClick={onPlay}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-emerald/20 border border-cv-emerald/45 text-cv-emerald text-xs font-bold cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Play Offline
            </button>
          ) : item.status === 'downloading' ? (
            <button
              type="button"
              onClick={onPause}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border text-white text-xs font-semibold cursor-pointer"
            >
              <Pause className="w-3.5 h-3.5" />
              Pause
            </button>
          ) : (
            <button
              type="button"
              onClick={onResume}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/45 text-cv-accent-red-light text-xs font-bold cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Resume Download
            </button>
          )}

          <button
            type="button"
            onClick={onDelete}
            aria-label={`Delete ${item.title}`}
            className="ml-auto p-1.5 rounded-lg text-cv-text-muted hover:text-cv-accent-red-light hover:bg-cv-surface-elevated cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

function WatchlistItemCard({
  item,
  onOpen,
  onToggleFavorite,
  onRemove,
}: {
  item: WatchlistEntity;
  onOpen: () => void;
  onToggleFavorite: () => void;
  onRemove: () => void;
}) {
  const poster = resolveApiUrl(item.poster);
  const [imgErr, setImgErr] = useState(!poster);
  const isFav = item.folder === 'favorites';

  return (
    <div className="p-3 rounded-2xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong flex items-center gap-3 transition-colors">
      <button
        type="button"
        onClick={onOpen}
        className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
      >
        <div className="w-14 aspect-[2/3] rounded-xl overflow-hidden bg-cv-surface-elevated shrink-0">
          {!imgErr && poster ? (
            <img
              src={poster}
              alt={item.title}
              referrerPolicy="no-referrer"
              onError={() => setImgErr(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-[#7F1D1D] to-[#050711]">
              <Play className="w-4 h-4 text-white/75" />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-display font-bold text-sm text-white truncate">{item.title}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {item.typeBadge && (
              <span className="px-1.5 py-0.5 rounded bg-cv-surface-elevated font-mono text-[9px] font-bold text-cv-text-muted">
                {item.typeBadge.toUpperCase()}
              </span>
            )}
            {item.quality && (
              <span className="px-1.5 py-0.5 rounded bg-cv-emerald/15 font-mono text-[9px] font-bold text-cv-emerald">
                {item.quality.toUpperCase()}
              </span>
            )}
            {item.rating && item.rating !== '0' && (
              <span className="inline-flex items-center gap-0.5 font-mono text-[10px] text-white tabular-nums">
                <Star className="w-2.5 h-2.5 text-cv-gold fill-cv-gold" />
                {item.rating}
              </span>
            )}
          </div>
          <p className="text-[11px] text-cv-text-muted">
            {isFav ? 'Favorites' : 'Watch Later'}
          </p>
        </div>
      </button>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onToggleFavorite}
          aria-label={isFav ? 'Move to Watch Later' : 'Add to Favorites'}
          className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
            isFav
              ? 'text-cv-accent-red bg-cv-accent-red/15'
              : 'text-cv-text-muted hover:text-white hover:bg-cv-surface-elevated'
          }`}
        >
          <Heart className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${item.title}`}
          className="w-9 h-9 rounded-xl flex items-center justify-center text-cv-text-muted hover:text-cv-accent-red-light hover:bg-cv-surface-elevated transition-colors cursor-pointer"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
