import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import Layout from '@/components/Layout';
import Login from '@/pages/Login';
import Signup from '@/pages/Signup';
import VerifyEmail from '@/pages/VerifyEmail';
import { ForgotPassword, ResetPassword } from '@/pages/PasswordReset';
import AcceptInvite from '@/pages/AcceptInvite';
import Onboarding from '@/pages/Onboarding';
import AccountSecurity from '@/pages/AccountSecurity';
import AccountTeam from '@/pages/AccountTeam';
import Dashboard from '@/pages/Dashboard';
import Customers from '@/pages/Customers';
import Plans from '@/pages/Plans';
import Devices from '@/pages/Devices';
import DeviceDetail from '@/pages/DeviceDetail';
import Adoption from '@/pages/Adoption';
import Sessions from '@/pages/Sessions';
import Invoices from '@/pages/Invoices';
import Payments from '@/pages/Payments';
import Vouchers from '@/pages/Vouchers';
import Bandwidth from '@/pages/Bandwidth';
import Support from '@/pages/Support';
import Alerts from '@/pages/Alerts';
import Reports from '@/pages/Reports';
import Settings from '@/pages/Settings';
import { getAuth } from '@/lib/api';

// Routes reachable without a session (signup funnel + legacy login).
function PublicRoutes() {
  return (
    <>
      <Route path="/login" element={<Login />} />
      <Route path="/signup" element={<Signup />} />
      <Route path="/verify-email" element={<VerifyEmail />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/accept-invite" element={<AcceptInvite />} />
    </>
  );
}

export default function App() {
  const auth = getAuth();

  return (
    <BrowserRouter>
      <Routes>
        <PublicRoutes />
        {auth && (
          <Route element={<Layout />}>
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="onboarding" element={<Onboarding />} />
            <Route path="customers" element={<Customers />} />
            <Route path="plans" element={<Plans />} />
            <Route path="devices" element={<Devices />} />
            <Route path="devices/:id" element={<DeviceDetail />} />
            <Route path="adoption" element={<Adoption />} />
            <Route path="sessions" element={<Sessions />} />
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
        <Route path="*" element={<Navigate to={auth ? '/dashboard' : '/login'} replace />} />
      </Routes>
    </BrowserRouter>
  );
}
