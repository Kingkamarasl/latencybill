export interface User {
  id: string;
  username: string;
  role: string;
  tenant_id?: string | null;
  plan_id?: string;
  company_name?: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}

export interface Customer {
  id: string;
  username: string;
  email?: string | null;
  phone?: string | null;
  status: string;
  credit_balance: number;
  mac_address?: string | null;
  expiry_date?: string | null;
  grace_period_days: number;
  simultaneous_sessions: number;
  static_ip?: string | null;
  plan_id?: string | null;
  plan_name?: string | null;
  speed_download_kbps?: number | null;
  speed_upload_kbps?: number | null;
  created_at: string;
  updated_at: string;
}

export interface Plan {
  id: string;
  name: string;
  description?: string | null;
  price: number;
  currency: string;
  billing_cycle: string;
  speed_download_kbps?: number | null;
  speed_upload_kbps?: number | null;
  data_limit_mb?: number | null;
  is_active: boolean;
  created_at: string;
}

export interface Device {
  id: string;
  name: string;
  ip_address: string;
  secret: string;
  model?: string | null;
  location?: string | null;
  is_active: boolean;
  api_enabled: boolean;
  api_port: number;
  wg_enabled?: boolean;
  wg_public_key?: string | null;
  wg_tunnel_ip?: string | null;
  wg_port?: number | null;
  status: string;
  last_seen?: string | null;
  cpu_load?: string | null;
  uptime?: string | null;
  version?: string | null;
  board_name?: string | null;
  active_users: number;
  created_at: string;
}

export interface DeviceDiagnostics {
  status: string;
  radiusTrafficFresh: boolean;
  lastSeen?: string | null;
  secondsSinceSeen?: number | null;
  activeSessions: number;
  wireguard: {
    enabled: boolean;
    tunnelIp?: string | null;
    onboarded: boolean;
  };
  issues: string[];
  recommendation?: string | null;
}

export interface DeviceHealth {
  device: Device;
  diagnostics: DeviceDiagnostics;
}

export interface WireguardOnboarding {
  device: Device;
  tunnelIp: string;
  routerPublicKey: string;
  serverPeerConfig: string;
  setupScript: string;
}

export interface RouterEnrollment {
  id: string;
  tenant_id: string;
  device_id?: string | null;
  name: string;
  location?: string | null;
  service_type: 'hotspot' | 'pppoe' | 'both';
  wan_interface?: string | null;
  lan_interfaces?: string[];
  routeros_version: string;
  status: 'pending' | 'contacted' | 'completed' | 'expired' | 'revoked';
  attempts: number;
  expires_at: string;
  used_at?: string | null;
  completed_at?: string | null;
  created_at: string;
  // joined fields (list/detail)
  device_name?: string | null;
  adoption_state?: string | null;
  device_last_seen?: string | null;
  device_status?: string | null;
  wg_tunnel_ip?: string | null;
}

export interface AdoptionChecklist {
  scriptGenerated: boolean;
  routerContacted: boolean;
  tunnelUp: boolean;
  radiusVerified: boolean;
  ready: boolean;
}

export interface CreateEnrollmentResponse {
  enrollment: RouterEnrollment;
  token: string;
  ttlMinutes: number;
  bootstrapScript: string;
  warnings: string[];
}

// --- Feature 2: NAS detail ---------------------------------------------------

export interface RouterRecord {
  [key: string]: string | undefined;
}

export interface DiscoverySource {
  ok: boolean;
  error?: string;
  records: RouterRecord[];
}

export interface DeviceDiscovery {
  identity: RouterRecord | null;
  resource: RouterRecord | null;
  neighbors: DiscoverySource;
  capsman: DiscoverySource;
  bridgeHosts: DiscoverySource;
  leases: DiscoverySource;
  arp: DiscoverySource;
  wireless: DiscoverySource;
  hotspotActive: DiscoverySource;
  pppActive: DiscoverySource;
}

