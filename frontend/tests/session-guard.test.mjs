import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire('/ruptur/saas/frontend/package.json');
const ts = require('/ruptur/saas/frontend/node_modules/typescript');

function loadSessionGuard() {
  const source = fs.readFileSync('/root/ruptur-campaign/frontend/src/utils/sessionGuard.ts', 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(transpiled, { module: mod, exports: mod.exports });
  return mod.exports;
}

test('sessionGuard: 401 on sub-route does NOT logout when /api/auth/verify returns 200; 502 on verify preserves token; 401 on verify logs out', async () => {
  const { createSessionFetchInterceptor, verifySessionToken } = loadSessionGuard();

  let verifyStatus = 200;
  let verifyCalls = 0;
  let logoutCount = 0;
  let refreshedTokens = [];
  let token = 'active-jwt';

  const originalFetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/auth/verify')) {
      verifyCalls += 1;
      if (verifyStatus === 502) return { ok: false, status: 502, json: async () => ({}) };
      if (verifyStatus === 401) return { ok: false, status: 401, json: async () => ({ success: false }) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { user: { id: 'u1' }, refreshedToken: 'refreshed-jwt' } }),
      };
    }
    if (u.includes('/api/waha/sync') || u.includes('/api/http-proxy/test') || u.includes('/api/campaigns')) {
      return { ok: false, status: 401, json: async () => ({ error: 'upstream 401' }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const wrappedFetch = createSessionFetchInterceptor({
    originalFetch,
    getIsAuthenticated: () => Boolean(token),
    getToken: () => token,
    onConfirmedInvalidSession: () => {
      logoutCount += 1;
      token = null;
    },
    onRefreshedToken: t => {
      refreshedTokens.push(t);
      token = t;
    },
  });

  // 1. Burst of sub-route 401s while /api/auth/verify is 200 must deduplicate verify & NOT logout
  await Promise.all([
    wrappedFetch('/api/waha/sync'),
    wrappedFetch('/api/campaigns'),
    wrappedFetch('/api/http-proxy/test'),
  ]);
  assert.equal(logoutCount, 0);
  assert.equal(verifyCalls, 1);
  assert.deepEqual(refreshedTokens, ['refreshed-jwt']);
  assert.equal(token, 'refreshed-jwt');

  // 2. 502 Bad Gateway on /api/auth/verify must return transient_error and NOT logout
  verifyStatus = 502;
  const res502 = await verifySessionToken(originalFetch, token);
  assert.equal(res502.status, 'transient_error');
  assert.equal(logoutCount, 0);

  // 3. Confirmed 401 on /api/auth/verify must log out
  verifyStatus = 401;
  await wrappedFetch('/api/campaigns');
  assert.equal(logoutCount, 1);
  assert.equal(token, null);
});

test('AuthContext, TenantContext, App.tsx and authMiddleware wire sessionGuard and non-401 tenant recovery', () => {
  const authCtx = fs.readFileSync('/root/ruptur-campaign/frontend/src/contexts/AuthContext.tsx', 'utf8');
  const appTsx = fs.readFileSync('/root/ruptur-campaign/frontend/src/App.tsx', 'utf8');
  const tenantCtx = fs.readFileSync('/root/ruptur-campaign/frontend/src/contexts/TenantContext.tsx', 'utf8');
  const mw = fs.readFileSync('/root/ruptur-campaign/backend/src/middleware/auth.ts', 'utf8');

  assert.match(authCtx, /createSessionFetchInterceptor/);
  assert.match(authCtx, /verifySessionToken/);
  assert.match(authCtx, /ruptur-sso-token/);
  const megaSsoSlice = appTsx.slice(appTsx.indexOf('receiveMegaSso'), appTsx.indexOf('receiveMegaSso') + 600);
  assert.doesNotMatch(megaSsoSlice, /window\.location\.reload\(\)/);
  const loadTenantsSlice = tenantCtx.slice(tenantCtx.indexOf('const loadTenants'), tenantCtx.indexOf('const refreshTenants'));
  assert.doesNotMatch(loadTenantsSlice, /authenticatedFetch\(['"]\/api\/tenants['"]\)/);
  assert.match(mw, /INVALID_TENANT_CONTEXT/);
  assert.doesNotMatch(
    mw,
    /if\s*\(!tenant\)\s*\{\s*res\.status\(401\)\.json\(\{\s*success:\s*false,\s*message:\s*['"]Tenant não encontrado ou inativo['"]/s
  );
});
