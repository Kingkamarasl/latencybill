/**
 * Shared device utilities — used by both the tenant-scoped /api/* routes
 * (server.js) and the platform /api/platform/system/* routes.
 */

/** Strip secrets that must never leave the server in list/detail responses. */
function sanitizeDevice(row) {
  if (!row) return row;
  const { wg_private_key, api_password, ...rest } = row;
  return rest;
}

module.exports = { sanitizeDevice };
