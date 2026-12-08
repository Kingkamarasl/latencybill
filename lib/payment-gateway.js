/**
 * Payment Gateway Abstraction
 * ---------------------------
 * Supports multiple providers with a unified interface.
 * Currently implements Stripe; add others (PayPal, Flutterwave, Paystack, M-Pesa)
 * by extending the base class.
 *
 * Idempotency: every payment attempt generates an idempotency key.
 * Webhooks are processed only once per event ID.
 */

const crypto = require('crypto');

class PaymentGateway {
  constructor({ secretKey, webhookSecret, currency = 'USD' }) {
    this.secretKey = secretKey;
    this.webhookSecret = webhookSecret;
    this.currency = currency;
  }

  /**
   * Currencies that have no decimal subunit (amounts are whole units).
   * See https://docs.stripe.com/currencies#zero-decimal
   */
  static ZERO_DECIMAL_CURRENCIES = new Set([
    'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF',
    'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'
  ]);

  toSmallestUnit(amount, currency) {
    const cur = String(currency || this.currency).toUpperCase();
    if (PaymentGateway.ZERO_DECIMAL_CURRENCIES.has(cur)) return Math.round(amount);
    return Math.round(amount * 100);
  }

  fromSmallestUnit(amount, currency) {
    const cur = String(currency || this.currency).toUpperCase();
    if (PaymentGateway.ZERO_DECIMAL_CURRENCIES.has(cur)) return amount;
    return amount / 100;
  }

  /**
   * Create a payment intent/checkout session.
   * Returns { provider, checkoutUrl, intentId, amount, currency, idempotencyKey }
   */
  async createPayment({ amount, customerId, invoiceId, idempotencyKey, metadata = {} }) {
    throw new Error('createPayment not implemented');
  }

  /**
   * Verify a webhook signature and return the event.
   * Returns { id, type, data } where data is the event's object.
   */
  verifyWebhook({ rawBody, signature }) {
    throw new Error('verifyWebhook not implemented');
  }

  /**
   * Refund a payment.
   */
  async refund({ intentId, amount, reason }) {
    throw new Error('refund not implemented');
  }
}

/**
 * Stripe implementation
 */
class StripeGateway extends PaymentGateway {
  constructor({ secretKey, webhookSecret, currency = 'USD' }) {
    super({ secretKey, webhookSecret, currency });
    this.stripe = null;
    this._initStripe();
  }

  _initStripe() {
    try {
      // Lazy require so the package is optional if not using Stripe
      const Stripe = require('stripe');
      this.stripe = new Stripe(this.secretKey, { apiVersion: '2024-06-20' });
    } catch (err) {
      // Stripe not installed; methods will throw at runtime
      this.stripe = null;
    }
  }

  async createPayment({ amount, customerId, invoiceId, idempotencyKey, metadata = {} }) {
    if (!this.stripe) {
      throw new Error('Stripe SDK not installed. Run: npm install stripe');
    }

    const session = await this.stripe.checkout.sessions.create(
      {
        payment_method_types: ['card'],
        line_items: [
          {
            price_data: {
              currency: this.currency.toLowerCase(),
              product_data: {
                name: `Invoice ${invoiceId}`,
                description: metadata.description || 'Internet service payment',
              },
              unit_amount: this.toSmallestUnit(amount, this.currency),
            },
            quantity: 1,
          },
        ],
        mode: 'payment',
        success_url: `${metadata.successUrl || 'http://localhost:3000'}/payment-success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${metadata.cancelUrl || 'http://localhost:3000'}/payment-cancelled`,
        metadata: {
          ...metadata,
          customerId: String(customerId),
          invoiceId: String(invoiceId)
        }
      },
      { idempotencyKey }
    );

    return {
      provider: 'stripe',
      checkoutUrl: session.url,
      intentId: session.id,
      amount,
      currency: this.currency,
      idempotencyKey
    };
  }

  verifyWebhook({ rawBody, signature }) {
    if (!this.stripe) {
      throw new Error('Stripe SDK not installed');
    }

    let event;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    } catch (err) {
      throw new Error(`Webhook signature verification failed: ${err.message}`);
    }

    return {
      id: event.id,
      type: event.type,
      data: event.data.object
    };
  }

  async retrieveEvent(eventId) {
    if (!this.stripe) throw new Error('Stripe SDK not installed');
    if (!eventId || typeof eventId !== 'string') throw new TypeError('Stripe event ID is required');
    const event = await this.stripe.events.retrieve(eventId);
    return { id: event.id, type: event.type, data: event.data };
  }

  async refund({ intentId, amount, reason }) {
    if (!this.stripe) {
      throw new Error('Stripe SDK not installed');
    }

    const refund = await this.stripe.refunds.create({
      payment_intent: intentId,
      amount: amount ? this.toSmallestUnit(amount, this.currency) : undefined,
      reason: reason || 'requested_by_customer'
    });

    return { success: refund.status === 'succeeded', refundId: refund.id };
  }
}

/**
 * Mock / Offline gateway for development (no real money).
 * Useful for testing webhook handling without Stripe.
 */
class MockGateway extends PaymentGateway {
  async createPayment({ amount, customerId, invoiceId, idempotencyKey, metadata = {} }) {
    return {
      provider: 'mock',
      checkoutUrl: `${metadata.successUrl || 'http://localhost:3000'}/payment-success?session_id=mock_${idempotencyKey}`,
      intentId: `mock_${idempotencyKey}`,
      amount,
      currency: this.currency,
      idempotencyKey
    };
  }

  verifyWebhook({ rawBody, signature }) {
    // Accept any webhook in mock mode
    try {
      const payload = JSON.parse(rawBody.toString());
      return {
        type: payload.type || 'checkout.session.completed',
        data: payload.data || {}
      };
    } catch (_) {
      return { type: 'checkout.session.completed', data: {} };
    }
  }

  async refund({ intentId, amount, reason }) {
    return { success: true, refundId: `mock_refund_${Date.now()}` };
  }
}

module.exports = { PaymentGateway, StripeGateway, MockGateway };
