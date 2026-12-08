const SENTINEL_TENANT_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Atomically claim a notification slot. A unique expression index ensures
 * concurrent workers cannot both claim the same tenant/recipient/template/
 * channel combination. A successful send is suppressed for cooldownHours.
 */
async function claimNotification(pool, {
  tenantId = null,
  recipientId,
  template,
  channel = 'email',
  leaseMinutes = 15,
  cooldownHours = 20
}) {
  if (!recipientId || !template || !channel) {
    throw new TypeError('recipientId, template, and channel are required');
  }
  if (!Number.isInteger(leaseMinutes) || leaseMinutes < 1) {
    throw new TypeError('leaseMinutes must be a positive integer');
  }
  if (!Number.isInteger(cooldownHours) || cooldownHours < 1) {
    throw new TypeError('cooldownHours must be a positive integer');
  }

  const result = await pool.query(`
    INSERT INTO automation_notification_claims
      (tenant_id, recipient_id, template, channel, status, claimed_at, lease_until)
    VALUES ($1, $2, $3, $4, 'pending', NOW(), NOW() + ($5 * interval '1 minute'))
    ON CONFLICT (
      (COALESCE(tenant_id, '${SENTINEL_TENANT_ID}'::uuid)),
      recipient_id, template, channel
    )
    DO UPDATE SET
      status = 'pending',
      claimed_at = NOW(),
      lease_until = NOW() + ($5 * interval '1 minute'),
      last_error = NULL,
      updated_at = NOW()
    WHERE
      (automation_notification_claims.last_sent_at IS NULL
       OR automation_notification_claims.last_sent_at <= NOW() - ($6 * interval '1 hour'))
      AND
      (automation_notification_claims.status <> 'pending'
       OR automation_notification_claims.lease_until <= NOW())
    RETURNING id
  `, [tenantId, recipientId, template, channel, leaseMinutes, cooldownHours]);

  return result.rows[0] ? result.rows[0].id : null;
}

async function markNotificationSent(pool, claimId) {
  const result = await pool.query(`
    UPDATE automation_notification_claims
    SET status = 'sent', last_sent_at = NOW(), lease_until = NULL,
        last_error = NULL, updated_at = NOW()
    WHERE id = $1 AND status = 'pending'
    RETURNING id
  `, [claimId]);
  return result.rowCount === 1;
}

async function markNotificationFailed(pool, claimId, error) {
  const message = String(error && error.message ? error.message : error || 'Unknown notification error')
    .slice(0, 1000);
  const result = await pool.query(`
    UPDATE automation_notification_claims
    SET status = 'failed', lease_until = NULL, last_error = $2, updated_at = NOW()
    WHERE id = $1 AND status = 'pending'
    RETURNING id
  `, [claimId, message]);
  return result.rowCount === 1;
}

module.exports = {
  claimNotification,
  markNotificationSent,
  markNotificationFailed
};
