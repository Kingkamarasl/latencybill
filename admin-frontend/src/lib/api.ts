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

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown } = {}
): Promise<T> {
  const method = opts.method || (opts.body !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = readCookie(CSRF_COOKIE);
    if (csrf) headers['x-csrf-token'] = csrf;
  }
  const res = await fetch(`/api/platform${path}`, {
    method,
    headers,
    credentials: 'include',
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new ApiError(res.status, (data && (data as { error?: string }).error) || `Request failed (${res.status})`);
  }
  return data as T;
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
