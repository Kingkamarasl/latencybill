import { useState, useEffect } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { LogOut, Menu, X, Users, CreditCard, FileText, Activity, Phone, HelpCircle, LayoutDashboard, Wifi, AlertCircle, BarChart3, Settings, Router, Rocket, ShieldCheck } from 'lucide-react';
import { clearAuth, getAuth, getFeatureFlags } from '@/lib/api';
import { v2Logout } from '@/lib/api-v2';

const navItems = [
  { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
  { name: 'Onboarding', href: '/onboarding', icon: Rocket },
  { name: 'Customers', href: '/customers', icon: Users },
  { name: 'Plans', href: '/plans', icon: CreditCard },
  { name: 'Devices', href: '/devices', icon: Wifi },
  { name: 'Adoption', href: '/adoption', icon: Router, flag: 'router_adoption' },
  { name: 'Sessions', href: '/sessions', icon: Activity },
  { name: 'Invoices', href: '/invoices', icon: FileText },
  { name: 'Payments', href: '/payments', icon: CreditCard },
  { name: 'Vouchers', href: '/vouchers', icon: Phone },
  { name: 'Support', href: '/support', icon: HelpCircle },
  { name: 'Alerts', href: '/alerts', icon: AlertCircle },
  { name: 'Reports', href: '/reports', icon: BarChart3 },
  { name: 'Bandwidth', href: '/bandwidth', icon: Activity },
  { name: 'Team', href: '/account/team', icon: Users },
  { name: 'Account', href: '/account/security', icon: ShieldCheck },
  { name: 'Settings', href: '/settings', icon: Settings },
];

export default function Layout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const navigate = useNavigate();
  const location = useLocation();
  const auth = getAuth();

  useEffect(() => {
    if (!auth) {
      navigate('/login');
      return;
    }
    getFeatureFlags()
      .then((res) => setFlags(res.data || {}))
      .catch(() => setFlags({}));
  }, [auth, navigate]);

  const visibleNavItems = navItems.filter((item) => !item.flag || flags[item.flag]);

  const handleLogout = async () => {
    try { await v2Logout(); } catch { /* legacy-only session: no cookie to clear */ }
    clearAuth();
    navigate('/login');
  };

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-20 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`
          fixed inset-y-0 left-0 z-30 w-64 bg-white border-r border-gray-200
          transform transition-transform duration-300 ease-in-out
          lg:relative lg:translate-x-0
          ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}
        `}
      >
        <div className="flex h-16 items-center justify-between px-6 border-b border-gray-200">
          <span className="text-lg font-bold text-blue-600 tracking-tight">NetBill</span>
          <button
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1 text-gray-400 hover:text-gray-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <nav className="mt-6 px-3 space-y-1">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = location.pathname === item.href;
            return (
              <button
                key={item.name}
                onClick={() => {
                  navigate(item.href);
                  setSidebarOpen(false);
                }}
                className={`
                  flex w-full items-center rounded-lg px-3 py-2 text-sm font-medium transition-colors
                  ${isActive
                    ? 'bg-blue-50 text-blue-600'
                    : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}
                `}
              >
                <Icon className="h-4 w-4 mr-3" />
                {item.name}
              </button>
            );
          })}
        </nav>
        <div className="absolute bottom-0 left-0 p-6 border-t border-gray-200 w-full">
          <button
            onClick={handleLogout}
            className="flex w-full items-center rounded-lg px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50"
          >
            <LogOut className="h-4 w-4 mr-3" />
            Sign out
          </button>
        </div>
      </aside>

      {/* Main content */}
      <div className={`
        lg:pl-64 transition-all duration-300
        min-h-screen
      `}>
        {/* Top bar */}
        <header className="sticky top-0 z-10 bg-white border-b border-gray-200">
          <div className="flex items-center justify-between px-6 h-16">
            <div className="flex items-center gap-4">
              <button
                onClick={() => setSidebarOpen((prev) => !prev)}
                className="lg:hidden p-1 text-gray-500 hover:text-gray-700"
              >
                <Menu className="h-5 w-5" />
              </button>
              <h1 className="text-lg font-semibold text-gray-900">
                {location.pathname.replace('/', '').split('/')[0]?.charAt(0).toUpperCase() +
                  location.pathname.replace('/', '').split('/')[0]?.slice(1) || 'Dashboard'}
              </h1>
            </div>
            <div className="flex items-center gap-3">
              <span className="hidden sm:text-sm text-gray-600">{auth?.user?.role}</span>
              <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-gray-100">
                <span className="w-2 h-2 rounded-full bg-green-500" />
                <span className="text-xs text-gray-600">{auth?.user?.username}</span>
              </div>
            </div>
          </div>
        </header>

        <main className="p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