export interface DeviceDetail {
  device: Device;
  diagnostics: DeviceDiagnostics;
  recentTerminalSessions: TerminalSession[];
  pendingRevertJobs: RevertJob[];
}

export interface ConfigBackupMeta {
  id: string;
  label?: string | null;
  source: string;
  size_bytes: number;
  created_at: string;
  created_by?: string | null;
}

export interface ConfigBackup extends ConfigBackupMeta {
  contents: string;
}

export interface ConfigDiff {
  base: string;
  against: string;
  method: 'lcs' | 'multiset';
  oldLines: number;
  newLines: number;
  removed: { line: number; text: string }[];
  added: { line: number; text: string }[];
}

export interface RevertJob {
  id: string;
  reason?: string | null;
  deadline: string;
  status: 'pending' | 'confirmed' | 'reverted' | 'failed';
  created_at?: string;
  executed_at?: string | null;
  error_message?: string | null;
  note?: string;
}

export interface RouterOperation {
  id: string;
  actor_name?: string | null;
  action: string;
  parameters: Record<string, string>;
  status: 'requested' | 'dispatched' | 'succeeded' | 'failed' | 'verified' | 'verification_timeout';
  result_summary?: Record<string, unknown>;
  error_message?: string | null;
  requested_at: string;
  dispatched_at?: string | null;
  completed_at?: string | null;
  verification_attempts?: number | null;
  verified_version?: string | null;
  verified_uptime?: string | null;
  verification_message?: string | null;
}

export interface TerminalSession {
  id: string;
  started_by_name?: string | null;
  started_at: string;
  ended_at?: string | null;
  end_reason?: string | null;
  bytes_to_router?: number;
  bytes_from_router?: number;
  recording_path?: string | null;
}

export type ConfigSectionName =
  | 'interfaces' | 'addresses' | 'firewall' | 'queues'
  | 'dhcp' | 'wireguard' | 'wireguardPeers' | 'capsmanConfigs';

export interface ConnectedUser {
  id: string;
  session_id: string;
  customer_id: string;
  username: string;
  customer_status: string;
  mac_address?: string | null;
  ip_address?: string | null;
  device_id: string;
  device_name: string;
  start_time: string;
  last_seen: string;
  input_octets: number;
  output_octets: number;
  terminate_cause?: string | null;
}

export interface CustomerActivitySession {
  id: string;
  session_id: string;
  calling_station_id?: string | null;
  ip_address?: string | null;
  nas_ip_address?: string | null;
  input_octets: number;
  output_octets: number;
  start_time: string;
  stop_time?: string | null;
  is_active: boolean;
  terminate_cause?: string | null;
  updated_at: string;
  device_name?: string | null;
  last_accounting_at?: string | null;
  accounting_updates: number;
}

export interface CustomerActivityResponse {
  customer: Pick<Customer, 'id' | 'username' | 'status'>;
  sessions: CustomerActivitySession[];
  totals: {
    total_sessions: number;
    active_sessions: number;
    total_upload_bytes: number;
    total_download_bytes: number;
  };
}

export interface Session {
  id: string;
  session_id: string;
  calling_station_id?: string | null;
  framed_ip_address?: string | null;
  input_octets: number;
  output_octets: number;
  start_time: string;
  stop_time?: string | null;
  is_active: boolean;
  customer_name: string;
  device_name: string;
}

export interface Invoice {
  id: string;
  invoice_number: string;
  customer_id: string;
  plan_id?: string | null;
  amount: number;
  currency: string;
  status: string;
  issue_date: string;
  due_date?: string | null;
  paid_date?: string | null;
  description?: string | null;
  customer_name?: string;
  plan_name?: string | null;
  created_at: string;
}

export interface Payment {
  id: string;
  invoice_id: string;
  customer_id: string;
  amount: number;
  currency: string;
  method: string;
  provider: string;
  reference?: string | null;
  status: string;
  paid_at: string;
  customer_name?: string;
  invoice_number?: string;
}

