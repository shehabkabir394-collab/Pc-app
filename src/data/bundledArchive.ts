import type {
  CatalogPageData,
  EpisodeItem,
  HomeFeedData,
  HomeSection,
  MediaItem,
  ReelItem,
  TitleDetail,
} from '../types/media';
import {
  canonicalTitleKey,
  decodeHtmlText,
  exactTitleKey,
  isAdultCategoryPath,
  isKidsContent,
} from './contentRules';

interface CompactArchiveEntry {
  id: string;
  path: string;
  title: string;
  type: string;
  typeBadge: string;
  quality: string;
  language: string;
  year: string;
  uploadedAtMs: number;
  views: number;
  rating: string;
  totalEpisodes: number;
  poster: string;
  isAnime: boolean;
  isAdult: boolean;
  isHindiDubbed: boolean;
  categories: string[];
  episodePill: string;
}

export interface ArchiveHydratedItem extends MediaItem {
  categories: string[];
}

const PALETTES: ReadonlyArray<[string, string]> = [
  ['#B91C1C', '#18181B'],
  ['#991B1B', '#0F172A'],
  ['#C2410C', '#1E1B4B'],
  ['#BE123C', '#1C1917'],
  ['#DC2626', '#09090B'],
  ['#7F1D1D', '#172554'],
  ['#0F766E', '#111827'],
  ['#E11D48', '#030712'],
  ['#BE185D', '#1E293B'],
  ['#B45309', '#18181B'],
  ['#0369A1', '#0F172A'],
  ['#1D4ED8', '#09090B'],
  ['#065F46', '#09090B'],
  ['#9333EA', '#0F172A'],
  ['#0E7490', '#09090B'],
];

