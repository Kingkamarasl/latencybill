function canUnblockSubscriber(customer, hasOverdueInvoice = false, now = Date.now()) {
  if (!customer || customer.status !== 'suspended') {
    return { ok: false, error: 'Customer is not blocked or suspended' };
  }
  if (hasOverdueInvoice) {
    return { ok: false, error: 'Customer has an overdue invoice. Resolve billing before unblocking.' };
  }
  if (customer.expiry_date) {
    const graceDays = Number.parseInt(customer.grace_period_days, 10) || 0;
    const deadline = new Date(customer.expiry_date).getTime() + graceDays * 86400000;
    if (!Number.isFinite(deadline) || deadline <= now) {
      return { ok: false, error: 'Customer access has expired. Resolve the subscription before unblocking.' };
    }
  }
  return { ok: true };
}

function normalizeBlockReason(value) {
  return typeof value === 'string' ? value.trim().slice(0, 250) : '';
}

module.exports = { canUnblockSubscriber, normalizeBlockReason };
