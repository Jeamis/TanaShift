import type { BreakInterval, ShiftSession } from './types.ts';

export const TANA_TIMEZONE = 'Indian/Antananarivo';
// Madagascar (Indian/Antananarivo) is permanently UTC+03:00 with no DST.
const TANA_OFFSET_MS = 3 * 60 * 60 * 1000;

export function getTanaDateKey(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (Number.isNaN(ms)) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TANA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

export function isoToTanaDateTimeLocal(iso: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const shifted = new Date(ms + TANA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

export function tanaDateTimeLocalToIso(localValue: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(localValue.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi] = match;
  const utcMs =
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), 0, 0) - TANA_OFFSET_MS;
  if (Number.isNaN(utcMs)) return null;
  return new Date(utcMs).toISOString();
}

export interface SessionMetrics {
  elapsedMs: number;
  pauseTotalMs: number;
  lunchTotalMs: number;
  breakTotalMs: number;
  workedMs: number;
  plannedMs: number;
  overtimeMs: number;
  pauseAllowedMs: number;
  lunchAllowedMs: number;
  pauseOverrunMs: number;
  lunchOverrunMs: number;
  activeBreak: BreakInterval | null;
  activeBreakElapsedMs: number;
  activeBreakOverrunMs: number;
  isShiftOverrun: boolean;
  isUnclosedFlagged: boolean;
  crossesMidnight: boolean;
}

export function computeSessionMetrics(session: ShiftSession, nowMs: number): SessionMetrics {
  const startMs = Date.parse(session.startAt);
  const endMs = session.endAt ? Date.parse(session.endAt) : nowMs;
  const safeEndMs = Number.isNaN(endMs) ? nowMs : Math.max(startMs, endMs);
  const elapsedMs = Number.isNaN(startMs) ? 0 : Math.max(0, safeEndMs - startMs);

  let pauseTotalMs = 0;
  let lunchTotalMs = 0;
  let activeBreak: BreakInterval | null = null;
  let activeBreakElapsedMs = 0;

  for (const b of session.breaks) {
    const bStart = Date.parse(b.startAt);
    const bEnd = b.endAt ? Date.parse(b.endAt) : safeEndMs;
    if (Number.isNaN(bStart)) continue;
    const dur = Math.max(0, (Number.isNaN(bEnd) ? safeEndMs : bEnd) - bStart);
    if (b.type === 'pause') pauseTotalMs += dur;
    else lunchTotalMs += dur;
    if (!b.endAt) {
      activeBreak = b;
      activeBreakElapsedMs = dur;
    }
  }

  const breakTotalMs = pauseTotalMs + lunchTotalMs;
  const workedMs = Math.max(0, elapsedMs - breakTotalMs);
  const plannedMs = session.plannedDurationMinutes * 60_000;
  const overtimeMs = Math.max(0, workedMs - plannedMs);

  const pauseAllowedMs = session.allowedPauseMinutes * 60_000;
  const lunchAllowedMs = session.allowedLunchMinutes * 60_000;
  const pauseOverrunMs = Math.max(0, pauseTotalMs - pauseAllowedMs);
  const lunchOverrunMs = Math.max(0, lunchTotalMs - lunchAllowedMs);

  const activeBreakOverrunMs = activeBreak
    ? Math.max(
        0,
        (activeBreak.type === 'pause' ? pauseTotalMs : lunchTotalMs) -
          (activeBreak.type === 'pause' ? pauseAllowedMs : lunchAllowedMs)
      )
    : 0;

  const isShiftOverrun = overtimeMs > 0;

  // Flag open sessions that clearly should have been closed (more than planned + breaks + 2h grace, or > 16h)
  const expectedEnvelopeMs =
    (session.plannedDurationMinutes + session.allowedPauseMinutes + session.allowedLunchMinutes + 120) *
    60_000;
  const isUnclosedFlagged =
    !session.endAt && (elapsedMs > expectedEnvelopeMs || elapsedMs > 16 * 3600_000);

  const endDateKey = getTanaDateKey(safeEndMs);
  const crossesMidnight = Boolean(endDateKey && session.shiftDate && endDateKey !== session.shiftDate);

  return {
    elapsedMs,
    pauseTotalMs,
    lunchTotalMs,
    breakTotalMs,
    workedMs,
    plannedMs,
    overtimeMs,
    pauseAllowedMs,
    lunchAllowedMs,
    pauseOverrunMs,
    lunchOverrunMs,
    activeBreak,
    activeBreakElapsedMs,
    activeBreakOverrunMs,
    isShiftOverrun,
    isUnclosedFlagged,
    crossesMidnight,
  };
}

export function formatMsAsClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatMsAsShortDuration(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${String(m).padStart(2, '0')}`;
}

export function getStatusLabel(status: ShiftSession['status'] | 'offline'): string {
  switch (status) {
    case 'working':
      return 'En production';
    case 'on_pause':
      return 'En pause';
    case 'on_lunch':
      return 'Au déjeuner';
    case 'ended':
      return 'Shift terminé';
    default:
      return 'Hors ligne';
  }
}
