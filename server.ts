import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  SESSION_COOKIE_MAX_AGE_SECONDS,
  addAuditLog,
  applyAdminCorrection,
  createAccountEntry,
  createPostEntry,
  createSession,
  createUser,
  deleteSessionByToken,
  deleteSessionWithData,
  deleteSessionsBulk,
  endShiftForUser,
  findUserByEmail,
  findUserById,
  findUsernameMatches,
  getActiveShiftSession,
  getShiftSessionById,
  getUserBySessionToken,
  hasAdminUser,
  hashPassword,
  listAllProduction,
  listAllShiftSessions,
  listAuditLogs,
  listHistoryItems,
  listProductionBySession,
  listProductionForUser,
  listShiftSessionsForUser,
  listUsers,
  normalizeUsername,
  nowIso,
  resumeShiftForUser,
  revokeAllSessionsForUser,
  startBreakForUser,
  startShiftSessionForUser,
  toSafeUser,
  updateUser,
  verifyPassword,
  type StoredUser,
} from './server/store.ts';
import { computeSessionMetrics, getTanaDateKey, tanaDateTimeLocalToIso } from './shared/shiftMath.ts';
import type {
  BreakType,
  DashboardVaRow,
  HourlyBucket,
  HourlyBucketStatus,
  LiveVaStatus,
  ShiftType,
} from './shared/types.ts';

const PORT = Number(process.env.PORT || 3000);
const TIMEZONE = 'Indian/Antananarivo' as const;
const SESSION_COOKIE_NAME = 'tanashift_sid';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

interface AuthenticatedRequest extends Request {
  currentUser?: StoredUser;
  sessionToken?: string;
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));

// Lightweight server time endpoint used by the live Antananarivo clock
app.get('/api/time', (_req, res) => {
  res.json({ serverTime: nowIso(), timezone: TIMEZONE });
});

// Real-time Server-Sent Events subscribers (used from Step 1 onward for instant RBAC/status updates)
const sseClients = new Map<string, Set<Response>>();

function broadcastEvent(event: string, data: unknown, roles?: Array<'admin' | 'va'>): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [userId, responses] of sseClients.entries()) {
    const user = findUserById(userId);
    if (!user || !user.active) {
      for (const res of responses) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseClients.delete(userId);
      continue;
    }
    if (roles && !roles.includes(user.role)) continue;
    for (const res of responses) {
      try {
        res.write(payload);
      } catch {
        responses.delete(res);
      }
    }
  }
}

function sendEventToUser(userId: string, event: string, data: unknown): void {
  const responses = sseClients.get(userId);
  if (!responses) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of responses) {
    try {
      res.write(payload);
    } catch {
      responses.delete(res);
    }
  }
}

function sendForceLogoutToUser(userId: string, reason: string): void {
  const responses = sseClients.get(userId);
  if (!responses) return;
  const payload = `event: force_logout\ndata: ${JSON.stringify({ reason })}\n\n`;
  for (const res of responses) {
    try {
      res.write(payload);
      res.end();
    } catch {
      // ignore
    }
  }
  sseClients.delete(userId);
}

function parseCookies(req: Request): Record<string, string> {
  const raw = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function setSessionCookie(res: Response, token: string): void {
  // Partitioned + SameSite=None + Secure ensures persistence inside HTTPS preview iframes and on localhost.
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`
  );
}

function clearSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`
  );
}

// Simple CSRF guard for cookie-authenticated mutating requests
function requireSameOriginOrHeader(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  if (req.headers['x-requested-with'] === 'TanaShift') {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (origin && host) {
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.host === host.split(',')[0].trim()) {
        next();
        return;
      }
    } catch {
      // fall through
    }
  }
  res.status(403).json({ error: 'Requête refusée (origine non autorisée).' });
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE_NAME];
  const user = getUserBySessionToken(token);
  if (!user) {
    res.status(401).json({ error: 'Session expirée ou non authentifiée.' });
    return;
  }
  if (!user.active) {
    revokeAllSessionsForUser(user.id);
    clearSessionCookie(res);
    res.status(403).json({ error: 'Compte désactivé. Contactez votre administrateur.' });
    return;
  }
  req.currentUser = user;
  req.sessionToken = token;
  next();
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.currentUser || req.currentUser.role !== 'admin') {
    res.status(403).json({ error: 'Accès réservé au management (administrateur).' });
    return;
  }
  next();
}

function validateShiftType(value: unknown): value is ShiftType {
  return value === 'jour' || value === 'nuit';
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function validatePassword(pw: unknown): string | null {
  if (typeof pw !== 'string') return 'Mot de passe requis.';
  if (pw.length < 8) return 'Le mot de passe doit contenir au moins 8 caractères.';
  if (pw.length > 128) return 'Le mot de passe ne peut pas dépasser 128 caractères.';
  return null;
}

// ---------- Public Auth & Bootstrap Routes ----------

app.get('/api/auth/bootstrap-status', (_req, res) => {
  res.json({
    needsAdminSetup: !hasAdminUser(),
    serverTime: nowIso(),
    timezone: TIMEZONE,
  });
});

app.post('/api/auth/bootstrap-admin', requireSameOriginOrHeader, (req, res) => {
  if (hasAdminUser()) {
    res.status(403).json({ error: 'Le compte administrateur initial a déjà été créé.' });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = req.body?.password;

  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'Veuillez indiquer un nom complet (2 à 80 caractères).' });
    return;
  }
  if (!EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: 'Adresse email invalide.' });
    return;
  }
  const pwErr = validatePassword(password);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }

  try {
    const admin = createUser({
      name,
      email,
      password,
      role: 'admin',
      shiftType: 'jour',
      plannedStart: '08:00',
      plannedDurationMinutes: 480,
      allowedPauseMinutes: 30,
      allowedLunchMinutes: 60,
      hourlyTargetAccounts: 0,
      hourlyTargetPosts: 0,
    });
    updateUser(admin.id, { lastLoginAt: nowIso() });
    addAuditLog({
      actorId: admin.id,
      actorName: admin.name,
      actorRole: 'admin',
      action: 'Création du premier compte administrateur',
      targetType: 'user',
      targetId: admin.id,
      targetLabel: admin.email,
    });
    const token = createSession(admin.id);
    setSessionCookie(res, token);
    res.status(201).json({
      user: toSafeUser(findUserById(admin.id)!),
      serverTime: nowIso(),
      timezone: TIMEZONE,
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'EMAIL_ALREADY_EXISTS') {
      res.status(409).json({ error: 'Cette adresse email est déjà utilisée.' });
      return;
    }
    res.status(500).json({ error: 'Impossible de créer le compte administrateur.' });
  }
});

