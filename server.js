/**
 * MikroTik Billing Server
 * ========================
 * A complete RADIUS-based billing system for MikroTik routers.
 *
 * Features:
 *  - RADIUS Authentication (UDP 1812) - MikroTik hotspot/PPPoE auth
 *  - RADIUS Accounting (UDP 1813) - session tracking & usage
 *  - Change of Authorization / Disconnect (UDP 3799) - kick or rate-limit users
 *  - REST API for admin dashboard
 *  - PostgreSQL database
 *
 * MikroTik RouterOS config (example):
 *   /radius add service=hotspot address=<SERVER_IP> secret=testing123 authentication-port=1812 accounting-port=1813
 *   /radius incoming set accept=yes
 *   /ip hotspot profile set [default] use-radius=yes radius-accounting=yes
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');
const { v4: uuidv4 } = require('uuid');
const dgram = require('dgram');
const path = require('path');
const radius = require('radius');
const { sendDisconnectRequest, sendCoARequest, initCoaSocket, closeCoaSocket } = require('./lib/radius-client');
const { validateCustomerAccessInput, validateActivityLimit, isUuid } = require('./lib/subscriber-access');
const { generateSetupScript } = require('./lib/setup-script-generator');
const wireguardService = require('./lib/wireguard-service');
const { encryptSecret, decryptSecret } = require('./lib/crypto-service');
const { StripeGateway, MockGateway } = require('./lib/payment-gateway');
const { PlatformPaymentIntegrations } = require('./lib/platform-payment-integrations');
const { completeWebhookPayment } = require('./lib/payment-settlement');
const { beginWebhookDelivery, markWebhookProcessed, markWebhookFailed } = require('./lib/webhook-events');
const NotificationService = require('./lib/notification-service');
const { auditMiddleware, AuditLogger } = require('./lib/audit-logger');
const { AuthServiceV2, cfg: authV2Cfg, clientIp: authClientIp } = require('./lib/auth-v2');
const { createAuthV2Router } = require('./routes/auth-v2');
const { generateInvoiceBuffer } = require('./lib/pdf-invoice');
const { TenantContext } = require('./lib/tenant-middleware');
const WalletService = require('./lib/wallet-service');
const { tenantScopedEnvironment } = require('./lib/automation/tenant-scope');
const { enqueueJob } = require('./lib/automation/job-queue');
const SupportService = require('./lib/support-service');
const FeatureFlags = require('./lib/feature-flags');
const { EnrollmentService, generateRouterSecret, generateApiPassword, createRateLimiter } = require('./lib/enrollment-service');
const { generateBootstrap, generateAdoptScript, generateUnadoptScript } = require('./lib/adopt-script-generator');
const routerosService = require('./lib/routeros-service');
const { attachTerminalGateway } = require('./lib/terminal-gateway');
const swaggerUi = require('swagger-ui-express');
const yaml = require('yaml');
const fs = require('fs');

// Load OpenAPI spec
const swaggerDocument = yaml.parse(fs.readFileSync(path.join(__dirname, 'openapi.yaml'), 'utf8'));

// Load MikroTik vendor dictionary for Mikrotik-Rate-Limit (Vendor-Specific)
radius.add_dictionary(path.join(__dirname, 'dictionary.mikrotik'));
radius.load_dictionaries();

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const PORT = parseInt(process.env.PORT, 10) || 3000;
const DATABASE_URL = process.env.DATABASE_URL;
const RADIUS_SECRET = process.env.RADIUS_SECRET || 'testing123';
const RADIUS_AUTH_PORT = parseInt(process.env.RADIUS_AUTH_PORT, 10) || 1812;
const RADIUS_ACCT_PORT = parseInt(process.env.RADIUS_ACCT_PORT, 10) || 1813;
const COA_PORT = parseInt(process.env.COA_PORT, 10) || 3799;
// How often routers should send Accounting Interim-Updates (seconds).
// Keeps sessions fresh so stale-session detection can rely on updated_at.
const ACCT_INTERIM_INTERVAL = parseInt(process.env.ACCT_INTERIM_INTERVAL, 10) || 60;
const JWT_SECRET = process.env.JWT_SECRET || 'change-me-in-production';
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);

if (!DATABASE_URL) {
  console.error('❌ DATABASE_URL is required. See .env.example');
  process.exit(1);
}

if (process.env.NODE_ENV === 'production') {
  const insecure = [];
  if (!process.env.JWT_SECRET || JWT_SECRET === 'change-me-in-production') insecure.push('JWT_SECRET');
  if (!process.env.RADIUS_SECRET || RADIUS_SECRET === 'testing123') insecure.push('RADIUS_SECRET');
  if (!process.env.ADMIN_PASS || ADMIN_PASS === 'admin123') insecure.push('ADMIN_PASS');
  if (!process.env.CREDS_ENC_KEY) insecure.push('CREDS_ENC_KEY');
  if (ALLOWED_ORIGINS.length === 0) insecure.push('ALLOWED_ORIGINS');
  if (insecure.length > 0) {
    console.error(`❌ Refusing to start in production with missing/default secrets: ${insecure.join(', ')}`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Payment Gateway configuration
// ---------------------------------------------------------------------------
const PAYMENT_PROVIDER = process.env.PAYMENT_PROVIDER || 'mock'; // legacy fallback only
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
const PAYMENT_CURRENCY = process.env.PAYMENT_CURRENCY || 'USD';

// ---------------------------------------------------------------------------
// Database pool
// ---------------------------------------------------------------------------
const pool = new Pool({
  connectionString: DATABASE_URL,
});

// Payment provider credentials are centrally managed in Platform Admin.
// Environment variables remain a backward-compatible fallback only.
const platformPaymentIntegrations = new PlatformPaymentIntegrations(pool);
let paymentGatewayCache = null;

async function resolvePaymentGateway() {
  const centralRow = await platformPaymentIntegrations.get('stripe');
  const central = centralRow && centralRow.enabled
    ? await platformPaymentIntegrations.runtimeConfig('stripe')
    : null;
  if (central) {
    const cacheKey = `central-stripe:${central.updatedAt}`;
    if (paymentGatewayCache && paymentGatewayCache.key === cacheKey) return paymentGatewayCache.gateway;
    const gateway = new StripeGateway({
      secretKey: central.secretKey,
      webhookSecret: central.webhookSecret,
      currency: central.currency
    });
    if (!gateway.stripe) throw new Error('Stripe SDK is not installed on this server');
    paymentGatewayCache = { key: cacheKey, gateway };
    return gateway;
  }

  // Once Platform Admin has a Stripe record, disabling it is authoritative:
  // legacy environment credentials must not silently reactivate the provider.
  if (centralRow && !centralRow.enabled && PAYMENT_PROVIDER === 'stripe') {
    throw new Error('Stripe is disabled in Platform Admin; legacy environment fallback is suppressed');
  }

  if (PAYMENT_PROVIDER === 'stripe') {
    if (!STRIPE_SECRET_KEY || !STRIPE_WEBHOOK_SECRET) {
      throw new Error('No enabled Platform Admin Stripe integration or complete legacy Stripe credentials');
    }
    const cacheKey = `legacy-stripe:${PAYMENT_CURRENCY}`;
    if (paymentGatewayCache && paymentGatewayCache.key === cacheKey) return paymentGatewayCache.gateway;
    const gateway = new StripeGateway({
      secretKey: STRIPE_SECRET_KEY,
      webhookSecret: STRIPE_WEBHOOK_SECRET,
      currency: PAYMENT_CURRENCY
    });
    if (!gateway.stripe) throw new Error('Stripe SDK is not installed on this server');
    paymentGatewayCache = { key: cacheKey, gateway };
    return gateway;
  }

  if (PAYMENT_PROVIDER !== 'mock') {
    throw new Error(`Unsupported payment provider: ${PAYMENT_PROVIDER}`);
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Mock payment provider is disabled in production; configure a real provider in Platform Admin');
  }

  const cacheKey = `mock:${PAYMENT_CURRENCY}`;
  if (paymentGatewayCache && paymentGatewayCache.key === cacheKey) return paymentGatewayCache.gateway;
  const gateway = new MockGateway({ currency: PAYMENT_CURRENCY });
  paymentGatewayCache = { key: cacheKey, gateway };
  return gateway;
}

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------
const app = express();
app.use(helmet());
// Cookie-session auth needs credentials. Production requires an explicit
// allowlist; development retains the convenient open-origin behavior.
app.use(cors({
  origin(origin, cb) {
    if (!origin || ALLOWED_ORIGINS.length === 0 || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
    return cb(null, false);
  },
  credentials: true
}));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
// Keep the raw body for webhook signature verification (Stripe)
app.use(express.json({
  verify: (req, _res, buf) => { req.rawBody = buf; }
}));

// ---------------------------------------------------------------------------
// Notification Service
// ---------------------------------------------------------------------------
const notificationService = new NotificationService({
  pool,
  fromEmail: process.env.FROM_EMAIL || 'noreply@isp.local',
  fromName: process.env.FROM_NAME || 'ISP Billing',
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID,
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN,
  twilioFromNumber: process.env.TWILIO_FROM_NUMBER,
  baseUrl: process.env.BASE_URL || 'http://localhost:3000'
});

console.log('📧 Notification service: initialized');

// ---------------------------------------------------------------------------
// Multi-Tenancy (Phase 3)
// ---------------------------------------------------------------------------
const tenantContext = new TenantContext(pool, JWT_SECRET);
const walletService = new WalletService(pool);
const supportService = new SupportService(pool);
const featureFlags = new FeatureFlags(pool);
const enrollmentService = new EnrollmentService(pool);

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');

console.log('🏢 Multi-tenancy: initialized');

// ---------------------------------------------------------------------------
// Tenant resolution middleware (runs first so audit logging sees req.tenant)
// ---------------------------------------------------------------------------
app.use('/api', async (req, res, next) => {
  await tenantContext.middleware(req, res, next);
});

// ---------------------------------------------------------------------------
// Audit middleware (auto-log mutations)
// ---------------------------------------------------------------------------
app.use('/api', auditMiddleware(pool));

// ---------------------------------------------------------------------------
// OpenAPI / Swagger UI documentation
// ---------------------------------------------------------------------------
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument, {
  explorer: true,
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: 'MikroTik Billing API',
}));
app.get('/api-docs.json', (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.send(swaggerDocument);
});
console.log('📖 OpenAPI docs: http://localhost:' + PORT + '/api-docs');

// ---------------------------------------------------------------------------
// Auth middleware (JWT)
// ---------------------------------------------------------------------------
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.sendStatus(401);

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.sendStatus(403);
    // Impersonation sessions (platform staff viewing a tenant) are strictly
    // read-only regardless of the route's own role guards.
    if (isBlockedImpersonationRequest(user, req.method)) {
      return res.status(403).json({ error: 'Impersonation sessions are read-only' });
    }
    req.user = user;
    next();
  });
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

// Roles allowed to see operational/business data. Customers use the
// dedicated /api/customer/* and ownership-checked routes instead.
const STAFF_ROLES = ['admin', 'operator', 'readonly', 'accountant', 'support', 'reseller'];
function requireStaff(req, res, next) {
  if (!STAFF_ROLES.includes(req.user.role)) {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }
  next();
}

// ---------------------------------------------------------------------------
// Auth V2 — platform shell (signup/login/cookie sessions), gated by the
// 'tenant_signup' feature flag. Mounted as a self-contained router; the
// legacy Bearer flow below is untouched.
// ---------------------------------------------------------------------------
const authV2Config = authV2Cfg();
const auditLogger = new AuditLogger(pool);
const authService = new AuthServiceV2({
  pool,
  notifier: notificationService,
  config: authV2Config,
  audit: async (actorType, actorId, action, entityType, entityId, tenantId, req) => {
    await auditLogger.log({
      actorType, actorId, actorUsername: null, action, entityType, entityId, tenantId,
      ipAddress: req ? authClientIp(req) : null,
      userAgent: req && req.get ? req.get('User-Agent') : null
    });
  }
});
app.use('/api/auth/v2', createAuthV2Router({ authService, featureFlags, config: authV2Config }));
console.log('🔑 Auth V2 (signup/cookie sessions): mounted (flag: tenant_signup)');

// ---------------------------------------------------------------------------
// Platform Admin — staff realm + granular RBAC (platform-admin stage 1),
// gated by the 'platform_admin' feature flag. Separate cookie realm
// (nb_admin_session) and short-lived sessions; tenant tokens are rejected
// here and admin cookies are meaningless on tenant routes.
// ---------------------------------------------------------------------------
const { PlatformAuthService, platformCfg } = require('./lib/platform-auth');
const { PlatformAuditService } = require('./lib/platform-audit');
const { PlatformTenantsService } = require('./lib/platform-tenants');
const { isBlockedImpersonationRequest } = require('./lib/impersonation');
const { RbacService } = require('./lib/rbac');
const { createPlatformAdminRouter } = require('./routes/platform/auth');
const { createPlatformSystemRouter } = require('./routes/platform/system');
const { registerPlatformAutomationRoutes } = require('./routes/platform/automation');
const { registerPlatformPaymentIntegrationRoutes } = require('./routes/platform/payment-integrations');
const { makePlatformGuards } = require('./routes/platform/guards');

const platformConfig = platformCfg();
const platformAuditService = new PlatformAuditService(pool);
// Single audit sink for the whole platform realm (staff auth + tenant actions).
const platformAuditSink = async (entry) => {
  const req = entry.req;
  await platformAuditService.log({
    actorType: 'platform_staff',
    actorId: entry.actorId,
    actorEmail: entry.actorEmail,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    tenantId: entry.tenantId,
    reason: entry.reason,
    before: entry.before,
    after: entry.after,
    ipAddress: req ? authClientIp(req) : null,
    userAgent: req && req.get ? req.get('User-Agent') : (req && req.headers ? req.headers['user-agent'] || null : null)
  });
};
const platformAuthService = new PlatformAuthService({
  pool,
  config: platformConfig,
  // Platform-realm actions go to the append-only hash-chained platform_audit_log
  // (migration 006) — NOT the tenant audit_log.
  audit: platformAuditSink
});
const platformTenantsService = new PlatformTenantsService({
  pool,
  config: platformConfig,
  audit: platformAuditSink
});
const rbacService = new RbacService(pool);
app.use('/api/platform', createPlatformAdminRouter({
  authService: platformAuthService, rbac: rbacService, featureFlags,
  config: platformConfig, pool, auditService: platformAuditService,
  tenantsService: platformTenantsService
}));
console.log('🛡️ Platform Admin (staff realm + RBAC + audit + tenants): mounted (flag: platform_admin)');

// Platform Admin — system management (fleet, alerts, bandwidth, support, flags, stats)
app.use('/api/platform/system', createPlatformSystemRouter({
  pool, authService: platformAuthService, rbac: rbacService, featureFlags, auditSink: platformAuditSink
}));
console.log('⚙️ Platform System (fleet, alerts, bandwidth, support, flags, stats): mounted (flag: platform_admin)');

// Platform Admin — automation operations console
const automationRouter = express.Router();
registerPlatformAutomationRoutes(automationRouter, {
  pool, auditService: platformAuditService, guards: makePlatformGuards({ authService: platformAuthService, rbac: rbacService })
});
app.use('/api/platform/automation', automationRouter);
console.log('🤖 Platform Automation (jobs, queue, observability): mounted (flag: platform_admin)');

// Platform Admin — payment integrations
const paymentRouter = express.Router();
registerPlatformPaymentIntegrationRoutes(paymentRouter, {
  pool, auditService: platformAuditService, guards: makePlatformGuards({ authService: platformAuthService, rbac: rbacService })
});
app.use('/api/platform/payment-integrations', paymentRouter);
console.log('💳 Platform Payment Integrations: mounted (flag: platform_admin)');

// ===========================================================================
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    let actor = null;
    let actorType = '';

    // 1. Try admin
    const adminResult = await pool.query(
      'SELECT * FROM admins WHERE username = $1 AND is_active = true',
      [username]
    );
    if (adminResult.rows.length > 0) {
      actor = adminResult.rows[0];
      actorType = 'admin';
    }

    // 2. Try reseller
    if (!actor) {
      const resellerResult = await pool.query(
        'SELECT * FROM resellers WHERE username = $1 AND status = $2',
        [username, 'active']
      );
      if (resellerResult.rows.length > 0) {
        actor = resellerResult.rows[0];
        actorType = 'reseller';
      }
    }

    // 3. Try customer
    if (!actor) {
      const customerResult = await pool.query(
        'SELECT * FROM customers WHERE username = $1',
        [username]
      );
      if (customerResult.rows.length > 0) {
        actor = customerResult.rows[0];
        actorType = 'customer';
      }
    }

    if (!actor) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const valid = await bcrypt.compare(password, actor.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // The JWT carries the ACTOR's real role: for admins that is the role
    // column from the admins table (admin / operator / readonly), so
    // requireRole() checks reflect the stored permissions.
    const tokenRole = actorType === 'admin' ? (actor.role || 'admin') : actorType;

    const token = jwt.sign(
      { id: actor.id, username: actor.username, role: tokenRole, actorType, tenant_id: actor.tenant_id || null },
      JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '24h' }
    );

    const userInfo = { id: actor.id, username: actor.username, role: tokenRole, tenant_id: actor.tenant_id || null };
    if (actorType === 'customer') userInfo.plan_id = actor.plan_id;
    if (actorType === 'reseller') userInfo.company_name = actor.company_name;

    res.json({ token, user: userInfo });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Login failed' });
  }
});

app.get('/api/auth/me', authenticateToken, async (req, res) => {
  res.json({ user: req.user });
});

// ===========================================================================
// CUSTOMERS
// ===========================================================================
app.get('/api/customers', authenticateToken, requireStaff, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT c.id, c.username, c.email, c.phone, c.status, c.credit_balance,
             c.mac_address, c.created_at, c.updated_at,
             p.name AS plan_name, p.speed_download_kbps, p.speed_upload_kbps
      FROM customers c
      LEFT JOIN plans p ON c.plan_id = p.id
      WHERE c.tenant_id = $1
      ORDER BY c.created_at DESC
    `, [req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch customers' });
  }
});

app.get('/api/customers/:id', authenticateToken, requireStaff, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT c.*, p.name AS plan_name
      FROM customers c
      LEFT JOIN plans p ON c.plan_id = p.id
      WHERE c.id = $1 AND c.tenant_id = $2
    `, [req.params.id, req.tenant.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch customer' });
  }
});

app.get('/api/customers/:id/activity', authenticateToken, requireStaff, async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(400).json({ error: 'Invalid customer ID' });
  const limit = validateActivityLimit(req.query.limit, 50);
  if (limit === null) return res.status(400).json({ error: 'limit must be between 1 and 100' });
  try {
    const customer = await pool.query(
      'SELECT id, username, status FROM customers WHERE id = $1 AND tenant_id = $2',
      [req.params.id, req.tenant.id]
    );
    if (!customer.rows.length) return res.status(404).json({ error: 'Customer not found' });

    const [sessions, totals] = await Promise.all([
      pool.query(`
        SELECT s.id, s.session_id, s.calling_station_id, s.framed_ip_address::text AS ip_address,
               s.nas_ip_address::text AS nas_ip_address, s.input_octets, s.output_octets,
               s.start_time, s.stop_time, s.is_active, s.terminate_cause,
               s.updated_at, d.name AS device_name,
               MAX(ar.received_at) AS last_accounting_at,
               COUNT(ar.id)::int AS accounting_updates
        FROM sessions s
        LEFT JOIN mikrotik_devices d ON d.id = s.device_id AND d.tenant_id = s.tenant_id
        LEFT JOIN accounting_records ar ON ar.session_id = s.session_id AND ar.tenant_id = s.tenant_id
        WHERE s.customer_id = $1 AND s.tenant_id = $2
        GROUP BY s.id, d.name
        ORDER BY s.start_time DESC
        LIMIT $3
      `, [req.params.id, req.tenant.id, limit]),
      pool.query(`
        SELECT COUNT(*)::int AS total_sessions,
               COUNT(*) FILTER (WHERE is_active = true)::int AS active_sessions,
               COALESCE(SUM(input_octets), 0)::bigint AS total_upload_bytes,
               COALESCE(SUM(output_octets), 0)::bigint AS total_download_bytes
        FROM sessions
        WHERE customer_id = $1 AND tenant_id = $2
      `, [req.params.id, req.tenant.id])
    ]);
    res.json({ customer: customer.rows[0], sessions: sessions.rows, totals: totals.rows[0] });
  } catch (err) {
    console.error('Customer activity lookup failed:', err);
    res.status(500).json({ error: 'Failed to fetch customer activity' });
  }
});

app.post('/api/customers', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const { username, password, email, phone, plan_id, mac_address } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const result = await pool.query(`
      INSERT INTO customers (username, password_hash, email, phone, plan_id, mac_address, tenant_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, username, email, phone, status, credit_balance, mac_address, created_at
    `, [username, passwordHash, email, phone, plan_id, mac_address, req.tenant.id]);

    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Username already exists' });
    }
    res.status(500).json({ error: 'Failed to create customer' });
  }
});

app.patch('/api/customers/:id', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const { status, plan_id, credit_balance, mac_address, expiry_date, grace_period_days, simultaneous_sessions, static_ip } = req.body;
    if (status !== undefined) {
      return res.status(400).json({ error: 'Use POST /api/customers/:id/access for audited block/unblock operations' });
    }
    const updates = [];
    const values = [];
    let idx = 1;

    if (plan_id !== undefined) { updates.push(`plan_id = $${idx++}`); values.push(plan_id); }
    if (credit_balance !== undefined) { updates.push(`credit_balance = $${idx++}`); values.push(credit_balance); }
    if (mac_address !== undefined) { updates.push(`mac_address = $${idx++}`); values.push(mac_address); }
    if (expiry_date !== undefined) { updates.push(`expiry_date = $${idx++}`); values.push(expiry_date); }
    if (grace_period_days !== undefined) { updates.push(`grace_period_days = $${idx++}`); values.push(grace_period_days); }
    if (simultaneous_sessions !== undefined) { updates.push(`simultaneous_sessions = $${idx++}`); values.push(simultaneous_sessions); }
    if (static_ip !== undefined) { updates.push(`static_ip = $${idx++}`); values.push(static_ip); }

    if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });

    updates.push(`updated_at = NOW()`);
    values.push(req.params.id, req.tenant.id);

    const result = await pool.query(
      `UPDATE customers SET ${updates.join(', ')} WHERE id = $${idx++} AND tenant_id = $${idx} RETURNING *`,
      values
    );

    if (result.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update customer' });
  }
});

app.post('/api/customers/:id/access', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(400).json({ error: 'Invalid customer ID' });
  const validation = validateCustomerAccessInput(req.body || {});
  if (!validation.ok) return res.status(400).json({ error: validation.error });

  const { blocked, reason } = validation.value;
  const client = await pool.connect();
  let customer;
  let activeSessions = [];
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT id, username, status FROM customers WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
      [req.params.id, req.tenant.id]
    );
    if (!locked.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Customer not found' });
    }

    const oldStatus = locked.rows[0].status;
    if (!['active', 'suspended'].includes(oldStatus)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Expired or inactive accounts must be renewed/reactivated through the billing workflow' });
    }
    const nextStatus = blocked ? 'suspended' : 'active';
    const updated = await client.query(`
      UPDATE customers SET status = $1, updated_at = NOW()
      WHERE id = $2 AND tenant_id = $3
      RETURNING id, username, status, mac_address, simultaneous_sessions, updated_at
    `, [nextStatus, req.params.id, req.tenant.id]);
    customer = updated.rows[0];

    if (blocked) {
      const result = await client.query(`
        SELECT s.id, s.session_id, s.calling_station_id, s.framed_ip_address::text AS framed_ip_address,
               d.ip_address::text AS nas_ip, d.secret AS radius_secret, d.id AS device_id,
               c.username
        FROM sessions s
        JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
        JOIN mikrotik_devices d ON d.id = s.device_id AND d.tenant_id = s.tenant_id
        WHERE s.customer_id = $1 AND s.tenant_id = $2 AND s.is_active = true
        ORDER BY s.start_time ASC
      `, [req.params.id, req.tenant.id]);
      activeSessions = result.rows;
    }

    await client.query(`
      INSERT INTO audit_log
        (actor_type, actor_id, actor_username, action, entity_type, entity_id, tenant_id, old_values, new_values)
      VALUES ('admin', $1, $2, $3, 'customer', $4, $5, $6::jsonb, $7::jsonb)
    `, [
      req.user.id, req.user.username || null, blocked ? 'customer_blocked' : 'customer_unblocked',
      req.params.id, req.tenant.id,
      JSON.stringify({ status: oldStatus }),
      JSON.stringify({ status: nextStatus, reason: reason || null, disconnectAttemptsPending: activeSessions.length })
    ]);
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('Customer access update failed:', err);
    return res.status(500).json({ error: 'Failed to update customer access' });
  } finally {
    client.release();
  }

  let disconnected = 0;
  let failed = 0;
  for (const session of activeSessions) {
    let success = false;
    let errorMessage = null;
    try {
      success = await sendDisconnectRequest({
        nas_ip: session.nas_ip,
        session_id: session.session_id,
        calling_station_id: session.calling_station_id,
        username: session.username,
        radius_secret: decryptSecret(session.radius_secret)
      });
      if (!success) errorMessage = 'NAS did not acknowledge the Disconnect-Request';
    } catch (err) {
      errorMessage = String(err.message || err).slice(0, 500);
    }

    try {
      await pool.query(`
        INSERT INTO coa_requests
          (customer_id, device_id, session_id, coa_type, success, error_message, tenant_id)
        VALUES ($1, $2, $3, 'Disconnect-Request', $4, $5, $6)
      `, [req.params.id, session.device_id, session.session_id, success, errorMessage, req.tenant.id]);
      if (success) {
        await pool.query(`
          UPDATE sessions
          SET is_active = false, stop_time = COALESCE(stop_time, NOW()),
              terminate_cause = 'Admin-Reset', updated_at = NOW()
          WHERE id = $1 AND customer_id = $2 AND tenant_id = $3 AND is_active = true
        `, [session.id, req.params.id, req.tenant.id]);
      }
    } catch (err) {
      console.error('Could not persist customer disconnect result:', err);
      success = false;
      errorMessage = 'Disconnect result could not be recorded; check the live session before retrying';
    }
    if (success) disconnected++;
    else failed++;
  }

  res.json({
    customer,
    blocked,
    sessionsAttempted: activeSessions.length,
    sessionsDisconnected: disconnected,
    sessionsFailed: failed,
    message: blocked
      ? (failed ? 'Customer blocked; some live sessions still need manual verification' : 'Customer blocked')
      : 'Customer access restored; they must reconnect'
  });
});

// ===========================================================================
// PLANS
// ===========================================================================
app.get('/api/plans', authenticateToken, requireStaff, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM plans WHERE tenant_id = $1 ORDER BY price ASC', [req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch plans' });
  }
});

app.post('/api/plans', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, description, price, currency, billing_cycle, speed_download_kbps, speed_upload_kbps, data_limit_mb } = req.body;
    const result = await pool.query(`
      INSERT INTO plans (name, description, price, currency, billing_cycle, speed_download_kbps, speed_upload_kbps, data_limit_mb, tenant_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
    `, [name, description, price, currency, billing_cycle, speed_download_kbps, speed_upload_kbps, data_limit_mb, req.tenant.id]);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create plan' });
  }
});

// ===========================================================================
// MIKROTIK DEVICES
// ===========================================================================
app.get('/api/devices', authenticateToken, requireStaff, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM mikrotik_devices WHERE tenant_id = $1 ORDER BY name ASC', [req.tenant.id]);
    res.json(result.rows.map(sanitizeDevice));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch devices' });
  }
});

app.post('/api/devices', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, ip_address, secret, model, location } = req.body;
    if (!name || !ip_address || !secret) {
      return res.status(400).json({ error: 'name, ip_address and secret are required' });
    }
    const result = await pool.query(`
      INSERT INTO mikrotik_devices (name, ip_address, secret, model, location, tenant_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [name, ip_address, encryptSecret(secret), model, location, req.tenant.id]);
    res.status(201).json(sanitizeDevice(result.rows[0]));
  } catch (err) {
    console.error(err);
    if (err.code === '23505') return res.status(409).json({ error: 'A device with this IP already exists' });
    if (err.code === '22P02') return res.status(400).json({ error: 'ip_address is not a valid IP' });
    res.status(500).json({ error: 'Failed to create device' });
  }
});

// Update a device (never exposes/accepts wg_private_key here — that is set
// by the WireGuard onboarding endpoint only)
app.patch('/api/devices/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const allowed = {
      name: 'name', ip_address: 'ip_address', secret: 'secret', model: 'model',
      location: 'location', api_enabled: 'apiEnabled', api_port: 'apiPort',
      api_username: 'apiUsername', api_password: 'apiPassword',
      wg_enabled: 'wgEnabled', wg_public_key: 'wgPublicKey'
    };
    const updates = [];
    const values = [];
    let idx = 1;
    for (const [column, bodyKey] of Object.entries(allowed)) {
      if (req.body[bodyKey] !== undefined) {
        updates.push(`${column} = $${idx++}`);
        const sensitive = column === 'secret' || column === 'api_password';
        values.push(sensitive ? encryptSecret(req.body[bodyKey]) : req.body[bodyKey]);
      }
    }
    if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });

    updates.push('updated_at = NOW()');
    values.push(req.params.id, req.tenant.id);
    const result = await pool.query(
      `UPDATE mikrotik_devices SET ${updates.join(', ')} WHERE id = $${idx++} AND tenant_id = $${idx} RETURNING *`,
      values
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Device not found' });
    res.json(sanitizeDevice(result.rows[0]));
  } catch (err) {
    console.error(err);
    if (err.code === '22P02') return res.status(400).json({ error: 'ip_address is not a valid IP' });
    res.status(500).json({ error: 'Failed to update device' });
  }
});

// ---------------------------------------------------------------------------
// WireGuard onboarding (routers behind NAT/CGNAT)
// ---------------------------------------------------------------------------

// Generate the router's keypair, assign a tunnel IP, enable the tunnel.
// Returns everything needed: the router-side script and the server-side peer
// config to install on whatever terminates WireGuard next to this app.
app.post('/api/devices/:id/wireguard/generate', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const wgCfg = wireguardService.getConfig();
    const missing = [];
    if (!wgCfg.serverPublicKey) missing.push('WG_SERVER_PUBLIC_KEY');
    if (!wgCfg.endpointHost) missing.push('WG_ENDPOINT_HOST');
    if (missing.length > 0) {
      return res.status(400).json({
        error: `Server-side WireGuard is not configured. Set ${missing.join(' and ')} in the environment (see .env.example).`
      });
    }

    const deviceResult = await pool.query(
      'SELECT * FROM mikrotik_devices WHERE id = $1 AND tenant_id = $2',
      [req.params.id, req.tenant.id]
    );
    if (deviceResult.rows.length === 0) return res.status(404).json({ error: 'Device not found' });
    const device = deviceResult.rows[0];

    const keypair = wireguardService.generateKeypair();
    const tunnelIp = device.wg_tunnel_ip
      ? String(device.wg_tunnel_ip).split('/')[0]
      : await wireguardService.allocateTunnelIp(pool);
    const wgPort = device.wg_port || (20000 + Math.floor(Math.random() * 20000));

    const updated = await pool.query(`
      UPDATE mikrotik_devices
      SET wg_enabled = true, wg_public_key = $1, wg_private_key = $2,
          wg_tunnel_ip = $3, wg_port = $4, updated_at = NOW()
      WHERE id = $5
      RETURNING *
    `, [keypair.publicKey, encryptSecret(keypair.privateKey), tunnelIp, wgPort, device.id]);
    const updatedDevice = updated.rows[0];

    res.json({
      device: sanitizeDevice(updatedDevice),
      tunnelIp,
      routerPublicKey: keypair.publicKey,
      serverPeerConfig: wireguardService.renderServerPeerConfig(updatedDevice),
      setupScript: buildDeviceSetupScript(updatedDevice, wgCfg)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'WireGuard onboarding failed: ' + err.message });
  }
});

// Server-side peer config for an already-onboarded device
app.get('/api/devices/:id/wireguard/peer-config', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const deviceResult = await pool.query(
      'SELECT * FROM mikrotik_devices WHERE id = $1 AND tenant_id = $2',
      [req.params.id, req.tenant.id]
    );
    if (deviceResult.rows.length === 0) return res.status(404).json({ error: 'Device not found' });
    const device = deviceResult.rows[0];
    if (!device.wg_public_key || !device.wg_tunnel_ip) {
      return res.status(409).json({ error: 'WireGuard not onboarded for this device yet — call POST /api/devices/:id/wireguard/generate first' });
    }
    res.json({ peerConfig: wireguardService.renderServerPeerConfig(device) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to render peer config' });
  }
});

const { sanitizeDevice } = require('./lib/device-utils');

/** Build the paste-ready RouterOS script; tunnel mode when WG is onboarded. */
function buildDeviceSetupScript(device, wgCfg) {
  const serverIp = process.env.SERVER_IP || '192.168.1.100';
  const tunnelReady = device.wg_enabled && device.wg_public_key && device.wg_tunnel_ip &&
    wgCfg.serverPublicKey && wgCfg.endpointHost;
  return generateSetupScript({
    // The script is the ONLY place plaintext secrets are rendered; they are
    // decrypted here and never persisted or logged in this form.
    device: { ...device, wg_private_key: decryptSecret(device.wg_private_key) },
    serverIp,
    radiusSecret: decryptSecret(device.secret),
    wg: tunnelReady ? wgCfg : null
  });
}

