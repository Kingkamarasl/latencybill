function invalid(error) {
  return { ok: false, error };
}

function validateVoucherBatchInput(input = {}) {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const count = Number(body.count);
  const maxUses = body.maxUses === undefined ? 1 : Number(body.maxUses);
  const amountPaid = body.amountPaid === undefined || body.amountPaid === null || body.amountPaid === ''
    ? null : Number(body.amountPaid);
  const expiresInDays = body.expiresInDays === undefined || body.expiresInDays === null || body.expiresInDays === ''
    ? null : Number(body.expiresInDays);
  const planId = typeof body.planId === 'string' ? body.planId.trim() : '';
  const batchId = typeof body.batchId === 'string' ? body.batchId.trim() : '';
  const currency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';

  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    return invalid('count must be a whole number between 1 and 1000');
  }
  if (!planId || planId.length > 100) return invalid('A valid planId is required');
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) {
    return invalid('maxUses must be a whole number between 1 and 1000');
  }
  if (amountPaid !== null && (!Number.isFinite(amountPaid) || amountPaid < 0 || amountPaid > 100000000)) {
    return invalid('amountPaid must be a valid non-negative amount');
  }
  if (expiresInDays !== null && (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 3650)) {
    return invalid('expiresInDays must be a whole number between 1 and 3650');
  }
  if (currency && !/^[A-Z]{3}$/.test(currency)) {
    return invalid('currency must be a 3-letter ISO currency code');
  }
  if (batchId.length > 100) return invalid('batchId must be 100 characters or fewer');

  return {
    ok: true,
    value: { count, maxUses, amountPaid, expiresInDays, planId, batchId: batchId || null, currency: currency || null }
  };
}

module.exports = { validateVoucherBatchInput };
