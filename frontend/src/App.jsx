// frontend/src/App.jsx
// v3.5.0 — Adds lazyWithRetry (one retry on chunk import failure) and
//          ChunkErrorBoundary so a failed lazy load after deploy/offline
//          shows a reload prompt instead of a blank screen.
// v3.4.0 — Phase M6-W: wrap tree in OfflineProvider; retire in-App sync effect.
//          Sync ownership (boot + online + retry + foreground + token guard)
//          now lives in OfflineContext (industry standard). App stays thin.
// v3.3.1 — Adds getStoredToken guard so sync only runs when logged in, prevents 401 spam on public pages.
// v3.3.0 — Adds offline sync listener (window online event + initial boot sync) for Phase C.
// v3.2.1 — Adds ScrollToTop, removes hardcoded Google Client ID fallback.
// v3.2.0 — Adds public Terms of Service and Privacy Policy pages.
// v3.1.0 — Restricts /debtors route to non-Cashiers.
// v3.0.0 — Adds Google OAuth Provider and Onboarding route.
// v2.9.0 — Adds Admin Partner Payouts route.

import { lazy, Suspense, useEffect, Component } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom';
import { GoogleOAuthProvider } from '@react-oauth/google';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider } from './context/AuthContext';
import { NotificationProvider } from './context/NotificationContext';
import { OfflineProvider } from './context/OfflineContext';
import ProtectedRoute from './components/ProtectedRoute';

import Landing from './pages/Landing';
import Register from './pages/Register';
import Login from './pages/Login';
import VerifyEmail from './pages/VerifyEmail';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import AcceptInvite from './pages/AcceptInvite';
import Onboarding from './pages/Onboarding';
import About from './pages/About';
import Pricing from './pages/Pricing';
import Resources from './pages/Resources';
import Contact from './pages/Contact';
import TermsOfService from './pages/TermsOfService';
import Privacy from './pages/Privacy';
import NotFound from './pages/NotFound';

// ★ NEW v3.5.0: Retry a failed chunk import once before giving up.
// Covers transient network drops and stale-cache races after deploy.
function lazyWithRetry(factory) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (err) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return factory();
    }
  });
}

const Dashboard       = lazyWithRetry(() => import('./pages/Dashboard'));
const AdminDashboard  = lazyWithRetry(() => import('./pages/AdminDashboard'));
const ComingSoon      = lazyWithRetry(() => import('./pages/admin/ComingSoon'));
const AdminPartnerPayouts = lazyWithRetry(() => import('./pages/admin/AdminPartnerPayouts'));
const Settings        = lazyWithRetry(() => import('./pages/Settings'));
const Subscription    = lazyWithRetry(() => import('./pages/Subscription'));
const PaymentSuccess  = lazyWithRetry(() => import('./pages/PaymentSuccess'));
const PartnerDashboard = lazyWithRetry(() => import('./pages/Partner/PartnerDashboard'));

const Sales           = lazyWithRetry(() => import('./pages/Sales'));
const Expenses        = lazyWithRetry(() => import('./pages/Expenses'));
const Income          = lazyWithRetry(() => import('./pages/Income'));
const Purchases       = lazyWithRetry(() => import('./pages/Purchases'));
const Inventory       = lazyWithRetry(() => import('./pages/Inventory'));
const Debtors         = lazyWithRetry(() => import('./pages/Debtors'));
const Creditors       = lazyWithRetry(() => import('./pages/Creditors'));
const Suppliers       = lazyWithRetry(() => import('./pages/Suppliers'));
const Customers       = lazyWithRetry(() => import('./pages/Customers'));
const Invoices        = lazyWithRetry(() => import('./pages/Invoices'));

const Students        = lazyWithRetry(() => import('./pages/Students'));
const Classes         = lazyWithRetry(() => import('./pages/Classes'));
const Enrollments     = lazyWithRetry(() => import('./pages/Enrollments'));
const Terms           = lazyWithRetry(() => import('./pages/Terms'));
const Fees            = lazyWithRetry(() => import('./pages/Fees'));

const Pledges         = lazyWithRetry(() => import('./pages/Pledges'));
const Donations       = lazyWithRetry(() => import('./pages/Donations'));

const Projects        = lazyWithRetry(() => import('./pages/Projects'));
const TimeEntries     = lazyWithRetry(() => import('./pages/TimeEntries'));

