#!/usr/bin/env node
/**
 * Idempotently enqueue the platform-wide expiry cycle for the current UTC hour.
 * Run this from cron every 5 minutes; the idempotency key limits it to one job/hour.
 */
require('dotenv').config();
const { Pool } = require('pg');
const { enqueueJob } = require('../lib/automation/job-queue');

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    const active = await pool.query(`
      SELECT id, status, available_at
      FROM automation_jobs
      WHERE job_key = 'expiry_cron' AND status IN ('queued', 'running')
      ORDER BY created_at ASC
      LIMIT 1
    `);
    if (active.rows[0]) {
      console.log(`Expiry automation already has active job ${active.rows[0].id} (${active.rows[0].status}); skipping enqueue`);
      return active.rows[0];
    }

    const now = new Date();
    now.setUTCMinutes(0, 0, 0);
    const hourKey = now.toISOString().slice(0, 13);
    const job = await enqueueJob(pool, {
      jobKey: 'expiry_cron',
      payload: {},
      idempotencyKey: `expiry_cron:platform:${hourKey}`,
      availableAt: now,
      maxAttempts: 3
    });
    console.log(`Expiry automation job ${job.id} is ${job.status} (scheduled ${job.available_at})`);
    return job;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => { console.error('Automation scheduler failed:', err.message); process.exitCode = 1; });
}
module.exports = { main };
