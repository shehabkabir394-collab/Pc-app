import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import type { CatalogPageData, MediaItem, StreamingPlatform } from '../types/media';
import { MovieApiService } from '../data/apiService';
import { resolveApiUrl, streamingPlatforms } from '../data/contentRules';
import { useAppStore } from '../data/store';
import { MoviePosterCard } from '../components/MovieComponents';

interface PlatformScreenProps {
  platformName: string;
  onSwitchPlatform: (name: string) => void;
  onOpenWatch: (item: MediaItem) => void;
}

function PlatformLogoIcon({
  platform,
  sizeClass = 'w-5 h-5',
}: {
  platform?: StreamingPlatform;
  sizeClass?: string;
}) {
  const src = resolveApiUrl(platform?.logoUrl || '');
  const [failed, setFailed] = useState(!src);

  useEffect(() => {
    setFailed(!src);
  }, [src]);

  if (!platform) return null;

  if (!failed && src) {
    return (
      <img
        src={src}
        alt={platform.name}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${sizeClass} object-contain rounded shrink-0`}
      />
    );
  }
  return (
    <span
      className={`${sizeClass} rounded bg-cv-surface-elevated border border-white/15 inline-flex items-center justify-center font-mono text-[9px] font-bold text-cv-accent-red-light shrink-0`}
    >
      {platform.shortCode}
    </span>
  );
}

export function PlatformScreen({
  platformName,
  onSwitchPlatform,
  onOpenWatch,
}: PlatformScreenProps) {
  const { prefs, effectiveFamilySafe } = useAppStore();
  const kidsMode = Boolean(prefs.kidsMode);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CatalogPageData | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const activePlatform = streamingPlatforms.find(
    (p) => p.name.toLowerCase() === platformName.toLowerCase()
  );

  useEffect(() => {
    setPage(1);
  }, [platformName]);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    MovieApiService.getPlatformCatalog(platformName, page, effectiveFamilySafe, kidsMode).then((res) => {
      if (active) {
        setData(res);
        setIsLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [platformName, page, effectiveFamilySafe, kidsMode]);

  return (
    <div className="px-4 md:px-6 py-5 pb-12 space-y-5">
      <div>
        <div className="flex items-center gap-2.5">
          {activePlatform ? (
            <div className="w-8 h-8 rounded-lg bg-cv-surface-elevated border border-white/10 flex items-center justify-center overflow-hidden shrink-0">
              <PlatformLogoIcon platform={activePlatform} sizeClass="w-6 h-6" />
            </div>
          ) : (
            <span className="w-1 h-5 rounded-full bg-cv-accent-red shrink-0" />
          )}
          <h1 className="font-display font-bold text-xl md:text-2xl text-white">
            {platformName} Movies &amp; Series
          </h1>
        </div>
        <p className="text-xs text-cv-text-muted mt-0.5 pl-3 tabular-nums">
          {data
            ? `${data.totalCount.toLocaleString()} titles · Page ${data.page}/${data.totalPages}`
            : 'Loading platform catalog…'}
        </p>
      </div>

      {/* Platform switcher chips */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
        {streamingPlatforms.map((plat) => {
          const active = plat.name.toLowerCase() === platformName.toLowerCase();
          return (
            <button
              key={plat.name}
              type="button"
              onClick={() => onSwitchPlatform(plat.name)}
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-display font-bold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-cv-accent-red-deep text-white border-cv-accent-red-light/50'
                  : 'bg-cv-surface text-cv-text-muted border-cv-glass-border hover:text-white hover:border-cv-glass-border-strong'
              }`}
            >
              <PlatformLogoIcon platform={plat} sizeClass="w-4 h-4" />
              <span>{plat.name}</span>
            </button>
          );
        })}
      </div>

      {isLoading ? (
        <div className="py-24 flex items-center justify-center">
          <Loader2 className="w-7 h-7 text-cv-accent-red animate-spin" />
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="py-20 rounded-2xl bg-cv-surface border border-cv-glass-border text-center text-sm text-cv-text-muted">
          No titles currently indexed for {platformName}.
        </div>
      ) : (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4">
          {data.items.map((item) => (
            <MoviePosterCard
              key={`${item.path}_${item.id}`}
              item={item}
              onClick={() => onOpenWatch(item)}
            />
          ))}
        </div>
      )}

      {data && data.totalPages > 1 && (
        <div className="pt-4 flex items-center justify-center gap-3">
          <button
            type="button"
            disabled={page <= 1 || isLoading}
            onClick={() => {
              setPage((p) => Math.max(1, p - 1));
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="inline-flex items-center gap-1 px-4 py-2 rounded-xl bg-cv-surface border border-cv-glass-border text-xs font-display font-bold text-white disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            Previous
          </button>
          <span className="font-mono text-xs text-cv-text-muted tabular-nums">
            Page {data.page} / {data.totalPages}
          </span>
          <button
            type="button"
            disabled={!data.hasMore || page >= data.totalPages || isLoading}
            onClick={() => {
              setPage((p) => p + 1);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="inline-flex items-center gap-1 px-4 py-2 rounded-xl bg-cv-surface border border-cv-glass-border text-xs font-display font-bold text-white disabled:opacity-40 cursor-pointer"
          >
            Next
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