const PAGE_SIZE = 24;

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function hydrateEntry(raw: CompactArchiveEntry, index: number): ArchiveHydratedItem {
  const title = decodeHtmlText(raw.title || '');
  const cats = Array.isArray(raw.categories) ? raw.categories : [];
  const rawLang = decodeHtmlText(raw.language || '');
  const hayLow = `${title} ${rawLang} ${cats.join(' ')}`.toLowerCase();

  let country = 'International';
  if (cats.includes('/language/bangla') || hayLow.includes('bangla') || hayLow.includes('bengali')) {
    country = 'Bangladesh';
  } else if (hayLow.includes('korean') || hayLow.includes('k-drama')) {
    country = 'South Korea';
  } else if (hayLow.includes('chinese') || hayLow.includes('mandarin') || hayLow.includes('cantonese')) {
    country = 'China';
  } else if (raw.isAnime || hayLow.includes('japanese')) {
    country = 'Japan';
  } else if (
    cats.includes('/bollywood') ||
    cats.includes('/southIndian') ||
    hayLow.includes('hindi') ||
    hayLow.includes('tamil') ||
    hayLow.includes('telugu') ||
    hayLow.includes('malayalam') ||
    hayLow.includes('kannada') ||
    hayLow.includes('punjabi')
  ) {
    country = 'India';
  } else if (hayLow.includes('turkish')) {
    country = 'Turkey';
  } else if (hayLow.includes('urdu') || hayLow.includes('pakistan')) {
    country = 'Pakistan';
  } else if (hayLow.includes('english')) {
    country = 'United States';
  }

  let platform = '';
  if (/chorki/i.test(title)) platform = 'Chorki';
  else if (/hoichoi/i.test(title)) platform = 'Hoichoi';
  else if (/bongo/i.test(title)) platform = 'Bongo';
  else if (/zee5/i.test(title)) platform = 'Zee5';
  else if (/netflix/i.test(title)) platform = 'Netflix';
  else if (/prime|amazon/i.test(title)) platform = 'Prime Video';
  else if (/disney|hotstar/i.test(title)) platform = 'Disney+';
  else if (/apple\s*tv/i.test(title)) platform = 'Apple TV+';
  else if (/\bhbo\b|\bmax\b/i.test(title)) platform = 'Max';
  else if (/crunchyroll/i.test(title)) platform = 'Crunchyroll';
  else if (/\bviu\b/i.test(title)) platform = 'Viu';
  else if (/\bhulu\b/i.test(title)) platform = 'Hulu';
  else if (raw.isAnime) platform = 'Crunchyroll';
  else if (country === 'Bangladesh') platform = ['Chorki', 'Hoichoi', 'Bongo'][index % 3];
  else if (country === 'South Korea') platform = ['Netflix', 'Viu', 'Disney+'][index % 3];
  else if (country === 'India') platform = ['Prime Video', 'Zee5', 'Netflix', 'Disney+'][index % 4];
  else platform = ['Netflix', 'Prime Video', 'Apple TV+', 'Max', 'Hulu'][index % 5];

  const genres: string[] = [];
  if (raw.isAnime) genres.push('Anime');
  if (/\b(?:horror|ghost|conjuring|exorcist|haunt|demon|evil|zombie|vampire|scary)\b/i.test(title)) genres.push('Horror');
  if (/\b(?:action|war|fight|soldier|agent|killer|commando|mission|force|blade|gun|fury|strike|vikram|wwe)\b/i.test(title)) genres.push('Action');
  if (/\b(?:love|heart|romance|wedding|kiss|marry|bride|summer|autumn|rain)\b/i.test(title)) genres.push('Romance');
  if (/\b(?:comedy|kapil|funny|laugh|jokes|club)\b/i.test(title)) genres.push('Comedy');
  if (/\b(?:murder|crime|detective|heist|police|cop|gang|mafia|cartel|cipher|killer|files|syndicate)\b/i.test(title)) genres.push('Crime');
  if (/\b(?:space|orbital|cyber|future|robot|alien|protocol|time|zero|matrix|dune|avatar)\b/i.test(title)) genres.push('Sci-Fi');
  if (/\b(?:mystery|secret|shadow|missing|dark|night|midnight|blackout|signal|mist)\b/i.test(title)) genres.push('Mystery');
  if (/\b(?:magic|dragon|alchemy|kingdom|dynasty|sword|legend|god|chronicles|fantasy)\b/i.test(title)) genres.push('Fantasy');
  if (/\b(?:animation|animated|pixar|toons|cartoon)\b/i.test(title)) genres.push('Animation');
  if (genres.length === 0) {
    if (cats.includes('/southIndian') || cats.includes('/bollywood')) genres.push('Action', 'Drama');
    else if (raw.type === 'series') genres.push('Drama', 'Mystery');
    else genres.push('Drama', 'Thriller');
  }

  const language =
    rawLang || (country === 'Bangladesh' ? 'Bengali' : country === 'India' ? 'Hindi' : 'English');
  const audioLanguage = raw.isHindiDubbed
    ? 'Hindi'
    : rawLang.split(/[·[\]–,/]/)[0]?.trim() || 'Original';
  const year = raw.year || '2026';
  const quality = raw.quality || 'HD';
  const epPill = raw.episodePill || '';
  const cleanTitle = title.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim();

  return {
    id: raw.id,
    subjectId: raw.id,
    path: raw.path,
    title,
    type: raw.type || 'movie',
    mediaType: raw.type || 'movie',
    typeBadge: raw.typeBadge || 'Movie',
    quality,
    language,
    audioLanguage,
    country,
    year,
    releaseDate: `${year}-01-01`,
    uploadedAtMs: Number(raw.uploadedAtMs || 0),
    genre: [...new Set(genres)].slice(0, 3).join(', '),
    platform,
    views: Number(raw.views || 0),
    rating: raw.rating || '',
    status: cats.includes('/ongoing') ? 'Ongoing' : raw.type === 'series' ? 'Complete' : 'Released',
    totalEpisodes: Number(raw.totalEpisodes || 0),
    storyline: `${cleanTitle} is a ${year} ${country !== 'International' ? `${country} ` : ''}${(raw.typeBadge || 'movie').toLowerCase()} featuring ${rawLang || 'original'} audio in ${quality} quality${epPill ? ` (${epPill})` : ''}.`,
    description: epPill || '',
    poster: raw.poster || '',
    rawPoster: raw.poster || '',
    previewImage: raw.poster || '',
    bannerImage: raw.poster || '',
    isAnime: Boolean(raw.isAnime),
    isAdult: Boolean(raw.isAdult),
    isHindiDubbed: Boolean(raw.isHindiDubbed),
    isUpcoming: false,
    hasResource: true,
    paletteColors: [...PALETTES[hashStr(title) % PALETTES.length]],
    categories: cats,
  };
}

