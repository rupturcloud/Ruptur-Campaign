export type VerifySessionResult<TUser = any> =
  | { status: 'valid'; user: TUser; refreshedToken?: string }
  | { status: 'invalid' }
  | { status: 'transient_error' };

export async function verifySessionToken<TUser = any>(
  fetcher: typeof fetch,
  token: string,
  apiBaseUrl = '/api'
): Promise<VerifySessionResult<TUser>> {
  try {
    const response = await fetcher(`${apiBaseUrl}/auth/verify`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });

    if (response.status === 401 || response.status === 403) {
      return { status: 'invalid' };
    }

    if (!response.ok) {
      return { status: 'transient_error' };
    }

    const payload = await response.json().catch(() => null);
    if (!payload?.data?.user) {
      return { status: 'transient_error' };
    }

    return {
      status: 'valid',
      user: payload.data.user as TUser,
      refreshedToken:
        typeof payload.data.refreshedToken === 'string' && payload.data.refreshedToken
          ? payload.data.refreshedToken
          : undefined,
    };
  } catch {
    return { status: 'transient_error' };
  }
}

export function shouldSkipSessionIntercept(url: string): boolean {
  if (!url.includes('/api/')) return true;
  if (
    url.includes('/api/auth/login') ||
    url.includes('/api/auth/mega-sso') ||
    url.includes('/api/http-proxy/')
  ) {
    return true;
  }
  return false;
}

export interface SessionInterceptorOptions {
  originalFetch: typeof fetch;
  getIsAuthenticated: () => boolean;
  getToken: () => string | null;
  onConfirmedInvalidSession: () => void;
  onRefreshedToken?: (token: string) => void;
  apiBaseUrl?: string;
}

export function createSessionFetchInterceptor(options: SessionInterceptorOptions): typeof fetch {
  const {
    originalFetch,
    getIsAuthenticated,
    getToken,
    onConfirmedInvalidSession,
    onRefreshedToken,
    apiBaseUrl = '/api',
  } = options;

  let inflightVerify: Promise<void> | null = null;

  return async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const response = await originalFetch(...args);
    const rawUrl = typeof args[0] === 'string' ? args[0] : args[0] instanceof Request ? args[0].url : String(args[0] || '');

    if (response.status !== 401 || !getIsAuthenticated() || shouldSkipSessionIntercept(rawUrl)) {
      return response;
    }

    if (rawUrl.includes('/api/auth/verify')) {
      onConfirmedInvalidSession();
      return response;
    }

    const currentToken = getToken();
    if (!currentToken) {
      onConfirmedInvalidSession();
      return response;
    }

    if (!inflightVerify) {
      inflightVerify = (async () => {
        const result = await verifySessionToken(originalFetch, currentToken, apiBaseUrl);
        if (result.status === 'invalid') {
          onConfirmedInvalidSession();
        } else if (result.status === 'valid' && result.refreshedToken && onRefreshedToken) {
          onRefreshedToken(result.refreshedToken);
        }
      })().finally(() => {
        inflightVerify = null;
      });
    }

    await inflightVerify;
    return response;
  };
}