// ===========================================================================
// ROUTER ADOPTION (Feature 1 — behind the 'router_adoption' feature flag)
// ===========================================================================

// In-memory rate limit for the PUBLIC enrollment endpoints (token brute-force
// and abuse brake; the token itself is single-use + attempt-limited too).
const enrollRateLimit = createRateLimiter({
  windowMs: 60000,
  max: 15,
  message: 'Too many enrollment attempts — try again later'
});

function bootstrapFor(enrollment, token) {
  return generateBootstrap({
    token,
    serverBaseUrl: BASE_URL,
    wgPort: 13231,
    rollbackMinutes: 15
  });
}

// --- Admin-side enrollment management --------------------------------------

app.post('/api/adoption/enrollments', authenticateToken, requireRole('admin'), featureFlags.require('router_adoption'), async (req, res) => {
  try {
    const { name, location, serviceType, wanInterface, lanInterfaces, routerosVersion, ttlMinutes } = req.body;
    const { enrollment, token, ttlMinutes: ttl } = await enrollmentService.create({
      tenantId: req.tenant.id,
      createdBy: req.user.id,
      name, location, serviceType, wanInterface, lanInterfaces,
      routerosVersion: routerosVersion || 'v7',
      ttlMinutes
    });

    const warnings = [];
    if (!BASE_URL.startsWith('https://')) {
      warnings.push('BASE_URL is not HTTPS — the enrollment token would travel in cleartext over the router WAN path. Configure a public HTTPS URL before real use.');
    }
    const wgCfg = wireguardService.getConfig();
    if (!wgCfg.serverPublicKey || !wgCfg.endpointHost) {
      warnings.push('Server WireGuard is not configured (WG_SERVER_PUBLIC_KEY / WG_ENDPOINT_HOST) — stage 2 script generation will fail until it is.');
    }

    res.status(201).json({
      enrollment,
      token, // shown once — only the hash is stored
      ttlMinutes: ttl,
      bootstrapScript: bootstrapFor(enrollment, token),
      warnings
    });
  } catch (err) {
    if (err.code === 'bad_request') return res.status(400).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Failed to create enrollment' });
  }
});

app.get('/api/adoption/enrollments', authenticateToken, requireRole('admin'), featureFlags.require('router_adoption'), async (req, res) => {
  try {
    await enrollmentService.expireStale();
    const rows = await enrollmentService.list(req.tenant.id);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to list enrollments' });
  }
});

