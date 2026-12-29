export type UserRole = 'admin' | 'va';
export type ShiftType = 'jour' | 'nuit';

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  shiftType: ShiftType;
  plannedStart: string; // HH:mm in Indian/Antananarivo
  plannedDurationMinutes: number; // default 480 (8h)
  allowedPauseMinutes: number; // default 30
  allowedLunchMinutes: number; // default 60
  hourlyTargetAccounts: number; // accounts/hour
  hourlyTargetPosts: number; // posts/hour
  createdAt: string; // ISO server timestamp
  updatedAt: string; // ISO server timestamp
  lastLoginAt: string | null;
}

export interface AuditLogEntry {
  id: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  targetType: 'user' | 'session' | 'production' | 'system';
  targetId: string;
  targetLabel: string;
  reason?: string;
  createdAt: string; // ISO server timestamp
}

export interface BootstrapStatusResponse {
  needsAdminSetup: boolean;
  serverTime: string;
  timezone: 'Indian/Antananarivo';
}

export interface AuthMeResponse {
  user: SafeUser;
  serverTime: string;
  timezone: 'Indian/Antananarivo';
}

export interface CreateVaPayload {
  name: string;
  email: string;
  password: string;
  shiftType: ShiftType;
  plannedStart: string;
  plannedDurationMinutes: number;
  allowedPauseMinutes: number;
  allowedLunchMinutes: number;
  hourlyTargetAccounts: number;
  hourlyTargetPosts: number;
}

export interface UpdateVaPayload {
  name?: string;
  shiftType?: ShiftType;
  plannedStart?: string;
  plannedDurationMinutes?: number;
  allowedPauseMinutes?: number;
  allowedLunchMinutes?: number;
  hourlyTargetAccounts?: number;
  hourlyTargetPosts?: number;
  active?: boolean;
  reason?: string;
}

export interface ResetPasswordPayload {
  newPassword: string;
  reason?: string;
}

// ---------- Step 2: Pointage, pauses & shifts de nuit ----------

export type BreakType = 'pause' | 'dejeuner';
export type SessionStatus = 'working' | 'on_pause' | 'on_lunch' | 'ended';

export interface BreakInterval {
  id: string;
  type: BreakType;
  startAt: string; // ISO server timestamp
  endAt: string | null; // ISO server timestamp (null while active)
  allowedMinutes: number;
}

export interface SessionCorrection {
  id: string;
  adminId: string;
  adminName: string;
  reason: string;
  changes: string;
  correctedAt: string; // ISO server timestamp
}

export interface ShiftFeedback {
  summary: string;
  difficulties: string;
  comment: string;
  submittedAt: string; // ISO server timestamp
}

export interface ShiftSession {
  id: string;
  userId: string;
  userName: string;
  shiftDate: string; // YYYY-MM-DD in Indian/Antananarivo at session start
  shiftType: ShiftType;
  plannedStart: string; // HH:mm in Indian/Antananarivo
  plannedDurationMinutes: number;
  allowedPauseMinutes: number;
  allowedLunchMinutes: number;
  status: SessionStatus;
  startAt: string; // ISO server timestamp
  endAt: string | null; // ISO server timestamp
  breaks: BreakInterval[];
  corrections: SessionCorrection[];
  feedback?: ShiftFeedback;
  createdAt: string;
  updatedAt: string;
}

export interface MySessionsResponse {
  activeSession: ShiftSession | null;
  recentSessions: ShiftSession[];
  serverTime: string;
}

export interface AdminSessionsResponse {
  sessions: ShiftSession[];
  unclosedCount: number;
  serverTime: string;
}

export interface AdminCorrectSessionPayload {
  startAtLocal?: string; // YYYY-MM-DDTHH:mm in Indian/Antananarivo
  endAtLocal?: string | null; // YYYY-MM-DDTHH:mm in Indian/Antananarivo or null if kept open
  closeSession?: boolean;
  reason: string;
  breaks?: Array<{
    id: string;
    startAtLocal: string;
    endAtLocal: string | null;
  }>;
}

// ---------- Step 3: Production (comptes, posts, doublons) & retours ----------

export interface CreatedAccount {
  id: string;
  sessionId: string;
  shiftDate: string;
  userId: string;
  userName: string;
  username: string;
  normalizedUsername: string;
  platform: string;
  createdAt: string; // ISO server timestamp
  isDuplicate?: boolean;
  duplicateCount?: number;
  firstCreatedBy?: string;
  firstCreatedAt?: string;
}

export interface PostEntry {
  id: string;
  sessionId: string;
  shiftDate: string;
  userId: string;
  userName: string;
  count: number;
  accountUsername: string;
  platform: string;
  link: string;
  createdAt: string; // ISO server timestamp
}

export interface EndShiftPayload {
  summary: string;
  difficulties: string;
  comment: string;
}

export interface CreateAccountPayload {
  username: string;
  platform?: string;
}

export interface CreatePostPayload {
  count: number;
  accountUsername: string;
  platform?: string;
  link?: string;
}

export interface MyProductionResponse {
  accounts: CreatedAccount[];
  posts: PostEntry[];
  serverTime: string;
}

export interface AdminProductionResponse {
  accounts: CreatedAccount[];
  posts: PostEntry[];
  duplicateAccountCount: number;
  feedbackSessions: ShiftSession[];
  serverTime: string;
}

export interface UsernameCheckResponse {
  exists: boolean;
  matches: Array<{
    username: string;
    platform: string;
    userName: string;
    shiftDate: string;
  }>;
}

// ---------- Step 4: Dashboard management en direct & heure par heure ----------

export type LiveVaStatus = 'working' | 'on_pause' | 'on_lunch' | 'ended' | 'offline';
export type HourlyBucketStatus = 'green' | 'orange' | 'red' | 'upcoming';

export interface HourlyBucket {
  hourKey: string; // YYYY-MM-DDTHH in Indian/Antananarivo
  label: string; // e.g. "08h"
  accounts: number;
  posts: number;
  targetAccounts: number;
  targetPosts: number;
  status: HourlyBucketStatus;
  isCurrent: boolean;
  isFuture: boolean;
}

export interface DashboardVaRow {
  user: SafeUser;
  liveStatus: LiveVaStatus;
  session: ShiftSession | null;
  accountsTotal: number;
  postsTotal: number;
  duplicateCount: number;
  hourly: HourlyBucket[];
}

export interface AdminDashboardResponse {
  date: string; // YYYY-MM-DD in Indian/Antananarivo
  todayDate: string; // current date in Indian/Antananarivo
  rows: DashboardVaRow[];
  serverTime: string;
}

// ---------- Step 5: Historique, Export CSV/Excel & Suppression admin ----------

export interface SessionHistoryItem {
  session: ShiftSession;
  accountsCount: number;
  duplicateAccountsCount: number;
  postsCount: number;
  accounts: CreatedAccount[];
  posts: PostEntry[];
}

export interface HistoryResponse {
  items: SessionHistoryItem[];
  serverTime: string;
}

export interface DeleteHistoryResponse {
  deletedSessions: number;
  deletedAccounts: number;
  deletedPosts: number;
}

