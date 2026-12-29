import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, ExternalLink, Lock, Plus } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { formatTanaTimeOnly } from '../lib/time.ts';
import type { CreatedAccount, PostEntry, UsernameCheckResponse } from '../../shared/types.ts';

interface VaProductionSectionProps {
  activeSessionId: string | null;
  hourlyTargetAccounts: number;
  hourlyTargetPosts: number;
  refreshSignal: number;
  onCountsChange?: (counts: { accounts: number; posts: number }) => void;
}

const COMMON_PLATFORMS = ['Instagram', 'TikTok', 'X', 'Facebook', 'YouTube', 'LinkedIn', 'Threads'];

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function VaProductionSection({
  activeSessionId,
  hourlyTargetAccounts,
  hourlyTargetPosts,
  refreshSignal,
  onCountsChange,
}: VaProductionSectionProps) {
  const [accounts, setAccounts] = useState<CreatedAccount[]>([]);
  const [posts, setPosts] = useState<PostEntry[]>([]);
  const [allMyAccounts, setAllMyAccounts] = useState<CreatedAccount[]>([]);
  const [subTab, setSubTab] = useState<'comptes' | 'posts'>('comptes');

  // Account form
  const [username, setUsername] = useState('');
  const [platform, setPlatform] = useState('');
  const [dupCheck, setDupCheck] = useState<UsernameCheckResponse | null>(null);
  const [accBusy, setAccBusy] = useState(false);
  const [accFeedback, setAccFeedback] = useState<{ type: 'error' | 'warn' | 'ok'; text: string } | null>(
    null
  );

  // Post form
  const [postCount, setPostCount] = useState(1);
  const [postAccount, setPostAccount] = useState('');
  const [postPlatform, setPostPlatform] = useState('');
  const [postLink, setPostLink] = useState('');
  const [postBusy, setPostBusy] = useState(false);
  const [postFeedback, setPostFeedback] = useState<{ type: 'error' | 'ok'; text: string } | null>(
    null
  );

  const loadProduction = useCallback(async () => {
    try {
      const [sessionData, allData] = await Promise.all([
        activeSessionId ? api.getMyProduction(activeSessionId) : Promise.resolve({ accounts: [], posts: [], serverTime: '' }),
        api.getMyProduction(),
      ]);
      setAccounts(sessionData.accounts);
      setPosts(sessionData.posts);
      setAllMyAccounts(allData.accounts);
      if (onCountsChange) {
        const totalPosts = sessionData.posts.reduce((acc, p) => acc + p.count, 0);
        onCountsChange({ accounts: sessionData.accounts.length, posts: totalPosts });
      }
    } catch {
      // keep silent; parent handles auth errors
    }
  }, [activeSessionId, onCountsChange]);

  useEffect(() => {
    loadProduction();
  }, [loadProduction, refreshSignal]);

  // Debounced live duplicate username check
  useEffect(() => {
    const clean = username.trim().replace(/^@+/, '');
    if (clean.length < 2) {
      setDupCheck(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.checkUsername(username);
        if (!cancelled) setDupCheck(res);
      } catch {
        if (!cancelled) setDupCheck(null);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [username]);

  const knownUsernames = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const a of [...accounts, ...allMyAccounts]) {
      if (!seen.has(a.username)) {
        seen.add(a.username);
        list.push(a.username);
      }
    }
    return list;
  }, [accounts, allMyAccounts]);

  const sessionPostTotal = useMemo(() => posts.reduce((sum, p) => sum + p.count, 0), [posts]);
  const sessionDuplicates = useMemo(() => accounts.filter((a) => a.isDuplicate).length, [accounts]);

  async function handleAddAccount(e: FormEvent) {
    e.preventDefault();
    if (!activeSessionId) return;
    setAccFeedback(null);
    setAccBusy(true);
    try {
      const res = await api.createAccount({
        username: username.trim(),
        platform: platform.trim(),
      });
      if (!postAccount) {
        setPostAccount(res.entry.username);
        if (res.entry.platform) setPostPlatform(res.entry.platform);
      }
      setUsername('');
      setDupCheck(null);
      setAccFeedback(
        res.duplicateWarning
          ? { type: 'warn', text: `${res.entry.username} enregistré. ${res.duplicateWarning}` }
          : { type: 'ok', text: `Compte ${res.entry.username} enregistré.` }
      );
      await loadProduction();
    } catch (err) {
      setAccFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Impossible d’enregistrer le compte.',
      });
    } finally {
      setAccBusy(false);
    }
  }

  async function handleAddPost(e: FormEvent) {
    e.preventDefault();
    if (!activeSessionId) return;
    setPostFeedback(null);
    setPostBusy(true);
    try {
      await api.createPost({
        count: postCount,
        accountUsername: postAccount.trim(),
        platform: postPlatform.trim(),
        link: postLink.trim() || undefined,
      });
      setPostCount(1);
      setPostLink('');
      setPostFeedback({ type: 'ok', text: `${postCount} post${postCount > 1 ? 's' : ''} enregistré${postCount > 1 ? 's' : ''}.` });
      await loadProduction();
    } catch (err) {
      setPostFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Impossible d’enregistrer les posts.',
      });
    } finally {
      setPostBusy(false);
    }
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Production de la session</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Objectifs horaires : {hourlyTargetAccounts} comptes / h · {hourlyTargetPosts} posts / h
          </p>
        </div>
        <div className="flex items-center gap-4 font-mono text-sm tabular-nums text-slate-800">
          <span>
            <strong className="text-slate-900">{accounts.length}</strong>{' '}
            <span className="font-sans text-xs text-slate-500">comptes</span>
          </span>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span>
            <strong className="text-slate-900">{sessionPostTotal}</strong>{' '}
            <span className="font-sans text-xs text-slate-500">posts</span>
          </span>
          {sessionDuplicates > 0 && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="text-red-700 font-semibold font-sans text-xs">
                {sessionDuplicates} doublon{sessionDuplicates > 1 ? 's' : ''}
              </span>
            </>
          )}
        </div>
      </div>

      {!activeSessionId && (
        <div className="px-4 py-3.5 rounded-xl bg-slate-100 border border-slate-200 text-sm text-slate-600">
          Démarrez votre shift pour saisir des comptes créés et des posts faits.
        </div>
      )}

      {/* Two side-by-side entry forms */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Form 1: Comptes créés */}
        <form
          onSubmit={handleAddAccount}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Saisir un compte créé</h3>
            <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
              <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Ne demandez ni ne saisissez jamais de mot de passe de compte.</span>
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="prod-username" className="block text-xs font-medium text-slate-700 mb-1">
                Username
              </label>
              <input
                id="prod-username"
                type="text"
                required
                disabled={!activeSessionId}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="@nom_compte"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="prod-platform" className="block text-xs font-medium text-slate-700 mb-1">
                Plateforme (facultatif)
              </label>
              <input
                id="prod-platform"
                type="text"
                list="tanashift-platforms"
                disabled={!activeSessionId}
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                placeholder="Ex. Instagram"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 focus:border-blue-600 focus:outline-none"
              />
              <datalist id="tanashift-platforms">
                {COMMON_PLATFORMS.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </div>
          </div>

          {dupCheck?.exists && (
            <div
              role="alert"
              className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700 mt-0.5" aria-hidden="true" />
              <div>
                <p className="font-semibold">Username déjà enregistré</p>
                <p className="mt-0.5">
                  Trouvé pour{' '}
                  {dupCheck.matches
                    .map((m) => `${m.userName} (${m.shiftDate}${m.platform ? `, ${m.platform}` : ''})`)
                    .join(' · ')}
                  . Vérifiez avant d’enregistrer.
                </p>
              </div>
            </div>
          )}

          {accFeedback && (
            <div
              role={accFeedback.type === 'error' ? 'alert' : 'status'}
              className={`px-3 py-2 rounded-lg text-xs border ${
                accFeedback.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : accFeedback.type === 'warn'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {accFeedback.text}
            </div>
          )}

          <button
            type="submit"
            disabled={!activeSessionId || accBusy || username.trim().length < 2}
            className="h-10 px-4 rounded-lg bg-blue-700 text-white text-sm font-semibold hover:bg-blue-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>{accBusy ? 'Ajout…' : 'Ajouter le compte'}</span>
          </button>
        </form>

        {/* Form 2: Posts faits */}
        <form
          onSubmit={handleAddPost}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Saisir des posts faits</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Indiquez le nombre de posts réalisés, le compte concerné et un lien facultatif.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="prod-count" className="block text-xs font-medium text-slate-700 mb-1">
                Nombre
              </label>
              <input
                id="prod-count"
                type="number"
                min={1}
                max={500}
                required
                disabled={!activeSessionId}
                value={postCount}
                onChange={(e) => setPostCount(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm tabular-nums disabled:bg-slate-100 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="prod-post-acc" className="block text-xs font-medium text-slate-700 mb-1">
                Compte concerné
              </label>
              <input
                id="prod-post-acc"
                type="text"
                list="tanashift-my-accounts"
                required
                disabled={!activeSessionId}
                value={postAccount}
                onChange={(e) => {
                  const val = e.target.value;
                  setPostAccount(val);
                  const found = knownUsernames.length > 0
                    ? [...accounts, ...allMyAccounts].find((a) => a.username === val)
                    : undefined;
                  if (found?.platform && !postPlatform) {
                    setPostPlatform(found.platform);
                  }
                }}
                placeholder="@nom_compte"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 focus:border-blue-600 focus:outline-none"
              />
              <datalist id="tanashift-my-accounts">
                {knownUsernames.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="prod-post-plat" className="block text-xs font-medium text-slate-700 mb-1">
                Plateforme (facultatif)
              </label>
              <input
                id="prod-post-plat"
                type="text"
                list="tanashift-platforms"
                disabled={!activeSessionId}
                value={postPlatform}
                onChange={(e) => setPostPlatform(e.target.value)}
                placeholder="Ex. TikTok"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="prod-post-link" className="block text-xs font-medium text-slate-700 mb-1">
                Lien (facultatif)
              </label>
              <input
                id="prod-post-link"
                type="url"
                disabled={!activeSessionId}
                value={postLink}
                onChange={(e) => setPostLink(e.target.value)}
                placeholder="https://…"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          {postFeedback && (
            <div
              role={postFeedback.type === 'error' ? 'alert' : 'status'}
              className={`px-3 py-2 rounded-lg text-xs border ${
                postFeedback.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {postFeedback.text}
            </div>
          )}

          <button
            type="submit"
            disabled={!activeSessionId || postBusy || !postAccount.trim()}
            className="h-10 px-4 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>{postBusy ? 'Ajout…' : 'Ajouter les posts'}</span>
          </button>
        </form>
      </div>

      {/* Session production log table */}
      {activeSessionId && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setSubTab('comptes')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  subTab === 'comptes' ? 'bg-white text-slate-900' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Comptes de la session ({accounts.length})
              </button>
              <button
                type="button"
                onClick={() => setSubTab('posts')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  subTab === 'posts' ? 'bg-white text-slate-900' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Posts de la session ({sessionPostTotal})
              </button>
            </div>
          </div>

          {subTab === 'comptes' ? (
            accounts.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">
                Aucun compte créé saisi sur cette session.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="py-2.5 px-4 whitespace-nowrap">Heure (Tana)</th>
                      <th className="py-2.5 px-4">Username</th>
                      <th className="py-2.5 px-4">Plateforme</th>
                      <th className="py-2.5 px-4">Vérification</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {accounts.map((a) => (
                      <tr key={a.id} className={a.isDuplicate ? 'bg-amber-50/50' : undefined}>
                        <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                          {formatTanaTimeOnly(a.createdAt)}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-900">{a.username}</td>
                        <td className="py-2.5 px-4 text-xs text-slate-600">{a.platform || '—'}</td>
                        <td className="py-2.5 px-4 text-xs">
                          {a.isDuplicate ? (
                            <span className="text-red-700 font-medium">
                              Doublon ({a.duplicateCount}×)
                            </span>
                          ) : (
                            <span className="text-emerald-700">Unique</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : posts.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              Aucun post saisi sur cette session.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4 whitespace-nowrap">Heure (Tana)</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Nombre</th>
                    <th className="py-2.5 px-4">Compte</th>
                    <th className="py-2.5 px-4">Plateforme</th>
                    <th className="py-2.5 px-4">Lien</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {posts.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {formatTanaTimeOnly(p.createdAt)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {p.count}
                      </td>
                      <td className="py-2.5 px-4 text-slate-900">{p.accountUsername}</td>
                      <td className="py-2.5 px-4 text-xs text-slate-600">{p.platform || '—'}</td>
                      <td className="py-2.5 px-4 text-xs">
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
    </section>
  );
}
