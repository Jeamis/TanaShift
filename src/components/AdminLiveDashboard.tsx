import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { formatTanaTimeOnly } from '../lib/time.ts';
import {
  computeSessionMetrics,
  formatMsAsClock,
  formatMsAsShortDuration,
  getStatusLabel,
} from '../../shared/shiftMath.ts';
import type {
  DashboardVaRow,
  HourlyBucketStatus,
  LiveVaStatus,
  ShiftType,
} from '../../shared/types.ts';

interface AdminLiveDashboardProps {
  serverOffsetMs: number;
  refreshSignal: number;
  onSyncServerTime: (iso: string) => void;
  onTargetsUpdated: () => Promise<void>;
}

const STATUS_STYLE: Record<LiveVaStatus, string> = {
  working: 'text-emerald-700 font-semibold',
  on_pause: 'text-amber-700 font-semibold',
  on_lunch: 'text-amber-700 font-semibold',
  ended: 'text-slate-700 font-medium',
  offline: 'text-slate-400',
};

function getBucketCellClasses(status: HourlyBucketStatus, isCurrent: boolean): string {
  const ring = isCurrent ? 'ring-1 ring-inset ring-blue-500' : '';
  switch (status) {
    case 'green':
      return `bg-emerald-50 border-emerald-200 text-emerald-900 ${ring}`;
    case 'orange':
      return `bg-amber-50 border-amber-200 text-amber-900 ${ring}`;
    case 'red':
      return `bg-red-50 border-red-200 text-red-900 ${ring}`;
    default:
      return `bg-slate-50 border-slate-200 text-slate-500 ${ring}`;
  }
}

function getBucketStatusText(status: HourlyBucketStatus): string {
  switch (status) {
    case 'green':
      return 'Atteint';
    case 'orange':
      return 'Partiel';
    case 'red':
      return 'Retard';
    default:
      return 'À venir';
  }
}

