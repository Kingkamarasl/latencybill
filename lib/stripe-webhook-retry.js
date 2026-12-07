/**
 * Replays a previously verified Stripe event from Stripe's Events API.
 * This path never accepts client-supplied payloads; it fetches the event using
 * the centrally configured Stripe API credential and reuses transactional
 * payment settlement protections.
 */
const { completeWebhookPayment } = require('./payment-settlement');
const { markWebhookProcessed, markWebhookFailed } = require('./webhook-events');

async function processStripeWebhookRetry({ pool, gateway, record }) {
  if (!pool || !gateway || !record || !record.event_id || !record.retry_lease_token) {
    throw new TypeError('pool, gateway, and a leased webhook record are required');
  }

  try {
    const event = await gateway.retrieveEvent(record.event_id);
    if (!event || event.id !== record.event_id || (record.event_type && event.type !== record.event_type)) {
      throw new Error('Stripe event lookup did not match the recorded event');
    }

    if (event.type === 'checkout.session.completed') {
      const session = event.data && event.data.object;
      const metadata = session && session.metadata;
      const customerId = metadata && metadata.customerId;
      const invoiceId = metadata && metadata.invoiceId;
      if (!customerId || !invoiceId || !session.id || session.amount_total === undefined) {
        throw new Error('Completed checkout is missing required payment metadata');
      }
      if (session.payment_status !== 'paid') {
        throw new Error('Checkout session is not confirmed as paid by Stripe');
      }

      const currency = String(session.currency || gateway.currency || 'USD').toUpperCase();
      const amount = gateway.fromSmallestUnit(session.amount_total, currency);
      const settlement = await completeWebhookPayment(pool, {
        provider: 'stripe',
        invoiceId,
        customerId,
        amount,
        currency,
        intentId: session.id
      });
      if (!settlement.ok) throw new Error(settlement.reason || 'Payment settlement validation failed');
    }

    const completed = await markWebhookProcessed(pool, {
      provider: 'stripe',
      eventId: record.event_id,
      leaseToken: record.retry_lease_token
    });
    return { processed: completed, staleLease: !completed, eventType: event.type };
  } catch (error) {
    await markWebhookFailed(pool, {
      provider: 'stripe',
      eventId: record.event_id,
      leaseToken: record.retry_lease_token
    }).catch(() => {});
    throw error;
  }
}

module.exports = { processStripeWebhookRetry };