app.get('/api/adoption/enrollments/:id', authenticateToken, requireRole('admin'), featureFlags.require('router_adoption'), async (req, res) => {
  try {
    const row = await enrollmentService.get(req.params.id, req.tenant.id);
    if (!row) return res.status(404).json({ error: 'Enrollment not found' });

    const RADIUS_FRESH_MS = 10 * 60 * 1000;
    const radiusFresh = Boolean(row.device_last_seen &&
      (Date.now() - new Date(row.device_last_seen).getTime()) < RADIUS_FRESH_MS);

    res.json({
      enrollment: row,
      checklist: {
        scriptGenerated: true,
        routerContacted: ['contacted', 'completed'].includes(row.status),
        tunnelUp: radiusFresh || row.status === 'completed',
        radiusVerified: radiusFresh,
        ready: row.status === 'completed'
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch enrollment' });
  }
});

app.post('/api/adoption/enrollments/:id/regenerate', authenticateToken, requireRole('admin'), featureFlags.require('router_adoption'), async (req, res) => {
  try {
    const result = await enrollmentService.regenerateToken(req.params.id, req.tenant.id, req.body.ttlMinutes);
    if (!result) return res.status(409).json({ error: 'Enrollment cannot be regenerated (completed or revoked)' });
    res.json({
      enrollment: result.enrollment,
      token: result.token,
      ttlMinutes: result.ttlMinutes,
      bootstrapScript: bootstrapFor(result.enrollment, result.token)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to regenerate token' });
  }
});

app.post('/api/adoption/enrollments/:id/revoke', authenticateToken, requireRole('admin'), featureFlags.require('router_adoption'), async (req, res) => {
  try {
    const row = await enrollmentService.revoke(req.params.id, req.tenant.id);
    if (!row) return res.status(409).json({ error: 'Enrollment cannot be revoked (not pending/contacted)' });
    res.json({ enrollment: row });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to revoke enrollment' });
  }
});

// --- Public router-facing endpoints (token-authenticated, rate-limited) -----

app.post('/api/enroll', enrollRateLimit, async (req, res) => {
  try {
    const { token, pubkey, identity, board, version } = req.body || {};
    if (!token || !pubkey) {
      return res.status(400).json({ error: 'token and pubkey are required' });
    }

    let enrollment;
    try {
      enrollment = await enrollmentService.consumeToken(token);
    } catch (err) {
      const status = err.code === 'not_found' ? 404 : 409;
      return res.status(status).json({ error: err.message });
    }

    if (!(await featureFlags.isEnabled('router_adoption', enrollment.tenant_id))) {
      return res.status(403).json({ error: 'Router adoption is not enabled for this tenant' });
    }
    if (version && !String(version).startsWith('7')) {
      return res.status(400).json({ error: 'RouterOS v6 adoption is not supported yet (deferred). Version reported: ' + version });
    }

    let device;
    if (enrollment.device_id) {
      // Re-contact: refresh the stored public key / model / version
      const updated = await pool.query(`
        UPDATE mikrotik_devices
        SET wg_public_key = $1, model = COALESCE($2, model), version = COALESCE($3, version), updated_at = NOW()
        WHERE id = $4 AND tenant_id = $5
        RETURNING *
      `, [pubkey, board || null, version || null, enrollment.device_id, enrollment.tenant_id]);
      device = updated.rows[0];
    } else {
      const tunnelIp = await wireguardService.allocateTunnelIp(pool);
      const wgPort = 20000 + Math.floor(Math.random() * 20000);
      const created = await pool.query(`
        INSERT INTO mikrotik_devices
          (name, ip_address, secret, model, location, tenant_id,
           wg_enabled, wg_public_key, wg_tunnel_ip, wg_port,
           service_type, wan_interface, lan_interfaces, routeros_version,
           adoption_state, enrollment_id, status)
        VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8, $9, $10, $11, $12, 'v7', 'pending', $13, 'unknown')
        RETURNING *
      `, [
        enrollment.name, tunnelIp, encryptSecret(generateRouterSecret()), board || null,
        enrollment.location, enrollment.tenant_id,
        pubkey, tunnelIp, wgPort,
        enrollment.service_type, enrollment.wan_interface,
        JSON.stringify(enrollment.lan_interfaces || []), enrollment.id
      ]);
      device = created.rows[0];
      await pool.query('UPDATE router_enrollments SET device_id = $1 WHERE id = $2', [device.id, enrollment.id]);
    }

    await enrollmentService.markContacted(enrollment.id, device.id);
    console.log(`📥 [ADOPT] Router contacted enrollment ${enrollment.id} (${identity || 'identity?'} / ${board || '?'} / ${version || '?'})`);
    res.json({ ok: true, message: 'Registered. Fetch /api/enroll/script?token=... for stage 2.' });
  } catch (err) {
    console.error('❌ /api/enroll failed:', err.message);
    res.status(500).json({ error: 'Enrollment contact failed' });
  }
});

app.get('/api/enroll/script', enrollRateLimit, async (req, res) => {
  try {
    let enrollment;
    try {
      enrollment = await enrollmentService.consumeToken(req.query.token);
    } catch (err) {
      const status = err.code === 'not_found' ? 404 : 409;
      return res.status(status).type('text/plain').send(`# Enrollment failed: ${err.message}`);
    }
    if (!enrollment.device_id) {
      return res.status(409).type('text/plain').send('# Router has not contacted /api/enroll yet — run stage 1 first.');
    }

    const deviceResult = await pool.query(
      'SELECT * FROM mikrotik_devices WHERE id = $1 AND tenant_id = $2',
      [enrollment.device_id, enrollment.tenant_id]
    );
    if (deviceResult.rows.length === 0) {
      return res.status(404).type('text/plain').send('# Device not found for this enrollment.');
    }
    const device = deviceResult.rows[0];

    // The billing-api password is rotated on every script generation and
    // stored encrypted; the plaintext exists only inside this response.
    const apiPassword = generateApiPassword();
    await pool.query(`
      UPDATE mikrotik_devices
      SET api_enabled = true, api_username = 'billing-api', api_password = $1,
          api_port = COALESCE(api_port, 8728), updated_at = NOW()
      WHERE id = $2
    `, [encryptSecret(apiPassword), device.id]);

    const script = generateAdoptScript({
      enrollment,
      device,
      serverBaseUrl: BASE_URL,
      wg: wireguardService.getConfig(),
      token: req.query.token,
      radiusSecret: decryptSecret(device.secret),
      apiPassword
    });

    res.type('text/plain').send(script);
  } catch (err) {
    if (err.code === 'wg_not_configured' || err.code === 'unsupported_version') {
      return res.status(409).type('text/plain').send(`# Cannot generate adoption script: ${err.message}`);
    }
    console.error('❌ /api/enroll/script failed:', err.message);
    res.status(500).type('text/plain').send('# Script generation failed on the server');
  }
});

app.get('/api/enroll/complete', enrollRateLimit, async (req, res) => {
  try {
    let enrollment;
    try {
      enrollment = await enrollmentService.consumeToken(req.query.token);
    } catch (err) {
      return res.status(err.code === 'not_found' ? 404 : 409).json({ error: err.message });
    }
    const completed = await enrollmentService.markCompleted(enrollment.id);
    if (completed && completed.device_id) {
      await pool.query(
        "UPDATE mikrotik_devices SET adoption_state = 'adopted', updated_at = NOW() WHERE id = $1",
        [completed.device_id]
      );
    }
    console.log(`✅ [ADOPT] Enrollment ${enrollment.id} completed`);
    res.json({ ok: true, message: 'Adoption complete' });
  } catch (err) {
    console.error('❌ /api/enroll/complete failed:', err.message);
    res.status(500).json({ error: 'Completion report failed' });
  }
});

// --- Repair / un-adopt scripts for existing devices --------------------------

app.get('/api/devices/:id/repair-script', authenticateToken, requireRole('admin'), featureFlags.require('router_adoption'), async (req, res) => {
  try {
    const deviceResult = await pool.query(
      'SELECT * FROM mikrotik_devices WHERE id = $1 AND tenant_id = $2',
      [req.params.id, req.tenant.id]
    );
    if (deviceResult.rows.length === 0) return res.status(404).json({ error: 'Device not found' });
    const device = deviceResult.rows[0];
    if (!device.wg_public_key || !device.wg_tunnel_ip) {
      return res.status(409).json({ error: 'Device is not WireGuard-onboarded; use the legacy setup script or adopt it first' });
    }

    // Repair rotates the billing-api password (stored encrypted)
    const apiPassword = generateApiPassword();
    await pool.query(
      `UPDATE mikrotik_devices SET api_enabled = true, api_username = 'billing-api', api_password = $1, updated_at = NOW() WHERE id = $2`,
      [encryptSecret(apiPassword), device.id]
    );

    const script = generateAdoptScript({
      enrollment: null,
      device,
      serverBaseUrl: BASE_URL,
      wg: wireguardService.getConfig(),
      token: '',
      radiusSecret: decryptSecret(device.secret),
      apiPassword,
      mode: 'repair'
    });
    res.json({ script, mode: 'repair' });
  } catch (err) {
    if (err.code === 'wg_not_configured' || err.code === 'unsupported_version') {
      return res.status(409).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: 'Failed to generate repair script' });
  }
});

app.get('/api/devices/:id/unadopt-script', authenticateToken, requireRole('admin'), featureFlags.require('router_adoption'), async (req, res) => {
  try {
    const deviceResult = await pool.query(
      'SELECT * FROM mikrotik_devices WHERE id = $1 AND tenant_id = $2',
      [req.params.id, req.tenant.id]
    );
    if (deviceResult.rows.length === 0) return res.status(404).json({ error: 'Device not found' });
    const script = generateUnadoptScript({ device: deviceResult.rows[0] });
    res.json({ script });
  } catch (err) {
    if (err.code === 'unsupported_version') return res.status(409).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Failed to generate un-adopt script' });
  }
});

// ===========================================================================
// SESSIONS
// ===========================================================================
app.get('/api/network/connected-users', authenticateToken, requireStaff, async (req, res) => {
  try {
    const search = String(req.query.search || '').trim().slice(0, 80);
    const result = await pool.query(`
      SELECT s.id, s.session_id, s.customer_id, c.username, c.status AS customer_status,
             s.calling_station_id AS mac_address, s.framed_ip_address::text AS ip_address,
             d.id AS device_id, d.name AS device_name, s.start_time, s.updated_at AS last_seen,
             s.input_octets, s.output_octets, s.terminate_cause
      FROM sessions s
      JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
      JOIN mikrotik_devices d ON d.id = s.device_id AND d.tenant_id = s.tenant_id
      WHERE s.tenant_id = $1 AND s.is_active = true
        AND ($2 = '' OR c.username ILIKE '%' || $2 || '%'
             OR COALESCE(s.calling_station_id, '') ILIKE '%' || $2 || '%'
             OR COALESCE(s.framed_ip_address::text, '') ILIKE '%' || $2 || '%'
             OR d.name ILIKE '%' || $2 || '%')
      ORDER BY s.updated_at DESC
      LIMIT 500
    `, [req.tenant.id, search]);
    res.json(result.rows);
  } catch (err) {
    console.error('Connected user lookup failed:', err);
    res.status(500).json({ error: 'Failed to fetch connected users' });
  }
});

app.post('/api/sessions/:id/disconnect', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(400).json({ error: 'Invalid session ID' });
  try {
    const result = await pool.query(`
      SELECT s.id, s.session_id, s.customer_id, s.calling_station_id,
             d.ip_address::text AS nas_ip, d.secret AS radius_secret, d.id AS device_id,
             c.username
      FROM sessions s
      JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
      JOIN mikrotik_devices d ON d.id = s.device_id AND d.tenant_id = s.tenant_id
      WHERE s.id = $1 AND s.tenant_id = $2 AND s.is_active = true
    `, [req.params.id, req.tenant.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Active session not found' });
    const session = result.rows[0];

    let success = false;
    let errorMessage = null;
    try {
      success = await sendDisconnectRequest({
        nas_ip: session.nas_ip,
        session_id: session.session_id,
        calling_station_id: session.calling_station_id,
        username: session.username,
        radius_secret: decryptSecret(session.radius_secret)
      });
      if (!success) errorMessage = 'NAS did not acknowledge the Disconnect-Request';
    } catch (err) {
      errorMessage = String(err.message || err).slice(0, 500);
    }

    await pool.query(`
      INSERT INTO coa_requests (customer_id, device_id, session_id, coa_type, success, error_message, tenant_id)
      VALUES ($1, $2, $3, 'Disconnect-Request', $4, $5, $6)
    `, [session.customer_id, session.device_id, session.session_id, success, errorMessage, req.tenant.id]);

    if (success) {
      await pool.query(`
        UPDATE sessions
        SET is_active = false, stop_time = COALESCE(stop_time, NOW()),
            terminate_cause = 'Admin-Reset', updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2 AND is_active = true
      `, [session.id, req.tenant.id]);
      await pool.query(`
        INSERT INTO audit_log (actor_type, actor_id, actor_username, action, entity_type, entity_id, tenant_id, new_values)
        VALUES ('admin', $1, $2, 'session_disconnected', 'session', $3, $4, $5::jsonb)
      `, [req.user.id, req.user.username || null, session.id, req.tenant.id,
        JSON.stringify({ customerId: session.customer_id, sessionId: session.session_id })]);
    }
    res.json({
      success,
      sessionId: session.id,
      message: success ? 'Disconnect acknowledged by router' : 'Disconnect was not acknowledged; session remains active'
    });
  } catch (err) {
    console.error('Session disconnect failed:', err);
    res.status(500).json({ error: 'Failed to disconnect session' });
  }
});

app.get('/api/sessions', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { active } = req.query;
    let query = `
      SELECT s.id, s.session_id, s.calling_station_id, s.framed_ip_address,
             s.input_octets, s.output_octets, s.start_time, s.stop_time,
             s.is_active, c.username AS customer_name, d.name AS device_name
      FROM sessions s
      JOIN customers c ON s.customer_id = c.id
      JOIN mikrotik_devices d ON s.device_id = d.id
      WHERE s.tenant_id = $1
    `;
    const params = [req.tenant.id];
    if (active === 'true') {
      query += ' AND s.is_active = true';
    }
    query += ' ORDER BY s.start_time DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch sessions' });
  }
});

// ===========================================================================
// INVOICES
// ===========================================================================
app.get('/api/invoices', authenticateToken, requireStaff, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT i.*, c.username AS customer_name, p.name AS plan_name
      FROM invoices i
      JOIN customers c ON i.customer_id = c.id
      LEFT JOIN plans p ON i.plan_id = p.id
      WHERE i.tenant_id = $1
      ORDER BY i.issue_date DESC
    `, [req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch invoices' });
  }
});

// ===========================================================================
// PAYMENTS
// ===========================================================================
// Create a payment intent / checkout session for an invoice
app.post('/api/payments/create', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const { invoiceId, amount, successUrl, cancelUrl, description } = req.body || {};
    if (!invoiceId) return res.status(400).json({ error: 'invoiceId is required' });

    // Invoice data, not browser input, is authoritative for the checkout amount.
    const invoiceResult = await pool.query(
      'SELECT i.*, c.id AS customer_id FROM invoices i JOIN customers c ON i.customer_id = c.id WHERE i.id = $1 AND i.tenant_id = $2',
      [invoiceId, req.tenant.id]
    );
    if (invoiceResult.rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });
    const invoice = invoiceResult.rows[0];
    if (invoice.status === 'paid' || invoice.status === 'void') {
      return res.status(409).json({ error: invoice.status === 'paid' ? 'Invoice already paid' : 'Invoice is void' });
    }

    const totals = await pool.query(
      "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = $1 AND tenant_id = $2 AND status = 'completed'",
      [invoiceId, req.tenant.id]
    );
    const paid = Number(totals.rows[0].paid || 0);
    const invoiceTotal = Number(invoice.amount);
    const outstanding = Number((invoiceTotal - paid).toFixed(2));
    if (!Number.isFinite(invoiceTotal) || invoiceTotal <= 0 || outstanding <= 0) {
      return res.status(409).json({ error: 'Invoice has no outstanding balance' });
    }

    // Keep backwards compatibility with clients sending amount, but reject
    // any attempt to underpay/overpay by changing the browser payload.
    if (amount !== undefined) {
      const requestedAmount = Number(amount);
      if (!Number.isFinite(requestedAmount) || Number(requestedAmount.toFixed(2)) !== outstanding) {
        return res.status(400).json({ error: 'Payment amount does not match the invoice balance' });
      }
    }

    const invoiceCurrency = String(invoice.currency || PAYMENT_CURRENCY).toUpperCase();
    const activeGateway = await resolvePaymentGateway();
    if (invoiceCurrency !== String(activeGateway.currency || PAYMENT_CURRENCY).toUpperCase()) {
      return res.status(409).json({ error: 'The active payment gateway is not configured for this invoice currency' });
    }

    // Stable key for the invoice balance: concurrent/retried requests resolve
    // to the same provider checkout rather than creating multiple charges.
    const amountUnits = activeGateway.toSmallestUnit(outstanding, invoiceCurrency);
    const idempotencyKey = `inv_${invoiceId}_${invoiceCurrency}_${amountUnits}`;
    const fallbackOrigin = new URL(BASE_URL).origin;
    const allowedReturnOrigins = new Set([fallbackOrigin]);
    for (const origin of ALLOWED_ORIGINS) {
      try { allowedReturnOrigins.add(new URL(origin).origin); } catch (_) { /* invalid CORS entry is not a payment return origin */ }
    }
    const safeReturnBase = (candidate) => {
      if (!candidate) return fallbackOrigin;
      let parsed;
      try { parsed = new URL(candidate, fallbackOrigin); }
      catch (_) { throw Object.assign(new Error('Invalid checkout return URL'), { status: 400 }); }
      if (!allowedReturnOrigins.has(parsed.origin)) {
        throw Object.assign(new Error('Checkout return URL origin is not allowlisted'), { status: 400 });
      }
      return parsed.origin;
    };
    const payment = await activeGateway.createPayment({
      amount: outstanding,
      customerId: invoice.customer_id,
      invoiceId,
      idempotencyKey,
      metadata: {
        successUrl: safeReturnBase(successUrl),
        cancelUrl: safeReturnBase(cancelUrl),
        description: description || `Payment for invoice ${invoiceId}`
      }
    });

    await pool.query(`
      INSERT INTO payments
        (invoice_id, customer_id, amount, currency, method, provider, intent_id, idempotency_key, status, tenant_id)
      VALUES ($1, $2, $3, $4, 'card', $5, $6, $7, 'pending', $8)
      ON CONFLICT (idempotency_key) DO NOTHING
    `, [invoiceId, invoice.customer_id, outstanding, invoiceCurrency, payment.provider, payment.intentId, idempotencyKey, req.tenant.id]);

    const stored = await pool.query(
      'SELECT invoice_id, customer_id, amount, currency, provider, intent_id, status, tenant_id FROM payments WHERE idempotency_key = $1',
      [idempotencyKey]
    );
    const attempt = stored.rows[0];
    if (!attempt || String(attempt.invoice_id) !== String(invoiceId) ||
        String(attempt.customer_id) !== String(invoice.customer_id) ||
        String(attempt.tenant_id) !== String(req.tenant.id) ||
        Number(attempt.amount).toFixed(2) !== outstanding.toFixed(2) ||
        String(attempt.currency).toUpperCase() !== invoiceCurrency ||
        attempt.provider !== payment.provider || attempt.intent_id !== payment.intentId) {
      return res.status(409).json({ error: 'A conflicting payment attempt already exists for this invoice balance' });
    }

    res.json({
      paymentId: payment.intentId,
      checkoutUrl: payment.checkoutUrl,
      amount: outstanding,
      currency: invoiceCurrency,
      provider: payment.provider,
      idempotencyKey
    });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error('Payment checkout failed:', err.message);
    res.status(500).json({ error: 'Failed to create payment' });
  }
});

// Manual payment recording (cash, bank transfer, mobile money, etc.)
app.post('/api/payments/manual', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  const client = await pool.connect();
  try {
    const { invoiceId, amount, currency, method, reference } = req.body;

    if (!invoiceId || amount === undefined || !method) {
      return res.status(400).json({ error: 'invoiceId, amount, method required' });
    }
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || Number(numericAmount.toFixed(2)) !== numericAmount) {
      return res.status(400).json({ error: 'amount must be positive and contain no more than two decimal places' });
    }

    await client.query('BEGIN');

    // Invoice must exist in this tenant; lock it while we record the payment
    const invoiceResult = await client.query(
      'SELECT id, customer_id, amount, currency, status FROM invoices WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
      [invoiceId, req.tenant.id]
    );
    if (invoiceResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Invoice not found' });
    }
    const invoice = invoiceResult.rows[0];
    if (invoice.status === 'paid' || invoice.status === 'void') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: invoice.status === 'paid' ? 'Invoice already paid' : 'Invoice is void' });
    }

    const invoiceCurrency = String(invoice.currency || PAYMENT_CURRENCY).toUpperCase();
    const paymentCurrency = String(currency || invoiceCurrency).toUpperCase();
    if (paymentCurrency !== invoiceCurrency) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Payment currency must match the invoice currency' });
    }
    const priorTotals = await client.query(
      "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = $1 AND tenant_id = $2 AND status = 'completed'",
      [invoiceId, req.tenant.id]
    );
    const outstanding = Number((Number(invoice.amount) - Number(priorTotals.rows[0].paid || 0)).toFixed(2));
    if (outstanding <= 0 || numericAmount > outstanding) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Payment amount exceeds the outstanding invoice balance' });
    }

    // A supplied reference doubles as the idempotency key (UNIQUE): replaying
    // the same reference is rejected instead of double-recording.
    const idempotencyKey = reference ? `manual_ref_${reference}` : `manual_${invoiceId}_${uuidv4()}`;

    let payment;
    try {
      const result = await client.query(`
        INSERT INTO payments (invoice_id, customer_id, amount, currency, method, provider, reference, idempotency_key, status, tenant_id)
        VALUES ($1, $2, $3, $4, $5, 'manual', $6, $7, 'completed', $8)
        RETURNING *
      `, [invoiceId, invoice.customer_id, numericAmount, invoiceCurrency, method, reference || null, idempotencyKey, req.tenant.id]);
      payment = result.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') return res.status(409).json({ error: 'Duplicate payment reference' });
      throw err;
    }

    // Mark paid once completed payments cover the invoice total (supports
    // partial payments), then activate the customer.
    const totals = await client.query(
      "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = $1 AND tenant_id = $2 AND status = 'completed'",
      [invoiceId, req.tenant.id]
    );
    const paidTotal = parseFloat(totals.rows[0].paid);
    const fullyPaid = paidTotal >= parseFloat(invoice.amount);

    if (fullyPaid) {
      await client.query("UPDATE invoices SET status = 'paid', paid_date = NOW() WHERE id = $1 AND tenant_id = $2", [invoiceId, req.tenant.id]);
      await client.query("UPDATE customers SET status = 'active', updated_at = NOW() WHERE id = $1 AND tenant_id = $2", [invoice.customer_id, req.tenant.id]);
    }

    await client.query('COMMIT');

    res.status(201).json({
      payment,
      invoicePaid: fullyPaid,
      message: fullyPaid ? 'Manual payment recorded and customer activated' : 'Partial payment recorded'
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(err);
    res.status(500).json({ error: 'Manual payment failed' });
  } finally {
    client.release();
  }
});

// List payments
app.get('/api/payments', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { customerId, invoiceId } = req.query;
    let query = `
      SELECT p.*, i.invoice_number, c.username AS customer_name
      FROM payments p
      JOIN invoices i ON p.invoice_id = i.id
      JOIN customers c ON p.customer_id = c.id
      WHERE p.tenant_id = $1
    `;
    const params = [req.tenant.id];
    const conditions = [];
    if (customerId) { conditions.push(`p.customer_id = $${params.length + 1}`); params.push(customerId); }
    if (invoiceId) { conditions.push(`p.invoice_id = $${params.length + 1}`); params.push(invoiceId); }
    if (conditions.length > 0) query += ' AND ' + conditions.join(' AND ');
    query += ' ORDER BY p.paid_at DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch payments' });
  }
});

// ===========================================================================
// WEBHOOKS (payment provider callbacks)
// ===========================================================================

// Shared helper: complete a payment from a verified webhook event.
// Derives tenant from the invoice, records the payment idempotently,
// marks the invoice paid and activates the customer — in one transaction.

app.post('/api/webhooks/stripe', async (req, res) => {
    let eventId = null;
    try {
      const activeGateway = await resolvePaymentGateway();
      if (!(activeGateway instanceof StripeGateway)) return res.status(503).json({ error: 'Stripe payments are not enabled' });
      const signature = req.headers['stripe-signature'];
      if (!signature) return res.status(400).json({ error: 'Missing Stripe signature' });
      if (!req.rawBody) return res.status(400).json({ error: 'Missing raw request body' });

      let event;
      try {
        event = activeGateway.verifyWebhook({ rawBody: req.rawBody, signature });
      } catch (err) {
        console.error('Webhook verification failed:', err.message);
        return res.status(400).json({ error: 'Invalid signature' });
      }

      eventId = event.id;
      const { type, data } = event;
      if (!eventId) return res.status(400).json({ error: 'Webhook event ID is required' });

      const delivery = await beginWebhookDelivery(pool, { provider: 'stripe', eventId, eventType: type });
      if (delivery.duplicate) return res.json({ received: true, duplicate: true });

      if (type === 'checkout.session.completed') {
        const session = data;
        const customerId = session.metadata && session.metadata.customerId;
        const invoiceId = session.metadata && session.metadata.invoiceId;
        if (!customerId || !invoiceId || !session.id || session.amount_total === undefined) {
          throw new Error('Completed checkout is missing required payment metadata');
        }
        if (session.payment_status !== 'paid') {
          throw new Error('Checkout session is not confirmed as paid by the provider');
        }
        const currency = String(session.currency || PAYMENT_CURRENCY).toUpperCase();
        const amount = activeGateway.fromSmallestUnit(session.amount_total, currency);
        const result = await completeWebhookPayment(pool, {
          provider: 'stripe', invoiceId, customerId, amount, currency, intentId: session.id
        });
        if (!result.ok) throw new Error(result.reason || 'Payment settlement validation failed');
        if (!result.duplicate) {
          console.log(`Payment confirmed for invoice ${invoiceId}; invoice paid: ${result.invoicePaid}`);
        }
      }

      await markWebhookProcessed(pool, { provider: 'stripe', eventId });
      res.json({ received: true });
    } catch (err) {
      console.error('Stripe webhook processing failed:', err.message);
      await markWebhookFailed(pool, { provider: 'stripe', eventId }).catch(() => {});
      res.status(500).json({ error: 'Webhook processing failed; provider may retry' });
    }
  });

// Mock webhook: development only. NEVER registered in production or when a
// real payment provider is configured — it completes payments without proof.
if (process.env.NODE_ENV !== 'production') {
  app.post('/api/webhooks/mock', async (req, res) => {
    let eventId = null;
    try {
      const activeGateway = await resolvePaymentGateway();
      if (!(activeGateway instanceof MockGateway)) return res.status(404).json({ error: 'Mock webhook is disabled' });
      const { type, data } = req.body || {};
      if (!data || !data.id) return res.status(400).json({ error: 'data.id required' });
      eventId = String(data.eventId || data.id);

      const delivery = await beginWebhookDelivery(pool, { provider: 'mock', eventId, eventType: type });
      if (delivery.duplicate) return res.json({ received: true, duplicate: true });

      if (type === 'checkout.session.completed') {
        if (!data.metadata || !data.metadata.invoiceId || !data.metadata.customerId) {
          throw new Error('Completed mock checkout is missing payment metadata');
        }
        const result = await completeWebhookPayment({
          provider: 'mock',
          invoiceId: data.metadata.invoiceId,
          customerId: data.metadata.customerId,
          amount: data.amount,
          currency: String(data.currency || PAYMENT_CURRENCY).toUpperCase(),
          intentId: data.id
        });
        if (!result.ok) throw new Error(result.reason || 'Mock payment settlement failed');
      }

      await markWebhookProcessed(pool, { provider: 'mock', eventId });
      res.json({ received: true });
    } catch (err) {
      console.error('Mock webhook processing failed:', err.message);
      await markWebhookFailed(pool, { provider: 'mock', eventId }).catch(() => {});
      res.status(500).json({ error: 'Webhook processing failed; retry is safe' });
    }
  });
}

// ===========================================================================
// VOUCHERS (prepaid scratch cards / access codes)
// ===========================================================================
const crypto = require('crypto');
const ALPHANUM = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars
function generateVoucherCode(len = 10) {
  let code = '';
  for (let i = 0; i < len; i++) {
    code += ALPHANUM[crypto.randomInt(ALPHANUM.length)];
  }
  return `VOUCH-${code}`;
}

// Generate a batch of vouchers
const { validateVoucherBatchInput } = require('./lib/voucher-management');

app.post('/api/vouchers/generate', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  const validation = validateVoucherBatchInput(req.body || {});
  if (!validation.ok) return res.status(400).json({ error: validation.error });
  const { count, maxUses, amountPaid, expiresInDays, planId, batchId, currency } = validation.value;

  const client = await pool.connect();
  try {
    const planResult = await client.query(
      'SELECT id, price, currency FROM plans WHERE id = $1 AND tenant_id = $2',
      [planId, req.tenant.id]
    );
    if (!planResult.rows.length) {
      return res.status(404).json({ error: 'Plan not found' });
    }
    const plan = planResult.rows[0];
    const finalBatchId = batchId || `batch_${Date.now()}_${generateVoucherCode().slice(-6)}`;
    const finalAmount = amountPaid === null ? Number(plan.price) : amountPaid;
    const finalCurrency = currency || String(plan.currency || 'USD').toUpperCase();
    const expiresAt = expiresInDays === null ? null : new Date(Date.now() + expiresInDays * 86400000);
    const vouchers = [];

    await client.query('BEGIN');
    for (let i = 0; i < count; i++) {
      let inserted = null;
      for (let attempts = 0; attempts < 10 && !inserted; attempts++) {
        const code = generateVoucherCode();
        const result = await client.query(`
          INSERT INTO vouchers
            (code, plan_id, amount_paid, currency, expires_at, max_uses, batch_id, created_by, tenant_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          ON CONFLICT (code) DO NOTHING
          RETURNING id, code, plan_id, amount_paid, currency, status, expires_at, max_uses, batch_id, created_at
        `, [code, planId, finalAmount, finalCurrency, expiresAt, maxUses, finalBatchId, req.user.id, req.tenant.id]);
        inserted = result.rows[0] || null;
      }
      if (!inserted) throw new Error('Could not generate a unique voucher code after several attempts');
      vouchers.push(inserted);
    }
    await client.query('COMMIT');
    return res.status(201).json({ batchId: finalBatchId, count: vouchers.length, vouchers });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('Voucher batch generation failed:', err);
    return res.status(500).json({ error: 'Voucher generation failed; no partial batch was saved' });
  } finally {
    client.release();
  }
});

// Voucher batch summaries and safe bulk lifecycle actions.
app.get('/api/vouchers/batches', authenticateToken, requireStaff, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT v.batch_id,
             COUNT(*)::int AS total_count,
             COUNT(*) FILTER (WHERE v.status = 'unused')::int AS unused_count,
             COUNT(*) FILTER (WHERE v.status = 'disabled')::int AS disabled_count,
             COUNT(*) FILTER (WHERE v.status = 'redeemed')::int AS redeemed_count,
             COUNT(*) FILTER (WHERE v.status = 'expired')::int AS expired_count,
             COALESCE(SUM(v.amount_paid), 0)::numeric(14,2) AS face_value_total,
             MIN(v.created_at) AS created_at,
             MAX(v.created_at) AS latest_created_at,
             CASE WHEN COUNT(DISTINCT p.name) = 1 THEN MAX(p.name) ELSE 'Mixed plans' END AS plan_name,
             CASE WHEN COUNT(DISTINCT v.currency) = 1 THEN MAX(v.currency) ELSE 'MIX' END AS currency
      FROM vouchers v
      LEFT JOIN plans p ON p.id = v.plan_id AND p.tenant_id = v.tenant_id
      WHERE v.tenant_id = $1
      GROUP BY v.batch_id
      ORDER BY MAX(v.created_at) DESC
      LIMIT 500
    `, [req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error('List voucher batches failed:', err);
    res.status(500).json({ error: 'Failed to fetch voucher batches' });
  }
});

app.post('/api/vouchers/batches/:batchId/action', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  const batchId = String(req.params.batchId || '').trim();
  const action = String((req.body || {}).action || '').trim().toLowerCase();
  if (!batchId || batchId.length > 100) return res.status(400).json({ error: 'Invalid batch ID' });
  if (!['disable', 'enable', 'expire'].includes(action)) {
    return res.status(400).json({ error: 'Action must be disable, enable or expire' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT id FROM vouchers WHERE tenant_id = $1 AND batch_id = $2 FOR UPDATE',
      [req.tenant.id, batchId]
    );
    if (!locked.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Voucher batch not found' });
    }

    let result;
    if (action === 'disable') {
      result = await client.query(`
        UPDATE vouchers
        SET status = 'disabled', disabled_at = NOW(), disabled_by = $3
        WHERE tenant_id = $1 AND batch_id = $2 AND status = 'unused'
        RETURNING id
      `, [req.tenant.id, batchId, req.user.id]);
    } else if (action === 'enable') {
      await client.query(`
        UPDATE vouchers SET status = 'expired'
        WHERE tenant_id = $1 AND batch_id = $2 AND status = 'disabled'
          AND expires_at IS NOT NULL AND expires_at <= NOW()
      `, [req.tenant.id, batchId]);
      result = await client.query(`
        UPDATE vouchers
        SET status = 'unused', disabled_at = NULL, disabled_by = NULL
        WHERE tenant_id = $1 AND batch_id = $2 AND status = 'disabled'
          AND (expires_at IS NULL OR expires_at > NOW())
        RETURNING id
      `, [req.tenant.id, batchId]);
    } else {
      result = await client.query(`
        UPDATE vouchers
        SET status = 'expired', disabled_at = COALESCE(disabled_at, NOW())
        WHERE tenant_id = $1 AND batch_id = $2 AND status IN ('unused', 'disabled')
        RETURNING id
      `, [req.tenant.id, batchId]);
    }

    await client.query(`
      INSERT INTO audit_log
        (actor_type, actor_id, actor_username, action, entity_type, tenant_id, new_values)
      VALUES ('admin', $1, $2, $3, 'voucher_batch', $4, $5::jsonb)
    `, [
      req.user.id, req.user.username || null, 'voucher_batch_' + action,
      req.tenant.id, JSON.stringify({ batchId, affectedCount: result.rowCount })
    ]);
    await client.query('COMMIT');
    return res.json({ batchId, action, affectedCount: result.rowCount });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('Voucher batch action failed:', err);
    return res.status(500).json({ error: 'Voucher batch action failed' });
  } finally {
    client.release();
  }
});

// List vouchers
app.get('/api/vouchers', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { status, batchId, planId, search } = req.query;
    const allowedStatuses = new Set(['unused', 'disabled', 'redeemed', 'expired']);
    if (status && !allowedStatuses.has(String(status))) {
      return res.status(400).json({ error: 'Invalid voucher status filter' });
    }
    let query = `
      SELECT v.*, p.name AS plan_name, p.speed_download_kbps, p.speed_upload_kbps,
             c.username AS redeemed_by_username
      FROM vouchers v
      LEFT JOIN plans p ON v.plan_id = p.id AND p.tenant_id = v.tenant_id
      LEFT JOIN customers c ON v.redeemed_by = c.id AND c.tenant_id = v.tenant_id
      WHERE v.tenant_id = $1
    `;
    const params = [req.tenant.id];
    const conditions = [];
    if (status) { conditions.push(`v.status = $${params.length + 1}`); params.push(String(status)); }
    if (batchId) { conditions.push(`v.batch_id = $${params.length + 1}`); params.push(String(batchId).slice(0, 100)); }
    if (planId) { conditions.push(`v.plan_id = $${params.length + 1}`); params.push(String(planId)); }
    if (search) {
      conditions.push(`(v.code ILIKE $${params.length + 1} OR COALESCE(v.batch_id, '') ILIKE $${params.length + 1} OR COALESCE(c.username, '') ILIKE $${params.length + 1})`);
      params.push('%' + String(search).slice(0, 80) + '%');
    }
    if (conditions.length > 0) query += ' AND ' + conditions.join(' AND ');
    query += ' ORDER BY v.created_at DESC LIMIT 5000';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch vouchers' });
  }
});

