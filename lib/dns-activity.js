function validateDnsSettings(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Request body must be an object' };
  }
  if (typeof input.enabled !== 'boolean') {
    return { ok: false, error: 'enabled must be true or false' };
  }
  const retentionDays = Number(input.retentionDays === undefined ? 7 : input.retentionDays);
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 30) {
    return { ok: false, error: 'retentionDays must be a whole number between 1 and 30' };
  }
  return { ok: true, value: { enabled: input.enabled, retentionDays } };
}

function parseActivityHours(value, fallback = 24) {
  if (value === undefined || value === null || value === '') return fallback;
  const hours = Number(value);
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) return null;
  return hours;
}

module.exports = { validateDnsSettings, parseActivityHours };
