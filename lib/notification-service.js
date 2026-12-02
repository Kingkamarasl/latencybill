/**
 * Notification Service
 * --------------------
 * Sends email and SMS notifications.
 * Supports Nodemailer (email) and Twilio (SMS), with mock fallback for dev.
 * All notifications are logged to notification_log for audit/tracking.
 */

const nodemailer = require('nodemailer');
const { Pool } = require('pg');

class NotificationService {
  constructor({ pool, fromEmail, fromName, twilioAccountSid, twilioAuthToken, twilioFromNumber, baseUrl }) {
    this.pool = pool;
    this.fromEmail = fromEmail || 'noreply@isp.local';
    this.fromName = fromName || 'ISP Billing';
    this.baseUrl = baseUrl || 'http://localhost:3000';

    // Email transporter
    if (process.env.SMTP_HOST) {
      this.transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT, 10) || 587,
        secure: process.env.SMTP_SECURE === 'true',
        auth: process.env.SMTP_USER
          ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
          : undefined
      });
    } else {
      // Mock transporter for dev (writes to console)
      this.transporter = nodemailer.createTransport({
        streamTransport: true,
        newline: 'unix',
        logger: false
      });
    }

    // SMS client
    if (twilioAccountSid && twilioAuthToken) {
      try {
        const twilio = require('twilio');
        this.twilioClient = twilio(twilioAccountSid, twilioAuthToken);
        this.twilioFromNumber = twilioFromNumber;
      } catch (_) {
        this.twilioClient = null;
      }
    } else {
      this.twilioClient = null;
    }
  }

  /**
   * Render a template by replacing {{placeholders}}
   */
  _render(template, vars = {}) {
    let html = template.html_body || '';
    let text = template.text_body || '';
    let subject = template.subject || '';

    Object.entries(vars || {}).forEach(([key, value]) => {
      const re = new RegExp(`{{${key}}}`, 'g');
      html = html.replace(re, value);
      text = text.replace(re, value);
      subject = subject.replace(re, value);
    });

    return { subject, html, text };
  }

  /**
   * Send an email
   */
  async sendEmail({ to, templateName, vars = {}, subjectOverride, htmlOverride, tenantId = null, recipientId = null }) {
    let template = null;
    if (templateName) {
      const result = await this.pool.query(
        'SELECT * FROM email_templates WHERE name = $1 AND is_default = true LIMIT 1',
        [templateName]
      );
      template = result.rows[0];
    }

    const rendered = template
      ? this._render(template, vars)
      : { subject: subjectOverride || 'Notification', html: htmlOverride || '', text: '' };

    const mailOptions = {
      from: `"${this.fromName}" <${this.fromEmail}>`,
      to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text
    };

    try {
      const info = await this.transporter.sendMail(mailOptions);
      await this._logNotification({
        recipientType: 'customer',
        recipientId,
        channel: 'email',
        template: templateName,
        subject: rendered.subject,
        message: rendered.text || rendered.html,
        status: 'sent',
        providerMessageId: info.messageId,
        tenantId
      });
      return { success: true, messageId: info.messageId };
    } catch (err) {
      await this._logNotification({
        recipientType: 'customer',
        recipientId,
        channel: 'email',
        template: templateName,
        subject: rendered.subject,
        message: rendered.text || rendered.html,
        status: 'failed',
        errorMessage: err.message,
        tenantId
      });
      throw err;
    }
  }

  /**
   * Send an SMS
   */
  async sendSMS({ to, message, templateName, vars = {}, tenantId = null }) {
    let renderedMessage = message;
    if (templateName && vars) {
      const result = await this.pool.query(
        'SELECT text_body FROM email_templates WHERE name = $1 AND is_default = true LIMIT 1',
        [templateName]
      );
      if (result.rows[0]) {
        renderedMessage = this._render({ text_body: result.rows[0].text_body, subject: '', html_body: '' }, vars).text;
      }
    }

    try {
      let providerMessageId = null;
      if (this.twilioClient && this.twilioFromNumber) {
        const msg = await this.twilioClient.messages.create({
          body: renderedMessage,
          from: this.twilioFromNumber,
          to
        });
        providerMessageId = msg.sid;
      } else {
        // Mock SMS - log to console
        console.log(`[MOCK SMS] To: ${to} | ${renderedMessage}`);
        providerMessageId = `mock_${Date.now()}`;
      }

      await this._logNotification({
        recipientType: 'customer',
        channel: 'sms',
        template: templateName,
        subject: null,
        message: renderedMessage,
        status: 'sent',
        providerMessageId,
        tenantId
      });
      return { success: true, messageId: providerMessageId };
    } catch (err) {
      await this._logNotification({
        recipientType: 'customer',
        channel: 'sms',
        template: templateName,
        subject: null,
        message: renderedMessage,
        status: 'failed',
        errorMessage: err.message,
        tenantId
      });
      throw err;
    }
  }

  /**
   * Send payment receipt
   */
  async sendPaymentReceipt({ customerEmail, customerName, invoiceNumber, amount, currency }) {
    return this.sendEmail({
      to: customerEmail,
      templateName: 'payment_receipt',
      vars: {
        customer_name: customerName,
        invoice_number: invoiceNumber,
        amount,
        currency
      }
    });
  }

  /**
   * Send expiry warning
   */
  async sendExpiryWarning({ customerEmail, customerName, expiryDate, recipientId = null, tenantId = null }) {
    return this.sendEmail({
      to: customerEmail,
      templateName: 'expiry_warning',
      recipientId,
      tenantId,
      vars: {
        customer_name: customerName,
        expiry_date: expiryDate
      }
    });
  }

  /**
   * Send welcome email
   */
  async sendWelcome({ customerEmail, customerName, username, ispName }) {
    return this.sendEmail({
      to: customerEmail,
      templateName: 'welcome',
      vars: {
        customer_name: customerName,
        username,
        isp_name: ispName || 'Your ISP'
      }
    });
  }

  async _logNotification({ recipientType, recipientId, channel, template, subject, message, status, providerMessageId, errorMessage, tenantId = null }) {
    try {
      await this.pool.query(`
        INSERT INTO notification_log (recipient_type, recipient_id, channel, template, subject, message, status, provider_message_id, error_message, tenant_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `, [recipientType, recipientId || null, channel, template, subject, message, status, providerMessageId, errorMessage, tenantId]);
    } catch (_) {
      // Don't throw if logging fails
    }
  }
}

module.exports = NotificationService;
