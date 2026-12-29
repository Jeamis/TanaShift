import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Coffee,
  Play,
  RotateCcw,
  Square,
  Utensils,
} from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import {
  formatMinutesAsDuration,
  formatTanaDateTime,
  formatTanaTimeOnly,
} from '../lib/time.ts';
import {
  computeSessionMetrics,
  formatMsAsClock,
  formatMsAsShortDuration,
  getStatusLabel,
} from '../../shared/shiftMath.ts';
import type { SafeUser, ShiftSession } from '../../shared/types.ts';
import { VaProductionSection } from './VaProductionSection.tsx';

interface VaPointagePanelProps {
  user: SafeUser;
  serverOffsetMs: number;
  refreshSignal: number;
  productionRefreshSignal: number;
  onSyncServerTime: (iso: string) => void;
}

export function VaPointagePanel({
  user,
  serverOffsetMs,
  refreshSignal,
  productionRefreshSignal,
  onSyncServerTime,
}: VaPointagePanelProps) {
  const [activeSession, setActiveSession] = useState<ShiftSession | null>(null);
  const [recentSessions, setRecentSessions] = useState<ShiftSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [fbSummary, setFbSummary] = useState('');
  const [fbDifficulties, setFbDifficulties] = useState('');
  const [fbComment, setFbComment] = useState('');
  const [fbError, setFbError] = useState<string | null>(null);
  const [sessionProdCounts, setSessionProdCounts] = useState({ accounts: 0, posts: 0 });
  const [nowMs, setNowMs] = useState(() => Date.now() + serverOffsetMs);

  const loadSessions = useCallback(async () => {
    try {
      const data = await api.getMySessions();
      setActiveSession(data.activeSession);
      setRecentSessions(data.recentSessions);
      onSyncServerTime(data.serverTime);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impossible de charger vos sessions.');
    } finally {
      setLoading(false);
    }
  }, [onSyncServerTime]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions, refreshSignal]);

  // Live 1s chronometer using server-synced clock
  useEffect(() => {
    setNowMs(Date.now() + serverOffsetMs);
    const id = window.setInterval(() => {
      setNowMs(Date.now() + serverOffsetMs);
    }, 1000);
    return () => window.clearInterval(id);
  }, [serverOffsetMs]);

  async function runAction(
    actionKey: string,
    fn: () => Promise<{ session: ShiftSession; serverTime: string }>
  ) {
    setError(null);
    setBusyAction(actionKey);
    try {
      const res = await fn();
      onSyncServerTime(res.serverTime);
      await loadSessions();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action refusée par le serveur.');
    } finally {
      setBusyAction(null);
    }
  }

  const metrics = activeSession ? computeSessionMetrics(activeSession, nowMs) : null;
  const status = activeSession ? activeSession.status : 'offline';

  const canStart = !activeSession;
  const canPause = activeSession?.status === 'working';
  const canLunch = activeSession?.status === 'working';
  const canResume =
    activeSession?.status === 'on_pause' || activeSession?.status === 'on_lunch';
  const canEnd = Boolean(activeSession);

  const pauseLimitMin = activeSession?.allowedPauseMinutes ?? user.allowedPauseMinutes;
  const lunchLimitMin = activeSession?.allowedLunchMinutes ?? user.allowedLunchMinutes;

  const hasPauseOverrun = Boolean(metrics && metrics.pauseOverrunMs > 0);
  const hasLunchOverrun = Boolean(metrics && metrics.lunchOverrunMs > 0);
  const hasShiftOverrun = Boolean(metrics && metrics.isShiftOverrun);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-56 rounded-lg bg-slate-200 animate-pulse" />
        <div className="h-56 w-full rounded-xl bg-white border border-slate-200 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Pointage — {user.name}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Shift {user.shiftType === 'nuit' ? 'nuit' : 'jour'} prévu à{' '}
            <span className="font-mono tabular-nums text-slate-700">{user.plannedStart}</span> ·{' '}
            <span className="font-mono tabular-nums text-slate-700">
              {formatMinutesAsDuration(user.plannedDurationMinutes)}
            </span>{' '}
            · Fuseau Indian/Antananarivo
          </p>
        </div>
        <div className="text-sm font-semibold text-slate-800">
          Statut :{' '}
          <span
            className={
              status === 'working'
                ? 'text-emerald-700'
                : status === 'on_pause' || status === 'on_lunch'
                ? 'text-amber-700'
                : 'text-slate-600'
            }
          >
            {getStatusLabel(status)}
          </span>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {/* Overrun / Unclosed / Midnight Alerts */}
      {metrics && (hasPauseOverrun || hasLunchOverrun || metrics.isUnclosedFlagged || metrics.crossesMidnight) && (
        <div className="space-y-2.5">
          {metrics.isUnclosedFlagged && (
            <div
              role="alert"
              className="flex items-start gap-2.5 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-900"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
              <span>
                Session ouverte depuis très longtemps. Pensez à clôturer votre shift ou contactez
                le management pour une correction.
              </span>
            </div>
          )}
          {hasPauseOverrun && (
            <div
              role="alert"
              className="flex items-start gap-2.5 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-900"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
              <span>
                Dépassement de pause :{' '}
                <strong className="font-mono tabular-nums">
                  +{formatMsAsClock(metrics.pauseOverrunMs)}
                </strong>{' '}
                au-delà des {pauseLimitMin} min autorisées.
              </span>
            </div>
          )}
          {hasLunchOverrun && (
            <div
              role="alert"
              className="flex items-start gap-2.5 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-900"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
              <span>
                Dépassement de déjeuner :{' '}
                <strong className="font-mono tabular-nums">
                  +{formatMsAsClock(metrics.lunchOverrunMs)}
                </strong>{' '}
                au-delà des {lunchLimitMin} min autorisées.
              </span>
            </div>
          )}
          {metrics.crossesMidnight && activeSession && (
            <div className="px-4 py-3 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-900">
              Shift de nuit : cette session passe minuit et reste rattachée à sa date de début (
              <span className="font-mono tabular-nums font-semibold">
                {activeSession.shiftDate}
              </span>
              ).
            </div>
          )}
        </div>
      )}

      {/* Main Live Pointage Card */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
          <div>
            <p className="text-xs text-slate-500">Temps travaillé</p>
            <p className="mt-1 font-mono text-2xl sm:text-3xl font-semibold tabular-nums text-slate-900">
              {metrics ? formatMsAsClock(metrics.workedMs) : '00:00:00'}
            </p>
            <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
              {activeSession
                ? `Début : ${formatTanaDateTime(activeSession.startAt)}`
                : 'Aucune session active'}
            </p>
          </div>

          <div>
            <p className="text-xs text-slate-500">Pause ({pauseLimitMin} min)</p>
            <p
              className={`mt-1 font-mono text-2xl sm:text-3xl font-semibold tabular-nums ${
                hasPauseOverrun
                  ? 'text-red-700'
                  : status === 'on_pause'
                  ? 'text-amber-700'
                  : 'text-slate-900'
              }`}
            >
              {metrics ? formatMsAsClock(metrics.pauseTotalMs) : '00:00:00'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {hasPauseOverrun
                ? 'Dépassement détecté'
                : status === 'on_pause'
                ? 'Pause en cours'
                : 'Cumul du shift'}
            </p>
          </div>

          <div>
            <p className="text-xs text-slate-500">Déjeuner ({lunchLimitMin} min)</p>
            <p
              className={`mt-1 font-mono text-2xl sm:text-3xl font-semibold tabular-nums ${
                hasLunchOverrun
                  ? 'text-red-700'
                  : status === 'on_lunch'
                  ? 'text-amber-700'
                  : 'text-slate-900'
              }`}
            >
              {metrics ? formatMsAsClock(metrics.lunchTotalMs) : '00:00:00'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {hasLunchOverrun
                ? 'Dépassement détecté'
                : status === 'on_lunch'
                ? 'Déjeuner en cours'
                : 'Cumul du shift'}
            </p>
          </div>

          <div>
            <p className="text-xs text-slate-500">Heures supplémentaires</p>
            <p
              className={`mt-1 font-mono text-2xl sm:text-3xl font-semibold tabular-nums ${
                hasShiftOverrun ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {metrics ? formatMsAsClock(metrics.overtimeMs) : '00:00:00'}
            </p>
            <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
              Prévu :{' '}
              {formatMinutesAsDuration(
                activeSession?.plannedDurationMinutes ?? user.plannedDurationMinutes
              )}
            </p>
          </div>
        </div>

        <div className="pt-5 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <button
            type="button"
            disabled={!canStart || busyAction !== null}
            onClick={() => runAction('start', () => api.startShift())}
            className="h-12 px-4 rounded-lg bg-blue-700 text-white text-sm font-semibold hover:bg-blue-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{busyAction === 'start' ? 'Démarrage…' : 'Début de shift'}</span>
          </button>

          <button
            type="button"
            disabled={!canPause || busyAction !== null}
            onClick={() => runAction('pause', () => api.startBreak('pause'))}
            className="h-12 px-4 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-sm font-semibold hover:bg-amber-100 disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <Coffee className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Pause ({pauseLimitMin} min)</span>
          </button>

          <button
            type="button"
            disabled={!canLunch || busyAction !== null}
            onClick={() => runAction('dejeuner', () => api.startBreak('dejeuner'))}
            className="h-12 px-4 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-sm font-semibold hover:bg-amber-100 disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <Utensils className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Déjeuner ({lunchLimitMin} min)</span>
          </button>

          <button
            type="button"
            disabled={!canResume || busyAction !== null}
            onClick={() => runAction('resume', () => api.resumeShift())}
            className="h-12 px-4 rounded-lg bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{busyAction === 'resume' ? 'Reprise…' : 'Reprendre'}</span>
          </button>

          <button
            type="button"
            disabled={!canEnd || busyAction !== null}
            onClick={() => {
              setFbError(null);
              setConfirmEndOpen(true);
            }}
            className="h-12 px-4 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <Square className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Fin de shift</span>
          </button>
        </div>

        <p className="text-xs text-slate-500">
          Les horodatages sont enregistrés exclusivement avec l’heure du serveur. Votre état est
          conservé en cas de fermeture ou de rechargement de la page.
        </p>
      </section>

      {/* Step 3: Production Entry */}
      <VaProductionSection
        activeSessionId={activeSession?.id ?? null}
        hourlyTargetAccounts={user.hourlyTargetAccounts}
        hourlyTargetPosts={user.hourlyTargetPosts}
        refreshSignal={productionRefreshSignal}
        onCountsChange={setSessionProdCounts}
      />

      {/* Active session break timeline */}
      {activeSession && activeSession.breaks.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">
              Pauses et déjeuner de la session en cours
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-2.5 px-5">Type</th>
                  <th className="py-2.5 px-5 whitespace-nowrap">Début (Tana)</th>
                  <th className="py-2.5 px-5 whitespace-nowrap">Fin (Tana)</th>
                  <th className="py-2.5 px-5 text-right whitespace-nowrap">Durée</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {activeSession.breaks.map((b) => {
                  const durMs = Math.max(
                    0,
                    (b.endAt ? Date.parse(b.endAt) : nowMs) - Date.parse(b.startAt)
                  );
                  return (
                    <tr key={b.id}>
                      <td className="py-2.5 px-5 text-slate-900">
                        {b.type === 'pause' ? 'Pause' : 'Déjeuner'}
                      </td>
                      <td className="py-2.5 px-5 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {formatTanaDateTime(b.startAt)}
                      </td>
                      <td className="py-2.5 px-5 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {b.endAt ? formatTanaDateTime(b.endAt) : 'En cours'}
                      </td>
                      <td className="py-2.5 px-5 text-right font-mono text-xs tabular-nums text-slate-900 whitespace-nowrap">
                        {formatMsAsClock(durMs)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Recent sessions table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Mes dernières sessions</h2>
          <span className="text-xs text-slate-500">
            Objectifs : {user.hourlyTargetAccounts} comptes / h · {user.hourlyTargetPosts} posts / h
          </span>
        </div>
        {recentSessions.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Aucune session enregistrée pour le moment. Cliquez sur « Début de shift » pour
            commencer.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-2.5 px-4 whitespace-nowrap">Date de shift</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Début / Fin (Tana)</th>
                  <th className="py-2.5 px-4 min-w-[200px]">Pauses & reprises</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Travaillé</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Heures sup.</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Statut</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm align-top">
                {recentSessions.map((s) => {
                  const m = computeSessionMetrics(s, nowMs);
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className="font-mono text-xs font-medium tabular-nums text-slate-900">
                          {s.shiftDate}
                        </span>
                        <span aria-hidden="true" className="mx-1.5 text-slate-300">
                          ·
                        </span>
                        <span className="text-xs text-slate-600">
                          {s.shiftType === 'nuit' ? 'Nuit' : 'Jour'}
                        </span>
                        {m.crossesMidnight && (
                          <span className="ml-1.5 text-xs text-blue-700">(+minuit)</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                        <div>Début : {formatTanaTimeOnly(s.startAt)}</div>
                        <div className="text-slate-500">
                          Fin : {s.endAt ? formatTanaTimeOnly(s.endAt) : 'En cours'}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs">
                        {s.breaks.length === 0 ? (
                          <span className="text-slate-400">Aucune</span>
                        ) : (
                          <ul className="space-y-0.5">
                            {s.breaks.map((b) => (
                              <li key={b.id} className="font-mono tabular-nums text-slate-600">
                                <span className="font-sans text-slate-700 font-medium">
                                  {b.type === 'pause' ? 'Pause' : 'Déj.'}
                                </span>{' '}
                                {formatTanaTimeOnly(b.startAt)} →{' '}
                                {b.endAt ? formatTanaTimeOnly(b.endAt) : 'en cours'}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-900 whitespace-nowrap">
                        {formatMsAsShortDuration(m.workedMs)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap ${
                          m.overtimeMs > 0 ? 'text-amber-700 font-medium' : 'text-slate-600'
                        }`}
                      >
                        {m.overtimeMs > 0 ? `+${formatMsAsShortDuration(m.overtimeMs)}` : '—'}
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <span
                          className={
                            s.status === 'working'
                              ? 'text-emerald-700 font-medium'
                              : s.status === 'ended'
                              ? 'text-slate-600'
                              : 'text-amber-700 font-medium'
                          }
                        >
                          {getStatusLabel(s.status)}
                        </span>
                        {s.corrections.length > 0 && (
                          <span className="ml-1.5 text-slate-500">
                            (corrigé)
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Mandatory End-of-Shift Feedback Modal */}
      {confirmEndOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setFbError(null);
              if (fbSummary.trim().length < 3) {
                setFbError('Veuillez rédiger un court résumé (minimum 3 caractères).');
                return;
              }
              if (fbDifficulties.trim().length < 2) {
                setFbError('Veuillez préciser les difficultés rencontrées (ou écrire « Aucune »).');
                return;
              }
              setBusyAction('end');
              try {
                const res = await api.endShift({
                  summary: fbSummary.trim(),
                  difficulties: fbDifficulties.trim(),
                  comment: fbComment.trim(),
                });
                onSyncServerTime(res.serverTime);
                setConfirmEndOpen(false);
                setFbSummary('');
                setFbDifficulties('');
                setFbComment('');
                await loadSessions();
              } catch (err) {
                setFbError(
                  err instanceof ApiError ? err.message : 'Impossible de clôturer le shift.'
                );
              } finally {
                setBusyAction(null);
              }
            }}
            className="w-full max-w-lg max-h-[92vh] overflow-y-auto bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Retour obligatoire de fin de shift
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Votre shift sera clôturé à l’heure du serveur dès l’envoi de ce formulaire.
                {activeSession &&
                  (activeSession.status === 'on_pause' || activeSession.status === 'on_lunch') &&
                  ' Votre pause en cours sera clôturée au même instant.'}
              </p>
            </div>

            {metrics && (
              <div className="grid grid-cols-3 gap-2.5 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-center">
                <div>
                  <p className="text-[11px] text-slate-500">Travaillé</p>
                  <p className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                    {formatMsAsShortDuration(metrics.workedMs)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">Comptes</p>
                  <p className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                    {sessionProdCounts.accounts}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">Posts</p>
                  <p className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                    {sessionProdCounts.posts}
                  </p>
                </div>
              </div>
            )}

            {fbError && (
              <div role="alert" className="px-3.5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                {fbError}
              </div>
            )}

            <div>
              <label htmlFor="fb-summary" className="block text-sm font-medium text-slate-700 mb-1">
                Résumé de la production <span className="text-red-700">*</span>
              </label>
              <textarea
                id="fb-summary"
                required
                minLength={3}
                rows={2}
                value={fbSummary}
                onChange={(e) => setFbSummary(e.target.value)}
                placeholder="Ex. Objectifs atteints sur les comptes Instagram et posts TikTok."
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="fb-diff" className="block text-sm font-medium text-slate-700 mb-1">
                Difficultés rencontrées <span className="text-red-700">*</span>
              </label>
              <textarea
                id="fb-diff"
                required
                minLength={2}
                rows={2}
                value={fbDifficulties}
                onChange={(e) => setFbDifficulties(e.target.value)}
                placeholder="Ex. Aucune, ou ralentissement connexion vers 23h"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="fb-comment" className="block text-sm font-medium text-slate-700 mb-1">
                Commentaire libre (facultatif)
              </label>
              <textarea
                id="fb-comment"
                rows={2}
                value={fbComment}
                onChange={(e) => setFbComment(e.target.value)}
                placeholder="Information utile pour le management ou le prochain shift"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmEndOpen(false)}
                className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={busyAction !== null}
                className="h-10 px-4 rounded-lg bg-slate-900 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {busyAction === 'end' ? 'Clôture…' : 'Envoyer et terminer le shift'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