export function AdminLiveDashboard({
  serverOffsetMs,
  refreshSignal,
  onSyncServerTime,
  onTargetsUpdated,
}: AdminLiveDashboardProps) {
  const [date, setDate] = useState('');
  const [todayDate, setTodayDate] = useState('');
  const [rows, setRows] = useState<DashboardVaRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [shiftFilter, setShiftFilter] = useState<'all' | ShiftType>('all');
  const [vaFilter, setVaFilter] = useState('');
  const [metricView, setMetricView] = useState<'both' | 'accounts' | 'posts'>('both');

  // Target editor modal
  const [editingTarget, setEditingTarget] = useState<DashboardVaRow | null>(null);
  const [targetAccounts, setTargetAccounts] = useState(5);
  const [targetPosts, setTargetPosts] = useState(10);
  const [targetReason, setTargetReason] = useState('');
  const [savingTarget, setSavingTarget] = useState(false);

  const [nowMs, setNowMs] = useState(() => Date.now() + serverOffsetMs);

  const loadDashboard = useCallback(async () => {
    try {
      const res = await api.getAdminDashboard(date || undefined);
      setRows(res.rows);
      setTodayDate(res.todayDate);
      if (!date) setDate(res.todayDate);
      onSyncServerTime(res.serverTime);
      setError(null);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Impossible de charger le tableau de bord.'
      );
    } finally {
      setLoading(false);
    }
  }, [date, onSyncServerTime]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard, refreshSignal]);

  useEffect(() => {
    setNowMs(Date.now() + serverOffsetMs);
    const id = window.setInterval(() => setNowMs(Date.now() + serverOffsetMs), 1000);
    return () => window.clearInterval(id);
  }, [serverOffsetMs]);

  const filteredRows = useMemo(() => {
    return rows.filter((r) => {
      if (shiftFilter !== 'all' && r.user.shiftType !== shiftFilter) return false;
      if (vaFilter && r.user.id !== vaFilter) return false;
      return true;
    });
  }, [rows, shiftFilter, vaFilter]);

  const summary = useMemo(() => {
    let working = 0;
    let onBreak = 0;
    let ended = 0;
    let offline = 0;
    let overruns = 0;
    let accounts = 0;
    let posts = 0;
    for (const r of filteredRows) {
      if (r.liveStatus === 'working') working += 1;
      else if (r.liveStatus === 'on_pause' || r.liveStatus === 'on_lunch') onBreak += 1;
      else if (r.liveStatus === 'ended') ended += 1;
      else offline += 1;
      accounts += r.accountsTotal;
      posts += r.postsTotal;
      if (r.session) {
        const m = computeSessionMetrics(r.session, nowMs);
        if (m.pauseOverrunMs > 0 || m.lunchOverrunMs > 0 || m.overtimeMs > 0) overruns += 1;
      }
    }
    return { working, onBreak, ended, offline, overruns, accounts, posts };
  }, [filteredRows, nowMs]);

  function openTargetModal(row: DashboardVaRow) {
    setFeedback(null);
    setEditingTarget(row);
    setTargetAccounts(row.user.hourlyTargetAccounts);
    setTargetPosts(row.user.hourlyTargetPosts);
    setTargetReason('');
  }

  async function handleSaveTarget(e: FormEvent) {
    e.preventDefault();
    if (!editingTarget) return;
    setSavingTarget(true);
    setError(null);
    try {
      await api.updateVa(editingTarget.user.id, {
        hourlyTargetAccounts: targetAccounts,
        hourlyTargetPosts: targetPosts,
        reason: targetReason.trim() || 'Ajustement objectifs depuis le dashboard live',
      });
      const name = editingTarget.user.name;
      setEditingTarget(null);
      setFeedback(`Objectifs horaires mis à jour pour ${name}.`);
      await Promise.all([loadDashboard(), onTargetsUpdated()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Échec de la mise à jour des objectifs.');
    } finally {
      setSavingTarget(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-64 rounded-lg bg-slate-200 animate-pulse" />
        <div className="h-24 rounded-xl bg-white border border-slate-200 animate-pulse" />
        <div className="h-64 rounded-xl bg-white border border-slate-200 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Tableau de bord en direct
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Statuts temps réel de l’équipe, temps de log, dépassements et suivi heure par heure
            (fuseau Indian/Antananarivo).
          </p>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums">
          Total jour : <strong className="text-slate-900">{summary.accounts}</strong> comptes ·{' '}
          <strong className="text-slate-900">{summary.posts}</strong> posts
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="date"
            aria-label="Date du dashboard"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="h-10 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
          />
          {todayDate && date !== todayDate && (
            <button
              type="button"
              onClick={() => setDate(todayDate)}
              className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Aujourd’hui
            </button>
          )}
          <select
            aria-label="Filtrer par VA"
            value={vaFilter}
            onChange={(e) => setVaFilter(e.target.value)}
            className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
          >
            <option value="">Tous les VA</option>
            {rows.map((r) => (
              <option key={r.user.id} value={r.user.id}>
                {r.user.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg">
            {(['all', 'jour', 'nuit'] as const).map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => setShiftFilter(val)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                  shiftFilter === val
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {val === 'all' ? 'Tous shifts' : val === 'jour' ? 'Jour' : 'Nuit'}
              </button>
            ))}
          </div>
        </div>
      </div>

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

      {/* Status KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <p className="text-xs text-slate-500">En production</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
            {summary.working}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <p className="text-xs text-slate-500">Pause / déjeuner</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-700">
            {summary.onBreak}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <p className="text-xs text-slate-500">Shift terminé</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {summary.ended}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <p className="text-xs text-slate-500">Hors ligne</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-500">
            {summary.offline}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 col-span-2 sm:col-span-1">
          <p className="text-xs text-slate-500">Alertes temps / HS</p>
          <p
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              summary.overruns > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {summary.overruns}
          </p>
        </div>
      </div>

      {/* Live VA Status Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">
            Statut en direct & temps de log
          </h2>
        </div>

        {filteredRows.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Aucun VA actif ne correspond à ces filtres. Créez des comptes VA dans l’onglet « Équipe
            & accès ».
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">VA / Shift</th>
                  <th className="py-3 px-4 whitespace-nowrap">Statut</th>
                  <th className="py-3 px-4 whitespace-nowrap">Temps de log</th>
                  <th className="py-3 px-4 whitespace-nowrap">Pauses / Déj.</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Heures sup.</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Production du shift</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Objectifs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.map((row) => {
                  const m = row.session ? computeSessionMetrics(row.session, nowMs) : null;
                  const plannedHours = Math.max(
                    1,
                    Math.round((row.session?.plannedDurationMinutes ?? row.user.plannedDurationMinutes) / 60)
                  );
                  const dayTargetAcc = row.user.hourlyTargetAccounts * plannedHours;
                  const dayTargetPosts = row.user.hourlyTargetPosts * plannedHours;

                  return (
                    <tr key={row.user.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-medium text-slate-900">{row.user.name}</div>
                        <div className="text-xs text-slate-500">
                          {row.user.shiftType === 'nuit' ? 'Nuit' : 'Jour'} ·{' '}
                          <span className="font-mono tabular-nums">{row.user.plannedStart}</span>
                          {!row.user.active && (
                            <span className="ml-1.5 text-red-700">(désactivé)</span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <span className={STATUS_STYLE[row.liveStatus]}>
                          {getStatusLabel(row.liveStatus)}
                        </span>
                        {m?.isUnclosedFlagged && (
                          <div className="text-[11px] font-medium text-red-700 mt-0.5">
                            À clôturer
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap">
                        {m && row.session ? (
                          <div>
                            <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                              {row.liveStatus === 'ended'
                                ? formatMsAsShortDuration(m.workedMs)
                                : formatMsAsClock(m.workedMs)}
                            </div>
                            <div className="font-mono text-[11px] tabular-nums text-slate-500">
                              {formatTanaTimeOnly(row.session.startAt)} →{' '}
                              {row.session.endAt
                                ? formatTanaTimeOnly(row.session.endAt)
                                : 'en cours'}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap text-xs font-mono tabular-nums">
                        {m ? (
                          <div>
                            <span
                              className={
                                m.pauseOverrunMs > 0 || m.lunchOverrunMs > 0
                                  ? 'text-red-700 font-semibold'
                                  : 'text-slate-700'
                              }
                            >
                              {formatMsAsShortDuration(m.pauseTotalMs)} /{' '}
                              {formatMsAsShortDuration(m.lunchTotalMs)}
                            </span>
                            {m.pauseOverrunMs > 0 && (
                              <div className="font-sans text-[11px] text-red-700">
                                Pause +{formatMsAsShortDuration(m.pauseOverrunMs)}
                              </div>
                            )}
                            {m.lunchOverrunMs > 0 && (
                              <div className="font-sans text-[11px] text-red-700">
                                Déj. +{formatMsAsShortDuration(m.lunchOverrunMs)}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap font-mono text-xs tabular-nums">
                        {m && m.overtimeMs > 0 ? (
                          <span className="font-semibold text-amber-700">
                            +{formatMsAsShortDuration(m.overtimeMs)}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="font-mono text-xs tabular-nums text-slate-900">
                          <strong>{row.accountsTotal}</strong>/{dayTargetAcc} cpt ·{' '}
                          <strong>{row.postsTotal}</strong>/{dayTargetPosts} posts
                        </div>
                        {row.duplicateCount > 0 && (
                          <div className="text-[11px] text-red-700 font-medium">
                            {row.duplicateCount} doublon{row.duplicateCount > 1 ? 's' : ''}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openTargetModal(row)}
                          className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Objectifs</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Hourly Breakdown Matrix (Réalisé vs Objectif) */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Point heure par heure — Réalisé vs objectif
            </h2>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 mt-1">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-emerald-100 border border-emerald-400" />
                Atteint (100 %)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-amber-100 border border-amber-400" />
                Partiel (50–99 %)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-red-100 border border-red-400" />
                Retard (&lt; 50 %)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-slate-100 border border-slate-300" />
                À venir
              </span>
            </div>
          </div>

          <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg self-start sm:self-auto">
            {(
              [
                ['both', 'Comptes & posts'],
                ['accounts', 'Comptes'],
                ['posts', 'Posts'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setMetricView(val)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                  metricView === val ? 'bg-white text-slate-900' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredRows.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Aucune donnée horaire à afficher.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredRows.map((row) => (
              <div key={row.user.id} className="p-4 sm:px-5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-medium text-slate-900">
                    {row.user.name}
                    <span className="ml-2 text-xs font-normal text-slate-500">
                      {row.user.shiftType === 'nuit' ? 'Nuit' : 'Jour'} · Objectif{' '}
                      <span className="font-mono tabular-nums">
                        {row.user.hourlyTargetAccounts} cpt / {row.user.hourlyTargetPosts} posts par h
                      </span>
                    </span>
                  </div>
                  <span className={`text-xs ${STATUS_STYLE[row.liveStatus]}`}>
                    {getStatusLabel(row.liveStatus)}
                  </span>
                </div>

                <div className="overflow-x-auto pb-1">
                  <div className="flex items-stretch gap-2 min-w-max">
                    {row.hourly.map((bucket) => (
                      <div
                        key={bucket.hourKey}
                        title={`${bucket.label} — ${getBucketStatusText(bucket.status)} : ${bucket.accounts}/${bucket.targetAccounts} comptes, ${bucket.posts}/${bucket.targetPosts} posts`}
                        className={`w-24 shrink-0 rounded-lg border px-2.5 py-2 flex flex-col justify-between ${getBucketCellClasses(
                          bucket.status,
                          bucket.isCurrent
                        )}`}
                      >
                        <div className="flex items-center justify-between gap-1 text-[11px] font-semibold">
                          <span className="font-mono tabular-nums">{bucket.label}</span>
                          <span className="truncate font-normal opacity-80">
                            {bucket.isCurrent ? 'En cours' : getBucketStatusText(bucket.status)}
                          </span>
                        </div>
                        <div className="mt-1.5 space-y-0.5 font-mono text-[11px] tabular-nums">
                          {(metricView === 'both' || metricView === 'accounts') && (
                            <div>
                              C: <strong>{bucket.accounts}</strong>/{bucket.targetAccounts}
                            </div>
                          )}
                          {(metricView === 'both' || metricView === 'posts') && (
                            <div>
                              P: <strong>{bucket.posts}</strong>/{bucket.targetPosts}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Edit Hourly Targets Modal */}
      {editingTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveTarget}
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Objectifs horaires — {editingTarget.user.name}
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Modifie immédiatement le calcul vert / orange / rouge sur le tableau de bord.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingTarget(null)}
                aria-label="Fermer"
                className="h-9 w-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="obj-acc" className="block text-sm font-medium text-slate-700 mb-1">
                  Comptes / heure
                </label>
                <input
                  id="obj-acc"
                  type="number"
                  min={0}
                  max={500}
                  required
                  value={targetAccounts}
                  onChange={(e) => setTargetAccounts(Number(e.target.value))}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="obj-post" className="block text-sm font-medium text-slate-700 mb-1">
                  Posts / heure
                </label>
                <input
                  id="obj-post"
                  type="number"
                  min={0}
                  max={500}
                  required
                  value={targetPosts}
                  onChange={(e) => setTargetPosts(Number(e.target.value))}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="obj-reason" className="block text-sm font-medium text-slate-700 mb-1">
                Motif (facultatif)
              </label>
              <input
                id="obj-reason"
                type="text"
                value={targetReason}
                onChange={(e) => setTargetReason(e.target.value)}
                placeholder="Ex. Montée en compétence / nouvelle mission"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setEditingTarget(null)}
                className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={savingTarget}
                className="h-10 px-4 rounded-lg bg-blue-700 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {savingTarget ? 'Enregistrement…' : 'Enregistrer'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
