import { useMemo, useState, type FormEvent } from 'react';
import {
  Ban,
  CheckCircle2,
  KeyRound,
  Pencil,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { formatMinutesAsDuration, formatTanaDateTime } from '../lib/time.ts';
import type { AuditLogEntry, SafeUser, ShiftType } from '../../shared/types.ts';

interface AdminTeamPanelProps {
  currentUser: SafeUser;
  users: SafeUser[];
  auditLogs: AuditLogEntry[];
  activeSection: 'equipe' | 'journal';
  onRefresh: () => Promise<void>;
}

interface VaFormState {
  name: string;
  email: string;
  password: string;
  shiftType: ShiftType;
  plannedStart: string;
  plannedDurationHours: number;
  allowedPauseMinutes: number;
  allowedLunchMinutes: number;
  hourlyTargetAccounts: number;
  hourlyTargetPosts: number;
  reason: string;
}

const DEFAULT_CREATE_FORM: VaFormState = {
  name: '',
  email: '',
  password: '',
  shiftType: 'jour',
  plannedStart: '08:00',
  plannedDurationHours: 8,
  allowedPauseMinutes: 30,
  allowedLunchMinutes: 60,
  hourlyTargetAccounts: 5,
  hourlyTargetPosts: 10,
  reason: '',
};

export function AdminTeamPanel({
  currentUser,
  users,
  auditLogs,
  activeSection,
  onRefresh,
}: AdminTeamPanelProps) {
  const [search, setSearch] = useState('');
  const [shiftFilter, setShiftFilter] = useState<'all' | ShiftType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const [createOpen, setCreateOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<SafeUser | null>(null);
  const [resetUser, setResetUser] = useState<SafeUser | null>(null);
  const [toggleTarget, setToggleTarget] = useState<SafeUser | null>(null);

  const [form, setForm] = useState<VaFormState>(DEFAULT_CREATE_FORM);
  const [newPassword, setNewPassword] = useState('');
  const [actionReason, setActionReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(
    null
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (q && !u.name.toLowerCase().includes(q) && !u.email.toLowerCase().includes(q)) {
        return false;
      }
      if (shiftFilter !== 'all' && u.role === 'va' && u.shiftType !== shiftFilter) {
        return false;
      }
      if (statusFilter === 'active' && !u.active) return false;
      if (statusFilter === 'inactive' && u.active) return false;
      return true;
    });
  }, [users, search, shiftFilter, statusFilter]);

  const counts = useMemo(() => {
    const vas = users.filter((u) => u.role === 'va');
    return {
      totalVa: vas.length,
      activeVa: vas.filter((u) => u.active).length,
      jourVa: vas.filter((u) => u.active && u.shiftType === 'jour').length,
      nuitVa: vas.filter((u) => u.active && u.shiftType === 'nuit').length,
    };
  }, [users]);

  function openCreate() {
    setFeedback(null);
    setForm(DEFAULT_CREATE_FORM);
    setCreateOpen(true);
  }

  function openEdit(user: SafeUser) {
    setFeedback(null);
    setForm({
      name: user.name,
      email: user.email,
      password: '',
      shiftType: user.shiftType,
      plannedStart: user.plannedStart,
      plannedDurationHours: Number((user.plannedDurationMinutes / 60).toFixed(2)),
      allowedPauseMinutes: user.allowedPauseMinutes,
      allowedLunchMinutes: user.allowedLunchMinutes,
      hourlyTargetAccounts: user.hourlyTargetAccounts,
      hourlyTargetPosts: user.hourlyTargetPosts,
      reason: '',
    });
    setEditingUser(user);
  }

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setBusy(true);
    try {
      await api.createVa({
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        shiftType: form.shiftType,
        plannedStart: form.plannedStart,
        plannedDurationMinutes: Math.round(form.plannedDurationHours * 60),
        allowedPauseMinutes: form.allowedPauseMinutes,
        allowedLunchMinutes: form.allowedLunchMinutes,
        hourlyTargetAccounts: form.hourlyTargetAccounts,
        hourlyTargetPosts: form.hourlyTargetPosts,
      });
      await onRefresh();
      setCreateOpen(false);
      setFeedback({
        type: 'success',
        text: `Compte VA créé pour ${form.name.trim()}. Votre session administrateur reste active.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Erreur lors de la création.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleEditSubmit(e: FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setFeedback(null);
    setBusy(true);
    try {
      await api.updateVa(editingUser.id, {
        name: form.name.trim(),
        shiftType: form.shiftType,
        plannedStart: form.plannedStart,
        plannedDurationMinutes: Math.round(form.plannedDurationHours * 60),
        allowedPauseMinutes: form.allowedPauseMinutes,
        allowedLunchMinutes: form.allowedLunchMinutes,
        hourlyTargetAccounts: form.hourlyTargetAccounts,
        hourlyTargetPosts: form.hourlyTargetPosts,
        reason: form.reason.trim() || undefined,
      });
      await onRefresh();
      setEditingUser(null);
      setFeedback({
        type: 'success',
        text: `Paramètres mis à jour pour ${form.name.trim()}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Erreur lors de la mise à jour.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleResetSubmit(e: FormEvent) {
    e.preventDefault();
    if (!resetUser) return;
    setFeedback(null);
    setBusy(true);
    try {
      await api.resetVaPassword(resetUser.id, {
        newPassword: '',
        reason: actionReason.trim() || undefined,
      });
      await onRefresh();
      const targetName = resetUser.name;
      const targetEmail = resetUser.email;
      setResetUser(null);
      setNewPassword('');
      setActionReason('');
      setFeedback({
        type: 'success',
        text: `Un email de réinitialisation Firebase a été envoyé à ${targetName} (${targetEmail}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Échec de l’envoi de l’email.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActiveConfirm() {
    if (!toggleTarget) return;
    setFeedback(null);
    setBusy(true);
    const nextActive = !toggleTarget.active;
    try {
      await api.updateVa(toggleTarget.id, {
        active: nextActive,
        reason: actionReason.trim() || undefined,
      });
      await onRefresh();
      const targetName = toggleTarget.name;
      setToggleTarget(null);
      setActionReason('');
      setFeedback({
        type: 'success',
        text: nextActive
          ? `Compte de ${targetName} réactivé.`
          : `Compte de ${targetName} désactivé. L’accès a été révoqué immédiatement.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Échec de l’opération.',
      });
    } finally {
      setBusy(false);
    }
  }

  if (activeSection === 'journal') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Journal d’audit
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Trace des créations, modifications de shifts, désactivations et changements de mot de
              passe (fuseau Indian/Antananarivo).
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {auditLogs.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Aucune entrée d’audit enregistrée pour le moment.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4 whitespace-nowrap">Date (Tana)</th>
                    <th className="py-3 px-4 whitespace-nowrap">Auteur</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Cible</th>
                    <th className="py-3 px-4">Motif</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {formatTanaDateTime(log.createdAt)}
                      </td>
                      <td className="py-3 px-4 text-slate-900 whitespace-nowrap">
                        {log.actorName}
                      </td>
                      <td className="py-3 px-4 text-slate-800">{log.action}</td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                        {log.targetLabel}
                      </td>
                      <td className="py-3 px-4 text-slate-500">{log.reason || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Équipe & accès
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Créez, configurez ou désactivez les comptes VA sans interrompre votre session
            administrateur.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="h-10 px-4 rounded-lg bg-blue-700 text-white text-sm font-semibold hover:bg-blue-800 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          Nouveau compte VA
        </button>
      </div>

      {/* Compact single-row KPI summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">VA enregistrés</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {counts.totalVa}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Comptes actifs</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
            {counts.activeVa}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Shift jour</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {counts.jourVa}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Shift nuit</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {counts.nuitVa}
          </p>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`px-4 py-3 rounded-lg border text-sm flex items-center justify-between gap-4 ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Fermer le message"
            className="text-current opacity-70 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Search and filter toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative w-full md:w-80">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher par nom ou email…"
            className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
          />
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
          <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg">
            {(['all', 'active', 'inactive'] as const).map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                  statusFilter === val
                    ? 'bg-white text-slate-900'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {val === 'all' ? 'Tous statuts' : val === 'active' ? 'Actifs' : 'Désactivés'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Team Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filteredUsers.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm text-slate-600">
              Aucun compte ne correspond aux filtres sélectionnés.
            </p>
            <button
              type="button"
              onClick={openCreate}
              className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-800 hover:bg-slate-50"
            >
              Créer un compte VA
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Collaborateur</th>
                  <th className="py-3 px-4 whitespace-nowrap">Rôle</th>
                  <th className="py-3 px-4 whitespace-nowrap">Shift prévu</th>
                  <th className="py-3 px-4 whitespace-nowrap text-right">Objectif / h</th>
                  <th className="py-3 px-4 whitespace-nowrap">Statut</th>
                  <th className="py-3 px-4 whitespace-nowrap">Dernière connexion</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredUsers.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{u.name}</div>
                        <div className="text-xs text-slate-500">{u.email}</div>
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-700 whitespace-nowrap">
                        {u.role === 'admin' ? 'Administrateur' : 'Assistant virtuel'}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {u.role === 'admin' ? (
                          'Management'
                        ) : (
                          <span>
                            {u.shiftType === 'nuit' ? 'Nuit' : 'Jour'}
                            <span aria-hidden="true" className="mx-1.5 text-slate-300">
                              ·
                            </span>
                            <span className="font-mono tabular-nums">{u.plannedStart}</span>
                            <span aria-hidden="true" className="mx-1.5 text-slate-300">
                              ·
                            </span>
                            <span className="font-mono tabular-nums">
                              {formatMinutesAsDuration(u.plannedDurationMinutes)}
                            </span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                        {u.role === 'admin'
                          ? '—'
                          : `${u.hourlyTargetAccounts} cpt / ${u.hourlyTargetPosts} posts`}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium whitespace-nowrap">
                        <span className={u.active ? 'text-emerald-700' : 'text-red-700'}>
                          {u.active ? 'Actif' : 'Désactivé'}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                        {formatTanaDateTime(u.lastLoginAt)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEdit(u)}
                            title="Modifier"
                            className="h-9 px-2.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1.5"
                          >
                            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Modifier</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFeedback(null);
                              setNewPassword('');
                              setActionReason('');
                              setResetUser(u);
                            }}
                            title="Réinitialiser le mot de passe"
                            className="h-9 px-2.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1.5"
                          >
                            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                            <span className="hidden xl:inline">Mot de passe</span>
                          </button>
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() => {
                                setFeedback(null);
                                setActionReason('');
                                setToggleTarget(u);
                              }}
                              title={u.active ? 'Désactiver' : 'Réactiver'}
                              className={`h-9 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 ${
                                u.active
                                  ? 'text-red-700 hover:bg-red-50'
                                  : 'text-emerald-700 hover:bg-emerald-50'
                              }`}
                            >
                              {u.active ? (
                                <>
                                  <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Désactiver</span>
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Réactiver</span>
                                </>
                              )}
                            </button>
                          )}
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

      {/* Create / Edit VA Modal */}
      {(createOpen || editingUser) && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl max-h-[92vh] overflow-y-auto bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  {editingUser ? `Modifier ${editingUser.name}` : 'Créer un compte VA'}
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  {editingUser
                    ? 'Horaires et objectifs exprimés sur le fuseau Indian/Antananarivo.'
                    : 'Votre session administrateur restera ouverte après la création.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCreateOpen(false);
                  setEditingUser(null);
                }}
                aria-label="Fermer"
                className="h-9 w-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={editingUser ? handleEditSubmit : handleCreateSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="va-name" className="block text-sm font-medium text-slate-700 mb-1">
                    Nom complet
                  </label>
                  <input
                    id="va-name"
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Ex. Miora Randria"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="va-email" className="block text-sm font-medium text-slate-700 mb-1">
                    Email professionnel
                  </label>
                  <input
                    id="va-email"
                    type="email"
                    required
                    disabled={Boolean(editingUser)}
                    value={form.email}
                    onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                    placeholder="va@entreprise.com"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 disabled:text-slate-500 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              {!editingUser && (
                <div>
                  <label
                    htmlFor="va-password"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Mot de passe initial
                  </label>
                  <input
                    id="va-password"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={form.password}
                    onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                    placeholder="Minimum 8 caractères"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}

              {(!editingUser || editingUser.role === 'va') && (
                <>
                  <div className="pt-2 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label
                        htmlFor="va-shift"
                        className="block text-sm font-medium text-slate-700 mb-1"
                      >
                        Type de shift
                      </label>
                      <select
                        id="va-shift"
                        value={form.shiftType}
                        onChange={(e) => {
                          const next = e.target.value as ShiftType;
                          setForm((f) => ({
                            ...f,
                            shiftType: next,
                            plannedStart:
                              f.plannedStart === '08:00' && next === 'nuit'
                                ? '20:00'
                                : f.plannedStart === '20:00' && next === 'jour'
                                ? '08:00'
                                : f.plannedStart,
                          }));
                        }}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:border-blue-600 focus:outline-none"
                      >
                        <option value="jour">Jour</option>
                        <option value="nuit">Nuit</option>
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="va-start"
                        className="block text-sm font-medium text-slate-700 mb-1"
                      >
                        Heure prévue
                      </label>
                      <input
                        id="va-start"
                        type="time"
                        required
                        value={form.plannedStart}
                        onChange={(e) => setForm((f) => ({ ...f, plannedStart: e.target.value }))}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="va-dur"
                        className="block text-sm font-medium text-slate-700 mb-1"
                      >
                        Durée prévue (h)
                      </label>
                      <input
                        id="va-dur"
                        type="number"
                        min={1}
                        max={16}
                        step={0.5}
                        required
                        value={form.plannedDurationHours}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, plannedDurationHours: Number(e.target.value) }))
                        }
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <div>
                      <label
                        htmlFor="va-pause"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Pause (min)
                      </label>
                      <input
                        id="va-pause"
                        type="number"
                        min={0}
                        max={180}
                        required
                        value={form.allowedPauseMinutes}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, allowedPauseMinutes: Number(e.target.value) }))
                        }
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="va-lunch"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Déjeuner (min)
                      </label>
                      <input
                        id="va-lunch"
                        type="number"
                        min={0}
                        max={180}
                        required
                        value={form.allowedLunchMinutes}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, allowedLunchMinutes: Number(e.target.value) }))
                        }
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="va-obj-acc"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Comptes / h
                      </label>
                      <input
                        id="va-obj-acc"
                        type="number"
                        min={0}
                        max={500}
                        required
                        value={form.hourlyTargetAccounts}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, hourlyTargetAccounts: Number(e.target.value) }))
                        }
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="va-obj-post"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Posts / h
                      </label>
                      <input
                        id="va-obj-post"
                        type="number"
                        min={0}
                        max={500}
                        required
                        value={form.hourlyTargetPosts}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, hourlyTargetPosts: Number(e.target.value) }))
                        }
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>
                </>
              )}

              {editingUser && (
                <div>
                  <label
                    htmlFor="va-reason"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Motif de modification (facultatif)
                  </label>
                  <input
                    id="va-reason"
                    type="text"
                    value={form.reason}
                    onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                    placeholder="Ex. Passage au shift de nuit"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setCreateOpen(false);
                    setEditingUser(null);
                  }}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-10 px-4 rounded-lg bg-blue-700 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {busy
                    ? 'Enregistrement…'
                    : editingUser
                    ? 'Enregistrer les modifications'
                    : 'Créer le compte'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetUser && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-lg font-semibold text-slate-900">
              Réinitialiser le mot de passe
            </h2>
            <p className="text-xs text-slate-500 mt-1 mb-5">
              Un lien sécurisé Firebase de réinitialisation sera envoyé à{' '}
              <span className="font-medium text-slate-700">{resetUser.name}</span> (
              {resetUser.email}).
            </p>
            <form onSubmit={handleResetSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="rst-reason"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Motif (facultatif)
                </label>
                <input
                  id="rst-reason"
                  type="text"
                  value={actionReason}
                  onChange={(e) => setActionReason(e.target.value)}
                  placeholder="Ex. Oubli de mot de passe"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetUser(null)}
                  className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-10 px-4 rounded-lg bg-blue-700 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {busy ? 'Envoi…' : 'Envoyer le lien'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Disable / Reactivate Confirmation Modal */}
      {toggleTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                {toggleTarget.active ? 'Désactiver ce compte ?' : 'Réactiver ce compte ?'}
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                {toggleTarget.active
                  ? `${toggleTarget.name} sera déconnecté immédiatement et ne pourra plus accéder à l’application ni à ses données.`
                  : `${toggleTarget.name} pourra de nouveau se connecter avec ses identifiants actuels.`}
              </p>
            </div>
            <div>
              <label
                htmlFor="tgl-reason"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Motif (facultatif)
              </label>
              <input
                id="tgl-reason"
                type="text"
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
                placeholder={
                  toggleTarget.active ? 'Ex. Fin de mission' : 'Ex. Reprise d’activité'
                }
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setToggleTarget(null)}
                className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleToggleActiveConfirm}
                className={`h-10 px-4 rounded-lg text-sm font-semibold text-white disabled:opacity-60 ${
                  toggleTarget.active
                    ? 'bg-red-700 hover:bg-red-800'
                    : 'bg-emerald-700 hover:bg-emerald-800'
                }`}
              >
                {busy
                  ? 'Traitement…'
                  : toggleTarget.active
                  ? 'Désactiver le compte'
                  : 'Réactiver le compte'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
