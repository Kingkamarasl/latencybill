import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import Audit from './pages/Audit';
import Dashboard from './pages/Dashboard';
import Login from './pages/Login';
import Roles from './pages/Roles';
import Staff from './pages/Staff';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="staff" element={<Staff />} />
        <Route path="roles" element={<Roles />} />
        <Route path="audit" element={<Audit />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
