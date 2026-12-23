import React, { useEffect, useState } from 'react';
import { MovieStreamLogoMark } from './MovieComponents';

interface SplashIntroProps {
  onDone: () => void;
}

interface StarDot {
  id: number;
  leftPct: number;
  topPct: number;
  sizePx: number;
  gold: boolean;
  delayMs: number;
  durationMs: number;
}

// Deterministic seeded starfield so hydration/renders are consistent and zero-allocation
const SPLASH_STARS: readonly StarDot[] = Array.from({ length: 36 }, (_, i) => {
  const s1 = Math.sin((i + 1) * 12.9898) * 43758.5453;
  const s2 = Math.sin((i + 1) * 78.233) * 24634.6345;
  const s3 = Math.sin((i + 1) * 39.425) * 19283.1234;
  const r1 = s1 - Math.floor(s1);
  const r2 = s2 - Math.floor(s2);
  const r3 = s3 - Math.floor(s3);
  return {
    id: i,
    leftPct: Math.round(r1 * 960 + 20) / 10,
    topPct: Math.round(r2 * 960 + 20) / 10,
    sizePx: r3 > 0.72 ? 2.5 : r3 > 0.35 ? 1.8 : 1.2,
    gold: r3 > 0.42,
    delayMs: Math.round((r1 * 1400) % 1400),
    durationMs: 1800 + Math.round(r2 * 1600),
  };
});

const SPLASH_SEEN_KEY = 'cv_splash_seen_v1';

export function SplashIntro({ onDone }: SplashIntroProps) {
  const [fadingOut, setFadingOut] = useState(false);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(SPLASH_SEEN_KEY) === '1') {
        onDone();
        return;
      }
      sessionStorage.setItem(SPLASH_SEEN_KEY, '1');
    } catch {
      // ignore storage restrictions
    }

    const fadeTimer = setTimeout(() => {
      setFadingOut(true);
    }, 450);
    const doneTimer = setTimeout(() => {
      onDone();
    }, 680);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        setFadingOut(true);
        setTimeout(onDone, 140);
      }
    };
    window.addEventListener('keydown', onKey);

    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(doneTimer);
      window.removeEventListener('keydown', onKey);
    };
  }, [onDone]);

  const handleDismiss = () => {
    if (fadingOut) return;
    setFadingOut(true);
    setTimeout(onDone, 180);
  };

  return (
    <div
      role="dialog"
      aria-label="MovieStream BD intro"
      onClick={handleDismiss}
      className={`fixed inset-0 z-[10000] cv-splash-backdrop flex flex-col items-center justify-center px-6 select-none cursor-pointer transition-opacity duration-450 ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Twinkling midnight starfield */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
        {SPLASH_STARS.map((star) => (
          <span
            key={star.id}
            className={`absolute rounded-full cv-splash-star ${
              star.gold ? 'bg-[#FDE68A]' : 'bg-white/90'
            }`}
            style={{
              left: `${star.leftPct}%`,
              top: `${star.topPct}%`,
              width: `${star.sizePx}px`,
              height: `${star.sizePx}px`,
              animationDelay: `${star.delayMs}ms`,
              animationDuration: `${star.durationMs}ms`,
              boxShadow: star.gold
                ? '0 0 6px rgba(245, 185, 50, 0.55)'
                : '0 0 4px rgba(255, 255, 255, 0.4)',
            }}
          />
        ))}
      </div>

      {/* Center brand composition matching the video */}
      <div className="relative z-10 flex flex-col items-center max-w-md w-full">
        {/* Horizontal emblem + divider + MovieStreamBD lockup */}
        <div className="cv-splash-lockup flex items-center justify-center gap-3.5 sm:gap-5">
          {/* Tilted crimson film-reel emblem matching the user's logo */}
          <div className="relative w-20 h-16 sm:w-24 sm:h-20 shrink-0 flex items-center justify-center overflow-hidden rounded-full">
            <MovieStreamLogoMark className="w-full h-full drop-shadow-[0_0_18px_rgba(229,50,50,0.5)]" />
            {/* Diagonal white glint sweep */}
            <div
              aria-hidden="true"
              className="cv-splash-glint absolute inset-y-0 -left-1/2 w-1/2 bg-gradient-to-r from-transparent via-white/75 to-transparent blur-[2px] pointer-events-none"
            />
          </div>

          {/* Crisp vertical divider */}
          <div
            aria-hidden="true"
            className="w-[1px] h-11 sm:h-14 bg-gradient-to-b from-white/10 via-white/55 to-white/10 shrink-0"
          />

          {/* Wordmark + dotted subtitle */}
          <div className="flex flex-col items-start">
            <div className="font-display font-extrabold tracking-tight leading-none text-[24px] sm:text-[31px] flex items-baseline">
              <span className="text-white">MovieStream</span>
              <span className="text-[#EF4444]">BD</span>
            </div>
            <p className="mt-1 sm:mt-1.5 text-[10px] sm:text-xs font-medium tracking-[0.14em] text-white/85 flex items-center gap-1.5">
              <span>Watch</span>
              <span className="w-1 h-1 rounded-full bg-white/75 inline-block" />
              <span>Stream</span>
              <span className="w-1 h-1 rounded-full bg-white/75 inline-block" />
              <span>Enjoy</span>
            </p>
          </div>
        </div>

        {/* Expanding warm-gold divider hairline */}
        <div
          aria-hidden="true"
          className="cv-splash-gold-line mt-8 sm:mt-10 w-52 sm:w-64 h-[1.5px] bg-gradient-to-r from-transparent via-[#F5B932] to-transparent"
        />

        {/* Uppercase tagline */}
        <p className="cv-splash-tagline mt-4 sm:mt-5 text-[10px] sm:text-xs font-medium uppercase tracking-[0.26em] text-white/80 text-center">
          Your Entertainment Destination
        </p>

        {/* Gold domain signature */}
        <p className="cv-splash-domain mt-3 sm:mt-4 font-display font-extrabold text-sm sm:text-base uppercase tracking-[0.22em] text-[#F5B932] text-center drop-shadow-[0_0_12px_rgba(245,185,50,0.3)]">
          MOVIESTREAMBD.FUN
        </p>
      </div>
    </div>
  );
}
