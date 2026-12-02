/**
 * Notification Test Script
 * ------------------------
 * Tests email and SMS notification delivery.
 *
 * Usage:
 *   EMAIL_TO=test@example.com node scripts/notify-test.js
 */

require('dotenv').config();
const { Pool } = require('pg');
const NotificationService = require('../lib/notification-service');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('❌ DATABASE_URL is required');
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL });

const emailTo = process.env.EMAIL_TO || 'test@example.com';
const smsTo = process.env.SMS_TO || '+1234567890';

async function run() {
  const notificationService = new NotificationService({
    pool,
    fromEmail: process.env.FROM_EMAIL || 'noreply@isp.local',
    fromName: process.env.FROM_NAME || 'ISP Billing'
  });

  console.log('📧 Testing email...');
  try {
    await notificationService.sendPaymentReceipt({
      customerEmail: emailTo,
      customerName: 'Test Customer',
      invoiceNumber: 'INV-20260101-1234abcd',
      amount: '20.00',
      currency: 'USD'
    });
    console.log('✅ Email sent');
  } catch (err) {
    console.error('❌ Email failed:', err.message);
  }

  console.log('📱 Testing SMS...');
  try {
    await notificationService.sendSMS({
      to: smsTo,
      message: 'Test SMS from MikroTik Billing Server'
    });
    console.log('✅ SMS sent');
  } catch (err) {
    console.error('❌ SMS failed:', err.message);
  }

  await pool.end();
  console.log('✅ Notification test complete');
}

run().catch((err) => {
  console.error('❌ Test failed:', err.message);
  process.exit(1);
});
