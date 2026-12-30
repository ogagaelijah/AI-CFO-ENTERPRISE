// frontend/src/context/AuthContext.jsx
// v4.8.0 — Login transition fix: establishSession sets user +
//          isAuthenticated immediately, plan fetches in background
//          and merges (plan failure never blocks/fails login).
//          isLoggingIn set inside register/login/login2FA/
//          loginWithToken with finally, so unauthorized guard and
//          ProtectedRoute can wait during transition.
// v4.7.0 — Phase M6-W: dispatches aicfo:auth-changed after every successful login
//          (register / login / login2FA / loginWithToken) so OfflineContext
//          runs boot sync immediately (industry standard: auth boundary signals,
//          sync owner reacts).
// v4.6.0 — Offline boot: cache user in localStorage, restore instantly on
//          refresh, verify /auth/me in background.
// v4.5.0-prod — Adds loginWithToken and ref-backed isLoggingIn for Google Auth stability.
// v4.3.0-prod — Adds login2FA method for handling the 2FA verification step.

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import {
  authApi,
  subscriptionApi,
  setUnauthorizedHandler,
  setStoredToken,
  getStoredToken,
  clearStoredToken,
} from '../services/api';
import { reportError, reportWarning } from '../services/telemetry';

const AuthContext = createContext();

const PLAN_CACHE_KEY = 'auth:plan-cache';
const PLAN_CACHE_TTL_MS = 5 * 60 * 1000;

// Cached user for offline boot / refresh.
const USER_CACHE_KEY = 'auth:user-cache';

const readUserCache = () => {
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.user || null;
  } catch {
    return null;
  }
};

const writeUserCache = (user) => {
  try {
    if (!user) return;
    localStorage.setItem(
      USER_CACHE_KEY,
      JSON.stringify({ ts: Date.now(), user })
    );
  } catch {
    /* storage unavailable — non-fatal */
  }
};

const clearUserCache = () => {
  try {
    localStorage.removeItem(USER_CACHE_KEY);
  } catch {
    /* noop */
  }
};

const readPlanCache = () => {
  try {
    const raw = sessionStorage.getItem(PLAN_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.ts || Date.now() - parsed.ts > PLAN_CACHE_TTL_MS) return null;
    return parsed.plan;
  } catch {
    return null;
  }
};

const writePlanCache = (plan) => {
  try {
    sessionStorage.setItem(
      PLAN_CACHE_KEY,
      JSON.stringify({ ts: Date.now(), plan })
    );
  } catch {
    /* storage unavailable — non-fatal */
  }
};

const clearPlanCache = () => {
  try {
    sessionStorage.removeItem(PLAN_CACHE_KEY);
  } catch {
    /* noop */
  }
};

// ★ v4.7.0 — notify OfflineContext (and any listener) that a session just started.
const notifyAuthChange = () => {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('aicfo:auth-changed'));
    }
  } catch {
    /* noop */
  }
};

const FALLBACK_PLAN = {
  id: 'basic',
  name: 'Basic',
  description: 'For small businesses getting organized',
  features: {},
  limits: {},
  pricing: null,
  status: 'none',
  billingCycle: null,
  isActive: false,
  isTrial: false,
  isReadOnly: true,
  daysRemaining: 0,
  trialEndDate: null,
  endDate: null,
};