app.post('/api/auth/login', requireSameOriginOrHeader, (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!EMAIL_REGEX.test(email) || !password) {
    res.status(400).json({ error: 'Email et mot de passe requis.' });
    return;
  }

  const user = findUserByEmail(email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ error: 'Identifiants incorrects.' });
    return;
  }

  if (!user.active) {
    res.status(403).json({ error: 'Compte désactivé. Contactez votre administrateur.' });
    return;
  }

  updateUser(user.id, { lastLoginAt: nowIso() });
  const token = createSession(user.id);
  setSessionCookie(res, token);

  res.json({
    user: toSafeUser(findUserById(user.id)!),
    serverTime: nowIso(),
    timezone: TIMEZONE,
  });
});

app.post('/api/auth/logout', requireSameOriginOrHeader, (req, res) => {
  const cookies = parseCookies(req);
  deleteSessionByToken(cookies[SESSION_COOKIE_NAME]);
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({
    user: toSafeUser(req.currentUser!),
    serverTime: nowIso(),
    timezone: TIMEZONE,
  });
});

// Change own password (allowed for both admin and VA)
app.post('/api/auth/change-password', requireSameOriginOrHeader, requireAuth, (req: AuthenticatedRequest, res) => {
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = req.body?.newPassword;

  if (!verifyPassword(currentPassword, req.currentUser!.passwordHash)) {
    res.status(400).json({ error: 'Mot de passe actuel incorrect.' });
    return;
  }
  const pwErr = validatePassword(newPassword);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }

  updateUser(req.currentUser!.id, { passwordHash: hashPassword(newPassword) });
  // Issue fresh session token for the user who changed their password
  const token = createSession(req.currentUser!.id);
  setSessionCookie(res, token);
  addAuditLog({
    actorId: req.currentUser!.id,
    actorName: req.currentUser!.name,
    actorRole: req.currentUser!.role,
    action: 'Changement de mot de passe personnel',
    targetType: 'user',
    targetId: req.currentUser!.id,
    targetLabel: req.currentUser!.email,
  });

  res.json({ ok: true });
});

// Guard against VAs attempting to self-modify role, targets, or profile
app.patch('/api/users/me', requireSameOriginOrHeader, requireAuth, (_req, res) => {
  res.status(403).json({
    error: 'Un VA ne peut pas modifier son rôle, ses objectifs, ses horaires ni son statut.',
  });
});

// ---------- Server-Sent Events (Real-time updates) ----------

app.get('/api/events', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.currentUser!.id;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  if (!sseClients.has(userId)) {
    sseClients.set(userId, new Set());
  }
  sseClients.get(userId)!.add(res);

  res.write(`event: connected\ndata: ${JSON.stringify({ serverTime: nowIso(), timezone: TIMEZONE })}\n\n`);

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    const set = sseClients.get(userId);
    if (set) {
      set.delete(res);
      if (set.size === 0) sseClients.delete(userId);
    }
  });
});

// ---------- Admin User Management Routes ----------

app.get('/api/admin/users', requireAuth, requireAdmin, (_req, res) => {
  res.json({ users: listUsers(), serverTime: nowIso() });
});

app.get('/api/admin/audit-logs', requireAuth, requireAdmin, (_req, res) => {
  res.json({ logs: listAuditLogs(150) });
});

app.post('/api/admin/users', requireSameOriginOrHeader, requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = req.body?.password;
  const shiftType = validateShiftType(req.body?.shiftType) ? req.body.shiftType : 'jour';
  const plannedStart =
    typeof req.body?.plannedStart === 'string' && HHMM_REGEX.test(req.body.plannedStart)
      ? req.body.plannedStart
      : shiftType === 'nuit'
      ? '20:00'
      : '08:00';
  const plannedDurationMinutes = clampInt(req.body?.plannedDurationMinutes, 60, 960, 480);
  const allowedPauseMinutes = clampInt(req.body?.allowedPauseMinutes, 0, 180, 30);
  const allowedLunchMinutes = clampInt(req.body?.allowedLunchMinutes, 0, 180, 60);
  const hourlyTargetAccounts = clampInt(req.body?.hourlyTargetAccounts, 0, 500, 5);
  const hourlyTargetPosts = clampInt(req.body?.hourlyTargetPosts, 0, 500, 10);

  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'Le nom doit contenir entre 2 et 80 caractères.' });
    return;
  }
  if (!EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: 'Adresse email invalide.' });
    return;
  }
  const pwErr = validatePassword(password);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }

  try {
    const user = createUser({
      name,
      email,
      password,
      role: 'va',
      shiftType,
      plannedStart,
      plannedDurationMinutes,
      allowedPauseMinutes,
      allowedLunchMinutes,
      hourlyTargetAccounts,
      hourlyTargetPosts,
    });
    const safeUser = toSafeUser(user);
    addAuditLog({
      actorId: req.currentUser!.id,
      actorName: req.currentUser!.name,
      actorRole: 'admin',
      action: `Création du compte VA (${shiftType === 'nuit' ? 'shift nuit' : 'shift jour'})`,
      targetType: 'user',
      targetId: user.id,
      targetLabel: `${user.name} (${user.email})`,
    });
    broadcastEvent('users_updated', { userId: user.id }, ['admin']);
    res.status(201).json({ user: safeUser });
  } catch (err) {
    if (err instanceof Error && err.message === 'EMAIL_ALREADY_EXISTS') {
      res.status(409).json({ error: 'Cette adresse email est déjà utilisée.' });
      return;
    }
    res.status(500).json({ error: 'Impossible de créer le compte VA.' });
  }
});

