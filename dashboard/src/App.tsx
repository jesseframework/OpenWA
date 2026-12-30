import { useState, useEffect, useCallback, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { lazyWithRetry as lazy } from './utils/lazyWithRetry';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/Toast';
import { NumberCheckProvider } from './components/NumberCheckProvider';
import { useRole } from './hooks/useRole';
import { RoleProvider } from './components/RoleProvider';
import { ErrorBoundary } from './components/ErrorBoundary';
import { API_BASE_URL } from './services/api';
import { clearActorState, isUserRole, resolveStartupValidation } from './utils/authLifecycle';
import './App.css';

const Login = lazy(() => import('./pages/Login').then(m => ({ default: m.Login })));
const Dashboard = lazy(() => import('./pages/Dashboard').then(m => ({ default: m.Dashboard })));
const Sessions = lazy(() => import('./pages/Sessions').then(m => ({ default: m.Sessions })));
const Chats = lazy(() => import('./pages/Chats').then(m => ({ default: m.Chats })));
const Webhooks = lazy(() => import('./pages/Webhooks').then(m => ({ default: m.Webhooks })));
const Templates = lazy(() => import('./pages/Templates').then(m => ({ default: m.Templates })));
const Logs = lazy(() => import('./pages/Logs').then(m => ({ default: m.Logs })));
const ApiKeys = lazy(() => import('./pages/ApiKeys').then(m => ({ default: m.ApiKeys })));
const Tenants = lazy(() => import('./pages/Tenants').then(m => ({ default: m.Tenants })));
const MessageTester = lazy(() => import('./pages/MessageTester').then(m => ({ default: m.MessageTester })));
const NumberChecker = lazy(() => import('./pages/NumberChecker').then(m => ({ default: m.NumberChecker })));
const Infrastructure = lazy(() => import('./pages/Infrastructure').then(m => ({ default: m.Infrastructure })));
const Plugins = lazy(() => import('./pages/Plugins'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
  },
});

/**
 * Remove the one-time "Sign in with WorkHub" return params from the address bar so a refresh or Back
 * never replays a spent handoff or re-shows a stale error. Keeps the path and hash intact.
 */
function stripWorkhubParams(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('workhub') && !url.searchParams.has('workhub_error')) return;
    url.searchParams.delete('workhub');
    url.searchParams.delete('workhub_error');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch {
    /* ignore — the address bar is cosmetic here */
  }
}

