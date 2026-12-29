import {
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, getSecondaryAuth, handleFirestoreError, OperationType } from './firebase.ts';
import {
  TANA_TIMEZONE,
  computeSessionMetrics,
  getTanaDateKey,
  tanaDateTimeLocalToIso,
} from '../../shared/shiftMath.ts';
import type {
  AdminCorrectSessionPayload,
  AdminDashboardResponse,
  AdminProductionResponse,
  AdminSessionsResponse,
  AuditLogEntry,
  AuthMeResponse,
  BootstrapStatusResponse,
  BreakInterval,
  BreakType,
  CreateAccountPayload,
  CreatePostPayload,
  CreateVaPayload,
  CreatedAccount,
  DashboardVaRow,
  DeleteHistoryResponse,
  EndShiftPayload,
  HistoryResponse,
  HourlyBucket,
  HourlyBucketStatus,
  LiveVaStatus,
  MyProductionResponse,
  MySessionsResponse,
  PostEntry,
  ResetPasswordPayload,
  SafeUser,
  SessionCorrection,
  SessionHistoryItem,
  ShiftSession,
  UpdateVaPayload,
  UsernameCheckResponse,
} from '../../shared/types.ts';

const TANA_OFFSET_MS = 3 * 60 * 60 * 1000;
const BOOTSTRAPPED_ADMIN_EMAIL = 'mjeamis@gmail.com';
const BOOTSTRAPPED_ADMIN_UID = 'AcUdp3rihpb59PtmlAwMAH60WcW2';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function makeId(prefix = 'id'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`;
}

function toIso(value: unknown, fallback = ''): string {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'toDate' in value && typeof (value as { toDate: unknown }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  return fallback;
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const iso = toIso(value, '');
  return iso || null;
}

export async function fetchServerTimeIso(): Promise<string> {
  try {
    const res = await fetch('/api/time', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as { serverTime?: string };
      if (data.serverTime) return data.serverTime;
    }
  } catch {
    // Fallback gracefully if /api/time is unreachable
  }
  return new Date().toISOString();
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@+/, '').replace(/\s+/g, ' ');
}

async function hashUsernameKey(normalized: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const bytes = new TextEncoder().encode(normalized);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `un_${hex.slice(0, 40)}`;
  }
  const safe = normalized.replace(/[^a-z0-9]/g, '_').slice(0, 60);
  return `un_${safe || 'empty'}`;
}

function isValidOptionalUrl(raw: string): boolean {
  if (!raw) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function mapAuthError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return new ApiError('Adresse email ou mot de passe incorrect.', 401);
    case 'auth/email-already-in-use':
      return new ApiError('Cette adresse email est déjà utilisée par un autre compte.', 409);
    case 'auth/invalid-email':
      return new ApiError('Adresse email invalide.', 400);
    case 'auth/weak-password':
      return new ApiError('Le mot de passe doit contenir au moins 6 caractères (8 recommandés).', 400);
    case 'auth/operation-not-allowed':
      return new ApiError(
        'La connexion Email / Mot de passe n’est pas encore activée dans la console Firebase (Authentication → Méthode de connexion).',
        400
      );
    case 'auth/too-many-requests':
      return new ApiError('Trop de tentatives. Veuillez patienter quelques minutes.', 429);
    case 'auth/user-disabled':
      return new ApiError('Ce compte a été désactivé par l’administrateur.', 403);
    case 'auth/network-request-failed':
      return new ApiError('Impossible de joindre Firebase. Vérifiez votre connexion.', 503);
    default: {
      const msg = err instanceof Error ? err.message : 'Erreur Firebase inattendue.';
      if (msg.includes('Missing or insufficient permissions')) {
        return new ApiError('Accès refusé par les règles de sécurité Firestore.', 403);
      }
      return new ApiError(msg, 500);
    }
  }
}

function mapUserDoc(id: string, data: Record<string, unknown>): SafeUser {
  return {
    id,
    name: String(data.name ?? ''),
    email: String(data.email ?? ''),
    role: data.role === 'admin' ? 'admin' : 'va',
    active: Boolean(data.active),
    shiftType: data.shiftType === 'nuit' ? 'nuit' : 'jour',
    plannedStart: String(data.plannedStart ?? '08:00'),
    plannedDurationMinutes: Number(data.plannedDurationMinutes ?? 480),
    allowedPauseMinutes: Number(data.allowedPauseMinutes ?? 30),
    allowedLunchMinutes: Number(data.allowedLunchMinutes ?? 60),
    hourlyTargetAccounts: Number(data.hourlyTargetAccounts ?? 5),
    hourlyTargetPosts: Number(data.hourlyTargetPosts ?? 10),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
    lastLoginAt: toNullableIso(data.lastLoginAt),
  };
}

function mapBreakDoc(id: string, data: Record<string, unknown>): BreakInterval {
  return {
    id,
    type: data.type === 'dejeuner' ? 'dejeuner' : 'pause',
    startAt: toIso(data.startAt),
    endAt: toNullableIso(data.endAt),
    allowedMinutes: Number(data.allowedMinutes ?? (data.type === 'dejeuner' ? 60 : 30)),
  };
}

function mapCorrectionDoc(id: string, data: Record<string, unknown>): SessionCorrection {
  return {
    id,
    adminId: String(data.adminId ?? ''),
    adminName: String(data.adminName ?? ''),
    reason: String(data.reason ?? ''),
    changes: String(data.changes ?? ''),
    correctedAt: toIso(data.correctedAt),
  };
}

function mapSessionBase(id: string, data: Record<string, unknown>): ShiftSession {
  const fb = data.feedback as Record<string, unknown> | undefined | null;
  const feedback =
    fb && typeof fb === 'object'
      ? {
          summary: String(fb.summary ?? ''),
          difficulties: String(fb.difficulties ?? ''),
          comment: String(fb.comment ?? ''),
          submittedAt: toIso(fb.submittedAt),
        }
      : undefined;

  return {
    id,
    userId: String(data.userId ?? ''),
    userName: String(data.userName ?? ''),
    shiftDate: String(data.shiftDate ?? ''),
    shiftType: data.shiftType === 'nuit' ? 'nuit' : 'jour',
    plannedStart: String(data.plannedStart ?? '08:00'),
    plannedDurationMinutes: Number(data.plannedDurationMinutes ?? 480),
    allowedPauseMinutes: Number(data.allowedPauseMinutes ?? 30),
    allowedLunchMinutes: Number(data.allowedLunchMinutes ?? 60),
    status:
      data.status === 'on_pause' || data.status === 'on_lunch' || data.status === 'ended'
        ? data.status
        : 'working',
    startAt: toIso(data.startAt),
    endAt: toNullableIso(data.endAt),
    breaks: [],
    corrections: [],
    ...(feedback ? { feedback } : {}),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
  };
}

function mapAccountDoc(id: string, data: Record<string, unknown>): CreatedAccount {
  return {
    id,
    sessionId: String(data.sessionId ?? ''),
    shiftDate: String(data.shiftDate ?? ''),
    userId: String(data.userId ?? ''),
    userName: String(data.userName ?? ''),
    username: String(data.username ?? ''),
    normalizedUsername: String(data.normalizedUsername ?? ''),
    platform: String(data.platform ?? ''),
    createdAt: toIso(data.createdAt),
  };
}

function mapPostDoc(id: string, data: Record<string, unknown>): PostEntry {
  return {
    id,
    sessionId: String(data.sessionId ?? ''),
    shiftDate: String(data.shiftDate ?? ''),
    userId: String(data.userId ?? ''),
    userName: String(data.userName ?? ''),
    count: Number(data.count ?? 0),
    accountUsername: String(data.accountUsername ?? ''),
    platform: String(data.platform ?? ''),
    link: String(data.link ?? ''),
    createdAt: toIso(data.createdAt),
  };
}

function mapAuditDoc(id: string, data: Record<string, unknown>): AuditLogEntry {
  return {
    id,
    actorId: String(data.actorId ?? ''),
    actorName: String(data.actorName ?? ''),
    actorRole: data.actorRole === 'admin' ? 'admin' : 'va',
    action: String(data.action ?? ''),
    targetType:
      data.targetType === 'user' ||
      data.targetType === 'session' ||
      data.targetType === 'production'
        ? data.targetType
        : 'system',
    targetId: String(data.targetId ?? ''),
    targetLabel: String(data.targetLabel ?? ''),
    reason: typeof data.reason === 'string' && data.reason ? data.reason : undefined,
    createdAt: toIso(data.createdAt),
  };
}

function annotateDuplicateAccounts(accounts: CreatedAccount[]): CreatedAccount[] {
  const chronological = [...accounts].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
  );
  const firstSeen = new Map<string, CreatedAccount>();
  const counts = new Map<string, number>();

  for (const acc of chronological) {
    const key = acc.normalizedUsername || normalizeUsername(acc.username);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!firstSeen.has(key)) firstSeen.set(key, acc);
  }

  return accounts.map((acc) => {
    const key = acc.normalizedUsername || normalizeUsername(acc.username);
    const total = counts.get(key) ?? 1;
    const first = firstSeen.get(key);
    const isDuplicate = total > 1 && first ? first.id !== acc.id : false;
    return {
      ...acc,
      isDuplicate,
      duplicateCount: total,
      firstCreatedBy: first?.userName,
      firstCreatedAt: first?.createdAt,
    };
  });
}

async function fetchSessionDetails(
  sessionId: string,
  ownerUidForRules: string | null,
  includeCorrections = true
): Promise<{ breaks: BreakInterval[]; corrections: SessionCorrection[] }> {
  const breaksPath = `sessions/${sessionId}/breaks`;
  let breaks: BreakInterval[] = [];
  try {
    const q = ownerUidForRules
      ? query(
          collection(db, breaksPath),
          where('userId', '==', ownerUidForRules),
          limit(50)
        )
      : query(collection(db, breaksPath), limit(50));
    const snap = await getDocs(q);
    breaks = snap.docs
      .map((d) => mapBreakDoc(d.id, d.data() as Record<string, unknown>))
      .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, breaksPath);
  }

  let corrections: SessionCorrection[] = [];
  if (includeCorrections) {
    const corrPath = `sessions/${sessionId}/corrections`;
    try {
      const snap = await getDocs(query(collection(db, corrPath), limit(50)));
      corrections = snap.docs
        .map((d) => mapCorrectionDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => Date.parse(b.correctedAt) - Date.parse(a.correctedAt));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, corrPath);
    }
  }
  return { breaks, corrections };
}

async function hydrateSessions(
  rawDocs: Array<{ id: string; data: Record<string, unknown> }>,
  ownerUidForRules: string | null,
  includeCorrections = true
): Promise<ShiftSession[]> {
  const results = await Promise.all(
    rawDocs.map(async (entry) => {
      const base = mapSessionBase(entry.id, entry.data);
      const { breaks, corrections } = await fetchSessionDetails(
        entry.id,
        ownerUidForRules,
        includeCorrections
      );
      return { ...base, breaks, corrections };
    })
  );
  return results.sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt));
}

const inFlightUserDocs = new Map<string, Promise<SafeUser>>();

async function requireCurrentUserDoc(): Promise<SafeUser> {
  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new ApiError('Authentification requise.', 401);
  }
  const existingPromise = inFlightUserDocs.get(fbUser.uid);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<SafeUser> => {
    const path = `users/${fbUser.uid}`;
    const userRef = doc(db, 'users', fbUser.uid);
    let snap;
    try {
      snap = await getDoc(userRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }

    if (!snap.exists()) {
      const isBootstrapUid = fbUser.uid === BOOTSTRAPPED_ADMIN_UID;
      const isBootstrapEmail =
        fbUser.emailVerified &&
        fbUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

      if (isBootstrapUid || isBootstrapEmail) {
        try {
          await runTransaction(db, async (tx) => {
            const txSnap = await tx.get(userRef);
            if (!txSnap.exists()) {
              tx.set(userRef, {
                id: fbUser.uid,
                name: (fbUser.displayName || 'Administrateur').slice(0, 120),
                email: (fbUser.email || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase().slice(0, 200),
                role: 'admin',
                active: true,
                shiftType: 'jour',
                plannedStart: '08:00',
                plannedDurationMinutes: 480,
                allowedPauseMinutes: 30,
                allowedLunchMinutes: 60,
                hourlyTargetAccounts: 0,
                hourlyTargetPosts: 0,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
                lastLoginAt: null,
              });
            }
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, path);
        }

        try {
          snap = await getDoc(userRef);
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, path);
        }
      }
    }

    if (!snap.exists()) {
      throw new ApiError(
        'Profil introuvable dans Firestore. Créez le document users/' +
          fbUser.uid +
          ' avec role: "admin" et active: true (voir README).',
        403
      );
    }

    const profile = mapUserDoc(snap.id, snap.data() as Record<string, unknown>);
    if (!profile.active) {
      throw new ApiError('Votre compte a été désactivé par l’administrateur.', 403);
    }
    return profile;
  })();

  inFlightUserDocs.set(fbUser.uid, task);
  try {
    return await task;
  } finally {
    inFlightUserDocs.delete(fbUser.uid);
  }
}

async function writeAuditLog(entry: {
  actor: SafeUser;
  action: string;
  targetType: AuditLogEntry['targetType'];
  targetId: string;
  targetLabel: string;
  reason?: string;
}): Promise<void> {
  const id = makeId('aud');
  const path = `auditLogs/${id}`;
  try {
    await setDoc(doc(db, 'auditLogs', id), {
      id,
      actorId: entry.actor.id,
      actorName: entry.actor.name.slice(0, 120),
      actorRole: entry.actor.role,
      action: entry.action.slice(0, 200),
      targetType: entry.targetType,
      targetId: entry.targetId.slice(0, 128),
      targetLabel: entry.targetLabel.slice(0, 200),
      reason: (entry.reason || '').slice(0, 500),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

function getTanaHourKey(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (Number.isNaN(ms)) return '';
  const shifted = new Date(ms + TANA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}`;
}

