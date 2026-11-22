import { localeTag, useLocale, t } from './i18n';
/** One place for every number, date and duration the UI shows. */

const numberFormatter = { format: (n: number) => new Intl.NumberFormat(localeTag()).format(n) };

export function formatCount(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1_000) return numberFormatter.format(n);
  if (n < 1_000_000) {
    const k = n / 1_000;
    return `${k < 10 ? k.toFixed(1).replace(/\.0$/, '') : Math.round(k)}K`;
  }
  if (n < 1_000_000_000) {
    const m = n / 1_000_000;
    return `${m < 10 ? m.toFixed(1).replace(/\.0$/, '') : Math.round(m)}M`;
  }
  const b = n / 1_000_000_000;
  return `${b.toFixed(1).replace(/\.0$/, '')}B`;
}

export function formatDuration(ms: number | null | undefined): string {
  const totalSeconds = Math.max(0, Math.round((ms ?? 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatLongDuration(ms: number | null | undefined): string {
  const totalMinutes = Math.round((ms ?? 0) / 60_000);
  if (useLocale.getState().language !== 'en') return formatSpan(Math.max(0, totalMinutes) * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} min`;
  if (minutes === 0) return `${hours} hr`;
  return `${hours} hr ${minutes} min`;
}

export function formatRelativeDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffDays = Math.round((Date.now() - date.getTime()) / 86_400_000);
  if (useLocale.getState().language !== 'en') {
    const unit: Intl.RelativeTimeFormatUnit = diffDays < 7 ? 'day' : diffDays < 30 ? 'week' : diffDays < 365 ? 'month' : 'year';
    const divisor = unit === 'day' ? 1 : unit === 'week' ? 7 : unit === 'month' ? 30 : 365;
    return new Intl.RelativeTimeFormat(localeTag(), { numeric: 'auto' }).format(-Math.round(diffDays / divisor), unit);
  }
  if (diffDays < 1) return 'today';
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  if (diffDays < 30) {
    const weeks = Math.round(diffDays / 7);
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'} ago`;
  }
  if (diffDays < 365) {
    const months = Math.round(diffDays / 30);
    return `${months} ${months === 1 ? 'month' : 'months'} ago`;
  }
  const years = Math.round(diffDays / 365);
  return `${years} ${years === 1 ? 'year' : 'years'} ago`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(localeTag(), { year: 'numeric', month: 'long', day: 'numeric' });
}

/** ISO-8601 duration for structured data (MusicRecording.duration). */
export function isoDuration(ms: number | null | undefined): string {
  const total = Math.max(0, Math.round((ms ?? 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `PT${h > 0 ? `${h}H` : ''}${m > 0 ? `${m}M` : ''}${s}S`;
}

export function slugify(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** "[00:12.50] line" → seconds; used when reading raw LRC in the client. */
export function parseTimestamp(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?$/.exec(value.trim());
  if (!match) return null;
  const [, minutes, seconds, fraction] = match;
  return (
    Number(minutes) * 60 +
    Number(seconds) +
    (fraction ? Number(fraction.padEnd(3, '0')) / 1000 : 0)
  );
}

export function truncate(text: string, max = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** "just now", "5 minutes ago", "2 days ago": for a time in epoch seconds. */
export function timeAgo(seconds: number | null | undefined, now = Date.now()): string {
  if (!seconds) return '';
  const diff = Math.round((now / 1000 - seconds));
  if (diff < 45) return t('just now');
  const units: [Intl.RelativeTimeFormatUnit, number][] = [['minute', 60], ['hour', 3600], ['day', 86400]];
  const formatter = new Intl.RelativeTimeFormat(localeTag(), { numeric: 'auto' });
  let chosen: [Intl.RelativeTimeFormatUnit, number] = ['minute', 60];
  for (const unit of units) if (diff >= unit[1]) chosen = unit;
  return formatter.format(-Math.round(diff / chosen[1]), chosen[0]);
}

/** "Mar 4, 14:07" from epoch seconds. */
export function formatDateTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(localeTag(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** "Mar 4" from a `YYYY-MM-DD` day (UTC, so the label never slips a day with the viewer's time zone). */
export function formatDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString(localeTag(), { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "12 min", "3 h 5 min", "2 d" for a span in seconds. */
export function formatSpan(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (useLocale.getState().language !== 'en') {
    const unit = (n: number, name: string) => new Intl.NumberFormat(localeTag(), { style: 'unit', unit: name, unitDisplay: 'short' }).format(n);
    if (minutes < 60) return unit(minutes, 'minute');
    if (minutes < 1440) return unit(Math.floor(minutes / 60), 'hour') + (minutes % 60 ? ' ' + unit(minutes % 60, 'minute') : '');
    return unit(Math.round(minutes / 1440), 'day');
  }
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.round(hours / 24)} d`;
}
