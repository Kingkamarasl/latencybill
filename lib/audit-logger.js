/**
 * Audit Logger
 * ------------
 * Records who changed what, especially for money and plans.
 * Provides:
 *   - auditLog(actor, action, entityType, entityId, oldValues, newValues, req)
 *   - auditMiddleware() - Express middleware to auto-log mutations
 */

class AuditLogger {
  constructor(pool) {
    this.pool = pool;
  }

  async log({
    actorType,
    actorId,
    actorUsername,
    action,
    entityType,
    entityId,
    tenantId,
    oldValues,
    newValues,
    ipAddress,
    userAgent
  }) {
    try {
      await this.pool.query(`
        INSERT INTO audit_log
          (actor_type, actor_id, actor_username, action, entity_type, entity_id, tenant_id, old_values, new_values, ip_address, user_agent)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      `, [actorType, actorId, actorUsername, action, entityType, entityId,
          tenantId || null,
          oldValues ? JSON.stringify(oldValues) : null,
          newValues ? JSON.stringify(newValues) : null,
          ipAddress, userAgent]);
    } catch (err) {
      // Don't throw - audit logging shouldn't break the main flow
      console.error('⚠️ Audit log failed:', err.message);
    }
  }
}

/**
 * Express middleware factory.
 * Automatically audits mutating (POST/PUT/PATCH/DELETE) /api requests.
 * Reads req.body and compares with previous DB state for PATCH/PUT.
 *
 * NOTE: this middleware runs BEFORE route-level authenticateToken, so the
 * actor (req.user) is read in the res.send hook — by then the route handler
 * has authenticated the request.
 */
function auditMiddleware(pool) {
  const logger = new AuditLogger(pool);
  const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

  return async (req, res, next) => {
    if (!MUTATING.has(req.method)) return next();

    // req.originalUrl includes the /api mount prefix (req.path does not)
    const urlPath = (req.originalUrl || req.path).split('?')[0];
    const entityMatch = urlPath.match(/\/api\/([\w-]+)/);
    const entityType = entityMatch ? entityMatch[1] : null;
    const idMatch = urlPath.match(/\/([0-9a-fA-F-]{36})(?:\/|$)/);
    const entityId = idMatch ? idMatch[1] : null;

    // Capture old state for updates
    let oldValues = null;
    if ((req.method === 'PATCH' || req.method === 'PUT') && entityId && entityType) {
      try {
        const tableMap = {
          customers: 'customers',
          invoices: 'invoices',
          plans: 'plans',
          payments: 'payments',
          devices: 'mikrotik_devices',
          vouchers: 'vouchers',
          tenants: 'tenants',
          resellers: 'resellers'
        };
        const table = tableMap[entityType];
        if (table) {
          const result = await pool.query(`SELECT * FROM ${table} WHERE id = $1`, [entityId]);
          if (result.rows.length > 0) {
            oldValues = result.rows[0];
            // Never persist credentials into the audit log
            delete oldValues.password_hash;
            delete oldValues.secret;
            delete oldValues.api_password;
          }
        }
      } catch (_) {}
    }

    // Proceed with the request
    const originalSend = res.send;
    res.send = function (body) {
      // Log after the response is sent (async, don't block). req.user and
      // req.tenant are populated by then.
      setImmediate(async () => {
        try {
          const actor = req.user || {};
          let newValues = null;
          if (req.method === 'DELETE') {
            newValues = { deleted: true };
          } else if (req.body && typeof req.body === 'object') {
            newValues = { ...req.body };
            delete newValues.password;
            delete newValues.password_hash;
            delete newValues.secret;
          }

          const actionMap = {
            POST: 'create',
            PUT: 'update',
            PATCH: 'update',
            DELETE: 'delete'
          };

          await logger.log({
            actorType: actor.role || actor.actorType || 'anonymous',
            actorId: actor.id || null,
            actorUsername: actor.username || null,
            action: actionMap[req.method] || req.method.toLowerCase(),
            entityType,
            entityId,
            tenantId: req.tenant ? req.tenant.id : null,
            oldValues,
            newValues,
            ipAddress: req.ip || (req.connection && req.connection.remoteAddress),
            userAgent: req.get('User-Agent')
          });
        } catch (_) {}
      });

      return originalSend.call(this, body);
    };

    next();
  };
}

module.exports = { AuditLogger, auditMiddleware };