// Redeem a voucher (customer self-service)
app.post('/api/vouchers/redeem', authenticateToken, requireRole('customer'), async (req, res) => {
  const client = await pool.connect();
  try {
    const { code } = req.body;
    const customerId = req.user.id;

    if (!code) {
      return res.status(400).json({ error: 'Voucher code required' });
    }

    await client.query('BEGIN');

    // Atomically claim the voucher: the conditional UPDATE means concurrent
    // redemptions of the same code can't both succeed.
    const voucherResult = await client.query(`
      UPDATE vouchers
      SET used_count = used_count + 1,
          redeemed_by = $1,
          redeemed_at = NOW(),
          status = CASE WHEN used_count + 1 >= max_uses THEN 'redeemed' ELSE status END
      WHERE code = $2
        AND tenant_id = $3
        AND status = 'unused'
        AND used_count < max_uses
        AND (expires_at IS NULL OR expires_at > NOW())
      RETURNING *
    `, [customerId, code, req.tenant.id]);

    if (voucherResult.rows.length === 0) {
      await client.query('ROLLBACK');
      // Distinguish "not found" from "not redeemable" without leaking other tenants' codes
      const exists = await pool.query('SELECT id FROM vouchers WHERE code = $1 AND tenant_id = $2', [code, req.tenant.id]);
      if (exists.rows.length === 0) return res.status(404).json({ error: 'Voucher not found' });
      return res.status(409).json({ error: 'Voucher already redeemed, expired, or usage limit reached' });
    }
    const voucher = voucherResult.rows[0];

    const planResult = await client.query('SELECT * FROM plans WHERE id = $1', [voucher.plan_id]);
    if (planResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Voucher plan not found' });
    }
    const plan = planResult.rows[0];

    // The customer must exist and belong to the same tenant
    const customerResult = await client.query(
      'UPDATE customers SET plan_id = $1, status = $2, updated_at = NOW() WHERE id = $3 AND tenant_id = $4 RETURNING id',
      [voucher.plan_id, 'active', customerId, req.tenant.id]
    );
    if (customerResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Customer not found' });
    }

    // Invoice record for the voucher sale
    await client.query(`
      INSERT INTO invoices (customer_id, plan_id, amount, currency, status, description, issue_date, tenant_id)
      VALUES ($1, $2, $3, $4, 'paid', $5, NOW(), $6)
    `, [customerId, voucher.plan_id, voucher.amount_paid, voucher.currency, `Voucher redeem: ${code}`, req.tenant.id]);

    await client.query('COMMIT');

    res.json({
      voucher: { code: voucher.code, status: voucher.status },
      plan: { name: plan.name, speed_download_kbps: plan.speed_download_kbps, speed_upload_kbps: plan.speed_upload_kbps },
      message: 'Voucher redeemed successfully. Account activated.'
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(err);
    res.status(500).json({ error: 'Voucher redemption failed' });
  } finally {
    client.release();
  }
});

// ===========================================================================
// CUSTOMER PORTAL (self-service)
// ===========================================================================
app.get('/api/customer/me', authenticateToken, async (req, res) => {
  try {
    // Customer authenticates with their own credentials (username/pass), not admin JWT
    // This endpoint is for customers who logged in via customer portal
    const result = await pool.query(`
      SELECT c.id, c.username, c.email, c.phone, c.status, c.credit_balance,
             c.mac_address, c.expiry_date, c.grace_period_days, c.simultaneous_sessions,
             c.static_ip, c.created_at, c.updated_at,
             p.id AS plan_id, p.name AS plan_name, p.speed_download_kbps,
             p.speed_upload_kbps, p.data_limit_mb, p.price, p.currency
      FROM customers c
      LEFT JOIN plans p ON c.plan_id = p.id
      WHERE c.id = $1
    `, [req.user.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch customer profile' });
  }
});

app.get('/api/customer/usage', authenticateToken, async (req, res) => {
  try {
    // Get usage from accounting records for this customer's sessions
    const result = await pool.query(`
      SELECT s.session_id, s.start_time, s.stop_time, s.input_octets, s.output_octets,
             s.is_active, s.terminate_cause,
             ar.acct_input_octets, ar.acct_output_octets
      FROM sessions s
      LEFT JOIN accounting_records ar ON ar.session_id = s.session_id
      WHERE s.customer_id = $1
      ORDER BY s.start_time DESC
      LIMIT 50
    `, [req.user.id]);

    // Calculate totals
    const totals = await pool.query(`
      SELECT COALESCE(SUM(input_octets), 0) AS total_input,
             COALESCE(SUM(output_octets), 0) AS total_output,
             COUNT(*) AS total_sessions,
             COUNT(*) FILTER (WHERE is_active = true) AS active_sessions
      FROM sessions
      WHERE customer_id = $1
    `, [req.user.id]);

    res.json({
      sessions: result.rows,
      totals: totals.rows[0]
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch usage' });
  }
});

app.get('/api/customer/invoices', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT i.id, i.invoice_number, i.amount, i.currency, i.status,
             i.issue_date, i.due_date, i.paid_date, i.description,
             p.name AS plan_name
      FROM invoices i
      LEFT JOIN plans p ON i.plan_id = p.id
      WHERE i.customer_id = $1
      ORDER BY i.issue_date DESC
    `, [req.user.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch invoices' });
  }
});

// ===========================================================================
// PDF INVOICE
// ===========================================================================
app.get('/api/invoices/:id/pdf', authenticateToken, async (req, res) => {
  try {
    const invoiceResult = await pool.query(`
      SELECT i.*, c.username, c.email, p.name AS plan_name
      FROM invoices i
      JOIN customers c ON i.customer_id = c.id
      LEFT JOIN plans p ON i.plan_id = p.id
      WHERE i.id = $1 AND i.tenant_id = $2
    `, [req.params.id, req.tenant.id]);
    if (invoiceResult.rows.length === 0) return res.status(404).json({ error: 'Invoice not found' });

    const invoice = invoiceResult.rows[0];

    // Authorization: customer can only access their own invoices
    if (req.user.role === 'customer' && String(invoice.customer_id) !== String(req.user.id)) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    const pdfBuffer = await generateInvoiceBuffer({
      invoice,
      customer: { username: invoice.username, email: invoice.email },
      plan: invoice.plan_name ? { name: invoice.plan_name } : null
    });

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="invoice-${invoice.invoice_number}.pdf"`,
      'Content-Length': pdfBuffer.length
    });
    res.send(pdfBuffer);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to generate PDF' });
  }
});

// ===========================================================================
// NOTIFICATIONS
// ===========================================================================
app.get('/api/notifications', authenticateToken, requireRole('admin', 'operator', 'accountant'), async (req, res) => {
  try {
    const { recipientType, channel, limit = 50 } = req.query;
    let query = 'SELECT * FROM notification_log';
    const params = [req.tenant.id];
    const conditions = [`tenant_id = $1`];
    if (recipientType) { conditions.push(`recipient_type = $${params.length + 1}`); params.push(recipientType); }
    if (channel) { conditions.push(`channel = $${params.length + 1}`); params.push(channel); }
    query += ' WHERE ' + conditions.join(' AND ');
    query += ` ORDER BY sent_at DESC LIMIT $${params.length + 1}`;
    params.push(parseInt(limit, 10));
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch notifications' });
  }
});

app.post('/api/notifications/send', authenticateToken, requireRole('admin', 'operator', 'accountant'), async (req, res) => {
  try {
    const { to, channel, templateName, subject, message, vars } = req.body;

    if (!to) return res.status(400).json({ error: 'Recipient (to) required' });

    const tenantId = req.tenant.id;
    let result;
    if (channel === 'sms') {
      result = await notificationService.sendSMS({ to, message, templateName, vars, tenantId });
    } else {
      result = await notificationService.sendEmail({ to, templateName, vars, subjectOverride: subject, htmlOverride: message, tenantId });
    }

    res.json({ success: true, ...result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Notification failed: ' + err.message });
  }
});

// ===========================================================================
// REPORTS
// ===========================================================================
app.get('/api/reports/revenue', authenticateToken, requireRole('admin', 'operator', 'accountant'), async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    let query = `
      SELECT DATE_TRUNC('day', issue_date) AS day,
             COUNT(*) AS invoice_count,
             COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) AS paid_revenue,
             COALESCE(SUM(amount) FILTER (WHERE status = 'unpaid'), 0) AS unpaid_revenue,
             COALESCE(SUM(amount) FILTER (WHERE status = 'overdue'), 0) AS overdue_revenue
      FROM invoices
    `;
    const params = [req.tenant.id];
    const conditions = [`tenant_id = $1`];
    if (startDate) { conditions.push(`issue_date >= $${params.length + 1}`); params.push(startDate); }
    if (endDate) { conditions.push(`issue_date <= $${params.length + 1}`); params.push(endDate); }
    query += ' WHERE ' + conditions.join(' AND ');
    query += ' GROUP BY day ORDER BY day ASC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch revenue report' });
  }
});

app.get('/api/reports/by-plan', authenticateToken, requireRole('admin', 'operator', 'accountant'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT p.name AS plan_name, p.price,
             COUNT(i.id) AS invoice_count,
             COALESCE(SUM(i.amount) FILTER (WHERE i.status = 'paid'), 0) AS revenue,
             COUNT(c.id) AS customer_count
      FROM plans p
      LEFT JOIN invoices i ON i.plan_id = p.id
      LEFT JOIN customers c ON c.plan_id = p.id
      WHERE p.tenant_id = $1
      GROUP BY p.id, p.name, p.price
      ORDER BY revenue DESC
    `, [req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch plan report' });
  }
});

app.get('/api/reports/churn', authenticateToken, requireRole('admin', 'operator', 'accountant'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT status, COUNT(*) AS customer_count
      FROM customers
      WHERE tenant_id = $1
      GROUP BY status
      ORDER BY customer_count DESC
    `, [req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch churn report' });
  }
});