let cachedItems: ArchiveHydratedItem[] | null = null;
let cachedByPath: Map<string, ArchiveHydratedItem> | null = null;
let inflightLoad: Promise<ArchiveHydratedItem[]> | null = null;

export async function loadBundledArchiveItems(): Promise<ArchiveHydratedItem[]> {
  if (cachedItems) return cachedItems;
  if (inflightLoad) return inflightLoad;

  inflightLoad = (async () => {
    try {
      const resp = await fetch('/data/catalog-archive.json.gz');
      if (!resp.ok) return [];
      let raw: unknown = null;
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
      if (isGzip && typeof DecompressionStream !== 'undefined') {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        raw = await new Response(stream).json();
      } else {
        raw = JSON.parse(new TextDecoder('utf-8').decode(bytes));
      }
      if (!Array.isArray(raw)) return [];
      const items = raw.map((entry, idx) => hydrateEntry(entry as CompactArchiveEntry, idx));
      const map = new Map<string, ArchiveHydratedItem>();
      for (const item of items) {
        if (item.path) map.set(item.path, item);
      }
      cachedItems = items;
      cachedByPath = map;
      return items;
    } catch {
      return [];
    } finally {
      inflightLoad = null;
    }
  })();

  return inflightLoad;
}

function dedupeUnique(items: MediaItem[], exclude?: Set<string>): MediaItem[] {
  const seenPaths = new Set<string>();
  const seenExact = new Set<string>();
  const seenCanon = new Set<string>();
  return items.filter((item) => {
    const pKey = (item.path || '').trim().toLowerCase();
    const tExact = exactTitleKey(item.title);
    const tCanon = canonicalTitleKey(item.title);
    const primary = pKey || tExact || (item.id || '').trim().toLowerCase();
    if (!primary) return false;
    if (
      exclude &&
      (exclude.has(primary) ||
        (pKey && exclude.has(pKey)) ||
        (tExact && exclude.has(tExact)) ||
        (tCanon && exclude.has(tCanon)))
    ) {
      return false;
    }
    if (pKey && seenPaths.has(pKey)) return false;
    if (tExact && seenExact.has(tExact)) return false;
    if (tCanon && seenCanon.has(tCanon)) return false;
    if (pKey) seenPaths.add(pKey);
    if (tExact) seenExact.add(tExact);
    if (tCanon) seenCanon.add(tCanon);
    return true;
  });
}

function markUnique(items: MediaItem[], target: Set<string>): void {
  for (const item of items) {
    const pKey = (item.path || '').trim().toLowerCase();
    const tExact = exactTitleKey(item.title);
    const tCanon = canonicalTitleKey(item.title);
    if (pKey) target.add(pKey);
    if (tExact) target.add(tExact);
    if (tCanon) target.add(tCanon);
  }
}

