import { type Session, getSession, loginSession, logoutSession, SESSION_EXPIRED_EVENT } from './api';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

export type AuthUser = Session & {
  name: string;
};

type AuthContextValue = {
  user: AuthUser | null;
  offlineDemo: boolean;
  openOfflineDemo: () => void;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
};

function sessionUser({ email, role }: Session): AuthUser {
  const name = (email.split('@')[0] ?? '')
    .split(/[._-]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return { email, role, name: name || email };
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [offlineDemo, setOfflineDemo] = useState(false);
  const [loading, setLoading] = useState(true);
  const openOfflineDemo = useCallback(() => setOfflineDemo(true), []);

  useEffect(() => {
    const controller = new AbortController();
    try {
      sessionStorage.removeItem('sb100.access');
      sessionStorage.removeItem('sb100.auth');
      localStorage.removeItem('sb100.auth');
    } catch {
      // Browser storage may be disabled.
    }
    getSession(AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]))
      .then(session => { if (!controller.signal.aborted) setUser(sessionUser(session)); })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });

    const expire = () => setUser(null);
    window.addEventListener(SESSION_EXPIRED_EVENT, expire);
    return () => {
      controller.abort();
      window.removeEventListener(SESSION_EXPIRED_EVENT, expire);
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const session = await loginSession(email, password);
    setUser(sessionUser(session));
    setOfflineDemo(false);
  }, []);

  const signOut = useCallback(async () => {
    if (!offlineDemo) await logoutSession();
    setUser(null);
    setOfflineDemo(false);
  }, [offlineDemo]);

  if (loading) return <p role="status" className="p-6">Verificando sessão…</p>;

  return (
    <AuthContext.Provider value={{ user, offlineDemo, openOfflineDemo, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside an AuthProvider');
  return context;
}
