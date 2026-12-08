// API client for the platform-admin realm (/api/platform/*).
// Cookie-based session (nb_admin_session, httpOnly) + CSRF double-submit:
// mutations must echo the JS-readable nb_admin_csrf cookie in x-csrf-token.

const CSRF_COOKIE = 'nb_admin_csrf';

function readCookie(name: string): string | null {
  const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : null;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function request(base: string, path: string, opts: { method?: string; body?: unknown } = {}): Promise<Response> {
  const method = opts.method || (opts.body !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = readCookie(CSRF_COOKIE);
    if (csrf) headers['x-csrf-token'] = csrf;
  }
  return fetch(`${base}${path}`, {
    method,
    headers,
    credentials: 'include',
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

async function parseJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new ApiError(res.status, (data && (data as { error?: string }).error) || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown } = {}
): Promise<T> {
  return parseJson(await request('/api/platform', path, opts));
}

// --- Platform system management (mounted on /api/platform/system/*)
// Same admin session cookie + CSRF double-submit as api().

export interface Device {
  id: string;
  name: string;
  ip_address: string;
  secret: string | null;
  model: string | null;
  location: string | null;
  status: string | null;
  last_seen: string | null;
  wg_enabled: boolean;
  wg_public_key: string | null;
  wg_tunnel_ip: string | null;
  wg_port: number | null;
  api_enabled: boolean | null;
  created_at: string;
  updated_at: string;
}

export interface DeviceHealth {
  device: Device;
  diagnostics: {
    status: string;
    radiusTrafficFresh: boolean;
    lastSeen: string | null;
    secondsSinceSeen: number | null;
    activeSessions: number;
    wireguard: { enabled: boolean; tunnelIp: string | null; onboarded: boolean };
    issues: string[];
    recommendation: string | null;
  };
}

export interface NetworkAlert {
  id: string;
  tenant_id: string;
  device_id: string | null;
  alert_type: string;
  severity: string;
  message: string;
  is_acknowledged: boolean;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  created_at: string;
  device_name: string | null;
}

export interface BandwidthSnapshot {
  id: string;
  tenant_id: string;
  device_id: string | null;
  customer_id: string | null;
  input_bytes: number;
  output_bytes: number;
  input_packets: number;
  output_packets: number;
  recorded_at: string;
}

export interface SupportTicket {
  id: string;
  tenant_id: string;
  customer_id: string | null;
  reseller_id: string | null;
  subject: string;
  description: string;
  priority: string;
  status: string;
  assigned_to: string | null;
  created_at: string;
  updated_at: string;
  customer_name: string | null;
  customer_email: string | null;
}

export interface FeatureFlagRow {
  flag: string;
  enabled: boolean;
  tenant_id: string | null;
  updated_at: string;
}

export interface SystemStats {
  tenants: number;
  staff: number;
  devices: number;
  customers: number;
  activeSessions: number;
  unacknowledgedAlerts: number;
  openTickets: number;
}

// --- Typed system management functions --------------------------------------

export async function listDevices(): Promise<Device[]> {
  return api<Device[]>('/system/devices');
}

export async function getDevice(id: string): Promise<Device> {
  return api<Device>(`/system/devices/${id}`);
}

export async function getDeviceHealth(id: string): Promise<DeviceHealth> {
  return api<DeviceHealth>(`/system/devices/${id}/health`);
}

export async function pingDevice(id: string): Promise<{ reachable: boolean; status: string }> {
  return api<{ reachable: boolean; status: string }>(`/system/devices/${id}/ping`, { method: 'POST' });
}

export async function listAlerts(opts?: { acknowledged?: string; deviceId?: string; limit?: number }): Promise<NetworkAlert[]> {
  const p = new URLSearchParams();
  if (opts?.acknowledged !== undefined) p.set('acknowledged', opts.acknowledged);
  if (opts?.deviceId) p.set('deviceId', opts.deviceId);
  if (opts?.limit !== undefined) p.set('limit', String(opts.limit));
  return api<NetworkAlert[]>(`/system/alerts?${p.toString()}`);
}

export async function acknowledgeAlert(id: string): Promise<NetworkAlert> {
  return api<NetworkAlert>(`/system/alerts/${id}/acknowledge`, { method: 'PATCH' });
}

export async function listBandwidthSnapshots(opts?: { deviceId?: string; startDate?: string; endDate?: string; limit?: number }): Promise<BandwidthSnapshot[]> {
  const p = new URLSearchParams();
  if (opts?.deviceId) p.set('deviceId', opts.deviceId);
  if (opts?.startDate) p.set('startDate', opts.startDate);
  if (opts?.endDate) p.set('endDate', opts.endDate);
  if (opts?.limit !== undefined) p.set('limit', String(opts.limit));
  return api<BandwidthSnapshot[]>(`/system/bandwidth/snapshots?${p.toString()}`);
}

export async function listSupportTickets(opts?: { status?: string; limit?: number; offset?: number }): Promise<SupportTicket[]> {
  const p = new URLSearchParams();
  if (opts?.status) p.set('status', opts.status);
  if (opts?.limit !== undefined) p.set('limit', String(opts.limit));
  if (opts?.offset !== undefined) p.set('offset', String(opts.offset));
  return api<SupportTicket[]>(`/system/support/tickets?${p.toString()}`);
}

export async function listFeatureFlags(): Promise<FeatureFlagRow[]> {
  return api<FeatureFlagRow[]>('/system/feature-flags');
}

export async function updateFeatureFlag(flag: string, enabled: boolean, tenantId?: string): Promise<FeatureFlagRow> {
  return api<FeatureFlagRow>(`/system/feature-flags/${flag}`, {
    method: 'PATCH',
    body: { enabled, tenantId }
  });
}

export async function getSystemStats(): Promise<SystemStats> {
  return api<SystemStats>('/system/stats');
}

// --- Types -------------------------------------------------------------------
export interface StaffRoleRef { id: string; name: string }

export interface Staff {
  id: string;
  email: string;
  full_name: string;
  status: 'active' | 'suspended';
  mfa_enabled: boolean;
  ip_allowlist: string[] | null;
  last_login_at: string | null;
  locked_until: string | null;
  created_at: string;
  roles?: StaffRoleRef[];
}

export interface Role {
  id: string;
  name: string;
  description: string | null;
  is_system: boolean;
  permissions: string[];
  created_at: string;
}

export interface Permission {
  id: string;
  module: string;
  label: string;
  description: string | null;
}

export interface Me {
  staff: {
    id: string;
    email: string;
    full_name: string;
    status: string;
    mfa_enabled: boolean;
    last_login_at: string | null;
  };
  roles: { id: string; name: string; is_system: boolean }[];
  permissions: string[];
}

// --- Automation operations ---------------------------------------------------
export interface AutomationJob {
  id: string; tenant_id: string | null; job_key: string; scope_key: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped';
  attempt_count: number; max_attempts: number; idempotency_key: string;
  scheduled_at: string; started_at: string | null; finished_at: string | null;
  result: Record<string, unknown> | null; error_message: string | null;
  created_at: string; updated_at: string;
}
export interface AutomationQueueJob {
  id: string; tenant_id: string | null; job_key: string;
  status: 'queued' | 'running' | 'succeeded' | 'dead';
  attempt_count: number; max_attempts: number; available_at: string;
  lease_expires_at: string | null; locked_by: string | null; last_error: string | null;
  created_at: string; updated_at: string;
}
export interface AutomationSummary {
  queue: { queued: number; running: number; dead: number; oldest_queued_at: string | null };
  metrics: { runs_24h: number; running: number; queued: number; failed_24h: number; failed_total: number; last_run_at: string | null };
  recentFailures: Pick<AutomationJob, 'id' | 'job_key' | 'scope_key' | 'status' | 'error_message' | 'created_at' | 'finished_at'>[];
  byJob: { job_key: string; runs_24h: number; failed_24h: number; last_run_at: string | null }[];
}
export async function getAutomationSummary(): Promise<AutomationSummary> { return api<AutomationSummary>('/automation/summary'); }
export async function listAutomationJobs(opts?: { status?: string; jobKey?: string; tenantId?: string; limit?: number; cursor?: string }): Promise<{ jobs: AutomationJob[]; nextCursor: string | null }> {
  const p = new URLSearchParams();
  if (opts?.status) p.set('status', opts.status);
  if (opts?.jobKey) p.set('jobKey', opts.jobKey);
  if (opts?.tenantId) p.set('tenantId', opts.tenantId);
  if (opts?.limit) p.set('limit', String(opts.limit));
  if (opts?.cursor) p.set('cursor', opts.cursor);
  return api<{ jobs: AutomationJob[]; nextCursor: string | null }>('/automation/jobs?' + p.toString());
}
export async function getAutomationJob(id: string): Promise<AutomationJob> {
  const response = await api<{ job: AutomationJob }>('/automation/jobs/' + encodeURIComponent(id));
  return response.job;
}

export async function listAutomationQueue(status?: string): Promise<{ jobs: AutomationQueueJob[] }> {
  const p = new URLSearchParams();
  if (status) p.set('status', status);
  return api<{ jobs: AutomationQueueJob[] }>('/automation/queue?' + p.toString());
}


// --- Platform-owned payment integrations ------------------------------------
export interface PaymentIntegration {
  id: string; provider: string; enabled: boolean; currency: string;
  secretKeyConfigured: boolean; webhookSecretConfigured: boolean;
  createdAt: string; updatedAt: string;
}
export async function listPaymentIntegrations(): Promise<PaymentIntegration[]> {
  const result = await api<{ integrations: PaymentIntegration[] }>('/integrations/payments');
  return result.integrations;
}