export function filterArchiveCategory(items: ArchiveHydratedItem[], category: string): ArchiveHydratedItem[] {
  const c = category.trim().toLowerCase();
  if (!c || c === '/' || c === '/all' || c === '/new' || c === '/mostwatch/7d' || c === '/archive') {
    return items;
  }
  if (c === '/updates-24h') {
    return [...items].sort((a, b) => b.uploadedAtMs - a.uploadedAtMs);
  }
  if (c === '/type/movies' || c === '/movies') return items.filter((i) => i.type === 'movie');
  if (c === '/type/series' || c === '/series' || c === '/drama' || c === '/ongoing') {
    return items.filter(
      (i) => i.type === 'series' || i.categories.includes('/drama') || i.categories.includes('/ongoing')
    );
  }
  if (c === '/anime') return items.filter((i) => i.isAnime || i.categories.includes('/anime'));
  if (c === '/bollywood') {
    return items.filter(
      (i) => i.categories.includes('/bollywood') || (i.country === 'India' && /hindi/i.test(i.language))
    );
  }
  if (c === '/southindian') {
    return items.filter(
      (i) =>
        i.categories.includes('/southIndian') ||
        /tamil|telugu|malayalam|kannada/i.test(i.language)
    );
  }
  if (c === '/language/bangla' || c === '/language/bengali') {
    return items.filter(
      (i) => i.categories.includes('/language/bangla') || /bangla|bengali/i.test(i.language)
    );
  }
  if (c === '/language/bangla-dubbed') {
    return items.filter(
      (i) =>
        i.categories.includes('/language/bangla-dubbed') ||
        /bangla\s*dub/i.test(`${i.title} ${i.language}`)
    );
  }
  if (c === '/language/dual-audio') {
    return items.filter((i) => /dual/i.test(`${i.language} ${i.title}`));
  }
  if (c === '/language/hindi-dubbed') return items.filter((i) => i.isHindiDubbed);
  if (c === '/language/english') return items.filter((i) => /english/i.test(i.language));
  if (c === '/language/korean') {
    return items.filter((i) => /korean/i.test(i.language) || i.country === 'South Korea');
  }
  if (c === '/language/chinese') {
    return items.filter((i) => /chinese|mandarin/i.test(i.language) || i.country === 'China');
  }
  if (c === '/language/japanese-drama') {
    return items.filter((i) => (/japanese/i.test(i.language) || i.country === 'Japan') && !i.isAnime);
  }
  if (c === '/genre/animation') {
    return items.filter((i) => i.genre.toLowerCase().includes('animation') || i.isAnime);
  }
  if (isAdultCategoryPath(c)) return items.filter((i) => i.isAdult);
  if (c === '/genre/horror') return items.filter((i) => i.genre.toLowerCase().includes('horror'));
  if (c === '/category/wwe') {
    return items.filter((i) => /\bwwe\b|wrestle|smackdown|raw\b|royal rumble/i.test(i.title));
  }
  if (c.includes('mcu') || c.includes('marvel')) {
    return items.filter((i) =>
      /\bmarvel|avengers|spider-man|iron man|thor|captain america|deadpool|loki|venom|x-men|fantastic four|daredevil\b/i.test(
        i.title
      )
    );
  }
  if (c.includes('dc-universe')) {
    return items.filter((i) =>
      /\bbatman|superman|joker|aquaman|flash|wonder woman|justice league|penguin|peacemaker|suicide squad\b/i.test(
        i.title
      )
    );
  }
  if (c.startsWith('/language/')) {
    const lang = c.replace('/language/', '').replace(/-/g, ' ');
    return items.filter((i) => i.language.toLowerCase().includes(lang));
  }
  if (c.startsWith('/genre/')) {
    const genre = c.replace('/genre/', '').replace(/-/g, ' ');
    return items.filter((i) => i.genre.toLowerCase().includes(genre));
  }
  return items.filter((i) => i.categories.some((x) => x.toLowerCase() === c));
}

