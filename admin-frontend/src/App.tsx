import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import Audit from './pages/Audit';
import Automation from './pages/Automation';
import PaymentIntegrations from './pages/PaymentIntegrations';
import Dashboard from './pages/Dashboard';
import Devices from './pages/Devices';
import Alerts from './pages/Alerts';
import Bandwidth from './pages/Bandwidth';
import Support from './pages/Support';
import FeatureFlags from './pages/FeatureFlags';
import Login from './pages/Login';
import Roles from './pages/Roles';
import Staff from './pages/Staff';
import TenantDetail from './pages/TenantDetail';
import Tenants from './pages/Tenants';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="tenants" element={<Tenants />} />
        <Route path="tenants/:id" element={<TenantDetail />} />
        <Route path="staff" element={<Staff />} />
        <Route path="roles" element={<Roles />} />
        <Route path="audit" element={<Audit />} />
        <Route path="automation" element={<Automation />} />
        <Route path="payment-integrations" element={<PaymentIntegrations />} />
        <Route path="devices" element={<Devices />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="bandwidth" element={<Bandwidth />} />
        <Route path="support" element={<Support />} />
        <Route path="feature-flags" element={<FeatureFlags />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
