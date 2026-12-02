/**
 * Credential Encryption Service
 * -------------------------------
 * AES-256-GCM envelope encryption for at-rest secrets (router RADIUS
 * secrets, RouterOS API passwords, WireGuard private keys).
 *
 * Key material: CREDS_ENC_KEY env var. Accepted formats:
 *   - 64-char hex (recommended — generate with `npm run keygen`)
 *   - 44-char base64 (32 raw bytes)
 *   - any other string: treated as a passphrase (SHA-256 derived; weakest)
 *
 * Backward compatibility:
 *   - encryptSecret() with no key configured returns plaintext unchanged
 *   - decryptSecret() on a non-prefixed value returns it unchanged, so
 *     existing plaintext rows keep working before/without a backfill.
 *
 * Ciphertext format: enc:v1:<iv b64>:<authTag b64>:<ciphertext b64>
 */

const crypto = require('crypto');

const PREFIX = 'enc:v1:';
const IV_BYTES = 12;

function getKey() {
  const raw = process.env.CREDS_ENC_KEY;
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  if (typeof raw === 'string' && raw.length === 44) {
    const buf = Buffer.from(raw, 'base64');
    if (buf.length === 32) return buf;
  }
  // Passphrase fallback (documented as weakest option)
  return crypto.createHash('sha256').update(String(raw)).digest();
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

/**
 * Encrypt a secret for storage. No-op for empty values, already-encrypted
 * values, or when CREDS_ENC_KEY is not configured.
 */
function encryptSecret(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return plaintext;
  if (isEncrypted(plaintext)) return plaintext;
  const key = getKey();
  if (!key) return String(plaintext);

  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + [iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
}

/**
 * Decrypt a stored secret. Non-prefixed values pass through unchanged
 * (plaintext legacy rows). Throws on tampered ciphertext or missing key.
 */
function decryptSecret(value) {
  if (value === null || value === undefined || value === '') return value;
  if (!isEncrypted(value)) return value;

  const key = getKey();
  if (!key) throw new Error('CREDS_ENC_KEY is required to decrypt stored credentials');

  const parts = value.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('Malformed encrypted value');
  const [ivB, tagB, ctB] = parts;

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ctB, 'base64')), decipher.final()]).toString('utf8');
}

/** Generate a new 32-byte key (hex) for CREDS_ENC_KEY. */
function generateKeyHex() {
  return crypto.randomBytes(32).toString('hex');
}

module.exports = { encryptSecret, decryptSecret, isEncrypted, generateKeyHex, PREFIX };