export async function buildArchiveHomeFeed(
  familySafe: boolean,
  liveOverrides?: {
    banners?: MediaItem[];
    updates24h?: MediaItem[];
    trending?: MediaItem[];
    latestPool?: MediaItem[];
  },
  kidsMode = false
): Promise<HomeFeedData | null> {
  const archiveAll = await loadBundledArchiveItems();
  if (archiveAll.length === 0) return null;

  const effectiveSafe = familySafe || kidsMode;
  const basePool = kidsMode
    ? archiveAll.filter((i) => isKidsContent(i))
    : effectiveSafe
      ? archiveAll.filter((i) => !i.isAdult)
      : archiveAll;
  const nonAdultPool = basePool.filter((i) => !i.isAdult);
  const byViews = [...nonAdultPool].sort((a, b) => b.views - a.views);
  const byRecent = [...nonAdultPool].sort((a, b) => b.uploadedAtMs - a.uploadedAtMs);

  const allowOverride = (i: MediaItem) =>
    kidsMode ? isKidsContent(i) : !effectiveSafe || !i.isAdult;

  const used = new Set<string>();

  const bannerCandidates = dedupeUnique(
    [
      ...(liveOverrides?.banners ?? []).filter(allowOverride),
      ...byViews.filter((i) => i.poster),
    ],
    used
  ).slice(0, 8);
  markUnique(bannerCandidates, used);

  const updates24h = dedupeUnique(
    [...(liveOverrides?.updates24h ?? []).filter(allowOverride), ...byRecent],
    used
  ).slice(0, 24);
  markUnique(updates24h, used);

  const trending = dedupeUnique(
    [...(liveOverrides?.trending ?? []).filter(allowOverride), ...byViews],
    used
  ).slice(0, 20);
  markUnique(trending, used);

  const makeSection = (
    title: string,
    badge: string,
    categoryPath: string,
    candidates: MediaItem[],
    limit = 24
  ): HomeSection | null => {
    const picked = dedupeUnique(candidates, used).slice(0, limit);
    if (picked.length === 0) return null;
    markUnique(picked, used);
    return { title, badge, categoryPath, items: picked };
  };

  const sections: HomeSection[] = kidsMode
    ? [
        makeSection(
          'Cartoons & Animated Movies',
          'KIDS',
          '/genre/animation',
          filterArchiveCategory(nonAdultPool, '/genre/animation')
        ),
        makeSection(
          'Hindi Dubbed Cartoons & Anime',
          'HINDI KIDS',
          '/language/hindi-dubbed',
          nonAdultPool.filter((i) => i.isHindiDubbed)
        ),
        makeSection(
          'Kids Anime Adventures',
          'ANIME',
          '/anime',
          filterArchiveCategory(nonAdultPool, '/anime')
        ),
        makeSection(
          'English Family Cartoons',
          'ENGLISH',
          '/language/english',
          filterArchiveCategory(nonAdultPool, '/language/english')
        ),
        makeSection(
          'Bangla & Regional Kids',
          'BANGLA',
          '/language/bangla',
          filterArchiveCategory(nonAdultPool, '/language/bangla')
        ),
      ].filter((s): s is HomeSection => s !== null)
    : [
        makeSection('Hindi Dubbed Hits', 'HINDI AUDIO', '/language/hindi-dubbed', nonAdultPool.filter((i) => i.isHindiDubbed)),
        makeSection('Trending Bengali Movies & Series', 'DHAKA & KOLKATA', '/language/bangla', filterArchiveCategory(nonAdultPool, '/language/bangla')),
        makeSection('K-Drama Favorites', 'KOREAN SERIES', '/language/korean', filterArchiveCategory(nonAdultPool, '/language/korean')),
        makeSection('South Indian Blockbusters', 'SOUTH INDIAN', '/southIndian', filterArchiveCategory(nonAdultPool, '/southIndian')),
        makeSection('Bollywood Hits', 'INDIA TRENDING', '/bollywood', filterArchiveCategory(nonAdultPool, '/bollywood')),
        makeSection('Hollywood Action & Sci-Fi', 'GLOBAL HITS', '/language/english', filterArchiveCategory(nonAdultPool, '/language/english')),
        makeSection('Anime in Hindi & Sub', 'ANIME ZONE', '/anime', filterArchiveCategory(nonAdultPool, '/anime')),
        !effectiveSafe
          ? makeSection('Private Zone (18+)', '18+', '/midnight', basePool.filter((i) => i.isAdult), 60)
          : null,
      ].filter((s): s is HomeSection => s !== null);

  const latestGrid = dedupeUnique(
    [...(liveOverrides?.latestPool ?? []).filter(allowOverride), ...byRecent],
    used
  ).slice(0, 120);

  const reelPicks = nonAdultPool.filter((i) => i.poster).slice(0, 8);
  const reelsPreview: ReelItem[] = reelPicks.length
    ? reelPicks.map((item, idx) => ({
        id: `reel-${item.id}`,
        subjectId: item.subjectId,
        path: item.path,
        title: `${item.title.replace(/\s*\[[^\]]*\]\s*/g, '')} — ${idx % 2 === 0 ? 'Official Teaser' : 'Ep 1 Short'}`,
        reelType: idx % 2 === 0 ? 'trailer' : 'shorttv',
        playUrl: '',
        poster: item.poster,
        durationSec: idx % 3 === 2 ? 60 : 15,
        year: item.year,
        rating: item.rating || '8.4',
        genre: item.genre,
        season: item.type === 'series' ? 1 : 0,
        episode: 1,
        description: `${idx % 2 === 0 ? 'Quick Preview' : 'ShortTV'} · ${item.language || item.genre}`,
      }))
    : (await import('./localFallback')).fallbackReels;

  return {
    banners: bannerCandidates,
    trending,
    upcoming: [],
    updates24h,
    sections,
    latestGrid,
    reelsPreview,
    sportsPreview: [],
    isFromFallback: false,
    isFromArchive: true,
    totalArchiveCount: archiveAll.length,
  };
}

