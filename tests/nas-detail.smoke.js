// Offline tests for Feature 2 (NAS detail): config diff engine, guided-panel
// whitelist enforcement, router connection resolution (tunnel IP + credential
// decryption), and web-terminal admission caps. No DB or router required.
const path = require('path');

process.env.CREDS_ENC_KEY = 'c'.repeat(64);

const svc = require(path.join(__dirname, '..', 'lib', 'routeros-service'));
const { encryptSecret } = require(path.join(__dirname, '..', 'lib', 'crypto-service'));
const { shouldRejectSession } = require(path.join(__dirname, '..', 'lib', 'terminal-gateway'));

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

function throwsCode(fn, code) {
  try { fn(); return false; } catch (e) { return e.code === code; }
}
async function throwsCodeAsync(fn, code) {
  try { await fn(); return false; } catch (e) { return e.code === code; }
}

(async () => {
  // --- diffConfigs: LCS path ---------------------------------------------------
  const oldText = ['# jan/01/2026', '/ip address add address=10.0.0.1/24', '/ip dns set servers=1.1.1.1', '/radius add address=10.200.0.1'].join('\n');
  const newText = ['# jan/01/2026', '/ip address add address=10.0.0.1/24', '/ip dns set servers=9.9.9.9', '/radius add address=10.200.0.1', '/ip firewall filter add action=drop'].join('\n');
  const d = svc.diffConfigs(oldText, newText);
  check('diff: method lcs for small configs', d.method === 'lcs');
  check('diff: detects the changed DNS line as removed', d.removed.length === 1 && d.removed[0].text.includes('servers=1.1.1.1'));
  check('diff: detects changed + added lines', d.added.length === 2 &&
    d.added.some(l => l.text.includes('servers=9.9.9.9')) &&
    d.added.some(l => l.text.includes('firewall')));
  check('diff: identical texts produce empty diff', (() => {
    const z = svc.diffConfigs(oldText, oldText);
    return z.removed.length === 0 && z.added.length === 0;
  })());
  check('diff: line numbers are 1-based', d.removed[0].line === 3);

  // --- diffConfigs: multiset fallback for large configs -------------------------
  const bigA = Array.from({ length: 3000 }, (_, i) => `line-${i}`).join('\n');
  const bigB = Array.from({ length: 3000 }, (_, i) => (i === 1500 ? 'CHANGED' : `line-${i}`)).join('\n');
  const big = svc.diffConfigs(bigA, bigB);
  check('diff: falls back to multiset beyond LCS cap', big.method === 'multiset');
  check('diff: multiset finds the changed line both ways',
    big.removed.length === 1 && big.removed[0].text === 'line-1500' &&
    big.added.length === 1 && big.added[0].text === 'CHANGED');

  // --- Connection resolution -----------------------------------------------------
  const plainDevice = {
    ip_address: '203.0.113.9', wg_enabled: false, wg_tunnel_ip: null,
    api_enabled: true, api_username: 'billing-api',
    api_password: encryptSecret('pw-123'), api_port: null
  };
  const t = svc.routerTarget(plainDevice);
  check('routerTarget: direct device uses ip_address', t.host === '203.0.113.9');
  check('routerTarget: default api port 8728', t.port === 8728);
  check('routerTarget: decrypts stored password', t.password === 'pw-123');

  const wgDevice = { ...plainDevice, wg_enabled: true, wg_tunnel_ip: '10.200.0.7' };
  check('routerTarget: adopted device prefers tunnel IP', svc.routerTarget(wgDevice).host === '10.200.0.7');

  check('routerTarget: missing creds -> api_not_configured',
    throwsCode(() => svc.routerTarget({ ...plainDevice, api_enabled: false }), 'api_not_configured'));
  check('routerTarget: undecryptable password -> api_not_configured',
    throwsCode(() => svc.routerTarget({ ...plainDevice, api_password: 'enc:v1:broken:bits:here' }), 'api_not_configured'));

  // --- Guided-panel whitelist enforcement ------------------------------------------
  check('unknown section rejected offline',
    await throwsCodeAsync(() => svc.listConfigSection(plainDevice, 'secrets'), 'bad_request'));
  check('unknown section rejected for mutations too',
    await throwsCodeAsync(() => svc.mutateConfigSection(plainDevice, 'secrets', { op: 'add', attrs: {} }), 'bad_request'));

  // sanitizeValue: control chars and oversize rejected
  check('sanitizeValue rejects control characters', throwsCode(() => svc.sanitizeValue('bad\x00value'), 'bad_request'));
  check('sanitizeValue rejects newline injection', throwsCode(() => svc.sanitizeValue('x\n/user add'), 'bad_request'));
  check('sanitizeValue rejects oversize values', throwsCode(() => svc.sanitizeValue('a'.repeat(9000)), 'bad_request'));
  check('sanitizeValue accepts normal values', svc.sanitizeValue('10.0.0.0/24') === '10.0.0.0/24');

  // buildAttrWords: only whitelisted keys, RouterOS word format
  const words = svc.buildAttrWords(svc.CONFIG_SECTIONS.addresses, 'add', { address: '10.5.0.1/24', interface: 'bridge-lan', comment: 'mgmt' });
  check('buildAttrWords produces =key=value words',
    words.includes('=address=10.5.0.1/24') && words.includes('=interface=bridge-lan') && words.includes('=comment=mgmt'));
  check('buildAttrWords rejects non-whitelisted attribute',
    throwsCode(() => svc.buildAttrWords(svc.CONFIG_SECTIONS.addresses, 'add', { 'evil-cmd': 'x' }), 'bad_request'));
  check('buildAttrWords rejects add on read-mostly section',
    throwsCode(() => svc.buildAttrWords(svc.CONFIG_SECTIONS.interfaces, 'add', { comment: 'x' }), 'bad_request'));

  // wireguard section must never leak private keys to the UI
  check('wireguard section strips private-key', svc.CONFIG_SECTIONS.wireguard.sensitiveStrip.includes('private-key'));
  check('wireguard section has no add/remove paths',
    !svc.CONFIG_SECTIONS.wireguard.addPath && !svc.CONFIG_SECTIONS.wireguard.removePath);

  // Hotspot captive-portal management is intentionally set-only and guarded.
  check('hotspot server config reads RouterOS hotspot servers',
    svc.CONFIG_SECTIONS.hotspotServers.list[0] === '/ip/hotspot/print');
  check('hotspot server config allows only selected profile/interface/session attributes',
    svc.CONFIG_SECTIONS.hotspotServers.setKeys.includes('profile') &&
    svc.CONFIG_SECTIONS.hotspotServers.setKeys.includes('interface') &&
    svc.CONFIG_SECTIONS.hotspotServers.setKeys.includes('disabled'));
  check('hotspot server config cannot add or delete router services',
    !svc.CONFIG_SECTIONS.hotspotServers.addPath && !svc.CONFIG_SECTIONS.hotspotServers.removePath);
  check('hotspot profile exposes portal DNS, login and RADIUS controls',
    svc.CONFIG_SECTIONS.hotspotProfiles.setKeys.includes('dns-name') &&
    svc.CONFIG_SECTIONS.hotspotProfiles.setKeys.includes('login-by') &&
    svc.CONFIG_SECTIONS.hotspotProfiles.setKeys.includes('use-radius') &&
    svc.CONFIG_SECTIONS.hotspotProfiles.setKeys.includes('radius-accounting'));
  check('hotspot profile cannot upload or delete portal files',
    !svc.CONFIG_SECTIONS.hotspotProfiles.addPath && !svc.CONFIG_SECTIONS.hotspotProfiles.removePath);
  check('hotspot server/profile mutations require safe-mode auto-revert',
    svc.CONFIG_SECTIONS.hotspotServers.risky === true &&
    svc.CONFIG_SECTIONS.hotspotProfiles.risky === true);

  // risky sections drive the safe-mode revert default
  check('addresses/firewall/wgPeers are risky (auto-revert)',
    svc.CONFIG_SECTIONS.addresses.risky === true &&
    svc.CONFIG_SECTIONS.firewall.risky === true &&
    svc.CONFIG_SECTIONS.wireguardPeers.risky === true);
  check('queues/dhcp are not auto-revert',
    !svc.CONFIG_SECTIONS.queues.risky && !svc.CONFIG_SECTIONS.dhcp.risky);

  // --- Action whitelist ----------------------------------------------------------------
  check('action whitelist is exactly the documented set',
    [...svc.ACTION_WHITELIST].sort().join(',') ===
    ['capsmanConfigSet', 'checkUpgrade', 'installUpgrade', 'kickClient', 'poeStatus', 'reboot', 'rename', 'portSet', 'systemHealth'].sort().join(','));
  check('unknown action rejected before any connection',
    await throwsCodeAsync(() => svc.runAction(plainDevice, 'rmrf', {}), 'bad_request'));

  // --- Terminal admission caps ----------------------------------------------------------
  const limits = { maxPerDevice: 2, maxGlobal: 3 };
  check('terminal: under caps -> allowed', shouldRejectSession({ deviceCount: 1, globalCount: 2 }, limits) === null);
  check('terminal: device cap enforced', shouldRejectSession({ deviceCount: 2, globalCount: 2 }, limits) === 'device-cap');
  check('terminal: global cap enforced', shouldRejectSession({ deviceCount: 0, globalCount: 3 }, limits) === 'global-cap');
  check('terminal: global cap wins over device headroom',
    shouldRejectSession({ deviceCount: 1, globalCount: 3 }, limits) === 'global-cap');

  console.log(failures === 0 ? '\nALL NAS-DETAIL CHECKS PASSED' : `\n${failures} NAS-DETAIL CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('nas-detail test crashed:', err);
  process.exit(1);
});
