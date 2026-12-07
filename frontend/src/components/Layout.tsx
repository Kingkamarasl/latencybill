import { useState, useEffect } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import {
  LogOut,
  Menu,
  X,
  Users,
  CreditCard,
  FileText,
  Activity,
  HelpCircle,
  LayoutDashboard,
  Wifi,
  BarChart3,
  Settings,
  Router,
  Rocket,
  Ticket as TicketIcon,
  Bell,
  Search,
  ChevronDown,
  ShieldCheck,
} from 'lucide-react';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { clearAuth, getAuth, getFeatureFlags } from '@/lib/api';
import { v2Logout } from '@/lib/api-v2';
import { BRAND } from '@/config/brand';

const GROUPED_NAV = [
  {
    label: 'Overview',
    items: [
      { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
      { name: 'Onboarding', href: '/onboarding', icon: Rocket, flag: 'router_adoption' },
    ],
  },
  {
    label: 'Customers',
    items: [
      { name: 'Customers', href: '/customers', icon: Users },
      { name: 'Plans', href: '/plans', icon: CreditCard },
      { name: 'Vouchers', href: '/vouchers', icon: TicketIcon },
    ],
  },
  {
    label: 'Network',
    items: [
      { name: 'Devices', href: '/devices', icon: Wifi },
      { name: 'Maintenance', href: '/network/maintenance', icon: Router },
      { name: 'Sessions', href: '/sessions', icon: Activity },
      { name: 'Network Policies', href: '/network/policies', icon: ShieldCheck },
      { name: 'Bandwidth', href: '/bandwidth', icon: Activity },
      { name: 'Alerts', href: '/alerts', icon: Bell },
    ],
  },
  {
    label: 'Finance',
    items: [
      { name: 'Invoices', href: '/invoices', icon: FileText },
      { name: 'Payments', href: '/payments', icon: CreditCard },
      { name: 'Reports', href: '/reports', icon: BarChart3 },
    ],
  },
  {
    label: 'Admin',
    items: [
      { name: 'Adoption', href: '/adoption', icon: Router, flag: 'router_adoption' },
      { name: 'Support', href: '/support', icon: HelpCircle },
    ],
  },
];

export default function Layout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [userMenuOpen, setUserMenuOpen] = useState(false);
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

  const visibleGroups = GROUPED_NAV.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.flag || flags[item.flag]),
  })).filter((group) => group.items.length > 0);

  const handleLogout = async () => {
    try { await v2Logout(); } catch { /* legacy-only session: no cookie to clear */ }
    clearAuth();
    navigate('/login');
  };

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      {/* Top bar */}
      <header className="fixed top-0 left-0 right-0 z-40 bg-white border-b border-gray-200">
        <div className="flex items-center justify-between px-6 h-16">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setSidebarOpen((prev) => !prev)}
              className="lg:hidden p-2 text-gray-500 hover:text-gray-700 rounded-md hover:bg-gray-100"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="text-xl font-bold text-gray-900 tracking-tight">{BRAND.name}</span>
          </div>

          <div className="flex items-center gap-4">
            {/* Search */}
            <div className="relative hidden sm:flex items-center w-48">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <input
                type="text"
                className="w-full pl-9 pr-3 py-1.5 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                placeholder="Search..."
              />
            </div>

            {/* Notifications bell */}
            <div className="relative hidden sm:flex items-center">
              <button className="relative p-2 text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded-md">
                <Bell className="h-5 w-5" />
                <span className="absolute top-1 right-1 w-1.5 h-1.5 bg-red-500 rounded-full border-2 border-white"></span>
              </button>
            </div>

            {/* User menu */}
            <div className="relative flex items-center gap-2">
              <button
                onClick={() => setUserMenuOpen((prev) => !prev)}
                className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-gray-100 text-gray-700 hover:bg-gray-200"
              >
                <span className="text-sm font-medium text-gray-700">{auth?.user?.username || 'Admin'}</span>
                <ChevronDown className="h-4 w-4 ml-1" />
              </button>
              {userMenuOpen && (
                <div className="absolute right-0 mt-2 w-48 bg-white border border-gray-200 rounded-md shadow-lg z-50 py-2">
                  <div className="px-4 py-2 text-sm font-medium text-gray-900">{auth?.user?.username}</div>
                  <div className="px-4 py-1 text-xs text-gray-500 truncate">{auth?.user?.role || 'admin'}</div>
                  <div className="border-t border-gray-200 mt-1"></div>
                  <div
                    className="px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 cursor-pointer"
                    onClick={handleLogout}
                  >
                    Sign out
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main content wrapper */}
      <div className="flex flex-col lg:flex-row min-h-screen">
        {/* Sidebar */}
        <aside
          className={`fixed inset-y-0 left-0 z-30 w-64 bg-white border-r border-gray-200 transform transition-transform duration-300 ease-in-out
          lg:relative lg:translate-x-0
          ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}
          flex flex-col`}
        >
          <div className="flex items-center justify-between px-6 h-16 border-b border-gray-200">
            <span className="text-lg font-bold text-blue-600 tracking-tight">{BRAND.name}</span>
            <button
              onClick={() => setSidebarOpen(false)}
              className="lg:hidden p-2 text-gray-400 hover:text-gray-600 rounded-md hover:bg-gray-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 space-y-2">
            {visibleGroups.map((group) => (
              <div key={group.label} className="px-3 py-2">
                <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">{group.label}</h3>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = location.pathname === item.href;
                  return (
                    <button
                      key={item.name}
                      onClick={() => {
                        navigate(item.href);
                        setSidebarOpen(false);
                      }}
                      className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors
                      ${isActive
                        ? 'bg-blue-50 text-blue-600'
                        : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {item.name}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          {/* Footer at bottom of nav column */}
          <div className="p-3 border-t border-gray-200">
            <div className="px-3 py-2">
              <div className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">Account</div>
              <button
                onClick={() => setSidebarOpen(false)}
                className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-100 hover:text-gray-900"
              >
                <Settings className="h-4 w-4 shrink-0" />
                Settings
              </button>
              <button
                onClick={handleLogout}
                className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50 hover:text-white"
              >
                <LogOut className="h-4 w-4 shrink-0" />
                Sign out
              </button>
            </div>
          </div>
        </aside>

        {/* Main content */}
        <div className="flex-1 min-w-0 flex flex-col">
          <main className="flex-1 p-6 lg:p-8 overflow-y-auto">
            <ErrorBoundary><Outlet /></ErrorBoundary>
          </main>
        </div>
      </div>
    </div>
  );
}
