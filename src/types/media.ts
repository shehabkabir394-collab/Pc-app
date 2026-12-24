export interface MediaItem {
  id: string;
  subjectId: string;
  path: string;
  title: string;
  type: string;
  mediaType: string;
  typeBadge: string;
  quality: string;
  language: string;
  audioLanguage: string;
  country: string;
  year: string;
  releaseDate: string;
  uploadedAtMs: number;
  genre: string;
  platform: string;
  views: number;
  rating: string;
  status: string;
  totalEpisodes: number;
  storyline: string;
  description: string;
  poster: string;
  rawPoster: string;
  previewImage: string;
  bannerImage: string;
  isAnime: boolean;
  isAdult: boolean;
  isHindiDubbed: boolean;
  isUpcoming: boolean;
  hasResource: boolean;
  paletteColors: string[];
  episodePill?: string;
}

export interface HomeSection {
  title: string;
  badge: string;
  categoryPath: string;
  items: MediaItem[];
}

export interface ExploreCategory {
  icon: string;
  title: string;
  bnLabel: string;
  categoryPath: string;
}

export interface StreamingPlatform {
  name: string;
  shortCode: string;
  logoUrl: string;
}

export interface HomeFeedData {
  banners: MediaItem[];
  trending: MediaItem[];
  upcoming: MediaItem[];
  updates24h: MediaItem[];
  sections: HomeSection[];
  latestGrid: MediaItem[];
  reelsPreview: ReelItem[];
  sportsPreview: SportsMatch[];
  isFromFallback: boolean;
  isFromArchive?: boolean;
  totalArchiveCount?: number;
}

export interface CatalogPageData {
  items: MediaItem[];
  page: number;
  totalPages: number;
  totalCount: number;
  hasMore: boolean;
  isFromFallback: boolean;
}

export interface HotSearchData {
  keywords: string[];
  subjects: MediaItem[];
  movieRankings: MediaItem[];
  seriesRankings: MediaItem[];
  animeRankings: MediaItem[];
  dramaRankings: MediaItem[];
}

export interface FilterOptionsData {
  languages: string[];
  types: string[];
  genres: string[];
  years: string[];
  countries: string[];
}

export interface StreamSource {
  url: string;
  proxyUrl: string;
  directUrl?: string;
  downloadUrl?: string;
  label?: string;
  sizeText?: string;
  quality: string;
  provider: string;
  type: string;
  format: string;
  mime: string;
  audioLanguage: string;
  sizeBytes: number;
  isTrailer: boolean;
  serverOk?: boolean;
  serverLatencyMs?: number;
  serverBps?: number;
  autoFast?: boolean;
  directAttachment?: boolean;
  directCors?: boolean;
}

export interface SubtitleTrack {
  url: string;
  label: string;
  language: string;
}

export interface StreamData {
  sources: StreamSource[];
  downloads: StreamSource[];
  subtitles: SubtitleTrack[];
}

export interface EpisodeItem {
  label: string;
  number: number;
  seasonNumber: number;
  episodeNumber: number;
  thumbnail: string;
  kind: string;
  sources: StreamSource[];
  downloadButtons?: StreamSource[];
}

export interface DubOption {
  language: string;
  label: string;
  path: string;
}

export interface StaffMember {
  staffId: string;
  name: string;
  role: string;
  avatar: string;
}

export interface CommentItem {
  userName: string;
  content: string;
  createdAt: string;
}

export interface TitleDetail {
  id: string;
  subjectId: string;
  path: string;
  title: string;
  type: string;
  typeBadge: string;
  quality: string;
  language: string;
  audioLanguage: string;
  country: string;
  year: string;
  releaseDate: string;
  genre: string;
  platform: string;
  rating: string;
  storyline: string;
  poster: string;
  rawPoster: string;
  previewImage: string;
  episodes: EpisodeItem[];
  packDownloads?: StreamSource[];
  dubs: DubOption[];
  staff: StaffMember[];
  isUpcoming: boolean;
  hasResource: boolean;
  paletteColors: string[];
}

export interface ReelItem {
  id: string;
  subjectId: string;
  path: string;
  title: string;
  reelType: string;
  playUrl: string;
  poster: string;
  durationSec: number;
  year: string;
  rating: string;
  genre: string;
  season: number;
  episode: number;
  description: string;
}

export interface SportsChannel {
  name: string;
  url: string;
  quality: string;
  isHls: boolean;
  isEmbed?: boolean;
}

export interface SportsLeagueOption {
  id: string;
  name: string;
}

export interface SportsMatch {
  id: string;
  name: string;
  team1Name: string;
  team2Name: string;
  team1Score: string;
  team2Score: string;
  team1Avatar: string;
  team2Avatar: string;
  category: string;
  leagueId?: string;
  leagueName: string;
  league: string;
  startTime: number;
  timeDesc: string;
  quality: string;
  live: boolean;
  status: string;
  logo: string;
  streamUrl: string;
  channels: SportsChannel[];
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  path: string;
  poster: string;
  quality: string;
  rating: string;
  createdAt: number;
  isNew?: boolean;
}