app.patch(
  '/api/admin/users/:id',
  requireSameOriginOrHeader,
  requireAuth,
  requireAdmin,
  (req: AuthenticatedRequest, res) => {
    const targetId = req.params.id;
    const existing = findUserById(targetId);
    if (!existing) {
      res.status(404).json({ error: 'Utilisateur introuvable.' });
      return;
    }

    // Prevent admin from accidentally disabling themselves
    if (existing.id === req.currentUser!.id && req.body?.active === false) {
      res.status(400).json({ error: 'Vous ne pouvez pas désactiver votre propre compte administrateur.' });
      return;
    }

    const updates: Parameters<typeof updateUser>[1] = {};
    const changes: string[] = [];

    if (typeof req.body?.name === 'string') {
      const name = req.body.name.trim();
      if (name.length < 2 || name.length > 80) {
        res.status(400).json({ error: 'Le nom doit contenir entre 2 et 80 caractères.' });
        return;
      }
      if (name !== existing.name) {
        updates.name = name;
        changes.push(`nom → ${name}`);
      }
    }

    if (req.body?.shiftType !== undefined) {
      if (!validateShiftType(req.body.shiftType)) {
        res.status(400).json({ error: 'Type de shift invalide (jour ou nuit).' });
        return;
      }
      if (req.body.shiftType !== existing.shiftType) {
        updates.shiftType = req.body.shiftType;
        changes.push(`shift → ${req.body.shiftType}`);
      }
    }

    if (req.body?.plannedStart !== undefined) {
      if (typeof req.body.plannedStart !== 'string' || !HHMM_REGEX.test(req.body.plannedStart)) {
        res.status(400).json({ error: 'Heure de début prévue invalide (format HH:mm).' });
        return;
      }
      if (req.body.plannedStart !== existing.plannedStart) {
        updates.plannedStart = req.body.plannedStart;
        changes.push(`début → ${req.body.plannedStart}`);
      }
    }

    if (req.body?.plannedDurationMinutes !== undefined) {
      const val = clampInt(req.body.plannedDurationMinutes, 60, 960, existing.plannedDurationMinutes);
      if (val !== existing.plannedDurationMinutes) {
        updates.plannedDurationMinutes = val;
        changes.push(`durée → ${val} min`);
      }
    }

    if (req.body?.allowedPauseMinutes !== undefined) {
      const val = clampInt(req.body.allowedPauseMinutes, 0, 180, existing.allowedPauseMinutes);
      if (val !== existing.allowedPauseMinutes) {
        updates.allowedPauseMinutes = val;
        changes.push(`pause → ${val} min`);
      }
    }

    if (req.body?.allowedLunchMinutes !== undefined) {
      const val = clampInt(req.body.allowedLunchMinutes, 0, 180, existing.allowedLunchMinutes);
      if (val !== existing.allowedLunchMinutes) {
        updates.allowedLunchMinutes = val;
        changes.push(`déjeuner → ${val} min`);
      }
    }

    if (req.body?.hourlyTargetAccounts !== undefined) {
      const val = clampInt(req.body.hourlyTargetAccounts, 0, 500, existing.hourlyTargetAccounts);
      if (val !== existing.hourlyTargetAccounts) {
        updates.hourlyTargetAccounts = val;
        changes.push(`objectif comptes/h → ${val}`);
      }
    }

    if (req.body?.hourlyTargetPosts !== undefined) {
      const val = clampInt(req.body.hourlyTargetPosts, 0, 500, existing.hourlyTargetPosts);
      if (val !== existing.hourlyTargetPosts) {
        updates.hourlyTargetPosts = val;
        changes.push(`objectif posts/h → ${val}`);
      }
    }

    if (typeof req.body?.active === 'boolean' && req.body.active !== existing.active) {
      updates.active = req.body.active;
      changes.push(req.body.active ? 'compte réactivé' : 'compte désactivé');
    }

    const updated = updateUser(targetId, updates);
    if (!updated) {
      res.status(404).json({ error: 'Utilisateur introuvable.' });
      return;
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : undefined;
    if (changes.length > 0) {
      addAuditLog({
        actorId: req.currentUser!.id,
        actorName: req.currentUser!.name,
        actorRole: 'admin',
        action: `Modification compte : ${changes.join(', ')}`,
        targetType: 'user',
        targetId: updated.id,
        targetLabel: `${updated.name} (${updated.email})`,
        reason,
      });
    }

    if (updates.active === false) {
      sendForceLogoutToUser(updated.id, 'Votre compte a été désactivé par l’administrateur.');
    } else if (changes.length > 0) {
      broadcastEvent('profile_updated', { user: toSafeUser(updated) }, ['admin']);
      const targetResponses = sseClients.get(updated.id);
      if (targetResponses) {
        const msg = `event: profile_updated\ndata: ${JSON.stringify({ user: toSafeUser(updated) })}\n\n`;
        for (const r of targetResponses) {
          try {
            r.write(msg);
          } catch {
            targetResponses.delete(r);
          }
        }
      }
    }

    res.json({ user: toSafeUser(updated) });
  }
);

app.post(
  '/api/admin/users/:id/reset-password',
  requireSameOriginOrHeader,
  requireAuth,
  requireAdmin,
  (req: AuthenticatedRequest, res) => {
    const targetId = req.params.id;
    const existing = findUserById(targetId);
    if (!existing) {
      res.status(404).json({ error: 'Utilisateur introuvable.' });
      return;
    }
    const pwErr = validatePassword(req.body?.newPassword);
    if (pwErr) {
      res.status(400).json({ error: pwErr });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : undefined;
    updateUser(targetId, { passwordHash: hashPassword(req.body.newPassword) });
    if (targetId === req.currentUser!.id) {
      const token = createSession(targetId);
      setSessionCookie(res, token);
    } else {
      sendForceLogoutToUser(targetId, 'Votre mot de passe a été réinitialisé. Veuillez vous reconnecter.');
    }
    addAuditLog({
      actorId: req.currentUser!.id,
      actorName: req.currentUser!.name,
      actorRole: 'admin',
      action: 'Réinitialisation du mot de passe',
      targetType: 'user',
      targetId: existing.id,
      targetLabel: `${existing.name} (${existing.email})`,
      reason,
    });
    res.json({ ok: true });
  }
);

// ---------- Step 2: VA Pointage & Break Routes (server timestamps only) ----------

app.get('/api/sessions/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.currentUser!.id;
  res.json({
    activeSession: getActiveShiftSession(userId),
    recentSessions: listShiftSessionsForUser(userId, 20),
    serverTime: nowIso(),
  });
});

app.post('/api/sessions/start', requireSameOriginOrHeader, requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const session = startShiftSessionForUser(req.currentUser!);
    broadcastEvent('session_updated', { userId: req.currentUser!.id, sessionId: session.id }, ['admin']);
    sendEventToUser(req.currentUser!.id, 'session_updated', { sessionId: session.id });
    res.status(201).json({ session, serverTime: nowIso() });
  } catch (err) {
    if (err instanceof Error && err.message === 'SESSION_ALREADY_OPEN') {
      res.status(409).json({ error: 'Une session est déjà ouverte pour votre compte.' });
      return;
    }
    res.status(500).json({ error: 'Impossible de démarrer le shift.' });
  }
});

