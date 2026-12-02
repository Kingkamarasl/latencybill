// Offline tests for Feature 1 (router adoption): enrollment service token
// lifecycle, adopt-script generator correctness/safety ordering, and the
// public-endpoint rate limiter. Stub pool — no database required.
const path = require('path');
const crypto = require('crypto');

process.env.ENROLL_MAX_ATTEMPTS = '2'; // small limit for brute-force tests

const {
  EnrollmentService, generateToken, hashToken,
  generateRouterSecret, generateApiPassword, createRateLimiter
} = require(path.join(__dirname, '..', 'lib', 'enrollment-service'));
const {
  generateBootstrap, generateAdoptScript, generateUnadoptScript
} = require(path.join(__dirname, '..', 'lib', 'adopt-script-generator'));

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

// ---------------------------------------------------------------------------
// Stub pool simulating the router_enrollments queries used by the service
// ---------------------------------------------------------------------------
function makeStubPool() {
  const rows = [];
  const pool = {
    rows,
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ');

      if (s.includes('INSERT INTO router_enrollments')) {
        const row = {
          id: `enr-${rows.length + 1}`,
          tenant_id: params[0], token_hash: params[1], name: params[2],
          location: params[3], service_type: params[4], wan_interface: params[5],
          lan_interfaces: params[6], routeros_version: 'v7', status: 'pending',
          attempts: 0, expires_at: params[7], used_at: null, completed_at: null,
          created_by: params[8], device_id: null, created_at: new Date()
        };
        rows.push(row);
        return { rows: [{ ...row }], rowCount: 1 };
      }

      if (s.includes('SET attempts = attempts + 1')) {
        const hash = params[0];
        const row = rows.find(r => r.token_hash === hash);
        if (!row) return { rows: [], rowCount: 0 };
        const usable = ['pending', 'contacted'].includes(row.status) && new Date(row.expires_at) > new Date();
        if (!usable) return { rows: [], rowCount: 0 };
        row.attempts += 1;
        return { rows: [{ ...row }], rowCount: 1 };
      }

      if (s.includes('SELECT status, expires_at, attempts')) {
        const row = rows.find(r => r.token_hash === params[0]);
        return { rows: row ? [{ status: row.status, expires_at: row.expires_at, attempts: row.attempts }] : [], rowCount: row ? 1 : 0 };
      }

      if (s.includes("SET status = 'revoked' WHERE id = $1 AND tenant_id = $2")) {
        const row = rows.find(r => r.id === params[0] && r.tenant_id === params[1] && ['pending', 'contacted'].includes(r.status));
        if (!row) return { rows: [], rowCount: 0 };
        row.status = 'revoked';
        return { rows: [{ ...row }], rowCount: 1 };
      }

      if (s.includes("SET status = 'revoked' WHERE id = $1")) {
        const row = rows.find(r => r.id === params[0]);
        if (row) row.status = 'revoked';
        return { rows: [], rowCount: row ? 1 : 0 };
      }

      if (s.includes('SET status = CASE')) { // markContacted
        const row = rows.find(r => r.id === params[0]);
        if (row) {
          if (row.status === 'pending') row.status = 'contacted';
          row.used_at = row.used_at || new Date();
          if (params[1]) row.device_id = params[1];
        }
        return { rows: [], rowCount: row ? 1 : 0 };
      }

      if (s.includes("SET status = 'completed'")) {
        const row = rows.find(r => r.id === params[0] && ['pending', 'contacted'].includes(r.status));
        if (!row) return { rows: [], rowCount: 0 };
        row.status = 'completed';
        row.completed_at = new Date();
        return { rows: [{ ...row }], rowCount: 1 };
      }

      if (s.includes('SET token_hash = $3')) { // regenerateToken
        const row = rows.find(r => r.id === params[0] && r.tenant_id === params[1] &&
          ['pending', 'contacted', 'expired'].includes(r.status));
        if (!row) return { rows: [], rowCount: 0 };
        row.token_hash = params[2];
        row.attempts = 0;
        row.expires_at = params[3];
        row.status = 'pending';
        row.used_at = null;
        return { rows: [{ ...row }], rowCount: 1 };
      }

      if (s.includes("SET status = 'expired'")) { // expireStale
        let n = 0;
        for (const row of rows) {
          if (['pending', 'contacted'].includes(row.status) && new Date(row.expires_at) <= new Date()) {
            row.status = 'expired'; n++;
          }
        }
        return { rows: [], rowCount: n };
      }

      if (s.includes('FROM router_enrollments e')) { // get / list
        if (s.includes('WHERE e.id = $1 AND e.tenant_id = $2')) {
          const row = rows.find(r => r.id === params[0] && r.tenant_id === params[1]);
          return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
        }
        return { rows: rows.filter(r => r.tenant_id === params[0]).map(r => ({ ...r })), rowCount: rows.length };
      }

      return { rows: [], rowCount: 0 };
    }
  };
  return pool;
}

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

