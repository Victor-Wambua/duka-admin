import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { can as canRole } from '@shared/permissions.js';
import type { Permission } from '@shared/permissions.js';
import type { Role } from '@shared/constants.js';
import { api, post, setCsrf, UNAUTHORIZED_EVENT } from './lib/api';

export interface User {
  id: number;
  name: string;
  role: Role;
}
interface Session {
  user: User;
  csrfToken: string;
}
interface AuthState {
  user: User | null;
  ready: boolean;
  can: (p: Permission) => boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    api<Session>('/auth/me')
      .then((s) => {
        setCsrf(s.csrfToken);
        setUser(s.user);
      })
      .catch(() => setUser(null))
      .finally(() => setReady(true));
    const off = () => setUser(null);
    window.addEventListener(UNAUTHORIZED_EVENT, off);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, off);
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const s = await post<Session>('/auth/login', { username, password });
    setCsrf(s.csrfToken);
    setUser(s.user);
    window.location.hash = s.user.role === 'packer' ? '/packing' : '/';
  }, []);

  const logout = useCallback(async () => {
    await post('/auth/logout').catch(() => undefined);
    setCsrf('');
    setUser(null);
  }, []);

  const value = useMemo<AuthState>(
    () => ({ user, ready, login, logout, can: (p) => (user ? canRole(user.role, p) : false) }),
    [user, ready, login, logout],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
