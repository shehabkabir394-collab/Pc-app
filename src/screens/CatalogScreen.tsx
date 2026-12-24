import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { CatalogPageData, FilterOptionsData, MediaItem } from '../types/media';
import { MovieApiService } from '../data/apiService';
import { useBackHandler } from '../data/backNavigation';
import {
  categoryLabel,
  exploreCategories,
  isAdultCategoryPath,
  isKidsBlockedCategoryPath,
  rankingChips,
} from '../data/contentRules';
import { useAppStore } from '../data/store';
import { MoviePosterCard } from '../components/MovieComponents';

interface CatalogScreenProps {
  initialCategory?: string;
  initialRanking?: string;
  initialQuery?: string;
  onOpenWatch: (item: MediaItem) => void;
}

const LETTERS = ['ALL', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')];

const SORT_OPTIONS: ReadonlyArray<[string, string]> = [
  ['latest', 'Latest Added'],
  ['popular', 'Most Popular'],
  ['rating', 'Top Rated'],
  ['year', 'Release Year'],
  ['title', 'Title A–Z'],
];

export function CatalogScreen({
  initialCategory = '/all',
  initialRanking = '',
  initialQuery = '',
  onOpenWatch,
}: CatalogScreenProps) {
  const { prefs, effectiveFamilySafe, addSearchHistory } = useAppStore();
  const kidsMode = Boolean(prefs.kidsMode);
  const privateZoneLocked = Boolean(prefs.hidePrivateZoneForever || kidsMode);

  const normalizeIncomingCat = useCallback(
    (cat?: string) => {
      const c = cat || '/all';
      if (privateZoneLocked && isAdultCategoryPath(c)) {
        return kidsMode ? '/genre/animation' : '/all';
      }
      if (kidsMode && isKidsBlockedCategoryPath(c)) {
        return '/genre/animation';
      }
      return c;
    },
    [privateZoneLocked, kidsMode]
  );

  const [category, setCategory] = useState(() => normalizeIncomingCat(initialCategory));
  const [ranking, setRanking] = useState(initialRanking || '');
  const [searchInput, setSearchInput] = useState(initialQuery || '');
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery || '');
  const [selectedLetter, setSelectedLetter] = useState('ALL');
  const [page, setPage] = useState(1);

  const [filterType, setFilterType] = useState('');
  const [filterLanguage, setFilterLanguage] = useState('');
  const [filterGenre, setFilterGenre] = useState('');
  const [filterSort, setFilterSort] = useState('latest');
  const [showFilters, setShowFilters] = useState(false);
  useBackHandler(showFilters, () => setShowFilters(false));

  const [filterOpts, setFilterOpts] = useState<FilterOptionsData | null>(null);
  const effectiveSafe =
    isAdultCategoryPath(category) && !privateZoneLocked ? false : effectiveFamilySafe;
  const [pageData, setPageData] = useState<CatalogPageData | null>(() => {
    if (initialQuery || initialRanking) return null;
    const initCat = normalizeIncomingCat(initialCategory);
    return MovieApiService.peekCatalog(
      initCat,
      1,
      prefs.apiLanguage,
      isAdultCategoryPath(initCat) && !privateZoneLocked ? false : effectiveFamilySafe,
      kidsMode
    );
  });
  const [isLoading, setIsLoading] = useState(() => {
    if (initialQuery || initialRanking) return true;
    const initCat = normalizeIncomingCat(initialCategory);
    return !MovieApiService.peekCatalog(
      initCat,
      1,
      prefs.apiLanguage,
      isAdultCategoryPath(initCat) && !privateZoneLocked ? false : effectiveFamilySafe,
      kidsMode
    );
  });
  const [reloadTick, setReloadTick] = useState(0);

  const prevIncomingRef = useRef({
    category: normalizeIncomingCat(initialCategory),
    ranking: initialRanking || '',
    query: initialQuery || '',
  });

  // Ensure active category updates if Private Zone gets hidden or Kids Mode toggles on
  useEffect(() => {
    const safeCat = normalizeIncomingCat(category);
    if (safeCat !== category) {
      setCategory(safeCat);
      setPage(1);
    }
  }, [category, normalizeIncomingCat]);

  // Sync incoming navigation params only when route props actually change
  useEffect(() => {
    const nextCat = normalizeIncomingCat(initialCategory);
    const nextRank = initialRanking || '';
    const nextQuery = initialQuery || '';
    const prev = prevIncomingRef.current;
    if (prev.category === nextCat && prev.ranking === nextRank && prev.query === nextQuery) {
      return;
    }
    prevIncomingRef.current = { category: nextCat, ranking: nextRank, query: nextQuery };
    setCategory(nextCat);
    setRanking(nextRank);
    setSearchInput(nextQuery);
    setDebouncedQuery(nextQuery);
    setSelectedLetter('ALL');
    setPage(1);
  }, [initialCategory, initialRanking, initialQuery, normalizeIncomingCat]);

  useEffect(() => {
    let active = true;
    MovieApiService.getFilterOptions().then((opts) => {
      if (active) setFilterOpts(opts);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      const clean = searchInput.trim();
      setDebouncedQuery(clean);
      setPage(1);
      if (clean.length >= 2) {
        addSearchHistory(clean, '0');
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [searchInput, addSearchHistory]);

  const hasAdvancedFilters = Boolean(
    filterType || filterLanguage || filterGenre || (filterSort && filterSort !== 'latest')
  );

  useEffect(() => {
    let active = true;
    const isPlainCatalog = !debouncedQuery && !ranking && !hasAdvancedFilters;
    if (isPlainCatalog && reloadTick === 0) {
      const cached = MovieApiService.peekCatalog(
        category,
        page,
        prefs.apiLanguage,
        effectiveSafe,
        kidsMode
      );
      if (cached) {
        setPageData(cached);
        setIsLoading(false);
        return () => {
          active = false;
        };
      }
    }
    setIsLoading(true);
    const load = async () => {
      let result: CatalogPageData;
      if (debouncedQuery) {
        result = await MovieApiService.search(
          debouncedQuery,
          '0',
          page,
          prefs.apiLanguage,
          effectiveSafe,
          kidsMode
        );
      } else if (ranking) {
        result = await MovieApiService.getRanking(
          ranking,
          page,
          prefs.apiLanguage,
          effectiveSafe,
          kidsMode
        );
      } else if (hasAdvancedFilters) {
        result = await MovieApiService.getFilteredCatalog({
          cat: category !== '/all' ? category : undefined,
          source: filterType || undefined,
          language: filterLanguage || undefined,
          genre: filterGenre || undefined,
          sort: filterSort || undefined,
          page,
          lang: prefs.apiLanguage,
          familySafe: effectiveSafe,
          kidsMode,
        });
      } else {
        result = await MovieApiService.getCatalog(
          category,
          page,
          prefs.apiLanguage,
          effectiveSafe,
          kidsMode
        );
      }
      if (active) {
        setPageData(result);
        setIsLoading(false);
      }
    };
    load();
    return () => {
      active = false;
    };
  }, [
    debouncedQuery,
    ranking,
    category,
    filterType,
    filterLanguage,
    filterGenre,
    filterSort,
    hasAdvancedFilters,
    page,
    prefs.apiLanguage,
    effectiveSafe,
    kidsMode,
    reloadTick,
  ]);

  // Live real-time chart updates when viewing Top 10 or Trending page 1
  const [liveChartUpdatedAtMs, setLiveChartUpdatedAtMs] = useState<number>(0);
  useEffect(() => {
    if (debouncedQuery || page !== 1 || (ranking !== 'top' && ranking !== 'trending')) {
      return;
    }
    return MovieApiService.subscribeRealtimeTrendingTop10(
      prefs.apiLanguage,
      effectiveSafe,
      kidsMode,
      (snap) => {
        if (snap.items.length > 0) {
          setPageData({
            items: snap.items.slice(0, 10),
            page: 1,
            totalPages: 1,
            totalCount: Math.min(10, snap.items.length),
            hasMore: false,
            isFromFallback: false,
          });
          setLiveChartUpdatedAtMs(snap.updatedAtMs || Date.now());
          setIsLoading(false);
        }
      }
    );
  }, [debouncedQuery, page, ranking, prefs.apiLanguage, effectiveSafe, kidsMode]);

  const visibleItems = useMemo(() => {
    const list = pageData?.items ?? [];
    if (selectedLetter === 'ALL') return list;
    return list.filter((it) => it.title.trim().toUpperCase().startsWith(selectedLetter));
  }, [pageData, selectedLetter]);

  const heading = useMemo(() => {
    if (debouncedQuery) return `Search: "${debouncedQuery}"`;
    if (ranking) {
      const chip = rankingChips.find(([, key]) => key === ranking);
      return chip ? chip[0] : 'Rankings';
    }
    if (hasAdvancedFilters && category === '/all') return 'Filtered Catalog';
    return categoryLabel(category);
  }, [debouncedQuery, ranking, category, hasAdvancedFilters]);

  const resetAll = useCallback(() => {
    setCategory('/all');
    setRanking('');
    setSearchInput('');
    setDebouncedQuery('');
    setSelectedLetter('ALL');
    setFilterType('');
    setFilterLanguage('');
    setFilterGenre('');
    setFilterSort('latest');
    setPage(1);
  }, []);

  const activeFilterCount = [
    filterType,
    filterLanguage,
    filterGenre,
    filterSort !== 'latest' ? filterSort : '',
  ].filter(Boolean).length;

  return (
    <div className="px-4 md:px-6 py-5 pb-12 space-y-4">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="w-1 h-5 rounded-full bg-cv-accent-red shrink-0" />
            <h1 className="font-display font-bold text-xl md:text-2xl text-white truncate">
              {heading}
            </h1>
            {isAdultCategoryPath(category) && !privateZoneLocked && !debouncedQuery && !ranking && (
              <span className="px-2 py-0.5 rounded bg-cv-accent-red/20 border border-cv-accent-red/45 font-mono text-[10px] font-bold text-cv-accent-red-light shrink-0">
                18+
              </span>
            )}
            {kidsMode && (
              <span className="px-2 py-0.5 rounded bg-cv-emerald/20 border border-cv-emerald/45 font-mono text-[10px] font-bold text-cv-emerald shrink-0">
                KIDS ONLY
              </span>
            )}
            {!debouncedQuery && (ranking === 'top' || ranking === 'trending') && (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-cv-emerald/15 border border-cv-emerald/35 font-mono text-[10px] font-bold text-cv-emerald shrink-0 tabular-nums">
                <span className="w-1.5 h-1.5 rounded-full bg-cv-emerald animate-pulse" />
                {liveChartUpdatedAtMs > 0
                  ? `LIVE · ${new Date(liveChartUpdatedAtMs).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}`
                  : 'LIVE'}
              </span>
            )}
          </div>
          <p className="text-xs text-cv-text-muted mt-0.5 pl-3 tabular-nums">
            {pageData
              ? `${pageData.totalCount.toLocaleString()} titles · Page ${pageData.page}/${pageData.totalPages}`
              : 'Loading catalog…'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowFilters(true)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-display font-bold border transition-colors cursor-pointer ${
              activeFilterCount > 0
                ? 'bg-cv-accent-red/20 border-cv-accent-red text-cv-accent-red-light'
                : 'bg-cv-surface border-cv-glass-border text-cv-text-primary hover:border-cv-glass-border-strong'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
          </button>
          <button
            type="button"
            onClick={() => setReloadTick((t) => t + 1)}
            aria-label="Refresh catalog"
            className="w-9 h-9 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong flex items-center justify-center text-cv-text-primary cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Inline search input */}
      <div className="relative max-w-xl">
        <Search className="w-4 h-4 text-cv-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Filter by title, language, genre, year…"
          className="w-full h-10 pl-10 pr-9 rounded-xl bg-cv-surface border border-cv-glass-border focus:border-cv-accent-red focus:outline-none text-sm text-cv-text-primary placeholder:text-cv-text-muted"
        />
        {searchInput && (
          <button
            type="button"
            onClick={() => {
              setSearchInput('');
              setDebouncedQuery('');
              setPage(1);
            }}
            aria-label="Clear filter search"
            className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center text-cv-text-muted hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Ranking chips */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
        {rankingChips.map(([label, key]) => {
          const active = ranking === key && !debouncedQuery;
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                setSearchInput('');
                setDebouncedQuery('');
                setRanking((prev) => (prev === key ? '' : key));
                setSelectedLetter('ALL');
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-cv-accent-red-deep text-white border-cv-accent-red-light/50'
                  : 'bg-cv-surface text-cv-text-muted border-cv-glass-border hover:text-white'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Category chips */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
        <button
          type="button"
          onClick={() => {
            setRanking('');
            setSearchInput('');
            setDebouncedQuery('');
            setCategory('/all');
            setSelectedLetter('ALL');
            setPage(1);
          }}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            category === '/all' && !ranking && !debouncedQuery
              ? 'bg-cv-accent-red/20 text-cv-accent-red-light border-cv-accent-red/50'
              : 'bg-cv-surface-elevated/70 text-cv-text-muted border-cv-glass-border hover:text-white'
          }`}
        >
          All A–Z
        </button>
        {exploreCategories
          .filter((cat) => {
            if (isAdultCategoryPath(cat.categoryPath)) {
              if (privateZoneLocked) return false;
              return !effectiveFamilySafe || isAdultCategoryPath(category);
            }
            if (kidsMode && isKidsBlockedCategoryPath(cat.categoryPath)) return false;
            return true;
          })
          .map((cat) => {
            const isAdultCat = isAdultCategoryPath(cat.categoryPath);
            const active =
              (isAdultCat ? isAdultCategoryPath(category) : category.toLowerCase() === cat.categoryPath.toLowerCase()) &&
              !ranking &&
              !debouncedQuery;
            return (
              <button
                key={cat.categoryPath}
                type="button"
                onClick={() => {
                  setRanking('');
                  setSearchInput('');
                  setDebouncedQuery('');
                  setCategory(cat.categoryPath);
                  setSelectedLetter('ALL');
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-cv-accent-red/20 text-cv-accent-red-light border-cv-accent-red/50'
                    : 'bg-cv-surface-elevated/70 text-cv-text-muted border-cv-glass-border hover:text-white'
                }`}
              >
                <span className="mr-1">{cat.icon}</span>
                {cat.title}
              </button>
            );
          })}
      </div>

      {/* A-Z letter bar */}
      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-1">
        {LETTERS.map((letter) => {
          const active = selectedLetter === letter;
          return (
            <button
              key={letter}
              type="button"
              onClick={() => setSelectedLetter(letter)}
              className={`min-w-[30px] h-7 px-1.5 rounded-lg font-mono text-[11px] font-bold transition-colors shrink-0 cursor-pointer ${
                active
                  ? 'bg-cv-accent-red text-white'
                  : 'bg-cv-surface text-cv-text-muted hover:text-white border border-cv-glass-border/60'
              }`}
            >
              {letter}
            </button>
          );
        })}
      </div>

      {/* Results Grid */}
      {isLoading && visibleItems.length === 0 ? (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="space-y-1.5">
              <div className="aspect-[2/3] rounded-[12px] bg-cv-surface border border-cv-glass-border animate-pulse" />
              <div className="h-3 w-4/5 rounded bg-cv-surface animate-pulse" />
            </div>
          ))}
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="py-20 px-4 rounded-2xl bg-cv-surface border border-cv-glass-border text-center space-y-3">
          <p className="text-sm text-cv-text-muted">
            No matching titles found on this page.
          </p>
          <button
            type="button"
            onClick={resetAll}
            className="px-4 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white font-display text-xs font-bold cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div
          className={`grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4 transition-opacity duration-150 ${
            isLoading ? 'opacity-60 pointer-events-none' : 'opacity-100'
          }`}
        >
          {visibleItems.map((item, idx) => (
            <MoviePosterCard
              key={`${item.path}_${item.id}`}
              item={item}
              rankNumber={
                !debouncedQuery &&
                selectedLetter === 'ALL' &&
                page === 1 &&
                (ranking === 'top' || ranking === 'trending')
                  ? idx + 1
                  : undefined
              }
              onClick={() => {
                MovieApiService.reportTrendingActivity(item, 'view');
                onOpenWatch(item);
              }}
            />
          ))}
        </div>
      )}

      {/* Pagination */}
      {pageData && pageData.totalPages > 1 && (
        <div className="pt-4 flex items-center justify-center gap-3">
          <button
            type="button"
            disabled={page <= 1 || isLoading}
            onClick={() => {
              setSelectedLetter('ALL');
              setPage((p) => Math.max(1, p - 1));
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="inline-flex items-center gap-1 px-4 py-2 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-display font-bold text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            Previous
          </button>
          <span className="font-mono text-xs text-cv-text-muted tabular-nums">
            Page {pageData.page} / {pageData.totalPages}
          </span>
          <button
            type="button"
            disabled={!pageData.hasMore || page >= pageData.totalPages || isLoading}
            onClick={() => {
              setSelectedLetter('ALL');
              setPage((p) => p + 1);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="inline-flex items-center gap-1 px-4 py-2 rounded-xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong text-xs font-display font-bold text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            Next
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Advanced Filters Modal Sheet */}
      {showFilters && (
        <FilterModalSheet
          options={filterOpts}
          type={filterType}
          language={filterLanguage}
          genre={filterGenre}
          sort={filterSort}
          onDismiss={() => setShowFilters(false)}
          onApply={(next) => {
            setFilterType(next.type);
            setFilterLanguage(next.language);
            setFilterGenre(next.genre);
            setFilterSort(next.sort);
            setRanking('');
            setSearchInput('');
            setDebouncedQuery('');
            setSelectedLetter('ALL');
            setPage(1);
            setShowFilters(false);
          }}
        />
      )}
    </div>
  );
}

function FilterModalSheet({
  options,
  type,
  language,
  genre,
  sort,
  onDismiss,
  onApply,
}: {
  options: FilterOptionsData | null;
  type: string;
  language: string;
  genre: string;
  sort: string;
  onDismiss: () => void;
  onApply: (next: { type: string; language: string; genre: string; sort: string }) => void;
}) {
  const [draftType, setDraftType] = useState(type);
  const [draftLang, setDraftLang] = useState(language);
  const [draftGenre, setDraftGenre] = useState(genre);
  const [draftSort, setDraftSort] = useState(sort || 'latest');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onDismiss]);

  const typeList = options?.types?.length ? options.types : ['Movie', 'Series', 'Anime', 'Drama'];
  const langList = options?.languages?.length
    ? options.languages
    : ['English', 'Hindi', 'Bangla', 'Korean', 'Japanese', 'Tamil', 'Telugu', 'Chinese'];
  const genreList = options?.genres?.length
    ? options.genres
    : ['Action', 'Drama', 'Thriller', 'Comedy', 'Sci-Fi', 'Horror', 'Romance', 'Animation', 'Crime'];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
      onClick={onDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Filter catalog"
        onClick={(e) => e.stopPropagation()}
        className="w-full md:max-w-lg max-h-[85vh] rounded-t-3xl md:rounded-2xl bg-cv-surface border border-cv-glass-border-strong flex flex-col overflow-hidden shadow-2xl"
      >
        <div className="px-5 py-4 border-b border-cv-glass-border flex items-center justify-between">
          <h2 className="font-display font-bold text-lg text-white">Filter Catalog</h2>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close filters"
            className="w-8 h-8 rounded-full flex items-center justify-center text-cv-text-muted hover:text-white hover:bg-cv-surface-elevated cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          <FilterChipGroup
            label="Type"
            options={typeList}
            value={draftType}
            onChange={setDraftType}
          />
          <FilterChipGroup
            label="Language"
            options={langList}
            value={draftLang}
            onChange={setDraftLang}
          />
          <FilterChipGroup
            label="Genre"
            options={genreList}
            value={draftGenre}
            onChange={setDraftGenre}
          />
          <div>
            <p className="text-xs font-semibold text-cv-text-muted mb-2">Sort By</p>
            <div className="flex flex-wrap gap-2">
              {SORT_OPTIONS.map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setDraftSort(val)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                    draftSort === val
                      ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light'
                      : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-cv-glass-border flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setDraftType('');
              setDraftLang('');
              setDraftGenre('');
              setDraftSort('latest');
            }}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-cv-text-muted hover:text-white cursor-pointer"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() =>
              onApply({
                type: draftType,
                language: draftLang,
                genre: draftGenre,
                sort: draftSort,
              })
            }
            className="px-5 py-2.5 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white font-display text-xs font-bold cursor-pointer"
          >
            Apply Filters
          </button>
        </div>
      </div>
    </div>
  );
}

function FilterChipGroup({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: string[];
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <div>
      <p className="text-xs font-semibold text-cv-text-muted mb-2">{label}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onChange('')}
          className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
            value === ''
              ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light'
              : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
          }`}
        >
          Any
        </button>
        {options.slice(0, 18).map((opt) => {
          const active = value.toLowerCase() === opt.toLowerCase();
          return (
            <button
              key={opt}
              type="button"
              onClick={() => onChange(active ? '' : opt)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                active
                  ? 'bg-cv-accent-red/22 border-cv-accent-red text-cv-accent-red-light'
                  : 'bg-cv-surface-elevated border-cv-glass-border text-cv-text-muted hover:text-white'
              }`}
            >
              {opt}
            </button>
          );
        })}
      </div>
    </div>
  );
}
