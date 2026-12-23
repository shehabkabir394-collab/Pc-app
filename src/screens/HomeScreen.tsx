import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Baby,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Film,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Star,
  Tv,
  X,
} from 'lucide-react';
import type { HomeFeedData, MediaItem, ReelItem, SportsMatch, StreamingPlatform } from '../types/media';
import { isMatchEnded, matchHasTeams } from '../types/media';
import { MovieApiService } from '../data/apiService';
import {
  bestHeroImageUrl,
  bestPosterUrl,
  categoryLabel,
  exploreCategories,
  formatDurationMs,
  isAdultCategoryPath,
  isKidsBlockedCategoryPath,
  isNollywoodSection,
  kidsQuickNavTabs,
  quickNavTabs,
  resolveApiUrl,
  streamingPlatforms,
} from '../data/contentRules';
import { useAppStore } from '../data/store';
import {
  GeneratedPosterFallback,
  HorizontalScrollRow,
  MoviePosterCard,
  SectionHeaderRow,
} from '../components/MovieComponents';
import { SportsTeamBadge } from '../components/SportsTeamBadge';

interface HomeScreenProps {
  onOpenWatch: (item: MediaItem) => void;
  onOpenCategory: (categoryPath: string) => void;
  onOpenRanking: (rankingKey: string) => void;
  onOpenPlatform: (platformName: string) => void;
  onOpenReels: (initialId?: string) => void;
  onOpenSports: () => void;
  onOpenRequest: () => void;
  onShowToast: (msg: string) => void;
}