app.post('/api/sessions/break', requireSameOriginOrHeader, requireAuth, (req: AuthenticatedRequest, res) => {
  const type = req.body?.type;
  if (type !== 'pause' && type !== 'dejeuner') {
    res.status(400).json({ error: 'Type de pause invalide (pause ou dejeuner).' });
    return;
  }
  try {
    const session = startBreakForUser(req.currentUser!.id, type as BreakType);
    broadcastEvent('session_updated', { userId: req.currentUser!.id, sessionId: session.id }, ['admin']);
    sendEventToUser(req.currentUser!.id, 'session_updated', { sessionId: session.id });
    res.json({ session, serverTime: nowIso() });
  } catch (err) {
    if (err instanceof Error && err.message === 'NO_OPEN_SESSION') {
      res.status(409).json({ error: 'Aucun shift en cours.' });
      return;
    }
    if (err instanceof Error && err.message === 'INVALID_STATE') {
      res.status(409).json({ error: 'Vous êtes déjà en pause ou en déjeuner.' });
      return;
    }
    res.status(500).json({ error: 'Impossible de démarrer la pause.' });
  }
});

app.post('/api/sessions/resume', requireSameOriginOrHeader, requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const session = resumeShiftForUser(req.currentUser!.id);
    broadcastEvent('session_updated', { userId: req.currentUser!.id, sessionId: session.id }, ['admin']);
    sendEventToUser(req.currentUser!.id, 'session_updated', { sessionId: session.id });
    res.json({ session, serverTime: nowIso() });
  } catch (err) {
    if (err instanceof Error && err.message === 'NO_OPEN_SESSION') {
      res.status(409).json({ error: 'Aucun shift en cours.' });
      return;
    }
    if (err instanceof Error && err.message === 'INVALID_STATE') {
      res.status(409).json({ error: 'Aucune pause active à reprendre.' });
      return;
    }
    res.status(500).json({ error: 'Impossible de reprendre la production.' });
  }
});

app.post('/api/sessions/end', requireSameOriginOrHeader, requireAuth, (req: AuthenticatedRequest, res) => {
  const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim().slice(0, 1200) : '';
  const difficulties =
    typeof req.body?.difficulties === 'string' ? req.body.difficulties.trim().slice(0, 1000) : '';
  const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 1000) : '';

  if (summary.length < 3) {
    res.status(400).json({ error: 'Le résumé de fin de shift est obligatoire (minimum 3 caractères).' });
    return;
  }
  if (difficulties.length < 2) {
    res.status(400).json({
      error: 'Veuillez renseigner les difficultés (ou indiquer « Aucune »).',
    });
    return;
  }

  try {
    const session = endShiftForUser(req.currentUser!.id, {
      summary,
      difficulties,
      comment,
    });
    broadcastEvent('session_updated', { userId: req.currentUser!.id, sessionId: session.id }, ['admin']);
    broadcastEvent('production_updated', { userId: req.currentUser!.id, sessionId: session.id }, ['admin']);
    sendEventToUser(req.currentUser!.id, 'session_updated', { sessionId: session.id });
    res.json({ session, serverTime: nowIso() });
  } catch (err) {
    if (err instanceof Error && err.message === 'NO_OPEN_SESSION') {
      res.status(409).json({ error: 'Aucun shift en cours à clôturer.' });
      return;
    }
    res.status(500).json({ error: 'Impossible de clôturer le shift.' });
  }
});

