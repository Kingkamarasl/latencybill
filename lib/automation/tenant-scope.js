/**
 * Build the child-process environment for a tenant-owned automation run.
 * The authenticated tenant always overrides any inherited TENANT_ID value.
 */
function tenantScopedEnvironment(baseEnvironment, tenantId) {
  if (!tenantId || typeof tenantId !== 'string' && typeof tenantId !== 'number') {
    throw new TypeError('A valid tenantId is required');
  }
  const normalizedTenantId = String(tenantId).trim();
  if (!normalizedTenantId) throw new TypeError('A valid tenantId is required');

  return {
    ...baseEnvironment,
    TENANT_ID: normalizedTenantId
  };
}

module.exports = { tenantScopedEnvironment };
