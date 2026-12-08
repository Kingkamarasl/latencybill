import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import Layout from '@/components/Layout';
import { getAuth } from '@/lib/api';

const Login = lazy(() => import('@/pages/Login'));
const Signup = lazy(() => import('@/pages/Signup'));
const VerifyEmail = lazy(() => import('@/pages/VerifyEmail'));
const ForgotPassword = lazy(() => import('@/pages/PasswordReset').then((m) => ({ default: m.ForgotPassword })));
const ResetPassword = lazy(() => import('@/pages/PasswordReset').then((m) => ({ default: m.ResetPassword })));
const AcceptInvite = lazy(() => import('@/pages/AcceptInvite'));
const Onboarding = lazy(() => import('@/pages/Onboarding'));
const AccountSecurity = lazy(() => import('@/pages/AccountSecurity'));
const AccountTeam = lazy(() => import('@/pages/AccountTeam'));
const Dashboard = lazy(() => import('@/pages/Dashboard'));
const Customers = lazy(() => import('@/pages/Customers'));
const Plans = lazy(() => import('@/pages/Plans'));
const Devices = lazy(() => import('@/pages/Devices'));
const RouterMaintenance = lazy(() => import('@/pages/RouterMaintenance'));
const DeviceDetail = lazy(() => import('@/pages/DeviceDetail'));
const Adoption = lazy(() => import('@/pages/Adoption'));
const Sessions = lazy(() => import('@/pages/Sessions'));
const ConnectedUsers = lazy(() => import('@/pages/ConnectedUsers'));
const CustomerActivity = lazy(() => import('@/pages/CustomerActivity'));
const Invoices = lazy(() => import('@/pages/Invoices'));
const Payments = lazy(() => import('@/pages/Payments'));
const Vouchers = lazy(() => import('@/pages/Vouchers'));
const Bandwidth = lazy(() => import('@/pages/Bandwidth'));
const Support = lazy(() => import('@/pages/Support'));
const Alerts = lazy(() => import('@/pages/Alerts'));
const Reports = lazy(() => import('@/pages/Reports'));
const Settings = lazy(() => import('@/pages/Settings'));

export default function App() {
  const auth = getAuth();

  return (
    <BrowserRouter>
      <Suspense fallback={<div className="min-h-screen grid place-items-center text-gray-500">Loading…</div>}>
      <Routes>
        {/* Public routes (no auth required) */}
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/accept-invite" element={<AcceptInvite />} />

        {/* Protected routes */}
        {auth && (
          <Route element={<Layout />}>
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="onboarding" element={<Onboarding />} />
            <Route path="customers" element={<Customers />} />
            <Route path="customers/:id/activity" element={<CustomerActivity />} />
            <Route path="plans" element={<Plans />} />
            <Route path="devices" element={<Devices />} />
            <Route path="network/maintenance" element={<RouterMaintenance />} />
            <Route path="devices/:id" element={<DeviceDetail />} />
            <Route path="adoption" element={<Adoption />} />
            <Route path="sessions" element={<Sessions />} />
            <Route path="connected-users" element={<ConnectedUsers />} />
            <Route path="invoices" element={<Invoices />} />
            <Route path="payments" element={<Payments />} />
            <Route path="vouchers" element={<Vouchers />} />
            <Route path="support" element={<Support />} />
            <Route path="alerts" element={<Alerts />} />
            <Route path="reports" element={<Reports />} />
            <Route path="bandwidth" element={<Bandwidth />} />
            <Route path="settings" element={<Settings />} />
            <Route path="account/security" element={<AccountSecurity />} />
            <Route path="account/team" element={<AccountTeam />} />
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
          </Route>
        )}

        {/* Catch-all redirect */}
        <Route path="*" element={<Navigate to={auth ? '/dashboard' : '/login'} replace />} />
      </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