// Explicit guard: VAs cannot edit or delete past sessions or timestamps
app.patch('/api/sessions/:id', requireSameOriginOrHeader, requireAuth, (_req, res) => {
  res.status(403).json({
    error: 'Un VA ne peut pas modifier ses horodatages passés. Contactez le management.',
  });
});

app.delete('/api/sessions/:id', requireSameOriginOrHeader, requireAuth, (_req, res) => {
  res.status(403).json({ error: 'Suppression non autorisée.' });
});

// ---------- Step 2: Admin Sessions & Corrections ----------

app.get('/api/admin/sessions', requireAuth, requireAdmin, (req, res) => {
  const userId = typeof req.query.userId === 'string' && req.query.userId ? req.query.userId : undefined;
  const unclosedOnly = req.query.unclosedOnly === 'true';
  const nowMs = Date.now();
  const all = listAllShiftSessions({ userId, limit: 400 });
  const unclosedCount = all.filter((s) => computeSessionMetrics(s, nowMs).isUnclosedFlagged).length;
  const sessions = unclosedOnly
    ? all.filter((s) => computeSessionMetrics(s, nowMs).isUnclosedFlagged || s.status !== 'ended')
    : all;

  res.json({
    sessions,
    unclosedCount,
    serverTime: nowIso(),
  });
});

app.patch(
  '/api/admin/sessions/:id/correct',
  requireSameOriginOrHeader,
  requireAuth,
  requireAdmin,
  (req: AuthenticatedRequest, res) => {
    const sessionId = req.params.id;
    const existing = getShiftSessionById(sessionId);
    if (!existing) {
      res.status(404).json({ error: 'Session introuvable.' });
      return;
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 400) : '';
    if (reason.length < 3) {
      res.status(400).json({ error: 'Un motif de correction (3 caractères minimum) est obligatoire.' });
      return;
    }

    const startAtIso =
      typeof req.body?.startAtLocal === 'string' && req.body.startAtLocal.trim()
        ? tanaDateTimeLocalToIso(req.body.startAtLocal)
        : existing.startAt;
    if (!startAtIso) {
      res.status(400).json({ error: 'Date/heure de début invalide.' });
      return;
    }

    let endAtIso: string | null | undefined = undefined;
    if (req.body?.endAtLocal === null || req.body?.endAtLocal === '') {
      endAtIso = null;
    } else if (typeof req.body?.endAtLocal === 'string') {
      const parsed = tanaDateTimeLocalToIso(req.body.endAtLocal);
      if (!parsed) {
        res.status(400).json({ error: 'Date/heure de fin invalide.' });
        return;
      }
      endAtIso = parsed;
    }

    const closeSession = Boolean(req.body?.closeSession);
    const effectiveEndMs =
      endAtIso !== undefined
        ? endAtIso
          ? Date.parse(endAtIso)
          : closeSession
          ? Date.now()
          : null
        : existing.endAt
        ? Date.parse(existing.endAt)
        : closeSession
        ? Date.now()
        : null;

    const startMs = Date.parse(startAtIso);
    if (effectiveEndMs !== null && effectiveEndMs < startMs) {
      res.status(400).json({ error: 'L’heure de fin ne peut pas précéder l’heure de début.' });
      return;
    }

    const breakPatches: Array<{ id: string; startAt: string; endAt: string | null }> = [];
    if (Array.isArray(req.body?.breaks)) {
      for (const rawBreak of req.body.breaks) {
        if (!rawBreak || typeof rawBreak.id !== 'string') continue;
        const bStart =
          typeof rawBreak.startAtLocal === 'string' ? tanaDateTimeLocalToIso(rawBreak.startAtLocal) : null;
        if (!bStart) {
          res.status(400).json({ error: 'Horaire de début de pause invalide.' });
          return;
        }
        let bEnd: string | null = null;
        if (typeof rawBreak.endAtLocal === 'string' && rawBreak.endAtLocal.trim()) {
          bEnd = tanaDateTimeLocalToIso(rawBreak.endAtLocal);
          if (!bEnd) {
            res.status(400).json({ error: 'Horaire de fin de pause invalide.' });
            return;
          }
        }
        const bStartMs = Date.parse(bStart);
        if (bStartMs < startMs) {
          res.status(400).json({ error: 'Une pause ne peut pas commencer avant le début du shift.' });
          return;
        }
        if (bEnd !== null) {
          const bEndMs = Date.parse(bEnd);
          if (bEndMs < bStartMs) {
            res.status(400).json({ error: 'La fin d’une pause ne peut pas précéder son début.' });
            return;
          }
          if (effectiveEndMs !== null && bEndMs > effectiveEndMs) {
            res.status(400).json({ error: 'Une pause ne peut pas se terminer après la fin du shift.' });
            return;
          }
        }
        breakPatches.push({ id: rawBreak.id, startAt: bStart, endAt: bEnd });
      }
    }

    const result = applyAdminCorrection(sessionId, req.currentUser!, reason, {
      startAt: startAtIso,
      endAt: endAtIso,
      closeSession,
      breaks: breakPatches,
    });

    if (!result) {
      res.status(404).json({ error: 'Session introuvable.' });
      return;
    }

    addAuditLog({
      actorId: req.currentUser!.id,
      actorName: req.currentUser!.name,
      actorRole: 'admin',
      action: `Correction session (${result.changes})`,
      targetType: 'session',
      targetId: result.session.id,
      targetLabel: `${result.session.userName} · ${result.session.shiftDate}`,
      reason,
    });

    broadcastEvent('session_updated', { userId: result.session.userId, sessionId: result.session.id }, ['admin']);
    sendEventToUser(result.session.userId, 'session_updated', { sessionId: result.session.id });

    res.json({ session: result.session, serverTime: nowIso() });
  }
);