export interface VoucherBatch {
  batch_id: string | null;
  total_count: number;
  unused_count: number;
  disabled_count: number;
  redeemed_count: number;
  expired_count: number;
  face_value_total: number;
  created_at: string;
  latest_created_at: string;
  plan_name?: string | null;
  currency: string;
}

export interface Voucher {
  id: string;
  code: string;
  plan_id: string;
  amount_paid: number;
  currency: string;
  status: 'unused' | 'disabled' | 'redeemed' | 'expired' | string;
  expires_at?: string | null;
  disabled_at?: string | null;
  max_uses: number;
  used_count: number;
  redeemed_by?: string | null;
  batch_id?: string | null;
  plan_name?: string;
  redeemed_by_username?: string;
  created_at: string;
}

export interface SupportTicket {
  id: string;
  tenant_id: string;
  customer_id?: string | null;
  reseller_id?: string | null;
  subject: string;
  description: string;
  status: string;
  priority: string;
  assigned_to?: string | null;
  customer_name?: string | null;
  assigned_to_name?: string | null;
  created_at: string;
  updated_at: string;
  messages?: TicketMessage[];
}

export interface TicketMessage {
  id: string;
  ticket_id: string;
  sender_type: string;
  sender_id?: string | null;
  sender_name: string;
  message: string;
  is_internal: boolean;
  created_at: string;
}

export interface NetworkAlert {
  id: string;
  tenant_id: string;
  device_id?: string | null;
  alert_type: string;
  severity: string;
  message: string;
  is_acknowledged: boolean;
  acknowledged_by?: string | null;
  acknowledged_at?: string | null;
  resolved_at?: string | null;
  device_name?: string | null;
  created_at: string;
}

export interface BandwidthSnapshot {
  id: string;
  tenant_id: string;
  device_id?: string | null;
  customer_id?: string | null;
  input_bytes: number;
  output_bytes: number;
  recorded_at: string;
}

export interface Stats {
  totalCustomers: number;
  activeSessions: number;
  totalRevenue: number;
  unpaidInvoices: number;
}

export interface Reseller {
  id: string;
  username: string;
  email?: string | null;
  phone?: string | null;
  company_name?: string | null;
  wallet_balance: number;
  commission_rate: number;
  status: string;
  created_at: string;
}

export interface RouterFirmwareInventoryItem {
  deviceId: string;
  name: string;
  ipAddress: string;
  model?: string | null;
  wireguard: boolean;
  tunnelIp?: string | null;
  reachable: boolean;
  status: string;
  installedVersion?: string | null;
  latestVersion?: string | null;
  channel?: string | null;
  architecture?: string | null;
  boardName?: string | null;
  routerboardCurrentFirmware?: string | null;
  routerboardUpgradeFirmware?: string | null;
  routerboardFirmwareUpdateAvailable?: boolean | null;
  updateAvailable?: boolean | null;
  message?: string | null;
  error?: string | null;
  checkedAt: string;
  partial?: boolean;
  errors?: string[];
}

export interface RouterFirmwareInventory {
  checkedAt: string;
  total: number;
  scanned: number;
  truncated: boolean;
  devices: RouterFirmwareInventoryItem[];
}

export type RouterMaintenanceTaskType =
  | 'firmware_review'
  | 'routeros_upgrade'
  | 'routerboard_upgrade'
  | 'reboot'
  | 'config_backup';

export interface RouterMaintenanceTask {
  id?: string;
  deviceId: string;
  deviceName?: string | null;
  ipAddress?: string | null;
  taskType: RouterMaintenanceTaskType;
  executionStatus?: 'not_scheduled' | 'queued' | 'running' | 'succeeded' | 'failed' | 'manual_review' | 'skipped';
  executionError?: string | null;
  operationId?: string | null;
}

export interface RouterMaintenanceWindow {
  id: string;
  title: string;
  notes?: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string;
  status: 'planned' | 'cancelled';
  approval_status: 'pending' | 'approved' | 'rejected';
  approved_by?: string | null;
  approved_at?: string | null;
  created_at: string;
  updated_at?: string;
  tasks: RouterMaintenanceTask[];
}
