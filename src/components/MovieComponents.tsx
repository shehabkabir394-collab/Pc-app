import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  ChevronLeft,
  ChevronRight,
  Globe,
  Lock,
  Play,
  Plus,
  Search,
  Star,
} from 'lucide-react';
import type { MediaItem } from '../types/media';
import { useBackHandler } from '../data/backNavigation';
import { MovieApiService } from '../data/apiService';
import { bestPosterUrl, isHindiDubbed, supportedLanguages } from '../data/contentRules';
import { PWAInstallButton } from './PWAInstallButton';

interface MovieStreamTopBarProps {
  onBrandClick: () => void;
  onSearchClick: () => void;
  onNotificationsClick: () => void;
  onRequestClick: () => void;
  currentLanguage: string;
  onSelectLanguage?: (lang: string) => void;
  notificationCount?: number;
  showBackButton?: boolean;
  onBackClick?: () => void;
  titleOverride?: string;
  kidsMode?: boolean;
  showLockButton?: boolean;
  onLockClick?: () => void;
}

export function MovieStreamLogoMark({ className = 'w-10 h-8' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 120 100"
      className={className}
      aria-hidden="true"
    >
      <g transform="rotate(-10 60 50)">
        <ellipse cx="60" cy="50" rx="50" ry="37" fill="#070B16" stroke="#E53232" strokeWidth="11" />
        <ellipse cx="60" cy="50" rx="43" ry="30" fill="#070B16" />
        <ellipse
          cx="60"
          cy="50"
          rx="50"
          ry="37"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="3.4"
          strokeDasharray="9 11"
          strokeLinecap="round"
        />
        <rect
          x="33"
          y="29"
          width="54"
          height="42"
          rx="10"
          fill="#070B16"
          stroke="#E53232"
          strokeWidth="5.5"
        />
        <path
          d="M51 39.5 L72 50 L51 60.5 Z"
          fill="#E53232"
          stroke="#E53232"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}

export function MovieStreamTopBar({
  onBrandClick,
  onSearchClick,
  onNotificationsClick,
  onRequestClick,
  currentLanguage,
  onSelectLanguage,
  notificationCount = 0,
  showBackButton = false,
  onBackClick,
  titleOverride,
  kidsMode = false,
  showLockButton = false,
  onLockClick,
}: MovieStreamTopBarProps) {
  const [showLangMenu, setShowLangMenu] = useState(false);
  const langRef = useRef<HTMLDivElement>(null);
  const isMac =
    typeof navigator !== 'undefined' &&
    /mac/i.test(navigator.platform || navigator.userAgent || '');

  useBackHandler(showLangMenu, () => setShowLangMenu(false));

  useEffect(() => {
    if (!showLangMenu) return;
    const onDocClick = (e: MouseEvent) => {
      if (langRef.current && !langRef.current.contains(e.target as Node)) {
        setShowLangMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [showLangMenu]);

  return (
    <header className="sticky top-0 z-30 w-full bg-[#060914]/96 md:bg-[#060914]/92 md:backdrop-blur-xl border-b border-cv-glass-border">
      <div className="px-3 md:px-6 py-2.5 flex flex-col gap-2">
        <div className="flex items-center gap-2.5 md:gap-4 w-full">
          {showBackButton && (
            <button
              type="button"
              onClick={onBackClick}
              aria-label="Navigate back"
              className="w-10 h-10 rounded-xl flex items-center justify-center text-cv-text-primary hover:bg-cv-surface-elevated transition-colors shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}

          {titleOverride ? (
            <span className="font-display font-bold text-lg text-cv-text-primary truncate flex-1">
              {titleOverride}
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={onBrandClick}
                className="flex items-center gap-2 rounded-xl px-1 py-1 hover:opacity-90 transition-opacity shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-cv-accent-red"
              >
                <MovieStreamLogoMark className="w-10 h-8 shrink-0 drop-shadow-[0_0_8px_rgba(229,50,50,0.4)]" />
                <span className="font-display font-extrabold text-[17px] tracking-tight text-white whitespace-nowrap">
                  MovieStream<span className="text-[#E53232]">BD</span>
                </span>
                {kidsMode && (
                  <span className="px-1.5 py-0.5 rounded-md bg-cv-emerald/20 border border-cv-emerald/45 font-mono text-[9px] font-bold text-cv-emerald whitespace-nowrap">
                    KIDS
                  </span>
                )}
              </button>

              {!showBackButton ? (
                <button
                  type="button"
                  onClick={onSearchClick}
                  className="hidden md:flex flex-1 max-w-xl mx-auto h-10 px-3.5 rounded-[14px] bg-cv-surface-elevated/85 border border-cv-glass-border-strong hover:border-cv-accent-red/60 items-center gap-2.5 text-left transition-colors cursor-pointer"
                >
                  <Search className="w-4 h-4 text-cv-accent-red-light shrink-0" />
                  <span className="text-sm text-cv-text-muted truncate flex-1">
                    {kidsMode
                      ? 'Search cartoons & animated movies…'
                      : 'Search movies, web series, K-Drama, anime…'}
                  </span>
                  <span className="font-mono text-[10px] font-bold text-cv-accent-red-light bg-cv-accent-red/15 border border-cv-accent-red/30 rounded px-1.5 py-0.5 whitespace-nowrap">
                    {isMac ? '⌘K' : 'Ctrl+K'}
                  </span>
                </button>
              ) : null}

              <div className={`flex-1 ${!showBackButton ? 'md:hidden' : ''}`} />
            </>
          )}

          {(showBackButton || titleOverride) && (
            <button
              type="button"
              onClick={onSearchClick}
              aria-label="Search"
              className="w-9 h-9 rounded-full flex items-center justify-center text-cv-text-primary hover:bg-cv-surface-elevated transition-colors shrink-0 cursor-pointer"
            >
              <Search className="w-5 h-5" />
            </button>
          )}

          {showLockButton && onLockClick && (
            <button
              type="button"
              onClick={onLockClick}
              aria-label="Lock app"
              title="Lock App"
              className="w-9 h-9 rounded-full bg-cv-surface border border-cv-glass-border hover:border-cv-accent-red/50 flex items-center justify-center text-cv-text-primary hover:text-cv-accent-red-light transition-colors shrink-0 cursor-pointer"
            >
              <Lock className="w-4 h-4" />
            </button>
          )}

          <PWAInstallButton variant="header" />

          {onSelectLanguage && (
            <div className="relative shrink-0" ref={langRef}>
              <button
                type="button"
                onClick={() => setShowLangMenu((v) => !v)}
                aria-label="Catalog language"
                className="h-9 px-2.5 rounded-full bg-cv-surface border border-cv-glass-border hover:border-cv-glass-border-strong flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Globe className="w-3.5 h-3.5 text-cv-text-muted" />
                <span className="font-mono text-[11px] font-semibold text-cv-text-primary">
                  {currentLanguage.toUpperCase()}
                </span>
              </button>
              {showLangMenu && (
                <div className="absolute right-0 mt-2 w-44 rounded-2xl bg-cv-surface border border-cv-glass-border-strong shadow-2xl shadow-black/70 py-1.5 z-50">
                  {supportedLanguages.map(([code, label]) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => {
                        setShowLangMenu(false);
                        onSelectLanguage(code);
                      }}
                      className={`w-full px-3.5 py-2 text-left text-sm flex items-center justify-between hover:bg-cv-surface-elevated transition-colors cursor-pointer ${
                        code === currentLanguage ? 'text-cv-accent-red-light font-semibold' : 'text-cv-text-primary'
                      }`}
                    >
                      <span>{label}</span>
                      {code === currentLanguage && <span className="text-cv-accent-red">✓</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onNotificationsClick}
            aria-label="Notifications"
            className="relative w-9 h-9 rounded-full flex items-center justify-center text-cv-text-primary hover:bg-cv-surface-elevated transition-colors shrink-0 cursor-pointer"
          >
            <Bell className="w-5 h-5" />
            {notificationCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-cv-accent-red-deep text-white font-mono text-[10px] font-bold flex items-center justify-center">
                {notificationCount > 9 ? '9+' : notificationCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onRequestClick}
            className="h-9 px-3 rounded-full bg-cv-accent-red/20 border border-cv-glass-border-strong hover:bg-cv-accent-red/30 text-cv-accent-red-light flex items-center gap-1 font-mono text-[11px] font-bold transition-colors shrink-0 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Req</span>
          </button>
        </div>

        {/* Compact mobile search bar matching Android top bar */}
        {!titleOverride && !showBackButton && (
          <button
            type="button"
            onClick={onSearchClick}
            className="md:hidden w-full h-10 px-3.5 rounded-[14px] bg-cv-surface-elevated/90 border border-cv-glass-border-strong flex items-center gap-2.5 text-left cursor-pointer"
          >
            <Search className="w-4 h-4 text-cv-accent-red-light shrink-0" />
            <span className="text-[13px] text-cv-text-muted truncate flex-1">
              {kidsMode
                ? 'Search cartoons & animated movies…'
                : 'Search movies, web series, K-Drama, anime…'}
            </span>
            <span className="font-mono text-[10px] font-bold text-cv-accent-red-light bg-cv-accent-red/15 border border-cv-accent-red/30 rounded px-1.5 py-0.5">
              {kidsMode ? 'KIDS' : 'HOT'}
            </span>
          </button>
        )}
      </div>
    </header>
  );
}

interface GeneratedPosterFallbackProps {
  item: Pick<MediaItem, 'title' | 'type' | 'typeBadge' | 'paletteColors'>;
}

export function GeneratedPosterFallback({ item }: GeneratedPosterFallbackProps) {
  const c1 = item.paletteColors?.[0] || '#EF4444';
  const c2 = item.paletteColors?.[1] || '#050711';
  const badge = (item.typeBadge || item.type || 'MOVIE').toUpperCase();

  return (
    <div
      className="relative w-full h-full flex flex-col justify-end p-2.5 select-none overflow-hidden"
      style={{ backgroundImage: `linear-gradient(135deg, ${c1}, ${c2})` }}
    >
      <div className="absolute inset-0 bg-gradient-to-b from-transparent via-black/25 to-[#050711]/90" />
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="w-11 h-11 rounded-full bg-white/15 border border-white/35 flex items-center justify-center backdrop-blur-sm">
          <Play className="w-5 h-5 text-white fill-white ml-0.5" />
        </div>
      </div>
      <div className="relative z-10 pb-6">
        <p className="font-mono text-[9px] font-bold text-cv-accent-red-light tracking-wide truncate">
          {badge}
        </p>
        <p className="font-display text-[13px] font-bold text-white leading-tight line-clamp-2">
          {item.title}
        </p>
      </div>
    </div>
  );
}

interface MoviePosterCardProps {
  item: MediaItem;
  onClick: () => void;
  className?: string;
  rankNumber?: number;
}

export const MoviePosterCard = React.memo(function MoviePosterCard({
  item,
  onClick,
  className = '',
  rankNumber,
}: MoviePosterCardProps) {
  const posterUrl = bestPosterUrl(item);
  const [imgFailed, setImgFailed] = useState(!posterUrl);
  const hindi = isHindiDubbed(item);

  useEffect(() => {
    setImgFailed(!posterUrl);
  }, [posterUrl]);

  const leftBadge = hindi
    ? 'HINDI'
    : (item.typeBadge || item.type || 'MOVIE').toUpperCase();

  const subMeta = [item.year, item.genre?.split(',')[0]?.trim()].filter(Boolean).join(' · ');

  const handlePrefetch = () => {
    if (item.path) {
      MovieApiService.prefetchDetails(item.path, item.title);
    }
  };

  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={handlePrefetch}
      onFocus={handlePrefetch}
      className={`group text-left flex flex-col focus-visible:outline-2 focus-visible:outline-cv-accent-red rounded-[14px] cursor-pointer ${className}`}
    >
      <div className="relative w-full aspect-[2/3] rounded-[12px] overflow-hidden bg-cv-surface border border-cv-glass-border group-hover:border-cv-glass-border-strong transition-colors">
        {!imgFailed && posterUrl ? (
          <img
            src={posterUrl}
            alt={`${item.title} poster`}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.04]"
          />
        ) : (
          <GeneratedPosterFallback item={item} />
        )}

        {/* Bottom vignette scrim */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#050711]/90 via-[#050711]/40 to-transparent" />

        {/* Top badges */}
        <div className="absolute inset-x-0 top-0 p-1.5 flex items-center justify-between gap-1">
          <span
            className={`px-1.5 py-0.5 rounded-[6px] font-mono text-[9px] font-bold leading-none text-white border border-white/20 truncate max-w-[58%] ${
              hindi ? 'bg-[#DC2626]/95' : 'bg-[#050711]/88'
            }`}
          >
            {leftBadge}
          </span>
          {item.quality && (
            <span className="px-1.5 py-0.5 rounded-[6px] font-mono text-[9px] font-bold leading-none text-cv-emerald bg-[#050711]/80 border border-cv-emerald-light/25 truncate max-w-[42%]">
              {item.quality.toUpperCase()}
            </span>
          )}
        </div>

        {/* Bottom-left rating/episode or rank badge */}
        {rankNumber !== undefined ? (
          <div className="absolute bottom-0 left-0 bg-cv-accent-red-deep/92 text-white font-mono text-xs font-bold px-2.5 py-1 rounded-tr-[10px]">
            #{rankNumber}
          </div>
        ) : (
          <div className="absolute inset-x-0 bottom-0 p-1.5 flex items-center justify-between">
            {item.rating && item.rating !== '0' ? (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[6px] bg-[#050711]/80 text-white font-mono text-[10px] font-semibold tabular-nums">
                <Star className="w-2.5 h-2.5 text-cv-gold fill-cv-gold" />
                {item.rating}
              </span>
            ) : item.totalEpisodes > 0 ? (
              <span className="px-1.5 py-0.5 rounded-[6px] bg-[#050711]/80 text-cv-accent-red-light font-mono text-[10px] font-semibold tabular-nums">
                EP {item.totalEpisodes}
              </span>
            ) : (
              <span />
            )}

            <span className="w-6 h-6 rounded-full bg-cv-accent-red-deep/90 group-hover:bg-cv-accent-red-deep flex items-center justify-center shadow transition-transform duration-150 group-hover:scale-110">
              <Play className="w-3 h-3 text-white fill-white ml-0.5" />
            </span>
          </div>
        )}
      </div>

      <h3 className="mt-1.5 font-sans text-[13px] font-semibold text-cv-text-primary leading-snug truncate w-full group-hover:text-cv-accent-red-light transition-colors">
        {item.title}
      </h3>
      {subMeta && (
        <p className="text-[11px] text-cv-text-muted truncate w-full leading-tight mt-0.5">
          {subMeta}
        </p>
      )}
    </button>
  );
});

interface SectionHeaderRowProps {
  title: string;
  badge?: string;
  badgeLive?: boolean;
  actionLabel?: string;
  onActionClick?: () => void;
  className?: string;
}

export function SectionHeaderRow({
  title,
  badge,
  badgeLive = false,
  actionLabel,
  onActionClick,
  className = 'px-4 md:px-6',
}: SectionHeaderRowProps) {
  return (
    <div className={`flex items-center justify-between gap-3 ${className}`}>
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span className="w-1 h-[18px] rounded-full bg-cv-accent-red shrink-0" />
        <h2 className="font-display font-bold text-[17px] md:text-[19px] text-cv-text-primary truncate tracking-tight">
          {title}
        </h2>
        {badge && (
          <span
            className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-[6px] font-mono text-[10px] font-bold whitespace-nowrap shrink-0 tabular-nums ${
              badgeLive
                ? 'bg-cv-emerald/15 border border-cv-emerald/35 text-cv-emerald'
                : 'bg-cv-accent-red/15 border border-cv-accent-red/25 text-cv-accent-red-light'
            }`}
          >
            {badgeLive && (
              <span className="w-1.5 h-1.5 rounded-full bg-cv-emerald animate-pulse" />
            )}
            {badge}
          </span>
        )}
      </div>
      {actionLabel && onActionClick && (
        <button
          type="button"
          onClick={onActionClick}
          className="font-display font-bold text-[13px] text-cv-accent-red-light hover:text-white px-2 py-1 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function HorizontalScrollRow({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);

  const scrollBy = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const step = Math.max(280, Math.round(el.clientWidth * 0.72));
    el.scrollBy({ left: dir * step, behavior: 'smooth' });
  };

  return (
    <div className="relative group/row">
      <button
        type="button"
        aria-label="Scroll left"
        onClick={() => scrollBy(-1)}
        className="hidden lg:flex opacity-0 group-hover/row:opacity-100 focus:opacity-100 absolute left-2 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-[#060914]/90 border border-cv-glass-border-strong text-white items-center justify-center shadow-lg transition-opacity hover:bg-cv-accent-red-deep cursor-pointer"
      >
        <ChevronLeft className="w-5 h-5" />
      </button>
      <div
        ref={scrollerRef}
        className={`flex overflow-x-auto no-scrollbar scroll-smooth px-4 md:px-6 ${className}`}
      >
        {children}
      </div>
      <button
        type="button"
        aria-label="Scroll right"
        onClick={() => scrollBy(1)}
        className="hidden lg:flex opacity-0 group-hover/row:opacity-100 focus:opacity-100 absolute right-2 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-[#060914]/90 border border-cv-glass-border-strong text-white items-center justify-center shadow-lg transition-opacity hover:bg-cv-accent-red-deep cursor-pointer"
      >
        <ChevronRight className="w-5 h-5" />
      </button>
    </div>
  );
}
