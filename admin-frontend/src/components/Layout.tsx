import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { NavLink, Navigate, Outlet, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import type { Me } from '../lib/api';

interface MeContextValue {
  me: Me | null;
  refresh: () => Promise<void>;
}

const MeContext = createContext<MeContextValue>({ me: null, refresh: async () => {} });
export const useMe = () => useContext(MeContext);

export default function Layout() {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [authed, setAuthed] = useState(false);
  const navigate = useNavigate();

  const refresh = async () => {
    try {
      const data = await api<Me>('/me');
      setMe(data);
      setAuthed(true);
    } catch {
      setAuthed(false);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, []);

  if (loading) return <div className="container muted">Loading…</div>;
  if (!authed) return <Navigate to="/login" replace />;

  const logout = async () => {
    try { await api('/logout', { body: {} }); } catch { /* ignore */ }
    navigate('/login');
  };

  return (
    <MeContext.Provider value={{ me, refresh }}>
      <nav className="nav">
        <span className="brand">NetBill <span className="muted">· Platform Admin</span></span>
        <NavLink to="/" end>Dashboard</NavLink>
        {me?.permissions.includes('tenants.view') && <NavLink to="/tenants">Tenants</NavLink>}
        <NavLink to="/staff">Staff</NavLink>
        <NavLink to="/roles">Roles</NavLink>
        {me?.permissions.includes('audit.view') && <NavLink to="/audit">Audit</NavLink>}
        {me?.permissions.includes('jobs.view') && <NavLink to="/automation">Automation</NavLink>}
        {me?.permissions.includes('finance.gateway_keys') && <NavLink to="/payment-integrations">Payment Integrations</NavLink>}
        {me?.permissions.includes('fleet.view') && <NavLink to="/devices">Devices</NavLink>}
        {me?.permissions.includes('fleet.view') && <NavLink to="/alerts">Alerts</NavLink>}
        {me?.permissions.includes('support.view') && <NavLink to="/support">Support</NavLink>}
        {me?.permissions.includes('flags.manage') && <NavLink to="/feature-flags">Feature Flags</NavLink>}
        <span className="right">
          <span className="muted">{me?.staff.email}</span>
          <button onClick={() => void logout()}>Log out</button>
        </span>
      </nav>
      <main className="container">
        <Outlet />
      </main>
    </MeContext.Provider>
  );
}

export function has(me: Me | null, perm: string): boolean {
  return Boolean(me?.permissions.includes(perm));
}

export function PermGate({ perm, children, fallback = null }: { perm: string; children: ReactNode; fallback?: ReactNode }) {
  const { me } = useMe();
  return <>{has(me, perm) ? children : fallback}</>;
}
