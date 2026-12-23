import React, { useEffect, useMemo, useState } from 'react';
import { resolveApiUrl } from '../data/contentRules';

const COUNTRY_FLAG_CODES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:bangladesh|ban|bd)\b/i, 'bd'],
  [/\b(?:india|ind)\b/i, 'in'],
  [/\b(?:pakistan|pak)\b/i, 'pk'],
  [/\b(?:sri\s*lanka|sl)\b/i, 'lk'],
  [/\b(?:afghanistan|afg)\b/i, 'af'],
  [/\b(?:australia|aus)\b/i, 'au'],
  [/\b(?:england|eng)\b/i, 'gb-eng'],
  [/\b(?:united\s*kingdom|great\s*britain|uk|gbr)\b/i, 'gb'],
  [/\b(?:scotland|sco)\b/i, 'gb-sct'],
  [/\b(?:wales|wal)\b/i, 'gb-wls'],
  [/\b(?:ireland|ire|irl)\b/i, 'ie'],
  [/\b(?:new\s*zealand|nz|nzl)\b/i, 'nz'],
  [/\b(?:south\s*africa|sa|rsa)\b/i, 'za'],
  [/\b(?:zimbabwe|zim)\b/i, 'zw'],
  [/\b(?:nepal|nep)\b/i, 'np'],
  [/\b(?:netherlands|holland|ned)\b/i, 'nl'],
  [/\b(?:brazil|bra)\b/i, 'br'],
  [/\b(?:argentina|arg)\b/i, 'ar'],
  [/\b(?:france|fra)\b/i, 'fr'],
  [/\b(?:spain|esp|espana)\b/i, 'es'],
  [/\b(?:germany|ger|deutschland)\b/i, 'de'],
  [/\b(?:italy|ita|italia)\b/i, 'it'],
  [/\b(?:portugal|por)\b/i, 'pt'],
  [/\b(?:belgium|bel)\b/i, 'be'],
  [/\b(?:croatia|cro)\b/i, 'hr'],
  [/\b(?:uruguay|uru)\b/i, 'uy'],
  [/\b(?:colombia|col)\b/i, 'co'],
  [/\b(?:morocco|mar)\b/i, 'ma'],
  [/\b(?:japan|jpn)\b/i, 'jp'],
  [/\b(?:south\s*korea|korea\s*republic|kor)\b/i, 'kr'],
  [/\b(?:saudi\s*arabia|ksa)\b/i, 'sa'],
  [/\b(?:qatar|qat)\b/i, 'qa'],
  [/\b(?:united\s*arab\s*emirates|uae)\b/i, 'ae'],
  [/\b(?:oman|oma)\b/i, 'om'],
  [/\b(?:usa|united\s*states)\b/i, 'us'],
  [/\b(?:canada|can)\b/i, 'ca'],
  [/\b(?:mexico|mex)\b/i, 'mx'],
  [/\b(?:turkey|turkiye|tur)\b/i, 'tr'],
  [/\b(?:switzerland|sui)\b/i, 'ch'],
  [/\b(?:denmark|den)\b/i, 'dk'],
  [/\b(?:norway|nor)\b/i, 'no'],
  [/\b(?:sweden|swe)\b/i, 'se'],
  [/\b(?:poland|pol)\b/i, 'pl'],
  [/\b(?:ukraine|ukr)\b/i, 'ua'],
  [/\b(?:austria|aut)\b/i, 'at'],
  [/\b(?:czechia|czech\s*republic|cze)\b/i, 'cz'],
  [/\b(?:hungary|hun)\b/i, 'hu'],
  [/\b(?:romania|rou)\b/i, 'ro'],
  [/\b(?:serbia|srb)\b/i, 'rs'],
  [/\b(?:greece|gre)\b/i, 'gr'],
  [/\b(?:egypt|egy)\b/i, 'eg'],
  [/\b(?:nigeria|nga)\b/i, 'ng'],
  [/\b(?:senegal|sen)\b/i, 'sn'],
  [/\b(?:ghana|gha)\b/i, 'gh'],
  [/\b(?:cameroon|cmr)\b/i, 'cm'],
  [/\b(?:chile|chi)\b/i, 'cl'],
  [/\b(?:ecuador|ecu)\b/i, 'ec'],
  [/\b(?:peru|per)\b/i, 'pe'],
  [/\b(?:paraguay|par)\b/i, 'py'],
  [/\b(?:venezuela|ven)\b/i, 've'],
  [/\b(?:iran|irn)\b/i, 'ir'],
  [/\b(?:iraq|irq)\b/i, 'iq'],
  [/\b(?:malaysia|mas)\b/i, 'my'],
  [/\b(?:indonesia|idn)\b/i, 'id'],
  [/\b(?:thailand|tha)\b/i, 'th'],
  [/\b(?:vietnam|vie)\b/i, 'vn'],
  [/\b(?:china|chn)\b/i, 'cn'],
];

function resolveCountryFlagUrl(teamName: string): string {
  const clean = (teamName || '').replace(/\b(?:w|women|u19|u-19|u21|u-21|u23|u-23|xi|fc)\b/gi, ' ').trim();
  if (!clean) return '';
  for (const [pattern, iso] of COUNTRY_FLAG_CODES) {
    if (pattern.test(clean)) {
      return `https://flagcdn.com/w80/${iso}.png`;
    }
  }
  return '';
}

interface SportsTeamBadgeProps {
  name: string;
  src?: string;
  sizeClass?: string;
  textClass?: string;
}

export function SportsTeamBadge({
  name,
  src,
  sizeClass = 'w-9 h-9',
  textClass = 'text-[11px]',
}: SportsTeamBadgeProps) {
  const primaryUrl = useMemo(() => resolveApiUrl(src), [src]);
  const countryFlagUrl = useMemo(() => resolveCountryFlagUrl(name), [name]);

  const [primaryFailed, setPrimaryFailed] = useState(false);
  const [flagFailed, setFlagFailed] = useState(false);

  useEffect(() => {
    setPrimaryFailed(false);
    setFlagFailed(false);
  }, [primaryUrl, countryFlagUrl]);

  const activeUrl =
    primaryUrl && !primaryFailed
      ? primaryUrl
      : countryFlagUrl && !flagFailed
        ? countryFlagUrl
        : '';

  const isFlagFallback = !primaryUrl || primaryFailed;

  const initials = (name || 'TM')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  if (activeUrl) {
    return (
      <div
        className={`${sizeClass} rounded-full overflow-hidden bg-cv-surface-elevated border border-white/20 shadow-sm flex items-center justify-center shrink-0`}
      >
        <img
          src={activeUrl}
          alt={name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => {
            if (!primaryFailed && primaryUrl) {
              setPrimaryFailed(true);
            } else {
              setFlagFailed(true);
            }
          }}
          className={
            isFlagFallback
              ? 'w-full h-full object-cover'
              : 'w-full h-full object-contain p-0.5'
          }
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} rounded-full bg-cv-accent-red/18 border border-cv-glass-border-strong flex items-center justify-center font-mono ${textClass} font-bold text-cv-accent-red-light shrink-0`}
    >
      {initials}
    </div>
  );
}