// ---------- Step 3: Production (comptes créés, posts, doublons) ----------

function validateOptionalHttpUrl(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'Lien invalide.' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: '' };
  if (trimmed.length > 500) return { ok: false, error: 'Le lien est trop long (500 caractères max).' };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Le lien doit commencer par http:// ou https://.' };
    }
    return { ok: true, value: parsed.toString() };
  } catch {
    return { ok: false, error: 'Format de lien invalide (ex. https://exemple.com/post).' };
  }
}

app.get('/api/production/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const sessionId =
    typeof req.query.sessionId === 'string' && req.query.sessionId.trim()
      ? req.query.sessionId.trim()
      : undefined;
  const data = listProductionForUser(req.currentUser!.id, sessionId);
  res.json({
    accounts: data.accounts,
    posts: data.posts,
    serverTime: nowIso(),
  });
});

app.get('/api/production/check-username', requireAuth, (req: AuthenticatedRequest, res) => {
  const raw = typeof req.query.username === 'string' ? req.query.username : '';
  const matches = findUsernameMatches(raw);
  const isAdmin = req.currentUser!.role === 'admin';
  res.json({
    exists: matches.length > 0,
    matches: matches.slice(0, 5).map((m) => ({
      username: m.username,
      platform: m.platform,
      userName:
        isAdmin || m.userId === req.currentUser!.id ? m.userName : 'un autre membre de l’équipe',
      shiftDate: m.shiftDate,
    })),
  });
});

app.post('/api/production/accounts', requireSameOriginOrHeader, requireAuth, (req: AuthenticatedRequest, res) => {
  const activeSession = getActiveShiftSession(req.currentUser!.id);
  if (!activeSession) {
    res.status(409).json({ error: 'Démarrez votre shift avant de saisir un compte créé.' });
    return;
  }

  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const platform = typeof req.body?.platform === 'string' ? req.body.platform.trim().slice(0, 50) : '';
  const normalized = normalizeUsername(username);
  if (!normalized || username.length < 2 || username.length > 100) {
    res.status(400).json({ error: 'Le username doit contenir entre 2 et 100 caractères.' });
    return;
  }

  const { entry, matches } = createAccountEntry(req.currentUser!, activeSession, {
    username,
    platform,
  });

  broadcastEvent('production_updated', { userId: req.currentUser!.id, sessionId: activeSession.id }, ['admin']);
  sendEventToUser(req.currentUser!.id, 'production_updated', { sessionId: activeSession.id });

  res.status(201).json({
    entry,
    duplicateWarning:
      matches.length > 0
        ? `Attention : ce username existe déjà (${matches.length} occurrence${matches.length > 1 ? 's' : ''} précédente${matches.length > 1 ? 's' : ''}).`
        : null,
    serverTime: nowIso(),
  });
});

app.post('/api/production/posts', requireSameOriginOrHeader, requireAuth, (req: AuthenticatedRequest, res) => {
  const activeSession = getActiveShiftSession(req.currentUser!.id);
  if (!activeSession) {
    res.status(409).json({ error: 'Démarrez votre shift avant de saisir des posts.' });
    return;
  }

  const rawCount = Number(req.body?.count);
  if (!Number.isInteger(rawCount) || rawCount < 1 || rawCount > 500) {
    res.status(400).json({ error: 'Le nombre de posts doit être un entier entre 1 et 500.' });
    return;
  }

  const accountUsername =
    typeof req.body?.accountUsername === 'string' ? req.body.accountUsername.trim().slice(0, 100) : '';
  if (!accountUsername) {
    res.status(400).json({ error: 'Veuillez indiquer le compte concerné.' });
    return;
  }

  const platform = typeof req.body?.platform === 'string' ? req.body.platform.trim().slice(0, 50) : '';
  const urlCheck = validateOptionalHttpUrl(req.body?.link);
  if (!urlCheck.ok) {
    res.status(400).json({ error: urlCheck.error });
    return;
  }

  const entry = createPostEntry(req.currentUser!, activeSession, {
    count: rawCount,
    accountUsername,
    platform,
    link: urlCheck.value,
  });

  broadcastEvent('production_updated', { userId: req.currentUser!.id, sessionId: activeSession.id }, ['admin']);
  sendEventToUser(req.currentUser!.id, 'production_updated', { sessionId: activeSession.id });

  res.status(201).json({ entry, serverTime: nowIso() });
});

app.patch('/api/production/*', requireSameOriginOrHeader, requireAuth, (_req, res) => {
  res.status(403).json({ error: 'Un VA ne peut pas modifier les saisies de production passées.' });
});

app.delete('/api/production/*', requireSameOriginOrHeader, requireAuth, (_req, res) => {
  res.status(403).json({ error: 'Suppression réservée à l’administrateur.' });
});

app.get('/api/admin/production', requireAuth, requireAdmin, (_req, res) => {
  const data = listAllProduction();
  res.json({
    ...data,
    serverTime: nowIso(),
  });
});

app.get('/api/admin/sessions/:id/production', requireAuth, requireAdmin, (req, res) => {
  const session = getShiftSessionById(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session introuvable.' });
    return;
  }
  const data = listProductionBySession(session.id);
  res.json({ ...data, serverTime: nowIso() });
});

// ---------- Step 4: Admin Live Management Dashboard ----------

const TANA_OFFSET_MS = 3 * 60 * 60 * 1000;