export async function getArchiveCatalogPage(
  category: string,
  page: number,
  familySafe: boolean,
  liveItems: MediaItem[] = [],
  kidsMode = false
): Promise<CatalogPageData | null> {
  const archiveAll = await loadBundledArchiveItems();
  if (archiveAll.length === 0) return null;

  const isAdult = isAdultCategoryPath(category);
  if (kidsMode && isAdult) {
    return {
      items: [],
      page: 1,
      totalPages: 1,
      totalCount: 0,
      hasMore: false,
      isFromFallback: false,
    };
  }
  const effectiveSafe = kidsMode ? true : isAdult ? false : familySafe;
  const pool = kidsMode
    ? archiveAll.filter((i) => isKidsContent(i))
    : effectiveSafe
      ? archiveAll.filter((i) => !i.isAdult)
      : archiveAll;
  const matched = filterArchiveCategory(pool, category);

  const combined = dedupeUnique([
    ...liveItems.filter((i) => (kidsMode ? isKidsContent(i) : !effectiveSafe || !i.isAdult)),
    ...matched,
  ]);
  const perPage = isAdult ? 60 : PAGE_SIZE;
  const totalCount = combined.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / perPage));
  const safePage = Math.max(1, Math.min(totalPages, page));
  const start = (safePage - 1) * perPage;

  return {
    items: combined.slice(start, start + perPage),
    page: safePage,
    totalPages,
    totalCount,
    hasMore: safePage < totalPages,
    isFromFallback: false,
  };
}