function AppContent() {
  // Capture the key ONCE at mount. Read live per render, the null→key transition when
  // handleLogin stores a fresh key would re-fire the startup re-validation effect below and
  // double the /auth/validate request on every sign-in — the effect is for genuine page
  // refreshes with a saved key only.
  const [savedKey] = useState(() => sessionStorage.getItem('openwa_api_key'));
  const [isAuthenticated, setIsAuthenticated] = useState(!!savedKey);
  const [, setApiKey] = useState(savedKey || '');
  // True while we redeem a "Sign in with WorkHub" handoff (?workhub=…), so the login page does not
  // flash before the key lands. Starts true only when the callback actually returned a handoff.
  const [claiming, setClaiming] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).has('workhub');
    } catch {
      return false;
    }
  });
  const { setRole, role, setEngineType, setScoped, scoped, setTenant } = useRole();

  const handleLogin = (key: string, validatedRole?: string, engineType?: string, scoped = false, tenant = false) => {
    setApiKey(key);
    sessionStorage.setItem('openwa_api_key', key);

    // The login page's validate response already carried the role, so no second /auth/validate
    // round-trip is needed here. An absent or unrecognized role falls back to viewer, the
    // least-privileged default.
    setRole(isUserRole(validatedRole) ? validatedRole : 'viewer');
    setEngineType(engineType ?? null);
    setScoped(scoped);
    setTenant(tenant);

    setIsAuthenticated(true);
  };

  const handleLogout = useCallback(() => {
    setApiKey('');
    setIsAuthenticated(false);
    setRole(null);
    setEngineType(null);
    setScoped(false);
    setTenant(false);
    sessionStorage.removeItem('openwa_api_key');
    // Wipe the React Query cache too: it is keyed by resource, not actor, so without a full
    // clear a logout → login in the same tab with a different key/scope shows the previous
    // actor's sessions/messages/apiKeys/audit rows.
    clearActorState(queryClient);
  }, [setRole, setEngineType, setScoped, setTenant]);

  // Re-validate and refresh the role on mount if already authenticated
  useEffect(() => {
    if (!savedKey) return;

    fetch(`${API_BASE_URL}/auth/validate`, {
      method: 'POST',
      headers: { 'X-API-Key': savedKey },
    })
      .then(async res => {
        const decision = resolveStartupValidation(res.status, await res.json().catch(() => null));
        // Nothing cancels this request on logout. If the user has since signed out, or back in with
        // another key, the answer is about a key no longer in use: applying it would hand the new
        // session the old key's role, or log it out over the old key's 401.
        if (sessionStorage.getItem('openwa_api_key') !== savedKey) return;
        if (decision.action === 'logout') {
          handleLogout();
        } else if (decision.action === 'role') {
          setRole(decision.role);
          setScoped(decision.scoped);
          setTenant(decision.tenant);
          if (decision.engineType) setEngineType(decision.engineType);
        }
      })
      .catch(() => {
        // Network failure (API unreachable): keep the cached role so a transient outage at
        // page load doesn't eject the user — an explicit 401/403 above still logs out.
      });
  }, [savedKey, setRole, setEngineType, setScoped, setTenant, handleLogout]);

  // Redeem a "Sign in with WorkHub" handoff: the callback redirected the browser back to the SPA with
  // ?workhub=<one-time id>. POST it to /connect/claim for the minted key, validate it to learn the
  // role (exactly as the manual key path does), then sign in. Runs once at mount; the params are
  // stripped immediately so a refresh never replays a spent handoff.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const handoff = params.get('workhub');
    if (!handoff) {
      stripWorkhubParams(); // clears a lone ?workhub_error after the login page has read it
      return;
    }
    stripWorkhubParams();
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/connect/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ handoff }),
        });
        if (alive && res.ok) {
          const { apiKey } = (await res.json().catch(() => ({}))) as { apiKey?: string };
          if (apiKey) {
            const v = await fetch(`${API_BASE_URL}/auth/validate`, {
              method: 'POST',
              headers: { 'X-API-Key': apiKey },
            });
            const data: { role?: string; engineType?: unknown; scoped?: unknown; tenant?: unknown } = v.ok
              ? await v.json().catch(() => ({}))
              : {};
            if (!alive) return;
            handleLogin(
              apiKey,
              data.role,
              typeof data.engineType === 'string' ? data.engineType : undefined,
              data.scoped === true,
              data.tenant === true,
            );
            return;
          }
        }
      } catch {
        /* fall through to the login page */
      }
      if (alive) setClaiming(false); // a stale/used handoff: just show the login page
    })();
    return () => {
      alive = false;
    };
    // Mount-only: the handoff is read from the URL present at first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadingFallback = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh' }}>
      <Loader2 className="animate-spin" size={32} />
    </div>
  );

  if (claiming) {
    return loadingFallback;
  }

  if (!isAuthenticated) {
    return (
      <Suspense fallback={loadingFallback}>
        <Login onLogin={handleLogin} />
      </Suspense>
    );
  }

  return (
    <ToastProvider>
      {/* Above the routes, so a bulk Number Checker run survives leaving its page; a logout unmounts it. */}
      <NumberCheckProvider>
        <BrowserRouter>
          <Suspense fallback={loadingFallback}>
            <Routes>
              <Route path="/" element={<Layout onLogout={handleLogout} userRole={role} />}>
                <Route index element={<Dashboard />} />
                <Route path="sessions" element={<Sessions />} />
                <Route path="chats" element={<Chats />} />
                <Route path="number-checker" element={<NumberChecker />} />
                <Route path="webhooks" element={<Webhooks />} />
                <Route path="templates" element={<Templates />} />
                {role === 'admin' && !scoped && <Route path="api-keys" element={<ApiKeys />} />}
                {role === 'admin' && !scoped && <Route path="tenants" element={<Tenants />} />}
                {role === 'admin' && <Route path="logs" element={<Logs />} />}
                <Route path="message-tester" element={<MessageTester />} />
                {role === 'admin' && !scoped && <Route path="infrastructure" element={<Infrastructure />} />}
                {role === 'admin' && !scoped && <Route path="plugins" element={<Plugins />} />}
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Routes>
          </Suspense>
        </BrowserRouter>
      </NumberCheckProvider>
    </ToastProvider>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <RoleProvider>
          <AppContent />
        </RoleProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
