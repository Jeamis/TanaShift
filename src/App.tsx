import { useCallback, useEffect, useState } from 'react';
import {
  Clock,
  FileText,
  History,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  PackageCheck,
  Users,
  X,
} from 'lucide-react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { api, ApiError } from './lib/api.ts';
import { auth, db, handleFirestoreError, OperationType } from './lib/firebase.ts';
import type { AuditLogEntry, SafeUser } from '../shared/types.ts';
import { AuthScreen } from './components/AuthScreen.tsx';
import { ClockTana } from './components/ClockTana.tsx';
import { AdminLiveDashboard } from './components/AdminLiveDashboard.tsx';
import { AdminTeamPanel } from './components/AdminTeamPanel.tsx';
import { AdminSessionsPanel } from './components/AdminSessionsPanel.tsx';
import { AdminProductionPanel } from './components/AdminProductionPanel.tsx';
import { HistoryPanel } from './components/HistoryPanel.tsx';
import { VaPointagePanel } from './components/VaPointagePanel.tsx';
import { AccountSecurityModal } from './components/AccountSecurityModal.tsx';

type AdminSection = 'dashboard' | 'sessions' | 'production' | 'historique' | 'equipe' | 'journal';
type VaSection = 'pointage' | 'historique';

export default function App() {
  const [loading, setLoading] = useState(true);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [currentUser, setCurrentUser] = useState<SafeUser | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [adminSection, setAdminSection] = useState<AdminSection>('dashboard');
  const [vaSection, setVaSection] = useState<VaSection>('pointage');
  const [users, setUsers] = useState<SafeUser[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [unclosedCount, setUnclosedCount] = useState(0);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [sessionRefreshSignal, setSessionRefreshSignal] = useState(0);
  const [productionRefreshSignal, setProductionRefreshSignal] = useState(0);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [pwModalOpen, setPwModalOpen] = useState(false);

  const syncServerTime = useCallback((serverTimeIso: string) => {
    const parsed = Date.parse(serverTimeIso);
    if (!Number.isNaN(parsed)) {
      setServerOffsetMs(parsed - Date.now());
    }
  }, []);

  const refreshAdminData = useCallback(async () => {
    const [usersRes, logsRes, sessionsRes, prodRes] = await Promise.all([
      api.listUsers(),
      api.listAuditLogs(),
      api.listAdminSessions(),
      api.getAdminProduction(),
    ]);
    setUsers(usersRes.users);
    setAuditLogs(logsRes.logs);
    setUnclosedCount(sessionsRes.unclosedCount);
    setDuplicateCount(prodRes.duplicateAccountCount);
    syncServerTime(usersRes.serverTime);
  }, [syncServerTime]);

  // Auth Readiness Gate via Firebase Auth onAuthStateChanged
  useEffect(() => {
    let active = true;
    api
      .getBootstrapStatus()
      .then((status) => {
        if (!active) return;
        setNeedsAdminSetup(status.needsAdminSetup);
        syncServerTime(status.serverTime);
      })
      .catch(() => {});

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!active) return;
      if (!fbUser) {
        setCurrentUser(null);
        setUsers([]);
        setAuditLogs([]);
        setUnclosedCount(0);
        setDuplicateCount(0);
        setLoading(false);
        return;
      }
      try {
        const me = await api.me();
        if (!active) return;
        setCurrentUser(me.user);
        syncServerTime(me.serverTime);
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.status === 403) {
          setAuthNotice(err.message);
        }
        await signOut(auth).catch(() => {});
        setCurrentUser(null);
      } finally {
        if (active) setLoading(false);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [syncServerTime]);

  // Load admin data when authenticated as admin
  useEffect(() => {
    if (!currentUser || currentUser.role !== 'admin') return;
    refreshAdminData().catch((err) => {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setCurrentUser(null);
        setAuthNotice(err.message);
      }
    });
  }, [currentUser, refreshAdminData]);

  // Real-time Firestore onSnapshot listeners (replaces SSE)
  const uid = currentUser?.id ?? null;
  const userRole = currentUser?.role ?? null;
  useEffect(() => {
    if (!uid || !userRole) return;
    const unsubscribers: Array<() => void> = [];

    // Watch own user profile so deactivation immediately signs the user out
    const userPath = `users/${uid}`;
    unsubscribers.push(
      onSnapshot(
        doc(db, 'users', uid),
        (snap) => {
          if (!snap.exists()) return;
          const data = snap.data() as Record<string, unknown>;
          if (data.active === false) {
            signOut(auth).catch(() => {});
            setCurrentUser(null);
            setAuthNotice('Votre compte a été désactivé par l’administrateur.');
          }
        },
        (error) => {
          handleFirestoreError(error, OperationType.GET, userPath);
        }
      )
    );

    if (userRole === 'admin') {
      let usersInitial = true;
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'users'), limit(100)),
          () => {
            if (usersInitial) {
              usersInitial = false;
              return;
            }
            refreshAdminData().catch(() => {});
          },
          (error) => {
            handleFirestoreError(error, OperationType.LIST, 'users');
          }
        )
      );
      let sessionsInitial = true;
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'sessions'), limit(150)),
          () => {
            if (sessionsInitial) {
              sessionsInitial = false;
              return;
            }
            setSessionRefreshSignal((n) => n + 1);
            api.listAuditLogs().then((r) => setAuditLogs(r.logs)).catch(() => {});
          },
          (error) => {
            handleFirestoreError(error, OperationType.LIST, 'sessions');
          }
        )
      );
      let accInitial = true;
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'createdAccounts'), limit(200)),
          () => {
            if (accInitial) {
              accInitial = false;
              return;
            }
            setProductionRefreshSignal((n) => n + 1);
          },
          (error) => {
            handleFirestoreError(error, OperationType.LIST, 'createdAccounts');
          }
        )
      );
      let postInitial = true;
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'postEntries'), limit(200)),
          () => {
            if (postInitial) {
              postInitial = false;
              return;
            }
            setProductionRefreshSignal((n) => n + 1);
          },
          (error) => {
            handleFirestoreError(error, OperationType.LIST, 'postEntries');
          }
        )
      );
    } else {
      let sInit = true;
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'sessions'), where('userId', '==', uid), limit(30)),
          () => {
            if (sInit) {
              sInit = false;
              return;
            }
            setSessionRefreshSignal((n) => n + 1);
          },
          (error) => {
            handleFirestoreError(error, OperationType.LIST, 'sessions');
          }
        )
      );
      let aInit = true;
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'createdAccounts'), where('userId', '==', uid), limit(100)),
          () => {
            if (aInit) {
              aInit = false;
              return;
            }
            setProductionRefreshSignal((n) => n + 1);
          },
          (error) => {
            handleFirestoreError(error, OperationType.LIST, 'createdAccounts');
          }
        )
      );
      let pInit = true;
      unsubscribers.push(
        onSnapshot(
          query(collection(db, 'postEntries'), where('userId', '==', uid), limit(100)),
          () => {
            if (pInit) {
              pInit = false;
              return;
            }
            setProductionRefreshSignal((n) => n + 1);
          },
          (error) => {
            handleFirestoreError(error, OperationType.LIST, 'postEntries');
          }
        )
      );
    }

    return () => {
      for (const unsub of unsubscribers) unsub();
    };
  }, [uid, userRole, refreshAdminData]);

  async function handleLogout() {
    try {
      await api.logout();
    } finally {
      setCurrentUser(null);
      setUsers([]);
      setAuditLogs([]);
      setUnclosedCount(0);
      setAuthNotice(null);
      setMobileMenuOpen(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <p className="text-sm text-slate-500">Chargement de TanaShift…</p>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <AuthScreen
        needsAdminSetup={needsAdminSetup}
        serverOffsetMs={serverOffsetMs}
        notice={authNotice}
        onAuthenticated={(user, serverTime) => {
          setNeedsAdminSetup(false);
          setAuthNotice(null);
          setCurrentUser(user);
          syncServerTime(serverTime);
        }}
      />
    );
  }

  const isAdmin = currentUser.role === 'admin';
  const adminTitle =
    adminSection === 'dashboard'
      ? 'Tableau de bord'
      : adminSection === 'sessions'
      ? 'Sessions & pointages'
      : adminSection === 'production'
      ? 'Production & retours'
      : adminSection === 'historique'
      ? 'Historique & exports'
      : adminSection === 'equipe'
      ? 'Équipe & accès'
      : 'Journal d’audit';

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-white border-r border-slate-200 min-h-screen sticky top-0 h-screen">
        <div className="h-16 px-5 flex items-center border-b border-slate-200">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            TanaShift
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {isAdmin ? (
            <>
              <button
                type="button"
                onClick={() => setAdminSection('dashboard')}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 transition-colors ${
                  adminSection === 'dashboard'
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <LayoutDashboard className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Tableau de bord</span>
              </button>
              <button
                type="button"
                onClick={() => setAdminSection('sessions')}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2 transition-colors ${
                  adminSection === 'sessions'
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Sessions & pointages</span>
                </span>
                {unclosedCount > 0 && (
                  <span className="font-mono text-xs font-semibold tabular-nums text-red-700 shrink-0">
                    {unclosedCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setAdminSection('production')}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2 transition-colors ${
                  adminSection === 'production'
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <PackageCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Production & retours</span>
                </span>
                {duplicateCount > 0 && (
                  <span className="font-mono text-xs font-semibold tabular-nums text-amber-700 shrink-0">
                    {duplicateCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setAdminSection('historique')}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 transition-colors ${
                  adminSection === 'historique'
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <History className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Historique & exports</span>
              </button>
              <button
                type="button"
                onClick={() => setAdminSection('equipe')}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 transition-colors ${
                  adminSection === 'equipe'
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Users className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Équipe & accès</span>
              </button>
              <button
                type="button"
                onClick={() => setAdminSection('journal')}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 transition-colors ${
                  adminSection === 'journal'
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <FileText className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Journal d’audit</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setVaSection('pointage')}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 transition-colors ${
                  vaSection === 'pointage'
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Mon pointage</span>
              </button>
              <button
                type="button"
                onClick={() => setVaSection('historique')}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 transition-colors ${
                  vaSection === 'historique'
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <History className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Mon historique</span>
              </button>
            </>
          )}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="px-1">
            <p className="text-sm font-semibold text-slate-900 truncate">{currentUser.name}</p>
            <p className="text-xs text-slate-500 truncate">
              {isAdmin ? 'Administrateur' : 'Assistant virtuel'} · {currentUser.email}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => setPwModalOpen(true)}
              className="w-full h-9 px-2.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 flex items-center gap-2"
            >
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Mon mot de passe</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="w-full h-9 px-2.5 rounded-lg text-xs font-medium text-red-700 hover:bg-red-50 flex items-center gap-2"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Se déconnecter</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-72 max-w-[82vw] bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="text-lg font-bold tracking-tight text-slate-900">TanaShift</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Fermer le menu"
                className="h-10 w-10 rounded-lg flex items-center justify-center text-slate-600 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {isAdmin ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setAdminSection('dashboard');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-11 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 ${
                      adminSection === 'dashboard'
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <LayoutDashboard className="w-4 h-4" />
                    <span>Tableau de bord</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAdminSection('sessions');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-11 px-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2 ${
                      adminSection === 'sessions'
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Clock className="w-4 h-4" />
                      <span>Sessions & pointages</span>
                    </span>
                    {unclosedCount > 0 && (
                      <span className="font-mono text-xs font-semibold tabular-nums text-red-700">
                        {unclosedCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAdminSection('production');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-11 px-3 rounded-lg text-sm font-medium flex items-center justify-between gap-2 ${
                      adminSection === 'production'
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <PackageCheck className="w-4 h-4" />
                      <span>Production & retours</span>
                    </span>
                    {duplicateCount > 0 && (
                      <span className="font-mono text-xs font-semibold tabular-nums text-amber-700">
                        {duplicateCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAdminSection('historique');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-11 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 ${
                      adminSection === 'historique'
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <History className="w-4 h-4" />
                    <span>Historique & exports</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAdminSection('equipe');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-11 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 ${
                      adminSection === 'equipe'
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Users className="w-4 h-4" />
                    <span>Équipe & accès</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAdminSection('journal');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-11 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 ${
                      adminSection === 'journal'
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <FileText className="w-4 h-4" />
                    <span>Journal d’audit</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setVaSection('pointage');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-11 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 ${
                      vaSection === 'pointage'
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Clock className="w-4 h-4" />
                    <span>Mon pointage</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setVaSection('historique');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-11 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 ${
                      vaSection === 'historique'
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <History className="w-4 h-4" />
                    <span>Mon historique</span>
                  </button>
                </>
              )}
            </nav>
            <div className="p-4 border-t border-slate-200 space-y-2">
              <p className="text-sm font-semibold text-slate-900">{currentUser.name}</p>
              <p className="text-xs text-slate-500">
                {isAdmin ? 'Administrateur' : 'Assistant virtuel'} · {currentUser.email}
              </p>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setPwModalOpen(true);
                }}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 flex items-center gap-2"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Mon mot de passe</span>
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full h-10 px-3 rounded-lg border border-red-200 text-xs font-medium text-red-700 flex items-center gap-2"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Se déconnecter</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 px-4 sm:px-6 lg:px-8 bg-white border-b border-slate-200 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Ouvrir le menu"
              className="lg:hidden h-10 w-10 -ml-2 rounded-lg flex items-center justify-center text-slate-700 hover:bg-slate-100 shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm text-slate-600 truncate">
              <span className="font-medium text-slate-900">
                {isAdmin ? 'Management' : 'Espace VA'}
              </span>
              <span aria-hidden="true" className="mx-2 text-slate-300">
                /
              </span>
              <span>
                {isAdmin
                  ? adminTitle
                  : vaSection === 'pointage'
                  ? 'Mon pointage'
                  : 'Mon historique'}
              </span>
            </div>
          </div>

          <div className="hidden sm:block">
            <ClockTana serverOffsetMs={serverOffsetMs} />
          </div>
          <div className="sm:hidden">
            <ClockTana serverOffsetMs={serverOffsetMs} compact />
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-7xl w-full mx-auto">
          {isAdmin ? (
            adminSection === 'dashboard' ? (
              <AdminLiveDashboard
                serverOffsetMs={serverOffsetMs}
                refreshSignal={sessionRefreshSignal + productionRefreshSignal}
                onSyncServerTime={syncServerTime}
                onTargetsUpdated={refreshAdminData}
              />
            ) : adminSection === 'sessions' ? (
              <AdminSessionsPanel
                users={users}
                serverOffsetMs={serverOffsetMs}
                refreshSignal={sessionRefreshSignal}
                onSyncServerTime={syncServerTime}
                onUnclosedCountChange={setUnclosedCount}
              />
            ) : adminSection === 'production' ? (
              <AdminProductionPanel
                users={users}
                refreshSignal={productionRefreshSignal}
                onDuplicateCountChange={setDuplicateCount}
              />
            ) : adminSection === 'historique' ? (
              <HistoryPanel
                mode="admin"
                users={users}
                serverOffsetMs={serverOffsetMs}
                refreshSignal={sessionRefreshSignal + productionRefreshSignal}
                onSyncServerTime={syncServerTime}
                onAfterDelete={refreshAdminData}
              />
            ) : (
              <AdminTeamPanel
                currentUser={currentUser}
                users={users}
                auditLogs={auditLogs}
                activeSection={adminSection}
                onRefresh={refreshAdminData}
              />
            )
          ) : vaSection === 'historique' ? (
            <HistoryPanel
              mode="va"
              serverOffsetMs={serverOffsetMs}
              refreshSignal={sessionRefreshSignal + productionRefreshSignal}
              onSyncServerTime={syncServerTime}
            />
          ) : (
            <VaPointagePanel
              user={currentUser}
              serverOffsetMs={serverOffsetMs}
              refreshSignal={sessionRefreshSignal}
              productionRefreshSignal={productionRefreshSignal}
              onSyncServerTime={syncServerTime}
            />
          )}
        </main>
      </div>

      <AccountSecurityModal open={pwModalOpen} onClose={() => setPwModalOpen(false)} />
    </div>
  );
}
