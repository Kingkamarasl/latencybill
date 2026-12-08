import axios, { AxiosError } from 'axios';
import {
<<<<<<< HEAD
  type User, type Customer, type Plan, type Device, type Session,
  type Invoice, type Payment, type Voucher, type VoucherBatch, type Reseller, type Stats,
=======
  type User, type Customer, type Plan, type Device, type Session, type ConnectedUser, type CustomerActivityResponse,
  type Invoice, type Payment, type Voucher, type Reseller, type Stats,
>>>>>>> main
  type SupportTicket, type NetworkAlert, type BandwidthSnapshot,
  type DeviceHealth, type WireguardOnboarding,
  type RouterEnrollment, type AdoptionChecklist, type CreateEnrollmentResponse,
  type DeviceDetail, type DeviceDiscovery, type RouterRecord,
  type ConfigBackupMeta, type ConfigBackup, type ConfigDiff,
  type RevertJob, type TerminalSession, type RouterOperation,
  type RouterFirmwareInventory, type RouterMaintenanceWindow, type RouterMaintenanceTaskType,
} from './types';

const API_BASE = import.meta.env.VITE_API_BASE || 'http://localhost:3000';

export const api = axios.create({
  baseURL: API_BASE,
  headers: { 'Content-Type': 'application/json' },
});