// ===========================================================================
// RESELLERS / AGENTS
// ===========================================================================
app.get('/api/resellers', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT r.*, COUNT(c.id) AS customer_count
      FROM resellers r
      LEFT JOIN customers c ON c.reseller_id = r.id
      WHERE r.tenant_id = $1
      GROUP BY r.id
      ORDER BY r.created_at DESC
    `, [req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch resellers' });
  }
});

app.post('/api/resellers', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { username, password, email, phone, companyName, commissionRate } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const result = await pool.query(`
      INSERT INTO resellers (username, password_hash, email, phone, company_name, commission_rate, created_by, tenant_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING id, username, email, phone, company_name, wallet_balance, commission_rate, status, created_at
    `, [username, passwordHash, email, phone, companyName, commissionRate || 10.00, req.user.id, req.tenant.id]);

    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    if (err.code === '23505') return res.status(409).json({ error: 'Username already exists' });
    res.status(500).json({ error: 'Failed to create reseller' });
  }
});

app.get('/api/resellers/:id/commissions', authenticateToken, requireRole('admin', 'reseller'), async (req, res) => {
  try {
    // Resellers can only see their own commissions
    if (req.user.role === 'reseller' && req.user.id !== req.params.id) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    // The reseller must belong to this tenant
    const resellerCheck = await pool.query(
      'SELECT id FROM resellers WHERE id = $1 AND tenant_id = $2',
      [req.params.id, req.tenant.id]
    );
    if (resellerCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Reseller not found' });
    }

    const result = await pool.query(`
      SELECT ac.*, i.invoice_number, v.code AS voucher_code
      FROM agent_commissions ac
      LEFT JOIN invoices i ON ac.invoice_id = i.id
      LEFT JOIN vouchers v ON ac.voucher_id = v.id
      WHERE ac.reseller_id = $1
      ORDER BY ac.created_at DESC
    `, [req.params.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch commissions' });
  }
});

// ===========================================================================
// AUDIT LOG
// ===========================================================================
app.get('/api/audit-log', authenticateToken, requireRole('admin', 'accountant'), async (req, res) => {
  try {
    const { actorType, entityType, limit = 100 } = req.query;
    let query = 'SELECT * FROM audit_log';
    const params = [req.tenant.id];
    const conditions = [`tenant_id = $1`];
    if (actorType) { conditions.push(`actor_type = $${params.length + 1}`); params.push(actorType); }
    if (entityType) { conditions.push(`entity_type = $${params.length + 1}`); params.push(entityType); }
    query += ' WHERE ' + conditions.join(' AND ');
    query += ` ORDER BY created_at DESC LIMIT $${params.length + 1}`;
    params.push(parseInt(limit, 10));
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch audit log' });
  }
});

// ===========================================================================
// TENANTS (Multi-tenancy - Phase 3)
// ===========================================================================
app.get('/api/tenants', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM tenants ORDER BY created_at DESC');
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch tenants' });
  }
});

app.post('/api/tenants', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, subdomain, brandName, brandLogoUrl, brandPrimaryColor, contactEmail, contactPhone, address, planTier, maxRouters, maxCustomers } = req.body;
    if (!name || !subdomain) {
      return res.status(400).json({ error: 'Name and subdomain required' });
    }
    const result = await pool.query(`
      INSERT INTO tenants (name, subdomain, brand_name, brand_logo_url, brand_primary_color, contact_email, contact_phone, address, plan_tier, max_routers, max_customers)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `, [name, subdomain, brandName, brandLogoUrl, brandPrimaryColor, contactEmail, contactPhone, address, planTier || 'starter', maxRouters || 5, maxCustomers || 1000]);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    if (err.code === '23505') return res.status(409).json({ error: 'Subdomain already exists' });
    res.status(500).json({ error: 'Failed to create tenant' });
  }
});

app.get('/api/tenants/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM tenants WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Tenant not found' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch tenant' });
  }
});

app.patch('/api/tenants/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, brandName, brandLogoUrl, brandPrimaryColor, contactEmail, contactPhone, address, planTier, maxRouters, maxCustomers, subscriptionStatus, subscriptionEndsAt } = req.body;
    const updates = [];
    const values = [];
    let idx = 1;
    const fields = { name, brand_name: brandName, brand_logo_url: brandLogoUrl, brand_primary_color: brandPrimaryColor, contact_email: contactEmail, contact_phone: contactPhone, address, plan_tier: planTier, max_routers: maxRouters, max_customers: maxCustomers, subscription_status: subscriptionStatus, subscription_ends_at: subscriptionEndsAt };
    for (const [key, val] of Object.entries(fields)) {
      if (val !== undefined) { updates.push(`${key} = $${idx++}`); values.push(val); }
    }
    if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });
    updates.push(`updated_at = NOW()`);
    values.push(req.params.id);
    const result = await pool.query(
      `UPDATE tenants SET ${updates.join(', ')} WHERE id = $${idx} RETURNING *`,
      values
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Tenant not found' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update tenant' });
  }
});

// ===========================================================================
// FEATURE FLAGS (gradual rollout — tenant override > global default)
// ===========================================================================
app.get('/api/feature-flags', authenticateToken, async (req, res) => {
  try {
    const flags = await featureFlags.listForTenant(req.tenant.id);
    res.json(flags);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch feature flags' });
  }
});

app.patch('/api/feature-flags/:flag', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { flag } = req.params;
    const { enabled } = req.body;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled (boolean) is required' });
    }
    if (!/^[a-z0-9_]+$/.test(flag)) {
      return res.status(400).json({ error: 'Invalid flag name' });
    }
    await featureFlags.setForTenant(flag, req.tenant.id, enabled);
    res.json({ flag, enabled, tenantId: req.tenant.id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update feature flag' });
  }
});

// ===========================================================================
// PREPAID WALLET (Phase 3)
// ===========================================================================
app.get('/api/wallet/balance', authenticateToken, async (req, res) => {
  try {
    const customerId = (req.user.role === 'customer') ? req.user.id : req.query.customerId;
    if (!customerId) return res.status(400).json({ error: 'customerId required' });
    const balance = await walletService.getBalance(customerId, req.tenant.id);
    res.json({ balance, currency: PAYMENT_CURRENCY });
  } catch (err) {
    if (err.message === 'Customer not found') return res.status(404).json({ error: 'Customer not found' });
    console.error(err);
    res.status(500).json({ error: 'Failed to get balance' });
  }
});

// Staff-only: crediting a wallet without a payment would be free money, so
// customers can NEVER top up their own wallet through this endpoint. Real
// top-ups must flow through a payment provider webhook.
app.post('/api/wallet/top-up', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const { customerId, amount, reference, description } = req.body;
    const numericAmount = Number(amount);
    if (!customerId || !Number.isFinite(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ error: 'customerId and a positive amount required' });
    }
    const result = await walletService.topUp({
      customerId,
      amount: numericAmount,
      reference,
      description: description || 'Wallet top-up',
      tenantId: req.tenant.id
    });
    res.json({ success: true, ...result });
  } catch (err) {
    if (err.message === 'Customer not found') return res.status(404).json({ error: 'Customer not found' });
    console.error(err);
    res.status(500).json({ error: 'Top-up failed' });
  }
});

app.post('/api/wallet/renew-plan', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const { customerId, planPrice, invoiceId } = req.body;
    const numericPrice = Number(planPrice);
    if (!customerId || !Number.isFinite(numericPrice) || numericPrice <= 0) {
      return res.status(400).json({ error: 'customerId and a positive planPrice required' });
    }
    const result = await walletService.renewPlan({
      customerId,
      planPrice: numericPrice,
      tenantId: req.tenant.id,
      invoiceId
    });
    res.json(result);
  } catch (err) {
    if (err.message === 'Customer not found') return res.status(404).json({ error: 'Customer not found' });
    console.error(err);
    res.status(500).json({ error: 'Plan renewal failed' });
  }
});

app.get('/api/wallet/transactions', authenticateToken, async (req, res) => {
  try {
    const customerId = (req.user.role === 'customer') ? req.user.id : req.query.customerId;
    if (!customerId) return res.status(400).json({ error: 'customerId required' });
    const limit = parseInt(req.query.limit, 10) || 50;
    const transactions = await walletService.transactions(customerId, req.tenant.id, limit);
    res.json(transactions);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

app.post('/api/wallet/auto-renew', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const results = await walletService.autoRenewExpiring(req.tenant.id);
    res.json({ success: true, results });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Auto-renew failed: ' + err.message });
  }
});

// ===========================================================================
// SUPPORT TICKETS (Phase 3)
// ===========================================================================
app.post('/api/support/tickets', authenticateToken, async (req, res) => {
  try {
    const { subject, description, priority } = req.body;
    if (!subject || !description) {
      return res.status(400).json({ error: 'Subject and description required' });
    }
    let customerId = null;
    let resellerId = null;
    if (req.user.role === 'customer') customerId = req.user.id;
    if (req.user.role === 'reseller') resellerId = req.user.id;

    const ticket = await supportService.createTicket({
      tenantId: req.tenant.id,
      customerId,
      resellerId,
      subject,
      description,
      priority
    });
    res.status(201).json(ticket);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create ticket' });
  }
});

app.get('/api/support/tickets', authenticateToken, async (req, res) => {
  try {
    const { status, customerId, assignedTo, limit = 50, offset = 0 } = req.query;
    // Customers may only list their OWN tickets; resellers only theirs
    const effectiveCustomerId = (req.user.role === 'customer') ? req.user.id : customerId;
    const tickets = await supportService.listTickets({
      tenantId: req.tenant.id,
      status,
      customerId: effectiveCustomerId,
      resellerId: (req.user.role === 'reseller') ? req.user.id : undefined,
      assignedTo,
      limit: parseInt(limit, 10),
      offset: parseInt(offset, 10)
    });
    res.json(tickets);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch tickets' });
  }
});

app.get('/api/support/tickets/:id', authenticateToken, async (req, res) => {
  try {
    const ticket = await supportService.getTicket(req.params.id, req.tenant.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });

    if (req.user.role === 'customer') {
      if (String(ticket.customer_id) !== String(req.user.id)) {
        return res.status(404).json({ error: 'Ticket not found' });
      }
      // Customers must never see staff-only notes
      ticket.messages = (ticket.messages || []).filter(m => !m.is_internal);
    } else if (req.user.role === 'reseller' && String(ticket.reseller_id) !== String(req.user.id)) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    res.json(ticket);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch ticket' });
  }
});

app.post('/api/support/tickets/:id/messages', authenticateToken, async (req, res) => {
  try {
    const { message, isInternal } = req.body;
    if (!message) return res.status(400).json({ error: 'Message required' });

    // Ownership check: customers/resellers may only post on their own tickets
    const ticket = await supportService.getTicket(req.params.id, req.tenant.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    if (req.user.role === 'customer' && String(ticket.customer_id) !== String(req.user.id)) {
      return res.status(404).json({ error: 'Ticket not found' });
    }
    if (req.user.role === 'reseller' && String(ticket.reseller_id) !== String(req.user.id)) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    const senderType = req.user.role;
    const senderId = req.user.id;
    const senderName = req.user.username;
    // Only staff can create internal (staff-only) notes
    const staffSender = STAFF_ROLES.includes(senderType);

    const msg = await supportService.addMessage({
      ticketId: req.params.id,
      senderType,
      senderId,
      senderName,
      message,
      isInternal: staffSender && isInternal === true
    });
    res.status(201).json(msg);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to add message' });
  }
});

app.patch('/api/support/tickets/:id', authenticateToken, requireRole('admin', 'operator', 'support'), async (req, res) => {
  try {
    const { status, assignedTo, priority } = req.body;
    const ticket = await supportService.updateTicket(req.params.id, req.tenant.id, { status, assignedTo, priority });
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    res.json(ticket);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update ticket' });
  }
});

app.get('/api/support/tickets/stats', authenticateToken, requireStaff, async (req, res) => {
  try {
    const stats = await supportService.stats(req.tenant.id);
    res.json(stats);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch ticket stats' });
  }
});

// ===========================================================================
// PROMO CODES (Phase 3)
// ===========================================================================
app.post('/api/promo-codes', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const { code, description, discountType, discountValue, appliesTo, planId, maxUses, validUntil } = req.body;
    if (!code || !discountType || !discountValue) {
      return res.status(400).json({ error: 'code, discountType, discountValue required' });
    }
    const result = await pool.query(`
      INSERT INTO promo_codes (tenant_id, code, description, discount_type, discount_value, applies_to, plan_id, max_uses, valid_until, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *
    `, [req.tenant.id, code, description, discountType, discountValue, appliesTo || 'all', planId, maxUses, validUntil, req.user.id]);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    if (err.code === '23505') return res.status(409).json({ error: 'Promo code already exists' });
    res.status(500).json({ error: 'Failed to create promo code' });
  }
});

app.get('/api/promo-codes', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM promo_codes WHERE tenant_id = $1 ORDER BY created_at DESC',
      [req.tenant.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch promo codes' });
  }
});

app.post('/api/promo-codes/validate', authenticateToken, async (req, res) => {
  try {
    const { code } = req.body;
    if (!code) return res.status(400).json({ error: 'code required' });

    const result = await pool.query(`
      SELECT * FROM promo_codes
      WHERE code = $1 AND tenant_id = $2 AND is_active = true
    `, [code, req.tenant.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Promo code not found or inactive' });

    const promo = result.rows[0];
    const now = new Date();
    if (promo.valid_until && new Date(promo.valid_until) < now) {
      return res.status(409).json({ error: 'Promo code expired' });
    }
    if (promo.max_uses && promo.used_count >= promo.max_uses) {
      return res.status(409).json({ error: 'Promo code usage limit reached' });
    }

    res.json({ valid: true, promo });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Validation failed' });
  }
});

// ===========================================================================
// REFERRALS (Phase 3)
// ===========================================================================
app.post('/api/referrals', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const { referrerCustomerId, referredCustomerId, rewardType, rewardValue } = req.body;
    if (!referrerCustomerId || !referredCustomerId || !rewardValue) {
      return res.status(400).json({ error: 'referrerCustomerId, referredCustomerId, rewardValue required' });
    }
    const result = await pool.query(`
      INSERT INTO referrals (tenant_id, referrer_customer_id, referred_customer_id, reward_type, reward_value)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `, [req.tenant.id, referrerCustomerId, referredCustomerId, rewardType || 'credit', rewardValue]);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create referral' });
  }
});

app.get('/api/referrals', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT r.*, rc.username AS referrer_name, rd.username AS referred_name
      FROM referrals r
      LEFT JOIN customers rc ON r.referrer_customer_id = rc.id
      LEFT JOIN customers rd ON r.referred_customer_id = rd.id
      WHERE r.tenant_id = $1
      ORDER BY r.created_at DESC
    `, [req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch referrals' });
  }
});

// ===========================================================================
// NETWORK ALERTS (Phase 3)
// ===========================================================================
app.get('/api/network/alerts', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { acknowledged, deviceId, limit = 50 } = req.query;
    let query = `
      SELECT na.*, d.name AS device_name
      FROM network_alerts na
      LEFT JOIN mikrotik_devices d ON na.device_id = d.id
      WHERE na.tenant_id = $1
    `;
    const params = [req.tenant.id];
    let idx = 2;
    if (acknowledged !== undefined) { query += ` AND na.is_acknowledged = $${idx++}`; params.push(acknowledged === 'true'); }
    if (deviceId) { query += ` AND na.device_id = $${idx++}`; params.push(deviceId); }
    query += ` ORDER BY na.created_at DESC LIMIT $${idx++}`;
    params.push(parseInt(limit, 10));
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch alerts' });
  }
});

app.post('/api/network/alerts', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const { deviceId, alertType, severity, message } = req.body;
    if (!alertType || !message) {
      return res.status(400).json({ error: 'alertType and message required' });
    }
    const result = await pool.query(`
      INSERT INTO network_alerts (tenant_id, device_id, alert_type, severity, message)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `, [req.tenant.id, deviceId, alertType, severity || 'medium', message]);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create alert' });
  }
});

app.patch('/api/network/alerts/:id/acknowledge', authenticateToken, requireRole('admin', 'operator', 'support'), async (req, res) => {
  try {
    const result = await pool.query(`
      UPDATE network_alerts
      SET is_acknowledged = true, acknowledged_by = $1, acknowledged_at = NOW()
      WHERE id = $2 AND tenant_id = $3
      RETURNING *
    `, [req.user.id, req.params.id, req.tenant.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Alert not found' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to acknowledge alert' });
  }
});

