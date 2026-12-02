/**
 * Platform RBAC — granular permissions, named roles, and per-staff
 * effective-permission resolution with a short-lived cache.
 *
 * Permission IDs mirror the seeded catalog in
 * scripts/migrations/005_platform_rbac.sql ('tenants.suspend', ...).
 * Roles are additive: a staff member's effective permissions are the union
 * across all assigned roles. System roles (is_system) are immutable through
 * the API; custom roles exist so tenants of the platform can shape access.
 */
const { httpError } = require('./auth-v2');

const CACHE_TTL_MS = 30000;

const SYSTEM_ROLE_NAMES = ['owner', 'finance', 'support', 'operations', 'content', 'analyst'];

class RbacService {
  constructor(pool, { cacheTtlMs = CACHE_TTL_MS } = {}) {
    this.pool = pool;
    this.cacheTtlMs = cacheTtlMs;
    this.cache = new Map(); // staffId -> { perms: Set<string>, ts: number }
  }

  invalidate(staffId = null) {
    if (staffId) this.cache.delete(staffId);
    else this.cache.clear();
  }

  async listPermissions() {
    const res = await this.pool.query(
      'SELECT id, module, label, description FROM permissions ORDER BY module, id'
    );
    return res.rows;
  }

  async listRoles() {
    const res = await this.pool.query(`
      SELECT r.id, r.name, r.description, r.is_system, r.created_at,
             COALESCE(array_agg(p.permission_id) FILTER (WHERE p.permission_id IS NOT NULL), '{}') AS permissions
      FROM staff_roles r
      LEFT JOIN staff_role_permissions p ON p.role_id = r.id
      GROUP BY r.id
      ORDER BY r.is_system DESC, r.name
    `);
    return res.rows;
  }

  async _assertPermissionsExist(permissionIds) {
    if (!Array.isArray(permissionIds)) throw httpError(400, 'permissionIds must be an array');
    const unique = [...new Set(permissionIds)];
    if (unique.length === 0) return unique;
    const res = await this.pool.query(
      'SELECT id FROM permissions WHERE id = ANY($1::text[])', [unique]
    );
    if (res.rows.length !== unique.length) {
      const known = new Set(res.rows.map((r) => r.id));
      const unknown = unique.filter((p) => !known.has(p));
      throw httpError(400, `Unknown permission(s): ${unknown.join(', ')}`);
    }
    return unique;
  }

  async _assertRolesExist(roleIds) {
    if (!Array.isArray(roleIds)) throw httpError(400, 'roleIds must be an array');
    const unique = [...new Set(roleIds)];
    if (unique.length === 0) return unique;
    const res = await this.pool.query(
      'SELECT id FROM staff_roles WHERE id = ANY($1::uuid[])', [unique]
    );
    if (res.rows.length !== unique.length) throw httpError(400, 'One or more roles do not exist');
    return unique;
  }

  async createRole({ name, description = null, permissionIds = [] }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw httpError(400, 'Role name is required');
    if (SYSTEM_ROLE_NAMES.includes(cleanName.toLowerCase())) {
      throw httpError(400, 'Role name is reserved');
    }
    const perms = await this._assertPermissionsExist(permissionIds);

    let role;
    try {
      const res = await this.pool.query(
        'INSERT INTO staff_roles (name, description) VALUES ($1, $2) RETURNING id, name, description, is_system, created_at',
        [cleanName, description]
      );
      role = res.rows[0];
    } catch (err) {
      if (err && err.code === '23505') throw httpError(409, 'A role with that name already exists');
      throw err;
    }
    await this._replaceRolePermissions(role.id, perms);
    return { ...role, permissions: perms };
  }

  async _replaceRolePermissions(roleId, permissionIds) {
    await this.pool.query('DELETE FROM staff_role_permissions WHERE role_id = $1', [roleId]);
    for (const pid of permissionIds) {
      await this.pool.query(
        'INSERT INTO staff_role_permissions (role_id, permission_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [roleId, pid]
      );
    }
    this.invalidate(); // role membership affects every holder's effective set
  }

