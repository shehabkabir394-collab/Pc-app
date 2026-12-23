import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bell,
  CheckCheck,
  ChevronLeft,
  Film,
  Flame,
  Loader2,
  Mic,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { HotSearchData, MediaItem, NotificationItem } from '../types/media';
import { MovieApiService } from '../data/apiService';
import { resolveApiUrl } from '../data/contentRules';
import { getNotificationKey, useAppStore } from '../data/store';
import { GeneratedPosterFallback, MoviePosterCard } from './MovieComponents';

interface SearchOverlayDialogProps {
  onDismiss: () => void;
  onOpenItem: (item: MediaItem) => void;
  onSubmitToCatalog: (query: string) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: {
    0: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

const SEARCH_TYPES: ReadonlyArray<[string, string]> = [
  ['0', 'All'],
  ['1', 'Movie'],
  ['2', 'Series'],
  ['6', 'Anime'],
  ['2,7', 'Drama'],
];

const RANK_TABS = ['Movie', 'Series', 'Anime', 'Drama'] as const;

function SearchPosterThumb({
  item,
  className = '',
  badge,
}: {
  item: MediaItem;
  className?: string;
  badge?: React.ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const src = resolveApiUrl(item.poster || item.previewImage || item.rawPoster);
  return (
    <div className={`relative overflow-hidden bg-cv-surface-elevated ${className}`}>
      {!failed && src ? (
        <img
          src={src}
          alt={item.title}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <GeneratedPosterFallback item={item} />
      )}
      {badge}
    </div>
  );
}

export function SearchOverlayDialog({
  onDismiss,
  onOpenItem,
  onSubmitToCatalog,
}: SearchOverlayDialogProps) {
  const {
    prefs,
    effectiveFamilySafe,
    searchHistory,
    addSearchHistory,
    removeSearchHistory,
    clearSearchHistory,
  } = useAppStore();
  const kidsMode = Boolean(prefs.kidsMode);
  const [query, setQuery] = useState('');
  const [activeType, setActiveType] = useState('0');
  const [showFilters, setShowFilters] = useState(false);
  const [activeRankTab, setActiveRankTab] = useState(0);
  const [hotData, setHotData] = useState<HotSearchData | null>(null);
  const [results, setResults] = useState<MediaItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [placeholderIdx, setPlaceholderIdx] = useState(0);
  const [isListening, setIsListening] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechSupported = useMemo(() => getSpeechRecognitionCtor() !== null, []);

  useEffect(() => {
    inputRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, [onDismiss]);

  useEffect(() => {
    let active = true;
    MovieApiService.getHotSearch(effectiveFamilySafe, kidsMode).then((data) => {
      if (active) setHotData(data);
    });
    return () => {
      active = false;
    };
  }, [effectiveFamilySafe, kidsMode]);

  const trendingKeywords = useMemo(() => hotData?.keywords ?? [], [hotData]);

  useEffect(() => {
    if (trendingKeywords.length <= 1 || query.trim()) return;
    const timer = setInterval(() => {
      setPlaceholderIdx((prev) => (prev + 1) % trendingKeywords.length);
    }, 3500);
    return () => clearInterval(timer);
  }, [trendingKeywords, query]);

  const handleToggleVoice = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setIsListening(false);
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'en-US';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (event) => {
        const transcript = event?.results?.[0]?.[0]?.transcript?.trim();
        if (transcript) {
          setQuery(transcript);
          inputRef.current?.focus();
        }
      };
      rec.onerror = () => setIsListening(false);
      rec.onend = () => setIsListening(false);
      recognitionRef.current = rec;
      setIsListening(true);
      rec.start();
    } catch {
      setIsListening(false);
    }
  };

  useEffect(() => {
    const clean = query.trim();
    if (!clean) {
      setResults([]);
      setPage(1);
      setHasMore(false);
      setIsSearching(false);
      return;
    }
    let active = true;
    setIsSearching(true);
    setPage(1);
    const timer = setTimeout(async () => {
      addSearchHistory(clean, activeType);
      const res = await MovieApiService.search(
        clean,
        activeType,
        1,
        prefs.apiLanguage,
        effectiveFamilySafe,
        kidsMode
      );
      if (active) {
        setResults(res.items);
        setHasMore(res.hasMore);
        setIsSearching(false);
      }
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, activeType, prefs.apiLanguage, effectiveFamilySafe, kidsMode, addSearchHistory]);

  const handleLoadMore = async () => {
    const clean = query.trim();
    if (!clean || isLoadingMore || !hasMore) return;
    const nextPage = page + 1;
    setIsLoadingMore(true);
    try {
      const res = await MovieApiService.search(
        clean,
        activeType,
        nextPage,
        prefs.apiLanguage,
        effectiveFamilySafe,
        kidsMode
      );
      setResults((prev) => {
        const seen = new Set(prev.map((i) => `${i.path}::${i.id}`));
        const extra = res.items.filter((i) => !seen.has(`${i.path}::${i.id}`));
        return [...prev, ...extra];
      });
      setPage(nextPage);
      setHasMore(res.hasMore);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const rankLists = [
    hotData?.movieRankings ?? [],
    hotData?.seriesRankings ?? [],
    hotData?.animeRankings ?? [],
    hotData?.dramaRankings ?? [],
  ];
  const currentRankList =
    rankLists[activeRankTab]?.length ? rankLists[activeRankTab] : hotData?.subjects ?? [];
  const recommendedList = useMemo(() => (hotData?.subjects ?? []).slice(0, 3), [hotData]);

  const matchingSuggestions = useMemo(() => {
    const clean = query.trim().toLowerCase();
    if (!clean || trendingKeywords.length === 0) return [];
    const exactOrPartial = trendingKeywords.filter(
      (kw) => kw.toLowerCase().includes(clean) && kw.toLowerCase() !== clean
    );
    const pool = exactOrPartial.length > 0 ? exactOrPartial : trendingKeywords.filter((kw) => kw.toLowerCase() !== clean);
    return pool.slice(0, 6);
  }, [query, trendingKeywords]);

  const dynamicPlaceholder = isListening
    ? 'Listening…'
    : kidsMode
      ? 'Search cartoons & animated movies…'
      : trendingKeywords[placeholderIdx] || 'Search movies, series, anime…';

  const hasActiveFilter = activeType !== '0';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search catalog"
      className="fixed inset-0 z-50 bg-[#0A0A0D] flex flex-col overflow-hidden"
    >
      {/* Header search bar */}
      <div className="max-w-5xl w-full mx-auto px-3 md:px-6 pt-3 pb-2.5 flex items-center gap-2">
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Close search"
          className="w-10 h-10 rounded-full flex items-center justify-center text-white hover:bg-white/10 transition-colors shrink-0 cursor-pointer"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>

        <form
          className="relative flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            const submitted = query.trim() || trendingKeywords[placeholderIdx] || '';
            if (submitted) {
              addSearchHistory(submitted, activeType);
              onDismiss();
              onSubmitToCatalog(submitted);
            }
          }}
        >
          <Search className="w-4 h-4 text-cv-text-muted absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={dynamicPlaceholder}
            className="w-full h-11 pl-10 pr-20 rounded-full bg-[#1C1C21] border border-white/8 focus:border-cv-accent-red/70 focus:outline-none text-sm text-white placeholder:text-white/45"
          />
          <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="w-7 h-7 rounded-full flex items-center justify-center text-cv-text-muted hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            {speechSupported && (
              <button
                type="button"
                onClick={handleToggleVoice}
                aria-label={isListening ? 'Stop voice search' : 'Voice search'}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                  isListening
                    ? 'bg-cv-accent-red/25 text-cv-accent-red animate-pulse'
                    : 'text-white/70 hover:text-white hover:bg-white/10'
                }`}
              >
                <Mic className="w-4 h-4" />
              </button>
            )}
          </div>
        </form>

        <button
          type="button"
          onClick={() => setShowFilters((v) => !v)}
          aria-label="Toggle search filters"
          aria-expanded={showFilters}
          className={`w-11 h-11 rounded-xl border flex items-center justify-center transition-colors shrink-0 cursor-pointer relative ${
            showFilters || hasActiveFilter
              ? 'bg-cv-accent-red/18 border-cv-accent-red/60 text-cv-accent-red-light'
              : 'bg-[#1C1C21] border-white/10 text-white/85 hover:bg-white/10'
          }`}
        >
          <SlidersHorizontal className="w-4.5 h-4.5" />
          {hasActiveFilter && !showFilters && (
            <span className="w-2 h-2 rounded-full bg-cv-accent-red absolute top-2 right-2" />
          )}
        </button>

        {kidsMode && (
          <span className="px-2 py-1 rounded-full bg-cv-emerald/20 border border-cv-emerald/45 font-mono text-[10px] font-bold text-cv-emerald shrink-0">
            KIDS
          </span>
        )}
      </div>

      {/* Collapsible type filter row */}
      {showFilters && (
        <div className="max-w-5xl w-full mx-auto px-4 md:px-6 pb-2.5 flex items-center gap-2 overflow-x-auto no-scrollbar">
          {SEARCH_TYPES.map(([code, label]) => {
            const active = activeType === code;
            return (
              <button
                key={code}
                type="button"
                onClick={() => setActiveType(code)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-cv-accent-red/22 text-cv-accent-red-light border-cv-accent-red/65'
                    : 'bg-[#18181D] text-white/65 border-white/10 hover:text-white'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-5xl w-full mx-auto px-4 md:px-6 py-3 pb-10">
          {query.trim() ? (
            <>
              {/* Live trending suggestion chips while typing */}
              {matchingSuggestions.length > 0 && (
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-2.5">
                  <Flame className="w-3.5 h-3.5 text-cv-accent-red shrink-0" />
                  {matchingSuggestions.map((kw) => (
                    <button
                      key={`sug_${kw}`}
                      type="button"
                      onClick={() => setQuery(kw)}
                      className="px-3 py-1 rounded-full bg-[#1C1C21] border border-white/10 text-xs text-white/85 hover:border-cv-accent-red/60 hover:text-white whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                    >
                      {kw}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-3">
                {SEARCH_TYPES.map(([code, label]) => {
                  const active = activeType === code;
                  return (
                    <button
                      key={code}
                      type="button"
                      onClick={() => setActiveType(code)}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-cv-accent-red/20 text-cv-accent-red-light border-cv-accent-red/60'
                          : 'bg-[#18181D] text-cv-text-muted border-white/10 hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    onDismiss();
                    onSubmitToCatalog(query.trim());
                  }}
                  className="ml-auto text-xs font-semibold text-cv-accent-red-light hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Open in Catalog ›
                </button>
              </div>

              {isSearching ? (
                <div className="py-24 flex items-center justify-center">
                  <Loader2 className="w-7 h-7 text-cv-accent-red animate-spin" />
                </div>
              ) : results.length === 0 ? (
                <div className="py-24 text-center text-cv-text-muted">
                  No results found for &ldquo;{query}&rdquo;
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4">
                    {results.map((item) => (
                      <MoviePosterCard
                        key={`${item.path}_${item.id}`}
                        item={item}
                        onClick={() => {
                          onDismiss();
                          onOpenItem(item);
                        }}
                      />
                    ))}
                  </div>
                  {hasMore && (
                    <div className="pt-5 pb-2 flex justify-center">
                      <button
                        type="button"
                        onClick={handleLoadMore}
                        disabled={isLoadingMore}
                        className="px-5 py-2.5 rounded-xl bg-cv-surface border border-cv-glass-border-strong hover:border-cv-accent-red/60 text-xs font-semibold text-white flex items-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        {isLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>{isLoadingMore ? 'Loading more…' : 'Load More Results'}</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          ) : (
            <div className="space-y-6">
              {/* Recent Searches — horizontal scrollable pills */}
              {searchHistory.length > 0 && (
                <section>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="font-display font-semibold text-[15px] text-white">
                      Recent Searches
                    </h3>
                    <button
                      type="button"
                      onClick={clearSearchHistory}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-white/60 hover:text-white transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Clear</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                    {searchHistory.map((entry) => (
                      <div
                        key={entry.query}
                        className="inline-flex items-center gap-1.5 pl-4 pr-2.5 py-2 rounded-full bg-[#1C1C21] border border-white/10 text-[13px] text-white/90 whitespace-nowrap shrink-0"
                      >
                        <button
                          type="button"
                          onClick={() => setQuery(entry.query)}
                          className="hover:text-cv-accent-red-light transition-colors cursor-pointer"
                        >
                          {entry.query}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeSearchHistory(entry.query)}
                          aria-label={`Remove ${entry.query}`}
                          className="p-0.5 text-white/40 hover:text-white cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Recommended For You — 3-column poster row */}
              {recommendedList.length > 0 && (
                <section>
                  <h3 className="font-display font-semibold text-[17px] text-white mb-3">
                    Recommended For You
                  </h3>
                  <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5">
                    {recommendedList.map((item) => (
                      <button
                        key={`rec_${item.path}_${item.id}`}
                        type="button"
                        onClick={() => {
                          onDismiss();
                          onOpenItem(item);
                        }}
                        aria-label={item.title}
                        className="group text-left rounded-xl overflow-hidden focus:outline-none focus:ring-2 focus:ring-cv-accent-red cursor-pointer"
                      >
                        <SearchPosterThumb
                          item={item}
                          className="w-full aspect-[2/3] rounded-xl border border-white/8 group-hover:border-white/25 transition-all group-hover:scale-[1.02]"
                        />
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Trending Searches — 2-column numbered pill grid */}
              {trendingKeywords.length > 0 && (
                <section>
                  <div className="flex items-center gap-2 mb-3">
                    <Flame className="w-4.5 h-4.5 text-cv-accent-red fill-cv-accent-red/80" />
                    <h3 className="font-display font-semibold text-[17px] text-white">
                      Trending Searches
                    </h3>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {trendingKeywords.slice(0, 10).map((kw, idx) => (
                      <button
                        key={`trend_${kw}_${idx}`}
                        type="button"
                        onClick={() => setQuery(kw)}
                        className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-full bg-[#18181D] border border-white/8 hover:border-white/22 hover:bg-[#202027] text-left transition-colors min-w-0 cursor-pointer"
                      >
                        <span
                          className={`text-xs font-display font-bold tabular-nums shrink-0 ${
                            idx < 3 ? 'text-cv-accent-red' : 'text-white/40'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <span className="text-[13px] font-medium text-white/92 truncate">
                          {kw}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Category Rankings — gold chart icon + underline tabs + horizontal ranked cards */}
              <section>
                <div className="flex items-center gap-5 border-b border-white/8 pb-2.5 mb-3.5 overflow-x-auto no-scrollbar">
                  <BarChart3 className="w-5 h-5 text-amber-400 fill-amber-400 shrink-0" />
                  {RANK_TABS.map((label, idx) => {
                    const active = activeRankTab === idx;
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => setActiveRankTab(idx)}
                        className={`relative pb-1 text-[15px] font-display font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                          active ? 'text-white' : 'text-white/50 hover:text-white/80'
                        }`}
                      >
                        {label}
                        {active && (
                          <span className="absolute left-1/2 -translate-x-1/2 -bottom-2.5 w-8 h-[2.5px] rounded-full bg-white" />
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-2">
                  {currentRankList.slice(0, 10).map((item, idx) => {
                    const metaText = [item.year, item.country, item.genre]
                      .filter(Boolean)
                      .join(' · ');
                    const ratingNum = Number.parseFloat(String(item.rating || ''));
                    const hasRating = Number.isFinite(ratingNum) && ratingNum > 0;
                    return (
                      <button
                        key={`rank_${item.path}_${item.id}`}
                        type="button"
                        onClick={() => {
                          onDismiss();
                          onOpenItem(item);
                        }}
                        className="snap-start shrink-0 w-[86%] sm:w-[340px] p-3 rounded-2xl bg-[#16161B] border border-white/8 hover:border-white/22 flex items-center gap-3.5 text-left transition-colors cursor-pointer"
                      >
                        <SearchPosterThumb
                          item={item}
                          className="w-[68px] sm:w-[76px] aspect-[2/3] rounded-xl shrink-0 border border-white/10"
                          badge={
                            <span
                              className={`absolute top-0 left-0 px-2 py-0.5 rounded-br-lg rounded-tl-xl font-display font-extrabold text-xs leading-tight ${
                                idx < 3
                                  ? 'bg-amber-400 text-black'
                                  : 'bg-black/75 text-white'
                              }`}
                            >
                              {idx + 1}
                            </span>
                          }
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <p className="font-display font-bold text-[15px] text-white leading-snug line-clamp-2">
                            {item.title}
                          </p>
                          <div className="flex items-center gap-1.5 text-xs text-white/60 min-w-0">
                            <Film className="w-3.5 h-3.5 text-white/45 shrink-0" />
                            {hasRating && (
                              <span className="inline-flex items-center gap-1 text-amber-400 font-semibold shrink-0">
                                <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                                {ratingNum.toFixed(1)}
                              </span>
                            )}
                            {hasRating && metaText && <span className="text-white/35">·</span>}
                            {metaText && <span className="truncate">{metaText}</span>}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface NotificationsSheetProps {
  notifications: NotificationItem[];
  onDismiss: () => void;
  onOpenNotification: (item: NotificationItem) => void;
  readIds?: Set<string>;
  onMarkRead?: (item: NotificationItem) => void;
  onMarkAllRead?: () => void;
  onRefresh?: () => Promise<void>;
  alertsEnabled?: boolean;
  onToggleAlerts?: () => void;
}

function formatNotificationAge(createdAt: number): string {
  if (!Number.isFinite(createdAt) || createdAt <= 0) return '';
  const diffMs = Math.max(0, Date.now() - createdAt);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 2) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return '';
}

export function NotificationsSheet({
  notifications,
  onDismiss,
  onOpenNotification,
  readIds,
  onMarkRead,
  onMarkAllRead,
  onRefresh,
  alertsEnabled = true,
  onToggleAlerts,
}: NotificationsSheetProps) {
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onDismiss]);

  const unreadCount = readIds
    ? notifications.filter((n) => !readIds.has(getNotificationKey(n))).length
    : 0;

  const browserNotifSupported = typeof window !== 'undefined' && 'Notification' in window;
  const [browserPerm, setBrowserPerm] = useState<string>(() =>
    browserNotifSupported ? window.Notification.permission : 'unsupported'
  );

  const handleRefresh = async () => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
      onClick={onDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New releases and alerts"
        onClick={(e) => e.stopPropagation()}
        className="w-full md:max-w-lg max-h-[82vh] rounded-t-3xl md:rounded-2xl bg-cv-surface border border-cv-glass-border-strong flex flex-col overflow-hidden shadow-2xl"
      >
        <div className="px-5 py-4 border-b border-cv-glass-border flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Bell className="w-5 h-5 text-cv-accent-red-light shrink-0" />
            <h2 className="font-display font-bold text-lg text-cv-text-primary truncate">
              New Releases &amp; Alerts
            </h2>
            {unreadCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-cv-accent-red-deep text-white font-mono text-[10px] font-bold leading-none shrink-0">
                {unreadCount}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {unreadCount > 0 && onMarkAllRead && (
              <button
                type="button"
                onClick={onMarkAllRead}
                title="Mark all as read"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold text-cv-accent-red-light hover:text-white hover:bg-cv-surface-elevated transition-colors cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Mark read</span>
              </button>
            )}
            {onRefresh && (
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refreshing}
                aria-label="Check for new movies"
                title="Check for new movies"
                className="w-8 h-8 rounded-full flex items-center justify-center text-cv-text-muted hover:text-white hover:bg-cv-surface-elevated transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Close notifications"
              className="w-8 h-8 rounded-full flex items-center justify-center text-cv-text-muted hover:text-white hover:bg-cv-surface-elevated cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {onToggleAlerts && (
          <div className="px-5 py-2.5 bg-cv-surface-elevated/60 border-b border-cv-glass-border flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white truncate">
                New Movie Alerts
              </p>
              <p className="text-[11px] text-cv-text-muted truncate">
                {alertsEnabled
                  ? browserPerm === 'granted'
                    ? 'In-app & browser alerts active'
                    : browserPerm === 'denied'
                      ? 'In-app alerts active (browser blocked)'
                      : 'In-app alerts active'
                  : 'Alerts paused'}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {alertsEnabled && browserPerm === 'default' && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await window.Notification.requestPermission();
                      setBrowserPerm(res);
                    } catch {
                      // ignore
                    }
                  }}
                  className="px-2.5 py-1 rounded-full bg-cv-accent-red/20 border border-cv-accent-red/40 text-[10px] font-mono font-bold text-cv-accent-red-light hover:bg-cv-accent-red/30 transition-colors cursor-pointer"
                >
                  Allow Push
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={alertsEnabled}
                aria-label="Toggle new movie alerts"
                onClick={onToggleAlerts}
                className={`relative w-10 h-6 rounded-full border transition-colors shrink-0 cursor-pointer ${
                  alertsEnabled
                    ? 'bg-cv-emerald border-cv-emerald'
                    : 'bg-cv-surface border-cv-glass-border-strong'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                    alertsEnabled ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>
        )}

        <div className="p-4 overflow-y-auto space-y-2.5">
          {notifications.length === 0 ? (
            <p className="text-center text-sm text-cv-text-muted py-10">
              No new movie or drama uploads right now.
            </p>
          ) : (
            notifications.map((item) => {
              const poster = resolveApiUrl(item.poster);
              const isUnread = readIds ? !readIds.has(getNotificationKey(item)) : false;
              const ageLabel = formatNotificationAge(item.createdAt);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onMarkRead?.(item);
                    onDismiss();
                    onOpenNotification(item);
                  }}
                  className={`w-full p-2.5 rounded-[14px] bg-cv-surface-elevated border hover:border-cv-glass-border-strong flex items-center gap-3 text-left transition-colors cursor-pointer ${
                    isUnread
                      ? 'border-cv-accent-red/45'
                      : 'border-cv-glass-border'
                  }`}
                >
                  {poster ? (
                    <img
                      src={poster}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                      }}
                      className="w-12 h-16 rounded-lg object-cover bg-cv-surface shrink-0"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {isUnread && (
                        <span
                          aria-label="Unread"
                          className="w-2 h-2 rounded-full bg-cv-accent-red shrink-0"
                        />
                      )}
                      <p className="text-sm font-semibold text-cv-text-primary truncate">{item.title}</p>
                      {item.isNew && (
                        <span className="px-1.5 py-0.5 rounded bg-cv-emerald/20 text-cv-emerald font-mono text-[9px] font-bold leading-none shrink-0">
                          NEW
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-cv-text-muted line-clamp-2 mt-0.5">
                      {item.message}
                      {ageLabel ? ` · ${ageLabel}` : ''}
                    </p>
                  </div>
                  <span className="px-2 py-0.5 rounded-[6px] bg-cv-accent-red/18 font-mono text-[10px] font-bold text-cv-accent-red-light shrink-0">
                    {item.quality}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

interface RequestMovieDialogProps {
  onDismiss: () => void;
  onSubmit: (title: string, type: string, language: string, notes: string) => void;
}

export function RequestMovieDialog({ onDismiss, onSubmit }: RequestMovieDialogProps) {
  const [title, setTitle] = useState('');
  const [type, setType] = useState<'MOVIE' | 'SERIES' | 'ANIME'>('MOVIE');
  const [language, setLanguage] = useState('Hindi Dubbed');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onDismiss]);

  const valid = title.trim().length >= 2;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onDismiss}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Request a Movie or Series"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onSubmit(title.trim(), type, language.trim(), notes.trim());
        }}
        className="w-full max-w-md rounded-2xl bg-cv-surface border border-cv-glass-border-strong p-5 space-y-4 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="font-display font-bold text-lg text-cv-text-primary">
            Request a Movie or Series
          </h2>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Cancel"
            className="w-8 h-8 rounded-full flex items-center justify-center text-cv-text-muted hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-cv-text-muted mb-1">Title *</label>
            <input
              type="text"
              required
              autoFocus
              maxLength={180}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Dhaka Attack, Solo Leveling S2…"
              className="w-full h-10 px-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border focus:border-cv-accent-red focus:outline-none text-sm text-cv-text-primary placeholder:text-cv-text-dim"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-cv-text-muted mb-1.5">Type</label>
            <div className="flex items-center gap-2">
              {(['MOVIE', 'SERIES', 'ANIME'] as const).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setType(opt)}
                  className={`flex-1 py-2 rounded-xl text-xs font-mono font-bold border transition-colors cursor-pointer ${
                    type === opt
                      ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light'
                      : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
                  }`}
                >
                  {opt}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-cv-text-muted mb-1">
              Preferred Audio / Language
            </label>
            <input
              type="text"
              maxLength={60}
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full h-10 px-3 rounded-xl bg-cv-surface-elevated border border-cv-glass-border focus:border-cv-accent-red focus:outline-none text-sm text-cv-text-primary"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-cv-text-muted mb-1">
              Notes (Year, Season, Quality)
            </label>
            <textarea
              rows={2}
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional release year, season, or quality preference…"
              className="w-full px-3 py-2 rounded-xl bg-cv-surface-elevated border border-cv-glass-border focus:border-cv-accent-red focus:outline-none text-sm text-cv-text-primary placeholder:text-cv-text-dim resize-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onDismiss}
            className="px-4 py-2 rounded-xl text-sm font-medium text-cv-text-muted hover:text-white cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!valid}
            className="px-4 py-2 rounded-xl text-sm font-display font-bold bg-cv-accent-red-deep text-white hover:bg-red-600 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            Submit Request
          </button>
        </div>
      </form>
    </div>
  );
}