// ===========================================================================
// BANDWIDTH SNAPSHOTS (Phase 3)
// ===========================================================================
app.post('/api/bandwidth/snapshot', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  try {
    const { deviceId, customerId, inputBytes, outputBytes, inputPackets, outputPackets, recordedAt } = req.body;
    if (!deviceId) return res.status(400).json({ error: 'deviceId required' });
    const result = await pool.query(`
      INSERT INTO bandwidth_snapshots (tenant_id, device_id, customer_id, input_bytes, output_bytes, input_packets, output_packets, recorded_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [req.tenant.id, deviceId, customerId, inputBytes || 0, outputBytes || 0, inputPackets || 0, outputPackets || 0, recordedAt || new Date()]);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save snapshot' });
  }
});

app.get('/api/bandwidth/snapshots', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { deviceId, customerId, startDate, endDate, limit = 100 } = req.query;
    let query = `
      SELECT * FROM bandwidth_snapshots
      WHERE tenant_id = $1
    `;
    const params = [req.tenant.id];
    let idx = 2;
    if (deviceId) { query += ` AND device_id = $${idx++}`; params.push(deviceId); }
    if (customerId) { query += ` AND customer_id = $${idx++}`; params.push(customerId); }
    if (startDate) { query += ` AND recorded_at >= $${idx++}`; params.push(startDate); }
    if (endDate) { query += ` AND recorded_at <= $${idx++}`; params.push(endDate); }
    query += ` ORDER BY recorded_at DESC LIMIT $${idx++}`;
    params.push(parseInt(limit, 10));
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch snapshots' });
  }
});

// ===========================================================================
// COA / DISCONNECT CUSTOMER
// ===========================================================================
app.post('/api/customers/:id/disconnect', authenticateToken, requireRole('admin', 'operator'), async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(400).json({ error: 'Invalid customer ID' });
  try {
    const sessionResult = await pool.query(`
      SELECT s.id, s.session_id, s.calling_station_id,
             d.ip_address::text AS nas_ip, d.secret AS radius_secret, d.id AS device_id,
             c.username
      FROM sessions s
      JOIN mikrotik_devices d ON s.device_id = d.id AND d.tenant_id = s.tenant_id
      JOIN customers c ON s.customer_id = c.id AND c.tenant_id = s.tenant_id
      WHERE s.customer_id = $1 AND s.tenant_id = $2 AND s.is_active = true
      ORDER BY s.start_time ASC
    `, [req.params.id, req.tenant.id]);

    if (!sessionResult.rows.length) {
      return res.status(404).json({ error: 'No active session found' });
    }

    let disconnected = 0;
    let failed = 0;
    for (const session of sessionResult.rows) {
      let success = false;
      try {
        success = await sendDisconnectRequest({
          nas_ip: session.nas_ip,
          session_id: session.session_id,
          calling_station_id: session.calling_station_id,
          username: session.username,
          radius_secret: decryptSecret(session.radius_secret)
        });
      } catch (err) {
        console.error('Disconnect request failed:', err.message);
      }

      await pool.query(`
        INSERT INTO coa_requests (customer_id, device_id, session_id, coa_type, success, error_message, tenant_id)
        VALUES ($1, $2, $3, 'Disconnect-Request', $4, $5, $6)
      `, [req.params.id, session.device_id, session.session_id, success,
        success ? null : 'NAS did not acknowledge the Disconnect-Request', req.tenant.id]);

      if (success) {
        await pool.query(`
          UPDATE sessions
          SET is_active = false, stop_time = COALESCE(stop_time, NOW()),
              terminate_cause = 'Admin-Reset', updated_at = NOW()
          WHERE id = $1 AND customer_id = $2 AND tenant_id = $3 AND is_active = true
        `, [session.id, req.params.id, req.tenant.id]);
        disconnected++;
      } else {
        failed++;
      }
    }

    res.json({
      success: failed === 0,
      sessionsAttempted: sessionResult.rows.length,
      sessionsDisconnected: disconnected,
      sessionsFailed: failed,
      message: failed ? 'Some sessions did not acknowledge disconnect; they remain marked active' : 'All active sessions disconnected'
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Disconnect failed' });
  }
});

app.post('/api/customers/:id/coa', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { rate_limit } = req.body; // e.g. "5120k/1024k"
    const customerId = req.params.id;

    const sessionResult = await pool.query(`
      SELECT s.session_id, s.calling_station_id, d.ip_address AS nas_ip, d.secret AS radius_secret, d.id AS device_id,
             c.username AS username
      FROM sessions s
      JOIN mikrotik_devices d ON s.device_id = d.id
      JOIN customers c ON s.customer_id = c.id
      WHERE s.customer_id = $1 AND c.tenant_id = $2 AND s.is_active = true
    `, [customerId, req.tenant.id]);

    if (sessionResult.rows.length === 0) {
      return res.status(404).json({ error: 'No active session found' });
    }

    const session = sessionResult.rows[0];
    session.radius_secret = decryptSecret(session.radius_secret);
    const success = await sendCoARequest(session, rate_limit);

    await pool.query(`
      INSERT INTO coa_requests (customer_id, device_id, session_id, coa_type, attribute_changed, success, tenant_id)
      VALUES ($1, $2, $3, 'CoA-Request', $4, $5, $6)
    `, [customerId, session.device_id, session.session_id, 'Mikrotik-Rate-Limit', success, req.tenant.id]);

    res.json({ success, message: success ? 'CoA sent' : 'CoA failed' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'CoA failed' });
  }
});

// ===========================================================================
// DASHBOARD STATS
// ===========================================================================
app.get('/api/stats', authenticateToken, requireStaff, async (req, res) => {
  try {
    const [
      customerCount,
      activeSessionCount,
      totalRevenue,
      unpaidInvoices
    ] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM customers WHERE tenant_id = $1', [req.tenant.id]),
      pool.query("SELECT COUNT(*) FROM sessions WHERE is_active = true AND tenant_id = $1", [req.tenant.id]),
      pool.query("SELECT COALESCE(SUM(amount), 0) FROM invoices WHERE status = 'paid' AND tenant_id = $1", [req.tenant.id]),
      pool.query("SELECT COUNT(*) FROM invoices WHERE status = 'unpaid' AND tenant_id = $1", [req.tenant.id])
    ]);

    res.json({
      totalCustomers: parseInt(customerCount.rows[0].count, 10),
      activeSessions: parseInt(activeSessionCount.rows[0].count, 10),
      totalRevenue: parseFloat(totalRevenue.rows[0].sum || 0),
      unpaidInvoices: parseInt(unpaidInvoices.rows[0].count, 10)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// ===========================================================================
// DEVICE HEALTH & SETUP SCRIPT
// ===========================================================================
/**
 * Build operator-facing liveness diagnostics for a device row.
 * Liveness is driven by RADIUS traffic: every auth/acct packet updates
 * last_seen. A router can be unreachable by ping (NAT/CGNAT) and still be
 * perfectly healthy — so ping status alone never means "broken".
 */
async function buildDeviceDiagnostics(device) {
  const RADIUS_FRESH_SECONDS = Math.max(300, ACCT_INTERIM_INTERVAL * 5);
  const now = Date.now();
  const lastSeen = device.last_seen ? new Date(device.last_seen).getTime() : null;
  const secondsSinceSeen = lastSeen ? Math.round((now - lastSeen) / 1000) : null;
  const radiusFresh = secondsSinceSeen !== null && secondsSinceSeen <= RADIUS_FRESH_SECONDS;

  const activeSessions = await pool.query(
    'SELECT COUNT(*) AS n FROM sessions WHERE device_id = $1 AND is_active = true',
    [device.id]
  );

  const issues = [];
  let recommendation = null;

  if (lastSeen === null) {
    issues.push('This router has NEVER sent RADIUS traffic to the server.');
    recommendation = device.wg_enabled
      ? 'WireGuard tunnel mode: verify the wg-billing interface is up on the router (/interface wireguard print), the server peer was added to your WireGuard server, and `/ping ' + (wireguardService.getConfig().serverTunnelIp) + '` works from the router.'
      : 'Run the generated setup script on the router, then check: the RADIUS entry points at this server (' + (process.env.SERVER_IP || 'SERVER_IP env') + '), the shared secret matches, and UDP ' + RADIUS_AUTH_PORT + '/' + RADIUS_ACCT_PORT + '/' + COA_PORT + ' is allowed between router and server.';
  } else if (!radiusFresh) {
    const mins = Math.round(secondsSinceSeen / 60);
    issues.push(`No RADIUS traffic for ${mins} minute(s) (last seen ${device.last_seen.toISOString()}).`);
    recommendation = device.wg_enabled
      ? 'Tunnel router: check WireGuard handshake on the router (/interface wireguard peers print — "latest handshake" should be < 2 min old) and that persistent-keepalive=25s is set. Then check the router is powered and its uplink is alive.'
      : 'Check the router is powered on, its internet uplink works, and nothing between router and server blocks UDP ' + RADIUS_AUTH_PORT + '/' + RADIUS_ACCT_PORT + '. If the router is behind NAT/CGNAT, onboard it with a WireGuard tunnel instead.';
  }

  if (device.status === 'offline' && radiusFresh) {
    issues.push('Health monitor marked the device offline (ping failed) but RADIUS traffic is current.');
    recommendation = 'Ping failing while RADIUS works is normal for NAT/CGNAT routers or routers blocking ICMP — trust the RADIUS signal; no action needed.';
  }

  if (device.api_enabled && device.status === 'offline' && !device.api_username) {
    issues.push('API monitoring is enabled but no API credentials are set.');
  }

  return {
    status: radiusFresh ? 'online' : (device.status || 'unknown'),
    radiusTrafficFresh: radiusFresh,
    lastSeen: device.last_seen,
    secondsSinceSeen,
    activeSessions: parseInt(activeSessions.rows[0].n, 10),
    wireguard: {
      enabled: Boolean(device.wg_enabled),
      tunnelIp: device.wg_tunnel_ip,
      onboarded: Boolean(device.wg_public_key && device.wg_tunnel_ip)
    },
    issues,
    recommendation
  };
}

app.get('/api/devices/:id/health', authenticateToken, requireStaff, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM mikrotik_devices WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenant.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Device not found' });
    const device = result.rows[0];

    res.json({
      device: sanitizeDevice(device),
      diagnostics: await buildDeviceDiagnostics(device)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch device health' });
  }
});

app.post('/api/devices/:id/ping', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const deviceResult = await pool.query('SELECT * FROM mikrotik_devices WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenant.id]);
    if (deviceResult.rows.length === 0) return res.status(404).json({ error: 'Device not found' });

    const device = deviceResult.rows[0];
    const ip = String(device.ip_address);
    const { execFile } = require('child_process');
    const isWin = process.platform === 'win32';
    const args = isWin ? ['-n', '1', '-w', '2000', ip] : ['-c', '1', '-W', '2', ip];

    const reachable = await new Promise((resolve) => {
      execFile('ping', args, { timeout: 5000, windowsHide: true }, (err) => {
        resolve(!err);
      });
    });

    await pool.query(
      'UPDATE mikrotik_devices SET status = $1, last_seen = NOW(), updated_at = NOW() WHERE id = $2',
      [reachable ? 'online' : 'offline', req.params.id]
    );

    res.json({ reachable, status: reachable ? 'online' : 'offline' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Ping failed' });
  }
});

app.get('/api/devices/:id/setup-script', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const deviceResult = await pool.query('SELECT * FROM mikrotik_devices WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenant.id]);
    if (deviceResult.rows.length === 0) return res.status(404).json({ error: 'Device not found' });

    const device = deviceResult.rows[0];
    const wgCfg = wireguardService.getConfig();
    const script = buildDeviceSetupScript(device, wgCfg);
    const mode = (device.wg_enabled && device.wg_public_key && device.wg_tunnel_ip && wgCfg.serverPublicKey && wgCfg.endpointHost)
      ? 'wireguard-tunnel' : 'direct';

    res.json({ script, mode });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to generate setup script' });
  }
});

// ===========================================================================
// NAS DETAIL (Feature 2 — behind the 'nas_detail' feature flag)
// ===========================================================================

const nasFlag = featureFlags.require('nas_detail');

async function getOwnedDevice(deviceId, tenantId) {
  const result = await pool.query(
    'SELECT * FROM mikrotik_devices WHERE id = $1 AND tenant_id = $2',
    [deviceId, tenantId]
  );
  return result.rows[0] || null;
}

function routerErrorStatus(err) {
  if (err.code === 'api_not_configured') return 409;
  if (err.code === 'bad_request') return 400;
  if (err.code === 'router_error') return 502;
  return 502; // unreachable routers surface as 502 with the message
}

async function getOwnedBackup(backupId, tenantId) {
  const result = await pool.query(
    'SELECT * FROM config_backups WHERE id = $1 AND tenant_id = $2',
    [backupId, tenantId]
  );
  return result.rows[0] || null;
}

async function saveSnapshot(device, { label, source, createdBy, tenantId }) {
  const snap = await routerosService.exportSnapshot(device, 'billing-snap');
  const result = await pool.query(`
    INSERT INTO config_backups (tenant_id, device_id, label, source, contents, size_bytes, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id, label, source, size_bytes, created_at
  `, [tenantId, device.id, label || null, source, snap.contents, snap.sizeBytes, createdBy || null]);
  return { meta: result.rows[0], contents: snap.contents };
}

async function createRevertJob({ tenantId, deviceId, backupId, reason, minutes, createdBy }) {
  const deadline = new Date(Date.now() + Math.max(1, Math.min(minutes, 120)) * 60000);
  const result = await pool.query(`
    INSERT INTO config_revert_jobs (tenant_id, device_id, backup_id, reason, deadline, created_by)
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING id, deadline, status
  `, [tenantId, deviceId, backupId, reason || null, deadline, createdBy || null]);
  return result.rows[0];
}

// --- Detail + discovery ------------------------------------------------------

app.get('/api/devices/:id/detail', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const device = await getOwnedDevice(req.params.id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });

    const [diagnostics, recentTerminals, pendingReverts] = await Promise.all([
      buildDeviceDiagnostics(device),
      pool.query(`
        SELECT id, started_by_name, started_at, ended_at, end_reason, bytes_to_router, bytes_from_router
        FROM terminal_sessions WHERE device_id = $1 ORDER BY started_at DESC LIMIT 10
      `, [device.id]),
      pool.query(`
        SELECT id, reason, deadline, status FROM config_revert_jobs
        WHERE device_id = $1 AND status = 'pending' ORDER BY deadline ASC
      `, [device.id])
    ]);

    res.json({
      device: sanitizeDevice(device),
      diagnostics,
      recentTerminalSessions: recentTerminals.rows,
      pendingRevertJobs: pendingReverts.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load device detail' });
  }
});

app.get('/api/devices/:id/discovery', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const device = await getOwnedDevice(req.params.id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    const discovery = await routerosService.discover(device);
    res.json(discovery);
  } catch (err) {
    res.status(routerErrorStatus(err)).json({ error: err.message });
  }
});

// --- Plan-only maintenance windows ------------------------------------------
const { validateMaintenancePlan } = require('./lib/router-maintenance');

app.get('/api/devices/maintenance/windows', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT w.id, w.title, w.notes, w.starts_at, w.ends_at, w.timezone, w.status,
        w.approval_status, w.approved_by, w.approved_at,
        w.created_at, w.updated_at,
        COALESCE(json_agg(json_build_object(
          'id', t.id, 'deviceId', t.device_id, 'deviceName', d.name,
          'ipAddress', d.ip_address, 'taskType', t.task_type,
          'executionStatus', t.execution_status, 'executionError', t.execution_error,
          'operationId', t.operation_id
        ) ORDER BY d.name, t.task_type) FILTER (WHERE t.id IS NOT NULL), '[]'::json) AS tasks
      FROM router_maintenance_windows w
      LEFT JOIN router_maintenance_tasks t ON t.window_id = w.id AND t.tenant_id = w.tenant_id
      LEFT JOIN mikrotik_devices d ON d.id = t.device_id AND d.tenant_id = t.tenant_id
      WHERE w.tenant_id = $1
      GROUP BY w.id
      ORDER BY w.starts_at DESC
      LIMIT 100
    `, [req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error('List maintenance windows failed:', err);
    res.status(500).json({ error: 'Failed to list maintenance windows' });
  }
});

app.post('/api/devices/maintenance/windows', authenticateToken, requireRole('admin', 'operator'), nasFlag, async (req, res) => {
  const validation = validateMaintenancePlan(req.body || {});
  if (!validation.ok) return res.status(400).json({ error: validation.error });
  const {
    title: cleanTitle, notes: cleanNotes, startsAt: start, endsAt: end,
    timezone: zone, tasks: normalizedTasks, deviceIds
  } = validation;
  let client = null;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    // Serialize plan creation while checking overlaps to prevent concurrent
    // requests from scheduling the same router into overlapping windows.
    await client.query('LOCK TABLE router_maintenance_tasks IN SHARE ROW EXCLUSIVE MODE');
    const owned = await client.query(
      'SELECT id FROM mikrotik_devices WHERE tenant_id = $1 AND id = ANY($2::uuid[])',
      [req.tenant.id, deviceIds]
    );
    if (owned.rows.length !== deviceIds.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'One or more selected routers were not found in this tenant' });
    }
    const overlap = await client.query(`
      SELECT w.id, w.title
      FROM router_maintenance_tasks t
      JOIN router_maintenance_windows w ON w.id = t.window_id AND w.tenant_id = t.tenant_id
      WHERE t.tenant_id = $1 AND t.device_id = ANY($2::uuid[])
        AND w.status = 'planned' AND w.starts_at < $4 AND w.ends_at > $3
      LIMIT 1
    `, [req.tenant.id, deviceIds, start.toISOString(), end.toISOString()]);
    if (overlap.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `A selected router already has an overlapping maintenance window: ${overlap.rows[0].title}` });
    }
    const inserted = await client.query(`
      INSERT INTO router_maintenance_windows
        (tenant_id, title, notes, starts_at, ends_at, timezone, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, title, notes, starts_at, ends_at, timezone, status, created_at
    `, [req.tenant.id, cleanTitle, cleanNotes,
      start.toISOString(), end.toISOString(), zone, req.user.id || null]);
    const window = inserted.rows[0];
    for (const task of normalizedTasks) {
      await client.query(`
        INSERT INTO router_maintenance_tasks (window_id, tenant_id, device_id, task_type)
        VALUES ($1, $2, $3, $4)
      `, [window.id, req.tenant.id, task.deviceId, task.taskType]);
    }
    await client.query('COMMIT');
    res.status(201).json({ ...window, tasks: normalizedTasks });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('Create maintenance window failed:', err);
    res.status(500).json({ error: 'Failed to create maintenance window' });
  } finally {
    if (client) client.release();
  }
});

// Approval is a separate, administrator-only decision. Approval records intent;
// it does not dispatch or enqueue router commands. The execution worker is a
// separate, explicitly gated rollout stage.
app.post('/api/devices/maintenance/windows/:id/approve', authenticateToken, requireRole('admin'), nasFlag, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const windowResult = await client.query(`
      SELECT id, starts_at, ends_at, status, approval_status, approved_by, approved_at
      FROM router_maintenance_windows
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE
    `, [req.params.id, req.tenant.id]);
    const window = windowResult.rows[0];
    if (!window || window.status !== 'planned') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Planned maintenance window not found' });
    }
    if (window.approval_status === 'approved') {
      await client.query('COMMIT');
      return res.json({ id: window.id, approval_status: 'approved', approved_by: window.approved_by,
        approved_at: window.approved_at, alreadyApproved: true,
        message: 'Already approved. No router commands have been dispatched.' });
    }
    if (new Date(window.starts_at) <= new Date() || new Date(window.ends_at) <= new Date()) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Expired maintenance windows cannot be approved' });
    }
    const taskCheck = await client.query(
      'SELECT COUNT(*)::int AS total FROM router_maintenance_tasks WHERE window_id = $1 AND tenant_id = $2',
      [window.id, req.tenant.id]
    );
    if (!taskCheck.rows[0] || taskCheck.rows[0].total < 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'A maintenance window must contain at least one router task' });
    }
    const approved = await client.query(`
      UPDATE router_maintenance_windows
      SET approval_status = 'approved', approved_by = $3, approved_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND status = 'planned' AND approval_status = 'pending'
      RETURNING id, approval_status, approved_by, approved_at
    `, [window.id, req.tenant.id, req.user.id]);
    await client.query('COMMIT');
    return res.json({ ...approved.rows[0], message: 'Approval recorded. Scheduling and router execution are not enabled yet.' });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('Approve maintenance window failed:', err);
    return res.status(500).json({ error: 'Failed to approve maintenance window' });
  } finally {
    client.release();
  }
});

app.post('/api/devices/maintenance/windows/:id/cancel', authenticateToken, requireRole('admin', 'operator'), nasFlag, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const selected = await client.query(`
      SELECT id, status FROM router_maintenance_windows
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE
    `, [req.params.id, req.tenant.id]);
    if (!selected.rows.length || selected.rows[0].status !== 'planned') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Planned maintenance window not found' });
    }
    const active = await client.query(`
      SELECT COUNT(*)::int AS total
      FROM router_maintenance_tasks
      WHERE window_id = $1 AND tenant_id = $2
        AND execution_status IN ('running', 'awaiting_verification')
    `, [req.params.id, req.tenant.id]);
    if (active.rows[0].total > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This window has a task in progress or awaiting recovery verification and can no longer be cancelled safely.' });
    }
    const result = await client.query(`
      UPDATE router_maintenance_windows
      SET status = 'cancelled', updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND status = 'planned'
      RETURNING id, status, updated_at
    `, [req.params.id, req.tenant.id]);
    await client.query('COMMIT');
    return res.json(result.rows[0]);
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('Cancel maintenance window failed:', err);
    return res.status(500).json({ error: 'Failed to cancel maintenance window' });
  } finally {
    client.release();
  }
});

// --- Read-only fleet firmware inventory -------------------------------------
app.get('/api/devices/maintenance/inventory', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const [countResult, deviceResult] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS total FROM mikrotik_devices WHERE tenant_id = $1', [req.tenant.id]),
      pool.query(`
        SELECT id, name, ip_address, model, wg_enabled, wg_tunnel_ip,
          api_enabled, api_port, api_username, api_password
        FROM mikrotik_devices
        WHERE tenant_id = $1
        ORDER BY name ASC
        LIMIT 200
      `, [req.tenant.id])
    ]);
    const devices = deviceResult.rows;
    const inventory = new Array(devices.length);
    let cursor = 0;
    const worker = async () => {
      while (true) {
        const index = cursor++;
        if (index >= devices.length) return;
        const device = devices[index];
        try {
          const firmware = await routerosService.runAction(device, 'checkUpgrade');
          inventory[index] = {
            deviceId: device.id,
            name: device.name,
            ipAddress: device.ip_address,
            model: device.model || null,
            wireguard: Boolean(device.wg_enabled),
            tunnelIp: device.wg_tunnel_ip || null,
            reachable: true,
            ...firmware
          };
        } catch (err) {
          inventory[index] = {
            deviceId: device.id,
            name: device.name,
            ipAddress: device.ip_address,
            model: device.model || null,
            wireguard: Boolean(device.wg_enabled),
            tunnelIp: device.wg_tunnel_ip || null,
            reachable: false,
            status: 'unreachable',
            installedVersion: null,
            latestVersion: null,
            channel: null,
            updateAvailable: null,
            checkedAt: new Date().toISOString(),
            error: String(err.message || 'Firmware check failed').slice(0, 300)
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, devices.length) }, () => worker()));
    res.json({
      checkedAt: new Date().toISOString(),
      total: countResult.rows[0].total,
      scanned: inventory.length,
      truncated: countResult.rows[0].total > inventory.length,
      devices: inventory
    });
  } catch (err) {
    console.error('Router maintenance inventory failed:', err);
    res.status(500).json({ error: 'Failed to build router maintenance inventory' });
  }
});

// --- Actions -----------------------------------------------------------------

