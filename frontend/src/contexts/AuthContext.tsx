import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode } from 'react';
import toast from 'react-hot-toast';
import { createSessionFetchInterceptor, verifySessionToken } from '../utils/sessionGuard';

interface User {
  id: string;
  nome: string;
  email: string;
  role: string;
  ativo: boolean;
  tenantId?: string;
  ultimoLogin?: string | null;
  criadoEm: string;
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (email: string, senha: string) => Promise<boolean>;
  logout: () => void;
  checkAuth: (overrideToken?: string | null) => Promise<boolean>;
  setUser: (user: User | null) => void;
  setToken: (token: string) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

const API_BASE_URL = '/api';
const CACHED_USER_KEY = 'ruptur_campaign_cached_user';

function readCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(CACHED_USER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.id === 'string') return parsed as User;
    }
  } catch {}
  return null;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [token, setTokenState] = useState<string | null>(() => localStorage.getItem('auth_token'));
  const [user, setUserState] = useState<User | null>(() =>
    localStorage.getItem('auth_token') ? readCachedUser() : null
  );
  const [isLoading, setIsLoading] = useState(true);

  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;
  const userRef = useRef<User | null>(user);
  userRef.current = user;
  const verifySeqRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const originalFetchRef = useRef<typeof fetch>(window.fetch.bind(window));

  const setUser = useCallback((nextUser: User | null) => {
    userRef.current = nextUser;
    setUserState(nextUser);
    try {
      if (nextUser) {
        localStorage.setItem(CACHED_USER_KEY, JSON.stringify(nextUser));
      } else {
        localStorage.removeItem(CACHED_USER_KEY);
      }
    } catch {}
  }, []);

  const setToken = useCallback((newToken: string) => {
    tokenRef.current = newToken;
    setTokenState(newToken);
    try {
      localStorage.setItem('auth_token', newToken);
    } catch {}
  }, []);

  const isAuthenticated = !!user && !!token;
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;

  const logout = useCallback((silent = false) => {
    verifySeqRef.current += 1;
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    tokenRef.current = null;
    userRef.current = null;
    setUserState(null);
    setTokenState(null);
    try {
      localStorage.removeItem('auth_token');
      localStorage.removeItem(CACHED_USER_KEY);
    } catch {}
    if (!silent) {
      toast.success('Logout realizado com sucesso!');
    }
  }, []);

  const logoutSilentRef = useRef(() => logout(true));
  logoutSilentRef.current = () => logout(true);

  const checkAuth = useCallback(async (overrideToken?: string | null): Promise<boolean> => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    const activeToken = overrideToken !== undefined ? overrideToken : tokenRef.current;
    if (!activeToken) {
      setIsLoading(false);
      return false;
    }

    const seq = ++verifySeqRef.current;
    const result = await verifySessionToken<User>(
      originalFetchRef.current,
      activeToken,
      API_BASE_URL
    );

    // Ignore stale verification responses superseded by a newer SSO token or logout
    if (seq !== verifySeqRef.current) {
      return Boolean(userRef.current && tokenRef.current);
    }

    if (result.status === 'valid') {
      if (result.refreshedToken) {
        setToken(result.refreshedToken);
      }
      setUser(result.user);
      setIsLoading(false);
      return true;
    }

    if (result.status === 'invalid') {
      logout(true);
      setIsLoading(false);
      return false;
    }

    // Transient backend/network failure: preserve token & cached user, retry in background
    const cached = userRef.current || readCachedUser();
    if (cached) {
      setUser(cached);
    }
    setIsLoading(false);
    retryTimerRef.current = setTimeout(() => {
      void checkAuth();
    }, 5000);
    return Boolean(cached);
  }, [logout, setToken, setUser]);

  const login = async (email: string, senha: string): Promise<boolean> => {
    try {
      setIsLoading(true);
      const response = await originalFetchRef.current(`${API_BASE_URL}/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, senha }),
      });

      const data = await response.json();

      if (!response.ok) {
        toast.error(data.message || 'Erro ao fazer login');
        return false;
      }

      const { token: newToken, user: userData } = data.data;
      verifySeqRef.current += 1;
      setToken(newToken);
      setUser(userData);

      toast.success('Login realizado com sucesso!');
      return true;
    } catch (error) {
      console.error('Erro no login:', error);
      toast.error('Erro de conexão. Tente novamente.');
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void checkAuth();
    const onSsoToken = (event: Event) => {
      const nextToken = (event as CustomEvent<{ token?: string }>).detail?.token;
      if (typeof nextToken === 'string' && nextToken) {
        setToken(nextToken);
        void checkAuth(nextToken);
      }
    };
    window.addEventListener('ruptur-sso-token', onSsoToken);
    return () => {
      window.removeEventListener('ruptur-sso-token', onSsoToken);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, [checkAuth, setToken]);

  useEffect(() => {
    const rawFetch = window.fetch.bind(window);
    originalFetchRef.current = rawFetch;
    window.fetch = createSessionFetchInterceptor({
      originalFetch: rawFetch,
      getIsAuthenticated: () => isAuthenticatedRef.current,
      getToken: () => tokenRef.current,
      onConfirmedInvalidSession: () => {
        console.log('Sessão expirada ou revogada pelo servidor, encerrando...');
        logoutSilentRef.current();
      },
      onRefreshedToken: (refreshed) => {
        setToken(refreshed);
      },
      apiBaseUrl: API_BASE_URL,
    });

    return () => {
      window.fetch = rawFetch;
    };
  }, [setToken]);

  const value: AuthContextType = {
    user,
    token,
    isAuthenticated,
    isLoading,
    login,
    logout: () => logout(false),
    checkAuth,
    setUser,
    setToken,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