function getTanaHourKey(ms: number): string {
  const shifted = new Date(ms + TANA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const h = String(shifted.getUTCHours()).padStart(2, '0');
  return `${y}-${m}-${d}T${h}`;
}

function getHourStartUtcMs(dateKey: string, startHour: number, offsetHours: number): number {
  const [y, mo, d] = dateKey.split('-').map(Number);
  return Date.UTC(y, mo - 1, d, startHour + offsetHours, 0, 0, 0) - TANA_OFFSET_MS;
}

function evaluateHourlyStatus(
  accounts: number,
  posts: number,
  targetAccounts: number,
  targetPosts: number,
  isFuture: boolean
): HourlyBucketStatus {
  if (isFuture) return 'upcoming';
  const hasAcc = targetAccounts > 0;
  const hasPost = targetPosts > 0;
  if (!hasAcc && !hasPost) return accounts + posts > 0 ? 'green' : 'upcoming';

  if ((!hasAcc || accounts >= targetAccounts) && (!hasPost || posts >= targetPosts)) {
    return 'green';
  }

  let ratioSum = 0;
  let ratioCount = 0;
  if (hasAcc) {
    ratioSum += Math.min(1, accounts / targetAccounts);
    ratioCount += 1;
  }
  if (hasPost) {
    ratioSum += Math.min(1, posts / targetPosts);
    ratioCount += 1;
  }
  const avgRatio = ratioCount > 0 ? ratioSum / ratioCount : 0;
  if (avgRatio >= 0.5) return 'orange';
  return 'red';
}

app.get('/api/admin/dashboard', requireAuth, requireAdmin, (req, res) => {
  const nowMs = Date.now();
  const todayDate = getTanaDateKey(nowMs);
  const rawDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayDate;

  const allUsers = listUsers();
  const allSessions = listAllShiftSessions({ limit: 1000 });
  const prod = listAllProduction();
  const currentHourKey = getTanaHourKey(nowMs);

  const rows: DashboardVaRow[] = allUsers
    .filter((u) => {
      if (u.role !== 'va') return false;
      if (u.active) return true;
      return allSessions.some((s) => s.userId === u.id && s.shiftDate === date);
    })
    .map((user) => {
      const dateSessions = allSessions.filter((s) => s.userId === user.id && s.shiftDate === date);
      const openSessionToday =
        date === todayDate
          ? allSessions.find((s) => s.userId === user.id && s.status !== 'ended') ?? null
          : null;

      // Primary session: open session (if viewing today) or latest session attached to `date`
      const primarySession = openSessionToday ?? dateSessions[0] ?? null;

      let liveStatus: LiveVaStatus = 'offline';
      if (primarySession) {
        if (primarySession.status !== 'ended') {
          liveStatus = primarySession.status;
        } else if (primarySession.shiftDate === date) {
          liveStatus = 'ended';
        }
      }

      // Collect production attached to this shiftDate (or to the open night session)
      const sessionIdsForProd = new Set<string>(dateSessions.map((s) => s.id));
      if (openSessionToday) sessionIdsForProd.add(openSessionToday.id);

      const userAccounts = prod.accounts.filter(
        (a) => a.userId === user.id && (a.shiftDate === date || sessionIdsForProd.has(a.sessionId))
      );
      const userPosts = prod.posts.filter(
        (p) => p.userId === user.id && (p.shiftDate === date || sessionIdsForProd.has(p.sessionId))
      );

      const accountsByHour = new Map<string, number>();
      const postsByHour = new Map<string, number>();
      for (const a of userAccounts) {
        const hk = getTanaHourKey(Date.parse(a.createdAt));
        accountsByHour.set(hk, (accountsByHour.get(hk) ?? 0) + 1);
      }
      for (const p of userPosts) {
        const hk = getTanaHourKey(Date.parse(p.createdAt));
        postsByHour.set(hk, (postsByHour.get(hk) ?? 0) + p.count);
      }

      // Build hourly slots from planned start hour across planned duration (night-shift aware across midnight)
      const plannedHour = Number((primarySession?.plannedStart ?? user.plannedStart).split(':')[0] || 8);
      const plannedDurationHours = Math.max(
        1,
        Math.min(16, Math.ceil((primarySession?.plannedDurationMinutes ?? user.plannedDurationMinutes) / 60))
      );

      const bucketMap = new Map<string, { startMs: number; hourKey: string; label: string }>();
      for (let i = 0; i < plannedDurationHours; i++) {
        const startMs = getHourStartUtcMs(date, plannedHour, i);
        const hk = getTanaHourKey(startMs);
        bucketMap.set(hk, { startMs, hourKey: hk, label: `${hk.slice(11, 13)}h` });
      }

      // Also include any extra hour where production actually occurred
      for (const hk of new Set([...accountsByHour.keys(), ...postsByHour.keys()])) {
        if (!bucketMap.has(hk)) {
          const [dPart, hPart] = hk.split('T');
          const [y, mo, d] = dPart.split('-').map(Number);
          const startMs = Date.UTC(y, mo - 1, d, Number(hPart), 0, 0, 0) - TANA_OFFSET_MS;
          bucketMap.set(hk, { startMs, hourKey: hk, label: `${hPart}h` });
        }
      }

      const hourly: HourlyBucket[] = [...bucketMap.values()]
        .sort((a, b) => a.startMs - b.startMs)
        .map((slot) => {
          const acc = accountsByHour.get(slot.hourKey) ?? 0;
          const pst = postsByHour.get(slot.hourKey) ?? 0;
          const isCurrent = slot.hourKey === currentHourKey;
          const isFuture = slot.startMs > nowMs && !isCurrent;
          return {
            hourKey: slot.hourKey,
            label: slot.label,
            accounts: acc,
            posts: pst,
            targetAccounts: user.hourlyTargetAccounts,
            targetPosts: user.hourlyTargetPosts,
            status: evaluateHourlyStatus(
              acc,
              pst,
              user.hourlyTargetAccounts,
              user.hourlyTargetPosts,
              isFuture
            ),
            isCurrent,
            isFuture,
          };
        });

      return {
        user,
        liveStatus,
        session: primarySession,
        accountsTotal: userAccounts.length,
        postsTotal: userPosts.reduce((sum, p) => sum + p.count, 0),
        duplicateCount: userAccounts.filter((a) => a.isDuplicate).length,
        hourly,
      };
    });

  // Sort active/working first, then paused/lunch, then ended, then offline
  const statusRank: Record<LiveVaStatus, number> = {
    working: 0,
    on_pause: 1,
    on_lunch: 2,
    ended: 3,
    offline: 4,
  };
  rows.sort((a, b) => {
    if (statusRank[a.liveStatus] !== statusRank[b.liveStatus]) {
      return statusRank[a.liveStatus] - statusRank[b.liveStatus];
    }
    return a.user.name.localeCompare(b.user.name, 'fr');
  });

  res.json({
    date,
    todayDate,
    rows,
    serverTime: nowIso(),
  });
});

// ---------- Step 5: Historique & suppression réservée à l'admin ----------

const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

app.get('/api/history/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const from =
    typeof req.query.from === 'string' && DATE_KEY_REGEX.test(req.query.from)
      ? req.query.from
      : undefined;
  const to =
    typeof req.query.to === 'string' && DATE_KEY_REGEX.test(req.query.to)
      ? req.query.to
      : undefined;
  const items = listHistoryItems({ userId: req.currentUser!.id, from, to });
  res.json({ items, serverTime: nowIso() });
});