export async function getArchiveSearchResults(
  query: string,
  type: string,
  page: number,
  familySafe: boolean,
  liveItems: MediaItem[] = [],
  kidsMode = false
): Promise<CatalogPageData | null> {
  const archiveAll = await loadBundledArchiveItems();
  if (archiveAll.length === 0) return null;

  const qTokens = query
    .toLowerCase()
    .replace(/[()[\]{}.,:;_-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  let pool = kidsMode
    ? archiveAll.filter((i) => isKidsContent(i))
    : familySafe
      ? archiveAll.filter((i) => !i.isAdult)
      : archiveAll;
  if (qTokens.length > 0) {
    pool = pool.filter((i) => {
      const hay = `${i.title} ${i.genre} ${i.language} ${i.country} ${i.platform} ${i.year}`.toLowerCase();
      return qTokens.every((tok) => hay.includes(tok));
    });
  }
  if (type === '1') pool = pool.filter((i) => i.type === 'movie');
  else if (type === '2') pool = pool.filter((i) => i.type === 'series');
  else if (type === '6') pool = pool.filter((i) => i.isAnime);
  else if (type === '2,7') pool = pool.filter((i) => i.type === 'series' || i.typeBadge.toLowerCase() === 'drama');

  const combined = dedupeUnique([
    ...liveItems.filter((i) => (kidsMode ? isKidsContent(i) : !familySafe || !i.isAdult)),
    ...pool,
  ]);
  const totalCount = combined.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const safePage = Math.max(1, Math.min(totalPages, page));
  const start = (safePage - 1) * PAGE_SIZE;

  return {
    items: combined.slice(start, start + PAGE_SIZE),
    page: safePage,
    totalPages,
    totalCount,
    hasMore: safePage < totalPages,
    isFromFallback: false,
  };
}

export async function getArchiveDetailByPath(path: string, fallbackTitle = ''): Promise<{ detail: TitleDetail; related: MediaItem[] } | null> {
  const archiveAll = await loadBundledArchiveItems();
  if (archiveAll.length === 0) return null;
  const found =
    cachedByPath?.get(path) ||
    archiveAll.find((i) => i.path === path || (fallbackTitle && exactTitleKey(i.title) === exactTitleKey(fallbackTitle)));
  if (!found) return null;

  const epCount = found.type === 'movie' ? 1 : Math.max(1, Math.min(24, found.totalEpisodes || 6));
  const episodes: EpisodeItem[] = Array.from({ length: epCount }, (_, idx) => ({
    label: found.type === 'movie' ? 'Full Movie' : `Episode ${idx + 1}`,
    number: idx + 1,
    seasonNumber: found.type === 'movie' ? 0 : 1,
    episodeNumber: idx + 1,
    thumbnail: found.poster,
    kind: found.type,
    sources: [],
  }));

  const canonKey = canonicalTitleKey(found.title);
  const siblings = archiveAll.filter(
    (x) =>
      x.path === found.path ||
      (canonKey && canonicalTitleKey(x.title) === canonKey)
  );
  const dubMap = new Map<string, { language: string; label: string; path: string }>();
  for (const sib of siblings) {
    const langLabel = sib.language || sib.audioLanguage || (sib.isHindiDubbed ? 'Hindi Dubbed' : 'Original Audio');
    const norm = langLabel.toLowerCase();
    if (!dubMap.has(norm)) {
      dubMap.set(norm, {
        language: sib.audioLanguage || langLabel,
        label: langLabel,
        path: sib.path,
      });
    }
  }
  const dubs = [...dubMap.values()];
  if (dubs.length === 0) {
    dubs.push({
      language: found.audioLanguage || 'Original',
      label: found.language || found.audioLanguage || 'Original Audio',
      path: found.path,
    });
  }

  const related = scoreArchiveRelatedItems(archiveAll, {
    path: found.path,
    title: found.title,
    genre: found.genre,
    type: found.type,
    language: found.language,
    country: found.country,
    platform: found.platform,
    isAdult: found.isAdult,
    isAnime: found.isAnime,
  }, !found.isAdult, 16);

  return {
    detail: {
      id: found.id,
      subjectId: found.subjectId,
      path: found.path,
      title: found.title,
      type: found.type,
      typeBadge: found.typeBadge,
      quality: found.quality,
      language: found.language,
      audioLanguage: found.audioLanguage,
      country: found.country,
      year: found.year,
      releaseDate: found.releaseDate,
      genre: found.genre,
      platform: found.platform,
      rating: found.rating,
      storyline: found.storyline,
      poster: found.poster,
      rawPoster: found.rawPoster,
      previewImage: found.previewImage,
      episodes,
      dubs,
      staff: [],
      isUpcoming: false,
      hasResource: true,
      paletteColors: found.paletteColors,
    },
    related,
  };
}

const RELATED_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'this', 'that', 'movie', 'series', 'season', 'episode',
  'part', 'hindi', 'dubbed', 'bangla', 'bengali', 'english', 'korean', 'chinese', 'japanese', 'tamil',
  'telugu', 'malayalam', 'kannada', 'dual', 'audio', 'full', 'uncut', 'unrated', 'hot', 'new', 'hd',
  'web', 'film', 'drama', 'complete', 'all', 'episodes', 'official', 'subtitle', 'esub',
]);

function extractSignificantTokens(rawTitle: string): string[] {
  return decodeHtmlText(String(rawTitle || ''))
    .toLowerCase()
    .replace(/\[[^\]]*\]|\(\d{4}\)|\b(?:s|season|ep|episode|part)\s*\d+\b/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !/^\d+$/.test(tok) && !RELATED_STOP_WORDS.has(tok));
}

