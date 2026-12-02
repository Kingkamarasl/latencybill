import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { PermGate, useMe } from '../components/Layout';
import { api, ApiError } from '../lib/api';
import type { Role, Staff } from '../lib/api';

export default function StaffPage() {
  const { me } = useMe();
  const [staff, setStaff] = useState<Staff[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // Create form
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [createRoles, setCreateRoles] = useState<string[]>([]);

  const load = async () => {
    try {
      const [s, r] = await Promise.all([
        api<{ staff: Staff[] }>('/staff'),
        api<{ roles: Role[] }>('/roles'),
      ]);
      setStaff(s.staff);
      setRoles(r.roles);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load');
    }
  };

  useEffect(() => { void load(); }, []);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/staff', { body: { email, fullName, password, roleIds: createRoles } });
      setEmail(''); setFullName(''); setPassword(''); setCreateRoles([]);
      setShowCreate(false);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Create failed');
    }
  };

  const toggleStatus = async (s: Staff) => {
    const next = s.status === 'active' ? 'suspended' : 'active';
    const verb = next === 'suspended' ? 'suspend' : 'reactivate';
    if (!window.confirm(`Really ${verb} ${s.email}?`)) return;
    try {
      await api(`/staff/${s.id}`, { method: 'PATCH', body: { status: next } });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Update failed');
    }
  };

  const assignRoles = async (s: Staff, roleIds: string[]) => {
    try {
      await api(`/staff/${s.id}/roles`, { body: { roleIds } });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Role assignment failed');
    }
  };

  const canManage = Boolean(me?.permissions.includes('staff.manage'));
  const canRoles = Boolean(me?.permissions.includes('roles.manage'));

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Staff</h2>
        <PermGate perm="staff.manage">
          <button className="primary" onClick={() => setShowCreate((v) => !v)}>
            {showCreate ? 'Close' : 'New staff account'}
          </button>
        </PermGate>
      </div>

      {error && <div className="panel error">{error}</div>}

      {showCreate && canManage && (
        <div className="panel">
          <form onSubmit={(e) => void create(e)}>
            <div className="row">
              <div className="field">
                <label htmlFor="s-email">Email</label>
                <input id="s-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="s-name">Full name</label>
                <input id="s-name" required value={fullName} onChange={(e) => setFullName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="s-pass">Temporary password</label>
                <input id="s-pass" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
            </div>
            <div className="field" style={{ marginTop: 10 }}>
              <label>Roles</label>
              <div className="perm-list">
                {roles.map((r) => (
                  <label key={r.id}>
                    <input
                      type="checkbox"
                      checked={createRoles.includes(r.id)}
                      onChange={(e) =>
                        setCreateRoles((prev) =>
                          e.target.checked ? [...prev, r.id] : prev.filter((x) => x !== r.id)
                        )
                      }
                    />
                    {r.name}
                  </label>
                ))}
              </div>
            </div>
            <p className="muted">
              The new staff member enrolls MFA on first login — no session is issued without a TOTP code.
            </p>
            <button className="primary" type="submit">Create</button>
          </form>
        </div>
      )}

      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>Email</th><th>Name</th><th>Roles</th><th>MFA</th><th>Status</th>
              <th>Last login</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {staff.map((s) => (
              <tr key={s.id}>
                <td>{s.email}</td>
                <td>{s.full_name}</td>
                <td>
                  {canRoles ? (
                    roles.map((r) => {
                      const assigned = (s.roles || []).some((x) => x.id === r.id);
                      return (
                        <label key={r.id} className="badge" style={{ cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            style={{ padding: 0, marginRight: 4 }}
                            checked={assigned}
                            onChange={(e) => {
                              const current = (s.roles || []).map((x) => x.id);
                              const next = e.target.checked
                                ? [...current, r.id]
                                : current.filter((x) => x !== r.id);
                              void assignRoles(s, next);
                            }}
                          />
                          {r.name}
                        </label>
                      );
                    })
                  ) : (
                    (s.roles || []).map((r) => <span key={r.id} className="badge">{r.name}</span>)
                  )}
                </td>
                <td>{s.mfa_enabled ? <span className="badge ok">on</span> : <span className="badge warn">pending first login</span>}</td>
                <td>
                  {s.status === 'active'
                    ? <span className="badge ok">active</span>
                    : <span className="badge danger">suspended</span>}
                  {s.locked_until && <span className="badge warn">locked</span>}
                </td>
                <td className="muted">{s.last_login_at ? new Date(s.last_login_at).toLocaleString() : '—'}</td>
                <td>
                  {canManage && s.id !== me?.staff.id && (
                    <button className={s.status === 'active' ? 'danger' : ''} onClick={() => void toggleStatus(s)}>
                      {s.status === 'active' ? 'Suspend' : 'Reactivate'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
