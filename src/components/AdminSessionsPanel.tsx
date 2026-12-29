import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, Eye, Pencil, X } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import {
  computeStartDeltaMinutes,
  formatDeltaLabel,
  formatMinutesAsDuration,
  formatTanaDateTime,
  formatTanaShortDate,
  formatTanaTimeOnly,
} from '../lib/time.ts';
import {
  computeSessionMetrics,
  formatMsAsClock,
  formatMsAsShortDuration,
  getStatusLabel,
  isoToTanaDateTimeLocal,
} from '../../shared/shiftMath.ts';
import type { CreatedAccount, PostEntry, SafeUser, ShiftSession } from '../../shared/types.ts';

interface AdminSessionsPanelProps {
  users: SafeUser[];
  serverOffsetMs: number;
  refreshSignal: number;
  onSyncServerTime: (iso: string) => void;
  onUnclosedCountChange: (count: number) => void;
}

interface BreakDraft {
  id: string;
  type: 'pause' | 'dejeuner';
  startAtLocal: string;
  endAtLocal: string;
}

interface TimelineEvent {
  id: string;
  timeIso: string;
  label: string;
  detail: string;
  tone: 'neutral' | 'blue' | 'amber' | 'green' | 'red';
}

function buildTimeline(session: ShiftSession, nowMs: number): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const startDelta = computeStartDeltaMinutes(
    session.startAt,
    session.shiftDate,
    session.plannedStart
  );
  events.push({
    id: `start-${session.id}`,
    timeIso: session.startAt,
    label: 'Début de shift',
    detail: `Prévu ${session.plannedStart} · ${formatDeltaLabel(startDelta)}`,
    tone: startDelta !== null && startDelta > 5 ? 'amber' : 'blue',
  });

  let pauseIdx = 0;
  let lunchIdx = 0;
  for (const b of session.breaks) {
    const isPause = b.type === 'pause';
    const num = isPause ? ++pauseIdx : ++lunchIdx;
    const typeLabel = isPause ? `pause #${num}` : `déjeuner #${num}`;
    events.push({
      id: `b-start-${b.id}`,
      timeIso: b.startAt,
      label: isPause ? `Début ${typeLabel}` : `Début ${typeLabel}`,
      detail: `Limite autorisée : ${b.allowedMinutes} min`,
      tone: 'amber',
    });

    const durMs = Math.max(
      0,
      (b.endAt ? Date.parse(b.endAt) : nowMs) - Date.parse(b.startAt)
    );
    const overMs = Math.max(0, durMs - b.allowedMinutes * 60_000);
    if (b.endAt) {
      events.push({
        id: `b-end-${b.id}`,
        timeIso: b.endAt,
        label: `Reprise après ${typeLabel}`,
        detail:
          overMs > 0
            ? `Durée ${formatMsAsShortDuration(durMs)} (dépassement +${formatMsAsShortDuration(overMs)})`
            : `Durée ${formatMsAsShortDuration(durMs)}`,
        tone: overMs > 0 ? 'red' : 'green',
      });
    }
  }

  if (session.endAt) {
    const metrics = computeSessionMetrics(session, nowMs);
    events.push({
      id: `end-${session.id}`,
      timeIso: session.endAt,
      label: 'Fin de shift',
      detail:
        metrics.overtimeMs > 0
          ? `Temps travaillé ${formatMsAsShortDuration(metrics.workedMs)} (heures sup. +${formatMsAsShortDuration(metrics.overtimeMs)})`
          : `Temps travaillé ${formatMsAsShortDuration(metrics.workedMs)}`,
      tone: 'neutral',
    });
  }

  for (const c of session.corrections) {
    events.push({
      id: `cor-${c.id}`,
      timeIso: c.correctedAt,
      label: `Correction par ${c.adminName}`,
      detail: `${c.changes} — Motif : ${c.reason}`,
      tone: 'blue',
    });
  }

  return events.sort((a, b) => Date.parse(a.timeIso) - Date.parse(b.timeIso));
}