function splitTagSet(raw: string): Set<string> {
  return new Set(
    String(raw || '')
      .toLowerCase()
      .split(/[,/|·]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
  );
}

function scoreArchiveRelatedItems(
  archiveAll: ArchiveHydratedItem[],
  target: {
    path?: string;
    title?: string;
    genre?: string;
    type?: string;
    language?: string;
    country?: string;
    platform?: string;
    isAdult?: boolean;
    isAnime?: boolean;
  },
  familySafe: boolean,
  limit = 16,
  kidsMode = false
): MediaItem[] {
  const targetPath = (target.path || '').trim().toLowerCase();
  const targetCanon = canonicalTitleKey(target.title || '');
  const titleTokens = new Set(extractSignificantTokens(target.title || ''));
  const genreTokens = splitTagSet(target.genre || '');
  const langTokens = splitTagSet(target.language || '');
  const targetType = (target.type || '').trim().toLowerCase();
  const targetCountry = (target.country || '').trim().toLowerCase();
  const targetPlatform = (target.platform || '').trim().toLowerCase();
  const wantAdult = Boolean(target.isAdult) && !kidsMode;
  const wantAnime = Boolean(target.isAnime) || genreTokens.has('anime');

  const basePool = archiveAll.filter((item) => {
    if ((item.path || '').trim().toLowerCase() === targetPath) return false;
    if (kidsMode && !isKidsContent(item)) return false;
    if (familySafe && item.isAdult) return false;
    if (wantAdult && !familySafe) return item.isAdult;
    if (!wantAdult && item.isAdult) return false;
    return true;
  });

  const scored: Array<{ item: ArchiveHydratedItem; score: number }> = [];
  for (const item of basePool) {
    let score = 0;
    const itemCanon = canonicalTitleKey(item.title);
    if (targetCanon && itemCanon && itemCanon === targetCanon) score += 50;

    if (titleTokens.size > 0) {
      const itemTokens = extractSignificantTokens(item.title);
      for (const tok of itemTokens) {
        if (titleTokens.has(tok)) score += 35;
      }
    }

    if (genreTokens.size > 0) {
      const itemGenres = splitTagSet(item.genre);
      for (const g of itemGenres) {
        if (genreTokens.has(g)) score += 18;
      }
    }

    if (wantAdult && item.isAdult) score += 25;
    if (wantAnime && item.isAnime) score += 22;
    else if (!wantAnime && item.isAnime) score -= 12;

    if (targetCountry && item.country.toLowerCase() === targetCountry) score += 12;
    if (targetType && item.type.toLowerCase() === targetType) score += 8;
    if (targetPlatform && item.platform.toLowerCase() === targetPlatform) score += 6;

    if (langTokens.size > 0) {
      const itemLangs = splitTagSet(item.language);
      for (const l of itemLangs) {
        if (langTokens.has(l)) score += 6;
      }
    }

    if (score > 0 || basePool.length <= limit) {
      const pop = Math.min(5, Math.log10(Math.max(10, item.views || 10)));
      scored.push({ item, score: score + pop });
    }
  }

  scored.sort((a, b) => b.score - a.score || (b.item.views || 0) - (a.item.views || 0));
  return dedupeUnique(scored.map((s) => s.item)).slice(0, limit);
}

export async function findArchiveRelated(
  target: {
    path?: string;
    title?: string;
    genre?: string;
    type?: string;
    language?: string;
    country?: string;
    platform?: string;
    isAdult?: boolean;
    isAnime?: boolean;
  },
  familySafe: boolean,
  limit = 16,
  kidsMode = false
): Promise<MediaItem[]> {
  const archiveAll = await loadBundledArchiveItems();
  if (archiveAll.length === 0) return [];
  const byPath = target.path ? cachedByPath?.get(target.path) : undefined;
  const enriched = {
    path: target.path || byPath?.path,
    title: target.title || byPath?.title,
    genre: target.genre || byPath?.genre,
    type: target.type || byPath?.type,
    language: target.language || byPath?.language,
    country: target.country || byPath?.country,
    platform: target.platform || byPath?.platform,
    isAdult: typeof target.isAdult === 'boolean' ? target.isAdult : byPath?.isAdult,
    isAnime: typeof target.isAnime === 'boolean' ? target.isAnime : byPath?.isAnime,
  };
  return scoreArchiveRelatedItems(archiveAll, enriched, familySafe, limit, kidsMode);
}