function buildHourlyBuckets(
  dateKey: string,
  user: SafeUser,
  session: ShiftSession | null,
  accounts: CreatedAccount[],
  posts: PostEntry[],
  nowMs: number
): HourlyBucket[] {
  const [y, mo, d] = dateKey.split('-').map(Number);
  const startStr = session?.plannedStart || user.plannedStart || '08:00';
  const [startH, startM] = startStr.split(':').map(Number);
  const durationMin = session?.plannedDurationMinutes ?? user.plannedDurationMinutes ?? 480;
  const breakAllowanceMin =
    (session?.allowedPauseMinutes ?? user.allowedPauseMinutes ?? 30) +
    (session?.allowedLunchMinutes ?? user.allowedLunchMinutes ?? 60);
  const totalSlots = Math.min(18, Math.max(8, Math.ceil((durationMin + breakAllowanceMin) / 60)));

  const startUtcMs = Date.UTC(y, mo - 1, d, startH || 0, startM || 0, 0, 0) - TANA_OFFSET_MS;
  const baseHourMs =
    Date.UTC(y, mo - 1, d, startH || 0, 0, 0, 0) - TANA_OFFSET_MS;
  const currentHourKey = getTanaHourKey(nowMs);

  const accByHour = new Map<string, number>();
  for (const a of accounts) {
    const k = getTanaHourKey(a.createdAt);
    accByHour.set(k, (accByHour.get(k) ?? 0) + 1);
  }
  const postsByHour = new Map<string, number>();
  for (const p of posts) {
    const k = getTanaHourKey(p.createdAt);
    postsByHour.set(k, (postsByHour.get(k) ?? 0) + p.count);
  }

  const buckets: HourlyBucket[] = [];
  for (let i = 0; i < totalSlots; i++) {
    const slotMs = baseHourMs + i * 3600_000;
    const hourKey = getTanaHourKey(slotMs);
    const label = `${hourKey.slice(11, 13)}h`;
    const acc = accByHour.get(hourKey) ?? 0;
    const postCount = postsByHour.get(hourKey) ?? 0;
    const targetAccounts = user.hourlyTargetAccounts;
    const targetPosts = user.hourlyTargetPosts;
    const isCurrent = hourKey === currentHourKey;
    const isFuture = slotMs > nowMs && !isCurrent;

    let status: HourlyBucketStatus = 'upcoming';
    if (!isFuture) {
      const ratios: number[] = [];
      if (targetAccounts > 0) ratios.push(acc / targetAccounts);
      if (targetPosts > 0) ratios.push(postCount / targetPosts);
      if (ratios.length === 0) {
        status = acc + postCount > 0 || slotMs <= startUtcMs ? 'green' : 'upcoming';
      } else {
        const minRatio = Math.min(...ratios);
        if (minRatio >= 1) status = 'green';
        else if (minRatio >= 0.5) status = 'orange';
        else status = isCurrent && acc === 0 && postCount === 0 ? 'upcoming' : 'red';
      }
    }

    buckets.push({
      hourKey,
      label,
      accounts: acc,
      posts: postCount,
      targetAccounts,
      targetPosts,
      status,
      isCurrent,
      isFuture,
    });
  }
  return buckets;
}

