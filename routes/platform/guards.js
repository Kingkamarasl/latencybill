/**
 * Shared guards for /api/platform/* routers: admin-session resolution
 * (cookie realm only, CSRF on mutations) and granular permission checks.
 * Extracted so every platform sub-router (auth, audit, tenants, ...) enforces
 * the exact same realm rules.
 */
const { adminCsrfOk } = require('../../lib/platform-auth');

function makePlatformGuards({ authService, rbac }) {
  /** Admin-session auth; attaches req.staff / req.staffSessionId. CSRF for mutations. */
  async function requireStaffSession(req, res, next) {
    try {
      const session = await authService.resolveStaffSession(req);
      if (!session) return res.status(401).json({ error: 'Staff authentication required' });
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !adminCsrfOk(req)) {
        return res.status(403).json({ error: 'CSRF token missing or invalid' });
      }
      req.staff = session.staff;
      req.staffSessionId = session.sessionId;
      req.staffSessionExpiresAt = session.expiresAt;
      // Expose for the shared audit middleware's actor detection.
      req.user = req.user || {
        id: session.staff.id, username: session.staff.email,
        role: 'platform_staff', actorType: 'platform_staff'
      };
      next();
    } catch (err) { next(err); }
  }

  /** Granular permission gate — ALL listed permissions must be held. */
  function requirePerm(...perms) {
    return (req, res, next) => {
      Promise.resolve(rbac.can(req.staff.id, perms))
        .then((ok) => {
          if (!ok) return res.status(403).json({ error: 'Missing required permission', required: perms });
          next();
        })
        .catch(next);
    };
  }

  return { requireStaffSession, requirePerm };
}

module.exports = { makePlatformGuards };
