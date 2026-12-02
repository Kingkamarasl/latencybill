// Auth V2 client — cookie-session based (signup/login/MFA/sessions/invites).
// The session cookie is httpOnly; only the CSRF cookie is readable, and it is
// echoed back in the X-CSRF-Token header (double-submit pattern).
import axios from 'axios';

const API_BASE = import.meta.env.VITE_API_BASE || 'http://localhost:3000';

export function getCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export const apiV2 = axios.create({
  baseURL: API_BASE,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

apiV2.interceptors.request.use((config) => {
  const csrf = getCookie('nb_csrf');
  if (csrf) config.headers['X-CSRF-Token'] = csrf;
  return config;
});

export interface V2User {
  id: string;
  tenant_id: string;
  email: string;
  full_name: string;
  role: 'owner' | 'technician' | 'accountant' | 'support';
  status: string;
  phone: string | null;
  email_verified: boolean;
  phone_verified: boolean;
  mfa_enabled: boolean;
}

export interface V2LoginResult {
  token: string;
  user: V2User;
  csrfToken: string;
  mfaRequired?: undefined;
}

export interface V2MfaChallenge {
  mfaRequired: true;
  loginTicket: string;
}

export interface V2Session {
  id: string;
  user_agent: string | null;
  ip_address: string | null;
  created_at: string;
  last_seen_at: string | null;
  expires_at: string;
}

export interface V2Invite {
  id: string;
  email: string;
  role: string;
  status: string;
  expires_at: string;
  created_at: string;
  accepted_at: string | null;
}

// --- public (pre-auth) ---
export const v2Signup = (data: {
  businessName: string; email: string; fullName: string; password: string;
  phone?: string; country?: string; captchaToken?: string;
}) => apiV2.post<{ userId: string; tenantId: string; subdomain: string }>('/api/auth/v2/signup', data);

export const v2Login = (email: string, password: string, captchaToken?: string) =>
  apiV2.post<V2LoginResult | V2MfaChallenge>('/api/auth/v2/login', { email, password, captchaToken });

export const v2LoginMfa = (loginTicket: string, code: string) =>
  apiV2.post<V2LoginResult>('/api/auth/v2/login/mfa', { loginTicket, code });

export const v2Logout = () => apiV2.post('/api/auth/v2/logout');

export const v2ResendVerification = (email: string) =>
  apiV2.post('/api/auth/v2/resend-verification', { email });

export const v2VerifyEmail = (token: string) =>
  apiV2.post<{ ok: boolean }>('/api/auth/v2/verify-email', { token });

export const v2ForgotPassword = (email: string) =>
  apiV2.post('/api/auth/v2/forgot-password', { email });

export const v2ResetPassword = (token: string, password: string) =>
  apiV2.post<{ ok: boolean }>('/api/auth/v2/reset-password', { token, password });

export const v2InviteInfo = (token: string) =>
  apiV2.get<{ email: string; role: string; tenantName: string }>('/api/auth/v2/invites/info', { params: { token } });

export const v2AcceptInvite = (token: string, fullName: string, password: string) =>
  apiV2.post<V2LoginResult>('/api/auth/v2/invites/accept', { token, fullName, password });

// --- authenticated (cookie session) ---
export const v2Me = () =>
  apiV2.get<{ user: V2User; tenant: { id: string; name: string; subdomain: string; trial_ends_at: string | null; subscription_status: string } | null; token: string }>('/api/auth/v2/me');

export const v2ListSessions = () =>
  apiV2.get<{ sessions: V2Session[]; currentSessionId: string }>('/api/auth/v2/sessions');

export const v2RevokeSession = (id: string) =>
  apiV2.delete(`/api/auth/v2/sessions/${id}`);

export const v2RevokeOtherSessions = () =>
  apiV2.post('/api/auth/v2/sessions/revoke-others');

export const v2MfaSetup = () =>
  apiV2.post<{ secret: string; otpauthUri: string }>('/api/auth/v2/mfa/setup');

export const v2MfaEnable = (code: string) =>
  apiV2.post<{ ok: boolean }>('/api/auth/v2/mfa/enable', { code });

export const v2MfaDisable = (password: string) =>
  apiV2.post<{ ok: boolean }>('/api/auth/v2/mfa/disable', { password });

export const v2SendPhoneCode = (phone: string) =>
  apiV2.post('/api/auth/v2/phone/send-code', { phone });

export const v2VerifyPhoneCode = (code: string) =>
  apiV2.post('/api/auth/v2/phone/verify-code', { code });

export const v2ListInvites = () =>
  apiV2.get<{ invites: V2Invite[] }>('/api/auth/v2/invites');

export const v2CreateInvite = (email: string, role: string) =>
  apiV2.post<{ inviteId: string }>('/api/auth/v2/invites', { email, role });

export const v2RevokeInvite = (id: string) =>
  apiV2.post(`/api/auth/v2/invites/${id}/revoke`);