export function HomeScreen({
  onOpenWatch,
  onOpenCategory,
  onOpenRanking,
  onOpenPlatform,
  onOpenReels,
  onOpenSports,
  onOpenRequest,
  onShowToast,
}: HomeScreenProps) {
  const {
    prefs,
    effectiveFamilySafe,
    savedPaths,
    watchHistory,
    toggleWatchlist,
    removeWatchHistoryItem,
  } = useAppStore();
  const kidsMode = Boolean(prefs.kidsMode);
  const [feed, setFeed] = useState<HomeFeedData | null>(() =>
    MovieApiService.peekHomeFeed(prefs.apiLanguage, effectiveFamilySafe, kidsMode)
  );
  const [liveTop10, setLiveTop10] = useState<MediaItem[]>(() =>
    (MovieApiService.peekHomeFeed(prefs.apiLanguage, effectiveFamilySafe, kidsMode)?.trending || []).slice(0, 10)
  );
  const [isLoading, setIsLoading] = useState(
    () => !MovieApiService.peekHomeFeed(prefs.apiLanguage, effectiveFamilySafe, kidsMode)
  );
  const [isRetrying, setIsRetrying] = useState(false);

  const [activeTab, setActiveTab] = useState<string>('home');
  const [tabItems, setTabItems] = useState<MediaItem[]>([]);
  const [tabLoading, setTabLoading] = useState(false);
  const [tabRetryKey, setTabRetryKey] = useState(0);

  useEffect(() => {
    setActiveTab('home');
  }, [kidsMode]);

  const loadFeed = useCallback(
    async (retryLive = false) => {
      if (retryLive) {
        setIsRetrying(true);
      } else {
        const cached = MovieApiService.peekHomeFeed(prefs.apiLanguage, effectiveFamilySafe, kidsMode);
        if (cached) {
          setFeed(cached);
          if (cached.trending?.length) {
            setLiveTop10(cached.trending.slice(0, 10));
          }
          setIsLoading(false);
        } else {
          setIsLoading(true);
        }
      }
      try {
        const data = await MovieApiService.getHomeFeed(
          prefs.apiLanguage,
          effectiveFamilySafe,
          retryLive,
          kidsMode
        );
        setFeed(data);
        if (data.trending?.length) {
          setLiveTop10(data.trending.slice(0, 10));
        }
        if (retryLive) {
          onShowToast(
            data.isFromArchive || data.isFromFallback
              ? 'Live upstream unavailable — showing local archive catalog.'
              : 'Synced with live catalog.'
          );
        }
      } finally {
        setIsLoading(false);
        setIsRetrying(false);
      }
    },
    [prefs.apiLanguage, effectiveFamilySafe, kidsMode, onShowToast]
  );

  useEffect(() => {
    loadFeed(false);
  }, [loadFeed]);

  // Real-time Trending Top 10 live subscription (SSE + instant refresh)
  useEffect(() => {
    return MovieApiService.subscribeRealtimeTrendingTop10(
      prefs.apiLanguage,
      effectiveFamilySafe,
      kidsMode,
      (snap) => {
        if (snap.items.length > 0) {
          setLiveTop10(snap.items.slice(0, 10));
        }
      }
    );
  }, [prefs.apiLanguage, effectiveFamilySafe, kidsMode]);

  useEffect(() => {
    if (activeTab === 'home') return;
    let active = true;
    const cached = MovieApiService.peekCatalog(
      activeTab,
      1,
      prefs.apiLanguage,
      effectiveFamilySafe,
      kidsMode
    );
    if (cached) {
      setTabItems(cached.items);
      setTabLoading(false);
    } else {
      setTabLoading(true);
    }
    MovieApiService.getCatalog(
      activeTab,
      1,
      prefs.apiLanguage,
      effectiveFamilySafe,
      kidsMode
    ).then((res) => {
      if (active) {
        setTabItems(res.items);
        setTabLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [activeTab, prefs.apiLanguage, effectiveFamilySafe, kidsMode, tabRetryKey]);

  const handleToggleHeroWatchlist = useCallback(
    (item: MediaItem) => {
      const added = toggleWatchlist({
        path: item.path,
        title: item.title,
        poster: bestPosterUrl(item),
        typeBadge: item.typeBadge || item.type || 'Movie',
        rating: item.rating,
        quality: item.quality,
      });
      onShowToast(added ? `Added "${item.title}" to My List` : `Removed "${item.title}" from My List`);
    },
    [toggleWatchlist, onShowToast]
  );

  const explorePairs = useMemo(() => {
    const list = exploreCategories.filter((c) => {
      if (effectiveFamilySafe && isAdultCategoryPath(c.categoryPath)) return false;
      if (kidsMode && isKidsBlockedCategoryPath(c.categoryPath)) return false;
      return true;
    });
    const half = Math.ceil(list.length / 2);
    return {
      row1: list.slice(0, half),
      row2: list.slice(half),
    };
  }, [effectiveFamilySafe, kidsMode]);

  const visibleNavTabs = kidsMode ? kidsQuickNavTabs : quickNavTabs;

  const { regularSections, nollywoodSections } = useMemo(() => {
    const secs = feed?.sections || [];
    const regular: typeof secs = [];
    const nolly: typeof secs = [];
    for (const s of secs) {
      if (isNollywoodSection(s)) nolly.push(s);
      else regular.push(s);
    }
    return { regularSections: regular, nollywoodSections: nolly };
  }, [feed?.sections]);

  return (
    <div className="pb-12">
      {/* Quick navigation pill strip */}
      <div className="border-b border-cv-glass-border/60 bg-[#060914]/55">
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar px-4 md:px-6 py-2.5">
          {visibleNavTabs.map(([label, key]) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`px-3 py-1.5 rounded-full font-mono text-[11px] font-bold tracking-wide border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-cv-accent-red-deep text-white border-cv-accent-red-light/50 shadow-sm shadow-red-900/40'
                    : 'bg-cv-surface/85 text-cv-text-muted border-cv-glass-border hover:text-white hover:border-cv-glass-border-strong'
                }`}
              >
                {label}
              </button>
            );
          })}

          {!kidsMode && (
            <>
              <button
                type="button"
                onClick={() => onOpenReels()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full font-mono text-[11px] font-bold tracking-wide bg-cv-accent-red/14 text-cv-accent-red-light border border-cv-accent-red/35 hover:bg-cv-accent-red/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Film className="w-3.5 h-3.5" />
                <span>REELS</span>
              </button>

              <button
                type="button"
                onClick={onOpenSports}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full font-mono text-[11px] font-bold tracking-wide bg-cv-emerald/14 text-cv-emerald border border-cv-emerald/35 hover:bg-cv-emerald/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Radio className="w-3.5 h-3.5" />
                <span>LIVE SPORTS</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Inline category preview when a quick tab other than HOME is selected */}
      {activeTab !== 'home' ? (
        <div className="px-4 md:px-6 pt-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-1 h-5 rounded-full bg-cv-accent-red shrink-0" />
              <h1 className="font-display font-bold text-xl text-cv-text-primary truncate">
                {categoryLabel(activeTab)}
              </h1>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab('home')}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-cv-surface border border-cv-glass-border text-cv-text-muted hover:text-white cursor-pointer"
              >
                Back to Home
              </button>
              <button
                type="button"
                onClick={() => onOpenCategory(activeTab)}
                className="px-3 py-1.5 rounded-xl text-xs font-display font-bold bg-cv-accent-red/18 border border-cv-glass-border-strong text-cv-accent-red-light hover:bg-cv-accent-red/30 cursor-pointer"
              >
                Full Grid ›
              </button>
            </div>
          </div>

          {tabLoading ? (
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4">
              {Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="space-y-1.5">
                  <div className="aspect-[2/3] rounded-[12px] bg-cv-surface border border-cv-glass-border animate-pulse" />
                  <div className="h-3 w-4/5 rounded bg-cv-surface animate-pulse" />
                </div>
              ))}
            </div>
          ) : tabItems.length === 0 ? (
            <div className="py-16 px-4 text-center rounded-2xl bg-cv-surface border border-cv-glass-border text-cv-text-muted text-sm space-y-3">
              <p>No titles found in this category.</p>
              <button
                type="button"
                onClick={() => setTabRetryKey((k) => k + 1)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/40 text-cv-accent-red-light font-display text-xs font-bold hover:bg-cv-accent-red/30 cursor-pointer transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4">
              {tabItems.map((item) => (
                <MoviePosterCard
                  key={`${item.path}_${item.id}`}
                  item={item}
                  onClick={() => onOpenWatch(item)}
                />
              ))}
            </div>
          )}
        </div>
      ) : isLoading || !feed ? (
        <div className="px-4 md:px-6 pt-6 space-y-6">
          <div className="w-full h-[360px] md:h-[440px] rounded-3xl bg-cv-surface border border-cv-glass-border animate-pulse" />
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="aspect-[2/3] rounded-xl bg-cv-surface animate-pulse" />
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-8 pt-4 md:pt-5">
          {/* Only Kids Banner */}
          {kidsMode && (
            <div className="px-4 md:px-6">
              <div className="p-3.5 rounded-2xl bg-gradient-to-r from-[#0F2922] via-[#131C33] to-[#1A142D] border border-cv-emerald/35 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-xl bg-cv-emerald/20 border border-cv-emerald/40 flex items-center justify-center shrink-0">
                    <Baby className="w-5 h-5 text-cv-emerald" />
                  </span>
                  <div className="min-w-0">
                    <p className="font-display font-bold text-sm text-white truncate">
                      Only Kids Mode Active
                    </p>
                    <p className="text-xs text-cv-text-muted truncate">
                      Showing cartoons, animation, and kid-friendly series only.
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-cv-emerald/20 border border-cv-emerald/40 font-mono text-[10px] font-bold text-cv-emerald shrink-0">
                  CARTOONS ONLY
                </span>
              </div>
            </div>
          )}

          {/* Hero Spotlight Carousel */}
          {feed.banners.length > 0 && (
            <div className="px-4 md:px-6">
              <HeroSpotlightCarousel
                items={feed.banners}
                savedPaths={savedPaths}
                onWatch={onOpenWatch}
                onToggleSave={handleToggleHeroWatchlist}
              />
            </div>
          )}

          {/* Continue Watching (half-watched resume history) */}
          {watchHistory.length > 0 && (
            <section className="space-y-3">
              <SectionHeaderRow
                title="Continue Watching"
                badge={`${watchHistory.length}`}
              />
              <HorizontalScrollRow className="gap-3">
                {watchHistory.slice(0, 15).map((entry) => {
                  const pct =
                    entry.durationMs > 0
                      ? Math.min(100, Math.max(4, Math.round((entry.positionMs / entry.durationMs) * 100)))
                      : 10;
                  const poster = resolveApiUrl(entry.poster);
                  const resumeItem: MediaItem = {
                    id: entry.path,
                    subjectId: '',
                    path: entry.path,
                    title: entry.title,
                    type: entry.isSeries ? 'Series' : 'Movie',
                    mediaType: entry.isSeries ? 'series' : 'movie',
                    typeBadge: entry.isSeries ? 'SERIES' : 'MOVIE',
                    quality: 'RESUME',
                    language: '',
                    audioLanguage: '',
                    country: '',
                    year: '',
                    releaseDate: '',
                    uploadedAtMs: entry.updatedAt,
                    genre: '',
                    platform: '',
                    views: 0,
                    rating: '',
                    status: '',
                    totalEpisodes: entry.episode || 0,
                    storyline: '',
                    description: '',
                    poster: entry.poster,
                    rawPoster: entry.poster,
                    previewImage: entry.poster,
                    bannerImage: entry.poster,
                    isAnime: false,
                    isAdult: false,
                    isHindiDubbed: false,
                    isUpcoming: false,
                    hasResource: true,
                    paletteColors: [],
                  };
                  return (
                    <div
                      key={entry.path}
                      className="group relative w-[186px] sm:w-[210px] shrink-0 rounded-2xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong overflow-hidden transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenWatch(resumeItem)}
                        className="w-full text-left cursor-pointer"
                      >
                        <div className="relative aspect-video bg-cv-surface-elevated overflow-hidden">
                          {poster ? (
                            <img
                              src={poster}
                              alt={entry.title}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                              }}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                            />
                          ) : null}
                          <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />
                          <span className="absolute inset-0 flex items-center justify-center">
                            <span className="w-9 h-9 rounded-full bg-cv-accent-red-deep/90 border border-white/30 flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform">
                              <Play className="w-4 h-4 text-white fill-white ml-0.5" />
                            </span>
                          </span>
                          <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/75 font-mono text-[9px] font-semibold text-white/90 tabular-nums">
                            <Clock className="w-2.5 h-2.5 text-cv-accent-red-light" />
                            {formatDurationMs(entry.positionMs)}
                            {entry.durationMs > 0 ? ` / ${formatDurationMs(entry.durationMs)}` : ''}
                          </span>
                        </div>
                        <div className="w-full h-1 bg-white/10">
                          <div className="h-full bg-cv-accent-red" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="p-2.5">
                          <p className="text-xs font-bold text-white truncate">{entry.title}</p>
                          <p className="text-[10px] text-cv-text-muted truncate mt-0.5">
                            {entry.isSeries
                              ? `Resume S${entry.season || 1} · Ep ${entry.episode || 1}`
                              : 'Tap to resume'}
                          </p>
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${entry.title} from continue watching`}
                        onClick={() => removeWatchHistoryItem(entry.path)}
                        className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/70 hover:bg-cv-accent-red-deep text-white/80 hover:text-white flex items-center justify-center opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </HorizontalScrollRow>
            </section>
          )}

          {/* Streaming Platforms strip */}
          {!kidsMode && (
            <section className="space-y-3">
              <SectionHeaderRow title="Streaming Platforms" badge={`${streamingPlatforms.length}`} />
              <HorizontalScrollRow className="gap-2.5">
                {streamingPlatforms.map((plat) => (
                  <PlatformChipCard
                    key={plat.name}
                    platform={plat}
                    onClick={() => onOpenPlatform(plat.name)}
                  />
                ))}
              </HorizontalScrollRow>
            </section>
          )}

          {/* Live Sports Preview */}
          {feed.sportsPreview.length > 0 && (
            <section className="space-y-3">
              <SectionHeaderRow
                title="Live Sports"
                badge={`${feed.sportsPreview.filter((m) => m.live).length || feed.sportsPreview.length} LIVE`}
                actionLabel="All Matches ›"
                onActionClick={onOpenSports}
              />
              <HorizontalScrollRow className="gap-3">
                {feed.sportsPreview.slice(0, 8).map((match) => (
                  <HomeSportsPreviewCard
                    key={match.id}
                    match={match}
                    onClick={onOpenSports}
                  />
                ))}
              </HorizontalScrollRow>
            </section>
          )}

          {/* Reels & ShortTV Preview */}
          {feed.reelsPreview.length > 0 && (
            <section className="space-y-3">
              <SectionHeaderRow
                title="Reels & ShortTV"
                badge="HD"
                actionLabel="Watch Reels ›"
                onActionClick={() => onOpenReels()}
              />
              <HorizontalScrollRow className="gap-3">
                {feed.reelsPreview.slice(0, 10).map((reel) => (
                  <HomeReelPreviewCard
                    key={reel.id}
                    reel={reel}
                    onClick={() => onOpenReels(reel.id)}
                  />
                ))}
              </HorizontalScrollRow>
            </section>
          )}

          {/* Last 24h Updates */}
          {feed.updates24h.length > 0 && (
            <section className="space-y-3">
              <SectionHeaderRow
                title="Last 24h Updates"
                badge="NEW"
                actionLabel="See All ›"
                onActionClick={() => onOpenCategory('/updates-24h')}
              />
              <HorizontalScrollRow className="gap-3">
                {feed.updates24h.slice(0, 24).map((item) => (
                  <MoviePosterCard
                    key={`u24_${item.path}_${item.id}`}
                    item={item}
                    onClick={() => onOpenWatch(item)}
                    className="w-[126px] sm:w-[144px] md:w-[158px] shrink-0"
                  />
                ))}
              </HorizontalScrollRow>
            </section>
          )}

          {/* Explore Categories 2-row horizontal strip */}
          <section className="space-y-3">
            <SectionHeaderRow
              title="Explore Categories"
              actionLabel="All A–Z ›"
              onActionClick={() => onOpenCategory('/all')}
            />
            <div className="overflow-x-auto no-scrollbar px-4 md:px-6">
              <div className="flex flex-col gap-2.5 w-max">
                {[explorePairs.row1, explorePairs.row2].map((row, rowIdx) => (
                  <div key={rowIdx} className="flex items-center gap-2.5">
                    {row.map((cat) => (
                      <button
                        key={cat.categoryPath}
                        type="button"
                        onClick={() => onOpenCategory(cat.categoryPath)}
                        className="w-[162px] px-3.5 py-2.5 rounded-[14px] bg-cv-surface/90 border border-cv-glass-border hover:border-cv-glass-border-strong hover:bg-cv-surface-elevated flex items-center gap-2.5 text-left transition-colors cursor-pointer"
                      >
                        <span className="text-xl leading-none shrink-0">{cat.icon}</span>
                        <div className="min-w-0 flex-1">
                          <p className="font-display text-[13px] font-bold text-cv-text-primary truncate">
                            {cat.title}
                          </p>
                          <p className="text-[11px] text-cv-text-muted truncate">{cat.bnLabel}</p>
                        </div>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Trending Top 10 Real-Time Ranked Shelf */}
          {(liveTop10.length > 0 || feed.trending.length > 0) && (
            <section className="space-y-3 cv-perf-shelf">
              <SectionHeaderRow
                title="Trending Top 10"
                badge="LIVE · TOP 10"
                badgeLive
                actionLabel="Charts ›"
                onActionClick={() => onOpenRanking('top')}
              />
              <HorizontalScrollRow className="gap-3">
                {(() => {
                  if (liveTop10.length === 0) return feed.trending.slice(0, 10);
                  const mlbdTrend = feed.trending.filter((x) =>
                    (x.path || '').toLowerCase().startsWith('/mlbd/')
                  );
                  if (mlbdTrend.length === 0) return liveTop10.slice(0, 10);
                  const out: typeof liveTop10 = [];
                  const seen = new Set<string>();
                  const add = (it: (typeof liveTop10)[number]) => {
                    const key = (it.title || it.path || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
                    if (!key || seen.has(key)) return;
                    seen.add(key);
                    out.push(it);
                  };
                  let i = 0;
                  let j = 0;
                  while (out.length < 10 && (i < liveTop10.length || j < mlbdTrend.length)) {
                    if (i < liveTop10.length) add(liveTop10[i++]);
                    if (out.length < 10 && j < mlbdTrend.length) add(mlbdTrend[j++]);
                    if (out.length < 10 && i < liveTop10.length) add(liveTop10[i++]);
                  }
                  return out.slice(0, 10);
                })().map((item, idx) => (
                  <MoviePosterCard
                    key={`tr_${item.path}_${item.id}`}
                    item={item}
                    rankNumber={idx + 1}
                    onClick={() => {
                      MovieApiService.reportTrendingActivity(item, 'view');
                      onOpenWatch(item);
                    }}
                    className="w-[132px] sm:w-[150px] md:w-[164px] shrink-0"
                  />
                ))}
              </HorizontalScrollRow>
            </section>
          )}

          {/* Curated Sections */}
          {regularSections.map((section) => (
            <section key={`${section.title}_${section.categoryPath}`} className="space-y-3 cv-perf-shelf">
              <SectionHeaderRow
                title={section.title}
                badge={section.badge || undefined}
                actionLabel={section.categoryPath ? 'More ›' : undefined}
                onActionClick={
                  section.categoryPath ? () => onOpenCategory(section.categoryPath) : undefined
                }
              />
              <HorizontalScrollRow className="gap-3">
                {section.items.slice(0, 60).map((item) => (
                  <MoviePosterCard
                    key={`sec_${section.title}_${item.path}_${item.id}`}
                    item={item}
                    onClick={() => onOpenWatch(item)}
                    className="w-[126px] sm:w-[144px] md:w-[158px] shrink-0"
                  />
                ))}
              </HorizontalScrollRow>
            </section>
          ))}

          {/* Coming Soon */}
          {feed.upcoming.length > 0 && (
            <section className="space-y-3 cv-perf-shelf">
              <SectionHeaderRow title="Coming Soon" badge="UPCOMING" />
              <HorizontalScrollRow className="gap-3">
                {feed.upcoming.slice(0, 20).map((item) => (
                  <MoviePosterCard
                    key={`up_${item.path}_${item.id}`}
                    item={item}
                    onClick={() => onOpenWatch(item)}
                    className="w-[126px] sm:w-[144px] md:w-[158px] shrink-0"
                  />
                ))}
              </HorizontalScrollRow>
            </section>
          )}

          {/* Latest Movies & Series Grid */}
          {feed.latestGrid.length > 0 && (
            <section className="px-4 md:px-6 space-y-4">
              <SectionHeaderRow
                title={kidsMode ? 'More Cartoons & Animated' : 'Latest Movies & Series'}
                badge={
                  feed.totalArchiveCount
                    ? `${feed.totalArchiveCount.toLocaleString()} TITLES`
                    : `${feed.latestGrid.length}`
                }
                actionLabel="Full Catalog ›"
                onActionClick={() => onOpenCategory(kidsMode ? '/genre/animation' : '/all')}
                className="px-0"
              />
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4">
                {feed.latestGrid.map((item) => (
                  <MoviePosterCard
                    key={`grid_${item.path}_${item.id}`}
                    item={item}
                    onClick={() => onOpenWatch(item)}
                  />
                ))}
              </div>
              <div className="pt-2 flex justify-center">
                <button
                  type="button"
                  onClick={() => onOpenCategory(kidsMode ? '/genre/animation' : '/all')}
                  className="px-6 py-3 rounded-2xl bg-cv-surface border border-cv-glass-border-strong hover:bg-cv-surface-elevated hover:border-cv-accent-red/60 font-display font-bold text-sm text-cv-text-primary transition-colors cursor-pointer"
                >
                  {kidsMode ? 'Browse All Cartoons ›' : 'Browse Full A–Z Catalog ›'}
                </button>
              </div>
            </section>
          )}

          {/* Nollywood Movies always placed at the very bottom */}
          {nollywoodSections.map((section) => (
            <section key={`nolly_${section.title}_${section.categoryPath}`} className="space-y-3 cv-perf-shelf">
              <SectionHeaderRow
                title={section.title}
                badge={section.badge || 'NOLLYWOOD'}
                actionLabel={section.categoryPath ? 'More ›' : undefined}
                onActionClick={
                  section.categoryPath ? () => onOpenCategory(section.categoryPath) : undefined
                }
              />
              <HorizontalScrollRow className="gap-3">
                {section.items.slice(0, 60).map((item) => (
                  <MoviePosterCard
                    key={`nolly_sec_${section.title}_${item.path}_${item.id}`}
                    item={item}
                    onClick={() => onOpenWatch(item)}
                    className="w-[126px] sm:w-[144px] md:w-[158px] shrink-0"
                  />
                ))}
              </HorizontalScrollRow>
            </section>
          ))}

          {/* Archive / Retry sync notice */}
          {(feed.isFromArchive || feed.isFromFallback) && (
            <div className="px-4 md:px-6">
              <button
                type="button"
                onClick={() => loadFeed(true)}
                disabled={isRetrying}
                className="w-full p-3.5 rounded-2xl bg-cv-surface/85 border border-cv-glass-border hover:border-cv-glass-border-strong flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-cv-text-primary">
                    {feed.totalArchiveCount
                      ? `Browsing bundled ${feed.totalArchiveCount.toLocaleString()}-title MovieStream BD archive`
                      : 'Browsing offline sample catalog'}
                  </p>
                  <p className="text-[11px] text-cv-text-muted mt-0.5">
                    Tap to check live server availability and refresh shelves.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cv-accent-red/15 border border-cv-accent-red/30 font-mono text-[11px] font-bold text-cv-accent-red-light shrink-0">
                  <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
                  {isRetrying ? 'Syncing' : 'Retry'}
                </span>
              </button>
            </div>
          )}

          {/* Request CTA Card */}
          <div className="px-4 md:px-6">
            <div className="p-5 rounded-2xl bg-gradient-to-r from-[#1A0E16] via-cv-surface to-[#0D1326] border border-cv-glass-border-strong flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="font-display font-bold text-base md:text-lg text-white">
                  Can&apos;t find a title?
                </h3>
                <p className="text-xs md:text-sm text-cv-text-muted mt-0.5">
                  Request any movie, web series, K-Drama, or anime with your preferred audio dub.
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenRequest}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white font-display font-bold text-sm transition-colors shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Request Title
              </button>
            </div>
          </div>

          {/* Footer */}
          <footer className="px-4 md:px-6 pt-2 pb-4 text-center space-y-1">
            <p className="font-display font-extrabold text-sm text-white">
              MovieStream<span className="text-cv-accent-red-light">BD</span>
            </p>
            <p className="text-xs text-cv-text-muted">
              Movies · Web Series · Anime · K-Drama · Live Sports
            </p>
          </footer>
        </div>
      )}
    </div>
  );
}

function HeroSpotlightCarousel({
  items,
  savedPaths,
  onWatch,
  onToggleSave,
}: {
  items: MediaItem[];
  savedPaths: Set<string>;
  onWatch: (item: MediaItem) => void;
  onToggleSave: (item: MediaItem) => void;
}) {
  const slides = items.slice(0, 6);
  const [index, setIndex] = useState(0);
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [failedBgMap, setFailedBgMap] = useState<Record<string, boolean>>({});
  const [failedThumbMap, setFailedThumbMap] = useState<Record<string, boolean>>({});

  const containerRef = React.useRef<HTMLDivElement>(null);
  const pointerStartRef = React.useRef<{
    id: number;
    x: number;
    y: number;
    locked: 'h' | 'v' | null;
  } | null>(null);
  const didSwipeRef = React.useRef(false);

  const safeIdx = slides.length > 0 ? ((index % slides.length) + slides.length) % slides.length : 0;

  useEffect(() => {
    if (slides.length <= 1 || isDragging || isHovered) return;
    const timer = setInterval(() => {
      setIndex((prev) => (prev + 1) % slides.length);
    }, 5500);
    return () => clearInterval(timer);
  }, [slides.length, isDragging, isHovered, safeIdx]);

  if (slides.length === 0) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a')) return;
    pointerStartRef.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      locked: null,
    };
    didSwipeRef.current = false;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerStartRef.current;
    if (!start || start.id !== e.pointerId) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;

    if (start.locked === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        start.locked = 'v';
        pointerStartRef.current = null;
        return;
      }
      start.locked = 'h';
      setIsDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore pointer capture issues
      }
    }

    if (start.locked === 'h') {
      didSwipeRef.current = true;
      setDragOffset(slides.length <= 1 ? dx * 0.2 : dx);
    }
  };

  const finishSwipe = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerStartRef.current;
    if (!start || start.id !== e.pointerId) return;
    const dx = e.clientX - start.x;
    const width = containerRef.current?.clientWidth || 320;
    const threshold = Math.max(40, Math.min(72, width * 0.16));

    if (start.locked === 'h' && slides.length > 1) {
      if (dx < -threshold) {
        setIndex((prev) => (prev + 1) % slides.length);
      } else if (dx > threshold) {
        setIndex((prev) => (prev - 1 + slides.length) % slides.length);
      }
    }

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    pointerStartRef.current = null;
    setIsDragging(false);
    setDragOffset(0);
    if (didSwipeRef.current) {
      setTimeout(() => {
        didSwipeRef.current = false;
      }, 80);
    }
  };

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishSwipe}
      onPointerCancel={finishSwipe}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={`relative w-full min-h-[340px] sm:min-h-[390px] md:min-h-[440px] rounded-[24px] overflow-hidden bg-cv-surface border border-cv-glass-border-strong shadow-2xl shadow-black/60 touch-pan-y select-none ${
        isDragging ? 'cursor-grabbing' : slides.length > 1 ? 'cursor-grab' : ''
      }`}
    >
      {/* Horizontal sliding track */}
      <div
        className={`flex w-full h-full ${
          isDragging ? '' : 'transition-transform duration-300 ease-out'
        }`}
        style={{
          transform: `translate3d(calc(-${safeIdx * 100}% + ${dragOffset}px), 0, 0)`,
        }}
      >
        {slides.map((slide, sIdx) => {
          const slideKey = `${slide.path || slide.id || 'slide'}_${sIdx}`;
          const heroUrl = bestHeroImageUrl(slide);
          const posterUrl = bestPosterUrl(slide);
          const isSaved = savedPaths.has(slide.path);
          const bgFailed = Boolean(failedBgMap[slideKey]);
          const thumbFailed = Boolean(failedThumbMap[slideKey]);

          return (
            <div
              key={slideKey}
              className="relative w-full shrink-0 min-h-[340px] sm:min-h-[390px] md:min-h-[440px] flex items-end"
            >
              {/* Backdrop image */}
              <img
                src={!bgFailed && heroUrl ? heroUrl : '/images/hero-fallback.jpg'}
                alt={slide.title}
                draggable={false}
                referrerPolicy="no-referrer"
                onError={() => {
                  if (!bgFailed) {
                    setFailedBgMap((prev) => ({ ...prev, [slideKey]: true }));
                  }
                }}
                className="absolute inset-0 w-full h-full object-cover object-center pointer-events-none"
              />
              {/* Cinematic scrim gradients */}
              <div className="absolute inset-0 bg-gradient-to-t from-[#050711] via-[#050711]/70 to-[#050711]/25 pointer-events-none" />
              <div className="absolute inset-0 bg-gradient-to-r from-[#050711]/95 via-[#050711]/55 to-transparent pointer-events-none" />

              {/* Content */}
              <div className="relative z-10 w-full p-5 sm:p-7 md:p-9 pb-10 flex items-end gap-5 md:gap-7">
                {/* Poster thumb */}
                <div className="hidden sm:block w-[112px] md:w-[144px] aspect-[2/3] rounded-2xl overflow-hidden border border-white/25 shadow-2xl shrink-0 bg-cv-surface-elevated">
                  {!thumbFailed && posterUrl ? (
                    <img
                      src={posterUrl}
                      alt={`${slide.title} cover`}
                      draggable={false}
                      referrerPolicy="no-referrer"
                      onError={() => {
                        if (!thumbFailed) {
                          setFailedThumbMap((prev) => ({ ...prev, [slideKey]: true }));
                        }
                      }}
                      className="w-full h-full object-cover pointer-events-none"
                    />
                  ) : (
                    <GeneratedPosterFallback item={slide} />
                  )}
                </div>

                <div className="min-w-0 flex-1 max-w-2xl space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-cv-accent-red/25 border border-cv-accent-red-light/40 font-mono text-[10px] font-bold tracking-wider text-cv-accent-red-light">
                      ★ FEATURED SPOTLIGHT
                    </span>
                    {slide.quality && (
                      <span className="px-2 py-0.5 rounded-md bg-black/60 border border-cv-emerald/35 font-mono text-[10px] font-bold text-cv-emerald">
                        {slide.quality.toUpperCase()}
                      </span>
                    )}
                    {slide.rating && slide.rating !== '0' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/60 font-mono text-[11px] font-semibold text-white tabular-nums">
                        <Star className="w-3 h-3 text-cv-gold fill-cv-gold" />
                        {slide.rating}
                      </span>
                    )}
                    <span className="text-xs text-cv-text-muted font-medium">
                      {[slide.typeBadge || slide.type, slide.year, slide.language]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>

                  <h1 className="font-display font-extrabold text-2xl sm:text-3xl md:text-4xl text-white tracking-tight leading-[1.1] line-clamp-2">
                    {slide.title}
                  </h1>

                  {(slide.storyline || slide.description || slide.genre) && (
                    <p className="text-xs sm:text-sm text-white/80 line-clamp-2 leading-relaxed">
                      {slide.storyline || slide.description || slide.genre}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5 pt-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (!didSwipeRef.current) onWatch(slide);
                      }}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white font-display font-bold text-sm shadow-lg shadow-red-950/60 transition-colors cursor-pointer"
                    >
                      <Play className="w-4 h-4 fill-white" />
                      Watch Now
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!didSwipeRef.current) onToggleSave(slide);
                      }}
                      className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-display font-bold text-sm border backdrop-blur-md transition-colors cursor-pointer ${
                        isSaved
                          ? 'bg-cv-emerald/20 border-cv-emerald/50 text-cv-emerald'
                          : 'bg-white/10 hover:bg-white/18 border-white/25 text-white'
                      }`}
                    >
                      {isSaved ? <Check className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
                      {isSaved ? 'Saved' : 'My List'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Slide counter pill */}
      {slides.length > 1 && (
        <div className="absolute top-3.5 right-3.5 z-20 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-sm border border-white/15 font-mono text-[10px] font-semibold text-white/90 tabular-nums pointer-events-none">
          {safeIdx + 1} / {slides.length}
        </div>
      )}

      {/* Prev / Next arrows */}
      {slides.length > 1 && (
        <>
          <button
            type="button"
            aria-label="Previous spotlight"
            onClick={() => setIndex((prev) => (prev - 1 + slides.length) % slides.length)}
            className="hidden sm:flex absolute left-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-black/50 hover:bg-cv-accent-red-deep border border-white/20 text-white items-center justify-center backdrop-blur-sm transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button
            type="button"
            aria-label="Next spotlight"
            onClick={() => setIndex((prev) => (prev + 1) % slides.length)}
            className="hidden sm:flex absolute right-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-black/50 hover:bg-cv-accent-red-deep border border-white/20 text-white items-center justify-center backdrop-blur-sm transition-colors cursor-pointer"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </>
      )}

      {/* Pagination dots */}
      {slides.length > 1 && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5">
          {slides.map((s, i) => (
            <button
              key={s.path || i}
              type="button"
              aria-label={`Slide ${i + 1}`}
              onClick={() => setIndex(i)}
              className={`h-1.5 rounded-full transition-all cursor-pointer ${
                i === safeIdx ? 'w-6 bg-cv-accent-red' : 'w-1.5 bg-white/35 hover:bg-white/60'
              }`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function PlatformChipCard({
  platform,
  onClick,
}: {
  platform: StreamingPlatform;
  onClick: () => void;
}) {
  const logoSrc = resolveApiUrl(platform.logoUrl);
  const [logoErr, setLogoErr] = useState(!logoSrc);

  useEffect(() => {
    setLogoErr(!logoSrc);
  }, [logoSrc]);

  return (
    <button
      type="button"
      onClick={onClick}
      className="px-3.5 py-2.5 rounded-[14px] bg-cv-surface/90 border border-cv-glass-border hover:border-cv-glass-border-strong hover:bg-cv-surface-elevated flex items-center gap-2.5 shrink-0 transition-colors cursor-pointer"
    >
      <div className="w-8 h-8 rounded-lg bg-cv-surface-elevated border border-white/10 flex items-center justify-center overflow-hidden shrink-0">
        {!logoErr && logoSrc ? (
          <img
            src={logoSrc}
            alt={platform.name}
            referrerPolicy="no-referrer"
            onError={() => setLogoErr(true)}
            className="w-6 h-6 object-contain rounded"
          />
        ) : (
          <span className="font-mono text-[10px] font-bold text-cv-accent-red-light">
            {platform.shortCode}
          </span>
        )}
      </div>
      <span className="font-display text-[13px] font-bold text-cv-text-primary whitespace-nowrap">
        {platform.name}
      </span>
    </button>
  );
}

function HomeSportsPreviewCard({
  match,
  onClick,
}: {
  match: SportsMatch;
  onClick: () => void;
}) {
  const ended = isMatchEnded(match);
  const hasTeams = matchHasTeams(match);

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-[270px] sm:w-[295px] p-3.5 rounded-2xl bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong flex flex-col justify-between gap-3 text-left shrink-0 transition-colors cursor-pointer"
    >
      <div className="flex items-center justify-between gap-2 w-full">
        <span className="text-[11px] font-medium text-cv-text-muted truncate">
          {match.leagueName || match.league || 'Live Sports'}
        </span>
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-mono text-[9px] font-bold shrink-0 ${
            match.live
              ? 'bg-cv-accent-red-deep text-white'
              : ended
                ? 'bg-white/10 text-cv-text-muted'
                : 'bg-cv-emerald/15 text-cv-emerald border border-cv-emerald/30'
          }`}
        >
          {match.live && <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />}
          {match.live ? 'LIVE' : ended ? 'FINAL' : 'SOON'}
        </span>
      </div>

      {hasTeams ? (
        <div className="flex items-center justify-between gap-2 py-1">
          <div className="flex flex-col items-center gap-1 flex-1 min-w-0">
            <SportsTeamBadge
              name={match.team1Name}
              src={match.team1Avatar}
              sizeClass="w-8 h-8"
              textClass="text-[10px]"
            />
            <span className="text-xs font-semibold text-white truncate max-w-full">
              {match.team1Name}
            </span>
          </div>
          <div className="px-2 text-center shrink-0">
            {match.team1Score || match.team2Score ? (
              <span className="font-mono text-sm font-bold text-white tabular-nums">
                {match.team1Score || '0'} – {match.team2Score || '0'}
              </span>
            ) : (
              <span className="font-mono text-xs font-bold text-cv-accent-red-light">VS</span>
            )}
            {match.timeDesc && (
              <p className="text-[10px] text-cv-text-muted mt-0.5 truncate max-w-[92px]">
                {match.timeDesc}
              </p>
            )}
          </div>
          <div className="flex flex-col items-center gap-1 flex-1 min-w-0">
            <SportsTeamBadge
              name={match.team2Name}
              src={match.team2Avatar}
              sizeClass="w-8 h-8"
              textClass="text-[10px]"
            />
            <span className="text-xs font-semibold text-white truncate max-w-full">
              {match.team2Name}
            </span>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2.5 py-2">
          <div className="w-9 h-9 rounded-xl bg-cv-accent-red/18 border border-cv-glass-border-strong flex items-center justify-center shrink-0">
            <Tv className="w-4 h-4 text-cv-accent-red-light" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-white truncate">{match.name}</p>
            {match.timeDesc && (
              <p className="text-[11px] text-cv-text-muted truncate">{match.timeDesc}</p>
            )}
          </div>
        </div>
      )}

      <div
        className={`w-full py-2 rounded-xl text-center font-display text-xs font-bold ${
          match.live
            ? 'bg-cv-accent-red/20 text-cv-accent-red-light border border-cv-accent-red/40'
            : 'bg-cv-surface-elevated text-cv-text-primary border border-cv-glass-border'
        }`}
      >
        {match.live ? 'Watch Live Stream' : 'Match Details'}
      </div>
    </button>
  );
}

function HomeReelPreviewCard({
  reel,
  onClick,
}: {
  reel: ReelItem;
  onClick: () => void;
}) {
  const poster = resolveApiUrl(reel.poster);
  const [failed, setFailed] = useState(!poster);
  const isShort = reel.reelType.toLowerCase() === 'shorttv';
  const durationLabel =
    reel.durationSec > 0
      ? `${Math.floor(reel.durationSec / 60)}:${String(reel.durationSec % 60).padStart(2, '0')}`
      : '';

  return (
    <button
      type="button"
      onClick={onClick}
      className="group relative w-[124px] sm:w-[138px] aspect-[9/14] rounded-2xl overflow-hidden bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong shrink-0 text-left cursor-pointer"
    >
      <img
        src={!failed && poster ? poster : '/images/hero-fallback.jpg'}
        alt={reel.title}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => {
          if (!failed) setFailed(true);
        }}
        className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-[#050711] via-[#050711]/25 to-black/30" />

      <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1">
        <span
          className={`px-1.5 py-0.5 rounded-[6px] font-mono text-[9px] font-bold text-white ${
            isShort ? 'bg-cv-accent-red-deep/90' : 'bg-black/75 border border-white/20'
          }`}
        >
          {isShort ? 'SHORTTV' : 'TRAILER'}
        </span>
        {durationLabel && (
          <span className="px-1.5 py-0.5 rounded-[6px] bg-black/75 font-mono text-[9px] font-semibold text-white tabular-nums">
            {durationLabel}
          </span>
        )}
      </div>

      <div className="absolute inset-0 flex items-center justify-center">
        <span className="w-10 h-10 rounded-full bg-black/70 border border-white/40 group-hover:bg-cv-accent-red-deep group-hover:border-cv-accent-red-light flex items-center justify-center transition-colors">
          <Play className="w-4 h-4 text-white fill-white ml-0.5" />
        </span>
      </div>

      <div className="absolute inset-x-0 bottom-0 p-2.5">
        <p className="font-display text-xs font-bold text-white line-clamp-2 leading-snug">
          {reel.title}
        </p>
      </div>
    </button>
  );
}
