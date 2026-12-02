/**
 * Tenant impersonation tokens (platform-admin stage 3).
 *
 * An impersonation token is a TENANT-realm JWT (aud netbill-tenant-v2) so the
 * existing dashboard guards accept it unchanged — but it carries:
 *   - role 'readonly'       (mutation routes guarded by requireRole refuse it)
 *   - actorType 'impersonation'
 *   - imp { grantId, staffId }  (provenance for audit + read-only enforcement)
 *   - exp == grant expiry (hard cap 60 minutes, enforced by the service)
 *
 * Read-only enforcement is belt-and-braces: authenticateToken in server.js
 * rejects any non-GET request carrying an `imp` claim, no matter which role
 * guards a route uses.
 */
const jwt = require('jsonwebtoken');
const { TENANT_AUD } = require('./auth-v2');

const IMPERSONATION_ROLE = 'readonly';
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

function signImpersonationToken({ staff, grant, tenantId, config }) {
  const ttlSeconds = Math.max(
    30,
    Math.round((new Date(grant.expires_at).getTime() - Date.now()) / 1000)
  );
  return jwt.sign(
    {
      id: staff.id,
      username: staff.email,
      role: IMPERSONATION_ROLE,
      actorType: 'impersonation',
      tenant_id: tenantId,
      imp: { grantId: grant.id, staffId: staff.id }
    },
    config.jwtSecret,
    { audience: TENANT_AUD, expiresIn: ttlSeconds }
  );
}

function isImpersonating(user) {
  return Boolean(user && user.imp);
}

/** True when the request must be blocked (mutation during impersonation). */
function isBlockedImpersonationRequest(user, method) {
  return isImpersonating(user) && !SAFE_METHODS.includes(method);
}

module.exports = {
  signImpersonationToken, isImpersonating, isBlockedImpersonationRequest,
  IMPERSONATION_ROLE, SAFE_METHODS
};
