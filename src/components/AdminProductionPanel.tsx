import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ExternalLink, Search } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { formatTanaDateTime, formatTanaTimeOnly } from '../lib/time.ts';
import type { CreatedAccount, PostEntry, SafeUser, ShiftSession } from '../../shared/types.ts';

interface AdminProductionPanelProps {
  users: SafeUser[];
  refreshSignal: number;
  onDuplicateCountChange: (count: number) => void;
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function AdminProductionPanel({
  users,
  refreshSignal,
  onDuplicateCountChange,
}: AdminProductionPanelProps) {
  const [accounts, setAccounts] = useState<CreatedAccount[]>([]);
  const [posts, setPosts] = useState<PostEntry[]>([]);
  const [feedbackSessions, setFeedbackSessions] = useState<ShiftSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<'comptes' | 'posts' | 'retours'>('comptes');
  const [userFilter, setUserFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [search, setSearch] = useState('');
  const [duplicatesOnly, setDuplicatesOnly] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const res = await api.getAdminProduction();
      setAccounts(res.accounts);
      setPosts(res.posts);
      setFeedbackSessions(res.feedbackSessions);
      onDuplicateCountChange(res.duplicateAccountCount);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impossible de charger la production.');
    } finally {
      setLoading(false);
    }
  }, [onDuplicateCountChange]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshSignal]);

  const vaUsers = useMemo(() => users.filter((u) => u.role === 'va'), [users]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((a) => {
      if (userFilter && a.userId !== userFilter) return false;
      if (dateFilter && a.shiftDate !== dateFilter) return false;
      if (duplicatesOnly && !a.isDuplicate) return false;
      if (
        q &&
        !a.username.toLowerCase().includes(q) &&
        !a.platform.toLowerCase().includes(q) &&
        !a.userName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [accounts, userFilter, dateFilter, duplicatesOnly, search]);

  const filteredPosts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return posts.filter((p) => {
      if (userFilter && p.userId !== userFilter) return false;
      if (dateFilter && p.shiftDate !== dateFilter) return false;
      if (
        q &&
        !p.accountUsername.toLowerCase().includes(q) &&
        !p.platform.toLowerCase().includes(q) &&
        !p.userName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [posts, userFilter, dateFilter, search]);

  const filteredFeedbacks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return feedbackSessions.filter((s) => {
      if (userFilter && s.userId !== userFilter) return false;
      if (dateFilter && s.shiftDate !== dateFilter) return false;
      if (
        q &&
        !s.userName.toLowerCase().includes(q) &&
        !(s.feedback?.summary.toLowerCase().includes(q) ?? false) &&
        !(s.feedback?.difficulties.toLowerCase().includes(q) ?? false)
      ) {
        return false;
      }
      return true;
    });
  }, [feedbackSessions, userFilter, dateFilter, search]);

  const totalPostsCount = useMemo(
    () => filteredPosts.reduce((sum, p) => sum + p.count, 0),
    [filteredPosts]
  );
  const dupCountFiltered = useMemo(
    () => filteredAccounts.filter((a) => a.isDuplicate).length,
    [filteredAccounts]
  );

  if (loading) {
    return <div className="h-48 rounded-xl bg-white border border-slate-200 animate-pulse" />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Production & retours
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Comptes créés, doublons détectés, posts réalisés et retours obligatoires de fin de shift.
        </p>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Comptes créés</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {filteredAccounts.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Posts faits</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {totalPostsCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Doublons signalés</p>
          <p
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              dupCountFiltered > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {dupCountFiltered}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
          <p className="text-xs text-slate-500">Retours de fin de shift</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {filteredFeedbacks.length}
          </p>
        </div>
      </div>

      {dupCountFiltered > 0 && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
            <span>
              <strong>{dupCountFiltered}</strong> entrée{dupCountFiltered > 1 ? 's' : ''} avec
              username en double détectée{dupCountFiltered > 1 ? 's' : ''}.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setTab('comptes');
              setDuplicatesOnly((v) => !v);
            }}
            className="h-9 px-3 rounded-lg bg-white border border-amber-200 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
          >
            {duplicatesOnly ? 'Afficher tous' : 'Doublons uniquement'}
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          {error}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
          <div className="relative flex-1 max-w-xs">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Username, plateforme, VA…"
              className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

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

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              aria-label="Filtrer par date de shift"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="h-10 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs tabular-nums focus:border-blue-600 focus:outline-none"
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

        <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg self-start lg:self-auto">
          {(
            [
              ['comptes', `Comptes (${filteredAccounts.length})`],
              ['posts', `Posts (${totalPostsCount})`],
              ['retours', `Retours (${filteredFeedbacks.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                tab === key ? 'bg-white text-slate-900' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Content */}
      {tab === 'comptes' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredAccounts.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Aucun compte créé ne correspond aux filtres.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4 whitespace-nowrap">Date / Heure (Tana)</th>
                    <th className="py-3 px-4">VA</th>
                    <th className="py-3 px-4">Username</th>
                    <th className="py-3 px-4">Plateforme</th>
                    <th className="py-3 px-4">Vérification doublon</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredAccounts.map((a) => (
                    <tr
                      key={a.id}
                      className={a.isDuplicate ? 'bg-amber-50/50 hover:bg-amber-50/80' : 'hover:bg-slate-50/70'}
                    >
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        <div>{a.shiftDate}</div>
                        <div className="text-[11px] text-slate-500">
                          {formatTanaTimeOnly(a.createdAt)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-900 whitespace-nowrap">{a.userName}</td>
                      <td className="py-3 px-4 font-medium text-slate-900">{a.username}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">{a.platform || '—'}</td>
                      <td className="py-3 px-4 text-xs">
                        {a.isDuplicate ? (
                          <div>
                            <span className="font-semibold text-red-700">
                              Doublon ({a.duplicateCount}×)
                            </span>
                            {a.firstCreatedBy && (
                              <span className="block text-[11px] text-slate-600 mt-0.5">
                                Premier enregistrement : {a.firstCreatedBy} (
                                {formatTanaDateTime(a.firstCreatedAt ?? null)})
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-emerald-700">Unique</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'posts' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredPosts.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Aucun post ne correspond aux filtres.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4 whitespace-nowrap">Date / Heure (Tana)</th>
                    <th className="py-3 px-4">VA</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Nombre</th>
                    <th className="py-3 px-4">Compte concerné</th>
                    <th className="py-3 px-4">Plateforme</th>
                    <th className="py-3 px-4">Lien</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPosts.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        <div>{p.shiftDate}</div>
                        <div className="text-[11px] text-slate-500">
                          {formatTanaTimeOnly(p.createdAt)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-900 whitespace-nowrap">{p.userName}</td>
                      <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {p.count}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-900">{p.accountUsername}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">{p.platform || '—'}</td>
                      <td className="py-3 px-4 text-xs">
                        {p.link && isSafeHttpUrl(p.link) ? (
                          <a
                            href={p.link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                          >
                            <span>Ouvrir</span>
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'retours' && (
        <div className="space-y-3">
          {filteredFeedbacks.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
              Aucun retour de fin de shift enregistré pour ces filtres.
            </div>
          ) : (
            filteredFeedbacks.map((s) => (
              <article
                key={s.id}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-100">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">{s.userName}</h3>
                    <p className="text-xs text-slate-500">
                      Shift {s.shiftType === 'nuit' ? 'nuit' : 'jour'} ·{' '}
                      <span className="font-mono tabular-nums">{s.shiftDate}</span>
                    </p>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-slate-500">
                    Soumis le {formatTanaDateTime(s.feedback?.submittedAt ?? null)}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                  <div>
                    <p className="text-xs font-medium text-slate-500 mb-1">Résumé</p>
                    <p className="text-slate-800 whitespace-pre-wrap">{s.feedback?.summary}</p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-500 mb-1">Difficultés</p>
                    <p className="text-slate-800 whitespace-pre-wrap">
                      {s.feedback?.difficulties}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-500 mb-1">Commentaire</p>
                    <p className="text-slate-700 whitespace-pre-wrap">
                      {s.feedback?.comment || '—'}
                    </p>
                  </div>
                </div>
              </article>
            ))
          )}
        </div>
      )}
    </div>
  );
}
