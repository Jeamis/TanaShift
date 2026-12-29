/**
 * Spécification exécutable des 12 charges utiles malveillantes ("Dirty Dozen")
 * couvrant les invariants décrits dans security_spec.md.
 * Exécutable via l'émulateur Firestore (@firebase/rules-unit-testing) en local.
 */

export const DIRTY_DOZEN_PAYLOADS = [
  {
    id: 1,
    name: 'Auto-promotion admin par VA',
    collection: 'users/{vaUid}',
    operation: 'update',
    payload: { role: 'admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Auto-réactivation d’un compte désactivé',
    collection: 'users/{disabledVaUid}',
    operation: 'update',
    payload: { active: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Modification d’objectifs par un VA',
    collection: 'users/{vaUid}',
    operation: 'update',
    payload: { hourlyTargetAccounts: 0, hourlyTargetPosts: 0 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Lecture PII d’un autre VA',
    collection: 'users/{otherVaUid}',
    operation: 'get',
    payload: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Usurpation de session (userId différent)',
    collection: 'sessions/s_spoof',
    operation: 'create',
    payload: { userId: 'otherVaUid', status: 'working' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Falsification d’horodatage startAt',
    collection: 'sessions/s_time',
    operation: 'create',
    payload: { startAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Réouverture d’une session terminée par un VA',
    collection: 'sessions/s_ended',
    operation: 'update',
    payload: { status: 'working', endAt: null },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Injection de champ fantôme (password / isAdmin) dans createdAccounts',
    collection: 'createdAccounts/acc_shadow',
    operation: 'create',
    payload: { username: 'demo', password: 'secret', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Lien javascript: malveillant dans postEntries',
    collection: 'postEntries/post_xss',
    operation: 'create',
    payload: { count: 1, accountUsername: 'demo', link: 'javascript:alert(1)' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Suppression de données par un VA',
    collection: 'sessions/s_own',
    operation: 'delete',
    payload: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Requête LIST globale non filtrée par un VA',
    collection: 'sessions',
    operation: 'list',
    payload: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'ID de document empoisonné / trop long',
    collection: `createdAccounts/${'a'.repeat(250)}`,
    operation: 'create',
    payload: { username: 'x'.repeat(5000) },
    expected: 'PERMISSION_DENIED',
  },
] as const;