export function AdminSessionsPanel({
  users,
  serverOffsetMs,
  refreshSignal,
  onSyncServerTime,
  onUnclosedCountChange,
}: AdminSessionsPanelProps) {
  const [sessions, setSessions] = useState<ShiftSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [userFilter, setUserFilter] = useState<string>('');
  const [dateFilter, setDateFilter] = useState<string>('');
  const [stateFilter, setStateFilter] = useState<'all' | 'open' | 'flagged' | 'ended'>('all');

  const [detailSessionId, setDetailSessionId] = useState<string | null>(null);
  const [detailProd, setDetailProd] = useState<{
    accounts: CreatedAccount[];
    posts: PostEntry[];
  } | null>(null);

  const [editing, setEditing] = useState<ShiftSession | null>(null);
  const [startLocal, setStartLocal] = useState('');
  const [endLocal, setEndLocal] = useState('');
  const [closeSession, setCloseSession] = useState(false);
  const [breakDrafts, setBreakDrafts] = useState<BreakDraft[]>([]);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now() + serverOffsetMs);

  const loadSessions = useCallback(async () => {
    try {
      const res = await api.listAdminSessions();
      setSessions(res.sessions);
      onUnclosedCountChange(res.unclosedCount);
      onSyncServerTime(res.serverTime);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impossible de charger les sessions.');
    } finally {
      setLoading(false);
    }
  }, [onSyncServerTime, onUnclosedCountChange]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions, refreshSignal]);

  useEffect(() => {
    setNowMs(Date.now() + serverOffsetMs);
    const id = window.setInterval(() => setNowMs(Date.now() + serverOffsetMs), 1000);
    return () => window.clearInterval(id);
  }, [serverOffsetMs]);

  useEffect(() => {
    if (!detailSessionId) {
      setDetailProd(null);
      return;
    }
    let cancelled = false;
    api
      .getAdminSessionProduction(detailSessionId)
      .then((res) => {
        if (!cancelled) setDetailProd({ accounts: res.accounts, posts: res.posts });
      })
      .catch(() => {
        if (!cancelled) setDetailProd({ accounts: [], posts: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [detailSessionId, refreshSignal]);

  const vaUsers = useMemo(() => users.filter((u) => u.role === 'va'), [users]);

  const flaggedCount = useMemo(
    () => sessions.filter((s) => computeSessionMetrics(s, nowMs).isUnclosedFlagged).length,
    [sessions, nowMs]
  );

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (userFilter && s.userId !== userFilter) return false;
      if (dateFilter && s.shiftDate !== dateFilter) return false;
      const metrics = computeSessionMetrics(s, nowMs);
      if (stateFilter === 'open' && s.status === 'ended') return false;
      if (stateFilter === 'ended' && s.status !== 'ended') return false;
      if (stateFilter === 'flagged' && !metrics.isUnclosedFlagged) return false;
      return true;
    });
  }, [sessions, userFilter, dateFilter, stateFilter, nowMs]);

  const summary = useMemo(() => {
    let totalWorkedMs = 0;
    let totalBreakMs = 0;
    let totalOvertimeMs = 0;
    let overrunSessions = 0;
    for (const s of filteredSessions) {
      const m = computeSessionMetrics(s, nowMs);
      totalWorkedMs += m.workedMs;
      totalBreakMs += m.breakTotalMs;
      totalOvertimeMs += m.overtimeMs;
      if (m.pauseOverrunMs > 0 || m.lunchOverrunMs > 0) overrunSessions += 1;
    }
    return {
      count: filteredSessions.length,
      totalWorkedMs,
      totalBreakMs,
      totalOvertimeMs,
      overrunSessions,
    };
  }, [filteredSessions, nowMs]);

  const detailSession = useMemo(
    () => (detailSessionId ? sessions.find((s) => s.id === detailSessionId) ?? null : null),
    [sessions, detailSessionId]
  );

  function openCorrection(session: ShiftSession) {
    setDetailSessionId(null);
    setModalError(null);
    setFeedback(null);
    setEditing(session);
    setStartLocal(isoToTanaDateTimeLocal(session.startAt));
    setEndLocal(isoToTanaDateTimeLocal(session.endAt));
    setCloseSession(session.status !== 'ended');
    setBreakDrafts(
      session.breaks.map((b) => ({
        id: b.id,
        type: b.type,
        startAtLocal: isoToTanaDateTimeLocal(b.startAt),
        endAtLocal: isoToTanaDateTimeLocal(b.endAt),
      }))
    );
    setReason('');
  }

  async function handleSaveCorrection(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    if (reason.trim().length < 3) {
      setModalError('Le motif de correction est obligatoire (minimum 3 caractères).');
      return;
    }
    setSaving(true);
    setModalError(null);
    try {
      const res = await api.correctAdminSession(editing.id, {
        startAtLocal: startLocal,
        endAtLocal: endLocal.trim() ? endLocal : null,
        closeSession: closeSession && !endLocal.trim(),
        reason: reason.trim(),
        breaks: breakDrafts.map((b) => ({
          id: b.id,
          startAtLocal: b.startAtLocal,
          endAtLocal: b.endAtLocal.trim() ? b.endAtLocal : null,
        })),
      });
      onSyncServerTime(res.serverTime);
      setEditing(null);
      setFeedback('Correction enregistrée avec motif et ajoutée au journal d’audit.');
      await loadSessions();
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Erreur lors de la correction.');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="h-48 rounded-xl bg-white border border-slate-200 animate-pulse" />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Sessions & pointages
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Rapport détaillé des horaires de début, pauses, reprises, déjeuner, fin de shift et
          corrections (fuseau Indian/Antananarivo).
        </p>
      </div>

      {/* KPI Summary Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Sessions affichées</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {summary.count}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Temps travaillé cumulé</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {formatMsAsShortDuration(summary.totalWorkedMs)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Pauses & déjeuner</p>
          <p
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              summary.overrunSessions > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {formatMsAsShortDuration(summary.totalBreakMs)}
          </p>
          {summary.overrunSessions > 0 && (
            <p className="text-xs text-red-700 mt-0.5">
              {summary.overrunSessions}{' '}
              {summary.overrunSessions > 1 ? 'sessions en dépassement' : 'session en dépassement'}
            </p>
          )}
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Heures supplémentaires</p>
          <p
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              summary.totalOvertimeMs > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {summary.totalOvertimeMs > 0
              ? `+${formatMsAsShortDuration(summary.totalOvertimeMs)}`
              : '0 min'}
          </p>
        </div>
      </div>

      {flaggedCount > 0 && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-900"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
            <span>
              <strong>{flaggedCount}</strong>{' '}
              {flaggedCount > 1
                ? 'sessions non clôturées à vérifier.'
                : 'session non clôturée à vérifier.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setStateFilter('flagged')}
            className="h-9 px-3 rounded-lg bg-white border border-red-200 text-xs font-semibold text-red-800 hover:bg-red-100 whitespace-nowrap shrink-0"
          >
            Afficher uniquement
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          {error}
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className="px-4 py-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 flex items-center justify-between gap-3"
        >
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Fermer"
            className="opacity-70 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Filter toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <select
            aria-label="Filtrer par VA"
            value={userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
            className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 w-full sm:w-56 focus:border-blue-600 focus:outline-none"
          >
            <option value="">Tous les VA</option>
            {vaUsers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              aria-label="Filtrer par date de shift"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="h-10 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
            />
            {dateFilter && (
              <button
                type="button"
                onClick={() => setDateFilter('')}
                className="h-10 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-600 hover:bg-slate-50"
              >
                Tout
              </button>
            )}
          </div>
        </div>

        <div className="inline-flex flex-wrap items-center p-1 bg-slate-200/70 rounded-lg">
          {(
            [
              ['all', 'Toutes'],
              ['open', 'En cours'],
              ['flagged', `À corriger (${flaggedCount})`],
              ['ended', 'Clôturées'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setStateFilter(val)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                stateFilter === val
                  ? 'bg-white text-slate-900'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Detailed Sessions Report Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filteredSessions.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Aucune session trouvée pour ces filtres.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">VA / Shift</th>
                  <th className="py-3 px-4 whitespace-nowrap">Début à (Tana)</th>
                  <th className="py-3 px-4 min-w-[230px]">Pauses & reprises</th>
                  <th className="py-3 px-4 whitespace-nowrap">Fin à (Tana)</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Travaillé</th>
                  <th className="py-3 px-4 whitespace-nowrap">Statut</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm align-top">
                {filteredSessions.map((s) => {
                  const m = computeSessionMetrics(s, nowMs);
                  const startDelta = computeStartDeltaMinutes(
                    s.startAt,
                    s.shiftDate,
                    s.plannedStart
                  );
                  return (
                    <tr
                      key={s.id}
                      className={
                        m.isUnclosedFlagged
                          ? 'bg-red-50/40 hover:bg-red-50/70'
                          : 'hover:bg-slate-50/70'
                      }
                    >
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-medium text-slate-900">{s.userName}</div>
                        <div className="text-xs text-slate-500">
                          {s.shiftType === 'nuit' ? 'Nuit' : 'Jour'} · prévu{' '}
                          <span className="font-mono tabular-nums">{s.plannedStart}</span>
                        </div>
                        <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                          {s.shiftDate}
                          {m.crossesMidnight && (
                            <span className="ml-1 font-sans text-blue-700">(+minuit)</span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                          {formatTanaTimeOnly(s.startAt)}
                        </div>
                        <div className="font-mono text-[11px] tabular-nums text-slate-500">
                          {formatTanaShortDate(s.startAt)}
                        </div>
                        {startDelta !== null && (
                          <div
                            className={`text-[11px] mt-0.5 ${
                              startDelta > 5
                                ? 'text-amber-700 font-medium'
                                : 'text-slate-500'
                            }`}
                          >
                            {formatDeltaLabel(startDelta)}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        {s.breaks.length === 0 ? (
                          <span className="text-xs text-slate-400">Aucune pause prise</span>
                        ) : (
                          <ul className="space-y-1 text-xs">
                            {s.breaks.map((b) => {
                              const durMs = Math.max(
                                0,
                                (b.endAt ? Date.parse(b.endAt) : nowMs) - Date.parse(b.startAt)
                              );
                              const overMs = Math.max(0, durMs - b.allowedMinutes * 60_000);
                              return (
                                <li
                                  key={b.id}
                                  className="flex flex-wrap items-baseline gap-x-1.5"
                                >
                                  <span className="font-medium text-slate-700">
                                    {b.type === 'pause' ? 'Pause' : 'Déj.'}
                                  </span>
                                  <span className="font-mono tabular-nums text-slate-600">
                                    {formatTanaTimeOnly(b.startAt)} →{' '}
                                    {b.endAt ? formatTanaTimeOnly(b.endAt) : 'en cours'}
                                  </span>
                                  <span
                                    className={`font-mono tabular-nums ${
                                      overMs > 0
                                        ? 'text-red-700 font-semibold'
                                        : 'text-slate-500'
                                    }`}
                                  >
                                    ({formatMsAsShortDuration(durMs)}
                                    {overMs > 0 ? `, +${formatMsAsShortDuration(overMs)}` : ''})
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                        {(m.pauseOverrunMs > 0 || m.lunchOverrunMs > 0) && (
                          <div className="text-[11px] font-medium text-red-700 mt-1">
                            Total pauses : {formatMsAsShortDuration(m.breakTotalMs)} (dépassement)
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap">
                        {s.endAt ? (
                          <>
                            <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                              {formatTanaTimeOnly(s.endAt)}
                            </div>
                            <div className="font-mono text-[11px] tabular-nums text-slate-500">
                              {formatTanaShortDate(s.endAt)}
                            </div>
                          </>
                        ) : (
                          <span className="text-xs text-emerald-700 font-medium">En cours</span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                          {formatMsAsShortDuration(m.workedMs)}
                        </div>
                        <div className="font-mono text-[11px] tabular-nums text-slate-500">
                          / {formatMinutesAsDuration(s.plannedDurationMinutes)}
                        </div>
                        {m.overtimeMs > 0 && (
                          <div className="font-mono text-[11px] font-medium tabular-nums text-amber-700">
                            +{formatMsAsShortDuration(m.overtimeMs)} sup.
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <span
                          className={
                            m.isUnclosedFlagged
                              ? 'text-red-700 font-semibold'
                              : s.status === 'working'
                              ? 'text-emerald-700 font-medium'
                              : s.status === 'ended'
                              ? 'text-slate-600'
                              : 'text-amber-700 font-medium'
                          }
                        >
                          {m.isUnclosedFlagged ? 'Non clôturée' : getStatusLabel(s.status)}
                        </span>
                        {s.corrections.length > 0 && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {s.corrections.length}{' '}
                            {s.corrections.length > 1 ? 'corrections' : 'correction'}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailSessionId(s.id)}
                            className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                          >
                            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Détail</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openCorrection(s)}
                            className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                          >
                            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Corriger</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Full Chronological Session Report Modal */}
      {detailSession && (() => {
        const m = computeSessionMetrics(detailSession, nowMs);
        const startDelta = computeStartDeltaMinutes(
          detailSession.startAt,
          detailSession.shiftDate,
          detailSession.plannedStart
        );
        const timeline = buildTimeline(detailSession, nowMs);
        return (
          <div
            className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto bg-white border border-slate-200 rounded-xl p-6 space-y-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">
                    Rapport horaire — {detailSession.userName}
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Shift {detailSession.shiftType === 'nuit' ? 'nuit' : 'jour'} rattaché au{' '}
                    <span className="font-mono tabular-nums text-slate-700">
                      {detailSession.shiftDate}
                    </span>{' '}
                    · Prévu à{' '}
                    <span className="font-mono tabular-nums text-slate-700">
                      {detailSession.plannedStart}
                    </span>{' '}
                    ({formatMinutesAsDuration(detailSession.plannedDurationMinutes)})
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailSessionId(null)}
                  aria-label="Fermer"
                  className="h-9 w-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Summary Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                  <p className="text-xs text-slate-500">Temps travaillé net</p>
                  <p className="font-mono text-base font-semibold tabular-nums text-slate-900 mt-0.5">
                    {formatMsAsClock(m.workedMs)}
                  </p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                  <p className="text-xs text-slate-500">Amplitude totale</p>
                  <p className="font-mono text-base font-semibold tabular-nums text-slate-900 mt-0.5">
                    {formatMsAsClock(m.elapsedMs)}
                  </p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                  <p className="text-xs text-slate-500">Ponctualité début</p>
                  <p
                    className={`text-sm font-semibold mt-1 ${
                      startDelta !== null && startDelta > 5
                        ? 'text-amber-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {formatDeltaLabel(startDelta)}
                  </p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                  <p className="text-xs text-slate-500">
                    Pause ({detailSession.allowedPauseMinutes} min)
                  </p>
                  <p
                    className={`font-mono text-base font-semibold tabular-nums mt-0.5 ${
                      m.pauseOverrunMs > 0 ? 'text-red-700' : 'text-slate-900'
                    }`}
                  >
                    {formatMsAsClock(m.pauseTotalMs)}
                  </p>
                  {m.pauseOverrunMs > 0 && (
                    <p className="text-[11px] text-red-700">
                      +{formatMsAsShortDuration(m.pauseOverrunMs)} dépassé
                    </p>
                  )}
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                  <p className="text-xs text-slate-500">
                    Déjeuner ({detailSession.allowedLunchMinutes} min)
                  </p>
                  <p
                    className={`font-mono text-base font-semibold tabular-nums mt-0.5 ${
                      m.lunchOverrunMs > 0 ? 'text-red-700' : 'text-slate-900'
                    }`}
                  >
                    {formatMsAsClock(m.lunchTotalMs)}
                  </p>
                  {m.lunchOverrunMs > 0 && (
                    <p className="text-[11px] text-red-700">
                      +{formatMsAsShortDuration(m.lunchOverrunMs)} dépassé
                    </p>
                  )}
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                  <p className="text-xs text-slate-500">Heures supplémentaires</p>
                  <p
                    className={`font-mono text-base font-semibold tabular-nums mt-0.5 ${
                      m.overtimeMs > 0 ? 'text-amber-700' : 'text-slate-900'
                    }`}
                  >
                    {m.overtimeMs > 0 ? `+${formatMsAsClock(m.overtimeMs)}` : '00:00:00'}
                  </p>
                </div>
              </div>

              {/* Chronological Log Table */}
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2.5">
                  Chronologie exacte (Indian/Antananarivo)
                </h3>
                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <th className="py-2.5 px-4 whitespace-nowrap">Heure</th>
                        <th className="py-2.5 px-4">Événement</th>
                        <th className="py-2.5 px-4">Détail</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {timeline.map((ev) => (
                        <tr key={ev.id}>
                          <td className="py-2.5 px-4 whitespace-nowrap align-top">
                            <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                              {formatTanaTimeOnly(ev.timeIso)}
                            </div>
                            <div className="font-mono text-[11px] tabular-nums text-slate-500">
                              {formatTanaShortDate(ev.timeIso)}
                            </div>
                          </td>
                          <td
                            className={`py-2.5 px-4 font-medium align-top whitespace-nowrap ${
                              ev.tone === 'red'
                                ? 'text-red-700'
                                : ev.tone === 'amber'
                                ? 'text-amber-800'
                                : ev.tone === 'green'
                                ? 'text-emerald-700'
                                : ev.tone === 'blue'
                                ? 'text-blue-800'
                                : 'text-slate-900'
                            }`}
                          >
                            {ev.label}
                          </td>
                          <td className="py-2.5 px-4 text-xs text-slate-600 align-top">
                            {ev.detail}
                          </td>
                        </tr>
                      ))}
                      {!detailSession.endAt && (
                        <tr className="bg-slate-50/60">
                          <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-slate-500">
                            En cours
                          </td>
                          <td className="py-2.5 px-4 text-xs font-medium text-emerald-700">
                            {getStatusLabel(detailSession.status)}
                          </td>
                          <td className="py-2.5 px-4 text-xs text-slate-500">
                            Session toujours ouverte
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Step 3: Session production & feedback inside detail report */}
              <div className="space-y-3 pt-2 border-t border-slate-100">
                <h3 className="text-sm font-semibold text-slate-900">Production de la session</h3>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                    <p className="text-xs text-slate-500">Comptes créés</p>
                    <p className="font-mono text-base font-semibold tabular-nums text-slate-900 mt-0.5">
                      {detailProd ? detailProd.accounts.length : '…'}
                    </p>
                  </div>
                  <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                    <p className="text-xs text-slate-500">Posts faits</p>
                    <p className="font-mono text-base font-semibold tabular-nums text-slate-900 mt-0.5">
                      {detailProd
                        ? detailProd.posts.reduce((sum, p) => sum + p.count, 0)
                        : '…'}
                    </p>
                  </div>
                </div>
                {detailSession.feedback ? (
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        Retour de fin de shift
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {formatTanaDateTime(detailSession.feedback.submittedAt)}
                      </span>
                    </div>
                    <p className="text-slate-700">
                      <strong>Résumé :</strong> {detailSession.feedback.summary}
                    </p>
                    <p className="text-slate-700">
                      <strong>Difficultés :</strong> {detailSession.feedback.difficulties}
                    </p>
                    {detailSession.feedback.comment && (
                      <p className="text-slate-700">
                        <strong>Commentaire :</strong> {detailSession.feedback.comment}
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    Aucun retour de fin de shift enregistré pour cette session.
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => openCorrection(detailSession)}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <Pencil className="w-4 h-4" aria-hidden="true" />
                  <span>Corriger cette session</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailSessionId(null)}
                  className="h-10 px-4 rounded-lg bg-slate-900 text-sm font-semibold text-white hover:bg-slate-800"
                >
                  Fermer
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Admin Correction Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Corriger la session de {editing.userName}
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Horaires en heure locale d’Antananarivo (Indian/Antananarivo). Un motif est
                  obligatoire et conservé dans l’historique.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(null)}
                aria-label="Fermer"
                className="h-9 w-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalError && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
              >
                {modalError}
              </div>
            )}

            <form onSubmit={handleSaveCorrection} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="cor-start" className="block text-sm font-medium text-slate-700 mb-1">
                    Début du shift (Tana)
                  </label>
                  <input
                    id="cor-start"
                    type="datetime-local"
                    required
                    value={startLocal}
                    onChange={(e) => setStartLocal(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="cor-end" className="block text-sm font-medium text-slate-700 mb-1">
                    Fin du shift (Tana)
                  </label>
                  <input
                    id="cor-end"
                    type="datetime-local"
                    value={endLocal}
                    onChange={(e) => setEndLocal(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              {editing.status !== 'ended' && !endLocal && (
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={closeSession}
                    onChange={(e) => setCloseSession(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  <span>Clôturer la session immédiatement à l’heure serveur actuelle</span>
                </label>
              )}

              {breakDrafts.length > 0 && (
                <div className="pt-3 border-t border-slate-200 space-y-3">
                  <p className="text-sm font-medium text-slate-800">Pauses & déjeuner</p>
                  {breakDrafts.map((bd, idx) => (
                    <div key={bd.id} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
                      <span className="text-xs font-medium text-slate-600">
                        {bd.type === 'pause' ? 'Pause' : 'Déjeuner'} #{idx + 1}
                      </span>
                      <input
                        type="datetime-local"
                        aria-label="Début pause"
                        required
                        value={bd.startAtLocal}
                        onChange={(e) => {
                          const val = e.target.value;
                          setBreakDrafts((prev) =>
                            prev.map((item) =>
                              item.id === bd.id ? { ...item, startAtLocal: val } : item
                            )
                          );
                        }}
                        className="h-9 px-2.5 rounded-lg border border-slate-300 font-mono text-xs tabular-nums"
                      />
                      <input
                        type="datetime-local"
                        aria-label="Fin pause"
                        value={bd.endAtLocal}
                        onChange={(e) => {
                          const val = e.target.value;
                          setBreakDrafts((prev) =>
                            prev.map((item) =>
                              item.id === bd.id ? { ...item, endAtLocal: val } : item
                            )
                          );
                        }}
                        className="h-9 px-2.5 rounded-lg border border-slate-300 font-mono text-xs tabular-nums"
                      />
                    </div>
                  ))}
                </div>
              )}

              <div>
                <label htmlFor="cor-reason" className="block text-sm font-medium text-slate-700 mb-1">
                  Motif obligatoire de la correction
                </label>
                <textarea
                  id="cor-reason"
                  required
                  minLength={3}
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ex. Oubli de pointage de fin de shift après coupure internet"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
                />
              </div>

              {editing.corrections.length > 0 && (
                <div className="pt-3 border-t border-slate-200 space-y-2">
                  <p className="text-xs font-semibold text-slate-600">
                    Historique des corrections sur cette session
                  </p>
                  <div className="space-y-1.5 text-xs text-slate-600">
                    {editing.corrections.map((c) => (
                      <div key={c.id} className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                        <div className="flex items-center justify-between gap-2 text-slate-800">
                          <span className="font-medium">{c.adminName}</span>
                          <span className="font-mono tabular-nums text-slate-500">
                            {formatTanaDateTime(c.correctedAt)}
                          </span>
                        </div>
                        <p className="mt-0.5">
                          {c.changes} — Motif : {c.reason}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-10 px-4 rounded-lg bg-blue-700 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {saving ? 'Enregistrement…' : 'Enregistrer la correction'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