const Analytics       = lazyWithRetry(() => import('./pages/Analytics'));
const Forecast        = lazyWithRetry(() => import('./pages/Forecast'));
const Risk            = lazyWithRetry(() => import('./pages/Risk'));
const Decisions       = lazyWithRetry(() => import('./pages/Decisions'));
const Advisor         = lazyWithRetry(() => import('./pages/Advisor'));

const Reports         = lazyWithRetry(() => import('./pages/Reports'));

function ReferralRedirect() {
  const { code } = useParams();
  if (code) {
    localStorage.setItem('referral_code', code);
  }
  return <Navigate to="/register" replace />;
}

// Scroll to top on page change, but respect hash links like /#features
function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (!hash) {
      window.scrollTo(0, 0);
    }
  }, [pathname, hash]);
  return null;
}

function PageLoader() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-slate-900">
      <div className="flex flex-col items-center gap-3">
        <div className="w-8 h-8 border-4 border-primary-200 dark:border-slate-700 border-t-primary-600 dark:border-t-gold-400 rounded-full animate-spin" />
        <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
      </div>
    </div>
  );
}

// ★ NEW v3.5.0: Catches lazy chunk import failures (and render errors)
// so the user sees a reload prompt instead of a blank screen.
class ChunkErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    console.error('Route load/render error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-slate-900 p-4">
          <div className="flex flex-col items-center gap-3 text-center max-w-sm">
            <p className="text-lg font-bold text-gray-900 dark:text-white">
              This page could not load
            </p>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              This can happen after an update or when your connection drops.
              Reloading usually fixes it. Any pending offline sales are safe.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium rounded-lg transition"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

// ★ NEW v3.5.0: Keying by pathname resets the boundary on navigation,
// so one failed route does not trap the whole app.
function RouteErrorBoundary({ children }) {
  const { pathname } = useLocation();
  return (
    <ChunkErrorBoundary key={pathname}>
      {children}
    </ChunkErrorBoundary>
  );
}

function App() {
  const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;

  return (
    <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
      <ThemeProvider>
        <AuthProvider>
          <OfflineProvider>
            <NotificationProvider>
              <BrowserRouter>
                <ScrollToTop />
                <RouteErrorBoundary>
                <Suspense fallback={<PageLoader />}>
                  <Routes>
                    {/* Public Routes */}
                    <Route path="/" element={<Landing />} />
                    <Route path="/about" element={<About />} />
                    <Route path="/pricing" element={<Pricing />} />
                    <Route path="/resources" element={<Resources />} />
                    <Route path="/contact" element={<Contact />} />
                    <Route path="/terms-of-service" element={<TermsOfService />} />
                    <Route path="/privacy" element={<Privacy />} />
                    <Route path="/register" element={<Register />} />
                    <Route path="/login" element={<Login />} />
                    <Route path="/onboarding" element={<Onboarding />} />
                    <Route path="/verify-email" element={<VerifyEmail />} />
                    <Route path="/forgot-password" element={<ForgotPassword />} />
                    <Route path="/reset-password" element={<ResetPassword />} />
                    <Route path="/accept-invite" element={<AcceptInvite />} />
                    <Route path="/payment/success" element={<PaymentSuccess />} />

                    <Route path="/p/:code" element={<ReferralRedirect />} />

                    {/* Protected Routes - Regular Users */}
                    <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
                    <Route path="/reports" element={<ProtectedRoute><Reports /></ProtectedRoute>} />
                    <Route path="/projects" element={<ProtectedRoute><Projects /></ProtectedRoute>} />
                    <Route path="/hours" element={<ProtectedRoute><TimeEntries /></ProtectedRoute>} />
                    <Route path="/invoices" element={<ProtectedRoute><Invoices /></ProtectedRoute>} />
                    <Route path="/students" element={<ProtectedRoute><Students /></ProtectedRoute>} />
                    <Route path="/classes" element={<ProtectedRoute><Classes /></ProtectedRoute>} />
                    <Route path="/enrollments" element={<ProtectedRoute><Enrollments /></ProtectedRoute>} />
                    <Route path="/terms" element={<ProtectedRoute><Terms /></ProtectedRoute>} />
                    <Route path="/fees" element={<ProtectedRoute><Fees /></ProtectedRoute>} />
                    <Route path="/pledges" element={<ProtectedRoute><Pledges /></ProtectedRoute>} />
                    <Route path="/donations" element={<ProtectedRoute><Donations /></ProtectedRoute>} />
                    <Route path="/settings" element={<ProtectedRoute><Settings /></ProtectedRoute>} />
                    <Route path="/subscription" element={<ProtectedRoute><Subscription /></ProtectedRoute>} />
                    <Route path="/partner" element={<ProtectedRoute><PartnerDashboard /></ProtectedRoute>} />
                    <Route path="/sales" element={<ProtectedRoute><Sales /></ProtectedRoute>} />
                    <Route path="/inventory" element={<ProtectedRoute><Inventory /></ProtectedRoute>} />

                    {/* Restrict Debtors to non-Cashiers */}
                    <Route path="/debtors" element={
                      <ProtectedRoute allowedRoles={['OWNER', 'ADMIN', 'MANAGER', 'ACCOUNTANT']}>
                        <Debtors />
                      </ProtectedRoute>
                    } />

                    <Route path="/income" element={<ProtectedRoute><Income /></ProtectedRoute>} />
                    <Route path="/expenses" element={<ProtectedRoute><Expenses /></ProtectedRoute>} />
                    <Route path="/purchases" element={<ProtectedRoute><Purchases /></ProtectedRoute>} />
                    <Route path="/creditors" element={<ProtectedRoute><Creditors /></ProtectedRoute>} />
                    <Route path="/suppliers" element={<ProtectedRoute><Suppliers /></ProtectedRoute>} />
                    <Route path="/customers" element={<ProtectedRoute><Customers /></ProtectedRoute>} />
                    <Route path="/clients" element={<ProtectedRoute><Customers /></ProtectedRoute>} />
                    <Route path="/donors" element={<ProtectedRoute><Customers initialType="DONOR" /></ProtectedRoute>} />
                    <Route path="/analytics" element={<ProtectedRoute><Analytics /></ProtectedRoute>} />
                    <Route path="/forecast" element={<ProtectedRoute><Forecast /></ProtectedRoute>} />
                    <Route path="/risk" element={<ProtectedRoute><Risk /></ProtectedRoute>} />
                    <Route path="/decisions" element={<ProtectedRoute><Decisions /></ProtectedRoute>} />
                    <Route path="/ai" element={<ProtectedRoute><Advisor /></ProtectedRoute>} />
                    <Route path="/advisor" element={<ProtectedRoute><Advisor /></ProtectedRoute>} />

                    {/* Protected Routes - Admin Only */}
                    <Route path="/admin" element={<ProtectedRoute requireAdmin={true}><AdminDashboard /></ProtectedRoute>} />
                    <Route path="/admin/partner-payouts" element={<ProtectedRoute requireAdmin={true}><AdminPartnerPayouts /></ProtectedRoute>} />
                    <Route path="/admin/users" element={<ProtectedRoute requireAdmin={true}><ComingSoon /></ProtectedRoute>} />
                    <Route path="/admin/businesses" element={<ProtectedRoute requireAdmin={true}><ComingSoon /></ProtectedRoute>} />
                    <Route path="/admin/subscriptions" element={<ProtectedRoute requireAdmin={true}><ComingSoon /></ProtectedRoute>} />
                    <Route path="/admin/revenue" element={<ProtectedRoute requireAdmin={true}><ComingSoon /></ProtectedRoute>} />
                    <Route path="/admin/analytics" element={<ProtectedRoute requireAdmin={true}><ComingSoon /></ProtectedRoute>} />
                    <Route path="/admin/health" element={<ProtectedRoute requireAdmin={true}><ComingSoon /></ProtectedRoute>} />
                    <Route path="/admin/settings" element={<ProtectedRoute requireAdmin={true}><ComingSoon /></ProtectedRoute>} />

                    {/* 404 Not Found Route */}
                    <Route path="*" element={<NotFound />} />
                  </Routes>
                </Suspense>
                </RouteErrorBoundary>
              </BrowserRouter>
            </NotificationProvider>
          </OfflineProvider>
        </AuthProvider>
      </ThemeProvider>
    </GoogleOAuthProvider>
  );
}

export default App;