export interface WatchlistEntity {
  path: string;
  title: string;
  poster: string;
  typeBadge: string;
  rating: string;
  quality: string;
  folder: 'favorites' | 'watchLater';
  addedAt: number;
}

export interface WatchHistoryEntity {
  path: string;
  title: string;
  poster: string;
  isSeries: boolean;
  season: number;
  episode: number;
  positionMs: number;
  durationMs: number;
  updatedAt: number;
}

export interface SportsReminderEntity {
  matchId: string;
  matchTitle: string;
  league: string;
  timeDesc: string;
  createdAt: number;
}

export interface SearchHistoryEntity {
  query: string;
  typeFilter: string;
  searchedAt: number;
}

export interface OfflineDownloadEntity {
  id: string;
  path: string;
  title: string;
  poster: string;
  quality: string;
  episodeLabel: string;
  season: number;
  episode: number;
  sourceUrl: string;
  totalBytes: number;
  downloadedBytes: number;
  status: 'downloading' | 'paused' | 'complete' | 'error';
  errorMessage: string;
  hasLocalBlob: boolean;
  updatedAt: number;
}

export interface MovieRequestEntity {
  id: string;
  title: string;
  type: string;
  language: string;
  notes: string;
  status: 'SENT' | 'QUEUED' | 'RECEIVED';
  createdAt: number;
}

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface SubtitleStylePreferences {
  bottomPct: number;
  fontSize: number;
  fontFamily: 'sans' | 'display' | 'serif' | 'mono';
  color: '#FFFFFF' | '#FACC15' | '#38BDF8' | '#4ADE80';
  bgStyle: 'dark' | 'shadow' | 'outline';
}

export interface UserPreferences {
  apiLanguage: string;
  familySafe: boolean;
  hidePrivateZoneForever?: boolean;
  kidsMode?: boolean;
  appLockEnabled?: boolean;
  appLockPinHash?: string;
  playbackMode: 'high-quality' | 'data-saver';
  newMovieAlerts?: boolean;
  subtitleSettings?: SubtitleStylePreferences;
}

export interface WatchlistBackupPayload {
  app: string;
  exportedAt: number;
  watchlist: WatchlistEntity[];
}

export interface ApkReleaseDownloadStat {
  tag: string;
  downloads: number;
  publishedAt: string;
}

export interface AppUpdateInfo {
  latestTag: string;
  version?: string;
  buildNumber: number;
  apkUrl: string;
  windowsSetupUrl?: string;
  windowsPortableUrl?: string;
  linuxAppImageUrl?: string;
  linuxDebUrl?: string;
  releaseNotes: string;
  hasUpdate: boolean;
  githubRepo?: string;
  totalApkDownloads?: number;
  latestApkDownloads?: number;
  releaseBreakdown?: ApkReleaseDownloadStat[];
}

export type AppRoute =
  | { name: 'home' }
  | { name: 'catalog'; category?: string; ranking?: string; query?: string }
  | { name: 'platform'; platformName: string }
  | { name: 'sports'; leagueId?: string }
  | { name: 'downloads'; initialTab?: 'all' | 'pc' | 'offline' | 'favorites' | 'watchLater' }
  | { name: 'account' }
  | { name: 'watch'; path: string; title?: string; offlineId?: string }
  | { name: 'downloadCenter'; path: string; title?: string; episodeIndex?: number }
  | {
      name: 'downloadServer';
      token: string;
      title: string;
      quality: string;
      sizeText?: string;
      filename: string;
      path?: string;
      poster?: string;
      fallbackMp4Url?: string;
    }
  | { name: 'reels'; initialId?: string }
  | { name: 'ownerAnalytics' };

export function getBestStreamUrl(src: StreamSource): string {
  return (src.proxyUrl || src.url || '').trim();
}

export function getDownloadStreamUrl(src: StreamSource): string {
  const nonHlsProxy =
    src.proxyUrl &&
    !src.proxyUrl.toLowerCase().includes('.m3u8') &&
    !src.proxyUrl.toLowerCase().includes('mlbd-hls')
      ? src.proxyUrl
      : '';
  return (nonHlsProxy || src.url || src.proxyUrl || '').trim();
}

export function isHlsSource(src: StreamSource): boolean {
  const u = getBestStreamUrl(src).toLowerCase();
  const meta = `${src.type} ${src.format} ${src.mime}`.toLowerCase();
  return (
    u.includes('.m3u8') ||
    u.includes('mlbd-hls') ||
    u.includes('sports-hls') ||
    u.includes('/hls?') ||
    meta.includes('hls') ||
    meta.includes('m3u8')
  );
}

export function isGatewaySource(src: StreamSource): boolean {
  const u = `${src.url || ''} ${src.proxyUrl || ''} ${src.downloadUrl || ''}`.toLowerCase();
  const t = (src.type || '').toLowerCase();
  return t === 'gateway' || t === 'redirect' || /\/api\/go(?:\?|$)/.test(u);
}

export function isMatchEnded(match: SportsMatch): boolean {
  return (
    match.status.toLowerCase() === 'matchended' ||
    match.quality.toLowerCase().startsWith('ended')
  );
}

export function matchHasTeams(match: SportsMatch): boolean {
  return Boolean(match.team1Name.trim() && match.team2Name.trim());
}