app.post('/api/devices/:id/actions', authenticateToken, requireRole('admin', 'operator'), nasFlag, async (req, res) => {
  let operationId = null;
  try {
    const device = await getOwnedDevice(req.params.id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });

    const { action, params } = req.body || {};
    const actionParams = params && typeof params === 'object' ? params : {};
    const auditedActions = new Set(['reboot', 'installUpgrade', 'rename', 'portSet', 'capsmanConfigSet', 'kickClient']);
    const allowedParamKeys = {
      rename: ['name'], portSet: ['port', 'disabled'],
      capsmanConfigSet: ['id', 'ssid', 'channel', 'country', 'txPower'],
      kickClient: ['mac']
    };
    const safeParams = {};
    for (const key of (allowedParamKeys[action] || [])) {
      const value = actionParams[key];
      if (['string', 'number', 'boolean'].includes(typeof value)) safeParams[key] = String(value).slice(0, 160);
    }

    if (auditedActions.has(action)) {
      const inserted = await pool.query(`
        INSERT INTO router_operations (tenant_id, device_id, actor_id, actor_name, action, parameters)
        VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id
      `, [req.tenant.id, device.id, req.user.id || null,
        req.user.username || req.user.email || null, action, JSON.stringify(safeParams)]);
      operationId = inserted.rows[0].id;
      await pool.query(`
        INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
        VALUES ($1, $2, 'requested', '{}'::jsonb)
      `, [operationId, req.tenant.id]);
    }

    // Firmware install is irreversible on the router — snapshot first.
    if (action === 'installUpgrade' && actionParams.confirm === true) {
      try {
        await saveSnapshot(device, { label: 'pre-upgrade', source: 'pre-change', createdBy: req.user.id, tenantId: req.tenant.id });
      } catch (snapErr) {
        if (operationId) {
          await pool.query(`UPDATE router_operations SET status = 'failed', completed_at = NOW(), error_message = $1 WHERE id = $2 AND tenant_id = $3`,
            ['Pre-upgrade snapshot failed: ' + snapErr.message, operationId, req.tenant.id]);
          await pool.query(`INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details) VALUES ($1, $2, 'failed', $3::jsonb)`,
            [operationId, req.tenant.id, JSON.stringify({ reason: 'pre-upgrade snapshot failed' })]);
        }
        return res.status(409).json({ error: 'Pre-upgrade snapshot failed, upgrade refused: ' + snapErr.message, operationId });
      }
    }

    let result;
    try {
      result = await routerosService.runAction(device, action, actionParams);
      if (action === 'rename' && result.ok) {
        await pool.query('UPDATE mikrotik_devices SET name = $1, updated_at = NOW() WHERE id = $2', [result.name, device.id]);
      }
    } catch (actionErr) {
      if (operationId) {
        await pool.query(`UPDATE router_operations SET status = 'failed', completed_at = NOW(), error_message = $1 WHERE id = $2 AND tenant_id = $3`,
          [String(actionErr.message || 'Router action failed').slice(0, 1000), operationId, req.tenant.id]);
        await pool.query(`INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details) VALUES ($1, $2, 'failed', $3::jsonb)`,
          [operationId, req.tenant.id, JSON.stringify({ error: String(actionErr.message || 'Router action failed').slice(0, 500) })]);
      }
      throw actionErr;
    }

    if (operationId) {
      const dispatched = ['reboot', 'installUpgrade'].includes(action) && result.sent === true;
      const status = dispatched ? 'dispatched' : 'succeeded';
      const summary = { sent: result.sent === true, ok: result.ok === true, note: result.note || null };
      let operationTrackingWarning = null;
      let client = null;
      try {
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`
          UPDATE router_operations
          SET status = $1, dispatched_at = CASE WHEN $1 = 'dispatched' THEN NOW() ELSE dispatched_at END,
              completed_at = CASE WHEN $1 = 'succeeded' THEN NOW() ELSE completed_at END,
              result_summary = $2::jsonb
          WHERE id = $3 AND tenant_id = $4
        `, [status, JSON.stringify(summary), operationId, req.tenant.id]);
        await client.query(`
          INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
          VALUES ($1, $2, $3, $4::jsonb)
        `, [operationId, req.tenant.id, status, JSON.stringify(summary)]);
        if (dispatched) {
          await enqueueJob(client, {
            jobKey: 'router_recovery_check',
            tenantId: req.tenant.id,
            payload: { action, deviceId: device.id, operationId },
            idempotencyKey: `router-recovery:${operationId}`,
            availableAt: new Date(Date.now() + 10000),
            maxAttempts: 10
          });
        }
        await client.query('COMMIT');
      } catch (trackingErr) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        // The router command may already have run. Preserve that fact and
        // never turn it into an apparent action failure that invites a retry.
        console.error('Router operation tracking update failed:', trackingErr);
        operationTrackingWarning = 'Router action was sent, but durable recovery verification could not be scheduled. Check live system health and operation history; do not repeat the command.';
        try {
          await pool.query(`
            UPDATE router_operations
            SET status = 'dispatched', dispatched_at = COALESCE(dispatched_at, NOW()),
                result_summary = $1::jsonb,
                verification_message = $2
            WHERE id = $3 AND tenant_id = $4 AND status IN ('requested', 'dispatched')
          `, [JSON.stringify(summary), operationTrackingWarning, operationId, req.tenant.id]);
          await pool.query(`
            INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
            VALUES ($1, $2, 'verification_enqueue_failed', $3::jsonb)
          `, [operationId, req.tenant.id, JSON.stringify({ message: operationTrackingWarning })]);
        } catch (fallbackErr) {
          console.error('Router operation fallback audit failed:', fallbackErr);
        }
      } finally {
        if (client) client.release();
      }
      return res.json({ ...result, operationId, ...(operationTrackingWarning ? { operationTrackingWarning } : {}) });
    }

    res.json(result);
  } catch (err) {
    if (operationId) {
      try {
        await pool.query(`UPDATE router_operations SET status = 'failed', completed_at = NOW(), error_message = $1
          WHERE id = $2 AND tenant_id = $3 AND status = 'requested'`,
        [String(err.message || 'Router action failed').slice(0, 1000), operationId, req.tenant.id]);
      } catch (auditErr) { console.error('Failed to finalize router operation audit:', auditErr); }
    }
    res.status(routerErrorStatus(err)).json({ error: err.message, operationId });
  }
});

// --- Guided config panels (whitelisted sections) ------------------------------

app.get('/api/devices/:id/config/:section', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const device = await getOwnedDevice(req.params.id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    const records = await routerosService.listConfigSection(device, req.params.section);
    res.json({ section: req.params.section, records });
  } catch (err) {
    res.status(routerErrorStatus(err)).json({ error: err.message });
  }
});

app.post('/api/devices/:id/config/:section', authenticateToken, requireRole('admin', 'operator'), nasFlag, async (req, res) => {
  let operationId = null;
  try {
    const device = await getOwnedDevice(req.params.id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });

    const { op, id, attrs = {}, autoRevertMinutes } = req.body || {};
    const section = req.params.section;
    const sectionDef = routerosService.CONFIG_SECTIONS[section];
    if (!sectionDef) return res.status(400).json({ error: `Unknown config section '${section}'` });
    if (!['add', 'set', 'remove'].includes(op)) return res.status(400).json({ error: 'Invalid configuration operation' });
    if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return res.status(400).json({ error: 'Configuration attributes must be an object' });
    if (op === 'remove' && !sectionDef.removePath) return res.status(400).json({ error: 'remove is not allowed on this configuration section' });
    if (op === 'add' && !sectionDef.addPath) return res.status(400).json({ error: 'add is not allowed on this configuration section' });
    if (op === 'set' && !sectionDef.setPath) return res.status(400).json({ error: 'set is not allowed on this configuration section' });
    if (op === 'remove' && Object.keys(attrs).length) return res.status(400).json({ error: 'remove does not accept configuration attributes' });
    if (autoRevertMinutes !== undefined && (!Number.isFinite(Number(autoRevertMinutes)) || Number(autoRevertMinutes) < 0 || Number(autoRevertMinutes) > 120)) {
      return res.status(400).json({ error: 'autoRevertMinutes must be between 0 and 120' });
    }

    // Validate and persist only the same allowlisted scalar attributes the
    // RouterOS service will send. No credentials/private keys enter the audit.
    const allowedKeys = op === 'add' ? (sectionDef.addKeys || []) : (op === 'set' ? (sectionDef.setKeys || []) : []);
    const safeParameters = { section, op };
    for (const [key, value] of Object.entries(attrs)) {
      if (!allowedKeys.includes(key)) return res.status(400).json({ error: `Attribute '${key}' is not allowed on this section` });
      if (!['string', 'number', 'boolean'].includes(typeof value)) return res.status(400).json({ error: `Attribute '${key}' must be a scalar value` });
      if (key !== 'comment') safeParameters[`attr_${key}`] = String(value).slice(0, 500);
    }
    if (['set', 'remove'].includes(op) && (!id || !/^\*[0-9A-Fa-f]+$/.test(String(id)))) {
      return res.status(400).json({ error: 'Valid RouterOS item id is required for set/remove' });
    }
    if (['set', 'remove'].includes(op)) safeParameters.itemId = String(id).slice(0, 100);
    // Reuse the service's validation for allowlisted keys, control characters and length limits.
    routerosService.buildAttrWords(sectionDef, op === 'remove' ? 'set' : op, op === 'remove' ? {} : attrs);

    const auditClient = await pool.connect();
    try {
      await auditClient.query('BEGIN');
      const inserted = await auditClient.query(`
        INSERT INTO router_operations (tenant_id, device_id, actor_id, actor_name, action, parameters)
        VALUES ($1, $2, $3, $4, 'configMutation', $5::jsonb)
        RETURNING id
      `, [req.tenant.id, device.id, req.user.id || null,
        req.user.username || req.user.email || null, JSON.stringify(safeParameters)]);
      operationId = inserted.rows[0].id;
      await auditClient.query(`
        INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
        VALUES ($1, $2, 'requested', $3::jsonb)
      `, [operationId, req.tenant.id, JSON.stringify({ section, op })]);
      await auditClient.query('COMMIT');
    } catch (auditErr) {
      try { await auditClient.query('ROLLBACK'); } catch (_) {}
      throw auditErr;
    } finally {
      auditClient.release();
    }

    // Safe-mode style protection: risky sections get a pre-change snapshot and
    // an auto-revert deadline unless the caller explicitly opts out (0).
    const wantsRevert = autoRevertMinutes === undefined
      ? Boolean(sectionDef.risky)
      : Number(autoRevertMinutes) > 0;
    const revertMinutes = autoRevertMinutes === undefined ? 5 : Number(autoRevertMinutes);

    let preChangeBackup = null;
    let revertJob = null;
    if (wantsRevert) {
      try {
        preChangeBackup = await saveSnapshot(device, {
          label: `pre-change:${section}:${op}`,
          source: 'pre-change', createdBy: req.user.id, tenantId: req.tenant.id
        });
      } catch (snapErr) {
        await pool.query(`
          UPDATE router_operations SET status = 'failed', completed_at = NOW(), error_message = $1
          WHERE id = $2 AND tenant_id = $3 AND status = 'requested'
        `, [(`Pre-change snapshot failed; configuration change was refused: ${snapErr.message}`).slice(0, 1000), operationId, req.tenant.id]);
        await pool.query(`
          INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
          VALUES ($1, $2, 'failed', $3::jsonb)
        `, [operationId, req.tenant.id, JSON.stringify({ reason: 'pre-change snapshot failed' })]);
        return res.status(409).json({ error: 'Pre-change snapshot failed, change refused (safe mode): ' + snapErr.message, operationId });
      }
    }

    let result;
    try {
      result = await routerosService.mutateConfigSection(device, section, { op, id, attrs });
    } catch (err) {
      if (preChangeBackup) {
        await pool.query('DELETE FROM config_revert_jobs WHERE backup_id = $1 AND status = $2', [preChangeBackup.meta.id, 'pending']);
      }
      await pool.query(`
        UPDATE router_operations SET status = 'failed', completed_at = NOW(), error_message = $1
        WHERE id = $2 AND tenant_id = $3 AND status = 'requested'
      `, [String(err.message || 'Router configuration change failed').slice(0, 1000), operationId, req.tenant.id]);
      await pool.query(`
        INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
        VALUES ($1, $2, 'failed', $3::jsonb)
      `, [operationId, req.tenant.id, JSON.stringify({ error: String(err.message || 'Router configuration change failed').slice(0, 500) })]);
      throw err;
    }

    let rollbackScheduleWarning = null;
    if (preChangeBackup) {
      try {
        revertJob = await createRevertJob({
          tenantId: req.tenant.id, deviceId: device.id, backupId: preChangeBackup.meta.id,
          reason: `${section}/${op} change`, minutes: revertMinutes, createdBy: req.user.id
        });
      } catch (revertErr) {
        // The router mutation succeeded. Report it as such and surface the
        // rollback scheduling failure instead of implying the mutation failed.
        rollbackScheduleWarning = String(revertErr.message || 'Could not schedule automatic rollback').slice(0, 500);
      }
    }

    const summary = {
      ok: true, section, op,
      preChangeBackupId: preChangeBackup ? preChangeBackup.meta.id : null,
      revertJobId: revertJob ? revertJob.id : null,
      rollbackScheduleWarning
    };
    let finalizeClient = null;
    try {
      finalizeClient = await pool.connect();
      await finalizeClient.query('BEGIN');
      await finalizeClient.query(`
        UPDATE router_operations SET status = 'succeeded', completed_at = NOW(), result_summary = $1::jsonb,
          verification_message = $2
        WHERE id = $3 AND tenant_id = $4 AND status = 'requested'
      `, [JSON.stringify(summary), rollbackScheduleWarning, operationId, req.tenant.id]);
      await finalizeClient.query(`
        INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
        VALUES ($1, $2, 'succeeded', $3::jsonb)
      `, [operationId, req.tenant.id, JSON.stringify(summary)]);
      await finalizeClient.query('COMMIT');
    } catch (auditErr) {
      if (finalizeClient) { try { await finalizeClient.query('ROLLBACK'); } catch (_) {} }
      console.error('Configuration mutation succeeded but audit finalization failed:', auditErr);
      rollbackScheduleWarning = rollbackScheduleWarning || 'Configuration changed, but the final audit status could not be saved. Refresh operation history before retrying.';
      // Retry the status write independently. Never return an apparent router
      // mutation failure after the RouterOS command has already succeeded.
      try {
        await pool.query(`
          UPDATE router_operations SET status = 'succeeded', completed_at = NOW(),
            result_summary = $1::jsonb, verification_message = $2
          WHERE id = $3 AND tenant_id = $4 AND status = 'requested'
        `, [JSON.stringify({ ...summary, auditWarning: rollbackScheduleWarning }), rollbackScheduleWarning, operationId, req.tenant.id]);
        await pool.query(`
          INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
          VALUES ($1, $2, 'succeeded', $3::jsonb)
        `, [operationId, req.tenant.id, JSON.stringify({ ...summary, auditWarning: rollbackScheduleWarning })]);
      } catch (fallbackErr) {
        console.error('Configuration operation fallback audit failed:', fallbackErr);
      }
    } finally {
      if (finalizeClient) finalizeClient.release();
    }

    res.json({ ...result, revertJob, operationId, ...(rollbackScheduleWarning ? { operationWarning: rollbackScheduleWarning } : {}) });
  } catch (err) {
    if (operationId) {
      try {
        await pool.query(`
          UPDATE router_operations SET status = 'failed', completed_at = NOW(), error_message = $1
          WHERE id = $2 AND tenant_id = $3 AND status = 'requested'
        `, [String(err.message || 'Configuration operation failed').slice(0, 1000), operationId, req.tenant.id]);
      } catch (auditErr) { console.error('Failed to finalize configuration operation audit:', auditErr); }
    }
    res.status(routerErrorStatus(err)).json({ error: err.message, operationId });
  }
});
// --- Config backups, diff, restore --------------------------------------------

app.get('/api/devices/:id/backups', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const device = await getOwnedDevice(req.params.id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    const result = await pool.query(`
      SELECT id, label, source, size_bytes, created_at, created_by
      FROM config_backups WHERE device_id = $1 AND tenant_id = $2
      ORDER BY created_at DESC LIMIT 100
    `, [device.id, req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to list backups' });
  }
});

app.post('/api/devices/:id/backups', authenticateToken, requireRole('admin', 'operator'), nasFlag, async (req, res) => {
  try {
    const device = await getOwnedDevice(req.params.id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    const { label } = req.body || {};
    const { meta } = await saveSnapshot(device, { label, source: 'manual', createdBy: req.user.id, tenantId: req.tenant.id });
    res.status(201).json(meta);
  } catch (err) {
    res.status(routerErrorStatus(err)).json({ error: err.message });
  }
});

app.get('/api/config-backups/:bid', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const backup = await getOwnedBackup(req.params.bid, req.tenant.id);
    if (!backup) return res.status(404).json({ error: 'Backup not found' });
    res.json({
      id: backup.id, label: backup.label, source: backup.source,
      size_bytes: backup.size_bytes, created_at: backup.created_at,
      contents: backup.contents
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch backup' });
  }
});

app.get('/api/config-backups/:bid/diff', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const againstId = req.query.against;
    if (!againstId) return res.status(400).json({ error: 'against=<backupId> query param required' });
    const [a, b] = await Promise.all([
      getOwnedBackup(req.params.bid, req.tenant.id),
      getOwnedBackup(againstId, req.tenant.id)
    ]);
    if (!a || !b) return res.status(404).json({ error: 'One or both backups not found' });
    if (String(a.device_id) !== String(b.device_id)) {
      return res.status(400).json({ error: 'Backups belong to different devices' });
    }
    const diff = routerosService.diffConfigs(a.contents, b.contents);
    res.json({ base: a.id, against: b.id, ...diff });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Diff failed' });
  }
});

app.post('/api/config-backups/:bid/restore', authenticateToken, requireRole('admin'), nasFlag, async (req, res) => {
  try {
    const backup = await getOwnedBackup(req.params.bid, req.tenant.id);
    if (!backup) return res.status(404).json({ error: 'Backup not found' });
    const device = await getOwnedDevice(backup.device_id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });

    // Safe mode: snapshot the CURRENT config first and arm an auto-revert to
    // it, so a restore that breaks connectivity rolls itself back.
    const revertMinutes = req.body && req.body.revertMinutes !== undefined ? Number(req.body.revertMinutes) : 5;
    let preRestore = null;
    let revertJob = null;
    if (revertMinutes > 0) {
      preRestore = await saveSnapshot(device, {
        label: 'pre-restore', source: 'pre-restore', createdBy: req.user.id, tenantId: req.tenant.id
      });
    }

    const result = await routerosService.importSnapshot(device, backup.contents);

    if (preRestore) {
      revertJob = await createRevertJob({
        tenantId: req.tenant.id, deviceId: device.id, backupId: preRestore.meta.id,
        reason: `restore of backup ${backup.id}`, minutes: revertMinutes, createdBy: req.user.id
      });
    }

    res.json({
      ok: result.ok,
      importErrors: result.importErrors,
      revertJob: revertJob
        ? { ...revertJob, note: `Config rolls back automatically at ${revertJob.deadline.toISOString()} unless confirmed` }
        : null
    });
  } catch (err) {
    res.status(routerErrorStatus(err)).json({ error: err.message });
  }
});

// --- Revert jobs ----------------------------------------------------------------