const mergeBusinessFields = (userData, business) => {
  if (!userData) return userData;
  if (business) {
    if (business.id) userData.businessId = business.id;
    if (business.name) userData.businessName = business.name;
    if (business.industry) userData.industry = business.industry;
  }
  if (business?.role && !userData.role) {
    userData.role = business.role;
  }
  return userData;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  const [isLoggingIn, setIsLoggingInState] = useState(false);
  const isLoggingInRef = useRef(false);

  const setIsLoggingIn = useCallback((value) => {
    isLoggingInRef.current = value;
    setIsLoggingInState(value);
  }, []);

  const planFetchRef = useRef(null);

  const fetchPlan = useCallback(async ({ force = false } = {}) => {
    if (!force) {
      const cached = readPlanCache();
      if (cached) return cached;
    }

    if (planFetchRef.current) return planFetchRef.current;

    const promise = (async () => {
      try {
        const res = await subscriptionApi.getCurrent();

        if (res.data?.success && res.data.plan) {
          const plan = {
            id: res.data.plan.id,
            name: res.data.plan.name,
            description: res.data.plan.description,
            features: res.data.plan.features || {},
            limits: res.data.plan.limits || {},
            pricing: res.data.plan.pricing || null,
            status: res.data.status || 'none',
            billingCycle: res.data.billingCycle ?? null,
            isActive: res.data.isActive === true,
            isTrial: res.data.isTrial === true,
            isReadOnly: res.data.isReadOnly === true,
            daysRemaining: res.data.daysRemaining ?? 0,
            trialEndDate: res.data.trialEndDate ?? null,
            endDate: res.data.endDate ?? null,
          };
          writePlanCache(plan);
          return plan;
        }

        writePlanCache(FALLBACK_PLAN);
        return FALLBACK_PLAN;
      } catch (err) {
        const status = err.response?.status;

        if (status === 404) {
          writePlanCache(FALLBACK_PLAN);
          return FALLBACK_PLAN;
        }

        if (status === 401) {
          throw err;
        }

        reportError(err, { scope: 'AuthContext.fetchPlan' });

        const stale = (() => {
          try {
            const raw = sessionStorage.getItem(PLAN_CACHE_KEY);
            if (!raw) return null;
            return JSON.parse(raw)?.plan || null;
          } catch {
            return null;
          }
        })();

        if (stale) {
          reportWarning('Using stale plan cache after fetch error');
          return stale;
        }

        throw err;
      } finally {
        planFetchRef.current = null;
      }
    })();

    planFetchRef.current = promise;
    return promise;
  }, []);

  // ★ v4.8.0: Authenticate immediately, plan in background.
  const establishSession = useCallback(
    (userData) => {
      if (!userData.planData) {
        userData.planData = readPlanCache() || FALLBACK_PLAN;
      }
      setUser(userData);
      setIsAuthenticated(true);
      setIsLoading(false);
      writeUserCache(userData);
      notifyAuthChange();

      fetchPlan({ force: true })
        .then((planData) => {
          setUser((prev) => {
            if (!prev) return prev;
            const sameUser =
              (prev.id != null && userData.id != null && prev.id === userData.id) ||
              (prev.email && userData.email && prev.email === userData.email);
            if (!sameUser) return prev;
            const next = { ...prev, planData };
            writeUserCache(next);
            return next;
          });
        })
        .catch((err) => {
          reportWarning('Plan fetch failed after login; keeping cached/fallback plan', {
            message: err?.message,
          });
        });

      return userData;
    },
    [fetchPlan]
  );

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (isLoggingInRef.current) return;

      setUser(null);
      setIsAuthenticated(false);
      clearPlanCache();
      clearUserCache();
      clearStoredToken();
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const checkAuth = async () => {
      if (!getStoredToken()) {
        clearUserCache();
        if (!cancelled) setIsLoading(false);
        return;
      }

      const cachedUser = readUserCache();
      if (cachedUser && !cancelled) {
        setUser(cachedUser);
        setIsAuthenticated(true);
        setIsLoading(false);
      }

      try {
        const response = await authApi.getCurrentUser();
        if (cancelled) return;

        if (response.data?.user) {
          const userData = mergeBusinessFields(
            response.data.user,
            response.data.business
          );

          try {
            userData.planData = await fetchPlan();
          } catch (planErr) {
            if (planErr?.response?.status === 401) throw planErr;
            reportWarning('Plan fetch failed on bootstrap; using cached/fallback plan', {
              message: planErr?.message,
            });
            userData.planData = cachedUser?.planData || FALLBACK_PLAN;
          }
          if (cancelled) return;

          setUser(userData);
          setIsAuthenticated(true);
          writeUserCache(userData);
        }
      } catch (err) {
        if (err?.response?.status === 401) {
          clearStoredToken();
          clearUserCache();
          clearPlanCache();
          if (!cancelled) {
            setUser(null);
            setIsAuthenticated(false);
          }
        } else {
          reportError(err, { scope: 'AuthContext.bootstrap' });
          if (!cachedUser && !cancelled) {
            setUser(null);
            setIsAuthenticated(false);
          }
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    checkAuth();
    return () => {
      cancelled = true;
    };
  }, [fetchPlan]);

  const register = async (userData) => {
    setIsLoggingIn(true); // ★ v4.8.0
    try {
      const response = await authApi.register(userData);

      if (response.data?.token) {
        setStoredToken(response.data.token);
      }

      if (response.data?.user) {
        const newUser = mergeBusinessFields(
          response.data.user,
          response.data.business
        );

        if (response.data.trial) {
          newUser.planData = {
            id: response.data.trial.planId,
            name: response.data.trial.planName,
            description: '',
            features: {},
            limits: {},
            pricing: null,
            status: 'trial',
            billingCycle: 'trial',
            isActive: true,
            isTrial: true,
            isReadOnly: false,
            daysRemaining: response.data.trial.days,
            trialEndDate: response.data.trial.endDate,
            endDate: null,
          };
          writePlanCache(newUser.planData);
        }

        establishSession(newUser); // ★ v4.8.0
      }

      return response.data;
    } finally {
      setIsLoggingIn(false);
    }
  };

  const login = async (credentials) => {
    setIsLoggingIn(true); // ★ v4.8.0
    try {
      const response = await authApi.login(credentials);

      if (response.data?.token) {
        setStoredToken(response.data.token);
      }

      if (response.data?.user) {
        const userData = mergeBusinessFields(
          response.data.user,
          response.data.business
        );
        establishSession(userData); // ★ v4.8.0
      }

      return response.data;
    } finally {
      setIsLoggingIn(false);
    }
  };

  const login2FA = async (tempToken, code) => {
    setIsLoggingIn(true); // ★ v4.8.0
    try {
      const response = await authApi.login2FA(tempToken, code);

      if (response.data?.token) {
        setStoredToken(response.data.token);
      }

      if (response.data?.user) {
        const userData = mergeBusinessFields(
          response.data.user,
          response.data.business
        );
        establishSession(userData); // ★ v4.8.0
      }

      return response.data;
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Login With Token (for Google Auth)
  const loginWithToken = useCallback(
    async (token) => {
      setIsLoggingIn(true); // ★ v4.8.0
      try {
        setStoredToken(token);

        const response = await authApi.getCurrentUser();
        if (!response.data?.user) {
          throw new Error('Could not load user after login');
        }

        const userData = mergeBusinessFields(
          response.data.user,
          response.data.business
        );
        return establishSession(userData); // ★ v4.8.0
      } finally {
        setIsLoggingIn(false);
      }
    },
    [establishSession, setIsLoggingIn]
  );

  const logout = async () => {
    try {
      await authApi.logout();
    } catch (err) {
      reportWarning('Logout request failed', { message: err?.message });
    } finally {
      clearStoredToken();
      setUser(null);
      setIsAuthenticated(false);
      clearPlanCache();
      clearUserCache();
    }
  };

  const refreshPlan = useCallback(async () => {
    const planData = await fetchPlan({ force: true });
    setUser((prev) => {
      if (!prev) return prev;
      const next = { ...prev, planData };
      writeUserCache(next);
      return next;
    });
    return planData;
  }, [fetchPlan]);

  const refreshUser = useCallback(async () => {
    try {
      const response = await authApi.getCurrentUser();
      if (response.data?.user) {
        const userData = mergeBusinessFields(
          response.data.user,
          response.data.business
        );
        setUser((prev) => {
          const next = { ...prev, ...userData };
          writeUserCache(next);
          return next;
        });
        return userData;
      }
    } catch (err) {
      reportError(err, { scope: 'AuthContext.refreshUser' });
      throw err;
    }
  }, []);

  const value = {
    user,
    setUser,
    isLoading,
    isAuthenticated,
    register,
    login,
    login2FA,
    loginWithToken,
    logout,
    refreshPlan,
    refreshUser,
    isLoggingIn,
    setIsLoggingIn,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
};

export default AuthContext;