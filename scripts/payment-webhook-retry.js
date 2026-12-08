#!/usr/bin/env node
/**
 * One-shot retry worker for failed Stripe webhook deliveries.
 * Schedule with cron (for example every 2 minutes). Claims are lease-fenced,
 * bounded and safe to run concurrently on multiple application instances.
 */
require('dotenv').config();
const { Pool } = require('pg');
const { PlatformPaymentIntegrations } = require('../lib/platform-payment-integrations');
const { StripeGateway } = require('../lib/payment-gateway');
const { claimWebhookRetries } = require('../lib/webhook-events');
const { processStripeWebhookRetry } = require('../lib/stripe-webhook-retry');

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
  try {
    const integrations = new PlatformPaymentIntegrations(pool);
    const config = await integrations.runtimeConfig('stripe');
    if (!config) {
      console.log('Stripe webhook retry skipped: central Platform Admin integration is disabled');
      return { claimed: 0, processed: 0, failed: 0 };
    }

    const gateway = new StripeGateway(config);
    if (!gateway.stripe) throw new Error('Stripe SDK is not installed; webhook recovery is unavailable');

    const limit = Math.min(100, Math.max(1, Number(process.env.STRIPE_WEBHOOK_RETRY_BATCH_SIZE) || 20));
    const leaseSeconds = Math.min(900, Math.max(30, Number(process.env.STRIPE_WEBHOOK_RETRY_LEASE_SECONDS) || 120));
    let claimed = 0;
    let processed = 0;
    let failed = 0;

    // Claim one row at a time so every lease starts immediately before its
    // provider API call; a large sequential batch cannot expire in the queue.
    while (claimed < limit) {
      const records = await claimWebhookRetries(pool, { limit: 1, leaseSeconds });
      const record = records[0];
      if (!record) break;
      claimed += 1;
      try {
        const result = await processStripeWebhookRetry({ pool, gateway, record });
        if (result.processed) processed += 1;
        console.log(`Stripe webhook retry ${record.event_id}: ${result.processed ? 'processed' : 'lease no longer owned'}`);
      } catch (error) {
        failed += 1;
        // Do not print provider payloads or credentials; the database stores a generic diagnostic.
        console.error(`Stripe webhook retry failed for ${record.event_id}: ${String(error.code || error.type || 'provider_or_settlement_error').slice(0, 100)}`);
      }
    }

    const summary = { claimed, processed, failed };
    console.log('Stripe webhook retry batch complete:', JSON.stringify(summary));
    return summary;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Stripe webhook retry worker stopped:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { main };
