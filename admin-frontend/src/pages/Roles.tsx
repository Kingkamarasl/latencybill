import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useMe } from '../components/Layout';
import { api, ApiError } from '../lib/api';
import type { Permission, Role } from '../lib/api';

export default function RolesPage() {
  const { me } = useMe();
  const canManage = Boolean(me?.permissions.includes('roles.manage'));

  const [roles, setRoles] = useState<Role[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const map = new Map<string, Permission[]>();
    for (const p of permissions) {
      const list = map.get(p.module) || [];
      list.push(p);
      map.set(p.module, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [permissions]);

  const load = async () => {
    try {
      const [r, p] = await Promise.all([
        api<{ roles: Role[] }>('/roles'),
        api<{ permissions: Permission[] }>('/permissions'),
      ]);
      setRoles(r.roles);
      setPermissions(p.permissions);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load');
    }
  };

  useEffect(() => { void load(); }, []);

  const togglePerm = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const startEdit = (role: Role) => {
    setEditingId(role.id);
    setName(role.name);
    setDescription(role.description || '');
    setSelected(role.permissions);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setName(''); setDescription(''); setSelected([]);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      if (editingId) {
        await api(`/roles/${editingId}`, { method: 'PATCH', body: { name, description, permissionIds: selected } });
      } else {
        await api('/roles', { body: { name, description, permissionIds: selected } });
      }
      cancelEdit();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Save failed');
    }
  };

  const remove = async (role: Role) => {
    if (!window.confirm(`Delete role "${role.name}"?`)) return;
    try {
      await api(`/roles/${role.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Delete failed');
    }
  };

  const permEditor = (
    <form onSubmit={(e) => void submit(e)}>
      <div className="row">
        <div className="field">
          <label htmlFor="r-name">Name</label>
          <input id="r-name" required value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="r-desc">Description</label>
          <input id="r-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      {grouped.map(([mod, perms]) => (
        <div className="perm-group" key={mod}>
          <h4>{mod}</h4>
          <div className="perm-list">
            {perms.map((p) => (
              <label key={p.id} title={p.description || undefined}>
                <input type="checkbox" checked={selected.includes(p.id)} onChange={() => togglePerm(p.id)} />
                {p.id}
              </label>
            ))}
          </div>
        </div>
      ))}
      <div className="row">
        <button className="primary" type="submit">{editingId ? 'Save changes' : 'Create role'}</button>
        {editingId && <button type="button" onClick={cancelEdit}>Cancel</button>}
      </div>
    </form>
  );

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Roles &amp; permissions</h2>
        <span className="muted">{permissions.length} permissions in catalog</span>
      </div>

      {error && <div className="panel error">{error}</div>}

      <div className="panel">
        <table>
          <thead>
            <tr><th>Role</th><th>Type</th><th>Description</th><th>Permissions</th><th /></tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.id}>
                <td><strong>{r.name}</strong></td>
                <td>{r.is_system ? <span className="badge">system</span> : <span className="badge ok">custom</span>}</td>
                <td className="muted">{r.description || '—'}</td>
                <td className="muted">{r.permissions.length}</td>
                <td>
                  {canManage && !r.is_system && (
                    <span className="row">
                      <button onClick={() => startEdit(r)}>Edit</button>
                      <button className="danger" onClick={() => void remove(r)}>Delete</button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted">System roles are immutable — clone the idea into a custom role instead.</p>
      </div>

      {canManage && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>{editingId ? `Edit role` : 'New custom role'}</h3>
          {permEditor}
        </div>
      )}
    </>
  );
}
