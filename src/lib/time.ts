export const TANA_TIMEZONE = 'Indian/Antananarivo';

export function formatTanaTime(date: Date): string {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: TANA_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatTanaDate(date: Date): string {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: TANA_TIMEZONE,
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatTanaDateTime(iso: string | null): string {
  if (!iso) return 'Jamais';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: TANA_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function formatMinutesAsDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (m === 0) return `${h} h`;
  return `${h} h ${String(m).padStart(2, '0')}`;
}

export function formatTanaTimeOnly(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: TANA_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
}

export function formatTanaShortDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: TANA_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
  }).format(d);
}

/**
 * Computes arrival delta in minutes compared to plannedStart (HH:mm) on shiftDate (YYYY-MM-DD) in Indian/Antananarivo (+03:00).
 * Positive = late (retard), negative = early (avance).
 */
export function computeStartDeltaMinutes(
  startAtIso: string,
  shiftDate: string,
  plannedStartHHMM: string
): number | null {
  const matchDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(shiftDate);
  const matchTime = /^(\d{2}):(\d{2})$/.exec(plannedStartHHMM);
  if (!matchDate || !matchTime) return null;
  const startMs = Date.parse(startAtIso);
  if (Number.isNaN(startMs)) return null;
  const TANA_OFFSET_MS = 3 * 60 * 60 * 1000;
  const plannedUtcMs =
    Date.UTC(
      Number(matchDate[1]),
      Number(matchDate[2]) - 1,
      Number(matchDate[3]),
      Number(matchTime[1]),
      Number(matchTime[2]),
      0,
      0
    ) - TANA_OFFSET_MS;
  const delta = Math.round((startMs - plannedUtcMs) / 60_000);
  if (Math.abs(delta) > 720) return null;
  return delta;
}

export function formatDeltaLabel(deltaMinutes: number | null): string {
  if (deltaMinutes === null) return '—';
  if (Math.abs(deltaMinutes) <= 2) return 'À l’heure';
  if (deltaMinutes > 0) return `Retard ${deltaMinutes} min`;
  return `Avance ${Math.abs(deltaMinutes)} min`;
}