(async () => {
  // --- Token lifecycle -------------------------------------------------------
  const pool = makeStubPool();
  const svc = new EnrollmentService(pool);

  const { enrollment, token } = await svc.create({
    tenantId: 'tenant-A', createdBy: 'admin-1', name: 'Site-1 Router',
    location: 'Rack 3', serviceType: 'both', wanInterface: 'ether1',
    lanInterfaces: ['bridge-lan'], routerosVersion: 'v7', ttlMinutes: 45
  });
  check('create returns a token and enrollment', Boolean(token && enrollment.id));
  check('token is URL-safe base64url, 32 chars', /^[A-Za-z0-9_-]{32}$/.test(token));
  check('only the sha256 hash is stored (no plaintext)', pool.rows[0].token_hash === sha(token) && !JSON.stringify(pool.rows[0]).includes(token));
  check('TTL applied (~45 min)', Math.abs((new Date(enrollment.expires_at) - Date.now()) / 60000 - 45) < 1.5);

  const consumed = await svc.consumeToken(token);
  check('consumeToken succeeds on fresh token', consumed.id === enrollment.id && consumed.attempts === 1);

  let notFound = null;
  try { await svc.consumeToken(generateToken()); } catch (e) { notFound = e.code; }
  check('unknown token -> not_found', notFound === 'not_found');

  // Brute-force brake: max 2 attempts (env), 3rd revokes
  await svc.consumeToken(token); // attempt 2
  let third = null;
  try { await svc.consumeToken(token); } catch (e) { third = e.code; }
  check('attempt limit exceeded -> too_many_attempts + revoked', third === 'too_many_attempts');
  let afterRevoke = null;
  try { await svc.consumeToken(token); } catch (e) { afterRevoke = e.code; }
  check('revoked token stays dead', afterRevoke === 'revoked');

  // Expiry
  const exp = await svc.create({ tenantId: 'tenant-A', name: 'Exp Router', serviceType: 'hotspot', ttlMinutes: 5 });
  pool.rows.find(r => r.id === exp.enrollment.id).expires_at = new Date(Date.now() - 1000);
  let expCode = null;
  try { await svc.consumeToken(exp.token); } catch (e) { expCode = e.code; }
  check('expired token -> expired', expCode === 'expired');

  // Completion is terminal
  const comp = await svc.create({ tenantId: 'tenant-A', name: 'Comp Router', serviceType: 'pppoe', ttlMinutes: 30 });
  await svc.markContacted(comp.enrollment.id, 'device-9');
  const done = await svc.markCompleted(comp.enrollment.id);
  check('markCompleted from contacted works', done && done.status === 'completed');
  check('markCompleted is not repeatable', (await svc.markCompleted(comp.enrollment.id)) === null);
  let compCode = null;
  try { await svc.consumeToken(comp.token); } catch (e) { compCode = e.code; }
  check('completed token is dead', compCode === 'completed');

  // Regeneration rotates the token
  const regen = await svc.create({ tenantId: 'tenant-A', name: 'Regen Router', serviceType: 'hotspot', ttlMinutes: 30 });
  const rotated = await svc.regenerateToken(regen.enrollment.id, 'tenant-A', 30);
  check('regenerate returns a NEW token', rotated && rotated.token !== regen.token);
  let oldCode = null;
  try { await svc.consumeToken(regen.token); } catch (e) { oldCode = e.code; }
  check('old token dead after regeneration', oldCode === 'not_found');
  const withNew = await svc.consumeToken(rotated.token);
  check('new token works after regeneration', withNew.id === regen.enrollment.id);
  check('completed enrollment cannot be regenerated',
    (await svc.regenerateToken(comp.enrollment.id, 'tenant-A', 30)) === null);

  // Tenant isolation
  check('get() with wrong tenant -> null', (await svc.get(comp.enrollment.id, 'tenant-B')) === null);
  check('revoke() with wrong tenant -> null', (await svc.revoke(comp.enrollment.id, 'tenant-B')) === null);
  const listed = await svc.list('tenant-B');
  check('list() only returns own tenant rows', listed.length === 0);

  // Validation
  let badName = null, badV6 = null;
  try { await svc.create({ tenantId: 't', serviceType: 'hotspot' }); } catch (e) { badName = e.code; }
  try { await svc.create({ tenantId: 't', name: 'x', serviceType: 'hotspot', routerosVersion: 'v6' }); } catch (e) { badV6 = e.code; }
  check('create rejects missing name', badName === 'bad_request');
  check('create rejects v6 (deferred)', badV6 === 'bad_request');

  // Secrets
  check('router secret is 24-char url-safe', /^[A-Za-z0-9_-]{24}$/.test(generateRouterSecret()));
  check('secrets are unique', generateRouterSecret() !== generateRouterSecret() && generateApiPassword() !== generateApiPassword());

  // --- Script generator: bootstrap -------------------------------------------
  const boot = generateBootstrap({ token: 'TOK3Nvalue', serverBaseUrl: 'https://billing.example.com/', wgPort: 13231, rollbackMinutes: 15 });
  check('bootstrap: no invalid "/#" comments', !boot.split('\n').some(l => l.trimStart().startsWith('/#')));
  check('bootstrap: creates wg-billing interface', boot.includes('/interface wireguard add name=wg-billing port=13231 comment=billing-managed'));
  check('bootstrap: idempotent interface add (find-guarded)', boot.includes(':if ([:len [/interface wireguard find name=wg-billing]] = 0)'));
  check('bootstrap: backup + export before changes', boot.includes('/system backup save name=preadopt') && boot.includes('/export file=preadopt'));
  check('bootstrap: rollback scheduler armed with 15m window', boot.includes('billing-rollback') && boot.includes('+ 15m') && boot.includes('/system backup load name=preadopt'));
  check('bootstrap: POSTs JSON with token+pubkey over HTTPS with cert check', boot.includes('http-method=post check-certificate=yes') && boot.includes('\\"token\\":\\"$token\\"') && boot.includes('\\"pubkey\\":\\"$pubkey\\"'));
  check('bootstrap: trailing slash stripped from server URL', boot.includes('"https://billing.example.com"'));
  check('bootstrap: downloads and imports adopt.rsc', boot.includes('dst-name=adopt.rsc') && boot.includes('/import adopt.rsc'));

  // --- Script generator: adopt.rsc --------------------------------------------
  const wgCfg = {
    serverPublicKey: 'SRVPUBKEY123', endpointHost: 'billing.example.com',
    listenPort: 51820, serverTunnelIp: '10.200.0.1', tunnelSubnet: '10.200.0.0/24'
  };
  const enrollmentRow = {
    name: 'Site-1', service_type: 'both', routeros_version: 'v7', wan_interface: 'ether1'
  };
  const deviceRow = { wg_tunnel_ip: '10.200.0.5', wg_port: 24680, name: 'Site-1' };
  const adopt = generateAdoptScript({
    enrollment: enrollmentRow, device: deviceRow, serverBaseUrl: 'https://billing.example.com',
    wg: wgCfg, token: 'TOK', radiusSecret: 'rsec-123', apiPassword: 'apipw-456'
  });

  check('adopt: WG peer with server key, endpoint, keepalive',
    adopt.includes('public-key="SRVPUBKEY123"') &&
    adopt.includes('endpoint-address=billing.example.com') &&
    adopt.includes('endpoint-port=51820 persistent-keepalive=25s comment=billing-managed'));
  check('adopt: tunnel address from device assignment', adopt.includes('/ip address add address=10.200.0.5/24 interface=wg-billing comment=billing-managed'));
  check('adopt: TUNNEL GATE errors out before hardening', adopt.includes(':error "Billing tunnel did not come up'));
  check('adopt: gate precedes RADIUS config', adopt.indexOf(':error "Billing tunnel') < adopt.indexOf('/radius add'));
  check('adopt: gate precedes service hardening', adopt.indexOf(':error "Billing tunnel') < adopt.indexOf('/ip service set winbox'));
  check('adopt: RADIUS with per-router secret + both services', adopt.includes('/radius add address=$srvTunnel secret="rsec-123" service=hotspot,ppp'));
  check('adopt: CoA incoming enabled', adopt.includes('/radius incoming set accept=yes port=3799'));
  check('adopt: hotspot profile uses RADIUS (service_type=both)', adopt.includes('/ip hotspot profile set [find name=default] use-radius=yes radius-accounting=yes'));
  check('adopt: ppp aaa uses RADIUS (service_type=both)', adopt.includes('/ppp aaa set use-radius=yes radius-accounting=yes'));
  check('adopt: restricted billing-api user with generated password', adopt.includes('/user add name=billing-api group=billing-ops password="apipw-456" comment=billing-managed'));
  check('adopt: api service bound to tunnel subnet only', adopt.includes('/ip service set api address="10.200.0.0/24"'));
  check('adopt: telnet+ftp disabled', adopt.includes('/ip service set telnet disabled=yes') && adopt.includes('/ip service set ftp disabled=yes'));
  check('adopt: WAN input drop uses recorded WAN interface', adopt.includes('in-interface=ether1 connection-state=new action=drop comment=billing-managed'));
  check('adopt: rollback disarmed BEFORE completion call', adopt.indexOf('/system scheduler remove [find name=billing-rollback]') < adopt.indexOf('/api/enroll/complete'));
  check('adopt: completion call failure is non-fatal (on-error)', adopt.includes('on-error={') && adopt.includes('WARNING: completion report failed'));
  check('adopt: nightly backup scheduled', adopt.includes('billing-nightly-backup') && adopt.includes('interval=1d'));
  check('adopt: idempotent radius (remove-then-add)', adopt.indexOf('/radius remove [find comment=billing-managed]') < adopt.indexOf('/radius add'));
  check('adopt: no invalid "/#" comments', !adopt.split('\n').some(l => l.trimStart().startsWith('/#')));

  // hotspot-only and pppoe-only variants
  const hsOnly = generateAdoptScript({
    enrollment: { ...enrollmentRow, service_type: 'hotspot' }, device: deviceRow,
    serverBaseUrl: 'https://x.example.com', wg: wgCfg, token: 'T', radiusSecret: 's', apiPassword: 'p'
  });
  check('hotspot-only: service=hotspot only', hsOnly.includes('service=hotspot \\'));
  check('hotspot-only: excludes /ppp aaa', !hsOnly.includes('/ppp aaa set'));
  const pppOnly = generateAdoptScript({
    enrollment: { ...enrollmentRow, service_type: 'pppoe' }, device: deviceRow,
    serverBaseUrl: 'https://x.example.com', wg: wgCfg, token: 'T', radiusSecret: 's', apiPassword: 'p'
  });
  check('pppoe-only: excludes hotspot profile', !pppOnly.includes('/ip hotspot profile'));
  check('pppoe-only: includes ppp aaa', pppOnly.includes('/ppp aaa set use-radius=yes'));

  // repair mode
  const repair = generateAdoptScript({
    enrollment: null, device: { ...deviceRow, service_type: 'hotspot', routeros_version: 'v7', wan_interface: 'ether1' },
    serverBaseUrl: 'https://x.example.com', wg: wgCfg, token: '', radiusSecret: 's', apiPassword: 'p', mode: 'repair'
  });
  check('repair: no completion call', !repair.includes('/api/enroll/complete'));
  check('repair: keeps tunnel gate', repair.includes(':error "Billing tunnel did not come up'));
  check('repair: labeled as repair', repair.includes('REPAIR'));

  // v6 + missing WG config rejection
  let v6Threw = null, wgThrew = null;
  try {
    generateAdoptScript({ enrollment: { ...enrollmentRow, routeros_version: 'v6' }, device: deviceRow, serverBaseUrl: 'https://x', wg: wgCfg, token: 'T', radiusSecret: 's', apiPassword: 'p' });
  } catch (e) { v6Threw = e.code; }
  try {
    generateAdoptScript({ enrollment: enrollmentRow, device: deviceRow, serverBaseUrl: 'https://x', wg: { serverPublicKey: null, endpointHost: null }, token: 'T', radiusSecret: 's', apiPassword: 'p' });
  } catch (e) { wgThrew = e.code; }
  check('v6 -> unsupported_version', v6Threw === 'unsupported_version');
  check('missing WG server config -> wg_not_configured', wgThrew === 'wg_not_configured');

  // --- Script generator: unadopt ------------------------------------------------
  const unadopt = generateUnadoptScript({ device: { routeros_version: 'v7' } });
  check('unadopt: removes api user + group', unadopt.includes('/user remove [find name=billing-api]') && unadopt.includes('/user group remove [find name=billing-ops]'));
  check('unadopt: removes radius + disables incoming', unadopt.includes('/radius remove [find comment=billing-managed]') && unadopt.includes('/radius incoming set accept=no'));
  check('unadopt: removes wg interface last', unadopt.includes('/interface wireguard remove [find name=wg-billing comment=billing-managed]'));
  check('unadopt: reopens service ports', unadopt.includes('/ip service set winbox address=""'));

  // --- Rate limiter ----------------------------------------------------------------
  const rl = createRateLimiter({ windowMs: 60, max: 2, message: 'slow down' });
  const mkRes = () => {
    const r = { code: null, body: null };
    r.status = (c) => { r.code = c; return r; };
    r.json = (b) => { r.body = b; return r; };
    return r;
  };
  let nextCalls = 0;
  const next = () => { nextCalls++; };
  rl({ ip: '1.2.3.4' }, mkRes(), next);
  rl({ ip: '1.2.3.4' }, mkRes(), next);
  const blocked = mkRes();
  rl({ ip: '1.2.3.4' }, blocked, next);
  check('rate limiter: first two pass, third 429s', nextCalls === 2 && blocked.code === 429 && blocked.body.error === 'slow down');
  const other = mkRes();
  rl({ ip: '5.6.7.8' }, other, next);
  check('rate limiter: keyed per IP', nextCalls === 3);
  await new Promise(r => setTimeout(r, 80));
  rl({ ip: '1.2.3.4' }, mkRes(), next);
  check('rate limiter: window resets', nextCalls === 4);

  console.log(failures === 0 ? '\nALL ADOPTION CHECKS PASSED' : `\n${failures} ADOPTION CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('adoption test crashed:', err);
  process.exit(1);
});
