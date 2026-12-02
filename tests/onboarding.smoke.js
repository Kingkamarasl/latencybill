// Offline tests for router onboarding: WireGuard keypair/IP allocation and
// the RouterOS setup-script generator. No DB or network required.
const path = require('path');
const crypto = require('crypto');

process.env.WG_SERVER_PUBLIC_KEY = 'server-pub-key-placeholder';
process.env.WG_ENDPOINT_HOST = 'billing.example.com';
process.env.WG_LISTEN_PORT = '51820';
process.env.WG_SERVER_TUNNEL_IP = '10.200.0.1';
process.env.WG_TUNNEL_SUBNET = '10.200.0.0/24';

const wg = require(path.join(__dirname, '..', 'lib', 'wireguard-service'));
const { generateSetupScript } = require(path.join(__dirname, '..', 'lib', 'setup-script-generator'));

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

const b64len = (s) => Buffer.from(s, 'base64').length;

// --- 1. Keypair generation --------------------------------------------------
const kp = wg.generateKeypair();
check('private key is 32-byte base64', b64len(kp.privateKey) === 32);
check('public key is 32-byte base64', b64len(kp.publicKey) === 32);
check('two keypairs differ', wg.generateKeypair().publicKey !== kp.publicKey);

// The keypairs must be cryptographically consistent X25519 pairs:
// ECDH(privA, pubB) === ECDH(privB, pubA)
const toPriv = (k) => crypto.createPrivateKey({
  key: {
    kty: 'OKP', crv: 'X25519',
    d: Buffer.from(k.privateKey, 'base64').toString('base64url'),
    x: Buffer.from(k.publicKey, 'base64').toString('base64url')
  },
  format: 'jwk'
});
const toPub = (b64) => crypto.createPublicKey({
  key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(b64, 'base64').toString('base64url') },
  format: 'jwk'
});
const kpA = wg.generateKeypair();
const kpB = wg.generateKeypair();
const s1 = crypto.diffieHellman({ privateKey: toPriv(kpA), publicKey: toPub(kpB.publicKey) });
const s2 = crypto.diffieHellman({ privateKey: toPriv(kpB), publicKey: toPub(kpA.publicKey) });
check('X25519 ECDH consistency (privA·pubB === privB·pubA)', s1.equals(s2));

// --- 2. Tunnel IP allocation --------------------------------------------------
function stubPool(takenIps) {
  return {
    async query() {
      return { rows: takenIps.map(ip => ({ ip })) };
    }
  };
}

