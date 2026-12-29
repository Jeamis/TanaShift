import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { exportHistoryToCsv, exportHistoryToExcel } from '../lib/exportData.ts';
import { formatTanaTimeOnly } from '../lib/time.ts';
import {
  computeSessionMetrics,
  formatMsAsShortDuration,
  getStatusLabel,
  getTanaDateKey,
} from '../../shared/shiftMath.ts';
import type { SafeUser, SessionHistoryItem } from '../../shared/types.ts';

interface HistoryPanelProps {
  mode: 'admin' | 'va';
  users?: SafeUser[];
  serverOffsetMs: number;
  refreshSignal: number;
  onSyncServerTime: (iso: string) => void;
  onAfterDelete?: () => Promise<void>;
}

function shiftDateDays(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function HistoryPanel({
  mode,
  users = [],
  serverOffsetMs,
  refreshSignal,
  onSyncServerTime,
  onAfterDelete,
}: HistoryPanelProps) {
  const isAdmin = mode === 'admin';
  const [items, setItems] = useState<SessionHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [userFilter, setUserFilter] = useState('');

  // Deletion modal state (admin only)
  const [deleteSingle, setDeleteSingle] = useState<SessionHistoryItem | null>(null);
  const [deleteBulkOpen, setDeleteBulkOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const vaUsers = useMemo(() => users.filter((u) => u.role === 'va'), [users]);
  const nowMs = Date.now() + serverOffsetMs;

  const loadHistory = useCallback(async () => {
    try {
      const res = isAdmin
        ? await api.getAdminHistory({
            userId: userFilter || undefined,
            from: fromDate || undefined,
            to: toDate || undefined,
          })
        : await api.getMyHistory({
            from: fromDate || undefined,
            to: toDate || undefined,
          });
      setItems(res.items);
      onSyncServerTime(res.serverTime);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impossible de charger l’historique.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, userFilter, fromDate, toDate, onSyncServerTime]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory, refreshSignal]);

  const summary = useMemo(() => {
    let workedMs = 0;
    let overtimeMs = 0;
    let accounts = 0;
    let posts = 0;
    for (const item of items) {
      const m = computeSessionMetrics(item.session, nowMs);
      workedMs += m.workedMs;
      overtimeMs += m.overtimeMs;
      accounts += item.accountsCount;
      posts += item.postsCount;
    }
    return { count: items.length, workedMs, overtimeMs, accounts, posts };
  }, [items, nowMs]);

  function applyQuickRange(days: number | null) {
    const today = getTanaDateKey(Date.now() + serverOffsetMs);
    if (days === null) {
      setFromDate('');
      setToDate('');
    } else {
      setFromDate(shiftDateDays(today, -days));
      setToDate(today);
    }
  }

  function buildFilenameBase(single?: SessionHistoryItem): string {
    if (single) {
      const safeName = single.session.userName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      return `tanashift-${safeName}-${single.session.shiftDate}`;
    }
    const who =
      isAdmin && userFilter
        ? vaUsers.find((u) => u.id === userFilter)?.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') ?? 'va'
        : isAdmin
        ? 'equipe'
        : 'mon-historique';
    const range = `${fromDate || 'debut'}_au_${toDate || 'aujourdhui'}`;
    return `tanashift-${who}-${range}`;
  }

  function handleExportCsv(targetItems?: SessionHistoryItem[], single?: SessionHistoryItem) {
    const list = targetItems ?? items;
    if (list.length === 0) return;
    exportHistoryToCsv(list, nowMs, buildFilenameBase(single));
  }

  function handleExportExcel(targetItems?: SessionHistoryItem[], single?: SessionHistoryItem) {
    const list = targetItems ?? items;
    if (list.length === 0) return;
    exportHistoryToExcel(list, nowMs, buildFilenameBase(single));
  }

  function closeDeleteModal() {
    setDeleteSingle(null);
    setDeleteBulkOpen(false);
    setDeleteReason('');
    setDeleteConfirmed(false);
    setDeleteError(null);
  }

  async function handleConfirmDelete(e: FormEvent) {
    e.preventDefault();
    setDeleteError(null);
    if (!deleteConfirmed) {
      setDeleteError('Veuillez cocher la case de confirmation avant de supprimer.');
      return;
    }
    if (deleteReason.trim().length < 3) {
      setDeleteError('Le motif de suppression est obligatoire (3 caractères minimum).');
      return;
    }
    setDeleting(true);
    try {
      const res = deleteSingle
        ? await api.deleteHistorySession(deleteSingle.session.id, {
            confirm: true,
            reason: deleteReason.trim(),
          })
        : await api.deleteHistoryBulk({
            userId: userFilter || undefined,
            from: fromDate || undefined,
            to: toDate || undefined,
            confirm: true,
            reason: deleteReason.trim(),
          });
      closeDeleteModal();
      setFeedback(
        `${res.deletedSessions} session${res.deletedSessions > 1 ? 's' : ''} supprimée${
          res.deletedSessions > 1 ? 's' : ''
        } (${res.deletedAccounts} comptes, ${res.deletedPosts} saisies de posts).`
      );
      await loadHistory();
      if (onAfterDelete) await onAfterDelete();
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : 'Échec de la suppression.');
    } finally {
      setDeleting(false);
    }
  }

  const endedItemsCount = useMemo(
    () => items.filter((i) => i.session.status === 'ended').length,
    [items]
  );

  if (loading) {
    return <div className="h-56 rounded-xl bg-white border border-slate-200 animate-pulse" />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {isAdmin ? 'Historique & exports' : 'Mon historique'}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Bilan automatique de chaque session. Conservation d’au moins 3 mois — aucune suppression
            automatique.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={items.length === 0}
            onClick={() => handleExportCsv()}
            className="h-10 px-3.5 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>Exporter CSV</span>
          </button>
          <button
            type="button"
            disabled={items.length === 0}
            onClick={() => handleExportExcel()}
            className="h-10 px-3.5 rounded-lg bg-blue-700 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
          >
            <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
            <span>Exporter Excel</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          {isAdmin && (
            <select
              aria-label="Filtrer par VA"
              value={userFilter}
              onChange={(e) => setUserFilter(e.target.value)}
              className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:border-blue-600 focus:outline-none"
            >
              <option value="">Tous les VA</option>
              {vaUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )}
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <span>Du</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="h-10 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs tabular-nums focus:border-blue-600 focus:outline-none"
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <span>Au</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="h-10 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs tabular-nums focus:border-blue-600 focus:outline-none"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => applyQuickRange(30)}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md text-slate-700 hover:bg-white transition-colors"
            >
              30 jours
            </button>
            <button
              type="button"
              onClick={() => applyQuickRange(90)}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md text-slate-700 hover:bg-white transition-colors"
            >
              3 mois
            </button>
            <button
              type="button"
              onClick={() => applyQuickRange(null)}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md text-slate-700 hover:bg-white transition-colors"
            >
              Tout
            </button>
          </div>

          {isAdmin && endedItemsCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setDeleteSingle(null);
                setDeleteBulkOpen(true);
                setDeleteError(null);
              }}
              className="h-10 px-3 rounded-lg border border-red-200 bg-white text-xs font-semibold text-red-700 hover:bg-red-50 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Supprimer la période ({endedItemsCount})</span>
            </button>
          )}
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
          <button type="button" onClick={() => setFeedback(null)} aria-label="Fermer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Sessions</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {summary.count}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Temps travaillé cumulé</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {formatMsAsShortDuration(summary.workedMs)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Heures supplémentaires</p>
          <p
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              summary.overtimeMs > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {summary.overtimeMs > 0 ? `+${formatMsAsShortDuration(summary.overtimeMs)}` : '0 min'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Production cumulée</p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900">
            {summary.accounts} cpt · {summary.posts} posts
          </p>
        </div>
      </div>

      {/* History Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {items.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Aucune session enregistrée sur cette période.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4 whitespace-nowrap">Date / Shift</th>
                  {isAdmin && <th className="py-3 px-4 whitespace-nowrap">VA</th>}
                  <th className="py-3 px-4 whitespace-nowrap">Début / Fin</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Travaillé</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Pauses</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Heures sup.</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Comptes / Posts</th>
                  <th className="py-3 px-4 min-w-[200px]">Retour de fin de shift</th>
                  {isAdmin && <th className="py-3 px-4 text-right whitespace-nowrap">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 align-top">
                {items.map((item) => {
                  const s = item.session;
                  const m = computeSessionMetrics(s, nowMs);
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                          {s.shiftDate}
                        </div>
                        <div className="text-xs text-slate-500">
                          {s.shiftType === 'nuit' ? 'Nuit' : 'Jour'}
                          {m.crossesMidnight && (
                            <span className="ml-1 text-blue-700">(+minuit)</span>
                          )}
                        </div>
                      </td>
                      {isAdmin && (
                        <td className="py-3 px-4 text-slate-900 whitespace-nowrap font-medium">
                          {s.userName}
                        </td>
                      )}
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        <div>{formatTanaTimeOnly(s.startAt)}</div>
                        <div>{s.endAt ? formatTanaTimeOnly(s.endAt) : 'En cours'}</div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                        {formatMsAsShortDuration(m.workedMs)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap ${
                          m.pauseOverrunMs > 0 || m.lunchOverrunMs > 0
                            ? 'text-red-700 font-semibold'
                            : 'text-slate-600'
                        }`}
                      >
                        {formatMsAsShortDuration(m.pauseTotalMs)} /{' '}
                        {formatMsAsShortDuration(m.lunchTotalMs)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap ${
                          m.overtimeMs > 0 ? 'text-amber-700 font-semibold' : 'text-slate-400'
                        }`}
                      >
                        {m.overtimeMs > 0 ? `+${formatMsAsShortDuration(m.overtimeMs)}` : '—'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                        <div className="text-slate-900">
                          {item.accountsCount} cpt · {item.postsCount} posts
                        </div>
                        {item.duplicateAccountsCount > 0 && (
                          <div className="text-[11px] font-sans text-red-700">
                            {item.duplicateAccountsCount} doublon
                            {item.duplicateAccountsCount > 1 ? 's' : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {s.feedback ? (
                          <div className="space-y-0.5 max-w-xs">
                            <p className="text-slate-800 line-clamp-2">{s.feedback.summary}</p>
                            <p className="text-slate-500 line-clamp-1">
                              Diff. : {s.feedback.difficulties}
                            </p>
                          </div>
                        ) : (
                          <span className="text-slate-400">{getStatusLabel(s.status)}</span>
                        )}
                      </td>
                      {isAdmin && (
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteBulkOpen(false);
                              setDeleteSingle(item);
                              setDeleteError(null);
                            }}
                            className="h-9 px-2.5 rounded-lg border border-red-200 bg-white text-xs font-medium text-red-700 hover:bg-red-50 inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Supprimer</span>
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Admin Delete Confirmation Modal with Pre-Export Proposal */}
      {isAdmin && (deleteSingle || deleteBulkOpen) && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleConfirmDelete}
            className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  {deleteSingle
                    ? `Supprimer la session de ${deleteSingle.session.userName} (${deleteSingle.session.shiftDate}) ?`
                    : `Supprimer ${endedItemsCount} session${endedItemsCount > 1 ? 's' : ''} clôturée${endedItemsCount > 1 ? 's' : ''} ?`}
                </h2>
                <p className="text-xs text-slate-600 mt-1">
                  Cette action est définitive et supprimera également les comptes et posts rattachés.
                  Les sessions ouvertes ne sont jamais supprimées en masse.
                </p>
              </div>
            </div>

            {/* Export proposal BEFORE deletion */}
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-3.5 space-y-2.5">
              <p className="text-xs font-semibold text-blue-900">
                Recommandation : exportez une archive avant de supprimer
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    deleteSingle
                      ? handleExportExcel([deleteSingle], deleteSingle)
                      : handleExportExcel(items.filter((i) => i.session.status === 'ended'))
                  }
                  className="h-9 px-3 rounded-lg bg-white border border-blue-300 text-xs font-semibold text-blue-900 hover:bg-blue-100 inline-flex items-center gap-1.5"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Exporter Excel d’abord</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    deleteSingle
                      ? handleExportCsv([deleteSingle], deleteSingle)
                      : handleExportCsv(items.filter((i) => i.session.status === 'ended'))
                  }
                  className="h-9 px-3 rounded-lg bg-white border border-blue-300 text-xs font-semibold text-blue-900 hover:bg-blue-100 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Exporter CSV d’abord</span>
                </button>
              </div>
            </div>

            {deleteError && (
              <div role="alert" className="px-3.5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                {deleteError}
              </div>
            )}

            <div>
              <label htmlFor="del-reason" className="block text-sm font-medium text-slate-700 mb-1">
                Motif obligatoire (tracé dans le journal d’audit)
              </label>
              <input
                id="del-reason"
                type="text"
                required
                minLength={3}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="Ex. Archivage trimestriel après export Excel"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:border-red-600 focus:outline-none"
              />
            </div>

            <label className="flex items-start gap-2.5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={deleteConfirmed}
                onChange={(e) => setDeleteConfirmed(e.target.checked)}
                className="h-4 w-4 mt-0.5 rounded border-slate-300 text-red-700"
              />
              <span>
                Je confirme la suppression définitive des données sélectionnées.
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={closeDeleteModal}
                className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={deleting || !deleteConfirmed}
                className="h-10 px-4 rounded-lg bg-red-700 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                {deleting ? 'Suppression…' : 'Confirmer la suppression'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
