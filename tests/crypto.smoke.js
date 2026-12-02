// Offline tests for lib/crypto-service.js (AES-256-GCM envelope).
const path = require('path');

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

const KEY_HEX = 'a'.repeat(64);

// --- No key configured: plaintext pass-through (backward compatibility) -----
delete process.env.CREDS_ENC_KEY;
let cs = require(path.join(__dirname, '..', 'lib', 'crypto-service'));
check('no key: encrypt is pass-through', cs.encryptSecret('my-secret') === 'my-secret');
check('no key: decrypt is pass-through', cs.decryptSecret('my-secret') === 'my-secret');

// --- Hex key ----------------------------------------------------------------
process.env.CREDS_ENC_KEY = KEY_HEX;
delete require.cache[require.resolve(path.join(__dirname, '..', 'lib', 'crypto-service'))];
cs = require(path.join(__dirname, '..', 'lib', 'crypto-service'));

const plain = 'testing123-router-secret';
const enc = cs.encryptSecret(plain);
check('encrypted has versioned prefix', cs.isEncrypted(enc) && enc.startsWith('enc:v1:'));
check('encrypted differs from plaintext', enc !== plain && !enc.includes(plain));
check('decrypt round-trips', cs.decryptSecret(enc) === plain);
check('re-encrypt is no-op on ciphertext (idempotent)', cs.encryptSecret(enc) === enc);
check('two encryptions differ (random IV)', cs.encryptSecret(plain) !== cs.encryptSecret(plain));
check('empty/null pass through', cs.encryptSecret('') === '' && cs.decryptSecret(null) === null);

// Tamper detection (GCM auth tag)
const parts = enc.split(':');
const ctBuf = Buffer.from(parts[4], 'base64');
ctBuf[0] = ctBuf[0] ^ 0xff;
parts[4] = ctBuf.toString('base64');
let tamperThrew = false;
try { cs.decryptSecret(parts.join(':')); } catch (_) { tamperThrew = true; }
check('tampered ciphertext throws', tamperThrew);

// Wrong key fails
const savedKey = process.env.CREDS_ENC_KEY;
process.env.CREDS_ENC_KEY = 'b'.repeat(64);
delete require.cache[require.resolve(path.join(__dirname, '..', 'lib', 'crypto-service'))];
const cs2 = require(path.join(__dirname, '..', 'lib', 'crypto-service'));
let wrongKeyThrew = false;
try { cs2.decryptSecret(enc); } catch (_) { wrongKeyThrew = true; }
check('wrong key throws (no silent garbage)', wrongKeyThrew);
check('cross-key decrypt of legacy plaintext still passes through', cs2.decryptSecret('legacy-plain') === 'legacy-plain');

// --- Base64 key + passphrase key derive deterministically --------------------
process.env.CREDS_ENC_KEY = Buffer.from(KEY_HEX, 'hex').toString('base64');
delete require.cache[require.resolve(path.join(__dirname, '..', 'lib', 'crypto-service'))];
const cs3 = require(path.join(__dirname, '..', 'lib', 'crypto-service'));
check('base64 key interoperates with hex key', cs3.decryptSecret(enc) === plain);

process.env.CREDS_ENC_KEY = 'correct horse battery staple';
delete require.cache[require.resolve(path.join(__dirname, '..', 'lib', 'crypto-service'))];
const cs4 = require(path.join(__dirname, '..', 'lib', 'crypto-service'));
const encPass = cs4.encryptSecret(plain);
check('passphrase key round-trips', cs4.decryptSecret(encPass) === plain);
process.env.CREDS_ENC_KEY = 'wrong passphrase';
delete require.cache[require.resolve(path.join(__dirname, '..', 'lib', 'crypto-service'))];
const cs5 = require(path.join(__dirname, '..', 'lib', 'crypto-service'));
let passThrew = false;
try { cs5.decryptSecret(encPass); } catch (_) { passThrew = true; }
check('wrong passphrase throws', passThrew);

// --- keygen ------------------------------------------------------------------
process.env.CREDS_ENC_KEY = savedKey;
delete require.cache[require.resolve(path.join(__dirname, '..', 'lib', 'crypto-service'))];
const cs6 = require(path.join(__dirname, '..', 'lib', 'crypto-service'));
const k1 = cs6.generateKeyHex();
check('generateKeyHex produces unique 64-char hex', /^[0-9a-f]{64}$/.test(k1) && k1 !== cs6.generateKeyHex());

// Ciphertext size sanity: must fit VARCHAR(255) columns
const wgKey = Buffer.alloc(32, 7).toString('base64'); // 44 chars, like a WG key
check('WG-key ciphertext fits VARCHAR(255)', cs6.encryptSecret(wgKey).length <= 255);

console.log(failures === 0 ? '\nALL CRYPTO CHECKS PASSED' : `\n${failures} CRYPTO CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
