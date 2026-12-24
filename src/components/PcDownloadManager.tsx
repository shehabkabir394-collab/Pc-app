import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Folder,
  FolderOpen,
  HardDrive,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  X,
  AlertCircle,
} from 'lucide-react';
import {
  formatFileSize,
  getDesktopDownloadManager,
  resolveApiUrl,
  type PcDownloadItem,
  type PcDownloadSnapshot,
} from '../data/contentRules';

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '';
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

function formatEta(receivedBytes: number, totalBytes: number, speedBps: number): string {
  if (!Number.isFinite(speedBps) || speedBps <= 0 || totalBytes <= receivedBytes) return '';
  const remainingSec = Math.ceil((totalBytes - receivedBytes) / speedBps);
  if (remainingSec < 60) return `${remainingSec}s left`;
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  if (mins < 60) return `${mins}m ${secs}s left`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m left`;
}

function sortDownloads(items: PcDownloadItem[]): PcDownloadItem[] {
  const rank: Record<PcDownloadItem['status'], number> = {
    downloading: 0,
    paused: 1,
    interrupted: 2,
    failed: 3,
    cancelled: 4,
    completed: 5,
  };
  return [...items].sort((a, b) => {
    const diff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
    if (diff !== 0) return diff;
    return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
  });
}

export function usePcDownloadsSnapshot() {
  const dm = getDesktopDownloadManager();
  const [snapshot, setSnapshot] = useState<PcDownloadSnapshot>({
    downloadDir: '',
    items: [],
  });
  const [loaded, setLoaded] = useState(!dm);

  useEffect(() => {
    if (!dm) {
      setLoaded(true);
      return;
    }
    let active = true;
    void dm
      .list()
      .then((snap) => {
        if (!active || !snap) return;
        setSnapshot({
          downloadDir: snap.downloadDir || '',
          items: Array.isArray(snap.items) ? snap.items : [],
        });
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });

    const unsub = dm.onUpdate((next) => {
      if (!active || !next) return;
      setSnapshot({
        downloadDir: next.downloadDir || '',
        items: Array.isArray(next.items) ? next.items : [],
      });
    });

    return () => {
      active = false;
      unsub?.();
    };
  }, [dm]);

  return {
    isDesktopDmAvailable: Boolean(dm),
    downloadDir: snapshot.downloadDir,
    items: snapshot.items,
    activeCount: snapshot.items.filter(
      (i) => i.status === 'downloading' || i.status === 'paused'
    ).length,
    loaded,
  };
}

interface PcDownloadManagerProps {
  snapshot: {
    isDesktopDmAvailable: boolean;
    downloadDir: string;
    items: PcDownloadItem[];
    loaded: boolean;
  };
  onShowToast: (msg: string) => void;
}

export function PcDownloadManager({ snapshot, onShowToast }: PcDownloadManagerProps) {
  const dm = getDesktopDownloadManager();
  const sortedItems = useMemo(() => sortDownloads(snapshot.items), [snapshot.items]);
  const hasFinishedItems = useMemo(
    () =>
      snapshot.items.some(
        (i) => i.status !== 'downloading' && i.status !== 'paused'
      ),
    [snapshot.items]
  );

  if (!snapshot.isDesktopDmAvailable || !dm) {
    return (
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <HardDrive className="w-4 h-4 text-cv-accent-red-light" />
          <h2 className="font-display font-bold text-base text-white">PC Download Manager</h2>
        </div>

        <div className="p-5 rounded-2xl bg-cv-surface border border-cv-glass-border space-y-4">
          <div className="flex items-start gap-3">
            <span className="w-10 h-10 rounded-xl bg-cv-accent-red/15 border border-cv-accent-red/35 flex items-center justify-center text-cv-accent-red-light shrink-0">
              <Download className="w-5 h-5" />
            </span>
            <div className="space-y-1 min-w-0">
              <p className="font-display font-bold text-sm text-white">
                Direct download to Windows &amp; Linux PC
              </p>
              <p className="text-xs text-cv-text-muted leading-relaxed">
                In your browser, clicking <span className="text-white font-semibold">Download Now</span> on any movie or episode saves the video directly into your computer&apos;s <span className="text-white font-semibold">Downloads</span> folder. Press <span className="font-mono text-white">Ctrl+J</span> to check browser download progress.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px] text-cv-text-muted">
            <div className="p-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border">
              <p className="font-semibold text-white mb-0.5">1. Choose quality</p>
              <p>Open any movie or series and click Download, then pick a server.</p>
            </div>
            <div className="p-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border">
              <p className="font-semibold text-white mb-0.5">2. Click Download Now</p>
              <p>Saves MP4/MKV/ZIP straight to your PC Downloads folder.</p>
            </div>
            <div className="p-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border">
              <p className="font-semibold text-white mb-0.5">3. Built-in queue on Desktop</p>
              <p>Install the Windows (.exe) or Linux (.AppImage/.deb) app for pause, resume, speed &amp; folder control.</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <a
              href="/downloads"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-cv-accent-red text-white text-xs font-display font-bold transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              Get Desktop App (Win / Linux)
            </a>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <HardDrive className="w-4 h-4 text-cv-emerald" />
          <h2 className="font-display font-bold text-base text-white">PC Download Manager</h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              const res = await dm.chooseDir();
              if (res?.ok) {
                onShowToast(`Download folder updated: ${res.downloadDir}`);
              } else if (res?.error) {
                onShowToast(res.error);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-semibold text-cv-text-primary cursor-pointer"
          >
            <Folder className="w-3.5 h-3.5 text-cv-accent-red-light" />
            Change Folder
          </button>
          <button
            type="button"
            onClick={async () => {
              const res = await dm.openDir();
              if (!res?.ok && res?.error) {
                onShowToast(res.error);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-semibold text-cv-text-primary cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-cv-emerald" />
            Open Folder
          </button>
          {hasFinishedItems && (
            <button
              type="button"
              onClick={async () => {
                await dm.clearCompleted();
                onShowToast('Cleared finished downloads from list');
              }}
              className="text-xs font-semibold text-cv-accent-red-light hover:text-white cursor-pointer px-1"
            >
              Clear Finished
            </button>
          )}
        </div>
      </div>

      {snapshot.downloadDir && (
        <div className="px-3.5 py-2 rounded-xl bg-cv-surface/70 border border-cv-glass-border flex items-center gap-2 text-[11px] text-cv-text-muted">
          <FolderOpen className="w-3.5 h-3.5 text-cv-emerald shrink-0" />
          <span className="truncate font-mono" title={snapshot.downloadDir}>
            Saving to: {snapshot.downloadDir}
          </span>
        </div>
      )}

      {!snapshot.loaded ? (
        <div className="p-6 rounded-2xl bg-cv-surface border border-cv-glass-border text-center text-xs text-cv-text-muted">
          Loading downloads…
        </div>
      ) : sortedItems.length === 0 ? (
        <div className="p-6 rounded-2xl bg-cv-surface border border-cv-glass-border text-center space-y-1">
          <Download className="w-7 h-7 text-cv-text-muted mx-auto mb-1" />
          <p className="text-sm font-semibold text-white">No PC downloads yet</p>
          <p className="text-xs text-cv-text-muted">
            Click &ldquo;Download Now&rdquo; on any movie or episode to save it directly to your PC with pause &amp; resume support.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {sortedItems.map((item) => (
            <PcDownloadRow
              key={item.id}
              item={item}
              onPause={async () => {
                const res = await dm.pause(item.id);
                if (!res?.ok && res?.error) onShowToast(res.error);
              }}
              onResume={async () => {
                const res = await dm.resume(item.id);
                if (!res?.ok && res?.error) onShowToast(res.error);
                else if (res?.mode === 'restarted') onShowToast(`Restarted "${item.title}"`);
              }}
              onCancel={async () => {
                await dm.cancel(item.id);
                onShowToast(`Cancelled "${item.title}"`);
              }}
              onOpenFile={async () => {
                const res = await dm.openFile(item.id);
                if (!res?.ok) onShowToast(res?.error || 'Could not open file');
              }}
              onShowInFolder={async () => {
                const res = await dm.showInFolder(item.id);
                if (!res?.ok) onShowToast(res?.error || 'Could not open folder');
              }}
              onRemove={async (deleteFile) => {
                await dm.remove(item.id, deleteFile);
                onShowToast(
                  deleteFile
                    ? `Deleted "${item.filename}" from PC`
                    : `Removed "${item.title}" from list`
                );
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function PcDownloadRow({
  item,
  onPause,
  onResume,
  onCancel,
  onOpenFile,
  onShowInFolder,
  onRemove,
}: {
  item: PcDownloadItem;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onOpenFile: () => void;
  onShowInFolder: () => void;
  onRemove: (deleteFile: boolean) => void;
}) {
  const poster = resolveApiUrl(item.poster || '');
  const [imgErr, setImgErr] = useState(!poster);

  const pct =
    item.status === 'completed'
      ? 100
      : item.totalBytes > 0
        ? Math.min(100, Math.round((item.receivedBytes / item.totalBytes) * 100))
        : 0;
  const speedText = item.status === 'downloading' ? formatSpeed(item.speedBps) : '';
  const etaText =
    item.status === 'downloading'
      ? formatEta(item.receivedBytes, item.totalBytes, item.speedBps)
      : '';

  const statusMeta = (() => {
    switch (item.status) {
      case 'downloading':
        return { label: 'Downloading', cls: 'text-cv-emerald bg-cv-emerald/15 border-cv-emerald/35' };
      case 'paused':
        return { label: 'Paused', cls: 'text-amber-300 bg-amber-500/15 border-amber-500/35' };
      case 'completed':
        return { label: 'Completed', cls: 'text-cv-emerald bg-cv-emerald/15 border-cv-emerald/35' };
      case 'cancelled':
        return { label: 'Cancelled', cls: 'text-cv-text-muted bg-white/5 border-white/15' };
      case 'interrupted':
        return { label: 'Interrupted', cls: 'text-amber-300 bg-amber-500/15 border-amber-500/35' };
      default:
        return { label: 'Failed', cls: 'text-cv-accent-red-light bg-cv-accent-red/15 border-cv-accent-red/35' };
    }
  })();

  const sizeSummary = (() => {
    const rec = formatFileSize(item.receivedBytes) || '0 B';
    const tot = item.totalBytes > 0 ? formatFileSize(item.totalBytes) : '';
    if (item.status === 'completed') return tot || rec;
    if (tot) return `${rec} / ${tot} (${pct}%)`;
    return rec;
  })();

  return (
    <div className="p-3.5 rounded-2xl bg-cv-surface border border-cv-glass-border flex gap-3.5">
      <div className="w-14 sm:w-16 aspect-[2/3] rounded-xl overflow-hidden bg-cv-surface-elevated shrink-0">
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
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-display font-bold text-sm text-white truncate max-w-full">
              {item.title}
            </p>
            {item.quality && (
              <span className="px-1.5 py-0.5 rounded bg-cv-surface-elevated border border-cv-glass-border font-mono text-[9px] font-bold text-white/90">
                {item.quality.toUpperCase()}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono text-[9px] font-bold ${statusMeta.cls}`}
            >
              {item.status === 'completed' && <CheckCircle2 className="w-2.5 h-2.5" />}
              {(item.status === 'failed' || item.status === 'interrupted') && (
                <AlertCircle className="w-2.5 h-2.5" />
              )}
              {statusMeta.label}
            </span>
          </div>

          <p className="font-mono text-[10px] text-cv-text-dim truncate" title={item.savePath}>
            {item.filename}
          </p>

          <p className="font-mono text-[11px] text-cv-text-muted tabular-nums">
            {[sizeSummary, speedText, etaText].filter(Boolean).join(' · ')}
          </p>
          {item.error && (item.status === 'failed' || item.status === 'interrupted') && (
            <p className="text-[11px] text-amber-300/90">{item.error}</p>
          )}
        </div>

        {(item.status === 'downloading' || item.status === 'paused' || item.status === 'interrupted') && (
          <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${
                item.status === 'paused' || item.status === 'interrupted'
                  ? 'bg-amber-400'
                  : item.totalBytes <= 0
                    ? 'bg-cv-emerald animate-pulse w-1/3'
                    : 'bg-cv-emerald'
              }`}
              style={
                item.totalBytes > 0
                  ? { width: `${Math.max(2, pct)}%` }
                  : undefined
              }
            />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {item.status === 'downloading' && (
            <>
              <button
                type="button"
                onClick={onPause}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-white/30 text-white text-xs font-semibold cursor-pointer"
              >
                <Pause className="w-3.5 h-3.5" />
                Pause
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-cv-accent-red/50 text-cv-text-muted hover:text-cv-accent-red-light text-xs font-semibold cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Cancel
              </button>
            </>
          )}

          {item.status === 'paused' && (
            <>
              <button
                type="button"
                onClick={onResume}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-emerald/20 border border-cv-emerald/45 text-cv-emerald text-xs font-bold cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Resume
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-cv-accent-red/50 text-cv-text-muted hover:text-cv-accent-red-light text-xs font-semibold cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Cancel
              </button>
            </>
          )}

          {item.status === 'completed' && (
            <>
              <button
                type="button"
                onClick={onOpenFile}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-emerald/20 border border-cv-emerald/45 text-cv-emerald text-xs font-bold cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open File
              </button>
              <button
                type="button"
                onClick={onShowInFolder}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border hover:border-white/30 text-white text-xs font-semibold cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Show in Folder
              </button>
              <button
                type="button"
                onClick={() => onRemove(false)}
                title="Remove from list (keep file)"
                className="ml-auto p-1.5 rounded-lg text-cv-text-muted hover:text-white hover:bg-cv-surface-elevated cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onRemove(true)}
                title="Delete file from PC"
                aria-label={`Delete ${item.filename} from PC`}
                className="p-1.5 rounded-lg text-cv-text-muted hover:text-cv-accent-red-light hover:bg-cv-surface-elevated cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          )}

          {(item.status === 'interrupted' || item.status === 'failed' || item.status === 'cancelled') && (
            <>
              <button
                type="button"
                onClick={onResume}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/45 text-cv-accent-red-light text-xs font-bold cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Retry
              </button>
              <button
                type="button"
                onClick={() => onRemove(false)}
                aria-label={`Remove ${item.title}`}
                className="ml-auto p-1.5 rounded-lg text-cv-text-muted hover:text-cv-accent-red-light hover:bg-cv-surface-elevated cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