const LIVE_STATUS_RANK: Record<LiveVaStatus, number> = {
  working: 0,
  on_pause: 1,
  on_lunch: 2,
  ended: 3,
  offline: 4,
};

export const api = {
  getBootstrapStatus: async (): Promise<BootstrapStatusResponse> => ({
    needsAdminSetup: false,
    serverTime: await fetchServerTimeIso(),
    timezone: TANA_TIMEZONE,
  }),

  bootstrapAdmin: async (_payload?: {
    name: string;
    email: string;
    password: string;
  }): Promise<AuthMeResponse> => {
    throw new ApiError(
      'Sur Firebase, le premier compte administrateur doit être créé manuellement dans la console Firebase (Authentication → Utilisateurs).',
      400
    );
  },

  login: async (payload: { email: string; password: string }): Promise<AuthMeResponse> => {
    try {
      const cred = await signInWithEmailAndPassword(auth, payload.email.trim(), payload.password);
      const user = await requireCurrentUserDoc();
      // Update lastLoginAt with serverTimestamp
      try {
        await updateDoc(doc(db, 'users', cred.user.uid), {
          lastLoginAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-fatal if doc just got created
      }
      const serverTime = await fetchServerTimeIso();
      return { user: { ...user, lastLoginAt: serverTime }, serverTime, timezone: TANA_TIMEZONE };
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        await signOut(auth).catch(() => {});
        throw err;
      }
      throw mapAuthError(err);
    }
  },

  logout: async (): Promise<{ ok: boolean }> => {
    await signOut(auth);
    return { ok: true };
  },

  me: async (): Promise<AuthMeResponse> => {
    const user = await requireCurrentUserDoc();
    return { user, serverTime: await fetchServerTimeIso(), timezone: TANA_TIMEZONE };
  },

  changePassword: async (payload: {
    currentPassword: string;
    newPassword: string;
  }): Promise<{ ok: boolean }> => {
    const fbUser = auth.currentUser;
    if (!fbUser || !fbUser.email) {
      throw new ApiError('Session expirée. Reconnectez-vous.', 401);
    }
    try {
      const credential = EmailAuthProvider.credential(fbUser.email, payload.currentPassword);
      await reauthenticateWithCredential(fbUser, credential);
      await updatePassword(fbUser, payload.newPassword);
      return { ok: true };
    } catch (err) {
      throw mapAuthError(err);
    }
  },

  // ---------- Admin Users (uses secondary Auth instance so admin stays signed in) ----------
  listUsers: async (): Promise<{ users: SafeUser[]; serverTime: string }> => {
    const path = 'users';
    try {
      const snap = await getDocs(query(collection(db, path), limit(200)));
      const users = snap.docs
        .map((d) => mapUserDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
      return { users, serverTime: await fetchServerTimeIso() };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  },

  createVa: async (payload: CreateVaPayload): Promise<{ user: SafeUser }> => {
    const admin = await requireCurrentUserDoc();
    if (admin.role !== 'admin') throw new ApiError('Accès réservé à l’administrateur.', 403);

    const secondaryAuth = getSecondaryAuth();
    let newUid = '';
    try {
      const cred = await createUserWithEmailAndPassword(
        secondaryAuth,
        payload.email.trim(),
        payload.password
      );
      newUid = cred.user.uid;
      await signOut(secondaryAuth);
    } catch (err) {
      throw mapAuthError(err);
    }

    const path = `users/${newUid}`;
    try {
      await setDoc(doc(db, 'users', newUid), {
        id: newUid,
        name: payload.name.trim().slice(0, 120),
        email: payload.email.trim().toLowerCase().slice(0, 200),
        role: 'va',
        active: true,
        shiftType: payload.shiftType,
        plannedStart: payload.plannedStart,
        plannedDurationMinutes: Math.max(60, Math.min(960, Math.round(payload.plannedDurationMinutes))),
        allowedPauseMinutes: Math.max(0, Math.min(180, Math.round(payload.allowedPauseMinutes))),
        allowedLunchMinutes: Math.max(0, Math.min(180, Math.round(payload.allowedLunchMinutes))),
        hourlyTargetAccounts: Math.max(0, Math.min(500, Math.round(payload.hourlyTargetAccounts))),
        hourlyTargetPosts: Math.max(0, Math.min(500, Math.round(payload.hourlyTargetPosts))),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastLoginAt: null,
      });

      await writeAuditLog({
        actor: admin,
        action: 'Création de compte VA',
        targetType: 'user',
        targetId: newUid,
        targetLabel: `${payload.name.trim()} (${payload.email.trim()})`,
      });

      const created = await getDoc(doc(db, 'users', newUid));
      return { user: mapUserDoc(created.id, created.data() as Record<string, unknown>) };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  },

  updateVa: async (id: string, payload: UpdateVaPayload): Promise<{ user: SafeUser }> => {
    const admin = await requireCurrentUserDoc();
    if (admin.role !== 'admin') throw new ApiError('Accès réservé à l’administrateur.', 403);

    const path = `users/${id}`;
    try {
      const updates: Record<string, unknown> = { updatedAt: serverTimestamp() };
      const changes: string[] = [];

      if (payload.name !== undefined) {
        updates.name = payload.name.trim().slice(0, 120);
        changes.push('nom');
      }
      if (payload.shiftType !== undefined) {
        updates.shiftType = payload.shiftType;
        changes.push('type de shift');
      }
      if (payload.plannedStart !== undefined) {
        updates.plannedStart = payload.plannedStart;
        changes.push('heure prévue');
      }
      if (payload.plannedDurationMinutes !== undefined) {
        updates.plannedDurationMinutes = Math.max(60, Math.min(960, Math.round(payload.plannedDurationMinutes)));
        changes.push('durée prévue');
      }
      if (payload.allowedPauseMinutes !== undefined) {
        updates.allowedPauseMinutes = Math.max(0, Math.min(180, Math.round(payload.allowedPauseMinutes)));
        changes.push('pause autorisée');
      }
      if (payload.allowedLunchMinutes !== undefined) {
        updates.allowedLunchMinutes = Math.max(0, Math.min(180, Math.round(payload.allowedLunchMinutes)));
        changes.push('déjeuner autorisé');
      }
      if (payload.hourlyTargetAccounts !== undefined) {
        updates.hourlyTargetAccounts = Math.max(0, Math.min(500, Math.round(payload.hourlyTargetAccounts)));
        changes.push('objectif comptes/h');
      }
      if (payload.hourlyTargetPosts !== undefined) {
        updates.hourlyTargetPosts = Math.max(0, Math.min(500, Math.round(payload.hourlyTargetPosts)));
        changes.push('objectif posts/h');
      }
      if (payload.active !== undefined) {
        if (id === admin.id && payload.active === false) {
          throw new ApiError('Vous ne pouvez pas désactiver votre propre compte administrateur.', 400);
        }
        updates.active = payload.active;
        changes.push(payload.active ? 'réactivation' : 'désactivation');
      }

      await updateDoc(doc(db, 'users', id), updates);
      const updated = await getDoc(doc(db, 'users', id));
      const user = mapUserDoc(updated.id, updated.data() as Record<string, unknown>);

      await writeAuditLog({
        actor: admin,
        action:
          payload.active === false
            ? 'Désactivation de compte'
            : payload.active === true
            ? 'Réactivation de compte'
            : `Modification profil (${changes.join(', ')})`,
        targetType: 'user',
        targetId: id,
        targetLabel: `${user.name} (${user.email})`,
        reason: payload.reason,
      });

      return { user };
    } catch (err) {
      if (err instanceof ApiError) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },

  resetVaPassword: async (id: string, payload: ResetPasswordPayload): Promise<{ ok: boolean }> => {
    const admin = await requireCurrentUserDoc();
    if (admin.role !== 'admin') throw new ApiError('Accès réservé à l’administrateur.', 403);

    const path = `users/${id}`;
    const snap = await getDoc(doc(db, 'users', id));
    if (!snap.exists()) throw new ApiError('Compte introuvable.', 404);
    const target = mapUserDoc(snap.id, snap.data() as Record<string, unknown>);
    try {
      await sendPasswordResetEmail(auth, target.email);
      await writeAuditLog({
        actor: admin,
        action: 'Envoi d’email de réinitialisation de mot de passe',
        targetType: 'user',
        targetId: id,
        targetLabel: `${target.name} (${target.email})`,
        reason: payload.reason,
      });
      return { ok: true };
    } catch (err) {
      throw mapAuthError(err);
    }
  },

  listAuditLogs: async (): Promise<{ logs: AuditLogEntry[] }> => {
    const path = 'auditLogs';
    try {
      const snap = await getDocs(
        query(collection(db, path), orderBy('createdAt', 'desc'), limit(200))
      );
      return { logs: snap.docs.map((d) => mapAuditDoc(d.id, d.data() as Record<string, unknown>)) };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  },

  // ---------- Step 2: VA Pointage ----------
  getMySessions: async (): Promise<MySessionsResponse> => {
    const user = await requireCurrentUserDoc();
    const path = 'sessions';
    try {
      const snap = await getDocs(
        query(
          collection(db, path),
          where('userId', '==', user.id),
          orderBy('startAt', 'desc'),
          limit(30)
        )
      );
      const hydrated = await hydrateSessions(
        snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> })),
        user.id,
        true
      );
      const activeSession = hydrated.find((s) => s.status !== 'ended') ?? null;
      return {
        activeSession,
        recentSessions: hydrated,
        serverTime: await fetchServerTimeIso(),
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  },

  startShift: async (): Promise<{ session: ShiftSession; serverTime: string }> => {
    const user = await requireCurrentUserDoc();
    const existingSnap = await getDocs(
      query(
        collection(db, 'sessions'),
        where('userId', '==', user.id),
        where('status', 'in', ['working', 'on_pause', 'on_lunch']),
        limit(1)
      )
    );
    if (!existingSnap.empty) {
      throw new ApiError('Vous avez déjà une session ouverte. Clôturez-la avant d’en démarrer une nouvelle.', 409);
    }

    const serverTime = await fetchServerTimeIso();
    const shiftDate = getTanaDateKey(serverTime);
    const id = makeId('ses');
    const path = `sessions/${id}`;
    try {
      await setDoc(doc(db, 'sessions', id), {
        id,
        userId: user.id,
        userName: user.name.slice(0, 120),
        shiftDate,
        shiftType: user.shiftType,
        plannedStart: user.plannedStart,
        plannedDurationMinutes: user.plannedDurationMinutes,
        allowedPauseMinutes: user.allowedPauseMinutes,
        allowedLunchMinutes: user.allowedLunchMinutes,
        status: 'working',
        startAt: serverTimestamp(),
        endAt: null,
        activeBreakId: null,
        correctionsCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      const created = await getDoc(doc(db, 'sessions', id));
      return {
        session: mapSessionBase(created.id, created.data() as Record<string, unknown>),
        serverTime: await fetchServerTimeIso(),
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  },

  startBreak: async (type: BreakType): Promise<{ session: ShiftSession; serverTime: string }> => {
    const user = await requireCurrentUserDoc();
    const openSnap = await getDocs(
      query(
        collection(db, 'sessions'),
        where('userId', '==', user.id),
        where('status', '==', 'working'),
        limit(1)
      )
    );
    if (openSnap.empty) {
      throw new ApiError('Aucun shift en production à mettre en pause.', 409);
    }
    const sessionDoc = openSnap.docs[0];
    const sessionData = sessionDoc.data() as Record<string, unknown>;
    const breakId = makeId('brk');
    const allowedMinutes = Number(
      type === 'dejeuner' ? sessionData.allowedLunchMinutes ?? 60 : sessionData.allowedPauseMinutes ?? 30
    );

    const path = `sessions/${sessionDoc.id}`;
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'sessions', sessionDoc.id, 'breaks', breakId), {
        id: breakId,
        sessionId: sessionDoc.id,
        userId: user.id,
        type,
        startAt: serverTimestamp(),
        endAt: null,
        allowedMinutes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'sessions', sessionDoc.id), {
        status: type === 'dejeuner' ? 'on_lunch' : 'on_pause',
        activeBreakId: breakId,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();

      const fresh = await getDoc(doc(db, 'sessions', sessionDoc.id));
      const [session] = await hydrateSessions(
        [{ id: fresh.id, data: fresh.data() as Record<string, unknown> }],
        user.id,
        true
      );
      return { session, serverTime: await fetchServerTimeIso() };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  },

  resumeShift: async (): Promise<{ session: ShiftSession; serverTime: string }> => {
    const user = await requireCurrentUserDoc();
    const openSnap = await getDocs(
      query(
        collection(db, 'sessions'),
        where('userId', '==', user.id),
        where('status', 'in', ['on_pause', 'on_lunch']),
        limit(1)
      )
    );
    if (openSnap.empty) {
      throw new ApiError('Aucune pause ou déjeuner en cours.', 409);
    }
    const sessionDoc = openSnap.docs[0];
    const activeBreakId = sessionDoc.data().activeBreakId as string | null;

    const path = `sessions/${sessionDoc.id}`;
    try {
      const batch = writeBatch(db);
      if (activeBreakId) {
        batch.update(doc(db, 'sessions', sessionDoc.id, 'breaks', activeBreakId), {
          endAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      batch.update(doc(db, 'sessions', sessionDoc.id), {
        status: 'working',
        activeBreakId: null,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();

      const fresh = await getDoc(doc(db, 'sessions', sessionDoc.id));
      const [session] = await hydrateSessions(
        [{ id: fresh.id, data: fresh.data() as Record<string, unknown> }],
        user.id,
        true
      );
      return { session, serverTime: await fetchServerTimeIso() };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  },

  endShift: async (payload: EndShiftPayload): Promise<{ session: ShiftSession; serverTime: string }> => {
    const user = await requireCurrentUserDoc();
    const summary = payload.summary.trim();
    const difficulties = payload.difficulties.trim();
    const comment = (payload.comment || '').trim();
    if (summary.length < 3) {
      throw new ApiError('Le résumé du shift est obligatoire (minimum 3 caractères).', 400);
    }
    if (difficulties.length < 2) {
      throw new ApiError('Veuillez indiquer les difficultés rencontrées (ou "Aucune").', 400);
    }

    const openSnap = await getDocs(
      query(
        collection(db, 'sessions'),
        where('userId', '==', user.id),
        where('status', '==', 'working'),
        limit(1)
      )
    );
    if (openSnap.empty) {
      throw new ApiError('Reprenez votre production avant de clôturer votre shift.', 409);
    }
    const sessionDoc = openSnap.docs[0];
    const path = `sessions/${sessionDoc.id}`;
    try {
      await updateDoc(doc(db, 'sessions', sessionDoc.id), {
        status: 'ended',
        endAt: serverTimestamp(),
        activeBreakId: null,
        feedback: {
          summary: summary.slice(0, 2000),
          difficulties: difficulties.slice(0, 2000),
          comment: comment.slice(0, 2000),
          submittedAt: serverTimestamp(),
        },
        updatedAt: serverTimestamp(),
      });
      const fresh = await getDoc(doc(db, 'sessions', sessionDoc.id));
      const [session] = await hydrateSessions(
        [{ id: fresh.id, data: fresh.data() as Record<string, unknown> }],
        user.id,
        true
      );
      return { session, serverTime: await fetchServerTimeIso() };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },

  // ---------- Step 2: Admin Sessions & Corrections ----------
  listAdminSessions: async (params?: {
    userId?: string;
    unclosedOnly?: boolean;
  }): Promise<AdminSessionsResponse> => {
    const path = 'sessions';
    try {
      const q = params?.userId
        ? query(
            collection(db, path),
            where('userId', '==', params.userId),
            orderBy('startAt', 'desc'),
            limit(250)
          )
        : query(collection(db, path), orderBy('startAt', 'desc'), limit(250));
      const snap = await getDocs(q);
      const all = await hydrateSessions(
        snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> })),
        null,
        true
      );
      const serverTime = await fetchServerTimeIso();
      const nowMs = Date.parse(serverTime);
      const unclosedCount = all.filter((s) => computeSessionMetrics(s, nowMs).isUnclosedFlagged).length;
      const sessions = params?.unclosedOnly
        ? all.filter((s) => computeSessionMetrics(s, nowMs).isUnclosedFlagged)
        : all;
      return { sessions, unclosedCount, serverTime };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  },

  correctAdminSession: async (
    id: string,
    payload: AdminCorrectSessionPayload
  ): Promise<{ session: ShiftSession; serverTime: string }> => {
    const admin = await requireCurrentUserDoc();
    if (admin.role !== 'admin') throw new ApiError('Accès réservé à l’administrateur.', 403);
    const reason = payload.reason.trim();
    if (reason.length < 3) {
      throw new ApiError('Un motif de correction (minimum 3 caractères) est obligatoire.', 400);
    }

    const path = `sessions/${id}`;
    try {
      const snap = await getDoc(doc(db, 'sessions', id));
      if (!snap.exists()) throw new ApiError('Session introuvable.', 404);
      const cur = snap.data() as Record<string, unknown>;
      const updates: Record<string, unknown> = {
        correctionsCount: Number(cur.correctionsCount ?? 0) + 1,
        updatedAt: serverTimestamp(),
      };
      const changes: string[] = [];

      let nextStartMs = toIso(cur.startAt) ? Date.parse(toIso(cur.startAt)) : NaN;
      if (payload.startAtLocal) {
        const iso = tanaDateTimeLocalToIso(payload.startAtLocal);
        if (!iso) throw new ApiError('Format de date de début invalide.', 400);
        nextStartMs = Date.parse(iso);
        updates.startAt = Timestamp.fromDate(new Date(iso));
        updates.shiftDate = getTanaDateKey(iso);
        changes.push(`début → ${payload.startAtLocal}`);
      }

      if (payload.endAtLocal) {
        const iso = tanaDateTimeLocalToIso(payload.endAtLocal);
        if (!iso) throw new ApiError('Format de date de fin invalide.', 400);
        const endMs = Date.parse(iso);
        if (!Number.isNaN(nextStartMs) && endMs < nextStartMs) {
          throw new ApiError('La fin du shift ne peut pas être antérieure au début.', 400);
        }
        updates.endAt = Timestamp.fromDate(new Date(iso));
        updates.status = 'ended';
        updates.activeBreakId = null;
        changes.push(`fin → ${payload.endAtLocal}`);
      } else if (payload.closeSession) {
        updates.endAt = serverTimestamp();
        updates.status = 'ended';
        updates.activeBreakId = null;
        changes.push('clôture manuelle');
      }

      const batch = writeBatch(db);
      if (Array.isArray(payload.breaks)) {
        for (const b of payload.breaks) {
          const bUpdates: Record<string, unknown> = { updatedAt: serverTimestamp() };
          const bStartIso = tanaDateTimeLocalToIso(b.startAtLocal);
          if (bStartIso) bUpdates.startAt = Timestamp.fromDate(new Date(bStartIso));
          if (b.endAtLocal) {
            const bEndIso = tanaDateTimeLocalToIso(b.endAtLocal);
            if (bEndIso) bUpdates.endAt = Timestamp.fromDate(new Date(bEndIso));
          } else if (b.endAtLocal === null) {
            bUpdates.endAt = null;
          }
          batch.update(doc(db, 'sessions', id, 'breaks', b.id), bUpdates);
          changes.push(`pause ajustée (${b.id.slice(0, 6)})`);
        }
      }

      batch.update(doc(db, 'sessions', id), updates);
      const corrId = makeId('cor');
      batch.set(doc(db, 'sessions', id, 'corrections', corrId), {
        id: corrId,
        sessionId: id,
        adminId: admin.id,
        adminName: admin.name.slice(0, 120),
        reason: reason.slice(0, 500),
        changes: (changes.join(', ') || 'Ajustement admin').slice(0, 1000),
        correctedAt: serverTimestamp(),
      });
      await batch.commit();

      await writeAuditLog({
        actor: admin,
        action: `Correction de session (${changes.join(', ') || 'ajustement'})`,
        targetType: 'session',
        targetId: id,
        targetLabel: `${String(cur.userName)} · ${String(cur.shiftDate)}`,
        reason,
      });

      const fresh = await getDoc(doc(db, 'sessions', id));
      const [session] = await hydrateSessions(
        [{ id: fresh.id, data: fresh.data() as Record<string, unknown> }],
        null,
        true
      );
      return { session, serverTime: await fetchServerTimeIso() };
    } catch (err) {
      if (err instanceof ApiError) throw err;
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  },

  // ---------- Step 3: Production & Retours ----------
  getMyProduction: async (sessionId?: string): Promise<MyProductionResponse> => {
    const user = await requireCurrentUserDoc();
    try {
      const accQ = sessionId
        ? query(
            collection(db, 'createdAccounts'),
            where('userId', '==', user.id),
            where('sessionId', '==', sessionId),
            limit(200)
          )
        : query(
            collection(db, 'createdAccounts'),
            where('userId', '==', user.id),
            orderBy('createdAt', 'desc'),
            limit(200)
          );
      const postQ = sessionId
        ? query(
            collection(db, 'postEntries'),
            where('userId', '==', user.id),
            where('sessionId', '==', sessionId),
            limit(200)
          )
        : query(
            collection(db, 'postEntries'),
            where('userId', '==', user.id),
            orderBy('createdAt', 'desc'),
            limit(200)
          );
      const [accSnap, postSnap] = await Promise.all([getDocs(accQ), getDocs(postQ)]);
      const accounts = annotateDuplicateAccounts(
        accSnap.docs.map((d) => mapAccountDoc(d.id, d.data() as Record<string, unknown>))
      ).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      const posts = postSnap.docs
        .map((d) => mapPostDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return { accounts, posts, serverTime: await fetchServerTimeIso() };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'createdAccounts / postEntries');
    }
  },

  checkUsername: async (username: string): Promise<UsernameCheckResponse> => {
    const user = await requireCurrentUserDoc();
    const norm = normalizeUsername(username);
    if (!norm) return { exists: false, matches: [] };
    const hashId = await hashUsernameKey(norm);
    const path = `usernameIndex/${hashId}`;
    try {
      const snap = await getDoc(doc(db, 'usernameIndex', hashId));
      if (!snap.exists()) return { exists: false, matches: [] };
      const d = snap.data() as Record<string, unknown>;
      const isMine = d.firstOwnerUid === user.id;
      return {
        exists: true,
        matches: [
          {
            username: String(d.username ?? username),
            platform: String(d.platform ?? ''),
            userName:
              user.role === 'admin'
                ? 'Enregistré dans l’équipe'
                : isMine
                ? 'Vous'
                : 'un autre membre de l’équipe',
            shiftDate: String(d.shiftDate ?? ''),
          },
        ],
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
  },

  createAccount: async (
    payload: CreateAccountPayload
  ): Promise<{ entry: CreatedAccount; duplicateWarning: string | null; serverTime: string }> => {
    const user = await requireCurrentUserDoc();
    const rawUsername = payload.username.trim();
    if (!rawUsername) throw new ApiError('Le username du compte est obligatoire.', 400);
    const platform = (payload.platform || '').trim().slice(0, 80);
    const norm = normalizeUsername(rawUsername);

    const openSnap = await getDocs(
      query(
        collection(db, 'sessions'),
        where('userId', '==', user.id),
        where('status', 'in', ['working', 'on_pause', 'on_lunch']),
        limit(1)
      )
    );
    if (openSnap.empty) {
      throw new ApiError('Démarrez votre shift avant d’enregistrer un compte créé.', 409);
    }
    const activeSessionDoc = openSnap.docs[0];
    const shiftDate = String(activeSessionDoc.data().shiftDate ?? getTanaDateKey(Date.now()));
    const accId = makeId('acc');
    const hashId = await hashUsernameKey(norm);

    const path = `createdAccounts/${accId}`;
    try {
      let duplicateWarning: string | null = null;
      let duplicateCount = 1;

      await runTransaction(db, async (tx) => {
        const idxRef = doc(db, 'usernameIndex', hashId);
        const idxSnap = await tx.get(idxRef);

        if (idxSnap.exists()) {
          const prev = idxSnap.data() as Record<string, unknown>;
          duplicateCount = Number(prev.count ?? 1) + 1;
          duplicateWarning = `Ce username existe déjà (enregistré le ${String(prev.shiftDate ?? '')}${
            prev.firstOwnerUid === user.id ? ' par vous' : ' par un autre membre de l’équipe'
          }).`;
          tx.update(idxRef, {
            count: duplicateCount,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(idxRef, {
            username: rawUsername.slice(0, 120),
            normalizedUsername: norm.slice(0, 120),
            platform,
            shiftDate,
            firstOwnerUid: user.id,
            count: 1,
            updatedAt: serverTimestamp(),
          });
        }

        tx.set(doc(db, 'createdAccounts', accId), {
          id: accId,
          sessionId: activeSessionDoc.id,
          shiftDate,
          userId: user.id,
          userName: user.name.slice(0, 120),
          username: rawUsername.slice(0, 120),
          normalizedUsername: norm.slice(0, 120),
          platform,
          createdAt: serverTimestamp(),
        });
      });

      const created = await getDoc(doc(db, 'createdAccounts', accId));
      const entry = mapAccountDoc(created.id, created.data() as Record<string, unknown>);
      return {
        entry: { ...entry, isDuplicate: duplicateCount > 1, duplicateCount },
        duplicateWarning,
        serverTime: await fetchServerTimeIso(),
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  },

  createPost: async (payload: CreatePostPayload): Promise<{ entry: PostEntry; serverTime: string }> => {
    const user = await requireCurrentUserDoc();
    const count = Math.round(Number(payload.count));
    if (!Number.isFinite(count) || count < 1 || count > 1000) {
      throw new ApiError('Le nombre de posts doit être compris entre 1 et 1000.', 400);
    }
    const accountUsername = payload.accountUsername.trim().slice(0, 120);
    if (!accountUsername) throw new ApiError('Indiquez le compte concerné.', 400);
    const link = (payload.link || '').trim().slice(0, 500);
    if (!isValidOptionalUrl(link)) {
      throw new ApiError('Le lien facultatif doit commencer par http:// ou https://.', 400);
    }
    const platform = (payload.platform || '').trim().slice(0, 80);

    const openSnap = await getDocs(
      query(
        collection(db, 'sessions'),
        where('userId', '==', user.id),
        where('status', 'in', ['working', 'on_pause', 'on_lunch']),
        limit(1)
      )
    );
    if (openSnap.empty) {
      throw new ApiError('Démarrez votre shift avant d’enregistrer des posts.', 409);
    }
    const activeSessionDoc = openSnap.docs[0];
    const shiftDate = String(activeSessionDoc.data().shiftDate ?? getTanaDateKey(Date.now()));
    const postId = makeId('pst');
    const path = `postEntries/${postId}`;

    try {
      await setDoc(doc(db, 'postEntries', postId), {
        id: postId,
        sessionId: activeSessionDoc.id,
        shiftDate,
        userId: user.id,
        userName: user.name.slice(0, 120),
        count,
        accountUsername,
        platform,
        link,
        createdAt: serverTimestamp(),
      });
      const created = await getDoc(doc(db, 'postEntries', postId));
      return {
        entry: mapPostDoc(created.id, created.data() as Record<string, unknown>),
        serverTime: await fetchServerTimeIso(),
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  },

  getAdminProduction: async (): Promise<AdminProductionResponse> => {
    try {
      const [accSnap, postSnap, sesSnap] = await Promise.all([
        getDocs(query(collection(db, 'createdAccounts'), orderBy('createdAt', 'desc'), limit(400))),
        getDocs(query(collection(db, 'postEntries'), orderBy('createdAt', 'desc'), limit(400))),
        getDocs(query(collection(db, 'sessions'), orderBy('startAt', 'desc'), limit(150))),
      ]);
      const accounts = annotateDuplicateAccounts(
        accSnap.docs.map((d) => mapAccountDoc(d.id, d.data() as Record<string, unknown>))
      );
      const posts = postSnap.docs.map((d) => mapPostDoc(d.id, d.data() as Record<string, unknown>));
      const feedbackSessions = sesSnap.docs
        .map((d) => mapSessionBase(d.id, d.data() as Record<string, unknown>))
        .filter((s) => Boolean(s.feedback));
      const duplicateAccountCount = accounts.filter((a) => a.isDuplicate).length;
      return {
        accounts,
        posts,
        duplicateAccountCount,
        feedbackSessions,
        serverTime: await fetchServerTimeIso(),
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'createdAccounts / postEntries');
    }
  },

  getAdminSessionProduction: async (sessionId: string): Promise<MyProductionResponse> => {
    try {
      const [accSnap, postSnap] = await Promise.all([
        getDocs(
          query(collection(db, 'createdAccounts'), where('sessionId', '==', sessionId), limit(200))
        ),
        getDocs(
          query(collection(db, 'postEntries'), where('sessionId', '==', sessionId), limit(200))
        ),
      ]);
      const accounts = annotateDuplicateAccounts(
        accSnap.docs.map((d) => mapAccountDoc(d.id, d.data() as Record<string, unknown>))
      ).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      const posts = postSnap.docs
        .map((d) => mapPostDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return { accounts, posts, serverTime: await fetchServerTimeIso() };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'createdAccounts / postEntries');
    }
  },

  // ---------- Step 4: Live Management Dashboard ----------
  getAdminDashboard: async (date?: string): Promise<AdminDashboardResponse> => {
    const serverTime = await fetchServerTimeIso();
    const nowMs = Date.parse(serverTime);
    const todayDate = getTanaDateKey(nowMs);
    const targetDate = date || todayDate;

    try {
      const [usersSnap, sessionsSnap, accSnap, postSnap] = await Promise.all([
        getDocs(query(collection(db, 'users'), limit(100))),
        getDocs(
          query(collection(db, 'sessions'), where('shiftDate', '==', targetDate), limit(100))
        ),
        getDocs(
          query(collection(db, 'createdAccounts'), orderBy('createdAt', 'desc'), limit(500))
        ),
        getDocs(
          query(collection(db, 'postEntries'), where('shiftDate', '==', targetDate), limit(500))
        ),
      ]);

      const vas = usersSnap.docs
        .map((d) => mapUserDoc(d.id, d.data() as Record<string, unknown>))
        .filter((u) => u.role === 'va' && u.active);

      const sessions = await hydrateSessions(
        sessionsSnap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> })),
        null,
        false
      );
      const allAccounts = annotateDuplicateAccounts(
        accSnap.docs.map((d) => mapAccountDoc(d.id, d.data() as Record<string, unknown>))
      );
      const dayAccounts = allAccounts.filter((a) => a.shiftDate === targetDate);
      const dayPosts = postSnap.docs.map((d) =>
        mapPostDoc(d.id, d.data() as Record<string, unknown>)
      );

      const rows: DashboardVaRow[] = vas
        .map((user) => {
          const userSessions = sessions.filter((s) => s.userId === user.id);
          const session = userSessions.find((s) => s.status !== 'ended') ?? userSessions[0] ?? null;
          const liveStatus: LiveVaStatus = session ? session.status : 'offline';
          const uAccounts = dayAccounts.filter((a) => a.userId === user.id);
          const uPosts = dayPosts.filter((p) => p.userId === user.id);
          const postsTotal = uPosts.reduce((sum, p) => sum + p.count, 0);
          const duplicateCount = uAccounts.filter((a) => a.isDuplicate).length;
          const hourly = buildHourlyBuckets(targetDate, user, session, uAccounts, uPosts, nowMs);

          return {
            user,
            liveStatus,
            session,
            accountsTotal: uAccounts.length,
            postsTotal,
            duplicateCount,
            hourly,
          };
        })
        .sort((a, b) => {
          const rankDiff = LIVE_STATUS_RANK[a.liveStatus] - LIVE_STATUS_RANK[b.liveStatus];
          if (rankDiff !== 0) return rankDiff;
          return a.user.name.localeCompare(b.user.name, 'fr');
        });

      return { date: targetDate, todayDate, rows, serverTime };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'adminDashboard');
    }
  },

  // ---------- Step 5: Historique, Export & Suppression Admin ----------
  getMyHistory: async (params?: { from?: string; to?: string }): Promise<HistoryResponse> => {
    const user = await requireCurrentUserDoc();
    try {
      const [sesSnap, accSnap, postSnap] = await Promise.all([
        getDocs(
          query(
            collection(db, 'sessions'),
            where('userId', '==', user.id),
            orderBy('startAt', 'desc'),
            limit(300)
          )
        ),
        getDocs(
          query(
            collection(db, 'createdAccounts'),
            where('userId', '==', user.id),
            limit(500)
          )
        ),
        getDocs(
          query(collection(db, 'postEntries'), where('userId', '==', user.id), limit(500))
        ),
      ]);
      const sessions = await hydrateSessions(
        sesSnap.docs
          .filter((d) => {
            const sd = String(d.data().shiftDate ?? '');
            if (params?.from && sd < params.from) return false;
            if (params?.to && sd > params.to) return false;
            return true;
          })
          .map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> })),
        user.id,
        true
      );
      const accounts = annotateDuplicateAccounts(
        accSnap.docs.map((d) => mapAccountDoc(d.id, d.data() as Record<string, unknown>))
      );
      const posts = postSnap.docs.map((d) => mapPostDoc(d.id, d.data() as Record<string, unknown>));

      const items: SessionHistoryItem[] = sessions.map((session) => {
        const sAcc = accounts.filter((a) => a.sessionId === session.id);
        const sPosts = posts.filter((p) => p.sessionId === session.id);
        return {
          session,
          accountsCount: sAcc.length,
          duplicateAccountsCount: sAcc.filter((a) => a.isDuplicate).length,
          postsCount: sPosts.reduce((sum, p) => sum + p.count, 0),
          accounts: sAcc,
          posts: sPosts,
        };
      });

      return { items, serverTime: await fetchServerTimeIso() };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'history');
    }
  },

  getAdminHistory: async (params?: {
    userId?: string;
    from?: string;
    to?: string;
  }): Promise<HistoryResponse> => {
    try {
      const sesQuery = params?.userId
        ? query(
            collection(db, 'sessions'),
            where('userId', '==', params.userId),
            orderBy('startAt', 'desc'),
            limit(400)
          )
        : query(collection(db, 'sessions'), orderBy('startAt', 'desc'), limit(400));

      const [sesSnap, accSnap, postSnap] = await Promise.all([
        getDocs(sesQuery),
        getDocs(query(collection(db, 'createdAccounts'), limit(1000))),
        getDocs(query(collection(db, 'postEntries'), limit(1000))),
      ]);

      const sessions = await hydrateSessions(
        sesSnap.docs
          .filter((d) => {
            const sd = String(d.data().shiftDate ?? '');
            if (params?.from && sd < params.from) return false;
            if (params?.to && sd > params.to) return false;
            return true;
          })
          .map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> })),
        null,
        true
      );
      const accounts = annotateDuplicateAccounts(
        accSnap.docs.map((d) => mapAccountDoc(d.id, d.data() as Record<string, unknown>))
      );
      const posts = postSnap.docs.map((d) => mapPostDoc(d.id, d.data() as Record<string, unknown>));

      const items: SessionHistoryItem[] = sessions.map((session) => {
        const sAcc = accounts.filter((a) => a.sessionId === session.id);
        const sPosts = posts.filter((p) => p.sessionId === session.id);
        return {
          session,
          accountsCount: sAcc.length,
          duplicateAccountsCount: sAcc.filter((a) => a.isDuplicate).length,
          postsCount: sPosts.reduce((sum, p) => sum + p.count, 0),
          accounts: sAcc,
          posts: sPosts,
        };
      });

      return { items, serverTime: await fetchServerTimeIso() };
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'adminHistory');
    }
  },

  deleteHistorySession: async (
    id: string,
    payload: { confirm: true; reason: string }
  ): Promise<DeleteHistoryResponse> => {
    const admin = await requireCurrentUserDoc();
    if (admin.role !== 'admin') throw new ApiError('Accès réservé à l’administrateur.', 403);
    if (!payload.confirm || payload.reason.trim().length < 3) {
      throw new ApiError('Confirmation et motif (minimum 3 caractères) requis.', 400);
    }

    const path = `sessions/${id}`;
    try {
      const sesSnap = await getDoc(doc(db, 'sessions', id));
      if (!sesSnap.exists()) throw new ApiError('Session introuvable.', 404);
      const sesData = sesSnap.data() as Record<string, unknown>;
      if (sesData.status !== 'ended') {
        throw new ApiError('Impossible de supprimer une session encore ouverte.', 409);
      }

      const [breaksSnap, corrSnap, accSnap, postSnap] = await Promise.all([
        getDocs(collection(db, 'sessions', id, 'breaks')),
        getDocs(collection(db, 'sessions', id, 'corrections')),
        getDocs(query(collection(db, 'createdAccounts'), where('sessionId', '==', id))),
        getDocs(query(collection(db, 'postEntries'), where('sessionId', '==', id))),
      ]);

      await Promise.all([
        ...breaksSnap.docs.map((d) => deleteDoc(d.ref)),
        ...corrSnap.docs.map((d) => deleteDoc(d.ref)),
        ...accSnap.docs.map((d) => deleteDoc(d.ref)),
        ...postSnap.docs.map((d) => deleteDoc(d.ref)),
      ]);
      await deleteDoc(doc(db, 'sessions', id));

      await writeAuditLog({
        actor: admin,
        action: `Suppression session (${accSnap.size} cpt, ${postSnap.size} posts)`,
        targetType: 'session',
        targetId: id,
        targetLabel: `${String(sesData.userName)} · ${String(sesData.shiftDate)}`,
        reason: payload.reason.trim(),
      });

      return {
        deletedSessions: 1,
        deletedAccounts: accSnap.size,
        deletedPosts: postSnap.size,
      };
    } catch (err) {
      if (err instanceof ApiError) throw err;
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  },

  deleteHistoryBulk: async (payload: {
    userId?: string;
    from?: string;
    to?: string;
    confirm: true;
    reason: string;
  }): Promise<DeleteHistoryResponse> => {
    const admin = await requireCurrentUserDoc();
    if (admin.role !== 'admin') throw new ApiError('Accès réservé à l’administrateur.', 403);
    if (!payload.confirm || payload.reason.trim().length < 3) {
      throw new ApiError('Confirmation et motif (minimum 3 caractères) requis.', 400);
    }

    try {
      const sesQuery = payload.userId
        ? query(collection(db, 'sessions'), where('userId', '==', payload.userId))
        : query(collection(db, 'sessions'));
      const snap = await getDocs(sesQuery);
      const targets = snap.docs.filter((d) => {
        const data = d.data() as Record<string, unknown>;
        if (data.status !== 'ended') return false;
        const sd = String(data.shiftDate ?? '');
        if (payload.from && sd < payload.from) return false;
        if (payload.to && sd > payload.to) return false;
        return true;
      });

      let deletedAccounts = 0;
      let deletedPosts = 0;

      for (const sDoc of targets) {
        const [breaksSnap, corrSnap, accSnap, postSnap] = await Promise.all([
          getDocs(collection(db, 'sessions', sDoc.id, 'breaks')),
          getDocs(collection(db, 'sessions', sDoc.id, 'corrections')),
          getDocs(query(collection(db, 'createdAccounts'), where('sessionId', '==', sDoc.id))),
          getDocs(query(collection(db, 'postEntries'), where('sessionId', '==', sDoc.id))),
        ]);
        await Promise.all([
          ...breaksSnap.docs.map((d) => deleteDoc(d.ref)),
          ...corrSnap.docs.map((d) => deleteDoc(d.ref)),
          ...accSnap.docs.map((d) => deleteDoc(d.ref)),
          ...postSnap.docs.map((d) => deleteDoc(d.ref)),
        ]);
        await deleteDoc(sDoc.ref);
        deletedAccounts += accSnap.size;
        deletedPosts += postSnap.size;
      }

      await writeAuditLog({
        actor: admin,
        action: `Suppression groupée (${targets.length} sessions, ${deletedAccounts} cpt, ${deletedPosts} posts)`,
        targetType: 'session',
        targetId: 'bulk',
        targetLabel: `${payload.from || 'début'} → ${payload.to || 'fin'}`,
        reason: payload.reason.trim(),
      });

      return {
        deletedSessions: targets.length,
        deletedAccounts,
        deletedPosts,
      };
    } catch (err) {
      if (err instanceof ApiError) throw err;
      handleFirestoreError(err, OperationType.DELETE, 'sessions');
    }
  },
};