app.delete('/api/history/*', requireSameOriginOrHeader, requireAuth, requireAdmin, (_req, _res, next) => {
  next();
});

app.get('/api/admin/history', requireAuth, requireAdmin, (req, res) => {
  const userId =
    typeof req.query.userId === 'string' && req.query.userId.trim()
      ? req.query.userId.trim()
      : undefined;
  const from =
    typeof req.query.from === 'string' && DATE_KEY_REGEX.test(req.query.from)
      ? req.query.from
      : undefined;
  const to =
    typeof req.query.to === 'string' && DATE_KEY_REGEX.test(req.query.to)
      ? req.query.to
      : undefined;
  const items = listHistoryItems({ userId, from, to });
  res.json({ items, serverTime: nowIso() });
});

app.post(
  '/api/admin/history/delete-bulk',
  requireSameOriginOrHeader,
  requireAuth,
  requireAdmin,
  (req: AuthenticatedRequest, res) => {
    if (req.body?.confirm !== true) {
      res.status(400).json({ error: 'Confirmation explicite requise avant la suppression.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 400) : '';
    if (reason.length < 3) {
      res.status(400).json({ error: 'Veuillez indiquer un motif de suppression (3 caractères minimum).' });
      return;
    }
    const userId =
      typeof req.body?.userId === 'string' && req.body.userId.trim()
        ? req.body.userId.trim()
        : undefined;
    const from =
      typeof req.body?.from === 'string' && DATE_KEY_REGEX.test(req.body.from)
        ? req.body.from
        : undefined;
    const to =
      typeof req.body?.to === 'string' && DATE_KEY_REGEX.test(req.body.to)
        ? req.body.to
        : undefined;

    const result = deleteSessionsBulk({ userId, from, to });
    if (result.deletedSessions > 0) {
      addAuditLog({
        actorId: req.currentUser!.id,
        actorName: req.currentUser!.name,
        actorRole: 'admin',
        action: `Suppression historique (${result.deletedSessions} session${result.deletedSessions > 1 ? 's' : ''}, ${result.deletedAccounts} compte${result.deletedAccounts > 1 ? 's' : ''}, ${result.deletedPosts} saisie${result.deletedPosts > 1 ? 's' : ''} posts)`,
        targetType: 'system',
        targetId: userId ?? 'all',
        targetLabel: `Période ${from ?? 'début'} → ${to ?? 'fin'}`,
        reason,
      });
      broadcastEvent('session_updated', { bulkDelete: true }, ['admin']);
      broadcastEvent('production_updated', { bulkDelete: true }, ['admin']);
    }
    res.json(result);
  }
);

app.delete(
  '/api/admin/history/:id',
  requireSameOriginOrHeader,
  requireAuth,
  requireAdmin,
  (req: AuthenticatedRequest, res) => {
    if (req.body?.confirm !== true) {
      res.status(400).json({ error: 'Confirmation explicite requise avant la suppression.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 400) : '';
    if (reason.length < 3) {
      res.status(400).json({ error: 'Veuillez indiquer un motif de suppression (3 caractères minimum).' });
      return;
    }
    const result = deleteSessionWithData(req.params.id);
    if (!result.targetSession) {
      res.status(404).json({ error: 'Session introuvable.' });
      return;
    }
    addAuditLog({
      actorId: req.currentUser!.id,
      actorName: req.currentUser!.name,
      actorRole: 'admin',
      action: `Suppression session (${result.deletedAccounts} comptes, ${result.deletedPosts} saisies posts)`,
      targetType: 'session',
      targetId: result.targetSession.id,
      targetLabel: `${result.targetSession.userName} · ${result.targetSession.shiftDate}`,
      reason,
    });
    broadcastEvent('session_updated', { sessionId: req.params.id }, ['admin']);
    broadcastEvent('production_updated', { sessionId: req.params.id }, ['admin']);
    sendEventToUser(result.targetSession.userId, 'session_updated', { sessionId: req.params.id });
    res.json({
      deletedSessions: result.deletedSessions,
      deletedAccounts: result.deletedAccounts,
      deletedPosts: result.deletedPosts,
    });
  }
);

// Explicit deny for unknown API routes so they never fall through to SPA HTML
app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'Route API introuvable.' });
});

async function startServer(): Promise<void> {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TanaShift server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
