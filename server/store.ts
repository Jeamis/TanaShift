import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuditLogEntry,
  BreakType,
  CreatedAccount,
  PostEntry,
  SafeUser,
  SessionCorrection,
  ShiftFeedback,
  ShiftSession,
  ShiftType,
  UserRole,
} from '../shared/types.ts';
import { getTanaDateKey } from '../shared/shiftMath.ts';

export interface StoredUser extends SafeUser {
  passwordHash: string;
}

export interface StoredSession {
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
}

export interface DatabaseState {
  version: number;
  users: StoredUser[];
  sessions: StoredSession[];
  auditLogs: AuditLogEntry[];
  shiftSessions: ShiftSession[];
  createdAccounts: CreatedAccount[];
  postEntries: PostEntry[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_AUDIT_LOGS = 2000;

function createEmptyState(): DatabaseState {
  return {
    version: 3,
    users: [],
    sessions: [],
    auditLogs: [],
    shiftSessions: [],
    createdAccounts: [],
    postEntries: [],
  };
}

let state: DatabaseState | null = null;

function ensureLoaded(): DatabaseState {
  if (state) return state;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (fs.existsSync(DATA_FILE)) {
    try {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DatabaseState>;
      state = {
        version: 3,
        users: Array.isArray(parsed.users) ? parsed.users : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
        shiftSessions: Array.isArray(parsed.shiftSessions) ? parsed.shiftSessions : [],
        createdAccounts: Array.isArray(parsed.createdAccounts) ? parsed.createdAccounts : [],
        postEntries: Array.isArray(parsed.postEntries) ? parsed.postEntries : [],
      };
    } catch {
      state = createEmptyState();
    }
  } else {
    state = createEmptyState();
    persist();
  }
  pruneExpiredSessions();
  return state;
}

function persist(): void {
  if (!state) return;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = `${DATA_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, DATA_FILE);
}

function pruneExpiredSessions(): void {
  if (!state) return;
  const now = Date.now();
  const before = state.sessions.length;
  state.sessions = state.sessions.filter((s) => Date.parse(s.expiresAt) > now);
  if (state.sessions.length !== before) {
    persist();
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function toSafeUser(user: StoredUser): SafeUser {
  const { passwordHash: _ignored, ...safe } = user;
  return safe;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function hasAdminUser(): boolean {
  return ensureLoaded().users.some((u) => u.role === 'admin');
}

export function listUsers(): SafeUser[] {
  return ensureLoaded()
    .users.map(toSafeUser)
    .sort((a, b) => {
      if (a.role !== b.role) return a.role === 'admin' ? -1 : 1;
      return a.name.localeCompare(b.name, 'fr');
    });
}

export function listAuditLogs(limit = 100): AuditLogEntry[] {
  return ensureLoaded().auditLogs.slice(0, limit);
}

export function findUserByEmail(email: string): StoredUser | undefined {
  const normalized = email.trim().toLowerCase();
  return ensureLoaded().users.find((u) => u.email.toLowerCase() === normalized);
}

export function findUserById(id: string): StoredUser | undefined {
  return ensureLoaded().users.find((u) => u.id === id);
}

export function addAuditLog(entry: Omit<AuditLogEntry, 'id' | 'createdAt'>): AuditLogEntry {
  const db = ensureLoaded();
  const fullEntry: AuditLogEntry = {
    ...entry,
    id: crypto.randomUUID(),
    createdAt: nowIso(),
  };
  db.auditLogs.unshift(fullEntry);
  if (db.auditLogs.length > MAX_AUDIT_LOGS) {
    db.auditLogs = db.auditLogs.slice(0, MAX_AUDIT_LOGS);
  }
  persist();
  return fullEntry;
}

export interface CreateUserInput {
  name: string;
  email: string;
  password: string;
  role: UserRole;
  shiftType: ShiftType;
  plannedStart: string;
  plannedDurationMinutes: number;
  allowedPauseMinutes: number;
  allowedLunchMinutes: number;
  hourlyTargetAccounts: number;
  hourlyTargetPosts: number;
}

export function createUser(input: CreateUserInput): StoredUser {
  const db = ensureLoaded();
  const email = input.email.trim().toLowerCase();
  if (db.users.some((u) => u.email.toLowerCase() === email)) {
    throw new Error('EMAIL_ALREADY_EXISTS');
  }
  const timestamp = nowIso();
  const user: StoredUser = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    email,
    passwordHash: hashPassword(input.password),
    role: input.role,
    active: true,
    shiftType: input.shiftType,
    plannedStart: input.plannedStart,
    plannedDurationMinutes: input.plannedDurationMinutes,
    allowedPauseMinutes: input.allowedPauseMinutes,
    allowedLunchMinutes: input.allowedLunchMinutes,
    hourlyTargetAccounts: input.hourlyTargetAccounts,
    hourlyTargetPosts: input.hourlyTargetPosts,
    createdAt: timestamp,
    updatedAt: timestamp,
    lastLoginAt: null,
  };
  db.users.push(user);
  persist();
  return user;
}

export function updateUser(
  userId: string,
  updates: Partial<{
    name: string;
    shiftType: ShiftType;
    plannedStart: string;
    plannedDurationMinutes: number;
    allowedPauseMinutes: number;
    allowedLunchMinutes: number;
    hourlyTargetAccounts: number;
    hourlyTargetPosts: number;
    active: boolean;
    passwordHash: string;
    lastLoginAt: string;
  }>
): StoredUser | null {
  const db = ensureLoaded();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return null;

  if (typeof updates.name === 'string') user.name = updates.name.trim();
  if (updates.shiftType) user.shiftType = updates.shiftType;
  if (typeof updates.plannedStart === 'string') user.plannedStart = updates.plannedStart;
  if (typeof updates.plannedDurationMinutes === 'number') {
    user.plannedDurationMinutes = updates.plannedDurationMinutes;
  }
  if (typeof updates.allowedPauseMinutes === 'number') {
    user.allowedPauseMinutes = updates.allowedPauseMinutes;
  }
  if (typeof updates.allowedLunchMinutes === 'number') {
    user.allowedLunchMinutes = updates.allowedLunchMinutes;
  }
  if (typeof updates.hourlyTargetAccounts === 'number') {
    user.hourlyTargetAccounts = updates.hourlyTargetAccounts;
  }
  if (typeof updates.hourlyTargetPosts === 'number') {
    user.hourlyTargetPosts = updates.hourlyTargetPosts;
  }
  if (typeof updates.active === 'boolean') {
    user.active = updates.active;
    if (!updates.active) {
      db.sessions = db.sessions.filter((s) => s.userId !== userId);
    }
  }
  if (typeof updates.passwordHash === 'string') {
    user.passwordHash = updates.passwordHash;
    db.sessions = db.sessions.filter((s) => s.userId !== userId);
  }
  if (typeof updates.lastLoginAt === 'string') {
    user.lastLoginAt = updates.lastLoginAt;
  }

  user.updatedAt = nowIso();
  persist();
  return user;
}

export function createSession(userId: string): string {
  const db = ensureLoaded();
  pruneExpiredSessions();
  const token = crypto.randomBytes(32).toString('hex');
  const created = Date.now();
  db.sessions.push({
    tokenHash: hashSessionToken(token),
    userId,
    createdAt: new Date(created).toISOString(),
    expiresAt: new Date(created + SESSION_TTL_MS).toISOString(),
  });
  persist();
  return token;
}

export function getUserBySessionToken(token: string | undefined): StoredUser | null {
  if (!token) return null;
  const db = ensureLoaded();
  const tokenHash = hashSessionToken(token);
  const session = db.sessions.find((s) => s.tokenHash === tokenHash);
  if (!session) return null;
  if (Date.parse(session.expiresAt) <= Date.now()) {
    db.sessions = db.sessions.filter((s) => s.tokenHash !== tokenHash);
    persist();
    return null;
  }
  const user = db.users.find((u) => u.id === session.userId);
  if (!user) return null;
  return user;
}

export function deleteSessionByToken(token: string | undefined): void {
  if (!token) return;
  const db = ensureLoaded();
  const tokenHash = hashSessionToken(token);
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((s) => s.tokenHash !== tokenHash);
  if (db.sessions.length !== before) {
    persist();
  }
}

export function revokeAllSessionsForUser(userId: string): void {
  const db = ensureLoaded();
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((s) => s.userId !== userId);
  if (db.sessions.length !== before) {
    persist();
  }
}

export const SESSION_COOKIE_MAX_AGE_SECONDS = Math.floor(SESSION_TTL_MS / 1000);

// ---------- Step 2: Shift Sessions (Pointage, Pauses, Shifts de nuit) ----------

export function getActiveShiftSession(userId: string): ShiftSession | null {
  const db = ensureLoaded();
  return db.shiftSessions.find((s) => s.userId === userId && s.status !== 'ended') ?? null;
}

export function getShiftSessionById(id: string): ShiftSession | null {
  return ensureLoaded().shiftSessions.find((s) => s.id === id) ?? null;
}

export function listShiftSessionsForUser(userId: string, limit = 30): ShiftSession[] {
  return ensureLoaded()
    .shiftSessions.filter((s) => s.userId === userId)
    .sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt))
    .slice(0, limit);
}

export function listAllShiftSessions(options?: { userId?: string; limit?: number }): ShiftSession[] {
  let list = ensureLoaded().shiftSessions;
  if (options?.userId) {
    list = list.filter((s) => s.userId === options.userId);
  }
  return [...list]
    .sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt))
    .slice(0, options?.limit ?? 300);
}

export function startShiftSessionForUser(user: StoredUser): ShiftSession {
  const db = ensureLoaded();
  if (db.shiftSessions.some((s) => s.userId === user.id && s.status !== 'ended')) {
    throw new Error('SESSION_ALREADY_OPEN');
  }
  const timestamp = nowIso();
  const session: ShiftSession = {
    id: crypto.randomUUID(),
    userId: user.id,
    userName: user.name,
    shiftDate: getTanaDateKey(timestamp),
    shiftType: user.shiftType,
    plannedStart: user.plannedStart,
    plannedDurationMinutes: user.plannedDurationMinutes,
    allowedPauseMinutes: user.allowedPauseMinutes,
    allowedLunchMinutes: user.allowedLunchMinutes,
    status: 'working',
    startAt: timestamp,
    endAt: null,
    breaks: [],
    corrections: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  db.shiftSessions.unshift(session);
  persist();
  return session;
}

export function startBreakForUser(userId: string, type: BreakType): ShiftSession {
  const db = ensureLoaded();
  const session = db.shiftSessions.find((s) => s.userId === userId && s.status !== 'ended');
  if (!session) throw new Error('NO_OPEN_SESSION');
  if (session.status !== 'working') throw new Error('INVALID_STATE');

  const timestamp = nowIso();
  session.breaks.push({
    id: crypto.randomUUID(),
    type,
    startAt: timestamp,
    endAt: null,
    allowedMinutes: type === 'pause' ? session.allowedPauseMinutes : session.allowedLunchMinutes,
  });
  session.status = type === 'pause' ? 'on_pause' : 'on_lunch';
  session.updatedAt = timestamp;
  persist();
  return session;
}

export function resumeShiftForUser(userId: string): ShiftSession {
  const db = ensureLoaded();
  const session = db.shiftSessions.find((s) => s.userId === userId && s.status !== 'ended');
  if (!session) throw new Error('NO_OPEN_SESSION');
  if (session.status !== 'on_pause' && session.status !== 'on_lunch') {
    throw new Error('INVALID_STATE');
  }

  const timestamp = nowIso();
  const activeBreak = session.breaks.find((b) => b.endAt === null);
  if (activeBreak) {
    activeBreak.endAt = timestamp;
  }
  session.status = 'working';
  session.updatedAt = timestamp;
  persist();
  return session;
}

export function endShiftForUser(
  userId: string,
  feedback?: Omit<ShiftFeedback, 'submittedAt'>
): ShiftSession {
  const db = ensureLoaded();
  const session = db.shiftSessions.find((s) => s.userId === userId && s.status !== 'ended');
  if (!session) throw new Error('NO_OPEN_SESSION');

  const timestamp = nowIso();
  // Close any active break cleanly at the exact same server timestamp.
  for (const b of session.breaks) {
    if (b.endAt === null) b.endAt = timestamp;
  }
  session.status = 'ended';
  session.endAt = timestamp;
  if (feedback) {
    session.feedback = {
      summary: feedback.summary,
      difficulties: feedback.difficulties,
      comment: feedback.comment,
      submittedAt: timestamp,
    };
  }
  session.updatedAt = timestamp;
  persist();
  return session;
}

export function applyAdminCorrection(
  sessionId: string,
  admin: StoredUser,
  reason: string,
  updates: {
    startAt?: string;
    endAt?: string | null;
    closeSession?: boolean;
    breaks?: Array<{ id: string; startAt: string; endAt: string | null }>;
  }
): { session: ShiftSession; changes: string } | null {
  const db = ensureLoaded();
  const session = db.shiftSessions.find((s) => s.id === sessionId);
  if (!session) return null;

  const changeParts: string[] = [];
  const timestamp = nowIso();

  if (updates.startAt && updates.startAt !== session.startAt) {
    session.startAt = updates.startAt;
    session.shiftDate = getTanaDateKey(updates.startAt);
    changeParts.push('heure de début ajustée');
  }

  if (updates.breaks && updates.breaks.length > 0) {
    let breakChanged = false;
    for (const patch of updates.breaks) {
      const target = session.breaks.find((b) => b.id === patch.id);
      if (!target) continue;
      if (patch.startAt !== target.startAt || patch.endAt !== target.endAt) {
        target.startAt = patch.startAt;
        target.endAt = patch.endAt;
        breakChanged = true;
      }
    }
    if (breakChanged) changeParts.push('horaires de pause/déjeuner ajustés');
  }

  if (updates.closeSession) {
    const closeAt = updates.endAt ?? timestamp;
    for (const b of session.breaks) {
      if (b.endAt === null) b.endAt = closeAt;
    }
    session.endAt = closeAt;
    session.status = 'ended';
    changeParts.push('session clôturée');
  } else if (updates.endAt !== undefined && updates.endAt !== session.endAt) {
    session.endAt = updates.endAt;
    if (updates.endAt) {
      for (const b of session.breaks) {
        if (b.endAt === null) b.endAt = updates.endAt;
      }
      session.status = 'ended';
      changeParts.push('heure de fin ajustée');
    } else {
      session.status = session.breaks.some((b) => b.endAt === null)
        ? session.breaks.find((b) => b.endAt === null)!.type === 'pause'
          ? 'on_pause'
          : 'on_lunch'
        : 'working';
      changeParts.push('session rouverte');
    }
  }

  const changesSummary =
    changeParts.length > 0 ? changeParts.join(', ') : 'vérification enregistrée';

  const correction: SessionCorrection = {
    id: crypto.randomUUID(),
    adminId: admin.id,
    adminName: admin.name,
    reason,
    changes: changesSummary,
    correctedAt: timestamp,
  };
  session.corrections.unshift(correction);
  session.updatedAt = timestamp;
  persist();
  return { session, changes: changesSummary };
}

// ---------- Step 3: Production (comptes créés, posts, doublons) ----------

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

export function annotateDuplicateAccounts(allAccounts: CreatedAccount[]): CreatedAccount[] {
  // Build chronological map so the earliest record is clearly identified.
  const chronological = [...allAccounts].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
  );
  const grouped = new Map<string, CreatedAccount[]>();
  for (const acc of chronological) {
    const key = acc.normalizedUsername;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(acc);
  }

  return allAccounts.map((acc) => {
    const group = grouped.get(acc.normalizedUsername) ?? [];
    if (group.length <= 1) {
      return { ...acc, isDuplicate: false, duplicateCount: 1 };
    }
    const first = group[0];
    return {
      ...acc,
      isDuplicate: true,
      duplicateCount: group.length,
      firstCreatedBy: first.id === acc.id ? undefined : first.userName,
      firstCreatedAt: first.id === acc.id ? undefined : first.createdAt,
    };
  });
}

export function findUsernameMatches(rawUsername: string): CreatedAccount[] {
  const key = normalizeUsername(rawUsername);
  if (!key) return [];
  return ensureLoaded()
    .createdAccounts.filter((a) => a.normalizedUsername === key)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export function createAccountEntry(
  user: StoredUser,
  session: ShiftSession,
  input: { username: string; platform: string }
): { entry: CreatedAccount; matches: CreatedAccount[] } {
  const db = ensureLoaded();
  const cleanUsername = input.username.trim();
  const normalized = normalizeUsername(cleanUsername);
  const existingMatches = db.createdAccounts.filter((a) => a.normalizedUsername === normalized);

  const entry: CreatedAccount = {
    id: crypto.randomUUID(),
    sessionId: session.id,
    shiftDate: session.shiftDate,
    userId: user.id,
    userName: user.name,
    username: cleanUsername,
    normalizedUsername: normalized,
    platform: input.platform.trim(),
    createdAt: nowIso(),
  };

  db.createdAccounts.unshift(entry);
  persist();
  return {
    entry: {
      ...entry,
      isDuplicate: existingMatches.length > 0,
      duplicateCount: existingMatches.length + 1,
      firstCreatedBy: existingMatches[0]?.userName,
      firstCreatedAt: existingMatches[0]?.createdAt,
    },
    matches: existingMatches,
  };
}

export function createPostEntry(
  user: StoredUser,
  session: ShiftSession,
  input: { count: number; accountUsername: string; platform: string; link: string }
): PostEntry {
  const db = ensureLoaded();
  const entry: PostEntry = {
    id: crypto.randomUUID(),
    sessionId: session.id,
    shiftDate: session.shiftDate,
    userId: user.id,
    userName: user.name,
    count: input.count,
    accountUsername: input.accountUsername.trim(),
    platform: input.platform.trim(),
    link: input.link.trim(),
    createdAt: nowIso(),
  };
  db.postEntries.unshift(entry);
  persist();
  return entry;
}

export function listProductionForUser(userId: string, sessionId?: string): {
  accounts: CreatedAccount[];
  posts: PostEntry[];
} {
  const db = ensureLoaded();
  const annotatedAll = annotateDuplicateAccounts(db.createdAccounts);
  const accounts = annotatedAll
    .filter((a) => a.userId === userId && (!sessionId || a.sessionId === sessionId))
    .slice(0, 300);
  const posts = db.postEntries
    .filter((p) => p.userId === userId && (!sessionId || p.sessionId === sessionId))
    .slice(0, 300);
  return { accounts, posts };
}

export function listAllProduction(): {
  accounts: CreatedAccount[];
  posts: PostEntry[];
  duplicateAccountCount: number;
  feedbackSessions: ShiftSession[];
} {
  const db = ensureLoaded();
  const accounts = annotateDuplicateAccounts(db.createdAccounts).slice(0, 1000);
  const duplicateAccountCount = accounts.filter((a) => a.isDuplicate).length;
  const posts = db.postEntries.slice(0, 1000);
  const feedbackSessions = [...db.shiftSessions]
    .filter((s) => Boolean(s.feedback))
    .sort((a, b) => Date.parse(b.feedback!.submittedAt) - Date.parse(a.feedback!.submittedAt))
    .slice(0, 200);
  return { accounts, posts, duplicateAccountCount, feedbackSessions };
}

export function listProductionBySession(sessionId: string): {
  accounts: CreatedAccount[];
  posts: PostEntry[];
} {
  const db = ensureLoaded();
  const annotatedAll = annotateDuplicateAccounts(db.createdAccounts);
  return {
    accounts: annotatedAll.filter((a) => a.sessionId === sessionId),
    posts: db.postEntries.filter((p) => p.sessionId === sessionId),
  };
}

// ---------- Step 5: Historique (bilan automatique) & suppression admin ----------

export function listHistoryItems(options: {
  userId?: string;
  from?: string;
  to?: string;
}): Array<{
  session: ShiftSession;
  accountsCount: number;
  duplicateAccountsCount: number;
  postsCount: number;
  accounts: CreatedAccount[];
  posts: PostEntry[];
}> {
  const db = ensureLoaded();
  const annotatedAll = annotateDuplicateAccounts(db.createdAccounts);

  const accountsBySession = new Map<string, CreatedAccount[]>();
  for (const a of annotatedAll) {
    if (!accountsBySession.has(a.sessionId)) accountsBySession.set(a.sessionId, []);
    accountsBySession.get(a.sessionId)!.push(a);
  }

  const postsBySession = new Map<string, PostEntry[]>();
  for (const p of db.postEntries) {
    if (!postsBySession.has(p.sessionId)) postsBySession.set(p.sessionId, []);
    postsBySession.get(p.sessionId)!.push(p);
  }

  return db.shiftSessions
    .filter((s) => {
      if (options.userId && s.userId !== options.userId) return false;
      if (options.from && s.shiftDate < options.from) return false;
      if (options.to && s.shiftDate > options.to) return false;
      return true;
    })
    .sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt))
    .map((session) => {
      const accounts = accountsBySession.get(session.id) ?? [];
      const posts = postsBySession.get(session.id) ?? [];
      return {
        session,
        accountsCount: accounts.length,
        duplicateAccountsCount: accounts.filter((a) => a.isDuplicate).length,
        postsCount: posts.reduce((sum, p) => sum + p.count, 0),
        accounts,
        posts,
      };
    });
}

export function deleteSessionWithData(sessionId: string): {
  deletedSessions: number;
  deletedAccounts: number;
  deletedPosts: number;
  targetSession: ShiftSession | null;
} {
  const db = ensureLoaded();
  const target = db.shiftSessions.find((s) => s.id === sessionId) ?? null;
  if (!target) {
    return { deletedSessions: 0, deletedAccounts: 0, deletedPosts: 0, targetSession: null };
  }
  const beforeAcc = db.createdAccounts.length;
  const beforePosts = db.postEntries.length;
  db.shiftSessions = db.shiftSessions.filter((s) => s.id !== sessionId);
  db.createdAccounts = db.createdAccounts.filter((a) => a.sessionId !== sessionId);
  db.postEntries = db.postEntries.filter((p) => p.sessionId !== sessionId);
  persist();
  return {
    deletedSessions: 1,
    deletedAccounts: beforeAcc - db.createdAccounts.length,
    deletedPosts: beforePosts - db.postEntries.length,
    targetSession: target,
  };
}

export function deleteSessionsBulk(options: {
  userId?: string;
  from?: string;
  to?: string;
}): {
  deletedSessions: number;
  deletedAccounts: number;
  deletedPosts: number;
} {
  const db = ensureLoaded();
  const idsToDelete = new Set<string>();
  for (const s of db.shiftSessions) {
    // Never bulk-delete an open session accidentally
    if (s.status !== 'ended') continue;
    if (options.userId && s.userId !== options.userId) continue;
    if (options.from && s.shiftDate < options.from) continue;
    if (options.to && s.shiftDate > options.to) continue;
    idsToDelete.add(s.id);
  }
  if (idsToDelete.size === 0) {
    return { deletedSessions: 0, deletedAccounts: 0, deletedPosts: 0 };
  }
  const beforeAcc = db.createdAccounts.length;
  const beforePosts = db.postEntries.length;
  db.shiftSessions = db.shiftSessions.filter((s) => !idsToDelete.has(s.id));
  db.createdAccounts = db.createdAccounts.filter((a) => !idsToDelete.has(a.sessionId));
  db.postEntries = db.postEntries.filter((p) => !idsToDelete.has(p.sessionId));
  persist();
  return {
    deletedSessions: idsToDelete.size,
    deletedAccounts: beforeAcc - db.createdAccounts.length,
    deletedPosts: beforePosts - db.postEntries.length,
  };
}

