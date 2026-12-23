import { useEffect, useRef } from 'react';

type BackHandler = () => boolean;

interface BackEntry {
  id: number;
  handler: BackHandler;
}

const backStack: BackEntry[] = [];
let nextEntryId = 1;

/**
 * Registers a temporary back-button handler (e.g. open modal, filter sheet, dropdown menu)
 * while `active` is true. Most recently registered active handler runs first (LIFO).
 */
export function useBackHandler(active: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active) return;
    const id = nextEntryId++;
    backStack.push({
      id,
      handler: () => {
        onBackRef.current();
        return true;
      },
    });
    return () => {
      const idx = backStack.findIndex((entry) => entry.id === id);
      if (idx >= 0) backStack.splice(idx, 1);
    };
  }, [active]);
}

export function exitAnyActiveFullscreen(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as Document & {
    webkitFullscreenElement?: Element | null;
    webkitExitFullscreen?: () => Promise<void> | void;
  };
  if (doc.fullscreenElement) {
    void doc.exitFullscreen?.().catch(() => {});
    return true;
  }
  if (doc.webkitFullscreenElement) {
    try {
      void Promise.resolve(doc.webkitExitFullscreen?.()).catch(() => {});
    } catch {
      // ignore
    }
    return true;
  }
  const videos = document.querySelectorAll('video');
  for (let i = 0; i < videos.length; i++) {
    const v = videos[i] as HTMLVideoElement & {
      webkitDisplayingFullscreen?: boolean;
      webkitExitFullscreen?: () => void;
    };
    if (v.webkitDisplayingFullscreen && typeof v.webkitExitFullscreen === 'function') {
      try {
        v.webkitExitFullscreen();
        return true;
      } catch {
        // ignore
      }
    }
  }
  if (document.querySelector('[data-cv-css-fullscreen="1"]')) {
    window.dispatchEvent(new CustomEvent('cv:exit-css-fullscreen'));
    return true;
  }
  return false;
}

export function runTopBackOverlayHandler(): boolean {
  for (let i = backStack.length - 1; i >= 0; i--) {
    const entry = backStack[i];
    if (entry && entry.handler()) {
      return true;
    }
  }
  return false;
}