(async () => {
  let ip = await wg.allocateTunnelIp(stubPool([]));
  check('first allocated IP skips server .1 -> .2', ip === '10.200.0.2');

  ip = await wg.allocateTunnelIp(stubPool(['10.200.0.2', '10.200.0.3']));
  check('skips taken IPs -> .4', ip === '10.200.0.4');

  ip = await wg.allocateTunnelIp(stubPool(['10.200.0.2']), '10.200.1.0/30');
  check('/30 subnet: only .1 and .2 usable, server keeps .1 -> .2', ip === '10.200.1.2');

  let threw = false;
  try {
    await wg.allocateTunnelIp(stubPool(['10.200.1.1', '10.200.1.2']), '10.200.1.0/30');
  } catch (_) { threw = true; }
  check('exhausted /30 throws', threw);

  // --- 3. Setup script: DIRECT mode -------------------------------------------
  const device = {
    name: 'HQ "Router"', ip_address: '203.0.113.5', secret: 'dev-secret-123',
    wg_enabled: false, wg_public_key: null, wg_private_key: null, wg_tunnel_ip: null, wg_port: null
  };
  const direct = generateSetupScript({ device, serverIp: '198.51.100.10', radiusSecret: 'dev-secret-123' });
  check('direct: no invalid "/#" pseudo-comments', !direct.split('\n').some(l => l.trimStart().startsWith('/#')));
  check('direct: radius remove-then-add (idempotent)',
    direct.includes('/radius remove [find address=198.51.100.10]') &&
    direct.includes('/radius add address=198.51.100.10 secret="dev-secret-123" service=hotspot,ppp'));
  check('direct: CoA incoming enabled on 3799', direct.includes('/radius incoming set accept=yes port=3799'));
  check('direct: hotspot profile by name (v7 syntax)',
    direct.includes('/ip hotspot profile set [find name=default] use-radius=yes radius-accounting=yes'));
  check('direct: ppp aaa radius', direct.includes('/ppp aaa set use-radius=yes radius-accounting=yes'));
  check('direct: firewall idempotent via comment',
    direct.includes('/ip firewall filter remove [find comment="billing-radius"]') &&
    direct.includes('dst-port=1812,1813 action=accept comment="billing-radius"'));
  check('direct: no wireguard section', !direct.includes('wireguard'));
  check('direct: quotes in device name escaped', direct.includes('HQ \\"Router\\"'));

  // --- 4. Setup script: TUNNEL mode -------------------------------------------
  const kp2 = wg.generateKeypair();
  const wgDevice = {
    ...device,
    wg_enabled: true, wg_public_key: kp2.publicKey, wg_private_key: kp2.privateKey,
    wg_tunnel_ip: '10.200.0.7', wg_port: 24680
  };
  const tunnel = generateSetupScript({
    device: wgDevice,
    serverIp: '198.51.100.10',
    radiusSecret: 'dev-secret-123',
    wg: wg.getConfig()
  });
  check('tunnel: wireguard interface with generated private key',
    tunnel.includes('/interface wireguard add name=wg-billing port=24680 private-key="' + kp2.privateKey + '"'));
  check('tunnel: remove-before-add for interface and address (idempotent)',
    tunnel.includes('/interface wireguard remove [find name=wg-billing]') &&
    tunnel.includes('/ip address remove [find interface=wg-billing]'));
  check('tunnel: address with subnet bits', tunnel.includes('/ip address add address=10.200.0.7/24 interface=wg-billing'));
  check('tunnel: peer with endpoint + keepalive (CGNAT requirement)',
    tunnel.includes('endpoint-address=billing.example.com endpoint-port=51820 persistent-keepalive=25s') &&
    tunnel.includes('public-key="' + process.env.WG_SERVER_PUBLIC_KEY + '"') &&
    tunnel.includes('allowed-address=10.200.0.0/24'));
  check('tunnel: RADIUS points at the server TUNNEL IP, not the public IP',
    tunnel.includes('/radius add address=10.200.0.1 secret=') && !tunnel.includes('/radius add address=198.51.100.10'));
  check('tunnel: firewall scoped to tunnel source',
    tunnel.includes('src-address=10.200.0.1') && tunnel.includes('protocol=udp'));
  check('tunnel: verification pings the tunnel IP', tunnel.includes('/ping 10.200.0.1 count=3'));
  check('tunnel: no invalid "/#" pseudo-comments', !tunnel.split('\n').some(l => l.trimStart().startsWith('/#')));

  // --- 5. Server peer config ----------------------------------------------------
  const peer = wg.renderServerPeerConfig(wgDevice);
  check('peer config has PublicKey + /32 AllowedIPs',
    peer.includes(`PublicKey = ${kp2.publicKey}`) && peer.includes('AllowedIPs = 10.200.0.7/32'));
  check('peer config includes wg set one-liner',
    peer.includes(`wg set wg0 peer ${kp2.publicKey} allowed-ips 10.200.0.7/32`));

  let threw2 = false;
  try { wg.renderServerPeerConfig({ name: 'x', wg_public_key: null, wg_tunnel_ip: null }); } catch (_) { threw2 = true; }
  check('peer config refuses non-onboarded device', threw2);

  console.log(failures === 0 ? '\nALL ONBOARDING CHECKS PASSED' : `\n${failures} ONBOARDING CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('Onboarding test crashed:', err);
  process.exit(1);
});