// Auth token interceptor
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('billing_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Response interceptor for 401
api.interceptors.response.use(
  (res) => res,
  (err: AxiosError) => {
    if (err.response?.status === 401) {
      localStorage.removeItem('billing_token');
      localStorage.removeItem('billing_user');
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
    return Promise.reject(err);
  }
);

export const setAuth = (user: User, token: string) => {
  localStorage.setItem('billing_token', token);
  localStorage.setItem('billing_user', JSON.stringify(user));
};

export const getAuth = (): { user: User; token: string } | null => {
  const token = localStorage.getItem('billing_token');
  const userStr = localStorage.getItem('billing_user');
  if (!token || !userStr) return null;
  return { user: JSON.parse(userStr), token };
};

export const clearAuth = () => {
  localStorage.removeItem('billing_token');
  localStorage.removeItem('billing_user');
};

// Auth API
export const authLogin = (username: string, password: string) =>
  api.post<{ token: string; user: User }>('/api/auth/login', { username, password });

export const authMe = () => api.get<{ user: User }>('/api/auth/me');

// Customers
export const listCustomers = (params?: { active?: string }) =>
  api.get<Customer[]>('/api/customers', { params });
export const getCustomer = (id: string) => api.get<Customer>(`/api/customers/${id}`);
export const createCustomer = (data: any) => api.post<Customer>('/api/customers', data);
export const updateCustomer = (id: string, data: any) =>
  api.patch<Customer>(`/api/customers/${id}`, data);
export const disconnectCustomer = (id: string) =>
  api.post(`/api/customers/${id}/disconnect`);
export const coaCustomer = (id: string, rateLimit: string) =>
  api.post(`/api/customers/${id}/coa`, { rate_limit: rateLimit });
export const setCustomerAccess = (id: string, blocked: boolean, reason?: string) =>
  api.post<{ customer: Customer; blocked: boolean; sessionsAttempted: number; sessionsDisconnected: number; sessionsFailed: number }>(
    `/api/customers/${id}/access`, { blocked, reason }
  );
export const getCustomerActivity = (id: string, limit = 50) =>
  api.get<CustomerActivityResponse>(`/api/customers/${id}/activity`, { params: { limit } });
export const listConnectedUsers = (search?: string) =>
  api.get<ConnectedUser[]>('/api/network/connected-users', { params: { search } });
export const disconnectSession = (id: string) =>
  api.post<{ success: boolean; sessionId: string; message: string }>(`/api/sessions/${id}/disconnect`);
export const expiringSoon = (days?: string) =>
  api.get<Customer[]>('/api/expiring-soon', { params: { days } });

// Plans
export const listPlans = () => api.get<Plan[]>('/api/plans');
export const createPlan = (data: any) => api.post<Plan>('/api/plans', data);

// Devices
export const listDevices = () => api.get<Device[]>('/api/devices');
export const getRouterFirmwareInventory = () =>
  api.get<RouterFirmwareInventory>('/api/devices/maintenance/inventory');
export const listRouterMaintenanceWindows = () =>
  api.get<RouterMaintenanceWindow[]>('/api/devices/maintenance/windows');
export const createRouterMaintenanceWindow = (data: {
  title: string; notes?: string; startsAt: string; endsAt: string; timezone: string;
  tasks: Array<{ deviceId: string; taskType: RouterMaintenanceTaskType }>;
}) => api.post<RouterMaintenanceWindow>('/api/devices/maintenance/windows', data);
export const cancelRouterMaintenanceWindow = (id: string) =>
  api.post<{ id: string; status: string; updated_at: string }>(`/api/devices/maintenance/windows/${id}/cancel`, {});
export const approveRouterMaintenanceWindow = (id: string) =>
  api.post<{ id: string; approval_status: 'approved'; approved_by: string; approved_at: string; message: string }>(
    `/api/devices/maintenance/windows/${id}/approve`, {}
  );
export const createDevice = (data: any) => api.post<Device>('/api/devices', data);
export const updateDevice = (id: string, data: any) => api.patch<Device>(`/api/devices/${id}`, data);
export const getDeviceHealth = (id: string) => api.get<DeviceHealth>(`/api/devices/${id}/health`);
export const pingDevice = (id: string) => api.post<{ reachable: boolean; status: string }>(`/api/devices/${id}/ping`);
export const getSetupScript = (id: string) => api.get<{ script: string; mode: string }>(`/api/devices/${id}/setup-script`);
export const generateWireguard = (id: string) =>
  api.post<WireguardOnboarding>(`/api/devices/${id}/wireguard/generate`);
export const getWireguardPeerConfig = (id: string) =>
  api.get<{ peerConfig: string }>(`/api/devices/${id}/wireguard/peer-config`);

// Feature flags (gradual rollout; tenant override > global default)
export const getFeatureFlags = () => api.get<Record<string, boolean>>('/api/feature-flags');
export const updateFeatureFlag = (flag: string, enabled: boolean) =>
  api.patch<{ flag: string; enabled: boolean }>(`/api/feature-flags/${flag}`, { enabled });

// Router adoption (Feature 1)
export const createEnrollment = (data: {
  name: string; location?: string; serviceType: 'hotspot' | 'pppoe' | 'both';
  wanInterface?: string; lanInterfaces?: string[]; routerosVersion?: string; ttlMinutes?: number;
}) => api.post<CreateEnrollmentResponse>('/api/adoption/enrollments', data);
export const listEnrollments = () => api.get<RouterEnrollment[]>('/api/adoption/enrollments');
export const getEnrollment = (id: string) =>
  api.get<{ enrollment: RouterEnrollment; checklist: AdoptionChecklist }>(`/api/adoption/enrollments/${id}`);
export const regenerateEnrollmentToken = (id: string) =>
  api.post<CreateEnrollmentResponse>(`/api/adoption/enrollments/${id}/regenerate`, {});
export const revokeEnrollment = (id: string) =>
  api.post<{ enrollment: RouterEnrollment }>(`/api/adoption/enrollments/${id}/revoke`, {});
export const getRepairScript = (id: string) => api.get<{ script: string; mode: string }>(`/api/devices/${id}/repair-script`);
export const getUnadoptScript = (id: string) => api.get<{ script: string }>(`/api/devices/${id}/unadopt-script`);

// NAS detail (Feature 2)
export const getDeviceDetail = (id: string) => api.get<DeviceDetail>(`/api/devices/${id}/detail`);
export const getDeviceDiscovery = (id: string) => api.get<DeviceDiscovery>(`/api/devices/${id}/discovery`);
export const runDeviceAction = (id: string, action: string, params?: Record<string, unknown>) =>
  api.post<Record<string, unknown>>(`/api/devices/${id}/actions`, { action, params });
export const listRouterOperations = (id: string) =>
  api.get<RouterOperation[]>(`/api/devices/${id}/operations`);
export const recordRouterOperationVerification = (
  deviceId: string, operationId: string,
  data: { status: 'verified' | 'verification_timeout'; attempts: number; version?: string | null; uptime?: string | null; message: string },
) => api.post<{ id: string; status: string }>(
  `/api/devices/${deviceId}/operations/${operationId}/verification`, data,
);
export const getConfigSection = (id: string, section: string) =>
  api.get<{ section: string; records: RouterRecord[] }>(`/api/devices/${id}/config/${section}`);
export const mutateConfigSection = (
  id: string, section: string,
  body: { op: 'add' | 'set' | 'remove'; id?: string; attrs?: Record<string, string | number | boolean>; autoRevertMinutes?: number },
) => api.post<{ ok: boolean; revertJob?: RevertJob | null }>(`/api/devices/${id}/config/${section}`, body);
export const listBackups = (id: string) => api.get<ConfigBackupMeta[]>(`/api/devices/${id}/backups`);
export const takeBackup = (id: string, label?: string) =>
  api.post<ConfigBackupMeta>(`/api/devices/${id}/backups`, { label });
export const getBackup = (bid: string) => api.get<ConfigBackup>(`/api/config-backups/${bid}`);
export const diffBackups = (bid: string, against: string) =>
  api.get<ConfigDiff>(`/api/config-backups/${bid}/diff`, { params: { against } });
export const restoreBackup = (bid: string, revertMinutes = 5) =>
  api.post<{ ok: boolean; importErrors?: string | null; revertJob?: RevertJob | null }>(
    `/api/config-backups/${bid}/restore`, { revertMinutes });
export const listRevertJobs = (id: string) => api.get<RevertJob[]>(`/api/devices/${id}/revert-jobs`);
export const confirmRevertJob = (jid: string) => api.post<{ id: string; status: string }>(`/api/revert-jobs/${jid}/confirm`, {});
export const revertNow = (jid: string) => api.post<Record<string, unknown>>(`/api/revert-jobs/${jid}/revert-now`, {});
export const listTerminalSessions = (id: string) => api.get<TerminalSession[]>(`/api/devices/${id}/terminal-sessions`);

// Sessions
export const listSessions = (params?: { active?: string }) =>
  api.get<Session[]>('/api/sessions', { params });

// Invoices
export const listInvoices = () => api.get<Invoice[]>('/api/invoices');
export const downloadInvoicePDF = (id: string) =>
  api.get(`/api/invoices/${id}/pdf`, { responseType: 'blob' });

// Payments
export const listPayments = (params?: { customerId?: string; invoiceId?: string }) =>
  api.get<Payment[]>('/api/payments', { params });
export const createPayment = (data: any) => api.post('/api/payments/create', data);
export const manualPayment = (data: any) => api.post('/api/payments/manual', data);

// Webhooks
export const mockWebhook = (data: any) => api.post('/api/webhooks/mock', data);

// Vouchers
export const listVouchers = (params?: { status?: string; batchId?: string; planId?: string; search?: string }) =>
  api.get<Voucher[]>('/api/vouchers', { params });
export const listVoucherBatches = () => api.get<VoucherBatch[]>('/api/vouchers/batches');
export const updateVoucherBatch = (batchId: string, action: 'disable' | 'enable' | 'expire') =>
  api.post<{ batchId: string; action: string; affectedCount: number }>(
    `/api/vouchers/batches/${encodeURIComponent(batchId)}/action`, { action }
  );
export const generateVouchers = (data: any) => api.post('/api/vouchers/generate', data);
export const redeemVoucher = (code: string) =>
  api.post('/api/vouchers/redeem', { code });

// Customer portal
export const customerMe = () => api.get<Customer>('/api/customer/me');
export const customerUsage = () => api.get('/api/customer/usage');
export const customerInvoices = () => api.get<Invoice[]>('/api/customer/invoices');

// Notifications
export const listNotifications = (params?: { recipientType?: string; channel?: string; limit?: string }) =>
  api.get('/api/notifications', { params });
export const sendNotification = (data: any) => api.post('/api/notifications/send', data);

// Reports
export const reportRevenue = (params?: { startDate?: string; endDate?: string }) =>
  api.get('/api/reports/revenue', { params });
export const reportByPlan = () => api.get('/api/reports/by-plan');
export const reportChurn = () => api.get('/api/reports/churn');

// Resellers
export const listResellers = () => api.get<Reseller[]>('/api/resellers');
export const createReseller = (data: any) => api.post<Reseller>('/api/resellers', data);
export const listCommissions = (id: string) => api.get(`/api/resellers/${id}/commissions`);

// Audit log
export const listAuditLog = (params?: { actorType?: string; entityType?: string; limit?: string }) =>
  api.get('/api/audit-log', { params });

// Stats
export const getStats = () => api.get<Stats>('/api/stats');

// Tenants
export const listTenants = () => api.get('/api/tenants');
export const createTenant = (data: any) => api.post('/api/tenants', data);

// Support tickets
export const listTickets = (params?: { status?: string; customerId?: string; assignedTo?: string; limit?: string; offset?: string }) =>
  api.get<SupportTicket[]>('/api/support/tickets', { params });
export const createTicket = (data: any) => api.post<SupportTicket>('/api/support/tickets', data);
export const getTicket = (id: string) => api.get<SupportTicket>(`/api/support/tickets/${id}`);
export const addTicketMessage = (id: string, data: any) =>
  api.post(`/api/support/tickets/${id}/messages`, data);
export const updateTicket = (id: string, data: any) =>
  api.patch<SupportTicket>(`/api/support/tickets/${id}`, data);
export const ticketStats = () => api.get('/api/support/tickets/stats');

// Network alerts
export const listNetworkAlerts = (params?: { acknowledged?: string; deviceId?: string; limit?: string }) =>
  api.get<NetworkAlert[]>('/api/network/alerts', { params });
export const createNetworkAlert = (data: any) => api.post<NetworkAlert>('/api/network/alerts', data);
export const acknowledgeAlert = (id: string) =>
  api.patch<NetworkAlert>(`/api/network/alerts/${id}/acknowledge`);

// Bandwidth snapshots
export const createBandwidthSnapshot = (data: any) => api.post('/api/bandwidth/snapshot', data);
export const listBandwidthSnapshots = (params?: { deviceId?: string; customerId?: string; startDate?: string; endDate?: string; limit?: string }) =>
  api.get<BandwidthSnapshot[]>('/api/bandwidth/snapshots', { params });

// Expiry cron
export const runExpiryCron = () => api.post('/api/expiry-cron');

// Wallet
export const getWalletBalance = () => api.get<{ balance: number; currency: string }>('/api/wallet/balance');
export const walletTopUp = (data: any) => api.post('/api/wallet/top-up', data);
export const walletRenewPlan = (data: any) => api.post('/api/wallet/renew-plan', data);
export const walletTransactions = (params?: { customerId?: string; limit?: string }) =>
  api.get('/api/wallet/transactions', { params });
export const walletAutoRenew = () => api.post('/api/wallet/auto-renew');