app.get('/api/devices/:id/revert-jobs', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const device = await getOwnedDevice(req.params.id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    const result = await pool.query(`
      SELECT id, reason, deadline, status, created_at, executed_at, error_message
      FROM config_revert_jobs WHERE device_id = $1 AND tenant_id = $2
      ORDER BY created_at DESC LIMIT 50
    `, [device.id, req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to list revert jobs' });
  }
});

app.post('/api/revert-jobs/:jid/confirm', authenticateToken, requireRole('admin', 'operator'), nasFlag, async (req, res) => {
  try {
    const result = await pool.query(`
      UPDATE config_revert_jobs SET status = 'confirmed', executed_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND status = 'pending'
      RETURNING id, status
    `, [req.params.jid, req.tenant.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Pending revert job not found' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to confirm revert job' });
  }
});

app.post('/api/revert-jobs/:jid/revert-now', authenticateToken, requireRole('admin'), nasFlag, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT * FROM config_revert_jobs
      WHERE id = $1 AND tenant_id = $2 AND status = 'pending'
    `, [req.params.jid, req.tenant.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Pending revert job not found' });
    const outcome = await executeRevertJob(result.rows[0]);
    res.json(outcome);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Revert failed: ' + err.message });
  }
});

async function executeRevertJob(job) {
  try {
    const deviceResult = await pool.query('SELECT * FROM mikrotik_devices WHERE id = $1', [job.device_id]);
    const backupResult = await pool.query('SELECT contents FROM config_backups WHERE id = $1', [job.backup_id]);
    if (deviceResult.rows.length === 0 || backupResult.rows.length === 0) {
      throw new Error('device or backup row missing');
    }
    const result = await routerosService.importSnapshot(deviceResult.rows[0], backupResult.rows[0].contents);
    await pool.query(
      `UPDATE config_revert_jobs SET status = 'reverted', executed_at = NOW(), error_message = $1 WHERE id = $2`,
      [result.ok ? null : result.importErrors, job.id]
    );
    return { id: job.id, status: 'reverted', ok: result.ok, importErrors: result.importErrors };
  } catch (err) {
    await pool.query(
      `UPDATE config_revert_jobs SET status = 'failed', executed_at = NOW(), error_message = $1 WHERE id = $2`,
      [err.message, job.id]
    ).catch(() => {});
    return { id: job.id, status: 'failed', error: err.message };
  }
}

/** Sweeper: auto-revert risky changes whose confirmation deadline passed. */
async function runDueRevertJobs() {
  try {
    const due = await pool.query(
      `SELECT * FROM config_revert_jobs WHERE status = 'pending' AND deadline <= NOW() ORDER BY deadline ASC LIMIT 10`
    );
    for (const job of due.rows) {
      const outcome = await executeRevertJob(job);
      console.log(`↩️  Auto-revert ${outcome.status} for job ${job.id}${outcome.error ? ': ' + outcome.error : ''}`);
    }
    return due.rowCount;
  } catch (err) {
    // Table may not exist yet (pre-migration) — stay quiet but log once
    if (err.code !== '42P01') console.error('⚠️ Revert sweeper error:', err.message);
    return 0;
  }
}

// --- Terminal session audit ------------------------------------------------------

app.get('/api/devices/:id/terminal-sessions', authenticateToken, requireStaff, nasFlag, async (req, res) => {
  try {
    const device = await getOwnedDevice(req.params.id, req.tenant.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    const result = await pool.query(`
      SELECT id, started_by_name, started_at, ended_at, end_reason, bytes_to_router, bytes_from_router, recording_path
      FROM terminal_sessions WHERE device_id = $1 AND tenant_id = $2
      ORDER BY started_at DESC LIMIT 100
    `, [device.id, req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to list terminal sessions' });
  }
});

// ===========================================================================
// EXPIRY CRON (manual trigger)
// ===========================================================================
app.post('/api/expiry-cron', authenticateToken, requireRole('admin'), async (req, res) => {
  const tenantId = req.tenant && req.tenant.id;
  if (!tenantId) {
    return res.status(403).json({ error: 'A valid tenant context is required to run expiry automation' });
  }

  try {
    const { execFile } = require('child_process');
    const scriptPath = require('path').join(__dirname, 'scripts', 'expiry-cron.js');

    // The API is tenant-admin accessible, so it must never inherit the
    // CLI's trusted all-tenant mode. Pass the authenticated tenant explicitly.
    const result = await new Promise((resolve, reject) => {
      execFile('node', [scriptPath], {
        env: tenantScopedEnvironment(process.env, tenantId),
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8'
      }, (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          return reject(err);
        }
        resolve({ stdout, stderr });
      });
    });

    res.json({
      success: true,
      message: 'Expiry automation executed for this tenant',
      output: result.stdout
    });
  } catch (err) {
    console.error('Tenant expiry automation failed:', err.message, err.stderr || '');
    res.status(500).json({ error: 'Expiry automation failed. Check the server automation logs.' });
  }
});

// ===========================================================================
// EXPIRING SOON CUSTOMERS
// ===========================================================================
app.get('/api/expiring-soon', authenticateToken, requireStaff, async (req, res) => {
  try {
    const days = parseInt(req.query.days, 10) || 7;
    const result = await pool.query(`
      SELECT c.id, c.username, c.email, c.phone, c.status, c.expiry_date, c.grace_period_days,
             p.name AS plan_name
      FROM customers c
      LEFT JOIN plans p ON c.plan_id = p.id
      WHERE c.status = 'active'
        AND c.tenant_id = $2
        AND c.expiry_date IS NOT NULL
        AND c.expiry_date <= NOW() + ($1 || ' days')::interval
      ORDER BY c.expiry_date ASC
    `, [days, req.tenant.id]);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch expiring customers' });
  }
});

// ===========================================================================
// RADIUS HELPERS
// ===========================================================================

function buildRateLimitAttribute(downloadKbps, uploadKbps) {
  // MikroTik rate-limit format: "download/upload" e.g. "5120k/1024k"
  return `${downloadKbps}k/${uploadKbps}k`;
}

/**
 * Decode a RADIUS packet using the sending router's per-device secret
 * (matched on the UDP source IP, which cannot be spoofed like the
 * NAS-IP-Address attribute), falling back to the global secret.
 * The source IP matches either the device's registered address or its
 * WireGuard tunnel IP (tunneled routers appear with their tunnel source).
 * Returns { packet, secret, deviceId }; throws if no known secret decodes it.
 */
async function decodeWithDeviceSecret(msg, rinfo) {
  const candidates = [];
  let deviceId = null;
  try {
    const deviceResult = await pool.query(
      'SELECT id, secret FROM mikrotik_devices WHERE (ip_address = $1 OR wg_tunnel_ip = $1) AND is_active = true LIMIT 1',
      [rinfo.address]
    );
    if (deviceResult.rows.length > 0) {
      deviceId = deviceResult.rows[0].id;
      if (deviceResult.rows[0].secret) {
        try {
          candidates.push(decryptSecret(deviceResult.rows[0].secret));
        } catch (_) {}
      }
    }
  } catch (_) {}
  if (!candidates.includes(RADIUS_SECRET)) candidates.push(RADIUS_SECRET);

  let lastErr = null;
  for (const secret of candidates) {
    try {
      return { packet: radius.decode({ packet: msg, secret }), secret, deviceId };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Unable to decode RADIUS packet');
}

/**
 * Throttled liveness update: RADIUS traffic IS proof the router is alive
 * (even when it is unreachable by ping behind NAT/CGNAT). At most one
 * write per device per minute.
 */
const deviceSeenThrottle = new Map();
async function markDeviceSeen(deviceId) {
  if (!deviceId) return;
  const now = Date.now();
  if (now - (deviceSeenThrottle.get(deviceId) || 0) < 60000) return;
  deviceSeenThrottle.set(deviceId, now);
  try {
    await pool.query(
      "UPDATE mikrotik_devices SET status = 'online', last_seen = NOW(), updated_at = NOW() WHERE id = $1",
      [deviceId]
    );
  } catch (_) {}
}

/**
 * The instant a customer loses connectivity: expiry_date + grace_period_days.
 * Shared by RADIUS auth and the expiry cron so both sides agree.
 * Returns null when no expiry is set.
 */
function graceDeadline(customer) {
  if (!customer.expiry_date) return null;
  const graceDays = parseInt(customer.grace_period_days, 10) || 0;
  return new Date(new Date(customer.expiry_date).getTime() + graceDays * 86400000);
}

// ---------------------------------------------------------------------------
// RADIUS Authentication Server (UDP 1812)
// ---------------------------------------------------------------------------
const authServer = dgram.createSocket({ type: 'udp4', reuseAddr: true });

authServer.on('error', (err) => {
  console.error(`❌ RADIUS Auth server error: ${err.stack}`);
  authServer.close();
});

authServer.on('message', async (msg, rinfo) => {
  try {
    const { packet, secret, deviceId } = await decodeWithDeviceSecret(msg, rinfo);
    markDeviceSeen(deviceId);
    const attrs = packet.attributes || {};
    const username = attrs['User-Name'];
    const password = attrs['User-Password'];
    const callingStationId = attrs['Calling-Station-Id']; // MAC

    console.log(`[RADIUS AUTH] ${username} from ${rinfo.address}:${rinfo.port}`);

    const customerResult = await pool.query(
      "SELECT * FROM customers WHERE username = $1 AND status = 'active'",
      [username]
    );

    let responseCode = 'Access-Reject';
    let replyAttrs = [];

    if (customerResult.rows.length > 0) {
      const customer = customerResult.rows[0];

      // Expiry check INCLUDING the grace period: access is cut only at
      // expiry_date + grace_period_days (same deadline the cron enforces).
      const deadline = graceDeadline(customer);
      const withinGrace = !deadline || deadline.getTime() > Date.now();

      // Verify password (PAP)
      const passwordValid = password ? await bcrypt.compare(password, customer.password_hash) : false;

      // For MAC auth (hotspot MAC authentication), User-Password may be empty
      const macValid = callingStationId && customer.mac_address &&
        callingStationId.toLowerCase() === customer.mac_address.toLowerCase();

      if (!withinGrace) {
        console.log(`[RADIUS AUTH] ${username} rejected: past expiry + grace period`);
      } else if (passwordValid || macValid) {
        // Enforce the concurrent-session limit
        const activeSessions = await pool.query(
          'SELECT COUNT(*) AS n FROM sessions WHERE customer_id = $1 AND is_active = true',
          [customer.id]
        );
        const maxSessions = parseInt(customer.simultaneous_sessions, 10) || 1;
        if (parseInt(activeSessions.rows[0].n, 10) < maxSessions) {
          responseCode = 'Access-Accept';

          // Plan-driven MikroTik attributes (one VSA, multiple attributes)
          const mikrotikAttrs = [];
          if (customer.plan_id) {
            const planResult = await pool.query('SELECT * FROM plans WHERE id = $1', [customer.plan_id]);
            if (planResult.rows.length > 0) {
              const plan = planResult.rows[0];
              if (plan.speed_download_kbps && plan.speed_upload_kbps) {
                mikrotikAttrs.push(['Mikrotik-Rate-Limit', buildRateLimitAttribute(plan.speed_download_kbps, plan.speed_upload_kbps)]);
              }
              if (plan.data_limit_mb) {
                // Mikrotik-Total-Limit is 32-bit bytes; the overflow word count
                // goes into Mikrotik-Total-Limit-Gigawords
                const totalBytes = Number(plan.data_limit_mb) * 1048576;
                const gigawords = Math.floor(totalBytes / 4294967296);
                const limit = totalBytes - gigawords * 4294967296;
                mikrotikAttrs.push(['Mikrotik-Total-Limit', limit]);
                if (gigawords > 0) {
                  mikrotikAttrs.push(['Mikrotik-Total-Limit-Gigawords', gigawords]);
                }
              }
            }
          }
          if (mikrotikAttrs.length > 0) {
            replyAttrs.push(['Vendor-Specific', 'Mikrotik', mikrotikAttrs]);
          }

          // Defence in depth for the expiry loop: even if the cron or the
          // Disconnect-Request fails, the router itself terminates the
          // session when Session-Timeout expires.
          if (deadline) {
            const secs = Math.floor((deadline.getTime() - Date.now()) / 1000);
            if (secs >= 60) replyAttrs.push(['Session-Timeout', secs]);
          }

          // Keep session counters fresh: ask the router for periodic
          // Interim-Updates (also what makes stale-session detection work)
          replyAttrs.push(['Acct-Interim-Interval', ACCT_INTERIM_INTERVAL]);

          // NOTE: the session row is created by the Accounting-Start packet,
          // which carries the real Acct-Session-Id from the router. Creating
          // one here (with a random id) could never be matched by accounting.
        } else {
          console.log(`[RADIUS AUTH] ${username} rejected: session limit (${maxSessions}) reached`);
        }
      }
    }

    // encode_response derives the Response Authenticator from the request
    // packet — a plain encode() would produce a reply the NAS must discard.
    const response = radius.encode_response({
      code: responseCode,
      packet,
      attributes: replyAttrs,
      secret
    });

    authServer.send(response, 0, response.length, rinfo.port, rinfo.address, (err) => {
      if (err) console.error('❌ Failed to send RADIUS auth response:', err.message);
    });
  } catch (err) {
    console.error('❌ RADIUS auth handler error:', err.message);
  }
});

// ---------------------------------------------------------------------------
// RADIUS Accounting Server (UDP 1813)
// ---------------------------------------------------------------------------
const acctServer = dgram.createSocket({ type: 'udp4', reuseAddr: true });

acctServer.on('error', (err) => {
  console.error(`❌ RADIUS Acct server error: ${err.stack}`);
  acctServer.close();
});

acctServer.on('message', async (msg, rinfo) => {
  try {
    const { packet, secret, deviceId: decodedDeviceId } = await decodeWithDeviceSecret(msg, rinfo);
    markDeviceSeen(decodedDeviceId);
    const attrs = packet.attributes || {};
    const username = attrs['User-Name'];
    const acctStatusType = attrs['Acct-Status-Type'];
    const acctSessionId = attrs['Acct-Session-Id'];
    const acctInputOctets = parseInt(attrs['Acct-Input-Octets'] || 0, 10);
    const acctOutputOctets = parseInt(attrs['Acct-Output-Octets'] || 0, 10);
    const acctInputPackets = parseInt(attrs['Acct-Input-Packets'] || 0, 10);
    const acctOutputPackets = parseInt(attrs['Acct-Output-Packets'] || 0, 10);
    const acctSessionTime = parseInt(attrs['Acct-Session-Time'] || 0, 10);
    const acctTerminateCause = attrs['Acct-Terminate-Cause'];
    const nasIp = attrs['NAS-IP-Address'];
    const nasPort = attrs['NAS-Port'];
    const callingStationId = attrs['Calling-Station-Id'];
    const framedIp = attrs['Framed-IP-Address'];

    console.log(`[RADIUS ACCT] ${username} status=${acctStatusType} session=${acctSessionId}`);

    // Resolve the sending NAS to a registered device (and its tenant).
    // The UDP source address is authoritative (LAN/WAN IP or WireGuard
    // tunnel IP); NAS-IP-Address is only a hint.
    const deviceResult = await pool.query(
      `SELECT id, tenant_id FROM mikrotik_devices
       WHERE ip_address = $1 OR wg_tunnel_ip = $1 OR ip_address = $2 OR wg_tunnel_ip = $2
       LIMIT 1`,
      [rinfo.address, nasIp || rinfo.address]
    );
    const device = deviceResult.rows[0] || null;
    const deviceId = device ? device.id : decodedDeviceId;
    const tenantId = device ? device.tenant_id : null;

    // Store raw accounting record
    await pool.query(`
      INSERT INTO accounting_records
        (session_id, username, tenant_id, acct_status_type, acct_input_octets, acct_output_octets,
         acct_input_packets, acct_output_packets, acct_session_time, acct_terminate_cause,
         nas_ip_address, nas_port, calling_station_id, framed_ip_address, raw_attributes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
    `, [acctSessionId, username, tenantId, acctStatusType, acctInputOctets, acctOutputOctets,
        acctInputPackets, acctOutputPackets, acctSessionTime, acctTerminateCause,
        nasIp, nasPort, callingStationId, framedIp, JSON.stringify(attrs)]);

    // Router (re)boot / shutdown: every "active" session on this NAS is
    // gone. Without this, crashed or rebooted routers leave zombie sessions
    // that block re-auth (session limit) and confuse disconnects.
    if (acctStatusType === 'Accounting-On' || acctStatusType === 'Accounting-Off') {
      if (deviceId) {
        const closed = await pool.query(`
          UPDATE sessions
          SET is_active = false, stop_time = NOW(), terminate_cause = $1, updated_at = NOW()
          WHERE device_id = $2 AND is_active = true
        `, [acctStatusType === 'Accounting-On' ? 'NAS-Reboot' : 'NAS-Shutdown', deviceId]);
        if (closed.rowCount > 0) {
          console.log(`[RADIUS ACCT] ${acctStatusType} from ${rinfo.address}: closed ${closed.rowCount} orphaned session(s)`);
        }
      } else {
        console.log(`[RADIUS ACCT] ${acctStatusType} from unregistered NAS ${rinfo.address}`);
      }
    }

    // Sessions are keyed by the router's Acct-Session-Id (the same id the
    // disconnect/CoA endpoints and the expiry cron use).
    if (acctSessionId) {
      const customerResult = await pool.query('SELECT id FROM customers WHERE username = $1', [username]);
      const customerId = customerResult.rows.length > 0 ? customerResult.rows[0].id : null;

      if (acctStatusType === 'Start' || acctStatusType === 'Interim-Update') {
        // Upsert: an Interim-Update can arrive after a restart with no Start
        const updated = await pool.query(`
          UPDATE sessions
          SET input_octets = $1, output_octets = $2,
              input_packets = $3, output_packets = $4,
              framed_ip_address = COALESCE($5, framed_ip_address),
              is_active = true, stop_time = NULL,
              updated_at = NOW()
          WHERE session_id = $6 AND is_active = true
        `, [acctInputOctets, acctOutputOctets, acctInputPackets, acctOutputPackets, framedIp || null, acctSessionId]);

        if (updated.rowCount === 0 && acctStatusType === 'Start' && customerId) {
          await pool.query(`
            INSERT INTO sessions (customer_id, device_id, tenant_id, session_id, calling_station_id,
                                  framed_ip_address, nas_ip_address, nas_port,
                                  input_octets, output_octets, input_packets, output_packets, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, true)
          `, [customerId, deviceId, tenantId, acctSessionId, callingStationId,
              framedIp || null, nasIp, nasPort,
              acctInputOctets, acctOutputOctets, acctInputPackets, acctOutputPackets]);
        }
      } else if (acctStatusType === 'Stop') {
        const stopped = await pool.query(`
          UPDATE sessions
          SET is_active = false, stop_time = NOW(),
              input_octets = $1, output_octets = $2,
              input_packets = $3, output_packets = $4,
              terminate_cause = $5, updated_at = NOW()
          WHERE session_id = $6 AND is_active = true
        `, [acctInputOctets, acctOutputOctets, acctInputPackets, acctOutputPackets, acctTerminateCause, acctSessionId]);

        if (stopped.rowCount === 0 && customerId) {
          // Stop without a Start (e.g. server was down during Start) — record it closed
          await pool.query(`
            INSERT INTO sessions (customer_id, device_id, tenant_id, session_id, calling_station_id,
                                  framed_ip_address, nas_ip_address, nas_port,
                                  input_octets, output_octets, terminate_cause, is_active, stop_time)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, false, NOW())
          `, [customerId, deviceId, tenantId, acctSessionId, callingStationId,
              framedIp || null, nasIp, nasPort, acctInputOctets, acctOutputOctets, acctTerminateCause]);
        }
      }
    }

    // Send Accounting-Response
    const response = radius.encode_response({
      packet,
      code: 'Accounting-Response',
      secret
    });

    acctServer.send(response, 0, response.length, rinfo.port, rinfo.address, (err) => {
      if (err) console.error('❌ Failed to send RADIUS acct response:', err.message);
    });
  } catch (err) {
    console.error('❌ RADIUS acct handler error:', err.message);
  }
});

// ---------------------------------------------------------------------------
// CoA / Disconnect (UDP 3799)
// ---------------------------------------------------------------------------
// The CoA/Disconnect socket is owned by lib/radius-client.js: RouterOS only
// accepts CoA/DM packets whose SOURCE port is 3799, so requests are sent
// from — and replies received on — one shared socket bound to COA_PORT
// (see initCoaSocket / closeCoaSocket below).

/**
 * Start servers
 */
// ---------------------------------------------------------------------------
async function start() {
  try {
    // Test DB connection
    await pool.query('SELECT 1');
    console.log('✅ Database connected');

    // UDP servers
    authServer.bind(RADIUS_AUTH_PORT, () => {
      console.log(`🔐 RADIUS Auth listening on UDP ${RADIUS_AUTH_PORT}`);
    });

    acctServer.bind(RADIUS_ACCT_PORT, () => {
      console.log(`📊 RADIUS Acct listening on UDP ${RADIUS_ACCT_PORT}`);
    });

    // Binds UDP 3799 as the CoA/Disconnect source+reply socket
    await initCoaSocket();

    // HTTP server
    httpServer = app.listen(PORT, () => {
      console.log(`🚀 HTTP API listening on http://localhost:${PORT}`);
    });

    // Web terminal gateway (WebSocket upgrade on /api/terminal, SSH bridge)
    terminalGateway = attachTerminalGateway(httpServer, {
      authenticate: (token) => {
        try { return jwt.verify(token, JWT_SECRET); } catch (_) { return null; }
      },
      loadDevice: async (deviceId, claims) => {
        if (!deviceId) return null;
        const result = await pool.query('SELECT * FROM mikrotik_devices WHERE id = $1', [deviceId]);
        const device = result.rows[0];
        if (!device) return null;
        // Tenant isolation: scoped users only reach their own tenant's routers
        if (claims.tenant_id && String(device.tenant_id) !== String(claims.tenant_id)) return null;
        return device;
      },
      pool,
      logAudit: ({ deviceId, tenantId, user, sessionId, event, reason }) => {
        pool.query(`
          INSERT INTO audit_log (actor_type, actor_username, action, entity_type, entity_id, tenant_id, new_values)
          VALUES ('admin', $1, $2, 'terminal', $3, $4, $5)
        `, [user || null, event, deviceId, tenantId || null, JSON.stringify({ sessionId, reason })]).catch(() => {});
      }
    });
    console.log('⌨️  Web terminal gateway attached on ws://…/api/terminal');

    // Safe-mode revert sweeper: auto-rolls-back risky config changes whose
    // confirmation deadline passed (runs every 60s, also once at startup)
    runDueRevertJobs();
    revertSweeper = setInterval(runDueRevertJobs, 60000);
    if (revertSweeper.unref) revertSweeper.unref();
  } catch (err) {
    console.error('❌ Failed to start:', err.message);
    process.exit(1);
  }
}

let httpServer = null;
let terminalGateway = null;
let revertSweeper = null;

start();

// Graceful shutdown
async function shutdown() {
  console.log('Shutting down...');
  if (revertSweeper) clearInterval(revertSweeper);
  if (terminalGateway) {
    try { terminalGateway.closeAll('shutdown'); } catch (_) {}
  }
  authServer.close();
  acctServer.close();
  closeCoaSocket();
  if (httpServer) httpServer.close();
  try {
    await pool.end();
  } catch (_) {}
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

module.exports = { app, pool, featureFlags };