  async updateRole(roleId, { name, description, permissionIds }) {
    const role = await this._getRole(roleId);
    if (!role) throw httpError(404, 'Role not found');
    if (role.is_system) throw httpError(400, 'System roles are immutable');

    if (name !== undefined) {
      const cleanName = String(name).trim();
      if (!cleanName) throw httpError(400, 'Role name cannot be empty');
      if (SYSTEM_ROLE_NAMES.includes(cleanName.toLowerCase())) {
        throw httpError(400, 'Role name is reserved');
      }
      await this.pool.query(
        'UPDATE staff_roles SET name = $2, updated_at = NOW() WHERE id = $1', [roleId, cleanName]
      );
    }
    if (description !== undefined) {
      await this.pool.query(
        'UPDATE staff_roles SET description = $2, updated_at = NOW() WHERE id = $1', [roleId, description]
      );
    }
    if (permissionIds !== undefined) {
      const perms = await this._assertPermissionsExist(permissionIds);
      await this._replaceRolePermissions(roleId, perms);
    }
    const updated = await this._getRole(roleId);
    return updated;
  }

  async deleteRole(roleId) {
    const role = await this._getRole(roleId);
    if (!role) throw httpError(404, 'Role not found');
    if (role.is_system) throw httpError(400, 'System roles cannot be deleted');
    const assigned = await this.pool.query(
      'SELECT COUNT(*)::int AS n FROM staff_role_assignments WHERE role_id = $1', [roleId]
    );
    if (assigned.rows[0].n > 0) {
      throw httpError(409, 'Role is assigned to staff — unassign it first');
    }
    await this.pool.query('DELETE FROM staff_roles WHERE id = $1', [roleId]);
    this.invalidate();
    return { id: roleId };
  }

  async _getRole(roleId) {
    const res = await this.pool.query(`
      SELECT r.id, r.name, r.description, r.is_system, r.created_at,
             COALESCE(array_agg(p.permission_id) FILTER (WHERE p.permission_id IS NOT NULL), '{}') AS permissions
      FROM staff_roles r
      LEFT JOIN staff_role_permissions p ON p.role_id = r.id
      WHERE r.id = $1
      GROUP BY r.id
    `, [roleId]);
    return res.rows[0] || null;
  }

  async assignRoles(staffId, roleIds, grantedBy = null) {
    const roles = await this._assertRolesExist(roleIds);
    await this.pool.query('DELETE FROM staff_role_assignments WHERE staff_id = $1', [staffId]);
    for (const rid of roles) {
      await this.pool.query(
        'INSERT INTO staff_role_assignments (staff_id, role_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [staffId, rid, grantedBy]
      );
    }
    this.invalidate(staffId);
    return { staffId, roleIds: roles };
  }

  async rolesOf(staffId) {
    const res = await this.pool.query(`
      SELECT r.id, r.name, r.is_system
      FROM staff_role_assignments a
      JOIN staff_roles r ON r.id = a.role_id
      WHERE a.staff_id = $1
      ORDER BY r.name
    `, [staffId]);
    return res.rows;
  }

  async effectivePermissions(staffId) {
    const hit = this.cache.get(staffId);
    if (hit && Date.now() - hit.ts < this.cacheTtlMs) return hit.perms;
    const res = await this.pool.query(`
      SELECT DISTINCT p.permission_id
      FROM staff_role_assignments a
      JOIN staff_role_permissions p ON p.role_id = a.role_id
      WHERE a.staff_id = $1
    `, [staffId]);
    const perms = new Set(res.rows.map((r) => r.permission_id));
    this.cache.set(staffId, { perms, ts: Date.now() });
    return perms;
  }

  /** True when the staff member holds ALL of the given permissions. */
  async can(staffId, perms) {
    const required = Array.isArray(perms) ? perms : [perms];
    if (required.length === 0) return true;
    const held = await this.effectivePermissions(staffId);
    return required.every((p) => held.has(p));
  }
}

module.exports = { RbacService, SYSTEM_ROLE_NAMES };
