const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateCustomerAccessInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Request body must be an object' };
  }
  if (typeof input.blocked !== 'boolean') {
    return { ok: false, error: 'blocked must be a boolean' };
  }
  const reason = input.reason === undefined || input.reason === null
    ? '' : String(input.reason).trim();
  if (reason.length > 500) {
    return { ok: false, error: 'reason must be 500 characters or fewer' };
  }
  return { ok: true, value: { blocked: input.blocked, reason } };
}

function validateActivityLimit(value, fallback = 50) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) return null;
  return parsed;
}

function isUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

module.exports = { validateCustomerAccessInput, validateActivityLimit, isUuid };
