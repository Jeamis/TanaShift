import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import type { SafeUser } from '../../shared/types.ts';
import { ClockTana } from './ClockTana.tsx';

interface AuthScreenProps {
  needsAdminSetup: boolean;
  serverOffsetMs: number;
  notice?: string | null;
  onAuthenticated: (user: SafeUser, serverTime: string) => void;
}

export function AuthScreen({
  needsAdminSetup,
  serverOffsetMs,
  notice,
  onAuthenticated,
}: AuthScreenProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (needsAdminSetup) {
      if (name.trim().length < 2) {
        setError('Veuillez indiquer votre nom complet.');
        return;
      }
      if (password.length < 8) {
        setError('Le mot de passe doit contenir au moins 8 caractères.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Les deux mots de passe ne correspondent pas.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const response = needsAdminSetup
        ? await api.bootstrapAdmin({ name: name.trim(), email: email.trim(), password })
        : await api.login({ email: email.trim(), password });
      onAuthenticated(response.user, response.serverTime);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Une erreur est survenue. Veuillez réessayer.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="w-full border-b border-slate-200 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            TanaShift
          </span>
          <ClockTana serverOffsetMs={serverOffsetMs} />
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <section className="lg:col-span-5 flex flex-col justify-between py-2">
            <div className="space-y-4">
              <p className="text-xs font-medium text-blue-700">
                Équipe opérationnelle · Antananarivo
              </p>
              <h1 className="text-3xl font-bold tracking-tight text-slate-900 leading-tight [text-wrap:balance]">
                {needsAdminSetup
                  ? 'Configuration initiale du compte management'
                  : 'Suivi de production des équipes jour et nuit'}
              </h1>
              <p className="text-sm leading-relaxed text-slate-600">
                {needsAdminSetup
                  ? 'Aucun administrateur n’est encore enregistré. Créez le premier compte management pour verrouiller l’accès et gérer ensuite vos 11 assistants virtuels.'
                  : 'Connectez-vous avec votre adresse email et votre mot de passe professionnels. L’accès et les droits dépendent de votre rôle (administrateur ou assistant virtuel).'}
              </p>
            </div>

            <div className="mt-8 pt-6 border-t border-slate-200 space-y-3 text-xs text-slate-600">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
                <p>
                  Séparation stricte des rôles imposée par les règles de sécurité Firestore. Un
                  compte désactivé perd immédiatement tout accès.
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <Lock className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
                <p>
                  Connexion Firebase (email et mot de passe uniquement, sans Google). Aucun mot de
                  passe de compte produit n’est jamais demandé.
                </p>
              </div>
            </div>
          </section>

          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 sm:p-8 flex flex-col justify-center">
            <div className="mb-6">
              <h2 className="text-xl font-semibold text-slate-900">
                {needsAdminSetup ? 'Créer le premier administrateur' : 'Connexion'}
              </h2>
              <p className="text-sm text-slate-500 mt-1">
                {needsAdminSetup
                  ? 'Ce formulaire sera définitivement désactivé après la création.'
                  : 'Utilisez les identifiants fournis par votre responsable.'}
              </p>
            </div>

            {notice && (
              <div
                role="alert"
                className="mb-5 px-4 py-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900"
              >
                {notice}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mb-5 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {needsAdminSetup && (
                <div>
                  <label htmlFor="auth-name" className="block text-sm font-medium text-slate-700 mb-1.5">
                    Nom complet
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    required
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex. Rina Rakoto"
                    className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Adresse email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="nom@entreprise.com"
                  className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Mot de passe
                </label>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={needsAdminSetup ? 8 : 1}
                    autoComplete={needsAdminSetup ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={needsAdminSetup ? 'Minimum 8 caractères' : 'Votre mot de passe'}
                    className="w-full h-11 pl-3.5 pr-11 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                    className="absolute right-0 top-0 h-11 w-11 flex items-center justify-center text-slate-500 hover:text-slate-800"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {needsAdminSetup && (
                <div>
                  <label
                    htmlFor="auth-confirm"
                    className="block text-sm font-medium text-slate-700 mb-1.5"
                  >
                    Confirmer le mot de passe
                  </label>
                  <input
                    id="auth-confirm"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Retapez le mot de passe"
                    className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 px-4 mt-2 rounded-lg bg-blue-700 text-white text-sm font-semibold hover:bg-blue-800 disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
              >
                {submitting
                  ? 'Traitement en cours…'
                  : needsAdminSetup
                  ? 'Créer le compte administrateur'
                  : 'Se connecter'}
              </button>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}
